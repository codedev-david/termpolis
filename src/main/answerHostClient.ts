// Main's side of the answer host (answerHost.ts): one sink per pty that lives in main, through which terminalManager
// feeds the model its output and size, and through which the model's answers come back to that pty.
//
// Cheap on main by design: nothing is parsed here, and output goes over in few messages. It is held up to FLUSH_MS and
// sent in one message for every terminal, sooner once FLUSH_CHARS of it is held, and at once when a chunk holds a query
// (or completes one cut across two chunks): a quick look for the queries the model answers (asksSomething), which can
// only send early, never answer. Ordering holds across the wire: a resize, a palette, an app-mouse change or a close
// sends what is held first, so it goes after the output fed before it. What is held is in the journal already, so a
// restarted host replays it (below).
//
// The host restarts if it dies (a few times a minute at most), and each live terminal's model is made again exactly as it
// was. Every SNAPSHOT_EVERY_CHARS of a terminal's output, main asks its model for a snapshot of its whole state
// (answerSnapshot.ts), and keeps the latest one and a journal of everything given to the model since: output, resizes,
// palettes, app-mouse changes. A restarted host rebuilds the model from the snapshot and replays the journal, muted, so it
// answers what comes next as a model that never died would, and answers nothing twice.
//
// A query in flight when the host dies (sent, not yet answered) is in the journal, and the replay is muted: it gets no
// reply, never two.
//
// The journal is bounded: past JOURNAL_MAX_CHARS of output, which happens only when a model does not reply to snapshot
// requests (its terminal's output never comes back to between sequences, or the host is stuck), the oldest output is
// dropped, counted (answerJournalOverflows) and logged once. A restart from that journal falls back to seeding the model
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

/** Output (UTF-16 units) between a terminal's snapshot requests. */
export const SNAPSHOT_EVERY_CHARS = 64 * 1024
/** Output a terminal's journal holds at most; past it the oldest is dropped (see the top of this file). */
export const JOURNAL_MAX_CHARS = 1024 * 1024
/** The longest output waits on main before it goes to the host, and the most held before it goes at once. */
export const FLUSH_MS = 4
export const FLUSH_CHARS = 64 * 1024
/** The end of a chunk kept to find a query cut across two chunks. */
export const QUERY_SPAN = 128

// The queries the model answers (ANSWERED_CSI, ANSWERED_DCS, ANSWERED_OSC_COLORS in terminalQueries.ts), each up to where
// it is answered: CSI DA1, DA2, DSR, DECXCPR, DECRQM; DCS DECRQSS to its ST; OSC 4/10/11/12 with a `?` to its BEL or ST.
// Loose on purpose (a parameter it does not check only sends early); ESC and its C1 form both open a sequence.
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

/** Restarts allowed in RESTART_WINDOW_MS before the host is left down (terminals then go unanswered). */
export const MAX_RESTARTS = 3
export const RESTART_WINDOW_MS = 60_000

interface Sink {
  key: number
  cols: number
  rows: number
  palette?: AnswerPalette
  write: (answer: string) => void
  /** What the model was made with, for a restart with no snapshot yet. */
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
  /** Output given when the last snapshot request went, and whether its reply is still to come. */
  lastMark: number
  asking: boolean
  /** The journal lost its oldest output: a restart can only seed (see the top of this file). */
  degraded: boolean
  /** The last QUERY_SPAN of output fed, for a query cut across two chunks. */
  carry: string
}

export interface AnswerHostClientOptions {
  /** Runs the batch flush FLUSH_MS from now (an unref'd timer; tests run it by hand), and gives a way to call it off. */
  schedule?: (fn: () => void) => (() => void) | void
  now?: () => number
}

