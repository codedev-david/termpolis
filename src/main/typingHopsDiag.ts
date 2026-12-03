// MACTYPE effect gate diag6 (wip/mactype-gate only, never lands; from OPENHANG diagnoses 2-5): per-key hop stamps for terminal-typing-diag.spec.ts.
// Every stamp is performance.timeOrigin + performance.now(), the clock the page and the runner probe use too.
// Read and cleared by the spec through electronApp.evaluate(() => globalThis.__typingHops).
import { monitorEventLoopDelay } from 'perf_hooks'
import { app, BrowserWindow, ipcMain, powerMonitor, powerSaveBlocker } from 'electron'

type Rec = [number, string]
interface Hops {
  /** Diagnosis 4: [wall, text, window state bits at receipt] (see stateBits). */
  recv: Array<[number, string, number]>
  pw: Rec[]
  raw: Rec[]
  out: Array<[number, string, boolean]>
  lag: Array<[number, number, number]>
  /** Diagnosis 3: [start wall, what, sync ms] for every IPC handler run in main that took 2 ms or more, and app events. */
  work: Array<[number, string, number]>
  /** Diagnosis 4: every 100 ms, [wall, state bits, system idle seconds, powerSaveBlocker ids started]. */
  win: Array<[number, number, number, number]>
  /** Diagnosis 4: window, webContents and powerMonitor events, [wall, name]. */
  ev: Array<[number, string]>
  /** Diagnosis 4: the window's webPreferences.backgroundThrottling as read back from its webContents (null: unread). */
  throttling: boolean | null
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
  win: [],
  ev: [],
  throttling: null,
  clear() {
    hops.win.length = 0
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

export function hopRecv(data: string): void { push(hops.recv, [wall(), short(data), stateBits()]) }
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

// Diagnosis 4: is the window hidden, unfocused, occluded or minimised, and is App Nap possible, at each key and every
// 100 ms. Bits: 1 isVisible (on macOS false when occluded), 2 isFocused, 4 isMinimized, 8 webContents.isFocused,
// 16 backgroundThrottling on, 32 app.isHidden (macOS), 64 a powerSaveBlocker is started, 128 no window found.
// The window is the first one created (the app's main window).
const blockers = new Set<number>()
try {
  const start = powerSaveBlocker.start.bind(powerSaveBlocker)
  const stop = powerSaveBlocker.stop.bind(powerSaveBlocker)
  ;(powerSaveBlocker as unknown as { start: typeof start }).start = (type) => {
    const id = start(type)
    blockers.add(id)
    push(hops.ev, [wall(), `powerSaveBlocker.start ${type} ${id}`])
    return id
  }
  ;(powerSaveBlocker as unknown as { stop: typeof stop }).stop = (id) => {
    blockers.delete(id)
    push(hops.ev, [wall(), `powerSaveBlocker.stop ${id}`])
    return stop(id)
  }
} catch { /* blockers stay unknown */ }
const mainWin = (): BrowserWindow | null => {
  try {
    const all = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed())
    all.sort((a, b) => a.id - b.id)
    return all[0] ?? null
  } catch { return null }
}
function stateBits(): number {
  const w = mainWin()
  if (!w) return 128
  let b = 0
  try {
    if (w.isVisible()) b |= 1
    if (w.isFocused()) b |= 2
    if (w.isMinimized()) b |= 4
    const wc = w.webContents
    if (wc && !wc.isDestroyed()) {
      if (wc.isFocused()) b |= 8
      const bt = typeof wc.getBackgroundThrottling === 'function' ? wc.getBackgroundThrottling() : null
      if (bt !== null) hops.throttling = bt
      if (bt === true) b |= 16
    }
    if (process.platform === 'darwin' && typeof app.isHidden === 'function' && app.isHidden()) b |= 32
    let started = 0
    for (const id of blockers) if (powerSaveBlocker.isStarted(id)) started++
    if (started > 0) b |= 64
  } catch { /* partial bits */ }
  return b
}
try {
  app.on('browser-window-created', (_e, w) => {
    const id = w.id
    for (const n of ['show', 'hide', 'focus', 'blur', 'minimize', 'restore', 'unresponsive', 'responsive', 'enter-full-screen', 'leave-full-screen'] as const) {
      w.on(n as 'show', () => push(hops.ev, [wall(), `win${id} ${n}`]))
    }
    const wc = w.webContents
    wc.on('focus', () => push(hops.ev, [wall(), `wc${id} focus`]))
    wc.on('blur', () => push(hops.ev, [wall(), `wc${id} blur`]))
    wc.on('unresponsive', () => push(hops.ev, [wall(), `wc${id} unresponsive`]))
    wc.on('responsive', () => push(hops.ev, [wall(), `wc${id} responsive`]))
  })
  void app.whenReady().then(() => {
    const names = ['suspend', 'resume', 'lock-screen', 'unlock-screen', 'on-ac', 'on-battery', 'shutdown',
      'user-did-become-active', 'user-did-resign-active', 'thermal-state-change', 'speed-limit-change'] as const
    for (const n of names) {
      try {
        powerMonitor.on(n as 'suspend', (...a: unknown[]) => {
          const d = typeof a[0] === 'string' ? a[0] : a[0] && typeof a[0] === 'object' ? JSON.stringify(a[0]) : ''
          push(hops.ev, [wall(), `power ${n}${d ? ' ' + d.slice(0, 80) : ''}`])
        })
      } catch { /* event not on this OS */ }
    }
    const t = setInterval(() => {
      let idle = -1
      try { idle = powerMonitor.getSystemIdleTime() } catch { /* unknown */ }
      let started = 0
      try { for (const id of blockers) if (powerSaveBlocker.isStarted(id)) started++ } catch { /* unknown */ }
      push(hops.win, [wall(), stateBits(), idle, started])
    }, 100)
    t.unref?.()
  })
} catch { /* the state lists stay empty */ }
