import {
  activeDesktop,
  emptyBook,
  MAX_DESKTOPS,
  MAX_DESKTOP_LABEL,
  uniqueLabel,
  withActive,
  withAutoLock,
  withDesktop,
  withLabel,
  withoutDesktop,
  type Book,
  type StoredDesktop,
} from '../core/book'
import { describeBrowser } from '../core/deviceName'
import {
  ACCOUNTS_UNAVAILABLE,
  accountsFor,
  canStartAgent,
  chosenAccount,
  nameWithAccount,
  pickerState,
  type AccountOption,
} from '../core/accounts'
import { AUTO_LOCK_CHOICES, IdleLock } from '../core/idleLock'
import type { KeyValueStore } from '../core/kv'
import { checkNewPassphrase, generatePassphrase, passphraseStrength } from '../core/passphrase'
import { UnlockGuard } from '../core/rateLimiter'
import { RemoteClient } from '../core/remoteClient'
import { needsAttention, statusLabel } from '../core/status'
import {
  createVault,
  eraseVault,
  openVault,
  rekeyVault,
  vaultExists,
  VaultCorruptError,
  WrongPassphraseError,
  type UnlockedVault,
  type VaultDeps,
} from '../core/vault'
import { isAllowedRelay, parseWebCode, WEB_OFFER_TTL_MS } from '../core/webCode'
import {
  deriveVerificationPhrase,
  generateIdentity,
  pairWithDesktop,
  publicKeyFor,
  type Capabilities,
  type DirectoryListing,
  type RemoteAgent,
  type SocketLike,
} from '../core/wire'
import { h, replaceChildren, type Child } from './dom'
import { helpPanel } from './help'
import { mountTerminal } from './terminalView'

/** Everything the page takes from the browser, so the screens never reach for a
 *  global. main.ts fills it in. */
export interface BrowserEnv {
  vaultDeps: VaultDeps
  open(url: string): SocketLike
  now(): number
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(timer: unknown): void
  userAgent: string
}

interface View {
  dispose?: () => void
}

const AGENTS: { id: RemoteAgent; name: string }[] = [
  { id: 'claude', name: 'Claude Code' },
  { id: 'codex', name: 'Codex' },
  { id: 'gemini', name: 'Gemini CLI' },
]

const CAPABILITY_LABELS: Array<[keyof Capabilities, string]> = [
  ['read', 'Read terminal output'],
  ['createTerminal', 'Start new AI terminals'],
  ['writeToTerminal', 'Type into terminals'],
  ['closeTerminal', 'Close terminals'],
]

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== '' ? error.message : fallback
}

export class App {
  private view: View = {}
  private vault: UnlockedVault<Book> | null = null
  private readonly guard: UnlockGuard
  private readonly client: RemoteClient
  private readonly idle: IdleLock
  /** The folder the next terminal or agent opens in. Empty means the desktop's default. */
  private chosenFolder = ''

  constructor(
    private readonly root: HTMLElement,
    private readonly store: KeyValueStore,
    private readonly env: BrowserEnv,
  ) {
    this.guard = new UnlockGuard(store, () => env.now())
    this.client = new RemoteClient({
      open: (url) => env.open(url),
      now: () => env.now(),
      setTimer: (fn, ms) => env.setTimer(fn, ms),
      clearTimer: (t) => env.clearTimer(t),
    })
    this.idle = new IdleLock({
      now: () => env.now(),
      setTimer: (fn, ms) => env.setTimer(fn, ms),
      clearTimer: (t) => env.clearTimer(t),
      minutes: () => this.book().autoLockMinutes,
      onLock: () => this.lock('Locked after a period without use.'),
    })
  }

