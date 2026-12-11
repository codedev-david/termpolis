/**
 * OF-24 quiesce for world-view test 5 (typing while a project compiles), macOS CI only. LEAD ruling 12-11; the
 * numbers were pre-registered in the conformance ledger from run R3 (48670040748) before this code was written.
 *
 * A 3-core macOS runner is sometimes crowded by its own services (Spotlight, dasd, cloudd ...), and CONFIRM-LOAD
 * (48677809948) showed that outside CPU on such a runner starves the app and makes the keys slow. So:
 *
 *   Q1  Before the compiles, wait up to 20 s for outside load to stay at or under SETTLE_LEVEL for SETTLE_SAMPLES
 *       samples in a row (1 s). Printed, never scored: the test starts either way.
 *   Q2  A key pressed during a compile while outside load was over QUIESCE_THRESHOLD (one core) is set aside.
 *
 * Outside load = the whole machine minus the app minus the Playwright worker (and the worker's ps calls). The app is
 * every Electron process (getAppMetrics) AND every process under the app in ps: the terminal's shell (its pid read
 * from the shell itself) and all its descendants, plus anything main or the pty host started (LEAD ruling 12-11: a
 * shell burning CPU through a Termpolis bug must never be counted as outside). ps runs with -S, so a short-lived child
 * (a prompt hook) that ran and exited between two samples is counted in its parent. Where the two measures of the app
 * differ, the larger is taken. So a slower app, or a busier shell, can never get a key set aside. If more than FALLBACK_SHARE of the keys would be set aside, or fewer than MIN_COUNTED would
 * remain, every key counts and the unfiltered p95 is asserted, exactly as without the quiesce: a machine under
 * sustained load is never excused, only short spikes are. The unfiltered p95 is always printed.
 */

export const QUIESCE_THRESHOLD = 100
export const SETTLE_LEVEL = 60
export const SETTLE_SAMPLES = 4
export const SETTLE_WAIT_MS = 20_000
export const FALLBACK_SHARE = 0.3
export const MIN_COUNTED = 60
/** Keys to gather during the compiles while the quiesce is on: 60 remain counted whenever the fallback does not fire. */
export const QUIESCE_TARGET = Math.ceil(MIN_COUNTED / (1 - FALLBACK_SHARE))

/** One of main's 250 ms samples: Electron's processes and `machine`, each in % of one core; t in epoch ms; e: Electron's pids. */
export type CpuRow = { t: number; p: { k: string; c: number }[]; e?: number[] }
/** The worker's own CPU: [epoch ms, cumulative user + system microseconds]. */
export type WorkerSample = [number, number]
export type OutsideSample = { start: number; t: number; outside: number }
/** One process in a ps sample: its parent and its CPU time so far (with -S, its exited children's too), in microseconds. */
export type PsProc = { pid: number; ppid: number; us: number; cmd?: string }
export type PsSample = { t: number; procs: PsProc[] }
/** The app's CPU outside getAppMetrics, cumulative microseconds: the whole tree under the app, and its non-Electron part. */
export type AppTree = { whole: WorkerSample[]; outsideElectron: WorkerSample[] }

export function quiesceWanted(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  return env.OF24_QUIESCE_FORCE === '1' || (platform === 'darwin' && !!env.CI)
}

/** ps's TIME column ([dd-][hh:]mm:ss[.ss]) in microseconds, or NaN. */
export function psTimeUs(s: string): number {
  const m = /^(?:(\d+)-)?((?:\d+:){0,2}\d+(?:\.\d+)?)$/.exec(s.trim())
  if (!m) return Number.NaN
  const sec = m[2].split(':').reduce((a, x) => a * 60 + Number(x), 0)
  return Math.round((Number(m[1] ?? 0) * 86_400 + sec) * 1e6)
}

