// answerPace — how the models of one process take their output (src/main/answerPace.ts): through xterm's write, at most
// PIECE_CHARS in xterm at a time per model, round robin with the other models that have work, each write's callback
// after it is parsed and before the next write is.

import { describe, it, expect, afterEach, vi } from 'vitest'
import { PIECE_CHARS, pacedWriter, setPaceYieldAlways } from '../../src/main/answerPace'

/** What happened, in order: `name:chars` for each write xterm parses, and whatever a callback logs. */
let log: string[] = []

/** xterm 5.5's WriteBuffer: a write to an empty buffer arms a timer; the timer parses what is buffered in order, writes
 *  made from a callback included, and after `cap` writes (xterm's 12 ms) arms another timer for the rest. */
function xterm(name: string, cap = Infinity) {
  const buf: Array<[string, () => void]> = []
  const t = { slices: 0, write: (d: string, cb: () => void): void => {
    if (buf.length === 0) setTimeout(loop, 0)
    buf.push([d, cb])
  } }
  const loop = (): void => {
    t.slices++
    let n = 0
    while (buf.length > 0) {
      const [d, cb] = buf[0]
      log.push(`${name}:${d.length}`)
      cb()
      buf.shift()
      if (++n >= cap && buf.length > 0) { setTimeout(loop, 0); return }
    }
  }
  return t
}
const writer = (name: string, cap = Infinity) => {
  const x = xterm(name, cap)
  return Object.assign(pacedWriter(x.write), { x })
}
/** Every timer and round has run. */
const idle = async (): Promise<void> => {
  for (let i = 0; i < 60; i++) await new Promise((r) => setTimeout(r, 0))
}
const until = async (f: () => boolean): Promise<void> => {
  for (let i = 0; i < 1000 && !f(); i++) await new Promise((r) => setImmediate(r))
}

afterEach(() => {
  setPaceYieldAlways(false)
  log = []
  vi.restoreAllMocks()
})

