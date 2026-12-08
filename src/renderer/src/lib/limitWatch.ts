// The usage-limit chooser's watch (§8, ask mode), the renderer's side. App.tsx's 2 s loop hands it
// each agent terminal Termpolis launched whose screen changed; main judges the screen beside its
// buffer (accounts:limit-look, limitLook.ts) with what it knows of the agent there: live or gone
// (R5), a turn taken or not (R4). This keeps the stop each terminal shows, records a new one against
// the account it hit, and decides what the user sees: the chooser in limit mode, or a one-line
// banner. Never for the conductor's terminal (R22, terminalAgent), and never for a swarm worker,
// whose stops go to the conductor (noteSwarmStop: item 8's seam).
//
// One prompt per stop: a stop is a terminal's limit (or menu) from the first look that shows it
// until the agent is seen at work or two looks in a row show no stop (as the swarm's reports,
// swarmStopReports.ts). A limit counts only once the agent took a turn since it was started: one
// before that is the old limit of a session resumed there, drawn again (R4), and it is remembered
// as the terminal's stop, so the turn after it, if it stops too, is a new one.
import { stopKind } from '../../../shared/agentStatusDetector'
import type { AgentStatusResult } from '../../../shared/agentStatusDetector'
import { limitKindOf, parseResetsAt, resetTextOf, stopKey, untilText } from '../../../shared/accountLimits'
import type { LimitKind, LimitLook } from '../../../shared/accountLimits'
import { ACCOUNT_AGENT_LABEL } from '../../../shared/agentAccounts'
import type { AccountAgent, AccountsView } from '../../../shared/agentAccounts'
import { refreshAccounts } from './accountsState'
import type { AccountsAPI, PaneNode, TerminalSession } from '../types'
import { READS_TO_CLEAR, noteWorkerStatus } from './swarmStopReports'
import type { StopOffer, SwarmWorker } from './swarmStopReports'
import { agentOfTerminal } from './accountsView'

/** A limit the chooser offers a way out of: the account that ran out, the terminals it stopped. */
export interface LimitContext {
  agent: AccountAgent
  /** The account that ran out, as main recorded the first terminal's; null when it knows none. */
  accountId: string | null
  /** The terminals it stopped, the dialog's own first. */
  terminals: string[]
  /** The CLI's own words. */
  words: string
  /** When it lifts, as the CLI said. */
  resetsAt: number | null
  kind: LimitKind
}

/** A one-line banner (§8.4): 'single', an agent with one account out of usage until its reset;
 *  'choose', the chooser couldn't open by itself (focus, or switched off) and opens from here;
 *  'menu', an agent waits on a menu, which only the user answers. */
export interface LimitBanner {
  id: string
  kind: 'single' | 'choose' | 'menu'
  ctx: LimitContext
}

/** What each terminal last showed: its stop's key, the start it showed under and whether the agent
 *  had taken a turn there, and how many looks in a row since showed no stop. */
const stops = new Map<string, { key: string; startAt: number | null; turned: boolean; clear: number }>()

export type LimitNote =
  | { kind: 'none' }
  | { kind: 'limit'; ctx: LimitContext }
  | { kind: 'menu'; ctx: LimitContext }

/**
 * What a look at a terminal of `agent` means: a new limit, a new menu, or nothing. Nothing counts
 * while the agent there is gone (R5) or isn't this terminal's agent, and no limit or menu before the
 * agent took a turn (R4).
 */
export function noteLook(terminalId: string, agent: AccountAgent, look: LimitLook, now: number): LimitNote {
  if (!look.live || look.agent !== agent) return { kind: 'none' }
  const kind = stopKind(look.status)
  const last = stops.get(terminalId)
  if (kind === null) {
    // It got going, or showed no stop for long enough: a stop after this is another one.
    if (last && (look.status.status === 'working' || ++last.clear >= READS_TO_CLEAR)) stops.delete(terminalId)
    return { kind: 'none' }
  }
  const key = stopKey(look.status.summary)
  if (last && last.key === key && last.startAt === look.startAt && (last.turned || !look.turned)) {
    last.clear = 0
    return { kind: 'none' }
  }
  stops.set(terminalId, { key, startAt: look.startAt, turned: look.turned, clear: 0 })
  if (!look.turned) return { kind: 'none' }
  const words = look.words ?? look.status.summary
  const reset = resetTextOf(look.status.summary)
  const ctx: LimitContext = {
    agent,
    accountId: look.byHand ? null : look.accountId,
    terminals: [terminalId],
    words,
    resetsAt: reset === null ? null : parseResetsAt(reset, now),
    kind: limitKindOf(words),
  }
  return kind === 'limit' ? { kind: 'limit', ctx } : { kind: 'menu', ctx }
}

