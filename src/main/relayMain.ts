// AUTORELAY (1.63.6): main's relay, as the renderer and the memory hook see it.
//
//   panes      which transcript each pane's Claude writes, as the memory hook named it (never a guess, never an OS
//              process listing). A pane with none named is "unknown", and unknown counts as busy: no relay.
//   busy       the clean-point check read from that transcript (claudeBusy.ts).
//   context    every CONTEXT_POLL_MS main reads what the panes' transcripts added, CONTEXT_TICK_BYTES at most across
//              them all (round-robin, so a resumed long session catches up over several checks and is unknown until
//              then), parsed PARSE_SLICE_BYTES at a time with a yield between; one whose last request carried
//              RELAY_CONTEXT_TOKENS or more at a clean turn end starts the relay (relay:context to the window), once
//              per session, so Go back to that session does not start another. Busy waits for a later check.
//   compaction a compaction Claude wrote into the pane's transcript after the pane was named (its compact_boundary
//              line, dated at or after the note) starts the relay too, with compacted: true, whether or not the
//              session already started one (T4 run 6: a profile connected before v1.55 has no PostCompact hook, so the
//              transcript is the only sign of it). An older one, or one with no time, starts nothing.
//   ready      the relay needs Termpolis's memory hook in the profile Claude runs on; without it (the agents not
//              connected, or the hook removed) there is no relay and the badge says why. Nothing types the note.
//              Asked for one pane, it also needs main to follow that pane's transcript ('not-watching' otherwise):
//              never ok while main cannot tell when that Claude is at a clean point.
//   prepare / claim / receipt / cancel   relayService.ts, plus the local log.
//   log        one JSON line per step in userData/relay-log.jsonl: ids, states and token counts only, never the note
//              or any message. The five requests before the relay go in at prepare, the new session's first five
//              once it has made them.

import { promises as fsp } from 'fs'
import { basename, dirname, isAbsolute, join } from 'path'
import { TranscriptProbe, CALLS_KEPT, PROBE_READ_BYTES, type CallUsage, type SessionProbe } from './claudeBusy'
import { createRelayService, type PrepareResult, type RelayReceiptState, type RelayServiceDeps } from './relayService'
import { RELAY_CONTEXT_TOKENS } from '../shared/relayLaunch'
import { writeHandoff, trimToBytes } from './relayWrite'
import { sweepPending } from './relayHandoff'

/** A re-written note's size when memory's scrubbing made the first one too long: well inside RELAY_NOTE_MAX_CHARS. */
const SCRUB_ROOM_BYTES = 6_000

export type RelayReady = { ok: true } | { ok: false; reason: 'not-connected' | 'no-hook' | 'not-watching' }

export interface RelayMainDeps extends RelayServiceDeps {
  /** Whether the profile of that account has Termpolis's memory hook. */
  ready: (accountId: string | undefined) => Promise<RelayReady>
  /** Where the log goes; none means no log. */
  logFile?: string
  /** Appends one line to the log. */
  appendLog?: (file: string, line: string) => Promise<void>
  probeRead?: ConstructorParameters<typeof TranscriptProbe>[0]
  /** Tells the window; none means the trigger is only returned. */
  send?: (channel: string, payload: unknown) => void
  /** Whether a transcript can be read now; fs access by default. */
  canRead?: (file: string) => Promise<boolean>
  /** Main's monotonic clock for session starts (GOBACKRACE); performance.now by default, never the wall clock. */
  mono?: () => number
  /** 1.64.1: runs one hidden fork of the pane's session (relayWrite.ts) and resolves with what it printed. */
  fork?: (run: ForkRun) => Promise<string>
  /** Saves the handoff note to memory and resolves with its id. */
  writeNote?: (content: string, project: string) => Promise<string>
  /** RELAYFIX (1.65.2): removes a handoff note that this relay wrote and then dropped, without tombstoning its text
   *  (memoryDelete with keepContentHash), so the same words written again later are kept. None means notes stay. */
  deleteNote?: (id: string) => Promise<void>
  /** RELAYFIX (1.65.2): where the sessions that started a relay are remembered across restarts; by default beside the log. */
  firedFile?: string
}

/** One hidden fork: the session, the transcript it is read from, the folder it runs in and the model it ran on. */
export interface ForkRun { sessionId: string; transcript: string; cwd: string; model: string | null; prompt: string; signal: AbortSignal }

