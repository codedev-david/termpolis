// AUTORELAY (1.63.6): the automatic fresh session. When main says a Claude session holds RELAY_CONTEXT_TOKENS of context
// at a clean turn end (or Claude has just compacted it), the relay runs by itself, with no button:
//
//   ready      the account's Claude profile has Termpolis's memory hook; without it there is no relay, and the badge
//              says why. Nothing ever types the note into Claude.
//   waiting    a clean point: Claude's turn has ended, no background work (shells, agents, monitors, workflows) is
//              open, nothing is queued, and the user is not typing. Unknown counts as busy.
//   countdown  10 s on the badge. A key in the pane puts it back to waiting (1.64.3: it never ends the relay, so
//              work is never interrupted and the fresh session still comes once the user steps away). Not now ends
//              it; main sends a session's context trigger once, so only a compaction or a new session offers it again.
//   writing    1.64.1: main writes the handoff note in the background (relayWrite.ts: a hidden fork of the session
//              with no tools and no hooks, which saves nothing) and makes it pending. Nothing is typed into the pane:
//              the user never sees a handoff prompt or a memory id. Keys don't stop the write (1.64.3); Not now does.
//              The switch then waits for the next clean point with the user away. A note the session has moved past
//              (a new turn since it was written, or past its pending life) is dropped and written again at the next
//              one, at most MAX_WRITES times per relay.
//   switching  main makes the note pending under a nonce; once the turn that wrote it has ended, Claude is quit and
//              the new session starts with the nonce in its environment (lib/relay.ts launchFromHandoff).
//   verifying  the receipt from the new session's own transcript: the note and its end marker delivered at
//              SessionStart, and its first turn begun. While the new session shows one of Claude Code's own questions
//              (lib/relayDialog.ts), the wait pauses, the note is kept, and the badge asks the user to answer it;
//              nothing is typed into it. Once it closes the wait starts again. An unanswered question fails the
//              relay after DIALOG_BOUND_MS but keeps the note while the new session lives, so a late answer still
//              starts on it (the late watch); Go back and Retry quit that session first.
//   done       the badge names the handoff used and offers Go back (claude --resume <old session>).
//   failed     a plain reason and Retry. Before the quit the old session keeps running; after it, Go back resumes it.
//
// The run belongs to the terminal, not to the pane: the pane remounts (a view toggle, Settings) while a relay runs, so
// its state lives here and the pane only draws it.

import type { ModelCatalog } from './modelCatalog'
import type { ClaudeModelWord } from '../../../shared/taskRouter'
import type { ShellFamily } from '../../../shared/agentAccounts'
import type { RelayProbe, RelayReady, RelayPrepareResult, RelayReceipt, RelayWriteResult } from '../types'
import { aloneNow } from '../../../shared/agentExit'
import { launchFromHandoff, resumeOld, resumeLine, quitClaude, type RelayIO, type RelayResult } from './relay'
import { relayDialogShown } from './relayDialog'
import { testDelay } from './testAgents'

export const COUNTDOWN_S = 10
export const CLEAN_POLL_MS = 3_000
/** A key pressed this recently means the user is typing. */
export const TYPING_QUIET_MS = 3_000
/** PHONE1645: input from a paired phone this recently means the user is driving the session from it: no relay. The
 *  phone shows no countdown and no Not now, so the wait is long. */
export const REMOTE_QUIET_MS = 10 * 60_000
/** How long the turn that wrote the note gets to end. */
export const SETTLE_WAIT_MS = 120_000
/** How long the relay waits for a clean point with the user away before it gives up quietly (1.64.3: a working day,
 *  since typing only defers it; it also ends at once when the pane closes or another session runs there). */
export const OFFER_WAIT_MS = 12 * 60 * 60_000
/** How many handoff notes one relay writes at most: each rewrite follows a note the session moved past. */
export const MAX_WRITES = 3
/** How many times one relay goes back to waiting because work or a key showed up as it began the quit. Each such try
 *  may have pressed one Ctrl+C at Claude's prompt (harmless there), so they are few. */
export const MAX_SWITCH_TRIES = 4
/** How often the background write checks for a key or Not now. */
export const WRITE_POLL_MS = 250
export const RECEIPT_WAIT_MS = 90_000
export const RECEIPT_POLL_MS = 1_000
/** How long one question from Claude Code in the new session may stay unanswered before the relay says so. */
export const DIALOG_BOUND_MS = 10 * 60_000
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
  /** `question`: the new session shows a question from Claude Code, and the relay waits for the user's answer. */
  | { phase: 'verifying'; id: string; question?: boolean }
  /** `resume.id` is the handoff used; Go back resumes `resume.oldSessionId`. */
  | { phase: 'done'; resume: RelayResume }
  /** `resume`: the old session was quit, so Retry relaunches from the same note and Go back resumes it. `from`
   *  'go-back': Go back itself failed, and the badge offers it again (the fresh session keeps running). */
  | { phase: 'failed'; reason: string; resume: RelayResume | null; from: 'relay' | 'go-back' }
  /** `waiting`: the resume line is typed, and Go back waits to see the old session start. */
  | { phase: 'going-back'; waiting?: boolean }
  | { phase: 'back' }

