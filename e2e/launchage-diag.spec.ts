/**
 * LAUNCHAGE-1 confirmatory diag (wip/launchage-diag only, never lands). Test-only: nothing under src/ changes.
 * Rules: progress.md, 2026-12-03 "LAUNCHAGE-1 PRE-REGISTRATION (final)".
 *
 * Four tests, W C W C, run in parallel: a soak shard job runs exactly one, so each row is one fresh runner VM.
 *   W = first a warm-up launch (fresh app, fresh userData, a terminal, "echo " + the 40 keys all echoed, Enter, a
 *       clean quit within 20 s), then an idle pad to PRE_MS from the start;
 *   C = an idle wait of PRE_MS. Both arms reach the measured launch at the same time since the test began.
 * The warm-up warms the VM, the OS and the file cache only: the measured launch has a FRESH userData in both arms,
 * so the app's GPU and shader disk caches start empty in both.
 * The measured launch mirrors terminal-gpu-stuck.spec.ts (GPU_STUCK, so the probe stays pending): pane ready, focus,
 *   burst A  = "echo " + 40 keys KEY_GAP_MS apart, no remount, at pane ready + 1 s; Enter;
 *   burst B  = 3 s later, the same, with Split View clicked from the page after key 4 (every pane mounts afresh);
 *              Enter, then Tab View (a remount, before the gap), so A2 has A's layout;
 *   burst A2 = 3 s after B, the same as A, no remount.
 * Instrumentation (as OF7-FRAME r2): every requestAnimationFrame and every long task, stamped from the first byte;
 * per key its sent (event timeStamp), taken (listener) and echo (setTimeout(poll, 1) of the buffer) times. Every
 * 500 ms from the measured launch on, the app's own per-process CPU (app.getAppMetrics, in-app, no OS enumeration)
 * and this VM's busy share (os.cpus deltas). Each row prints `[LAGE1] ROW {json}`.
 */
import os from 'node:os'
import { test, type ElectronApplication, type Page } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, removeDirs } from './helpers/world'
import { GPU_STUCK } from './helpers/gpuStuck'

test.describe.configure({ mode: 'parallel' })

const KEYS = 'abcdefghijklmnopqrst'.repeat(2)
const KEY_GAP_MS = 30
const REMOUNT_AFTER = 4
const GAP_REPORT_MS = 50
/** Both arms reach the measured launch this long after the test began (W: warm-up + pad; C: idle). */
const PRE_MS = 90_000
const BURST_GAP_MS = 3_000
const QUIT_CLEAN_MS = 20_000
const METRICS_EVERY_MS = 500

type Arm = 'W' | 'C'
const ARMS: Arm[] = ['W', 'C', 'W', 'C']

type Burst = { keys: string; down: number[]; taken: number[]; echo: number[]; closed: boolean; remountAt: number; remountFound: boolean }
type Rec = { frames: Float64Array; nFrames: number; long: Array<[number, number]>; bursts: Burst[] }
type DiagWin = {
  __lage?: Rec
  __termpolis_terminal_lines?: () => string[]
  __termpolis_webgl_answer?: () => { any: boolean | null; atMs: number | null }
}

