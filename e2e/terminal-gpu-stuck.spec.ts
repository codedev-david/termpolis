/**
 * OPENHANG (OF-3), the terminals' half: with the GPU process stuck, a terminal pane that mounts while the page's probe
 * worker has not answered must take typing at once. The pane once made a WebGL context on the page's main thread at
 * each mount (hasHardwareWebgl), a synchronous round trip to the GPU process: with that process stuck, every key
 * typed meanwhile waited for it. (The fix is 0f8c6302 and b1ff9aff: the question is asked once, in a worker.)
 *
 * The GPU is stood still for the whole spec (helpers/gpuStuck.ts), so the probe stays pending throughout. A terminal is
 * opened and its shell made ready; then keys are typed into it, and as they are typed its pane mounts afresh (the
 * Split View switch mounts every terminal pane again, on the same shell). Each key is timed from the moment it was
 * sent (its event's timeStamp, which a frozen page does not move) to its echo on the terminal's line, and the p95
 * must stay within world-view.spec.ts's typing bound.
 *
 * The echo in the buffer is timed by xterm's onWriteParsed, stamped in the handler (OF-41 B1, re-specified 2026-12-11):
 * it fires synchronously at the end of each parse, so it says when the key's echo is in the buffer. A key with no such
 * time fails. The earlier timer poll (setTimeout(poll, 1) reading the cursor) is kept and logged, never asserted: on
 * macOS its timer was held for up to ~1.4 s while the keys were already parsed (INSTR, NR1 copies: poll minus event
 * 619-1472 ms), so it measured the instrument's timer and not the app.
 *
 * The echo is read as the text up to the cursor (__termpolis_cursor_prefix), which is what the person sees as their
 * own typing. The line's end is not: PowerShell's PSReadLine draws its inline prediction after the cursor, so the line
 * ended in the keys only when the prediction happened to be empty, and a key echoed at once read as hundreds of ms late
 * (WINECHO W1, 2026-12-03). If the cursor cannot be read the test fails; it never falls back to the line's end. At the
 * end of the burst the text up to the cursor must be exactly the keys typed, so a shell with no prediction (Linux,
 * macOS, PSReadLine with prediction off) is measured the same way.
 *
 * On Windows the app runs with USERPROFILE at a scratch home (helpers/shellHistory.ts), so its shells keep PSReadLine's
 * history there and never in the runner user's own file. Each run seeds that history with the line it types, so key 0
 * draws PSReadLine's prediction in every run, the first included: the realistic case, the same in every run whatever ran
 * before. The test asserts the prediction, that the line typed is saved to the scratch file, and that the shell's own
 * HistorySavePath is that file, and logs the shell's PSReadLine version and PredictionSource.
 *
 * The echo in the buffer is not yet on the screen: the frame that draws it may wait on a raster (OF-41: the pane's
 * remount frame waited 95-273 ms on the GPU's raster while every echo was in the buffer at once). So each key is also
 * timed to the frame that shows it (helpers/paintTrace.ts): xterm draws its echo in a frame (onRender, the page's
 * __termpolis_on_render, counted only while the pane is laid out), the page names that span from the keydown in a
 * Chromium trace of the run, and the compositor's own report of each frame says when the frame carrying it left the
 * renderer (after any raster its activation waited on) and when the display presented it. Every key must be drawn and
 * traced to a frame, and the p95 to the frame leaving the renderer has the same bound; one PAINTED line logs per key
 * the drawn, sent and presented times.
 *
 * Each run also logs every key as one KEYS line (keyDump below), so a slow key can be read from a CI log: when it was
 * sent, taken and echoed, when Split View was clicked, and the page's long tasks. It only reads clocks the test
 * already handles and a passive long-task observer: no frame loop, no extra timer, and the keys go out as before.
 *
 * Before the app quits, the spec prints the app's launch warm-up line (OF-25: the models load once the launch has settled
 * and typing pauses, src/main/launchWarmup.ts) from the app log in its profile, waiting for it at most WARMUP_WAIT_MS
 * from launch, so a CI log shows when the warm-up finished on that runner. It asserts nothing about it.
 *
 * OF41-A0 (diag, never lands; LEAD ruling 2026-12-11): rules macOS App Nap and window occlusion in or out as the cause
 * of the start-of-typing hold. App Nap is off from launch (a test-only powerSaveBlocker 'prevent-app-suspension'), the
 * window is shown and focused (macOS: the app activated) before key 0, and one A0 line logs, before and after that,
 * at key 0 and at the first draw after it: the page's visibilityState and hasFocus, and main's isVisible, isFocused,
 * whether any window is focused (the app active) and app.isHidden; with every visibilitychange, focus and blur the page
 * saw and every window and app activation event main saw since launch, with times (epoch ms). It asserts nothing.
 */
import fs from 'fs'
import path from 'path'
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, removeDirs } from './helpers/world'
import { attachRendererLogOnFailure } from './helpers/rendererLog'
import { GPU_STUCK, type Win } from './helpers/gpuStuck'
import type { TraceEvent } from './helpers/dragTrace'
import { PAINT_TRACE, keyMeasure, paintedKeys } from './helpers/paintTrace'
import { makeScratchHome, seedShellHistory, assertScratchHome, psReadLineHistoryPath } from './helpers/shellHistory'

attachRendererLogOnFailure()

/** world-view.spec.ts's bound on the p95 keystroke-to-echo time (its P95_BUDGET_MS). */
const P95_BUDGET_MS = 50
/** The keys typed, all plain letters: two runs of the alphabet's first 20, so the line never wraps. */
const KEYS = 'abcdefghijklmnopqrst'.repeat(2)
/** The pane mounts afresh after this many keys, so the keys after it are typed while it mounts. */
const REMOUNT_AFTER = 4
/** The gap between two keys as sent. */
const KEY_GAP_MS = 30
/** The fewest keys that must reach the terminal for the p95 to count. */
const MIN_SAMPLES = 20
/** The history each run starts from (Windows): the line this test types, then one that does not match it, so key 0
 *  draws PSReadLine's prediction of the rest of the line in every run, the first included, and the line typed is
 *  never a repeat of the newest entry (which PSReadLine might not save again). */
const HISTORY = [`echo ${KEYS}`, 'cd .']

let app: ElectronApplication
let page: Page
let userDataDir: string
let project: string
/** Windows: the app's USERPROFILE, a scratch home whose PSReadLine history is this spec's own (helpers/shellHistory.ts). */
let home: string | undefined
/** The size of the seeded history file, for this run. */
let seeded = 0

