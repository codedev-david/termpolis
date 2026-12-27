// Main's side of the answer host (TERMQUERY): cheap on main (output handed over in one batch a turn, nothing parsed),
// ordered across the wire (a resize, palette or close goes after the output before it), and restartable (a host that
// dies is started again, each terminal's model rebuilt from its last snapshot and the journal since, answering nothing
// twice).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { AnswerHostReply, AnswerHostRequest } from '../../src/main/answerHost'
import { createAnswerHostHandler } from '../../src/main/answerHost'
import { type AnswererSnapshot, createTerminalAnswerer } from '../../src/main/terminalAnswerer'
import {
  BEHIND_STALE_MS, JOURNAL_MAX_CHARS, MAX_FAILURES, UP_RESET_MS, SNAPSHOT_EVERY_CHARS, backoffMs, _resetAnswerHostClientForTests,
  answerJournalOverflows, answerSinkCount, openAnswers, setAnswerHostSpawner, setAnswersAppMouse, shutdownAnswerHost,
  bootAnswerHost, startAnswerHost, type AnswerHostTransport, FLUSH_MS, QUERY_SPAN, asksSomething,
} from '../../src/main/answerHostClient'
import { type AnswerPalette, resolvePalette } from '../../src/shared/terminalQueries'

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
/** The backoff of each restart put off (the delay is tested in answerHostRecovery.test.ts): here it runs at once. */
let retries: number[] = []
const retryNow = (ms: number, fn: () => void): void => { retries.push(ms); fn() }
const runTurn = (): void => { const p = pending; pending = []; for (const fn of p) fn() }
/** The flush timer, run by runTurn; calling it off takes it out. */
const later = (fn: () => void): (() => void) => {
  pending.push(fn)
  return () => { pending = pending.filter((f) => f !== fn) }
}

