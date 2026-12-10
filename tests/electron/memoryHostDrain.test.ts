// OF-1b: quitting the app killed the memory host while its last audit and correction lines were still on the thread
// pool, and those lines were lost: the host's own offMainFiles queue dies with the process, and main's quit-time
// flushSync only reaches main's queue. Each test here holds one of the host's appends mid-flight, runs the stop that
// quit runs (stopMemoryHost), and checks what reaches the disk and when the host is killed.
//
// The fake host runs the REAL dispatcher (handleMessage) across structuredClone, as memoryHost.test.ts does. Its kill
// stands for the end of the process: an append it still held never reaches the disk.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { randomUUID } from 'crypto'

// The memory audit appends through fs/promises on the thread pool (memoryAudit.ts): one gate in front of those appends.
// Each append that starts also wakes whoever waits for it (appendStarted): the wait is on that signal, never on a count of
// loop turns. Before its first append the audit stats its file for real on the thread pool (memoryAudit.ts), and on
// Windows that stat could outlast 200 turns (FLAKES R13).
const audit = vi.hoisted(() => ({
  gate: null as Promise<void> | null, started: 0, killed: false,
  waiters: [] as Array<{ n: number; wake: () => void }>,
}))
vi.mock('fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('fs/promises')>()
  return {
    ...real,
    appendFile: async (...a: Parameters<typeof real.appendFile>): Promise<void> => {
      audit.started++
      for (const w of audit.waiters.filter((x) => audit.started >= x.n)) {
        audit.waiters.splice(audit.waiters.indexOf(w), 1)
        w.wake()
      }
      if (audit.gate) await audit.gate
      if (audit.killed) return // the host process is gone: what it still held never lands
      return real.appendFile(...a)
    },
  }
})
vi.mock('electron', () => ({
  app: { getPath: () => '/fake' },
  utilityProcess: { fork: () => { throw new Error('utilityProcess.fork must not be called in unit tests') } },
}))
vi.mock('../../src/main/telemetry', () => ({ recordSwarmError: vi.fn() }))

import { handleMessage, _resetHostForTests, type HostRequest, type HostResponse } from '../../src/main/memoryHost'
import * as client from '../../src/main/memoryClient'
import { _resetForTests, _setEmbeddingsAvailable } from '../../src/main/swarmMemory'
import { offMainFiles } from '../../src/main/offMainFiles'

interface FakeHost {
  transport: client.MemoryHostTransport
  posted: HostRequest[]
  killed: () => boolean
  exit: (code: number) => void
  send: (m: HostResponse) => void
}

interface FakeOpts {
  ignore?: string[]                          // message kinds it takes and never answers (a hung host)
  throwOn?: string[]                         // message kinds whose post throws (a host that cannot be reached)
  afterDispatch?: (m: HostRequest) => void   // runs once the real dispatcher has started on a message
  killThrows?: boolean                       // a process already gone: its kill throws
}

/** A fake utilityProcess running the real host dispatcher. */
function makeFakeHost(opts: FakeOpts = {}): FakeHost {
  const posted: HostRequest[] = []
  let msgCb: ((m: HostResponse) => void) | null = null
  let exitCb: ((code: number) => void) | null = null
  let dead = false
  const transport: client.MemoryHostTransport = {
    postMessage: (msg: HostRequest) => {
      if (dead) return
      const inbound = structuredClone(msg)
      if (opts.throwOn?.includes(inbound.kind)) throw new Error('channel closed')
      posted.push(inbound)
      if (opts.ignore?.includes(inbound.kind)) return
      const answer = handleMessage(inbound)
      opts.afterDispatch?.(inbound)
      void answer.then((res) => {
        if (dead || !res) return
        msgCb?.(structuredClone(res))
      })
    },
    onMessage: (cb) => { msgCb = cb },
    onExit: (cb) => { exitCb = cb },
    kill: () => { dead = true; audit.killed = true; if (opts.killThrows) throw new Error('already gone') },
    pid: 4343,
  }
  return {
    transport, posted, killed: () => dead,
    exit: (code) => { dead = true; exitCb?.(code) },
    send: (m) => { msgCb?.(m) },
  }
}

let tmp = ''
const releases: Array<() => void> = []
const hold = (): Promise<void> => new Promise<void>((r) => releases.push(r))