const INIT = `(() => {
  const MAX_FRAMES = 60000;
  const s = { frames: new Float64Array(MAX_FRAMES), nFrames: 0, long: [], bursts: [] };
  window.__lage = s;
  const tick = () => { if (s.nFrames < MAX_FRAMES) s.frames[s.nFrames++] = performance.now(); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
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

async function rendererNow(page: Page): Promise<string> {
  return page.evaluate(() => {
    const screen = document.querySelector('.xterm .xterm-screen')
    if (!screen) return 'none'
    return screen.querySelectorAll('canvas').length > 0 ? 'webgl' : 'dom'
  })
}

async function waitPrompt(page: Page): Promise<void> {
  await test.expect.poll(() => page.evaluate(() => {
    const lines = (window as unknown as DiagWin).__termpolis_terminal_lines?.() ?? []
    return (lines[lines.length - 1] ?? '').trim().length
  }), { timeout: 60_000 }).toBeGreaterThan(0)
}

/** Starts burst `b`'s stamps (needs __lage: the measured launch, or a bare record made for the warm-up). */
async function armBurst(page: Page, b: number): Promise<void> {
  await page.evaluate((b) => {
    const w = window as unknown as DiagWin
    if (!w.__lage) w.__lage = { frames: new Float64Array(0), nFrames: 0, long: [], bursts: [] }
    const s = w.__lage
    const burst: Burst = { keys: '', down: [], taken: [], echo: [], closed: false, remountAt: Number.NaN, remountFound: false }
    s.bursts[b] = burst
    const onKey = (e: KeyboardEvent): void => {
      if (burst.closed) { window.removeEventListener('keydown', onKey, true); return }
      if (!/^[a-z]$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return
      if (!(e.target instanceof Element) || !e.target.closest('.xterm')) return
      burst.down.push(e.timeStamp)
      burst.taken.push(performance.now())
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

/** "echo " then the 40 keys (Split View after key REMOUNT_AFTER when `remount`), all echoes awaited (60 s), Enter. */
async function typeBurst(page: Page, b: number, remount: boolean): Promise<boolean> {
  await page.keyboard.type('echo ')
  await armBurst(page, b)
  const sent: Promise<void>[] = []
  for (let i = 0; i < KEYS.length; i++) {
    sent.push(page.keyboard.press(KEYS[i]))
    if (remount && i === REMOUNT_AFTER - 1) {
      await page.evaluate((b) => {
        setTimeout(() => {
          const burst = (window as unknown as DiagWin).__lage!.bursts[b]
          const btn = document.querySelector<HTMLElement>('button[title="Split View"]')
          burst.remountAt = performance.now()
          burst.remountFound = !!btn
          btn?.click()
        }, 0)
      }, b)
    }
    await pause(KEY_GAP_MS)
  }
  await Promise.all(sent)
  let ok = true
  try {
    await test.expect.poll(() => page.evaluate((b) => (window as unknown as DiagWin).__lage!.bursts[b].echo.filter((t) => Number.isNaN(t)).length, b), { timeout: 60_000 }).toBe(0)
  } catch { ok = false }
  await page.evaluate((b) => { (window as unknown as DiagWin).__lage!.bursts[b].closed = true }, b)
  await page.keyboard.press('Enter')
  return ok
}

/** Closes the app; true when it closed by itself within QUIT_CLEAN_MS (else quitApp's kill path tidies up). */
async function quitClean(app: ElectronApplication): Promise<boolean> {
  const closed = app.close().then(() => true, () => false)
  const clean = await Promise.race([closed, pause(QUIT_CLEAN_MS).then(() => false)])
  if (!clean) await quitApp(app)
  return clean
}

type Warm = { ran: boolean; ok: boolean; n: number; echoed: boolean; quitClean: boolean; ms: number; error: string | null }

async function warmUp(): Promise<Warm> {
  const t = Date.now()
  const project = makeRepo('lagewarm', PROJECT_FILES)
  const w: Warm = { ran: true, ok: false, n: 0, echoed: false, quitClean: false, ms: 0, error: null }
  let launched: Awaited<ReturnType<typeof launchWorldApp>> | null = null
  try {
    launched = await launchWorldApp({ webglAnswer: false })
    await createTerminal(launched.page, 'Warm', project)
    await waitPrompt(launched.page)
    await launched.page.locator('.xterm-helper-textarea').first().focus()
    w.echoed = await typeBurst(launched.page, 0, false)
    w.n = await launched.page.evaluate(() => (window as unknown as DiagWin).__lage!.bursts[0].down.length)
  } catch (e) {
    w.error = String(e).slice(0, 300)
  }
  if (launched) {
    w.quitClean = await quitClean(launched.app)
    removeDirs([launched.userDataDir])
  }
  removeDirs([project])
  w.ms = Date.now() - t
  w.ok = w.error === null && w.n === KEYS.length && w.echoed && w.quitClean
  return w
}

/** os.cpus() totals, for the VM's busy share between two samples. */
function cpuTotals(): { busy: number; all: number } {
  let busy = 0, all = 0
  for (const c of os.cpus()) {
    const t = c.times
    const sum = t.user + t.nice + t.sys + t.idle + t.irq
    all += sum
    busy += sum - t.idle
  }
  return { busy, all }
}

type Sample = { t: number; vm: number | null; procs: Array<[string, number | null]> }

/** Samples every METRICS_EVERY_MS until stopped: the app's per-process CPU and the VM's busy share. */
function startMetrics(app: ElectronApplication, t0: number): { stop: () => Promise<Sample[]> } {
  const samples: Sample[] = []
  let running = true
  let prev = cpuTotals()
  const loop = (async () => {
    while (running) {
      const at = Date.now() - t0
      const cur = cpuTotals()
      const vm = cur.all > prev.all ? (cur.busy - prev.busy) / (cur.all - prev.all) : null
      prev = cur
      let procs: Array<[string, number | null]> = []
      try {
        procs = await app.evaluate(({ app: a }) => a.getAppMetrics().map((m) => [m.type, m.cpu ? Math.round(m.cpu.percentCPUUsage * 10) / 10 : null] as [string, number | null]))
      } catch { procs = [] }
      samples.push({ t: at, vm: vm === null ? null : Math.round(vm * 1000) / 1000, procs })
      await pause(METRICS_EVERY_MS)
    }
  })()
  return { stop: async () => { running = false; await loop; return samples } }
}

async function runRow(arm: Arm, idx: number): Promise<void> {
  ensureE2eBuild()
  const t0 = Date.now()
  const uptimeStart = os.uptime()
  const warm: Warm = arm === 'W' ? await warmUp() : { ran: false, ok: true, n: 0, echoed: false, quitClean: false, ms: 0, error: null }
  const padMs = Math.max(0, PRE_MS - (Date.now() - t0))
  await pause(padMs)
  const overrunMs = Math.max(0, Date.now() - t0 - PRE_MS)

  const project = makeRepo(`lage${arm}${idx}`, PROJECT_FILES)
  const uptimeLaunch = os.uptime()
  const tLaunch = Date.now()
  const launched = await launchWorldApp({ webglAnswer: false, init: [GPU_STUCK, INIT] })
  const app: ElectronApplication = launched.app
  const page: Page = launched.page
  const metrics = startMetrics(app, tLaunch)
  const wall: Record<string, number> = {}
  try {
    await createTerminal(page, 'Launch age', project)
    await waitPrompt(page)
    wall.paneReady = Date.now() - tLaunch
    const paneReady = await page.evaluate(() => performance.now())
    const textarea = page.locator('.xterm-helper-textarea').first()
    await textarea.focus()
    await pause(1000)

    const render: Record<string, string> = {}
    render.aStart = await rendererNow(page)
    wall.aStart = Date.now() - tLaunch
    const echoedA = await typeBurst(page, 0, false)
    wall.aEnd = Date.now() - tLaunch
    await pause(BURST_GAP_MS)
    await textarea.focus()
    wall.bStart = Date.now() - tLaunch
    const echoedB = await typeBurst(page, 1, true)
    wall.bEnd = Date.now() - tLaunch
    render.bEnd = await rendererNow(page)
    await page.evaluate(() => { document.querySelector<HTMLElement>('button[title="Tab View"]')?.click() })
    await pause(BURST_GAP_MS)
    await page.locator('.xterm-helper-textarea').first().focus()
    wall.a2Start = Date.now() - tLaunch
    const echoedA2 = await typeBurst(page, 2, false)
    wall.a2End = Date.now() - tLaunch
    render.a2End = await rendererNow(page)
    await pause(1000)
    const samples = await metrics.stop()

    const r = await page.evaluate((gapMs) => {
      const w = window as unknown as DiagWin
      const s = w.__lage!
      const frames = Array.from(s.frames.subarray(0, s.nFrames))
      const gaps: Array<[number, number]> = []
      for (let i = 1; i < frames.length; i++) if (frames[i] - frames[i - 1] > gapMs) gaps.push([frames[i - 1], frames[i]])
      const stuck = (window as unknown as { __gpuStuck?: { stuck: boolean; held: number; probeWorkers: number } }).__gpuStuck
      return {
        frames: frames.length, gaps, long: s.long, answer: w.__termpolis_webgl_answer?.() ?? null,
        stuck: stuck ? { stuck: stuck.stuck, held: stuck.held, probeWorkers: stuck.probeWorkers } : null,
        bursts: s.bursts.map((b) => ({ keys: b.keys, down: b.down, taken: b.taken, echo: b.echo, remountAt: b.remountAt, remountFound: b.remountFound })),
      }
    }, GAP_REPORT_MS)

    const echoedBy = [echoedA, echoedB, echoedA2]
    const bursts = r.bursts.map((b, k) => {
      const poll = b.down.map((d, i) => b.echo[i] - d)
      const start = b.down[0] ?? Number.NaN
      const end = Math.max(...b.echo.filter(Number.isFinite), start)
      const inB = (a: number, z: number): boolean => z > start && a < end
      return {
        name: ['A', 'B', 'A2'][k], n: b.down.length, keysOk: b.keys === KEYS, echoed: echoedBy[k],
        start: r1(start), end: r1(end), p95Poll: r1(p95(poll)), p50Poll: r1([...poll].sort((x, y) => x - y)[Math.floor(poll.length / 2)]),
        poll: poll.map(r1), queue: b.down.map((d, i) => r1(b.taken[i] - d)),
        maxGapIn: r1(Math.max(0, ...r.gaps.filter(([a, z]) => inB(a, z)).map(([a, z]) => z - a))),
        longIn: r.long.filter(([a, d]) => inB(a, a + d)).map(([a, d]) => [r1(a), r1(d)]),
        remountAt: r1(b.remountAt), remountFound: b.remountFound,
      }
    })
    const row = {
      os: process.platform, arm, idx, warm, padMs, overrunMs,
      uptime: { start: r1(uptimeStart), launch: r1(uptimeLaunch) },
      paneReady: r1(paneReady), wall, render,
      answer: r.answer, stuck: r.stuck,
      frames: r.frames, gaps: r.gaps.map(([a, z]) => [r1(a), r1(z)]),
      bursts, metrics: samples,
    }
    console.log(`[LAGE1] ROW ${JSON.stringify(row)}`)
  } finally {
    await metrics.stop().catch(() => [])
    await quitApp(app)
    removeDirs([launched.userDataDir, project])
  }
}

ARMS.forEach((arm, k) => {
  test(`LAUNCHAGE-1 diag, row ${k + 1}: ${arm}`, async () => {
    test.setTimeout(600_000)
    await runRow(arm, k + 1)
  })
})
