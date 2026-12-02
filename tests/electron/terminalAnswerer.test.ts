// terminalAnswerer — the one model per spawn that answers a terminal's queries (src/main/terminalAnswerer.ts).
//
// What the pane's browser xterm used to answer, byte for byte, now from a headless model fed every byte the pty wrote:
// the reply formats are xterm 5.5's own (common/InputHandler.ts, browser/Terminal.ts _handleColorEvent), the colours
// are the terminal's theme as the pane's xterm resolves it, and mode reports follow the pane's mouse swallow.

import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  type AnswererSnapshot, type TerminalAnswerer, createTerminalAnswerer, isAnswererSnapshot, liveAnswerers,
} from '../../src/main/terminalAnswerer'
import { colorReply, resolvePalette } from '../../src/shared/terminalQueries'

// Every headless screen's options as the model built it: what the scrollback pin reads. Otherwise the real xterm.
const headless = vi.hoisted(() => ({ options: [] as Array<Record<string, unknown>>, terms: [] as unknown[] }))
vi.mock('@xterm/headless', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xterm/headless')>()
  class Recorded extends actual.Terminal {
    constructor(opts?: ConstructorParameters<typeof actual.Terminal>[0]) {
      super(opts)
      headless.options.push({ ...(opts ?? {}) })
      headless.terms.push(this)
    }
  }
  return { ...actual, Terminal: Recorded }
})

// The real snapshot module, except that its state can be made unreadable.
const unreadable = vi.hoisted(() => ({ on: false }))
vi.mock('../../src/main/answerSnapshot', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/answerSnapshot')>()
  return {
    ...actual,
    snapshotOf: (t: Parameters<typeof actual.snapshotOf>[0]) => {
      if (unreadable.on) throw new Error('unreadable')
      return actual.snapshotOf(t)
    },
  }
})

const E = '\x1b'
const made: TerminalAnswerer[] = []

function answerer(opts: { cols?: number; rows?: number; appMouse?: boolean } = {}) {
  const writes: string[] = []
  const a = createTerminalAnswerer({ cols: opts.cols ?? 80, rows: opts.rows ?? 24, write: (d) => writes.push(d), appMouse: opts.appMouse })
  made.push(a)
  return { a, writes }
}

/** Feed `data`, wait for the parse, and return what the model wrote back for it. */
async function ask(a: TerminalAnswerer, writes: string[], data: string): Promise<string[]> {
  const from = writes.length
  a.feed(data)
  await a.flushed()
  return writes.slice(from)
}

afterEach(() => {
  while (made.length) made.pop()!.dispose()
  unreadable.on = false
  vi.restoreAllMocks()
})

const snap = (a: TerminalAnswerer): Promise<AnswererSnapshot | null> => new Promise((resolve) => a.snapshot(resolve))
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20))

describe('terminalAnswerer: the queries xterm answers, answered the way the pane answered them', () => {
  it.each([
    ['DA1', `${E}[c`, `${E}[?1;2c`],
    ['DA1 with 0', `${E}[0c`, `${E}[?1;2c`],
    ['DA2', `${E}[>c`, `${E}[>0;276;0c`],
    ['DSR 5', `${E}[5n`, `${E}[0n`],
    ['CPR', `abc${E}[6n`, `${E}[1;4R`],
    ['DECXCPR', `abc${E}[?6n`, `${E}[?1;4R`],
    ['DECRQM ansi (IRM, reset)', `${E}[4$p`, `${E}[4;2$y`],
    ['DECRQM private (cursor shown)', `${E}[?25$p`, `${E}[?25;1$y`],
    ['DECRQSS margins', `${E}P$qr${E}\\`, `${E}P1$r1;24r${E}\\`],
  ])('%s', async (_name, query, reply) => {
    const { a, writes } = answerer()
    expect(await ask(a, writes, query)).toEqual([reply])
  })

  it('answers nothing that is not a query: plain output, a DA1 with a nonzero parameter, window reports (windowOptions is off)', async () => {
    const { a, writes } = answerer()
    expect(await ask(a, writes, `hello\r\n${E}[1c${E}[18t${E}[14t${E}[?1049h${E}[31mred`)).toEqual([])
  })

  it('answers every query in a chunk, in order', async () => {
    const { a, writes } = answerer()
    expect(await ask(a, writes, `${E}[5nab${E}[6n${E}[c`)).toEqual([`${E}[0n`, `${E}[1;3R`, `${E}[?1;2c`])
  })

  it('a query split across chunks is answered once, when it completes', async () => {
    const { a, writes } = answerer()
    expect(await ask(a, writes, `${E}[`)).toEqual([])
    expect(await ask(a, writes, '6')).toEqual([])
    expect(await ask(a, writes, 'n')).toEqual([`${E}[1;1R`])
  })

  it('measures width the way the pane does (Unicode 11: an emoji is two cells)', async () => {
    const { a, writes } = answerer()
    expect(await ask(a, writes, `\u{1F600}${E}[6n`)).toEqual([`${E}[1;3R`])
  })
})

