// The real-process proof that a labelling run does not outlive the proc host that started it. The host
// here is src/main/procHost.ts itself, bundled and forked as a plain node child (a utilityProcess needs
// Electron), with the same exit handlers the real host installs and the same messages main sends it.
// The run is a node stand-in for `claude -p` that starts a child of its own and sleeps.
//
// What the fork harness shares with a utilityProcess: the host's signal and exit handlers, which are
// Node's own. What it does not: the fork's IPC channel stands in for parentPort, and a utilityProcess has
// no 'disconnect', so nothing here tests the loss of main (procHost.ts says why nothing handles it).
//
//   * macOS and Linux: the run is a detached process group, so nothing ends it with the host unless
//     someone signals it. A host told to go (SIGTERM or SIGINT) signals it itself; a host killed
//     outright cannot, and main signals the group the host reported.
//   * Windows: the run is in the host's kill-on-close job, and ends with the host however it ends.
//
// The stand-ins sleep longer than any test here may run, so a pid the cleanup kills is always still
// theirs and never a recycled one. Liveness is read from the pids they report themselves: nothing here
// lists processes.
import { fork, spawnSync, type ChildProcess } from 'child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { build } from 'esbuild'
import { describe, it, expect, afterEach, afterAll, beforeAll, vi } from 'vitest'
import {
  _resetProcClientForTests,
  _trackedGroupsForTests,
  execCaptureOffThread,
  setProcSpawner,
  type ProcTransport,
} from '../../src/main/procClient'
import { HOST_GRACE_ENV, PROC_HOST_ASK_ARG, type ProcExecMsg, type ProcResult, type ProcTreeMsg } from '../../src/main/procHost'
import { taskkillPath } from '../../src/main/processTree'

const isWin = process.platform === 'win32'
let dir = ''
let labeller = ''
let runner = ''
let keptHelper = ''
let seq = 0
const unverified = new Set<number>()
const hosts: ChildProcess[] = []

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tp-proc-exit-'))
  const bundle = join(dir, 'procHost.cjs')
  await build({
    entryPoints: [join(__dirname, '../../src/main/procHost.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: bundle,
    logLevel: 'silent',
  })
  runner = join(dir, 'host.cjs')
  writeFileSync(runner, [
    `const host = require(${JSON.stringify(bundle)})`,
    // As the boot block does: the role from argv (the ask host is forked with PROC_HOST_ASK_ARG), then the exit handlers.
    'host.__setProcHostRoleForTests(host.procHostRoleFromArgv(process.argv))',
    'host.installHostExitHandlers(process)',
    'process.on("message", (m) => {',
    '  const send = (x) => process.send(x)',
    // Test probe: the grace this host took from its environment.
    "  if (m === 'grace?') return send({ grace: host.hostGraceMs() })",
    '  void host.handleProcMessage(m, send).then((r) => { if (r) send(r) })',
    '})',
  ].join('\n'))
  // A stand-in for the kept console-list helper in its serve mode (termpolis-console-list.cjs): it says it is ready, then
  // answers stdin until stdin ends. It writes its pid first, to the file named where the node-pty folder goes.
  keptHelper = join(dir, 'kept-helper.cjs')
  writeFileSync(keptHelper, [
    "const { renameSync, writeFileSync } = require('fs')",
    "writeFileSync(process.argv[2] + '.tmp', JSON.stringify({ labeller: process.pid, grandchild: process.pid }))",
    "renameSync(process.argv[2] + '.tmp', process.argv[2])",
    "process.stdout.write(JSON.stringify({ ready: true, self: process.pid }) + '\\n')",
    "process.stdin.on('end', () => process.exit(0))",
    "process.stdin.on('error', () => process.exit(0))",
    "process.stdin.resume()",
    'setTimeout(() => {}, 120000)',
  ].join('\n'))
  labeller = join(dir, 'labeller.cjs')
  const stubborn = [
    "process.on('SIGTERM', () => {})",
    "const { renameSync, writeFileSync } = require('fs')",
    'const [file, lab] = process.argv.slice(1)',
    "writeFileSync(file + '.tmp', JSON.stringify({ labeller: Number(lab), grandchild: process.pid }))",
    "renameSync(file + '.tmp', file)",
    'setTimeout(() => {}, 120000)',
  ].join('\n')
  writeFileSync(labeller, [
    `const STUBBORN = ${JSON.stringify(stubborn)}`,
    "const { spawn } = require('child_process')",
    "const { renameSync, writeFileSync } = require('fs')",
    "const stubborn = process.argv[3] === 'stubborn'",
    "if (!stubborn) {",
    // An ordinary child, the way an agent's tool subprocess is one: in the stand-in's process group on
    // POSIX, and in the stand-in's own kill-on-close job on Windows.
    "  const grandchild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'inherit', windowsHide: true })",
    "  writeFileSync(process.argv[2] + '.tmp', JSON.stringify({ labeller: process.pid, grandchild: grandchild.pid }))",
    "  renameSync(process.argv[2] + '.tmp', process.argv[2])",
    "} else {",
    // A member that ignores SIGTERM and holds none of the run's pipes: the run is answered as soon as
    // the stand-in dies, while this one lives on. It writes the pid file once its handler is in.
    "  spawn(process.execPath, ['-e', STUBBORN, process.argv[2], String(process.pid)], { stdio: 'ignore', windowsHide: true })",
    "}",
    'setTimeout(() => {}, 120000)',
  ].join('\n'))
}, 60_000)