let spawner: (() => AnswerHostTransport) | null = null
let transport: AnswerHostTransport | null = null
let ready = false
let dead = false
/** A timer that never keeps the process up. */
function timer(fn: () => void): () => void {
  const t = setTimeout(fn, FLUSH_MS)
  t.unref?.()
  return () => clearTimeout(t)
}
let schedule: (fn: () => void) => (() => void) | void = timer
let now: () => number = Date.now
let nextKey = 1
let appMouse = false
const sinks = new Map<number, Sink>()
/** Messages for the host before it said ready, in order. */
let queue: AnswerHostRequest[] = []
/** Output not yet sent, in order across terminals (a terminal's chunks in a row, as one), and how much. */
let batch: Array<[number, string]> = []
let batchChars = 0
/** Calls off the flush the timer will run; null when none is due. */
let cancelFlush: (() => void) | null = null
let restarts: number[] = []
let overflows = 0

/** Wired by the app at start-up; tests inject their own. */
export function setAnswerHostSpawner(fn: (() => AnswerHostTransport) | null, opts: AnswerHostClientOptions = {}): void {
  spawner = fn
  if (opts.schedule) schedule = opts.schedule
  if (opts.now) now = opts.now
}

/** At app start: wire the host, and start it now where every terminal's pty is in main (Linux, macOS), so it is ready
 *  before the first query. On Windows only a terminal opened without the pty host needs it: it starts with that one. */
export function bootAnswerHost(fn: () => AnswerHostTransport, platform: NodeJS.Platform): void {
  setAnswerHostSpawner(fn)
  if (platform !== 'win32') startAnswerHost()
}

/** How many times a terminal's journal has dropped output since start (see the top of this file). */
export function answerJournalOverflows(): number {
  return overflows
}

function send(msg: AnswerHostRequest): void {
  if (!transport) return
  if (!ready) { queue.push(msg); return }
  try { transport.postMessage(msg) } catch (e) { console.error('[answer host] post failed:', e) }
}

/** Drops what is held and its timer: on host exit (the journal has it), on shutdown and reset. */
function dropBatch(): void {
  if (cancelFlush) cancelFlush()
  cancelFlush = null
  batch = []
  batchChars = 0
}

function flush(): void {
  if (cancelFlush) cancelFlush()
  cancelFlush = null
  if (batch.length === 0) return
  const items = batch
  batch = []
  batchChars = 0
  send({ kind: 'data', items })
  const asked = new Set<number>()
  for (const [key] of items) {
    if (asked.has(key)) continue
    asked.add(key)
    const s = sinks.get(key)
    if (!s || s.asking || s.fed - s.lastMark < SNAPSHOT_EVERY_CHARS) continue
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
        'its oldest output is dropped, and a restart before its next snapshot can lose a mode it set (logged once)')
    }
    overflows++
  }
}