beforeEach(() => {
  _resetAnswerHostClientForTests()
  made = []
  pending = []
  clock = 1_000_000
  retries = []
  setAnswerHostSpawner(() => { const t = fakeTransport(); made.push(t); return t }, { schedule: later, now: () => clock, retry: retryNow })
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
    vi.spyOn(console, 'error').mockImplementation(() => {})
    made[0].exit(1)
    made[1].reply({ kind: 'ready' })
    // the host's setting now (off: a new host's own, so nothing to send), then the model as it was made (app mouse
    // allowed then), and every change since
    expect(made[1].posts).toEqual([
      {
        kind: 'open', key: 1, cols: 90, rows: 20, palette: pal, appMouse: true, at: { offset: 0, ops: 0 },
        replay: [{ t: 'm', allow: false }],
      },
    ])
    s.close()
  })

  it('a host that dies is started again, each live terminal rebuilt from its journal, answering nothing twice', async () => {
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
    expect(made[1].posts[0]).toEqual({
      kind: 'open', key: 1, cols: 80, rows: 24, appMouse: false, at: { offset: 0, ops: 0 }, replay: [{ t: 'd', s: `hello${E}[6nlost` }],
    })
    s.feed(`${E}[6n`)
    runTurn()
    await host.flushed()
    // the replay's query is not answered again; the cursor is where the old model left it, plus what it never saw
    expect(write.mock.calls).toEqual([[`${E}[1;6R`], [`${E}[1;10R`]])
    s.close()
  })

  it('asks a model for a snapshot every SNAPSHOT_EVERY_CHARS of output, one at a time, and again after a restart', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    startAnswerHost()
    made[0].reply({ kind: 'ready' })
    const { s } = sink()
    const asked = (t: Fake) => t.posts.filter((p) => p.kind === 'snapshot')
    s.feed('x'.repeat(SNAPSHOT_EVERY_CHARS - 1))
    runTurn()
    expect(asked(made[0])).toEqual([])
    s.feed('y')
    runTurn()
    expect(asked(made[0])).toEqual([{ kind: 'snapshot', key: 1, mark: SNAPSHOT_EVERY_CHARS }])
    s.feed('z'.repeat(SNAPSHOT_EVERY_CHARS))
    runTurn()
    expect(asked(made[0])).toHaveLength(1) // its reply is still to come
    made[0].reply({ kind: 'snapshot', key: 1, mark: SNAPSHOT_EVERY_CHARS, snap: null }) // could not be read
    made[0].reply({ kind: 'snapshot', key: 7, mark: 0, snap: null }) // no such terminal
    s.feed('w')
    runTurn()
    expect(asked(made[0]).at(-1)).toEqual({ kind: 'snapshot', key: 1, mark: 2 * SNAPSHOT_EVERY_CHARS + 1 })
    // a host that dies owes nothing: the next one is asked once a full SNAPSHOT_EVERY_CHARS more has come
    made[0].exit(1)
    made[1].reply({ kind: 'ready' })
    s.feed('v'.repeat(SNAPSHOT_EVERY_CHARS - 1))
    runTurn()
    expect(asked(made[1])).toEqual([])
    s.feed('u')
    runTurn()
    expect(asked(made[1])).toEqual([{ kind: 'snapshot', key: 1, mark: 3 * SNAPSHOT_EVERY_CHARS + 1 }])
  })

  it('a snapshot drops the journal up to where it was taken, cutting an entry it falls inside; one that does not fit is ignored', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    startAnswerHost()
    made[0].reply({ kind: 'ready' })
    const { s } = sink()
    s.feed('ab'); s.resize(90, 20); s.feed('cdef')
    runTurn()
    const snap = (offset: number, ops: number) => ({ offset, ops, mark: 'crafted' }) as unknown as AnswererSnapshot
    const reply = (x: unknown) => made[0].reply({ kind: 'snapshot', key: 1, mark: 0, snap: x as AnswererSnapshot })
    // inside 'ab' with the resize counted; between 'ab' and the resize with output that is not there; past the end;
    // more ops than given; negative; not whole numbers; not a snapshot
    for (const [o, n] of [[1, 1], [3, 0], [7, 1], [2, 2], [-1, 0], [1.5, 0], [2, 0.5]]) reply(snap(o, n))
    for (const junk of [null, 'snap', { ops: 0 }]) reply(junk)
    reply(snap(3, 1)) // fits: inside 'cdef', after the resize
    reply(snap(2, 1)) // before where the journal now starts
    s.feed('gh')
    made[0].exit(1)
    made[1].reply({ kind: 'ready' })
    expect(made[1].posts[0]).toEqual({
      kind: 'open', key: 1, cols: 80, rows: 24, appMouse: false, at: { offset: 3, ops: 1 }, restore: snap(3, 1),
      replay: [{ t: 'd', s: 'defgh' }],
    })
    // a snapshot between ops, and one at the very end of the journal
    const t = made[1]
    s.setPalette(resolvePalette(null)); s.resize(70, 10)
    t.reply({ kind: 'snapshot', key: 1, mark: 0, snap: snap(8, 2) })
    t.exit(1)
    made[2].reply({ kind: 'ready' })
    expect((made[2].posts[0] as Extract<AnswerHostRequest, { kind: 'open' }>).replay).toEqual([{ t: 'r', cols: 70, rows: 10 }])
    made[2].reply({ kind: 'snapshot', key: 1, mark: 0, snap: snap(8, 3) })
    made[2].exit(1)
    made[3].reply({ kind: 'ready' })
    expect(made[3].posts[0]).toMatchObject({ at: { offset: 8, ops: 3 }, replay: [] })
    expect(answerJournalOverflows()).toBe(0)
  })

  it('a model that gives no snapshot costs at most JOURNAL_MAX_CHARS of journal: the oldest goes, counted and logged once', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    startAnswerHost()
    made[0].reply({ kind: 'ready' })
    const { s } = sink()
    s.resize(100, 30)
    const chunk = 'x'.repeat(JOURNAL_MAX_CHARS / 4)
    for (let i = 0; i < 5; i++) { s.feed(chunk); runTurn() }
    s.feed('END')
    runTurn()
    expect(made[0].posts.filter((p) => p.kind === 'snapshot')).toEqual([{ kind: 'snapshot', key: 1, mark: chunk.length }])
    expect(answerJournalOverflows()).toBe(1)
    // a second terminal's journal overflowing counts again, but is not logged again
    const two = sink().s
    for (let i = 0; i < 5; i++) two.feed(chunk)
    runTurn()
    expect(answerJournalOverflows()).toBe(2)
    expect(err.mock.calls.filter((c) => /gave no snapshot/.test(String(c[0])))).toHaveLength(1)
    // a restart seeds the model with the output kept, exactly JOURNAL_MAX_CHARS of it, at the size it has now
    made[0].exit(1)
    made[1].reply({ kind: 'ready' })
    const open = made[1].posts[0] as Extract<AnswerHostRequest, { kind: 'open' }>
    const fed = 5 * chunk.length + 3
    expect({ ...open, seed: undefined }).toEqual({
      kind: 'open', key: 1, cols: 100, rows: 30, appMouse: false, at: { offset: fed - JOURNAL_MAX_CHARS, ops: 1 }, seed: undefined,
    })
    expect(open.seed!.length).toBe(JOURNAL_MAX_CHARS)
    expect(open.seed!.endsWith('xEND')).toBe(true)
    // a snapshot taken at output already dropped is ignored; one at output kept makes the journal whole again
    made[1].reply({ kind: 'snapshot', key: 1, mark: 0, snap: { offset: 10, ops: 1 } as unknown as AnswererSnapshot })
    made[1].reply({ kind: 'snapshot', key: 1, mark: 0, snap: { offset: fed - 2, ops: 1 } as unknown as AnswererSnapshot })
    made[1].exit(1)
    made[2].reply({ kind: 'ready' })
    expect(made[2].posts[0]).toMatchObject({ kind: 'open', key: 1, at: { offset: fed - 2, ops: 1 }, replay: [{ t: 'd', s: 'ND' }] })
    expect((made[2].posts[0] as { seed?: string }).seed).toBeUndefined()
  })

  it('a journal that overflowed seeds a restart with its palette and its resize since: an op in the kept journal adds no output', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    startAnswerHost()
    made[0].reply({ kind: 'ready' })
    const pal = resolvePalette({ background: '#0a0b0c' })
    const s = openAnswers({ cols: 80, rows: 24, write: vi.fn(), palette: pal })
    const chunk = 'x'.repeat(JOURNAL_MAX_CHARS / 4)
    for (let i = 0; i < 5; i++) { s.feed(chunk); runTurn() }
    // after the overflow: kept in the journal, as an op, between the output before it and after it
    s.resize(100, 30)
    s.feed('END')
    runTurn()
    expect(answerJournalOverflows()).toBe(1)
    made[0].exit(1)
    made[1].reply({ kind: 'ready' })
    const open = made[1].posts[0] as Extract<AnswerHostRequest, { kind: 'open' }>
    expect({ ...open, seed: undefined }).toEqual({
      kind: 'open', key: 1, cols: 100, rows: 30, palette: pal, appMouse: false,
      at: { offset: JOURNAL_MAX_CHARS / 4 + 3, ops: 1 }, seed: undefined,
    })
    expect(open.seed).toBe('x'.repeat(JOURNAL_MAX_CHARS - 3) + 'END')
  })

  it('output a turn has batched when the host is shut down is dropped with it: nothing is posted, nothing throws', () => {
    startAnswerHost()
    made[0].reply({ kind: 'ready' })
    const { s } = sink()
    s.feed('x')
    shutdownAnswerHost()
    expect(made[0].killed).toBe(true)
    expect(() => runTurn()).not.toThrow()
    expect(made[0].posts).toEqual([{ kind: 'open', key: 1, cols: 80, rows: 24 }])
  })

  it('at app start it is wired everywhere, and started at once except on Windows, where the first terminal in main starts it', () => {
    _resetAnswerHostClientForTests()
    made = []
    const spawn = (): Fake => { const t = fakeTransport(); made.push(t); return t }
    bootAnswerHost(spawn, 'win32')
    expect(made).toHaveLength(0)
    openAnswers({ cols: 80, rows: 24, write: vi.fn() })
    expect(made).toHaveLength(1)
    for (const platform of ['linux', 'darwin'] as const) {
      _resetAnswerHostClientForTests()
      made = []
      bootAnswerHost(spawn, platform)
      expect(made).toHaveLength(1)
      bootAnswerHost(spawn, platform) // already up: not started twice
      expect(made).toHaveLength(1)
    }
  })

  it(`gives up after ${MAX_FAILURES} failures in a row: terminals then go unanswered; a host up UP_RESET_MS starts the count over`, () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { s } = sink()
    for (let i = 0; i < MAX_FAILURES - 1; i++) made[i].exit(1)
    expect(made).toHaveLength(MAX_FAILURES)
    // the first restart at once, the others after their backoff
    expect(retries).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000])
    expect(err.mock.calls.at(-1)?.[0]).toMatch(/exited \(code 1; 9 since start, 1 terminal in main\) \(failure 9 in a row\); restarting in 30000 ms/)
    made[MAX_FAILURES - 1].exit(1)
    expect(made).toHaveLength(MAX_FAILURES) // not started again
    expect(err.mock.calls.at(-1)?.[0]).toMatch(/10 failures in a row, so it is not started again; terminals in main are unanswered from now on/)
    s.feed('x'); s.resize(2, 2); s.setPalette(resolvePalette(null)); s.close()
    runTurn()
    const afterGiveUp = openAnswers({ cols: 80, rows: 24, write: vi.fn() })
    afterGiveUp.feed('x')
    setAnswersAppMouse(true)
    expect(answerSinkCount()).toBe(0)
    expect(made).toHaveLength(MAX_FAILURES)
    expect(made.every((t) => t.posts.length === 0)).toBe(true)

    // a host up UP_RESET_MS has recovered: its exit is a first failure again; one up a moment less, or never ready, is not
    _resetAnswerHostClientForTests()
    made = []
    retries = []
    setAnswerHostSpawner(() => { const t = fakeTransport(); made.push(t); return t }, { schedule: later, now: () => clock, retry: retryNow })
    sink()
    made[0].exit(1)
    made[1].reply({ kind: 'ready' })
    clock += UP_RESET_MS
    made[1].exit(1)
    expect(retries).toEqual([]) // both restarted at once
    made[2].reply({ kind: 'ready' })
    clock += UP_RESET_MS - 1
    made[2].exit(1)
    expect(retries).toEqual([1000])
    clock += 10 * UP_RESET_MS
    made[3].exit(1)
    expect(retries).toEqual([1000, 2000])
    expect(made).toHaveLength(5)
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(backoffMs)).toEqual([0, 1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000, 30_000])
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

  it(`a host that will not start is tried ${MAX_FAILURES} times, then terminals go unanswered; a post that throws is logged, not thrown`, () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    _resetAnswerHostClientForTests()
    let tries = 0
    setAnswerHostSpawner(() => { tries++; throw new Error('no fork') }, { retry: retryNow })
    const s = openAnswers({ cols: 80, rows: 24, write: vi.fn() })
    s.feed('x')
    expect(tries).toBe(MAX_FAILURES)
    expect(answerSinkCount()).toBe(0)
    expect(err.mock.calls.filter((c) => /could not start/.test(String(c[0])))).toHaveLength(MAX_FAILURES)
    expect(err.mock.calls.at(-1)?.[0]).toMatch(/did not start: 10 failures in a row/)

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
// may have been set long before the restart, before the last snapshot or after it; the answers after the restart must
// still be the oracle's, byte for byte, and the restore and the replay must write nothing. Output reaches the client in
// 4 KiB chunks, as a pty hands it over.
describe('a restarted host answers exactly as a never-killed model would', () => {
  const CR_LF = String.fromCharCode(13, 10)
  /** More than SNAPSHOT_EVERY_CHARS: plain lines that set no state of their own. */
  const FILLER = Array.from({ length: 1600 }, (_, i) => `filler line ${i} ${'.'.repeat(40)}${CR_LF}`).join('')
  const chunks = (s: string): string[] => { const out: string[] = []; for (let i = 0; i < s.length; i += 4096) out.push(s.slice(i, i + 4096)); return out }

  /** Output, a resize or a palette: given to the terminal and to the oracle alike. */
  type Step = string | ['r', number, number] | ['p', AnswerPalette]
  type Open = Extract<AnswerHostRequest, { kind: 'open' }>
  interface Run {
    got: string[]
    want: string[]
    /** The snapshot replies of the host that died: the mark asked at, and the snapshot. */
    snaps: Array<{ mark: number; snap: AnswererSnapshot | null }>
    /** What the restarted host was sent to rebuild the model. */
    open: Open
  }

  /** Give `before`, kill the host, restart it, then give `after`: the restarted host's replies to `after`, and the
   *  oracle's. With `settle`, each chunk is parsed before the next is fed, so a snapshot is asked for every
   *  SNAPSHOT_EVERY_CHARS of output, not once. */
  const restartAgainstOracle = async (before: Step[] | string, after: Step[] | string, settle = false): Promise<Run> => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const snaps: Run['snaps'] = []
    const wire = (t: Fake) => {
      const h = createAnswerHostHandler(createTerminalAnswerer, (r) => {
        const back = structuredClone(r)
        if (back.kind === 'snapshot' && made[0] === t) snaps.push({ mark: back.mark, snap: back.snap })
        t.reply(back)
      })
      t.postMessage = (m) => { t.posts.push(m); h.handle(structuredClone(m)) }
      return h
    }
    const steps = (x: Step[] | string): Step[] => (typeof x === 'string' ? [x] : x)
    const oracleOut: string[] = []
    const oracle = createTerminalAnswerer({ cols: 80, rows: 24, write: (d) => { oracleOut.push(d) } })
    const toOracle = (x: Step[] | string): void => {
      for (const st of steps(x)) {
        if (typeof st === 'string') for (const c of chunks(st)) oracle.feed(c)
        else if (st[0] === 'r') oracle.resize(st[1], st[2])
        else oracle.setPalette(st[1])
      }
    }
    toOracle(before)
    await oracle.flushed()
    const oracleBefore = oracleOut.length

    startAnswerHost()
    let host = wire(made[0])
    made[0].reply({ kind: 'ready' })
    const { s, write } = sink()
    const toHost = async (x: Step[] | string): Promise<void> => {
      for (const st of steps(x)) {
        if (typeof st === 'string') {
          for (const c of chunks(st)) {
            s.feed(c)
            runTurn()
            if (settle) await host.flushed()
          }
        } else if (st[0] === 'r') s.resize(st[1], st[2])
        else s.setPalette(st[1])
      }
    }
    await toHost(before)
    await host.flushed()
    const written = () => write.mock.calls.map((c) => c[0] as string)
    expect(written()).toEqual(oracleOut) // every answer before the kill, once
    const gotBefore = write.mock.calls.length
    made[0].exit(9)
    runTurn()
    host = wire(made[1])
    made[1].reply({ kind: 'ready' })
    await host.flushed()
    expect(write.mock.calls.length).toBe(gotBefore) // the restore and the replay answer nothing
    const open = made[1].posts.find((m): m is Open => m.kind === 'open' && m.key === 1)!
    // rebuilt from the latest snapshot the dead host gave
    expect(snaps.length).toBeGreaterThan(0)
    expect(snaps.every((r) => r.snap !== null)).toBe(true)
    expect(open.restore).toEqual(snaps.at(-1)!.snap)

    await toHost(after)
    await host.flushed()
    toOracle(after)
    await oracle.flushed()
    const got = written().slice(gotBefore)
    const want = oracleOut.slice(oracleBefore)
    s.close()
    oracle.dispose()
    expect(FILLER.length).toBeGreaterThan(SNAPSHOT_EVERY_CHARS)
    expect(answerJournalOverflows()).toBe(0)
    return { got, want, snaps, open }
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

  it('(d) a resize between the snapshot and the kill, and one after the restart', async () => {
    const { got, want, open } = await restartAgainstOracle(
      [`${E}[2J${E}[5;20r${E}[?6h${FILLER}${E}[3;4Hx`, ['r', 100, 30], `${E}[2;2H`],
      [`${E}[6n`, ['r', 60, 12], `${E}[999;999H${E}[6n${E}[?6n`],
    )
    expect(open.replay).toContainEqual({ t: 'r', cols: 100, rows: 30 })
    expect(want).toHaveLength(3)
    expect(got).toEqual(want)
  })

  it('(e) colours set by OSC before the snapshot and after it, and a palette change, are reported as the oracle does', async () => {
    const { got, want, open } = await restartAgainstOracle(
      [
        `${E}]11;rgb:12/34/56${E}\\${FILLER}${E}]10;rgb:ab/cd/ef${E}\\${E}]4;3;rgb:01/02/03${E}\\`,
        ['p', resolvePalette({ background: '#203040', foreground: '#405060' })],
      ],
      `${E}]11;?${E}\\${E}]10;?${E}\\${E}]4;3;?${E}\\${E}]4;5;?${E}\\`,
    )
    expect(open.restore!.overrides.length).toBeGreaterThan(0)
    expect(want).toHaveLength(4)
    expect(got).toEqual(want)
  })

  it('(f) cursors saved by DECSC on both screens are restored by DECRC as the oracle does', async () => {
    const { got, want } = await restartAgainstOracle(
      `${E}[7;9H${E}7${E}[?1049h${E}[3;4H${E}7${E}[1;1H${FILLER}`,
      `${E}8${E}[6n${E}[?1049l${E}8${E}[6n`,
    )
    expect(want).toHaveLength(2)
    expect(got).toEqual(want)
  })

  it('(g) tab stops, a pending wrap and a reflow: the cursor goes where the oracle\'s does', async () => {
    const { got, want } = await restartAgainstOracle(
      [`${E}[3g${E}[1;5H${E}H${E}[1;13H${E}H${FILLER}${'w'.repeat(130)}`, ['r', 50, 24], `${CR_LF}${'p'.repeat(50)}`],
      `${E}[6nq${E}[6n\r\t${E}[6n\t${E}[6n`,
    )
    expect(want).toHaveLength(4)
    expect(got).toEqual(want)
  })

  it('(h) every snapshot asked for inside a long OSC or DCS is taken where it ends, and nothing is dropped', async () => {
    const long = (i: number): string => (i % 2 ? `${E}]0;${'t'.repeat(100_000)}${E}\\` : `${E}Pq${'#'.repeat(100_000)}${E}\\`)
    const before = Array.from({ length: 4 }, (_, i) => `${long(i)}${E}[${i + 2};${i + 3}H`).join('')
    const { got, want, snaps } = await restartAgainstOracle(before, `${E}[6n${E}]11;?${E}\\`, true)
    expect(snaps.length).toBeGreaterThanOrEqual(3)
    for (const { mark, snap } of snaps) {
      // every mark fell inside a sequence: the snapshot is from past it, at the sequence's end
      expect(snap!.offset).toBeGreaterThan(mark)
      expect(before.slice(snap!.offset - 2, snap!.offset)).toBe(`${E}\\`)
    }
    expect(want).toHaveLength(2)
    expect(got).toEqual(want)
  })

  it('(i) 300 lines, the snapshot at their end, the kill, a resize from 24 rows to 60, then CPR', async () => {
    const lines = Array.from({ length: 299 }, (_, i) => `line ${i} ${'-'.repeat(200)}${CR_LF}`).join('')
    const last = `line 299 ${'-'.repeat(SNAPSHOT_EVERY_CHARS - lines.length - 'line 299 '.length - 2)}${CR_LF}`
    const before = lines + last
    expect(before.length).toBe(SNAPSHOT_EVERY_CHARS)
    const { got, want, snaps, open } = await restartAgainstOracle(before, [['r', 80, 60], `${E}[6n`])
    expect(snaps.map((r) => [r.mark, r.snap!.offset])).toEqual([[SNAPSHOT_EVERY_CHARS, SNAPSHOT_EVERY_CHARS]])
    expect(open.replay).toEqual([])
    expect(want).toHaveLength(1)
    expect(got).toEqual(want)
    console.log(`[answers] snapshot after 300 lines at 80x24: ${JSON.stringify(open.restore).length} bytes`)
  })

  it('a snapshot of both screens full, every cell its own colours, stays small', async () => {
    const out: string[] = []
    const a = createTerminalAnswerer({ cols: 80, rows: 24, write: (d) => { out.push(d) } })
    const fill = (k: number): string => Array.from({ length: 24 * 80 }, (_, i) =>
      `${E}[38;5;${(i + k) % 256};48;5;${(i * 7 + k) % 256}m${String.fromCharCode(0x21 + (i % 90))}`).join('')
    a.feed(`${fill(0)}${E}[?1049h${E}[H${fill(1)}`)
    const snap = await new Promise<AnswererSnapshot | null>((resolve) => a.snapshot(resolve))
    a.dispose()
    const size = JSON.stringify(snap).length
    console.log(`[answers] snapshot of both screens full, every cell its own colours, at 80x24: ${size} bytes`)
    expect(snap!.term.normal.rows).toHaveLength(24)
    expect(snap!.term.altBuffer.rows).toHaveLength(24)
    expect(size).toBeLessThan(512 * 1024)
    expect(out).toEqual([])
  })

  it('a resize before the restarted host is up waits, in order, with the output around it: each answer uses the size it was asked at', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const wire = (t: Fake) => {
      const h = createAnswerHostHandler(createTerminalAnswerer, (r) => t.reply(structuredClone(r)))
      t.postMessage = (m) => { t.posts.push(m); h.handle(structuredClone(m)) }
      return h
    }
    startAnswerHost()
    let host = wire(made[0])
    made[0].reply({ kind: 'ready' })
    const { s, write } = sink()
    s.feed(`${E}[2;21H${E}[6n`)
    runTurn()
    await host.flushed()
    made[0].exit(9)
    host = wire(made[1])
    // the restarted host has not said 'ready': output, a resize, output
    s.feed(`${E}[999;999H${E}[6n`)
    s.resize(120, 30)
    s.feed(`${E}[999;999H${E}[6n`)
    runTurn()
    await host.flushed()
    expect(made[1].posts).toEqual([])
    expect(write.mock.calls.map((c) => c[0])).toEqual([`${E}[2;21R`])
    made[1].reply({ kind: 'ready' })
    await host.flushed()
    expect(made[1].posts.map((m) => m.kind)).toEqual(['open', 'data', 'resize', 'data'])
    expect(write.mock.calls.map((c) => c[0])).toEqual([`${E}[2;21R`, `${E}[24;80R`, `${E}[30;120R`])
    s.close()
  })

  it('(j) queries in the replay are not answered again: one answer each, before the kill, and one per query after', async () => {
    const queries = `${E}[6n${E}[c${E}]11;?${E}\\${E}[>c${E}P$qm${E}\\`
    const { got, want, open } = await restartAgainstOracle(`${FILLER}${queries}`, `${E}[6n${queries}`)
    expect(open.replay!.some((e) => e.t === 'd' && e.s.includes(queries))).toBe(true)
    expect(want).toHaveLength(6)
    expect(got).toEqual(want)
  })
})