describe('terminalAnswerer: colours', () => {
  it('reports xterm\'s defaults before the pane sends a palette', async () => {
    const { a, writes } = answerer()
    expect(await ask(a, writes, `${E}]10;?${E}\\${E}]11;?${E}\\${E}]12;?${E}\\${E}]4;1;?${E}\\`)).toEqual([
      `${E}]10;rgb:ffff/ffff/ffff${E}\\`,
      `${E}]11;rgb:0000/0000/0000${E}\\`,
      `${E}]12;rgb:ffff/ffff/ffff${E}\\`,
      `${E}]4;1;rgb:cccc/0000/0000${E}\\`,
    ])
  })

  it('reports the terminal\'s theme once it has it, including a BEL-terminated query and the 256-colour cube', async () => {
    const { a, writes } = answerer()
    a.setPalette(resolvePalette({ background: '#1e1e2e', foreground: '#cdd6f4', cursor: '#f5e0dc', red: '#f38ba8' }))
    expect(await ask(a, writes, `${E}]11;?\x07${E}]10;?${E}\\${E}]12;?${E}\\${E}]4;1;?;196;?${E}\\`)).toEqual([
      `${E}]11;rgb:1e1e/1e1e/2e2e${E}\\`,
      `${E}]10;rgb:cdcd/d6d6/f4f4${E}\\`,
      `${E}]12;rgb:f5f5/e0e0/dcdc${E}\\`,
      `${E}]4;1;rgb:f3f3/8b8b/a8a8${E}\\`,
      `${E}]4;196;rgb:ffff/0000/0000${E}\\`,
    ])
  })

  it('a colour the program sets is what it then reads back, a restore goes back to the theme, and a new theme drops the set', async () => {
    const { a, writes } = answerer()
    a.setPalette(resolvePalette({ background: '#101010' }))
    expect(await ask(a, writes, `${E}]11;#203040${E}\\${E}]11;?${E}\\`)).toEqual([`${E}]11;rgb:2020/3030/4040${E}\\`])
    expect(await ask(a, writes, `${E}]111${E}\\${E}]11;?${E}\\`)).toEqual([`${E}]11;rgb:1010/1010/1010${E}\\`])
    expect(await ask(a, writes, `${E}]4;2;#0a0b0c${E}\\${E}]4;2;?${E}\\`)).toEqual([`${E}]4;2;rgb:0a0a/0b0b/0c0c${E}\\`])
    expect(await ask(a, writes, `${E}]104;2${E}\\${E}]4;2;?${E}\\`)).toEqual([`${E}]4;2;rgb:4e4e/9a9a/0606${E}\\`])
    expect(await ask(a, writes, `${E}]4;3;#010203${E}\\${E}]104${E}\\${E}]4;3;?${E}\\`)).toEqual([`${E}]4;3;rgb:c4c4/a0a0/0000${E}\\`])
    expect(await ask(a, writes, `${E}]10;#abcdef${E}\\`)).toEqual([])
    // a restore of every indexed colour (OSC 104 alone) leaves the special colours set (xterm's restoreColor)
    expect(await ask(a, writes, `${E}]104${E}\\${E}]10;?${E}\\`)).toEqual([`${E}]10;rgb:abab/cdcd/efef${E}\\`])
    a.setPalette(resolvePalette({ foreground: '#111111' }))
    expect(await ask(a, writes, `${E}]10;?${E}\\`)).toEqual([`${E}]10;rgb:1111/1111/1111${E}\\`])
  })

  it('ignores a palette that is not one', async () => {
    const { a, writes } = answerer()
    a.setPalette({ foreground: 'nope' } as never)
    expect(await ask(a, writes, `${E}]10;?${E}\\`)).toEqual([`${E}]10;rgb:ffff/ffff/ffff${E}\\`])
  })
})

