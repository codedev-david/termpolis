// terminalAnswerer — the one model per spawn that answers a terminal's queries (src/main/terminalAnswerer.ts).
//
// What the pane's browser xterm used to answer, byte for byte, now from a headless model fed every byte the pty wrote:
// the reply formats are xterm 5.5's own (common/InputHandler.ts, browser/Terminal.ts _handleColorEvent), the colours
// are the terminal's theme as the pane's xterm resolves it, and mode reports follow the pane's mouse swallow.

import { describe, it, expect, afterEach, vi } from 'vitest'
import { createTerminalAnswerer, liveAnswerers, type TerminalAnswerer } from '../../src/main/terminalAnswerer'
import { resolvePalette } from '../../src/shared/terminalQueries'

// Every headless screen's options as the model built it: what the scrollback pin reads. Otherwise the real xterm.
const headless = vi.hoisted(() => ({ options: [] as Array<Record<string, unknown>> }))
vi.mock('@xterm/headless', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xterm/headless')>()
  class Recorded extends actual.Terminal {
    constructor(opts?: ConstructorParameters<typeof actual.Terminal>[0]) {
      super(opts)
      headless.options.push({ ...(opts ?? {}) })
    }
  }
  return { ...actual, Terminal: Recorded }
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
})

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
