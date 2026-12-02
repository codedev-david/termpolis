import { tqAbs, tqEv, tqIv } from './tqProbe'
// Main's side of the answer host (answerHost.ts): one sink per pty that lives in main, through which terminalManager
// feeds the model its output and size, and through which the model's answers come back to that pty.
//
// Cheap on main by design: nothing is parsed here, and output goes over in few messages. It is held up to FLUSH_MS and
// sent in one message for every terminal, sooner once FLUSH_CHARS of it is held, and at once when a chunk holds a query
// (or completes one cut across two chunks): a quick look for the queries the model answers (asksSomething), which can
// only send early, never answer. Ordering holds across the wire: a resize, a palette, an app-mouse change or a close
// sends what is held first, so it goes after the output fed before it.
//
// Every SNAPSHOT_EVERY_CHARS of a terminal's output, main asks its model for a snapshot of its whole state
// (answerSnapshot.ts), and keeps the latest one and a journal of everything given to the model since: output, resizes,
// palettes, app-mouse changes. A model made again (a restarted host's, or the fallback's below) is rebuilt from the
// snapshot and the journal, muted, so it answers what comes next as a model that never died would.
//
// Recovery. A host that dies, or will not start, is started again after a backoff: at once after the first failure in a
// row, then 1, 2, 4, 8, 16 s, then every 30 s (backoffMs); a host that has been up UP_RESET_MS starts the count over.
// After MAX_FAILURES failures in a row it is not started again. Whenever no host is ready (starting, between restarts,
// or for good), main answers in its place: the fallback, the same model handler run in main (answerFallback.ts), fed in
// the same small pieces with a yield between each (answerPace.ts), its models opened one a turn.
//
// The cutover is by offset, never by timing. Each sink counts `sent`, the output handed to the side answering it. At a
// cutover (a host dies, or one says ready) X is that count, read in the same synchronous turn: the old side has been
// given exactly [0, X), and the new side is rebuilt from the snapshot and the journal cut at X, muted, and given only
// what comes after X (output still held on main goes to it, live). A query cut across X is answered by the side that
// sees its final byte, once. The fallback, once replaced, still delivers its answers for output before X until it has
// parsed all of it, and is then closed. Ops (resizes, palettes, app-mouse changes) send what is held before them, so none
// lies after X.
//
// The one loss, chosen: a query the dead host was given but had not answered is before X, so the new side replays it
// muted and it gets no reply. The program asking times out on it. Answering it again could answer it twice, and a
// second reply is typed into the shell's input as garbage, which is worse.
//
// The journal is bounded: past JOURNAL_MAX_CHARS of output, which happens only when a model does not reply to snapshot
// requests (its terminal's output never comes back to between sequences, or the host is stuck), the oldest output is
// dropped, counted (answerJournalOverflows) and logged once. A rebuild from that journal falls back to seeding the model
// with the output kept, which rebuilds the screen and cursor but not a mode set before it; the next snapshot makes the
// terminal exact again.
import type { AnswerHostReply, AnswerHostRequest, JournalEntry } from './answerHost'
import type { AnswererSnapshot } from './terminalAnswerer'
import type { AnswerPalette } from '../shared/terminalQueries'

export interface AnswerHostTransport {
  postMessage(msg: AnswerHostRequest): void
  onMessage(cb: (msg: AnswerHostReply) => void): void
  onExit(cb: (code: number) => void): void
  kill(): void
}

/** One terminal's line to its model. */
export interface AnswerSink {
  feed(data: string): void
  resize(cols: number, rows: number): void
  setPalette(palette: AnswerPalette): void
  close(): void
}

export interface AnswerSinkOptions {
  cols: number
  rows: number
  palette?: AnswerPalette
  /** Where the model's answers go: the pty. */
  write: (answer: string) => void
}

/** The host's model handler, run in main (answerHost.ts's createAnswerHostHandler). */
export interface AnswerFallbackHandler {
  handle(msg: AnswerHostRequest): void
  flushed(): Promise<void>
}
/** Makes main's fallback; its replies go to `post`. */
export type AnswerFallback = (post: (reply: AnswerHostReply) => void) => AnswerFallbackHandler | Promise<AnswerFallbackHandler>

