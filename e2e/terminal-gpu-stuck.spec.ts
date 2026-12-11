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
 *
 * Before the app quits, the spec prints the app's launch warm-up line (OF-25: the models load once the launch has settled
 * and typing pauses, src/main/launchWarmup.ts) from the app log in its profile, waiting for it at most WARMUP_WAIT_MS
 * from launch, so a CI log shows when the warm-up finished on that runner. It asserts nothing about it.
 */
import fs from 'fs'
import path from 'path'
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, removeDirs } from './helpers/world'
import { attachRendererLogOnFailure } from './helpers/rendererLog'
import { GPU_STUCK, type Win } from './helpers/gpuStuck'
import { makeScratchHome, seedShellHistory, assertScratchHome, psReadLineHistoryPath } from './helpers/shellHistory'
import os from 'os'
import zlib from 'zlib'
import { SourceMapConsumer } from 'source-map-js'

attachRendererLogOnFailure()

// OF25-DIAG W2 (never lands): name the work in a renderer frame of 50 ms or more. The renderer build keeps hidden
// source maps (electron.vite.config.ts), so a built position maps back to its source file, line and name.
const of25Maps = new Map<string, SourceMapConsumer | null>()
/** A built renderer position (line 1-based, column 0-based) as `source:line name`, or null if it maps to nothing. */
function of25Map(url: string, line: number, col0: number): string | null {
  const m = url.match(/out[\\/]renderer[\\/](.+\.js)$/)
  if (!m) return null
  let c = of25Maps.get(m[1])
  if (c === undefined) {
    const f = path.join(process.cwd(), 'out', 'renderer', m[1]) + '.map'
    try { c = fs.existsSync(f) ? new SourceMapConsumer(JSON.parse(fs.readFileSync(f, 'utf8'))) : null } catch { c = null }
    of25Maps.set(m[1], c)
  }
  if (!c) return null
  const p = c.originalPositionFor({ line, column: Math.max(0, col0) })
  return p.source ? `${p.source.replace(/^.*?((?:src|node_modules)\/)/, '$1')}:${p.line}${p.name ? ' ' + p.name : ''}` : null
}
/** One V8 stack line with its built position mapped: `at fn (url:line:col)` becomes `fn @ source:line name`. */
function of25Frame(l: string): string {
  const m = l.match(/^at (?:(.*?) \()?(.+?):(\d+):(\d+)\)?$/)
  if (!m) return l
  const src = of25Map(m[2], Number(m[3]), Number(m[4]) - 1)
  return `${m[1] ?? '?'} @ ${src ?? `${m[2].slice(-60)}:${m[3]}:${m[4]}`}`
}

type TraceEv = { name: string; cat?: string; ph: string; ts: number; dur?: number; pid: number; tid: number; args?: Record<string, unknown> }
/** The trace's work in the page's time window [from, to] (page ms). The page's `OF25W2 mark <now>` TimeStamp ties the
 *  trace clock to the page's performance.now() and names the renderer's main thread. Renderer main: every span of 2 ms
 *  or more (up to 600, all of 20 ms or more kept), with its nesting depth, and the timers installed. Browser and GPU
 *  main: spans of 30 ms or more. A span is [page ms, ms, depth, name, what its args name]. */
