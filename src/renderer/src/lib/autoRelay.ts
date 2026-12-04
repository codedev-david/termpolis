// AUTORELAY (1.63.6): the automatic fresh session. When main says a Claude session holds RELAY_CONTEXT_TOKENS of context
// at a clean turn end (or Claude has just compacted it), the relay runs by itself, with no button:
//
//   ready      the account's Claude profile has Termpolis's memory hook; without it there is no relay, and the badge
//              says why. Nothing ever types the note into Claude.
//   waiting    a clean point: Claude's turn has ended, no background work (shells, agents, monitors, workflows) is
//              open, nothing is queued, and the user is not typing. Unknown counts as busy.
//   countdown  10 s on the badge. "Not now" or any key in the pane cancels it; main sends a session's context
//              trigger once, so only a compaction or a new session offers it again.
//   writing    Claude writes the handoff note and prints its id (lib/relay.ts requestHandoff). A note over the limit
//              is asked for once more, shorter; main never cuts one.
//   switching  main makes the note pending under a nonce; once the turn that wrote it has ended, Claude is quit and
//              the new session starts with the nonce in its environment (lib/relay.ts launchFromHandoff).
//   verifying  the receipt from the new session's own transcript: the note and its end marker delivered at
//              SessionStart, and its first turn begun.
//   done       the badge names the handoff used and offers Go back (claude --resume <old session>).
//   failed     a plain reason and Retry. Before the quit the old session keeps running; after it, Go back resumes it.
//
// The run belongs to the terminal, not to the pane: the pane remounts (a view toggle, Settings) while a relay runs, so
// its state lives here and the pane only draws it.

import type { ModelCatalog } from './modelCatalog'
import type { ClaudeModelWord } from '../../../shared/taskRouter'
import type { ShellFamily } from '../../../shared/agentAccounts'
import type { RelayProbe, RelayReady, RelayPrepareResult, RelayReceipt } from '../types'
import { requestHandoff, launchFromHandoff, resumeOld, SHORTEN_PROMPT, type RelayIO, type RelayResult } from './relay'

export const COUNTDOWN_S = 10
export const CLEAN_POLL_MS = 3_000
/** A key pressed this recently means the user is typing. */
export const TYPING_QUIET_MS = 3_000
/** How long the turn that wrote the note gets to end. */
export const SETTLE_WAIT_MS = 120_000
/** How long the offer waits for a clean point before it gives up quietly (it comes back a depth band later). */
export const OFFER_WAIT_MS = 30 * 60_000
export const RECEIPT_WAIT_MS = 90_000
export const RECEIPT_POLL_MS = 1_000
export const AUTO_RELAY_KEY = 'termpolis.agent.autoRelay'

/** Settings ▸ Token Savings ▸ Automatic fresh session: on unless the user turned it off. */
export function autoRelayOn(): boolean {
  try { return localStorage.getItem(AUTO_RELAY_KEY) !== 'off' } catch { return true }
}

export function setAutoRelayOn(on: boolean): void {
  try { localStorage.setItem(AUTO_RELAY_KEY, on ? 'on' : 'off') } catch { /* the default stays */ }
}

export type RelayView =
  | { phase: 'not-ready'; reason: string }
  | { phase: 'waiting'; why: string }
  | { phase: 'countdown'; secondsLeft: number }
  | { phase: 'writing' }
  | { phase: 'switching'; id: string }
  | { phase: 'verifying'; id: string }
  /** `resume.id` is the handoff used; Go back resumes `resume.oldSessionId`. */
  | { phase: 'done'; resume: RelayResume }
  /** `resume`: the old session was quit, so Retry relaunches from the same note and Go back resumes it. `from`
   *  'go-back': Go back itself failed, and the badge offers it again (the fresh session keeps running). */
  | { phase: 'failed'; reason: string; resume: RelayResume | null; from: 'relay' | 'go-back' }
  | { phase: 'going-back' }
  | { phase: 'back' }

export interface RelayResume { id: string; oldSessionId: string; askedAt: number }

