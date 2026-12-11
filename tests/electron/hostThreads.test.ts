/**
 * OF-25 D1: on Linux the memory host lowers its OWN other threads, not just the calling one.
 *
 * Why: on Linux a nice value belongs to a thread (NPTL), so lowerHostPriority's setPriority(0, ...) lowers only the host's
 * JS thread and the threads it starts later. V8's platform threads exist from process start and stay at nice 0. The D0 run
 * (48709257592, ubuntu, 8 of 8 copies) measured them: three V8Worker threads at nice 0 carried 39-59 % of the host's CPU
 * while the embedding worker cold-loaded, beside the worker thread at nice 10.
 *
 * The rules (LEAD ruling): only tids listed under /proc/self/task, each checked to belong to this process (Tgid == our pid)
 * right before it is lowered; the calling thread is skipped (lowerHostPriority already did it with pid 0); Linux only (on
 * Windows and macOS the call with pid 0 already lowers the whole process); best effort, never throws; the same kill switch
 * (TERMPOLIS_NO_HOST_PRIORITY=1, true, or a list naming the host).
 *
 * COUNTERS: os.setPriority and the /proc reads through injected fakes (vi.mock cannot replace a Node builtin); the place of
 * the call read from the memory host's source; the real host module imported as a forked child.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import ts from 'typescript'
import {
  lowerHostThreads, procThreadsFs, __setHostPriorityDepsForTests, type HostPriorityDeps, type HostThreadsFs,
} from '../../src/main/hostPriority'

const SRC_MAIN = join(__dirname, '..', '..', 'src', 'main')
const BELOW = 10
const PID = 4000

function fakeOs(throwFor: number[] = []) {
  const calls: Array<[number, number]> = []
  return {
    calls,
    os: {
      setPriority: (pid: number, p: number) => { calls.push([pid, p]); if (throwFor.includes(pid)) throw new Error('ESRCH') },
      constants: { priority: { PRIORITY_BELOW_NORMAL: BELOW, PRIORITY_NORMAL: 0 } },
    },
  }
}

/** A /proc/self/task with the given tids; `tgid` maps a tid to the Tgid its status reports (default: ours). */
function fakeFs(tids: string[], self: string | null, tgid: Record<string, number | null> = {}, reads: string[] = []): HostThreadsFs {
  return {
    tasks: () => tids,
    selfTid: () => self,
    status: (tid: string) => {
      reads.push(tid)
      const g = tid in tgid ? tgid[tid] : PID
      if (g === null) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return `Name:\tV8Worker\nUmask:\t0022\nState:\tS (sleeping)\nTgid:\t${g}\nNgid:\t0\nPid:\t${tid}\nPPid:\t1\n`
    },
  }
}

const linux = (over: HostPriorityDeps): HostPriorityDeps => ({ platform: 'linux', pid: PID, env: {}, host: 'memory', ...over })

afterEach(() => {
  __setHostPriorityDepsForTests(null)
  vi.resetModules()
})