/** `nonce`: set while main still holds the relay for the fresh session (RELAYFIX A6): its next message brings the note in. */
export interface RelayResume { id: string; oldSessionId: string; askedAt: number; nonce?: string }

export interface RelayApi {
  /** With a pane, also whether main follows that pane's Claude transcript ('not-watching' when not). */
  relayReady?: (accountId?: string, terminalId?: string) => Promise<RelayReady>
  /** The pane's standing check (checkRelayWatch): the same answer as relayReady with a pane. */
  relayWatch?: (accountId: string | undefined, terminalId: string) => Promise<RelayReady>
  relayBusy?: (terminalId: string) => Promise<RelayProbe>
  relayPrepare?: (terminalId: string, memoryId: string, oldSessionId: string | null, askedAt: number) => Promise<RelayPrepareResult>
  /** 1.64.1: the handoff note, written in the background (main's relayWrite.ts). */
  relayWrite?: (terminalId: string, oldSessionId: string, askedAt: number) => Promise<RelayWriteResult>
  relayReceipt?: (terminalId: string, nonce: string) => Promise<RelayReceipt>
  relayCancel?: (terminalId: string, reason: string) => Promise<void>
  /** Keeps a pending note past its usual life while the new session waits on a question. Optional: without it the
   *  note keeps its plain life, and a late answer is refused it. */
  relayKeep?: (terminalId: string, nonce: string) => Promise<boolean>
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
  /** False once the terminal is closed: a waiting relay ends. Absent counts as open. */
  alive?: () => boolean
  view: (v: RelayView) => void
  /** False for Retry: the user asked, so there is no countdown. */
  countdown: boolean
  /** Retry after the quit: launch again from this note, without asking Claude for another. */
  resume?: RelayResume | null
  /** Retry when the fresh session was already quit: nothing is pressed before the launch. */
  quitDone?: boolean
  /** A relay that failed on an unanswered question keeps its note: this watches for the late answer. */
  late?: (nonce: string, resume: RelayResume) => void
}

export type AutoRelayOutcome = 'done' | 'failed' | 'cancelled' | 'not-ready'

const CONTROL = /[\x00-\x1f\x7f]/g

const READY_TEXT: Record<string, string> = {
  'not-connected': "Claude Code isn't connected to Termpolis on this account, so a new session couldn't get the handoff note.",
  'no-hook': "Termpolis's memory hook isn't in this Claude profile, so a new session couldn't get the handoff note.",
  'not-watching': "Termpolis can't see this Claude session's transcript, so it can't tell when Claude is at a clean point.",
}

/** When a Claude pane is first asked whether main follows its transcript, and how often after that (T4 run 6). */
export const WATCH_FIRST_MS = 60_000
export const WATCH_EVERY_MS = 30_000

const PREPARE_TEXT: Record<string, string> = {
  'no-note': "Termpolis couldn't find the handoff note Claude wrote",
  'old-note': 'Claude printed the id of an older note, not a new handoff',
  'memory-unavailable': "Termpolis memory wasn't available to read the handoff note",
  'empty': 'The handoff note was empty',
  'too-long': 'The handoff note was too long',
  'fork-failed': "Claude couldn't write the handoff note in the background",
  'no-writer': "This version of Termpolis can't write the handoff note in the background",
  'not-watching': "Termpolis lost track of this Claude session's transcript",
  'cancelled': 'The handoff was stopped',
  'bad-terminal': "Termpolis couldn't keep the handoff for this terminal",
  'unwritable': "Termpolis couldn't save the handoff for the new session",
}

const RECEIPT_TEXT: Record<string, string> = {
  'unknown': 'Termpolis lost track of the fresh session',
  'waiting': "The new session didn't ask for the handoff note (its memory hook didn't run)",
  'claimed': "The new session doesn't show the handoff note yet. Your next message there brings it in",
  'delivered': "The new session got the handoff note but didn't start on it",
}

/** RELAYFIX A4: Claude Code 2.1.340 ends waiting background agents on one Ctrl+C at an idle prompt, with no question. */
export const AGENT_STOPPED_TEXT = 'Termpolis stopped a background agent: Claude Code ended it on the Ctrl+C meant to quit this session. Nothing more was pressed, and this session keeps running; ask Claude to start the agent again.'

/** RELAYFIX A6: the pane runs a session other than the old one, and that session has done work. Retry never quits it. */
export function workingFresh(p: RelayProbe | null, oldSessionId: string): boolean {
  return !!p && !!p.sessionId && p.sessionId !== oldSessionId && ((p.firstCalls?.length ?? 0) > 0 || (p.lastCalls?.length ?? 0) > 0)
}

/** What Retry says when it leaves a working fresh session alone: the next message brings the note if main holds it. */
export function workingFreshText(id: string, held: boolean): string {
  return held
    ? `The fresh session is already working, so Retry didn't quit it. Your next message there brings in the handoff note (saved in memory as ${id}).`
    : `The fresh session is already working, so Retry didn't quit it. Ask Claude there to read the handoff note from memory (${id}), or use Go back.`
}

