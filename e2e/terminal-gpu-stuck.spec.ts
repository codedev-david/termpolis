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

/**
 * MACGPU (diagnostic, wip/macgpu, never lands): the same test under three launches, in ONE job so the arms share a runner,
 * counterbalanced (harness, soft, hw, then hw, soft, harness). Only the app's launch differs; the bar, the keys, the
 * Split View remount and every assertion are main's.
 *   harness = main's launch for this spec (macOS/Windows: the harness's forced SwiftShader ANGLE switches; Linux: no switch).
 *   soft    = no harness switch + TERMPOLIS_DISABLE_GPU=1: the product's own escape hatch (gpuPolicy.ts), i.e.
 *             app.disableHardwareAcceleration() + --disable-gpu: software compositing, no GPU process work for the page.
 *   hw      = no switch at all (TERMPOLIS_PERF_HW=1): what a user launches, on the runner's own (paravirtual) GPU.
 * Each arm logs one MACGPU line (JSON) before its assertions, so a red arm still reports.
 */
type ArmName = 'harness' | 'soft' | 'hw'
type Arm = { name: ArmName; round: number }
const ARMS: Arm[] = [
  { name: 'harness', round: 1 }, { name: 'soft', round: 1 }, { name: 'hw', round: 1 },
  { name: 'hw', round: 2 }, { name: 'soft', round: 2 }, { name: 'harness', round: 2 },
]
const MACGPU_PREFIX = '[MACGPU] '

async function launchArm(arm: Arm): Promise<void> {
  ensureE2eBuild()
  project = makeRepo(`gpustuckterm-${arm.name}${arm.round}`, PROJECT_FILES)
  home = process.platform === 'win32' ? makeScratchHome() : undefined
  // harness: main's launch (Linux: the user's launch, OF-GPUSTUCK-LINUX; elsewhere the harness's forced SwiftShader).
  // soft and hw: no harness switch; soft adds the product's TERMPOLIS_DISABLE_GPU=1 escape hatch.
  const hwBefore = process.env.TERMPOLIS_PERF_HW
  if (arm.name !== 'harness' || process.platform === 'linux') process.env.TERMPOLIS_PERF_HW = '1'
  else delete process.env.TERMPOLIS_PERF_HW
  const env: Record<string, string> = { TERMPOLIS_DISABLE_GPU: arm.name === 'soft' ? '1' : '0', ...(home ? { USERPROFILE: home } : {}) }
  let launched: Awaited<ReturnType<typeof launchWorldApp>>
  try {
    launched = await launchWorldApp({ init: [GPU_STUCK], webglAnswer: false, env })
  } finally {
    if (hwBefore === undefined) delete process.env.TERMPOLIS_PERF_HW
    else process.env.TERMPOLIS_PERF_HW = hwBefore
  }
  app = launched.app
  page = launched.page
  userDataDir = launched.userDataDir
}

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

/** MACGPU: settles to null after `ms`, or on any error: an instrument never fails or holds the test. */
async function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([p.catch(() => null), new Promise<null>((done) => { timer = setTimeout(() => done(null), ms) })])
  } finally {
    clearTimeout(timer)
  }
}

type LoopHist = { enable(): void; disable(): void; percentile(p: number): number; max: number; count?: number }
/** MACGPU: Node's own event-loop-delay histogram in the MAIN process (off Windows every key and its echo cross it:
 *  renderer -> main -> ptyHost and back; directTyping.ts is win32 only), enabled just before the keys are sent and read once after the last echo. No JS timer callback. */
async function startMainLoop(): Promise<boolean> {
  const ok = await within(app.evaluate(() => {
    const proc = process as unknown as { getBuiltinModule?: (n: string) => { monitorEventLoopDelay?: (o: { resolution: number }) => LoopHist } | undefined }
    const ph = proc.getBuiltinModule?.('node:perf_hooks')
    if (!ph?.monitorEventLoopDelay) return false
    const h = ph.monitorEventLoopDelay({ resolution: 10 })
    h.enable()
    ;(globalThis as unknown as { __macgpuLoop?: LoopHist }).__macgpuLoop = h
    return true
  }), 5_000)
  return ok === true
}
async function stopMainLoop(started: boolean): Promise<{ n: number; p50: number; p99: number; max: number } | null> {
  if (!started) return null
  return within(app.evaluate(() => {
    const g = globalThis as unknown as { __macgpuLoop?: LoopHist }
    const h = g.__macgpuLoop
    if (!h) return null
    h.disable()
    delete g.__macgpuLoop
    // The histogram records the interval between its own 10 ms firings (ns): the lateness is the excess.
    const late = (ns: number): number => Math.round((ns / 1e6 - 10) * 10) / 10
    return { n: h.count ?? -1, p50: late(h.percentile(50)), p99: late(h.percentile(99)), max: late(h.max) }
  }), 5_000)
}

const r1 = (x: number): number => Math.round(x * 10) / 10
const pctl = (xs: number[], q: number): number => {
  const a = xs.filter((x) => Number.isFinite(x)).sort((m, n) => m - n)
  return a.length ? a[Math.min(a.length - 1, Math.ceil(a.length * q) - 1)] : Number.NaN
}

