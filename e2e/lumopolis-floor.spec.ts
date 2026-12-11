/**
 * T20-FLOOR: the 3D map at its software floor (LEAD ruling 2026-12-10T20:23Z). No CI runner has a weak GPU, so the
 * pipeline's stand-in for one is SwiftShader (e2e/helpers/world.ts), at 1920x1080, with the Quality on Auto and the map
 * made to start at High (window.__worldStartTier), as Auto starts on a GPU: the governor (tierBudget.ts, look spec §5.1)
 * must then step down by itself and settle. One world, the generated one of 168 files in 12 folders (world-perf's big
 * world), opened once in a fresh session, so its real arrival plays. In order, each a scenario of its own:
 *   1. arrival: from the first frame shown to the end of the arrival (look spec §3.8);
 *   2. settle: orbits (world-perf's scripted 360° drag of 10 s) until the tier has not changed for SETTLE_QUIET_MS;
 *   3. orbit: ORBITS counted orbits at the settled tier;
 *   4. ask pulse: the flow action an Ask answer runs (WorldAction 'flow', through the probe's apply, as world-ask 6d
 *      does: the camera frames the lines, then a head runs each in turn, about 1.9 s apiece), over PULSE_LINES lines,
 *      timed until its last head is gone;
 *   5. fog: the fog action an unsupported answer runs, on every building in view, during one orbit;
 *   6. typing: keys typed into the terminal beside the pane while an Ask answer's flow pulse runs (TYPING_PULSE_LINES
 *      lines, started again should it end first) over the fogged city, each key's keydown to its echo on the shell
 *      line, as world-view.spec.ts test 5 times it. A pulse, not the fog alone: drawn in software, frames dearer than
 *      SOFTWARE_LOOP_HOLD_MS hold the looping motions (softwareLoopPace), the fog's drift among them, and a city with
 *      only those moving then draws nothing but one probe frame each SOFTWARE_LOOP_PROBE_MS (threeRenderer's animate:
 *      held, asleep, armProbe), which is what a user on such a machine gets, so the fog alone can leave the window with
 *      no frame at all (T20-FIX2 windows, 0 frames). A pulse head is a motion the pace never holds (drawFrame: pulseAnim moves), and an
 *      Ask answer arriving while the user types is a state the user reaches. Drawn in software the world yields to the
 *      keys (threeRenderer's holdForKeys, LEAD 2026-12-10T23:43Z): it draws no frame but a change's own until
 *      TYPING_YIELD_MS after the last key, so this window counts no frame by design, and asserts instead that it drew
 *      none but a change's (the frames drawn, less the wake notes of a change in it: a change not noted counts against it);
 *   7. after typing: from the last key to AFTER_TYPING_MS after it, the world goes on: its first frame comes within
 *      TYPING_YIELD_MS and one frame (ONE_FRAME_MS) of the last key, and the Ask pulse's head has moved (no freeze).
 * For each: the frame times (the renderer's counted frames: p50, p95, p99 and the worst) and the tier at its start and
 * end; and the tier as it changed through the whole run (polled every TIER_POLL_MS, timed from the first frame).
 *
 * Each scenario asserts that it ran (frames counted, the arrival played, the pulse ran, enough keys echoed), and records
 * whether the software pace held the looping motions at its start and end (loopsHeld), and the page's long animation
 * frames in it (LoAF, LOAF_MIN_MS or longer, the longest LOAF_KEEP with their scripts): a worst gap with no long
 * animation frame of its size was not the page's main thread (LEAD 2026-12-10, the settle's restMs gaps). Recorded only. A scenario window with no
 * counted frame fails test 7 on every OS (LEAD 2026-12-10, T20-FIX2): its frame bars would pass on nothing. The typing
 * window alone is let off that (it yields), and the after-typing pulse that does not move fails it on every OS too. The bars
 * (LEAD ruling 2026-12-10T21:12Z, from the measure runs M1, M1b and M1c) are checked last, together, so every scenario
 * is measured even when one misses a bar (test 7). They bind on windows-latest and ubuntu-24.04; macOS records them
 * only (its runners are GPU-less VMs, no real Mac draws in software, and its times vary 2.5x between runs):
 *   B1 the tier reaches Flat by itself within B1_FLAT_MS of the first frame, and never changes after;
 *   B2 no counted frame over B2_WORST_MS in any scenario after the settle (UNCHANGED from the spec's 250 ms);
 *   B3 typing p95 (keydown to echo) within B3_TYPING_P95_MS, and no frame drawn in the typing window but a change's
 *      (LEAD 2026-12-10T23:43Z: proves the yield); after the keys, the first frame within TYPING_YIELD_MS + ONE_FRAME_MS
 *      of the last key (B2 and B4 bind over the after-typing window as over every scenario after the settle);
 *   B4 frame p95 within B4_P95_MS in every scenario after the settle;
 *   B5 the first frame within B5_FIRST_FRAME_MS;
 *   B6 the arrival plays and ends within B6_ARRIVAL_MS of its first frame.
 *
 * TERMPOLIS_PERF_HW=1 (the hardware proof, plan Task 20) draws on the machine's own GPU instead, and the map starts
 * where Auto puts it. In playwright.config.ts's HEAVY_SPECS: CI runs it only when asked for (E2E soak, specs input).
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import path from 'path'
import fs from 'fs'
import os from 'os'
import zlib from 'zlib'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { bigFiles, createTerminal, expectPaneOpens, launchWorldApp, makeRepo, paletteType, removeDirs } from './helpers/world'
import { attachRendererLogOnFailure } from './helpers/rendererLog'
import { waitForRest } from './helpers/worldWait'
import { floorWindowRows } from './helpers/floorWindows'
import { TYPING_YIELD_MS } from '../src/renderer/src/world/engine/viewMath'

attachRendererLogOnFailure()

const VIEWPORT = { width: 1920, height: 1080 }
const HW = process.env.TERMPOLIS_PERF_HW === '1'
const OS_NAME = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux'
const OUT = path.resolve('test-results/world-floor')
/** How often the page reads the tier (and, before it starts the arrival's window, whether a frame is shown). */
const TIER_POLL_MS = 100
/**
 * The tier has settled once it has not changed for this long while the map is kept drawing: past a rise's hold
 * (RISE_HOLD_MS, 10 s) and two of the governor's windows (WINDOW_MS, 2 s each), so a step still due would have come.
 */
