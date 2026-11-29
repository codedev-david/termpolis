// The stall canary of e2e/world-view.spec.ts test 5 (FLAKES TYPEFLAKE ruling, TF-1 to TF-3, TF-5, and the FLAKES R2
// typing-guard ruling, FT-1 and FT-2): its record read back, its idle calibration, its clock mapped onto the page's,
// a key left out only when a stall (an interval of max(15 ms, 2 x the calibration's p90) or more) overlaps its
// [keydown, echo] window, each key's residual (its echo less the union of the stalls over it), the guards that keep
// app lag from hiding behind it, and the memory record. The child process itself is run for real, as the spec runs it.
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  CALIBRATION_MS, CANARY_TICK_MS, STALL_GAP_MS, MAX_STALLED_SHARE, P99_KEPT_BUDGET_MS, RESIDUAL_BUDGET_MS,
  calibrated, clockOffset, coveredMs, hrNowMs, judgeSamples, memoryDeps, memoryReader, memorySummary, parseCanary,
  parseProcMem, parseVmStat, quantile, stallReport, stallThreshold, stallsOf, startCanary, startMemoryWatch,
  stalledMessage,
} from '../../e2e/helpers/stallCanary'
import type { CanaryRecord, MemSample, Stall } from '../../e2e/helpers/stallCanary'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
const scratch = (): string => { const d = mkdtempSync(join(tmpdir(), 'canary-')); dirs.push(d); return d }

describe('the ruling\'s numbers', () => {
  it('ticks every 5 ms, calibrates 1 s, a stall is never under 15 ms, at most 10% left out, residual and kept p99 under 150 ms', () => {
    expect([CANARY_TICK_MS, CALIBRATION_MS, STALL_GAP_MS, MAX_STALLED_SHARE, RESIDUAL_BUDGET_MS, P99_KEPT_BUDGET_MS])
      .toEqual([5, 1000, 15, 0.1, 150, 150])
  })
})

describe('parseCanary', () => {
  it('reads the start, each late tick and the end, in hrtime ms', () => {
    const rec = parseCanary('start 1000000000\nlate 1005000000 1025500000\nlate 1100000000 1108000000\nend 2000000000 190 5.1\n')
    expect(rec).toEqual({ start: 1000, end: 2000, ticks: 190, stepMs: 5.1, late: [[1005, 1025.5], [1100, 1108]], calib: null })
  })

  it('reads the calibration line: when it ended, its ticks and its p90 interval (FT-2)', () => {
    const rec = parseCanary('start 1000000000\ncalib 2100000000 210 5.3\nend 3000000000 400 5.1\n') as CanaryRecord
    expect(rec.calib).toEqual({ at: 2100, ticks: 210, p90: 5.3 })
  })

  it('keeps the hrtime of a machine up for years (past 2^53 ns) exact to the microsecond', () => {
    const rec = parseCanary('start 100000000000000123\nend 100000000000001123 1 5\n') as CanaryRecord
    expect(rec.end - rec.start).toBeCloseTo(0.001, 4)
  })

  it('gives null for a record with no start or no end (the canary never ran, or was killed before it wrote it)', () => {
    expect(parseCanary('')).toBeNull()
    expect(parseCanary('start 1000000\nlate 1000000 30000000\n')).toBeNull()
    expect(parseCanary('end 2000000 3 5\n')).toBeNull()
  })

  it('skips a line it does not know and a half-written last line', () => {
    expect(parseCanary('start 1000000\nstart\nnoise\nlate 3000000\ncalib 5000000 3\nend 1 2\nend 9000000 2 5\nlate 4')).toEqual({ start: 1, end: 9, ticks: 2, stepMs: 5, late: [], calib: null })
  })
})

describe('clockOffset', () => {
  it('takes the pair with the shortest round trip, the page read at its middle', () => {
    const got = clockOffset([
      { before: 100, page: 10, after: 120 },
      { before: 200, page: 98, after: 202 },
      { before: 300, page: 190, after: 330 },
    ])
    expect(got).toEqual({ offset: 103, rtt: 2 })
  })

  it('throws with no pair at all', () => {
    expect(() => clockOffset([])).toThrow(/no clock pairs/)
  })
})