/** MACGPU: the arm's one machine-readable line, logged before the test's assertions so a red arm still reports. */
async function armLine(arm: Arm, n: number, lat: number[], p95: number, mainLoop: Awaited<ReturnType<typeof stopMainLoop>>): Promise<void> {
  // Where each key's time went: sent -> the page's keydown listener ran (input), then taken -> echo up to the cursor
  // (renderer -> main -> ptyHost -> shell -> back -> xterm's buffer). Long tasks are the page's own (>= 50 ms).
  const page1 = await within(page.evaluate(() => {
    const s = (window as unknown as EchoWin).__typeEcho
    if (!s) return null
    for (const e of s.observer?.takeRecords() ?? []) s.long.push([e.startTime, e.duration])
    const long = s.long.filter(([start, dur]) => start + dur >= s.t0)
    return {
      input: s.down.map((d, i) => s.taken[i] - d),
      after: s.taken.map((t, i) => s.echo[i] - t),
      longN: long.length, longMax: long.reduce((m, [, d]) => Math.max(m, d), 0),
      renderer: document.querySelector('.xterm .xterm-screen canvas') ? 'webgl' : 'dom',
    }
  }), 5_000)
  // What Chromium actually did with the launch: the arm is valid only if this says so.
  const gpu = await within(app.evaluate(({ app: a }) => a.getGPUFeatureStatus() as unknown as Record<string, string>), 5_000)
  const info = await within(app.evaluate(async ({ app: a }) => {
    const i = (await a.getGPUInfo('basic')) as { auxAttributes?: Record<string, unknown>; gpuDevice?: Array<Record<string, unknown>> }
    const aux = i.auxAttributes ?? {}
    return { glRenderer: aux.glRenderer ?? null, glImpl: aux.glImplementationParts ?? null, devices: (i.gpuDevice ?? []).map((d) => `${d.vendorId}:${d.deviceId}${d.active ? '*' : ''}`) }
  }), 8_000)
  // The product's own typing trace (typingTrace.ts, on by default): T1 renderer -> main and T2 pty write -> first
  // output, for 1 printable key in 10, cumulative since launch (only 'echo ' and the burst were typed).
  const trace = await within(page.evaluate(async () => {
    const api = (window as unknown as { termpolis?: { collectDiagnostics?: () => Promise<{ data?: { typing?: { t1?: unknown; t2?: unknown } } }> } }).termpolis
    const d = await api?.collectDiagnostics?.()
    const t = d?.data?.typing
    return t ? { t1: t.t1 ?? null, t2: t.t2 ?? null } : null
  }), 20_000)
  const line = {
    v: 1, spec: 'gpu-stuck', arm: arm.name, round: arm.round, os: process.platform, runner: process.env.RUNNER_NAME ?? null,
    samples: n, keys: KEYS.length, p50: r1(lat[Math.floor(n / 2)]), p95: r1(p95), max: r1(lat[n - 1]),
    pass: n >= MIN_SAMPLES && p95 < P95_BUDGET_MS, budgetMs: P95_BUDGET_MS,
    inputP95: page1 ? r1(pctl(page1.input, 0.95)) : null, inputMax: page1 ? r1(pctl(page1.input, 1)) : null,
    afterTakenP95: page1 ? r1(pctl(page1.after, 0.95)) : null, afterTakenMax: page1 ? r1(pctl(page1.after, 1)) : null,
    longN: page1?.longN ?? null, longMax: page1 ? r1(page1.longMax) : null, renderer: page1?.renderer ?? null,
    mainLoop, trace,
    gpu: gpu ? { compositing: gpu.gpu_compositing ?? null, webgl: gpu.webgl ?? null, raster: gpu.rasterization ?? null } : null,
    gpuInfo: info,
  }
  console.log(MACGPU_PREFIX + JSON.stringify(line))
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

async function typingBurst(arm: Arm): Promise<void> {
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
  await page.evaluate((win32) => {
    const w = window as unknown as EchoWin
    const s: Echo = { down: [], taken: [], echo: [], keys: '', done: false, t0: performance.now(), remountAt: Number.NaN, long: [], unread: 0, pred0: null, pred0Closed: false }
    w.__typeEcho = s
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

  const loopStarted = await startMainLoop()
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
  const mainLoop = await stopMainLoop(loopStarted)
  await keyDump('done')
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
  await page.evaluate(() => { document.querySelector<HTMLElement>('button[title="Tab View"]')?.click() })

  const lat = r.down.map((d, i) => r.echo[i] - d).sort((a, b) => a - b)
  const n = lat.length
  const p95 = lat[Math.min(n - 1, Math.ceil(n * 0.95) - 1)]
  const pred = r.pred0 ? `at ${r.pred0.at} cols=${r.pred0.cols} col=${r.pred0.col} ${JSON.stringify(r.pred0.text)}` : 'none'
  const summary = `samples=${n} of ${KEYS.length} keys sent, p50=${lat[Math.floor(n / 2)]?.toFixed(1)} ms p95=${p95?.toFixed(1)} ms max=${lat[n - 1]?.toFixed(1)} ms, cursor unread=${r.unread}, key 0 prediction ${pred}`
  console.log(`[typing while the probe is pending] ${summary}`)
  test.info().annotations.push({ type: 'typing-while-pending', description: summary })
  await armLine(arm, n, lat, p95, mainLoop)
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
}

for (const arm of ARMS) {
  test.describe(`[${arm.name} ${arm.round}]`, () => {
    test.beforeAll(async () => { await launchArm(arm) })
    test.afterAll(async () => {
      await quitApp(app)
      removeDirs([userDataDir, project, home])
    })
    test(`[${arm.name} ${arm.round}] a terminal pane mounted while the probe is pending takes typing within the typing bound`, async () => {
      test.setTimeout(150_000)
      await typingBurst(arm)
    })
  })
}