test.beforeAll(async () => {
  ensureE2eBuild()
  project = makeRepo('gpustuckterm', PROJECT_FILES)
  if (process.platform === 'win32') home = makeScratchHome()
  launchedAt = Date.now()
  const launched = await launchWorldApp({ init: [GPU_STUCK], webglAnswer: false, ...(home ? { env: { USERPROFILE: home } } : {}) })
  app = launched.app
  page = launched.page
  userDataDir = launched.userDataDir
  // OF41-A0: App Nap off from launch; main records the window's and the app's activation events from here on, and the
  // page its visibilitychange, focus and blur events.
  a0Blocker = await app.evaluate(({ app: eapp, BrowserWindow, powerSaveBlocker }) => {
    const clock = (): number => performance.timeOrigin + performance.now()
    const id = powerSaveBlocker.start('prevent-app-suspension')
    const ev: [number, string][] = []
    ;(globalThis as unknown as { __of41a0?: A0Main }).__of41a0 = { ev, key0: null, samples: [], ticks: 0, maxGap: 0, stop: () => {} }
    type On = { on: (n: string, f: () => void) => void }
    const w = BrowserWindow.getAllWindows()[0] as unknown as On | undefined
    for (const n of ['show', 'hide', 'focus', 'blur', 'minimize', 'restore']) w?.on(n, () => ev.push([clock(), `win:${n}`]))
    for (const n of ['did-become-active', 'did-resign-active', 'browser-window-focus', 'browser-window-blur']) (eapp as unknown as On).on(n, () => ev.push([clock(), `app:${n}`]))
    return { id, started: powerSaveBlocker.isStarted(id), at: clock(), windows: BrowserWindow.getAllWindows().length }
  })
  await page.evaluate(() => {
    const clock = (): number => performance.timeOrigin + performance.now()
    const a: A0Page = { ev: [], key0: null, frame: null, off: null }
    ;(window as unknown as { __of41a0p?: A0Page }).__of41a0p = a
    document.addEventListener('visibilitychange', () => a.ev.push([clock(), `vis:${document.visibilityState}`]))
    window.addEventListener('focus', () => a.ev.push([clock(), 'focus']))
    window.addEventListener('blur', () => a.ev.push([clock(), 'blur']))
    a.ev.push([clock(), `start vis:${document.visibilityState} hasFocus:${document.hasFocus()}`])
  })
})

/** OF41-A0: main's record. A snapshot is [epoch ms, isVisible, isFocused, a window focused (app active), app.isHidden]. */
type A0Snap = [number, boolean, boolean, boolean, boolean | null]
type A0Main = { ev: [number, string][]; key0: A0Snap | null; samples: A0Snap[]; ticks: number; maxGap: number; stop: () => void }
/** OF41-A0: the page's record. A snapshot is [epoch ms, visibilityState, hasFocus]. */
type A0Page = { ev: [number, string][]; key0: [number, string, boolean] | null; frame: [number, string, boolean] | null; off: (() => void) | null }
let a0Blocker: { id: number; started: boolean; at: number; windows: number } | null = null

