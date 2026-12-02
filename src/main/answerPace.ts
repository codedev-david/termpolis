// How the models of one process parse (TERMQUERY): in pieces of at most PIECE_CHARS, one piece per model with work, round
// robin, a turn of the event loop apart (terminalAnswerer.ts writes through this, never through xterm's own write).
//
// Why: xterm's write parses what it holds for up to 12 ms before it yields, and a model flooded by its terminal held
// that much at every turn. A query from another terminal then waited behind a whole 12 ms slice, and so did the host's
// messages (the pty host's reads, on Windows). Here no parse call takes more than PIECE_CHARS, every model with work
// gets a piece before any gets a second, and between rounds the process reads its messages. A query in a quiet terminal
// is answered after at most one piece of each busy one.
//
// Yielding through xterm's write would cost each piece a timer (Node gives setTimeout at least 1 ms), and a flood would
// outrun its model; a round here is a setImmediate. Each piece goes to the parser as xterm's write gives it
// (`_inputHandler.parse`), so the state a model reaches, and what it answers, is the same: the parser keeps a sequence or
// a surrogate pair cut between pieces, as it does one cut between two writes.
//
// Ordering is a write's: a model's writes are parsed in the order made, and each callback runs once everything written
// before it, and the write itself, has been parsed. Callbacks never run inside write().

/** The most a model parses in one call, and in one round. */
export const PIECE_CHARS = 16 * 1024

export interface PacedWriter {
  /** Parse `data` after everything written before it; then call `cb`. An empty write only waits its turn. */
  write(data: string, cb?: () => void): void
  /** Nothing more is parsed. Callbacks still waiting run now, in order, so nothing waiting on one hangs. */
  dispose(): void
}

interface Entry { s: string; cb?: () => void }

interface Pacer {
  q: Entry[]
  queued: boolean
  disposed: boolean
  parse: (data: string) => void
  failed: boolean
}

/** Models with work, in the order they get their next piece. */
let runnable: Pacer[] = []
let scheduled = false

function enqueue(p: Pacer): void {
  if (p.queued || p.disposed || p.q.length === 0) return
  p.queued = true
  runnable.push(p)
  if (!scheduled) {
    scheduled = true
    setImmediate(round)
  }
}

/** Runs a model's callback: one that throws costs that model, never the round. */
function call(cb: (() => void) | undefined): void {
  if (!cb) return
  try { cb() } catch (e) { console.error('[answers] a parse callback threw:', e) }
}

/** One model's piece: its writes in order, up to PIECE_CHARS of output. An empty write counts as one char, so a round
 *  always ends. */
function piece(p: Pacer): void {
  let budget = PIECE_CHARS
  while (budget > 0 && !p.disposed && p.q.length > 0) {
    const head = p.q[0]
    const n = Math.min(head.s.length, budget)
    if (n > 0) {
      try {
        p.parse(n === head.s.length ? head.s : head.s.slice(0, n))
      } catch (e) {
        // As a sequence xterm cannot parse: dropped, and the model goes on. Logged once per model.
        if (!p.failed) console.error('[answers] a model could not parse its output:', e)
        p.failed = true
      }
    }
    budget -= Math.max(1, n)
    if (n < head.s.length) { head.s = head.s.slice(n); return }
    p.q.shift()
    call(head.cb)
  }
}

function round(): void {
  scheduled = false
  const now = runnable
  runnable = []
  for (const p of now) {
    p.queued = false
    piece(p)
    enqueue(p)
  }
}

/** A model's way to its parser. */
export function pacedWriter(parse: (data: string) => void): PacedWriter {
  const p: Pacer = { q: [], queued: false, disposed: false, parse, failed: false }
  return {
    write(data, cb) {
      if (p.disposed) { if (cb) setImmediate(() => call(cb)); return }
      p.q.push(cb ? { s: data, cb } : { s: data })
      enqueue(p)
    },
    dispose() {
      if (p.disposed) return
      p.disposed = true
      const q = p.q
      p.q = []
      for (const e of q) call(e.cb)
    },
  }
}
