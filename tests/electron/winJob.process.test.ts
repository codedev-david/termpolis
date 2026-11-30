// @vitest-environment node
// The real-process proof for the Job Object addon (PRC2 rounds 1 and 1b, job-object-design.md Tests item 1).
// Windows CI only: under GitHub Actions on Windows a missing addon FAILS, whatever CI is set to (_winjobGate.ts;
// test.yml and the Unit run build native/winjob first); anywhere else, the laptop included, the whole file skips.
// It starts real processes and ends them, which is exactly what this package must never do on a monitored laptop.
//
// The stand-in "agent" is a node script (root), never an agent CLI. Once told to go it starts four descendants
// that each try a different way out of a process tree:
//   (a) a plain grandchild;
//   (b) a detached grandchild (DETACHED_PROCESS, a new process group);
//   (c) an orphan: started detached by an intermediate that exits at once, still holding the run's output pipes;
//   (d) a daemon, Windows' nearest thing to setsid with stdio 'ignore': started detached with no stdio by an
//       intermediate that exits at once (no parent left, no console, no pipes).
// With the job, terminate() must leave none of them alive, close the run's pipes and bring activeCount() to 0, all
// by one deadline 5 s after the terminate() call; the root exits with RUN_CANCELLED_EXIT_CODE. Every observation is
// timed after it returns, so a death or an empty job first seen after the deadline fails, and a count of -1 (the job
// could not be read) fails as itself. The member test checks the pids the test started, never a count going down:
// each is running before, each is ended by the job's terminate, and a process the test started outside the job is
// not; the count (not pinned, as a runner image can add a helper) reads 0 after. Membership is inferred, as there is
// no product API to ask it (IsProcessInJob, which the addon does not call and the allow-list keeps out): each pid is
// seen alive just before terminate(); the stand-ins sleep 120 s and nothing in the test signals them; the negative
// control below shows (c) and (d) outlive their root and taskkill /T, so the root ending does not end them; and the
// control started outside the job outlives the same terminate(). So TerminateJobObject is the only event that could
// have ended them, and it ends only the job's members.
// The negative control is today's path: with TERMPOLIS_NO_RUN_JOB=1 loadWinJob answers null and the tree is ended by
// taskkill /T (endProcessTree), which walks parent pids down from the live root, so (c) and (d), whose parents are
// gone, survive it.
//
// Every pid comes from the stand-ins themselves (they write a file); nothing is listed or enumerated.
// Pid reuse, the assumption and the guard. The cleanup (afterEach) kills only the pids in `unverified`, and a pid
// leaves that set the moment the test sees it dead (msUntilDead), so the cleanup never kills a pid it has seen end.
// A pid still in the set belongs to a stand-in that is still running: they sleep 120 s, longer than any test here.
// The root's pid cannot be reused while the test runs, because libuv holds its process handle. For the descendants
// the test assumes Windows does not hand a just-freed pid to a new process within the few seconds between a death
// and the check (the pid allocator does not reuse at once, and CI is a throwaway VM with nothing else starting).
// If it ever did, isAlive would see the newcomer and the test would FAIL (a death not seen), never falsely pass.
import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'child_process'
import { createRequire } from 'module'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false } }))

import { loadWinJob, NO_RUN_JOB_ENV, RUN_CANCELLED_EXIT_CODE, type WinJob, type WinJobModule } from '../../src/main/winJob'
import { endProcessTree } from '../../src/main/processTree'
import { winjobNativeTestsRequired } from './_winjobGate'

const ADDON = resolve(__dirname, '..', '..', 'native', 'winjob', 'build', 'Release', 'termpolis_winjob.node')
const nativeRequired = winjobNativeTestsRequired()
const DEAD_WITHIN_MS = 5_000

interface TreePids { root: number; a: number; b: number; cMid: number; c: number; dMid: number; d: number }
const DESCENDANTS = ['a', 'b', 'c', 'd'] as const
const TREE = ['root', ...DESCENDANTS] as const

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, Math.max(0, ms)))

let dir = ''
let rootScript = ''
let seq = 0
const unverified = new Set<number>()
const children: ChildProcess[] = []