describe('terminalAnswerer: mode reports follow the pane\'s mouse swallow', () => {
  it('with app mouse control off a mouse tracker the program enables stays off, and so does anything in the same sequence', async () => {
    const { a, writes } = answerer()
    expect(await ask(a, writes, `${E}[?1000;1006h${E}[?1000$p${E}[?1006$p`)).toEqual([`${E}[?1000;2$y`, `${E}[?1006;2$y`])
    // a sequence with no tracker in it is applied as usual
    expect(await ask(a, writes, `${E}[?1006h${E}[?1006$p`)).toEqual([`${E}[?1006;1$y`])
  })

  it('with app mouse control on, the tracker is on; a change applies to what comes after it', async () => {
    const { a, writes } = answerer({ appMouse: true })
    expect(await ask(a, writes, `${E}[?1002h${E}[?1002$p`)).toEqual([`${E}[?1002;1$y`])
    a.setAppMouse(false)
    expect(await ask(a, writes, `${E}[?1003h${E}[?1003$p`)).toEqual([`${E}[?1003;2$y`])
  })
})

describe('terminalAnswerer: size', () => {
  it('a resize applies after the output fed before it, and before the output fed after it', async () => {
    const { a, writes } = answerer({ cols: 80, rows: 24 })
    const line = `${E}[1;1H${'x'.repeat(100)}${E}[6n`
    a.feed(line) // at 80 columns: wraps to row 2, column 21
    a.resize(120, 30)
    a.feed(line) // at 120: row 1, column 101
    await a.flushed()
    expect(writes).toEqual([`${E}[2;21R`, `${E}[1;101R`])
    expect(await ask(a, writes, `${E}[999;999H${E}[6n`)).toEqual([`${E}[30;120R`])
  })

  it('ignores a size that is not one', async () => {
    const { a, writes } = answerer({ cols: 80, rows: 24 })
    a.resize(0, -1)
    a.resize(Number.NaN, 10)
    expect(await ask(a, writes, `${E}[999;999H${E}[6n`)).toEqual([`${E}[24;80R`])
  })

  it('made at a size that is not one, starts at 80x24', async () => {
    const { a, writes } = answerer({ cols: 0, rows: Number.NaN })
    expect(await ask(a, writes, `${E}[999;999H${E}[6n`)).toEqual([`${E}[24;80R`])
  })
})

describe('terminalAnswerer: seeding and lifetime', () => {
  it('keeps no scrollback (every answer reads the screen, never history): after 1000 lines the cursor is on the last row', async () => {
    const { a, writes } = answerer({ rows: 24 })
    expect(headless.options[headless.options.length - 1]).toMatchObject({ scrollback: 0 })
    a.feed('line\r\n'.repeat(1000) + 'tail')
    expect(await ask(a, writes, `${E}[6n${E}[?6n`)).toEqual([`${E}[24;5R`, `${E}[?24;5R`])
  })

  it('a seed is parsed for state but answers nothing; what follows it is answered', async () => {
    const { a, writes } = answerer()
    a.seed(`old prompt${E}[6n${E}[c${E}]11;?${E}\\`)
    expect(await ask(a, writes, `${E}[6n`)).toEqual([`${E}[1;11R`])
  })

  it('counts the live models: each dispose takes one away, once, and a disposed model answers nothing', async () => {
    const before = liveAnswerers()
    const { a, writes } = answerer()
    expect(liveAnswerers()).toBe(before + 1)
    a.dispose()
    a.dispose()
    expect(liveAnswerers()).toBe(before)
    a.feed(`${E}[6n`)
    a.resize(100, 10)
    a.setPalette(resolvePalette(null))
    a.setAppMouse(true)
    await a.flushed()
    expect(writes).toEqual([])
  })

  it('a write that throws (the pty just went away) does not stop the model', async () => {
    let n = 0
    const out: string[] = []
    const a = createTerminalAnswerer({ cols: 80, rows: 24, write: (d) => { if (n++ === 0) throw new Error('gone'); out.push(d) } })
    made.push(a)
    a.feed(`${E}[5n${E}[c`)
    await a.flushed()
    expect(out).toEqual([`${E}[?1;2c`])
  })
})

