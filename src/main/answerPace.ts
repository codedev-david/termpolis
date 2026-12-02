import { tqAbs, tqEv, tqIv } from './tqProbe'
// How the models of one process take their output (TERMQUERY): through xterm's own write, in pieces of at most
// PIECE_CHARS, one piece in xterm at a time per model, round robin with the other models that have work
// (terminalAnswerer.ts writes through this, never to the Terminal directly).
//
// Why: xterm's write parses all it holds for up to 12 ms before it yields, so a model handed a whole flood kept the
// process busy for slice after slice, and a query from another terminal, and every message the process reads, waited
// behind them. Here a model holds at most one piece in xterm. When its piece is parsed (xterm's write callback) and
// another model has work, its next piece waits for a round (a setImmediate), so the others' pieces, and the process's
// messages, come first: a query in a quiet terminal is answered after at most one piece of each busy model. A model
// with the process to itself hands its next piece from the callback, inside xterm's slice, and costs no timer; except in
// main (the in-process fallback, setPaceYieldAlways), where every piece waits for a round, so the user's keys never wait
// behind more than one piece.
//
// Only xterm's public write: xterm keeps a sequence or a surrogate pair cut between pieces, as it does one cut between
// two writes, and waits on a parser handler that returns a promise.
//
// Ordering is a write's: a model's writes are parsed in the order made, and each callback runs after its write is parsed
// and before the next one is. Callbacks never run inside write().

/** The most output one model hands xterm at a time. */
export const PIECE_CHARS = 16 * 1024

/** xterm's write: `cb` runs once `data` is parsed. */
export type TermWrite = (data: string, cb: () => void) => void

export interface PacedWriter {
  /** Parse `data` after everything written before it; then call `cb`. An empty write only waits its turn. */
  write(data: string, cb?: () => void): void
  /** Nothing more goes to xterm. Callbacks still waiting run now, in order, so nothing waiting on one hangs. */
  dispose(): void
}

interface Entry { s: string; cb?: () => void }
/** A write handed to xterm: its callback, and whether it has run. */
interface Part { cb?: () => void; ran: boolean }

interface Pacer {
  q: Entry[]
  /** The piece in xterm, or null. */
  inFlight: Part[] | null
  /** Waiting for a round. */
  waiting: boolean
  disposed: boolean
  send: TermWrite
}

/** Models with output queued or a piece in xterm. */
const busy = new Set<Pacer>()
/** Every piece, even a lone model's, waits for a round (main's in-process fallback, answerHostClient.ts): there, xterm's
 *  own slice (12 ms of parsing before it yields) would stand between the user's keys and their echo. */
let yieldAlways = false
/** Models waiting for the next round, in order. */
let waitingRound: Pacer[] = []
let scheduled = false

/** Runs a model's callback: one that throws costs that callback, never the round or xterm's loop. */
function call(cb: (() => void) | undefined): void {
  if (!cb) return
  try { cb() } catch (e) { console.error('[answers] a parse callback threw:', e) }
}

/** One piece to xterm: the model's next writes, up to PIECE_CHARS (an empty write counts one, so a piece always ends).
 *  Writes with no callback go as one; a write with a callback ends its xterm write, so the callback runs between. */
function send(p: Pacer): void {
  const writes: Array<{ s: string; cb?: () => void }> = []
  let budget = PIECE_CHARS
  while (budget > 0 && p.q.length > 0) {
    const head = p.q[0]
    const n = Math.min(head.s.length, budget)
    const whole = n === head.s.length
    const s = whole ? head.s : head.s.slice(0, n)
    const last = writes[writes.length - 1]
    if (last && !last.cb) last.s += s
    else writes.push({ s })
    budget -= Math.max(1, n)
    if (!whole) { head.s = head.s.slice(n); break }
    p.q.shift()
    if (head.cb) writes[writes.length - 1].cb = head.cb
  }
  const parts: Part[] = writes.map((w) => ({ cb: w.cb, ran: false }))
  p.inFlight = parts
  writes.forEach((w, i) => {
    const part = parts[i]
    const end = i === writes.length - 1
    p.send(w.s, () => {
      // Disposed: dispose ran this callback already.
      if (p.disposed) return
      part.ran = true
      call(part.cb)
      if (end) done(p)
    })
  })
}

/** A model's piece is parsed: its next one now if no other model has work, else at the next round. */
function done(p: Pacer): void {
  p.inFlight = null
  if (p.disposed) return
  if (p.q.length === 0) { busy.delete(p); return }
  if (busy.size > 1 || yieldAlways) {
    p.waiting = true
    waitingRound.push(p)
    if (!scheduled) {
      scheduled = true
      setImmediate(round)
    }
    return
  }
  send(p)
}

function round(): void {
  const tqt = tqAbs()
  try { roundTq() } finally { if (true) tqIv('pace', tqt) }
}
function roundTq(): void {
  scheduled = false
  const now = waitingRound
  waitingRound = []
  for (const p of now) {
    p.waiting = false
    // Nothing in xterm while it waits (write() holds back); disposed, its queue is empty.
    if (p.q.length > 0) send(p)
  }
}

/** Whether every piece waits for a round, a lone model's too: on in main, which has the user's keys to echo. */
export function setPaceYieldAlways(on: boolean): void {
  yieldAlways = on === true
}

/** A model's way to its xterm. */
export function pacedWriter(write: TermWrite): PacedWriter {
  const p: Pacer = { q: [], inFlight: null, waiting: false, disposed: false, send: write }
  return {
    write(data, cb) {
      if (p.disposed) { if (cb) setImmediate(() => call(cb)); return }
      p.q.push(cb ? { s: data, cb } : { s: data })
      busy.add(p)
      // Idle: straight to xterm, which parses it on its own timer, never inside this call.
      if (!p.inFlight && !p.waiting) send(p)
    },
    dispose() {
      if (p.disposed) return
      p.disposed = true
      busy.delete(p)
      const parts = p.inFlight ?? []
      p.inFlight = null
      const q = p.q
      p.q = []
      for (const part of parts) if (!part.ran) { part.ran = true; call(part.cb) }
      for (const e of q) call(e.cb)
    },
  }
}
