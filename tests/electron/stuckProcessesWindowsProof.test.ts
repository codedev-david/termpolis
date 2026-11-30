// Settings ▸ Processes on real Windows, end to end (1.63.3).
//
// On David's managed laptop the first WMI answer took 33-42 s, and under load more than 120 s, so the scan gave up.
// GitHub's Windows runners answer in well under a second, so the slow answer is made here with the test-only seam
// `cimDelaySec`, which puts a sleep in front of the WMI query inside the same PowerShell the real scan runs:
//
//   * a WMI answer that takes 130 s, longer than the old 120 s limit, must still give the full list;
//   * a WMI query that never answers must give the basic list, well before the 300 s backstop;
//   * in Constrained Language Mode (a WDAC or AppLocker PC), where the runspace, the stopwatch and [pscustomobject]
//     are refused, the script must run its cmdlets-only pass and list the same processes as FullLanguage. v1.63.2
//     listed nothing there. The mode is the system's own lockdown: the runner is an admin, so the test sets the
//     machine's __PSLockdownPolicy to 4, the way Windows starts every PowerShell on a locked-down PC, and takes it
//     away again as soon as the locked PowerShell has said its mode. (A diagnostic run found the in-session switch,
//     $ExecutionContext.SessionState.LanguageMode, refuses exactly the same calls; this uses the real one.)
//
// Both run the real scan (PowerShell and the port table), so they run only on a GitHub Actions Windows runner,
// never on a developer's machine: on a monitored work laptop the scan is the discovery endpoint security logs.
// The two slow ones run side by side, so the file takes about three and a half minutes rather than five. The lockdown
// proof runs first and alone: while the machine policy is set, any PowerShell that starts is locked down too.

import { execFile, spawn } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, it, expect } from 'vitest'
import { BASIC_LIST_MARKER, parseWindowsProcesses, scanStuckProcesses, windowsScanScript } from '../../src/main/stuckProcesses'

const onRunner = process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true'

/** Run the real scan with WMI held back by `delaySec`, and say how long it took. */
async function timedScan(delaySec: number) {
  const started = Date.now()
  const scan = await scanStuckProcesses({ cimDelaySec: delaySec })
  const ms = Date.now() - started
  // The timing the hotfix report quotes; it is also in the run's test-output.json as the test's duration.
  console.log(`[windows-proof] WMI delayed ${delaySec} s: ${scan.basic ? 'basic' : 'full'} list of ${scan.totalProcesses} processes in ${(ms / 1000).toFixed(1)} s`)
  return { scan, ms }
}

const PS = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const POLICY_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'
const MODE = 'TERMPOLIS-MODE '

/** Run `script` the way the scan does, with its language mode printed first, and say how long it took. With `lock`,
 *  Windows' own lockdown policy is on while that PowerShell starts and is taken away once it has said its mode. */
async function scanScript(script: string, lock: boolean): Promise<{ mode: string; stdout: string; ms: number }> {
  const reg = (args: string[]) => promisify(execFile)('reg.exe', args, { windowsHide: true })
  const unlock = () => reg(['delete', POLICY_KEY, '/v', '__PSLockdownPolicy', '/f']).then(() => undefined, () => undefined)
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

describe.runIf(onRunner)('Settings ▸ Processes on a real Windows runner (1.63.3)', () => {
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
    }
  }, 400_000)

  it.concurrent('a WMI answer that takes 130 s, past the old 120 s limit, still gives the full list', async () => {
    const { scan, ms } = await timedScan(130)
    expect(scan.basic).toBeUndefined()
    expect(scan.warnings).not.toContain('Termpolis could not find itself in the process list, so nothing was flagged.')
    expect(scan.totalProcesses).toBeGreaterThan(10)
    expect(ms).toBeGreaterThanOrEqual(130_000)
    expect(ms).toBeLessThan(300_000)
  }, 400_000)

  it.concurrent('a WMI query that never answers gives the basic list, nothing marked stuck, before the backstop', async () => {
    const { scan, ms } = await timedScan(86_400)
    expect(scan.processes).toEqual([])
    expect(Array.isArray(scan.basic)).toBe(true)
    expect(scan.totalProcesses).toBeGreaterThan(10)
    // The runner's own node.exe (vitest) is in the session; it is not frozen, so it is not listed, and nothing
    // listed carries a command line or a parent to judge it by.
    for (const p of scan.basic ?? []) expect(Object.keys(p).sort()).toEqual(expect.arrayContaining(['ageMs', 'created', 'frozen', 'kind', 'name', 'pid']))
    // WMI is given 180 s from when PowerShell is running; PowerShell's own start comes on top.
    expect(ms).toBeGreaterThanOrEqual(180_000)
    expect(ms).toBeLessThan(300_000)
  }, 400_000)
})

describe.skipIf(onRunner)('Settings ▸ Processes on a real Windows runner (1.63.3), elsewhere', () => {
  it('does not scan this machine', () => {
    expect(onRunner).toBe(false)
  })
})
