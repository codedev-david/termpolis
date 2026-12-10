/**
 * OF24-PS (diagnostic, not for main): which processes use a macOS CI runner's CPU while world-view test 5 runs.
 *
 * Over 195 macOS executions of test 5 the red ones had the whole machine busier during the compiles (median 278% of
 * 300% against 247%) while Electron's own share was not higher, so the extra load is outside the app. A `ps` every
 * 250 ms in the Playwright worker (cumulative CPU time per process, differenced) names it. The report is printed after
 * the timed window and never throws.
 *
 * It runs only on a macOS GitHub Actions runner, or anywhere with OF24_PS_FORCE=1 for a local check before a CI run.
 * Off a macOS CI runner `ps` is never called: a canned answer (this worker, the app if known, and one made-up busy
 * process) stands in, so no process list is read on a developer's machine.
 */
import { execFile } from 'child_process'
import os from 'os'
import type { Page } from '@playwright/test'

type PsRow = { ppid: number; comm: string; cpu: number }
type PsSample = { t: number; took: number; rows: Map<number, PsRow>; idle: number; total: number }
export type Of24Ps = { report: (status: string, page: Page | undefined) => Promise<void> }

const onCi = (): boolean => process.platform === 'darwin' && process.env.GITHUB_ACTIONS === 'true'
export const of24PsWanted = (): boolean => onCi() || process.env.OF24_PS_FORCE === '1'

const clock = (sec: number): string => `${Math.floor(sec / 60)}:${(sec % 60).toFixed(2).padStart(5, '0')}`
const fakePs = (args: string[], tick: number, appPid: number): string => {
  if (args.includes('pid=,ppid=,time=,comm='))
    return [
      `1 0 ${clock(tick * 0.01)} /sbin/launchd`,
      `${process.pid} 1 ${clock(tick * 0.05)} node`,
      ...(appPid > 0 ? [`${appPid} ${process.pid} ${clock(tick * 0.1)} Electron`] : []),
      `999999 1 ${clock(tick * 0.2)} /usr/libexec/fakebusyd`,
    ].join('\n')
  return `  PID  PPID  %CPU   RSS COMM\n999999 1 80.0 1024 /usr/libexec/fakebusyd\n${process.pid} 1 5.0 2048 node`
}
const psCpuSeconds = (s: string): number => s.split(':').reduce((a, x) => a * 60 + Number(x), 0)
export const psParse = (out: string): Map<number, PsRow> => {
  const m = new Map<number, PsRow>()
  for (const line of out.split('\n')) {
    const x = /^\s*(\d+)\s+(\d+)\s+([\d:.]+)\s+(.*)$/.exec(line)
    if (x) m.set(Number(x[1]), { ppid: Number(x[2]), cpu: psCpuSeconds(x[3]), comm: x[4].trim().split('/').pop()!.slice(0, 40) })
  }
  return m
}
const machineTicks = (): [number, number] =>
  os.cpus().reduce<[number, number]>((a, c) => { const t = c.times; return [a[0] + t.idle, a[1] + t.user + t.nice + t.sys + t.idle + t.irq] }, [0, 0])