describe('terminalAnswerer: snapshots', () => {
  it('counts the output parsed and every resize, palette and app-mouse change applied, whether or not it changed anything', async () => {
    const { a } = answerer()
    a.feed('abc')
    a.resize(100, 30)
    a.resize(0, 0)
    a.setPalette(resolvePalette(null))
    a.setAppMouse(true)
    a.feed('de')
    const s = await snap(a)
    expect([s?.offset, s?.ops, s?.term.cols, s?.term.rows, s?.appMouse]).toEqual([5, 4, 100, 30, true])
  })

  it('asked mid-sequence, is taken where that sequence ends: what came meanwhile waits, then runs in order', async () => {
    const { a, writes } = answerer()
    const got: Array<AnswererSnapshot | null> = []
    a.feed(`ab${E}]11;?`) // 8 units, inside an OSC
    a.snapshot((s) => got.push(s))
    a.resize(90, 20) // before the ST in the stream: applied first
    a.feed(`${E}\\c${E}[6n`) // the ST ends the OSC at 10
    a.resize(50, 10) // after the snapshot's point: waits, then applies
    a.snapshot((s) => got.push(s))
    await a.flushed()
    expect(got.map((s) => [s?.offset, s?.ops])).toEqual([[10, 1], [15, 2]])
    expect(got[0]?.term.cols).toBe(90)
    expect(writes).toEqual([colorReply('11', resolvePalette(null).background), `${E}[1;4R`])
    expect(await ask(a, writes, `${E}[999;999H${E}[6n`)).toEqual([`${E}[10;50R`])
  })

  it('asked twice before the sequence ends, both get the one snapshot; flushed() still resolves meanwhile', async () => {
    const { a } = answerer()
    const got: Array<AnswererSnapshot | null> = []
    a.feed(`${E}P$q`)
    a.snapshot((s) => got.push(s))
    a.snapshot((s) => got.push(s))
    await a.flushed()
    await tick()
    expect(got).toEqual([])
    a.feed(`r${E}\\`)
    await a.flushed()
    expect(got).toHaveLength(2)
    expect(got[0]).not.toBeNull()
    expect(got[1]).toBe(got[0])
    expect(got[0]?.offset).toBe(7)
  })

  it('a model disposed while it waits, or already disposed, gives null', async () => {
    const { a } = answerer()
    const got: Array<AnswererSnapshot | null> = []
    a.feed(`${E}]11;?`)
    a.snapshot((s) => got.push(s))
    await a.flushed()
    a.dispose()
    a.dispose()
    expect(got).toEqual([null])
    expect(await snap(a)).toBeNull()
  })

  it('a state that cannot be read gives null and says so', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { a, writes } = answerer()
    unreadable.on = true
    expect(await snap(a)).toBeNull()
    expect(err).toHaveBeenCalledWith('[answers] could not take a snapshot:', expect.any(Error))
    expect(await ask(a, writes, `${E}[6n`)).toEqual([`${E}[1;1R`])
  })

  it('checks a snapshot from the wire for shape', async () => {
    const { a } = answerer()
    const s = (await snap(a)) as AnswererSnapshot
    expect(isAnswererSnapshot(s)).toBe(true)
    for (const bad of [
      { offset: -1 }, { offset: 1.5 }, { ops: -1 }, { term: {} }, { palette: { foreground: 1 } }, { appMouse: 'yes' },
      { overrides: {} }, { overrides: [[1.5, [0, 0, 0]]] }, { overrides: [[1, [0, 0]]] }, { overrides: [[1, [0, 0, 0.5]]] },
      { overrides: [7] },
    ]) {
      expect(isAnswererSnapshot({ ...s, ...bad }), JSON.stringify(bad)).toBe(false)
    }
    for (const bad of [null, undefined, 'snap', 7]) expect(isAnswererSnapshot(bad)).toBe(false)
    expect(isAnswererSnapshot({ ...s, overrides: [[1, [1, 2, 3]]] })).toBe(true)
  })

  it('counts from where a model it replaces left off, and ignores counts that are not', async () => {
    const out: string[] = []
    const ok = createTerminalAnswerer({ cols: 80, rows: 24, write: (d) => out.push(d), at: { offset: 100, ops: 3 } })
    const bad = createTerminalAnswerer({ cols: 80, rows: 24, write: (d) => out.push(d), at: { offset: -1, ops: 1.5 } })
    made.push(ok, bad)
    for (const m of [ok, bad]) { m.feed('ab'); m.resize(70, 20) }
    const o = await snap(ok)
    const b = await snap(bad)
    expect([o?.offset, o?.ops, b?.offset, b?.ops]).toEqual([102, 4, 2, 1])
  })

  it('a seed counts its output too, and an empty one, or one after dispose, does nothing', async () => {
    const { a, writes } = answerer()
    a.seed('')
    a.seed(`abc${E}[6n`)
    expect((await snap(a))?.offset).toBe(7)
    expect(writes).toEqual([])
    a.dispose()
    expect(() => a.seed('x')).not.toThrow()
  })
})