describe('stallThreshold and calibrated (FT-2)', () => {
  it('is twice the calibration\'s p90 interval, never under 15 ms', () => {
    expect(stallThreshold({ at: 0, ticks: 200, p90: 5.4 })).toBe(15)
    expect(stallThreshold({ at: 0, ticks: 200, p90: 7.5 })).toBe(15)
    expect(stallThreshold({ at: 0, ticks: 200, p90: 9 })).toBe(18)
    // Windows' timer: a 5 ms interval wakes on the OS's 15.6 ms step.
    expect(stallThreshold({ at: 0, ticks: 64, p90: 15.6 })).toBeCloseTo(31.2, 6)
  })

  const rec = (calib: CanaryRecord['calib']): CanaryRecord => ({ start: 1000, end: 9000, ticks: 900, stepMs: 5, late: [], calib })

  it('holds only for a calibration of at least 1 s with ticks in it', () => {
    expect(calibrated(rec({ at: 2000, ticks: 190, p90: 5.2 }))).toBe(true)
    expect(calibrated(rec({ at: 1999, ticks: 190, p90: 5.2 }))).toBe(false)
    expect(calibrated(rec({ at: 2500, ticks: 0, p90: 0 }))).toBe(false)
    expect(calibrated(rec(null))).toBe(false)
    expect(calibrated(null)).toBe(false)
  })
})

describe('stallsOf', () => {
  const rec = (late: Array<[number, number]>): CanaryRecord => ({ start: 0, end: 10_000, ticks: 100, stepMs: 5, late, calib: null })

  it('maps each interval at or over the threshold onto the page clock, at its whole length, and drops the shorter ones', () => {
    expect(stallsOf(rec([[1000, 1014.9], [2000, 2015], [3000, 3040]]), 900, 15)).toEqual([
      { start: 1100, end: 1115, ms: 15 },
      { start: 2100, end: 2140, ms: 40 },
    ])
  })

  it('on Windows\' 15.6 ms timer, a single tick or one a little late is no stall; a missed tick (two steps) is', () => {
    // Calibrated at idle on a 15.6 ms step: p90 15.6, threshold 31.2. TF soak 46194564599 counted single ticks of
    // about 17 ms as stalls (28 of them, 9 of 76 keys left out); under FT-2 none of these is.
    const threshold = stallThreshold({ at: 0, ticks: 64, p90: 15.6 })
    const got = stallsOf(rec([[0, 15.6], [100, 117], [200, 225], [300, 332], [400, 446.8]]), 0, threshold)
    expect(got.map((g) => g.start)).toEqual([300, 400])
  })
})

describe('quantile', () => {
  it('is the value at ceil(n * p) of the sorted values, as the spec has always computed its p95', () => {
    const v = Array.from({ length: 100 }, (_, i) => i + 1)
    expect([quantile(v, 0.95), quantile(v, 0.99), quantile(v, 0.5), quantile([7], 0.95)]).toEqual([95, 99, 50, 7])
  })

  it('is NaN with no values', () => {
    expect(quantile([], 0.95)).toBeNaN()
  })
})