/** What the background handoff gives the renderer: the pending relay and the id of the note, or why there is none. */
export type WriteResult =
  | { ok: true; nonce: string; marker: string; memoryId: string }
  | { ok: false; reason: Exclude<PrepareResult, { ok: true }>['reason'] | 'not-watching' | 'no-writer' | 'fork-failed' | 'cancelled' }

/** A pane whose session reached the context trigger, or (compacted) was compacted. */
export interface RelayContextTrigger { terminalId: string; sessionId: string; context: number; compacted?: true }

export const PANES_KEPT = 200
export const LOG_MAX_BYTES = 2 * 1024 * 1024
/** How often main reads each pane's context. */
export const CONTEXT_POLL_MS = 3_000
/** How much one check reads across all panes together; panes still catching up wait their turn in the round. */
export const CONTEXT_TICK_BYTES = PROBE_READ_BYTES
/** How many sessions that started a relay are remembered, so they don't start another. */
export const CONTEXT_FIRED_KEPT = 500
/** RELAYFIX (1.65.2): how many of them are kept on disk (the newest), and the biggest file that is read back. */
export const CONTEXT_FIRED_SAVED = 200
const FIRED_FILE_MAX_BYTES = 256 * 1024
/** RELAYFIX (1.65.2): the reasons after which the renderer lets a note that was never claimed go for good. The others
 *  (failed, refused, not-quit, receipt-*, typing) leave the banner's Retry, which prepares the same note by its id. */
const NOTE_DROPPED = new Set(['not-now', 'expired', 'stale', 'not-clean', 'cancelled-while-preparing', 'moving', 'busy', 'agent-stopped'])
const PANE_ID = /^[\w-]{1,128}$/
const SESSION_ID = /^[\w-]{1,128}$/

export const UNKNOWN_PANE: SessionProbe = { known: false, sessionId: null, context: 0, turnEnded: false, queued: 0, live: [], busy: true, pendingAgents: 0, foreign: false, cwd: null, model: null, firstCalls: [], lastCalls: [] }

async function appendWithCap(file: string, line: string): Promise<void> {
  try {
    if ((await fsp.stat(file)).size > LOG_MAX_BYTES) await fsp.rename(file, `${file}.1`)
  } catch { /* no log yet */ }
  await fsp.appendFile(file, line, 'utf8')
}

interface Pane {
  sessionId: string
  file: string
  probe: TranscriptProbe
  /** When main was told of this transcript: a compaction from before then is not news. */
  since: number
  /** How many of the transcript's compactions main has looked at. */
  reported: number
  /** Main's monotonic clock when a SessionStart delivery last named this transcript; null when none has. */
  notedAt: number | null
}
/** RELAYFIX (1.65.2): the note a pane's relay was prepared from, until a new session claims it. */
interface PaneNote { id: string; nonce: string; claimed: boolean; fromWrite: boolean }
interface Watch { nonce: string; newSessionId: string | null; afterLogged: boolean; begunLogged: boolean }

const calls = (c: CallUsage[]): Array<Omit<CallUsage, 'id'>> =>
  c.map((x) => ({ at: x.at, context: x.context, input: x.input, cacheRead: x.cacheRead, cacheWrite: x.cacheWrite, output: x.output }))

/** A clean turn end at or past the trigger. Anything unknown is not. */
export function contextTriggered(p: SessionProbe): boolean {
  return p.known && p.turnEnded && !p.busy && p.context >= RELAY_CONTEXT_TOKENS
}

async function canAccess(file: string): Promise<boolean> {
  try { await fsp.access(file); return true } catch { return false }
}

