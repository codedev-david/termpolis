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

/** OF41-DIAG (never lands): from the trace file, every complete event of 4 ms or more from 300 ms before key 0 to 1.5 s after,
 *  with its process and thread, in ms from key 0; and each thread's busy time (top-level events) in the 500 ms after the
 *  remount. Printed as one [OF-41] TRACE line; the file itself stays in test-results (uploaded with the run). */
function of41Trace(file: string): void {
  try {
    if (!file) { console.log('[OF-41] TRACE {"error":"no file"}'); return }
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { traceEvents?: Array<{ ph: string; pid: number; tid: number; ts: number; dur?: number; name: string; cat?: string; args?: { name?: string; data?: { message?: string } } }> }
    const ev = raw.traceEvents ?? []
    const proc = new Map<number, string>(); const thr = new Map<string, string>()
    for (const e of ev) {
      if (e.ph !== 'M') continue
      if (e.name === 'process_name') proc.set(e.pid, e.args?.name ?? '')
      if (e.name === 'thread_name') thr.set(`${e.pid}:${e.tid}`, e.args?.name ?? '')
    }
    const mark = (m: string): number => ev.find((e) => e.name === 'TimeStamp' && e.args?.data?.message === m)?.ts ?? Number.NaN
    const k0 = mark('OF41-K0'); const rm = mark('OF41-REMOUNT')
    const where = (e: { pid: number; tid: number }): string => `${proc.get(e.pid) ?? e.pid}/${thr.get(`${e.pid}:${e.tid}`) ?? e.tid}`
    const r1 = (v: number): number => Math.round(v / 100) / 10
    const big = ev.filter((e) => e.ph === 'X' && (e.dur ?? 0) >= 4000 && e.ts + (e.dur ?? 0) >= k0 - 300_000 && e.ts <= k0 + 1_500_000)
      .sort((a, b) => a.ts - b.ts).slice(0, 220)
      .map((e) => [r1(e.ts - k0), r1(e.dur ?? 0), where(e), e.name, (e.cat ?? '').slice(0, 40)])
    // Busy time per thread in [remount, remount + 500 ms]: only events not inside another on the same thread.
    const busy = new Map<string, number>(); const lastEnd = new Map<string, number>()
    for (const e of ev.filter((x) => x.ph === 'X' && x.ts >= rm && x.ts <= rm + 500_000).sort((a, b) => a.ts - b.ts)) {
      const key = where(e); const end = e.ts + (e.dur ?? 0)
      if (e.ts < (lastEnd.get(key) ?? -1)) continue
      lastEnd.set(key, end); busy.set(key, (busy.get(key) ?? 0) + (e.dur ?? 0))
    }
    const busyTop = [...busy.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => [k, r1(v)])
    console.log(`[OF-41] TRACE ${JSON.stringify({ events: ev.length, k0Found: !Number.isNaN(k0), remountMs: r1(rm - k0), big, busyTop })}`)
    // OF41-DIAG2 (never lands): what the GPU process does inside the longest raster task after the remount: every event on
    // any GPU-process thread inside it, by name (count, total ms), and the tiles the renderer rastered in the 400 ms after.
    const gpuPid = [...proc.entries()].find(([, n]) => /gpu/i.test(n))?.[0]
    const longest = ev.filter((e) => e.ph === 'X' && e.pid === gpuPid && e.name === 'RasterDecoderImpl::DoEndRasterCHROMIUM' && e.ts >= rm && e.ts <= rm + 600_000)
      .sort((a, b) => (b.dur ?? 0) - (a.dur ?? 0))[0]
    const inner = new Map<string, [number, number]>()
    if (longest) {
      const end = longest.ts + (longest.dur ?? 0)
      for (const e of ev) {
        if (e.pid !== gpuPid || e.ts < longest.ts || e.ts > end || e === longest) continue
        const k = `${thr.get(`${e.pid}:${e.tid}`) ?? e.tid}|${e.ph}|${e.name}`
        const v = inner.get(k) ?? [0, 0]; v[0]++; v[1] += e.dur ?? 0; inner.set(k, v)
      }
    }
    const innerTop = [...inner.entries()].sort((a, b) => b[1][1] - a[1][1] || b[1][0] - a[1][0]).slice(0, 60).map(([k, v]) => [k, v[0], r1(v[1])])
    const tiles = ev.filter((e) => e.name === 'RasterTask' && e.ts >= rm && e.ts <= rm + 400_000)
      .map((e) => [r1(e.ts - rm), r1(e.dur ?? 0), JSON.stringify((e.args as { tileData?: unknown } | undefined)?.tileData ?? {}).slice(0, 160)])
    console.log(`[OF-41] INNER ${JSON.stringify({ longest: longest ? [r1(longest.ts - rm), r1(longest.dur ?? 0)] : null, innerTop, tiles: tiles.slice(0, 40) })}`)
  } catch (e) { console.log(`[OF-41] TRACE {"error":${JSON.stringify(String(e))}}`) }
}