/** Output (UTF-16 units) between a terminal's snapshot requests. */
export const SNAPSHOT_EVERY_CHARS = 64 * 1024
/** Output a terminal's journal holds at most; past it the oldest is dropped (see the top of this file). */
export const JOURNAL_MAX_CHARS = 1024 * 1024
/** The longest output waits on main before it goes to the host, and the most held before it goes at once. */
export const FLUSH_MS = 4
export const FLUSH_CHARS = 64 * 1024
/** The end of a chunk kept to find a query cut across two chunks. */
export const QUERY_SPAN = 128

/** The queries the model answers, in the forms that end them: DA1/DA2/DSR/DECXCPR/DECRQM, DECRQSS, and an OSC 4/10-12
 *  colour query. Each may be cut across chunks. */
const QUERY = new RegExp([
  /(?:\x1b\[|\x9b)[?>]?[\d;:]*\$?[cnp]/.source,
  /(?:\x1bP|\x90)[\d;]*\$q[^\x1b\x9c\x07]*(?:\x1b\\|\x9c)/.source,
  /(?:\x1b\]|\x9d)(?:4|1[0-2]);[^\x07\x1b\x9c]*\?[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)/.source,
].join('|'), 'g')

/** Whether `chunk` holds a query, or completes one begun in `carry` (the end of the chunk before it). */
export function asksSomething(carry: string, chunk: string): boolean {
  QUERY.lastIndex = 0
  if (QUERY.test(chunk)) return true
  if (!carry) return false
  const edge = carry + chunk.slice(0, QUERY_SPAN)
  QUERY.lastIndex = 0
  for (let m = QUERY.exec(edge); m; m = QUERY.exec(edge)) {
    if (m.index + m[0].length > carry.length) return true
  }
  return false
}

/** Failures in a row (exits, or spawns that throw) after which the host is not started again. */
export const MAX_FAILURES = 10
/** The longest wait between restarts. */
export const BACKOFF_CAP_MS = 30_000
/** A host up this long has recovered: its exit starts the count of failures over. */
export const UP_RESET_MS = 60_000

/** The wait before the restart after the `n`th failure in a row: 0, then 1, 2, 4, 8, 16 s, then BACKOFF_CAP_MS. */
export function backoffMs(n: number): number {
  return n <= 1 ? 0 : Math.min(BACKOFF_CAP_MS, 1000 * 2 ** (n - 2))
}

interface Sink {
  key: number
  cols: number
  rows: number
  palette?: AnswerPalette
  write: (answer: string) => void
  /** What the model was made with, for a rebuild with no snapshot yet. */
  opened: { cols: number; rows: number; palette?: AnswerPalette; appMouse: boolean }
  /** The latest snapshot the journal starts from. */
  snap?: AnswererSnapshot
  /** Everything given to the model since the snapshot (or since it was made), in order. */
  journal: JournalEntry[]
  /** Output in the journal, and where the journal starts: output and ops (resizes, palettes, app-mouse changes) given
   *  to the model before its first entry. */
  jChars: number
  jOffset: number
  jOps: number
  /** All output and ops given to the model. */
  fed: number
  ops: number
  /** Output handed to the side answering this terminal (the rest is held on main): the cutover offset. */
  sent: number
  /** Output given when the last snapshot request went, and whether its reply is still to come. */
  lastMark: number
  asking: boolean
  /** The journal lost its oldest output: a rebuild can only seed (see the top of this file). */
  degraded: boolean
  /** The last QUERY_SPAN of output fed, for a query cut across two chunks. */
  carry: string
}

/** Main's fallback: its handler (made at its first message), what waits for it, and the models opened in it. */
interface Local {
  handler: AnswerFallbackHandler | null
  loading: boolean
  /** Its handler could not be made: it drops what it is given. */
  broken: boolean
  pending: AnswerHostRequest[]
  /** Waiting for a turn, between two opens, or for its last answers once retired. */
  busy: boolean
  /** A host took over: it answers only what it was given, then closes. */
  retired: boolean
  keys: Set<number>
}

export interface AnswerHostClientOptions {
  /** Runs the batch flush FLUSH_MS from now (an unref'd timer; tests run it by hand), and gives a way to call it off. */
  schedule?: (fn: () => void) => (() => void) | void
  now?: () => number
  /** Main answers while no host is ready (answerFallback.ts). Without it, terminals go unanswered meanwhile. */
  fallback?: AnswerFallback
  /** Runs a restart `ms` from now (an unref'd timer). */
  retry?: (ms: number, fn: () => void) => void
}

