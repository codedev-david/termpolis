// HOLD-C R8 option (b), the lead's condition 5: zsh-autosuggestions, the plugin that draws the rest of a line from the history after the
// cursor (POSTDISPLAY, dim), on a real PTY in a real zsh with Termpolis's integration, and the real switch engine switching a mock Claude
// Code there twice over: the buffer mark (shellIntegration.ts, ZLE's CURSOR and #BUFFER before each redraw) is zsh's word that the line
// ends at the cursor, so the suggestion no longer stops the switch. With the plugin's default config, a custom highlight style and its
// async mode. Real text after the cursor is still refused; a zsh with no buffer mark (no add-zle-hook-widget: before 5.3) still refuses
// the suggestion, as 'after-cursor'; a line-pre-redraw widget of the person's own still runs beside the mark's (condition 2).
// The plugin is a clone at a pinned commit (real-pty-shells.yml: v0.7.1, e52ee8ca), named by TERMPOLIS_ZSH_AUTOSUGGEST; where the
// workflow says it is there (TERMPOLIS_ZSH_AUTOSUGGEST_REQUIRED) and it is not, the file fails, never skips.
import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { ACCOUNT_IDS, chooserShimEnv, makeChooserHome, readMockLog, removeChooserHome, seedRegistry, setMockControl } from '../../e2e/helpers/chooserFixture'
import type { ChooserHome, MockEvent } from '../../e2e/helpers/chooserFixture'
import { RealTerminal, cleanEnv, loadPty, prependPath, shellsHere, sleep } from './_realPty'
import type { PtyModule, ShellSpec } from './_realPty'
import { accountEnv, accountLine } from '../../src/shared/agentAccounts'
import type { AgentAccount } from '../../src/shared/agentAccounts'
import { atIdleBox, runAccountSwitch as runAccountSwitchRaw } from '../../src/main/accountSwitch'
import type { AgentStartRecord, SwitchIO } from '../../src/main/accountSwitch'
import { lookForLimit, noteEnteredLine } from '../../src/main/limitLook'
import type { LiveStart } from '../../src/main/limitLook'
import { carryTranscript, findTranscript } from '../../src/main/accountCarry'
import { parseAccountsDoc } from '../../src/main/agentAccounts'
import { stopKind } from '../../src/shared/agentStatusDetector'
import { AGENT_CLAIM, arm, holderOf, proofViewOf } from './_switchTerminal'
import { promptRule } from '../../src/main/switchGate'
import { BUF_MARK_HEAD } from '../../src/main/shellIntegration'

const runAccountSwitch: typeof runAccountSwitchRaw = (req, ctx) => runAccountSwitchRaw(req, { ...ctx, io: arm(ctx.io) })

const PLUGIN = process.env.TERMPOLIS_ZSH_AUTOSUGGEST ?? ''
const REQUIRED = process.env.TERMPOLIS_ZSH_AUTOSUGGEST_REQUIRED === '1'
const pluginFile = PLUGIN ? join(PLUGIN, 'zsh-autosuggestions.zsh') : ''
const havePlugin = pluginFile !== '' && existsSync(pluginFile)
const pty = loadPty()
const zsh: ShellSpec | undefined = pty ? shellsHere().find((s) => s.shellType === 'zsh') : undefined

const homes: ChooserHome[] = []
const terminals: RealTerminal[] = []
const scratch: string[] = []
afterEach(() => {
  for (const t of terminals.splice(0)) t.kill()
  for (const h of homes.splice(0)) removeChooserHome(h)
  for (const d of scratch.splice(0)) rmSync(d, { recursive: true, force: true })
})

const SESSION = '3f2a9c1e-5b7d-4e8f-a012-3456789abcde'
const ID = 'T'
/** What the seeded history has after each line the switch types: drawn only as a suggestion, as it is never run. */
const TAIL = ' ; echo zz-seeded-tail'

it('has the plugin wherever the workflow says it is there', () => {
  if (REQUIRED) {
    expect(zsh, 'no zsh on this machine').toBeDefined()
    expect(havePlugin, `zsh-autosuggestions is not at ${PLUGIN || '(TERMPOLIS_ZSH_AUTOSUGGEST unset)'}`).toBe(true)
  }
})