function of25Trace(raw: Buffer, from: number, to: number): unknown {
  const parsed = JSON.parse(raw.toString('utf8')) as TraceEv[] | { traceEvents: TraceEv[] }
  const evs = Array.isArray(parsed) ? parsed : parsed.traceEvents
  const tname = new Map<string, string>()
  for (const e of evs) if (e.ph === 'M' && e.name === 'thread_name') tname.set(`${e.pid}:${e.tid}`, String((e.args as { name?: string })?.name))
  const mark = evs.find((e) => e.name === 'TimeStamp' && /^OF25W2 mark /.test(String((e.args as { data?: { message?: string } })?.data?.message)))
  if (!mark) return { error: 'no mark', events: evs.length }
  const off = mark.ts - Number(String((mark.args as { data: { message: string } }).data.message).slice(12)) * 1000
  const pms = (ts: number): number => Math.round((ts - off) / 100) / 10
  const rkey = `${mark.pid}:${mark.tid}`
  const keyOf = (n: string): string[] => [...tname].filter(([, v]) => v === n).map(([k]) => k)
  const what = (a: Record<string, unknown> | undefined): string => {
    if (!a) return ''
    const parts: string[] = []
    for (const k of ['data', 'beginData', 'endData'] as const) {
      const d = a[k] as Record<string, unknown> | undefined
      if (!d || typeof d !== 'object') continue
      const url = typeof d.url === 'string' ? d.url : ''
      if (d.functionName || url) {
        const mapped = url && typeof d.lineNumber === 'number' ? of25Map(url, d.lineNumber, Number(d.columnNumber ?? 1) - 1) : null
        parts.push(`fn=${String(d.functionName ?? '')} ${mapped ?? `${url.slice(-50)}:${String(d.lineNumber ?? '')}:${String(d.columnNumber ?? '')}`}`)
      }
      for (const f of ['timerId', 'type', 'message', 'timeout', 'singleShot', 'dirtyObjects', 'totalObjects', 'elementCount', 'partialLayout', 'usedHeapSizeBefore', 'usedHeapSizeAfter']) {
        if (d[f] !== undefined) parts.push(`${f}=${String(d[f])}`)
      }
      const st = d.stackTrace as { functionName?: string; url?: string; lineNumber?: number; columnNumber?: number }[] | undefined
      if (Array.isArray(st)) parts.push('stack=' + st.slice(0, 5).map((f) => `${f.functionName || '?'} @ ${(f.url && of25Map(f.url, Number(f.lineNumber ?? 0) + 1, Number(f.columnNumber ?? 0))) ?? `${String(f.url ?? '').slice(-40)}:${String(f.lineNumber)}:${String(f.columnNumber)}`}`).join(' < '))
    }
    return parts.join(' ')
  }
  const spans = (key: string, min: number, cap: number, keep: number): unknown[] => {
    const own = evs.filter((e) => `${e.pid}:${e.tid}` === key && e.ph !== 'M').sort((a, b) => a.ts - b.ts)
    const out: { ts: number; dur: number; name: string; args?: Record<string, unknown> }[] = []
    const open: TraceEv[] = []
    for (const e of own) {
      if (e.ph === 'X') out.push({ ts: e.ts, dur: e.dur ?? 0, name: e.name, args: e.args })
      else if (e.ph === 'B') open.push(e)
      else if (e.ph === 'E') { const b = open.pop(); if (b) out.push({ ts: b.ts, dur: e.ts - b.ts, name: b.name, args: { ...b.args, ...(e.args ? { endData: (e.args as { endData?: unknown }).endData ?? e.args } : {}) } }) }
    }
    out.sort((a, b) => a.ts - b.ts || b.dur - a.dur)
    const ends: number[] = []
    const rows: [number, number, number, string, string][] = []
    for (const s of out) {
      while (ends.length && ends[ends.length - 1] <= s.ts) ends.pop()
      const depth = ends.length
      ends.push(s.ts + s.dur)
      const t = pms(s.ts)
      if (s.dur / 1000 < min || t + s.dur / 1000 < from || t > to) continue
      rows.push([t, Math.round(s.dur / 100) / 10, depth, s.name, what(s.args)])
    }
    return rows.length <= cap ? rows : rows.filter((r) => r[1] >= keep).concat(rows.filter((r) => r[1] < keep).slice(0, Math.max(0, cap - rows.filter((x) => x[1] >= keep).length))).sort((a, b) => a[0] - b[0])
  }
  const rEvs = evs.filter((e) => `${e.pid}:${e.tid}` === rkey && e.ph !== 'M')
  return {
    events: evs.length, rendererMain: tname.get(rkey), window: [from, to],
    rendererCovered: rEvs.length ? [pms(rEvs.reduce((m, e) => Math.min(m, e.ts), Infinity)), pms(rEvs.reduce((m, e) => Math.max(m, e.ts), -Infinity))] : null,
    renderer: spans(rkey, 2, 600, 20),
    timers: rEvs.filter((e) => e.name === 'TimerInstall' && pms(e.ts) >= from && pms(e.ts) <= to).slice(0, 200).map((e) => [pms(e.ts), what(e.args)]),
    browser: keyOf('CrBrowserMain').flatMap((k) => spans(k, 30, 100, 30)),
    gpu: keyOf('CrGpuMain').flatMap((k) => spans(k, 30, 100, 30)),
  }
}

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
})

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

  const stopRunner = startRunnerSampler()
  // OF25-DIAG W2 (never lands): a content trace over the burst (devtools.timeline, blink, v8; toplevel for the tasks'
  // own bounds), stopped once every key has echoed and read back into the OF25W2 TRACE line.
  const traceOn = await app.evaluate(async ({ contentTracing }) => {
    try {
      await contentTracing.startRecording({ included_categories: ['devtools.timeline', 'blink', 'v8', 'toplevel'], recording_mode: 'record-until-full', trace_buffer_size_in_kb: 256 * 1024 })
      return 'on'
    } catch (e) { return `error ${String(e)}` }
  })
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
    type Script = { sourceURL?: string; sourceFunctionName?: string; invoker?: string; invokerType?: string; duration: number; startTime: number; forcedStyleAndLayoutDuration?: number }
    const d = { loaf: [] as number[][], loafS: [] as unknown[], evt: [] as number[][], stop: () => {} }
    ;(window as unknown as { __of25: typeof d }).__of25 = d
    const obs: PerformanceObserver[] = []
    try {
      const o = new PerformanceObserver((list) => {
        for (const e of list.getEntries() as unknown as { startTime: number; duration: number; renderStart: number; styleAndLayoutStart?: number; blockingDuration?: number; scripts?: Script[] }[]) {
          d.loaf.push([e.startTime, e.duration, e.renderStart ? e.startTime + e.duration - e.renderStart : 0, e.blockingDuration ?? -1])
          // OF25-DIAG W: who ran in a frame of 50 ms or more (the Windows 112 ms task): its scripts' attribution, longest first.
          if (e.duration >= 50) {
            d.loafS.push({ t: Math.round(e.startTime), dur: Math.round(e.duration), styleLayout: e.styleAndLayoutStart ? Math.round(e.startTime + e.duration - e.styleAndLayoutStart) : 0,
              scripts: (e.scripts ?? []).slice().sort((a, b) => b.duration - a.duration).slice(0, 6).map((x) => ({ dur: Math.round(x.duration), at: Math.round(x.startTime), fn: x.sourceFunctionName, url: (x.sourceURL ?? '').slice(-80), inv: (x.invoker ?? '').slice(0, 80), type: x.invokerType, forced: Math.round(x.forcedStyleAndLayoutDuration ?? 0) })) })
          }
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
    // OF25-DIAG W2: every setTimeout callback that runs 50 ms or more, with the stack that scheduled it (captured at the
    // setTimeout call, formatted only for a slow one), the callback's name and its first source characters.
    const slow: unknown[] = []
    const rawSet = window.setTimeout as unknown as (h: unknown, d?: number, ...a: unknown[]) => number
    const limit = Error.stackTraceLimit
    Error.stackTraceLimit = 30
    const wrapped = function (handler: TimerHandler, delay?: number, ...args: unknown[]): number {
      if (typeof handler !== 'function') return rawSet.call(window, handler, delay, ...args)
      const at = new Error()
      const fn = handler as (...a: unknown[]) => unknown
      return rawSet.call(window, function (this: unknown) {
        const s0 = performance.now()
        try { return fn.apply(this, args) } finally {
          const dur = performance.now() - s0
          if (dur >= 50) slow.push({ at: Math.round(s0 * 10) / 10, dur: Math.round(dur * 10) / 10, delay: delay ?? 0, fn: fn.name, src: String(fn).slice(0, 240), stack: (at.stack ?? '').split('\n').slice(1, 30).map((l) => l.trim()) })
        }
      }, delay)
    }
    window.setTimeout = wrapped as unknown as typeof window.setTimeout
    // OF25-DIAG W3 (never lands): passive stamps that tell the slow frame's classes apart. (a) Notices: children added to
    // or removed from the notice stack (the overlay over the terminal area) and the app column's own children (the
    // banners under the main row), with their text; (b) document.fonts loading/loadingdone/loadingerror with the
    // families; (c) ResizeObserver on the terminal area and on every terminal pane (each .xterm's host), panes mounted by
    // the remount picked up by watchPanes(). All in the page's ms. No subtree observer over the terminals (their rows).
    const w3 = { notice: [] as unknown[], fonts: [] as unknown[], resize: [] as unknown[], stop: () => {}, watchPanes: () => {} }
    ;(window as unknown as { __of25w3: typeof w3 }).__of25w3 = w3
    const t1 = (): number => Math.round(performance.now() * 10) / 10
    const txt = (n: Node): string => (n.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 140)
    const tag = (n: Node): string => n instanceof Element ? `${n.tagName.toLowerCase()}${n.getAttribute('data-testid') ? '#' + n.getAttribute('data-testid') : ''}` : n.nodeName
    const stack = document.querySelector('[data-testid="notice-stack"]')
    const column = document.querySelector('main')?.parentElement?.parentElement ?? null
    const mo = new MutationObserver((records) => {
      const at = t1()
      for (const r of records) {
        const where = r.target === stack ? 'stack' : 'column'
        r.addedNodes.forEach((n) => w3.notice.push([at, where, 'add', tag(n), txt(n)]))
        r.removedNodes.forEach((n) => w3.notice.push([at, where, 'remove', tag(n), txt(n)]))
      }
    })
    if (stack) mo.observe(stack, { childList: true })
    if (column) mo.observe(column, { childList: true })
    w3.notice.push([t1(), 'setup', stack ? 'stack' : 'no stack', column ? 'column' : 'no column', stack ? txt(stack) : ''])
    const fontEv = (e: Event): void => {
      const faces = (e as unknown as { fontfaces?: { family: string; status: string }[] }).fontfaces ?? []
      w3.fonts.push([t1(), e.type, faces.map((f) => `${f.family}:${f.status}`).join(',')])
    }
    for (const ev of ['loading', 'loadingdone', 'loadingerror']) document.fonts.addEventListener(ev, fontEv)
    w3.fonts.push([t1(), 'setup', document.fonts.status, (document.fonts as unknown as { size?: number }).size ?? -1])
    const seen = new WeakMap<Element, string>()
    let panes = 0
    const ro = new ResizeObserver((entries) => {
      const at = t1()
      for (const e of entries) {
        const r = e.contentRect
        w3.resize.push([at, seen.get(e.target) ?? '?', Math.round(r.width * 10) / 10, Math.round(r.height * 10) / 10, e.target.isConnected ? 1 : 0])
      }
    })
    const area = document.querySelector('main > div.flex-1.overflow-hidden.relative')
    if (area) { seen.set(area, 'area'); ro.observe(area) }
    w3.watchPanes = () => {
      document.querySelectorAll('.xterm').forEach((x) => {
        const host = x.parentElement
        if (!host || seen.has(host)) return
        seen.set(host, `pane${panes++}`)
        ro.observe(host)
      })
    }
    w3.watchPanes()
    w3.stop = () => { mo.disconnect(); ro.disconnect(); for (const ev of ['loading', 'loadingdone', 'loadingerror']) document.fonts.removeEventListener(ev, fontEv) }
    // The mark ties the trace's clock to this page's performance.now().
    const now = performance.now()
    console.timeStamp(`OF25W2 mark ${now}`)
    ;(d as unknown as { slow: unknown[]; mark: number }).slow = slow
    ;(d as unknown as { mark: number }).mark = now
    d.stop = () => { for (const o of obs) o.disconnect(); window.setTimeout = rawSet as unknown as typeof window.setTimeout; Error.stackTraceLimit = limit }
  })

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
          // OF25-DIAG W3: the panes the remount mounts are watched for resizes too.
          const w3 = (window as unknown as { __of25w3?: { watchPanes: () => void } }).__of25w3
          requestAnimationFrame(() => w3?.watchPanes())
          setTimeout(() => w3?.watchPanes(), 500)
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
    return { down: s.down.slice(), echo: s.echo.slice(), keys: s.keys, unread: s.unread, atEnd, pred0: s.pred0, t0: s.t0, remountAt: s.remountAt }
  })
  // OF25-DIAG W3: the trace runs on 1 s past the last echo (W2's stopped at the echo and missed the late slow frames).
  await new Promise((resolve) => setTimeout(resolve, 1000))
  // OF25-DIAG W2: the trace stops once every key has echoed (W3: and 1 s more).
  const traceFile = path.join(os.tmpdir(), `of25w2-${process.pid}-${Date.now()}.json`)
  const traceStop = traceOn === 'on'
    ? await app.evaluate(async ({ contentTracing }, f) => { try { return await contentTracing.stopRecording(f) } catch (e) { return `error ${String(e)}` } }, traceFile)
    : traceOn
  await keyDump('done')
  const runner = stopRunner?.() ?? null
  {
    // OF25-DIAG: every time in the page's own ms (main's epoch stamps minus the page's timeOrigin), as the KEYS line.
    const pd = await page.evaluate(() => {
      const d = (window as unknown as { __of25: { loaf: number[][]; loafS: unknown[]; evt: number[][]; stop: () => void } }).__of25
      d.stop()
      const w2 = d as unknown as { slow: unknown[]; mark: number }
      const w3 = (window as unknown as { __of25w3?: { notice: unknown[]; fonts: unknown[]; resize: unknown[]; stop: () => void } }).__of25w3
      w3?.stop()
      return { origin: performance.timeOrigin, loaf: d.loaf, loafS: d.loafS, evt: d.evt, cores: navigator.hardwareConcurrency, slow: w2.slow, mark: w2.mark,
        w3: w3 ? { notice: w3.notice, fonts: w3.fonts, resize: w3.resize } : null }
    })
    const md = await app.evaluate(() => {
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
      return { writes: s.writes, out: s.out, cpu: s.cpu, models }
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
      loafS: pd.loafS,
    })}`)
    // OF25-DIAG W2: the slow timers' scheduling stacks, mapped to source; then the trace over the window from 500 ms
    // before the remount (or the burst's start) to 300 ms after the last echo, the raw trace saved gzipped beside it.
    type Slow = { at: number; dur: number; delay: number; fn: string; src: string; stack: string[] }
    console.log(`[typing while the probe is pending] OF25W2 SLOW ${JSON.stringify((pd.slow as Slow[]).map((x) => ({ ...x, stack: x.stack.map(of25Frame) })))}`)
    const lastEcho = Math.max(...r.echo.filter((t) => !Number.isNaN(t)))
    const from = Math.round((Number.isNaN(r.remountAt) ? r.t0 : r.remountAt - 500) * 10) / 10
    const to = Math.round((lastEcho + 1000) * 10) / 10
    let trace: unknown = { stop: traceStop }
    if (typeof traceStop === 'string' && !traceStop.startsWith('error') && fs.existsSync(traceStop)) {
      try {
        const raw = fs.readFileSync(traceStop)
        fs.writeFileSync(test.info().outputPath('of25w2-trace.json.gz'), zlib.gzipSync(raw))
        trace = { bytes: raw.length, ...(of25Trace(raw, from, to) as object) }
        fs.rmSync(traceStop, { force: true })
      } catch (e) { trace = { stop: traceStop, error: String(e) } }
    }
    console.log(`[typing while the probe is pending] OF25W2 TRACE ${JSON.stringify(trace)}`)
    console.log(`[typing while the probe is pending] OF25W3 STAMPS ${JSON.stringify({ window: [from, to], lastEcho: Math.round(lastEcho * 10) / 10, remountAt: Number.isNaN(r.remountAt) ? null : Math.round(r.remountAt * 10) / 10, ...(pd.w3 ?? { missing: true }) })}`)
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

/**
 * OF25-DIAG (never lands): the whole runner's process table during the burst, on a Linux GitHub Actions runner ONLY
 * (never on a developer machine). Once at the start and end: `ps -eo pid,ppid,pcpu,rss,comm` (ps's pcpu is a
 * lifetime average, so it names the processes but cannot say who was busy at a given 100 ms). Every 100 ms: each
 * process's utime+stime from /proc/<pid>/stat, so a sample's delta is that process's CPU in that window, in % of one
 * core (100 ticks/s). Each sample keeps only the processes that used CPU in it.
 */
function startRunnerSampler(): (() => { ps0: string; ps1: string; samples: [number, string][]; tick: number }) | null {
  if (process.platform !== 'linux' || process.env.GITHUB_ACTIONS !== 'true') return null
  const ps = (): string => { try { return (require('child_process') as typeof import('child_process')).execFileSync('ps', ['-eo', 'pid,ppid,pcpu,rss,comm', '--sort=-pcpu'], { encoding: 'utf8', timeout: 2000 }) } catch (e) { return `ps error ${String(e)}` } }
  const read = (): Map<string, [string, number]> => {
    const m = new Map<string, [string, number]>()
    for (const pid of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(pid)) continue
      try {
        const st = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
        const close = st.lastIndexOf(')')
        const f = st.slice(close + 2).split(' ')
        m.set(pid, [st.slice(st.indexOf('(') + 1, close), Number(f[11]) + Number(f[12])])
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
