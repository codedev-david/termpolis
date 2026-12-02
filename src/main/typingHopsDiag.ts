// OPENHANG diagnosis 2 (wip/openhang-diag2 only, never for landing): per-key hop stamps for terminal-typing-diag.spec.ts.
// Every stamp is performance.timeOrigin + performance.now(), the clock the page and the runner probe use too.
// Read and cleared by the spec through electronApp.evaluate(() => globalThis.__typingHops).
import { monitorEventLoopDelay } from 'perf_hooks'
import { app, ipcMain } from 'electron'

type Rec = [number, string]
interface Hops {
  recv: Rec[]
  pw: Rec[]
  raw: Rec[]
  out: Array<[number, string, boolean]>
  lag: Array<[number, number, number]>
  /** Diagnosis 3: [start wall, what, sync ms] for every IPC handler run in main that took 2 ms or more, and app events. */
  work: Array<[number, string, number]>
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
  work: [],
  clear() {
    hops.work.length = 0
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

// Diagnosis 3: what main was doing in a lag window. Every ipcMain.on listener (through emit) and ipcMain.handle handler
// is timed (its synchronous part: that is what blocks the loop), and app/GPU/child-process events are logged.
const WORK_MIN_MS = 2
const work = (what: string, t0: number): void => {
  const ms = performance.now() - t0
  if (ms >= WORK_MIN_MS) push(hops.work, [performance.timeOrigin + t0, what, ms])
}
try {
  const emit = ipcMain.emit.bind(ipcMain) as (event: string | symbol, ...args: unknown[]) => boolean
  ;(ipcMain as unknown as { emit: typeof emit }).emit = (event: string | symbol, ...args: unknown[]): boolean => {
    const t0 = performance.now()
    try { return emit(event, ...args) } finally { work(`on ${String(event)}`, t0) }
  }
  const handle = ipcMain.handle.bind(ipcMain)
  ;(ipcMain as unknown as { handle: typeof handle }).handle = (channel, fn) =>
    handle(channel, (e, ...args) => {
      const t0 = performance.now()
      try { return fn(e, ...args) } finally { work(`handle ${channel}`, t0) }
    })
  const mark = (what: string): void => push(hops.work, [wall(), what, 0])
  app.on('child-process-gone', (_e, d) => mark(`child-process-gone ${d.type} ${d.reason}`))
  app.on('render-process-gone', (_e, _w, d) => mark(`render-process-gone ${d.reason}`))
  app.on('gpu-info-update', () => mark('gpu-info-update'))
  app.on('browser-window-created', () => mark('browser-window-created'))
  app.on('web-contents-created', () => mark('web-contents-created'))
} catch { /* the work list stays empty */ }
