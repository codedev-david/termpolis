// The answer host's recovery (TERMQUERY): a host that dies, or will not start, is started again with backoff (0, 1, 2, 4
// ... 30 s, reset once a host has been up 60 s), and after 10 failures in a row it is left down for good. Whenever no
// host is ready, main answers in its place from in-process models (the fallback), rebuilt from the last snapshot and the
// journal, muted.
//
// Which side answers is decided by an offset per terminal, never by timing. At every cutover (a host dies, or one says
// ready) X is the output already handed to the old side: the old side answers what is before X, the new side is rebuilt
// from [0, X) muted and answers only what comes after. So a query cut across X is answered once, by the side that sees
// its final byte, and a query in a chunk that arrives during a host's ready handshake is answered once.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { AnswerHostReply, AnswerHostRequest } from '../../src/main/answerHost'
import { createAnswerHostHandler } from '../../src/main/answerHost'
import { createTerminalAnswerer } from '../../src/main/terminalAnswerer'
import {
  _resetAnswerHostClientForTests, openAnswers, setAnswerHostSpawner, startAnswerHost, FLUSH_MS, type AnswerHostTransport,
} from '../../src/main/answerHostClient'
import { resolvePalette } from '../../src/shared/terminalQueries'

const E = '\x1b'
const DA1 = `${E}[?1;2c`
const CPR = `${E}[6n`
const OSC11 = `${E}]11;?${E}\\`
/** The backoff before each restart, after the 1st, 2nd ... 9th failure in a row; the 10th leaves the host down. */
const BACKOFF = [0, 1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000]
const MAX_FAILURES = 10
const UP_RESET_MS = 60_000

type Handler = ReturnType<typeof createAnswerHostHandler>

/** A host behind a fake wire: a real model handler, its replies back at once (cloned, as over the wire). It says ready
 *  only when the test does. */
interface Host {
  handler: Handler
  posts: AnswerHostRequest[]
  ready(): void
  exit(code: number): void
}

let hosts: Host[] = []
let spawnAt: number[] = []
/** Every in-process fallback the client made. */
let locals: Handler[] = []
/** Restarts the client put off (the backoff), run by hand. */
let retries: Array<{ ms: number; fn: () => void }> = []
let failSpawn: (n: number) => boolean = () => false

function makeHost(): AnswerHostTransport {
  let onMsg: (m: AnswerHostReply) => void = () => {}
  let onExit: (c: number) => void = () => {}
  const posts: AnswerHostRequest[] = []
  const handler = createAnswerHostHandler(createTerminalAnswerer, (r) => onMsg(structuredClone(r)))
  const host: Host = { handler, posts, ready: () => onMsg({ kind: 'ready' }), exit: (c) => onExit(c) }
  hosts.push(host)
  return {
    postMessage(m) { posts.push(m); handler.handle(structuredClone(m)) },
    onMessage(cb) { onMsg = cb },
    onExit(cb) { onExit = cb },
    kill() {},
  }
}

const spawn = (): AnswerHostTransport => {
  spawnAt.push(Date.now())
  if (failSpawn(spawnAt.length)) throw new Error('no fork')
  return makeHost()
}
const fallback = (post: (r: AnswerHostReply) => void): Handler => {
  const h = createAnswerHostHandler(createTerminalAnswerer, post)
  locals.push(h)
  return h
}

/** Wires the client with the fallback, and restarts that wait for the test. */
function wire(): void {
  setAnswerHostSpawner(spawn, {
    fallback,
    retry: (ms: number, fn: () => void) => { retries.push({ ms, fn }) },
  } as Parameters<typeof setAnswerHostSpawner>[1])
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** The batch out, every model (host or fallback) through what it was given, its answers back. */
async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await sleep(FLUSH_MS + 1)
    await new Promise((r) => setImmediate(r))
    await Promise.all([...hosts.map((h) => h.handler), ...locals].map((h) => h.flushed()))
  }
}

/** A never-killed model fed the same output: what the answers should be. */
function oracle() {
  const out: string[] = []
  const m = createTerminalAnswerer({ cols: 80, rows: 24, write: (d) => { out.push(d) } })
  return { out, feed: (d: string) => m.feed(d), done: async () => { await m.flushed(); m.dispose() } }
}