export function createRelayMain(deps: RelayMainDeps) {
  const now = deps.now ?? Date.now
  const mono = deps.mono ?? (() => performance.now())
  const service = createRelayService(deps)
  const panes = new Map<string, Pane>()
  const watches = new Map<string, Watch>()
  const append = deps.appendLog ?? appendWithCap
  const fired = new Set<string>()
  // RELAYFIX (1.65.2): fired is kept on disk, newest CONTEXT_FIRED_SAVED, so a restart does not start a relay again.
  const firedFile = deps.firedFile ?? (deps.logFile ? join(dirname(deps.logFile), 'relay-fired.json') : null)
  let saving: Promise<void> | null = null
  let saveAgain = false
  const firedLoaded: Promise<void> = (async () => {
    if (!firedFile) return
    try {
      if ((await fsp.stat(firedFile)).size > FIRED_FILE_MAX_BYTES) return
      const o = JSON.parse(await fsp.readFile(firedFile, 'utf8')) as { fired?: unknown }
      for (const id of Array.isArray(o?.fired) ? o.fired : []) if (typeof id === 'string' && SESSION_ID.test(id)) fired.add(id)
      while (fired.size > CONTEXT_FIRED_KEPT) fired.delete(fired.values().next().value as string)
    } catch { /* none yet, or unreadable: start empty */ }
  })()
  /** One write at a time, to a temp file and renamed over, so a crash leaves the old file whole; a change that lands while
   *  one runs is written by one more run after it, not one per change. */
  function saveFired(): Promise<void> {
    const file = firedFile
    if (!file) return Promise.resolve()
    if (saving) { saveAgain = true; return saving }
    saving = (async () => {
      do {
        saveAgain = false
        const tmp = `${file}.tmp-${process.pid}`
        try {
          await fsp.writeFile(tmp, JSON.stringify({ fired: [...fired].slice(-CONTEXT_FIRED_SAVED) }), 'utf8')
          await fsp.rename(tmp, file)
        } catch { await fsp.rm(tmp, { force: true }).catch(() => {}) }
      } while (saveAgain)
    })().finally(() => { saving = null })
    return saving
  }
  /** RELAYFIX (1.65.2): the highest compaction count of a session that started a relay. One session, one start per
   *  compaction: a second pane on the same transcript, or the pane named again, starts nothing for one already told. */
  const compactFired = new Map<string, number>()
  /** RELAYFIX (1.65.2): the note of each pane's relay; `written` are the ids this relay saved itself (only those are removed). */
  const notes = new Map<string, PaneNote>()
  const written = new Set<string>()
  /** Notes a new session claimed. Memory keeps one entry for one text, so a note written again with the same words comes back
   *  under the id of the claimed one: such an id is never taken for one this relay may remove. */
  const claimedIds = new Set<string>()
  function markWritten(id: string): void {
    if (claimedIds.has(id)) return
    written.add(id)
    if (written.size > PANES_KEPT) written.delete(written.values().next().value as string)
  }
  async function discard(id: string): Promise<void> {
    if (!deps.deleteNote || !written.delete(id)) return
    try { await deps.deleteNote(id); await log({ event: 'note-removed', memoryId: id }) } catch { await log({ event: 'note-remove-failed', memoryId: id }) }
  }
  /** The background handoff running for each pane; cancel aborts its fork. */
  const writes = new Map<string, AbortController>()
  /** The pane the last context check read last; the next check starts after it. */
  let cursor: string | null = null

  async function log(entry: Record<string, unknown>): Promise<void> {
    if (!deps.logFile) return
    try { await append(deps.logFile, `${JSON.stringify({ at: new Date(now()).toISOString(), ...entry })}\n`) } catch { /* a log only */ }
  }

  async function probe(terminalId: string): Promise<SessionProbe> {
    const p = panes.get(terminalId)
    if (!p) return UNKNOWN_PANE
    return p.probe.probe(p.file, now())
  }

  /** The new session's first requests, once it has made CALLS_KEPT of them, logged once. `seen`: what the context
   *  check read of the pane just now, counted only at a turn end, when the requests read carry their final figures
   *  (AFTERLOG, T4 run 9: on a profile with the SessionStart hook alone main is told of the new session once, before
   *  its first request, and nothing names the pane again, so the context check is what sees the fifth request).
   *  Without it the pane is probed here. */
  async function logAfter(terminalId: string, seen?: SessionProbe): Promise<void> {
    const w = watches.get(terminalId)
    const p = panes.get(terminalId)
    if (!w || w.afterLogged || !w.newSessionId || !p || p.sessionId !== w.newSessionId) return
    if (seen && !seen.turnEnded) return
    const got = seen ?? await probe(terminalId)
    // Checked again after the probe: the context check and the prompt hook can both get here for the same request.
    if (w.afterLogged || got.firstCalls.length < CALLS_KEPT) return
    w.afterLogged = true
    await log({ event: 'after', terminalId, sessionId: w.newSessionId, calls: calls(got.firstCalls) })
  }

  const main = {
    service,

    /** Resolves when the background save of the fired sessions has finished (a test removes the folder only after it). */
    settled(): Promise<void> { return saving ?? Promise.resolve() },

    /** The memory hook named the transcript a pane's Claude writes. `started` (exactly true): a SessionStart delivery, so
     *  the session just started (or resumed) in the pane; main stamps when, on its own clock. */
    noteTranscript(terminalId: unknown, sessionId: unknown, transcriptPath: unknown, started?: unknown): void {
      if (typeof terminalId !== 'string' || !PANE_ID.test(terminalId)) return
      if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return
      // A network path (\\host\share\...) is refused: reading it later would make Windows contact that host.
      if (typeof transcriptPath !== 'string' || /^[\\/]{2}/.test(transcriptPath) || !isAbsolute(transcriptPath) || basename(transcriptPath) !== `${sessionId}.jsonl`) return
      const notedAt = started === true ? mono() : null
      const had = panes.get(terminalId)
      if (!had || had.file !== transcriptPath) {
        panes.delete(terminalId)
        panes.set(terminalId, { sessionId, file: transcriptPath, probe: new TranscriptProbe(deps.probeRead), since: now(), reported: 0, notedAt })
        if (panes.size > PANES_KEPT) panes.delete(panes.keys().next().value as string)
      } else if (notedAt !== null) had.notedAt = notedAt
      void logAfter(terminalId)
    },

    /** The pane's probe, with when its session was last seen starting and main's clock now (both monotonic). */
    async busy(terminalId: string): Promise<SessionProbe & { notedAt: number | null; at: number }> {
      const p = await probe(terminalId)
      return { ...p, notedAt: panes.get(terminalId)?.notedAt ?? null, at: mono() }
    },

    /** The account's readiness; for a pane (terminalId a string), also whether main follows its transcript. */
    async ready(accountId: unknown, terminalId?: unknown): Promise<RelayReady> {
      const r = await deps.ready(typeof accountId === 'string' ? accountId : undefined)
      if (!r.ok || typeof terminalId !== 'string') return r
      const p = panes.get(terminalId)
      return p && await (deps.canRead ?? canAccess)(p.file) ? r : { ok: false, reason: 'not-watching' }
    },

    async prepare(terminalId: string, memoryId: unknown, oldSessionId: unknown, askedAt: number): Promise<PrepareResult> {
      const r = await service.prepare(terminalId, memoryId, oldSessionId, askedAt)
      if (!r.ok) {
        watches.delete(terminalId)
        await log({ event: 'refused', terminalId, reason: r.reason })
        return r
      }
      watches.set(terminalId, { nonce: r.nonce, newSessionId: null, afterLogged: false, begunLogged: false })
      if (typeof memoryId === 'string') {
        // RELAYFIX (1.65.2): the note of an earlier relay of this pane that nothing claimed is replaced by this one.
        const old = notes.get(terminalId)
        if (old && old.id !== memoryId && old.fromWrite && !old.claimed) await discard(old.id)
        notes.set(terminalId, { id: memoryId, nonce: r.nonce, claimed: false, fromWrite: false })
        if (notes.size > PANES_KEPT) notes.delete(notes.keys().next().value as string)
      }
      const before = panes.has(terminalId) ? await probe(terminalId) : null
      await log({ event: 'prepared', terminalId, oldSessionId: typeof oldSessionId === 'string' ? oldSessionId : null, context: before?.context ?? null, calls: before ? calls(before.lastCalls) : [] })
      return r
    },

    /** The memory hook's claim at the new session's start. */
    async claim(terminalId: string, nonce: string, sessionId: string | null, transcriptPath: string | null): Promise<string | null> {
      const text = await service.claim(terminalId, nonce, sessionId, transcriptPath)
      if (text === null) return null
      const w = watches.get(terminalId)
      if (w && w.nonce === nonce) w.newSessionId = sessionId
      // RELAYFIX (1.65.2): a claimed note is the new session's handoff (Retry reads it by id): never removed.
      const n = notes.get(terminalId)
      if (n && n.nonce === nonce) {
        n.claimed = true
        written.delete(n.id)
        claimedIds.add(n.id)
        if (claimedIds.size > PANES_KEPT) claimedIds.delete(claimedIds.values().next().value as string)
      }
      // The pane now runs the new session: the old transcript no longer says anything about it.
      panes.delete(terminalId)
      main.noteTranscript(terminalId, sessionId, transcriptPath, true)
      await log({ event: 'claimed', terminalId, sessionId })
      return text
    },

    /** RELAYFIX (1.65.2): the first prompt's second chance at a note the SessionStart hook lost. */
    async late(terminalId: string, nonce: string, sessionId: string): Promise<string | null> {
      const text = await service.late(terminalId, nonce, sessionId)
      if (text !== null) await log({ event: 'late-delivery', terminalId, sessionId })
      return text
    },

    async receipt(terminalId: string, nonce: string): Promise<RelayReceiptState> {
      const r = await service.receipt(terminalId, nonce)
      const w = watches.get(terminalId)
      if (r.state === 'begun' && w && w.nonce === nonce && !w.begunLogged) {
        w.begunLogged = true
        await log({ event: 'begun', terminalId, sessionId: r.sessionId })
      }
      return r
    },

    /** The renderer's relay waits on a question in the new session: its note is kept alive (relayService.keep). */
    keep(terminalId: string, nonce: string): boolean {
      return service.keep(terminalId, nonce)
    },

    /**
     * 1.64.1: the handoff note, written in the background. A hidden fork of the pane's session writes it (relayWrite.ts:
     * no tools, no hooks, nothing saved), main saves it to memory and makes it the pane's pending handoff. Nothing is
     * typed into the pane. Only for the session main follows in that pane; a cancel (or a newer write) while the fork
     * runs stops it and nothing is prepared.
     */
    async write(terminalId: string, oldSessionId: unknown, askedAt: number): Promise<WriteResult> {
      const p = panes.get(terminalId)
      if (!p || typeof oldSessionId !== 'string' || p.sessionId !== oldSessionId) return { ok: false, reason: 'not-watching' }
      const fork = deps.fork
      const writeNote = deps.writeNote
      if (!fork || !writeNote) return { ok: false, reason: 'no-writer' }
      // Registered before the probe reads (1.65.0): a cancel, or a newer write, that lands while it reads stops this
      // write too. Registered after it, such a cancel found nothing to stop, and the fork ran and the note was prepared.
      writes.get(terminalId)?.abort()
      const ac = new AbortController()
      writes.set(terminalId, ac)
      const release = (): void => { if (writes.get(terminalId) === ac) writes.delete(terminalId) }
      let seen: Awaited<ReturnType<typeof p.probe.probe>>
      try { seen = await p.probe.probe(p.file, now()) } catch (e) { release(); throw e }
      if (ac.signal.aborted || writes.get(terminalId) !== ac) {
        await log({ event: 'write-cancelled', terminalId })
        return { ok: false, reason: 'cancelled' }
      }
      if (!seen.cwd) { release(); return { ok: false, reason: 'not-watching' } }
      const cwd = seen.cwd
      const started = mono()
      await log({ event: 'writing', terminalId, sessionId: p.sessionId, context: seen.context })
      const current = (): boolean => writes.get(terminalId) === ac && !ac.signal.aborted && panes.get(terminalId)?.sessionId === oldSessionId
      try {
        const w = await writeHandoff((prompt) => fork({ sessionId: oldSessionId, transcript: p.file, cwd, model: seen.model, prompt, signal: ac.signal }))
        if (!current()) { await log({ event: 'write-cancelled', terminalId }); return { ok: false, reason: 'cancelled' } }
        if (!w.ok) {
          await log({ event: 'write-failed', terminalId, detail: w.detail.slice(0, 200) })
          return { ok: false, reason: 'fork-failed' }
        }
        let memoryId: string
        try { memoryId = await writeNote(w.note, cwd) } catch {
          // RELAYFIX (1.65.2): memory failing while the user pressed Not now is a cancel, not a memory fault.
          if (!current()) { await log({ event: 'write-cancelled', terminalId }); return { ok: false, reason: 'cancelled' } }
          await log({ event: 'write-failed', terminalId, detail: 'memory' })
          return { ok: false, reason: 'memory-unavailable' }
        }
        markWritten(memoryId)
        if (!current()) { await discard(memoryId); await log({ event: 'write-cancelled', terminalId }); return { ok: false, reason: 'cancelled' } }
        await log({ event: 'written', terminalId, memoryId, bytes: Buffer.byteLength(w.note, 'utf8'), forks: w.forks, shortened: w.shortened, trimmed: w.trimmed, ms: Math.round(mono() - started) })
        let id = memoryId
        let r = await main.prepare(terminalId, id, oldSessionId, askedAt)
        // Memory scrubs a note before it keeps it, and a scrubbed secret can be longer than the text it replaced, so a note
        // that fit when it was written can be over the limit as stored: once more, cut well inside it.
        if (!r.ok && r.reason === 'too-long') {
          const shorter = trimToBytes(w.note, SCRUB_ROOM_BYTES)
          // RELAYFIX (1.65.2): the first note is replaced by the shorter one: it goes.
          await discard(memoryId)
          try { id = await writeNote(shorter, cwd) } catch {
            if (!current()) { await log({ event: 'write-cancelled', terminalId }); return { ok: false, reason: 'cancelled' } }
            await log({ event: 'write-failed', terminalId, detail: 'memory' })
            return { ok: false, reason: 'memory-unavailable' }
          }
          markWritten(id)
          if (!current()) { await discard(id); await log({ event: 'write-cancelled', terminalId }); return { ok: false, reason: 'cancelled' } }
          r = await main.prepare(terminalId, id, oldSessionId, askedAt)
        }
        // RELAYFIX (1.65.2): a note no relay was made from is not kept; one made for it is this pane's note now.
        if (!r.ok) await discard(id)
        else {
          const n = notes.get(terminalId)
          if (n && n.id === id) n.fromWrite = true
        }
        // A cancel (or the user typing) that landed while the note was being prepared: the pending note it just made is dropped.
        if (r.ok && !current()) {
          await main.cancel(terminalId, 'cancelled-while-preparing')
          return { ok: false, reason: 'cancelled' }
        }
        return r.ok ? { ...r, memoryId: id } : r
      } finally {
        if (writes.get(terminalId) === ac) writes.delete(terminalId)
      }
    },

    async cancel(terminalId: string, reason: unknown): Promise<void> {
      writes.get(terminalId)?.abort()
      writes.delete(terminalId)
      watches.delete(terminalId)
      // RELAYFIX (1.65.2): the entry stays until the pending note is dropped, so a claim that was already taking it still marks it claimed.
      const n = notes.get(terminalId)
      await service.cancel(terminalId)
      if (n && notes.get(terminalId) === n) notes.delete(terminalId)
      // A note this relay wrote, dropped by the renderer for good and never claimed, is not left in memory beside its replacement.
      if (n && n.fromWrite && !n.claimed && typeof reason === 'string' && NOTE_DROPPED.has(reason)) await discard(n.id)
      await log({ event: 'cancelled', terminalId, reason: typeof reason === 'string' ? reason.slice(0, 80) : null })
    },

    /**
     * One check, reading at most CONTEXT_TICK_BYTES across the panes and starting after the pane the last check read
     * last: the ones whose session just reached the trigger, told to the window and logged.
     */
    async contextTick(): Promise<RelayContextTrigger[]> {
      await firedLoaded
      const out: RelayContextTrigger[] = []
      let firedNew = false
      const list = [...panes]
      const i = list.findIndex(([id]) => id === cursor)
      let budget = CONTEXT_TICK_BYTES
      for (const [terminalId, pane] of [...list.slice(i + 1), ...list.slice(0, i + 1)]) {
        if (budget <= 0) break
        const given = budget
        const got = await pane.probe.probe(pane.file, now(), budget)
        budget -= pane.probe.lastRead
        // RELAYFIX A11: a pane the rest of the budget cut short starts the next check, with the whole budget. Named the
        // cursor, it would come last again behind panes that write a lot, and a line longer than what is left for it
        // would be read again and again and never passed.
        if (!got.known && budget <= 0 && given < CONTEXT_TICK_BYTES) break
        cursor = terminalId
        // The pane moved to another session while it was read: what was read is not about it.
        if (panes.get(terminalId) !== pane) continue
        // The relayed session's first five, from this read (no read of its own): AFTERLOG.
        await logAfter(terminalId, got)
        // A compaction, once the transcript is read to its end: only the last one counts, and only one made after
        // main was told of the transcript (Go back to an older session does not replay its old ones).
        if (got.known && pane.probe.compactions > pane.reported) {
          pane.reported = pane.probe.compactions
          const at = pane.probe.lastCompactAt
          if (at !== null && at >= pane.since) {
            // RELAYFIX (1.65.2): a session starts one relay per compaction. A manual /compact and every auto-compact count,
            // but a second pane on the same transcript, or this one named again, does not start it a second time.
            const count = pane.probe.compactions
            if (count > (compactFired.get(pane.sessionId) ?? 0)) {
              compactFired.set(pane.sessionId, count)
              if (compactFired.size > CONTEXT_FIRED_KEPT) compactFired.delete(compactFired.keys().next().value as string)
              const t: RelayContextTrigger = { terminalId, sessionId: pane.sessionId, context: got.context, compacted: true }
              out.push(t)
              try { deps.send?.('relay:context', t) } catch { /* the window is gone */ }
              await log({ event: 'compacted', terminalId, sessionId: pane.sessionId, context: got.context })
            }
            continue
          }
        }
        if (fired.has(pane.sessionId) || !contextTriggered(got)) continue
        fired.add(pane.sessionId)
        firedNew = true
        if (fired.size > CONTEXT_FIRED_KEPT) fired.delete(fired.values().next().value as string)
        const t: RelayContextTrigger = { terminalId, sessionId: pane.sessionId, context: got.context }
        out.push(t)
        try { deps.send?.('relay:context', t) } catch { /* the window is gone */ }
        await log({ event: 'context', ...t })
      }
      // RELAYFIX (1.65.2): written in the background, once per check however many sessions started a relay in it.
      if (firedNew) void saveFired()
      return out
    },

    /** Runs contextTick every `every` ms, one at a time; the returned function stops it. */
    watchContext(every = CONTEXT_POLL_MS): () => void {
      let running = false
      const h = setInterval(() => {
        if (running) return
        running = true
        main.contextTick().catch(() => { /* the next check tries again */ }).finally(() => { running = false })
      }, every)
      ;(h as { unref?: () => void }).unref?.()
      return () => clearInterval(h)
    },

    /** RELAYFIX (1.65.2): drops the pending notes, claims and half-written files a crash left, older than a note's life. */
    sweepStale(): Promise<number> {
      return sweepPending(deps.dir, now())
    },

    /** The IPC the renderer's relay uses. */
    register(ipc: { handle: (channel: string, fn: (e: unknown, ...a: unknown[]) => unknown) => void }): void {
      // Once, when main starts: nothing from before this run is waiting for a session any more.
      void main.sweepStale().catch(() => { /* a sweep only */ })
      ipc.handle('relay:ready', (_e, accountId, terminalId) => main.ready(accountId, terminalId))
      ipc.handle('relay:busy', (_e, terminalId) => main.busy(String(terminalId)))
      ipc.handle('relay:write', (_e, terminalId, oldSessionId, askedAt) => main.write(String(terminalId), oldSessionId, Number(askedAt)))
      ipc.handle('relay:prepare', (_e, terminalId, memoryId, oldSessionId, askedAt) => main.prepare(String(terminalId), memoryId, oldSessionId, Number(askedAt)))
      ipc.handle('relay:receipt', (_e, terminalId, nonce) => main.receipt(String(terminalId), String(nonce)))
      ipc.handle('relay:cancel', (_e, terminalId, reason) => main.cancel(String(terminalId), reason))
      ipc.handle('relay:keep', (_e, terminalId, nonce) => main.keep(String(terminalId), String(nonce)))
    },
  }
  return main
}

export type RelayMain = ReturnType<typeof createRelayMain>

/**
 * Whether a Claude launch on that account can get the note: the account is connected and its profile's settings
 * carry Termpolis's memory hook. An unreadable or missing settings file means no hook.
 */
export async function profileReady(
  launch: { connected: boolean; target?: { dir: string } },
  defaultDir: string,
  readText: (file: string) => Promise<string>,
  hasHook: (settings: Record<string, unknown>) => boolean,
): Promise<RelayReady> {
  if (!launch.connected) return { ok: false, reason: 'not-connected' }
  try {
    if (hasHook(JSON.parse(await readText(join(launch.target?.dir ?? defaultDir, 'settings.json'))))) return { ok: true }
  } catch { /* no settings, or unreadable */ }
  return { ok: false, reason: 'no-hook' }
}

/** Where the relay keeps its files under userData. */
export function relayPaths(userData: string): { dir: string; logFile: string } {
  return { dir: join(userData, 'relay-pending'), logFile: join(userData, 'relay-log.jsonl') }
}