const SETTLE_QUIET_MS = 20_000
/** The settle phase gives up after this long (the tier never settled: recorded, and the run goes on). */
const SETTLE_MAX_MS = 180_000
const ORBITS = 3
const ORBIT_MS = 10_000
const MOVE_EVERY_MS = 16
/** The typing scenario: world-view.spec.ts test 5's steady typist, its line length and its right margin. */
const KEY_GAP_MS = 50
/** The bars (LEAD 2026-12-10T21:12Z): see the header. Never loosened to pass. */
const B1_FLAT_MS = 20_000
const B2_WORST_MS = 250
const B3_TYPING_P95_MS = 50
const B4_P95_MS = 100
const B5_FIRST_FRAME_MS = 3_000
const B6_ARRIVAL_MS = 3_500
/** Where the bars bind: SwiftShader on the Windows and Linux runners. macOS, and the hardware proof, record them. */
const BARRED = !HW && OS_NAME !== 'macos'
const LINE_KEYS = 20
const MARGIN_COLS = 10
const WARMUP_KEYS = 10
const KEYS = 80
/** The after-typing window: from the last key to this long after it (the yield, then 2.5 s of the world going on). */
const AFTER_TYPING_MS = 3_000
/** The 'one frame' of the after-typing bar (LEAD 2026-12-10T23:43Z: within 500 ms + one frame): a frame at B4's bar. */
const ONE_FRAME_MS = B4_P95_MS
/** The lines the Ask pulse runs: an answer's walk is a few lines, and the head runs them one after another. */
const PULSE_LINES = 6
/** The lines the pulse under the typing runs: at about 1.9 s apiece, longer than the keys take. */
const TYPING_PULSE_LINES = 12
/** The long animation frames a scenario records: those of this length or more, the longest LOAF_KEEP of them. */
const LOAF_MIN_MS = 50
const LOAF_KEEP = 5

/** A frame of the window that built a shader program or sent a texture (the renderer's FirstUse). */
interface FirstUse { frame: number; renderMs: number; programs: string[]; textures: number }
/** A window's frame times, its first uses and the frame its worst gap led into (the renderer's PerfWindow). */
interface Stats { frames: number; p50: number; p95: number; p99: number; worst: number; firstUses: FirstUse[]; releases: Array<{ frame: number; programs: string[] }>; worstFrame: number | null; worstParts: { frameMs: number; renderMs: number; freeMs: number; callsMs: number; restMs: number } | null }
type Tier = 'high' | 'low' | 'flat'
interface Perf { tier: Tier; auto: boolean; drops: number; firstFrameMs: number | null }
interface Drawn { software: boolean; arrival: 'running' | 'done'; frames: number; perf: Perf; visual: { ribbons: { solid: string[]; dashed: string[] }; pulseHead: { edge: string; t: number } | null; loopsHeld: boolean } }
type Act = { type: 'flow'; edgeIds: string[] } | { type: 'fog'; ids: string[] }
/** A call that could wake the loop (threeRenderer's WakeNote): what, the frame it returned at, whether it changed the picture, whether it ended a rest. */
interface WakeNote { what: string; frame: number; changed: boolean; ended: boolean }
interface Probe { drawn(): Drawn; cameraRegion(): string[]; apply(a: Act): Promise<void>; wakes(): WakeNote[] }
interface PerfProbe { begin(): void; end(): Stats }
/** A long animation frame (its start from the window's begin, its length, its render and style/layout parts, its scripts). */
interface Loaf { at: number; ms: number; blockingMs: number; renderMs: number; layoutMs: number; scripts: Array<[string, number]> }
interface Loafs { count: number; totalMs: number; longest: Loaf[] }
interface Scenario extends Stats { scenario: string; tierStart: Tier; tierEnd: Tier; heldStart: boolean; heldEnd: boolean; loaf: Loafs | null; wallMs: number; at: number; note?: string }
interface FloorLog { first: number | null; seen: Array<{ at: number; tier: Tier }>; arrival: { begun: number | null; done: number | null; ran: boolean | null; stats: Stats | null; shown: number[] } }

let app: ElectronApplication
let page: Page
let userDataDir: string
let bigDir: string
let software = true
let settledAt: number | null = null
const scenarios: Scenario[] = []
const extra: Record<string, unknown> = {}

const drawn = (): Promise<Drawn> => page.evaluate(() => (window as unknown as { __termpolis_world: Probe }).__termpolis_world.drawn())
const apply = (a: Act): Promise<void> => page.evaluate((x) => (window as unknown as { __termpolis_world: Probe }).__termpolis_world.apply(x), a)
/** Starts an action without waiting for it (a flow's promise ends with its last pulse). */
const start = (a: Act): Promise<void> => page.evaluate((x) => { void (window as unknown as { __termpolis_world: Probe }).__termpolis_world.apply(x) }, a)
const perfBegin = (): Promise<void> => page.evaluate(() => (window as unknown as { __worldPerf: PerfProbe }).__worldPerf.begin())
/** Page time now, where the long animation frames are timed. */
const pageNow = (): Promise<number> => page.evaluate(() => performance.now())
/** The long animation frames that began between `from` and `to` (page times), or null where the page has no LoAF. */
const loafsBetween = (from: number, to: number): Promise<Loafs | null> =>
  page.evaluate(({ from, to, keep }) => {
    const all = (window as unknown as { __floorLoaf?: Array<Omit<Loaf, 'at'> & { t: number }> }).__floorLoaf
    if (!all) return null
    const got = all.filter((e) => e.t >= from && e.t <= to)
    const longest = got.slice().sort((a, b) => b.ms - a.ms).slice(0, keep).map(({ t, ...e }) => ({ at: Math.round(t - from), ...e }))
    return { count: got.length, totalMs: Math.round(got.reduce((n, e) => n + e.ms, 0)), longest }
  }, { from, to, keep: LOAF_KEEP })
const perfEnd = (): Promise<Stats> => page.evaluate(() => (window as unknown as { __worldPerf: PerfProbe }).__worldPerf.end())
const floorLog = (): Promise<FloorLog> => page.evaluate(() => (window as unknown as { __floorLog: FloorLog }).__floorLog)
/** Milliseconds since the first frame shown, on the page's clock. */
const sinceFirst = (): Promise<number> =>
  page.evaluate(() => { const l = (window as unknown as { __floorLog: FloorLog }).__floorLog; return l.first === null ? -1 : performance.now() - l.first })