/** `ps -S -A -o pid=,ppid=,time=[,comm=]` output as processes; a line that does not read as one is left out. */
export function parsePs(out: string): PsProc[] {
  return out.split('\n').map((l) => l.trim().split(/\s+/)).filter((f) => f.length >= 3)
    .map(([a, b, c, ...rest]) => ({ pid: Number(a), ppid: Number(b), us: psTimeUs(c), ...(rest.length ? { cmd: rest.join(' ') } : {}) }))
    .filter((q) => Number.isInteger(q.pid) && q.pid > 0 && Number.isInteger(q.ppid) && Number.isFinite(q.us))
}

/** The roots present in the sample and all their descendants. */
export function treeOf(procs: PsProc[], roots: number[]): Set<number> {
  const kids = new Map<number, number[]>()
  for (const q of procs) if (q.pid !== q.ppid) kids.set(q.ppid, [...(kids.get(q.ppid) ?? []), q.pid])
  const present = new Set(procs.map((q) => q.pid))
  const out = new Set<number>()
  const todo = roots.filter((r) => present.has(r))
  while (todo.length) {
    const x = todo.pop() as number
    if (out.has(x)) continue
    out.add(x)
    todo.push(...(kids.get(x) ?? []))
  }
  return out
}

/**
 * The app tree's CPU between ps samples, cumulative. A process seen in both samples adds what its time grew by, less
 * the times of its children that exited in between (with -S they fold into it, and were counted while they ran); a
 * process new to the tree adds all its time. `electron` names the pids getAppMetrics already counts.
 */
export function appTree(samples: PsSample[], roots: number[], electron: Set<number>): AppTree {
  const whole: WorkerSample[] = []
  const outsideElectron: WorkerSample[] = []
  let cw = 0
  let cn = 0
  samples.forEach((smp, i) => {
    if (i > 0) {
      const before = samples[i - 1].procs
      const prev = new Map(before.map((q) => [q.pid, q]))
      const now = new Map(smp.procs.map((q) => [q.pid, q]))
      for (const pid of treeOf(smp.procs, roots)) {
        const q = now.get(pid) as PsProc
        const b = prev.get(pid)
        const gone = before.filter((c) => c.ppid === pid && !now.has(c.pid)).reduce((a, c) => a + c.us, 0)
        const d = b && b.ppid === q.ppid ? Math.max(0, q.us - b.us - gone) : q.us
        cw += d
        if (!electron.has(pid)) cn += d
      }
    }
    whole.push([smp.t, cw])
    outsideElectron.push([smp.t, cn])
  })
  return { whole, outsideElectron }
}

/** The worker's cumulative CPU at time t, read off its samples (straight line between them, held at the ends). */
function workerAt(w: WorkerSample[], t: number): number {
  if (t <= w[0][0]) return w[0][1]
  for (let i = 1; i < w.length; i++) {
    if (t <= w[i][0]) {
      const [t0, c0] = w[i - 1]
      const [t1, c1] = w[i]
      return c0 + ((c1 - c0) * (t - t0)) / (t1 - t0)
    }
  }
  return w[w.length - 1][1]
}

export type PsSampler = { samples: PsSample[]; walls: number[]; spentUs: () => number; stop: () => Promise<void> }

/**
 * ps every `everyMs`, one call at a time; each sample is stamped (epoch ms) at the middle of its call. A failed call
 * is left out. `spentUs` is the calls' wall time so far, an upper bound on their CPU, booked as the worker's: that
 * lowers outside load, so it can only make the test stricter.
 */