let spawner: (() => AnswerHostTransport) | null = null
let transport: AnswerHostTransport | null = null
let ready = false
/** Shut down: nothing more is started, sent or answered. */
let dead = false
/** A timer that never keeps the process up. */
function timer(fn: () => void): () => void {
  const t = setTimeout(fn, FLUSH_MS)
  t.unref?.()
  return () => clearTimeout(t)
}
function later(ms: number, fn: () => void): void {
  const t = setTimeout(fn, ms)
  t.unref?.()
}
let schedule: (fn: () => void) => (() => void) | void = timer
let retry: (ms: number, fn: () => void) => void = later
let now: () => number = Date.now
let fallback: AnswerFallback | null = null
/** The fallback answering now: there is one exactly while a fallback is wired and no host is ready. */
let local: Local | null = null
let nextKey = 1
let appMouse = false
const sinks = new Map<number, Sink>()
/** Messages for a host before it said ready, in order (with no fallback only). */
let queue: AnswerHostRequest[] = []
/** Output not yet sent, in order across terminals (a terminal's chunks in a row, as one), and how much. */
let batch: Array<[number, string]> = []
let batchChars = 0
/** Calls off the flush the timer will run; null when none is due. */
let cancelFlush: (() => void) | null = null
/** Failures in a row, when the host said ready (null: not up), whether a restart waits, and whether it is given up on. */
let fails = 0
let upSince: number | null = null
let retrying = false
let gaveUp = false
/** Exits since start, for the log. */
let crashes = 0
/** Bumped by a reset and a shutdown: a restart put off before it does not run. */
let generation = 0
let overflows = 0

/** Wired by the app at start-up; tests inject their own. */
export function setAnswerHostSpawner(fn: (() => AnswerHostTransport) | null, opts: AnswerHostClientOptions = {}): void {
  spawner = fn
  if (opts.schedule) schedule = opts.schedule
  if (opts.now) now = opts.now
  if (opts.retry) retry = opts.retry
  if (opts.fallback) {
    fallback = opts.fallback
    if (!local && !(transport && ready)) {
      local = newLocal()
      if (appMouse) toLocal(local, { kind: 'app-mouse', allow: true })
    }
  }
}

/** At app start: wire the host and main's fallback, and start the host now where every terminal's pty is in main (Linux,
 *  macOS), so it is ready before the first query. On Windows only a terminal opened without the pty host needs it: it
 *  starts with that one. */
export function bootAnswerHost(fn: () => AnswerHostTransport, platform: NodeJS.Platform, fb?: AnswerFallback): void {
  setAnswerHostSpawner(fn, fb ? { fallback: fb } : {})
  if (platform !== 'win32') startAnswerHost()
}

/** How many times a terminal's journal has dropped output since start (see the top of this file). */
export function answerJournalOverflows(): number {
  return overflows
}

function send(msg: AnswerHostRequest): void {
  if (transport && ready) {
    try { transport.postMessage(msg) } catch (e) { console.error('[answer host] post failed:', e) }
    return
  }
  if (local) { toLocal(local, msg); return }
  if (transport) queue.push(msg)
  // No side at all (between restarts with no fallback, or given up on): the journal keeps it for the next host.
}

function newLocal(): Local {
  return { handler: null, loading: false, broken: false, pending: [], busy: false, retired: false, keys: new Set() }
}

function toLocal(l: Local, msg: AnswerHostRequest): void {
  if (l.broken) return
  if (msg.kind === 'open') l.keys.add(msg.key)
  else if (msg.kind === 'close') l.keys.delete(msg.key)
  l.pending.push(msg)
  pumpLocal(l)
}

