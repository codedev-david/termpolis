/**
 * The stall canary of e2e/world-view.spec.ts test 5 (FLAKES TYPEFLAKE ruling, signoff-decisions.md, TF-1 to TF-3
 * and TF-5). The test measures what the app does to typing; a runner whose every thread stops at once (a virtual
 * machine's host taking its cores, paging) is not the app. So a plain Node child process, outside the app, asks for
 * a tick every 5 ms and writes down each tick that came late, as a [start, end] gap in process.hrtime, the system's
 * monotonic clock (the same clock in every process on the machine). The spec maps that clock onto the page's
 * performance.now(), the clock its keys are stamped with, and leaves a key out only when a gap of 15 ms or more
 * overlaps its [keydown, echo] window. Guards keep app lag from hiding behind it: at most 10% of the keys may be
 * left out, the p99 of every key (the left-out ones too) must stay under 150 ms, and a slow echo with no gap over it
 * always counts.
 *
 * A gap is measured as a 5 ms timer would see it. On Windows a Node timer wakes on the OS's 15.6 ms step, whatever it
 * asked for (a 5 ms interval measured 15.6 ms at the median, and 349 of 400 ticks were 15 ms or more), so there every
 * interval would be a "gap". The canary records the step its timer really gives (the median interval) and a gap is
 * the interval less what that step adds over 5 ms: a missed wake of 10 ms or more past the normal one on every OS.
 * A run with many late ticks raises the median and shortens every gap, which leaves fewer keys out, never more.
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
/** A gap this long or longer leaves the keys it overlaps out of the p95. */
export const STALL_GAP_MS = 15
/** The most keys that may be left out; more fails the test ("the runner stalled for N of M keys"). */
export const MAX_STALLED_SHARE = 0.1
/** The p99 of every key, the left-out ones too, must stay under this. */
export const P99_ALL_BUDGET_MS = 150

/**
 * The canary: `node -e CANARY_SCRIPT <file>`. It writes `start <ns>`, then `late <ns> <ns>` for each tick 7 ms or
 * more after the one before, then, when its stdin closes, `end <ns> <ticks> <median interval in ms>`. Late ticks are
 * kept in memory and written every 250 ms, so a write never sits between two ticks it times.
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
let done = false
const stop = () => {
  if (done) return
  done = true
  clearInterval(tick)
  clearInterval(flush)
  let k = 0
  let seen = 0
  while (k < hist.length && seen * 2 < ticks) seen += hist[k++]
  fs.writeSync(fd, buf + 'end ' + process.hrtime.bigint() + ' ' + ticks + ' ' + Math.max(0, k - 1) / 10 + '\\n')
  fs.closeSync(fd)
  process.exit(0)
}
process.stdin.on('end', stop)
process.stdin.on('close', stop)
process.stdin.resume()
`

/** process.hrtime in ms, to the microsecond: the canary's clock, here. */
export const hrNowMs = (): number => Number(process.hrtime.bigint() / 1000n) / 1000

/** Swallows an error nobody needs: a closed canary's stdin, a failed memory read (left out of the record). */
const ignore = (): void => {}

const nsToMs = (ns: string): number => Number(BigInt(ns) / 1000n) / 1000

/** What the canary wrote, in hrtime ms. */
export interface CanaryRecord { start: number; end: number; ticks: number; stepMs: number; late: Array<[number, number]> }

/** Reads the canary's file; null when its start or end line is missing (it never ran, or was killed first). */
export function parseCanary(text: string): CanaryRecord | null {
  let start: number | null = null
  let end: { at: number; ticks: number; stepMs: number } | null = null
  const late: Array<[number, number]> = []
  for (const line of text.split('\n')) {
    const f = line.trim().split(/\s+/)
    if (f[0] === 'start' && f.length === 2) start = nsToMs(f[1])
    else if (f[0] === 'late' && f.length === 3) late.push([nsToMs(f[1]), nsToMs(f[2])])
    else if (f[0] === 'end' && f.length === 4) end = { at: nsToMs(f[1]), ticks: Number(f[2]), stepMs: Number(f[3]) }
  }
  return start === null || end === null ? null : { start, end: end.at, ticks: end.ticks, stepMs: end.stepMs, late }
}

/**
 * Starts the canary writing to `file`; `stop()` closes its stdin, waits up to `stopWaitMs` for it to write its end
 * (then kills it), and reads the record. `node` and `script` are the canary's own unless a test gives others.
 */