/** A question was still open when DIALOG_BOUND_MS ran out. */
export const DIALOG_BOUND_TEXT = "A Claude Code question in the new session wasn't answered"
/** A question was answered, and the new session still didn't start on the note. */
export const DIALOG_TEXT = "Claude Code asked a question in the new session, and the handoff didn't continue after it"

async function safe<T>(f: () => Promise<T>): Promise<T | null> {
  try { return await f() } catch { return null }
}

/** Whether the user is typing in the pane: a key just now, or an unsent line. */
function typing(d: AutoRelayDeps): boolean {
  return d.io.now() - d.keyAt() < TYPING_QUIET_MS || d.draft().replace(CONTROL, '').trim() !== ''
}

/** When a paired phone last wrote to the terminal (PHONE1645); -Infinity when never. */
function remoteAt(terminalId: string): number {
  return remote.get(terminalId) ?? -Infinity
}

/** Whether the user is driving the session from the phone. */
function phoneDriving(d: AutoRelayDeps): boolean {
  return d.io.now() - remoteAt(d.terminalId) < REMOTE_QUIET_MS
}

/** The pane's state now, and why it is not a clean point (null when it is). */
async function check(d: AutoRelayDeps): Promise<{ probe: RelayProbe | null; why: string | null }> {
  const probe = await safe(() => d.api.relayBusy!(d.terminalId))
  if (typing(d)) return { probe, why: 'waiting while you type' }
  if (phoneDriving(d)) return { probe, why: 'waiting while you use this session from your phone' }
  if (!probe || !probe.known || !probe.sessionId) return { probe, why: "waiting until Termpolis can read this session's state" }
  if (probe.live.length > 0) return { probe, why: 'waiting for background work to finish' }
  if (probe.queued > 0) return { probe, why: 'waiting for the messages queued for Claude' }
  if (!probe.turnEnded || probe.busy) return { probe, why: 'waiting for Claude to finish its turn' }
  return { probe, why: null }
}

/** Polls until a clean point; `limitMs` bounds the wait, `stop` ends it early, `tick` runs on each poll. */
async function waitClean(d: AutoRelayDeps, limitMs: number, stop: () => boolean, show: boolean, tick?: () => Promise<void>): Promise<RelayProbe | null> {
  const until = d.io.now() + limitMs
  for (;;) {
    if (stop()) return null
    const { probe, why } = await check(d)
    if (!why) return probe
    if (show) d.view({ phase: 'waiting', why })
    if (d.io.now() >= until) return null
    if (tick) await tick()
    await d.io.sleep(CLEAN_POLL_MS)
  }
}

async function dropPending(d: AutoRelayDeps, reason: string): Promise<void> {
  await safe(() => d.api.relayCancel!(d.terminalId, reason))
}

/** What the session has reached: a new request changes it. A note written at one mark is out of date at another.
 *  RELAYFIX B5: only real new work counts; a compaction alone (which only shrinks the context) leaves the mark. */
export function sessionMark(p: RelayProbe | null): string {
  if (!p) return ''
  const calls = p.lastCalls ?? []
  const last = calls.length ? calls[calls.length - 1] : null
  return `${p.sessionId ?? ''}|${last ? `${last.at ?? ''}:${last.output}:${last.input}` : ''}`
}

/** The background write (1.64.3: keys don't stop it, since nothing is typed into the pane); Not now stops it, and main
 *  ends its fork. */
async function writeInBackground(d: AutoRelayDeps, oldSessionId: string, askedAt: number): Promise<RelayWriteResult | null | 'stopped'> {
  let got: { r: RelayWriteResult | null } | null = null
  const run = safe(() => d.api.relayWrite!(d.terminalId, oldSessionId, askedAt)).then((r) => { got = { r } })
  for (;;) {
    if (got) return (got as { r: RelayWriteResult | null }).r
    if (d.cancelled() || (d.alive && !d.alive())) { await dropPending(d, 'not-now'); return 'stopped' }
    await Promise.race([run, d.io.sleep(WRITE_POLL_MS)])
  }
}

function fail(d: AutoRelayDeps, reason: string, resume: RelayResume | null): AutoRelayOutcome {
  d.view({ phase: 'failed', reason, resume, from: 'relay' })
  return 'failed'
}