/** A point on the bare canvas in the left half of the canvas, at its middle height (world-perf's dragStart). */
const dragStart = (): Promise<{ x: number; y: number; width: number; height: number }> =>
  page.evaluate(() => {
    const el = document.querySelector('[data-testid="world-canvas-host"] canvas') as HTMLCanvasElement
    const r = el.getBoundingClientRect()
    for (let dy = 0; dy < r.height / 3; dy += 8) {
      for (const y of [r.top + r.height / 2 + dy, r.top + r.height / 2 - dy]) {
        for (let x = r.left + 40; x < r.left + r.width / 3; x += 8) {
          if (document.elementFromPoint(x, y) === el) return { x, y, width: r.width, height: r.height }
        }
      }
    }
    throw new Error('no bare spot on the canvas to start the orbit from')
  })

/** world-perf's orbit: a drag of the canvas's height (2π in OrbitControls) over ORBIT_MS, in strokes. */
async function orbit(): Promise<void> {
  const start = await dragStart()
  const stroke = Math.max(50, Math.min(start.width / 2, start.height))
  const strokes = Math.ceil(start.height / stroke)
  const each = start.height / strokes
  const strokeMs = ORBIT_MS / strokes
  for (let s = 0; s < strokes; s++) {
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    const t0 = Date.now()
    for (let t = 0; t < strokeMs; t = Date.now() - t0) {
      await page.mouse.move(start.x + (each * t) / strokeMs, start.y)
      await page.waitForTimeout(MOVE_EVERY_MS)
    }
    await page.mouse.move(start.x + each, start.y)
    await page.mouse.up()
  }
  await page.mouse.move(2, 400)
}

/** Times `body` as one scenario: the counted frames between begin and end, and the tier at each end. */
async function measure(name: string, body: () => Promise<string | void>): Promise<Scenario> {
  const before = await drawn()
  const tierStart = before.perf.tier
  const at = await sinceFirst()
  const t0 = Date.now()
  const from = await pageNow()
  await perfBegin()
  const note = await body()
  const stats = await perfEnd()
  const loaf = await loafsBetween(from, await pageNow())
  const after = await drawn()
  const s: Scenario = { scenario: name, ...stats, tierStart, tierEnd: after.perf.tier, heldStart: before.visual.loopsHeld, heldEnd: after.visual.loopsHeld, loaf, wallMs: Date.now() - t0, at: Math.round(at), ...(note ? { note } : {}) }
  scenarios.push(s)
  console.log(`world-floor ${JSON.stringify(s)}`)
  return s
}

test.beforeAll(async () => {
  test.setTimeout(420_000)
  ensureE2eBuild()
  fs.mkdirSync(OUT, { recursive: true })
  bigDir = makeRepo('floor-big', bigFiles(14))
  ;({ app, page, userDataDir } = await launchWorldApp({ worldSettings: { quality: 'auto' } }))
  await page.setViewportSize(VIEWPORT)
  // Motion on, whatever this machine's setting: the arrival, the pulse and the fog's drift all need it.
  await page.emulateMedia({ reducedMotion: 'no-preference' })
})

/** OF-35 DIAG ONLY (wip/looke-of35-diag, never lands): the threeRenderer hooks on window.__of35. */
interface Of35Flags { record: boolean; timed: boolean; hideFog: boolean; noBloom: boolean; hideLabels: boolean; halfRes: boolean; empty: boolean }
const COST_KEYS = ['update', 'render', 'labels', 'total', 'pass.scene', 'pass.bloom', 'pass.output', 'pass.grade'] as const

/** Median, p95 and max of a list (null when empty). */
function spread(xs: number[]): { n: number; p50: number; p95: number; max: number } | null {
  if (xs.length === 0) return null
  const v = [...xs].sort((a, b) => a - b)
  const at = (q: number): number => Math.round(v[Math.min(v.length - 1, Math.ceil(v.length * q) - 1)] * 10) / 10
  return { n: v.length, p50: at(0.5), p95: at(0.95), max: Math.round(v[v.length - 1] * 10) / 10 }
}

/**
 * OF-35 DIAG ONLY: after the bars (so none of them sees it), the runner's CPU and GL, then one-orbit windows on the
 * same world (diag 2, LEAD 12-11): the fog on every building in view (plain; labels hidden; half res), the fog lifted
 * (plain; labels hidden; half res), the empty scene (full and half res), then one plain fog orbit under Chromium's
 * tracing. Diag 1's timed, fog-sprite and bloom windows are answered (66dd9b0d0, run 48718307386) and not repeated.
 * The plain windows are the control for the ablations next to them.
 */
