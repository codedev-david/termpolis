// Settings ▸ Processes on real Windows, end to end (1.63.3).
//
// On David's managed laptop the first WMI answer took 33-42 s, and under load more than 120 s, so the scan gave up.
// GitHub's Windows runners answer in well under a second, so the slow answer is made here with the test-only seam
// `cimDelaySec`, which puts a sleep in front of the WMI query inside the same PowerShell the real scan runs:
//
//   * a WMI answer that takes 130 s, longer than the old 120 s limit, must still give the full list;
//   * a WMI query that never answers must give the basic list, well before the 300 s backstop;
//
// Constrained Language Mode, where the scan runs its cmdlets-only pass, is proved in stuckProcessesLockdownProof,
// which locks the runner down and so runs in a vitest process of its own.
//
// Both run the real scan (PowerShell and the port table), so they run only on a GitHub Actions Windows runner,
// never on a developer's machine: on a monitored work laptop the scan is the discovery endpoint security logs.
// The two run side by side, so the file takes about three minutes rather than five.

import { describe, it, expect } from 'vitest'
import { INCOMPLETE_WARNING, scanStuckProcesses } from '../../src/main/stuckProcesses'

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

describe.runIf(onRunner)('Settings ▸ Processes on a real Windows runner (1.63.3)', () => {
  it.concurrent('a WMI answer that takes 130 s, past the old 120 s limit, still gives the full list', async () => {
    const { scan, ms } = await timedScan(130)
    expect(scan.basic).toBeUndefined()
    // R4: the list ended with its own count, so it is whole and can drive a kill.
    expect(scan.incomplete).toBeUndefined()
    expect(scan.warnings).not.toContain(INCOMPLETE_WARNING)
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
