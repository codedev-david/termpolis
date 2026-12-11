import { describe, it, expect } from 'vitest'
import {
  QUIESCE_THRESHOLD, SETTLE_LEVEL, SETTLE_SAMPLES, FALLBACK_SHARE, MIN_COUNTED, QUIESCE_TARGET,
  quiesceWanted, outsideSeries, settledAt, judgeKeys, quiesceLine, type CpuRow, type WorkerSample,
} from '../../e2e/helpers/of24quiesce'

// OF-24 quiesce (e2e/helpers/of24quiesce.ts, LEAD ruling 12-11, threshold pre-registered 00:3xZ): world-view test 5
// sets aside a key pressed while load from OUTSIDE the app is above one core, and falls back to the unfiltered p95
// when too many keys would go. The app's own CPU never sets a key aside.

/** A main sample: the whole machine and Electron's processes, in % of one core. */
const row = (t: number, machine: number, ...electron: number[]): CpuRow => ({
  t, p: [...electron.map((c, i) => ({ k: `p${i}`, c })), { k: 'machine', c: machine }],
})
/** The worker using `pct` % of one core all along: cumulative CPU microseconds at each 250 ms. */
const steadyWorker = (from: number, to: number, pct: number): WorkerSample[] => {
  const out: WorkerSample[] = []
  for (let t = from; t <= to; t += 250) out.push([t, (t - from) * 10 * pct])
  return out
}

describe('the pre-registered numbers', () => {
  it('are the ones in the ledger: 100% threshold, settle at 60% for 4 samples, 30% fallback, 60 counted, 86 typed', () => {
    expect([QUIESCE_THRESHOLD, SETTLE_LEVEL, SETTLE_SAMPLES, FALLBACK_SHARE, MIN_COUNTED, QUIESCE_TARGET]).toEqual([100, 60, 4, 0.3, 60, 86])
  })
})

describe('quiesceWanted', () => {
  it('is on for macOS CI and for a forced local run, and off everywhere else', () => {
    expect(quiesceWanted({ CI: 'true' }, 'darwin')).toBe(true)
    expect(quiesceWanted({}, 'darwin')).toBe(false)
    expect(quiesceWanted({ CI: 'true' }, 'linux')).toBe(false)
    expect(quiesceWanted({ CI: 'true' }, 'win32')).toBe(false)
    expect(quiesceWanted({ OF24_QUIESCE_FORCE: '1' }, 'win32')).toBe(true)
    expect(quiesceWanted({ OF24_QUIESCE_FORCE: '0' }, 'win32')).toBe(false)
  })
})

describe('outsideSeries', () => {
  it('is the machine minus every Electron process minus the worker, per sample', () => {
    const s = outsideSeries([row(1000, 250, 100, 40), row(1250, 120, 60)], steadyWorker(750, 1500, 20))
    expect(s.map((x) => [x.start, x.t, Math.round(x.outside)])).toEqual([[750, 1000, 90], [1000, 1250, 40]])
  })

  it('counts the worker over the sample\'s own window, from the samples around it', () => {
    // The worker idles, then spends 100% of a core from 1000 to 1250.
    const w: WorkerSample[] = [[750, 0], [1000, 0], [1250, 250_000], [1500, 250_000]]
    const s = outsideSeries([row(1000, 50), row(1250, 150), row(1500, 50)], w)
    expect(s.map((x) => Math.round(x.outside))).toEqual([50, 50, 50])
  })

  it('takes the worker as 0 when it has fewer than two samples, and gives NaN for a sample with no machine figure', () => {
    const s = outsideSeries([row(1000, 80, 10), row(1250, -1, 10)], [[900, 5]])
    expect(s[0].outside).toBe(70)
    expect(Number.isNaN(s[1].outside)).toBe(true)
  })
})

describe('settledAt', () => {
  const at = (...o: number[]): { t: number; start: number; outside: number }[] => o.map((x, i) => ({ start: i * 250, t: (i + 1) * 250, outside: x }))
  it('is the time the last of SETTLE_SAMPLES samples in a row at or under SETTLE_LEVEL ended', () => {
    expect(settledAt(at(90, 60, 10, 20, 30))).toBe(1250)
    expect(settledAt(at(10, 20, 30, 61, 10, 10, 10))).toBeNull()
    expect(settledAt(at(10, 20, 30))).toBeNull()
  })
  it('never settles on a sample with no machine figure', () => {
    expect(settledAt(at(10, Number.NaN, 10, 10, 10))).toBeNull()
  })
})

