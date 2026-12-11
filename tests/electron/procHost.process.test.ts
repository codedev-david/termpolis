// The real-process proof that cancelling a labelling exec ends the whole tree. The stand-in for
// `claude -p` is a node script, never an agent CLI: it starts a child of its own that inherits its
// stdout and stderr, the way an agent's tool subprocess does, prints half an answer and sleeps. The
// exec goes through execCaptureOffThread with no proc host, so it takes the same runExec the host runs.
//
// The stand-ins sleep longer than any test here may run, so a pid the cleanup kills is always
// still theirs and never a recycled one. Liveness is read from the pids they report themselves:
// nothing here lists processes.
import { execFileSync, spawn, spawnSync } from 'child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, it, expect, afterEach, afterAll, beforeAll, vi } from 'vitest'
import { _resetProcClientForTests, execCaptureOffThread } from '../../src/main/procClient'
import { runExec, type ProcOptions, type RunOutcome } from '../../src/main/procHost'
import { endProcessTree, taskkillPath } from '../../src/main/processTree'

let dir = ''
let script = ''
let flooder = ''
let seq = 0
const unverified = new Set<number>()

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'tp-proc-tree-'))
  script = join(dir, 'labeller.cjs')
  writeFileSync(script, [
    "const { spawn } = require('child_process')",
    "const { renameSync, writeFileSync } = require('fs')",
    // On Windows libuv puts a node process's children in a job that dies with it, so a plain child
    // would die with the stand-in and prove nothing. An agent's deeper descendants are in no such job:
    // detached (Windows only) keeps this one out of it, while it stays the stand-in's child for
    // taskkill /T. On POSIX it must stay in the stand-in's group, which is what gets signalled.
    "const grandchild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'inherit', windowsHide: true, detached: process.platform === 'win32' })",
    "process.stdout.write('{\"labels\": [\"half an answer\"\\n')",
    // Only a request answered by its pipes closing carries this: the backstop answers with none.
    "process.stderr.write('labeller up\\n')",
    "writeFileSync(process.argv[2] + '.tmp', JSON.stringify({ labeller: process.pid, grandchild: grandchild.pid }))",
    "renameSync(process.argv[2] + '.tmp', process.argv[2])",
    'setTimeout(() => {}, 120000)',
  ].join('\n'))
  // The same tree, but its grandchild shrugs off SIGTERM, so only the SIGKILL after the grace (on
  // Windows, taskkill /T /F) ends it. It says so in files next to the pid file: `.ready` once its
  // SIGTERM handler is on, `.term` when a SIGTERM reaches it, and `.beat` every 50 ms after that.
  // `.term` and each beat are written to a temp file and renamed over, so the file always holds a
  // whole time (FLAKES R12): written in place, a SIGKILL between writeFileSync's truncating open and
  // its write left `.beat` empty, read as 0.
  writeFileSync(join(dir, 'grandchild.cjs'), [
    "const { renameSync, writeFileSync } = require('fs')",
    'const base = process.argv[2]',
    "const put = (ext) => { writeFileSync(base + ext + '.tmp', String(Date.now())); renameSync(base + ext + '.tmp', base + ext) }",
    "process.on('SIGTERM', () => {",
    "  put('.term')",
    "  setInterval(() => put('.beat'), 50)",
    '})',
    "writeFileSync(base + '.ready', '')",
    'setTimeout(() => {}, 120000)',
  ].join('\n'))
  // The stand-in prints far past maxBuffer, but only once the grandchild is ready: a cut that came
  // first would end it by SIGTERM and prove nothing about the SIGKILL.
  flooder = join(dir, 'flooder.cjs')
  writeFileSync(flooder, [
    "const { spawn } = require('child_process')",
    "const { existsSync, renameSync, writeFileSync } = require('fs')",
    "const { join } = require('path')",
    'const base = process.argv[2]',
    "const grandchild = spawn(process.execPath, [join(__dirname, 'grandchild.cjs'), base], { stdio: 'inherit', windowsHide: true, detached: process.platform === 'win32' })",
    "writeFileSync(base + '.tmp', JSON.stringify({ labeller: process.pid, grandchild: grandchild.pid }))",
    "renameSync(base + '.tmp', base)",
    "const ready = setInterval(() => { if (!existsSync(base + '.ready')) return; clearInterval(ready); process.stdout.write('x'.repeat(5000)) }, 20)",
    'setTimeout(() => {}, 120000)',
  ].join('\n'))
})

