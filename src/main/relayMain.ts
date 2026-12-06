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
import { basename, isAbsolute, join } from 'path'
import { TranscriptProbe, CALLS_KEPT, PROBE_READ_BYTES, type CallUsage, type SessionProbe } from './claudeBusy'
import { createRelayService, type PrepareResult, type RelayReceiptState, type RelayServiceDeps } from './relayService'
import { RELAY_CONTEXT_TOKENS } from '../shared/relayLaunch'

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
}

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
const PANE_ID = /^[\w-]{1,128}$/
const SESSION_ID = /^[\w-]{1,128}$/

export const UNKNOWN_PANE: SessionProbe = { known: false, sessionId: null, context: 0, turnEnded: false, queued: 0, live: [], busy: true, firstCalls: [], lastCalls: [] }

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

    /** The memory hook named the transcript a pane's Claude writes. `started` (exactly true): a SessionStart delivery, so
     *  the session just started (or resumed) in the pane; main stamps when, on its own clock. */
    noteTranscript(terminalId: unknown, sessionId: unknown, transcriptPath: unknown, started?: unknown): void {
      if (typeof terminalId !== 'string' || !PANE_ID.test(terminalId)) return
      if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return
      if (typeof transcriptPath !== 'string' || !isAbsolute(transcriptPath) || basename(transcriptPath) !== `${sessionId}.jsonl`) return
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
      // The pane now runs the new session: the old transcript no longer says anything about it.
      panes.delete(terminalId)
      main.noteTranscript(terminalId, sessionId, transcriptPath, true)
      await log({ event: 'claimed', terminalId, sessionId })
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

    async cancel(terminalId: string, reason: unknown): Promise<void> {
      watches.delete(terminalId)
      await service.cancel(terminalId)
      await log({ event: 'cancelled', terminalId, reason: typeof reason === 'string' ? reason.slice(0, 80) : null })
    },

    /**
     * One check, reading at most CONTEXT_TICK_BYTES across the panes and starting after the pane the last check read
     * last: the ones whose session just reached the trigger, told to the window and logged.
     */
    async contextTick(): Promise<RelayContextTrigger[]> {
      const out: RelayContextTrigger[] = []
      const list = [...panes]
      const i = list.findIndex(([id]) => id === cursor)
      let budget = CONTEXT_TICK_BYTES
      for (const [terminalId, pane] of [...list.slice(i + 1), ...list.slice(0, i + 1)]) {
        if (budget <= 0) break
        const got = await pane.probe.probe(pane.file, now(), budget)
        budget -= pane.probe.lastRead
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
            const t: RelayContextTrigger = { terminalId, sessionId: pane.sessionId, context: got.context, compacted: true }
            out.push(t)
            try { deps.send?.('relay:context', t) } catch { /* the window is gone */ }
            await log({ event: 'compacted', terminalId, sessionId: pane.sessionId, context: got.context })
            continue
          }
        }
        if (fired.has(pane.sessionId) || !contextTriggered(got)) continue
        fired.add(pane.sessionId)
        if (fired.size > CONTEXT_FIRED_KEPT) fired.delete(fired.values().next().value as string)
        const t: RelayContextTrigger = { terminalId, sessionId: pane.sessionId, context: got.context }
        out.push(t)
        try { deps.send?.('relay:context', t) } catch { /* the window is gone */ }
        await log({ event: 'context', ...t })
      }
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

    /** The IPC the renderer's relay uses. */
    register(ipc: { handle: (channel: string, fn: (e: unknown, ...a: unknown[]) => unknown) => void }): void {
      ipc.handle('relay:ready', (_e, accountId, terminalId) => main.ready(accountId, terminalId))
      ipc.handle('relay:busy', (_e, terminalId) => main.busy(String(terminalId)))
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