function world(): { h: ChooserHome; A: AgentAccount; B: AgentAccount } {
  const h = makeChooserHome()
  homes.push(h)
  const userData = mkdtempSync(join(tmpdir(), 'termpolis-autosuggest-userdata-'))
  scratch.push(userData)
  seedRegistry(userData, h)
  const doc = parseAccountsDoc(JSON.parse(readFileSync(join(userData, 'agent-accounts.json'), 'utf8')))
  const byId = (id: string): AgentAccount => {
    const a = doc.file.accounts.find((x) => x.id === id)
    if (!a) throw new Error(`the seeded registry lost ${id}`)
    return a
  }
  return { h, A: byId(ACCOUNT_IDS.claudeMain), B: byId(ACCOUNT_IDS.claudeSide) }
}

/** The line the switch types to start Claude Code again on `to`, resuming SESSION. */
function lineTo(to: AgentAccount): string {
  const built = accountLine('posix', accountEnv(to, 'claude'), `claude --resume ${SESSION}`)
  if ('refused' in built) throw new Error(built.refused)
  return built.line
}

type Variant = 'default' | 'style' | 'async'

/** The person's ~/.zshrc: a history seeded with each line the switch will type and more after it, the plugin, and the variant's config.
 *  `userRedraw` adds a line-pre-redraw widget of the person's own, defined the plain way (zle -N), before Termpolis's file adds its own. */
function zshrc(h: ChooserHome, lines: string[], o: { variant: Variant; userRedraw?: boolean; noHookWidget?: boolean }): void {
  writeFileSync(join(h.home, '.zsh_history'), [...lines.map((l) => l + TAIL), 'echo seeded-history-line', ''].join('\n'))
  const rc = [
    'HISTFILE="$HOME/.zsh_history"; HISTSIZE=1000; SAVEHIST=1000',
    ...(o.variant === 'style' ? ["ZSH_AUTOSUGGEST_HIGHLIGHT_STYLE='fg=magenta,bold,underline'"] : []),
    ...(o.variant === 'async' ? ['ZSH_AUTOSUGGEST_USE_ASYNC=1'] : []),
    `source ${JSON.stringify(pluginFile)}`,
    ...(o.userRedraw ? ['function __user_redraw { builtin print -rn -- r >>"$HOME/redraw.log"; }', 'builtin zle -N zle-line-pre-redraw __user_redraw'] : []),
    // A zsh without add-zle-hook-widget (before 5.3) adds no buffer mark: its autoload finds this one, which adds nothing.
    ...(o.noHookWidget ? ['function add-zle-hook-widget { return 1; }'] : []),
    '',
  ]
  writeFileSync(join(h.home, '.zshrc'), rc.join('\n'))
}

async function openZsh(h: ChooserHome): Promise<RealTerminal> {
  const shim = chooserShimEnv()
  const env = prependPath(shim.TERMPOLIS_TEST_SHIM_DIR, cleanEnv({ TERMPOLIS_TEST_AGENT_HOME: h.home, HOME: h.home, USERPROFILE: h.home, TERMPOLIS_LIMIT_CHOOSER: '1' }))
  const t = new RealTerminal(pty as PtyModule, zsh!, { cwd: h.project, env })
  terminals.push(t)
  await t.until(() => t.total > 0, 30_000, 'zsh to start')
  await quiet(t)
  return t
}

async function quiet(t: RealTerminal): Promise<void> {
  let last = -1
  while (last !== t.total) {
    last = t.total
    await sleep(700)
  }
}

const debug = (t: RealTerminal): string => `${t.screen()}\n---- raw tail ----\n${JSON.stringify(t.raw.slice(-800))}\n---- trace ----\n${t.trace.slice(-50).join('\n')}`
const eventsOf = (h: ChooserHome, agent: MockEvent['agent']): MockEvent[] => readMockLog(h).filter((e) => e.agent === agent)
const running = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM' }
}
/** As accountsChooserE2eMock.test.ts's: the shell is alone once no mock agent started in this home still runs. */
function ioOf(t: RealTerminal, h: ChooserHome, writes: string[]): SwitchIO {
  const alone = (): boolean => !readMockLog(h).some((e) => e.event === 'start' && typeof e.pid === 'number' && running(e.pid))
  return { ...t.io(writes), shellAlone: async () => alone(), inputHolder: async () => holderOf(alone()), agentProof: () => proofViewOf([AGENT_CLAIM]) }
}

