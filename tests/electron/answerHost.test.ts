// The answer host (TERMQUERY): the models of terminals whose pty lives in main, in their own process. One model per
// terminal, fed in order; answers go back keyed to the terminal; a model that cannot be made costs that terminal its
// answers and nothing else. A model's snapshot goes back with the mark it was asked at, and a restarted host's model is
// rebuilt from one, answering nothing until it is live.
import { describe, it, expect, vi } from 'vitest'
import { createAnswerHostHandler, type AnswerHostReply, type AnswerHostRequest } from '../../src/main/answerHost'
import { createTerminalAnswerer, liveAnswerers, type TerminalAnswererOptions } from '../../src/main/terminalAnswerer'
import { colorReply, resolvePalette } from '../../src/shared/terminalQueries'

const E = '\x1b'

function setup(factory = createTerminalAnswerer) {
  const replies: AnswerHostReply[] = []
  const host = createAnswerHostHandler(factory, (r) => replies.push(r))
  const answers = (key: number): string[] => replies.filter((r): r is Extract<AnswerHostReply, { kind: 'answer' }> => r.kind === 'answer' && r.key === key).map((r) => r.data)
  const snaps = (): Array<Extract<AnswerHostReply, { kind: 'snapshot' }>> =>
    replies.filter((r): r is Extract<AnswerHostReply, { kind: 'snapshot' }> => r.kind === 'snapshot')
  return { host, replies, answers, snaps }
}
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20))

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

describe('answer host: snapshots', () => {
  it('a snapshot asked inside a sequence is taken where it ends, and goes back keyed, with its mark', async () => {
    const { host, snaps } = setup()
    host.handle({ kind: 'open', key: 1, cols: 80, rows: 24 })
    host.handle({ kind: 'data', items: [[1, `ab${E}]0;t`]] })
    host.handle({ kind: 'snapshot', key: 1, mark: 7 })
    host.handle({ kind: 'snapshot', key: 9, mark: 1 }) // no such terminal: no reply
    await host.flushed()
    await tick()
    expect(snaps()).toEqual([])
    host.handle({ kind: 'data', items: [[1, `${E}\\c`]] })
    host.handle({ kind: 'resize', key: 1, cols: 70, rows: 20 })
    await host.flushed()
    const got = snaps()
    expect(got.map((r) => [r.key, r.mark, r.snap?.offset, r.snap?.ops, r.snap?.term.cols])).toEqual([[1, 7, 9, 0, 80]])
    host.handle({ kind: 'close', key: 1 })
  })

  it('a model closed or replaced while its snapshot is pending sends none, nor does the one replacing it', async () => {
    const { host, snaps } = setup()
    host.handle({ kind: 'open', key: 1, cols: 80, rows: 24 })
    host.handle({ kind: 'open', key: 2, cols: 80, rows: 24 })
    host.handle({ kind: 'data', items: [[1, `${E}]0;t`], [2, `${E}]0;t`]] })
    host.handle({ kind: 'snapshot', key: 1, mark: 5 })
    host.handle({ kind: 'snapshot', key: 2, mark: 5 })
    host.handle({ kind: 'close', key: 1 })
    host.handle({ kind: 'open', key: 2, cols: 80, rows: 24 })
    host.handle({ kind: 'data', items: [[2, `${E}]0;t${E}\\`]] })
    await host.flushed()
    await tick()
    expect(snaps()).toEqual([])
    host.handle({ kind: 'close', key: 2 })
  })

  it('rebuilds a model from a snapshot and a replay, answering nothing until it is live, then as the first would', async () => {
    const { host, answers, snaps } = setup()
    const custom = resolvePalette({ background: '#112233' })
    host.handle({ kind: 'open', key: 1, cols: 60, rows: 20, palette: custom })
    host.handle({ kind: 'data', items: [[1, `${E}[3;7H${E}]10;rgb:11/22/33${E}\\`]] })
    host.handle({ kind: 'snapshot', key: 1, mark: 0 })
    await host.flushed()
    const snap = snaps()[0].snap!
    host.handle({ kind: 'app-mouse', allow: false })
    const replay = [
      { t: 'd', s: `x${E}[6n${E}[c` }, { t: 'r', cols: 50, rows: 10 }, { t: 'm', allow: true },
      null, 7, { t: 'd', s: 5 }, { t: 'x' },
    ] as unknown as Extract<AnswerHostRequest, { kind: 'open' }>['replay']
    // the size, palette, app-mouse setting and counts named beside the snapshot give way to it
    host.handle({ kind: 'open', key: 2, cols: 1, rows: 1, appMouse: false, at: { offset: 5, ops: 1 }, restore: structuredClone(snap), replay })
    await host.flushed()
    expect(answers(2)).toEqual([])
    const q = `${E}[6n${E}]11;?${E}\\${E}]10;?${E}\\${E}[?1002h${E}[?1002$p`
    host.handle({ kind: 'data', items: [[2, q]] })
    await host.flushed()
    expect(answers(2)).toEqual([
      `${E}[3;8R`, colorReply('11', custom.background), colorReply('10', [0x11, 0x22, 0x33]), `${E}[?1002;1$y`,
    ])
    host.handle({ kind: 'snapshot', key: 2, mark: 0 })
    await host.flushed()
    const again = snaps()[1].snap!
    expect([again.offset, again.ops, again.term.cols, again.term.rows]).toEqual([
      snap.offset + `x${E}[6n${E}[c`.length + q.length, snap.ops + 2, 50, 10,
    ])
    host.handle({ kind: 'close', key: 1 })
    host.handle({ kind: 'close', key: 2 })
  })

  it('without a snapshot, a model takes the app-mouse setting and counts it is opened with, and replays a palette', async () => {
    const { host, answers, snaps } = setup()
    host.handle({ kind: 'app-mouse', allow: true })
    const pal = resolvePalette({ background: '#445566' })
    host.handle({ kind: 'open', key: 3, cols: 80, rows: 24, appMouse: false, at: { offset: 100, ops: 2 }, replay: [{ t: 'p', palette: pal }] })
    const q = `${E}[?1002h${E}[?1002$p${E}]11;?${E}\\`
    host.handle({ kind: 'data', items: [[3, q]] })
    host.handle({ kind: 'snapshot', key: 3, mark: 0 })
    await host.flushed()
    expect(answers(3)).toEqual([`${E}[?1002;2$y`, colorReply('11', pal.background)])
    expect([snaps()[0].snap?.offset, snaps()[0].snap?.ops]).toEqual([100 + q.length, 3])
    host.handle({ kind: 'close', key: 3 })
  })
})