describe('answerPace', () => {
  it('a model\'s writes reach xterm in order, whole, each callback after its parse, none inside write()', async () => {
    const got: string[] = []
    const w = pacedWriter((d, cb) => { got.push(d); setTimeout(cb, 0) })
    w.write('ab', () => log.push('cb1'))
    w.write('')
    w.write('cd', () => log.push('cb2'))
    expect(got).toEqual(['ab']) // idle: straight to xterm, which parses on its own timer
    expect(log).toEqual([])
    await idle()
    expect(got).toEqual(['ab', 'cd'])
    expect(log).toEqual(['cb1', 'cb2'])
  })

  it('a model alone: a long write goes in pieces of PIECE_CHARS, each from the last one\'s callback, in one xterm slice', async () => {
    const a = writer('A')
    a.write('x'.repeat(2 * PIECE_CHARS + 100), () => log.push('done'))
    await idle()
    expect(log).toEqual([`A:${PIECE_CHARS}`, `A:${PIECE_CHARS}`, 'A:100', 'done'])
    expect(a.x.slices).toBe(1) // no timer, and no round, between pieces
  })

  it("yield-always (main): a model alone waits a round between pieces, so the turn's other work runs between", async () => {
    setPaceYieldAlways(true)
    const a = writer('A')
    a.write('x'.repeat(2 * PIECE_CHARS + 100), () => log.push('done'))
    await idle()
    expect(log).toEqual([`A:${PIECE_CHARS}`, `A:${PIECE_CHARS}`, 'A:100', 'done'])
    expect(a.x.slices).toBe(3) // a round, then xterm's timer, between pieces
    // An xterm that parses at once: one piece per round, never two in a turn.
    log = []
    const sync = pacedWriter((d, cb) => { log.push(`S:${d.length}`); cb() })
    sync.write('y'.repeat(2 * PIECE_CHARS + 1), () => log.push('done'))
    expect(log).toEqual([`S:${PIECE_CHARS}`])
    await new Promise((r) => setImmediate(r))
    expect(log).toEqual([`S:${PIECE_CHARS}`, `S:${PIECE_CHARS}`])
    await new Promise((r) => setImmediate(r))
    expect(log).toEqual([`S:${PIECE_CHARS}`, `S:${PIECE_CHARS}`, 'S:1', 'done'])
    // off again: a lone model's pieces run on in one slice
    setPaceYieldAlways(false)
    log = []
    const b = writer('B')
    b.write('z'.repeat(2 * PIECE_CHARS), () => log.push('done'))
    await idle()
    expect(log).toEqual([`B:${PIECE_CHARS}`, `B:${PIECE_CHARS}`, 'done'])
    expect(b.x.slices).toBe(1)
  })

  it('every model with work gets a piece before any gets a second, however many writes it has queued', async () => {
    const a = writer('A')
    const b = writer('B')
    const big = 'x'.repeat(2 * PIECE_CHARS)
    a.write(big)
    a.write(big)
    b.write(big)
    await idle()
    expect(log).toEqual([
      `A:${PIECE_CHARS}`, `B:${PIECE_CHARS}`, `A:${PIECE_CHARS}`, `B:${PIECE_CHARS}`, `A:${PIECE_CHARS}`, `A:${PIECE_CHARS}`,
    ])
    // Done waiting for rounds: a later write goes straight to xterm again.
    a.write('z', () => log.push('again'))
    await idle()
    expect(log.slice(-2)).toEqual(['A:1', 'again'])
  })

  it('a query written to B mid-flood on A is parsed after at most one more piece of A, before A\'s flood ends', async () => {
    const a = writer('A', 2) // xterm yields after two writes, as after 12 ms
    const b = writer('B')
    a.write('x'.repeat(10 * PIECE_CHARS), () => log.push('A done'))
    await until(() => log.length >= 2)
    expect(log).toEqual([`A:${PIECE_CHARS}`, `A:${PIECE_CHARS}`]) // alone: A's pieces ran on within its slice
    b.write('q', () => log.push('answered'))
    await idle()
    const asked = 2
    const answered = log.indexOf('answered')
    expect(log[answered - 1]).toBe('B:1')
    expect(log.slice(asked, answered - 1).filter((e) => e.startsWith('A:')).length).toBeLessThanOrEqual(1)
    expect(answered).toBeLessThan(log.indexOf('A done'))
    expect(log.filter((e) => e.startsWith('A:')).length).toBe(10)
  })

  it('one piece spans writes up to PIECE_CHARS; an empty write counts one char; a callback ends its xterm write', async () => {
    const a = writer('A')
    a.write('x')
    a.write('a'.repeat(PIECE_CHARS - 1))
    a.write('', () => log.push('cb1'))
    a.write('', () => log.push('cb2'))
    a.write('a'.repeat(10))
    await idle()
    expect(log).toEqual(['A:1', `A:${PIECE_CHARS - 1}`, 'cb1', 'A:0', 'cb2', 'A:10'])
  })

  it('a callback between two writes runs after the first is parsed and before the second is (seed\'s mute)', async () => {
    const a = writer('A')
    a.write('x')
    a.write('', () => log.push('mute'))
    a.write('data', () => log.push('unmute'))
    await idle()
    expect(log).toEqual(['A:1', 'A:0', 'mute', 'A:4', 'unmute'])
  })

  it('a write cut by the budget: the rest in the next piece, its callback after the rest', async () => {
    const a = writer('A')
    const b = writer('B')
    a.write('a')
    a.write('a'.repeat(PIECE_CHARS + 5), () => log.push('cb'))
    b.write('b')
    await idle()
    expect(log).toEqual(['A:1', 'B:1', `A:${PIECE_CHARS}`, 'A:5', 'cb'])
  })

  it('a write made from a callback waits its turn behind what is queued', async () => {
    const a = writer('A')
    a.write('1', () => { log.push('cb1'); a.write('333', () => log.push('cb3')) })
    a.write('22', () => log.push('cb2'))
    await idle()
    expect(log).toEqual(['A:1', 'cb1', 'A:2', 'cb2', 'A:3', 'cb3'])
  })

  it('a callback that throws is logged; the next callbacks and the other models run', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const a = writer('A')
    const b = writer('B')
    a.write('1', () => { throw new Error('cb') })
    a.write('2', () => log.push('cb2'))
    b.write('3')
    await idle()
    expect(log).toEqual(['A:1', 'B:1', 'A:1', 'cb2'])
    expect(err).toHaveBeenCalledTimes(1)
    expect(String(err.mock.calls[0][0])).toContain('callback threw')
  })

  it('dispose: nothing more goes to xterm; the callbacks waiting, the piece in xterm\'s included, run now, in order, once', async () => {
    const a = writer('A')
    const b = writer('B')
    a.write('x', () => log.push('cb0'))
    a.write('x'.repeat(3 * PIECE_CHARS), () => log.push('cb1'))
    a.write('y', () => log.push('cb2'))
    b.write('x'.repeat(3 * PIECE_CHARS))
    a.dispose()
    expect(log).toEqual(['cb0', 'cb1', 'cb2'])
    a.dispose()
    await idle()
    // xterm parses the one write it held; its callback does not run again, and nothing more is handed over.
    expect(log).toEqual(['cb0', 'cb1', 'cb2', 'A:1', `B:${PIECE_CHARS}`, `B:${PIECE_CHARS}`, `B:${PIECE_CHARS}`])
    expect(b.x.slices).toBe(1) // A no longer counts as busy: B, alone, runs on within its slice
  })

  it('a write after dispose goes nowhere; its callback runs on a later turn, never inside write()', async () => {
    const a = writer('A')
    a.dispose()
    a.write('x', () => log.push('cb'))
    a.write('y')
    expect(log).toEqual([])
    await idle()
    expect(log).toEqual(['cb'])
  })

  it('disposed by its own callback: the writes queued behind are not handed over, their callbacks run, the others go on', async () => {
    const a = writer('A')
    const b = writer('B')
    a.write('1', () => { log.push('cb1'); a.dispose() })
    a.write('2', () => log.push('cb2'))
    b.write('3')
    await idle()
    expect(log).toEqual(['A:1', 'cb1', 'cb2', 'B:1'])
  })

  it('yield-always: disposed while it waits for a round, the round hands xterm nothing of it', async () => {
    setPaceYieldAlways(true)
    const sync = pacedWriter((d, cb) => { log.push(`S:${d.length}`); cb() })
    sync.write('y'.repeat(2 * PIECE_CHARS), () => log.push('done'))
    expect(log).toEqual([`S:${PIECE_CHARS}`]) // its next piece waits for a round
    sync.dispose()
    expect(log).toEqual([`S:${PIECE_CHARS}`, 'done'])
    await idle()
    expect(log).toEqual([`S:${PIECE_CHARS}`, 'done'])
  })

  it('disposed between two writes of one piece: the second\'s callback runs once, at dispose', async () => {
    const a = writer('A')
    a.write('x')
    a.write('1', () => { log.push('cb1'); a.dispose() })
    a.write('2', () => log.push('cb2'))
    await idle()
    expect(log).toEqual(['A:1', 'A:1', 'cb1', 'cb2', 'A:1'])
  })
})
