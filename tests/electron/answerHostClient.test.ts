// Main's side of the answer host (TERMQUERY): cheap on main (output handed over in one batch a turn, nothing parsed),
// ordered across the wire (a resize, palette or close goes after the output before it), and restartable (a host that
// dies is started again, each terminal's model reseeded from its recent output and answering nothing twice).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { AnswerHostReply, AnswerHostRequest } from '../../src/main/answerHost'
import { createAnswerHostHandler } from '../../src/main/answerHost'
import { createTerminalAnswerer } from '../../src/main/terminalAnswerer'
import {
  MAX_RESTARTS, RESTART_WINDOW_MS, SEED_TAIL_CHARS, _resetAnswerHostClientForTests, answerSinkCount, openAnswers,
  setAnswerHostSpawner, setAnswersAppMouse, shutdownAnswerHost, startAnswerHost, type AnswerHostTransport,
} from '../../src/main/answerHostClient'
import { resolvePalette } from '../../src/shared/terminalQueries'

const E = '\x1b'

interface Fake extends AnswerHostTransport {
  posts: AnswerHostRequest[]
  reply(m: AnswerHostReply): void
  exit(code: number): void
  killed: boolean
}

function fakeTransport(): Fake {
  let onMsg: (m: AnswerHostReply) => void = () => {}
  let onExit: (c: number) => void = () => {}
  const f: Fake = {
    posts: [],
    killed: false,
    postMessage(m) { f.posts.push(m) },
    onMessage(cb) { onMsg = cb },
    onExit(cb) { onExit = cb },
    kill() { f.killed = true },
    reply(m) { onMsg(m) },
    exit(c) { onExit(c) },
  }
  return f
}

let made: Fake[] = []
let pending: Array<() => void> = []
let clock = 0
const runTurn = (): void => { const p = pending; pending = []; for (const fn of p) fn() }

beforeEach(() => {
  _resetAnswerHostClientForTests()
  made = []
  pending = []
  clock = 1_000_000
  setAnswerHostSpawner(() => { const t = fakeTransport(); made.push(t); return t }, { schedule: (fn) => { pending.push(fn) }, now: () => clock })
})
afterEach(() => { _resetAnswerHostClientForTests() })

const sink = (write = vi.fn()) => ({ s: openAnswers({ cols: 80, rows: 24, write }), write })