/** One automatic relay, start to end. Never throws. */
export async function runAutoRelay(d: AutoRelayDeps): Promise<AutoRelayOutcome> {
  const { api } = d
  if (!api.relayReady || !api.relayBusy || !api.relayPrepare || !api.relayWrite || !api.relayReceipt || !api.relayCancel) {
    d.view({ phase: 'not-ready', reason: 'This version of Termpolis has no automatic fresh session.' })
    return 'not-ready'
  }
  if (!d.family) {
    d.view({ phase: 'not-ready', reason: "Termpolis can't type a fresh session into this kind of shell." })
    return 'not-ready'
  }
  // A new relay also needs main to follow this pane's transcript, or it could never tell a clean point (T4 run 6).
  // Retry after the quit and Go back's relaunch ask the profile only: the old session is gone, the new one not yet named.
  const ready = await safe(() => d.resume ? api.relayReady!(d.accountId) : api.relayReady!(d.accountId, d.terminalId))
  if (!ready || !ready.ok) {
    d.view({ phase: 'not-ready', reason: (ready && READY_TEXT[ready.reason]) ?? "Termpolis couldn't check this Claude profile for its memory hook." })
    return 'not-ready'
  }

  let id: string
  let oldSessionId: string
  let askedAt: number
  // Keys pressed after this point abort the relay: the quit would clear what the user typed.
  let committedKey = d.keyAt()
  let committedRemote = remoteAt(d.terminalId)
  const typed = (): boolean => d.keyAt() !== committedKey || remoteAt(d.terminalId) !== committedRemote || d.draft().replace(CONTROL, '').trim() !== ''

  let prep: RelayPrepareResult | RelayWriteResult | null = null
  // 1.64.3: the user's work is never interrupted. Typing only defers the relay: it goes on at the next clean point
  // with the user away, and only Not now, a closed pane or another session in it ends it.
  const ended = (): boolean => d.cancelled() || (!!d.alive && !d.alive())
  let anchor: string | null = null
  let note: { w: RelayWriteResult & { ok: true }; mark: string; askedAt: number; session: string } | null = null
  let writes = 0
  // One bound for the whole wait, however often typing or work sends the relay back to waiting.
  const until = d.io.now() + OFFER_WAIT_MS
  let switchTries = 0
  /** Keeps the pending note alive while the relay waits; one main no longer holds (past its life) is written again. */
  const keepNote = async (): Promise<void> => {
    if (!note || !d.api.relayKeep) return
    const n = note
    if ((await safe(() => d.api.relayKeep!(d.terminalId, n.w.nonce))) === false) {
      await dropPending(d, 'expired')
      note = null
    }
  }
  const end = async (why: string): Promise<'cancelled'> => {
    if (note) await dropPending(d, why)
    return 'cancelled'
  }
  /** Steps 1 and 2 of a new relay: a clean point with the user away, the countdown, and a note that is current. */
  const prepareNew = async (): Promise<AutoRelayOutcome | null> => {
    for (;;) {
      // 1. A clean point with the user away, then the countdown. A key sends it back to waiting.
      const probe = await waitClean(d, Math.max(0, until - d.io.now()), ended, true, keepNote)
      if (!probe) return end(ended() ? 'not-now' : 'not-clean')
      // Another session runs in the pane now (the user started one): this relay was for the old one.
      if (anchor !== null && probe.sessionId !== anchor) return end('not-clean')
      anchor = probe.sessionId
      if (note && note.mark !== sessionMark(probe)) { await dropPending(d, 'stale'); note = null }
      await keepNote()
      let cur = probe
      if (d.countdown) {
        const keyAtStart = d.keyAt()
        const remoteAtStart = remoteAt(d.terminalId)
        let deferred = false
        for (let s = COUNTDOWN_S; s > 0 && !deferred; s--) {
          d.view({ phase: 'countdown', secondsLeft: s })
          await d.io.sleep(1_000)
          if (ended()) return end('not-now')
          if (d.keyAt() !== keyAtStart || remoteAt(d.terminalId) !== remoteAtStart) deferred = true
        }
        if (deferred) continue
        const again = await check(d)
        if (again.why || !again.probe || again.probe.sessionId !== anchor) continue
        cur = again.probe
        if (note && note.mark !== sessionMark(cur)) { await dropPending(d, 'stale'); note = null }
      }
      if (note) return null
      // 2. The note, written in the background (1.64.1): nothing is typed into the pane.
      // RELAYFIX B3: a session that keeps moving on is a stand-down, not a failure: the offer ends quietly.
      if (writes >= MAX_WRITES) return end('moving')
      writes += 1
      d.view({ phase: 'writing' })
      const asked = d.io.now()
      const w = await writeInBackground(d, cur.sessionId!, asked)
      if (w === 'stopped') return 'cancelled'
      if (!w || !w.ok) {
        const why = (w && PREPARE_TEXT[w.reason]) ?? "Termpolis couldn't prepare the handoff"
        return fail(d, `${why}, so nothing was quit; this session keeps running.`, null)
      }
      note = { w, mark: sessionMark(cur), askedAt: asked, session: cur.sessionId! }
      // Still a clean point with the user away, and the session where the note left it: switch now. Otherwise wait.
      const after = await check(d)
      if (!after.why && sessionMark(after.probe) === note.mark) return null
    }
  }

  let nonce = ''
  let res: Held | null = null
  let killed = false
  // RELAYFIX A6: a Retry finds, before a press, that the fresh session has started work since it was first looked at.
  let fresh = false
  // Where the terminal's output stands when the line is typed: the new session's screen is read from there.
  const at: { mark: number | null } = { mark: null }
  for (;;) {
    if (d.resume) {
      ({ id, oldSessionId, askedAt } = d.resume)
      if (!d.quitDone) {
        const here = await safe(() => api.relayBusy!(d.terminalId))
        if (workingFresh(here, oldSessionId)) {
          const n = d.resume.nonce
          const held = !!n && !!api.relayKeep && (await safe(() => api.relayKeep!(d.terminalId, n))) === true
          return fail(d, workingFreshText(id, held), d.resume)
        }
      }
      prep = await safe(() => api.relayPrepare!(d.terminalId, id, oldSessionId, askedAt))
    } else {
      const out = await prepareNew()
      if (out) return out
      oldSessionId = note!.session
      askedAt = note!.askedAt
      prep = note!.w
      id = note!.w.memoryId
    }
    committedKey = d.keyAt()
    committedRemote = remoteAt(d.terminalId)

    if (!prep || !prep.ok) {
      const why = (prep && PREPARE_TEXT[prep.reason]) ?? "Termpolis couldn't prepare the handoff"
      return fail(d, d.resume ? `${why}, so the fresh session wasn't started again.` : `${why}, so nothing was quit; this session keeps running.`, d.resume ?? null)
    }
    nonce = prep.nonce

    // 3. Still nothing else runs and nobody types. A new relay goes back to waiting if that changed (1.64.3); a Retry
    //    waits for the fresh session's turn to end.
    if (!d.resume) {
      const now = await check(d)
      if (now.why || typed()) continue
    } else if (!d.quitDone && !(await waitClean(d, SETTLE_WAIT_MS, typed, true))) {
      await dropPending(d, typed() ? 'typing' : 'not-clean')
      return fail(d, typed()
        ? 'You started typing, so nothing was quit; the fresh session keeps running. The handoff is saved.'
        : 'Claude was still busy, so nothing was quit; the fresh session keeps running. The handoff is saved.', d.resume)
    }

    // 4. Quit and launch under the terminal's lock. Typing counts as busy right up to the first key pressed.
    d.view({ phase: 'switching', id })
    // RELAYFIX A4: the count of agents Claude Code stopped, before the first press; a rise after it is the relay's doing.
    let killedBefore: number | null = null
    const backgroundWork = async (): Promise<boolean | null> => {
      if (typed()) return true
      const p = await api.relayBusy!(d.terminalId)
      const k = p.agentsKilled ?? 0
      if (killedBefore === null) killedBefore = k
      else if (k > killedBefore) { killed = true; return true }
      if (d.resume && !d.quitDone && workingFresh(p, oldSessionId)) { fresh = true; return true }
      return p.known ? p.busy : null
    }
    const ticket = { nonce, family: d.family!, marked: (m: number | null) => { at.mark = m }, ...(d.quitDone ? { quit: false as const } : {}) }
    res = await safe(() => d.hold((write) => launchFromHandoff({ ...d.io, write, backgroundWork }, id, d.model, d.catalog, d.launchCommand, ticket)))
    // Work or a key showed up before anything was quit: a new relay waits for the next clean point (1.64.3).
    if (killed || fresh) break
    if (!d.resume && res && !('refused' in res) && !res.started && res.busy && ++switchTries < MAX_SWITCH_TRIES) {
      d.view({ phase: 'waiting', why: 'is waiting for a quiet moment' })
      await d.io.sleep(CLEAN_POLL_MS)
      continue
    }
    break
  }
  const resume = { id, oldSessionId, askedAt }
  const keeps = d.resume ? 'the fresh session keeps running' : 'this session keeps running'
  if (!res) {
    await dropPending(d, 'failed')
    return fail(d, `The fresh session failed partway; ${keeps}. The handoff is saved.`, d.resume ? resume : null)
  }
  if ('refused' in res) {
    await dropPending(d, 'refused')
    return fail(d, `Termpolis didn't start the fresh session: ${res.refused}. ${keeps[0].toUpperCase()}${keeps.slice(1)}; the handoff is saved.`, d.resume ? resume : null)
  }
  if (!res.started) {
    if (killed) {
      await dropPending(d, 'agent-stopped')
      return fail(d, AGENT_STOPPED_TEXT, d.resume ? resume : null)
    }
    if (fresh) {
      // The note stays in memory for it; main's hand-over for this Retry is dropped, so the text says how to read it.
      await dropPending(d, 'not-quit')
      return fail(d, workingFreshText(id, false), resume)
    }
    // RELAYFIX B3/B4: background work kept a new relay from quitting: a stand-down, so the offer ends quietly.
    if (!d.resume && res.busy) return end('busy')
    await dropPending(d, 'not-quit')
    return fail(d, d.resume ? res.reason : "Claude didn't quit, so nothing was typed and this session keeps running.", d.resume ? resume : null)
  }

  // 5. The receipt, from the new session's own transcript. A question from Claude Code on the new session's screen
  //    pauses the wait (bounded per question); its closing starts the wait again. Nothing is typed from here on.
  d.view({ phase: 'verifying', id })
  let deadline = d.io.now() + RECEIPT_WAIT_MS
  let last: RelayReceipt = { state: 'waiting' }
  let asking = false
  let askedSince = 0
  let dialogSeen = false
  for (;;) {
    await d.io.sleep(RECEIPT_POLL_MS)
    last = (await safe(() => api.relayReceipt!(d.terminalId, nonce))) ?? last
    if (last.state === 'begun') {
      d.view({ phase: 'done', resume })
      return 'done'
    }
    if (last.state === 'unknown') break
    // An unreadable screen keeps the last judgement.
    const screen = at.mark === null ? null : await safe(() => d.io.outputSince ? d.io.outputSince(at.mark) : Promise.resolve(null))
    const shown = screen === null ? asking : relayDialogShown(screen)
    if (shown && !asking) {
      asking = true
      askedSince = d.io.now()
      dialogSeen = true
      d.view({ phase: 'verifying', id, question: true })
    } else if (!shown && asking) {
      asking = false
      deadline = d.io.now() + RECEIPT_WAIT_MS
      d.view({ phase: 'verifying', id })
    }
    if (asking) {
      await safe(async () => { await api.relayKeep?.(d.terminalId, nonce) })
      if (d.io.now() - askedSince >= testDelay(DIALOG_BOUND_MS)) break
    } else if (d.io.now() >= deadline) break
  }
  const retry = `. Go back resumes the old session; Retry starts a fresh one from the same note (${id}).`
  // RELAYFIX A6: main handed the note over and still holds it; the fresh session's next message brings it in, so the
  // relay stays (the late watch keeps it and shows done when the session starts on it).
  if (last.state === 'claimed' && !dialogSeen) {
    const kept = { ...resume, nonce }
    d.late?.(nonce, kept)
    return fail(d, `${RECEIPT_TEXT.claimed}${retry}`, kept)
  }
  if (!dialogSeen || last.state === 'unknown') {
    await dropPending(d, `receipt-${last.state}`)
    return fail(d, `${RECEIPT_TEXT[last.state]}${retry}`, resume)
  }
  // The new session may still get its answer: the note stays, and a late answer starts on it.
  const kept = { ...resume, nonce }
  d.late?.(nonce, kept)
  return fail(d, `${asking ? DIALOG_BOUND_TEXT : DIALOG_TEXT}${retry}`, kept)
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
  /** True while the fresh session has not begun a turn (it sits on a question), so it has no background work. */
  noTurnYet?: () => Promise<boolean>
}