function isAlive(pid: number): boolean {
  if (process.platform === 'linux') {
    // A zombie still answers kill(pid, 0) until it is reaped, but it is already dead.
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
      if (stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) === 'Z') return false
    } catch { /* no such process: kill() below says so */ }
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

async function waitDead(pid: number, withinMs = 10_000): Promise<boolean> {
  const until = Date.now() + withinMs
  while (Date.now() < until) {
    if (!isAlive(pid)) {
      unverified.delete(pid)
      return true
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  return false
}

async function readPids(file: string): Promise<{ labeller: number; grandchild: number }> {
  const until = Date.now() + 30_000
  while (Date.now() < until) {
    try {
      const pids = JSON.parse(readFileSync(file, 'utf8')) as { labeller: number; grandchild: number }
      unverified.add(pids.labeller)
      unverified.add(pids.grandchild)
      return pids
    } catch { /* not written yet */ }
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error('the stand-in never started')
}

/** The environment a host gets for a test grace: ours (NODE_ENV=test from vitest included) plus the variable. */
function hostEnv(graceMs: number): NodeJS.ProcessEnv {
  return { ...process.env, [HOST_GRACE_ENV]: String(graceMs) }
}

/** Fork a host, with its exit grace set when given. Its pid joins the cleanup until it is seen to exit. */
function forkHost(graceMs?: number, args: string[] = []): { host: ChildProcess; exited: Promise<void> } {
  const env = graceMs === undefined ? process.env : hostEnv(graceMs)
  const host = fork(runner, args, { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true, env })
  hosts.push(host)
  const exited = new Promise<void>((resolve) => host.once('exit', () => resolve()))
  return { host, exited }
}

function labelRequest(id: number, pidFile: string, ...extra: string[]): ProcExecMsg {
  return { kind: 'exec', id, bin: process.execPath, args: [labeller, pidFile, ...extra], opts: { tree: true, timeout: 60_000 } }
}

afterEach(() => {
  // A failed test must not leave its stand-ins, or a host, behind.
  for (const host of hosts) if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL')
  hosts.length = 0
  for (const pid of unverified) {
    if (isWin) {
      spawnSync(taskkillPath(), ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5_000 })
    } else {
      try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
    }
  }
  unverified.clear()
  _resetProcClientForTests()
})

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
})

describe('the forked host', () => {
  it('inherits NODE_ENV=test, so it honours the test grace the stubborn-member test gives it', async () => {
    expect(hostEnv(10_000).NODE_ENV).toBe('test')
    const { host, exited } = forkHost(10_000)
    const grace = new Promise<unknown>((resolve) => host.once('message', resolve))
    host.send('grace?')
    expect(await grace).toEqual({ grace: 10_000 })
    host.kill('SIGKILL')
    await exited
  }, 60_000)
})

describe.skipIf(isWin)('a host told to go ends its runs first (macOS and Linux)', () => {
  it.each([
    ['a SIGTERM', (host: ChildProcess) => { host.kill('SIGTERM') }],
    ['a SIGINT', (host: ChildProcess) => { host.kill('SIGINT') }],
  ])('on %s, the run\'s whole group ends with it', async (_how, tell) => {
    const { host, exited } = forkHost()
    const pidFile = join(dir, `pids-${++seq}.json`)
    const reports: Array<ProcTreeMsg | ProcResult> = []
    host.on('message', (m) => { reports.push(m as ProcTreeMsg | ProcResult) })
    host.send(labelRequest(1, pidFile))
    const { labeller: lab, grandchild } = await readPids(pidFile)
    // The host reported the group, which the run leads.
    await vi.waitFor(() => expect(reports).toContainEqual({ kind: 'tree', id: 1, pid: lab }), { timeout: 5_000, interval: 20 })
    tell(host)
    expect(await waitDead(lab)).toBe(true)
    expect(await waitDead(grandchild)).toBe(true)
    await exited
  }, 60_000)

  it('a member that ignores SIGTERM and let go of the run\'s pipes still gets SIGKILL, though the run was answered', async () => {
    // The assertion that the member outlived the answer must land inside the host's grace. 2 s is the
    // app's; 10 s here keeps a stalled runner from closing the grace before it is made. The host honours
    // the variable only under NODE_ENV=test, which vitest sets and the fork inherits ('the forked host').
    const { host, exited } = forkHost(10_000)
    const pidFile = join(dir, `pids-${++seq}.json`)
    const reports: Array<ProcTreeMsg | ProcResult> = []
    host.on('message', (m) => { reports.push(m as ProcTreeMsg | ProcResult) })
    host.send(labelRequest(1, pidFile, 'stubborn'))
    const { labeller: lab, grandchild } = await readPids(pidFile)
    await vi.waitFor(() => expect(reports).toContainEqual({ kind: 'tree', id: 1, pid: lab }), { timeout: 5_000, interval: 20 })
    const told = Date.now()
    host.kill('SIGTERM')
    // The stand-in dies on the SIGTERM, its pipes close, and the host answers the run within the grace.
    await vi.waitFor(() => expect(reports.some((r) => r.kind === 'result' && r.id === 1)).toBe(true), { timeout: 5_000, interval: 20 })
    expect(await waitDead(lab)).toBe(true)
    // Answered, and the member that ignored the SIGTERM is still there...
    expect(isAlive(grandchild)).toBe(true)
    // ...until the host leaves at the end of the grace, which was the 10 s this test gave it (a lower
    // bound only: the grace is a minimum, so this cannot fail on a slow runner).
    await exited
    expect(Date.now() - told).toBeGreaterThanOrEqual(9_000)
    expect(await waitDead(grandchild)).toBe(true)
  }, 60_000)
})

