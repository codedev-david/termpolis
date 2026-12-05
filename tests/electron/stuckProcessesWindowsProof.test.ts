// Settings ▸ Processes on real Windows, end to end (1.63.3).
//
// On David's managed laptop the first WMI answer took 33-42 s, and under load more than 120 s, so the scan gave up.
// GitHub's Windows runners answer in well under a second, so the slow answer is made here with the test-only seam
// `cimDelaySec`, which puts a sleep in front of the WMI query inside the same PowerShell the real scan runs:
//
//   * a WMI answer that takes 130 s, longer than the old 120 s limit, must still give the full list;
//   * a WMI query that never answers must give the basic list, well before the 300 s backstop;
//
//   * a real node.exe from the Node.js install whose parent exited is listed once it is 5 minutes old, marked stuck at
//     an hour, and Kill ends it; a real node.exe from anywhere else (the runner's tool cache, as another app's own
//     node would be) is listed but never marked stuck, and "Kill all stuck" leaves it running.
//     Their age is made by moving the scan's clock forward (the `now` seam), not by waiting an hour.
//
// Constrained Language Mode, where the scan runs its cmdlets-only pass, is proved in stuckProcessesLockdownProof,
// which locks the runner down and so runs in a vitest process of its own.
//
// Both run the real scan (PowerShell and the port table), so they run only on a GitHub Actions Windows runner,
// never on a developer's machine: on a monitored work laptop the scan is the discovery endpoint security logs.
// The two run side by side, so the file takes about three minutes rather than five.