/** Terminals whose agent asks for a sign-in that ran out during a turn (1.64.7), with how many looks in a row
 *  since showed none: one sign-in offer per time it runs out. */
const signIns = new Map<string, { clear: number }>()

/** Is this look a sign-in that ran out, new since the last offer for this terminal? Main's look says it only
 *  for a live agent on a turn (limitLook.ts signInSince); a terminal whose account was changed by hand, or that
 *  main put on no account, has no account to sign in again. */
export function noteSignIn(terminalId: string, look: LimitLook): boolean {
  const last = signIns.get(terminalId)
  if (!look.signIn || !look.live || !look.accountId || look.byHand) {
    if (last && (look.status.status === 'working' || ++last.clear >= READS_TO_CLEAR)) signIns.delete(terminalId)
    return false
  }
  if (last) {
    last.clear = 0
    return false
  }
  signIns.set(terminalId, { clear: 0 })
  return true
}

/** Terminals closed since the last tick: their stops go with them. */
export function pruneStops(open: ReadonlySet<string>): void {
  for (const id of signIns.keys()) if (!open.has(id)) signIns.delete(id)
  for (const id of stops.keys()) if (!open.has(id)) stops.delete(id)
  for (const id of unsure.keys()) if (!open.has(id)) unsure.delete(id)
}

/** How many more looks a still screen gets (2 s apart) while main has not counted a stop on it: main's word on the
 *  agent can change while the screen the loop keys on does not. Main judges its own parse of the screen, which can
 *  trail the output the loop reads, so the limit may show there only a look later; the prompt that led to the stop
 *  is a turn from the Enter, and a start main had not yet seen is recorded as the shell echoes the line, both
 *  possibly after the limit was drawn. A loop that judged that screen only once never opened the chooser (Windows
 *  CI, Codex, 2026-11-07). A new screen starts the count again. */
export const UNSETTLED_LOOKS = 10
const unsure = new Map<string, { screen: string | undefined; n: number }>()

/** Is this look, of a screen main counted no stop on, one to take again on the next tick, though the screen stays
 *  the same? */
function unsettled(terminalId: string, look: LimitLook, screen: string | undefined): boolean {
  if (stopKind(look.status) !== null && look.live && look.turned) {
    unsure.delete(terminalId)
    return false
  }
  const last = unsure.get(terminalId)
  const n = last && last.screen === screen ? last.n + 1 : 1
  unsure.set(terminalId, { screen, n })
  return n <= UNSETTLED_LOOKS
}

/** A banner's terminals that no longer show the stop it is about (the agent is at work again, or the
 *  limit lifted, or the terminal closed) leave it, and a banner with none left goes: it would still say
 *  "out of usage" of an agent that is working. */
export function pruneBanners(s: { limitBanners: readonly LimitBanner[]; showLimitBanner: (b: LimitBanner) => void; dismissLimitBanner: (id: string) => void }): void {
  for (const b of s.limitBanners) {
    const left = b.ctx.terminals.filter((id) => stops.has(id))
    if (left.length === b.ctx.terminals.length) continue
    if (left.length === 0) s.dismissLimitBanner(b.id)
    else s.showLimitBanner({ ...b, ctx: { ...b.ctx, terminals: left } })
  }
}

/** The chooser gives up a terminal that closed, or that runs another agent now: its card was on
 *  that pane, so the chooser moves on to the limit's next terminal, or closes. */
export function pruneChooser(s: { accountSwitch: ShowStore['accountSwitch']; terminals: readonly TerminalSession[]; leaveLimitChooser: (terminalId: string) => void }): void {
  const limit = s.accountSwitch?.limit
  if (!limit) return
  for (const id of limit.terminals) {
    const t = s.terminals.find((x) => x.id === id)
    if (agentOfTerminal(t) !== limit.agent) s.leaveLimitChooser(id)
  }
}