/** Hands the fallback what waits for it, in order, a turn between two opens (making a model is the costly part). */
function pumpLocal(l: Local): void {
  const tqt = tqAbs()
  try { pumpLocalTq(l) } finally { if (true) tqIv('pump', tqt) }
}
function pumpLocalTq(l: Local): void {
  if (l.busy || l.broken) return
  if (!l.handler) {
    // Nothing for it yet (or ever, once retired): it is made only when it has work.
    if (l.loading || l.pending.length === 0) return
    l.loading = true
    let made: AnswerFallbackHandler | Promise<AnswerFallbackHandler>
    try {
      made = fallback!((r) => onLocalReply(l, r))
    } catch (e) {
      localBroke(l, e)
      return
    }
    if (made instanceof Promise) {
      made.then((h) => { l.loading = false; l.handler = h; pumpLocal(l) }, (e) => localBroke(l, e))
      return
    }
    l.loading = false
    l.handler = made
  }
  const h = l.handler
  while (l.pending.length > 0) {
    const msg = l.pending.shift()!
    const tqh = tqAbs()
    try { h.handle(msg) } catch (e) { console.error('[answer host] main\'s fallback failed a message:', e) }
    tqIv('hdl', tqh)
    // A turn after each open, whatever is queued yet: a cutover's opens come one send at a time.
    if (msg.kind === 'open') {
      l.busy = true
      setImmediate(() => { l.busy = false; pumpLocal(l) })
      return
    }
  }
  if (l.retired) closeLocal(l)
}

function localBroke(l: Local, e: unknown): void {
  console.error('[answer host] main\'s fallback could not be made; terminals in main wait for the host:', e)
  l.loading = false
  l.broken = true
  l.pending = []
}

/** A retired fallback, once it has parsed all it was given (its answers out): its models closed. */
function closeLocal(l: Local): void {
  // Only pumpLocal calls it, with the handler made and no turn waited for; busy from here on, it is pumped no more.
  const h = l.handler!
  l.busy = true
  void h.flushed().then(() => {
    for (const key of l.keys) {
      try { h.handle({ kind: 'close', key }) } catch { /* gone with it */ }
    }
    l.keys.clear()
  })
}

/** A model's answer: to its terminal's pty, from whichever side, current or retired, gave it. */
function deliver(m: { key: number; data: unknown }): void {
  if (typeof m.data !== 'string') return
  const s = sinks.get(m.key)
  if (!s) return
  try { s.write(m.data) } catch { /* the pty closed */ }
}

function onSnapshotReply(m: Extract<AnswerHostReply, { kind: 'snapshot' }>): void {
  const tqt = tqAbs()
  try { onSnapshotReplyTq(m) } finally { if (true) tqIv('snap', tqt) }
}
function onSnapshotReplyTq(m: Extract<AnswerHostReply, { kind: 'snapshot' }>): void {
  const s = sinks.get(m.key)
  if (!s) return
  s.asking = false
  if (m.snap && typeof m.snap === 'object' && Number.isInteger(m.snap.offset) && Number.isInteger(m.snap.ops)) {
    onSnapshot(s, m.snap)
  }
}

function onLocalReply(l: Local, m: AnswerHostReply): void {
  if (dead || !m || typeof m !== 'object') return
  if (m.kind === 'answer') deliver(m)
  // A retired fallback's snapshot is not asked for any more.
  else if (m.kind === 'snapshot' && local === l) onSnapshotReply(m)
}

/** Drops what is held and its timer: on shutdown and reset. */
function dropBatch(): void {
  if (cancelFlush) cancelFlush()
  cancelFlush = null
  batch = []
  batchChars = 0
}

function flush(): void {
  const tqt = tqAbs()
  try { flushTq() } finally { if (true) tqIv('flush', tqt) }
}
function flushTq(): void {
  if (cancelFlush) cancelFlush()
  cancelFlush = null
  if (batch.length === 0) return
  const items = batch
  batch = []
  batchChars = 0
  for (const [key, data] of items) sinks.get(key)!.sent += data.length
  send({ kind: 'data', items })
  const asked = new Set<number>()
  for (const [key] of items) {
    if (asked.has(key)) continue
    asked.add(key)
    const s = sinks.get(key)!
    if (s.asking || s.fed - s.lastMark < SNAPSHOT_EVERY_CHARS) continue
    s.asking = true
    s.lastMark = s.fed
    send({ kind: 'snapshot', key, mark: s.fed })
  }
}