describe('answer host client', () => {
  it('with no host wired, a sink costs nothing and starts nothing', () => {
    _resetAnswerHostClientForTests()
    const s = openAnswers({ cols: 80, rows: 24, write: vi.fn() })
    s.feed('x'); s.resize(1, 1); s.setPalette(resolvePalette(null)); s.close()
    startAnswerHost()
    setAnswersAppMouse(true)
    expect(answerSinkCount()).toBe(0)
  })

  it('queues everything until the host says ready, then sends it in order', () => {
    const { s } = sink()
    s.feed('a')
    runTurn()
    expect(made).toHaveLength(1)
    expect(made[0].posts).toEqual([])
    made[0].reply({ kind: 'ready' })
    expect(made[0].posts).toEqual([{ kind: 'open', key: 1, cols: 80, rows: 24 }, { kind: 'data', items: [[1, 'a']] }])
  })

  it('batches one turn\'s output from every terminal into one message, in order', () => {
    startAnswerHost()
    made[0].reply({ kind: 'ready' })
    const a = sink().s
    const b = sink().s
    a.feed('1'); b.feed('2'); a.feed(''); a.feed('3')
    expect(made[0].posts.filter((p) => p.kind === 'data')).toEqual([])
    runTurn()
    expect(made[0].posts.filter((p) => p.kind === 'data')).toEqual([{ kind: 'data', items: [[1, '1'], [2, '2'], [1, '3']] }])
    runTurn() // nothing new: nothing sent
    expect(made[0].posts.filter((p) => p.kind === 'data')).toHaveLength(1)
  })

  it('a resize, a palette and a close each go after the output fed before them', () => {
    startAnswerHost()
    made[0].reply({ kind: 'ready' })
    const { s } = sink()
    const pal = resolvePalette({ background: '#010101' })
    s.feed('a'); s.resize(100, 30)
    s.feed('b'); s.setPalette(pal)
    s.feed('c'); s.close()
    s.feed('d'); s.resize(1, 1); s.setPalette(pal); s.close()
    runTurn()
    expect(made[0].posts).toEqual([
      { kind: 'open', key: 1, cols: 80, rows: 24 },
      { kind: 'data', items: [[1, 'a']] },
      { kind: 'resize', key: 1, cols: 100, rows: 30 },
      { kind: 'data', items: [[1, 'b']] },
      { kind: 'palette', key: 1, palette: pal },
      { kind: 'data', items: [[1, 'c']] },
      { kind: 'close', key: 1 },
    ])
    expect(answerSinkCount()).toBe(0)
  })

  it('an answer goes to its own terminal\'s pty; a stray, a dead sink\'s and a throwing write are dropped', () => {
    startAnswerHost()
    made[0].reply({ kind: 'ready' })
    const one = sink()
    const two = sink(vi.fn(() => { throw new Error('closed') }))
    made[0].reply({ kind: 'answer', key: 1, data: 'A' })
    made[0].reply({ kind: 'answer', key: 2, data: 'B' })
    made[0].reply({ kind: 'answer', key: 3, data: 'C' })
    made[0].reply({ kind: 'answer', key: 1, data: 5 } as never)
    made[0].reply(null as never)
    one.s.close()
    made[0].reply({ kind: 'answer', key: 1, data: 'late' })
    expect(one.write.mock.calls).toEqual([['A']])
    expect(two.write).toHaveBeenCalledWith('B')
  })

  it('opens with the palette it was given; app mouse control reaches the host, and a restarted one', () => {
    setAnswersAppMouse(true) // before any host: kept for it
    const pal = resolvePalette({ foreground: '#020202' })
    const s = openAnswers({ cols: 90, rows: 20, palette: pal, write: vi.fn() })
    made[0].reply({ kind: 'ready' })
    expect(made[0].posts).toEqual([{ kind: 'app-mouse', allow: true }, { kind: 'open', key: 1, cols: 90, rows: 20, palette: pal }])
    setAnswersAppMouse(false)
    expect(made[0].posts.at(-1)).toEqual({ kind: 'app-mouse', allow: false })
    setAnswersAppMouse(true)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    made[0].exit(1)
    made[1].reply({ kind: 'ready' })
    expect(made[1].posts).toEqual([{ kind: 'open', key: 1, cols: 90, rows: 20, palette: pal }, { kind: 'app-mouse', allow: true }])
    s.close()
  })

  it('a host that dies is started again, each live terminal reseeded from its recent output, answering nothing twice', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    // a real model on the far side of the wire
    const wire = (t: Fake) => {
      const h = createAnswerHostHandler(createTerminalAnswerer, (r) => t.reply(r))
      t.postMessage = (m) => { t.posts.push(m); h.handle(structuredClone(m)) }
      return h
    }
    startAnswerHost()
    let host = wire(made[0])
    made[0].reply({ kind: 'ready' })
    const { s, write } = sink()
    s.feed(`hello${E}[6n`)
    runTurn()
    await host.flushed()
    expect(write.mock.calls).toEqual([[`${E}[1;6R`]])
    s.feed('lost') // batched for the host that is about to die
    made[0].exit(9)
    runTurn()
    expect(made).toHaveLength(2)
    host = wire(made[1])
    made[1].reply({ kind: 'ready' })
    expect(made[1].posts[0]).toEqual({ kind: 'open', key: 1, cols: 80, rows: 24, seed: `hello${E}[6nlost` })
    s.feed(`${E}[6n`)
    runTurn()
    await host.flushed()
    // the seed's query is not answered again; the cursor is where the old model left it, plus what it never saw
    expect(write.mock.calls).toEqual([[`${E}[1;6R`], [`${E}[1;10R`]])
    s.close()
  })

  it('the seed is the latest output only, about SEED_TAIL_CHARS of it', () => {
    startAnswerHost()
    const { s } = sink()
    const chunk = 'x'.repeat(SEED_TAIL_CHARS / 4)
    for (let i = 0; i < 10; i++) s.feed(chunk)
    s.feed('END')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    made[0].exit(1)
    made[1].reply({ kind: 'ready' })
    const open = made[1].posts[0] as Extract<AnswerHostRequest, { kind: 'open' }>
    expect(open.seed!.endsWith('END')).toBe(true)
    expect(open.seed!.length).toBeGreaterThanOrEqual(SEED_TAIL_CHARS)
    expect(open.seed!.length).toBeLessThan(SEED_TAIL_CHARS + chunk.length)
    // one chunk bigger than the window is kept whole: a seed is never cut mid-sequence
    const big = 'y'.repeat(SEED_TAIL_CHARS * 2)
    s.feed(big)
    made[1].exit(1)
    made[2].reply({ kind: 'ready' })
    expect((made[2].posts[0] as { seed?: string }).seed).toBe(big)
  })

  it(`gives up after ${MAX_RESTARTS} restarts in a minute: terminals then go unanswered, and the count resets after it`, () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { s } = sink()
    for (let i = 0; i < MAX_RESTARTS; i++) {
      made[i].exit(1)
      clock += 1000
    }
    expect(made).toHaveLength(MAX_RESTARTS + 1)
    made[MAX_RESTARTS].exit(1)
    expect(made).toHaveLength(MAX_RESTARTS + 1) // not started again
    expect(err.mock.calls.at(-1)?.[0]).toMatch(/unanswered/)
    s.feed('x'); s.resize(2, 2); s.setPalette(resolvePalette(null)); s.close()
    runTurn()
    const later = openAnswers({ cols: 80, rows: 24, write: vi.fn() })
    later.feed('x')
    expect(answerSinkCount()).toBe(0)
    expect(made).toHaveLength(MAX_RESTARTS + 1)

    // restarts spread out over more than the window are not counted together
    _resetAnswerHostClientForTests()
    made = []
    setAnswerHostSpawner(() => { const t = fakeTransport(); made.push(t); return t }, { schedule: (fn) => { pending.push(fn) }, now: () => clock })
    sink()
    for (let i = 0; i < MAX_RESTARTS * 3; i++) {
      made[i].exit(1)
      clock += RESTART_WINDOW_MS / 2
    }
    expect(made).toHaveLength(MAX_RESTARTS * 3 + 1)
  })

  it('an exit or a message from a host that was replaced is ignored', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { write } = sink()
    const old = made[0]
    old.exit(1)
    expect(made).toHaveLength(2)
    old.exit(1)
    old.reply({ kind: 'answer', key: 1, data: 'stale' })
    old.reply({ kind: 'ready' })
    expect(made).toHaveLength(2)
    expect(write).not.toHaveBeenCalled()
  })

  it('a host that will not start leaves terminals unanswered; a post that throws is logged, not thrown', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    _resetAnswerHostClientForTests()
    setAnswerHostSpawner(() => { throw new Error('no fork') })
    const s = openAnswers({ cols: 80, rows: 24, write: vi.fn() })
    s.feed('x')
    expect(answerSinkCount()).toBe(0)
    expect(err).toHaveBeenCalled()

    _resetAnswerHostClientForTests()
    const t = fakeTransport()
    t.postMessage = () => { throw new Error('channel closed') }
    setAnswerHostSpawner(() => t, { schedule: (fn) => { pending.push(fn) } })
    startAnswerHost()
    startAnswerHost() // already up: nothing
    t.reply({ kind: 'ready' })
    expect(() => openAnswers({ cols: 80, rows: 24, write: vi.fn() })).not.toThrow()
  })

  it('shutdown kills the host and starts no other; a kill that throws is fine', () => {
    sink()
    const t = made[0]
    shutdownAnswerHost()
    expect(t.killed).toBe(true)
    t.exit(0)
    expect(made).toHaveLength(1)
    expect(answerSinkCount()).toBe(1) // the terminal's own close still runs, a no-op
    shutdownAnswerHost()

    _resetAnswerHostClientForTests()
    setAnswerHostSpawner(() => { const f = fakeTransport(); f.kill = () => { throw new Error('gone') }; made.push(f); return f })
    startAnswerHost()
    expect(() => shutdownAnswerHost()).not.toThrow()
    startAnswerHost()
    expect(made).toHaveLength(2)
    expect(() => _resetAnswerHostClientForTests()).not.toThrow()
  })

  it('100 terminals opened and closed leave no sink behind', () => {
    startAnswerHost()
    made[0].reply({ kind: 'ready' })
    for (let i = 0; i < 100; i++) {
      const { s } = sink()
      s.feed(`${E}[6n`)
      s.close()
    }
    runTurn()
    expect(answerSinkCount()).toBe(0)
    expect(made[0].posts.filter((p) => p.kind === 'open')).toHaveLength(100)
    expect(made[0].posts.filter((p) => p.kind === 'close')).toHaveLength(100)
  })
})