// Few messages under a flood (TERMQUERY throughput): output is held a moment and goes over in one message per FLUSH_CHARS
// at most, but a chunk with a query (or one that completes a query cut across two chunks) goes at once, so a query's
// answer never waits for the timer.
describe('answer host client: output held a moment, a query sent at once', () => {
  const ready = (): void => { startAnswerHost(); made[0].reply({ kind: 'ready' }) }
  const dataPosts = (f: Fake) => f.posts.filter((p): p is Extract<AnswerHostRequest, { kind: 'data' }> => p.kind === 'data')
  const sent = (f: Fake): string => dataPosts(f).map((p) => p.items.map(([, d]) => d).join('')).join('')

  afterEach(() => { vi.useRealTimers() })

  it('1 MiB fed in 4 KiB chunks, one a turn, goes in at most bytes/64K + 1 messages, in order', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate'] })
    _resetAnswerHostClientForTests()
    setAnswerHostSpawner(() => { const t = fakeTransport(); made.push(t); return t })
    ready()
    const { s } = sink()
    let all = ''
    for (let i = 0; i < 256; i++) {
      const c = `${String(i).padStart(4, '0')}${'.'.repeat(4092)}`
      all += c
      s.feed(c)
      vi.advanceTimersByTime(0) // one turn of the event loop: a pty hands over its next chunk
    }
    vi.advanceTimersByTime(50)
    expect(sent(made[0])).toBe(all)
    expect(dataPosts(made[0]).length).toBeLessThanOrEqual(all.length / (64 * 1024) + 1)
    // A terminal's chunks in a row are one item.
    for (const p of dataPosts(made[0])) expect(p.items).toHaveLength(1)
  })

  it('output with no query waits for the timer; a chunk with a query goes at once, with what was held before it', () => {
    ready()
    const a = sink().s
    const b = sink().s
    a.feed('one'); b.feed('two'); a.feed('three')
    expect(dataPosts(made[0])).toEqual([])
    b.feed(`x${E}[6n`)
    expect(dataPosts(made[0])).toEqual([{ kind: 'data', items: [[1, 'one'], [2, 'two'], [1, 'three'], [2, `x${E}[6n`]] }])
    expect(pending).toEqual([]) // the timer is called off: nothing more to send
    runTurn()
    expect(dataPosts(made[0])).toHaveLength(1)
  })

  it('every query the model answers goes at once: DA1, DA2, DSR, DECXCPR, DECRQM, DECRQSS, OSC 4/10/11/12, C1 forms too', () => {
    ready()
    const { s } = sink()
    const queries = [`${E}[c`, `${E}[0c`, `${E}[>c`, `${E}[5n`, `${E}[6n`, `${E}[?6n`, `${E}[4$p`, `${E}[?2004$p`,
      `${E}P$qm${E}\\`, `${E}P$q"p\x9c`, `${E}]4;1;?\x07`, `${E}]10;?${E}\\`, `${E}]11;?\x07`, `${E}]12;?\x9c`, '\x9b6n',
      '\x90$qr\x9c', '\x9d11;?\x07']
    for (const q of queries) {
      const before = dataPosts(made[0]).length
      s.feed(`a${q}b`)
      expect(dataPosts(made[0]), JSON.stringify(q)).toHaveLength(before + 1)
    }
  })

  it('output that only looks like a query waits: SGR, an OSC title, a colour set, a DECRQSS or OSC query not yet ended, an OSC query the model does not answer', () => {
    ready()
    const { s } = sink()
    for (const c of [`${E}[31mred`, `${E}]0;title\x07`, `${E}]11;rgb:00/00/00\x07`, `${E}P$qm`, `${E}]11;?`, 'cnp $q ?', `${E}[2J`,
      `${E}]52;c;?\x07`, `${E}]13;?${E}\\`, `${E}]104;?\x07`]) {
      s.feed(c)
    }
    expect(dataPosts(made[0])).toEqual([])
  })

  it('a query cut across two chunks goes with the chunk that completes it', () => {
    ready()
    const { s } = sink()
    s.feed(`abc${E}`)
    expect(dataPosts(made[0])).toEqual([])
    s.feed('[6n')
    expect(dataPosts(made[0])).toEqual([{ kind: 'data', items: [[1, `abc${E}[6n`]] }])
    // Cut later in the sequence, and in a DCS and an OSC query, across a chunk longer than the span kept.
    for (const [x, y] of [[`${E}[?`, '6n'], [`${E}P$q`, `m${E}\\`], [`${E}]11;?`, '\x07'], [`${'z'.repeat(5000)}${E}]4;1`, `;?${E}\\${'z'.repeat(5000)}`]]) {
      const before = dataPosts(made[0]).length
      s.feed(x)
      expect(dataPosts(made[0])).toHaveLength(before)
      s.feed(y)
      expect(dataPosts(made[0]), JSON.stringify(y.slice(0, 8))).toHaveLength(before + 1)
    }
  })

  it('a query completed earlier in the kept end is not sent again by the chunk after it; another terminal\'s chunk keeps its own', () => {
    ready()
    const a = sink().s
    const b = sink().s
    a.feed(`${E}[6n`)
    expect(dataPosts(made[0])).toHaveLength(1)
    a.feed('plain')
    expect(dataPosts(made[0])).toHaveLength(1)
    a.feed(E)
    b.feed('[6n') // not a's: no query in b
    expect(dataPosts(made[0])).toHaveLength(1)
  })

  it('FLUSH_CHARS held goes at once, without the timer', () => {
    ready()
    const { s } = sink()
    s.feed('x'.repeat(64 * 1024 - 1))
    expect(dataPosts(made[0])).toEqual([])
    s.feed('y')
    expect(dataPosts(made[0])).toHaveLength(1)
    s.feed('z')
    expect(dataPosts(made[0])).toHaveLength(1)
    runTurn()
    expect(sent(made[0])).toBe(`${'x'.repeat(64 * 1024 - 1)}yz`)
  })

  it('output held when the host dies is replayed by the next host, sent once, and a later query answers from it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const wire = (t: Fake) => {
      const h = createAnswerHostHandler(createTerminalAnswerer, (r) => t.reply(structuredClone(r)))
      t.postMessage = (m) => { t.posts.push(m); h.handle(structuredClone(m)) }
      return h
    }
    startAnswerHost()
    wire(made[0])
    made[0].reply({ kind: 'ready' })
    const { s, write } = sink()
    s.feed(`${E}[5;10H`) // moves the cursor, asks nothing: held
    expect(dataPosts(made[0])).toEqual([])
    made[0].exit(9)
    expect(pending).toEqual([]) // the dead host's batch and its timer are gone
    const host = wire(made[1])
    made[1].reply({ kind: 'ready' })
    const open = made[1].posts.find((m): m is Extract<AnswerHostRequest, { kind: 'open' }> => m.kind === 'open' && m.key === 1)!
    expect(open.replay).toEqual([{ t: 'd', s: `${E}[5;10H` }])
    s.feed(`${E}[6n`)
    await host.flushed()
    expect(write.mock.calls.map((c) => c[0])).toEqual([`${E}[5;10R`])
    expect(dataPosts(made[1])).toEqual([{ kind: 'data', items: [[1, `${E}[6n`]] }])
    s.close()
  })

  it('a close sends what is held, then the close, and calls the timer off; so do a resize, a palette and the mouse setting', () => {
    ready()
    const { s } = sink()
    s.feed('a')
    s.resize(100, 30)
    expect(pending).toEqual([])
    s.feed('b')
    s.setPalette(resolvePalette(null))
    expect(pending).toEqual([])
    s.feed('c')
    setAnswersAppMouse(true)
    expect(pending).toEqual([])
    s.feed('d')
    s.close()
    expect(pending).toEqual([])
    expect(made[0].posts.map((p) => p.kind)).toEqual(['open', 'data', 'resize', 'data', 'palette', 'data', 'app-mouse', 'data', 'close'])
  })

  it('shutdown drops what is held and calls its timer off', () => {
    ready()
    const { s } = sink()
    s.feed('a')
    expect(pending).toHaveLength(1)
    shutdownAnswerHost()
    expect(pending).toEqual([])
    expect(dataPosts(made[0])).toEqual([])
  })

  it('the real timer: FLUSH_MS, unref\'d (it never keeps the process up), called off by a close, never run after it', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate'] })
    _resetAnswerHostClientForTests()
    setAnswerHostSpawner(() => { const t = fakeTransport(); made.push(t); return t })
    ready()
    const spy = vi.spyOn(globalThis, 'setTimeout')
    const { s } = sink()
    s.feed('a')
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy.mock.calls[0][1]).toBe(FLUSH_MS)
    const t = spy.mock.results[0].value as { hasRef(): boolean }
    expect(t.hasRef()).toBe(false)
    s.feed('b') // already armed: no second timer
    expect(spy).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(FLUSH_MS - 1)
    expect(dataPosts(made[0])).toEqual([])
    vi.advanceTimersByTime(1)
    expect(dataPosts(made[0])).toEqual([{ kind: 'data', items: [[1, 'ab']] }])
    s.feed('c')
    expect(vi.getTimerCount()).toBe(1)
    s.close()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(100)
    expect(made[0].posts.map((p) => p.kind)).toEqual(['open', 'data', 'data', 'close'])
    // Shut down with output held: the timer goes too.
    const r = sink().s
    r.feed('d')
    expect(vi.getTimerCount()).toBe(1)
    shutdownAnswerHost()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('the longest queries a program sends (DECRQSS, OSC 4 with an index), cut at every position after a full carry, go at once', () => {
    ready()
    const { s } = sink()
    const filler = 'z'.repeat(3 * QUERY_SPAN) // the carry holds only filler when the query starts
    for (const q of [`${E}P$q"p${E}\\`, `${E}]4;255;?${E}\\`, `${E}]4;255;?\x07`, '\x90$q"p\x9c', `${E}[?2004$p`]) {
      expect(q.length).toBeLessThan(QUERY_SPAN)
      for (let i = 1; i < q.length; i++) {
        s.feed(filler)
        const before = dataPosts(made[0]).length
        s.feed(q.slice(0, i))
        expect(dataPosts(made[0]), `${JSON.stringify(q)} cut at ${i}`).toHaveLength(before)
        s.feed(q.slice(i))
        expect(dataPosts(made[0]), `${JSON.stringify(q)} cut at ${i}`).toHaveLength(before + 1)
      }
    }
    // And a query cut in three, its first two pieces one char each.
    s.feed(filler)
    const before = dataPosts(made[0]).length
    s.feed(E); s.feed(']'); s.feed('4;255;?\x07')
    expect(dataPosts(made[0])).toHaveLength(before + 1)
  })

  it('a query longer than QUERY_SPAN cut before its last QUERY_SPAN chars is not seen at once; the timer still sends it', () => {
    ready()
    const { s } = sink()
    const q = `${E}]4;${Array.from({ length: 40 }, (_, i) => `${i};?`).join(';')}\x07`
    expect(q.length).toBeGreaterThan(QUERY_SPAN + 2)
    s.feed(q.slice(0, 2))
    s.feed(q.slice(2))
    expect(dataPosts(made[0])).toEqual([])
    expect(pending).toHaveLength(1)
    runTurn()
    expect(sent(made[0])).toBe(q)
  })

  it('asksSomething: a query in the chunk, or one ending in it that began in the carry; not one wholly in the carry', () => {
    expect(asksSomething('', `${E}[6n`)).toBe(true)
    expect(asksSomething('', 'plain')).toBe(false)
    expect(asksSomething(`x${E}[`, '6n')).toBe(true)
    expect(asksSomething(`${E}[6n`, 'plain')).toBe(false)
    expect(asksSomething(`${E}[6n${E}`, '[c')).toBe(true)
    expect(asksSomething(`${E}[6n`, `${'.'.repeat(QUERY_SPAN)}${E}[`)).toBe(false)
    expect(asksSomething('x'.repeat(QUERY_SPAN), 'y')).toBe(false)
    // A query far into a chunk, then one far into the next: each call searches its chunk from the start.
    expect(asksSomething('', `${'.'.repeat(200)}${E}[6n`)).toBe(true)
    expect(asksSomething('x', `${'.'.repeat(150)}${E}[6n${'.'.repeat(150)}`)).toBe(true)
  })
})

