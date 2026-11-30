// Settings ▸ Processes in Constrained Language Mode, locked down by Windows itself (1.63.3).
//
// On a WDAC or AppLocker PC every PowerShell starts in Constrained Language Mode, which refuses the runspace, the
// stopwatch and [pscustomobject]; v1.63.2's pass built its rows with [pscustomobject] and listed nothing there. The
// scan must run its cmdlets-only pass instead and list the same processes as FullLanguage.
//
// The mode is the system's own lockdown: the test sets the machine's __PSLockdownPolicy to 4, the way Windows starts
// every PowerShell on a locked-down PC, and takes it away again (reg delete) as soon as the locked PowerShell has
// said its mode, again in `finally`, and once more after the file. The next test then checks that a fresh
// PowerShell is back in FullLanguage. (A diagnostic run found the in-session switch,
// $ExecutionContext.SessionState.LanguageMode, refuses exactly the same calls; this uses the real one.)
//
// While the policy is set, ANY PowerShell that starts is locked down, so this file never shares a vitest process
// with other tests: test.yml runs it alone, in its own step after the rest of the Windows suite, which excludes it.
// lockdownProofGate decides where it may run: only a GitHub-hosted Windows runner whose step opted in. On such a
// runner without the opt-in it fails loudly; anywhere else (a developer's PC above all) it skips.

import { execFile, spawn } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, describe, it, expect } from 'vitest'
import { BASIC_LIST_MARKER, parseWindowsProcesses, windowsScanScript } from '../../src/main/stuckProcesses'
import { LOCKDOWN_OPT_IN, lockdownProofGate } from './lockdownProofGate'

const gate = lockdownProofGate(process.env, process.platform)

const PS = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const POLICY_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'
const MODE = 'TERMPOLIS-MODE '

const reg = (args: string[]) => promisify(execFile)('reg.exe', args, { windowsHide: true })
/** Take the lockdown policy away. Deleting a value that is not there fails, which is fine. */
const unlock = () => reg(['delete', POLICY_KEY, '/v', '__PSLockdownPolicy', '/f']).then(() => undefined, () => undefined)

/** Run `script` the way the scan does, with its language mode printed first, and say how long it took. With `lock`,
 *  Windows' own lockdown policy is on while that PowerShell starts and is taken away once it has said its mode. */
async function scanScript(script: string, lock: boolean): Promise<{ mode: string; stdout: string; ms: number }> {
  if (lock) await reg(['add', POLICY_KEY, '/v', '__PSLockdownPolicy', '/t', 'REG_SZ', '/d', '4', '/f'])
  const started = Date.now()
  try {
    return await new Promise<{ mode: string; stdout: string; ms: number }>((resolve, reject) => {
      const child = spawn(PS, ['-NoProfile', '-NonInteractive', '-Command', `'${MODE}' + $ExecutionContext.SessionState.LanguageMode; ` + script], { windowsHide: true })
      let out = ''
      let unlocking: Promise<void> | undefined
      const timer = setTimeout(() => child.kill(), 300_000)
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (d: string) => {
        out += d
        if (lock && !unlocking && out.includes('\n')) unlocking = unlock()
      })
      child.on('error', reject)
      child.on('close', () => {
        clearTimeout(timer)
        const mode = new RegExp(`${MODE}(\\w+)`).exec(out)?.[1] ?? 'none'
        void Promise.resolve(unlocking).then(() => resolve({ mode, stdout: out.slice(out.indexOf('\n') + 1), ms: Date.now() - started }))
      })
    })
  } finally {
    if (lock) await unlock()
  }
}

