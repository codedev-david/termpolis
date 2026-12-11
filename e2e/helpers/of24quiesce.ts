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
 * Outside load = the whole machine minus every Electron process (getAppMetrics) minus the Playwright worker. The
 * app's own CPU (main, renderer, GPU, the compile's utility process) is never part of it, so a slower app can never
 * get a key set aside. If more than FALLBACK_SHARE of the keys would be set aside, or fewer than MIN_COUNTED would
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

/** One of main's 250 ms samples: Electron's processes and `machine`, each in % of one core; t in epoch ms. */
export type CpuRow = { t: number; p: { k: string; c: number }[] }
/** The worker's own CPU: [epoch ms, cumulative user + system microseconds]. */
export type WorkerSample = [number, number]
export type OutsideSample = { start: number; t: number; outside: number }

export function quiesceWanted(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  return env.OF24_QUIESCE_FORCE === '1' || (platform === 'darwin' && !!env.CI)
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

/** Outside load per main sample, over the window since the sample before it (250 ms before the first). */
export function outsideSeries(rows: CpuRow[], worker: WorkerSample[]): OutsideSample[] {
  return rows.map((r, i) => {
    const start = i > 0 ? rows[i - 1].t : r.t - 250
    const machine = r.p.find((q) => q.k === 'machine')?.c ?? -1
    const electron = r.p.filter((q) => q.k !== 'machine').reduce((a, q) => a + q.c, 0)
    const w = worker.length >= 2 ? (workerAt(worker, r.t) - workerAt(worker, start)) / ((r.t - start) * 10) : 0
    return { start, t: r.t, outside: machine < 0 ? Number.NaN : machine - electron - w }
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
export function judgeKeys(keys: { D: number; ms: number }[], series: OutsideSample[]): Judgement {
  const spike = (D: number): boolean => series.some((s) => D > s.start && D <= s.t && s.outside > QUIESCE_THRESHOLD)
  const counted = keys.filter((k) => !spike(k.D)).map((k) => k.ms)
  const setAside = keys.length - counted.length
  const share = keys.length ? setAside / keys.length : 0
  const fallback = share > FALLBACK_SHARE ? 'share' : counted.length < MIN_COUNTED ? 'few' : null
  const unfilteredP95 = p95Of(keys.map((k) => k.ms))
  const countedP95 = p95Of(counted)
  return { total: keys.length, setAside, share, counted: counted.length, unfilteredP95, countedP95, fallback, asserted: fallback ? unfilteredP95 : countedP95 }
}

export function quiesceLine(j: Judgement, q1: { settled: string }): string {
  const why = j.fallback === 'share' ? 'more than 30% set aside' : 'fewer than 60 keys counted'
  return `[typing while compiling, quiesce] on: threshold ${QUIESCE_THRESHOLD}% outside load; ${j.setAside} of ${j.total} keys set aside (${(100 * j.share).toFixed(1)}%); ` +
    `counted ${j.counted} p95 ${j.countedP95.toFixed(1)} ms; unfiltered p95 ${j.unfilteredP95.toFixed(1)} ms; ` +
    `fallback ${j.fallback ? `yes (${why})` : 'no'}; asserted ${j.fallback ? 'unfiltered' : 'counted'} p95 ${j.asserted.toFixed(1)} ms; Q1 ${q1.settled}`
}