export function startCanary(
  file: string,
  opts: { node?: string; script?: string; stopWaitMs?: number } = {},
): { stop: () => Promise<CanaryRecord | null> } {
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
  return { stop: () => (stopped ??= stop()) }
}

/** One read of the page's performance.now(), between two of hrNowMs(). */
export interface ClockPair { before: number; page: number; after: number }

/** hrtime ms less page ms, from the pair with the shortest round trip (the page read at its middle). */
export function clockOffset(pairs: ClockPair[]): { offset: number; rtt: number } {
  if (!pairs.length) throw new Error('no clock pairs to map the canary onto the page')
  const best = pairs.reduce((a, p) => (p.after - p.before < a.after - a.before ? p : a))
  return { offset: (best.before + best.after) / 2 - best.page, rtt: best.after - best.before }
}

/** A gap of STALL_GAP_MS or more, on the page clock; `ms` is its length as a 5 ms timer sees it. */
export interface Stall { start: number; end: number; ms: number }

/** The record's gaps of STALL_GAP_MS or more, mapped onto the page clock (page = hrtime - offset). */
export function stallsOf(rec: CanaryRecord, offset: number): Stall[] {
  const slack = Math.max(0, rec.stepMs - CANARY_TICK_MS)
  return rec.late
    .map(([a, b]) => ({ start: a - offset, end: b - offset, ms: b - a - slack }))
    .filter((g) => g.ms >= STALL_GAP_MS)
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
  /** The keys left out, each with the gaps over it. */
  excluded: { index: number; ms: number; gaps: Stall[] }[]
  /** The p95 of the kept keys: the budget's number. */
  p95: number
  /** The p99 of every key, the left-out ones too. */
  p99All: number
  /** Keys whose echo took the budget or more, and how many of them had a gap over them. */
  slow: number
  slowCovered: number
  /** More than MAX_STALLED_SHARE of the keys were left out. */
  stalledTooOften: boolean
}

/** Leaves out each key a gap overlaps (open intervals: a gap that only touches the window's edge does not). */
export function judgeSamples(samples: Sample[], stalls: Stall[], budgetMs: number): Verdict {
  const kept: number[] = []
  const all: number[] = []
  const excluded: Verdict['excluded'] = []
  let slow = 0
  let slowCovered = 0
  samples.forEach((s, index) => {
    const ms = s.echo - s.down
    const gaps = stalls.filter((g) => g.start < s.echo && g.end > s.down)
    all.push(ms)
    if (ms >= budgetMs) { slow++; if (gaps.length) slowCovered++ }
    if (gaps.length) excluded.push({ index, ms, gaps })
    else kept.push(ms)
  })
  kept.sort((a, b) => a - b)
  all.sort((a, b) => a - b)
  return {
    n: samples.length, kept, excluded, p95: quantile(kept, 0.95), p99All: quantile(all, 0.99), slow, slowCovered,
    stalledTooOften: excluded.length > MAX_STALLED_SHARE * samples.length,
  }
}

/** The ruling's failure message. */
export const stalledMessage = (stalled: number, of: number): string => `the runner stalled for ${stalled} of ${of} keys`

const gapText = (g: Stall): string => `${g.start.toFixed(0)}-${g.end.toFixed(0)} (${g.ms.toFixed(1)} ms)`

/** The canary's part of the test's output: the gaps over the typing, the keys left out, the slow keys covered. */
export function stallReport(v: Verdict, stalls: Stall[], typing: { start: number; end: number }, budgetMs: number): string {
  const over = stalls.filter((g) => g.start < typing.end && g.end > typing.start)
  const gaps = over.length
    ? `${over.length} gap${over.length === 1 ? '' : 's'} of ${STALL_GAP_MS} ms or more over the typing (longest ${Math.max(...over.map((g) => g.ms)).toFixed(1)} ms)`
    : `no gap of ${STALL_GAP_MS} ms or more over the typing`
  const listed = v.excluded.slice(0, 12).map((x) => `key ${x.index} ${x.ms.toFixed(1)} ms under ${x.gaps.map(gapText).join(', ')}`)
  if (v.excluded.length > 12) listed.push(`and ${v.excluded.length - 12} more`)
  const left = `left out ${v.excluded.length} of ${v.n} keys${listed.length ? ` [${listed.join('; ')}]` : ''}`
  return `canary: ${gaps}; ${left}; slow keys (echo ${budgetMs} ms or more) ${v.slow}, ${v.slowCovered} under a gap; p95 of the kept keys ${v.p95.toFixed(1)} ms, p99 of all keys ${v.p99All.toFixed(1)} ms`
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