function isAlive(pid: number): boolean {
  // A zombie still answers kill(pid, 0) until it is reaped (macOS answers 0 for one on purpose, per POSIX), but it is
  // already dead: read its state first on every POSIX system (OF-43).
  if (process.platform === 'linux') {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
      if (stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) === 'Z') return false
    } catch { /* no such process: kill() below says so */ }
  } else if (process.platform !== 'win32') {
    try {
      if (execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8', timeout: 10_000 }).trim().startsWith('Z')) return false
    } catch { /* ps exits 1 for no such process: kill() below says so */ }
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

async function readPids(file: string, run: Promise<unknown>): Promise<{ labeller: number; grandchild: number }> {
  let ended = false
  void run.then(() => { ended = true })
  const until = Date.now() + 30_000
  while (Date.now() < until && !ended) {
    try {
      const pids = JSON.parse(readFileSync(file, 'utf8')) as { labeller: number; grandchild: number }
      unverified.add(pids.labeller)
      unverified.add(pids.grandchild)
      return pids
    } catch { /* not written yet */ }
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(ended ? 'the exec ended before the stand-in started' : 'the stand-in never started')
}

afterEach(() => {
  // A failed test must not leave its stand-ins behind.
  for (const pid of unverified) {
    if (process.platform === 'win32') {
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

describe('a labelling exec with tree, on real processes', () => {
  it('a cancel ends the stand-in and its grandchild, and the exec settles as cancelled with no output', async () => {
    const pidFile = join(dir, `pids-${++seq}.json`)
    const ac = new AbortController()
    const run = execCaptureOffThread(process.execPath, [script, pidFile], { tree: true, timeout: 60_000 }, ac.signal)
    const { labeller, grandchild } = await readPids(pidFile, run)
    expect(isAlive(labeller)).toBe(true)
    expect(isAlive(grandchild)).toBe(true)
    ac.abort()
    const r = await run
    // Half an answer was printed, and none of it comes back: nothing from a cancelled run is labelled.
    expect(r.stdout).toBe('')
    expect(r.error).toMatchObject({ message: 'cancelled', code: 'ABORT_ERR' })
    // Settled by the tree's pipes closing, which means the whole tree let go of them, not by the
    // backstop (which answers with no stderr) or the 60 s timeout (which reads as a timeout).
    expect(r.stderr).toContain('labeller up')
    expect(await waitDead(labeller)).toBe(true)
    expect(await waitDead(grandchild)).toBe(true)
  }, 60_000)

  it('the timeout ends the whole tree too, not only the direct child', async () => {
    const pidFile = join(dir, `pids-${++seq}.json`)
    // Long enough for a cold node start and the pid file on a slow runner, before the timeout fires.
    const run = execCaptureOffThread(process.execPath, [script, pidFile], { tree: true, timeout: 10_000 })
    const { labeller, grandchild } = await readPids(pidFile, run)
    const r = await run
    expect(r.error).toMatchObject({ message: 'timed out after 10000ms', killed: true, signal: 'SIGTERM' })
    // A timeout keeps what was printed, and the pipes closing (not the backstop) answered it.
    expect(r.stdout).toContain('half an answer')
    expect(r.stderr).toContain('labeller up')
    expect(await waitDead(labeller)).toBe(true)
    expect(await waitDead(grandchild)).toBe(true)
  }, 60_000)

  it('output past maxBuffer ends the whole tree, a grandchild that ignores SIGTERM included', async () => {
    // execFile ends only the direct child here, and the answer drops the group from every list that
    // could still end it, so a grandchild holding the pipes lived on with nothing left to end it.
    const pidFile = join(dir, `pids-${++seq}.json`)
    // OF-43: one macOS run in 13 once found the grandchild alive 10 s after the cut, and 368 instrumented
    // cuts never did it again. So this test keeps its instrumentation for good. It only records: every
    // signal this worker sends (the in-process runExec's endProcessTree among them) goes through a
    // pass-through spy into `signals`, with its time from the start and kill()'s answer. A failure's
    // message carries that log, the stand-ins' own .term and .beat times, a probe of each pid and the
    // group, and on macOS and Linux ps's view of both pids, then the same after a SIGKILL to the group by
    // hand. A recurrence (the release-gate soak's included) thereby names the step that failed: no
    // SIGKILL sent, one sent and refused, or one delivered while the grandchild stayed (ps stat Z: a
    // zombie the probe reads as alive; U or D: held in the kernel).
    const t0 = Date.now()
    const signals: string[] = []
    const realKill = process.kill.bind(process)
    const spy = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
      if (signal === 0) return realKill(pid, 0)
      try {
        const sent = realKill(pid, signal as NodeJS.Signals | number)
        signals.push(`${Date.now() - t0} kill(${pid},${String(signal)})=ok`)
        return sent
      } catch (e) {
        signals.push(`${Date.now() - t0} kill(${pid},${String(signal)})=${(e as NodeJS.ErrnoException).code}`)
        throw e
      }
    }) as typeof process.kill)
    let pids = { labeller: 0, grandchild: 0 }
    let answeredAt = -1
    const at = (ext: string): number => { try { return Number(readFileSync(pidFile + ext, 'utf8')) } catch { return 0 } }
    const dump = (when: string): string => {
      const probe = (p: number): string => {
        if (p === 0) return 'none'
        try { realKill(p, 0); return 'ok' } catch (e) { return String((e as NodeJS.ErrnoException).code) }
      }
      let ps = 'n/a on Windows'
      if (process.platform !== 'win32' && pids.labeller > 0) {
        try {
          ps = execFileSync('ps', ['-o', 'pid=,ppid=,pgid=,stat=,etime=', '-p', `${pids.labeller},${pids.grandchild}`], { encoding: 'utf8', timeout: 10_000 }).trim().replace(/\s+/g, ' ')
        } catch (e) { ps = `ps: ${(e as Error).message.split('\n')[0]}` }
      }
      const since = (t: number): number | 'none' => (t > 0 ? t - t0 : 'none')
      return `OF-43 ${when}: ${JSON.stringify({
        pids, answeredAt, now: Date.now() - t0, term: since(at('.term')), lastBeat: since(at('.beat')), signals,
        labeller: probe(pids.labeller), grandchild: probe(pids.grandchild), group: process.platform === 'win32' ? 'n/a' : probe(-pids.labeller), ps,
      })}`
    }
    let labellerDead = false
    let grandchildDead = false
    let failure = ''
    try {
      // Half the test's own limit: a stand-in that never floods fails through the run's own timeout,
      // which ends the tree and reads as a timeout below, not through vitest's.
      const r = await execCaptureOffThread(process.execPath, [flooder, pidFile], { tree: true, timeout: 30_000, maxBuffer: 1000 })
      answeredAt = Date.now() - t0
      pids = JSON.parse(readFileSync(pidFile, 'utf8')) as { labeller: number; grandchild: number }
      unverified.add(pids.labeller)
      unverified.add(pids.grandchild)
      expect(r.stdout).toBe('x'.repeat(1000))
      expect(r.error).toMatchObject({ message: 'stdout maxBuffer length exceeded', code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })
      labellerDead = await waitDead(pids.labeller)
      grandchildDead = await waitDead(pids.grandchild)
      if (!labellerDead || !grandchildDead) {
        failure = dump('at the deadline')
        if (process.platform !== 'win32') {
          // A group SIGKILL from here that ends it says the first one never reached it; one that does not
          // says it is past signals (see ps). The test fails either way.
          try {
            realKill(-pids.labeller, 'SIGKILL')
            signals.push(`${Date.now() - t0} by hand kill(-${pids.labeller},SIGKILL)=ok`)
          } catch (e) { signals.push(`${Date.now() - t0} by hand kill(-${pids.labeller},SIGKILL)=${(e as NodeJS.ErrnoException).code}`) }
          const after = await waitDead(pids.grandchild, 3_000)
          failure += `\n${dump(`after the SIGKILL by hand, grandchild dead=${after}`)}`
        }
      }
    } finally {
      spy.mockRestore()
    }
    expect(labellerDead, failure).toBe(true)
    expect(grandchildDead, failure).toBe(true)
    if (process.platform !== 'win32') {
      // The group's SIGTERM reached the grandchild, which lived on past it (a beat after it) and still
      // died: nothing but the SIGKILL after the grace could have ended it. Windows sends no SIGTERM.
      const termAt = at('.term')
      const beatAt = at('.beat')
      const beatsAfterTerm = termAt > 0 && beatAt > termAt
      expect(beatsAfterTerm, beatsAfterTerm ? '' : dump('the grandchild never beat after a SIGTERM')).toBe(true)
    }
  }, 60_000)
})

// A tree run spawns its child itself (execFile drops `detached`) and collects its output the way execFile
// does. Each command here runs both ways, through runExec without tree (execFile) and with it (spawnTree),
// on real processes, and must come back the same: output, and every field of the error callers read.
describe('a tree run answers as execFile does, on real processes', () => {
  const node = process.execPath
  function shape(r: RunOutcome): unknown {
    const e = r.error as (NodeJS.ErrnoException & { killed?: boolean; signal?: unknown; cmd?: string; spawnargs?: string[] }) | undefined
    return {
      stdout: r.stdout,
      stderr: r.stderr,
      error: e && {
        ctor: e.constructor.name, name: e.name, message: e.message, code: e.code, killed: e.killed, signal: e.signal,
        cmd: e.cmd, errno: e.errno, syscall: e.syscall, path: e.path, spawnargs: e.spawnargs,
      },
    }
  }
  async function both(bin: string, args: string[], opts: ProcOptions = {}): Promise<unknown> {
    const viaExecFile = shape(await runExec(bin, args, { timeout: 30_000, ...opts }))
    const viaTree = shape(await runExec(bin, args, { timeout: 30_000, ...opts, tree: true }))
    expect(viaTree).toEqual(viaExecFile)
    return viaTree
  }

  it('a clean exit: both pipes, utf8 decoded across a character split between two writes', async () => {
    // 'é' is 0xC3 0xA9: written apart, read as one character only by a decoder that waits for the rest.
    const r = await both(node, ['-e', "process.stdout.write(Buffer.from([0x61, 0xc3])); setTimeout(() => { process.stdout.write(Buffer.from([0xa9, 0x62])); process.stderr.write('note ü') }, 100)"])
    expect(r).toEqual({ stdout: 'aéb', stderr: 'note ü', error: undefined })
  }, 60_000)

  it('a failed exit: Command failed with the command line and stderr, the status, killed and signal', async () => {
    const r = await both(node, ['-e', "process.stderr.write('it broke'); process.exitCode = 3", 'extra arg'])
    expect(r).toMatchObject({ stdout: '', stderr: 'it broke', error: { ctor: 'Error', message: `Command failed: ${node} -e process.stderr.write('it broke'); process.exitCode = 3 extra arg\nit broke`, code: 3, killed: false, signal: null } })
  }, 60_000)

  it('a missing binary: the spawn error, ENOENT and all', async () => {
    const missing = join(dir, 'no-such-binary')
    const r = await both(missing, ['a', 'b'])
    expect(r).toMatchObject({ stdout: '', stderr: '', error: { code: 'ENOENT', syscall: `spawn ${missing}`, path: missing, spawnargs: ['a', 'b'], cmd: `${missing} a b` } })
  }, 60_000)

  it('output past maxBuffer: cut at the limit, the RangeError, the child ended', async () => {
    const r = await both(node, ['-e', "process.stdout.write('0123456789'); setTimeout(() => {}, 20000)"], { maxBuffer: 4 })
    expect(r).toMatchObject({ stdout: '0123', error: { ctor: 'RangeError', message: 'stdout maxBuffer length exceeded', code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' } })
  }, 60_000)

  it('stdin input, cwd and added variables reach the child', async () => {
    const r = await both(node, ['-e', "let s = ''; process.stdin.on('data', (d) => { s += d }); process.stdin.on('end', () => process.stdout.write([s, require('fs').existsSync('labeller.cjs'), process.env.TP_PARITY].join('|')))"], { input: 'from stdin', cwd: dir, addEnv: { TP_PARITY: 'added' } })
    // The stand-in script sits in `dir`, so a relative path finds it only from there (a macOS tmpdir is a
    // symlink, so the child's own cwd would not read back as `dir`).
    expect(r).toEqual({ stdout: 'from stdin|true|added', stderr: '', error: undefined })
  }, 60_000)
})

// macOS and Linux: a child that is NOT its own group's leader, as every tree run was while execFile
// dropped `detached`. kill(-pid) answers ESRCH for it, which alone reads as "already gone". With the
// caller's own handle (`leader`) that ESRCH is suspect: the signal goes to the child through the handle,
// and a child that ignores SIGTERM still gets SIGKILL after the grace.
describe.skipIf(process.platform === 'win32')('a group that was never made, on real processes (macOS and Linux)', () => {
  async function stubborn(): Promise<ReturnType<typeof spawn>> {
    const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); process.stdout.write('up'); setTimeout(() => {}, 120000)"], { stdio: ['ignore', 'pipe', 'ignore'] })
    unverified.add(child.pid!)
    await new Promise<void>((resolve) => child.stdout!.once('data', () => resolve()))
    return child
  }

  it('without the handle, ESRCH reads as gone and the child is left running (the batch 2 failure)', async () => {
    const child = await stubborn()
    expect(await endProcessTree(child.pid, { graceMs: 200 })).toBe(true)
    await new Promise((r) => setTimeout(r, 1_000))
    expect(isAlive(child.pid!)).toBe(true)
  }, 30_000)

  it('with the handle, the child gets SIGTERM, then SIGKILL after the grace since it ignores SIGTERM', async () => {
    const child = await stubborn()
    const signals: string[] = []
    const exit = new Promise<NodeJS.Signals | null>((resolve) => child.once('exit', (_c, sig) => resolve(sig)))
    const lines: string[] = []
    expect(await endProcessTree(child.pid, { graceMs: 200, leader: (sig) => { signals.push(sig); return child.kill(sig) } }, { log: (l) => lines.push(l) })).toBe(true)
    expect(await exit).toBe('SIGKILL')
    expect(signals).toEqual(['SIGTERM', 'SIGKILL'])
    expect(lines).toEqual([`[processTree] process group ${child.pid} not found while its leader runs (ESRCH); signalling the leader`])
    expect(await waitDead(child.pid!)).toBe(true)
  }, 30_000)
})

// OF-43 hypothesis (b). macOS kill() answers 0 for a zombie (xnu kern_sig.c: proc_find misses it, pzfind finds it,
// and "POSIX 1003.1-2001 requires returning success when killing a zombie"), so kill(pid, 0) alone reads a process
// that has already died, and is only waiting to be reaped, as alive. The probe the tests above wait on must read it
// as dead on every POSIX system, or a grandchild that died on time can fail them.
describe.skipIf(process.platform === 'win32')('the liveness probe the tests above wait on', () => {
  it('reads a zombie as dead', async () => {
    // `sleep 1 &` is a child of the shell; `exec sleep` puts a process that never waits in the shell's place before
    // that child ends (a shell reaps a child that ends first), so the child stays a zombie while the sleep runs.
    const parent = spawn('/bin/sh', ['-c', 'sleep 1 & echo $!; exec sleep 60'], { stdio: ['ignore', 'pipe', 'ignore'] })
    unverified.add(parent.pid!)
    const zombie = await new Promise<number>((resolve) => parent.stdout!.once('data', (d: Buffer) => resolve(Number(String(d).trim()))))
    expect(zombie).toBeGreaterThan(0)
    // Wait until ps itself says Z, so the probe is asked about a zombie and nothing else.
    let stat = ''
    const until = Date.now() + 10_000
    while (Date.now() < until) {
      try { stat = execFileSync('ps', ['-o', 'stat=', '-p', String(zombie)], { encoding: 'utf8', timeout: 10_000 }).trim() } catch { stat = 'gone' }
      if (stat.startsWith('Z') || stat === 'gone') break
      await new Promise((r) => setTimeout(r, 50))
    }
    expect(stat).toMatch(/^Z/)
    expect(isAlive(zombie)).toBe(false)
    expect(await waitDead(zombie, 1_000)).toBe(true)
    // The parent is not a zombie: the probe still reads a live process as alive.
    expect(isAlive(parent.pid!)).toBe(true)
  }, 30_000)
})