export function startPsSamples(run: () => Promise<string>, everyMs = 500): PsSampler {
  const clock = (): number => performance.timeOrigin + performance.now()
  const samples: PsSample[] = []
  const walls: number[] = []
  let stopped = false
  let wake: (() => void) | null = null
  const loop = (async (): Promise<void> => {
    while (!stopped) {
      const t0 = clock()
      const out = await run().catch(() => null)
      const t1 = clock()
      walls.push(t1 - t0)
      if (out !== null) samples.push({ t: (t0 + t1) / 2, procs: parsePs(out) })
      if (stopped) break
      await new Promise<void>((r) => { wake = r; setTimeout(r, Math.max(0, everyMs - (t1 - t0))) })
    }
  })()
  return {
    samples,
    walls,
    spentUs: () => walls.reduce((a, w) => a + w, 0) * 1000,
    stop: async () => { stopped = true; wake?.(); await loop },
  }
}

/** A cumulative-microseconds series' rate over [start, t], in % of one core (0 with fewer than two samples). */
function rate(c: WorkerSample[], start: number, t: number): number {
  return c.length >= 2 ? (workerAt(c, t) - workerAt(c, start)) / ((t - start) * 10) : 0
}

/** Outside load per main sample, over the window since the sample before it (250 ms before the first). */
export function outsideSeries(rows: CpuRow[], worker: WorkerSample[], tree: AppTree = { whole: [], outsideElectron: [] }): OutsideSample[] {
  return rows.map((r, i) => {
    const start = i > 0 ? rows[i - 1].t : r.t - 250
    const machine = r.p.find((q) => q.k === 'machine')?.c ?? -1
    const electron = r.p.filter((q) => q.k !== 'machine').reduce((a, q) => a + q.c, 0)
    const app = Math.max(electron + rate(tree.outsideElectron, start, r.t), rate(tree.whole, start, r.t))
    return { start, t: r.t, outside: machine < 0 ? Number.NaN : machine - app - rate(worker, start, r.t) }
  })
}

/** When outside load had stayed at or under SETTLE_LEVEL for SETTLE_SAMPLES samples in a row (the last one's end), or null. */
export function settledAt(series: OutsideSample[]): number | null {
  let run = 0
  for (const s of series) {
    run = s.outside <= SETTLE_LEVEL ? run + 1 : 0
    if (run >= SETTLE_SAMPLES) return s.t
  }
  return null
}

const p95Of = (ms: number[]): number => {
  const v = ms.slice().sort((a, b) => a - b)
  return v.length ? v[Math.min(v.length - 1, Math.ceil(v.length * 0.95) - 1)] : Number.NaN
}

export type Judgement = {
  total: number; setAside: number; share: number; counted: number
  unfilteredP95: number; countedP95: number; fallback: 'share' | 'few' | null; asserted: number
}

/** The keys pressed during the compiles (keydown at epoch ms D, echo latency ms) against the outside-load series. */
/** Whether a key pressed at D falls in a sample window whose outside load is over the threshold. */
export function setAsideAt(D: number, series: OutsideSample[]): boolean {
  return series.some((s) => D > s.start && D <= s.t && s.outside > QUIESCE_THRESHOLD)
}

export function judgeKeys(keys: { D: number; ms: number }[], series: OutsideSample[]): Judgement {
  const spike = (D: number): boolean => setAsideAt(D, series)
  const counted = keys.filter((k) => !spike(k.D)).map((k) => k.ms)
  const setAside = keys.length - counted.length
  const share = keys.length ? setAside / keys.length : 0
  const fallback = share > FALLBACK_SHARE ? 'share' : counted.length < MIN_COUNTED ? 'few' : null
  const unfilteredP95 = p95Of(keys.map((k) => k.ms))
  const countedP95 = p95Of(counted)
  return { total: keys.length, setAside, share, counted: counted.length, unfilteredP95, countedP95, fallback, asserted: fallback ? unfilteredP95 : countedP95 }
}

/** The shell is in the app only if ps saw it under main in every sample (and there was a sample). */
export function shellUnderMain(samples: PsSample[], mainPid: number, shellPid: number): boolean {
  return shellPid > 0 && samples.length > 0 && samples.every((x) => treeOf(x.procs, [mainPid]).has(shellPid))
}