export function _resetLimitWatchForTest(): void {
  signIns.clear()
  stops.clear()
  unsure.clear()
  swarmOffer = null
}

// ── What the user sees ────────────────────────────────────────────────────────────────

/** `more` joined to `terminals`, each terminal once. */
const withTerminals = (terminals: readonly string[], more: readonly string[]): string[] => [...terminals, ...more.filter((id) => !terminals.includes(id))]

/** Two prompts about the same account of the same agent are one (R22): grouped by account. */
export function sameGroup(a: LimitContext, b: LimitContext): boolean {
  return a.agent === b.agent && a.accountId === b.accountId
}

export type LimitAction =
  /** Nothing shows: the one-account banner was hidden for good. */
  | { kind: 'nothing' }
  /** A banner, new, or one the stop joined. */
  | { kind: 'banner'; banner: LimitBanner }
  /** The stop joined the chooser already open for its account. */
  | { kind: 'join' }
  /** The chooser opens, in limit mode. */
  | { kind: 'open'; ctx: LimitContext }

export interface DecideEnv {
  view: AccountsView | null
  /** The switch dialog is open, and for which limit, if it was opened for one. */
  dialog: { limit?: LimitContext } | null
  banners: readonly LimitBanner[]
  /** The stopped terminal is on screen: its card shows there (it takes no key, so nothing else
   *  needs to hold for it). */
  mayOpen: boolean
  newId: () => string
}

/**
 * Where a new stop goes (§8.4). With no account registered at all, nowhere: a user who never added
 * one sees v1.54.0 as it was (D13). A menu: its banner. A limit of an agent with one account (or
 * none, while another agent has some): the one-line banner, unless hidden. Else it joins a prompt
 * open for the same account; or the chooser opens, when it is on, the focus rules allow it, and no
 * other dialog is open; or a banner opens it later.
 */
export function decideLimit(note: Exclude<LimitNote, { kind: 'none' }>, env: DecideEnv): LimitAction {
  const banner = (kind: LimitBanner['kind'], ctx: LimitContext): LimitAction => ({ kind: 'banner', banner: { id: env.newId(), kind, ctx } })
  if (!env.view || env.view.accounts.length === 0) return { kind: 'nothing' }
  if (note.kind === 'menu') return banner('menu', note.ctx)
  const ctx = note.ctx
  const accounts = env.view.accounts.filter((r) => r.agent === ctx.agent)
  if (accounts.length <= 1) {
    if (env.view.hidden.limitBanner) return { kind: 'nothing' }
    // One line for the agent's account, however many terminals ran out on it, or ran out again.
    const same = env.banners.find((b) => b.kind === 'single' && sameGroup(b.ctx, ctx))
    return same ? { kind: 'banner', banner: { ...same, ctx: { ...ctx, terminals: withTerminals(same.ctx.terminals, ctx.terminals) } } } : banner('single', ctx)
  }
  if (env.dialog?.limit && sameGroup(env.dialog.limit, ctx)) return { kind: 'join' }
  const waiting = env.banners.find((b) => b.kind === 'choose' && sameGroup(b.ctx, ctx))
  if (waiting) return { kind: 'banner', banner: { ...waiting, ctx: { ...waiting.ctx, terminals: withTerminals(waiting.ctx.terminals, ctx.terminals) } } }
  if (!env.view.chooser || !env.mayOpen || env.dialog) return banner('choose', ctx)
  return { kind: 'open', ctx }
}

// ── Where the stopped terminal is ─────────────────────────────────────────────────────

function paneIds(node: PaneNode | null): string[] {
  if (!node) return []
  return node.type === 'terminal' ? [node.terminalId] : [...paneIds(node.children[0]), ...paneIds(node.children[1])]
}

/** Is the terminal on screen: its tab the active one, or a pane of the split, and Settings not over
 *  them all? */