/** Watches the screen while a switch runs: whether the seeded tail was ever drawn (the suggestion was there to be read). */
function watchTail(t: RealTerminal): { seen: () => boolean; stop: () => void } {
  let seen = false
  const timer = setInterval(() => { if (t.screen().replace(/\n/g, '').includes('zz-seeded-tail')) seen = true }, 40)
  return { seen: () => seen, stop: () => clearInterval(timer) }
}

/** Starts Claude Code on A, has it hit its limit, and returns the start. */
async function startAtLimit(t: RealTerminal, h: ChooserHome, A: AgentAccount): Promise<LiveStart> {
  const built = accountLine('posix', accountEnv(A, 'claude'), `claude --session-id ${SESSION}`)
  if ('refused' in built) throw new Error(built.refused)
  const start: LiveStart = { at: t.total, commands: [built.line], agent: 'claude', time: Date.now() }
  t.write(built.line + '\r')
  await t.until(() => atIdleBox(t.io(), ID) !== null, 30_000, 'the mock Claude Code box')
  setMockControl(h, { redrawLimit: true })
  await hitLimit(t, start, 'please hit the limit')
  return start
}

async function hitLimit(t: RealTerminal, start: LiveStart, text: string): Promise<void> {
  noteEnteredLine(t.io(), ID, start, text, t.total, Date.now())
  t.write(text + '\r')
  const end = Date.now() + 30_000
  let seen = lookForLimit(t.io(), ID, start, Date.now())
  while (stopKind(seen.status) !== 'limit' && Date.now() < end) {
    await sleep(250)
    seen = lookForLimit(t.io(), ID, start, Date.now())
  }
  expect(stopKind(seen.status), debug(t)).toBe('limit')
}

/** One switch, from `from` to `to`, carrying the transcript; what the gate typed is kept in `writes`. */
function switchTo(t: RealTerminal, h: ChooserHome, from: AgentAccount, to: AgentAccount, start: LiveStart, writes: string[], onRecord: (r: { start: AgentStartRecord }) => void) {
  const dir = (a: AgentAccount): string => join(a.profile ?? join(h.home, '.claude'), 'projects')
  return runAccountSwitch({ terminalId: ID, targetId: to.id, shellType: 'zsh' }, {
    io: ioOf(t, h, writes), target: to, agent: 'claude', source: from, start, sessionId: SESSION,
    hasTranscript: (id) => findTranscript([dir(from), dir(to)], id) !== null,
    carry: (id) => {
      const r = carryTranscript([dir(from)], dir(to), id, Date.now())
      return r.kind === 'carried' ? { carried: true, ...(r.kept ? { kept: r.kept } : {}) } : { carried: false }
    },
    newSessionId: () => randomUUID(),
    record: (r) => onRecord(r),
  })
}

