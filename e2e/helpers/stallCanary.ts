/**
 * The stall canary of e2e/world-view.spec.ts test 5 (FLAKES TYPEFLAKE ruling, signoff-decisions.md, TF-1 to TF-3
 * and TF-5, and the FLAKES R2 typing-guard ruling, FT-1 and FT-2). The test measures what the app does to typing; a
 * runner whose every thread stops at once (a virtual machine's host taking its cores, paging) is not the app. So a
 * plain Node child process, outside the app, asks for a tick every 5 ms and writes down each tick that came late, as
 * a [start, end] interval in process.hrtime, the system's monotonic clock (the same clock in every process on the
 * machine). The spec maps that clock onto the page's performance.now(), the clock its keys are stamped with.
 *
 * FT-2: before the first key the canary calibrates for at least 1 s at idle, and a stall is an interval of
 * max(15 ms, 2 x the calibration's p90 interval) or more. On Windows a Node timer wakes on the OS's 15.6 ms step
 * whatever it asked for, so its p90 is about 15.6 ms and only a missed wake (31.2 ms or more) is a stall; a single
 * tick, or one a little late, is not. The calibration's p90 and the threshold are in the report of every run.
 *
 * FT-1: a key a stall overlaps is left out of the p95 and the p99, but it is not free. Its residual is its echo time
 * less the length of the union of the stalls over its [keydown, echo] window, each clipped to that window, so the
 * same stalled time is never subtracted twice. Every key's residual, kept or left out, must stay under 150 ms; at
 * most 10% of the keys may be left out; and the p95 (under 50 ms) and p99 (under 150 ms) are of the kept keys.
 *
 * The memory record (TF-5) is for the report only: free memory and the paging counters over the typing (vm_stat on
 * macOS, /proc on Linux, only free memory on Windows), so paging is ruled in or out as the cause of a stall.
 */
import { execFile, spawn } from 'child_process'
import fs from 'fs'
import os from 'os'

/** The tick the canary asks for. */
export const CANARY_TICK_MS = 5
/** A tick this late or later is written down (the 5 ms asked plus 2 ms of slack); shorter ones are only counted. */
export const CANARY_LATE_MS = 7
/** The least idle time the canary calibrates for before the first key (FT-2). */
export const CALIBRATION_MS = 1000
/** The shortest a stall can be, whatever the calibration says (FT-2). */
export const STALL_GAP_MS = 15
/** The most keys that may be left out; more fails the test ("the runner stalled for N of M keys"). */
export const MAX_STALLED_SHARE = 0.1
/** Every key's residual (its echo less the stalled time over it) must stay under this (FT-1). */
export const RESIDUAL_BUDGET_MS = 150
/** The p99 of the kept keys must stay under this (FT-1). */
export const P99_KEPT_BUDGET_MS = 150

/**
 * The canary: `node -e CANARY_SCRIPT <file>`. It writes `start <ns>`, then `late <ns> <ns>` for each tick 7 ms or
 * more after the one before; the first time a line `calib` reaches its stdin, `calib <ns> <ticks> <p90 interval in
 * ms>` over every tick since it started (its calibration, FT-2); and when its stdin closes, `end <ns> <ticks> <median
 * interval in ms>`. Late ticks are kept in memory and written every 250 ms, so a write never sits between two ticks
 * it times.
 */