export function isTerminalVisible(
  s: { terminals: readonly TerminalSession[]; viewMode: 'tabs' | 'split'; activeTerminalId: string | null; paneTree: PaneNode | null; showSettings: boolean },
  terminalId: string,
): boolean {
  const t = s.terminals.find((x) => x.id === terminalId)
  if (!t || t.hidden || s.showSettings) return false
  return s.viewMode === 'split' ? paneIds(s.paneTree).includes(terminalId) : s.activeTerminalId === terminalId
}

// ── A banner's words ──────────────────────────────────────────────────────────────────

/** What a banner says, and the account it is about. */
export function bannerText(b: LimitBanner, view: AccountsView | null, terminals: readonly TerminalSession[], now: number): string {
  const name = ACCOUNT_AGENT_LABEL[b.ctx.agent]
  if (b.kind === 'menu') {
    const where = terminals.find((t) => t.id === b.ctx.terminals[0])?.name
    return `${name} is waiting on a menu${where ? ` in ${where}` : ''}: answer it there.`
  }
  if (b.kind === 'single') {
    const until = untilText(b.ctx.resetsAt, now)
    return `${name} is out of usage${until ? ` ${until}` : ''}.`
  }
  const label = view?.accounts.find((r) => r.id === b.ctx.accountId)?.label
  const on = label ? ` on ${label}` : ''
  const n = b.ctx.terminals.length
  return n > 1 ? `${n} ${name} terminals ran out of usage${on}.` : `${name} ran out of usage${on}.`
}

/** What showLimit reads and changes in the store. */
export interface ShowStore {
  accountsView: AccountsView | null
  accountSwitch: { terminalId: string; limit?: LimitContext } | null
  limitBanners: LimitBanner[]
  terminals: TerminalSession[]
  viewMode: 'tabs' | 'split'
  activeTerminalId: string | null
  paneTree: PaneNode | null
  showSettings: boolean
  openLimitChooser: (ctx: LimitContext) => void
  joinLimitChooser: (terminalId: string) => void
  showLimitBanner: (banner: LimitBanner) => void
  dismissLimitBanner: (id: string) => void
}

export interface ShowDeps {
  store: () => ShowStore
  /** The window has the focus (document.hasFocus()). */
  focused: () => boolean
  now: () => number
  newId: () => string
  /** An OS notification: a stop the window didn't show while it wasn't focused. Its click brings
   *  the chooser up. */
  notify: (title: string, body: string, onClick: () => void) => void
}

/** A new stop, shown as decideLimit says: the chooser's card on the stopped terminal's pane, opened
 *  or joined, or a banner; and, while the window is elsewhere, an OS notification that brings it up.
 *  The card never takes a key or the focus (§2.6), so it opens on a pane on screen whatever the
 *  user is doing; a pane out of view gets a banner that shows it. */
export function showLimit(note: Exclude<LimitNote, { kind: 'none' }>, deps: ShowDeps): void {
  const s = deps.store()
  const now = deps.now()
  const visible = isTerminalVisible(s, note.ctx.terminals[0])
  const action = decideLimit(note, { view: s.accountsView, dialog: s.accountSwitch, banners: s.limitBanners, mayOpen: visible, newId: deps.newId })
  if (action.kind === 'join') return s.joinLimitChooser(note.ctx.terminals[0])
  if (action.kind === 'open') {
    s.openLimitChooser(action.ctx)
    if (!deps.focused()) deps.notify(`${ACCOUNT_AGENT_LABEL[note.ctx.agent]} ran out of usage`, bannerText({ id: '', kind: 'choose', ctx: action.ctx }, s.accountsView, s.terminals, now), () => undefined)
    return
  }
  if (action.kind === 'nothing') return
  const fresh = !s.limitBanners.some((b) => b.id === action.banner.id)
  s.showLimitBanner(action.banner)
  if (action.banner.kind !== 'choose' || !fresh || deps.focused()) return
  const id = action.banner.id
  deps.notify(`${ACCOUNT_AGENT_LABEL[note.ctx.agent]} ran out of usage`, bannerText(action.banner, s.accountsView, s.terminals, now), () => {
    const later = deps.store()
    const banner = later.limitBanners.find((b) => b.id === id) ?? action.banner
    later.dismissLimitBanner(id)
    later.openLimitChooser(banner.ctx)
  })
}