describe('terminalAnswerer: rebuilt from a snapshot', () => {
  it('takes the size, palette, colours set, app-mouse setting and counts from the snapshot, over its own options', async () => {
    const custom = resolvePalette({ background: '#102030', foreground: '#a0b0c0' })
    const out: string[] = []
    const A = createTerminalAnswerer({ cols: 60, rows: 20, palette: custom, appMouse: true, write: (d) => out.push(d) })
    made.push(A)
    A.feed(`${E}]10;rgb:11/22/33${E}\\${E}[3;7H`)
    const s = (await snap(A)) as AnswererSnapshot
    const writes: string[] = []
    const B = createTerminalAnswerer({
      cols: 80, rows: 24, palette: resolvePalette(null), appMouse: false, write: (d) => writes.push(d), restore: s,
    })
    made.push(B)
    const q = `${E}[6n${E}]11;?${E}\\${E}]10;?${E}\\${E}[?1002h${E}[?1002$p`
    expect(await ask(B, writes, q)).toEqual([
      `${E}[3;7R`, colorReply('11', custom.background), colorReply('10', [0x11, 0x22, 0x33]), `${E}[?1002;1$y`,
    ])
    expect(await ask(B, writes, `${E}[999;999H${E}[6n`)).toEqual([`${E}[20;60R`])
    const t = await snap(B)
    expect([t?.offset, t?.ops]).toEqual([s.offset + q.length + `${E}[999;999H${E}[6n`.length, s.ops])
  })

  it('ignores a restore that is not a snapshot, and builds from its options', async () => {
    const writes: string[] = []
    const junk = { offset: 3 } as unknown as AnswererSnapshot
    const a = createTerminalAnswerer({ cols: 10, rows: 5, write: (d) => writes.push(d), restore: junk })
    made.push(a)
    expect(await ask(a, writes, `${E}[999;999H${E}[6n`)).toEqual([`${E}[5;10R`])
    expect((await snap(a))?.offset).toBe(`${E}[999;999H${E}[6n`.length)
  })

  it('a model disposed before its restore is parsed, or before a resize applies, never touches its screen', async () => {
    const { a } = answerer()
    const s = (await snap(a)) as AnswererSnapshot
    const before = liveAnswerers()
    const b = createTerminalAnswerer({ cols: 1, rows: 1, write: () => {}, restore: s })
    b.resize(30, 10)
    b.dispose()
    await tick()
    expect(liveAnswerers()).toBe(before)
  })
})

