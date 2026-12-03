/**
 * OF7-FRAME r2 discriminating diag (wip/of7-frame-diag only, never lands). Test-only: nothing under src/ changes.
 * Question: does the WebGL probe's own GPU/CPU work cause the frame stalls behind OF-7 while typing?
 * Two arms per launch, same build, same schedule:
 *   P = the probe as in the product: the page's real worker (webglSupport.ts startAsking), software GL (SwiftShader)
 *       as on CI;
 *   N = the init script's Worker wrapper returns, for the webglProbe URL only, a FAKE worker that runs no WebGL and
 *       hands the page a success answer ({ renderer: a SwiftShader name, any: true }) FAKE_ANSWER_MS after it is built:
 *       the median probe duration (worker built to answer) measured in r1's soak 47133142948. Same answer, same timing,
 *       same terminal renderer; only the probe's work is gone. Product code unchanged; only the environment is stubbed.
 * Rows PNPN, NPNP, PNPN, NPNP: one test per row, 4 fresh launches each (fresh app, fresh userData). A soak shard job
 * runs one row, so in every copy each position holds 2 P and 2 N launches: position never aligns with arm.
 * The init script, in the document from its first byte and the same in both arms but for the fake, stamps every
 * requestAnimationFrame, the probe worker's construction, answer and terminate, and long tasks: synchronous stamps into
 * preallocated arrays, no await, no promise, no extra frame beyond the one rAF loop.
 * Schedule per launch: pane ready, focus, "echo ", 1 s, BURST 1 = 40 keys KEY_GAP_MS apart (the OF-7 measure: a
 * setTimeout(poll, 1) of the buffer); its listener ends with it. Then the answer (60 s), 2 s, "echo ", 1 s, BURST 2
 * (descriptive). The terminal renderer in use (xterm canvas = WebGL, else DOM) is read at burst 1's start and end.
 * Each launch prints `[OF7F2] ROW {json}`. Times are the page's performance.now() unless named uptime.
 * Rules: progress.md, 2026-12-03 "OF7-FRAME r2 PRE-REGISTRATION".
 */
import os from 'node:os'
import { test, type ElectronApplication, type Page } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, removeDirs } from './helpers/world'

test.describe.configure({ mode: 'parallel' })

const KEYS = 'abcdefghijklmnopqrst'.repeat(2)
const KEY_GAP_MS = 30
const GAP_REPORT_MS = 50
/** r1 (soak 47133142948): median of answer atMs minus worker construction over 64 launches. */
const FAKE_ANSWER_MS = 4720
const FAKE_REPLY = { renderer: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)', any: true }

type Arm = 'P' | 'N'
const ROWS: Arm[][] = ['PNPN', 'NPNP', 'PNPN', 'NPNP'].map((r) => r.split('') as Arm[])

type Probe = { start: number; msg: number; end: number; url: string; fake: boolean; delivered: number; reply: string }
type Burst = { keys: string; down: number[]; echo: number[]; closed: boolean }
type Rec = {
  frames: Float64Array; nFrames: number; probe: Probe; workerAt: Float64Array; workerUrl: string[]; nWorkers: number
  long: Array<[number, number]>; bursts: Burst[]
}
type DiagWin = {
  __of7f?: Rec
  __termpolis_terminal_lines?: () => string[]
  __termpolis_webgl_answer?: () => { any: boolean | null; atMs: number | null }
}

