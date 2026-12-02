// DIAGNOSTIC ONLY (never landed): counters for the TERMQUERY drain path, dumped every 100 ms to $TERMQUERY_DIAG.
import fs from 'fs'
import { performance } from 'perf_hooks'

const file = process.env.TERMQUERY_DIAG || ''
export const tqOn = file !== ''
type C = { n: number; ms: number; b: number; max: number }
const c: Record<string, C> = {}
const hist: Record<string, number[]> = {}
let tag = 'proc'
let dirty = false

export const tqNow = (): number => performance.now()

/** One call: its time and bytes. */
export function tq(name: string, ms: number, bytes = 0): void {
  if (!tqOn) return
  const e = c[name] || (c[name] = { n: 0, ms: 0, b: 0, max: 0 })
  e.n++
  e.ms += ms
  e.b += bytes
  if (ms > e.max) e.max = ms
  dirty = true
}

const EDGES = [256, 1024, 4096, 16384, 65536, 262144]
/** A size into buckets <256, <1K, <4K, <16K, <64K, <256K, >=256K. */
export function tqHist(name: string, v: number): void {
  if (!tqOn) return
  const h = hist[name] || (hist[name] = new Array(EDGES.length + 1).fill(0))
  let i = 0
  while (i < EDGES.length && v >= EDGES[i]) i++
  h[i]++
  dirty = true
}

const marks: Record<string, number[]> = {}
const lat: Record<string, Array<[number, number]>> = {}
/** A query went in here. */
export function tqMark(k: string): void {
  if (!tqOn) return
  (marks[k] || (marks[k] = [])).push(tqNow())
}
/** Its answer came out here: the latency, stamped with the wall clock. */
export function tqDone(k: string, name: string): void {
  if (!tqOn) return
  const a = marks[k]
  if (!a || a.length === 0) return
  const ms = tqNow() - (a.shift() as number);
  (lat[name] || (lat[name] = [])).push([Date.now(), Math.round(ms * 100) / 100])
}

function dump(): void {
  const elu = performance.eventLoopUtilization()
  const cpu = process.cpuUsage()
  try {
    fs.appendFileSync(file, JSON.stringify({ p: tag, pid: process.pid, at: Date.now(), c, hist, lat, elu: { a: elu.active, i: elu.idle }, cpu }) + '\n')
  } catch { /* diag */ }
  dirty = false
}

export function tqStart(name: string): void {
  if (!tqOn) return
  tag = name
  const t = setInterval(() => dump(), 100)
  t.unref?.()
  void dirty
}
