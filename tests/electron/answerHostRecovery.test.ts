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
import { readFileSync } from 'fs'
import { resolve } from 'path'
import type { AnswerHostReply, AnswerHostRequest } from '../../src/main/answerHost'
import { createAnswerHostHandler } from '../../src/main/answerHost'
import { createTerminalAnswerer } from '../../src/main/terminalAnswerer'
import {
  _resetAnswerHostClientForTests, bootAnswerHost, openAnswers, setAnswerHostSpawner, setAnswersAppMouse, shutdownAnswerHost,
  startAnswerHost, FLUSH_CHARS, FLUSH_MS, SNAPSHOT_EVERY_CHARS, type AnswerFallback, type AnswerHostTransport,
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
  let dead = false
  const posts: AnswerHostRequest[] = []
  // A dead host says nothing more: what its models had read but not yet answered is never answered.
  const handler = createAnswerHostHandler(createTerminalAnswerer, (r) => { if (!dead) onMsg(structuredClone(r)) })
  const host: Host = { handler, posts, ready: () => onMsg({ kind: 'ready' }), exit: (c) => { dead = true; onExit(c) } }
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

// Taken before any test runs: the real setTimeout, which every test gets back after one that faked it (afterEach below).
const REAL_SET_TIMEOUT = globalThis.setTimeout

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
  // Spies first: a spy made on a faked setTimeout restores the fake, so the real timers go back only after it.
  vi.restoreAllMocks()
  vi.useRealTimers()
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
    openAnswers({ cols: 80, rows: 24, write: vi.fn() })
    hosts[0].exit(9)
    expect(spawnAt).toHaveLength(2) // the first restart is at once, and throws
    // each crash is logged with the count since start and the terminals it leaves in main
    expect(vi.mocked(console.error).mock.calls.map((c) => String(c[0])))
      .toContain('[answer host] exited (code 9; 1 since start, 2 terminals in main) (failure 1 in a row); restarting')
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
    // the crash still counts in the log, so a host that keeps crashing, however far apart, shows in app.log
    expect(String(vi.mocked(console.error).mock.calls.at(-1)?.[0]))
      .toMatch(/exited \(code 1; 3 since start, 0 terminals in main\) \(failure 1 in a row\); restarting$/)
    failAndExpectRestartAfter(1000)
    failAndExpectRestartAfter(2000)
  })

  it('the wait is a real timer that never keeps the process up; a reset calls off the restart it put off', () => {
    startAnswerHost()
    failAndExpectRestartAfter(0)
    const spy = vi.spyOn(globalThis, 'setTimeout')
    hosts.at(-1)!.exit(1)
    const i = spy.mock.calls.findIndex((c) => c[1] === 1000)
    expect(i).toBeGreaterThanOrEqual(0)
    expect((spy.mock.results[i].value as { hasRef(): boolean }).hasRef()).toBe(false)
    const n = spawnAt.length
    _resetAnswerHostClientForTests()
    setAnswerHostSpawner(spawn, { now: () => Date.now() })
    vi.advanceTimersByTime(60_000)
    expect(spawnAt).toHaveLength(n)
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

describe('when the fallback is wired, and a host that never said ready', () => {
  it('a fallback wired once a host is ready is made only when that host dies, and answers from then on', async () => {
    setAnswerHostSpawner(spawn, { retry: (ms: number, fn: () => void) => { retries.push({ ms, fn }) } })
    failSpawn = (n) => n > 1
    startAnswerHost()
    hosts[0].ready()
    wire() // the fallback, wired while the host answers
    const write = vi.fn()
    const s = openAnswers({ cols: 80, rows: 24, write })
    s.feed(`ab${CPR}`)
    await settle()
    expect(locals).toHaveLength(0)
    expect(write.mock.calls).toEqual([[`${E}[1;3R`]])
    hosts[0].exit(9) // its restart throws: the fallback answers
    s.feed(CPR)
    await settle()
    expect(locals).toHaveLength(1)
    expect(write.mock.calls).toEqual([[`${E}[1;3R`], [`${E}[1;3R`]])
  })

  it('a host that dies before it says ready: the fallback goes on answering as it was, not rebuilt', async () => {
    wire()
    startAnswerHost()
    const write = vi.fn()
    const s = openAnswers({ cols: 80, rows: 24, write })
    s.feed(`ab${CPR}`)
    await settle()
    hosts[0].exit(9) // never ready: restarted at once
    expect(hosts).toHaveLength(2)
    s.feed(CPR)
    await settle()
    expect(locals).toHaveLength(1)
    expect(write.mock.calls).toEqual([[`${E}[1;3R`], [`${E}[1;3R`]])
  })
})

describe('the cutover is by offset: each query is answered by exactly one side', () => {
  it('never twice: the host has read a DA1 and dies before answering it; the fallback does not answer it, the next DA1 is answered once', async () => {
    wire()
    failSpawn = (n) => n > 1
    startAnswerHost()
    hosts[0].ready()
    const write = vi.fn()
    const s = openAnswers({ cols: 80, rows: 24, write })
    await settle()
    s.feed(`x${E}[c`) // a query: sent to the host at once
    expect(hosts[0].posts.at(-1)).toEqual({ kind: 'data', items: [[1, `x${E}[c`]] })
    hosts[0].exit(9) // in the same turn, before its model has parsed it
    await settle()
    expect(locals).toHaveLength(1)
    expect(write).not.toHaveBeenCalled() // the one loss, chosen: not answered by the fallback's muted replay
    s.feed(`${E}[c`)
    await settle()
    expect(write.mock.calls).toEqual([[DA1]])
    const all = write.mock.calls.map((c) => String(c[0])).join('')
    expect(all.split(DA1)).toHaveLength(2) // exactly one ESC[?1;2c in total
  })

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
    s.feed(CPR) // what was held reached the fallback once: live, not also in its rebuild
    await settle()
    expect(write.mock.calls).toEqual([[DA1], [`${E}[1;2R`]])
  })

  it('output still held on main when a host dies reaches the fallback once: live, and not in its rebuild as well', async () => {
    wire()
    failSpawn = (n) => n > 1
    startAnswerHost()
    hosts[0].ready()
    const write = vi.fn()
    const s = openAnswers({ cols: 80, rows: 24, write })
    await settle()
    s.feed('ab') // held for FLUSH_MS: past X, so the fallback is rebuilt without it
    hosts[0].exit(9)
    s.feed(CPR)
    await settle()
    expect(write.mock.calls).toEqual([[`${E}[1;3R`]]) // 'ab' parsed once: a rebuild up to what was fed would put it twice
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

describe("main's fallback: made when needed, drained when retired", () => {
  /** Wires the client with the given fallback, restarts waiting for the test. */
  const wireWith = (fb: AnswerFallback): void => {
    setAnswerHostSpawner(spawn, { fallback: fb, retry: (ms: number, fn: () => void) => { retries.push({ ms, fn }) } })
  }

  it('is made only once it has work, and may be made asynchronously (loaded on first use)', async () => {
    let made = 0
    wireWith(async (post) => { made++; await sleep(5); return fallback(post) })
    startAnswerHost() // not ready yet: the fallback answers, but has nothing to do
    await settle()
    expect(made).toBe(0)
    const write = vi.fn()
    const s = openAnswers({ cols: 80, rows: 24, write })
    s.feed(`ab${CPR}`)
    await vi.waitFor(() => { expect(write).toHaveBeenCalledWith(`${E}[1;3R`) }, { timeout: 1000, interval: 2 })
    expect(made).toBe(1)
  })

  it("a cutover opens one model a turn, so main's thread is never held by every terminal's rebuild at once", async () => {
    wire()
    failSpawn = (n) => n > 1
    startAnswerHost()
    hosts[0].ready()
    for (let i = 0; i < 3; i++) openAnswers({ cols: 80, rows: 24, write: vi.fn() })
    await settle()
    hosts[0].exit(9)
    expect(locals[0].size).toBe(1)
    await new Promise((r) => setImmediate(r))
    expect(locals[0].size).toBe(2)
    await new Promise((r) => setImmediate(r))
    expect(locals[0].size).toBe(3)
  })

  it('one that cannot be made is logged; its terminals wait for the host, which answers them once ready', async () => {
    for (const fb of [
      (): never => { throw new Error('no xterm') },
      async (): Promise<never> => { throw new Error('no xterm') },
    ] as AnswerFallback[]) {
      _resetAnswerHostClientForTests()
      hosts = []
      const err = vi.mocked(console.error)
      err.mockClear()
      wireWith(fb)
      startAnswerHost()
      const write = vi.fn()
      const s = openAnswers({ cols: 80, rows: 24, write })
      s.feed(`${E}[c`)
      await settle()
      s.feed('more')
      await settle()
      expect(write).not.toHaveBeenCalled()
      expect(err.mock.calls.filter((c) => /fallback could not be made/.test(String(c[0])))).toHaveLength(1)
      hosts[0].ready()
      s.feed(CPR)
      await settle()
      expect(write.mock.calls).toEqual([[`${E}[1;5R`]]) // rebuilt from the journal, muted; the live query answered
    }
  })

  it('a message the fallback throws on is logged; the next ones still go', async () => {
    let first = true
    wireWith((post) => {
      const h = fallback(post)
      return { handle: (m) => { if (first && m.kind === 'data') { first = false; throw new Error('bad') } h.handle(m) }, flushed: () => h.flushed() }
    })
    startAnswerHost()
    const write = vi.fn()
    const s = openAnswers({ cols: 80, rows: 24, write })
    s.feed(`${E}[c`)
    await settle()
    s.feed(`${E}[c`)
    await settle()
    expect(write.mock.calls).toEqual([[DA1]])
    expect(vi.mocked(console.error).mock.calls.some((c) => /fallback failed a message/.test(String(c[0])))).toBe(true)
  })

  it('a message the fallback throws on does not hold up the ones queued behind it', async () => {
    let first = true
    wireWith(async (post) => {
      await sleep(30) // loaded on first use: both data messages wait for it
      const h = fallback(post)
      return { handle: (m) => { if (first && m.kind === 'data') { first = false; throw new Error('bad') } h.handle(m) }, flushed: () => h.flushed() }
    })
    startAnswerHost()
    const write = vi.fn()
    const s = openAnswers({ cols: 80, rows: 24, write })
    s.feed('x') // the message it throws on
    await sleep(FLUSH_MS * 3)
    s.feed(`${E}[c`) // a message of its own, queued behind it
    await vi.waitFor(() => { expect(write).toHaveBeenCalledWith(DA1) }, { timeout: 1000, interval: 2 })
    expect(write.mock.calls).toEqual([[DA1]])
  })

  it('retired when a host is ready: it answers what it was given first, then closes its models', async () => {
    wire()
    startAnswerHost()
    const write = vi.fn()
    const a = openAnswers({ cols: 80, rows: 24, write })
    openAnswers({ cols: 80, rows: 24, write: vi.fn() }).close()
    a.feed('z'.repeat(SNAPSHOT_EVERY_CHARS)) // the fallback is asked for a snapshot
    a.feed(`${E}[c`) // to the fallback, live
    hosts[0].ready() // before the fallback has parsed either
    a.feed(CPR) // to the host
    await settle()
    expect(write.mock.calls.map((c) => String(c[0])).sort()).toEqual([DA1, `${E}[24;17R`].sort())
    expect(locals).toHaveLength(1)
    expect(locals[0].size).toBe(0) // its models closed once drained
    expect(hosts[0].handler.size).toBe(1)
  })

  it('a snapshot a retired fallback sends after the cutover is not kept: the next rebuild is from the journal', async () => {
    wire()
    startAnswerHost()
    const write = vi.fn()
    const s = openAnswers({ cols: 80, rows: 24, write })
    s.feed('z'.repeat(SNAPSHOT_EVERY_CHARS)) // the fallback is asked for a snapshot
    hosts[0].ready() // before it has parsed the output: it sends the snapshot once retired
    await settle()
    expect(locals[0].size).toBe(0) // drained, so its snapshot came back
    hosts[0].exit(9) // restarted at once; the fallback answers until the new host is ready
    await settle()
    hosts[1].ready()
    const open = hosts[1].posts.find((p) => p.kind === 'open') as Extract<AnswerHostRequest, { kind: 'open' }>
    expect(open.restore).toBeUndefined()
    expect(open.at).toEqual({ offset: 0, ops: 0 })
    s.feed(CPR)
    await settle()
    expect(write.mock.calls).toEqual([[`${E}[24;17R`]])
  })

  it("a snapshot the fallback takes is kept, so the next host is rebuilt from it; a retired one's is not asked for", async () => {
    wire()
    failSpawn = (n) => n === 2
    startAnswerHost()
    hosts[0].ready()
    const write = vi.fn()
    const s = openAnswers({ cols: 80, rows: 24, write })
    hosts[0].exit(9) // its restart throws: the fallback answers
    s.feed(`${E}[2;5H` + 'z'.repeat(SNAPSHOT_EVERY_CHARS))
    await settle()
    s.feed(`${E}[3;7H`)
    await settle()
    retries.shift()!.fn()
    hosts[1].ready()
    const open = hosts[1].posts.find((p) => p.kind === 'open') as Extract<AnswerHostRequest, { kind: 'open' }>
    expect(open.restore).toBeDefined()
    expect(open.replay).toEqual([{ t: 'd', s: `${E}[3;7H` }])
    s.feed(CPR)
    await settle()
    expect(write.mock.calls).toEqual([[`${E}[3;7R`]])
  })

  it('at app start the fallback is wired too, with the app-mouse setting; shut down, it answers nothing more', async () => {
    setAnswersAppMouse(true)
    bootAnswerHost(spawn, 'win32', fallback)
    expect(hosts).toHaveLength(0)
    const write = vi.fn()
    const s = openAnswers({ cols: 80, rows: 24, write })
    expect(hosts).toHaveLength(1) // started by the first terminal; not ready: the fallback answers
    s.feed(`${E}[?1000h${E}[?1000$p`) // with the app's mouse allowed, the program's DECSET 1000 is set
    await settle()
    expect(write.mock.calls).toEqual([[`${E}[?1000;1$y`]])
    s.feed(`${E}[c`)
    shutdownAnswerHost()
    await settle()
    expect(write).toHaveBeenCalledTimes(1)
  })
})

describe('pins for the two branches removed as unreachable', () => {
  it('a flush sends whole feeds: over seeded random feeds, flushes and cutovers, every side gets each output once', async () => {
    // journalTo takes every output entry before a sink's sent whole, which is right only while sent lands between two
    // feeds. A flush that sent part of a feed and held the rest would replay that rest to the next side and then send it
    // live too. So each side's stream, per terminal, is checked against the output fed: rebuilt from its offset (replay
    // or seed), then live, every char exactly once, and every rebuild and every data item ending where a feed ended.
    let seed = 0x2f6e2b1
    const rnd = (n: number): number => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n }
    let clock = 0
    let timer: (() => void) | null = null
    const sides: AnswerHostRequest[][] = []
    setAnswerHostSpawner(spawn, {
      fallback: (post) => {
        const h = fallback(post)
        const got: AnswerHostRequest[] = []
        sides.push(got)
        return { handle: (m) => { got.push(structuredClone(m)); h.handle(m) }, flushed: () => h.flushed() }
      },
      now: () => clock,
      // The FLUSH_MS timer, fired by the test.
      schedule: (fn) => { timer = fn; return () => { if (timer === fn) timer = null } },
      retry: (ms, fn) => { retries.push({ ms, fn }) },
    })
    startAnswerHost()
    const fed = ['', '']
    const ends = [new Set([0]), new Set([0])]
    const sinks = [0, 1].map(() => openAnswers({ cols: 80, rows: 24, write: () => {} }))
    const k0 = (sides[0][0] as Extract<AnswerHostRequest, { kind: 'open' }>).key
    const keys = [k0, k0 + 1]
    const give = (i: number, n: number): void => {
      let d = ''
      for (let j = 0; j < n; j++) d += String.fromCharCode((i ? 65 : 97) + ((fed[i].length + j) % 23))
      if (rnd(6) === 0) d += CPR // asks: flushed at once
      fed[i] += d
      ends[i].add(fed[i].length)
      sinks[i].feed(d)
    }
    let up = false
    let cutovers = 0
    for (let step = 0; step < 260; step++) {
      const r = rnd(100)
      const i = rnd(2)
      if (r < 40) give(i, 1 + rnd(300))
      else if (r < 58) give(i, 1000 + rnd(19_000))
      else if (r < 66) give(i, FLUSH_CHARS - 2000 + rnd(6000))
      else if (r < 74) { const t = timer as (() => void) | null; if (t) t() } // the FLUSH_MS timer fires
      else if (r < 79) sinks[i].resize(80 + rnd(40), 24)
      else if (r < 90) {
        const h = hosts[hosts.length - 1]
        cutovers++
        if (up) { clock += UP_RESET_MS + 1; up = false; h.exit(9) } else { clock += 1; up = true; h.ready() }
      } else if (r < 95) await new Promise((res) => setImmediate(res))
      else {
        // The models parse all they hold (xterm parses on timers, never in a setImmediate turn), so the snapshots
        // asked for come back to the side still answering, and the next cutover rebuilds from one.
        await new Promise((res) => setImmediate(res))
        await Promise.all([...hosts.map((h) => h.handler), ...locals].map((h) => h.flushed()))
      }
    }
    const t = timer as (() => void) | null
    if (t) t()
    await settle()
    expect(retries).toEqual([]) // every restart was at once (up 60 s first), so the hosts above are all there were
    expect(cutovers).toBeGreaterThan(20)

    const bad: string[] = []
    let rebuilds = 0
    let restored = 0
    const ended: Array<Map<number, number>> = []
    for (const got of [...hosts.map((h) => h.posts), ...sides]) {
      const pos = new Map<number, number>()
      for (const m of got) {
        if (m.kind === 'open') {
          const i = keys.indexOf(m.key)
          let p = m.at ? m.at.offset : 0
          if (m.restore) restored++
          for (const s of [...(m.replay ?? []).map((e) => (e.t === 'd' ? e.s : '')), m.seed ?? '']) {
            if (!fed[i].startsWith(s, p)) bad.push(`open ${m.key}: replay at ${p} is not the output fed there`)
            p += s.length
          }
          if (m.at) {
            rebuilds++
            if (!ends[i].has(p)) bad.push(`open ${m.key}: rebuilt to ${p}, inside a feed`)
          }
          pos.set(m.key, p)
        } else if (m.kind === 'data') {
          for (const [k, d] of m.items) {
            const i = keys.indexOf(k)
            const p = pos.get(k)!
            if (!fed[i].startsWith(d, p)) bad.push(`data ${k}: ${d.length} chars at ${p} are not the output fed there`)
            if (!ends[i].has(p + d.length)) bad.push(`data ${k}: ends at ${p + d.length}, inside a feed`)
            pos.set(k, p + d.length)
          }
        }
      }
      ended.push(pos)
    }
    expect(bad.slice(0, 5)).toEqual([])
    expect(rebuilds).toBeGreaterThan(20)
    expect(restored).toBeGreaterThan(0) // some rebuilt from a snapshot, so the journal was cut at one too
    // The side answering now has been given all of it.
    const now = up ? ended[hosts.length - 1] : ended[ended.length - 1]
    expect(keys.map((k) => now.get(k))).toEqual(fed.map((f) => f.length))
  })

  it('retired while it waits a turn between two opens, the fallback opens both before it closes either', async () => {
    const got: string[] = []
    setAnswerHostSpawner(spawn, {
      fallback: (post) => {
        const h = fallback(post)
        return { handle: (m) => { got.push(`${m.kind} ${'key' in m ? m.key : ''}`); h.handle(m) }, flushed: () => h.flushed() }
      },
      retry: (ms, fn) => { retries.push({ ms, fn }) },
    })
    startAnswerHost()
    hosts[0].ready()
    const a = openAnswers({ cols: 80, rows: 24, write: vi.fn() })
    const b = openAnswers({ cols: 80, rows: 24, write: vi.fn() })
    a.feed('a')
    b.feed('b')
    await settle()
    hosts[0].exit(9) // restarted at once, not ready: the fallback opens a now, b after a turn
    expect(got.filter((g) => g.startsWith('open'))).toHaveLength(1)
    hosts[1].ready() // retired while it waits for that turn
    await settle()
    const [ka, kb] = got.slice(0, 2).map((g) => g.split(' ')[1])
    expect(got).toEqual([`open ${ka}`, `open ${kb}`, `close ${ka}`, `close ${kb}`])
    expect(locals[0].size).toBe(0)
    expect(vi.mocked(console.error).mock.calls.filter((c) => /fallback failed/.test(String(c[0])))).toEqual([])
  })

  it('retired before it is made (loaded on first use), the fallback is made, handles what it was given, then closes', async () => {
    let release = (): void => {}
    const loaded = new Promise<void>((r) => { release = r })
    const got: string[] = []
    setAnswerHostSpawner(spawn, {
      fallback: async (post) => {
        await loaded
        const h = fallback(post)
        return { handle: (m) => { got.push(m.kind); h.handle(m) }, flushed: () => h.flushed() }
      },
    })
    startAnswerHost()
    const write = vi.fn()
    const s = openAnswers({ cols: 80, rows: 24, write })
    s.feed(`${E}[c`) // flushed at once, to the fallback still being made
    hosts[0].ready() // retired before it is made
    release()
    await settle()
    expect(got).toEqual(['open', 'data', 'close'])
    expect(locals[0].size).toBe(0)
    expect(write.mock.calls).toEqual([[DA1]]) // before X, so the fallback's to answer; the host replays it muted
  })

  it('closeLocal is called from one place, the end of pumpLocal, past its returns for no handler and a turn waited for', () => {
    const src = readFileSync(resolve(__dirname, '../../src/main/answerHostClient.ts'), 'utf8').replace(/\r\n/g, '\n')
    const calls = [...src.matchAll(/(?<!function )\bcloseLocal\(/g)]
    expect(calls).toHaveLength(1)
    const start = src.indexOf('\nfunction pumpLocal(l: Local): void {\n')
    const end = src.indexOf('\n}\n', start)
    expect(start).toBeGreaterThan(0)
    expect(calls[0].index).toBeGreaterThan(start)
    expect(calls[0].index).toBeLessThan(end)
    const body = src.slice(start + 1, end + 2)
    expect(body.startsWith('function pumpLocal(l: Local): void {\n  if (l.busy || l.broken) return\n  if (!l.handler) {\n')).toBe(true)
    expect(body.endsWith('\n  if (l.retired) closeLocal(l)\n}')).toBe(true)
  })
})

describe('the afterEach above leaves the next test on real timers', () => {
  it('a test spies on a faked setTimeout, as the backoff test does', () => {
    vi.useFakeTimers()
    vi.spyOn(globalThis, 'setTimeout')
    expect(globalThis.setTimeout).not.toBe(REAL_SET_TIMEOUT)
  })

  it('the next test starts on the real setTimeout: the spies are restored before the real timers come back', () => {
    // In the other order, restoring the spy put the fake back, and every later wait in this file timed out.
    expect(globalThis.setTimeout).toBe(REAL_SET_TIMEOUT)
  })
})