export interface RelayApi {
  relayReady?: (accountId?: string) => Promise<RelayReady>
  relayBusy?: (terminalId: string) => Promise<RelayProbe>
  relayPrepare?: (terminalId: string, memoryId: string, oldSessionId: string | null, askedAt: number) => Promise<RelayPrepareResult>
  relayReceipt?: (terminalId: string, nonce: string) => Promise<RelayReceipt>
  relayCancel?: (terminalId: string, reason: string) => Promise<void>
}

type Held = RelayResult | { refused: string }

export interface AutoRelayDeps {
  terminalId: string
  accountId?: string
  /** The pane's shell, for the nonce line; null for one the line can't be typed into. */
  family: ShellFamily | null
  api: RelayApi
  /** The terminal's IO: write, sleep and now are used directly; the rest by lib/relay.ts. */
  io: RelayIO & { now: () => number }
  /** Runs the quit and launch under the terminal's relaunch lock. */
  hold: (fn: (write: (data: string) => void) => Promise<RelayResult>) => Promise<Held>
  model: ClaudeModelWord | null
  catalog: ModelCatalog | null | undefined
  launchCommand: string | null | undefined
  /** When the user last pressed a key in this pane. */
  keyAt: () => number
  /** The user's unsent input line in this pane. */
  draft: () => string
  /** Not now. */
  cancelled: () => boolean
  view: (v: RelayView) => void
  /** False for Retry: the user asked, so there is no countdown. */
  countdown: boolean
  /** Retry after the quit: launch again from this note, without asking Claude for another. */
  resume?: RelayResume | null
}

export type AutoRelayOutcome = 'done' | 'failed' | 'cancelled' | 'not-ready'

const CONTROL = /[\x00-\x1f\x7f]/g

const READY_TEXT: Record<string, string> = {
  'not-connected': "Claude Code isn't connected to Termpolis on this account, so a new session couldn't get the handoff note.",
  'no-hook': "Termpolis's memory hook isn't in this Claude profile, so a new session couldn't get the handoff note.",
}

const PREPARE_TEXT: Record<string, string> = {
  'no-note': "Termpolis couldn't find the handoff note Claude wrote",
  'old-note': 'Claude printed the id of an older note, not a new handoff',
  'memory-unavailable': "Termpolis memory wasn't available to read the handoff note",
  'empty': 'The handoff note was empty',
  'too-long': 'The handoff note was too long even after Claude was asked to shorten it',
  'bad-terminal': "Termpolis couldn't keep the handoff for this terminal",
  'unwritable': "Termpolis couldn't save the handoff for the new session",
}

const RECEIPT_TEXT: Record<string, string> = {
  'unknown': 'Termpolis lost track of the fresh session',
  'waiting': "The new session didn't ask for the handoff note (its memory hook didn't run)",
  'claimed': "The handoff note was handed over, but the new session's transcript doesn't show it",
  'delivered': "The new session got the handoff note but didn't start on it",
}

async function safe<T>(f: () => Promise<T>): Promise<T | null> {
  try { return await f() } catch { return null }
}

/** Whether the user is typing in the pane: a key just now, or an unsent line. */
function typing(d: AutoRelayDeps): boolean {
  return d.io.now() - d.keyAt() < TYPING_QUIET_MS || d.draft().replace(CONTROL, '').trim() !== ''
}

/** The pane's state now, and why it is not a clean point (null when it is). */
async function check(d: AutoRelayDeps): Promise<{ probe: RelayProbe | null; why: string | null }> {
  const probe = await safe(() => d.api.relayBusy!(d.terminalId))
  if (typing(d)) return { probe, why: 'waiting while you type' }
  if (!probe || !probe.known || !probe.sessionId) return { probe, why: "waiting until Termpolis can read this session's state" }
  if (probe.live.length > 0) return { probe, why: 'waiting for background work to finish' }
  if (probe.queued > 0) return { probe, why: 'waiting for the messages queued for Claude' }
  if (!probe.turnEnded || probe.busy) return { probe, why: 'waiting for Claude to finish its turn' }
  return { probe, why: null }
}

/** Polls until a clean point; `limitMs` bounds the wait, `stop` ends it early. */
async function waitClean(d: AutoRelayDeps, limitMs: number, stop: () => boolean, show: boolean): Promise<RelayProbe | null> {
  const until = d.io.now() + limitMs
  for (;;) {
    if (stop()) return null
    const { probe, why } = await check(d)
    if (!why) return probe
    if (show) d.view({ phase: 'waiting', why })
    if (d.io.now() >= until) return null
    await d.io.sleep(CLEAN_POLL_MS)
  }
}