describe('coveredMs (FT-1)', () => {
  const gap = (start: number, end: number): Stall => ({ start, end, ms: end - start })

  it('is the length of the union of the stalls, not the sum of their lengths', () => {
    // Two overlapping stalls over [10, 70]: the union is 60 ms; a sum would say 80.
    expect(coveredMs(0, 100, [gap(10, 50), gap(30, 70)])).toBe(60)
    // One inside another counts once.
    expect(coveredMs(0, 100, [gap(10, 90), gap(20, 30)])).toBe(80)
    // Apart, both count, in any order.
    expect(coveredMs(0, 100, [gap(60, 70), gap(10, 20)])).toBe(20)
    // Touching ends join without a seam.
    expect(coveredMs(0, 100, [gap(10, 20), gap(20, 30)])).toBe(20)
  })

  it('clips each stall to the key\'s [keydown, echo] window', () => {
    expect(coveredMs(0, 100, [gap(-50, 30)])).toBe(30)
    expect(coveredMs(0, 100, [gap(90, 200)])).toBe(10)
    expect(coveredMs(0, 100, [gap(-10, 110)])).toBe(100)
    expect(coveredMs(0, 100, [gap(-30, -10), gap(100, 120)])).toBe(0)
    expect(coveredMs(0, 100, [])).toBe(0)
  })
})

describe('judgeSamples', () => {
  const keys = (ms: number[]): { down: number; echo: number }[] => ms.map((m, i) => ({ down: i * 100, echo: i * 100 + m }))
  const gap = (start: number, end: number): Stall => ({ start, end, ms: end - start })

  it('leaves out a key only when a stall overlaps its [keydown, echo] window, and counts a slow echo with no stall', () => {
    const v = judgeSamples(keys([10, 80, 90, 20]), [gap(110, 150), gap(240, 260), gap(395, 399)], 50)
    // Key 1 [100, 180] overlaps the first stall: left out. Key 2 [200, 290] overlaps the second. Key 3 [300, 320]
    // has none (the third stall ends before it). So the kept keys are 10 and 20.
    expect(v.excluded.map((x) => x.index)).toEqual([1, 2])
    expect(v.excluded[0]).toEqual({ index: 1, ms: 80, residual: 40, gaps: [gap(110, 150)] })
    expect(v.excluded[1].residual).toBe(70)
    expect(v.kept).toEqual([10, 20])
    expect(v.n).toBe(4)
    expect(v.p95).toBe(20)
    expect(v.p99).toBe(20)
    expect(v.worst).toEqual({ index: 2, ms: 90, residual: 70 })
    expect(v.slow).toBe(2)
    expect(v.slowCovered).toBe(2)
    expect(v.stalledTooOften).toBe(true)
  })

  it('counts a slow key a stall merely touches at its edge as covered by none (open intervals)', () => {
    const v = judgeSamples(keys([60]), [gap(-20, 0), gap(60, 80)], 50)
    expect(v.excluded).toEqual([])
    expect(v.kept).toEqual([60])
    expect([v.slow, v.slowCovered]).toEqual([1, 0])
    expect(v.worst).toEqual({ index: 0, ms: 60, residual: 60 })
  })

  it('allows exactly 10% left out and no more', () => {
    const ten = keys(Array.from({ length: 10 }, () => 10))
    expect(judgeSamples(ten, [gap(1, 5)], 50).stalledTooOften).toBe(false)
    expect(judgeSamples(ten, [gap(1, 5), gap(101, 105)], 50).stalledTooOften).toBe(true)
  })

  it('a left-out key is not free: its residual is its echo less the union of the stalls over it (macOS soak 46205031618)', () => {
    // Key 13 there: a 191.4 ms echo under stalls of 53.7, 19.0 and 23.5 ms leaves about 95 ms the machine did not
    // explain, under 150. Key 57: 195.0 ms under 85.1 and 104.6 ms back to back leaves about 5 ms.
    const ms = Array.from({ length: 96 }, () => 12)
    ms[13] = 191.4
    const down13 = 1300
    const v = judgeSamples(keys(ms), [gap(down13 + 10, down13 + 63.7), gap(down13 + 63.7, down13 + 82.7), gap(down13 + 140, down13 + 163.5)], 50)
    expect(v.excluded.map((x) => x.index)).toEqual([13])
    expect(v.excluded[0].residual).toBeCloseTo(191.4 - 96.2, 6)
    expect(v.worst?.index).toBe(13)
    expect(v.worst?.residual).toBeLessThan(RESIDUAL_BUDGET_MS)
    expect(v.p99).toBe(12)
  })

  it('an echo the app made slow with no stall over it keeps its whole time as its residual, and counts in the p99', () => {
    const ms = Array.from({ length: 100 }, () => 10)
    ms[40] = 191
    const v = judgeSamples(keys(ms), [], 50)
    expect(v.worst).toEqual({ index: 40, ms: 191, residual: 191 })
    expect(v.worst?.residual).toBeGreaterThanOrEqual(RESIDUAL_BUDGET_MS)
    ms[41] = 191
    expect(judgeSamples(keys(ms), [], 50).p99).toBe(191)
  })

  it('subtracts a stall once even when two overlap it, so overlapping gaps cannot excuse app time', () => {
    // A 200 ms echo under two stalls covering the same 40 ms: residual 160 (over budget), not 120 as a sum would give.
    const v = judgeSamples([{ down: 0, echo: 200 }], [gap(10, 50), gap(10, 50)], 50)
    expect(v.excluded[0].residual).toBe(160)
  })

  it('handles no keys at all', () => {
    const v = judgeSamples([], [], 50)
    expect([v.n, v.kept.length, v.excluded.length, v.slow, v.stalledTooOften, v.worst]).toEqual([0, 0, 0, 0, false, null])
    expect(v.p95).toBeNaN()
    expect(v.p99).toBeNaN()
  })
})

