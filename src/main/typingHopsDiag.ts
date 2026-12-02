// OPENHANG diagnosis 2 (wip/openhang-diag2 only, never for landing): per-key hop stamps for terminal-typing-diag.spec.ts.
// Every stamp is performance.timeOrigin + performance.now(), the clock the page and the runner probe use too.
// Read and cleared by the spec through electronApp.evaluate(() => globalThis.__typingHops).
import { monitorEventLoopDelay } from 'perf_hooks'

type Rec = [number, string]
interface Hops {
  recv: Rec[]
  pw: Rec[]
  raw: Rec[]
  out: Array<[number, string, boolean]>
  lag: Array<[number, number, number]>
  clear(): void
}

const CAP = 4000
const wall = (): number => performance.timeOrigin + performance.now()
const short = (s: string): string => (typeof s === 'string' ? s.slice(0, 200) : '')

const hops: Hops = {
  recv: [],
  pw: [],
  raw: [],
  out: [],
  lag: [],
  clear() {
    hops.recv.length = 0
    hops.pw.length = 0
    hops.raw.length = 0
    hops.out.length = 0
    hops.lag.length = 0
  },
}
;(globalThis as unknown as { __typingHops: Hops }).__typingHops = hops

const push = <T>(a: T[], r: T): void => {
  if (a.length < CAP) a.push(r)
}

export function hopRecv(data: string): void { push(hops.recv, [wall(), short(data)]) }
export function hopPtyWritten(data: string): void { push(hops.pw, [wall(), short(data)]) }
export function hopRaw(data: string): void { push(hops.raw, [wall(), short(data)]) }
export function hopOut(data: string, sent: boolean): void { push(hops.out, [wall(), short(data), sent]) }

// Main's loop delay: Node's histogram at a 10 ms resolution, read and reset every 100 ms on a fixed cadence that never
// reacts to what it reads. Each sample: [wall, histogram max in ms, this reader's own lateness in ms].
try {
  const h = monitorEventLoopDelay({ resolution: 10 })
  h.enable()
  let last = wall()
  const t = setInterval(() => {
    const now = wall()
    push(hops.lag, [now, h.max / 1e6, now - last - 100])
    last = now
    h.reset()
  }, 100)
  t.unref?.()
} catch { /* no histogram: the lag list stays empty */ }