beforeEach(() => {
  _resetAnswerHostClientForTests()
  hosts = []
  spawnAt = []
  locals = []
  retries = []
  failSpawn = () => false
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  _resetAnswerHostClientForTests()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('while no host is ready, main answers from in-process models', () => {
  it('the host exits and its respawn throws; DA1 is fed: the pty gets ESC[?1;2c within 250 ms, once', async () => {
    wire()
    failSpawn = (n) => n > 1
    startAnswerHost()
    hosts[0].ready()
    const write = vi.fn()
    const s = openAnswers({ cols: 80, rows: 24, write })
    s.feed('hello')
    await settle()
    hosts[0].exit(9)
    expect(spawnAt).toHaveLength(2) // the first restart is at once, and throws
    const t0 = performance.now()
    s.feed(`${E}[c`)
    await vi.waitFor(() => { expect(write).toHaveBeenCalledWith(DA1) }, { timeout: 250, interval: 2 })
    expect(performance.now() - t0).toBeLessThan(250)
    await settle()
    expect(write.mock.calls).toEqual([[DA1]])
  })

  it('CPR after an outage reports the right position, from the fallback and then from the host that comes back', async () => {
    wire()
    failSpawn = (n) => n === 2
    const o = oracle()
    startAnswerHost()
    hosts[0].ready()
    const write = vi.fn()
    const s = openAnswers({ cols: 80, rows: 24, write })
    const give = (d: string) => { s.feed(d); o.feed(d) }
    give(`hello\r\nworld${E}[3;7H`)
    await settle()
    hosts[0].exit(9) // its respawn throws: the fallback answers
    give(`ab${CPR}`)
    await settle()
    give(`\r\n\r\nxyz${CPR}`)
    await settle()
    expect(retries).toHaveLength(1)
    retries.shift()!.fn() // the host comes back
    expect(hosts).toHaveLength(2)
    hosts[1].ready()
    give(`!${CPR}`)
    await settle()
    await o.done()
    expect(o.out).toEqual([`${E}[3;9R`, `${E}[5;4R`, `${E}[5;5R`])
    expect(write.mock.calls.map((c) => c[0])).toEqual(o.out)
  })

  it(`after ${MAX_FAILURES} failures in a row main answers for good: DA1, CPR and OSC 11 are right, and it is logged once`, async () => {
    vi.useFakeTimers()
    setAnswerHostSpawner(spawn, { fallback, now: () => Date.now() } as Parameters<typeof setAnswerHostSpawner>[1])
    failSpawn = () => true
    startAnswerHost()
    vi.advanceTimersByTime(10 * 60_000)
    expect(spawnAt).toHaveLength(MAX_FAILURES)
    vi.useRealTimers()
    const err = vi.mocked(console.error)
    const logged = err.mock.calls.length
    // one line says it, once: "... answered in main from now on"
    const gaveUp = err.mock.calls.filter((c) => /from now on/.test(String(c[0])))
    expect(gaveUp).toHaveLength(1)

    const palette = resolvePalette({ background: '#123456' })
    const want: string[] = []
    const oo = createTerminalAnswerer({ cols: 80, rows: 24, palette, write: (d) => { want.push(d) } })
    const write = vi.fn()
    const s = openAnswers({ cols: 80, rows: 24, palette, write })
    const stream = `prompt> ${E}[c${CPR}${OSC11}`
    s.feed(stream)
    oo.feed(stream)
    await vi.waitFor(() => { expect(write).toHaveBeenCalledTimes(3) }, { timeout: 2000, interval: 5 })
    await oo.flushed()
    expect(want.slice(0, 2)).toEqual([DA1, `${E}[1;9R`])
    expect(want[2]).toMatch(/^\x1b\]11;rgb:1212\/3434\/5656/)
    expect(write.mock.calls.map((c) => c[0])).toEqual(want)
    for (let i = 0; i < 50; i++) s.feed(CPR)
    const t = openAnswers({ cols: 80, rows: 24, write: vi.fn() })
    t.feed(`${E}[c`)
    await settle()
    expect(write).toHaveBeenCalledTimes(53)
    expect(err.mock.calls.length).toBe(logged) // nothing more logged per query or per terminal
    expect(spawnAt).toHaveLength(MAX_FAILURES) // and never started again
    oo.dispose()
  })
})

describe('the backoff between restarts', () => {
  /** Fails the newest host (it exits before ready), then checks the next start comes exactly `ms` later. */
  const failAndExpectRestartAfter = (ms: number): void => {
    const n = spawnAt.length
    hosts.at(-1)!.exit(1)
    if (ms > 0) {
      vi.advanceTimersByTime(ms - 1)
      expect(spawnAt).toHaveLength(n)
      vi.advanceTimersByTime(1)
    }
    expect(spawnAt).toHaveLength(n + 1)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    setAnswerHostSpawner(spawn, { now: () => Date.now() })
  })

  it('is 0, 1, 2, 4, 8, 16 s, then 30 s at most; the 10th failure in a row leaves the host down', () => {
    startAnswerHost()
    for (const ms of BACKOFF) failAndExpectRestartAfter(ms)
    expect(spawnAt).toHaveLength(MAX_FAILURES)
    hosts.at(-1)!.exit(1)
    vi.advanceTimersByTime(60 * 60_000)
    expect(spawnAt).toHaveLength(MAX_FAILURES)
  })

  it('a host up 60 s resets it: its exit restarts at once, and the schedule starts over', () => {
    startAnswerHost()
    failAndExpectRestartAfter(0)
    failAndExpectRestartAfter(1000)
    hosts.at(-1)!.ready()
    vi.advanceTimersByTime(UP_RESET_MS)
    failAndExpectRestartAfter(0)
    failAndExpectRestartAfter(1000)
    failAndExpectRestartAfter(2000)
  })

  it('a host up less than 60 s does not reset it', () => {
    startAnswerHost()
    failAndExpectRestartAfter(0)
    failAndExpectRestartAfter(1000)
    hosts.at(-1)!.ready()
    vi.advanceTimersByTime(UP_RESET_MS - 1)
    failAndExpectRestartAfter(2000)
    failAndExpectRestartAfter(4000)
  })

  it('a spawn that throws is a failure like an exit: it waits its backoff, and the host starts once it can', () => {
    failSpawn = (n) => n <= 3
    const t0 = Date.now()
    startAnswerHost()
    expect(spawnAt.map((t) => t - t0)).toEqual([0, 0])
    vi.advanceTimersByTime(999)
    expect(spawnAt).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(spawnAt.map((t) => t - t0)).toEqual([0, 0, 1000])
    vi.advanceTimersByTime(1999)
    expect(spawnAt).toHaveLength(3)
    vi.advanceTimersByTime(1)
    expect(spawnAt.map((t) => t - t0)).toEqual([0, 0, 1000, 3000])
    expect(hosts).toHaveLength(1)
    vi.advanceTimersByTime(60 * 60_000)
    expect(spawnAt).toHaveLength(4)
  })
})