async function dropPending(d: AutoRelayDeps, reason: string): Promise<void> {
  await safe(() => d.api.relayCancel!(d.terminalId, reason))
}

function fail(d: AutoRelayDeps, reason: string, resume: RelayResume | null): AutoRelayOutcome {
  d.view({ phase: 'failed', reason, resume, from: 'relay' })
  return 'failed'
}

/** One automatic relay, start to end. Never throws. */
export async function runAutoRelay(d: AutoRelayDeps): Promise<AutoRelayOutcome> {
  const { api } = d
  if (!api.relayReady || !api.relayBusy || !api.relayPrepare || !api.relayReceipt || !api.relayCancel) {
    d.view({ phase: 'not-ready', reason: 'This version of Termpolis has no automatic fresh session.' })
    return 'not-ready'
  }
  if (!d.family) {
    d.view({ phase: 'not-ready', reason: "Termpolis can't type a fresh session into this kind of shell." })
    return 'not-ready'
  }
  const ready = await safe(() => api.relayReady!(d.accountId))
  if (!ready || !ready.ok) {
    d.view({ phase: 'not-ready', reason: (ready && READY_TEXT[ready.reason]) ?? "Termpolis couldn't check this Claude profile for its memory hook." })
    return 'not-ready'
  }

  let id: string
  let oldSessionId: string
  let askedAt: number
  // Keys pressed after this point abort the relay: the quit would clear what the user typed.
  let committedKey = d.keyAt()
  const typed = (): boolean => d.keyAt() !== committedKey || d.draft().replace(CONTROL, '').trim() !== ''

  if (d.resume) {
    ({ id, oldSessionId, askedAt } = d.resume)
  } else {
    // 1. A clean point, then the countdown. Any key or Not now cancels it.
    let probe: RelayProbe | null = null
    for (;;) {
      probe = await waitClean(d, OFFER_WAIT_MS, d.cancelled, true)
      if (!probe) return 'cancelled'
      if (!d.countdown) break
      const keyAtStart = d.keyAt()
      for (let s = COUNTDOWN_S; s > 0; s--) {
        d.view({ phase: 'countdown', secondsLeft: s })
        await d.io.sleep(1_000)
        if (d.cancelled() || d.keyAt() !== keyAtStart) return 'cancelled'
      }
      const again = await check(d)
      if (!again.why) { probe = again.probe; break }
    }
    oldSessionId = probe!.sessionId!
    committedKey = d.keyAt()

    // 2. The note, by id.
    d.view({ phase: 'writing' })
    askedAt = d.io.now()
    const io: RelayIO = { ...d.io, aborted: typed }
    const asked = await requestHandoff(io)
    if (!asked.started) return fail(d, typed() ? 'You started typing, so Claude was not asked for anything more; this session keeps running.' : asked.reason, null)
    id = asked.id
  }

  let prep = await safe(() => api.relayPrepare!(d.terminalId, id, oldSessionId, askedAt))
  if (prep && !prep.ok && prep.reason === 'too-long' && !d.resume) {
    // Asked once for a shorter note, after the turn that wrote this one has ended.
    const idle = await waitClean(d, SETTLE_WAIT_MS, typed, false)
    if (!idle) return fail(d, `Claude was still busy after writing the handoff, so it wasn't asked to shorten it; this session keeps running. The handoff is saved as ${id}.`, null)
    const shorter = await requestHandoff({ ...d.io, aborted: typed }, SHORTEN_PROMPT)
    if (!shorter.started) return fail(d, shorter.reason, null)
    id = shorter.id
    prep = await safe(() => api.relayPrepare!(d.terminalId, id, oldSessionId, askedAt))
  }
  if (!prep || !prep.ok) {
    const why = (prep && PREPARE_TEXT[prep.reason]) ?? "Termpolis couldn't prepare the handoff"
    return fail(d, d.resume ? `${why}, so the fresh session wasn't started again.` : `${why}, so nothing was quit; this session keeps running.`, d.resume ?? null)
  }
  const nonce = prep.nonce

  // 3. The turn that wrote the note ends (on Retry, the fresh session's turn), and still nothing else runs and
  //    nobody types.
  const idle = await waitClean(d, SETTLE_WAIT_MS, typed, !!d.resume)
  if (!idle) {
    await dropPending(d, typed() ? 'typing' : 'not-clean')
    const which = d.resume ? 'the fresh session keeps running' : 'this session keeps running'
    return fail(d, typed()
      ? `You started typing, so nothing was quit; ${which}. The handoff is saved as ${id}.`
      : `Claude was still busy${d.resume ? '' : ' after writing the handoff'}, so nothing was quit; ${which}. The handoff is saved as ${id}.`, d.resume ?? null)
  }

  // 4. Quit and launch under the terminal's lock. Typing counts as busy right up to the first key pressed.
  d.view({ phase: 'switching', id })
  const backgroundWork = async (): Promise<boolean | null> => {
    if (typed()) return true
    const p = await api.relayBusy!(d.terminalId)
    return p.known ? p.busy : null
  }
  const res = await safe(() => d.hold((write) => launchFromHandoff({ ...d.io, write, backgroundWork }, id, d.model, d.catalog, d.launchCommand, { nonce, family: d.family! })))
  const resume = { id, oldSessionId, askedAt }
  const keeps = d.resume ? 'the fresh session keeps running' : 'this session keeps running'
  if (!res) {
    await dropPending(d, 'failed')
    return fail(d, `The fresh session failed partway; ${keeps}. The handoff is saved as ${id}.`, d.resume ? resume : null)
  }
  if ('refused' in res) {
    await dropPending(d, 'refused')
    return fail(d, `Termpolis didn't start the fresh session: ${res.refused}. ${keeps[0].toUpperCase()}${keeps.slice(1)}; the handoff is saved as ${id}.`, d.resume ? resume : null)
  }
  if (!res.started) {
    await dropPending(d, 'not-quit')
    return fail(d, res.reason, d.resume ? resume : null)
  }

  // 5. The receipt, from the new session's own transcript.
  d.view({ phase: 'verifying', id })
  const deadline = d.io.now() + RECEIPT_WAIT_MS
  let last: RelayReceipt = { state: 'waiting' }
  while (d.io.now() < deadline) {
    await d.io.sleep(RECEIPT_POLL_MS)
    last = (await safe(() => api.relayReceipt!(d.terminalId, nonce))) ?? last
    if (last.state === 'begun') {
      d.view({ phase: 'done', resume: { id, oldSessionId, askedAt } })
      return 'done'
    }
    if (last.state === 'unknown') break
  }
  await dropPending(d, `receipt-${last.state}`)
  return fail(d, `${RECEIPT_TEXT[last.state]}. Go back resumes the old session; Retry starts a fresh one from the same note (${id}).`, resume)
}

