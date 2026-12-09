// Settings ▸ Processes on real Windows, end to end (1.63.3, 1.64.5).
//
// On David's managed laptop the first WMI answer took 33-42 s, and under load more than 120 s, and the tab hung. Since
// 1.64.5 the scan asks WMI only for Termpolis itself and agent processes (claude, codex, gemini, MCP) and their
// families, and every scan ends within SCAN_CEILING_MS (60 s). GitHub's Windows runners answer WMI in well under a
// second, so a slow answer is made here with the test-only seam `cimDelaySec`, which puts a sleep in front of the WMI
// query inside the same PowerShell the real scan runs:
//
//   * with no delay, the scoped list comes back in seconds (the time is logged);
//   * a WMI query that never answers gives the basic list (agents by name) after the 42 s wait, inside the 60 s
//     ceiling;
//
//   * a real agent-tagged node.exe from the Node.js install whose parent exited is listed once it is 5 minutes old,
//     marked stuck at an hour, and Kill ends it; one from anywhere else (the runner's tool cache, as another app's own
//     node would be) is listed but never marked stuck, and "Kill all stuck" leaves it running.
//     Their age is made by moving the scan's clock forward (the `now` seam), not by waiting an hour.
//
//   * Cancel during a scan whose WMI never answers ends the scan's PowerShell through main's tree cancel, so the scan
//     settles as cancelled within seconds, not when the 42 s WMI wait runs out (PORT163: on main a cancel reaches
//     only a `tree` run, and the scan's default runner asks for one).
//
// Constrained Language Mode, where the scan runs its cmdlets-only pass, is proved in stuckProcessesLockdownProof,
// which locks the runner down and so runs in a vitest process of its own; stray agents with heavy children on all
// three systems in stuckProcessesAgentProof.
//
// They run the real scan (PowerShell and the port table), so they run only on a GitHub Actions Windows runner,
// never on a developer's machine: on a monitored work laptop the scan is the discovery endpoint security logs.