describe('judgeKeys', () => {
  // Keys at epoch ms `D` with latency `ms`; the series covers 0..1000 in 250 ms samples.
  const series = (o: number[]): { t: number; start: number; outside: number }[] => o.map((x, i) => ({ start: i * 250, t: (i + 1) * 250, outside: x }))
  const keys = (n: number, at: (i: number) => number, ms: (i: number) => number): { D: number; ms: number }[] =>
    Array.from({ length: n }, (_, i) => ({ D: at(i), ms: ms(i) }))

  it('sets aside a key whose keydown falls in a sample over the threshold, and asserts the counted p95', () => {
    // 100 keys: 10 pressed in the spike (250..500, outside 150) are slow, the rest quick.
    const k = keys(100, (i) => (i < 10 ? 300 : 600), (i) => (i < 10 ? 90 : 10 + (i % 7)))
    const j = judgeKeys(k, series([20, 150, 30, 30]))
    expect(j.setAside).toBe(10)
    expect(j.share).toBeCloseTo(0.1)
    expect(j.fallback).toBeNull()
    expect(j.counted).toBe(90)
    expect(j.unfilteredP95).toBe(90)
    expect(j.countedP95).toBe(16)
    expect(j.asserted).toBe(16)
  })

  it('at exactly the threshold, a key counts', () => {
    const j = judgeKeys(keys(70, () => 300, () => 10), series([20, 100, 30, 30]))
    expect(j.setAside).toBe(0)
  })

  it('falls back to the unfiltered p95 when more than 30% would be set aside (a machine under sustained load is never excused)', () => {
    const k = keys(100, (i) => (i < 31 ? 300 : 600), (i) => (i < 31 ? 90 : 10))
    const j = judgeKeys(k, series([20, 150, 30, 30]))
    expect(j.share).toBeCloseTo(0.31)
    expect(j.fallback).toBe('share')
    expect(j.asserted).toBe(j.unfilteredP95)
    expect(j.asserted).toBe(90)
  })

  it('at exactly 30% set aside, no fallback', () => {
    const j = judgeKeys(keys(100, (i) => (i < 30 ? 300 : 600), () => 10), series([20, 150, 30, 30]))
    expect(j.fallback).toBeNull()
    expect(j.counted).toBe(70)
  })

  it('falls back when fewer than 60 keys would remain counted', () => {
    const k = keys(70, (i) => (i < 11 ? 300 : 600), (i) => (i < 11 ? 90 : 10))
    const j = judgeKeys(k, series([20, 150, 30, 30]))
    expect(j.counted).toBe(59)
    expect(j.fallback).toBe('few')
    expect(j.asserted).toBe(90)
  })

  it('counts a key that no sample covers, and a key in a sample with no machine figure', () => {
    const j = judgeKeys(keys(80, (i) => (i < 40 ? 5000 : 300), () => 10), series([20, Number.NaN, 30, 30]))
    expect(j.setAside).toBe(0)
  })

  it('a key on a sample\'s end belongs to that sample, not the next', () => {
    const j = judgeKeys(keys(80, (i) => (i < 1 ? 500 : 900), () => 10), series([20, 150, 30, 30]))
    expect(j.setAside).toBe(1)
  })

  it('with no keys, nothing is set aside and the p95s are NaN', () => {
    const j = judgeKeys([], series([20]))
    expect([j.setAside, j.share, j.counted]).toEqual([0, 0, 0])
    expect(Number.isNaN(j.unfilteredP95)).toBe(true)
  })
})

describe('quiesceLine', () => {
  it('always prints the unfiltered p95, the share set aside and the fallback', () => {
    const j = judgeKeys([{ D: 300, ms: 90 }, ...Array.from({ length: 79 }, () => ({ D: 600, ms: 10 }))], [{ start: 250, t: 500, outside: 150 }, { start: 500, t: 750, outside: 20 }])
    expect(quiesceLine(j, { settled: 'settled after 1.2 s' })).toBe(
      '[typing while compiling, quiesce] on: threshold 100% outside load; 1 of 80 keys set aside (1.3%); counted 79 p95 10.0 ms; unfiltered p95 10.0 ms; fallback no; asserted counted p95 10.0 ms; Q1 settled after 1.2 s',
    )
    const f = judgeKeys(Array.from({ length: 80 }, () => ({ D: 300, ms: 70 })), [{ start: 250, t: 500, outside: 150 }])
    expect(quiesceLine(f, { settled: 'timed out after 20 s' })).toBe(
      '[typing while compiling, quiesce] on: threshold 100% outside load; 80 of 80 keys set aside (100.0%); counted 0 p95 NaN ms; unfiltered p95 70.0 ms; fallback yes (more than 30% set aside); asserted unfiltered p95 70.0 ms; Q1 timed out after 20 s',
    )
  })
})