describe.skipIf(!zsh || !havePlugin)('zsh-autosuggestions on a real PTY: the buffer mark lets the switch through a suggestion', () => {
  for (const variant of ['default', 'style', 'async'] as const) {
    it(`${variant}: two switches in a row, each typed under a suggestion from the history, both switch`, async () => {
      const { h, A, B } = world()
      zshrc(h, [lineTo(B), lineTo(A)], { variant, userRedraw: variant === 'default' })
      const t = await openZsh(h)
      const start = await startAtLimit(t, h, A)

      const tail = watchTail(t)
      const writes: string[] = []
      let recorded: { start: AgentStartRecord } | null = null
      const first = await switchTo(t, h, A, B, start, writes, (r) => { recorded = r })
      tail.stop()
      expect(first, debug(t)).toMatchObject({ kind: 'switched', resumed: true, sessionId: SESSION })
      // The suggestion was on the screen as the gate typed, and its words reached no line: the line run was exactly the one typed.
      expect(tail.seen(), debug(t)).toBe(true)
      expect(writes.join(''), debug(t)).toContain(lineTo(B))
      expect(writes.join('')).not.toContain('zz-seeded-tail')
      expect(t.raw).toContain(BUF_MARK_HEAD)
      expect(t.screen()).toContain(`resumed ${SESSION.slice(0, 8)} on .claude-b`)

      // The second switch, back to the first account, from the session the first one resumed.
      const start2: LiveStart = { ...recorded!.start, agent: 'claude', time: Date.now() } as LiveStart
      await t.until(() => atIdleBox(t.io(), ID) !== null, 30_000, 'the resumed Claude Code box')
      await hitLimit(t, start2, 'hit it again')
      const tail2 = watchTail(t)
      const writes2: string[] = []
      const second = await switchTo(t, h, B, A, start2, writes2, () => undefined)
      tail2.stop()
      expect(second, debug(t)).toMatchObject({ kind: 'switched', resumed: true, sessionId: SESSION })
      expect(tail2.seen(), debug(t)).toBe(true)
      expect(writes2.join(''), debug(t)).toContain(lineTo(A))

      const log = eventsOf(h, 'claude')
      expect(log.filter((e) => e.event === 'start').map((e) => e.profile)).toEqual(['(default)', '.claude-b', '(default)'])
      expect(log.filter((e) => e.event === 'line').map((e) => e.text)).toEqual(['please hit the limit', '/exit', 'hit it again', '/exit'])
      expect(log.filter((e) => e.event === 'key')).toEqual([])
      // Condition 2: the person's own line-pre-redraw widget ran all along, beside the buffer mark's.
      if (variant === 'default') {
        const log2 = join(h.home, 'redraw.log')
        expect(existsSync(log2) && statSync(log2).size > 10, 'the person\'s line-pre-redraw widget never ran').toBe(true)
      }
    }, 240_000)
  }

  it('text after the cursor that is the line\'s own is still refused; a suggestion passes only on the buffer mark', async () => {
    const { h } = world()
    zshrc(h, [], { variant: 'default', userRedraw: true })
    const t = await openZsh(h)
    const io = (): SwitchIO => t.io()
    // A suggestion: 'echo seeded' with '-history-line' drawn after it, from the history.
    let at = t.total
    t.write('echo seeded')
    await quiet(t)
    expect(t.screen(), debug(t)).toContain('echo seeded-history-line')
    expect(promptRule(io(), ID, 0, 'echo seeded', at), debug(t)).toBeNull()
    // Without a mark printed since the key (typedAt past it), the same screen is refused, as before.
    expect(promptRule(io(), ID, 0, 'echo seeded', t.total + 1), debug(t)).toBe('after-cursor')
    expect(promptRule(io(), ID, 0, 'echo seede', at), debug(t)).toBe('screen-mismatch')
    // Real text after the cursor: typed, then the cursor moved back over five of its characters (Ctrl+B, backward-char).
    t.write('\x05\x15')
    await quiet(t)
    t.write('echo real-after-text')
    await quiet(t)
    at = t.total
    t.write('\x02'.repeat(5))
    await quiet(t)
    expect(promptRule(io(), ID, 0, 'echo real-after', at), debug(t)).toBe('screen-mismatch')
    expect(promptRule(io(), ID, 0, 'echo real-after-text', at), debug(t)).toBe('screen-mismatch')
    expect(existsSync(join(h.home, 'redraw.log')), 'the person\'s line-pre-redraw widget never ran').toBe(true)
  }, 120_000)

  it('a zsh with no buffer mark (no add-zle-hook-widget) still refuses the suggestion, as after-cursor, and types no line', async () => {
    const { h, A, B } = world()
    zshrc(h, [lineTo(B)], { variant: 'default', noHookWidget: true })
    const t = await openZsh(h)
    const start = await startAtLimit(t, h, A)
    const tail = watchTail(t)
    const writes: string[] = []
    const outcome = await switchTo(t, h, A, B, start, writes, () => undefined)
    tail.stop()
    expect(t.raw).not.toContain(BUF_MARK_HEAD)
    expect(tail.seen(), debug(t)).toBe(true)
    expect(outcome, debug(t)).toMatchObject({ refusal: 'after-cursor' })
    expect(writes.join('')).not.toContain(lineTo(B))
    expect(eventsOf(h, 'claude').filter((e) => e.event === 'start')).toHaveLength(1)
  }, 240_000)
})