describe('lowerHostThreads', () => {
  it('lowers every other thread of this process to below-normal, by its tid, and skips the calling thread', () => {
    const { os, calls } = fakeOs()
    const r = lowerHostThreads(linux({ os, threadsFs: fakeFs(['4000', '4011', '4012', '4013', '4720'], '4000') }))
    expect(calls).toEqual([[4011, BELOW], [4012, BELOW], [4013, BELOW], [4720, BELOW]])
    expect(r).toEqual({ lowered: 4, skipped: 1, failed: 0 })
  })

  it('never lowers a tid whose Tgid is not our pid (a reused tid), nor one whose status cannot be read or has no Tgid', () => {
    const { os, calls } = fakeOs()
    const reads: string[] = []
    const fs = fakeFs(['4000', '4011', '777', '4013'], '4000', { 777: 1234, 4013: null }, reads)
    const r = lowerHostThreads(linux({ os, threadsFs: fs }))
    expect(calls).toEqual([[4011, BELOW]])
    expect(reads).toEqual(['4011', '777', '4013']) // control: each one was checked, the calling thread was not read
    expect(r).toEqual({ lowered: 1, skipped: 3, failed: 0 })
  })

  it('a status with no Tgid line is skipped', () => {
    const { os, calls } = fakeOs()
    const fs: HostThreadsFs = { tasks: () => ['4011'], selfTid: () => '4000', status: () => 'Name:\tx\nPid:\t4011\n' }
    expect(lowerHostThreads(linux({ os, threadsFs: fs }))).toEqual({ lowered: 0, skipped: 1, failed: 0 })
    expect(calls).toEqual([])
  })

  it('ignores entries that are not plain tids', () => {
    const { os, calls } = fakeOs()
    lowerHostThreads(linux({ os, threadsFs: fakeFs(['.', '..', '12a', '', '4011'], '4000') }))
    expect(calls).toEqual([[4011, BELOW]])
  })

  it('best effort: a refused tid (the thread exited) is counted and the rest still go; a failing list is reported, never thrown', () => {
    const { os, calls } = fakeOs([4012])
    expect(lowerHostThreads(linux({ os, threadsFs: fakeFs(['4011', '4012', '4013'], '4000') }))).toEqual({ lowered: 2, skipped: 0, failed: 1 })
    expect(calls.map((c) => c[0])).toEqual([4011, 4012, 4013])
    const broken: HostThreadsFs = { tasks: () => { throw new Error('EACCES') }, selfTid: () => '4000', status: () => '' }
    expect(() => lowerHostThreads(linux({ os, threadsFs: broken }))).not.toThrow()
    expect(lowerHostThreads(linux({ os, threadsFs: broken }))).toBe('failed')
  })

  it('when the calling thread cannot be named, every listed thread of ours is lowered (lowering the caller twice is harmless)', () => {
    const { os, calls } = fakeOs()
    lowerHostThreads(linux({ os, threadsFs: fakeFs(['4000', '4011'], null) }))
    expect(calls).toEqual([[4000, BELOW], [4011, BELOW]])
  })

  it('Linux only: on Windows and macOS (where pid 0 already lowered the whole process) no read and no call', () => {
    for (const platform of ['win32', 'darwin'] as const) {
      const { os, calls } = fakeOs()
      const reads: string[] = []
      expect(lowerHostThreads(linux({ os, platform, threadsFs: fakeFs(['4011'], '4000', {}, reads) }))).toBe('unsupported')
      expect(calls).toEqual([])
      expect(reads).toEqual([])
    }
  })

  it('kill switch: TERMPOLIS_NO_HOST_PRIORITY=1, true, memory or a list naming memory: no read, no call', () => {
    for (const v of ['1', 'true', 'memory', 'proc, memory']) {
      const { os, calls } = fakeOs()
      const reads: string[] = []
      const r = lowerHostThreads(linux({ os, env: { TERMPOLIS_NO_HOST_PRIORITY: v }, threadsFs: fakeFs(['4011'], '4000', {}, reads) }))
      expect(r).toBe('disabled')
      expect(calls).toEqual([])
      expect(reads).toEqual([])
    }
  })

  it('control: a list naming another host leaves the memory host lowering its threads', () => {
    const { os, calls } = fakeOs()
    lowerHostThreads(linux({ os, env: { TERMPOLIS_NO_HOST_PRIORITY: 'proc' }, threadsFs: fakeFs(['4011'], '4000') }))
    expect(calls).toEqual([[4011, BELOW]])
  })

  it('an os without the below-normal constant is left alone', () => {
    const calls: unknown[] = []
    const os = { setPriority: (...a: unknown[]) => { calls.push(a) }, constants: {} }
    expect(lowerHostThreads(linux({ os, threadsFs: fakeFs(['4011'], '4000') }))).toBe('unsupported')
    expect(calls).toEqual([])
  })

  it('with no arguments it uses the test seam, as the host does', () => {
    const { os, calls } = fakeOs()
    __setHostPriorityDepsForTests(linux({ os, threadsFs: fakeFs(['4011'], '4000') }))
    lowerHostThreads({ host: 'memory' })
    expect(calls).toEqual([[4011, BELOW]])
  })

  it.runIf(process.platform !== 'linux')('the real reader with no /proc (Windows, macOS): the list and status reads throw, selfTid is null, and lowerHostThreads reports failed', () => {
    expect(() => procThreadsFs.tasks()).toThrow()
    expect(() => procThreadsFs.status(String(process.pid))).toThrow()
    expect(procThreadsFs.selfTid()).toBeNull()
    const { os, calls } = fakeOs()
    expect(lowerHostThreads({ os, env: {}, host: 'memory', platform: 'linux' })).toBe('failed')
    expect(calls).toEqual([])
  })

  it.runIf(process.platform === 'linux')('the real reader (Linux): lists the main thread (tid == pid), whose status names our pid, and names the calling thread', () => {
    expect(procThreadsFs.tasks()).toContain(String(process.pid))
    expect(procThreadsFs.status(String(process.pid))).toMatch(new RegExp(`^Tgid:\\s*${process.pid}$`, 'm'))
    expect(procThreadsFs.selfTid()).toMatch(/^\d+$/)
  })

  it.runIf(process.platform === 'linux')('smoke (Linux): the real /proc of this process lists our own threads and their Tgid is our pid', () => {
    const { os, calls } = fakeOs()
    const r = lowerHostThreads({ os, env: {}, host: 'memory' })
    expect(typeof r).toBe('object')
    if (typeof r === 'object') expect(r.failed).toBe(0)
    for (const [tid] of calls) expect(readFileSync(`/proc/self/task/${tid}/status`, 'utf8')).toMatch(new RegExp(`^Tgid:\\s*${process.pid}$`, 'm'))
  })
})