test('a terminal pane mounted while the probe is pending takes typing within the typing bound', async () => {
  // OF25-PREBURST (never lands): +50 s for the quiet wait (at most 40 s) and the warm-up write (at most 10 s) added below.
  // OF25-REPROOF (never lands): +90 s for the forced write's vector to land after the burst (at most 90 s).
  test.setTimeout(290_000)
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

  // OF25-PREBURST (never lands): before the burst the memory host is made quiet: the pane's code index has finished (its
  // handler's span is kept; or 15 s pass with none started) and main waits on no memory call for 1 s, at most 40 s in all.
  // Then one warm-up write the same as the forced one (so the model is loaded and warm in every copy), and quiet again.
  type Of25Force = { a: number; b: number; id: string; durable: boolean; err: string }
  const quietWait = async (holdMs: number, capMs: number, needIngest: boolean): Promise<{ ms: number; ok: boolean; ingest: boolean }> => {
    const t0 = Date.now()
    let quietSince = -1
    for (;;) {
      const st = await app.evaluate(() => {
        const g = globalThis as unknown as { __of25pending?: () => number; __of25stamps?: { stamps: [string, number, number][] } }
        return { pending: g.__of25pending?.() ?? -1, ingest: (g.__of25stamps?.stamps ?? []).some(([n]) => n === 'ingest:handler') }
      })
      const now = Date.now()
      const ingestOk = !needIngest || st.ingest || now - t0 > 15_000
      if (st.pending === 0 && ingestOk) { if (quietSince < 0) quietSince = now; if (now - quietSince >= holdMs) return { ms: now - t0, ok: true, ingest: st.ingest } } else quietSince = -1
      if (now - t0 > capMs) return { ms: now - t0, ok: false, ingest: st.ingest }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  const of25Seed = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  // A code chunk past the model's 512-token cap: the longest inference a code-index write can ask for.
  const of25Text = (tag: string): string => Array.from({ length: 60 }, (_, i) =>
    `export function preburst_${tag}_${i}(value: number, scale = ${i}): number { return value * scale + ${i * 7} } // ${of25Seed}`).join('\n')
  const quiet1 = await quietWait(1000, 40_000, true)
  await app.evaluate((_e, a) => { (globalThis as unknown as { __of25forceWrite: (c: string, p: string) => unknown }).__of25forceWrite(a.c, a.p) }, { c: of25Text('warm'), p: project })
  await expect.poll(() => app.evaluate(() => ((globalThis as unknown as { __of25forces?: Of25Force[] }).__of25forces ?? [])[0]?.b ?? -1),
    { timeout: 10_000, message: 'the warm-up write is answered' }).toBeGreaterThan(0)
  const quiet2 = await quietWait(500, 10_000, false)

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
    // OF25-PREBURST (never lands): main's event-loop lag, a 10 ms interval's lateness, kept when over 5 ms.
    const lag: [number, number][] = []
    ;(s as unknown as { lag: typeof lag }).lag = lag
    let lagLast = clock()
    const lagTimer = setInterval(() => { const t = clock(); if (t - lagLast - 10 > 5) lag.push([t, t - lagLast - 10]); lagLast = t }, 10)
    const timer = setInterval(() => {
      const now = ticks()
      const total = now[1] - prev[1]
      const machine = os && total > 0 ? 100 * (1 - (now[0] - prev[0]) / total) * os.cpus().length : -1
      prev = now
      const per = eapp.getAppMetrics().map((m) => `${m.type}${m.name ? ':' + m.name : ''}=${m.cpu.percentCPUUsage.toFixed(0)}`).join(',')
      s.cpu.push([clock(), `machine=${machine.toFixed(0)},${per}`])
    }, 100)
    s.stop = () => { clearInterval(timer); clearInterval(lagTimer); ipcMain.removeListener('terminal:write', onWrite); wc.send = send }
  })
  await page.evaluate(() => {
    const d = { loaf: [] as number[][], evt: [] as number[][], raf: [] as number[][], scripts: [] as (string | number)[][], stop: () => {} }
    ;(window as unknown as { __of25: typeof d }).__of25 = d
    const obs: PerformanceObserver[] = []
    // OF25-PREBURST (never lands): every frame's start and its gap to the next, while the burst runs.
    let rafOn = true, rafPrev = -1
    const rafTick = (t: number): void => { if (rafPrev >= 0) d.raf.push([rafPrev, t - rafPrev]); rafPrev = t; if (rafOn) requestAnimationFrame(rafTick) }
    requestAnimationFrame(rafTick)
    try {
      type LoafScript = { invoker?: string; sourceFunctionName?: string; sourceURL?: string; startTime: number; duration: number; forcedStyleAndLayoutDuration?: number }
      const o = new PerformanceObserver((list) => {
        for (const e of list.getEntries() as unknown as { startTime: number; duration: number; renderStart: number; blockingDuration?: number; scripts?: LoafScript[] }[]) {
          d.loaf.push([e.startTime, e.duration, e.renderStart ? e.startTime + e.duration - e.renderStart : 0, e.blockingDuration ?? -1])
          // OF25-PREBURST: the scripts the long frame ran (invoker, function, file, start, length, forced layout).
          for (const sc of e.scripts ?? []) d.scripts.push([e.startTime, sc.invoker ?? '', sc.sourceFunctionName ?? '', (sc.sourceURL ?? '').split('/').pop() ?? '', sc.startTime, sc.duration, sc.forcedStyleAndLayoutDuration ?? -1])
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
    d.stop = () => { rafOn = false; for (const o of obs) o.disconnect() }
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
      if (s.down.length === 0) console.timeStamp('OF41-K0') // OF41-DIAG (never lands): key 0 in the trace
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

  // OF25-PREBURST (never lands): the forced write starts in main (as the code index sends one), and the first key is sent
  // 100 ms later by this process's clock; the real gap is read back (the write's start in main, key 0's keydown in the page).
  // OF41-DIAG (never lands): a Chrome trace of every process (renderer, compositor, GPU, browser) across the burst, for the
  // long frame right after the remount. Started before the forced write, stopped once every key has echoed.
  const of41Started = await app.evaluate(async ({ contentTracing }) => {
    await contentTracing.startRecording({
      included_categories: ['toplevel', 'cc', 'gpu', 'viz', 'blink', 'input', 'benchmark', 'devtools.timeline',
        'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'disabled-by-default-viz.gpu_composite_time',
        'disabled-by-default-gpu.service', 'disabled-by-default-cc.debug.scheduler.frames', 'latencyInfo',
        // OF41-DIAG2 (never lands): Skia and Dawn inside a raster task, the cc layers and the display lists (what is drawn).
        'skia', 'disabled-by-default-skia', 'disabled-by-default-skia.gpu', 'disabled-by-default-skia.gpu.cache', 'skia.gpu',
        'gpu.dawn', 'disabled-by-default-gpu.dawn', 'gpu.angle', 'disabled-by-default-gpu.decoder', 'shaders',
        'disabled-by-default-cc.debug', 'disabled-by-default-cc.debug.display_items', 'disabled-by-default-devtools.timeline.picture',
        'disabled-by-default-devtools.timeline.layers'],
      excluded_categories: ['*'], trace_buffer_size_in_kb: 300_000,
    } as unknown as Electron.TraceConfig)
    return true
  }).catch((e: unknown) => { console.log(`[OF-41] trace not started: ${String(e)}`); return false })
  const forceA = await app.evaluate((_e, a) => {
    const f = (globalThis as unknown as { __of25forceWrite: (c: string, p: string) => { a: number } }).__of25forceWrite(a.c, a.p)
    return f.a
  }, { c: of25Text('force'), p: project })
  { const wait = forceA + 100 - Date.now(); if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait)) }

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
          console.timeStamp('OF41-REMOUNT') // OF41-DIAG (never lands): the remount click in the trace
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
  if (of41Started) of41Trace(await app.evaluate(async ({ contentTracing }, p) => await contentTracing.stopRecording(p), test.info().outputPath('of41-trace.json')).catch(() => ''))
  await keyDump('done')
  // OF25-PREBURST (never lands): the forced write is answered (durable, not dropped) before its record is read.
  await expect.poll(() => app.evaluate(() => ((globalThis as unknown as { __of25forces?: { b: number }[] }).__of25forces ?? [])[1]?.b ?? -1),
    { timeout: 30_000, message: 'the forced write is answered' }).toBeGreaterThan(0)
  // OF25-REPROOF (never lands): the forced write was persisted without its vector; the vector is embedded from the deferred
  // queue once typing stops and lands as an embPatch line, kept on the host as the span vec:land:<id>. Wait for it (90 s at
  // most, the host's record read once a second); whether it came, and when, is printed and asserted after the dump.
  const forcedId = await app.evaluate(() => ((globalThis as unknown as { __of25forces?: { id: string }[] }).__of25forces ?? [])[1]?.id ?? '')
  let vecLanded = true
  await expect.poll(() => app.evaluate(async (_e, id) => {
    const dumpFn = (globalThis as unknown as { __of25hostDump?: () => Promise<{ stamps: [string, number, number][] } | null> }).__of25hostDump
    const d = dumpFn ? await dumpFn() : null
    return !!d && d.stamps.some(([n]) => n === `vec:land:${id}`)
  }, forcedId), { timeout: 90_000, intervals: [1000], message: 'the forced write\'s vector lands' }).toBe(true).catch(() => { vecLanded = false })
  const runner = stopRunner?.() ?? null
  {
    // OF25-DIAG: every time in the page's own ms (main's epoch stamps minus the page's timeOrigin), as the KEYS line.
    const pd = await page.evaluate(() => {
      const d = (window as unknown as { __of25: { loaf: number[][]; evt: number[][]; raf: number[][]; scripts: (string | number)[][]; stop: () => void } }).__of25
      d.stop()
      return { origin: performance.timeOrigin, loaf: d.loaf, evt: d.evt, raf: d.raf, scripts: d.scripts, cores: navigator.hardwareConcurrency }
    })
    const md = await app.evaluate(async ({ app: eapp }) => {
      const s = (globalThis as unknown as { __of25: { writes: number[]; out: [number, number][]; cpu: [number, string][]; lag: [number, number][]; stop: () => void } }).__of25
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
      type HostDump = { t0: number; msgs: [string, string, string, number, number, number][]; cpu: [number, number, number, string, number, number][]; stamps: [string, number, number][];
        pid: number; hostTid: number; tasks: [number, [number, string, number, number][]][]; worker: { tid: number; stamps: [string, number, number][] } | null;
        defer?: { queued: number; kills: number; landed: number } } | null
      const dumpFn = (globalThis as unknown as { __of25hostDump?: () => Promise<HostDump> }).__of25hostDump
      const host: HostDump = dumpFn ? await dumpFn() : null
      // OF25-PROOF: main's own named spans (the ingest-code handler, its semantic ingest and its graph build) and the
      // code-search probe's first hit.
      const mainStamps = ((globalThis as unknown as { __of25stamps?: { stamps: [string, number, number][] } }).__of25stamps?.stamps ?? []).slice()
      const search = (globalThis as unknown as { __of25search?: { asked: number; hitAt: number; errors: number } }).__of25search ?? null
      const forces = ((globalThis as unknown as { __of25forces?: { a: number; b: number; id: string; durable: boolean; err: string }[] }).__of25forces ?? []).slice()
      return { writes: s.writes, out: s.out, cpu: s.cpu, lag: s.lag, models, calls, pids, host, mainStamps, search, forces }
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
      // OF25-PREBURST: the quiet waits, the warm-up and forced writes, main's loop lag, the page's frames and long-frame scripts.
      quiet: [quiet1, quiet2],
      forces: md.forces.map((f) => ({ a: rel(f.a), b: f.b > 0 ? rel(f.b) : null, id: f.id, durable: f.durable, err: f.err })),
      lag: md.lag.map(([t, v]) => [rel(t), r1(v)]),
      raf: pd.raf.map((x) => x.map(r1)),
      scripts: pd.scripts.map((x) => x.map((v) => (typeof v === 'number' ? r1(v) : v))),
      search: md.search && { asked: md.search.asked, errors: md.search.errors, hitAt: md.search.hitAt > 0 ? rel(md.search.hitAt) : null },
      host: md.host && {
        t0: rel(md.host.t0),
        msgs: md.host.msgs.map(([k, fn, lane, a, b, c]) => [k, fn, lane, rel(a), rel(b), rel(c)]),
        cpu: md.host.cpu.map(([t, c, th, live, blk, gap]) => [rel(t), c, th, live, blk, gap]),
        stamps: md.host.stamps.map(([n, a, b]) => [n, rel(a), rel(b)]),
        // OF25-D0: the host's pid, its JS thread's tid, its threads every 100 ms (changed rows), the embedding worker.
        pid: md.host.pid,
        hostTid: md.host.hostTid,
        tasks: (md.host.tasks ?? []).map(([t, rows]) => [rel(t), rows]),
        worker: md.host.worker && { tid: md.host.worker.tid, stamps: md.host.worker.stamps.map(([n, a, b]) => [n, rel(a), rel(b)]) },
        defer: md.host.defer ?? null,
      },
    })}`)
    // OF25-REPROOF (never lands): the bars on the forced write. It is answered durable with no error before the dump; its
    // vector lands (vec:land) and starts after typing stops (the last key's keydown, page ms).
    const forced = md.forces[1]
    const lastKey = Math.max(...r.down.filter((t) => Number.isFinite(t)))
    const land = (md.host?.stamps ?? []).find(([n]) => n === `vec:land:${forcedId}`)
    const vec = { id: forcedId, durable: forced?.durable ?? false, err: forced?.err ?? 'no record', landed: vecLanded && !!land,
      landAt: land ? rel(land[1]) : null, lastKey: r1(lastKey), embeds: (md.host?.stamps ?? []).filter(([n]) => n.endsWith(`:${forcedId}`)).map(([n, a, b]) => [n.split(':')[1], rel(a), rel(b)]) }
    console.log(`[typing while the probe is pending] OF25VEC ${JSON.stringify(vec)}`)
    expect(vec.durable && vec.err === '', `the forced write is durable with no error before the dump: ${JSON.stringify(vec)}`).toBe(true)
    expect(vec.landed, `the forced write's vector lands: ${JSON.stringify(vec)}`).toBe(true)
    expect(vec.landAt!, `the forced write's vector lands after typing stops: ${JSON.stringify(vec)}`).toBeGreaterThan(lastKey)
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