/** Whether `p` has settled after a few turns of the event loop. Used only to say a stop has NOT ended yet, and a few turns
 *  are enough for that: a stop that ends too early does it with no real file work in between (a drained answer sent
 *  without waiting for the thread pool, a kill before the answer), in microtasks, which the OF-1b mutants prove. */
const settled = async (p: Promise<unknown>): Promise<boolean> => {
  let done = false
  void p.then(() => { done = true })
  for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r))
  return done
}

/** Resolves once `n` audit appends have started, on the append's own signal (see the fs/promises mock). Only the test
 *  timeout bounds the wait. */
const appendStarted = (n: number): Promise<void> => new Promise<void>((wake) => {
  if (audit.started >= n) wake()
  else audit.waiters.push({ n, wake })
})

async function startHost(opts: FakeOpts = {}): Promise<FakeHost> {
  let host: FakeHost | null = null
  client.setMemoryHostSpawner(() => { host = makeFakeHost(opts); return host.transport })
  expect(await client.startMemoryHost({ userDataPath: tmp, syncDir: null })).toBe('host')
  return host as unknown as FakeHost
}

/** A write whose audit append is held on the thread pool when this resolves. */
async function writeWithHeldAudit(content: string): Promise<void> {
  await offMainFiles.idle()
  audit.gate = hold()
  const before = audit.started
  await client.memoryWrite({ agentId: 'a', kind: 'decision', content })
  await appendStarted(before + 1)
  expect(audit.started).toBeGreaterThan(before)
}

const auditText = (): string => {
  const p = path.join(tmp, 'memory-audit.jsonl')
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memhost-drain-'))
  audit.gate = null
  audit.started = 0
  audit.waiters.length = 0
  audit.killed = false
  _resetHostForTests()
  client._resetMemoryClientForTests()
  _setEmbeddingsAvailable(false)
})