describe('answer host client: what a host or a schedule may do that the app never asks of it', () => {
  it('a host that says ready twice: the second changes nothing, nor restarts the 60 s that reset the backoff', () => {
    sink()
    made[0].exit(1) // failure 1: restarted at once
    made[1].exit(1) // failure 2: restarted after 1 s
    expect(retries).toEqual([1000])
    const t = made[2]
    t.reply({ kind: 'ready' })
    const posted = t.posts.length
    clock += UP_RESET_MS - 1000
    t.reply({ kind: 'ready' })
    expect(t.posts).toHaveLength(posted)
    clock += 2000 // up 61 s since its first ready
    t.exit(1)
    expect(retries).toEqual([1000]) // the backoff started over: restarted at once, not after 2 s
    expect(made).toHaveLength(4)
  })

  it('a reply of a kind it does not know, or no object at all, is ignored; the next answer still goes', () => {
    const { write } = sink()
    const t = made[0]
    t.reply({ kind: 'ready' })
    const key = (t.posts.find((p) => p.kind === 'open') as Extract<AnswerHostRequest, { kind: 'open' }>).key
    t.reply({ kind: 'bogus', key, data: 'no' } as unknown as AnswerHostReply)
    t.reply(null as unknown as AnswerHostReply)
    t.reply({ kind: 'answer', key, data: 'ok' })
    expect(write.mock.calls).toEqual([['ok']])
  })

  it('a schedule that gives no way to call it off: what is held waits for its one flush, then goes in one message', () => {
    _resetAnswerHostClientForTests()
    const t = fakeTransport()
    setAnswerHostSpawner(() => t, { schedule: (fn) => { pending.push(fn) } })
    startAnswerHost()
    t.reply({ kind: 'ready' })
    const s = openAnswers({ cols: 80, rows: 24, write: vi.fn() })
    s.feed('a')
    s.feed('b')
    expect(pending).toHaveLength(1)
    expect(t.posts.filter((p) => p.kind === 'data')).toEqual([])
    runTurn()
    expect(t.posts.filter((p) => p.kind === 'data')).toEqual([{ kind: 'data', items: [[expect.any(Number), 'ab']] }])
  })
})