/** The OS notification, where the window can show one. Clicking it brings the window forward. */
export function osNotify(title: string, body: string, onClick: () => void): void {
  if (typeof Notification === 'undefined') return
  try {
    const n = new Notification(title, { body })
    n.onclick = () => {
      window.focus()
      onClick()
    }
  } catch { /* the banner is there */ }
}

// ── Swarm workers: item 8's seam ──────────────────────────────────────────────────────

/** The swarm restart offer (item 8, §9, swarmRestart.ts): given a worker's new usage limit, it
 *  offers to restart the worker on another account, and returns true when it took the stop over
 *  (the offer tells the conductor to wait). With none installed, or one that declines, the stop
 *  goes to the conductor as v1.54.0 sends it. */
export type SwarmStopOffer = StopOffer

let swarmOffer: SwarmStopOffer | null = null

export function setSwarmStopOffer(offer: SwarmStopOffer | null): void {
  swarmOffer = offer
}

/** A swarm worker's status, from the swarm's 5 s loop: the chooser never opens for a worker. A new
 *  limit, once per stop, goes to the restart offer when one is installed and takes it; else, with
 *  every other stop, to the conductor, as v1.54.0 sends it (swarmStopReports.ts). `words` reads
 *  the CLI's own words for it off the screen. */
export async function noteSwarmStop(worker: SwarmWorker, result: AgentStatusResult, words?: () => string | null): Promise<void> {
  await noteWorkerStatus(worker, result, swarmOffer ?? undefined, words)
}

// ── The look, and what follows it ─────────────────────────────────────────────────────

export interface WatchDeps {
  accounts: Pick<AccountsAPI, 'limitLook' | 'noteLimit'> & Partial<Pick<AccountsAPI, 'list'>>
  now: () => number
  /** What follows a new stop: its record against the account, and what the user sees. */
  onLimit: (note: Exclude<LimitNote, { kind: 'none' }>) => void
  /** The screen the loop judged (its key): a new one starts the count of looks again (UNSETTLED_LOOKS). */
  screen?: string
  /** A sign-in that ran out during a turn, once per time (noteSignIn): the account to sign in again. */
  onSignIn?: (terminalId: string, accountId: string) => boolean | void
}

/**
 * Looks at one agent terminal whose screen changed, for the 2 s loop: main's judgement of it, then
 * a new stop recorded against the account it hit (with the sign-in's email, R23) and handed on.
 * Whether main answered: false for a look that failed, which is the next tick's to try (the loop
 * then judges the unchanged screen again instead of passing it by).
 */
export async function watchTerminal(terminalId: string, agent: AccountAgent, view: AccountsView | null, deps: WatchDeps): Promise<boolean> {
  let look: LimitLook
  try {
    const res = await deps.accounts.limitLook(terminalId)
    if (!res.success) return false
    look = res.data
  } catch {
    return false
  }
  // An offer that was not made (another sheet or dialog open, a switch running) is forgotten, and the same still
  // screen is looked at again on the next tick: it is still the user's to be offered.
  let again = false
  if (look.agent === agent && noteSignIn(terminalId, look) && look.accountId && deps.onSignIn?.(terminalId, look.accountId) === false) {
    signIns.delete(terminalId)
    again = true
  }
  const note = noteLook(terminalId, agent, look, deps.now())
  if (note.kind === 'none') return !again && !unsettled(terminalId, look, deps.screen)
  unsure.delete(terminalId)
  const row = note.ctx.accountId ? view?.accounts.find((r) => r.id === note.ctx.accountId) : undefined
  if (note.kind === 'limit' && row) {
    const email = row.lastEmail ?? (agent === 'agy' ? row.email : undefined)
    const limit = { text: note.ctx.words, resetsAt: note.ctx.resetsAt, scope: note.ctx.kind.scope, window: note.ctx.kind.window, ...(email ? { email } : {}) }
    try {
      await deps.accounts.noteLimit(row.id, limit)
      // The view the next chooser reads now holds what main just recorded: the account that ran out is
      // no way out of the next stop.
      if (deps.accounts.list) await refreshAccounts({ list: deps.accounts.list })
    } catch { /* the chooser still opens */ }
  }
  deps.onLimit(note)
  return true
}
