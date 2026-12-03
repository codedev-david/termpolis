/**
 * OF7-FRAME discriminating diag (wip/of7-frame-diag only, never lands). Test-only: nothing under src/ changes.
 * Question: do the macOS frame stalls behind OF-7 sit inside the WebGL probe window (product), or track how long the
 * runner has been up (environment)?
 * Four tests, 4 fresh launches each (fresh app, fresh userData): in a soak each shard job runs one test, so a launch's
 * position (1-4) is its order in the job. launchWorldApp({ webglAnswer: false }): typing starts without waiting for the
 * WebGL answer, as the gate 47021755409 did (since OF-8 the helper waits by default).
 * The REAL probe runs: webglAnswer false only skips the helper's wait (helpers/world.ts); the page's worker is built
 * by startAsking() and terminated by answer() as in the product, on software GL (SwiftShader) as on CI.
 * An init script, in the document from its first byte, stamps every requestAnimationFrame, the probe worker's
 * construction, first message and terminate (window.Worker wrapped; the page's own handlers are untouched), and long
 * tasks: synchronous stamps into preallocated arrays, the same in every launch. Schedule per launch: pane ready, focus, "echo ", 1 s, BURST 1 = 40 keys KEY_GAP_MS apart (the OF-7 measure:
 * a setTimeout(poll, 1) of the buffer), Enter; wait for the WebGL answer (60 s), 2 s, "echo ", 1 s, BURST 2 = 40 keys.
 * Each launch prints `[OF7F] ROW {json}`. Times are the page's performance.now() unless named wall or uptime.
 * Rules: progress.md, 2026-12-03 "OF7-FRAME STATE + DESIGN" and the coordinator's ruling on it.
 */
import os from 'node:os'
import { test, type ElectronApplication, type Page } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, removeDirs } from './helpers/world'

test.describe.configure({ mode: 'parallel' })

const KEYS = 'abcdefghijklmnopqrst'.repeat(2)
const KEY_GAP_MS = 30
const LAUNCHES = 4
const GAP_REPORT_MS = 50

type Probe = { start: number; msg: number; end: number; url: string }
type Burst = { keys: string; down: number[]; echo: number[]; done: boolean }
type Rec = {
  frames: Float64Array; nFrames: number; probe: Probe; workerAt: Float64Array; workerUrl: string[]; nWorkers: number
  long: Array<[number, number]>; bursts: Burst[]
}
type DiagWin = {
  __of7f?: Rec
  __termpolis_terminal_lines?: () => string[]
  __termpolis_webgl_answer?: () => { any: boolean | null; atMs: number | null }
}

// Neutral by construction (the coordinator's amendment 3), and the same in every launch: the stamps are synchronous
// writes into arrays allocated once at page start, with no await, no promise and no extra frame. The rAF loop is the
// only frame requester it adds, and it runs in every launch alike; the Worker wrapper returns the real worker and
// only adds a synchronous stamp to its message and terminate.
const INIT = `(() => {
  const MAX_FRAMES = 60000, MAX_WORKERS = 16;
  const s = {
    frames: new Float64Array(MAX_FRAMES), nFrames: 0,
    probe: { start: -1, msg: -1, end: -1, url: '' },
    workerAt: new Float64Array(MAX_WORKERS), workerUrl: new Array(MAX_WORKERS).fill(''), nWorkers: 0,
    long: [], bursts: [],
  };
  window.__of7f = s;
  const tick = (t) => { if (s.nFrames < MAX_FRAMES) s.frames[s.nFrames++] = performance.now(); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  const W = window.Worker;
  if (W) {
    const Wrapped = function (url, opts) {
      const now = performance.now();
      const worker = new W(url, opts);
      const u = String(url).slice(0, 120);
      if (s.nWorkers < MAX_WORKERS) { s.workerAt[s.nWorkers] = now; s.workerUrl[s.nWorkers] = u; s.nWorkers++; }
      if (s.probe.start < 0 && /webglProbe/i.test(u)) {
        s.probe.start = now;
        s.probe.url = u;
        worker.addEventListener('message', () => { if (s.probe.msg < 0) s.probe.msg = performance.now(); });
        const terminate = worker.terminate.bind(worker);
        worker.terminate = () => { if (s.probe.end < 0) s.probe.end = performance.now(); terminate(); };
      }
      return worker;
    };
    Wrapped.prototype = W.prototype;
    window.Worker = Wrapped;
  }
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) s.long.push([e.startTime, e.duration]); })
      .observe({ type: 'longtask', buffered: true });
  } catch (e) { /* no long tasks */ }
})();`