describe('stalledMessage and stallReport', () => {
  it('says the ruling\'s words', () => {
    expect(stalledMessage(7, 60)).toBe('the runner stalled for 7 of 60 keys')
  })

  const rec: CanaryRecord = { start: 0, end: 9000, ticks: 1500, stepMs: 5.1, late: [], calib: { at: 1200, ticks: 230, p90: 5.4 } }

  it('reports the calibration and threshold, the stalls over the typing, the keys left out with their stalls and residuals, and the slow keys covered', () => {
    const g1: Stall = { start: 110, end: 150, ms: 40 }
    const g2: Stall = { start: 5000, end: 5020, ms: 20 }
    const v = judgeSamples([{ down: 100, echo: 180 }, { down: 200, echo: 260 }, { down: 300, echo: 310 }], [g1, g2], 50)
    const text = stallReport(v, [g1, g2], { start: 0, end: 1000 }, 50, rec)
    expect(text).toBe('canary: calibrated 1200 ms at idle, 230 ticks, p90 interval 5.4 ms, stall threshold 15.0 ms; 1 stall over the typing (longest 40.0 ms); left out 1 of 3 keys [key 0 80.0 ms under 110-150 (40.0 ms), residual 40.0 ms]; slow keys (echo 50 ms or more) 2, 1 under a stall; p95 of the kept keys 60.0 ms, p99 of the kept keys 60.0 ms; worst residual 60.0 ms (key 1)')
  })

  it('says so when no stall fell over the typing, and when the canary never calibrated', () => {
    const v = judgeSamples([{ down: 0, echo: 10 }], [], 50)
    expect(stallReport(v, [], { start: 0, end: 100 }, 50, { ...rec, calib: null })).toBe('canary: no calibration, stall threshold 15.0 ms; no stall over the typing; left out 0 of 1 keys; slow keys (echo 50 ms or more) 0, 0 under a stall; p95 of the kept keys 10.0 ms, p99 of the kept keys 10.0 ms; worst residual 10.0 ms (key 0)')
    expect(stallReport(judgeSamples([], [], 50), [], { start: 0, end: 100 }, 50, rec)).toContain('worst residual none')
  })

  it('names the Windows threshold', () => {
    const v = judgeSamples([{ down: 0, echo: 10 }], [], 50)
    expect(stallReport(v, [], { start: 0, end: 100 }, 50, { ...rec, calib: { at: 1100, ticks: 64, p90: 15.6 } })).toContain('p90 interval 15.6 ms, stall threshold 31.2 ms')
  })

  it('lists at most 12 left-out keys and counts the rest', () => {
    const keys = Array.from({ length: 14 }, (_, i) => ({ down: i * 100, echo: i * 100 + 30 }))
    const gaps = keys.map((k) => ({ start: k.down + 1, end: k.down + 20, ms: 19 }))
    const text = stallReport(judgeSamples(keys, gaps, 50), gaps, { start: 0, end: 2000 }, 50, rec)
    expect(text).toContain('14 stalls over the typing')
    expect(text).toContain('key 11 30.0 ms under')
    expect(text).not.toContain('key 12 30.0 ms')
    expect(text).toContain('and 2 more]')
  })
})