function journal(s: Sink, e: JournalEntry): void {
  s.journal.push(e)
  if (e.t !== 'd') { s.ops++; return }
  s.fed += e.s.length
  s.jChars += e.s.length
  if (s.jChars <= JOURNAL_MAX_CHARS) return
  // Dropped whole from the front, ops included; the last piece is cut to leave exactly JOURNAL_MAX_CHARS.
  while (s.jChars > JOURNAL_MAX_CHARS) {
    const head = s.journal[0]
    if (head.t !== 'd') { s.journal.shift(); s.jOps++; continue }
    const over = s.jChars - JOURNAL_MAX_CHARS
    if (head.s.length <= over) {
      s.journal.shift()
      s.jChars -= head.s.length
      s.jOffset += head.s.length
    } else {
      s.journal[0] = { t: 'd', s: head.s.slice(over) }
      s.jChars -= over
      s.jOffset += over
    }
  }
  if (!s.degraded) {
    s.degraded = true
    if (overflows === 0) {
      console.error(`[answer host] a terminal's model gave no snapshot in ${JOURNAL_MAX_CHARS} chars of output; ` +
        'its oldest output is dropped, and a rebuild before its next snapshot can lose a mode it set (logged once)')
    }
    overflows++
  }
}

/** Takes a snapshot the model sent: the journal then starts where it was taken. One that does not fall inside the
 *  journal (taken at output already dropped, or not matching what was sent) is ignored. */
function onSnapshot(s: Sink, snap: AnswererSnapshot): void {
  const { offset, ops } = snap
  if (offset < s.jOffset || offset > s.fed || ops < s.jOps || ops > s.ops) return
  let i = 0
  let c = s.jOffset
  let o = s.jOps
  let cut: string | null = null
  while (i < s.journal.length) {
    const e = s.journal[i]
    if (e.t !== 'd') {
      if (o >= ops) break
      o++
      i++
      continue
    }
    if (c >= offset) break
    if (c + e.s.length <= offset) {
      c += e.s.length
      i++
      continue
    }
    cut = e.s.slice(offset - c)
    c = offset
    break
  }
  if (c !== offset || o !== ops) return
  const rest = s.journal.slice(cut === null ? i : i + 1)
  if (cut !== null) rest.unshift({ t: 'd', s: cut })
  s.journal = rest
  s.jChars -= offset - s.jOffset
  s.jOffset = offset
  s.jOps = ops
  s.snap = snap
  s.degraded = false
}

/** The journal up to output offset `x` (a sink's sent): every op (none lies after x, see the top of this file) and the
 *  output before x. An entry never spans x: each is one feed, and a flush sends every feed held, whole. */
function journalTo(s: Sink, x: number): JournalEntry[] {
  const out: JournalEntry[] = []
  let c = s.jOffset
  for (const e of s.journal) {
    if (e.t !== 'd') { out.push(e); continue }
    if (c >= x) break
    out.push(e)
    c += e.s.length
  }
  return out
}

/** Adjacent output entries as one, so a replay is few writes. */
function compact(entries: JournalEntry[]): JournalEntry[] {
  const out: JournalEntry[] = []
  for (const e of entries) {
    const last = out[out.length - 1]
    if (e.t === 'd' && last && last.t === 'd') out[out.length - 1] = { t: 'd', s: last.s + e.s }
    else out.push(e)
  }
  return out
}

/** A model for a new terminal, or, for one rebuilt at a cutover, from its snapshot and journal up to its `sent` (X). */
function openMsg(s: Sink, rebuild: boolean): AnswerHostRequest {
  if (!rebuild) {
    // The side's own app-mouse setting is main's (every change goes to it in order), so a new model needs none named.
    const o = s.opened
    return { kind: 'open', key: s.key, cols: o.cols, rows: o.rows, ...(o.palette ? { palette: o.palette } : {}) }
  }
  const upTo = journalTo(s, s.sent)
  if (s.degraded) {
    const seed = upTo.map((e) => (e.t === 'd' ? e.s : '')).join('')
    return {
      kind: 'open',
      key: s.key,
      cols: s.cols,
      rows: s.rows,
      ...(s.palette ? { palette: s.palette } : {}),
      appMouse,
      at: { offset: s.sent - seed.length, ops: s.ops },
      // Never empty: a journal that overflowed still holds JOURNAL_MAX_CHARS of output, less what is held (FLUSH_CHARS).
      seed,
    }
  }
  const o = s.opened
  return {
    kind: 'open',
    key: s.key,
    cols: o.cols,
    rows: o.rows,
    ...(o.palette ? { palette: o.palette } : {}),
    appMouse: o.appMouse,
    at: { offset: s.jOffset, ops: s.jOps },
    ...(s.snap ? { restore: s.snap } : {}),
    replay: compact(upTo),
  }
}