export interface GoBackDeps {
  terminalId: string
  api: RelayApi
  io: RelayIO & { now: () => number }
  hold: AutoRelayDeps['hold']
  model: ClaudeModelWord | null
  catalog: ModelCatalog | null | undefined
  launchCommand: string | null | undefined
  keyAt: () => number
  draft: () => string
  view: (v: RelayView) => void
}

/** Go back: quit the fresh session and resume the old one, with the same care as the relay's own quit. */
export async function runGoBack(d: GoBackDeps, resume: RelayResume): Promise<'back' | 'failed'> {
  d.view({ phase: 'going-back' })
  const fromKey = d.keyAt()
  const backgroundWork = async (): Promise<boolean | null> => {
    if (d.keyAt() !== fromKey || d.draft().replace(CONTROL, '').trim() !== '') return true
    const p = d.api.relayBusy ? await d.api.relayBusy(d.terminalId) : null
    return p && p.known ? p.busy : null
  }
  const res = await safe(() => d.hold(async (write) => {
    const r = await resumeOld({ ...d.io, write, backgroundWork }, d.launchCommand, resume.oldSessionId, d.model, d.catalog ?? null)
    return r.started ? { started: true as const, id: resume.oldSessionId } : r
  }))
  if (!res || 'refused' in res || !res.started) {
    const why = !res ? 'Going back failed partway, so nothing more was typed.' : 'refused' in res ? `Termpolis didn't go back: ${res.refused}.` : res.reason
    d.view({ phase: 'failed', reason: why, resume, from: 'go-back' })
    return 'failed'
  }
  d.view({ phase: 'back' })
  return 'back'
}