async function of35Diag(): Promise<Record<string, unknown>> {
  const cpus = os.cpus()
  const host = { cpu: cpus[0]?.model ?? null, cores: cpus.length, mhz: cpus[0]?.speed ?? null, memGb: Math.round(os.totalmem() / 2 ** 30), load: os.loadavg().map((x) => Math.round(x * 100) / 100) }
  const gl = await page.evaluate(() => {
    const c = document.createElement('canvas').getContext('webgl2')
    if (!c) return null
    const d = c.getExtension('WEBGL_debug_renderer_info')
    return { renderer: String(c.getParameter(d ? d.UNMASKED_RENDERER_WEBGL : c.RENDERER)), vendor: String(c.getParameter(d ? d.UNMASKED_VENDOR_WEBGL : c.VENDOR)) }
  })
  console.log(`world-floor host ${JSON.stringify({ host, gl })}`)
  const set = (f: Partial<Of35Flags>): Promise<void> => page.evaluate((x) => { Object.assign((window as unknown as { __of35: Of35Flags }).__of35, x) }, f)
  const off: Of35Flags = { record: false, timed: false, hideFog: false, noBloom: false, hideLabels: false, halfRes: false, empty: false }
  // The Ask pulse test 6 left running ends first, so no window has it in some frames and not in others.
  const pulseAtStart = (await drawn()).visual.pulseHead !== null
  await expect.poll(async () => (await drawn()).visual.pulseHead, { timeout: 60_000 }).toBeNull().catch(() => undefined)
  const pulseAfterWait = (await drawn()).visual.pulseHead !== null
  const windows: unknown[] = []
  const run = async (name: string, flags: Partial<Of35Flags>): Promise<void> => {
    await page.evaluate(() => { (window as unknown as { __of35: { frames: unknown[] } }).__of35.frames = [] })
    await set({ ...off, record: true, ...flags })
    const before = await drawn()
    const t0 = Date.now()
    await perfBegin()
    await orbit()
    const stats = await perfEnd()
    await set(off)
    const rows = await page.evaluate(() => (window as unknown as { __of35: { frames: Array<Record<string, number | string>> } }).__of35.frames.splice(0))
    const after = await drawn()
    const num = (k: string): number[] => rows.map((r) => r[k]).filter((x): x is number => typeof x === 'number')
    const w = {
      scenario: name, flags, frames: stats.frames, p50: stats.p50, p95: stats.p95, worst: stats.worst, wallMs: Date.now() - t0,
      tierStart: before.perf.tier, tierEnd: after.perf.tier, rows: rows.length, looks: [...new Set(rows.map((r) => r.look))],
      fogSprites: Math.max(0, ...num('fogSprites')), calls: spread(num('calls')), triangles: spread(num('triangles')),
      costs: Object.fromEntries(COST_KEYS.map((k) => [k, spread(num(k))])),
    }
    console.log(`world-floor diag ${JSON.stringify(w)}`)
    windows.push(w)
  }
  const ids = (await page.evaluate(() => (window as unknown as { __termpolis_world: Probe }).__termpolis_world.cameraRegion())).filter((id) => id.startsWith('b-'))
  await apply({ type: 'fog', ids })
  await run('fog', {})
  await run('fog, labels hidden', { hideLabels: true })
  await run('fog, half res', { halfRes: true })
  await apply({ type: 'fog', ids: [] })
  await run('orbit', {})
  await run('orbit, labels hidden', { hideLabels: true })
  await run('orbit, half res', { halfRes: true })
  // No buildings, fog or labels drawn: SwiftShader's clear and present and the compositor, the floor under any look.
  await run('empty scene', { empty: true })
  await run('empty scene, half res', { empty: true, halfRes: true })
  // One plain fog orbit under Chromium's tracing: where a frame's time goes, thread by thread.
  await apply({ type: 'fog', ids })
  let trace: unknown
  try {
    trace = await of35Trace()
  } catch (e) {
    trace = { error: String(e) }
  }
  console.log(`world-floor trace ${JSON.stringify(trace)}`)
  await apply({ type: 'fog', ids: [] })
  return { host, gl, fogged: ids.length, pulseAtStart, pulseAfterWait, windows, trace }
}

/** A trace event as Chromium writes it (only the fields read here). */
interface TraceEvent { ph: string; name: string; cat?: string; pid: number; tid: number; ts?: number; dur?: number; args?: { name?: string } }

/**
 * OF-35 DIAG 2: one plain fog orbit under Chromium's tracing (contentTracing in main), the trace kept gzipped in the
 * results (test-results/world-floor/of35-trace.json.gz), and summed here: each thread's busy time (its toplevel tasks)
 * and the events that took the most, by thread.
 */