describe('a host that is killed outright takes no run with it', () => {
  it(isWin
    ? 'Windows: the run and its child end with the host, through its kill-on-close job'
    : 'macOS and Linux: main ends the group the host reported', async () => {
    const { host, exited } = forkHost()
    const transport: ProcTransport = {
      pid: host.pid,
      postMessage: (m) => { host.send(m) },
      onMessage: (cb) => { host.on('message', (m) => cb(m as ProcResult | ProcTreeMsg)) },
      onExit: (cb) => { host.once('exit', (code) => cb(code ?? -1)) },
      kill: () => { host.kill() },
    }
    setProcSpawner(() => transport)
    const pidFile = join(dir, `pids-${++seq}.json`)
    const run = execCaptureOffThread(process.execPath, [labeller, pidFile], { tree: true, timeout: 60_000 })
    void run.catch(() => undefined)
    const { labeller: lab, grandchild } = await readPids(pidFile)
    if (isWin) {
      // Nothing to report: the job is what ends the run.
      expect(_trackedGroupsForTests()).toEqual([])
    } else {
      await vi.waitFor(() => expect(_trackedGroupsForTests()).toEqual([lab]), { timeout: 5_000, interval: 20 })
    }
    // No handler of the host's runs: this is a crash.
    host.kill('SIGKILL')
    await exited
    await expect(run).rejects.toThrow(/proc host exited/)
    expect(await waitDead(lab)).toBe(true)
    expect(await waitDead(grandchild)).toBe(true)
  }, 60_000)
})

describe('the ask host leaves no console-list helper behind when it goes (no orphan after quit)', () => {
  // SHELLFLAKE OF-6 P5: the ask host keeps a helper running (consoleListServer.ts). Quit kills the host (shutdownProcHost,
  // then will-quit); a crash kills it too. Either way its helper must go with it: on Windows through the host's
  // kill-on-close job, elsewhere because its stdin closes with the host.
  it.each([
    ['told to go (SIGTERM)', 'SIGTERM' as const],
    ['killed outright (SIGKILL)', 'SIGKILL' as const],
  ])('%s, its kept helper ends with it', async (_how, sig) => {
    const { host, exited } = forkHost(undefined, [PROC_HOST_ASK_ARG])
    const pidFile = join(dir, `pids-${++seq}.json`)
    const reports: ProcResult[] = []
    host.on('message', (m) => { reports.push(m as ProcResult) })
    // A prime, as primeShellAlone sends it: args [script, pid, node-pty folder]; the helper is started with [script, folder].
    host.send({ kind: 'exec', id: 1, bin: process.execPath, args: [keptHelper, '0', pidFile], opts: { consoleList: 'prime', timeout: 5_000 } } satisfies ProcExecMsg)
    const { labeller: helper } = await readPids(pidFile)
    await vi.waitFor(() => expect(reports).toContainEqual({ kind: 'result', id: 1, ok: true, stdout: '', stderr: '' }), { timeout: 5_000, interval: 20 })
    expect(isAlive(helper)).toBe(true)
    host.kill(sig)
    await exited
    expect(await waitDead(helper)).toBe(true)
  }, 60_000)

  it('the ask host refuses background work in a real process too', async () => {
    const { host, exited } = forkHost(undefined, [PROC_HOST_ASK_ARG])
    const answer = new Promise<ProcResult>((resolve) => host.once('message', (m) => resolve(m as ProcResult)))
    host.send({ kind: 'exec', id: 7, bin: process.execPath, args: ['-e', ''], opts: { timeout: 5_000 } } satisfies ProcExecMsg)
    expect(await answer).toMatchObject({ kind: 'result', id: 7, ok: false, error: { message: expect.stringMatching(/a request for the background host reached the ask host/) } })
    host.kill('SIGKILL')
    await exited
  }, 60_000)
})