/** Main's clock (performance.now in main) just before the resume line is typed, or null when main can't be asked. The
 *  quit got here through the busy probe, so main has one; a probe that fails reads as no clock. */
async function mainClock(d: GoBackDeps): Promise<number | null> {
  const p = await safe(() => d.api.relayBusy!(d.terminalId))
  return p?.at ?? null
}

/** GOBACKRACE: the old session is seen started only when main's SessionStart stamp for the pane is the old id, stamped
 *  on main's clock after the line was typed, and Claude (not the shell) runs in the pane. Anything less is not seen. */
async function oldStarted(d: GoBackDeps, oldSessionId: string, typedAt: number): Promise<boolean> {
  const p = await safe(() => d.api.relayBusy!(d.terminalId))
  if (!p || p.sessionId !== oldSessionId || typeof p.notedAt !== 'number' || !(p.notedAt > typedAt)) return false
  return (await aloneNow(d.io)) === false
}

/** Go back: quit the fresh session and resume the old one, with the same care as the relay's own quit. "back" only once
 *  the old session is seen started (oldStarted), polled every RECEIPT_POLL_MS for up to RECEIPT_WAIT_MS; when the line
 *  was typed but the start is never seen, "unconfirmed", with what to type. */
export async function runGoBack(d: GoBackDeps, resume: RelayResume): Promise<'back' | 'failed' | 'unconfirmed'> {
  d.view({ phase: 'going-back' })
  const fromKey = d.keyAt()
  const backgroundWork = async (): Promise<boolean | null> => {
    if (d.keyAt() !== fromKey || d.draft().replace(CONTROL, '').trim() !== '') return true
    if (d.noTurnYet && (await d.noTurnYet())) return false
    const p = d.api.relayBusy ? await d.api.relayBusy(d.terminalId) : null
    return p && p.known ? p.busy : null
  }
  // Main's clock just before the line is typed (an object, so the closure's write is seen after the hold).
  const typed: { at: number | null } = { at: null }
  const res = await safe(() => d.hold(async (write) => {
    const r = await resumeOld({ ...d.io, write, backgroundWork }, d.launchCommand, resume.oldSessionId, d.model, d.catalog ?? null,
      async () => { typed.at = await mainClock(d) })
    return r.started ? { started: true as const, id: resume.oldSessionId } : r
  }))
  if (!res || 'refused' in res || !res.started) {
    const why = !res ? 'Going back failed partway, so nothing more was typed.' : 'refused' in res ? `Termpolis didn't go back: ${res.refused}.` : res.reason
    d.view({ phase: 'failed', reason: why, resume, from: 'go-back' })
    return 'failed'
  }
  // The line is typed: the terminal is the user's again while the old session comes up.
  d.view({ phase: 'going-back', waiting: true })
  const at = typed.at
  if (at !== null) {
    const until = d.io.now() + RECEIPT_WAIT_MS
    for (;;) {
      if (await oldStarted(d, resume.oldSessionId, at)) {
        d.view({ phase: 'back' })
        return 'back'
      }
      if (d.io.now() >= until) break
      await d.io.sleep(RECEIPT_POLL_MS)
    }
  }
  const line = resumeLine(d.launchCommand, resume.oldSessionId, d.model, d.catalog ?? null)
  d.view({ phase: 'failed', from: 'go-back', resume: null, reason: `Termpolis typed "${line}" but couldn't confirm the old session started. If the terminal shows its prompt, type that line; if Claude is asking a question, answer it.` })
  return 'unconfirmed'
}