/**
 * What test 5 asserts and prints (LEAD 12-11). If ps did not find the shell under main, the quiesce is off for the
 * execution: the shell's CPU cannot be shown to be the app's, so nothing is set aside and the unfiltered p95 is asserted.
 */
export function quiesceVerdict(j: Judgement, q1: { settled: string }, shellFound: boolean): { asserted: number; line: string } {
  if (shellFound) return { asserted: j.asserted, line: quiesceLine(j, q1) }
  return {
    asserted: j.unfilteredP95,
    line: `[typing while compiling, quiesce] quiesce off: shell not found; nothing set aside; unfiltered p95 ${j.unfilteredP95.toFixed(1)} ms; ` +
      `asserted unfiltered p95 ${j.unfilteredP95.toFixed(1)} ms; Q1 ${q1.settled}`,
  }
}

export function quiesceLine(j: Judgement, q1: { settled: string }): string {
  const why = j.fallback === 'share' ? 'more than 30% set aside' : 'fewer than 60 keys counted'
  return `[typing while compiling, quiesce] on: threshold ${QUIESCE_THRESHOLD}% outside load; ${j.setAside} of ${j.total} keys set aside (${(100 * j.share).toFixed(1)}%); ` +
    `counted ${j.counted} p95 ${j.countedP95.toFixed(1)} ms; unfiltered p95 ${j.unfilteredP95.toFixed(1)} ms; ` +
    `fallback ${j.fallback ? `yes (${why})` : 'no'}; asserted ${j.fallback ? 'unfiltered' : 'counted'} p95 ${j.asserted.toFixed(1)} ms; Q1 ${q1.settled}`
}

/**
 * Diagnosis only, never asserted (LEAD 12-11, after E1): in the windows whose outside load was over the threshold, the
 * worker's CPU and the processes outside the app and the worker that used the most CPU, by name, in % of one core
 * averaged over the ps intervals that overlap those windows.
 */
export function spikeReport(
  series: OutsideSample[], worker: WorkerSample[], samples: PsSample[], appRoots: number[], workerPid: number, top = 5
): { windows: number; of: number; meanOutside: number; workerPct: number; procs: { name: string; pct: number }[] } {
  const hot = series.filter((s) => s.outside > QUIESCE_THRESHOLD)
  const hotMs = hot.reduce((a, s) => a + (s.t - s.start), 0)
  const meanOutside = hotMs ? hot.reduce((a, s) => a + s.outside * (s.t - s.start), 0) / hotMs : 0
  const workerPct = hotMs ? hot.reduce((a, s) => a + (workerAt(worker, s.t) - workerAt(worker, s.start)), 0) / hotMs / 10 : 0
  const byName = new Map<string, number>()
  let spanMs = 0
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1]
    const b = samples[i]
    if (!hot.some((s) => s.start < b.t && s.t > a.t)) continue
    spanMs += b.t - a.t
    const skip = new Set([...treeOf(b.procs, appRoots), ...treeOf(b.procs, [workerPid])])
    const prev = new Map(a.procs.map((q) => [q.pid, q]))
    const now = new Set(b.procs.map((q) => q.pid))
    for (const q of b.procs) {
      if (skip.has(q.pid)) continue
      const p = prev.get(q.pid)
      const gone = a.procs.filter((c) => c.ppid === q.pid && !now.has(c.pid)).reduce((x, c) => x + c.us, 0)
      const d = p && p.ppid === q.ppid ? Math.max(0, q.us - p.us - gone) : q.us
      const name = (q.cmd ?? '?').split('/').pop() || '?'
      if (d > 0) byName.set(name, (byName.get(name) ?? 0) + d)
    }
  }
  const procs = [...byName].map(([name, us]) => ({ name, pct: spanMs ? us / spanMs / 10 : 0 }))
    .sort((x, y) => y.pct - x.pct).slice(0, top)
  return { windows: hot.length, of: series.length, meanOutside, workerPct, procs }
}