afterEach(async () => {
  for (const r of releases.splice(0)) r() // a failed test must not leave an append held
  audit.gate = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  client._resetMemoryClientForTests()
  _resetHostForTests()
  audit.killed = false
  await offMainFiles.idle()
  await _resetForTests()
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('quitting waits for the memory host to finish its writes', () => {
  it('the audit line of a write the host still has on the thread pool is on disk once the stop resolves, and the host is killed only after', async () => {
    const host = await startHost()
    await writeWithHeldAudit('keep the audit line of this decision')
    const going = Promise.resolve(client.stopMemoryHost())
    expect(await settled(going)).toBe(false)
    expect(host.killed()).toBe(false) // never before the host says it is done
    releases.shift()!()
    await going
    expect(host.killed()).toBe(true)
    expect(auditText()).toContain('"write"')
  })

  it('a host that never answers is killed once the bound runs out, so a quit cannot hang, and says lines may be lost', async () => {
    const host = await startHost({ ignore: ['drain'] })
    await writeWithHeldAudit('a write the hung host never finishes')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
    const going = Promise.resolve(client.stopMemoryHost())
    vi.advanceTimersByTime(client.MEMORY_HOST_DRAIN_MS - 1)
    expect(host.killed()).toBe(false)
    vi.advanceTimersByTime(1)
    expect(host.killed()).toBe(true)
    vi.useRealTimers()
    await going
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('may be lost'))
  })

  it('a call still running when the quit comes is finished first, and the audit line it queues lands too', async () => {
    let going: Promise<void> | null = null
    const host = await startHost({
      // The quit comes while the host is on the write: the drain is posted with the call still running there.
      afterDispatch: (m) => { if (m.kind === 'call' && m.fn === 'memoryWrite') going = client.stopMemoryHost() },
    })
    await offMainFiles.idle()
    audit.gate = hold()
    const before = audit.started
    // Its caller is answered at once (the app is quitting); the host still finishes the write.
    await expect(client.memoryWrite({ agentId: 'a', kind: 'decision', content: 'a write the quit caught mid-call' })).rejects.toThrow(/memory host stopped/)
    expect(going).not.toBeNull()
    await appendStarted(before + 1)
    expect(audit.started).toBeGreaterThan(before)
    expect(host.killed()).toBe(false)
    releases.shift()!()
    await going
    expect(host.killed()).toBe(true)
    expect(auditText()).toContain('"write"')
  })

  it('a host that exits on its own while the quit waits ends the wait at once, with nothing said about lost lines', async () => {
    const host = await startHost({ ignore: ['drain'] })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const going = client.stopMemoryHost()
    expect(going).not.toBeNull()
    expect(await settled(going!)).toBe(false)
    host.exit(0)
    await going
    expect(host.killed()).toBe(true)
    expect(warn).not.toHaveBeenCalled()
    expect(client.memoryHostMode()).toBe('unstarted') // the exit is not a crash: nothing respawns mid-quit
  })

  it('a host the drain cannot reach is killed at once, and there is nothing to wait for', async () => {
    const host = await startHost({ throwOn: ['drain'] })
    expect(client.stopMemoryHost()).toBeNull()
    expect(host.killed()).toBe(true)
  })

  it('a second stop while the first still waits (the re-issued quit runs before-quit again) gets the same wait', async () => {
    const host = await startHost({ ignore: ['drain'] })
    const first = client.stopMemoryHost()
    expect(first).not.toBeNull()
    expect(client.stopMemoryHost()).toBe(first)
    expect(host.posted.filter((m) => m.kind === 'drain')).toHaveLength(1)
    expect(host.killed()).toBe(false)
  })

  it('pin: with no host serving there is nothing to drain, and nothing to wait for', async () => {
    expect(client.stopMemoryHost()).toBeNull()
  })

  it('a host whose kill throws (already gone) still ends the wait', async () => {
    await startHost({ throwOn: ['drain'], killThrows: true })
    expect(client.stopMemoryHost()).toBeNull()
  })

  it('a host still starting is killed at once as before, and a kill that throws there is swallowed too', async () => {
    const spawned: FakeHost[] = []
    let spawnedOne: () => void = () => {}
    const spawn = new Promise<void>((r) => { spawnedOne = r })
    client.setMemoryHostSpawner(() => { const h = makeFakeHost({ ignore: ['init'], killThrows: true }); spawned.push(h); spawnedOne(); return h.transport })
    const started = client.startMemoryHost({ userDataPath: tmp, syncDir: null })
    await spawn // on the spawn itself, not a count of loop turns
    expect(spawned).toHaveLength(1)
    expect(client.stopMemoryHost()).toBeNull()
    expect(spawned[0].killed()).toBe(true)
    spawned[0].exit(9)
    expect(await started).toBe('unstarted')
  })

  it('a drained answer from a host nobody is draining changes nothing', async () => {
    const host = await startHost()
    host.send({ kind: 'drained' })
    expect(host.killed()).toBe(false)
    expect(client.memoryHostMode()).toBe('host')
  })

  it('measure: 200 writes the quit catches with their audit lines all held are all finished, every audit line on disk', async () => {
    const N = 200
    let dispatched = 0
    let allDispatched: () => void = () => {}
    const all = new Promise<void>((r) => { allDispatched = r })
    const host = await startHost({ afterDispatch: (m) => { if (m.kind === 'call' && m.fn === 'memoryWrite' && ++dispatched === N) allDispatched() } })
    await offMainFiles.idle()
    audit.gate = hold()
    const writes = Array.from({ length: N }, () =>
      client.memoryWrite({ agentId: 'a', kind: 'decision', content: `${randomUUID()} ${randomUUID()}` }).catch(() => null))
    const sent = (): number => host.posted.filter((m) => m.kind === 'call' && m.fn === 'memoryWrite').length
    await all // on the host's own dispatch of the last write, not a count of loop turns
    expect(sent()).toBe(N)
    // This measures that the host's drained answer waits for every held line. The bound is a real 2000 ms timer, and a
    // loaded runner (C-R6, Windows: 3633.8 ms for the same drain that took 1027.3 ms in C-R5) lets it win, which kills the
    // host with the lines still unwritten: a different test (the one above, with fake timers). So only the bound's own
    // timer is made to wait, for as long as the test does; every other timer is the real one.
    const realSetTimeout = globalThis.setTimeout
    const bound = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) =>
      realSetTimeout(fn, ms === client.MEMORY_HOST_DRAIN_MS ? 2 ** 30 : ms, ...rest)) as typeof setTimeout)
    const t0 = performance.now()
    const going = client.stopMemoryHost()
    bound.mockRestore()
    expect(going).not.toBeNull()
    releases.shift()!()
    await going
    const ms = performance.now() - t0
    await Promise.all(writes)
    const lines = auditText().split('\n').filter((l) => l.includes('"write"')).length
    console.log(`[drain-measure] ${process.platform} ${process.arch}: ${N} writes drained in ${ms.toFixed(1)} ms (bound ${client.MEMORY_HOST_DRAIN_MS} ms), ${lines} audit lines on disk`)
    expect(lines).toBe(N)
  })
})
