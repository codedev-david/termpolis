// AUTORELAY (1.63.6): main's relay, as the renderer and the memory hook see it.
//
//   panes      which transcript each pane's Claude writes, as the memory hook named it (never a guess, never an OS
//              process listing). A pane with none named is "unknown", and unknown counts as busy: no relay.
//   busy       the clean-point check read from that transcript (claudeBusy.ts).
//   ready      the relay needs Termpolis's memory hook in the profile Claude runs on; without it (the agents not
//              connected, or the hook removed) there is no relay and the badge says why. Nothing types the note.
//   prepare / claim / receipt / cancel   relayService.ts, plus the local log.
//   log        one JSON line per step in userData/relay-log.jsonl: ids, states and token counts only, never the note
//              or any message. The five requests before the relay go in at prepare, the new session's first five
//              once it has made them.

import { promises as fsp } from 'fs'
import { basename, isAbsolute, join } from 'path'
import { TranscriptProbe, CALLS_KEPT, type CallUsage, type SessionProbe } from './claudeBusy'
import { createRelayService, type PrepareResult, type RelayReceiptState, type RelayServiceDeps } from './relayService'

export type RelayReady = { ok: true } | { ok: false; reason: 'not-connected' | 'no-hook' }

export interface RelayMainDeps extends RelayServiceDeps {
  /** Whether the profile of that account has Termpolis's memory hook. */
  ready: (accountId: string | undefined) => Promise<RelayReady>
  /** Where the log goes; none means no log. */
  logFile?: string
  /** Appends one line to the log. */
  appendLog?: (file: string, line: string) => Promise<void>
  probeRead?: ConstructorParameters<typeof TranscriptProbe>[0]
}

export const PANES_KEPT = 200
export const LOG_MAX_BYTES = 2 * 1024 * 1024
const PANE_ID = /^[\w-]{1,128}$/
const SESSION_ID = /^[\w-]{1,128}$/

export const UNKNOWN_PANE: SessionProbe = { known: false, sessionId: null, context: 0, turnEnded: false, queued: 0, live: [], busy: true, firstCalls: [], lastCalls: [] }

async function appendWithCap(file: string, line: string): Promise<void> {
  try {
    if ((await fsp.stat(file)).size > LOG_MAX_BYTES) await fsp.rename(file, `${file}.1`)
  } catch { /* no log yet */ }
  await fsp.appendFile(file, line, 'utf8')
}

interface Pane { sessionId: string; file: string; probe: TranscriptProbe }
interface Watch { nonce: string; newSessionId: string | null; afterLogged: boolean; begunLogged: boolean }

const calls = (c: CallUsage[]): Array<Omit<CallUsage, 'id'>> =>
  c.map((x) => ({ at: x.at, context: x.context, input: x.input, cacheRead: x.cacheRead, cacheWrite: x.cacheWrite, output: x.output }))

export function createRelayMain(deps: RelayMainDeps) {
  const now = deps.now ?? Date.now
  const service = createRelayService(deps)
  const panes = new Map<string, Pane>()
  const watches = new Map<string, Watch>()
  const append = deps.appendLog ?? appendWithCap

  async function log(entry: Record<string, unknown>): Promise<void> {
    if (!deps.logFile) return
    try { await append(deps.logFile, `${JSON.stringify({ at: new Date(now()).toISOString(), ...entry })}\n`) } catch { /* a log only */ }
  }

  async function probe(terminalId: string): Promise<SessionProbe> {
    const p = panes.get(terminalId)
    if (!p) return UNKNOWN_PANE
    return p.probe.probe(p.file, now())
  }

  /** The new session's first requests, once it has made CALLS_KEPT of them. */
  async function logAfter(terminalId: string): Promise<void> {
    const w = watches.get(terminalId)
    const p = panes.get(terminalId)
    if (!w || w.afterLogged || !w.newSessionId || !p || p.sessionId !== w.newSessionId) return
    const got = await probe(terminalId)
    if (got.firstCalls.length < CALLS_KEPT) return
    w.afterLogged = true
    await log({ event: 'after', terminalId, sessionId: w.newSessionId, calls: calls(got.firstCalls) })
  }

  const main = {
    service,

    /** The memory hook named the transcript a pane's Claude writes. */
    noteTranscript(terminalId: unknown, sessionId: unknown, transcriptPath: unknown): void {
      if (typeof terminalId !== 'string' || !PANE_ID.test(terminalId)) return
      if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return
      if (typeof transcriptPath !== 'string' || !isAbsolute(transcriptPath) || basename(transcriptPath) !== `${sessionId}.jsonl`) return
      const had = panes.get(terminalId)
      if (!had || had.file !== transcriptPath) {
        panes.delete(terminalId)
        panes.set(terminalId, { sessionId, file: transcriptPath, probe: new TranscriptProbe(deps.probeRead) })
        if (panes.size > PANES_KEPT) panes.delete(panes.keys().next().value as string)
      }
      void logAfter(terminalId)
    },

    busy: probe,

    ready: (accountId: unknown): Promise<RelayReady> => deps.ready(typeof accountId === 'string' ? accountId : undefined),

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
      main.noteTranscript(terminalId, sessionId, transcriptPath)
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

    async cancel(terminalId: string, reason: unknown): Promise<void> {
      watches.delete(terminalId)
      await service.cancel(terminalId)
      await log({ event: 'cancelled', terminalId, reason: typeof reason === 'string' ? reason.slice(0, 80) : null })
    },

    /** The IPC the renderer's relay uses. */
    register(ipc: { handle: (channel: string, fn: (e: unknown, ...a: unknown[]) => unknown) => void }): void {
      ipc.handle('relay:ready', (_e, accountId) => main.ready(accountId))
      ipc.handle('relay:busy', (_e, terminalId) => main.busy(String(terminalId)))
      ipc.handle('relay:prepare', (_e, terminalId, memoryId, oldSessionId, askedAt) => main.prepare(String(terminalId), memoryId, oldSessionId, Number(askedAt)))
      ipc.handle('relay:receipt', (_e, terminalId, nonce) => main.receipt(String(terminalId), String(nonce)))
      ipc.handle('relay:cancel', (_e, terminalId, reason) => main.cancel(String(terminalId), reason))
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