/** Starts sampling now; `appPid` is read at each fake answer and at the report (the app may start after this). */
export async function startOf24Ps(appPid: () => number): Promise<Of24Ps> {
  const real = onCi()
  let fakeTick = 0
  const psRun = (args: string[]): Promise<string> =>
    new Promise((resolve) => {
      if (!real) return resolve(fakePs(args, ++fakeTick, appPid()))
      execFile('ps', args, { encoding: 'utf8', timeout: 2_000, maxBuffer: 8 << 20 }, (e, out) => resolve(e ? `ps error ${String(e).split('\n')[0]}` : out))
    })
  const samples: PsSample[] = []
  const start = await psRun(['-A', '-r', '-o', 'pid,ppid,pcpu,rss,comm'])
  let busy = false
  let stopped = false
  const take = async (): Promise<void> => {
    if (busy || stopped) return
    busy = true
    const t0 = performance.timeOrigin + performance.now()
    const out = await psRun(['-A', '-o', 'pid=,ppid=,time=,comm='])
    const t1 = performance.timeOrigin + performance.now()
    const [idle, total] = machineTicks()
    if (!out.startsWith('ps error')) samples.push({ t: (t0 + t1) / 2, took: t1 - t0, rows: psParse(out), idle, total })
    busy = false
  }
  await take()
  const tick = setInterval(() => { void take() }, 250)
  tick.unref()

  const report = async (status: string, page: Page | undefined): Promise<void> => {
    try {
      stopped = true
      clearInterval(tick)
      const end = await psRun(['-A', '-r', '-o', 'pid,ppid,pcpu,rss,comm'])
      const head = (s: string): string => s.split('\n').slice(0, 13).map((l) => l.trim().replace(/\s+/g, ' ')).join(' | ')
      // The compile windows as epoch ms (the page's timeOrigin + its runs), bounded to 5 s; none if the page is gone.
      type Got = { origin: number; runs: { start: number; end: number }[] }
      const none: Got = { origin: 0, runs: [] }
      const read: Promise<Got> = page
        ? page
            .evaluate(() => {
              const s = (window as unknown as { __echo?: { runs: { start: number; end: number }[] } }).__echo
              return { origin: performance.timeOrigin, runs: s ? s.runs : [] }
            })
            .catch(() => none)
        : Promise.resolve(none)
      const got = await Promise.race([read, new Promise<Got>((resolve) => setTimeout(() => resolve(none), 5_000))])
      const runs = got.runs.map((r) => [got.origin + r.start, got.origin + (r.end || r.start)] as [number, number])
      const app = appPid()
      const cores = os.cpus().length
      const s = samples
      // The app's process tree (by ppid, from every sample) and this Playwright worker.
      const parent = new Map<number, number>()
      for (const x of s) for (const [pid, r] of x.rows) parent.set(pid, r.ppid)
      const inTree = (pid: number): boolean => { for (let p = pid, n = 0; p > 1 && n < 50; p = parent.get(p) ?? 0, n++) if (p === app) return true; return false }
      const group = (pid: number): string => (pid === process.pid ? 'worker' : inTree(pid) ? 'app' : 'other')
      type Agg = { wall: number; machine: number; byPid: Map<number, number>; comm: Map<number, string>; took: number[] }
      const agg = (): Agg => ({ wall: 0, machine: 0, byPid: new Map(), comm: new Map(), took: [] })
      const during = agg()
      const outside = agg()
      const windows: { t: number; dt: number; top: [number, number][] }[] = []
      for (let i = 1; i < s.length; i++) {
        const a = s[i - 1]
        const b = s[i]
        const dt = (b.t - a.t) / 1000
        if (dt <= 0) continue
        const mid = (a.t + b.t) / 2
        const g = runs.some(([x, y]) => mid >= x && mid < y) ? during : outside
        g.wall += dt
        g.took.push(b.took)
        const dTotal = b.total - a.total
        g.machine += dTotal > 0 ? (1 - (b.idle - a.idle) / dTotal) * cores * dt : 0
        const top: [number, number][] = []
        for (const [pid, r] of b.rows) {
          const d = r.cpu - (a.rows.get(pid)?.cpu ?? (a.rows.size ? 0 : r.cpu))
          if (d <= 0) continue
          g.byPid.set(pid, (g.byPid.get(pid) ?? 0) + d)
          g.comm.set(pid, r.comm)
          if (group(pid) === 'other') top.push([pid, d / dt])
        }
        if (g === during) windows.push({ t: mid, dt, top: top.sort((p, q) => q[1] - p[1]).slice(0, 4) })
      }
      const pct = (sec: number, wall: number): string => `${wall > 0 ? Math.round((100 * sec) / wall) : 0}%`
      const name = (g: Agg, pid: number): string => `${g.comm.get(pid) ?? '?'}(${pid})`
      const line = (g: Agg): string => {
        const sums: Record<string, number> = { app: 0, worker: 0, other: 0 }
        for (const [pid, sec] of g.byPid) sums[group(pid)] += sec
        const others = [...g.byPid].filter(([pid]) => group(pid) === 'other').sort((p, q) => q[1] - p[1]).slice(0, 10)
        const tk = g.took.slice().sort((p, q) => p - q)
        const seen = sums.app + sums.worker + sums.other
        return `${g.took.length} intervals over ${g.wall.toFixed(1)} s (ps took p50 ${tk.length ? tk[Math.floor(tk.length / 2)].toFixed(0) : '-'} ms): machine ${pct(g.machine, g.wall)} of ${cores * 100}%, app tree ${pct(sums.app, g.wall)}, Playwright worker ${pct(sums.worker, g.wall)}, others ${pct(sums.other, g.wall)}, not seen by ps ${pct(Math.max(0, g.machine - seen), g.wall)}; top others: ${others.map(([pid, sec]) => `${name(g, pid)} ${pct(sec, g.wall)}`).join(', ') || 'none'}`
      }
      const busiest = windows.map((w) => ({ ...w, sum: w.top.reduce((a, x) => a + x[1], 0) })).sort((p, q) => q.sum - p.sum).slice(0, 4)
      const tag = real ? '[typing while compiling, ps]' : '[typing while compiling, ps] (FORCED, canned ps)'
      console.log(`${tag} status=${status} app pid ${app}, worker pid ${process.pid}, ${s.length} samples, ${runs.length} compiles; during compiles ${line(during)}; with none running ${line(outside)}`)
      console.log(`${tag} busiest others during compiles: ${busiest.map((w) => `t${runs.length ? `+${((w.t - runs[0][0]) / 1000).toFixed(2)}s` : ''} ${w.top.map(([pid, c]) => `${during.comm.get(pid) ?? '?'}(${pid}) ${Math.round(100 * c)}%`).join(' ')}`).join(' || ') || 'none'}`)
      console.log(`${tag} at start: ${head(start)}`)
      console.log(`${tag} at end: ${head(end)}`)
    } catch (e) {
      console.log(`[typing while compiling, ps] report failed: ${String(e).split('\n')[0]}`)
    }
  }
  return { report }
}