import { describe, it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'
import { INCOMPLETE_WARNING, classifyProcesses, classifyStuckProcesses, killStuckProcesses, scanStuckProcesses } from '../../src/main/stuckProcesses'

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

// ---- PSORPHAN DIAGNOSTIC (diag/psorphan only; never merged) ----
type Snap = Awaited<ReturnType<typeof classifyStuckProcesses>>['snap']
type Cls = Awaited<ReturnType<typeof classifyStuckProcesses>>['cls']
interface DiagIds {
  s1: number
  o1: number
  s2: number
  o2: number
}
const diagAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
/** One reading of the real scan: the same snapshot the assertions use, written out before any assertion. */
function diagReading(label: string, ids: DiagIds, snap: Snap, cls: Cls, aliveBefore: boolean, aliveAfter: boolean) {
  const byPid = new Map(snap.procs.map((p) => [p.pid, p]))
  const o1 = byPid.get(ids.o1)
  const holder = o1 ? byPid.get(o1.ppid) : undefined
  const row = cls.rows.find((r) => r.pid === ids.o1)
  const containing = cls.rows.find((r) => r.pid !== ids.o1 && r.tree.includes(ids.o1))
  const o2 = byPid.get(ids.o2)
  const o2Row = cls.rows.find((r) => r.pid === ids.o2)
  // WMI CreationDate precision: how many start times are whole seconds, and how parent/child start times compare.
  let whole = 0
  let dated = 0
  const pairs: { child: (typeof snap.procs)[number]; holder: (typeof snap.procs)[number]; d: number }[] = []
  const parentYounger: Record<string, number> = { '0-1': 0, '1-16': 0, '16-100': 0, '100-2000': 0, '>2000': 0 }
  for (const p of snap.procs) {
    if (p.created > 0) {
      dated++
      if (p.created % 1000 === 0) whole++
    }
    const par = byPid.get(p.ppid)
    if (!par || par.pid === p.pid || !(p.created > 0) || !(par.created > p.created)) continue
    const d = par.created - p.created
    parentYounger[d <= 1 ? '0-1' : d <= 16 ? '1-16' : d <= 100 ? '16-100' : d <= 2000 ? '100-2000' : '>2000']++
    pairs.push({ child: p, holder: par, d })
  }
  // D3: every pair whose recorded parent started after the child. "Zero tolerance" re-classifies this same snapshot
  // with only this child's parent link cut (ppid -1, which no process holds), the way liveParent would cut it with no
  // tolerance, and reads whether the child then lands on an orphaned row; withTol is its row as the app has it now.
  const ownerOf = (c: Cls, pid: number) => {
    const r = c.rows.find((x) => x.pid === pid) ?? c.rows.find((x) => x.tree.includes(pid))
    return r ? { root: r.pid, rootName: r.name, owner: r.owner, category: r.category, stuck: r.stuck } : null
  }
  const pairOut = pairs.map(({ child, holder: h, d }) => {
    const cut = { ...snap, procs: snap.procs.map((q) => (q.pid === child.pid ? { ...q, ppid: -1 } : q)) }
    const zero = classifyProcesses(cut, { selfPid: cls.selfPid })
    const zeroRow = ownerOf(zero, child.pid)
    return {
      child: { pid: child.pid, name: child.name, created: child.created, exe: child.exe ?? null, scope: child.scope },
      holder: { pid: h.pid, name: h.name, created: h.created, exe: h.exe ?? null, scope: h.scope },
      deltaMs: d,
      sameExe: (child.exe ?? '').toLowerCase() === (h.exe ?? '').toLowerCase() && !!child.exe,
      withTol: ownerOf(cls, child.pid),
      zeroTol: zeroRow,
      orphanAtZeroTol: zeroRow !== null && zeroRow.owner === 'orphaned' && zeroRow.root === child.pid,
    }
  })
  const rec = (p: typeof o1) => (p ? { pid: p.pid, ppid: p.ppid, name: p.name, created: p.created, scope: p.scope, exe: p.exe ?? null } : null)
  const out = {
    label,
    ...ids,
    aliveBefore,
    aliveAfter,
    incomplete: snap.incomplete === true,
    basic: snap.basic === true,
    warnings: cls.warnings,
    total: snap.seen ?? snap.procs.length,
    takenAt: snap.takenAt,
    o1Rec: rec(o1),
    holder: holder && o1 ? { ...rec(holder), deltaMs: holder.created - o1.created } : null,
    o1Row: row ? { category: row.category, owner: row.owner, reasons: row.reasons, stuck: row.stuck, treeSize: row.tree.length } : null,
    containing: containing ? { pid: containing.pid, name: containing.name, category: containing.category, owner: containing.owner, treeSize: containing.tree.length } : null,
    o2Rec: rec(o2),
    o2Row: o2Row ? { category: o2Row.category, owner: o2Row.owner, stuck: o2Row.stuck } : null,
    createdPrecision: { dated, wholeSeconds: whole, sampleO1: o1?.created ?? null },
    parentYounger,
    pairs: pairOut,
    // The boot window of the amended D3 reading is measured from the snapshot's oldest start time.
    oldest: (() => {
      const o = snap.procs.filter((q) => q.created > 0).reduce<(typeof snap.procs)[number] | undefined>((a, q) => (!a || q.created < a.created ? q : a), undefined)
      return o ? { pid: o.pid, name: o.name, created: o.created } : null
    })(),
  }
  console.log(`[psorphan] ${JSON.stringify(out)}`)
  return out
}
/** A miss's mechanism in the lead's fixed order: H3 dead, H2 incomplete, H1 reused ppid within 2 s, else NEW. */
function diagVerdict(r: ReturnType<typeof diagReading>) {
  const h3 = !r.aliveAfter
  const h2 = r.incomplete
  const h1 = r.holder !== null && r.holder.deltaMs >= 0 && r.holder.deltaMs <= 2000
  const held = [h3 && 'H3', h2 && 'H2', h1 && 'H1'].filter(Boolean) as string[]
  return { mechanism: h3 ? 'H3' : h2 ? 'H2' : h1 ? 'H1' : 'NEW', held }
}
/** Start a detached node from `exe` through a starter that exits; both pids. */
async function diagOrphanFrom(exe: string): Promise<{ starter: number; orphan: number }> {
  const starter = "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1e9)'],{detached:true,stdio:'ignore',windowsHide:true});c.unref();console.log(process.pid+' '+c.pid)"
  const [s, o] = (await promisify(execFile)(exe, ['-e', starter], { windowsHide: true })).stdout.trim().split(/\s+/).map(Number)
  return { starter: s, orphan: o }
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

  it.concurrent('a real orphaned node.exe from the Node.js install goes stuck and Kill ends it; one from elsewhere never does', async () => {
    // The Node.js install that the Windows runner image carries; setup-node's own node (process.execPath) lives in the
    // runner's tool cache, which is not a general-purpose install, so it stands in for another app's bundled node.
    const installed = String.raw`C:\Program Files\nodejs\node.exe`
    expect(existsSync(installed), `the runner image has no ${installed}`).toBe(true)
    expect(process.execPath.toLowerCase()).not.toBe(installed.toLowerCase())
    // A node that starts a second node from the same node.exe, detached, prints its pid and exits: the second one has
    // lost its parent, the way a node left behind by a closed Git Bash has.
    // PSORPHAN diag: the starter also prints its own pid, so the dead parent's pid is known.
    const starters: number[] = []
    const orphanFrom = async (exe: string): Promise<number> => {
      const { starter, orphan } = await diagOrphanFrom(exe)
      starters.push(starter)
      return orphan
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
      // PSORPHAN diag: scanStuckProcesses is classifyStuckProcesses plus this map, so the rows asserted on and the
      // reading written out come from one snapshot.
      const ids: DiagIds = { s1: starters[0], o1: pid, s2: starters[1], o2: vendor }
      const rowsAt = async (minutes: number) => {
        const aliveBefore = diagAlive(pid)
        const { snap, cls } = await classifyStuckProcesses({ now: at(minutes) })
        const reading = diagReading(`real+${minutes}`, ids, snap, cls, aliveBefore, diagAlive(pid))
        if (minutes > 0 && !reading.o1Row) console.log(`[psorphan] MISS real+${minutes} ${JSON.stringify(diagVerdict(reading))}`)
        const processes = cls.rows.map(({ tree: _tree, ...view }) => view)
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

  // PSORPHAN diag loop: not concurrent, so it starts after the three tests above have finished; the whole-suite run
  // supplies the churn. It asserts nothing and cannot fail; it writes one reading per iteration and a summary.
  it('PSORPHAN diag loop (diagnostic only, asserts nothing)', async () => {
    const installed = String.raw`C:\Program Files\nodejs\node.exe`
    const at = (minutes: number) => () => Date.now() + minutes * 60_000
    const ITER = 30
    let misses = 0
    let o2Misses = 0
    const byMechanism: Record<string, number> = { H3: 0, H2: 0, H1: 0, NEW: 0 }
    const multi: string[] = []
    // Near miss: O1's dead parent's pid is held by a live record created at or after O1 (a reused pid); older holders
    // are counted apart, since liveParent would take one as O1's real parent.
    const near = { le2000: 0, gt2000: 0, holderOlder: 0 }
    let incompleteCount = 0
    const incompleteWarnings: string[][] = []
    const leaks: number[] = []
    for (let i = 0; i < ITER; i++) {
      const pids: number[] = []
      const ids: DiagIds = { s1: 0, o1: 0, s2: 0, o2: 0 }
      try {
        // The same order as the real test: the installed node's orphan, then at once the vendor's.
        const a = await diagOrphanFrom(installed)
        ids.s1 = a.starter
        ids.o1 = a.orphan
        pids.push(a.orphan)
        const b = await diagOrphanFrom(process.execPath)
        ids.s2 = b.starter
        ids.o2 = b.orphan
        pids.push(b.orphan)
        const aliveBefore = diagAlive(ids.o1)
        const { snap, cls } = await classifyStuckProcesses({ now: at(10) })
        const r = diagReading(`loop${i}+10`, ids, snap, cls, aliveBefore, diagAlive(ids.o1))
        if (r.incomplete) {
          incompleteCount++
          incompleteWarnings.push(r.warnings)
        }
        if (r.holder) {
          if (r.holder.deltaMs < 0) near.holderOlder++
          else if (r.holder.deltaMs <= 2000) near.le2000++
          else near.gt2000++
        }
        if (!r.o2Row) o2Misses++
        if (!r.o1Row) {
          misses++
          const v = diagVerdict(r)
          byMechanism[v.mechanism]++
          if (v.held.length > 1) multi.push(`loop${i}:${v.held.join('+')}`)
          console.log(`[psorphan] MISS loop${i}+10 ${JSON.stringify(v)}`)
        }
      } catch (e) {
        console.log(`[psorphan] loop${i} error ${e instanceof Error ? e.message : String(e)}`)
      } finally {
        // The starters were awaited until they exited (execFile), so their pids are not touched: a pid reused since
        // would be someone else's process. The orphans are ended and checked.
        for (const p of pids) {
          try {
            if (p > 0) process.kill(p)
          } catch {
            // already gone
          }
          let gone = false
          for (let k = 0; k < 50 && !gone; k++) {
            gone = !diagAlive(p)
            if (!gone) await new Promise((res) => setTimeout(res, 100))
          }
          if (!gone) {
            leaks.push(p)
            console.log(`[psorphan] loop${i} could not end orphan ${p}`)
          }
        }
      }
    }
    console.log(
      `[psorphan] SUMMARY ${JSON.stringify({ iterations: ITER, misses, byMechanism, o2Misses, multi, nearMiss: near, incompleteCount, incompleteWarnings, leaks })}`,
    )
  }, 600_000)
})

describe.skipIf(onRunner)('Settings ▸ Processes on a real Windows runner (1.63.3), elsewhere', () => {
  it('does not scan this machine', () => {
    expect(onRunner).toBe(false)
  })
})