const r1 = (n: number | null | undefined): number | null => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 10) / 10 : null)
const p95 = (v: number[]): number => {
  const s = v.filter(Number.isFinite).sort((a, b) => a - b)
  return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.ceil(s.length * 0.95) - 1))] : Number.NaN
}
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Starts burst `b`'s stamps: keydowns on the terminal and a setTimeout(poll, 1) of the buffer's last line. */
async function armBurst(page: Page, b: number): Promise<void> {
  await page.evaluate((b) => {
    const w = window as unknown as DiagWin
    const s = w.__of7f!
    const burst: Burst = { keys: '', down: [], echo: [], done: false }
    s.bursts[b] = burst
    window.addEventListener('keydown', (e) => {
      if (burst.done || !/^[a-z]$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return
      if (!(e.target instanceof Element) || !e.target.closest('.xterm')) return
      burst.down.push(e.timeStamp)
      burst.echo.push(Number.NaN)
      burst.keys += e.key
    }, true)
    const poll = (): void => {
      if (burst.done) return
      const lines = w.__termpolis_terminal_lines?.() ?? []
      const line = (lines[lines.length - 1] ?? '').trimEnd()
      let seen = 0
      for (let n = burst.keys.length; n > 0; n--) if (line.endsWith(burst.keys.slice(0, n))) { seen = n; break }
      const now = performance.now()
      for (let i = 0; i < seen; i++) if (Number.isNaN(burst.echo[i])) burst.echo[i] = now
      setTimeout(poll, 1)
    }
    poll()
  }, b)
}

/** Types the 40 keys, then waits up to 60 s for every echo; false when some never came. */
async function typeBurst(page: Page, b: number): Promise<boolean> {
  const sent: Promise<void>[] = []
  for (let i = 0; i < KEYS.length; i++) {
    sent.push(page.keyboard.press(KEYS[i]))
    await pause(KEY_GAP_MS)
  }
  await Promise.all(sent)
  try {
    await test.expect.poll(() => page.evaluate((b) => (window as unknown as DiagWin).__of7f!.bursts[b].echo.filter((t) => Number.isNaN(t)).length, b), { timeout: 60_000 }).toBe(0)
    return true
  } catch {
    return false
  }
}

async function runLaunch(tag: string, pos: number): Promise<void> {
  ensureE2eBuild()
  const project = makeRepo(`of7f${pos}`, PROJECT_FILES)
  const uptimeAtLaunch = os.uptime()
  const launched = await launchWorldApp({ webglAnswer: false, init: [INIT] })
  const app: ElectronApplication = launched.app
  const page: Page = launched.page
  try {
    await createTerminal(page, 'OF7 frame', project)
    await test.expect.poll(() => page.evaluate(() => {
      const lines = (window as unknown as DiagWin).__termpolis_terminal_lines?.() ?? []
      return (lines[lines.length - 1] ?? '').trim().length
    }), { timeout: 60_000 }).toBeGreaterThan(0)
    const textarea = page.locator('.xterm-helper-textarea').first()
    await textarea.focus()
    await page.keyboard.type('echo ')
    await pause(1000)

    await armBurst(page, 0)
    const uptimeB1 = os.uptime()
    const echoed1 = await typeBurst(page, 0)
    await page.keyboard.press('Enter')

    // The answer may already be in; a missing one is reported, not failed (validity is the analysis's rule).
    let answered = true
    try {
      await test.expect.poll(() => page.evaluate(() => (window as unknown as DiagWin).__termpolis_webgl_answer?.().any ?? null), { timeout: 60_000 }).not.toBeNull()
    } catch { answered = false }
    await pause(2000)
    await textarea.focus()
    await page.keyboard.type('echo ')
    await pause(1000)
    await armBurst(page, 1)
    const uptimeB2 = os.uptime()
    const echoed2 = await typeBurst(page, 1)
    await pause(1000)

    const r = await page.evaluate((gapMs) => {
      const w = window as unknown as DiagWin
      const s = w.__of7f!
      for (const b of s.bursts) if (b) b.done = true
      const answer = w.__termpolis_webgl_answer?.() ?? null
      const frames = Array.from(s.frames.subarray(0, s.nFrames))
      const gaps: Array<[number, number]> = []
      for (let i = 1; i < frames.length; i++) if (frames[i] - frames[i - 1] > gapMs) gaps.push([frames[i - 1], frames[i]])
      // The first frame after each echo: when the echo could first be on screen.
      const paintedAfter = (t: number): number => {
        if (!Number.isFinite(t)) return Number.NaN
        for (const f of frames) if (f >= t) return f
        return Number.NaN
      }
      const stamp = (t: number): number | null => (t >= 0 ? t : null)
      return {
        timeOrigin: performance.timeOrigin,
        firstFrame: frames[0] ?? null, lastFrame: frames[frames.length - 1] ?? null, frames: frames.length,
        gaps, long: s.long, answer,
        probe: { start: stamp(s.probe.start), msg: stamp(s.probe.msg), end: stamp(s.probe.end), url: s.probe.url || null },
        workers: Array.from(s.workerAt.subarray(0, s.nWorkers)).map((t, i) => [t, s.workerUrl[i]] as [number, string]),
        bursts: s.bursts.map((b) => ({ n: b.down.length, down: b.down, echo: b.echo, painted: b.echo.map(paintedAfter) })),
      }
    }, GAP_REPORT_MS)

    const bursts = r.bursts.map((b, k) => {
      const poll = b.down.map((d, i) => b.echo[i] - d)
      const painted = b.down.map((d, i) => b.painted[i] - d)
      const start = b.down[0] ?? Number.NaN
      const end = Math.max(...b.echo.filter(Number.isFinite), start)
      return {
        k: k + 1, n: b.n, echoed: k === 0 ? echoed1 : echoed2,
        start: r1(start), end: r1(end),
        p95Poll: r1(p95(poll)), p95Painted: r1(p95(painted)),
        poll: poll.map(r1), painted: painted.map(r1),
        maxGapIn: r1(Math.max(0, ...r.gaps.filter(([a, z]) => z > start && a < end).map(([a, z]) => z - a))),
      }
    })
    const row = {
      os: process.platform, tag, pos,
      uptime: { launch: r1(uptimeAtLaunch), b1: r1(uptimeB1), b2: r1(uptimeB2) },
      wallOrigin: r1(r.timeOrigin),
      answered, answer: r.answer ? { any: r.answer.any, atMs: r1(r.answer.atMs) } : null,
      probe: { start: r1(r.probe.start), msg: r1(r.probe.msg), end: r1(r.probe.end), url: r.probe.url, workers: r.workers.map(([t, u]) => [r1(t), u]) },
      frames: { n: r.frames, first: r1(r.firstFrame), last: r1(r.lastFrame) },
      gaps: r.gaps.map(([a, z]) => [r1(a), r1(z)]),
      long: r.long.map(([a, d]) => [r1(a), r1(d)]),
      bursts,
    }
    console.log(`[OF7F] ROW ${JSON.stringify(row)}`)
  } finally {
    await quitApp(app)
    removeDirs([launched.userDataDir, project])
  }
}

for (let k = 1; k <= 4; k++) {
  test(`OF7-FRAME diag, row ${k}: ${LAUNCHES} fresh launches`, async () => {
    test.setTimeout(1_200_000)
    for (let pos = 1; pos <= LAUNCHES; pos++) await runLaunch(`r${k} pos${pos}`, pos)
  })
}