export const CANARY_SCRIPT = `
const fs = require('fs')
const fd = fs.openSync(process.argv[1], 'w')
const hist = new Uint32Array(1001)
let ticks = 0
let buf = ''
let last = process.hrtime.bigint()
fs.writeSync(fd, 'start ' + last + '\\n')
const tick = setInterval(() => {
  const now = process.hrtime.bigint()
  const ms = Number(now - last) / 1e6
  hist[Math.min(1000, Math.round(ms * 10))]++
  ticks++
  if (ms >= ${CANARY_LATE_MS}) buf += 'late ' + last + ' ' + now + '\\n'
  last = now
}, ${CANARY_TICK_MS})
const flush = setInterval(() => { if (buf) { fs.writeSync(fd, buf); buf = '' } }, 250)
const upTo = (share) => {
  let k = 0
  let seen = 0
  while (k < hist.length && seen < share * ticks) seen += hist[k++]
  return Math.max(0, k - 1) / 10
}
let done = false
let calibrated = false
const stop = () => {
  if (done) return
  done = true
  clearInterval(tick)
  clearInterval(flush)
  fs.writeSync(fd, buf + 'end ' + process.hrtime.bigint() + ' ' + ticks + ' ' + upTo(0.5) + '\\n')
  fs.closeSync(fd)
  process.exit(0)
}
process.stdin.on('data', (d) => {
  if (calibrated || done || !String(d).includes('calib')) return
  calibrated = true
  fs.writeSync(fd, buf + 'calib ' + process.hrtime.bigint() + ' ' + ticks + ' ' + upTo(0.9) + '\\n')
  buf = ''
})
process.stdin.on('end', stop)
process.stdin.on('close', stop)
process.stdin.resume()
`

/** process.hrtime in ms, to the microsecond: the canary's clock, here. */
export const hrNowMs = (): number => Number(process.hrtime.bigint() / 1000n) / 1000

/** Swallows an error nobody needs: a closed canary's stdin, a failed memory read (left out of the record). */
const ignore = (): void => {}

const nsToMs = (ns: string): number => Number(BigInt(ns) / 1000n) / 1000

/** The canary's calibration: when it ended (hrtime ms), its ticks, and the p90 of their intervals. */
export interface Calibration { at: number; ticks: number; p90: number }

/** What the canary wrote, in hrtime ms; `calib` is null when it was never told to calibrate. */
export interface CanaryRecord {
  start: number; end: number; ticks: number; stepMs: number; late: Array<[number, number]>; calib: Calibration | null
}

/** Reads the canary's file; null when its start or end line is missing (it never ran, or was killed first). */
export function parseCanary(text: string): CanaryRecord | null {
  let start: number | null = null
  let end: { at: number; ticks: number; stepMs: number } | null = null
  const late: Array<[number, number]> = []
  let calib: Calibration | null = null
  for (const line of text.split('\n')) {
    const f = line.trim().split(/\s+/)
    if (f[0] === 'start' && f.length === 2) start = nsToMs(f[1])
    else if (f[0] === 'late' && f.length === 3) late.push([nsToMs(f[1]), nsToMs(f[2])])
    else if (f[0] === 'calib' && f.length === 4) calib = { at: nsToMs(f[1]), ticks: Number(f[2]), p90: Number(f[3]) }
    else if (f[0] === 'end' && f.length === 4) end = { at: nsToMs(f[1]), ticks: Number(f[2]), stepMs: Number(f[3]) }
  }
  return start === null || end === null ? null : { start, end: end.at, ticks: end.ticks, stepMs: end.stepMs, late, calib }
}

/**
 * Starts the canary writing to `file`; `calibrate()` ends its calibration (once; after `stop()` it does nothing);
 * `stop()` closes its stdin, waits up to `stopWaitMs` for it to write its end (then kills it), and reads the record.
 * `node` and `script` are the canary's own unless a test gives others.
 */
export function startCanary(
  file: string,
  opts: { node?: string; script?: string; stopWaitMs?: number } = {},
): { calibrate: () => void; stop: () => Promise<CanaryRecord | null> } {
  const { node = process.execPath, script = CANARY_SCRIPT, stopWaitMs = 5_000 } = opts
  const child = spawn(node, ['-e', script, file], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true })
  const stdin = child.stdin as NodeJS.WritableStream
  const exited = new Promise<void>((resolve) => { child.once('exit', () => resolve()); child.once('error', () => resolve()) })
  stdin.on('error', ignore)
  let stopped: Promise<CanaryRecord | null> | null = null
  const stop = async (): Promise<CanaryRecord | null> => {
    stdin.end()
    let timer: NodeJS.Timeout | undefined
    await Promise.race([exited, new Promise<void>((resolve) => { timer = setTimeout(() => { child.kill(); resolve() }, stopWaitMs) })])
    clearTimeout(timer)
    try {
      return parseCanary(await fs.promises.readFile(file, 'utf8'))
    } catch {
      return null
    }
  }
  return {
    calibrate: () => { if (!stopped) stdin.write('calib\n') },
    stop: () => (stopped ??= stop()),
  }
}