async function of35Trace(): Promise<Record<string, unknown>> {
  const file = path.join(OUT, 'of35-trace.json')
  fs.mkdirSync(OUT, { recursive: true })
  await app.evaluate(async ({ contentTracing }) => {
    await contentTracing.startRecording({
      included_categories: ['toplevel', 'benchmark', 'cc', 'viz', 'gpu', 'blink', 'renderer.scheduler', 'v8', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame'],
      excluded_categories: ['*'],
    })
  })
  await perfBegin()
  await orbit()
  const stats = await perfEnd()
  const saved = await app.evaluate(async ({ contentTracing }, to) => contentTracing.stopRecording(to), file)
  const raw = fs.readFileSync(saved, 'utf8')
  fs.writeFileSync(`${saved}.gz`, zlib.gzipSync(raw))
  fs.rmSync(saved, { force: true })
  const parsed = JSON.parse(raw) as { traceEvents?: TraceEvent[] } | TraceEvent[]
  const events = Array.isArray(parsed) ? parsed : parsed.traceEvents ?? []
  const procs = new Map<number, string>()
  const threads = new Map<string, string>()
  for (const e of events) {
    if (e.ph !== 'M') continue
    if (e.name === 'process_name') procs.set(e.pid, e.args?.name ?? '')
    if (e.name === 'thread_name') threads.set(`${e.pid}:${e.tid}`, e.args?.name ?? '')
  }
  const timed = events.filter((e) => e.ph === 'X' && typeof e.dur === 'number' && typeof e.ts === 'number')
  let t0 = Infinity
  let t1 = -Infinity
  for (const e of timed) {
    t0 = Math.min(t0, e.ts as number)
    t1 = Math.max(t1, (e.ts as number) + (e.dur as number))
  }
  const who = (e: TraceEvent): string => `${procs.get(e.pid) ?? e.pid}/${threads.get(`${e.pid}:${e.tid}`) ?? e.tid}`
  const busy = new Map<string, number>()
  const byName = new Map<string, { ms: number; n: number }>()
  for (const e of timed) {
    const ms = (e.dur as number) / 1000
    if (e.cat === 'toplevel') busy.set(who(e), (busy.get(who(e)) ?? 0) + ms)
    const k = `${who(e)} ${e.name}`
    const v = byName.get(k) ?? { ms: 0, n: 0 }
    v.ms += ms
    v.n++
    byName.set(k, v)
  }
  const r1 = (x: number): number => Math.round(x * 10) / 10
  return {
    frames: stats.frames, p50: stats.p50, p95: stats.p95, worst: stats.worst, events: events.length,
    windowMs: timed.length > 0 ? r1((t1 - t0) / 1000) : null,
    threadsBusyMs: [...busy.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => [k, r1(v)]),
    topEventsMs: [...byName.entries()].sort((a, b) => b[1].ms - a[1].ms).slice(0, 40).map(([k, v]) => [k, r1(v.ms), v.n]),
  }
}

test.afterAll(async () => {
  test.setTimeout(600_000)
  if (page) {
    try {
      extra.of35 = await of35Diag()
    } catch (e) {
      extra.of35 = { error: String(e) }
      console.log(`world-floor diag error ${String(e)}`)
    }
  }
  const log = page ? await floorLog().catch(() => null) : null
  const result = {
    os: OS_NAME, software, hardwareRun: HW, viewport: VIEWPORT, settleQuietMs: SETTLE_QUIET_MS,
    settledAt, tiers: log?.seen.map((s) => ({ tier: s.tier, at: log.first === null ? null : Math.round(s.at - log.first) })) ?? null,
    scenarios, ...extra,
  }
  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(path.join(OUT, `${OS_NAME}${HW ? '-hw' : ''}.json`), `${JSON.stringify(result, null, 2)}\n`)
  console.log(`world-floor result ${JSON.stringify(result)}`)
  await quitApp(app)
  removeDirs([userDataDir, bigDir])
})

test.describe.serial('Lumopolis at the software floor (T20-FLOOR)', () => {
  test('1. the world arrives (frame times from the first frame to the end of the arrival)', async () => {
    test.setTimeout(420_000)
    // The page's own log, before the pane opens: the tier as it changes, and the arrival's frame window, begun at the
    // first frame shown (a frame-time window begun before the renderer exists counts nothing) and ended with the arrival.
    await page.evaluate(({ every, min }) => {
      type W = { __termpolis_world?: { drawn(): Drawn }; __worldPerf?: PerfProbe; __floorLog?: FloorLog; __worldStartTier?: string; __floorLoaf?: unknown[] }
      const w = window as unknown as W
      // The page's long animation frames (recorded only): a script, a style or layout pass or a render that held a frame.
      try {
        type Entry = PerformanceEntry & { blockingDuration?: number; renderStart?: number; styleAndLayoutStart?: number; scripts?: Array<{ invoker?: string; sourceURL?: string; duration: number }> }
        const loafs: unknown[] = []
        new PerformanceObserver((l) => {
          for (const e of l.getEntries() as Entry[]) {
            if (e.duration < min || loafs.length >= 5000) continue
            const end = e.startTime + e.duration
            loafs.push({
              t: e.startTime, ms: Math.round(e.duration), blockingMs: Math.round(e.blockingDuration ?? -1),
              renderMs: e.renderStart ? Math.round(end - e.renderStart) : 0, layoutMs: e.styleAndLayoutStart ? Math.round(end - e.styleAndLayoutStart) : 0,
              scripts: (e.scripts ?? []).slice().sort((a, b) => b.duration - a.duration).slice(0, 3).map((x) => [`${x.invoker ?? '?'} ${(x.sourceURL ?? '').split('/').pop()}`, Math.round(x.duration)]),
            })
          }
        }).observe({ type: 'long-animation-frame', buffered: false })
        w.__floorLoaf = loafs
      } catch { /* no LoAF here: the scenarios record loaf null */ }
      const log: FloorLog = { first: null, seen: [], arrival: { begun: null, done: null, ran: null, stats: null, shown: [] } }
      w.__floorLog = log
      const read = (): void => {
        const d = w.__termpolis_world?.drawn()
        if (!d) return
        const at = performance.now()
        if (log.first === null && d.perf.firstFrameMs !== null) {
          log.first = at
          log.arrival.ran = d.arrival === 'running'
          if (log.arrival.ran && w.__worldPerf) {
            w.__worldPerf.begin()
            log.arrival.begun = at
            // The arrival's frames as shown, every one: the counted window leaves out the first frames after a wake
            // or a resize (SAMPLER_SKIP_FRAMES), which in software can be every frame of the 1.6 s arrival (macOS, M1).
            let last = at
            const frame = (t: number): void => {
              if (log.arrival.done !== null) return
              log.arrival.shown.push(t - last)
              last = t
              requestAnimationFrame(frame)
            }
            requestAnimationFrame(frame)
          }
        }
        if (log.first !== null && log.arrival.done === null && d.arrival === 'done') {
          log.arrival.done = at
          if (log.arrival.begun !== null && w.__worldPerf) log.arrival.stats = w.__worldPerf.end()
        }
        if (!log.seen.length || log.seen[log.seen.length - 1].tier !== d.perf.tier) log.seen.push({ at, tier: d.perf.tier })
      }
      window.setInterval(read, every)
    }, { every: TIER_POLL_MS, min: LOAF_MIN_MS })
    // As Auto starts on a GPU: at High (read when the viewer is made). On the hardware proof, where Auto puts it.
    if (!HW) await page.evaluate(() => { (window as unknown as { __worldStartTier?: string }).__worldStartTier = 'high' })
    await createTerminal(page, 'Floor', bigDir)
    await paletteType(page, 'Open Lumopolis')
    await page.getByRole('button', { name: /^Open Lumopolis\s*See your project as a 3D world/ }).click()
    await expectPaneOpens(page)
    await expect(page.locator('[data-testid="world-canvas-host"] canvas')).toBeVisible({ timeout: 240_000 })
    await expect.poll(async () => (await floorLog()).first !== null, { message: 'a first frame was shown', timeout: 240_000 }).toBe(true)
    const d = await drawn()
    software = d.software
    await expect.poll(async () => { const l = await floorLog(); return l.arrival.ran === false || l.arrival.done !== null }, { message: 'the arrival ended', timeout: 60_000 }).toBe(true)
    const log = await floorLog()
    const first = log.first as number
    extra.firstFrameMs = d.perf.firstFrameMs
    extra.arrivalRan = log.arrival.ran
    console.log(`world-floor first frame ${d.perf.firstFrameMs} ms (software ${d.software}), arrival ran ${log.arrival.ran}, tiers ${JSON.stringify(log.seen.map((s) => [s.tier, Math.round(s.at - first)]))}`)
    expect(log.arrival.ran, 'the first world of the session did not arrive').toBe(true)
    expect(log.arrival.stats, 'the arrival\'s frame window was not begun at its first frame').not.toBeNull()
    const st = log.arrival.stats as Stats
    const shown = [...log.arrival.shown].sort((a, b) => a - b)
    const pick = (q: number): number => shown[Math.min(shown.length - 1, Math.max(0, Math.ceil(shown.length * q) - 1))]
    const s: Scenario = {
      scenario: 'arrival', ...st, tierStart: log.seen[0].tier, tierEnd: (await drawn()).perf.tier, heldStart: false, heldEnd: (await drawn()).visual.loopsHeld,
      loaf: log.arrival.begun === null || log.arrival.done === null ? null : await loafsBetween(log.arrival.begun, log.arrival.done),
      wallMs: Math.round((log.arrival.done as number) - (log.arrival.begun as number)), at: Math.round((log.arrival.begun as number) - first),
      note: `shown ${JSON.stringify({ frames: shown.length, p50: pick(0.5), p95: pick(0.95), worst: shown[shown.length - 1] })} (counted frames leave out a wake's first ones)`,
    }
    scenarios.push(s)
    extra.arrivalShown = { frames: shown.length, p50: pick(0.5), p95: pick(0.95), worst: shown[shown.length - 1] }
    console.log(`world-floor ${JSON.stringify(s)}`)
    expect(shown.length, 'the arrival showed no frames').toBeGreaterThan(0)
  })

  test('2. kept drawing, the tier settles', async () => {
    test.setTimeout(SETTLE_MAX_MS + 120_000)
    const t0 = Date.now()
    const quietFor = async (): Promise<number> => {
      const l = await floorLog()
      return (await sinceFirst()) - (l.seen[l.seen.length - 1].at - (l.first as number))
    }
    const s = await measure('settle', async () => {
      let n = 0
      while (Date.now() - t0 < SETTLE_MAX_MS && (await quietFor()) < SETTLE_QUIET_MS) { await orbit(); n++ }
      return `${n} orbits`
    })
    const l = await floorLog()
    const quiet = await quietFor()
    settledAt = quiet >= SETTLE_QUIET_MS ? Math.round(l.seen[l.seen.length - 1].at - (l.first as number)) : null
    console.log(`world-floor settle: ${settledAt === null ? `NOT settled in ${SETTLE_MAX_MS} ms` : `settled at ${s.tierEnd} at ${settledAt} ms`} (tiers ${JSON.stringify(l.seen.map((x) => [x.tier, Math.round(x.at - (l.first as number))]))})`)
    expect(s.frames, 'the settle orbits counted no frames').toBeGreaterThan(0)
  })

  test(`3. ${ORBITS} orbits at the settled tier`, async () => {
    test.setTimeout(60_000 + ORBITS * 40_000)
    for (let i = 0; i < ORBITS; i++) {
      const s = await measure(`orbit ${i + 1}`, orbit)
      expect(s.frames, `orbit ${i + 1} counted no frames`).toBeGreaterThan(0)
      await waitForRest(page)
    }
  })

  test('4. an Ask flow pulse over every line', async () => {
    test.setTimeout(120_000)
    const v = (await drawn()).visual
    const lines = [...new Set([...v.ribbons.solid, ...v.ribbons.dashed])].sort().slice(0, PULSE_LINES)
    expect(lines.length, 'the world draws lines').toBeGreaterThan(1)
    extra.pulseLines = lines
    const heads = new Set<string>()
    const s = await measure('ask pulse', async () => {
      await start({ type: 'flow', edgeIds: lines })
      await expect.poll(async () => { const h = (await drawn()).visual.pulseHead; if (h) heads.add(h.edge); return heads.size > 0 }, { timeout: 15_000, intervals: [50] }).toBe(true)
      await expect.poll(async () => { const h = (await drawn()).visual.pulseHead; if (h) heads.add(h.edge); return h }, { timeout: 90_000, intervals: [100] }).toBeNull()
      return `heads seen on ${heads.size} of ${lines.length} lines`
    })
    extra.pulseHeadsSeen = heads.size
    expect(heads.size, 'the pulse head never ran').toBeGreaterThan(0)
    expect(s.frames, 'the pulse counted no frames').toBeGreaterThan(0)
  })

  test('5. fog on every building in view, during an orbit', async () => {
    test.setTimeout(120_000)
    const ids = (await page.evaluate(() => (window as unknown as { __termpolis_world: Probe }).__termpolis_world.cameraRegion())).filter((id) => id.startsWith('b-'))
    expect(ids.length, 'buildings in view').toBeGreaterThan(0)
    extra.foggedBuildings = ids.length
    const s = await measure('fog', async () => {
      await apply({ type: 'fog', ids })
      await orbit()
    })
    expect(s.frames, 'the fog orbit counted no frames').toBeGreaterThan(0)
  })

  test('6. typing beside the pane while an Ask pulse runs over the fog (keydown to echo), and the world after the keys', async () => {
    test.setTimeout(180_000)
    // The terminal beside the pane: a click lands on it (world-view.spec.ts test 6).
    await page.locator('.xterm').last().click()
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.classList.contains('xterm-helper-textarea')), { message: 'the terminal to have focus' }).toBe(true)
    const marker = '~#~'
    type Hooks = { __termpolis_cursor_line?: () => string; __termpolis_terminal_text?: () => string; __termpolis_terminal_size?: () => { cols: number } | null }
    const until = async (what: string, check: () => Promise<boolean>): Promise<void> => {
      await expect.poll(check, { message: what, timeout: 10_000 }).toBe(true)
    }
    let prompt = ''
    const settledPrompt = (): Promise<void> => until('a settled prompt', async () => {
      const now = (await page.evaluate(() => (window as unknown as Hooks).__termpolis_cursor_line?.() ?? '')).trim()
      const settled = now !== '' && now === prompt
      prompt = now
      if (!settled) await page.waitForTimeout(250)
      return settled
    })
    await settledPrompt()
    const cols = await page.evaluate(() => (window as unknown as Hooks).__termpolis_terminal_size?.()?.cols ?? 0)
    const room = (): number => Math.min(LINE_KEYS, cols - ((prompt.length + 1) % cols) - marker.length - MARGIN_COLS)
    // The macOS runner's prompt is its 64-letter host name, the folder and 'runner$' (M1b: 99 of 115 columns): a short
    // one there, set before the keys are watched (bash reads PS1, zsh PROMPT), so a line holds LINE_KEYS keys.
    if (room() < WARMUP_KEYS && process.platform !== 'win32') {
      extra.promptWas = prompt
      await page.keyboard.type("PS1='$ '; PROMPT='$ '", { delay: 20 })
      await page.keyboard.press('Enter')
      prompt = ''
      await settledPrompt()
      await until('the short prompt', async () => { await settledPrompt(); return prompt === '$' })
    }
    // The pulse under the keys: started now, and again at a new line should it have ended (a flight frames its lines first).
    const v = (await drawn()).visual
    const pulseLines = [...new Set([...v.ribbons.solid, ...v.ribbons.dashed])].sort().slice(0, TYPING_PULSE_LINES)
    const pulseOn = (): Promise<number> => page.evaluate((edgeIds) => {
      const w = window as unknown as { __termpolis_world: Probe; __typingPulse?: { running: boolean; runs: number } }
      const p = w.__typingPulse ?? (w.__typingPulse = { running: false, runs: 0 })
      if (!p.running) {
        p.running = true
        p.runs++
        void w.__termpolis_world.apply({ type: 'flow', edgeIds }).finally(() => { p.running = false })
      }
      return p.runs
    }, pulseLines)
    await pulseOn()
    await expect.poll(async () => (await drawn()).visual.pulseHead !== null, { message: 'the pulse under the keys', timeout: 15_000, intervals: [50] }).toBe(true)
    const lineKeys = room()
    expect(lineKeys, `too little room on the shell line: ${JSON.stringify({ cols, prompt })}`).toBeGreaterThanOrEqual(WARMUP_KEYS)
    // world-view.spec.ts test 5's measure: a capture-phase keydown stamps each letter, a 1 ms poll of the cursor line
    // (or the terminal's text without its newlines) stamps its echo after the marker.
    await page.evaluate((marker) => {
      interface Echo { down: number[]; echo: number[]; lineBase: number; lineKeys: string; done: boolean }
      const w = window as unknown as { __termpolis_cursor_line?: () => string; __termpolis_terminal_text?: () => string; __echo: Echo; __echoLine: () => void; __echoText: () => string }
      const s: Echo = { down: [], echo: [], lineBase: 0, lineKeys: '', done: false }
      w.__echo = s
      w.__echoLine = () => { s.lineBase = s.down.length; s.lineKeys = '' }
      w.__echoText = () => {
        const line = w.__termpolis_cursor_line?.() ?? ''
        return line.includes(marker) ? line : (w.__termpolis_terminal_text?.() ?? '').replace(/\r?\n/g, '')
      }
      window.addEventListener('keydown', (e) => {
        if (!/^[a-z]$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return
        s.down.push(performance.now())
        s.echo.push(0)
        s.lineKeys += e.key
      }, true)
      const poll = (): void => {
        if (s.done) return
        if (s.lineKeys) {
          const line = w.__echoText()
          const at = line.lastIndexOf(marker)
          if (at >= 0) {
            let n = 0
            while (n < s.lineKeys.length && line[at + marker.length + n] === s.lineKeys[n]) n++
            const now = performance.now()
            for (let k = 0; k < n; k++) if (!s.echo[s.lineBase + k]) s.echo[s.lineBase + k] = now
          }
        }
        setTimeout(poll, 1)
      }
      poll()
    }, marker)
    const allEchoed = (): Promise<boolean> => page.evaluate(() => (window as unknown as { __echo: { echo: number[] } }).__echo.echo.every((t) => t > 0))
    const markerShown = (): Promise<boolean> => page.evaluate((m) => (window as unknown as { __echoText: () => string }).__echoText().includes(m), marker)
    const clearLine = (): Promise<void> => page.keyboard.press(process.platform === 'win32' ? 'Escape' : 'Control+u')
    const newLine = async (): Promise<void> => {
      await until('every key to echo', allEchoed)
      await pulseOn()
      await clearLine()
      await until('the cleared line', async () => !(await markerShown()))
      await page.evaluate(() => (window as unknown as { __echoLine: () => void }).__echoLine())
      await page.keyboard.type(marker, { delay: KEY_GAP_MS })
      await until('the marker', markerShown)
    }
    const letters = 'abcdefghijklmnoprstuvwxy'
    let typed = 0
    const typeKeys = async (n: number): Promise<void> => {
      for (let i = 0; i < n; i++) {
        if (i % lineKeys === 0) await newLine()
        await page.keyboard.press(letters[typed++ % letters.length])
        await page.waitForTimeout(KEY_GAP_MS)
      }
      await until('every key to echo', allEchoed)
    }
    // Every keydown's time, whatever the key (the renderer's yield runs from the last of any key outside the view).
    await page.evaluate(() => {
      const w = window as unknown as { __keyLog: number[] }
      w.__keyLog = []
      window.addEventListener('keydown', () => { w.__keyLog.push(performance.now()) }, true)
    })
    const keyLog = (): Promise<number[]> => page.evaluate(() => (window as unknown as { __keyLog: number[] }).__keyLog.slice())
    // Warm-up keys, not counted.
    await typeKeys(WARMUP_KEYS)
    const base = await page.evaluate(() => (window as unknown as { __echo: { down: number[] } }).__echo.down.length)
    const keysBefore = (await keyLog()).length
    const framesBefore = (await drawn()).frames
    const s = await measure('typing', () => typeKeys(KEYS))
    const framesAfter = (await drawn()).frames
    // The yield (LEAD 2026-12-10T23:43Z): every frame drawn in the window, counted or not, less the wake notes of a
    // change in it (a change's own frame is drawn at once). A change not noted counts against the yield.
    const changes = await page.evaluate(({ from, to }) => (window as unknown as { __termpolis_world: Probe }).__termpolis_world.wakes()
      .filter((n) => n.frame >= from && n.frame <= to && (n.changed || n.ended)), { from: framesBefore, to: framesAfter })
    const keys = (await keyLog()).slice(keysBefore)
    const lastKey = keys[keys.length - 1]
    const keyGaps = keys.slice(1).map((t, i) => t - keys[i])
    extra.typingYield = {
      framesDrawn: framesAfter - framesBefore, changes: changes.length, nonChange: Math.max(0, framesAfter - framesBefore - changes.length),
      notes: changes.slice(0, 20), keys: keys.length, longestKeyGapMs: Math.round(Math.max(0, ...keyGaps)), yieldMs: TYPING_YIELD_MS,
    }
    console.log(`world-floor typing yield ${JSON.stringify(extra.typingYield)}`)
    // After the keys: from the last key to AFTER_TYPING_MS after it. The first frame drawn after the typing window (the
    // page's frames read each animation frame; one already drawn when the read starts is timed at the read, the later),
    // and the Ask pulse's head at the window's start (held under the keys) and at its end.
    const headStart = (await drawn()).visual.pulseHead
    const beganMs = (await pageNow()) - lastKey
    let firstAt: number | null = null
    await measure('after typing', async () => {
      firstAt = await page.evaluate(({ base, last, timeout }) => new Promise<number | null>((resolve) => {
        const w = window as unknown as { __termpolis_world: Probe }
        const look = (): void => {
          const now = performance.now()
          if (w.__termpolis_world.drawn().frames > base) resolve(now)
          else if (now - last > timeout) resolve(null)
          else requestAnimationFrame(look)
        }
        look()
      }), { base: framesAfter, last: lastKey, timeout: AFTER_TYPING_MS })
      const rest = lastKey + AFTER_TYPING_MS - (await pageNow())
      if (rest > 0) await page.waitForTimeout(rest)
    })
    const headEnd = (await drawn()).visual.pulseHead
    const first = firstAt as number | null
    extra.afterTyping = {
      beganMs: Math.round(beganMs), firstFrameMs: first === null ? null : Math.round(first - lastKey), bound: TYPING_YIELD_MS + ONE_FRAME_MS,
      headStart, headEnd, moved: headStart !== null && (headEnd === null || headEnd.edge !== headStart.edge || headEnd.t !== headStart.t),
    }
    console.log(`world-floor after typing ${JSON.stringify(extra.afterTyping)}`)
    await clearLine()
    const r = await page.evaluate((b) => {
      const e = (window as unknown as { __echo: { down: number[]; echo: number[]; done: boolean } }).__echo
      e.done = true
      return { down: e.down.slice(b), echo: e.echo.slice(b) }
    }, base)
    const lat = r.down.map((d, i) => r.echo[i] - d).filter((x) => x > 0).sort((a, b) => a - b)
    const n = lat.length
    const typing = { keys: KEYS, samples: n, p50: lat[Math.floor(n / 2)], p95: lat[Math.min(n - 1, Math.ceil(n * 0.95) - 1)], max: lat[n - 1] }
    extra.typing = typing
    console.log(`world-floor typing ${JSON.stringify(typing)} (world frames ${JSON.stringify({ p50: s.p50, p95: s.p95, worst: s.worst, tier: s.tierEnd })})`)
    extra.typingPulse = { lines: pulseLines.length, runs: await page.evaluate(() => (window as unknown as { __typingPulse: { runs: number } }).__typingPulse.runs), runningAtEnd: (await drawn()).visual.pulseHead !== null }
    expect(n, 'keys that echoed').toBe(KEYS)
  })

  test(`7. the bars (${BARRED ? 'binding' : 'recorded only'} on ${OS_NAME})`, async () => {
    const log = await floorLog()
    const first = log.first as number
    const flatAt = log.seen.findIndex((x) => x.tier === 'flat')
    const after = scenarios.filter((x) => !['arrival', 'settle'].includes(x.scenario))
    const arrival = scenarios.find((x) => x.scenario === 'arrival')
    const typing = extra.typing as { p95: number } | undefined
    const yielded = extra.typingYield as { nonChange: number } | undefined
    const afterKeys = extra.afterTyping as { firstFrameMs: number | null; bound: number; moved: boolean } | undefined
    const bars = [
      { bar: 'B1 Flat by itself in time', ok: flatAt >= 0 && log.seen[flatAt].at - first <= B1_FLAT_MS, got: flatAt >= 0 ? Math.round(log.seen[flatAt].at - first) : null, max: B1_FLAT_MS },
      { bar: 'B1 no tier change after Flat', ok: flatAt >= 0 && flatAt === log.seen.length - 1, got: flatAt >= 0 ? log.seen.length - 1 - flatAt : null, max: 0 },
      ...after.map((x) => ({ bar: `B2 worst frame, ${x.scenario}`, ok: x.worst <= B2_WORST_MS, got: x.worst, max: B2_WORST_MS })),
      { bar: 'B3 typing p95', ok: typing !== undefined && typing.p95 <= B3_TYPING_P95_MS, got: typing?.p95 ?? null, max: B3_TYPING_P95_MS },
      { bar: 'B3 typing: no frame drawn but a change\'s', ok: yielded !== undefined && yielded.nonChange === 0, got: yielded?.nonChange ?? null, max: 0 },
      { bar: 'after typing: the first frame within the yield and one frame', ok: afterKeys !== undefined && afterKeys.firstFrameMs !== null && afterKeys.firstFrameMs <= afterKeys.bound, got: afterKeys?.firstFrameMs ?? null, max: TYPING_YIELD_MS + ONE_FRAME_MS },
      ...after.map((x) => ({ bar: `B4 frame p95, ${x.scenario}`, ok: x.p95 <= B4_P95_MS, got: x.p95, max: B4_P95_MS })),
      { bar: 'B5 first frame', ok: typeof extra.firstFrameMs === 'number' && extra.firstFrameMs <= B5_FIRST_FRAME_MS, got: (extra.firstFrameMs as number | null) ?? null, max: B5_FIRST_FRAME_MS },
      { bar: 'B6 the arrival played and ended in time', ok: extra.arrivalRan === true && arrival !== undefined && arrival.wallMs <= B6_ARRIVAL_MS, got: arrival?.wallMs ?? null, max: B6_ARRIVAL_MS },
    ]
    extra.bars = { binding: BARRED, verdicts: bars }
    console.log(`world-floor bars (${BARRED ? 'binding' : 'recorded only'}): ${JSON.stringify(bars)}`)
    // Every scenario after the settle was measured: a bar is never passed by a scenario that did not run.
    expect(after.map((x) => x.scenario)).toEqual([...Array.from({ length: ORBITS }, (_, i) => `orbit ${i + 1}`), 'ask pulse', 'fog', 'typing', 'after typing'])
    // A window with no counted frame measured nothing (T20-FIX2 windows typing): it fails on every OS, not as a bar. The
    // typing window yields to the keys (its bar above), and the world after them must go on: the pulse's head moved.
    // The arrival's row reads the frames it showed, at least ARRIVAL_SHOWN_MIN: its counted window drops a wake's first
    // frames, which in software can be all of a 2 s arrival (G1 48696880600: 0 counted, 21 shown). The rest stay counted.
    const shownFrames = (extra.arrivalShown as { frames: number } | undefined)?.frames ?? 0
    for (const r of floorWindowRows(scenarios, shownFrames)) expect.soft(r.ok, r.message).toBe(true)
    expect.soft(afterKeys?.moved, `the Ask pulse's head did not move after the keys (${JSON.stringify(extra.afterTyping ?? null)})`).toBe(true)
    if (!BARRED) return
    for (const b of bars) expect.soft(b.ok, `${b.bar}: ${b.got} (bar ${b.max})`).toBe(true)
  })
})