import { describe, it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'
import { INCOMPLETE_WARNING, SCAN_CANCELLED, SCAN_CEILING_MS, classifyStuckProcesses, killStuckProcesses, scanStuckProcesses, stuckScanOf } from '../../src/main/stuckProcesses'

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

describe.runIf(onRunner)('Settings ▸ Processes on a real Windows runner (1.63.3, 1.64.5)', () => {
  it.concurrent('WMI answering at once gives the scoped full list in seconds', async () => {
    const { scan, ms } = await timedScan(0)
    expect(scan.basic).toBeUndefined()
    expect(scan.cutShort).toBeUndefined()
    // R4: the list ended with its own count, so it is whole and can drive a kill.
    expect(scan.incomplete).toBeUndefined()
    expect(scan.warnings).not.toContain(INCOMPLETE_WARNING)
    expect(scan.warnings).not.toContain('Termpolis could not find itself in the process list, so nothing was flagged.')
    // Termpolis itself (here, this worker) and its parents at least.
    expect(scan.totalProcesses).toBeGreaterThanOrEqual(2)
    expect(ms).toBeLessThan(30_000)
  }, 120_000)

  it.concurrent('a WMI query that never answers gives the basic list, nothing marked stuck, inside the 60 s ceiling', async () => {
    const { scan, ms } = await timedScan(86_400)
    expect(scan.processes).toEqual([])
    expect(Array.isArray(scan.basic)).toBe(true)
    expect(scan.totalProcesses).toBeGreaterThanOrEqual(1)
    // Nothing listed carries a command line or a parent to judge it by, and only agents are named (none run here).
    for (const p of scan.basic ?? []) {
      expect(Object.keys(p).sort()).toEqual(expect.arrayContaining(['ageMs', 'created', 'frozen', 'kind', 'name', 'pid']))
      expect(p.kind).toBe('agent')
    }
    // WMI is given 42 s (CIM_WAIT_MS) from when PowerShell is running; PowerShell's own start comes on top.
    expect(ms).toBeGreaterThanOrEqual(40_000)
    expect(ms).toBeLessThan(SCAN_CEILING_MS)
  }, 120_000)

  it.concurrent("Cancel ends the real scan's PowerShell: the scan settles as cancelled within seconds, not after the WMI wait", async () => {
    const ctl = new AbortController()
    const scan = scanStuckProcesses({ cimDelaySec: 86_400, signal: ctl.signal })
    void scan.catch(() => undefined)
    // Long enough for PowerShell to be starting or up and waiting on the held-back WMI (a tree kill ends it either way).
    await new Promise((r) => setTimeout(r, 8_000))
    const aborted = Date.now()
    ctl.abort()
    await expect(scan).rejects.toThrow(SCAN_CANCELLED)
    const ms = Date.now() - aborted
    console.log(`[windows-proof] Cancel 8 s into a scan whose WMI never answers: settled as cancelled ${(ms / 1000).toFixed(1)} s after the abort`)
    // A tree run is answered once its tree is ended: TREE_STOP_MAX_MS (23 s) at the very most. A signal that reached no
    // command would leave the scan to run on to the basic list, 42 s (CIM_WAIT_MS) after PowerShell started, so at
    // least 34 s after this abort.
    expect(ms).toBeLessThan(25_000)
  }, 120_000)

  it.concurrent('a real orphaned agent node.exe from the Node.js install goes stuck and Kill ends it; one from elsewhere never does', async () => {
    // The Node.js install that the Windows runner image carries; setup-node's own node (process.execPath) lives in the
    // runner's tool cache, which is not a general-purpose install, so it stands in for another app's bundled node.
    const installed = String.raw`C:\Program Files\nodejs\node.exe`
    expect(existsSync(installed), `the runner image has no ${installed}`).toBe(true)
    expect(process.execPath.toLowerCase()).not.toBe(installed.toLowerCase())
    // A node that starts a second node from the same node.exe, detached, prints both pids and exits: the second one has
    // lost its parent, the way a node left behind by a closed Git Bash has. The starter's pid is kept so a scan can
    // say whether Windows has handed it to another process.
    // "claude" in its command line makes it an agent's process (1.64.5: only those are scanned for and listed).
    const starter = "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1e9)','termpolis-proof-claude'],{detached:true,stdio:'ignore',windowsHide:true});c.unref();console.log(process.pid+' '+c.pid)"
    const starters = new Map<number, number>()
    const orphanFrom = async (exe: string): Promise<number> => {
      const [from, pid] = (await promisify(execFile)(exe, ['-e', starter], { windowsHide: true })).stdout.trim().split(' ').map(Number)
      starters.set(pid, from)
      return pid
    }
    const alive = (pid: number): boolean => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }
    const pids: number[] = []
    try {
      const pid = await orphanFrom(installed)
      pids.push(pid)
      const vendor = await orphanFrom(process.execPath)
      pids.push(vendor)
      expect(pid).toBeGreaterThan(0)
      expect(vendor).toBeGreaterThan(0)
      const at = (minutes: number) => () => Date.now() + minutes * 60_000
      const rowsAt = async (minutes: number) => {
        // The scan's own two steps, so what led to the rows can be shown next to them.
        const { snap, cls } = await classifyStuckProcesses({ now: at(minutes) })
        const { processes } = stuckScanOf(snap, cls)
        // What each orphan's row depends on, logged before anything is asserted on it.
        const facts = (orphan: number) => {
          const rec = snap.procs.find((p) => p.pid === orphan)
          const holder = rec ? snap.procs.find((p) => p.pid === rec.ppid) : undefined
          const row = cls.rows.find((r) => r.pid === orphan) ?? cls.rows.find((r) => r.tree.includes(orphan))
          return {
            orphan,
            alive: alive(orphan),
            starter: starters.get(orphan) ?? null,
            record: rec ? { ppid: rec.ppid, name: rec.name, created: rec.created } : null,
            parentPidHolder: holder ? { pid: holder.pid, name: holder.name, created: holder.created, createdAfterChildMs: rec ? holder.created - rec.created : null } : null,
            row: row ? { pid: row.pid, category: row.category, owner: row.owner, reasons: row.reasons, stuck: row.stuck, tree: row.tree } : null,
          }
        }
        console.log(`[windows-proof] scan at +${minutes} min: ${JSON.stringify({ incomplete: cls.incomplete ?? false, basic: cls.basic ?? false, warnings: cls.warnings, orphans: [facts(pid), facts(vendor)] })}`)
        return [processes.find((r) => r.pid === pid), processes.find((r) => r.pid === vendor)]
      }
      // Their real age is seconds: too young to call orphaned.
      expect(await rowsAt(0)).toEqual([undefined, undefined])
      const young = await rowsAt(10)
      expect(young[0]).toMatchObject({ category: 'leftover', owner: 'orphaned', reasons: ['orphaned'], stuck: false })
      expect(young[1]).toMatchObject({ category: 'leftover', owner: 'orphaned', reasons: ['orphaned'], stuck: false })
      const [old, oldVendor] = await rowsAt(61)
      expect(old).toMatchObject({ category: 'leftover', owner: 'orphaned', reasons: ['orphaned'], stuck: true })
      expect(oldVendor).toMatchObject({ category: 'leftover', owner: 'orphaned', reasons: ['orphaned'], stuck: false })
      // "Kill all stuck" with both on the list: the installed node ends, the other is skipped and keeps running.
      const result = await killStuckProcesses(
        [
          { pid, created: old?.created },
          { pid: vendor, created: oldVendor?.created },
        ],
        { classify: async () => (await classifyStuckProcesses({ now: at(61) })).cls },
        { stuckOnly: true },
      )
      expect(result).toEqual({ killed: [pid], failed: [], skipped: [{ pid: vendor, reason: 'no longer stuck' }] })
      // TerminateProcess returns before the process is gone; give Windows a moment to let go of it.
      const gone = async (): Promise<boolean> => {
        for (let i = 0; i < 50; i++) {
          if (!alive(pid)) return true
          await new Promise((r) => setTimeout(r, 100))
        }
        return false
      }
      expect(await gone()).toBe(true)
      expect(alive(vendor)).toBe(true)
      console.log(
        `[windows-proof] orphaned node.exe ${pid} (${installed}): not listed at its real age, listed at 10 min (not stuck), stuck at 61 min, ended by Kill; ` +
          `orphaned node.exe ${vendor} (${process.execPath}): listed at 10 and 61 min, never stuck, left running by Kill all stuck`,
      )
    } finally {
      // Whatever failed above, neither node outlives the test.
      for (const p of pids) {
        try {
          if (p > 0) process.kill(p)
        } catch {
          // Already ended by the test.
        }
      }
    }
  }, 120_000)
})

describe.skipIf(onRunner)('Settings ▸ Processes on a real Windows runner (1.63.3, 1.64.5), elsewhere', () => {
  it('does not scan this machine', () => {
    expect(onRunner).toBe(false)
  })
})