describe('hrNowMs', () => {
  it('is process.hrtime in ms, the clock the canary stamps with', () => {
    const a = Number(process.hrtime.bigint() / 1000n) / 1000
    const b = hrNowMs()
    const c = Number(process.hrtime.bigint() / 1000n) / 1000
    expect(b).toBeGreaterThanOrEqual(a)
    expect(b).toBeLessThanOrEqual(c)
  })
})

/** Waits (up to 20 s, for a loaded machine) until the canary wrote its first line: a child's start is not timed. */
const started = async (file: string): Promise<void> => {
  const until = Date.now() + 20_000
  while (Date.now() < until) {
    try {
      if (readFileSync(file, 'utf8').startsWith('start ')) return
    } catch {
      // not written yet
    }
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('the canary never started')
}

describe('startCanary (the real child process)', () => {
  it('ticks while it runs and writes its record when told to stop', async () => {
    const file = join(scratch(), 'canary.txt')
    const before = hrNowMs()
    const c = startCanary(file)
    await started(file)
    await new Promise((r) => setTimeout(r, 200))
    const rec = await c.stop()
    const after = hrNowMs()
    expect(rec).not.toBeNull()
    const got = rec as CanaryRecord
    // Its clock is this process's: the record falls inside the time this test ran it.
    expect(got.start).toBeGreaterThanOrEqual(before)
    expect(got.end).toBeLessThanOrEqual(after)
    expect(got.ticks).toBeGreaterThan(0)
    expect(got.stepMs).toBeGreaterThanOrEqual(CANARY_TICK_MS - 1)
    for (const [a, b] of got.late) expect(b).toBeGreaterThan(a)
    expect(got.calib).toBeNull()
  })

  it('calibrates when told: the p90 of its intervals since it started, written once (FT-2)', async () => {
    const file = join(scratch(), 'canary.txt')
    const c = startCanary(file)
    await started(file)
    await new Promise((r) => setTimeout(r, 300))
    c.calibrate()
    await expect.poll(() => readFileSync(file, 'utf8').includes('\ncalib '), { timeout: 5_000 }).toBe(true)
    c.calibrate()
    await new Promise((r) => setTimeout(r, 100))
    const rec = await c.stop() as CanaryRecord
    expect(readFileSync(file, 'utf8').match(/\ncalib /g)).toHaveLength(1)
    const cal = rec.calib as NonNullable<CanaryRecord['calib']>
    expect(cal.ticks).toBeGreaterThan(0)
    expect(cal.ticks).toBeLessThanOrEqual(rec.ticks)
    expect(cal.p90).toBeGreaterThanOrEqual(CANARY_TICK_MS - 1)
    expect(cal.at).toBeGreaterThan(rec.start)
    expect(cal.at).toBeLessThan(rec.end)
  })

  it('gives null when the record cannot be read (its folder is gone)', async () => {
    const c = startCanary(join(scratch(), 'missing', 'canary.txt'))
    expect(await c.stop()).toBeNull()
  })

  it('gives null when the node to run is not there', async () => {
    const c = startCanary(join(scratch(), 'canary.txt'), { node: join(scratch(), 'no-such-node') })
    expect(await c.stop()).toBeNull()
  })

  it('kills a canary that does not stop when told, and gives null for its unfinished record', async () => {
    const file = join(scratch(), 'canary.txt')
    const c = startCanary(file, { script: "require('fs').writeFileSync(process.argv[1], 'start 1\\n'); setInterval(() => {}, 1000); process.stdin.resume(); process.stdin.on('end', () => {})", stopWaitMs: 300 })
    await started(file)
    const at = Date.now()
    expect(await c.stop()).toBeNull()
    expect(Date.now() - at).toBeLessThan(4_000)
    expect(readFileSync(file, 'utf8')).toBe('start 1\n')
  })

  it('a second stop gives the same record and starts nothing new', async () => {
    const file = join(scratch(), 'canary.txt')
    const c = startCanary(file)
    await new Promise((r) => setTimeout(r, 100))
    const a = await c.stop()
    expect(await c.stop()).toEqual(a)
    c.calibrate() // after stop: its stdin is closed, and nothing throws
  })
})

const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                5000.
Pages active:                             90000.
Pages inactive:                           80000.
Pages speculative:                         1000.
Pages occupied by compressor:              2000.
Pageins:                                 123456.
Pageouts:                                    12.
Swapins:                                      3.
Swapouts:                                     4.
`

describe('parseVmStat (macOS)', () => {
  it('reads free memory (free plus speculative pages), the compressor and the paging counters', () => {
    expect(parseVmStat(VM_STAT)).toEqual({ freeMb: (6000 * 16384) / 1048576, compressedMb: (2000 * 16384) / 1048576, pageins: 123456, pageouts: 12, swapins: 3, swapouts: 4 })
  })

  it('takes 4096-byte pages when the header has no size, and leaves out a counter it lacks', () => {
    expect(parseVmStat('Pages free: 256.\n')).toEqual({ freeMb: 1 })
    expect(parseVmStat('Pageouts: 2.\n')).toEqual({ pageouts: 2 })
  })
})

describe('parseProcMem (Linux)', () => {
  it('reads MemAvailable and the swap and major-fault counters', () => {
    const meminfo = 'MemTotal:       16000000 kB\nMemAvailable:    8192000 kB\nSwapFree: 0 kB\n'
    const vmstat = 'pgpgin 10\npswpin 5\npswpout 6\npgmajfault 77\n'
    expect(parseProcMem(meminfo, vmstat)).toEqual({ freeMb: 8000, swapins: 5, swapouts: 6, majorFaults: 77 })
  })

  it('leaves out what is not there', () => {
    expect(parseProcMem('', '')).toEqual({})
  })
})

describe('memoryReader', () => {
  it('runs vm_stat on macOS', async () => {
    const calls: string[] = []
    const read = memoryReader('darwin', { run: async (cmd) => { calls.push(cmd); return VM_STAT }, readText: async () => '', freeMb: () => 1 })
    expect((await read()).swapouts).toBe(4)
    expect(calls).toEqual(['vm_stat'])
  })

  it('reads /proc/meminfo and /proc/vmstat on Linux', async () => {
    const paths: string[] = []
    const read = memoryReader('linux', { run: async () => '', readText: async (p) => { paths.push(p); return p.endsWith('meminfo') ? 'MemAvailable: 1024 kB\n' : 'pswpout 2\n' }, freeMb: () => 1 })
    expect(await read()).toEqual({ freeMb: 1, swapouts: 2 })
    expect(paths.sort()).toEqual(['/proc/meminfo', '/proc/vmstat'])
  })

  it('takes only free memory elsewhere (Windows), with no process started', async () => {
    const read = memoryReader('win32', { run: async () => { throw new Error('no') }, readText: async () => { throw new Error('no') }, freeMb: () => 2048 })
    expect(await read()).toEqual({ freeMb: 2048 })
  })

  it('reads the real machine by default', async () => {
    const got = await memoryReader(process.platform)()
    expect(got.freeMb).toBeGreaterThan(0)
  })

  it('by default runs a command for its output, reads a file as text and takes the OS\'s free memory', async () => {
    expect(await memoryDeps.run(process.execPath, ['-e', 'process.stdout.write("ok")'])).toBe('ok')
    const file = join(scratch(), 'm.txt')
    writeFileSync(file, 'MemAvailable: 1 kB\n')
    expect(await memoryDeps.readText(file)).toBe('MemAvailable: 1 kB\n')
    expect(memoryDeps.freeMb()).toBeGreaterThan(0)
    await expect(memoryDeps.run(join(scratch(), 'no-such-command'))).rejects.toThrow()
  })
})

describe('startMemoryWatch', () => {
  it('samples on its interval, one read at a time, and keeps a read that fails out of the record', async () => {
    let n = 0
    let inFlight = 0
    let most = 0
    const w = startMemoryWatch(async () => {
      inFlight++
      most = Math.max(most, inFlight)
      await new Promise((r) => setTimeout(r, 15))
      inFlight--
      if (++n === 2) throw new Error('vm_stat failed')
      return { freeMb: 100 - n }
    }, 5)
    await new Promise((r) => setTimeout(r, 120))
    const got = w.stop()
    expect(most).toBe(1)
    expect(got.length).toBeGreaterThanOrEqual(2)
    expect(got.every((s) => s.freeMb !== 98)).toBe(true)
    expect(got[0].t).toBeGreaterThan(0)
    const len = got.length
    await new Promise((r) => setTimeout(r, 40))
    expect(w.stop().length).toBe(len)
  })
})

describe('startMemoryWatch after stop', () => {
  it('drops a read that ends after stop()', async () => {
    let finish: (x: { freeMb: number }) => void = () => {}
    const w = startMemoryWatch(() => new Promise((r) => { finish = r }), 5)
    await new Promise((r) => setTimeout(r, 30))
    expect(w.stop()).toEqual([])
    finish({ freeMb: 1 })
    await new Promise((r) => setTimeout(r, 10))
    expect(w.stop()).toEqual([])
  })
})

describe('memorySummary', () => {
  const s = (t: number, x: Partial<MemSample>): MemSample => ({ t, freeMb: 0, ...x })

  it('gives the least and most free memory and each counter\'s growth over the window', () => {
    const got = memorySummary([
      s(0, { freeMb: 900, pageins: 10, pageouts: 0, swapins: 1, swapouts: 2, compressedMb: 50 }),
      s(10, { freeMb: 500, pageins: 40, pageouts: 0, swapins: 1, swapouts: 2, compressedMb: 70 }),
      s(20, { freeMb: 700, pageins: 45, pageouts: 0, swapins: 1, swapouts: 2, compressedMb: 60 }),
      s(99, { freeMb: 1, pageins: 1000 }),
      s(-1, { freeMb: 1 }),
    ], { start: 0, end: 20 })
    expect(got).toBe('memory over the typing: 3 samples, free 500 to 900 MB, compressor 50 to 70 MB, pageins +35, pageouts +0, swapins +0, swapouts +0')
  })

  it('names the Linux major faults, and says when nothing was sampled', () => {
    expect(memorySummary([s(0, { freeMb: 10, majorFaults: 3 }), s(1, { freeMb: 12, majorFaults: 9 })], { start: 0, end: 1 })).toBe('memory over the typing: 2 samples, free 10 to 12 MB, major faults +6')
    expect(memorySummary([], { start: 0, end: 1 })).toBe('memory over the typing: no samples')
  })
})

describe('the canary record on disk', () => {
  it('is what parseCanary reads (a record written by hand as the child writes it)', () => {
    const file = join(scratch(), 'c.txt')
    writeFileSync(file, 'start 5000000\nlate 6000000 30000000\ncalib 1100000000 200 5.0\nend 1900000000 10 5.0\n')
    const rec = parseCanary(readFileSync(file, 'utf8')) as CanaryRecord
    expect(calibrated(rec)).toBe(true)
    expect(stallsOf(rec, 0, stallThreshold(rec.calib as NonNullable<CanaryRecord['calib']>))).toEqual([{ start: 6, end: 30, ms: 24 }])
  })
})