/** Takes a snapshot the host sent: the journal then starts where it was taken. One that does not fall inside the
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

/** A model for a new terminal, or, for one a restarted host is to rebuild, from its snapshot and journal. */
function openMsg(s: Sink, restart: boolean): AnswerHostRequest {
  if (!restart) {
    // The host's own app-mouse setting is main's (every change goes to it in order), so a new model needs none named.
    const o = s.opened
    return { kind: 'open', key: s.key, cols: o.cols, rows: o.rows, ...(o.palette ? { palette: o.palette } : {}) }
  }
  if (s.degraded) {
    const seed = s.journal.map((e) => (e.t === 'd' ? e.s : '')).join('')
    return {
      kind: 'open',
      key: s.key,
      cols: s.cols,
      rows: s.rows,
      ...(s.palette ? { palette: s.palette } : {}),
      appMouse,
      at: { offset: s.fed - seed.length, ops: s.ops },
      // Never empty: a journal that overflowed still holds JOURNAL_MAX_CHARS of output.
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
    replay: compact(s.journal),
  }
}

/** Start the host now, so it is ready before the first terminal asks anything; a no-op when started or given up on. */
export function startAnswerHost(): void {
  if (transport || dead || !spawner) return
  let t: AnswerHostTransport
  try {
    t = spawner()
  } catch (e) {
    console.error('[answer host] could not start; terminals in main go unanswered:', e)
    dead = true
    return
  }
  transport = t
  ready = false
  queue = []
  t.onMessage((m) => onReply(t, m))
  t.onExit((code) => onHostExit(t, code))
  // A restart: the host's setting first (each open names its model's own, so this counts as no model's op), then every
  // live terminal's model again, before anything newer.
  if (appMouse) send({ kind: 'app-mouse', allow: true })
  for (const s of sinks.values()) send(openMsg(s, true))
}

function onReply(t: AnswerHostTransport, m: AnswerHostReply): void {
  if (transport !== t || !m || typeof m !== 'object') return
  if (m.kind === 'ready') {
    ready = true
    const q = queue
    queue = []
    for (const msg of q) send(msg)
    return
  }
  if (m.kind === 'answer' && typeof m.data === 'string') {
    const s = sinks.get(m.key)
    if (!s) return
    try { s.write(m.data) } catch { /* the pty closed */ }
    return
  }
  if (m.kind === 'snapshot') {
    const s = sinks.get(m.key)
    if (!s) return
    s.asking = false
    if (m.snap && typeof m.snap === 'object' && Number.isInteger(m.snap.offset) && Number.isInteger(m.snap.ops)) {
      onSnapshot(s, m.snap)
    }
  }
}

function onHostExit(t: AnswerHostTransport, code: number): void {
  if (transport !== t) return
  transport = null
  ready = false
  queue = []
  // Output batched for the dead host is in each terminal's journal, which the next host replays muted (see the top).
  dropBatch()
  for (const s of sinks.values()) s.asking = false
  const at = now()
  restarts = restarts.filter((r) => at - r < RESTART_WINDOW_MS)
  if (restarts.length >= MAX_RESTARTS) {
    console.error(`[answer host] exited (code ${code}) ${MAX_RESTARTS + 1} times in a minute; terminals in main go unanswered`)
    dead = true
    return
  }
  restarts.push(at)
  console.error(`[answer host] exited (code ${code}); restarting`)
  startAnswerHost()
}

const NO_SINK: AnswerSink = { feed() {}, resize() {}, setPalette() {}, close() {} }

/** A terminal's line to its model. Starts the host if it is not up; with no host at all (none wired, or given up on), a
 *  sink that does nothing. */
export function openAnswers(opts: AnswerSinkOptions): AnswerSink {
  startAnswerHost()
  if (!spawner || dead) return NO_SINK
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
      if (closed || dead || !data) return
      journal(s, { t: 'd', s: data })
      const asks = asksSomething(s.carry, data)
      s.carry = data.length >= QUERY_SPAN ? data.slice(-QUERY_SPAN) : (s.carry + data).slice(-QUERY_SPAN)
      const last = batch[batch.length - 1]
      if (last && last[0] === s.key) last[1] += data
      else batch.push([s.key, data])
      batchChars += data.length
      if (asks || batchChars >= FLUSH_CHARS) flush()
      else if (!cancelFlush) cancelFlush = schedule(flush) || (() => {})
    },
    resize(cols, rows) {
      if (closed || dead) return
      s.cols = cols
      s.rows = rows
      flush()
      journal(s, { t: 'r', cols, rows })
      send({ kind: 'resize', key: s.key, cols, rows })
    },
    setPalette(palette) {
      if (closed || dead) return
      s.palette = palette
      flush()
      journal(s, { t: 'p', palette })
      send({ kind: 'palette', key: s.key, palette })
    },
    close() {
      if (closed) return
      closed = true
      sinks.delete(s.key)
      if (dead) return
      flush()
      send({ kind: 'close', key: s.key })
    },
  }
}

/** Whether programs may have the mouse: the app's one setting, for every terminal in main. */
export function setAnswersAppMouse(allow: boolean): void {
  appMouse = allow === true
  if (!transport) return
  // After the output fed before it, as every model applies it.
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
  dropBatch()
  const t = transport
  transport = null
  if (t) { try { t.kill() } catch { /* already gone */ } }
}

/** @internal test-only */
export function _resetAnswerHostClientForTests(): void {
  try { transport?.kill() } catch { /* already gone */ }
  spawner = null
  transport = null
  ready = false
  dead = false
  schedule = timer
  now = Date.now
  nextKey = 1
  appMouse = false
  sinks.clear()
  queue = []
  dropBatch()
  restarts = []
  overflows = 0
}
