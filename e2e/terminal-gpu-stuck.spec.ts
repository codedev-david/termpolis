/**
 * OF25-WINLOAF (diag, never lands; DSN 12-12): OF25-MAINFB's head plus a page-side long-animation-frame observer (with each
 * frame's script attribution) next to the long-task one, and the moment the terminals switch to the DOM renderer. No CDP,
 * no profiler, nothing attached to the main process: it reads what the browser already times, to name what runs in the
 * 92-360 ms long task a Windows copy shows.
 *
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
 * Each run also logs every key as one KEYS line (keyDump below), so a slow key can be read from a CI log: when it was
 * sent, taken and echoed, when Split View was clicked, and the page's long tasks. It only reads clocks the test
 * already handles and a passive long-task observer: no frame loop, no extra timer, and the keys go out as before.
 *
 * OF25-MAINFB (diag, never lands; DSN 12-12): main's spec as is, launched as a user is: TERMPOLIS_PERF_HW=1 for this
 * one launch, so launchWorldApp passes no GPU switch (no forced SwiftShader) and Chromium picks the GPU itself. After
 * the burst (it times nothing) one GPUPATHS line (feature status, backend fields, the GPU switches main holds) and one
 * HWINFO line (GPU device, OS, displays, window and idle state), as OF41-FB and OF41-HW log them. main's assertions
 * and bars are unchanged, so a copy's pass or fail is main's :154 verdict on the user-faithful launch.
 */
import fs from 'fs'
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, removeDirs } from './helpers/world'
import { attachRendererLogOnFailure } from './helpers/rendererLog'
import { GPU_STUCK, type Win } from './helpers/gpuStuck'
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
  // OF25-MAINFB (diag only): no GPU switch from the harness for this launch (launchWorldApp reads it at launch only).
  const hwBefore = process.env.TERMPOLIS_PERF_HW
  process.env.TERMPOLIS_PERF_HW = '1'
  let launched: Awaited<ReturnType<typeof launchWorldApp>>
  try {
    launched = await launchWorldApp({ init: [GPU_STUCK], webglAnswer: false, ...(home ? { env: { USERPROFILE: home } } : {}) })
  } finally {
    if (hwBefore === undefined) delete process.env.TERMPOLIS_PERF_HW
    else process.env.TERMPOLIS_PERF_HW = hwBefore
  }
  app = launched.app
  page = launched.page
  userDataDir = launched.userDataDir
})