describe('answer host client: how far behind a terminal\'s model is', () => {
  /** `chars` of output given and sent, in pieces, so that snapshots are asked for on the way. */
  const give = (s: ReturnType<typeof sink>['s'], chars: number): void => {
    for (let n = 0; n < chars; n += 32 * 1024) { s.feed('x'.repeat(Math.min(32 * 1024, chars - n))); runTurn() }
  }
  const lastAsk = (t: Fake) => t.posts.filter((p) => p.kind === 'snapshot').at(-1) as Extract<AnswerHostRequest, { kind: 'snapshot' }>

  it('is the output given since the last snapshot it replied to', () => {
    const { s } = sink()
    const t = made[0]
    t.reply({ kind: 'ready' })
    expect(s.behind()).toBe(0)
    give(s, 300 * 1024)
    expect(s.behind()).toBe(300 * 1024)
    const ask = lastAsk(t)
    t.reply({ kind: 'snapshot', key: ask.key, mark: ask.mark, snap: null }) // no snapshot to give, but it read that far
    expect(s.behind()).toBe(300 * 1024 - ask.mark)
  })

  it('is nothing while nothing answers: no host wired, one still starting, one that died, the app closing', () => {
    const { s } = sink()
    give(s, 300 * 1024)
    expect(s.behind()).toBe(0) // still starting: a terminal is not held for it
    made[0].reply({ kind: 'ready' })
    expect(s.behind()).toBe(300 * 1024)
    made[0].exit(9)
    expect(s.behind()).toBe(0)
    made[1].reply({ kind: 'ready' })
    expect(s.behind()).toBe(0) // the new host starts from what it was given: its count starts over
    give(s, 100 * 1024)
    expect(s.behind()).toBe(100 * 1024)
    shutdownAnswerHost()
    expect(s.behind()).toBe(0)
    _resetAnswerHostClientForTests()
    expect(openAnswers({ cols: 80, rows: 24, write: vi.fn() }).behind()).toBe(0)
  })

  it('a host that has said nothing for BEHIND_STALE_MS is not waited for: a hung one must not slow a terminal for good', () => {
    const { s } = sink()
    made[0].reply({ kind: 'ready' })
    give(s, 300 * 1024)
    clock += BEHIND_STALE_MS - 1
    expect(s.behind()).toBe(300 * 1024)
    clock += 1
    expect(s.behind()).toBe(0)
    const ask = lastAsk(made[0])
    made[0].reply({ kind: 'snapshot', key: ask.key, mark: ask.mark, snap: null }) // it answers after all
    give(s, 200 * 1024)
    expect(s.behind()).toBe(500 * 1024 - ask.mark)
  })

  it('counts main\'s fallback as the reader while it answers, and not once it is broken', async () => {
    _resetAnswerHostClientForTests()
    made = []
    let asked: AnswerHostRequest[] = []
    let reply: (m: AnswerHostReply) => void = () => {}
    setAnswerHostSpawner(() => { const t = fakeTransport(); made.push(t); return t }, {
      schedule: later, now: () => clock, retry: retryNow,
      fallback: (post) => { reply = post; return { handle: (m) => { asked.push(m) }, flushed: async () => {} } },
    })
    const { s } = sink()
    give(s, 200 * 1024)
    await vi.waitFor(() => expect(asked.some((m) => m.kind === 'snapshot')).toBe(true))
    expect(s.behind()).toBe(200 * 1024)
    const ask = asked.find((m) => m.kind === 'snapshot') as Extract<AnswerHostRequest, { kind: 'snapshot' }>
    reply({ kind: 'snapshot', key: ask.key, mark: ask.mark, snap: null })
    expect(s.behind()).toBe(200 * 1024 - ask.mark)
    asked = []

    _resetAnswerHostClientForTests()
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    setAnswerHostSpawner(() => fakeTransport(), {
      schedule: later, now: () => clock, retry: retryNow, fallback: () => { throw new Error('no fallback') },
    })
    const b = sink().s
    give(b, 200 * 1024)
    await vi.waitFor(() => expect(b.behind()).toBe(0))
    quiet.mockRestore()
  })
})
