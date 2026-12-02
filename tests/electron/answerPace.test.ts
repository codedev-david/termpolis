// answerPace — how the models of one process parse (src/main/answerPace.ts): in pieces of at most PIECE_CHARS, one piece
// per model with work a round, round robin, each write's callback once it and everything before it is parsed.

import { describe, it, expect, afterEach, vi } from 'vitest'
import { PIECE_CHARS, pacedWriter } from '../../src/main/answerPace'

/** What happened, in order: `name:chars` for each parse call, and whatever a callback logs. */
let log: string[] = []
const writer = (name: string) => pacedWriter((d) => { log.push(`${name}:${d.length}`) })
/** Every round run: the pacer's own setImmediate chain has nothing left. */
const idle = async (): Promise<void> => {
  for (let i = 0; i < 200; i++) await new Promise((r) => setImmediate(r))
}

afterEach(() => {
  log = []
  vi.restoreAllMocks()
})

describe('answerPace', () => {
  it('parses a model\'s writes in order, whole, each callback after its own parse, never inside write()', async () => {
    const got: string[] = []
    const w = pacedWriter((d) => { got.push(d) })
    w.write('ab', () => log.push('cb1'))
    w.write('')
    w.write('cd', () => log.push('cb2'))
    expect(got).toEqual([])
    expect(log).toEqual([])
    await idle()
    expect(got).toEqual(['ab', 'cd'])
    expect(log).toEqual(['cb1', 'cb2'])
  })

  it('a long write goes in pieces of PIECE_CHARS, one a round, and the pieces are the write', async () => {
    const got: string[] = []
    const w = pacedWriter((d) => { got.push(d) })
    const data = Array.from({ length: 2 * PIECE_CHARS + 100 }, (_, i) => String.fromCharCode(65 + (i % 26))).join('')
    w.write(data, () => got.push('done'))
    await new Promise((r) => setImmediate(r))
    expect(got.map((g) => g.length)).toEqual([PIECE_CHARS])
    await idle()
    expect(got.map((g) => g.length)).toEqual([PIECE_CHARS, PIECE_CHARS, 100, 4])
    expect(got.slice(0, 3).join('')).toBe(data)
    expect(got[3]).toBe('done')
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
  })

  it('one piece spans writes up to PIECE_CHARS; an empty write counts one char, so a round of them ends', async () => {
    const a = writer('A')
    const b = writer('B')
    a.write('a'.repeat(PIECE_CHARS - 1))
    a.write('', () => log.push('cb1'))
    a.write('', () => log.push('cb2'))
    a.write('a'.repeat(10))
    b.write('b'.repeat(2 * PIECE_CHARS))
    await idle()
    expect(log).toEqual([`A:${PIECE_CHARS - 1}`, 'cb1', `B:${PIECE_CHARS}`, 'cb2', 'A:10', `B:${PIECE_CHARS}`])
  })

  it('a write cut by the budget: the first part this round, the rest next round, its callback after the rest', async () => {
    const a = writer('A')
    const b = writer('B')
    a.write('a'.repeat(10))
    a.write('a'.repeat(PIECE_CHARS), () => log.push('cb'))
    b.write('b')
    await idle()
    expect(log).toEqual(['A:10', `A:${PIECE_CHARS - 10}`, 'B:1', 'A:10', 'cb'])
  })

  it('a write made from a callback waits its turn behind what is queued', async () => {
    const a = writer('A')
    a.write('1', () => { log.push('cb1'); a.write('333', () => log.push('cb3')) })
    a.write('22', () => log.push('cb2'))
    await idle()
    expect(log).toEqual(['A:1', 'cb1', 'A:2', 'cb2', 'A:3', 'cb3'])
  })

  it('a parse that throws is logged once per model; the model and the others go on, callbacks still run', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const bad = pacedWriter(() => { throw new Error('bad sequence') })
    const ok = writer('B')
    bad.write('x', () => log.push('cb1'))
    bad.write('y', () => log.push('cb2'))
    ok.write('z')
    await idle()
    expect(log).toEqual(['cb1', 'cb2', 'B:1'])
    expect(err).toHaveBeenCalledTimes(1)
    expect(String(err.mock.calls[0][0])).toContain('could not parse')
    const bad2 = pacedWriter(() => { throw new Error('again') })
    bad2.write('x')
    await idle()
    expect(err).toHaveBeenCalledTimes(2)
  })

  it('a callback that throws is logged; the next callbacks and the other models run', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const a = writer('A')
    const b = writer('B')
    a.write('1', () => { throw new Error('cb') })
    a.write('2', () => log.push('cb2'))
    b.write('3')
    await idle()
    expect(log).toEqual(['A:1', 'A:1', 'cb2', 'B:1'])
    expect(err).toHaveBeenCalledTimes(1)
    expect(String(err.mock.calls[0][0])).toContain('callback threw')
  })

  it('dispose: nothing more is parsed; the callbacks waiting run now, in order, once', async () => {
    const a = writer('A')
    const b = writer('B')
    a.write('x'.repeat(3 * PIECE_CHARS), () => log.push('cb1'))
    a.write('y', () => log.push('cb2'))
    b.write('x'.repeat(3 * PIECE_CHARS))
    await new Promise((r) => setImmediate(r))
    expect(log).toEqual([`A:${PIECE_CHARS}`, `B:${PIECE_CHARS}`])
    a.dispose()
    expect(log).toEqual([`A:${PIECE_CHARS}`, `B:${PIECE_CHARS}`, 'cb1', 'cb2'])
    a.dispose()
    await idle()
    expect(log).toEqual([`A:${PIECE_CHARS}`, `B:${PIECE_CHARS}`, 'cb1', 'cb2', `B:${PIECE_CHARS}`, `B:${PIECE_CHARS}`])
  })

  it('a write after dispose parses nothing; its callback runs on a later turn, never inside write()', async () => {
    const a = writer('A')
    a.dispose()
    a.write('x', () => log.push('cb'))
    a.write('y')
    expect(log).toEqual([])
    await idle()
    expect(log).toEqual(['cb'])
  })

  it('disposed by a callback mid-piece: the rest of its piece is not parsed, the round goes on', async () => {
    const a = writer('A')
    const b = writer('B')
    a.write('1', () => { log.push('cb1'); a.dispose() })
    a.write('2', () => log.push('cb2'))
    b.write('3')
    await idle()
    expect(log).toEqual(['A:1', 'cb1', 'cb2', 'B:1'])
  })
})