// ── static: where the memory host calls it ─────────────────────────────

function childBlockStatements(text: string): string[] {
  const sf = ts.createSourceFile('host.ts', text, ts.ScriptTarget.Latest, true)
  for (const st of sf.statements) {
    if (ts.isIfStatement(st) && ts.isIdentifier(st.expression) && st.expression.text === 'parentPort' && ts.isBlock(st.thenStatement)) {
      return st.thenStatement.statements.map((s) => s.getText())
    }
  }
  return []
}

describe('the memory host lowers its other threads right after itself, in its fork-only block', () => {
  it('memoryHost.ts: the second statement of the fork-only block, right after lowerHostPriority, and once in the file', () => {
    const text = readFileSync(join(SRC_MAIN, 'memoryHost.ts'), 'utf8')
    expect(childBlockStatements(text).slice(0, 2)).toEqual(["lowerHostPriority({ host: 'memory' })", "lowerHostThreads({ host: 'memory' })"])
    expect(text.split('lowerHostThreads(').length - 1).toBe(1)
  })

  it('the proc host does not call it (its git children are processes, which inherit the lowered priority)', () => {
    expect(readFileSync(join(SRC_MAIN, 'procHost.ts'), 'utf8')).not.toContain('lowerHostThreads')
  })
})

// ── dynamic: the real memory host, imported as a forked child ───────────

interface FakePort { on: ReturnType<typeof vi.fn>; postMessage: ReturnType<typeof vi.fn>; start: ReturnType<typeof vi.fn> }

async function importAsChild(deps: HostPriorityDeps): Promise<FakePort> {
  const port: FakePort = { on: vi.fn(), postMessage: vi.fn(), start: vi.fn() }
  const before = { rejection: process.listeners('unhandledRejection'), uncaught: process.listeners('uncaughtException') }
  Object.defineProperty(process, 'parentPort', { value: port, configurable: true, writable: true })
  try {
    vi.resetModules()
    const fresh = await import('../../src/main/hostPriority')
    fresh.__setHostPriorityDepsForTests(deps)
    await import('../../src/main/memoryHost')
  } finally {
    delete (process as unknown as Record<string, unknown>).parentPort
    for (const l of process.listeners('unhandledRejection')) if (!before.rejection.includes(l)) process.off('unhandledRejection', l)
    for (const l of process.listeners('uncaughtException')) if (!before.uncaught.includes(l)) process.off('uncaughtException', l)
  }
  return port
}

describe('dynamic: the memory host imported as a forked child (Linux, fakes)', () => {
  it('lowers itself (pid 0) first, then each other thread of its own by tid', async () => {
    const { os, calls } = fakeOs()
    const port = await importAsChild(linux({ os, threadsFs: fakeFs(['4000', '4011', '4012', '999'], '4000', { 999: 1 }) }))
    expect(port.on).toHaveBeenCalled() // control: the fork-only block ran
    expect(calls).toEqual([[0, BELOW], [4011, BELOW], [4012, BELOW]])
  }, 60_000)

  it('kill switch: TERMPOLIS_NO_HOST_PRIORITY=memory makes no call at all', async () => {
    const { os, calls } = fakeOs()
    await importAsChild(linux({ os, env: { TERMPOLIS_NO_HOST_PRIORITY: 'memory' }, threadsFs: fakeFs(['4011'], '4000') }))
    expect(calls).toEqual([])
  }, 60_000)

  it('control: imported in the main process (no parentPort) it lowers nothing', async () => {
    const { os, calls } = fakeOs()
    vi.resetModules()
    const fresh = await import('../../src/main/hostPriority')
    fresh.__setHostPriorityDepsForTests(linux({ os, threadsFs: fakeFs(['4011'], '4000') }))
    await import('../../src/main/memoryHost')
    expect(calls).toEqual([])
  }, 60_000)
})
