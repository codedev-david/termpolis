// The answer host (TERMQUERY): the models of terminals whose pty lives in main, in their own process. One model per
// terminal, fed in order; answers go back keyed to the terminal; a model that cannot be made costs that terminal its
// answers and nothing else.
import { describe, it, expect, vi } from 'vitest'
import { createAnswerHostHandler, type AnswerHostReply } from '../../src/main/answerHost'
import { createTerminalAnswerer, liveAnswerers, type TerminalAnswererOptions } from '../../src/main/terminalAnswerer'
import { resolvePalette } from '../../src/shared/terminalQueries'

const E = '\x1b'

function setup(factory = createTerminalAnswerer) {
  const replies: AnswerHostReply[] = []
  const host = createAnswerHostHandler(factory, (r) => replies.push(r))
  const answers = (key: number): string[] => replies.filter((r): r is Extract<AnswerHostReply, { kind: 'answer' }> => r.kind === 'answer' && r.key === key).map((r) => r.data)
  return { host, replies, answers }
}

describe('answer host', () => {
  it('answers each terminal from its own model, in order, keyed to it', async () => {
    const { host, answers } = setup()
    host.handle({ kind: 'open', key: 1, cols: 80, rows: 24 })
    host.handle({ kind: 'open', key: 2, cols: 80, rows: 24 })
    host.handle({ kind: 'data', items: [[1, `abc${E}[6n`], [2, `${E}[c`], [1, `d${E}[6n`], [9, `${E}[c`]] })
    await host.flushed()
    expect(answers(1)).toEqual([`${E}[1;4R`, `${E}[1;5R`])
    expect(answers(2)).toEqual([`${E}[?1;2c`])
    expect(answers(9)).toEqual([])
    expect(host.size).toBe(2)
  })

  it('a resize applies after the output before it; a bad size opens at 80x24', async () => {
    const { host, answers } = setup()
    host.handle({ kind: 'open', key: 1, cols: 0, rows: -3 })
    const line = `${E}[1;1H${'x'.repeat(100)}${E}[6n`
    host.handle({ kind: 'data', items: [[1, line]] })
    host.handle({ kind: 'resize', key: 1, cols: 120, rows: 30 })
    host.handle({ kind: 'data', items: [[1, line]] })
    host.handle({ kind: 'resize', key: 7, cols: 120, rows: 30 }) // no such terminal
    await host.flushed()
    expect(answers(1)).toEqual([`${E}[2;21R`, `${E}[1;101R`])
  })

  it('a seed is parsed, never answered; a palette and app mouse control reach the models', async () => {
    const { host, answers } = setup()
    host.handle({ kind: 'app-mouse', allow: true })
    host.handle({ kind: 'open', key: 1, cols: 80, rows: 24, palette: resolvePalette({ background: '#112233' }), seed: `seeded${E}[6n${E}[c` })
    host.handle({ kind: 'data', items: [[1, `${E}[6n${E}]11;?${E}\\${E}[?1000h${E}[?1000$p`]] })
    await host.flushed()
    expect(answers(1)).toEqual([`${E}[1;7R`, `${E}]11;rgb:1111/2222/3333${E}\\`, `${E}[?1000;1$y`])

    host.handle({ kind: 'palette', key: 1, palette: resolvePalette({ background: '#445566' }) })
    host.handle({ kind: 'palette', key: 5, palette: resolvePalette(null) })
    host.handle({ kind: 'app-mouse', allow: false })
    host.handle({ kind: 'data', items: [[1, `${E}]11;?${E}\\${E}[?1002h${E}[?1002$p`]] })
    await host.flushed()
    expect(answers(1).slice(3)).toEqual([`${E}]11;rgb:4444/5555/6666${E}\\`, `${E}[?1002;2$y`])
  })

  it('an open under a key already open replaces its model; close disposes it; nothing leaks', async () => {
    const before = liveAnswerers()
    const { host, answers } = setup()
    host.handle({ kind: 'open', key: 1, cols: 80, rows: 24 })
    host.handle({ kind: 'data', items: [[1, 'abcdef']] })
    host.handle({ kind: 'open', key: 1, cols: 80, rows: 24 })
    host.handle({ kind: 'data', items: [[1, `${E}[6n`]] })
    await host.flushed()
    expect(answers(1)).toEqual([`${E}[1;1R`])
    expect(liveAnswerers()).toBe(before + 1)
    host.handle({ kind: 'close', key: 1 })
    host.handle({ kind: 'close', key: 1 })
    host.handle({ kind: 'data', items: [[1, `${E}[6n`]] })
    await host.flushed()
    expect(answers(1)).toHaveLength(1)
    expect(liveAnswerers()).toBe(before)
    expect(host.size).toBe(0)
  })

  it('ignores what is not a request, and a model that cannot be made leaves that terminal unanswered', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    let n = 0
    const { host, answers } = setup((o: TerminalAnswererOptions) => {
      if (n++ === 0) throw new Error('headless broke')
      return createTerminalAnswerer(o)
    })
    for (const junk of [null, undefined, 'x', 3, { kind: 'nope' }, { kind: 'open', key: '1' }, { kind: 'data', items: 'x' }, { kind: 'data', items: [null, [1, 2], 'x'] }]) {
      host.handle(junk as never)
    }
    host.handle({ kind: 'open', key: 1, cols: 80, rows: 24 })
    host.handle({ kind: 'open', key: 2, cols: 80, rows: 24 })
    host.handle({ kind: 'data', items: [[1, `${E}[c`], [2, `${E}[c`]] })
    await host.flushed()
    expect(answers(1)).toEqual([])
    expect(answers(2)).toEqual([`${E}[?1;2c`])
    expect(err).toHaveBeenCalled()
    host.handle({ kind: 'close', key: 2 })
    err.mockRestore()
  })
})
