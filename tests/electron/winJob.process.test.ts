// @vitest-environment node
// The real-process proof for the Job Object addon (PRC2 round 1, job-object-design.md Tests item 1). Windows CI
// only: on Windows CI a missing addon FAILS (test.yml and the Unit run build native/winjob first); anywhere else,
// the laptop included, the whole file skips. It starts real processes and ends them, which is exactly what this
// package must never do on a monitored laptop.
//
// The stand-in "agent" is a node script (root), never an agent CLI. Once told to go it starts four descendants
// that each try a different way out of a process tree:
//   (a) a plain grandchild;
//   (b) a detached grandchild (DETACHED_PROCESS, a new process group);
//   (c) an orphan: started detached by an intermediate that exits at once, still holding the run's output pipes;
//   (d) a daemon, Windows' nearest thing to setsid with stdio 'ignore': started detached with no stdio by an
//       intermediate that exits at once (no parent left, no console, no pipes).
// With the job, terminate() must leave none of them alive within 5 s, and activeCount() must reach 0.
// The root and the intermediates are detached (no console), so the job's member count is exact (TREE_MEMBERS).
// The negative control is today's path: with TERMPOLIS_NO_RUN_JOB=1 loadWinJob answers null and the tree is ended by
// taskkill /T (endProcessTree), which walks parent pids down from the live root, so (c) and (d), whose parents are
// gone, survive it.
//
// Every pid comes from the stand-ins themselves (they write a file); nothing is listed or enumerated. The stand-ins
// sleep 120 s, longer than any test here, so a pid the cleanup kills is still theirs.
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { createRequire } from 'module'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false } }))

import { loadWinJob, NO_RUN_JOB_ENV, type WinJob, type WinJobModule } from '../../src/main/winJob'
import { endProcessTree } from '../../src/main/processTree'

const ADDON = resolve(__dirname, '..', '..', 'native', 'winjob', 'build', 'Release', 'termpolis_winjob.node')
const onWindowsCi = process.platform === 'win32' && process.env.CI === 'true'
const DEAD_WITHIN_MS = 5_000

interface TreePids { root: number; a: number; b: number; cMid: number; c: number; dMid: number; d: number }
const DESCENDANTS = ['a', 'b', 'c', 'd'] as const
/** The job's members once the tree is up: root, (a), the console host Windows gives (a), (b), (c), (d). Only (a) is
 *  a console process: the root and the intermediates are detached, and (b), (c), (d) are detached. (a)'s parent has
 *  no console, so Windows makes (a) one, and (a) is in the job before that host starts, so the host joins it. The
 *  intermediates have exited by then (the root waited for them). The member test below shows the host is (a)'s. */
const TREE_MEMBERS = 6

let dir = ''
let rootScript = ''
let seq = 0
const unverified = new Set<number>()
const children: ChildProcessWithoutNullStreams[] = []