describe('the cutover is by offset: each query is answered by exactly one side', () => {
  it('a DA1 cut across X as a host dies (its introducer sent to the host, its final byte after): answered once', async () => {
    wire()
    failSpawn = (n) => n > 1
    startAnswerHost()
    hosts[0].ready()
    const write = vi.fn()
    const s = openAnswers({ cols: 80, rows: 24, write })
    s.feed(`x${E}[`)
    await settle()
    expect(hosts[0].posts.some((p) => p.kind === 'data')).toBe(true)
    hosts[0].exit(9)
    s.feed('c')
    await settle()
    expect(write.mock.calls).toEqual([[DA1]])
  })

  it('a DA1 cut across X as a host dies, its introducer still held on main: answered once', async () => {
    wire()
    failSpawn = (n) => n > 1
    startAnswerHost()
    hosts[0].ready()
    const write = vi.fn()
    const s = openAnswers({ cols: 80, rows: 24, write })
    await settle()
    s.feed(`x${E}[`) // held for FLUSH_MS: not yet sent to the host
    hosts[0].exit(9)
    s.feed('c')
    await settle()
    expect(write.mock.calls).toEqual([[DA1]])
  })

  it('a DA1 cut across X as a host says ready (its introducer to the fallback, its final byte after): answered once', async () => {
    wire()
    startAnswerHost()
    hosts[0].ready()
    const write = vi.fn()
    const s = openAnswers({ cols: 80, rows: 24, write })
    hosts[0].exit(9) // restarted at once; the new host is not ready yet
    expect(hosts).toHaveLength(2)
    s.feed(`x${E}[`)
    await settle()
    hosts[1].ready()
    s.feed('c')
    await settle()
    expect(write.mock.calls).toEqual([[DA1]])
  })

  it('a query in a chunk that arrives during a restarted host\'s ready handshake: answered at once, and once', async () => {
    wire()
    startAnswerHost()
    hosts[0].ready()
    const write = vi.fn()
    const s = openAnswers({ cols: 80, rows: 24, write })
    hosts[0].exit(9)
    s.feed(`${E}[c`)
    await vi.waitFor(() => { expect(write).toHaveBeenCalledWith(DA1) }, { timeout: 250, interval: 2 })
    hosts[1].ready()
    await settle()
    s.feed(CPR)
    await settle()
    expect(write.mock.calls).toEqual([[DA1], [`${E}[1;1R`]])
  })

  it('a query fed in the same turn as ready, before the fallback has parsed it: answered once', async () => {
    wire()
    startAnswerHost()
    hosts[0].ready()
    const write = vi.fn()
    const s = openAnswers({ cols: 80, rows: 24, write })
    hosts[0].exit(9)
    s.feed(`ab${E}[c`)
    hosts[1].ready()
    s.feed(CPR)
    await settle()
    expect(write.mock.calls).toEqual([[DA1], [`${E}[1;3R`]])
  })

  it('a terminal opened before the first host is ready: its query is answered before ready, and not again after', async () => {
    wire()
    startAnswerHost()
    const write = vi.fn()
    const s = openAnswers({ cols: 80, rows: 24, write })
    s.feed(`${E}[c`)
    await vi.waitFor(() => { expect(write).toHaveBeenCalledWith(DA1) }, { timeout: 250, interval: 2 })
    hosts[0].ready()
    await settle()
    s.feed(CPR)
    await settle()
    expect(write.mock.calls).toEqual([[DA1], [`${E}[1;1R`]])
  })
})
