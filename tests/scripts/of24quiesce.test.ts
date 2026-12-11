import { describe, it, expect } from 'vitest'
import {
  QUIESCE_THRESHOLD, SETTLE_LEVEL, SETTLE_SAMPLES, FALLBACK_SHARE, MIN_COUNTED, QUIESCE_TARGET,
  quiesceWanted, outsideSeries, settledAt, judgeKeys, quiesceLine, psTimeUs, parsePs, treeOf, appTree, startPsSamples, shellUnderMain, quiesceVerdict, spikeReport, setAsideAt,
  type CpuRow, type WorkerSample, type PsSample,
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

describe('the app tree (LEAD 12-11: the terminal\'s shell and all its descendants are the app, never outside)', () => {
  it('psTimeUs reads ps TIME in every form, and NaN for anything else', () => {
    expect(['0:00.12', '12:34.56', '1:02:03.5', '2-01:00:00', '00:00:07'].map(psTimeUs)).toEqual([120_000, 754_560_000, 3_723_500_000, 176_400_000_000, 7_000_000])
    expect(['', 'x', '1:xx', '-1:00'].map(psTimeUs).every(Number.isNaN)).toBe(true)
  })

  it('parsePs keeps pid, parent and time, and drops a line that does not read as one', () => {
    expect(parsePs('  10     1   0:01.50\n   50    10   0:00.02\nPID PPID TIME\n 7 1\n 8 1 bad\n')).toEqual([
      { pid: 10, ppid: 1, us: 1_500_000 }, { pid: 50, ppid: 10, us: 20_000 },
    ])
  })

  it('treeOf is the roots present and every descendant, never anything beside them', () => {
    const procs = [{ pid: 1, ppid: 0, us: 0 }, { pid: 10, ppid: 1, us: 0 }, { pid: 50, ppid: 10, us: 0 }, { pid: 60, ppid: 50, us: 0 }, { pid: 61, ppid: 60, us: 0 }, { pid: 99, ppid: 1, us: 0 }, { pid: 5, ppid: 5, us: 0 }]
    expect([...treeOf(procs, [10, 404])].sort((x, y) => x - y)).toEqual([10, 50, 60, 61])
    expect([...treeOf(procs, [5])]).toEqual([5])
  })

  // Main 10 (Electron), its shell 50, the shell's child 60 (exits between 500 and 1000 and folds into 50), a prompt
  // hook that runs and exits between 1000 and 1500 (only seen folded into 50), a new child 70 at 1500, and 99 outside.
  const samples: PsSample[] = [
    { t: 0, procs: [{ pid: 10, ppid: 1, us: 0 }, { pid: 50, ppid: 10, us: 0 }, { pid: 60, ppid: 50, us: 0 }, { pid: 99, ppid: 1, us: 0 }] },
    { t: 500, procs: [{ pid: 10, ppid: 1, us: 200_000 }, { pid: 50, ppid: 10, us: 100_000 }, { pid: 60, ppid: 50, us: 50_000 }, { pid: 99, ppid: 1, us: 400_000 }] },
    { t: 1000, procs: [{ pid: 10, ppid: 1, us: 400_000 }, { pid: 50, ppid: 10, us: 270_000 }, { pid: 99, ppid: 1, us: 800_000 }] },
    { t: 1500, procs: [{ pid: 10, ppid: 1, us: 600_000 }, { pid: 50, ppid: 10, us: 300_000 }, { pid: 70, ppid: 50, us: 40_000 }, { pid: 99, ppid: 1, us: 1_200_000 }] },
  ]

  it('appTree counts the shell, its children while they run, an exited child once, and a prompt hook seen only folded', () => {
    const t = appTree(samples, [10, 50], new Set([10]))
    expect(t.whole).toEqual([[0, 0], [500, 350_000], [1000, 670_000], [1500, 940_000]])
    expect(t.outsideElectron).toEqual([[0, 0], [500, 150_000], [1000, 270_000], [1500, 340_000]])
  })

  it('appTree finds the shell from main alone too (it is main\'s descendant), and a reused pid starts afresh', () => {
    expect(appTree(samples, [10], new Set([10])).outsideElectron.at(-1)).toEqual([1500, 340_000])
    const reused: PsSample[] = [{ t: 0, procs: [{ pid: 50, ppid: 10, us: 900_000 }, { pid: 10, ppid: 1, us: 0 }] }, { t: 500, procs: [{ pid: 50, ppid: 1, us: 0 }, { pid: 10, ppid: 1, us: 0 }, { pid: 51, ppid: 10, us: 30_000 }] }]
    expect(appTree(reused, [10], new Set([10])).whole).toEqual([[0, 0], [500, 30_000]])
  })

  it('a shell burning CPU is the app\'s, not outside load: it can never get a key set aside', () => {
    // Machine 150%, Electron 50%, the shell tree 80%: outside is 20%, not 100%.
    const rows = [row(500, 150, 50), row(1000, 150, 50)]
    const tree = { whole: [], outsideElectron: [[0, 0], [1000, 800_000]] as WorkerSample[] }
    expect(outsideSeries(rows, [], tree).map((x) => Math.round(x.outside))).toEqual([20, 20])
    const busyShell = outsideSeries([row(250, 300, 50), row(500, 300, 50)], [], { whole: [], outsideElectron: [[0, 0], [500, 1_000_000]] })
    expect(busyShell.map((x) => Math.round(x.outside))).toEqual([50, 50])
    const keys = Array.from({ length: 80 }, (_, i) => ({ D: i < 40 ? 200 : 400, ms: 90 }))
    expect(judgeKeys(keys, busyShell).setAside).toBe(0)
  })

  it('where ps sees more of the app than getAppMetrics (a child main reaped), the larger measure is the app', () => {
    const tree = { whole: [[0, 0], [1000, 2_000_000]] as WorkerSample[], outsideElectron: [[0, 0], [1000, 800_000]] as WorkerSample[] }
    expect(outsideSeries([row(500, 150, 50)], [], tree).map((x) => Math.round(x.outside))).toEqual([-50])
  })
})

describe('startPsSamples', () => {
  it('samples one call at a time, leaves out a failed call, books every call\'s wall time, and stops', async () => {
    let n = 0
    const ps = startPsSamples(async () => { n++; await new Promise((r) => setTimeout(r, 5)); if (n === 2) throw new Error('ps failed'); return `${n} 1 0:00.0${n}` }, 20)
    await new Promise((r) => setTimeout(r, 120))
    await ps.stop()
    const calls = n
    await new Promise((r) => setTimeout(r, 60))
    expect(n).toBe(calls)
    expect(ps.walls.length).toBe(calls)
    expect(ps.samples.length).toBe(calls - 1)
    expect(ps.samples.map((x) => x.procs[0].pid)).not.toContain(2)
    expect(ps.samples[0].procs).toEqual([{ pid: 1, ppid: 1, us: 10_000 }])
    expect(ps.spentUs()).toBeGreaterThanOrEqual(calls * 4_000)
    expect(ps.samples.every((x, i) => i === 0 || x.t > ps.samples[i - 1].t)).toBe(true)
  })
})

describe('shell not found (LEAD 12-11): the quiesce is off, never outside load', () => {
  const under = { t: 0, procs: [{ pid: 10, ppid: 1, us: 0 }, { pid: 30, ppid: 10, us: 0 }, { pid: 50, ppid: 30, us: 0 }] }
  const elsewhere = { t: 500, procs: [{ pid: 10, ppid: 1, us: 0 }, { pid: 50, ppid: 1, us: 0 }] }
  const missing = { t: 1000, procs: [{ pid: 10, ppid: 1, us: 0 }] }

  it('finds the shell only when every sample has it under main', () => {
    expect(shellUnderMain([under], 10, 50)).toBe(true)
    expect(shellUnderMain([under, elsewhere], 10, 50)).toBe(false)
    expect(shellUnderMain([under, missing], 10, 50)).toBe(false)
    expect(shellUnderMain([], 10, 50)).toBe(false)
    expect(shellUnderMain([under], 10, 0)).toBe(false)
  })

  // 100 keys, 20 of them in a spike: found, the counted p95 (10) is asserted; not found, the unfiltered p95 (90).
  const keys = Array.from({ length: 100 }, (_, i) => ({ D: i < 20 ? 200 : 600, ms: i < 20 ? 90 : 10 }))
  const series = [{ start: 0, t: 500, outside: 400 }, { start: 500, t: 1000, outside: 0 }]
  const j = judgeKeys(keys, series)

  it('asserts the unfiltered p95 and says so when the shell is not found', () => {
    expect(j.asserted).toBe(10)
    expect(quiesceVerdict(j, { settled: 'at 0.5 s' }, true)).toEqual({ asserted: 10, line: quiesceLine(j, { settled: 'at 0.5 s' }) })
    expect(quiesceVerdict(j, { settled: 'at 0.5 s' }, false)).toEqual({
      asserted: 90,
      line: '[typing while compiling, quiesce] quiesce off: shell not found; nothing set aside; unfiltered p95 90.0 ms; asserted unfiltered p95 90.0 ms; Q1 at 0.5 s',
    })
  })
})

describe('spikeReport (diagnosis only)', () => {
  it('parsePs keeps a command with spaces', () => {
    expect(parsePs(' 7 1 0:01.00 /usr/libexec/mds stores\n')).toEqual([{ pid: 7, ppid: 1, us: 1_000_000, cmd: '/usr/libexec/mds stores' }])
  })

  it('names the busiest processes outside the app and the worker in the hot windows, and the worker\'s share', () => {
    const series = [{ start: 0, t: 500, outside: 150 }, { start: 500, t: 1000, outside: 20 }]
    const worker: WorkerSample[] = [[0, 0], [1000, 400_000]]
    const samples: PsSample[] = [
      { t: 0, procs: [{ pid: 10, ppid: 1, us: 0, cmd: '/x/Electron' }, { pid: 50, ppid: 10, us: 0, cmd: 'zsh' }, { pid: 20, ppid: 1, us: 0, cmd: '/usr/libexec/mds_stores' }, { pid: 30, ppid: 1, us: 0, cmd: 'node' }, { pid: 31, ppid: 30, us: 0, cmd: 'ps' }, { pid: 40, ppid: 1, us: 0, cmd: 'XProtect' }] },
      { t: 500, procs: [{ pid: 10, ppid: 1, us: 900_000, cmd: '/x/Electron' }, { pid: 50, ppid: 10, us: 300_000, cmd: 'zsh' }, { pid: 20, ppid: 1, us: 400_000, cmd: '/usr/libexec/mds_stores' }, { pid: 30, ppid: 1, us: 200_000, cmd: 'node' }, { pid: 40, ppid: 1, us: 100_000, cmd: 'XProtect' }] },
      { t: 1000, procs: [{ pid: 10, ppid: 1, us: 900_000 }, { pid: 20, ppid: 1, us: 900_000, cmd: '/usr/libexec/mds_stores' }] },
    ]
    const r = spikeReport(series, worker, samples, [10], 30)
    expect(r).toEqual({ windows: 1, of: 2, meanOutside: 150, workerPct: 40, procs: [{ name: 'mds_stores', pct: 80 }, { name: 'XProtect', pct: 20 }] })
    expect(setAsideAt(250, series)).toBe(true)
    expect(setAsideAt(750, series)).toBe(false)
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