/** One read of the page's performance.now(), between two of hrNowMs(). */
export interface ClockPair { before: number; page: number; after: number }

/** hrtime ms less page ms, from the pair with the shortest round trip (the page read at its middle). */
export function clockOffset(pairs: ClockPair[]): { offset: number; rtt: number } {
  if (!pairs.length) throw new Error('no clock pairs to map the canary onto the page')
  const best = pairs.reduce((a, p) => (p.after - p.before < a.after - a.before ? p : a))
  return { offset: (best.before + best.after) / 2 - best.page, rtt: best.after - best.before }
}

/** The stall threshold (FT-2): twice the calibration's p90 interval, never under STALL_GAP_MS. */
export const stallThreshold = (calib: Calibration): number => Math.max(STALL_GAP_MS, 2 * calib.p90)

/** The canary calibrated for at least CALIBRATION_MS after it started, and counted ticks while it did. */
export const calibrated = (rec: CanaryRecord | null): boolean =>
  !!rec?.calib && rec.calib.ticks > 0 && rec.calib.at - rec.start >= CALIBRATION_MS

/** An interval of the threshold or more, on the page clock; `ms` is its whole length. */
export interface Stall { start: number; end: number; ms: number }

/** The record's intervals of `thresholdMs` or more, mapped onto the page clock (page = hrtime - offset). */
export function stallsOf(rec: CanaryRecord, offset: number, thresholdMs: number): Stall[] {
  return rec.late
    .map(([a, b]) => ({ start: a - offset, end: b - offset, ms: b - a }))
    .filter((g) => g.ms >= thresholdMs)
}

/** The length of the union of the stalls, each clipped to [down, echo] (FT-1): stalled time counted once. */
export function coveredMs(down: number, echo: number, stalls: Stall[]): number {
  const parts = stalls
    .map((g) => [Math.max(down, g.start), Math.min(echo, g.end)])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0])
  let total = 0
  let reach = -Infinity
  for (const [a, b] of parts) {
    if (b <= reach) continue
    total += b - Math.max(a, reach)
    reach = b
  }
  return total
}

/** The value at ceil(n * p) of `sorted` (ascending), as the spec has always taken its p95; NaN with none. */
export function quantile(sorted: number[], p: number): number {
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] : NaN
}

/** One key: its keydown and its echo, on the page clock. */
export interface Sample { down: number; echo: number }

export interface Verdict {
  /** Every key. */
  n: number
  /** The kept keys' echo times, ascending. */
  kept: number[]
  /** The keys left out, each with the stalls over it and its residual. */
  excluded: { index: number; ms: number; residual: number; gaps: Stall[] }[]
  /** The p95 of the kept keys: the budget's number. */
  p95: number
  /** The p99 of the kept keys. */
  p99: number
  /** The key with the largest residual (its echo less the union of the stalls over it), kept or left out. */
  worst: { index: number; ms: number; residual: number } | null
  /** Keys whose echo took the budget or more, and how many of them had a stall over them. */
  slow: number
  slowCovered: number
  /** More than MAX_STALLED_SHARE of the keys were left out. */
  stalledTooOften: boolean
}

/**
 * Leaves out each key a stall overlaps (open intervals: a stall that only touches the window's edge does not), and
 * gives every key its residual: its echo less the union of the stalls over it (FT-1).
 */