beforeAll(() => {
  if (!nativeRequired) return
  dir = mkdtempSync(join(tmpdir(), 'tp-winjob-'))
  rootScript = join(dir, 'root.cjs')
  const midScript = join(dir, 'mid.cjs')
  // A stand-in writes its ready file from its own JavaScript, so by then its start-up (console attach included)
  // is over; then it sleeps.
  const sleep = "require('fs').writeFileSync(process.argv[1], '1'); setTimeout(() => {}, 120000)"
  writeFileSync(midScript, [
    "const { spawn } = require('child_process')",
    "const { renameSync, writeFileSync } = require('fs')",
    "const [kind, out, ready] = process.argv.slice(2)",
    `const child = spawn(process.execPath, ['-e', ${JSON.stringify(sleep)}, ready], { detached: true, windowsHide: true, stdio: kind === 'c' ? 'inherit' : 'ignore' })`,
    "writeFileSync(out + '.tmp', String(child.pid))",
    "renameSync(out + '.tmp', out)",
    'process.exit(0)',
  ].join('\n'))
  writeFileSync(rootScript, [
    "const { spawn } = require('child_process')",
    "const { readFileSync, renameSync, writeFileSync } = require('fs')",
    "const out = process.argv[2]",
    `const sleeper = (name, opts) => spawn(process.execPath, ['-e', ${JSON.stringify(sleep)}, out + '.ready-' + name], { windowsHide: true, stdio: 'inherit', ...opts })`,
    // The intermediates are detached (no console), so none leaves a console host behind when it exits.
    "const viaMid = (kind) => new Promise((done) => {",
    "  const file = out + '.' + kind",
    `  const mid = spawn(process.execPath, [${JSON.stringify(midScript)}, kind, file, out + '.ready-' + kind], { detached: true, windowsHide: true, stdio: 'inherit' })`,
    "  mid.on('exit', () => done({ mid: mid.pid, pid: Number(readFileSync(file, 'utf8')) }))",
    "})",
    // Nothing starts before the test says go, which it says only after assign() returned.
    "process.stdin.once('data', async () => {",
    "  const a = sleeper('a', {})",
    "  const b = sleeper('b', { detached: true })",
    "  const c = await viaMid('c')",
    "  const d = await viaMid('d')",
    "  const pids = { root: process.pid, a: a.pid, b: b.pid, cMid: c.mid, c: c.pid, dMid: d.mid, d: d.pid }",
    "  writeFileSync(out + '.tmp', JSON.stringify(pids))",
    "  renameSync(out + '.tmp', out)",
    "})",
    'setTimeout(() => {}, 120000)',
  ].join('\n'))
})

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** The clock every wait and deadline here reads: monotonic, so a wall-clock step (NTP, a VM resumed) moves no
 *  deadline (P4-4). Date.now is never read for a time span. */
const monotonic = (): number => performance.now()

/** A probe's answer and the time it returned: the clock is read after the probe, never before (left to right). */
function timed<T>(probe: () => T, clock: () => number): [T, number] {
  return [probe(), clock()]
}

/** ms from `since` until `pid` was seen dead, or null when it was not seen dead by `deadline` (a time, not a span).
 *  Each probe is timed after it returns, so a death first seen after the deadline is null. `alive` and `clock` are
 *  for the self-check below. */
async function msUntilDead(pid: number, since: number, deadline = since + DEAD_WITHIN_MS,
  alive: (pid: number) => boolean = isAlive, clock: () => number = monotonic): Promise<number | null> {
  for (;;) {
    const [up, now] = timed(() => alive(pid), clock)
    if (!up) {
      unverified.delete(pid)
      return now > deadline ? null : now - since
    }
    if (now > deadline) return null
    await pause(25)
  }
}

/** ms from `since` until the job's count was first read as 0, or null when it was not 0 by `deadline`; each read
 *  is timed after it returns. A read of -1 (the count could not be read) ends the wait as `unreadable`. */
async function msUntilEmpty(job: Pick<WinJob, 'activeCount'>, since: number, deadline: number,
  clock: () => number = monotonic): Promise<{ ms: number | null; unreadable: boolean }> {
  for (;;) {
    const [n, now] = timed(() => job.activeCount(), clock)
    if (n === -1) return { ms: null, unreadable: true }
    if (n === 0) return { ms: now > deadline ? null : now - since, unreadable: false }
    if (now > deadline) return { ms: null, unreadable: false }
    await pause(25)
  }
}