test.afterAll(async () => {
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
  /** OF25-WINLOAF: the long animation frames (>= 50 ms) with their scripts, and the observer that collects them. */
  loaf: unknown[]; loafObserver?: PerformanceObserver
  /** Polls that found no terminal to read the cursor of (a pane between two mounts). */
  unread: number
  /** The text after the cursor (PSReadLine's inline prediction) once key 0 shows: `at` keys shown then. Read only from
   *  the first poll that sees key 0 until key 1 shows, so the burst's later keys are polled exactly as before. `cols`
   *  is the terminal's width then (-1 if unread) and `col` the cursor's column (the text up to the cursor, its wrapped
   *  rows full width, modulo cols): the row has cols - col cells left for the prediction. */
  pred0: { at: number; text: string; cols: number; col: number } | null; pred0Closed: boolean
}
type EchoWin = Win & {
  __typeEcho?: Echo; __termpolis_terminal_lines?: () => string[]
  /** The cursor's whole logical line (TerminalPane.tsx's readCursorLine). */
  __termpolis_cursor_line?: () => string
  /** The cursor's logical line up to the cursor, or null with no terminal (TerminalPane.tsx's readCursorPrefix). */
  __termpolis_cursor_prefix?: () => string | null
  /** The active terminal's grid (TerminalPane.tsx's readTerminalSize). */
  __termpolis_terminal_size?: () => { cols: number; rows: number } | null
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

  // The page's side. A capture-phase keydown stamps each plain letter that reaches a terminal with its event's
  // timeStamp: the time the key was sent, which a page frozen meanwhile does not move. A poll of the text up to the
  // cursor stamps each key once the letters typed up to it end that text (the prompt never ends in a letter).
  // OF25-WINLOAF: stamp (on the page's clock) the moment the terminals switch to the DOM renderer (the probe's 3000 ms
  // give-up), to say whether a long frame is that switch.
  await page.evaluate(() => {
    const w = window as unknown as { __domAt?: number[] }
    w.__domAt = []
    const orig = console.info
    console.info = (...a: unknown[]): void => { if (String(a[0]).includes('terminals render on the DOM')) w.__domAt!.push(performance.now()); orig.apply(console, a) }
  })
  await page.evaluate((win32) => {
    const w = window as unknown as EchoWin
    const s: Echo = { down: [], taken: [], echo: [], keys: '', done: false, t0: performance.now(), remountAt: Number.NaN, long: [], loaf: [], unread: 0, pred0: null, pred0Closed: false }
    w.__typeEcho = s
    // Passive: the browser hands over the long tasks it times anyway; keyDump reads them back once.
    try {
      s.observer = new PerformanceObserver((list) => { for (const e of list.getEntries()) s.long.push([e.startTime, e.duration]) })
      s.observer.observe({ type: 'longtask', buffered: true })
    } catch { /* no long-task timing here: the dump's long is [] */ }
    // OF25-WINLOAF: long animation frames, each with the scripts that ran in it (source, function, invoker, time, forced layout).
    try {
      type Scr = { invoker?: string; invokerType?: string; sourceURL?: string; sourceFunctionName?: string; sourceCharPosition?: number; duration: number; executionStart?: number; forcedStyleAndLayoutDuration?: number; pauseDuration?: number }
      type Loaf = { startTime: number; duration: number; blockingDuration?: number; renderStart?: number; styleAndLayoutStart?: number; firstUIEventTimestamp?: number; scripts?: Scr[] }
      const r1 = (x: number | undefined): number | null => (x === undefined ? null : Math.round(x * 10) / 10)
      const take = (list: PerformanceObserverEntryList | PerformanceEntryList): void => {
        for (const e of ('getEntries' in list ? list.getEntries() : list) as unknown as Loaf[]) {
          s.loaf.push({
            start: r1(e.startTime), dur: r1(e.duration), blocking: r1(e.blockingDuration), renderStart: r1(e.renderStart), styleStart: r1(e.styleAndLayoutStart), firstUI: r1(e.firstUIEventTimestamp),
            scripts: (e.scripts ?? []).map((x) => ({ inv: x.invoker, type: x.invokerType, src: x.sourceURL ? x.sourceURL.replace(/^.*\//, '') : '', fn: x.sourceFunctionName, pos: x.sourceCharPosition, dur: r1(x.duration), exec: r1(x.executionStart), forced: r1(x.forcedStyleAndLayoutDuration), pause: r1(x.pauseDuration) })),
          })
        }
      }
      s.loafObserver = new PerformanceObserver((list) => take(list))
      s.loafObserver.observe({ type: 'long-animation-frame', buffered: true })
      ;(s as unknown as { loafTake: typeof take }).loafTake = take
    } catch { /* no long-animation-frame timing here: the LOAF line says so */ }
    window.addEventListener('keydown', (e) => {
      if (!/^[a-z]$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return
      if (!(e.target instanceof Element) || !e.target.closest('.xterm')) return
      s.down.push(e.timeStamp)
      s.taken.push(performance.now())
      s.echo.push(Number.NaN)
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
  }, process.platform === 'win32')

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
          document.querySelector<HTMLElement>('button[title="Split View"]')?.click()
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
  const r = await page.evaluate(() => {
    const s = (window as unknown as EchoWin).__typeEcho!
    s.done = true
    const atEnd = (window as unknown as EchoWin).__termpolis_cursor_prefix?.() ?? null
    return { down: s.down.slice(), echo: s.echo.slice(), keys: s.keys, unread: s.unread, atEnd, pred0: s.pred0 }
  })
  await keyDump('done')
  {
    // OF25-WINLOAF: one LOAF line: the long animation frames that ended after the typing began (>= 50 ms each, as the browser
    // times them), each with its scripts, and the DOM-renderer stamps, all on the page's clock; supported says whether the
    // browser has the entry type at all (so "no frames" and "no support" are told apart).
    const out = await page.evaluate(() => {
      const s = (window as unknown as EchoWin).__typeEcho as (Echo & { loafTake?: (l: PerformanceEntryList) => void }) | undefined
      if (!s) return null
      if (s.loafObserver && s.loafTake) s.loafTake(s.loafObserver.takeRecords())
      const supported = PerformanceObserver.supportedEntryTypes.includes('long-animation-frame')
      const dom = (window as unknown as { __domAt?: number[] }).__domAt ?? []
      const frames = (s.loaf as Array<{ start: number; dur: number }>).filter((f) => f.start + f.dur >= s.t0)
      return { v: 1, supported, t0: Math.round(s.t0 * 10) / 10, domAt: dom.map((x) => Math.round(x * 10) / 10), frames }
    }).catch(() => null)
    console.log('[typing while the probe is pending] LOAF ' + JSON.stringify(out))
    // GSL-DIAG: per pane mount [asked, landed, early chunks, replayPending, reply ok, reply length] on the page's clock.
    console.log('[typing while the probe is pending] REPLAY ' + JSON.stringify(await page.evaluate(() => (window as unknown as { __gslReplay?: unknown[] }).__gslReplay ?? null).catch(() => null)))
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
  // OF41-AB, as OF25-MAINFB logs it (diag only, never lands): which GPU paths this run took, read after the burst so it times nothing. The feature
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
      const sw = (n: string): string | boolean => (a.commandLine.hasSwitch(n) ? a.commandLine.getSwitchValue(n) || true : false)
      const switches = Object.fromEntries(['use-angle', 'use-gl', 'enable-unsafe-swiftshader', 'ignore-gpu-blocklist', 'disable-gpu', 'disable-software-rasterizer', 'disable-skia-graphite'].map((n) => [n, sw(n)]))
      return { status: a.getGPUFeatureStatus(), hits, switches, disableGpuEnv: process.env.TERMPOLIS_DISABLE_GPU ?? null }
    }),
    new Promise((resolve) => setTimeout(() => resolve({ error: 'getGPUInfo did not answer in 10 s' }), 10_000)),
  ]).catch((e: unknown) => ({ error: String(e) }))
  console.log(`[typing while the probe is pending] GPUPATHS ${JSON.stringify(gpuPaths)}`)
  // OF41-HW, as OF25-MAINFB logs it (diag only, never lands): which machine, GPU and display this run had, read after the burst (header).
  const hwInfo = await Promise.race([
    app.evaluate(async ({ app: a, screen, BrowserWindow, powerMonitor }) => {
      // Electron's own APIs only: the evaluated function has no require or import in the main process.
      const g = (await a.getGPUInfo('complete')) as { gpuDevice?: unknown; machineModelName?: unknown; machineModelVersion?: unknown; auxAttributes?: Record<string, unknown> }
      const aux = g.auxAttributes ?? {}
      const pick = (k: string): unknown => aux[k] ?? null
      const win = BrowserWindow.getAllWindows()[0]
      return {
        gpuDevice: g.gpuDevice ?? null,
        driver: { glRenderer: pick('glRenderer'), glVendor: pick('glVendor'), glVersion: pick('glVersion'), driverVendor: pick('driverVendor'), driverVersion: pick('driverVersion') },
        machine: { model: g.machineModelName ?? null, modelVersion: g.machineModelVersion ?? null },
        os: { platform: process.platform, systemVersion: process.getSystemVersion(), arch: process.arch, memGB: Math.round(process.getSystemMemoryInfo().total / 2 ** 20) },
        displays: screen.getAllDisplays().map((d) => ({ id: d.id, label: d.label, internal: d.internal, size: d.size, scaleFactor: d.scaleFactor, displayFrequency: d.displayFrequency, colorDepth: d.colorDepth })),
        primary: screen.getPrimaryDisplay().id,
        window: win ? { visible: win.isVisible(), focused: win.isFocused(), minimized: win.isMinimized(), bounds: win.getBounds(), display: screen.getDisplayMatching(win.getBounds()).id } : null,
        idleState: powerMonitor.getSystemIdleState(60),
        onBattery: powerMonitor.isOnBatteryPower(),
      }
    }),
    new Promise((resolve) => setTimeout(() => resolve({ error: 'HWINFO did not answer in 10 s' }), 10_000)),
  ]).catch((e: unknown) => ({ error: String(e) }))
  const pageVisibility = await page.evaluate(() => document.visibilityState).catch((e: unknown) => `error: ${String(e)}`)
  console.log(`[typing while the probe is pending] HWINFO ${JSON.stringify({ ...(hwInfo as object), pageVisibility })}`)
  await page.evaluate(() => { document.querySelector<HTMLElement>('button[title="Tab View"]')?.click() })

  const lat = r.down.map((d, i) => r.echo[i] - d).sort((a, b) => a - b)
  const n = lat.length
  const p95 = lat[Math.min(n - 1, Math.ceil(n * 0.95) - 1)]
  const pred = r.pred0 ? `at ${r.pred0.at} cols=${r.pred0.cols} col=${r.pred0.col} ${JSON.stringify(r.pred0.text)}` : 'none'
  const summary = `samples=${n} of ${KEYS.length} keys sent, p50=${lat[Math.floor(n / 2)]?.toFixed(1)} ms p95=${p95?.toFixed(1)} ms max=${lat[n - 1]?.toFixed(1)} ms, cursor unread=${r.unread}, key 0 prediction ${pred}`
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
  expect(p95, `p95 keystroke echo over budget while the probe is pending: ${summary}`).toBeLessThan(P95_BUDGET_MS)
})