export function judgeSamples(samples: Sample[], stalls: Stall[], budgetMs: number): Verdict {
  const kept: number[] = []
  const excluded: Verdict['excluded'] = []
  let worst: Verdict['worst'] = null
  let slow = 0
  let slowCovered = 0
  samples.forEach((s, index) => {
    const ms = s.echo - s.down
    const gaps = stalls.filter((g) => g.start < s.echo && g.end > s.down)
    const residual = ms - coveredMs(s.down, s.echo, gaps)
    if (!worst || residual > worst.residual) worst = { index, ms, residual }
    if (ms >= budgetMs) { slow++; if (gaps.length) slowCovered++ }
    if (gaps.length) excluded.push({ index, ms, residual, gaps })
    else kept.push(ms)
  })
  kept.sort((a, b) => a - b)
  return {
    n: samples.length, kept, excluded, p95: quantile(kept, 0.95), p99: quantile(kept, 0.99), worst, slow, slowCovered,
    stalledTooOften: excluded.length > MAX_STALLED_SHARE * samples.length,
  }
}

/** The ruling's failure message. */
export const stalledMessage = (stalled: number, of: number): string => `the runner stalled for ${stalled} of ${of} keys`

const gapText = (g: Stall): string => `${g.start.toFixed(0)}-${g.end.toFixed(0)} (${g.ms.toFixed(1)} ms)`

/**
 * The canary's part of the test's output: its calibration and stall threshold, the stalls over the typing, the keys
 * left out with their residuals, the slow keys covered, the kept keys' p95 and p99, and the worst residual.
 */
export function stallReport(
  v: Verdict, stalls: Stall[], typing: { start: number; end: number }, budgetMs: number, rec: CanaryRecord,
): string {
  const threshold = rec.calib ? stallThreshold(rec.calib) : STALL_GAP_MS
  const calib = rec.calib
    ? `calibrated ${(rec.calib.at - rec.start).toFixed(0)} ms at idle, ${rec.calib.ticks} ticks, p90 interval ${rec.calib.p90.toFixed(1)} ms, stall threshold ${threshold.toFixed(1)} ms`
    : `no calibration, stall threshold ${threshold.toFixed(1)} ms`
  const over = stalls.filter((g) => g.start < typing.end && g.end > typing.start)
  const gaps = over.length
    ? `${over.length} stall${over.length === 1 ? '' : 's'} over the typing (longest ${Math.max(...over.map((g) => g.ms)).toFixed(1)} ms)`
    : 'no stall over the typing'
  const listed = v.excluded.slice(0, 12).map((x) => `key ${x.index} ${x.ms.toFixed(1)} ms under ${x.gaps.map(gapText).join(', ')}, residual ${x.residual.toFixed(1)} ms`)
  if (v.excluded.length > 12) listed.push(`and ${v.excluded.length - 12} more`)
  const left = `left out ${v.excluded.length} of ${v.n} keys${listed.length ? ` [${listed.join('; ')}]` : ''}`
  const worst = v.worst ? `${v.worst.residual.toFixed(1)} ms (key ${v.worst.index})` : 'none'
  return `canary: ${calib}; ${gaps}; ${left}; slow keys (echo ${budgetMs} ms or more) ${v.slow}, ${v.slowCovered} under a stall; p95 of the kept keys ${v.p95.toFixed(1)} ms, p99 of the kept keys ${v.p99.toFixed(1)} ms; worst residual ${worst}`
}

/** One memory sample: free memory in MB and the paging counters the OS keeps (each only where it has it). */
export interface MemSample {
  t: number
  freeMb: number
  compressedMb?: number
  pageins?: number
  pageouts?: number
  swapins?: number
  swapouts?: number
  majorFaults?: number
}
type MemRead = Partial<Omit<MemSample, 't'>>

/** macOS's vm_stat: free (free plus speculative pages), the compressor, page-ins, page-outs, swap-ins, swap-outs. */
export function parseVmStat(text: string): MemRead {
  const page = Number(/page size of (\d+) bytes/.exec(text)?.[1] ?? 4096)
  const field = (name: string): number | undefined => {
    const m = new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(text)
    return m ? Number(m[1]) : undefined
  }
  const mb = (pages: number): number => (pages * page) / 1048576
  const out: MemRead = {}
  const free = field('Pages free')
  if (free !== undefined) out.freeMb = mb(free + (field('Pages speculative') ?? 0))
  const compressed = field('Pages occupied by compressor')
  if (compressed !== undefined) out.compressedMb = mb(compressed)
  for (const [key, name] of [['pageins', 'Pageins'], ['pageouts', 'Pageouts'], ['swapins', 'Swapins'], ['swapouts', 'Swapouts']] as const) {
    const v = field(name)
    if (v !== undefined) out[key] = v
  }
  return out
}