/** OF41-A0: the window's and the app's state as main sees it, then the page's, each with its time (epoch ms). */
async function a0State(): Promise<{ main: { t: number; visible: boolean; focused: boolean; minimized: boolean; active: boolean; hidden: boolean | null }; page: { t: number; vis: string; hasFocus: boolean } }> {
  const main = await app.evaluate(({ app: eapp, BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    return { t: performance.timeOrigin + performance.now(), visible: w.isVisible(), focused: w.isFocused(), minimized: w.isMinimized(), active: BrowserWindow.getFocusedWindow() !== null, hidden: process.platform === 'darwin' ? eapp.isHidden() : null }
  })
  const pg = await page.evaluate(() => ({ t: performance.timeOrigin + performance.now(), vis: document.visibilityState as string, hasFocus: document.hasFocus() }))
  return { main, page: pg }
}

/** How long after launch the spec waits for the warm-up line: its cap (WARM_MAX_WAIT_MS, 60 s) plus the steps' run. */
const WARMUP_WAIT_MS = 90_000
const WARMUP_LINE = 'launch warm-up done'
let launchedAt = 0

/** The app log's launch warm-up line, waited for until WARMUP_WAIT_MS after launch; printed, never asserted. */
async function printWarmupLine(): Promise<void> {
  const file = path.join(userDataDir, 'app.log')
  const read = (): string | undefined => {
    try { return fs.readFileSync(file, 'utf8').split(/\r?\n/).find((l) => l.includes(WARMUP_LINE)) } catch { return undefined }
  }
  let line = read()
  while (!line && Date.now() - launchedAt < WARMUP_WAIT_MS) {
    await new Promise((resolve) => setTimeout(resolve, 250))
    line = read()
  }
  console.log(`[OF-25 warm-up] ${line ?? `no "${WARMUP_LINE}" line in ${file} within ${WARMUP_WAIT_MS} ms of launch`}`)
}

test.afterAll(async () => {
  if (app && userDataDir) await printWarmupLine().catch(() => {})
  await quitApp(app)
  removeDirs([userDataDir, project, home])
})

// Every run starts from the same history: written afresh before the run opens its terminal (whose shell reads it).
test.beforeEach(() => {
  if (home) seeded = seedShellHistory(home, HISTORY)
})

type Echo = {
  down: number[]; taken: number[]; echo: number[]; keys: string; done: boolean
  /** performance.now() when the typing began and when Split View was clicked (NaN until then); the long tasks seen. */
  t0: number; remountAt: number; long: Array<[number, number]>; observer?: PerformanceObserver
  /** Polls that found no terminal to read the cursor of (a pane between two mounts). */
  unread: number
  /** The text after the cursor (PSReadLine's inline prediction) once key 0 shows: `at` keys shown then. Read only from
   *  the first poll that sees key 0 until key 1 shows, so the burst's later keys are polled exactly as before. `cols`
   *  is the terminal's width then (-1 if unread) and `col` the cursor's column (the text up to the cursor, its wrapped
   *  rows full width, modulo cols): the row has cols - col cells left for the prediction. */
  pred0: { at: number; text: string; cols: number; col: number } | null; pred0Closed: boolean
  /** Per key, performance.now() in the frame xterm drew its echo in while the pane was laid out (NaN until then); the
   *  draws subscription's unsubscribe. */
  drawn: number[]; offDrawn: (() => void) | null
}
type EchoWin = Win & {
  __typeEcho?: Echo; __termpolis_terminal_lines?: () => string[]
  /** The cursor's whole logical line (TerminalPane.tsx's readCursorLine). */
  __termpolis_cursor_line?: () => string
  /** The cursor's logical line up to the cursor, or null with no terminal (TerminalPane.tsx's readCursorPrefix). */
  __termpolis_cursor_prefix?: () => string | null
  /** The active terminal's grid (TerminalPane.tsx's readTerminalSize). */
  __termpolis_terminal_size?: () => { cols: number; rows: number } | null
  /** Each draw of the active terminal (TerminalPane.tsx's onTerminalRender). */
  __termpolis_on_render?: (cb: (d: { id: string; start: number; end: number; cursorY: number; shown: boolean }) => void) => (() => void) | null
}

/**
 * The dump: per key (in the order of `keys`) when it was sent (`down`, its event's timeStamp), taken (`taken`, the
 * listener ran) and echoed (`echo`, null if never), all on the page's performance.now() clock; plus the Split View
 * click (`remountAt`), the terminal renderer at the end, and the page's long tasks since `t0` as [start, duration].
 */
type KeyDump = {
  v: 1; why: string; budgetMs: number; keys: string; t0: number; remountAt: number | null; renderer: 'webgl' | 'dom'
  down: number[]; taken: number[]; echo: Array<number | null>; long: Array<[number, number]>
}
/** The prefix of the dump's console line; the rest of the line is the KeyDump as JSON. */
const KEY_DUMP_PREFIX = '[typing while the probe is pending] KEYS '

/** Reads the page's record once (no timer, no frame loop) and logs it as one KEYS line. */
async function keyDump(why: string): Promise<void> {
  const d = await page.evaluate(() => {
    const s = (window as unknown as EchoWin).__typeEcho
    if (!s) return null
    for (const e of s.observer?.takeRecords() ?? []) s.long.push([e.startTime, e.duration])
    const r1 = (x: number): number => Math.round(x * 10) / 10
    return {
      keys: s.keys, t0: r1(s.t0), remountAt: Number.isNaN(s.remountAt) ? null : r1(s.remountAt),
      renderer: (document.querySelector('.xterm .xterm-screen canvas') ? 'webgl' : 'dom') as 'webgl' | 'dom',
      down: s.down.map(r1), taken: s.taken.map(r1), echo: s.echo.map((t) => (Number.isNaN(t) ? null : r1(t))),
      long: s.long.filter(([start, dur]) => start + dur >= s.t0).map(([start, dur]) => [r1(start), r1(dur)] as [number, number]),
    }
  }).catch(() => null)
  if (!d) return
  const dump: KeyDump = { v: 1, why, budgetMs: P95_BUDGET_MS, ...d }
  console.log(KEY_DUMP_PREFIX + JSON.stringify(dump))
}

/** The PSReadLine the terminal's shell runs, asked of the shell with one command line; its output line is the one that
 *  starts with the mark (the command's own line starts with the prompt). Null if no such line shows in 30 s. */
async function readPsReadLine(): Promise<{ version: string; source: string; path: string } | null> {
  const mark = '[tp-psrl]'
  await page.keyboard.type(`Write-Host "${mark} v=$((Get-Module PSReadLine).Version) src=$((Get-PSReadLineOption).PredictionSource) path=$((Get-PSReadLineOption).HistorySavePath)"`)
  await page.keyboard.press('Enter')
  const re = /^\[tp-psrl\] v=(\S*) src=(\S*) path=(.*)$/
  let found: RegExpMatchArray | null = null
  await expect.poll(async () => {
    const lines = await page.evaluate(() => (window as unknown as EchoWin).__termpolis_terminal_lines?.() ?? [])
    for (const l of lines) { const m = l.trim().match(re); if (m) found = m }
    return found !== null
  }, { timeout: 30_000 }).toBe(true).catch(() => undefined)
  const m = found as RegExpMatchArray | null
  return m ? { version: m[1], source: m[2], path: m[3].trim() } : null
}

test('a terminal pane mounted while the probe is pending takes typing within the typing bound', async () => {
  test.setTimeout(150_000)
  // OF25-PROOF (never lands): the pane's mount time (epoch ms, just before the pane is created) and a main-side code
  // search on this never-indexed repo every 250 ms (codeSymbols, as code-graph:search answers), until it first finds
  // the fixture's buildIndex or 60 s pass. Its first hit is when code search starts to answer.
  await app.evaluate(() => {
    const g = globalThis as unknown as { __of25codeSearch?: (q: string) => number; __of25search?: { asked: number; hitAt: number; errors: number; stop: () => void } }
    const clock = (): number => performance.timeOrigin + performance.now()
    const st = { asked: 0, hitAt: -1, errors: 0, stop: () => {} }
    g.__of25search = st
    const born = clock()
    const timer = setInterval(() => {
      try { st.asked++; if ((g.__of25codeSearch?.('buildIndex') ?? 0) > 0) { st.hitAt = clock(); clearInterval(timer) } } catch { st.errors++ }
      if (clock() - born > 60_000) clearInterval(timer)
    }, 250)
    st.stop = () => clearInterval(timer)
  })
  const mountAt = await page.evaluate(() => performance.timeOrigin + performance.now())
  await createTerminal(page, 'Stuck typing', project)
  // The shell is ready: its prompt is on the terminal's line.
  await expect.poll(() => page.evaluate(() => {
    const lines = (window as unknown as EchoWin).__termpolis_terminal_lines?.() ?? []
    return (lines[lines.length - 1] ?? '').trim().length
  }), { timeout: 60_000 }).toBeGreaterThan(0)
  await page.locator('.xterm-helper-textarea').first().focus()
  await page.keyboard.type('echo ')
  // The echo is read at the cursor; with no way to read it the test fails here rather than read the line's end.
  expect(await page.evaluate(() => typeof (window as unknown as EchoWin).__termpolis_cursor_prefix?.()),
    'the text up to the cursor can be read').toBe('string')

  const stopRunner = startRunnerSampler()
  // OF25-DIAG (never lands): passive stamps around the burst. Main: each typed letter's terminal:write arrival, each
  // terminal:data send to the page, every process's CPU (getAppMetrics) and the whole machine's busy share every 100 ms.
  // Page: long animation frames and the keydowns' event timing. All times are epoch ms (timeOrigin + now()).
  await app.evaluate(({ app: eapp, ipcMain, BrowserWindow }) => {
    const clock = (): number => performance.timeOrigin + performance.now()
    const s = { writes: [] as number[], out: [] as [number, number][], cpu: [] as [number, string][], stop: () => {} }
    ;(globalThis as unknown as { __of25: typeof s }).__of25 = s
    const onWrite = (_e: unknown, p: { data?: unknown }): void => { if (typeof p?.data === 'string' && /^[a-z]$/.test(p.data)) s.writes.push(clock()) }
    ipcMain.on('terminal:write', onWrite)
    const wc = BrowserWindow.getAllWindows()[0].webContents
    const send = wc.send
    wc.send = function (channel: string, ...args: unknown[]) {
      if (channel === 'terminal:data' && typeof args[1] === 'string') s.out.push([clock(), (args[1] as string).length])
      return send.call(this, channel, ...args)
    }
    type Cpu = { times: { user: number; nice: number; sys: number; idle: number; irq: number } }
    const os = (process as unknown as { getBuiltinModule?: (m: string) => { cpus: () => Cpu[] } | undefined }).getBuiltinModule?.('os')
    const ticks = (): [number, number] => (os ? os.cpus() : []).reduce<[number, number]>((a, c) => { const t = c.times; return [a[0] + t.idle, a[1] + t.user + t.nice + t.sys + t.idle + t.irq] }, [0, 0])
    let prev = ticks()
    eapp.getAppMetrics()
    const timer = setInterval(() => {
      const now = ticks()
      const total = now[1] - prev[1]
      const machine = os && total > 0 ? 100 * (1 - (now[0] - prev[0]) / total) * os.cpus().length : -1
      prev = now
      const per = eapp.getAppMetrics().map((m) => `${m.type}${m.name ? ':' + m.name : ''}=${m.cpu.percentCPUUsage.toFixed(0)}`).join(',')
      s.cpu.push([clock(), `machine=${machine.toFixed(0)},${per}`])
    }, 100)
    s.stop = () => { clearInterval(timer); ipcMain.removeListener('terminal:write', onWrite); wc.send = send }
  })
  await page.evaluate(() => {
    const d = { loaf: [] as number[][], evt: [] as number[][], stop: () => {} }
    ;(window as unknown as { __of25: typeof d }).__of25 = d
    const obs: PerformanceObserver[] = []
    try {
      const o = new PerformanceObserver((list) => {
        for (const e of list.getEntries() as unknown as { startTime: number; duration: number; renderStart: number; blockingDuration?: number }[]) {
          d.loaf.push([e.startTime, e.duration, e.renderStart ? e.startTime + e.duration - e.renderStart : 0, e.blockingDuration ?? -1])
        }
      })
      o.observe({ type: 'long-animation-frame', buffered: false }); obs.push(o)
    } catch { /* no LoAF here */ }
    try {
      const o = new PerformanceObserver((list) => {
        for (const e of list.getEntries() as unknown as { name: string; startTime: number; processingStart: number; processingEnd: number; duration: number }[]) {
          if (e.name === 'keydown') d.evt.push([e.startTime, e.processingStart - e.startTime, e.processingEnd - e.processingStart, e.duration])
        }
      })
      o.observe({ type: 'event', durationThreshold: 16, buffered: false } as PerformanceObserverInit); obs.push(o)
    } catch { /* no event timing here */ }
    d.stop = () => { for (const o of obs) o.disconnect() }
  })

  // OF41-A0: the state before; the window shown and focused (macOS: the app activated, stealing focus); the state once
  // the window is key, waited for at most 5 s (logged, never asserted); the terminal's textarea focused again. Then main
  // snapshots at the first letter it is sent (key 0) and every 20 ms while a value changes (its timer's ticks and largest
  // gap counted), and the page at key 0's keydown and at the first draw after it.
  const a0Pre = await a0State()
  await app.evaluate(({ app: eapp, BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    w.show()
    if (process.platform === 'darwin') eapp.focus({ steal: true })
    w.focus()
  })
  const a0FocusFrom = Date.now()
  let a0FocusOk = false
  while (Date.now() - a0FocusFrom < 5000) {
    const st = await a0State()
    if (st.main.focused && st.page.hasFocus && st.page.vis === 'visible') { a0FocusOk = true; break }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  const a0FocusMs = Date.now() - a0FocusFrom
  await page.locator('.xterm-helper-textarea').first().focus()
  const a0Post = await a0State()
  await app.evaluate(({ app: eapp, ipcMain, BrowserWindow }) => {
    const a = (globalThis as unknown as { __of41a0: A0Main }).__of41a0
    const clock = (): number => performance.timeOrigin + performance.now()
    const snap = (): A0Snap => {
      const w = BrowserWindow.getAllWindows()[0]
      return [clock(), w.isVisible(), w.isFocused(), BrowserWindow.getFocusedWindow() !== null, process.platform === 'darwin' ? eapp.isHidden() : null]
    }
    const onWrite = (_e: unknown, p: { data?: unknown }): void => { if (!a.key0 && typeof p?.data === 'string' && /^[a-z]$/.test(p.data)) a.key0 = snap() }
    ipcMain.on('terminal:write', onWrite)
    let last = snap()
    a.samples.push(last)
    const timer = setInterval(() => {
      const s = snap()
      a.ticks++
      a.maxGap = Math.max(a.maxGap, s[0] - last[0])
      if (JSON.stringify(s.slice(1)) !== JSON.stringify(a.samples[a.samples.length - 1].slice(1))) a.samples.push(s)
      last = s
    }, 20)
    a.stop = () => { clearInterval(timer); ipcMain.removeListener('terminal:write', onWrite) }
  })
  await page.evaluate(() => {
    const w = window as unknown as EchoWin
    // A page reloaded since launch has lost its record: a fresh one says so in its first event.
    const g = window as unknown as { __of41a0p?: A0Page }
    const a = g.__of41a0p ?? (g.__of41a0p = { ev: [[performance.timeOrigin + performance.now(), 'record lost: page reloaded since launch']], key0: null, frame: null, off: null })
    const snap = (): [number, string, boolean] => [performance.timeOrigin + performance.now(), document.visibilityState, document.hasFocus()]
    window.addEventListener('keydown', (e) => {
      if (!a.key0 && /^[a-z]$/.test(e.key) && e.target instanceof Element && e.target.closest('.xterm')) a.key0 = snap()
    }, true)
    a.off = w.__termpolis_on_render?.((d) => { if (a.key0 && !a.frame && d.shown) a.frame = snap() }) ?? null
  })

  // A trace of the burst, for when each key's echo is on the screen (helpers/paintTrace.ts): the page's measures and the
  // compositor's frame reports only.
  const trace = await page.context().newCDPSession(page)
  const traced: TraceEvent[] = []
  trace.on('Tracing.dataCollected', (e) => { traced.push(...(e.value as unknown as TraceEvent[])) })
  // Whether the trace lost events (its buffer full): then a key's frame may be missing, which fails the run.
  const traceDone = new Promise<boolean>((resolve) => trace.once('Tracing.tracingComplete', (e) => resolve(!!(e as { dataLossOccurred?: boolean }).dataLossOccurred)))
  await trace.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: PAINT_TRACE } } as never)
  const marker = `tp-echo-${Date.now()}`

  // The page's side. A capture-phase keydown stamps each plain letter that reaches a terminal with its event's
  // timeStamp: the time the key was sent, which a page frozen meanwhile does not move. A poll of the text up to the
  // cursor stamps each key once the letters typed up to it end that text (the prompt never ends in a letter). Each draw
  // of the terminal's cursor row while the pane is laid out stamps the keys the text up to the cursor then holds as
  // drawn, and names each one's span from its keydown in the trace (keyMeasure).
  await page.evaluate(([win32, names]) => {
    const w = window as unknown as EchoWin
    const s: Echo = { down: [], taken: [], echo: [], keys: '', done: false, t0: performance.now(), remountAt: Number.NaN, long: [], unread: 0, pred0: null, pred0Closed: false, drawn: [], offDrawn: null }
    w.__typeEcho = s
    s.offDrawn = w.__termpolis_on_render?.((d) => {
      if (s.done || !d.shown || d.cursorY < d.start || d.cursorY > d.end) return
      const typed = w.__termpolis_cursor_prefix?.() ?? null
      if (typed === null) return
      let seen = 0
      for (let n = s.keys.length; n > 0; n--) if (typed.endsWith(s.keys.slice(0, n))) { seen = n; break }
      const now = performance.now()
      for (let i = 0; i < seen && i < names.length; i++) {
        if (!Number.isNaN(s.drawn[i])) continue
        s.drawn[i] = now
        performance.measure(names[i], { start: s.down[i], end: now })
      }
    }) ?? null
    // OF41-INSTR (diag only): each key's echo in the buffer timed by xterm's onWriteParsed, stamped in the handler.
    const ip: { parsed: number[]; off: (() => void) | null } = { parsed: [], off: null }
    ;(w as unknown as { __of41i?: typeof ip }).__of41i = ip
    ip.off = (w as unknown as { __termpolis_on_write_parsed?: (cb: () => void) => (() => void) | null }).__termpolis_on_write_parsed?.(() => {
      if (s.done) return
      const now = performance.now()
      const typed = w.__termpolis_cursor_prefix?.() ?? null
      if (typed === null) return
      let seen = 0
      for (let n = s.keys.length; n > 0; n--) if (typed.endsWith(s.keys.slice(0, n))) { seen = n; break }
      for (let i = 0; i < seen; i++) if (Number.isNaN(ip.parsed[i])) ip.parsed[i] = now
    }) ?? null
    // Passive: the browser hands over the long tasks it times anyway; keyDump reads them back once.
    try {
      s.observer = new PerformanceObserver((list) => { for (const e of list.getEntries()) s.long.push([e.startTime, e.duration]) })
      s.observer.observe({ type: 'longtask', buffered: true })
    } catch { /* no long-task timing here: the dump's long is [] */ }
    window.addEventListener('keydown', (e) => {
      if (!/^[a-z]$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return
      if (!(e.target instanceof Element) || !e.target.closest('.xterm')) return
      s.down.push(e.timeStamp)
      s.taken.push(performance.now())
      s.echo.push(Number.NaN)
      s.drawn.push(Number.NaN)
      ;(w as unknown as { __of41i?: { parsed: number[] } }).__of41i?.parsed.push(Number.NaN)
      s.keys += e.key
    }, true)
    const poll = (): void => {
      if (s.done) return
      const typed = w.__termpolis_cursor_prefix?.() ?? null
      if (typed === null) { s.unread++; setTimeout(poll, 1); return }
      let seen = 0
      for (let n = s.keys.length; n > 0; n--) if (typed.endsWith(s.keys.slice(0, n))) { seen = n; break }
      const now = performance.now()
      for (let i = 0; i < seen; i++) if (Number.isNaN(s.echo[i])) s.echo[i] = now
      // Key 0's prediction: what follows the cursor on its line, read from the first poll that shows key 0 until key 1
      // shows (and then never again). Windows only, where it is asserted: elsewhere the poll that times each echo makes
      // no reads beyond the text up to the cursor.
      if (win32 && seen >= 1 && !s.pred0Closed) {
        const line = w.__termpolis_cursor_line?.() ?? ''
        if (line.startsWith(typed) && line.length > typed.length) {
          const cols = w.__termpolis_terminal_size?.()?.cols ?? -1
          s.pred0 = { at: seen, text: line.slice(typed.length), cols, col: cols > 0 ? typed.length % cols : -1 }
          s.pred0Closed = true
        }
        if (seen > 1) s.pred0Closed = true
      }
      setTimeout(poll, 1)
    }
    poll()
  }, [process.platform === 'win32', [...KEYS].map((_, i) => keyMeasure(marker, i))] as const)
  expect(await page.evaluate(() => typeof (window as unknown as EchoWin).__typeEcho?.offDrawn),
    'the terminal\'s draws can be followed').toBe('function')

  // The keys are sent on a timer without waiting for the page to take each one, as a person types: a page frozen
  // meanwhile takes them late, and their timeStamps say when they were sent.
  const sent: Promise<void>[] = []
  for (let i = 0; i < KEYS.length; i++) {
    sent.push(page.keyboard.press(KEYS[i]))
    if (i === REMOUNT_AFTER - 1) {
      // Split View mounts every terminal pane afresh, on the same shell; clicked from the page so the focus stays put.
      await page.evaluate(() => {
        setTimeout(() => {
          const s = (window as unknown as EchoWin).__typeEcho
          if (s) s.remountAt = performance.now()
          // OF41 C0 (control, never lands): the Split View click is removed; the stamp and this hop stay, so the
          // keys and their timings are as N0's. Pure typing, no remount.
        }, 0)
      })
    }
    await new Promise((resolve) => setTimeout(resolve, KEY_GAP_MS))
  }
  await Promise.all(sent)
  await expect.poll(() => page.evaluate(() => {
    const s = (window as unknown as EchoWin).__typeEcho!
    return s.echo.filter((t) => Number.isNaN(t)).length
  }), { timeout: 60_000, message: 'every key that reached the terminal shows on its line' }).toBe(0)
    .catch(async (err: unknown) => { await keyDump('unechoed'); throw err })
  // Every echoed key is drawn in a frame while the pane is laid out; one that never is counts as never shown (below).
  await page.waitForFunction(() => (window as unknown as EchoWin).__typeEcho!.drawn.every((t) => !Number.isNaN(t)), null, { timeout: 10_000 }).catch(() => undefined)
  const r = await page.evaluate(() => {
    const s = (window as unknown as EchoWin).__typeEcho!
    s.done = true
    s.offDrawn?.()
    const ip = (window as unknown as { __of41i?: { parsed: number[]; off: (() => void) | null } }).__of41i
    ip?.off?.()
    ;(window as unknown as { __of41r?: Array<number | null> }).__of41r = ip ? ip.parsed.map((t) => (Number.isNaN(t) ? null : t)) : []
    const atEnd = (window as unknown as EchoWin).__termpolis_cursor_prefix?.() ?? null
    return { down: s.down.slice(), echo: s.echo.slice(), drawn: s.drawn.map((t) => (Number.isNaN(t) ? null : t)), keys: s.keys, unread: s.unread, atEnd, pred0: s.pred0 }
  })
  // The last frames' reports are written once each frame is presented: the trace runs on a while after the last draw.
  await new Promise((resolve) => setTimeout(resolve, 500))
  await trace.send('Tracing.end')
  const dataLoss = await traceDone
  await trace.detach().catch(() => {})
  {
    // OF41-TRACE (diag, never lands): the raw trace of the burst, kept whole (test-results/ is uploaded with each copy)
    // so what the compositor waited on while frames were held can be read from it. Written after the burst: no effect
    // on the keys or their times.
    const f = test.info().outputPath('of41-trace.json')
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, JSON.stringify({ v: 1, marker, dataLoss, categories: PAINT_TRACE, events: traced }))
    console.log(`[typing while the probe is pending] TRACE ${JSON.stringify({ v: 1, file: path.relative(process.cwd(), f), events: traced.length, dataLoss })}`)
  }
  {
    // OF41-A0: the line (epoch ms throughout).
    const m = await app.evaluate(() => {
      const a = (globalThis as unknown as { __of41a0: A0Main }).__of41a0
      a.stop()
      return { ev: a.ev, key0: a.key0, samples: a.samples, ticks: a.ticks, maxGap: Math.round(a.maxGap * 10) / 10 }
    })
    const p = await page.evaluate(() => {
      const a = (window as unknown as { __of41a0p?: A0Page }).__of41a0p
      a?.off?.()
      return a ? { ev: a.ev, key0: a.key0, frame: a.frame } : { ev: [[0, 'no page record']] as [number, string][], key0: null, frame: null }
    })
    console.log(`[typing while the probe is pending] A0 ${JSON.stringify({ v: 1, blocker: a0Blocker, pre: a0Pre, post: a0Post, focusOk: a0FocusOk, focusMs: a0FocusMs, key0Page: p.key0, framePage: p.frame, key0Main: m.key0, mainSamples: m.samples, mainTicks: m.ticks, mainMaxGapMs: m.maxGap, mainEvents: m.ev, pageEvents: p.ev })}`)
  }
  const pk = paintedKeys(traced, marker, r.down.length)
  let instrEv: Array<number | null> = []
  {
    // OF41-INSTR (diag only): per key, poll-timed echo vs event-timed parse, both from keydown (null if either is missing).
    const parsed = await page.evaluate(() => (window as unknown as { __of41r?: Array<number | null> }).__of41r ?? []).catch(() => [] as Array<number | null>)
    const r1 = (x: number): number => Math.round(x * 10) / 10
    const ev = r.down.map((d, i) => (parsed[i] == null ? null : r1((parsed[i] as number) - d)))
    instrEv = r.down.map((d, i) => (parsed[i] == null ? null : (parsed[i] as number) - d))
    const poll = r.down.map((d, i) => (Number.isNaN(r.echo[i]) ? null : r1(r.echo[i] - d)))
    const diff = r.down.map((_, i) => (ev[i] == null || poll[i] == null ? null : r1((poll[i] as number) - (ev[i] as number))))
    console.log(`[typing while the probe is pending] INSTR ${JSON.stringify({ v: 1, event: ev, poll, diff, maxAbsDiff: Math.max(0, ...diff.filter((x): x is number => x !== null).map(Math.abs)), missing: ev.filter((x) => x === null).length })}`)
  }
  console.log(`[typing while the probe is pending] PAINTED ${JSON.stringify({ v: 1, marker, pid: pk.pid, frames: pk.frames, named: pk.named, dataLoss, drawn: pk.drawn, submitted: pk.submitted, painted: pk.painted })}`)
  await keyDump('done')
  const runner = stopRunner?.() ?? null
  {
    // OF25-DIAG: every time in the page's own ms (main's epoch stamps minus the page's timeOrigin), as the KEYS line.
    const pd = await page.evaluate(() => {
      const d = (window as unknown as { __of25: { loaf: number[][]; evt: number[][]; stop: () => void } }).__of25
      d.stop()
      return { origin: performance.timeOrigin, loaf: d.loaf, evt: d.evt, cores: navigator.hardwareConcurrency }
    })
    const md = await app.evaluate(async ({ app: eapp }) => {
      const s = (globalThis as unknown as { __of25: { writes: number[]; out: [number, number][]; cpu: [number, string][]; stop: () => void } }).__of25
      s.stop()
      // The model folder as the app's own process sees it (cwd/resources/models, where localEmbedder and
      // crossEncoderRerank look outside a packaged build): file names and total bytes, for DIAG-AB's arm check.
      type Fs = { readdirSync: (p: string, o: { recursive: true }) => string[]; statSync: (p: string) => { isFile: () => boolean; size: number } }
      const fs = (process as unknown as { getBuiltinModule?: (m: string) => Fs | undefined }).getBuiltinModule?.('fs')
      const dir = `${process.cwd()}/resources/models`
      let models: { dir: string; files: string[]; bytes: number } | string = 'unread'
      try {
        const files = fs ? fs.readdirSync(dir, { recursive: true }).filter((f) => fs.statSync(`${dir}/${f}`).isFile()) : []
        models = { dir, files, bytes: files.reduce((a, f) => a + fs!.statSync(`${dir}/${f}`).size, 0) }
      } catch (e) { models = `error ${String(e)}` }
      const calls = ((globalThis as unknown as { __of25calls?: [string, number, number, string][] }).__of25calls ?? []).slice()
      // OF25-DIAG: which pid is which app process, so the runner sampler's pids get the app's own names.
      const pids = eapp.getAppMetrics().map((m) => [m.pid, `${m.type}${m.name ? ':' + m.name : ''}`] as [number, string])
      // OF25-DIAG: the memory host's own record (its messages, CPU every 100 ms, named spans), asked for after the burst.
      type HostDump = { t0: number; msgs: [string, string, string, number, number, number][]; cpu: [number, number, number, string, number, number][]; stamps: [string, number, number][] } | null
      const dumpFn = (globalThis as unknown as { __of25hostDump?: () => Promise<HostDump> }).__of25hostDump
      const host: HostDump = dumpFn ? await dumpFn() : null
      // OF25-PROOF: main's own named spans (the ingest-code handler, its semantic ingest and its graph build) and the
      // code-search probe's first hit.
      const mainStamps = ((globalThis as unknown as { __of25stamps?: { stamps: [string, number, number][] } }).__of25stamps?.stamps ?? []).slice()
      const search = (globalThis as unknown as { __of25search?: { asked: number; hitAt: number; errors: number } }).__of25search ?? null
      return { writes: s.writes, out: s.out, cpu: s.cpu, models, calls, pids, host, mainStamps, search }
    })
    const rel = (t: number): number => Math.round((t - pd.origin) * 10) / 10
    const r1 = (x: number): number => Math.round(x * 10) / 10
    console.log(`[typing while the probe is pending] OF25DIAG ${JSON.stringify({
      cores: pd.cores,
      models: md.models,
      writes: md.writes.map(rel),
      out: md.out.map(([t, n]) => [rel(t), n]),
      cpu: md.cpu.map(([t, v]) => [rel(t), v]),
      loaf: pd.loaf.map((x) => x.map(r1)),
      evt: pd.evt.map((x) => x.map(r1)),
      // OF25-DIAG: every memory call main made since launch (name, start, end in page ms, outcome:mode).
      calls: md.calls.map(([fn, a, b, how]) => [fn, rel(a), rel(b), how]),
      pids: md.pids,
      // OF25-PROOF: pane mount, main's spans and the code-search probe, all in page ms.
      mount: rel(mountAt),
      mainStamps: md.mainStamps.map(([n, a, b]) => [n, rel(a), rel(b)]),
      search: md.search && { asked: md.search.asked, errors: md.search.errors, hitAt: md.search.hitAt > 0 ? rel(md.search.hitAt) : null },
      host: md.host && {
        t0: rel(md.host.t0),
        msgs: md.host.msgs.map(([k, fn, lane, a, b, c]) => [k, fn, lane, rel(a), rel(b), rel(c)]),
        cpu: md.host.cpu.map(([t, c, th, live, blk, gap]) => [rel(t), c, th, live, blk, gap]),
        stamps: md.host.stamps.map(([n, a, b]) => [n, rel(a), rel(b)]),
      },
    })}`)
    if (runner) {
      for (const [k, v] of [['PS0', runner.ps0], ['PS1', runner.ps1]] as const) console.log(`[typing while the probe is pending] OF25RUNNER ${k} ${JSON.stringify(v)}`)
      console.log(`[typing while the probe is pending] OF25RUNNER SAMPLES ${JSON.stringify(runner.samples.map(([t, v]) => [Math.round((t - pd.origin) * 10) / 10, v]))}`)
    }
  }
  await page.keyboard.press('Enter')
  if (home) {
    // The shell saves the line typed to the scratch history: the run used the seeded file, not the user's own.
    assertScratchHome(home)
    const file = psReadLineHistoryPath(home)
    await expect.poll(() => (fs.existsSync(file) ? fs.statSync(file).size : 0), {
      timeout: 15_000, message: `the line typed is saved to the scratch history ${file}`,
    }).toBeGreaterThan(seeded)
  }
  // The shell's PSReadLine, as this run used it: its version, its PredictionSource and the history file it reads and
  // writes, asked of the shell itself once the burst is over, so a reading can be reproduced.
  const psrl = process.platform === 'win32' ? await readPsReadLine() : null
  if (psrl) console.log(`[typing while the probe is pending] PSREADLINE v=${psrl.version} src=${psrl.source} path=${psrl.path}`)
  // OF41-AB (diag only, never lands): which GPU paths this run took, read after the burst so it times nothing. The feature
  // status (gpu_compositing, rasterization, ...) and every field of the complete GPU info whose name or value names Skia,
  // Graphite, Ganesh, Dawn, raster or a backend.
  const gpuPaths = await Promise.race([
    app.evaluate(async ({ app: a }) => {
      const hits: Array<[string, unknown]> = []
      const walk = (v: unknown, at: string, depth: number): void => {
        if (hits.length >= 80 || depth > 6) return
        if (v && typeof v === 'object') { for (const [k, x] of Object.entries(v as Record<string, unknown>)) walk(x, at ? `${at}.${k}` : k, depth + 1); return }
        if (/skia|graphite|ganesh|dawn|raster|backend|angle|gl_?impl/i.test(at) || (typeof v === 'string' && /graphite|ganesh|dawn|skia/i.test(v))) hits.push([at, v])
      }
      const info = await a.getGPUInfo('complete')
      walk(info, '', 0)
      return { status: a.getGPUFeatureStatus(), hits }
    }),
    new Promise((resolve) => setTimeout(() => resolve({ error: 'getGPUInfo did not answer in 10 s' }), 10_000)),
  ]).catch((e: unknown) => ({ error: String(e) }))
  console.log(`[typing while the probe is pending] GPUPATHS ${JSON.stringify(gpuPaths)}`)
  await page.evaluate(() => { document.querySelector<HTMLElement>('button[title="Tab View"]')?.click() })

  const lat = r.down.map((d, i) => r.echo[i] - d).sort((a, b) => a - b)
  const n = lat.length
  const p95 = lat[Math.min(n - 1, Math.ceil(n * 0.95) - 1)]
  // To the frame that shows it: a key never drawn, or not traced to a frame, counts as never shown.
  const p95Of = (xs: Array<number | null>): number => {
    const v = xs.map((x) => x ?? Number.POSITIVE_INFINITY).sort((a, b) => a - b)
    return v.length ? v[Math.min(v.length - 1, Math.ceil(v.length * 0.95) - 1)] : Number.NaN
  }
  const sentP95 = p95Of(pk.submitted)
  // B1: keydown to the parse that put the key's echo in the buffer (onWriteParsed); a key with no event time is never.
  const bufP95 = p95Of(instrEv)
  const bufMissing = instrEv.filter((x) => x === null).length
  const shownP95 = p95Of(pk.painted)
  const pred = r.pred0 ? `at ${r.pred0.at} cols=${r.pred0.cols} col=${r.pred0.col} ${JSON.stringify(r.pred0.text)}` : 'none'
  const summary = `samples=${n} of ${KEYS.length} keys sent, buffer (onWriteParsed) p95=${bufP95.toFixed(1)} ms, ${bufMissing} without an event; poll (logged, not asserted) p50=${lat[Math.floor(n / 2)]?.toFixed(1)} ms p95=${p95?.toFixed(1)} ms max=${lat[n - 1]?.toFixed(1)} ms, cursor unread=${r.unread}, key 0 prediction ${pred}; to the frame drawn: ${r.drawn.filter((t) => t !== null).length} of ${n} drawn, ${pk.named} traced, p95 to the frame sent=${sentP95.toFixed(1)} ms, presented=${shownP95.toFixed(1)} ms`
  console.log(`[typing while the probe is pending] ${summary}`)
  test.info().annotations.push({ type: 'typing-while-pending', description: summary })
  // At the end of the burst the text up to the cursor is the command typed: 'echo ' and then exactly the keys.
  expect(r.atEnd, 'the text up to the cursor can be read at the end of the burst').not.toBeNull()
  const cmdAt = (r.atEnd ?? '').lastIndexOf('echo ')
  expect(cmdAt, `the command typed is up to the cursor: ${JSON.stringify(r.atEnd)}`).toBeGreaterThanOrEqual(0)
  expect((r.atEnd ?? '').slice(cmdAt + 'echo '.length), 'the text up to the cursor is the keys typed').toBe(r.keys)
  if (process.platform === 'win32') {
    // The realistic case, in every run: the history holds the line, so key 0 draws PSReadLine's prediction of the rest.
    expect(psrl, 'the shell reports its PSReadLine').not.toBeNull()
    expect(fs.realpathSync.native(psrl!.path).toLowerCase(), 'the shell keeps its history in the scratch home')
      .toBe(fs.realpathSync.native(psReadLineHistoryPath(home!)).toLowerCase())
    expect(r.pred0, `key 0 draws a prediction from the history: ${summary}`).not.toBeNull()
    // The cursor's row shows the prediction up to its right edge (the rest goes on the row below): exactly the rest of
    // the history's line, cut to the cells left on the row.
    const p = r.pred0!
    expect(p.cols, 'the terminal width can be read when key 0 shows').toBeGreaterThan(0)
    const want = KEYS.slice(p.at).slice(0, p.cols - p.col)
    expect(want.length, `the row has room for a prediction after key 0: ${summary}`).toBeGreaterThan(0)
    expect(p.text, `the prediction is the rest of the line in the history, cut to the row's ${p.cols - p.col} cells left`).toBe(want)
  }
  expect(n, `too few keys reached the terminal: ${summary}`).toBeGreaterThanOrEqual(MIN_SAMPLES)
  expect(instrEv.length, `every key sent has a buffer time from onWriteParsed: ${summary}`).toBe(r.down.length)
  expect(bufMissing, `every key's echo is parsed into the buffer (onWriteParsed): ${summary}`).toBe(0)
  expect(bufP95, `p95 keystroke echo over budget while the probe is pending: ${summary}`).toBeLessThan(P95_BUDGET_MS)
  // On the screen: every key drawn in a frame, that frame found in a whole trace, and the p95 to it within the bound.
  expect(dataLoss, 'the trace of the burst lost no events').toBe(false)
  expect(r.drawn.filter((t) => t === null).length, `every key echoed is drawn while the pane is laid out: ${summary}`).toBe(0)
  expect(pk.submitted.filter((t) => t === null).length, `every key drawn is traced to the frame that shows it: ${summary}`).toBe(0)
  expect(sentP95, `p95 keystroke to the frame that shows it over budget while the probe is pending: ${summary}`).toBeLessThan(P95_BUDGET_MS)
})