/** A sleeper the test starts outside any job: the control that a job's terminate ends only its members. */
function startOutside(): number {
  const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { detached: true, windowsHide: true, stdio: 'ignore' })
  if (!c.pid) throw new Error('the control process did not start')
  children.push(c)
  unverified.add(c.pid)
  return c.pid
}

interface Tree {
  child: ChildProcessWithoutNullStreams
  pids: TreePids
  assigned: number | null
  /** When the run's pipes closed (monotonic()). */
  closed: Promise<number>
  /** The root's exit code. */
  exitCode: Promise<number | null>
}

/** Starts the stand-in tree; `job` (when given) takes the root in the same synchronous turn as the spawn. */
async function startTree(job: WinJob | null): Promise<Tree> {
  const pidsFile = join(dir, `pids-${++seq}.json`)
  // Detached: the root has no console at all. A root with a console of its own (pipes and windowsHide give it
  // CREATE_NO_WINDOW) launches its console host during its own start-up, which races the assign below, so whether
  // that host is in the job was luck (green 46332524288 counted it). With no console nothing can start before assign.
  const child = spawn(process.execPath, [rootScript, pidsFile], { detached: true, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  const assigned = job ? job.assign(child.pid!) : null
  children.push(child)
  if (child.pid) unverified.add(child.pid)
  const closed = new Promise<number>((r) => child.on('close', () => r(monotonic())))
  const exitCode = new Promise<number | null>((r) => child.on('exit', (code) => r(code)))
  child.stdout.resume()
  child.stderr.resume()
  let exited = false
  child.on('exit', () => { exited = true })
  child.stdin.write('go\n')
  const until = monotonic() + 30_000
  while (!existsSync(pidsFile)) {
    if (exited) throw new Error('the stand-in exited before it wrote its pids')
    if (monotonic() > until) throw new Error('the stand-in never wrote its pids')
    await new Promise((r) => setTimeout(r, 25))
  }
  const pids = JSON.parse(readFileSync(pidsFile, 'utf8')) as TreePids
  for (const k of DESCENDANTS) unverified.add(pids[k])
  for (const k of DESCENDANTS) {
    while (!existsSync(`${pidsFile}.ready-${k}`)) {
      if (monotonic() > until) throw new Error(`(${k}) never started`)
      await new Promise((r) => setTimeout(r, 25))
    }
  }
  return { child, pids, assigned, closed, exitCode }
}

function need(mod: WinJobModule | null): WinJobModule {
  if (!mod) throw new Error(`the Job Object addon did not load from ${ADDON}`)
  return mod
}

afterEach(() => {
  for (const pid of unverified) {
    try { process.kill(pid) } catch { /* already gone */ }
  }
  unverified.clear()
  for (const c of children.splice(0)) { try { c.kill() } catch { /* gone */ } }
})

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

// The waits above, on a fake clock that each probe moves on, so a probe that returns past the deadline is seen there
// (P3-4). Any OS: nothing here starts a process.
describe('the deadline waits time each probe after it returns (self-check, any OS)', () => {
  const fakeClock = (steps: number[]): { clock: () => number; step: () => void } => {
    let t = 0
    return { clock: () => t, step: () => { t += steps.shift() ?? 100 } }
  }
  const probe = <T>(c: { step: () => void }, answers: T[]): (() => T) => () => {
    c.step()
    return answers.length > 1 ? answers.shift()! : answers[0]
  }

  it('a death first seen after the deadline is null, and one seen by it is its time', async () => {
    const late = fakeClock([100, 150])
    expect(await msUntilDead(1, 0, 200, probe(late, [true, false]), late.clock)).toBeNull()
    const early = fakeClock([100, 50])
    expect(await msUntilDead(1, 0, 200, probe(early, [true, false]), early.clock)).toBe(150)
  })

  it('a count of 0 first read after the deadline is null, one read by it is its time, and -1 ends the wait as unreadable', async () => {
    const late = fakeClock([100, 150])
    expect(await msUntilEmpty({ activeCount: probe(late, [2, 0]) }, 0, 200, late.clock)).toEqual({ ms: null, unreadable: false })
    const early = fakeClock([100, 50])
    expect(await msUntilEmpty({ activeCount: probe(early, [2, 0]) }, 0, 200, early.clock)).toEqual({ ms: 150, unreadable: false })
    const unread = fakeClock([10])
    expect(await msUntilEmpty({ activeCount: probe(unread, [-1]) }, 0, 200, unread.clock)).toEqual({ ms: null, unreadable: true })
  })

  // The wall clock can step (NTP, a VM resumed), so the waits default to the monotonic clock (P4-4): with Date.now
  // frozen, a probe that returns after the deadline by performance.now is still past it.
  it('by default the waits read performance.now, never Date.now', async () => {
    const frozen = vi.spyOn(Date, 'now').mockReturnValue(0)
    try {
      const slow = <T>(answer: T): (() => T) => () => {
        const until = performance.now() + 60
        while (performance.now() < until) { /* a probe that takes 60 ms */ }
        return answer
      }
      const since = performance.now()
      expect(await msUntilDead(1, since, since + 20, slow(false))).toBeNull()
      expect(await msUntilEmpty({ activeCount: slow(0) }, since, since + 20)).toEqual({ ms: null, unreadable: false })
    } finally {
      frozen.mockRestore()
    }
  })
})

describe.skipIf(!nativeRequired)('Job Object addon on real processes (Windows CI)', () => {
  it('the addon is built and loads from the development path', () => {
    expect(existsSync(ADDON), `${ADDON} is missing: the Windows unit job must run node-gyp rebuild -C native/winjob first`).toBe(true)
    expect(loadWinJob({ platform: 'win32', env: {}, isPackaged: false })).not.toBeNull()
  })

  it('terminate ends the root and (a) to (d), closes the run\'s pipes and empties the job, all by one 5 s deadline', async () => {
    const job = need(loadWinJob({ platform: 'win32', env: {}, isPackaged: false })).createJob()
    expect(job).not.toBeNull()
    const { pids, assigned, closed, exitCode } = await startTree(job)
    expect(assigned).toBe(0)
    for (const k of TREE) expect(isAlive(pids[k]), `${k} should be running`).toBe(true)
    expect(job!.activeCount()).toBeGreaterThanOrEqual(TREE.length)

    // One deadline, from the terminate() call, for every observation. They run side by side, so none of them
    // gets a window of its own after another finished.
    const t0 = monotonic()
    const deadline = t0 + DEAD_WITHIN_MS
    expect(job!.terminate()).toBe(true)
    const [dead, closedAt, empty] = await Promise.all([
      Promise.all(TREE.map((k) => msUntilDead(pids[k], t0, deadline))),
      Promise.race([closed, pause(deadline - monotonic()).then(() => null)]),
      msUntilEmpty(job!, t0, deadline),
    ])
    const deadMs = Object.fromEntries(TREE.map((k, i) => [k, dead[i]]))
    const pipesClosedMs = closedAt === null ? null : closedAt - t0
    console.log(`[winjob timing] terminate -> dead ms ${JSON.stringify(deadMs)}; pipes closed ${pipesClosedMs} ms; activeCount 0 at ${empty.ms} ms`)
    for (const k of TREE) expect(deadMs[k], `${k} still alive ${DEAD_WITHIN_MS} ms after terminate`).not.toBeNull()
    expect(pipesClosedMs, `the run's pipes still open ${DEAD_WITHIN_MS} ms after terminate`).not.toBeNull()
    expect(pipesClosedMs!).toBeLessThanOrEqual(DEAD_WITHIN_MS)
    expect(empty.unreadable, 'activeCount answered -1 (the job could not be read)').toBe(false)
    expect(empty.ms, `the job still had members ${DEAD_WITHIN_MS} ms after terminate`).not.toBeNull()
    // Every member ends with the "cancelled by Termpolis" code, so a run's exit reads as a cancel, not a failure.
    expect(await exitCode).toBe(RUN_CANCELLED_EXIT_CODE)
    job!.close()
  }, 60_000)

  it('each pid the test started is in the job: running before, ended by its terminate while a process outside the job is not, and the job reads 0 after', async () => {
    const job = need(loadWinJob({ platform: 'win32', env: {}, isPackaged: false })).createJob()!
    const { pids, assigned } = await startTree(job)
    expect(assigned).toBe(0)
    const outside = startOutside()
    for (const k of TREE) expect(isAlive(pids[k]), `${k} should be running before terminate`).toBe(true)
    expect(isAlive(outside), 'the control outside the job should be running').toBe(true)
    const before = job.activeCount()
    expect(before, 'activeCount answered -1 (the job could not be read)').not.toBe(-1)
    expect(before, 'the root and (a) to (d) are all in the job').toBeGreaterThanOrEqual(TREE.length)

    const t0 = monotonic()
    const deadline = t0 + DEAD_WITHIN_MS
    expect(job.terminate()).toBe(true)
    const [dead, empty] = await Promise.all([
      Promise.all(TREE.map((k) => msUntilDead(pids[k], t0, deadline))),
      msUntilEmpty(job, t0, deadline),
    ])
    TREE.forEach((k, i) => expect(dead[i], `${k} was in the job, so its terminate ends it within ${DEAD_WITHIN_MS} ms`).not.toBeNull())
    // Everything the job held is gone by now, so had the control been in the job it would be gone too.
    expect(isAlive(outside), 'a process outside the job is not ended by its terminate').toBe(true)
    expect(empty.unreadable, 'activeCount answered -1 (the job could not be read)').toBe(false)
    expect(empty.ms, `the job still had members ${DEAD_WITHIN_MS} ms after terminate`).not.toBeNull()
    job.close()
  }, 60_000)

  it('negative control: with TERMPOLIS_NO_RUN_JOB=1 there is no job, and taskkill /T leaves (c) and (d) running', async () => {
    expect(loadWinJob({ platform: 'win32', env: { [NO_RUN_JOB_ENV]: '1' }, isPackaged: false })).toBeNull()
    const { child, pids } = await startTree(null)
    const t0 = monotonic()
    expect(await endProcessTree(child.pid, { platform: 'win32' })).toBe(true)
    expect(await msUntilDead(pids.root, t0, t0 + 15_000), 'the root itself should end').not.toBeNull()
    await pause(2_000)
    // (a) and (b) are reached through the live root; seen dead here, the cleanup leaves their pids alone.
    for (const k of ['a', 'b'] as const) await msUntilDead(pids[k], monotonic(), monotonic() + 1_000)
    const alive = Object.fromEntries(DESCENDANTS.map((k) => [k, isAlive(pids[k])]))
    console.log(`[winjob control] alive ${Math.round(monotonic() - t0)} ms after taskkill /T: ${JSON.stringify(alive)}`)
    expect(alive.c, '(c) the orphan should survive taskkill /T').toBe(true)
    expect(alive.d, '(d) the daemon should survive taskkill /T').toBe(true)
  }, 60_000)

  it('closing the job ends its members (KILL_ON_JOB_CLOSE), and a closed job answers safely', async () => {
    const job = need(loadWinJob({ platform: 'win32', env: {}, isPackaged: false })).createJob()!
    const { child, pids, assigned } = await startTree(job)
    expect(assigned).toBe(0)
    const t0 = monotonic()
    job.close()
    const deadMs: Record<string, number | null> = {}
    for (const k of TREE) deadMs[k] = await msUntilDead(pids[k], t0)
    console.log(`[winjob timing] close -> dead ms ${JSON.stringify(deadMs)}`)
    for (const k of TREE) expect(deadMs[k], `${k} still alive ${DEAD_WITHIN_MS} ms after close`).not.toBeNull()
    expect(job.activeCount()).toBe(-1)
    expect(job.terminate()).toBe(false)
    expect(job.assign(child.pid!)).toBe(6) // ERROR_INVALID_HANDLE, before any process is opened
    expect(() => job.close()).not.toThrow()
  }, 60_000)

  it('the raw addon refuses what is not its own job and what is not a pid, and an empty job counts 0', () => {
    const addon = createRequire(import.meta.url)(ADDON) as Record<string, (...a: unknown[]) => unknown>
    const job = addon.createJob()
    expect(addon.activeCount(job)).toBe(0)
    expect(addon.terminate(job)).toBe(0)
    for (const bad of [{}, null, undefined, 1, 'job']) {
      expect(() => addon.assign(bad, 1)).toThrow(/expected a job/)
      expect(() => addon.terminate(bad)).toThrow(/expected a job/)
      expect(() => addon.activeCount(bad)).toThrow(/expected a job/)
      expect(() => addon.close(bad)).toThrow(/expected a job/)
    }
    // A number that is not a pid answers ERROR_INVALID_PARAMETER (87), checked before any conversion to a DWORD
    // (C leaves that undefined for NaN, an infinity or a value out of range); a value that is not a number throws.
    for (const pid of [NaN, -1, 0, 1.5, 2 ** 32, Infinity, -Infinity]) {
      expect(addon.assign(job, pid), `assign(job, ${pid})`).toBe(87)
    }
    for (const pid of ['7', undefined, null, {}]) {
      expect(() => addon.assign(job, pid)).toThrow(/expected a pid/)
    }
    expect(addon.activeCount(job), 'nothing was assigned').toBe(0)
    addon.close(job)
    expect(addon.activeCount(job)).toBe(-1)
    expect(addon.terminate(job)).toBe(6)
    expect(addon.assign(job, 1234)).toBe(6)
    // The range check comes before the handle check, so 0 and -0, which are not pids, answer 87 on a closed job and
    // not 6. Without the range check both convert to pid 0, pass the round trip (0.0 == -0.0) and reach the handle
    // check (P4-2, C mutant 8).
    for (const pid of [0, -0]) {
      expect(addon.assign(job, pid), `assign(closed job, ${Object.is(pid, -0) ? '-0' : '0'})`).toBe(87)
    }
    addon.close(job)
  })

  // Several bad pids above would answer 87 on an open job even without js_assign's guards, since OpenProcess answers
  // 87 for a pid that does not exist. These are built on a pid that does (P4-2). Which case covers which guard:
  //   - pid + 0.5 covers the round trip alone: without it, pid + 0.5 converts to pid and joins the job.
  //   - 2^32 + pid covers only the round trip and the range check together: either one alone answers 87 for it, and
  //     only with both gone is it an out-of-range conversion, undefined in C (C17 6.3.1.4), which MSVC x64 takes to
  //     its low 32 bits, pid, so on this build it joins.
  //   - 0 and -0 on a closed job (above) cover the range check alone: they pass the round trip, so without the range
  //     check they reach the handle check and answer 6. Its place before the conversion is the source pin in
  //     winjobStatic.
  it('the raw addon answers 87 for a live pid plus a fraction and for 2^32 above it, and the job stays empty until the pid itself is assigned', async () => {
    const addon = createRequire(import.meta.url)(ADDON) as Record<string, (...a: unknown[]) => unknown>
    const job = addon.createJob()
    const pid = startOutside()
    expect(isAlive(pid), 'the sleeper should be running').toBe(true)
    // 2^32 above first, while the job is still empty, and soft, so each guard's case is reported on its own: with
    // both guards gone, 2^32 + pid wraps to pid on MSVC x64 and joins; with only the round trip gone, pid + 0.5 joins.
    expect.soft(addon.assign(job, 2 ** 32 + pid), `assign(job, 2^32 + ${pid})`).toBe(87)
    expect.soft(addon.activeCount(job), '2^32 above a pid joined nothing').toBe(0)
    expect.soft(addon.assign(job, pid + 0.5), `assign(job, ${pid} + 0.5)`).toBe(87)
    expect.soft(addon.activeCount(job), 'a fraction joined nothing').toBe(0)
    // The positive control: the same pid, whole, is assignable, so the 87s above were the guards and not the pid.
    expect(addon.assign(job, pid)).toBe(0)
    expect(addon.activeCount(job)).toBe(1)
    const t0 = performance.now()
    addon.close(job)
    const now = (): number => performance.now()
    expect(await msUntilDead(pid, t0, t0 + DEAD_WITHIN_MS, isAlive, now), 'closing the job ends the sleeper it holds').not.toBeNull()
  }, 60_000)
})