// ── The terminal's run, outside the pane ─────────────────────────────────────────────────────────

const views = new Map<string, RelayView>()
const listeners = new Set<() => void>()
const running = new Set<string>()
const cancels = new Set<string>()
const keys = new Map<string, number>()
/** PHONE1645: when a paired phone last wrote to each terminal. */
const remote = new Map<string, number>()

/** A relay that failed on an unanswered question, still watched for the late answer: one per terminal. */
interface LateWatch { nonce: string; resume: RelayResume; stop: () => void; restart: () => void }
const lateWatches = new Map<string, LateWatch>()
/** The not-watching notice checkRelayWatch put on a terminal's badge, and the terminals whose notice the user closed. */
const watchNotices = new Map<string, RelayView>()
const watchDismissed = new Set<string>()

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
  if (!running.has(terminalId) || (v && FINAL_PHASES.has(v.phase))) {
    if (v && v === watchNotices.get(terminalId)) watchDismissed.add(terminalId)
    show(terminalId, null)
  }
}

/**
 * A Claude pane that main does not follow says so on its badge, before any relay is due: with the transcript unseen,
 * no relay can ever start there, and that must not look like all is well (T4 run 6). Only 'not-watching' is shown;
 * the profile's own reasons wait for a relay, as before. The notice never covers or clears another view, stays
 * closed once its x is pressed until the pane is followed again, and nothing is asked while a relay runs.
 */