// The restart against its oracle: a model that was never killed and saw every byte. The state that decides an answer
// may have been set long before the restart, more than the seed's SEED_TAIL_CHARS ago; the answers after the restart must
// still be the oracle's, byte for byte. Output reaches the client in 4 KiB chunks, as a pty hands it over.
describe('a restarted host answers exactly as a never-killed model would', () => {
  const CR_LF = String.fromCharCode(13, 10)
  /** More than the seed holds: plain lines that set no state of their own. */
  const FILLER = Array.from({ length: 1600 }, (_, i) => `filler line ${i} ${'.'.repeat(40)}${CR_LF}`).join('')
  const chunks = (s: string): string[] => { const out: string[] = []; for (let i = 0; i < s.length; i += 4096) out.push(s.slice(i, i + 4096)); return out }

  /** Feed `before`, kill the host, restart it, then feed `after`: the restarted host's replies to `after`, and the oracle's. */
  const restartAgainstOracle = async (before: string, after: string): Promise<{ got: string[]; want: string[] }> => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const wire = (t: Fake) => {
      const h = createAnswerHostHandler(createTerminalAnswerer, (r) => t.reply(r))
      t.postMessage = (m) => { t.posts.push(m); h.handle(structuredClone(m)) }
      return h
    }
    const oracleOut: string[] = []
    const oracle = createTerminalAnswerer({ cols: 80, rows: 24, write: (d) => { oracleOut.push(d) } })
    for (const c of chunks(before)) oracle.feed(c)
    await oracle.flushed()
    const oracleBefore = oracleOut.length

    startAnswerHost()
    let host = wire(made[0])
    made[0].reply({ kind: 'ready' })
    const { s, write } = sink()
    for (const c of chunks(before)) { s.feed(c); runTurn() }
    await host.flushed()
    const gotBefore = write.mock.calls.length
    made[0].exit(9)
    runTurn()
    host = wire(made[1])
    made[1].reply({ kind: 'ready' })
    await host.flushed()
    expect(write.mock.calls.length).toBe(gotBefore) // the seed answers nothing

    s.feed(after)
    runTurn()
    await host.flushed()
    oracle.feed(after)
    await oracle.flushed()
    const got = write.mock.calls.slice(gotBefore).map((c) => c[0] as string)
    const want = oracleOut.slice(oracleBefore)
    s.close()
    oracle.dispose()
    expect(FILLER.length).toBeGreaterThan(SEED_TAIL_CHARS)
    return { got, want }
  }

  it('control: an absolute CUP after the clear, inside the window, gives the same cursor (10;23)', async () => {
    const { got, want } = await restartAgainstOracle(`${E}[2J${FILLER}${E}[10;20Habc`, `${E}[6n`)
    expect(want).toEqual([`${E}[10;23R`])
    expect(got).toEqual(want)
  })

  it('(a) origin mode in a scroll region set before the window: CUP 3;4 "x" reports as the oracle does', async () => {
    const { got, want } = await restartAgainstOracle(`${E}[2J${E}[H${E}[5;20r${E}[?6h${FILLER}${E}[3;4Hx`, `${E}[6n${E}[?6n`)
    expect(want).toHaveLength(2)
    expect(got).toEqual(want)
  })

  it('(b) the alternate screen entered before the window: the alt cursor, then 1049l restores the main one', async () => {
    const { got, want } = await restartAgainstOracle(
      `${E}[2J${E}[5;7Hmain${E}[?1049h${FILLER}${E}[12;30H`,
      `${E}[6n${E}[?1049$p${E}[?1049l${E}[6n${E}[?1049$p`,
    )
    expect(want).toEqual([`${E}[12;30R`, `${E}[?1049;1$y`, `${E}[5;11R`, `${E}[?1049;2$y`])
    expect(got).toEqual(want)
  })

  it('(c) modes set before the window are reported as set: DECRQM ?2004 (bracketed paste) and ?1 (cursor keys)', async () => {
    const { got, want } = await restartAgainstOracle(`${E}[?2004h${E}[?1h${FILLER}`, `${E}[?2004$p${E}[?1$p`)
    expect(want).toEqual([`${E}[?2004;1$y`, `${E}[?1;1$y`])
    expect(got).toEqual(want)
  })
})