/** The new side's models: the app-mouse setting first (each open names its model's own, so it counts as no model's op),
 *  then every live terminal's, rebuilt up to its X, before anything newer. */
function rebuildAll(): void {
  const tqt = tqAbs()
  try { rebuildAllTq() } finally { if (true) tqIv('cut', tqt) }
}
function rebuildAllTq(): void {
  for (const s of sinks.values()) s.asking = false
  if (appMouse) send({ kind: 'app-mouse', allow: true })
  for (const s of sinks.values()) send(openMsg(s, true))
}

/** Start the host now, so it is ready before the first terminal asks anything; a no-op when it is started, a restart
 *  waits its backoff, or it is given up on. */
export function startAnswerHost(): void {
  const tqt = tqAbs()
  try { startAnswerHostTq() } finally { if (true) tqIv('cut', tqt) }
}
function startAnswerHostTq(): void {
  if (transport || dead || gaveUp || retrying || !spawner) return
  let t: AnswerHostTransport
  try {
    t = spawner()
  } catch (e) {
    console.error('[answer host] could not start:', e)
    failed('did not start')
    return
  }
  transport = t
  ready = false
  queue = []
  t.onMessage((m) => onReply(t, m))
  t.onExit((code) => onHostExit(t, code))
  // With no fallback, the host's opens wait in its queue; with one, they go when it is ready (the cutover).
  if (!local) rebuildAll()
}

/** Counts a failure in a row, and restarts after its backoff, or gives up after MAX_FAILURES. */
function failed(what: string): void {
  fails++
  if (fails >= MAX_FAILURES) {
    gaveUp = true
    console.error(`[answer host] ${what}: ${MAX_FAILURES} failures in a row, so it is not started again; terminals in ` +
      `main are ${local ? 'answered in main' : 'unanswered'} from now on`)
    return
  }
  const ms = backoffMs(fails)
  console.error(`[answer host] ${what} (failure ${fails} in a row); ${ms === 0 ? 'restarting' : `restarting in ${ms} ms`}`)
  if (ms === 0) { startAnswerHost(); return }
  retrying = true
  const g = generation
  retry(ms, () => {
    if (g !== generation) return
    retrying = false
    startAnswerHost()
  })
}

function onReply(t: AnswerHostTransport, m: AnswerHostReply): void {
  const tqt = tqAbs()
  try { onReplyTq(t, m) } finally { if (m && m.kind === 'ready') tqIv('cut', tqt) }
}
function onReplyTq(t: AnswerHostTransport, m: AnswerHostReply): void {
  if (transport !== t || !m || typeof m !== 'object') return
  if (m.kind === 'ready') {
    if (ready) return
    ready = true
    upSince = now()
    const q = queue
    queue = []
    for (const msg of q) send(msg)
    if (local) {
      // The cutover to the host, at X = each sink's sent (see the top of this file): what is held goes to the host.
      const l = local
      local = null
      l.retired = true
      pumpLocal(l)
      rebuildAll()
    }
    return
  }
  if (m.kind === 'answer') { deliver(m); return }
  if (m.kind === 'snapshot') onSnapshotReply(m)
}

function onHostExit(t: AnswerHostTransport, code: number): void {
  const tqt = tqAbs()
  try { onHostExitTq(t, code) } finally { if (true) tqIv('cut', tqt) }
}
function onHostExitTq(t: AnswerHostTransport, code: number): void {
  if (transport !== t) return
  const wasReady = ready
  transport = null
  ready = false
  queue = []
  crashes++
  if (upSince !== null && now() - upSince >= UP_RESET_MS) fails = 0
  upSince = null
  if (wasReady && fallback) {
    // The cutover to main's fallback, at X = each sink's sent: what is held is not yet the dead host's, and goes to the
    // fallback live. A query the dead host was given but had not answered is lost, never answered twice (see the top).
    local = newLocal()
    rebuildAll()
  } else if (!local) {
    // No side until the next host: what is held goes nowhere, counted as sent, so the next host replays it (muted).
    flush()
    for (const s of sinks.values()) s.asking = false
  }
  failed(`exited (code ${code}; ${crashes} since start, ${sinks.size} terminal${sinks.size === 1 ? '' : 's'} in main)`)
}

