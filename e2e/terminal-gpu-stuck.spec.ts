/**
 * OF25-WINTRACE2 (diag, never lands; DSN 12-12): OF25-WINTRACE's head with wider trace categories (invalidation tracking,
 * toplevel, async, frame, fonts) and a TRACELONG v2 line: for each renderer main-thread task of 30 ms or more, the args of
 * every event inside it (layout roots and node counts, style-recalc element counts, resource/font loads, the function calls
 * with script and line) and, from the 400 ms before it, the style and layout invalidations that led to it (node names,
 * reasons, selectors) and the tasks that ran. Two FACTS lines (at the start of the typing and after it): the DOM terminals'
 * rows, spans and text, the font stack, the page's font faces and whether the code-graph banner is on the page. All reads
 * happen outside the typing window. Same OF25-MAINFB assertions and bars. Below, the OF25-WINTRACE note:
 *
 * OF25-WINTRACE (diag, never lands; DSN 12-12): OF25-MAINFB's head plus an Electron contentTracing recording over the typing,
 * started and stopped from the spec through app.evaluate (narrow categories: devtools.timeline, v8.execute, blink,
 * disabled-by-default-devtools.timeline). No app code, nothing in the page, no V8 inspector or CPU profiler on main. The
 * trace is summarised in one TRACELONG line (the renderer main thread's events of 30 ms or more, with the timer callbacks,
 * layouts and style recalcs inside them, as ms after the first keydown) and attached gzipped.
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
import os from 'os'
import path from 'path'
import zlib from 'zlib'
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
  // OF25-WINTRACE2: what the page holds, read outside the typing (a few DOM reads, no observer, nothing kept running).
  const readFacts = (): Promise<Record<string, unknown>> => page.evaluate(() => {
    const all = (s: string): Element[] => Array.from(document.querySelectorAll(s))
    const x = all('.xterm')
    const faces: string[] = []
    document.fonts.forEach((f) => { faces.push(`${f.family}|${f.weight}|${f.status}`) })
    const box = (e: Element | undefined): number[] | null => (e instanceof HTMLElement ? [e.offsetWidth, e.offsetHeight] : null)
    return {
      v: 1, at: Math.round(performance.now()), xterm: x.length, rowDivs: all('.xterm-rows > div').length, spans: all('.xterm-rows span').length,
      chars: all('.xterm-rows').reduce((n, e) => n + (e.textContent?.length ?? 0), 0), box: box(x[0]),
      ff: x[0] ? getComputedStyle(x[0]).fontFamily : null, fs: x[0] ? getComputedStyle(x[0]).fontSize : null,
      codeGraphBanner: (document.body.textContent ?? '').includes('Code graph:'), faces: faces.slice(0, 24), hosts: all('.xterm-screen').length,
      canvases: all('.xterm canvas').length,
    }
  })
  console.log('[typing while the probe is pending] FACTS-START ' + JSON.stringify(await readFacts()))
  // OF25-WINTRACE: record the browser's own timeline over the typing (started from here, stopped after the dump).
  const tracePath = path.join(os.tmpdir(), `tp-wintrace-${process.pid}-${Date.now()}.json`)
  await app.evaluate(async ({ contentTracing }) => {
    await contentTracing.startRecording({ included_categories: ['devtools.timeline', 'v8.execute', 'blink', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.invalidationTracking', 'disabled-by-default-devtools.timeline.frame', 'devtools.timeline.async', 'blink.user_timing', 'toplevel', 'fonts'], excluded_categories: [] })
  })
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
    // OF25-WINTRACE2: stop the recording, find the renderer main thread (the one that dispatches the keydowns), and log, for each
    // task of 30 ms or more on it (not inside another one), the args of what ran inside it and the invalidations and tasks of the
    // 400 ms before it, as ms after the first keydown dispatch. One TRACELONG line (v2); the trace itself is attached gzipped.
    type Ev = { name?: string; ph?: string; ts?: number; dur?: number; pid?: number; tid?: number; cat?: string; args?: Record<string, unknown> }
    let line: unknown
    try {
      const file = await app.evaluate(async ({ contentTracing }, out) => await contentTracing.stopRecording(out), tracePath)
      const raw = fs.readFileSync(file, 'utf8')
      const parsed = JSON.parse(raw) as Ev[] | { traceEvents: Ev[] }
      const evs = (Array.isArray(parsed) ? parsed : parsed.traceEvents).filter((e) => typeof e.ts === 'number')
      const keyd = evs.filter((e) => e.name === 'EventDispatch' && (e.args?.data as Record<string, unknown> | undefined)?.type === 'keydown' && e.dur !== undefined)
      const rend = keyd[0]
      if (!rend) line = { v: 2, error: 'no keydown EventDispatch in the trace', events: evs.length, names: [...new Set(evs.map((e) => e.name))].slice(0, 40) }
      else {
        const t0 = rend.ts as number
        const thread = evs.filter((e) => e.pid === rend.pid && e.tid === rend.tid)
        const mine = thread.filter((e) => e.ph === 'X' && e.dur !== undefined)
        const ms = (us: number): number => Math.round(us / 100) / 10
        const clip = (v: unknown, n: number): string | undefined => {
          if (v === undefined) return undefined
          const s = typeof v === 'string' ? v : JSON.stringify(v)
          return s.length > n ? s.slice(0, n) + '~' : s
        }
        const row = (e: Ev, n = 240): Record<string, unknown> => ({ n: e.name, at: ms((e.ts as number) - t0), ms: e.dur === undefined ? undefined : ms(e.dur), a: clip(e.args, n) })
        const isInval = (e: Ev): boolean => /Invalidation|ScheduleStyle/.test(e.name ?? '')
        const wanted = /^(Layout|UpdateLayoutTree|Resource.*|.*Font.*|FunctionCall|TimerFire|TimerInstall|FireAnimationFrame|RunMicrotasks|EvaluateScript|ParseHTML|HitTest|ResizeObserver.*|IntersectionObserver.*|UpdateLayer.*|ScheduleStyleRecalculation|StyleRecalcInvalidationTracking|LayoutShift|Paint|PrePaint)$/
        const bigAll = mine.filter((e) => (e.dur as number) >= 30_000 && (e.ts as number) >= t0 - 200_000)
        const big = bigAll.filter((e) => !bigAll.some((o) => o !== e && (o.ts as number) <= (e.ts as number) && (o.ts as number) + (o.dur as number) >= (e.ts as number) + (e.dur as number) && ((o.dur as number) > (e.dur as number) || (o.ts as number) < (e.ts as number))))
        const parts = big.map((e) => {
          const s = e.ts as number
          const end = s + (e.dur as number)
          const inside = thread.filter((c) => c !== e && (c.ts as number) >= s && (c.ts as number) <= end && (c.ph !== 'X' || (c.ts as number) + (c.dur as number) <= end + 1))
            .filter((c) => (c.dur !== undefined && c.dur >= 1_000) || wanted.test(c.name ?? '') || isInval(c))
          const before = thread.filter((c) => (c.ts as number) >= s - 400_000 && (c.ts as number) < s)
          const seen = new Map<string, { n: string; k: string; c: number }>()
          for (const c of [...before, ...inside].filter(isInval)) {
            const d = (c.args?.data ?? {}) as Record<string, unknown>
            const k = [d.nodeName, d.reason, d.selector ?? d.extraData ?? d.invalidationList ?? ''].map((v) => clip(v, 90) ?? '').join('|')
            const key = (c.name ?? '') + '|' + k
            const have = seen.get(key)
            if (have) have.c++
            else seen.set(key, { n: c.name ?? '', k, c: 1 })
          }
          const tasks = before.filter((c) => c.name === 'RunTask' && c.ph === 'X' && (c.dur as number) >= 2_000).slice(-12).map((c) => {
            const kids: Record<string, number> = {}
            for (const k of before.filter((q) => q !== c && q.ph === 'X' && (q.ts as number) >= (c.ts as number) && (q.ts as number) + (q.dur as number) <= (c.ts as number) + (c.dur as number) && (q.dur as number) >= 1_000)) kids[k.name ?? '?'] = (kids[k.name ?? '?'] ?? 0) + 1
            return { at: ms((c.ts as number) - t0), ms: ms(c.dur as number), kids: Object.entries(kids).sort((a, b2) => b2[1] - a[1]).slice(0, 4) }
          })
          return {
            ...row(e, 160),
            inside: inside.sort((a, b2) => (a.ts as number) - (b2.ts as number)).slice(0, 70).map((c) => row(c)),
            invalidations: Array.from(seen.values()).sort((a, b2) => b2.c - a.c).slice(0, 30),
            tasksBefore: tasks,
          }
        })
        const counts: Record<string, number> = {}
        for (const e of mine) counts[e.name ?? '?'] = (counts[e.name ?? '?'] ?? 0) + 1
        const fontish = thread.filter((e) => /font/i.test(e.name ?? '') || /font/i.test(e.cat ?? '')).slice(0, 20).map((e) => row(e, 160))
        line = {
          v: 2, events: evs.length, onThread: mine.length, firstKeydownTs: t0, spanMs: ms(Math.max(...mine.map((e) => (e.ts as number) + (e.dur as number))) - t0),
          nBig: parts.length, big: parts, fontish, names: Object.entries(counts).sort((a, b2) => b2[1] - a[1]).slice(0, 14),
        }
      }
      await test.info().attach('timeline.json.gz', { body: zlib.gzipSync(raw), contentType: 'application/gzip' })
      fs.rmSync(file, { force: true })
    } catch (err) {
      line = { v: 2, error: String((err as Error)?.message ?? err).slice(0, 300) }
    }
    console.log('[typing while the probe is pending] TRACELONG ' + JSON.stringify(line))
    console.log('[typing while the probe is pending] FACTS-END ' + JSON.stringify(await readFacts()))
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