function initScript(arm: Arm): string {
  return `(() => {
  const FAKE = ${arm === 'N' ? 'true' : 'false'}, FAKE_MS = ${FAKE_ANSWER_MS}, REPLY = ${JSON.stringify(FAKE_REPLY)};
  const MAX_FRAMES = 60000, MAX_WORKERS = 16;
  const s = {
    frames: new Float64Array(MAX_FRAMES), nFrames: 0,
    probe: { start: -1, msg: -1, end: -1, url: '', fake: false, delivered: -1, reply: '' },
    workerAt: new Float64Array(MAX_WORKERS), workerUrl: new Array(MAX_WORKERS).fill(''), nWorkers: 0,
    long: [], bursts: [],
  };
  window.__of7f = s;
  const tick = () => { if (s.nFrames < MAX_FRAMES) s.frames[s.nFrames++] = performance.now(); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  const W = window.Worker;
  if (W) {
    const Wrapped = function (url, opts) {
      const now = performance.now();
      const u = String(url).slice(0, 120);
      const isProbe = s.probe.start < 0 && /webglProbe/i.test(u);
      if (s.nWorkers < MAX_WORKERS) { s.workerAt[s.nWorkers] = now; s.workerUrl[s.nWorkers] = u; s.nWorkers++; }
      if (isProbe && FAKE) {
        // A stand-in with no WebGL: the page sets onmessage/onerror and may call terminate; nothing else is used.
        s.probe.start = now; s.probe.url = u; s.probe.fake = true;
        const fake = {
          onmessage: null, onerror: null, done: false,
          postMessage() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
          terminate() { if (s.probe.end < 0) s.probe.end = performance.now(); fake.done = true; },
        };
        setTimeout(() => {
          if (fake.done) return;
          s.probe.msg = performance.now(); s.probe.delivered = s.probe.msg;
          if (typeof fake.onmessage === 'function') fake.onmessage({ data: REPLY });
        }, FAKE_MS);
        return fake;
      }
      const worker = new W(url, opts);
      if (isProbe) {
        s.probe.start = now; s.probe.url = u;
        worker.addEventListener('message', (e) => {
          if (s.probe.msg >= 0) return;
          s.probe.msg = performance.now();
          try { s.probe.reply = JSON.stringify(e.data).slice(0, 200); } catch (x) { s.probe.reply = '?'; }
        });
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
}

const r1 = (n: number | null | undefined): number | null => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 10) / 10 : null)
const p95 = (v: number[]): number => {
  const s = v.filter(Number.isFinite).sort((a, b) => a - b)
  return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.ceil(s.length * 0.95) - 1))] : Number.NaN
}
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** The renderer the first terminal draws with: xterm's WebGL addon draws on a canvas in .xterm-screen, DOM does not. */
async function rendererNow(page: Page): Promise<{ canvases: number; rows: number; kind: string }> {
  return page.evaluate(() => {
    const screen = document.querySelector('.xterm .xterm-screen')
    const canvases = screen ? screen.querySelectorAll('canvas').length : -1
    const rows = screen ? screen.querySelectorAll('.xterm-rows').length : -1
    return { canvases, rows, kind: canvases > 0 ? 'webgl' : canvases === 0 ? 'dom' : 'none' }
  })
}

/** Starts burst `b`'s stamps: keydowns on the terminal and a setTimeout(poll, 1) of the buffer's last line. */
async function armBurst(page: Page, b: number): Promise<void> {
  await page.evaluate((b) => {
    const w = window as unknown as DiagWin
    const s = w.__of7f!
    const burst: Burst = { keys: '', down: [], echo: [], closed: false }
    s.bursts[b] = burst
    const onKey = (e: KeyboardEvent): void => {
      if (burst.closed) { window.removeEventListener('keydown', onKey, true); return }
      if (!/^[a-z]$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return
      if (!(e.target instanceof Element) || !e.target.closest('.xterm')) return
      burst.down.push(e.timeStamp)
      burst.echo.push(Number.NaN)
      burst.keys += e.key
    }
    window.addEventListener('keydown', onKey, true)
    const poll = (): void => {
      if (burst.closed) return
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

/** Types the 40 keys, waits up to 60 s for every echo, then ends the burst's listener and poll; false when some never came. */
async function typeBurst(page: Page, b: number): Promise<boolean> {
  const sent: Promise<void>[] = []
  for (let i = 0; i < KEYS.length; i++) {
    sent.push(page.keyboard.press(KEYS[i]))
    await pause(KEY_GAP_MS)
  }
  await Promise.all(sent)
  let ok = true
  try {
    await test.expect.poll(() => page.evaluate((b) => (window as unknown as DiagWin).__of7f!.bursts[b].echo.filter((t) => Number.isNaN(t)).length, b), { timeout: 60_000 }).toBe(0)
  } catch { ok = false }
  await page.evaluate((b) => { (window as unknown as DiagWin).__of7f!.bursts[b].closed = true }, b)
  return ok
}

async function runLaunch(arm: Arm, tag: string, pos: number): Promise<void> {
  ensureE2eBuild()
  const project = makeRepo(`of7f2${arm}${pos}`, PROJECT_FILES)
  const uptimeAtLaunch = os.uptime()
  const launched = await launchWorldApp({ webglAnswer: false, init: [initScript(arm)] })
  const app: ElectronApplication = launched.app
  const page: Page = launched.page
  try {
    await createTerminal(page, 'OF7 frame', project)
    await test.expect.poll(() => page.evaluate(() => {
      const lines = (window as unknown as DiagWin).__termpolis_terminal_lines?.() ?? []
      return (lines[lines.length - 1] ?? '').trim().length
    }), { timeout: 60_000 }).toBeGreaterThan(0)
    const paneReady = await page.evaluate(() => performance.now())
    const textarea = page.locator('.xterm-helper-textarea').first()
    await textarea.focus()
    await page.keyboard.type('echo ')
    await pause(1000)

    await armBurst(page, 0)
    const uptimeB1 = os.uptime()
    const renderB1 = await rendererNow(page)
    const echoed1 = await typeBurst(page, 0)
    const renderB1End = await rendererNow(page)
    await page.keyboard.press('Enter')

    let answered = true
    try {
      await test.expect.poll(() => page.evaluate(() => (window as unknown as DiagWin).__termpolis_webgl_answer?.().any ?? null), { timeout: 60_000 }).not.toBeNull()
    } catch { answered = false }
    await pause(2000)
    await textarea.focus()
    await page.keyboard.type('echo ')
    await pause(1000)
    await armBurst(page, 1)
    const echoed2 = await typeBurst(page, 1)
    const renderB2End = await rendererNow(page)
    await pause(1000)

    const r = await page.evaluate((gapMs) => {
      const w = window as unknown as DiagWin
      const s = w.__of7f!
      const answer = w.__termpolis_webgl_answer?.() ?? null
      const frames = Array.from(s.frames.subarray(0, s.nFrames))
      const gaps: Array<[number, number]> = []
      for (let i = 1; i < frames.length; i++) if (frames[i] - frames[i - 1] > gapMs) gaps.push([frames[i - 1], frames[i]])
      const paintedAfter = (t: number): number => {
        if (!Number.isFinite(t)) return Number.NaN
        for (const f of frames) if (f >= t) return f
        return Number.NaN
      }
      const stamp = (t: number): number | null => (t >= 0 ? t : null)
      const p = s.probe
      return {
        firstFrame: frames[0] ?? null, lastFrame: frames[frames.length - 1] ?? null, frames: frames.length,
        gaps, long: s.long, answer,
        probe: { start: stamp(p.start), msg: stamp(p.msg), end: stamp(p.end), url: p.url || null, fake: p.fake, delivered: stamp(p.delivered), reply: p.reply || null },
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
      os: process.platform, tag, arm, pos,
      uptime: { launch: r1(uptimeAtLaunch), b1: r1(uptimeB1) },
      paneReady: r1(paneReady),
      render: { b1: renderB1, b1End: renderB1End, b2End: renderB2End },
      answered, answer: r.answer ? { any: r.answer.any, atMs: r1(r.answer.atMs) } : null,
      probe: { start: r1(r.probe.start), msg: r1(r.probe.msg), end: r1(r.probe.end), url: r.probe.url, fake: r.probe.fake, delivered: r1(r.probe.delivered), reply: r.probe.reply, workers: r.workers.map(([t, u]) => [r1(t), u]) },
      frames: { n: r.frames, first: r1(r.firstFrame), last: r1(r.lastFrame) },
      gaps: r.gaps.map(([a, z]) => [r1(a), r1(z)]),
      long: r.long.map(([a, d]) => [r1(a), r1(d)]),
      bursts,
    }
    console.log(`[OF7F2] ROW ${JSON.stringify(row)}`)
  } finally {
    await quitApp(app)
    removeDirs([launched.userDataDir, project])
  }
}

ROWS.forEach((row, k) => {
  test(`OF7-FRAME r2 diag, row ${k + 1}: ${row.join('')}`, async () => {
    test.setTimeout(1_200_000)
    for (let pos = 0; pos < row.length; pos++) await runLaunch(row[pos], `r${k + 1} pos${pos + 1}`, pos + 1)
  })
})