// ── The terminal's run, outside the pane ─────────────────────────────────────────────────────────

const views = new Map<string, RelayView>()
const listeners = new Set<() => void>()
const running = new Set<string>()
const cancels = new Set<string>()
const keys = new Map<string, number>()

function show(terminalId: string, v: RelayView | null): void {
  if (v) views.set(terminalId, v)
  else views.delete(terminalId)
  for (const l of [...listeners]) l()
}

/** The badge's state for a terminal, or null for none. */
export function relayViewOf(terminalId: string): RelayView | null {
  return views.get(terminalId) ?? null
}

export function subscribeRelayViews(cb: () => void): () => void {
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}

// The views a run ends on. Once one is shown the run types nothing more, so its × clears it even in the moment before
// the run has returned (a not-ready check that needs no await shows and returns within one click).
const FINAL_PHASES: ReadonlySet<RelayView['phase']> = new Set(['not-ready', 'done', 'failed', 'back'])

/** Clears the badge (its ×), unless a relay is running there and has not yet shown how it ended. */
export function clearRelayView(terminalId: string): void {
  const v = views.get(terminalId)
  if (!running.has(terminalId) || (v && FINAL_PHASES.has(v.phase))) show(terminalId, null)
}

export function relayRunning(terminalId: string): boolean {
  return running.has(terminalId)
}

// What xterm sends by itself, not from a key: focus in/out, the replies to device-attribute and cursor-position
// queries, and mouse reports. None of them cancels a countdown or counts as typing.
const NOT_A_KEY = /^\x1b\[(?:[IO]|[?>]?[\d;]*[cRn]|<[\d;]+[Mm]|M[\s\S]{3})$/

/** Whether input the pane sent came from the user's keyboard or a paste. */
export function isUserKey(data: string): boolean {
  return data.length > 0 && !NOT_A_KEY.test(data)
}

/** A key the user pressed in that terminal's pane. */
export function noteRelayKey(terminalId: string, at: number = Date.now()): void {
  keys.set(terminalId, at)
}

/** Not now: the countdown or the wait for a clean point stops, and nothing was typed. */
export function cancelAutoRelay(terminalId: string): void {
  if (running.has(terminalId)) cancels.add(terminalId)
}

type TerminalDeps<T> = Omit<T, 'keyAt' | 'cancelled' | 'view'>

async function owned<R>(terminalId: string, run: () => Promise<R>, busy: R): Promise<R> {
  if (running.has(terminalId)) return busy
  // A Not now can only be noted while a run is going (cancelAutoRelay), and each run's end clears it.
  running.add(terminalId)
  try {
    return await run()
  } finally {
    running.delete(terminalId)
    cancels.delete(terminalId)
  }
}

/** Starts the terminal's relay unless one is running there. A cancelled run clears its badge. */
export function startAutoRelay(d: TerminalDeps<AutoRelayDeps>): Promise<AutoRelayOutcome | 'running'> {
  const id = d.terminalId
  return owned<AutoRelayOutcome | 'running'>(id, async () => {
    const out = await runAutoRelay({
      ...d,
      keyAt: () => keys.get(id) ?? 0,
      cancelled: () => cancels.has(id),
      view: (v) => show(id, v),
    })
    if (out === 'cancelled') show(id, null)
    return out
  }, 'running')
}

export function startGoBack(d: TerminalDeps<GoBackDeps>, resume: RelayResume): Promise<'back' | 'failed' | 'running'> {
  const id = d.terminalId
  return owned<'back' | 'failed' | 'running'>(id, () => runGoBack({ ...d, keyAt: () => keys.get(id) ?? 0, view: (v) => show(id, v) }, resume), 'running')
}

/** Tests only. */
export function resetAutoRelayForTests(): void {
  views.clear(); listeners.clear(); running.clear(); cancels.clear(); keys.clear()
}