describe.runIf(gate === 'run')('Settings ▸ Processes under Windows lockdown on a real runner (1.63.3)', () => {
  afterAll(unlock)

  it('in Constrained Language Mode, locked down by Windows itself, the scan lists the same processes as FullLanguage', async () => {
    // A process whose command line is not ASCII: FullLanguage writes UTF-8 and keeps it exactly; a locked-down
    // console stays on its code page, so there it may come through as U+FFFD or ?, but the process is still listed.
    const tag = 'termpolis-proof-caf\u00e9-\u00fc-\u4e2d'
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)', tag], { windowsHide: true, stdio: 'ignore' })
    try {
      await new Promise((r) => setTimeout(r, 1_000))
      const full = await scanScript(windowsScanScript(0, process.pid), false)
      const fullStart = Date.now() - full.ms
      expect(full.mode).toBe('FullLanguage')
      expect(full.stdout.trimStart().startsWith(BASIC_LIST_MARKER)).toBe(false)
      const fullProcs = parseWindowsProcesses(full.stdout)
      expect(fullProcs.find((p) => p.pid === child.pid)?.cmd).toContain(tag)

      const clm = await scanScript(windowsScanScript(0, process.pid), true)
      expect(clm.mode).toBe('ConstrainedLanguage')
      expect(clm.stdout.trimStart().startsWith(BASIC_LIST_MARKER)).toBe(false)
      const procs = parseWindowsProcesses(clm.stdout)
      console.log(`[windows-proof] Constrained Language Mode (__PSLockdownPolicy 4): full list of ${procs.length} processes in ${(clm.ms / 1000).toFixed(1)} s; FullLanguage ${fullProcs.length} in ${(full.ms / 1000).toFixed(1)} s`)
      expect(procs.length).toBeGreaterThan(10)
      expect(clm.ms).toBeLessThan(300_000)
      // A full list: this very vitest worker is in it with its command line, its parent, its start and its CPU.
      const self = procs.find((p) => p.pid === process.pid)
      const fullSelf = fullProcs.find((p) => p.pid === process.pid)
      expect(self?.cmd).toMatch(/node/i)
      expect(self?.ppid).toBeGreaterThan(0)
      expect(self?.ppid).toBe(fullSelf?.ppid)
      // FullLanguage rounds the start to the millisecond, ConvertTo-Json's date cuts it: at most 1 ms apart.
      expect(self?.created).toBeGreaterThan(0)
      expect(Math.abs((self?.created ?? 0) - (fullSelf?.created ?? 0))).toBeLessThanOrEqual(1)
      expect(self?.cpuSec).toBeGreaterThan(0)
      // The non-ASCII process is listed, under its own pid, with what of its command line the code page kept.
      expect(procs.find((p) => p.pid === child.pid)?.cmd).toContain('termpolis-proof-caf')
      // The same processes. Tolerance: a process may exit between the two scans (at most 5% of the first list), and
      // one may start (only those started after the first scan began). Anything older that the second scan lists
      // was running during the first and must be in it: no tolerance there.
      const fullIds = new Set(fullProcs.map((p) => p.pid))
      const ids = new Set(procs.map((p) => p.pid))
      const gone = [...fullIds].filter((id) => !ids.has(id))
      const missed = procs.filter((p) => !fullIds.has(p.pid) && p.created > 0 && p.created < fullStart - 2_000).map((p) => p.pid)
      console.log(`[windows-proof] Constrained Language Mode vs FullLanguage: ${gone.length} exited between, ${ids.size - (fullIds.size - gone.length)} started between, ${missed.length} older missed`)
      expect(missed).toEqual([])
      expect(gone.length).toBeLessThanOrEqual(Math.ceil(fullIds.size * 0.05))
    } finally {
      child.kill()
      await unlock()
    }
  }, 400_000)

  it('leaves the machine as it found it: the policy is gone and a fresh PowerShell starts in FullLanguage', async () => {
    await expect(reg(['query', POLICY_KEY, '/v', '__PSLockdownPolicy'])).rejects.toThrow()
    const { stdout } = await promisify(execFile)(PS, ['-NoProfile', '-NonInteractive', '-Command', '$ExecutionContext.SessionState.LanguageMode'], { windowsHide: true })
    expect(stdout.trim()).toBe('FullLanguage')
  }, 60_000)
})

describe.runIf(gate === 'refuse')('Settings ▸ Processes under Windows lockdown, on a runner that did not opt in', () => {
  it('is run only by the step that runs it alone', () => {
    throw new Error(
      `stuckProcessesLockdownProof locks down every PowerShell on this machine while it runs, so it must run in a vitest process of its own: ` +
        `exclude it from this run and run it alone with ${LOCKDOWN_OPT_IN}=1, as test.yml does.`,
    )
  })
})

describe.runIf(gate === 'skip')('Settings ▸ Processes under Windows lockdown, elsewhere', () => {
  it('does not lock down this machine', () => {
    expect(gate).toBe('skip')
  })
})