/** Linux's /proc/meminfo (MemAvailable) and /proc/vmstat (pswpin, pswpout, pgmajfault). */
export function parseProcMem(meminfo: string, vmstat: string): MemRead {
  const out: MemRead = {}
  const avail = /^MemAvailable:\s+(\d+)\s*kB/m.exec(meminfo)
  if (avail) out.freeMb = Number(avail[1]) / 1024
  for (const [key, name] of [['swapins', 'pswpin'], ['swapouts', 'pswpout'], ['majorFaults', 'pgmajfault']] as const) {
    const m = new RegExp(`^${name}\\s+(\\d+)`, 'm').exec(vmstat)
    if (m) out[key] = Number(m[1])
  }
  return out
}

export interface MemoryDeps {
  run: (cmd: string, args?: string[]) => Promise<string>
  readText: (path: string) => Promise<string>
  freeMb: () => number
}

export const memoryDeps: MemoryDeps = {
  run: (cmd, args = []) => new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout)))
  }),
  readText: (p) => fs.promises.readFile(p, 'utf8'),
  freeMb: () => os.freemem() / 1048576,
}

/** One read of the machine's memory: vm_stat on macOS, /proc on Linux, the OS's free memory elsewhere. */
export function memoryReader(platform: string, deps: MemoryDeps = memoryDeps): () => Promise<MemRead> {
  if (platform === 'darwin') return async () => parseVmStat(await deps.run('vm_stat'))
  if (platform === 'linux') {
    return async () => {
      const [meminfo, vmstat] = await Promise.all([deps.readText('/proc/meminfo'), deps.readText('/proc/vmstat')])
      return parseProcMem(meminfo, vmstat)
    }
  }
  return async () => ({ freeMb: deps.freeMb() })
}

/** Reads memory every `everyMs`, one read at a time; a read that fails is left out. `stop()` gives the samples. */
export function startMemoryWatch(read: () => Promise<MemRead>, everyMs: number): { stop: () => MemSample[] } {
  const samples: MemSample[] = []
  let busy = false
  let stopped = false
  const timer = setInterval(() => {
    if (busy) return
    busy = true
    const t = hrNowMs()
    read().then(
      (x) => { if (!stopped) samples.push({ t, freeMb: NaN, ...x }) },
      ignore,
    ).finally(() => { busy = false })
  }, everyMs)
  timer.unref() // a test that fails before stop() leaves nothing holding its worker
  return { stop: () => { stopped = true; clearInterval(timer); return samples.slice() } }
}

/** Free memory's range and each counter's growth over the window (hrtime ms), for the test's output. */
export function memorySummary(samples: MemSample[], window: { start: number; end: number }): string {
  const xs = samples.filter((s) => s.t >= window.start && s.t <= window.end)
  if (!xs.length) return 'memory over the typing: no samples'
  const range = (vals: number[]): string => `${Math.min(...vals).toFixed(0)} to ${Math.max(...vals).toFixed(0)} MB`
  const parts = [`${xs.length} samples`, `free ${range(xs.map((s) => s.freeMb))}`]
  const first = xs[0]
  const last = xs[xs.length - 1]
  const compressed = xs.map((s) => s.compressedMb).filter((v): v is number => v !== undefined)
  if (compressed.length) parts.push(`compressor ${range(compressed)}`)
  for (const [key, name] of [['pageins', 'pageins'], ['pageouts', 'pageouts'], ['swapins', 'swapins'], ['swapouts', 'swapouts'], ['majorFaults', 'major faults']] as const) {
    const a = first[key]
    const b = last[key]
    if (a !== undefined && b !== undefined) parts.push(`${name} +${b - a}`)
  }
  return `memory over the typing: ${parts.join(', ')}`
}