/**
 * OF25-DIAG (never lands): the whole runner's process table during the burst, on a Linux GitHub Actions runner ONLY
 * (never on a developer machine). Once at the start and end: `ps -eo pid,ppid,pcpu,rss,comm` (ps's pcpu is a
 * lifetime average, so it names the processes but cannot say who was busy at a given 100 ms). Every 100 ms: each
 * process's utime+stime from /proc/<pid>/stat, so a sample's delta is that process's CPU in that window, in % of one
 * core (100 ticks/s). Each sample keeps only the processes that used CPU in it.
 */
function startRunnerSampler(): (() => { ps0: string; ps1: string; samples: [number, string][]; tick: number }) | null {
  if (process.platform !== 'linux' || process.env.GITHUB_ACTIONS !== 'true') return null
  const ps = (): string => { try { return (process.getBuiltinModule('child_process') as typeof import('child_process')).execFileSync('ps', ['-eo', 'pid,ppid,pcpu,rss,comm', '--sort=-pcpu'], { encoding: 'utf8', timeout: 2000 }) } catch (e) { return `ps error ${String(e)}` } }
  // A Chromium child's comm is always 'electron': name it by its --type (and utility sub-type) from its command line, once.
  const roles = new Map<string, string>()
  const roleOf = (pid: string, comm: string): string => {
    let r = roles.get(pid)
    if (r === undefined) {
      r = comm
      try {
        const cl = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')
        const type = cl.find((x) => x.startsWith('--type='))?.slice(7)
        const sub = cl.find((x) => x.startsWith('--utility-sub-type='))?.slice(19)
        const name = cl.find((x) => x.startsWith('--service-sandbox-type=') || x.startsWith('--renderer-client-id='))
        if (comm === 'electron') r = `electron[${type ?? 'browser'}${sub ? ':' + sub : ''}${type === 'renderer' && name ? ':' + name.split('=')[1] : ''}]`
      } catch { /* gone */ }
      roles.set(pid, r)
    }
    return r
  }
  const read = (): Map<string, [string, number]> => {
    const m = new Map<string, [string, number]>()
    for (const pid of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(pid)) continue
      try {
        const st = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
        const close = st.lastIndexOf(')')
        const f = st.slice(close + 2).split(' ')
        m.set(pid, [roleOf(pid, st.slice(st.indexOf('(') + 1, close)), Number(f[11]) + Number(f[12])])
      } catch { /* gone */ }
    }
    return m
  }
  const ps0 = ps()
  const samples: [number, string][] = []
  let prev = read(); let prevT = Date.now()
  const tick = setInterval(() => {
    const now = read(); const t = Date.now(); const dt = (t - prevT) / 1000
    const busy: string[] = []
    for (const [pid, [comm, ticks]] of now) {
      const d = ticks - (prev.get(pid)?.[1] ?? ticks)
      if (d > 0) busy.push(`${pid}:${comm}=${Math.round(d / dt)}`)
    }
    samples.push([t, busy.join(',')]); prev = now; prevT = t
  }, 100)
  tick.unref() // a test that fails before the burst ends must not be held open by the sampler
  return () => { clearInterval(tick); return { ps0, ps1: ps(), samples, tick: 100 } }
}