  /** Opens the page on the right first screen. */
  async start(): Promise<void> {
    for (const name of ['keydown', 'pointerdown', 'wheel', 'touchstart']) {
      window.addEventListener(name, () => this.idle.touch(), { passive: true, capture: true })
    }
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.idle.check()
    })
    if (await vaultExists(this.store)) await this.showUnlock()
    else this.showPair()
  }

  private book(): Book {
    return this.vault === null ? emptyBook() : this.vault.value
  }

  private async saveBook(next: Book): Promise<void> {
    if (this.vault === null) throw new Error('Locked.')
    await this.vault.save(next)
  }

  private show(view: View, ...children: Child[]): void {
    this.view.dispose?.()
    this.view = view
    replaceChildren(this.root, ...children)
  }

  /** One button per paired computer, the one in use marked; `null` with fewer than two. */
  private computerTabs(onError: (message: string) => void): HTMLElement | null {
    const book = this.book()
    if (book.desktops.length < 2) return null
    return h(
      'nav',
      { class: 'computers', 'aria-label': 'Computers' },
      ...book.desktops.map((d) => {
        const current = d.desktopPublicKey === book.activeId
        return h(
          'button',
          {
            type: 'button',
            class: current ? 'computer on' : 'computer',
            title: d.label,
            'aria-current': current ? 'true' : 'false',
            onclick: () => {
              if (current) return
              this.switchComputer(d.desktopPublicKey).catch((e: unknown) => {
                onError(messageOf(e, 'Could not switch to that computer.'))
              })
            },
          },
          d.label,
        )
      }),
    )
  }

  /** Makes another paired computer the one in use: saved as active, then this browser
   *  hangs up on the old one, dials the new one and shows its terminals. */
  private async switchComputer(desktopPublicKey: string): Promise<void> {
    const next = withActive(this.book(), desktopPublicKey)
    const desktop = activeDesktop(next)
    if (desktop === null) return
    await this.saveBook(next)
    this.client.disconnect()
    this.client.connect(desktop)
    this.showHome()
  }

  private bar(title: string, ...actions: Child[]): HTMLElement {
    // The product's own heading says it is a Beta; the <title> stays "Termpolis Remote".
    const beta = title === 'Termpolis Remote' ? [' ', h('span', { class: 'beta' }, 'Beta')] : []
    return h('div', { class: 'bar' }, h('h1', {}, title, ...beta), ...actions)
  }

  private lock(note: string): void {
    this.idle.stop()
    this.client.disconnect()
    if (this.vault !== null) this.vault.lock()
    this.vault = null
    this.chosenFolder = ''
    void this.showUnlock(note)
  }

  // -- unlock ---------------------------------------------------------------

  private async showUnlock(note?: string): Promise<void> {
    const pass = h('input', { type: 'password', id: 'pass', autocomplete: 'current-password' })
    const message = h('p', { class: 'error', role: 'alert' })
    const submit = h('button', { type: 'submit', class: 'primary' }, 'Unlock')
    let countdown: unknown = null
    const view: View = {
      dispose: () => {
        if (countdown !== null) this.env.clearTimer(countdown)
      },
    }

    const tick = async (): Promise<void> => {
      const wait = await this.guard.remaining()
      if (wait > 0) {
        message.textContent = `Too many tries. You can try again in ${Math.ceil(wait / 1000)} seconds.`
        submit.disabled = true
        countdown = this.env.setTimer(() => void tick(), 1000)
      } else {
        if (submit.disabled) message.textContent = ''
        submit.disabled = false
      }
    }

    const attempt = async (): Promise<void> => {
      if ((await this.guard.remaining()) > 0) {
        await tick()
        return
      }
      submit.disabled = true
      try {
        this.vault = await openVault(this.store, this.env.vaultDeps, pass.value)
        pass.value = ''
        await this.guard.succeed()
        this.afterUnlock()
        return
      } catch (error) {
        pass.value = ''
        if (error instanceof WrongPassphraseError) {
          const delay = await this.guard.fail()
          message.textContent =
            delay > 0
              ? `That passphrase did not open it. Wait ${Math.ceil(delay / 1000)} seconds before trying again.`
              : 'That passphrase did not open it.'
        } else if (error instanceof VaultCorruptError) {
          message.textContent =
            'The saved pairings in this browser are damaged and cannot be opened. You can erase them below and pair again.'
        } else {
          message.textContent = messageOf(error, 'Could not unlock. Try again.')
        }
      }
      submit.disabled = false
      await tick()
    }

    const erase = h('div', { class: 'row' })
    const showErase = (): void => {
      replaceChildren(
        erase,
        h('p', { class: 'small' }, 'This removes every paired computer from this browser. You will pair again.'),
        h(
          'button',
          {
            type: 'button',
            class: 'danger',
            onclick: () => {
              void (async () => {
                await eraseVault(this.store)
                await this.store.delete('unlock-guard')
                this.showPair()
              })()
            },
          },
          'Erase and start over',
        ),
      )
    }
    replaceChildren(erase, h('button', { type: 'button', class: 'link', onclick: showErase }, 'Forgot the passphrase?'))

    this.show(
      view,
      this.bar('Termpolis Remote'),
      h(
        'div',
        { class: 'page' },
        h(
          'form',
          {
            class: 'card',
            onsubmit: (event) => {
              event.preventDefault()
              void attempt()
            },
          },
          h('h2', {}, 'Unlock'),
          note !== undefined && h('p', { class: 'notice' }, note),
          h('p', { class: 'muted' }, 'Enter the passphrase that protects the pairings kept in this browser.'),
          h('label', { for: 'pass' }, 'Passphrase'),
          pass,
          message,
          h('div', { class: 'row' }, submit),
          erase,
        ),
        helpPanel(),
      ),
    )
    pass.focus()
    await tick()
  }

  private afterUnlock(): void {
    this.idle.start()
    const desktop = activeDesktop(this.book())
    if (desktop === null) {
      this.showPair()
      return
    }
    // Pairing another computer lands here still connected to the old one, and connect()
    // does nothing while a connection is open; hang up first so the new one is dialled.
    this.client.disconnect()
    this.client.connect(desktop)
    this.showHome()
  }

  // -- pairing --------------------------------------------------------------

  private showPair(note?: string): void {
    const first = this.vault === null
    const code = h('textarea', { id: 'code', placeholder: 'termpolis-web:...', spellcheck: 'false', autocomplete: 'off' })
    const pass = h('input', { type: 'password', id: 'newpass', autocomplete: 'new-password' })
    const again = h('input', { type: 'password', id: 'again', autocomplete: 'new-password' })
    const message = h('p', { class: 'error', role: 'alert' })
    const waiting = h('div')
    const submit = h('button', { type: 'submit', class: 'primary' }, 'Pair')
    // A plain hint under the passphrase as it is typed, and a one-click way to get
    // five random words instead of choosing.
    const strength = h('p', { class: 'muted small', id: 'strength', 'aria-live': 'polite' })
    const generated = h('p', { class: 'notice', id: 'generated', role: 'status' })
    const showStrength = (): void => {
      strength.textContent = passphraseStrength(pass.value).text
    }
    pass.addEventListener('input', showStrength)
    const generate = h(
      'button',
      {
        type: 'button',
        id: 'generate',
        onclick: () => {
          const words = generatePassphrase((n) => this.env.vaultDeps.randomBytes(n))
          pass.value = words
          again.value = words
          showStrength()
          generated.textContent = `Your passphrase is ${words}. Write it down somewhere safe now: it is filled in for you, but you will type it each time you open this page, and it cannot be recovered.`
        },
      },
      'Make a passphrase for me',
    )

    const fail = (text: string): void => {
      message.textContent = text
      replaceChildren(waiting)
      submit.disabled = false
    }

    const attempt = async (): Promise<void> => {
      message.textContent = ''
      const offer = parseWebCode(code.value)
      if (offer === null) {
        return fail(
          'That is not a browser pairing code. In Termpolis on your computer, open Settings, Remote, and choose Pair a browser, then copy the code it shows.',
        )
      }
      if (!isAllowedRelay(offer.relayUrl)) {
        return fail('This page can only connect through the Termpolis relay, and that code points somewhere else.')
      }
      if (this.book().desktops.length >= MAX_DESKTOPS) {
        return fail(`This browser already holds ${MAX_DESKTOPS} computers. Forget one in Settings first.`)
      }
      if (first) {
        const problem = checkNewPassphrase(pass.value, again.value)
        if (problem !== null) return fail(problem)
      }
      submit.disabled = true

      const identity = generateIdentity()
      const phrase = deriveVerificationPhrase(identity.publicKey, offer.desktopPublicKey)
      replaceChildren(
        waiting,
        h('h2', {}, 'Check these words'),
        h('div', { class: 'phrase' }, phrase),
        h(
          'p',
          { class: 'muted' },
          'They must match the words on your computer. Then confirm on your computer within a minute to finish. Waiting for it now.',
        ),
      )

      // The code works once, so the passphrase is prepared before it is used.
      let created = false
      try {
        if (first) {
          this.vault = await createVault(this.store, this.env.vaultDeps, pass.value, emptyBook())
          created = true
        }
        const outcome = await pairWithDesktop({
          offer,
          identity,
          label: describeBrowser(this.env.userAgent),
          deps: {
            open: (url) => this.env.open(url),
            now: () => this.env.now(),
            setTimer: (fn, ms) => this.env.setTimer(fn, ms),
            clearTimer: (t) => this.env.clearTimer(t),
          },
        })
        const current = this.book()
        const desktop: StoredDesktop = {
          ...outcome.desktop,
          label: uniqueLabel(current, outcome.desktop.label),
          secretKey: identity.secretKey,
        }
        await this.saveBook(withActive(withDesktop(current, desktop), desktop.desktopPublicKey))
        pass.value = ''
        again.value = ''
        generated.textContent = ''
        code.value = ''
        this.afterUnlock()
      } catch (error) {
        if (created && this.vault !== null) {
          this.vault.lock()
          this.vault = null
          await eraseVault(this.store)
        }
        fail(
          `${messageOf(error, 'Pairing did not finish.')} The code only works once: create a new one on your computer and try again.`,
        )
      }
    }

    const minutes = Math.round(WEB_OFFER_TTL_MS / 60_000)
    this.show(
      {},
      this.bar('Termpolis Remote', !first && h('button', { type: 'button', onclick: () => this.showHome() }, 'Back')),
      h(
        'div',
        { class: 'page' },
        h(
          'form',
          {
            class: 'card',
            onsubmit: (event) => {
              event.preventDefault()
              void attempt()
            },
          },
          h('h2', {}, 'Pair with your computer'),
          note !== undefined && h('p', { class: 'notice' }, note),
          h(
            'p',
            { class: 'muted' },
            `In Termpolis on your computer, open Settings, Remote, and choose Pair a browser. Paste the code below within ${minutes} minutes.`,
          ),
          h('label', { for: 'code' }, 'Pairing code'),
          code,
          first && h('label', { for: 'newpass' }, 'Choose a passphrase for this browser'),
          first && pass,
          first && strength,
          first && h('label', { for: 'again' }, 'Type it again'),
          first && again,
          first && h('div', { class: 'row' }, generate),
          first && generated,
          first &&
            h(
              'p',
              { class: 'muted small' },
              'It locks the keys saved in this browser. Use at least 8 characters (digits alone are fine); 12 or more, or five random words, are much safer. You enter it each time you open this page. It cannot be recovered if you forget it.',
            ),
          message,
          h('div', { class: 'row' }, submit),
          waiting,
        ),
        helpPanel(),
      ),
    )
  }

  // -- terminal list --------------------------------------------------------

  private showHome(): void {
    const desktop = activeDesktop(this.book())
    if (desktop === null) {
      this.showPair()
      return
    }
    const client = this.client
    const pill = h('span', { class: 'pill' })
    const body = h('div')
    const refresh = (): void => {
      client.refreshTerminals().catch(() => undefined)
    }

    const render = (): void => {
      const s = client.state
      const live = client.connected && !s.stale
      pill.textContent = s.link === 'blocked' ? 'Paused' : live ? 'Connected' : 'Connecting'
      pill.className = `pill ${s.link === 'blocked' ? 'bad' : live ? 'ok' : 'warn'}`
      const rows: Child[] = []
      if (s.error !== null) rows.push(h('p', { class: 'error' }, s.error))
      if (live && !s.capabilities.read) {
        rows.push(
          h(
            'p',
            { class: 'notice' },
            'Your computer has not let browsers see its terminals yet. You can allow it in Termpolis, Settings, Remote.',
          ),
        )
      }
      if (live && s.capabilities.read && s.terminals.length === 0) {
        rows.push(h('p', { class: 'muted' }, 'No terminals are open on your computer.'))
      }
      if (!live) {
        rows.push(h('p', { class: 'muted' }, 'Reaching your computer through the relay. This can take a few seconds.'))
      }
      const items = s.terminals.map((t) => {
        const st = s.agentStatus[t.id]
        return h(
          'li',
          {},
          h(
            'button',
            { type: 'button', class: 'item', onclick: () => this.showTerminal(t.id) },
            h(
              'span',
              { class: 'grow' },
              h('span', { class: 'name' }, nameWithAccount(t.name, client.accountTagFor(t.id))),
              h('span', { class: 'sub' }, st === undefined || st.summary === '' ? t.cwd : st.summary),
            ),
            st !== undefined && h('span', { class: needsAttention(st.status) ? 'pill warn' : 'pill' }, statusLabel(st.status)),
          ),
        )
      })
      replaceChildren(body, ...rows, h('ul', { class: 'list' }, ...items))
    }

    const unsubscribe = client.subscribe(render)
    render()
    refresh()

    const actions = [
      pill,
      h('button', { type: 'button', onclick: refresh }, 'Refresh'),
      h('button', { type: 'button', class: 'primary', onclick: () => this.showNew() }, 'New'),
      h('button', { type: 'button', onclick: () => this.showSettings() }, 'Settings'),
      h('button', { type: 'button', onclick: () => this.lock('Locked.') }, 'Lock now'),
    ]
    // With two or more computers their names stand in for the heading, left of the
    // badge, so one click switches. The heading stays for screen readers.
    const switchError = h('p', { class: 'error switch', role: 'alert' })
    const tabs = this.computerTabs((message) => {
      switchError.textContent = message
    })
    this.show(
      { dispose: unsubscribe },
      tabs === null
        ? this.bar(desktop.label, ...actions)
        : h('div', { class: 'bar' }, h('h1', { class: 'visually-hidden' }, desktop.label), tabs, ...actions),
      h('div', { class: 'page' }, switchError, body),
    )
  }

  // -- one terminal ---------------------------------------------------------

  private showTerminal(terminalId: string): void {
    const client = this.client
    const title = h('h1', {})
    const pill = h('span', { class: 'pill' })
    const hint = h('div', { class: 'hint' })
    const closeSlot = h('span')

    const update = (): void => {
      const s = client.state
      const tag = client.accountTagFor(terminalId)
      const base = s.terminals.find((t) => t.id === terminalId)?.name ?? 'Terminal'
      title.textContent = nameWithAccount(base, tag)
      const live = client.connected && !s.stale
      pill.textContent = live ? 'Connected' : 'Reconnecting'
      pill.className = `pill ${live ? 'ok' : 'warn'}`
      hint.textContent = s.capabilities.writeToTerminal
        ? 'Typing here goes to your computer and shows up when it answers. Paste with Ctrl+V.'
        : 'Your computer lets this browser watch only. Turn on typing in Termpolis, Settings, Remote.'
      replaceChildren(
        closeSlot,
        s.capabilities.closeTerminal &&
          this.confirmButton('Close terminal', 'Really close it?', async () => {
            await client.closeTerminal(terminalId)
            await client.refreshTerminals().catch(() => undefined)
            this.showHome()
          }),
      )
    }

    const mounted = mountTerminal({
      client,
      terminalId,
      onError: (message) => {
        hint.textContent = message
      },
    })
    const unsubscribe = client.subscribe(update)
    update()
    client.watch(terminalId).catch((e: unknown) => {
      hint.textContent = messageOf(e, 'Could not open that terminal.')
    })

    this.show(
      {
        dispose: () => {
          unsubscribe()
          mounted.dispose()
          client.unwatch().catch(() => undefined)
        },
      },
      h('div', { class: 'bar' }, h('button', { type: 'button', onclick: () => this.showHome() }, 'Back'), title, pill, closeSlot),
      mounted.element,
      hint,
    )
  }

  /** A button that asks once more before doing something it cannot undo. */
  private confirmButton(label: string, sure: string, action: () => Promise<void>): HTMLElement {
    const slot = h('span')
    const ask = (): void => {
      replaceChildren(slot, h('button', { type: 'button', class: 'danger', onclick: arm }, label))
    }
    const arm = (): void => {
      replaceChildren(
        slot,
        h('button', { type: 'button', class: 'danger', onclick: () => void action().catch(() => undefined) }, sure),
        h('button', { type: 'button', onclick: ask }, 'Cancel'),
      )
    }
    ask()
    return slot
  }

  // -- new terminal / agent / folder ----------------------------------------

  private showNew(): void {
    const client = this.client
    const caps = client.state.capabilities
    const folderText = h('span', { class: 'muted' })
    const picker = h('div')
    const message = h('p', { class: 'error', role: 'alert' })
    const name = h('input', { type: 'text', id: 'tname', maxlength: '64', placeholder: 'Terminal' })
    const agent = h('select', { id: 'agent' }, ...AGENTS.map((a) => h('option', { value: a.id }, a.name)))

    const showFolder = (): void => {
      folderText.textContent = this.chosenFolder === '' ? "Your computer's default folder" : this.chosenFolder
    }
    showFolder()

    const browse = async (path?: string): Promise<void> => {
      replaceChildren(picker, h('p', { class: 'muted' }, 'Loading folders...'))
      let listing: DirectoryListing | null
      try {
        listing = await client.listDirectory(path)
      } catch (error) {
        replaceChildren(picker, h('p', { class: 'error' }, messageOf(error, 'Could not list folders.')))
        return
      }
      if (listing === null) {
        replaceChildren(picker, h('p', { class: 'error' }, 'Your computer sent a folder list this page could not read.'))
        return
      }
      const here = listing
      const up = here.parent
      replaceChildren(
        picker,
        h(
          'div',
          { class: 'card' },
          h('h2', {}, here.path),
          h(
            'div',
            { class: 'row' },
            h(
              'button',
              {
                type: 'button',
                class: 'primary',
                onclick: () => {
                  this.chosenFolder = here.path
                  showFolder()
                  replaceChildren(picker)
                },
              },
              'Use this folder',
            ),
            up !== null && h('button', { type: 'button', onclick: () => void browse(up) }, 'Up'),
            h('button', { type: 'button', onclick: () => replaceChildren(picker) }, 'Close'),
          ),
          h(
            'ul',
            { class: 'list' },
            ...here.entries.map((e) =>
              h(
                'li',
                {},
                h('button', { type: 'button', class: 'item', onclick: () => void browse(e.path) }, h('span', { class: 'name' }, e.name)),
              ),
            ),
          ),
        ),
      )
    }

    const run = (work: () => Promise<void>): void => {
      message.textContent = ''
      work().catch((e: unknown) => {
        message.textContent = messageOf(e, 'That did not work.')
      })
    }

    // An AI terminal runs under an account the person names, every time. Nothing
    // is pre-selected and nothing is remembered; without a list from the desktop
    // there is no AI terminal at all, only the plain one above.
    const agentCard = h('div', { class: 'card' })
    let accounts: AccountOption[] | null | undefined
    const account = h('select', { id: 'account' })
    const start = h('button', { type: 'button', class: 'primary', id: 'start-agent' }, 'Start in this folder')
    const agentNote = h('p', { class: 'notice' })

    const renderAgent = (): void => {
      const kind = agent.value
      const state = pickerState(accounts, kind)
      const previous = account.value
      replaceChildren(
        account,
        h('option', { value: '' }, 'Choose an account'),
        ...(accounts === undefined || accounts === null
          ? []
          : accountsFor(accounts, kind).map((a) => h('option', { value: a.accountId }, a.label))),
      )
      account.value = chosenAccount(accounts ?? null, kind, previous) === null ? '' : previous
      agentNote.textContent = !caps.createTerminal
        ? 'Your computer has not let browsers open terminals yet. You can allow it in Termpolis, Settings, Remote.'
        : state === 'unavailable'
          ? ACCOUNTS_UNAVAILABLE
          : state === 'loading'
            ? 'Loading your accounts...'
            : ''
      account.disabled = state !== 'choose'
      start.disabled = !caps.createTerminal || !canStartAgent(accounts ?? null, kind, account.value)
    }

    start.onclick = () => {
      const chosen = chosenAccount(accounts ?? null, agent.value, account.value)
      if (chosen === null) return
      run(async () => {
        const launched = await client.launchAgent(agent.value as RemoteAgent, this.chosenFolder, chosen)
        if (launched === null) throw new Error('Your computer did not say which terminal it opened.')
        this.showTerminal(launched.terminalId)
      })
    }
    agent.onchange = renderAgent
    account.onchange = renderAgent
    replaceChildren(
      agentCard,
      h('h2', {}, 'Start an agent'),
      h('label', { for: 'agent' }, 'Agent'),
      agent,
      h('label', { for: 'account' }, 'Account'),
      account,
      h('p', { class: 'muted small' }, 'The agent runs under the account you pick, and nothing is chosen for you.'),
      h('div', { class: 'row' }, start),
      agentNote,
    )
    renderAgent()
    if (caps.createTerminal) {
      void client.listAccounts().then((list) => {
        accounts = list
        renderAgent()
      })
    }

    this.show(
      {},
      this.bar('New', h('button', { type: 'button', onclick: () => this.showHome() }, 'Back')),
      h(
        'div',
        { class: 'page' },
        h(
          'div',
          { class: 'card' },
          h('h2', {}, 'Folder'),
          h('p', {}, folderText),
          h(
            'div',
            { class: 'row' },
            h(
              'button',
              { type: 'button', onclick: () => void browse(this.chosenFolder === '' ? undefined : this.chosenFolder) },
              'Choose a folder',
            ),
            h(
              'button',
              {
                type: 'button',
                onclick: () => {
                  this.chosenFolder = ''
                  showFolder()
                },
              },
              'Use the default',
            ),
          ),
        ),
        picker,
        h(
          'div',
          { class: 'card' },
          h('h2', {}, 'Open a terminal'),
          h('label', { for: 'tname' }, 'Name'),
          name,
          h(
            'div',
            { class: 'row' },
            h(
              'button',
              {
                type: 'button',
                class: 'primary',
                disabled: !caps.createTerminal,
                onclick: () =>
                  run(async () => {
                    const label = name.value.trim() === '' ? 'Terminal' : name.value.trim()
                    await client.createTerminal(label, this.chosenFolder === '' ? undefined : this.chosenFolder)
                    this.showHome()
                  }),
              },
              'Open terminal',
            ),
          ),
        ),
        agentCard,
        message,
      ),
    )
  }

  // -- settings -------------------------------------------------------------

  private showSettings(): void {
    const book = this.book()
    const desktop = activeDesktop(book)
    const message = h('p', { class: 'error', role: 'alert' })
    const rename = h('input', { type: 'text', id: 'rename', maxlength: String(MAX_DESKTOP_LABEL) })
    rename.value = desktop?.label ?? ''
    const lockSelect = h(
      'select',
      { id: 'autolock' },
      ...AUTO_LOCK_CHOICES.map((m) => h('option', { value: String(m) }, `${m} minutes`)),
    )
    lockSelect.value = String(book.autoLockMinutes)

    const guarded = (work: () => Promise<void>): void => {
      message.textContent = ''
      work().catch((e: unknown) => {
        message.textContent = messageOf(e, 'That did not work.')
      })
    }

    const others = book.desktops.filter((d) => d.desktopPublicKey !== book.activeId)

    // Change passphrase: the current one first (counted by the same guard as the
    // unlock screen, so this is no faster way to guess it), then the new one twice.
    const oldPass = h('input', { type: 'password', id: 'oldpass', autocomplete: 'current-password' })
    const newPass = h('input', { type: 'password', id: 'changepass', autocomplete: 'new-password' })
    const newAgain = h('input', { type: 'password', id: 'changeagain', autocomplete: 'new-password' })
    const newStrength = h('p', { class: 'muted small', id: 'changestrength', 'aria-live': 'polite' })
    const changeMessage = h('p', { class: 'error', role: 'alert' })
    const changeButton = h('button', { type: 'submit' }, 'Change passphrase')
    newPass.addEventListener('input', () => {
      newStrength.textContent = passphraseStrength(newPass.value).text
    })
    const changePassphrase = async (): Promise<void> => {
      changeMessage.textContent = ''
      const wait = await this.guard.remaining()
      if (wait > 0) {
        changeMessage.textContent = `Too many tries. You can try again in ${Math.ceil(wait / 1000)} seconds.`
        return
      }
      const problem = checkNewPassphrase(newPass.value, newAgain.value)
      if (problem !== null) {
        changeMessage.textContent = problem
        return
      }
      changeButton.disabled = true
      try {
        const rekeyed = await rekeyVault<Book>(this.store, this.env.vaultDeps, oldPass.value, newPass.value)
        await this.guard.succeed()
        if (this.vault === null) {
          // The page locked itself while the keys were being stretched.
          rekeyed.lock()
          return
        }
        this.vault.lock()
        this.vault = rekeyed
        oldPass.value = ''
        newPass.value = ''
        newAgain.value = ''
        newStrength.textContent = ''
        changeMessage.textContent = ''
        this.idle.touch()
        replaceChildren(changeStatus, 'Passphrase changed. Use the new one next time you unlock this page.')
      } catch (error) {
        oldPass.value = ''
        if (error instanceof WrongPassphraseError) {
          const delay = await this.guard.fail()
          changeMessage.textContent =
            delay > 0
              ? `That is not the current passphrase. Wait ${Math.ceil(delay / 1000)} seconds before trying again.`
              : 'That is not the current passphrase.'
        } else {
          changeMessage.textContent = messageOf(error, 'The passphrase was not changed. Try again.')
        }
      } finally {
        changeButton.disabled = false
      }
    }
    const changeStatus = h('p', { class: 'notice', role: 'status' })

    this.show(
      {},
      this.bar('Settings', h('button', { type: 'button', onclick: () => this.showHome() }, 'Back')),
      h(
        'div',
        { class: 'page' },
        desktop !== null &&
          h(
            'div',
            { class: 'card' },
            h('h2', {}, 'This computer'),
            h('label', { for: 'rename' }, 'Name'),
            rename,
            h(
              'div',
              { class: 'row' },
              h(
                'button',
                {
                  type: 'button',
                  onclick: () =>
                    guarded(async () => {
                      await this.saveBook(withLabel(this.book(), desktop.desktopPublicKey, rename.value.trim()))
                      this.showSettings()
                    }),
                },
                'Save name',
              ),
              this.confirmButton('Forget this computer', 'Really forget it?', async () => {
                await this.client.sayGoodbye()
                const next = withoutDesktop(this.book(), desktop.desktopPublicKey)
                await this.saveBook(next)
                this.client.disconnect()
                const nextDesktop = activeDesktop(next)
                if (nextDesktop === null) {
                  this.showPair('That computer is forgotten. Pair another to continue.')
                } else {
                  this.client.connect(nextDesktop)
                  this.showHome()
                }
              }),
            ),
            h('p', { class: 'muted small' }, 'Forgetting tells your computer to remove this browser, and deletes its keys from here.'),
          ),
        desktop !== null &&
          h(
            'div',
            { class: 'card' },
            h('h2', {}, 'Safety words'),
            h('div', { class: 'phrase' }, deriveVerificationPhrase(publicKeyFor(desktop.secretKey), desktop.desktopPublicKey)),
            h(
              'p',
              { class: 'muted small' },
              'These should be the same words your computer shows for this browser. If they are not, forget this computer and pair again.',
            ),
            h('h2', {}, 'What this computer allows'),
            ...CAPABILITY_LABELS.map(([key, label]) =>
              h(
                'div',
                { class: 'row' },
                h('span', {}, label),
                h('span', { class: 'muted' }, this.client.state.capabilities[key] ? 'Allowed' : 'Not allowed'),
              ),
            ),
            h('p', { class: 'muted small' }, 'You allow these in Termpolis, Settings, Remote. This page can only show them.'),
          ),
        others.length > 0 &&
          h(
            'div',
            { class: 'card' },
            h('h2', {}, 'Switch computer'),
            h(
              'ul',
              { class: 'list' },
              ...others.map((d) =>
                h(
                  'li',
                  {},
                  h(
                    'button',
                    {
                      type: 'button',
                      class: 'item',
                      onclick: () =>
                        guarded(() => this.switchComputer(d.desktopPublicKey)),
                    },
                    h('span', { class: 'name' }, d.label),
                  ),
                ),
              ),
            ),
          ),
        h(
          'div',
          { class: 'card' },
          h('h2', {}, 'This browser'),
          h('p', { class: 'muted' }, `Shown to your computer as "${describeBrowser(this.env.userAgent)}".`),
          h('label', { for: 'autolock' }, 'Lock after no use for'),
          lockSelect,
          h(
            'div',
            { class: 'row' },
            h(
              'button',
              {
                type: 'button',
                onclick: () =>
                  guarded(async () => {
                    await this.saveBook(withAutoLock(this.book(), Number(lockSelect.value)))
                    this.idle.touch()
                    this.showSettings()
                  }),
              },
              'Save',
            ),
            h('button', { type: 'button', onclick: () => this.lock('Locked.') }, 'Lock now'),
            book.desktops.length < MAX_DESKTOPS &&
              h('button', { type: 'button', onclick: () => this.showPair() }, 'Pair another computer'),
          ),
        ),
        h(
          'form',
          {
            class: 'card',
            onsubmit: (event) => {
              event.preventDefault()
              void changePassphrase()
            },
          },
          h('h2', {}, 'Change passphrase'),
          h('label', { for: 'oldpass' }, 'Current passphrase'),
          oldPass,
          h('label', { for: 'changepass' }, 'New passphrase'),
          newPass,
          newStrength,
          h('label', { for: 'changeagain' }, 'Type the new one again'),
          newAgain,
          changeMessage,
          h('div', { class: 'row' }, changeButton),
          changeStatus,
          h(
            'p',
            { class: 'muted small' },
            'At least 8 characters; digits alone are fine. This browser keeps its pairings, so you do not pair again.',
          ),
        ),
        message,
        helpPanel(),
      ),
    )
  }
}
