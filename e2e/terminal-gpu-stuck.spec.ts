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
 * OF49-L0 (diag, never lands; zero src/ changes). Where a slow key's time sits on Linux, logged as one L0 line per run
 * BEFORE the spec's own assertions, which are main's, unchanged. Per key, from its keydown (page clock): mainIn, main's
 * ipcMain saw the key's terminal:write (an added listener); mainOut, main sent the echo as terminal:data (the window's
 * webContents.send wrapped for the burst); drawn, the DOM renderer wrote the cursor's row while the pane was laid out
 * (a MutationObserver on the page; main has no onRender hook); sent and presented, the frame carrying that draw left
 * the renderer and was presented (helpers/paintTrace.ts on a CDP trace of PAINT_TRACE only); poll, the spec's own
 * measure. Main's times are put on the page's clock as epoch ms minus the page's timeOrigin. xterm's parse has no hook
 * on main (onWriteParsed is product code), so it is not timed: it lies between mainOut and min(drawn, poll). Every
 * hook only pushes its time (and the string it already holds) during the burst; keys are matched afterwards. One CLOCK
 * per run: main's and the page's epoch clocks compared through the runner, logged with its bound in the L0 line.
 *
 * OF49-L0FB (diag, never lands; LEAD): L0 launched as a real user is, the P-FB change only: no GPU switch from the
 * harness (gpuArgs: []), no TERMPOLIS_DISABLE_GPU. A SWITCHES line names the GPU switches main holds, the env var and
 * Chromium's feature status, so a copy can show none was set. Nothing else differs from L0.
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
  const launched = await launchWorldApp({ init: [GPU_STUCK], webglAnswer: false, gpuArgs: [], ...(home ? { env: { USERPROFILE: home } } : {}) })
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
  /** Polls that found no terminal to read the cursor of (a pane between two mounts). */
  unread: number
  /** The text after the cursor (PSReadLine's inline prediction) once key 0 shows: `at` keys shown then. Read only from
   *  the first poll that sees key 0 until key 1 shows, so the burst's later keys are polled exactly as before. `cols`
   *  is the terminal's width then (-1 if unread) and `col` the cursor's column (the text up to the cursor, its wrapped
   *  rows full width, modulo cols): the row has cols - col cells left for the prediction. */
  pred0: { at: number; text: string; cols: number; col: number } | null; pred0Closed: boolean
  /** OF49-L0: each write of a terminal's rows by the DOM renderer: when, and the text up to the cursor then (null when
   *  that terminal sat in the parking div, display:none). Matched to the keys only after the burst. */
  draws: Array<[number, string | null]>; mo?: MutationObserver
  /** OF49-L0 (descriptive): the observer's callbacks from the first keydown to the end, and their summed time. */
  moN: number; moMs: number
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

  // OF49-L0: main's side of each key (header): its terminal:write in, its echo's terminal:data out, epoch ms.
  await app.evaluate(({ BrowserWindow, ipcMain }) => {
    const now = (): number => performance.timeOrigin + performance.now()
    const CAP = 20_000
    const st = { inp: [] as Array<[number, string]>, out: [] as Array<[number, string]>, wrapped: 0, stop: () => {} }
    const onWrite = (_e: unknown, msg: { data?: unknown }): void => { if (st.inp.length < CAP && typeof msg?.data === 'string') st.inp.push([now(), msg.data]) }
    ipcMain.on('terminal:write', onWrite)
    const undo: Array<() => void> = []
    for (const win of BrowserWindow.getAllWindows()) {
      const wc = win.webContents
      const orig = wc.send
      wc.send = function (channel: string, ...args: unknown[]) {
        if (channel === 'terminal:data' && st.out.length < CAP && typeof args[1] === 'string') st.out.push([now(), args[1]])
        return orig.call(this, channel, ...args)
      }
      st.wrapped++
      undo.push(() => { wc.send = orig })
    }
    st.stop = () => { ipcMain.removeListener('terminal:write', onWrite); for (const u of undo) u() }
    ;(globalThis as unknown as { __of49?: typeof st }).__of49 = st
  })
  // OF49-L0: a trace of the burst, the page's measures and the compositor's frame reports only (helpers/paintTrace.ts).
  const trace = await page.context().newCDPSession(page)
  const traced: TraceEvent[] = []
  trace.on('Tracing.dataCollected', (e) => { traced.push(...(e.value as unknown as TraceEvent[])) })
  const traceDone = new Promise<boolean>((resolve) => trace.once('Tracing.tracingComplete', (e) => resolve(!!(e as { dataLossOccurred?: boolean }).dataLossOccurred)))
  await trace.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: PAINT_TRACE } } as never)
  const marker = `tp-echo-${Date.now()}`

  // The page's side. A capture-phase keydown stamps each plain letter that reaches a terminal with its event's
  // timeStamp: the time the key was sent, which a page frozen meanwhile does not move. A poll of the text up to the
  // cursor stamps each key once the letters typed up to it end that text (the prompt never ends in a letter).
  await page.evaluate(([win32, names]) => {
    const w = window as unknown as EchoWin
    const s: Echo = { down: [], taken: [], echo: [], keys: '', done: false, t0: performance.now(), remountAt: Number.NaN, long: [], unread: 0, pred0: null, pred0Closed: false, draws: [], moN: 0, moMs: 0 }
    w.__typeEcho = s
    // OF49-L0 (LEAD condition 1): each write of a terminal's rows by the DOM renderer only pushes its time and the text up
    // to the cursor then (a read of xterm's buffer, as the poll makes; no layout: whether the pane is parked is read from
    // the DOM, the parking div being main's only hidden slot). No matching, no measure, no logging during the burst.
    // Its own load is logged (LEAD): each callback from the first keydown on adds 1 and its duration to two counters.
    s.mo = new MutationObserver((recs) => {
      if (s.done) return
      const c0 = performance.now()
      try {
        for (const m of recs) {
          const el = m.target instanceof Element ? m.target : m.target.parentElement
          if (!el?.closest('.xterm-rows')) continue
          const parked = el.closest('[data-terminal-parking]') !== null || !el.isConnected
          s.draws.push([performance.now(), parked ? null : (w.__termpolis_cursor_prefix?.() ?? null)])
          return
        }
      } finally {
        if (s.down.length > 0) { s.moN++; s.moMs += performance.now() - c0 }
      }
    })
    s.mo.observe(document.body, { childList: true, subtree: true, characterData: true })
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
  }, [process.platform === 'win32', [...KEYS].map((_, i) => keyMeasure(marker, i))] as const)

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
  // OF49-L0: until a draw of a laid-out pane shows every key, at most 10 s (one never drawn logs as null), polled every
  // 50 ms (no frame loop).
  await page.waitForFunction(() => {
    const s = (window as unknown as EchoWin).__typeEcho!
    return s.draws.some(([, typed]) => typed !== null && typed.endsWith(s.keys))
  }, null, { timeout: 10_000, polling: 50 }).catch(() => undefined)
  const r = await page.evaluate(([names]) => {
    const s = (window as unknown as EchoWin).__typeEcho!
    s.done = true
    s.mo?.disconnect()
    // OF49-L0: each key drawn at the first draw of a laid-out pane whose text up to the cursor ends with the keys up to
    // it; its span from the keydown named in the trace now, after the burst, with both ends given (keyMeasure).
    const drawn: Array<number | null> = s.down.map(() => null)
    for (const [t, typed] of s.draws) {
      if (typed === null) continue
      let seen = 0
      for (let n = s.keys.length; n > 0; n--) if (typed.endsWith(s.keys.slice(0, n))) { seen = n; break }
      for (let i = 0; i < seen; i++) if (drawn[i] === null && t >= s.down[i]) drawn[i] = t
    }
    drawn.forEach((t, i) => { if (t !== null && i < names.length) performance.measure(names[i], { start: s.down[i], end: t }) })
    const atEnd = (window as unknown as EchoWin).__termpolis_cursor_prefix?.() ?? null
    return { down: s.down.slice(), echo: s.echo.slice(), keys: s.keys, unread: s.unread, atEnd, pred0: s.pred0, drawn, draws: s.draws.length, moN: s.moN, moMs: s.moMs, origin: performance.timeOrigin }
  }, [[...KEYS].map((_, i) => keyMeasure(marker, i))] as const)
  {
    // OF49-L0 (diag, never lands): the frames' reports are written once each frame is presented, so the trace runs on a
    // while after the last draw; then main's record, and one L0 line, before any assertion.
    await new Promise((resolve) => setTimeout(resolve, 500))
    await trace.send('Tracing.end')
    const dataLoss = await traceDone
    await trace.detach().catch(() => {})
    const f = test.info().outputPath('of49-trace.json')
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, JSON.stringify({ v: 1, marker, dataLoss, categories: PAINT_TRACE, events: traced }))
    const pk = paintedKeys(traced, marker, r.down.length)
    // OF49-L0 (LEAD condition 2): one clock. Every stamp is epoch ms, performance.timeOrigin + performance.now() in its
    // own process (the page's keydown timeStamp and draws plus the page's timeOrigin). How far main's and the page's
    // epoch clocks disagree is measured here: 5 round trips each, bracketed by the test runner's own epoch clock; the
    // tightest gives each process's offset to the runner +- half its round trip.
    const runnerNow = (): number => performance.timeOrigin + performance.now()
    const bracket = async (ask: () => Promise<number>): Promise<{ off: number; half: number }> => {
      let best = { off: Number.NaN, half: Number.POSITIVE_INFINITY }
      for (let k = 0; k < 5; k++) {
        const a = runnerNow()
        const x = await ask()
        const b = runnerNow()
        if ((b - a) / 2 < best.half) best = { off: x - (a + b) / 2, half: (b - a) / 2 }
      }
      return best
    }
    const mc = await bracket(() => app.evaluate(() => performance.timeOrigin + performance.now()))
    const pc = await bracket(() => page.evaluate(() => performance.timeOrigin + performance.now()))
    const clock = { mainMinusPage: Math.round((mc.off - pc.off) * 100) / 100, bound: Math.round((mc.half + pc.half) * 100) / 100 }
    const m = await app.evaluate(() => {
      const st = (globalThis as unknown as { __of49?: { inp: Array<[number, string]>; out: Array<[number, string]>; wrapped: number; stop: () => void } }).__of49
      if (!st) return null
      st.stop()
      return { inp: st.inp, out: st.out, wrapped: st.wrapped }
    })
    // Each key's time in main: the first record after which the stream (escape sequences, an unfinished one at its end
    // and control characters dropped) ends with the keys up to it, as the poll reads the text up to the cursor.
    const strip = (x: string): string => x.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]|\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*)?$|[\x00-\x1f\x7f]/g, '')
    const firstSeen = (recs: Array<[number, string]>): Array<number | null> => {
      const at: Array<number | null> = r.down.map(() => null)
      let raw = ''
      for (const [t, data] of recs) {
        // The raw stream is kept (an escape sequence may be split between two records) and stripped whole each time.
        raw = (raw + data).slice(-4000)
        const tail = strip(raw)
        let seen = 0
        for (let n = r.keys.length; n > 0; n--) if (tail.endsWith(r.keys.slice(0, n))) { seen = n; break }
        for (let i = 0; i < seen; i++) if (at[i] === null) at[i] = t - r.origin
      }
      return at
    }
    const r1 = (x: number | null | undefined): number | null => (x === null || x === undefined || Number.isNaN(x) ? null : Math.round(x * 10) / 10)
    const fromDown = (at: Array<number | null>): Array<number | null> => r.down.map((d, i) => r1(at[i] === null ? null : (at[i] as number) - d))
    // Each key's terminal:write in main: the i-th single-letter write equal to key i, in order.
    const inAt: Array<number | null> = r.down.map(() => null)
    if (m) {
      let k = 0
      for (const [t, data] of m.inp) if (k < r.keys.length && data === r.keys[k]) inAt[k++] = t - r.origin
    }
    console.log(`[typing while the probe is pending] L0 ${JSON.stringify({
      v: 1, marker, renderer: await page.evaluate(() => (document.querySelector('.xterm .xterm-screen canvas') ? 'webgl' : 'dom')),
      wrapped: m?.wrapped ?? null, inRecs: m?.inp.length ?? null, outRecs: m?.out.length ?? null, dataLoss, pid: pk.pid, frames: pk.frames, named: pk.named,
      mainIn: fromDown(inAt), mainOut: m ? fromDown(firstSeen(m.out)) : null,
      clock, draws: r.draws, observer: { callbacks: r.moN, ms: Math.round(r.moMs * 100) / 100 },
      drawn: r.down.map((d, i) => r1(r.drawn[i] === null ? null : (r.drawn[i] as number) - d)),
      sent: pk.submitted, presented: pk.painted, poll: r.down.map((d, i) => r1(r.echo[i] - d)),
      trace: path.relative(process.cwd(), f),
    })}`)
  }
  const gpuSw = await app.evaluate(({ app: a }) => {
    const sw = (n: string): string | boolean => (a.commandLine.hasSwitch(n) ? a.commandLine.getSwitchValue(n) || true : false)
    const switches = Object.fromEntries(['use-angle', 'use-gl', 'enable-unsafe-swiftshader', 'ignore-gpu-blocklist', 'disable-gpu', 'disable-software-rasterizer', 'disable-skia-graphite'].map((n) => [n, sw(n)]))
    return { switches, disableGpuEnv: process.env.TERMPOLIS_DISABLE_GPU ?? null, status: a.getGPUFeatureStatus() }
  }).catch((e: unknown) => ({ error: String(e) }))
  console.log(`[typing while the probe is pending] SWITCHES ${JSON.stringify(gpuSw)}`)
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