export async function checkRelayWatch(terminalId: string, accountId: string | undefined, api: RelayApi): Promise<void> {
  if (!api.relayWatch || running.has(terminalId)) return
  const r = await safe(() => api.relayWatch!(accountId, terminalId))
  if (!r || running.has(terminalId)) return
  const mine = watchNotices.get(terminalId)
  if (r.ok) {
    if (mine && views.get(terminalId) === mine) show(terminalId, null)
    watchNotices.delete(terminalId)
    watchDismissed.delete(terminalId)
    return
  }
  if (r.reason !== 'not-watching' || views.has(terminalId) || watchDismissed.has(terminalId)) return
  const v: RelayView = { phase: 'not-ready', reason: READY_TEXT['not-watching'] }
  watchNotices.set(terminalId, v)
  show(terminalId, v)
}

/** Claude left the pane: its not-watching notice, if still shown, goes with it, and a later Claude is asked afresh. */
export function endRelayWatch(terminalId: string): void {
  const mine = watchNotices.get(terminalId)
  if (mine && views.get(terminalId) === mine) show(terminalId, null)
  watchNotices.delete(terminalId)
  watchDismissed.delete(terminalId)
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

/** PHONE1645: a paired phone wrote to that terminal (main's write_to_terminal or run_command for the phone). It counts as
 *  a key, and no relay touches the session until the phone has been quiet for REMOTE_QUIET_MS. */
export function noteRemoteInput(terminalId: string, at: number = Date.now()): void {
  keys.set(terminalId, at)
  remote.set(terminalId, at)
}

/** The window's phone events (preload mcpEvents.onRemoteInput) fed to noteRemoteInput; absent on an older preload.
 *  Returns the unsubscribe. */
export function listenRemoteInput(events: { onRemoteInput?: (cb: (terminalId: string) => void) => () => void } | undefined): () => void {
  const off = events?.onRemoteInput?.((terminalId) => noteRemoteInput(terminalId))
  return () => { off?.() }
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

/** The receipt says the fresh session's first turn has not begun (so it has no background work), for that note. */
function noTurnYet(api: RelayApi, terminalId: string, nonce: string): () => Promise<boolean> {
  return async () => {
    const r = await safe(() => api.relayReceipt!(terminalId, nonce))
    return !!r && r.state !== 'begun' && r.state !== 'unknown'
  }
}

/** Starts the terminal's relay unless one is running there. A cancelled run clears its badge. `lateDone` runs when a
 *  relay that failed on an unanswered question gets its late answer and starts on the note. */
export function startAutoRelay(d: TerminalDeps<AutoRelayDeps> & { lateDone?: () => void }): Promise<AutoRelayOutcome | 'running'> {
  const id = d.terminalId
  return owned<AutoRelayOutcome | 'running'>(id, async () => {
    const keyAt = (): number => keys.get(id) ?? 0
    const view = (v: RelayView): void => show(id, v)
    // A new relay here ends the late watch of the last one; a Retry over it quits the waiting session first, with
    // the note still kept, and drops that note only once Claude has exited.
    const watch = lateWatches.get(id)
    watch?.stop()
    let quitDone = false
    if (watch && d.resume && d.api.relayCancel) {
      // RELAYFIX A6: a fresh session that has done work is never quit; its next message brings the note in.
      const here = d.api.relayBusy ? await safe(() => d.api.relayBusy!(id)) : null
      if (workingFresh(here, d.resume.oldSessionId)) {
        watch.restart()
        view({ phase: 'failed', reason: workingFreshText(d.resume.id, true), resume: d.resume, from: 'relay' })
        return 'failed'
      }
      const fromKey = keyAt()
      const turnless = noTurnYet(d.api, id, watch.nonce)
      const backgroundWork = async (): Promise<boolean | null> => {
        if (keyAt() !== fromKey || d.draft().replace(CONTROL, '').trim() !== '') return true
        if (await turnless()) return false
        const p = d.api.relayBusy ? await safe(() => d.api.relayBusy!(id)) : null
        return p && p.known ? p.busy : null
      }
      view({ phase: 'switching', id: d.resume.id })
      const quit = await safe(() => d.hold(async (write) => {
        const q = await quitClaude({ ...d.io, write, backgroundWork })
        return q === 'exited' ? { started: true as const, id: d.resume!.id } : { started: false as const, reason: q }
      }))
      if (!quit || 'refused' in quit || !quit.started) {
        watch.restart()
        const why = !quit ? 'quitting it failed partway' : 'refused' in quit ? `Termpolis didn't quit it: ${quit.refused}` : quit.reason === 'busy' ? 'it has background work running' : "it didn't quit"
        view({ phase: 'failed', reason: `The new session wasn't quit (${why}), so Retry typed nothing. Answer its question, or try Retry or Go back again (${d.resume.id}).`, resume: d.resume, from: 'relay' })
        return 'failed'
      }
      await safe(() => d.api.relayCancel!(id, 'retry'))
      quitDone = true
    }
    const out = await runAutoRelay({
      ...d,
      quitDone,
      late: (nonce, resume) => watchLate({ terminalId: id, api: d.api, io: d.io, lateDone: d.lateDone }, nonce, resume),
      keyAt,
      cancelled: () => cancels.has(id),
      view,
    })
    if (out === 'cancelled') show(id, null)
    return out
  }, 'running')
}

/** Go back. Over a late watch: the watch stops while the waiting session is quit, and its note is dropped only once
 *  Go back has quit it ("back", or "unconfirmed": quit, line typed, start not seen); when Go back fails the watch goes
 *  on and the note stays. */
export function startGoBack(d: TerminalDeps<GoBackDeps>, resume: RelayResume): Promise<'back' | 'failed' | 'unconfirmed' | 'running'> {
  const id = d.terminalId
  return owned<'back' | 'failed' | 'unconfirmed' | 'running'>(id, async () => {
    const watch = lateWatches.get(id)
    watch?.stop()
    const out = await runGoBack({
      ...d,
      ...(watch && d.api.relayReceipt ? { noTurnYet: noTurnYet(d.api, id, watch.nonce) } : {}),
      keyAt: () => keys.get(id) ?? 0,
      view: (v) => show(id, v),
    }, resume)
    if (watch) {
      if (out === 'back' || out === 'unconfirmed') await safe(() => d.api.relayCancel ? d.api.relayCancel(id, 'go-back') : Promise.resolve())
      else watch.restart()
    }
    return out
  }, 'running')
}

interface LateDeps { terminalId: string; api: RelayApi; io: RelayIO & { now: () => number }; lateDone?: () => void }

/**
 * The late watch: the relay failed while the new session asked a question, and its note is kept. Every CLEAN_POLL_MS
 * the note's life is extended and the receipt read; the first turn begun shows done. It ends when main has lost the
 * relay, when the new session exits (the note is dropped then), when a new relay or Go back starts on the terminal,
 * or when the watch is stopped. It types nothing. Closing the badge does not end it.
 */
function watchLate(w: LateDeps, nonce: string, resume: RelayResume): void {
  const id = w.terminalId
  lateWatches.get(id)?.stop()
  let stopped = false
  const entry: LateWatch = {
    nonce,
    resume,
    stop: () => { stopped = true; if (lateWatches.get(id) === entry) lateWatches.delete(id) },
    restart: () => watchLate(w, nonce, resume),
  }
  lateWatches.set(id, entry)
  void (async () => {
    while (!stopped) {
      await w.io.sleep(CLEAN_POLL_MS)
      if (stopped) return
      await safe(async () => { await w.api.relayKeep?.(id, nonce) })
      const r = await safe(() => w.api.relayReceipt!(id, nonce))
      if (stopped) return
      if (r?.state === 'begun') {
        entry.stop()
        show(id, { phase: 'done', resume })
        w.lateDone?.()
        return
      }
      if (r?.state === 'unknown') { entry.stop(); return }
      if ((await safe(() => w.io.shellAlone ? w.io.shellAlone() : Promise.resolve(null))) === true) {
        if (stopped) return
        entry.stop()
        await safe(() => w.api.relayCancel!(id, 'fresh-exited'))
        return
      }
    }
  })()
}

/** Whether the terminal's relay is waiting on a late answer (tests and the pane). */
export function relayWatchingLate(terminalId: string): boolean {
  return lateWatches.has(terminalId)
}

/** Tests only. */
export function resetAutoRelayForTests(): void {
  for (const w of [...lateWatches.values()]) w.stop()
  views.clear(); listeners.clear(); running.clear(); cancels.clear(); keys.clear(); remote.clear(); lateWatches.clear(); watchNotices.clear(); watchDismissed.clear()
}
