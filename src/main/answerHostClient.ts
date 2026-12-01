// Main's side of the answer host (answerHost.ts): one sink per pty that lives in main, through which terminalManager
// feeds the model its output and size, and through which the model's answers come back to that pty.
//
// Cheap on main by design: output is handed over as it comes, batched once per turn of the event loop, and nothing is
// parsed here. Ordering holds across the wire: a resize, a palette or a close goes after the output fed before it.
//
// The host restarts if it dies (a few times a minute at most): each live terminal's model is made again, seeded with
// that terminal's recent output, so it knows where the cursor is without answering anything twice.
import type { AnswerHostReply, AnswerHostRequest } from './answerHost'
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

/** Output kept per terminal to seed a restarted host's model: this sink's own last SEED_TAIL_CHARS of output (whole chunks,
 *  so a little more), not main's history buffer. The seed is parsed muted. It rebuilds the screen and the cursor once an
 *  absolute move or a screenful of lines falls inside it; a mode, margin or colour set before the window is not in it,
 *  so after a restart a report of that one can differ from before. */
export const SEED_TAIL_CHARS = 64 * 1024
/** Restarts allowed in RESTART_WINDOW_MS before the host is left down (terminals then go unanswered). */
export const MAX_RESTARTS = 3
export const RESTART_WINDOW_MS = 60_000

interface Sink {
  key: number
  cols: number
  rows: number
  palette?: AnswerPalette
  write: (answer: string) => void
  /** The latest output, oldest first, within SEED_TAIL_CHARS (a chunk may start the window early). */
  tail: string[]
  tailChars: number
}

export interface AnswerHostClientOptions {
  /** Runs the batch flush after this turn (setImmediate; tests run it by hand). */
  schedule?: (fn: () => void) => void
  now?: () => number
}

let spawner: (() => AnswerHostTransport) | null = null
let transport: AnswerHostTransport | null = null
let ready = false
let dead = false
let schedule: (fn: () => void) => void = (fn) => { setImmediate(fn) }
let now: () => number = Date.now
let nextKey = 1
let appMouse = false
const sinks = new Map<number, Sink>()
/** Messages for the host before it said ready, in order. */
let queue: AnswerHostRequest[] = []
/** Output not yet sent, in order across terminals. */
let batch: Array<[number, string]> = []
let flushScheduled = false
let restarts: number[] = []

/** Wired by the app at start-up; tests inject their own. */
export function setAnswerHostSpawner(fn: (() => AnswerHostTransport) | null, opts: AnswerHostClientOptions = {}): void {
  spawner = fn
  if (opts.schedule) schedule = opts.schedule
  if (opts.now) now = opts.now
}

function send(msg: AnswerHostRequest): void {
  if (!transport) return
  if (!ready) { queue.push(msg); return }
  try { transport.postMessage(msg) } catch (e) { console.error('[answer host] post failed:', e) }
}

function flush(): void {
  flushScheduled = false
  if (batch.length === 0) return
  const items = batch
  batch = []
  send({ kind: 'data', items })
}

function openMsg(s: Sink, seed?: string): AnswerHostRequest {
  return {
    kind: 'open',
    key: s.key,
    cols: s.cols,
    rows: s.rows,
    ...(s.palette ? { palette: s.palette } : {}),
    ...(seed ? { seed } : {}),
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
  // A restart: every live terminal's model again, from its recent output, before anything newer.
  for (const s of sinks.values()) send(openMsg(s, s.tail.join('')))
  if (appMouse) send({ kind: 'app-mouse', allow: true })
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
  }
}

function onHostExit(t: AnswerHostTransport, code: number): void {
  if (transport !== t) return
  transport = null
  ready = false
  queue = []
  // Output batched for the dead host is in each terminal's tail, which seeds the next one. A query in that batch (in flight
  // when the host died) is therefore never answered: the seed is muted. It gets no reply, never two.
  batch = []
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

function keepTail(s: Sink, data: string): void {
  s.tail.push(data)
  s.tailChars += data.length
  while (s.tail.length > 1 && s.tailChars - s.tail[0].length >= SEED_TAIL_CHARS) s.tailChars -= s.tail.shift()!.length
}

const NO_SINK: AnswerSink = { feed() {}, resize() {}, setPalette() {}, close() {} }

/** A terminal's line to its model. Starts the host if it is not up; with no host at all (none wired, or given up on), a
 *  sink that does nothing. */
export function openAnswers(opts: AnswerSinkOptions): AnswerSink {
  startAnswerHost()
  if (!spawner || dead) return NO_SINK
  const s: Sink = { key: nextKey++, cols: opts.cols, rows: opts.rows, write: opts.write, tail: [], tailChars: 0 }
  if (opts.palette) s.palette = opts.palette
  let closed = false
  sinks.set(s.key, s)
  send(openMsg(s))
  return {
    feed(data) {
      if (closed || dead || !data) return
      keepTail(s, data)
      batch.push([s.key, data])
      if (!flushScheduled) {
        flushScheduled = true
        schedule(flush)
      }
    },
    resize(cols, rows) {
      if (closed || dead) return
      s.cols = cols
      s.rows = rows
      flush()
      send({ kind: 'resize', key: s.key, cols, rows })
    },
    setPalette(palette) {
      if (closed || dead) return
      s.palette = palette
      flush()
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
  if (transport) send({ kind: 'app-mouse', allow: appMouse })
}

/** Live sinks. For the leak test and diagnostics. */
export function answerSinkCount(): number {
  return sinks.size
}

/** On the way out. */
export function shutdownAnswerHost(): void {
  dead = true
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
  schedule = (fn) => { setImmediate(fn) }
  now = Date.now
  nextKey = 1
  appMouse = false
  sinks.clear()
  queue = []
  batch = []
  flushScheduled = false
  restarts = []
}