beforeAll(() => {
  if (!onWindowsCi) return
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

/** ms until `pid` was seen dead, or null when it was still alive after `withinMs`. */
async function msUntilDead(pid: number, since: number, withinMs = DEAD_WITHIN_MS): Promise<number | null> {
  const until = since + withinMs
  for (;;) {
    if (!isAlive(pid)) {
      unverified.delete(pid)
      return Date.now() - since
    }
    if (Date.now() > until) return null
    await new Promise((r) => setTimeout(r, 25))
  }
}

/** Starts the stand-in tree; `job` (when given) takes the root in the same synchronous turn as the spawn. */
async function startTree(job: WinJob | null): Promise<{ child: ChildProcessWithoutNullStreams; pids: TreePids; assigned: number | null; closed: Promise<void> }> {
  const pidsFile = join(dir, `pids-${++seq}.json`)
  // Detached: the root has no console at all. A root with a console of its own (pipes and windowsHide give it
  // CREATE_NO_WINDOW) launches its console host during its own start-up, which races the assign below, so whether
  // that host is in the job was luck (green 46332524288 counted it). With no console nothing can start before assign.
  const child = spawn(process.execPath, [rootScript, pidsFile], { detached: true, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  const assigned = job ? job.assign(child.pid!) : null
  children.push(child)
  if (child.pid) unverified.add(child.pid)
  const closed = new Promise<void>((r) => child.on('close', () => r()))
  child.stdout.resume()
  child.stderr.resume()
  let exited = false
  child.on('exit', () => { exited = true })
  child.stdin.write('go\n')
  const until = Date.now() + 30_000
  while (!existsSync(pidsFile)) {
    if (exited) throw new Error('the stand-in exited before it wrote its pids')
    if (Date.now() > until) throw new Error('the stand-in never wrote its pids')
    await new Promise((r) => setTimeout(r, 25))
  }
  const pids = JSON.parse(readFileSync(pidsFile, 'utf8')) as TreePids
  for (const k of DESCENDANTS) unverified.add(pids[k])
  for (const k of DESCENDANTS) {
    while (!existsSync(`${pidsFile}.ready-${k}`)) {
      if (Date.now() > until) throw new Error(`(${k}) never started`)
      await new Promise((r) => setTimeout(r, 25))
    }
  }
  return { child, pids, assigned, closed }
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

describe.skipIf(!onWindowsCi)('Job Object addon on real processes (Windows CI)', () => {
  it('the addon is built and loads from the development path', () => {
    expect(existsSync(ADDON), `${ADDON} is missing: the Windows unit job must run node-gyp rebuild -C native/winjob first`).toBe(true)
    expect(loadWinJob({ platform: 'win32', env: {}, isPackaged: false })).not.toBeNull()
  })

  it('terminate ends (a) to (d) within 5 s, the run\'s pipes close, and activeCount reaches 0', async () => {
    const job = need(loadWinJob({ platform: 'win32', env: {}, isPackaged: false })).createJob()
    expect(job).not.toBeNull()
    const { pids, assigned, closed } = await startTree(job)
    expect(assigned).toBe(0)
    for (const k of ['root', ...DESCENDANTS] as const) expect(isAlive(pids[k]), `${k} should be running`).toBe(true)
    expect(job!.activeCount()).toBe(TREE_MEMBERS)

    const t0 = Date.now()
    expect(job!.terminate()).toBe(true)
    const deadMs: Record<string, number | null> = {}
    for (const k of ['root', ...DESCENDANTS] as const) deadMs[k] = await msUntilDead(pids[k], t0)
    const pipesClosedMs = await Promise.race([closed.then(() => Date.now() - t0), new Promise<null>((r) => setTimeout(() => r(null), DEAD_WITHIN_MS))])
    let emptyMs: number | null = null
    while (Date.now() - t0 <= DEAD_WITHIN_MS) {
      if (job!.activeCount() === 0) { emptyMs = Date.now() - t0; break }
      await new Promise((r) => setTimeout(r, 25))
    }
    console.log(`[winjob timing] terminate -> dead ms ${JSON.stringify(deadMs)}; pipes closed ${pipesClosedMs} ms; activeCount 0 at ${emptyMs} ms`)
    for (const k of ['root', ...DESCENDANTS] as const) expect(deadMs[k], `${k} still alive ${DEAD_WITHIN_MS} ms after terminate`).not.toBeNull()
    expect(pipesClosedMs).not.toBeNull()
    expect(emptyMs).not.toBeNull()
    job!.close()
  }, 60_000)

  it('the members are exactly the tree: ending (a) takes it and its console host out, the rest stay until terminate', async () => {
    const job = need(loadWinJob({ platform: 'win32', env: {}, isPackaged: false })).createJob()!
    const { pids, assigned } = await startTree(job)
    expect(assigned).toBe(0)
    expect(job.activeCount()).toBe(TREE_MEMBERS)
    const waitCount = async (n: number): Promise<number> => {
      const until = Date.now() + DEAD_WITHIN_MS
      while (job.activeCount() !== n && Date.now() <= until) await new Promise((r) => setTimeout(r, 25))
      return job.activeCount()
    }
    process.kill(pids.a)
    expect(await msUntilDead(pids.a, Date.now())).not.toBeNull()
    // (a) and the console host it alone used: root, (b), (c), (d) are left.
    expect(await waitCount(4)).toBe(4)
    process.kill(pids.b)
    expect(await msUntilDead(pids.b, Date.now())).not.toBeNull()
    expect(await waitCount(3)).toBe(3)
    expect(job.terminate()).toBe(true)
    expect(await waitCount(0)).toBe(0)
    for (const k of ['root', 'c', 'd'] as const) expect(await msUntilDead(pids[k], Date.now()), k).not.toBeNull()
    job.close()
  }, 60_000)

  it('negative control: with TERMPOLIS_NO_RUN_JOB=1 there is no job, and taskkill /T leaves (c) and (d) running', async () => {
    expect(loadWinJob({ platform: 'win32', env: { [NO_RUN_JOB_ENV]: '1' }, isPackaged: false })).toBeNull()
    const { child, pids } = await startTree(null)
    const t0 = Date.now()
    expect(await endProcessTree(child.pid, { platform: 'win32' })).toBe(true)
    expect(await msUntilDead(pids.root, t0, 15_000), 'the root itself should end').not.toBeNull()
    await new Promise((r) => setTimeout(r, 2_000))
    // (a) and (b) are reached through the live root; seen dead here, the cleanup leaves their pids alone.
    for (const k of ['a', 'b'] as const) await msUntilDead(pids[k], Date.now(), 1_000)
    const alive = Object.fromEntries(DESCENDANTS.map((k) => [k, isAlive(pids[k])]))
    console.log(`[winjob control] alive ${Date.now() - t0} ms after taskkill /T: ${JSON.stringify(alive)}`)
    expect(alive.c, '(c) the orphan should survive taskkill /T').toBe(true)
    expect(alive.d, '(d) the daemon should survive taskkill /T').toBe(true)
  }, 60_000)

  it('closing the job ends its members (KILL_ON_JOB_CLOSE), and a closed job answers safely', async () => {
    const job = need(loadWinJob({ platform: 'win32', env: {}, isPackaged: false })).createJob()!
    const { child, pids, assigned } = await startTree(job)
    expect(assigned).toBe(0)
    const t0 = Date.now()
    job.close()
    const deadMs: Record<string, number | null> = {}
    for (const k of ['root', ...DESCENDANTS] as const) deadMs[k] = await msUntilDead(pids[k], t0)
    console.log(`[winjob timing] close -> dead ms ${JSON.stringify(deadMs)}`)
    for (const k of ['root', ...DESCENDANTS] as const) expect(deadMs[k], `${k} still alive ${DEAD_WITHIN_MS} ms after close`).not.toBeNull()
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
    for (const pid of [0, -1, 1.5, 2 ** 32, '7', undefined]) {
      expect(() => addon.assign(job, pid)).toThrow(/expected a pid/)
    }
    addon.close(job)
    expect(addon.activeCount(job)).toBe(-1)
    expect(addon.terminate(job)).toBe(6)
    expect(addon.assign(job, 1234)).toBe(6)
    addon.close(job)
  })
})