// Paced (TERMQUERY throughput): a model parses in pieces of at most 16K, round robin with the other models, so a query
// in a quiet terminal is answered after at most a piece of a flooded one (answerPace.ts).
describe('terminalAnswerer: parsed in pieces, round robin with the other models', () => {
  const PIECE = 16 * 1024
  type Parser = { parse(d: string, p?: unknown): unknown }
  /** The sizes of every parse call the model made last gets from here on. */
  const parses = (): number[] => {
    const t = headless.terms.at(-1) as { _core: { _inputHandler: Parser } }
    const ih = t._core._inputHandler
    const orig = ih.parse.bind(ih)
    const sizes: number[] = []
    ih.parse = (d, p) => { sizes.push(d.length); return orig(d, p) }
    return sizes
  }
  const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0)

  it('1 MiB fed at once is parsed whole, no call over 16K, and the query after it answered', async () => {
    const { a, writes } = answerer()
    const sizes = parses()
    const flood = 'x'.repeat(1024 * 1024)
    expect(await ask(a, writes, `${flood}${E}[H${E}[6n`)).toEqual([`${E}[1;1R`])
    expect(Math.max(...sizes)).toBeLessThanOrEqual(PIECE)
    expect(sum(sizes)).toBe(flood.length + 7)
  })

  it('a query in a quiet model is answered after at most a piece of a flooded one', async () => {
    const { a } = answerer()
    const flooded = parses()
    let atAnswer = -1
    const got: string[] = []
    const b = createTerminalAnswerer({ cols: 80, rows: 24, write: (d) => { got.push(d); atAnswer = sum(flooded) } })
    made.push(b)
    a.feed('y'.repeat(1024 * 1024))
    b.feed(`${E}[6n`)
    await b.flushed()
    expect(got).toEqual([`${E}[1;1R`])
    expect(atAnswer).toBeGreaterThan(0)
    expect(atAnswer).toBeLessThanOrEqual(PIECE)
    await a.flushed()
    expect(sum(flooded)).toBe(1024 * 1024)
  })

  it('a sequence and a surrogate pair cut between two pieces parse as if whole', async () => {
    const { a, writes } = answerer()
    // ESC [ ends the first piece, 3;5H starts the second.
    expect(await ask(a, writes, `${E}[H${'x'.repeat(PIECE - 5)}${E}[3;5H${E}[6n`)).toEqual([`${E}[3;5R`])
    // The emoji's high surrogate ends the first piece: 16376 x's leave the cursor at column 57 of the last row, and the
    // emoji takes two cells.
    expect(await ask(a, writes, `${E}[2J${E}[H${'x'.repeat(PIECE - 8)}\u{1F600}${E}[6n`)).toEqual([`${E}[24;59R`])
  })

  it('a query asked mid-flood, after the flooded model\'s first xterm slice, waits for at most one more piece of it', async () => {
    const { a } = answerer()
    const flooded = parses()
    const total = 8 * 1024 * 1024 // more than xterm parses in one 12 ms slice on any runner
    let atAnswer = -1
    const got: string[] = []
    const b = createTerminalAnswerer({ cols: 80, rows: 24, write: (d) => { got.push(d); atAnswer = sum(flooded) } })
    made.push(b)
    a.feed('y'.repeat(total))
    for (let i = 0; i < 10000 && sum(flooded) === 0; i++) await new Promise((r) => setImmediate(r))
    const asked = sum(flooded) // A's slice is over: xterm yielded, holding A's next piece
    expect(asked).toBeGreaterThan(0)
    b.feed(`${E}[6n`)
    await b.flushed()
    expect(got).toEqual([`${E}[1;1R`])
    expect(atAnswer - asked).toBeLessThanOrEqual(PIECE)
    expect(atAnswer).toBeLessThan(total)
    await a.flushed()
    expect(sum(flooded)).toBe(total)
  })

  it('disposed mid-flood: at most the piece xterm held is parsed, and a flushed() asked before it resolves', async () => {
    const { a } = answerer()
    const sizes = parses()
    a.feed('z'.repeat(1024 * 1024))
    const done = a.flushed()
    a.dispose()
    await done
    await new Promise((r) => setTimeout(r, 50))
    expect(sum(sizes)).toBeLessThanOrEqual(PIECE)
  })
})