const NO_SINK: AnswerSink = { feed() {}, resize() {}, setPalette() {}, close() {} }

/** Whether nothing answers terminals in main and nothing ever will: shut down, or given up on with no fallback. */
const silent = (): boolean => dead || (gaveUp && !local)

/** A terminal's line to its model. Starts the host if it is not up; with nothing to answer at all (none wired, shut
 *  down, or given up on with no fallback), a sink that does nothing. */
export function openAnswers(opts: AnswerSinkOptions): AnswerSink {
  startAnswerHost()
  if (!spawner || silent()) return NO_SINK
  const s: Sink = {
    key: nextKey++,
    cols: opts.cols,
    rows: opts.rows,
    write: opts.write,
    opened: { cols: opts.cols, rows: opts.rows, appMouse, ...(opts.palette ? { palette: opts.palette } : {}) },
    journal: [],
    jChars: 0,
    jOffset: 0,
    jOps: 0,
    fed: 0,
    ops: 0,
    sent: 0,
    lastMark: 0,
    asking: false,
    degraded: false,
    carry: '',
  }
  if (opts.palette) s.palette = opts.palette
  let closed = false
  sinks.set(s.key, s)
  send(openMsg(s, false))
  return {
    feed(data) {
      if (closed || silent() || !data) return
      let tqa = tqAbs()
      journal(s, { t: 'd', s: data })
      tqIv('jrnl', tqa); tqa = tqAbs()
      const asks = asksSomething(s.carry, data)
      tqIv('scan', tqa); tqa = tqAbs()
      s.carry = data.length >= QUERY_SPAN ? data.slice(-QUERY_SPAN) : (s.carry + data).slice(-QUERY_SPAN)
      const last = batch[batch.length - 1]
      if (last && last[0] === s.key) last[1] += data
      else batch.push([s.key, data])
      batchChars += data.length
      tqIv('bat', tqa)
      if (asks || batchChars >= FLUSH_CHARS) flush()
      else if (!cancelFlush) cancelFlush = schedule(flush) || (() => {})
    },
    resize(cols, rows) {
      if (closed || silent()) return
      s.cols = cols
      s.rows = rows
      flush()
      journal(s, { t: 'r', cols, rows })
      send({ kind: 'resize', key: s.key, cols, rows })
    },
    setPalette(palette) {
      if (closed || silent()) return
      s.palette = palette
      flush()
      journal(s, { t: 'p', palette })
      send({ kind: 'palette', key: s.key, palette })
    },
    close() {
      if (closed) return
      closed = true
      if (silent()) { sinks.delete(s.key); return }
      flush()
      sinks.delete(s.key)
      send({ kind: 'close', key: s.key })
    },
  }
}

/** Whether programs may have the mouse: the app's one setting, for every terminal in main. */
export function setAnswersAppMouse(allow: boolean): void {
  appMouse = allow === true
  if (silent()) return
  // After the output fed before it, as every model applies it; journaled even with no side up, for the next one.
  flush()
  for (const s of sinks.values()) journal(s, { t: 'm', allow: appMouse })
  send({ kind: 'app-mouse', allow: appMouse })
}

/** Live sinks. For the leak test and diagnostics. */
export function answerSinkCount(): number {
  return sinks.size
}

/** On the way out. */
export function shutdownAnswerHost(): void {
  dead = true
  generation++
  dropBatch()
  const t = transport
  transport = null
  if (t) { try { t.kill() } catch { /* already gone */ } }
  const l = local
  local = null
  if (l) { l.retired = true; l.pending = []; pumpLocal(l) }
}

/** @internal test-only */
export function _resetAnswerHostClientForTests(): void {
  try { transport?.kill() } catch { /* already gone */ }
  const l = local
  if (l) { l.retired = true; l.pending = []; pumpLocal(l) }
  generation++
  spawner = null
  transport = null
  ready = false
  dead = false
  schedule = timer
  retry = later
  now = Date.now
  fallback = null
  local = null
  nextKey = 1
  appMouse = false
  sinks.clear()
  queue = []
  dropBatch()
  fails = 0
  upSince = null
  retrying = false
  gaveUp = false
  crashes = 0
  overflows = 0
}
