/**
 * Lumopolis on each platform (caveat 5): the same walk through the pane on Windows, macOS and Linux, with a
 * screenshot at each key moment and an optional video of the whole run, in test-results/lumopolis-shots/ (CI uploads it
 * per OS), plus the checks that differ by platform:
 *
 *   1. The project sits under a path with spaces ("termpolis platform …/My Project"). The pane opens on it
 *      from the palette, and the spec records which renderer drew it: WebGL (and the GL renderer string, so
 *      SwiftShader shows as such) or the 2D list a machine without WebGL gets. Either way the pane works.
 *   2. Every id, member and line end in the stored world uses forward slashes, never a backslash. On Linux,
 *      two files whose names differ only in case stay two files.
 *   3. to 7. With WebGL: the district zoom, a building card, a line card, a building's floors (the double-
 *      click), a tour, and the 2D map. Without it: the 2D list, whose items open the same cards. No card text
 *      holds a backslash.
 *   8. The `lumopolis` shell command in bash and zsh (macOS and Linux; lumopolis-openers.spec.ts covers
 *      PowerShell on Windows): a quoted folder with spaces, a missing one, and plain `lumopolis` from a
 *      subfolder all do what the command promises.
 *   9. A design world (Home, Design something new, the mock agent's three planned parts).
 *  10. The renderer logged no console error.
 *
 * TERMPOLIS_E2E_WORLD_2D=1 runs the same spec with the GPU and its software fallback off, so the 2D list's branches run where
 * every runner has WebGL on SwiftShader: test 1 then fails unless the list shows, its shots go to
 * test-results/lumopolis-shots-2d/, and the shell command (test 8, which doesn't depend on the renderer) is left
 * to the WebGL run. CI runs it once on Linux.
 *
 * Proof run (feedback_lumopolis_proof, a Playwright video of the real app): CI on macOS and Linux records the video by
 * itself; a local proof run, or one on Windows, sets TERMPOLIS_E2E_RECORD_VIDEO=1 (with Playwright's ffmpeg installed),
 * or it records none (RECORD below, holdb-review M9).
 *
 * Labelling is off (launchWorldApp), the design draft runs e2e/mocks/mock-claude.cjs (as in
 * lumopolis-sources.spec.ts), and the launch is the shared one: software GL switches, and on Linux the
 * same --no-sandbox the other world specs pass.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { quitApp, ensureE2eBuild, e2eShimEnv } from './helpers/launch'
import { PROJECT_FILES, launchWorldApp, createTerminal as addTerminal, paletteType, removeDirs } from './helpers/world'
import { closeMore, toolbarControl } from './helpers/worldToolbar'
import { attachRendererLogOnFailure } from './helpers/rendererLog'
import { DEFAULT_DESIGN_PREP_TIMEOUT_MS, DEFAULT_DESIGN_TIMEOUT_MS, DRAFT_SETTINGS_WAIT_MS } from '../src/shared/world/draftTimes'
import { createWorldProbe, persistenceSnapshot, rootsNow, type WorldProbe, type OpenWatch } from './helpers/worldProbe'
import { waitForPaint, waitForRest, waitForShellReady } from './helpers/worldWait'

attachRendererLogOnFailure()

/** The OF-3 capture (a standing guard): a no-op unless TERMPOLIS_E2E_OF3_CAPTURE=1, which only the macOS Lumopolis job sets. */
const worldProbe = createWorldProbe()

const PLATFORM = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux'
/** The 2D run: no WebGL, as on a machine without it. */
const FORCED_2D = process.env.TERMPOLIS_E2E_WORLD_2D === '1'
const SHOTS = path.resolve(FORCED_2D ? 'test-results/lumopolis-shots-2d' : 'test-results/lumopolis-shots')
const VIDEO_DIR = path.join(SHOTS, 'video')
/** Record on macOS and Linux CI, where Playwright's ffmpeg is installed. Set TERMPOLIS_E2E_RECORD_VIDEO=1 to opt in
 *  anywhere Playwright's ffmpeg is available. The e2e-windows job installs none (it runs no \`playwright install\`),
 *  and there a recording launch never loaded its window (30 s, twice); a local run without ffmpeg would hang the same
 *  way, so outside CI the video is opt-in (HOLD-B #107). */
const RECORD = process.env.TERMPOLIS_E2E_RECORD_VIDEO === '1' || (Boolean(process.env.CI) && process.platform !== 'win32')
const DESCRIPTION = 'A small pet shop'
/**
 * DSN-F1: the longest a design draft can take before the dialog shows the design or an error: the dialog's settings read
 * (DRAFT_SETTINGS_WAIT_MS), the designer's steps before the agent (the design folder and the run environment, each
 * DEFAULT_DESIGN_PREP_TIMEOUT_MS), the agent run (DEFAULT_DESIGN_TIMEOUT_MS), and 30 s for the save after it.
 */
const DRAFT_END_MS = DRAFT_SETTINGS_WAIT_MS + 2 * DEFAULT_DESIGN_PREP_TIMEOUT_MS + DEFAULT_DESIGN_TIMEOUT_MS + 30_000
const PROJECT_NAME = 'My Project'
/** A second project beside the first, also under the path with spaces, which only the quoted folder in test 8 opens. */
const OTHER_NAME = 'Other Project'
/** Two files whose names differ only in case, written only where the file system keeps them apart (Linux). */
const CASE_PAIR = ['src/lib/Util.ts', 'src/lib/util.ts']
const CASE_SENSITIVE = process.platform === 'linux'

let app: ElectronApplication
let page: Page
let userDataDir: string
let base: string
let project: string
let other: string
let shimDir: string
let pickFile: string
let video: string | undefined
const consoleErrors: string[] = []
/** The pane's own console lines ("[lumopolis] still opening after …"), taken by the next open's record. */
const lumopolisLines: string[] = []
/** One JSON line per open (OF-3): the first open after launch against later ones, with the World chunk's timing. */
const OPENS = path.resolve(FORCED_2D ? 'test-results/world-open-timing-2d' : 'test-results/world-open-timing')
/**
 * The World chunk's requests as the DevTools protocol saw them (OF-3). A page loaded from file:// gets no Resource
 * Timing entries in Electron, so the page cannot time its own chunk; the protocol's Network events can. Times are
 * the protocol's monotonic seconds, and `wallMs` the request's wall clock, against which the click is measured.
 */
interface ChunkRequest { file: string; wallMs: number; sent: number; response?: number; status?: number; finished?: number; failed?: string }
const chunkRequests = new Map<string, ChunkRequest>()
/** Requests not yet taken by an open's record. */
const chunkLog: ChunkRequest[] = []
/** WebGL ('webgl') or the 2D list ('2d'), set by test 1. */
let mode: 'webgl' | '2d' = 'webgl'

interface Doc {
  districts: { id: string; name: string; members: string[] }[]
  buildings: { id: string; name: string; districtId: string; floors: { name: string }[]; members: string[] }[]
  edges: { id: string; from: string; to: string; label: string }[]
  tours: { id: string }[]
}
interface Probe {
  screenPoint(id: string): { x: number; y: number } | null
  pickAt(x: number, y: number): { kind: string; id: string } | null
  drawn(): { tier: string; wireframes: string[]; visual: { exploded: string | null; explodeGap: number } }
}

test.beforeAll(async () => {
  ensureE2eBuild()
  fs.mkdirSync(SHOTS, { recursive: true })
  // A path with spaces, both in the temp folder's own name and in the project's.
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis platform '))
  project = path.join(base, PROJECT_NAME)
  const files: Record<string, string> = { ...PROJECT_FILES }
  if (CASE_SENSITIVE) {
    files[CASE_PAIR[0]] = 'export const upper = (): string => "Util"\n'
    files[CASE_PAIR[1]] = 'export const lower = (): string => "util"\n'
  }
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(project, rel)), { recursive: true })
    fs.writeFileSync(path.join(project, rel), text)
  }
  execFileSync('git', ['init', '-q'], { cwd: project })
  execFileSync('git', ['add', '-A'], { cwd: project })
  // Its own name, so a `lumopolis` that ignored the folder it was given and reopened the last world would show
  // "My Project" and fail.
  other = path.join(base, OTHER_NAME)
  for (const [rel, text] of Object.entries(PROJECT_FILES)) {
    fs.mkdirSync(path.dirname(path.join(other, rel)), { recursive: true })
    fs.writeFileSync(path.join(other, rel), text)
  }
  execFileSync('git', ['init', '-q'], { cwd: other })
  execFileSync('git', ['add', '-A'], { cwd: other })

  // The design draft's hidden agent run, as in lumopolis-sources.spec.ts: on Windows the mock as a
  // PowerShell script first on PATH; elsewhere e2e/test-shims/claude, which e2eShimEnv puts on PATH.
  const shims = e2eShimEnv('world-platform')
  shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-world-platform-shim-'))
  if (process.platform === 'win32') {
    const mock = path.resolve('e2e', 'mocks', 'mock-claude.cjs')
    fs.writeFileSync(path.join(shimDir, 'claude.ps1'), `& node '${mock}' @args\nexit $LASTEXITCODE\n`)
  }
  pickFile = path.join(shimDir, 'world-pick.txt')
  fs.writeFileSync(pickFile, '')

  fs.rmSync(VIDEO_DIR, { recursive: true, force: true })
  const launched = await launchWorldApp({
    ...(RECORD ? { videoDir: VIDEO_DIR } : {}),
    ...(FORCED_2D ? { noWebGL: true } : {}),
    extraArgs: worldProbe.launchArgs(),
    env: {
      ...shims,
      PATH: `${shimDir}${path.delimiter}${shims.PATH}`,
      PSExecutionPolicyPreference: 'Bypass',
      TERMPOLIS_TEST_WORLD_PICK_FILE: pickFile,
      TERMPOLIS_TEST_AGENTS: '1',
      MOCK_CLAUDE_WORLD_ANSWER: '1',
    },
    onPage: (p) => {
      p.on('console', (m) => {
        if (m.type() === 'error') consoleErrors.push(m.text())
        if (m.text().startsWith('[lumopolis]')) lumopolisLines.push(`${m.type()}: ${m.text()}`)
      })
      p.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`))
    },
  })
  app = launched.app
  page = launched.page
  userDataDir = launched.userDataDir
  await worldProbe.attach(app)
  // Before the first open, so test 1's request is seen. Network.enable only listens: it changes no cache.
  const cdp = await app.context().newCDPSession(page)
  cdp.on('Network.requestWillBeSent', (e) => {
    if (!e.request.url.includes('lumopolis-world.js')) return
    // The file name only: the folders are the runner's.
    const r: ChunkRequest = { file: e.request.url.split('/').pop() ?? '', wallMs: Math.round(e.wallTime * 1000), sent: e.timestamp }
    chunkRequests.set(e.requestId, r)
    chunkLog.push(r)
  })
  cdp.on('Network.responseReceived', (e) => {
    const r = chunkRequests.get(e.requestId)
    if (r) { r.response = e.timestamp; r.status = e.response.status }
  })
  cdp.on('Network.loadingFinished', (e) => {
    const r = chunkRequests.get(e.requestId)
    if (r) r.finished = e.timestamp
  })
  cdp.on('Network.loadingFailed', (e) => {
    const r = chunkRequests.get(e.requestId)
    if (r) { r.finished = e.timestamp; r.failed = e.errorText }
  })
  await cdp.send('Network.enable')
  await page.setViewportSize({ width: 1280, height: 800 })
  video = await page.video()?.path()
})

test.afterAll(async () => {
  await quitApp(app)
  await worldProbe.finish(test.info().retry, extraLaunch)
  // The video is written out when its window closes: give it a name that says which OS made it.
  if (video && fs.existsSync(video)) {
    try { fs.renameSync(video, path.join(VIDEO_DIR, `lumopolis-${PLATFORM}.webm`)) } catch { /* left under its own name */ }
  }
  removeDirs([userDataDir, base, shimDir])
})

/**
 * The OF-3 capture's extra launch, run by worldProbe.finish after a retry stalled as its first try did: the same
 * build (out/), with a new HOME, TMPDIR, agent home and project, so a pane that opens here points at something one
 * of them kept, and a pane that stalls here too points at the runner or the build. It records the open, takes its
 * own snapshot, and leaves nothing behind; the job's result does not depend on it.
 */
async function extraLaunch(probe: WorldProbe): Promise<{ watch: OpenWatch; snapshot: unknown }> {
  test.setTimeout(test.info().timeout + 180_000)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'of3-extra-'))
  const home = path.join(root, 'home')
  const tmp = path.join(root, 'tmp')
  const agentHome = path.join(root, 'agent-home')
  const proj = path.join(root, 'projects', PROJECT_NAME)
  for (const d of [home, tmp, agentHome]) fs.mkdirSync(d, { recursive: true })
  for (const [rel, text] of Object.entries(PROJECT_FILES)) {
    fs.mkdirSync(path.dirname(path.join(proj, rel)), { recursive: true })
    fs.writeFileSync(path.join(proj, rel), text)
  }
  execFileSync('git', ['init', '-q'], { cwd: proj })
  execFileSync('git', ['add', '-A'], { cwd: proj })
  const x = await launchWorldApp({
    env: { ...e2eShimEnv('world-platform-extra'), HOME: home, TMPDIR: tmp, TERMPOLIS_TEST_AGENT_HOME: agentHome },
    extraArgs: probe.launchArgs(),
  })
  try {
    await probe.attach(x.app)
    await addTerminal(x.page, 'Extra', proj)
    await paletteType(x.page, 'Open Lumopolis')
    const result = x.page.getByRole('button', { name: /^Open Lumopolis\s*See your project as a 3D world/ })
    await expect(result).toBeVisible()
    const clicked = Date.now()
    await result.click()
    const watch = await probe.watch(x.page, clicked, 60_000)
    return { watch, snapshot: persistenceSnapshot({ ...rootsNow(x.userDataDir), tmp, home, agentHome }) }
  } finally {
    await quitApp(x.app)
    removeDirs([x.userDataDir, root])
  }
}

const pane = () => page.locator('[data-testid="world-view"]')
const canvas = () => page.locator('[data-testid="world-canvas-host"] canvas')
const opening = () => page.locator('[data-testid="world-view-opening"]')
const fallback = () => page.locator('[data-testid="world-fallback"]')
const card = () => page.locator('[data-testid="world-card"]')
const projectName = () => page.getByTestId('world-project')
const shot = (name: string): Promise<Buffer> => page.screenshot({ path: path.join(SHOTS, `${name}.png`) })

interface WebglAnswer { any: boolean | null; atMs: number | null }
/**
 * OF-8: the page's WebGL answer (the probe worker's, asked at app launch) and when it came, in ms since the page
 * started: window.__termpolis_webgl_answer, set by main.tsx under the World probe flag. Waited for up to 60 s.
 */
async function webglAnswer(): Promise<WebglAnswer> {
  const read = (): Promise<WebglAnswer> => page.evaluate(() => {
    const get = (window as unknown as { __termpolis_webgl_answer?: () => WebglAnswer }).__termpolis_webgl_answer
    return get ? get() : { any: null, atMs: null }
  })
  await expect.poll(async () => (await read()).any, {
    message: "the page's WebGL answer (the probe worker's) did not come in 60 s",
    timeout: 60_000,
    intervals: [100, 250, 500],
  }).not.toBeNull()
  return read()
}
const probe = <T,>(fn: string, ...args: unknown[]): Promise<T> =>
  page.evaluate(({ fn, args }) => {
    const p = (window as unknown as { __termpolis_world: Record<string, (...a: unknown[]) => unknown> }).__termpolis_world
    return p[fn](...args) as T
  }, { fn, args })
/**
 * The probe while a world may still be loading: undefined until the world view has a doc to draw (the
 * probe is absent before then), so a poll retries rather than failing on its first read.
 */
const probeOnceLoaded = <T,>(fn: string, ...args: unknown[]): Promise<T | undefined> =>
  page.evaluate(({ fn, args }) => {
    const p = (window as unknown as { __termpolis_world?: Record<string, (...a: unknown[]) => unknown> }).__termpolis_world
    return p?.[fn](...args) as T | undefined
  }, { fn, args })

/** The world main stored for the project. */
async function worldDoc(): Promise<Doc> {
  const doc = await page.evaluate(async (r) => {
    const api = (window as unknown as { termpolis: { gitFindRoot: (c: string) => Promise<{ success: boolean; data?: string }>; worldGet: (c: string) => Promise<{ success: boolean; data?: Doc | null }> } }).termpolis
    const top = await api.gitFindRoot(r)
    const res = await api.worldGet(top.success && top.data ? top.data : r)
    return res.success ? res.data ?? null : null
  }, project)
  expect(doc, 'main has no world for the project').not.toBeNull()
  return doc!
}

/** Adds to the run's summary on GitHub (the step summary), and to the log. */
function note(line: string): void {
  console.log(`[world-platform] ${line}`)
  test.info().annotations.push({ type: 'world-platform', description: line })
  const summary = process.env.GITHUB_STEP_SUMMARY
  if (summary) {
    try { fs.appendFileSync(summary, `- Lumopolis (${PLATFORM}): ${line}\n`) } catch { /* no summary file */ }
  }
}

/**
 * Starts the page's own clock for an open, in the page, before the click: it notes performance.now() when the pane
 * is first in the DOM. The open's time read from it (`paneInPage`, from `clickedAt`) is the same however the test
 * waits, where `ms` is when Playwright's poll saw the pane. Returns the page's time now, the click's `clickedAt`.
 */
function paneClockIn(): number {
  const w = window as unknown as { __paneSeenAt?: number | null }
  w.__paneSeenAt = null
  const seen = (): boolean => document.querySelector('[data-testid="world-view"]') !== null
  const mo = new MutationObserver(() => {
    if (seen()) { w.__paneSeenAt = performance.now(); mo.disconnect() }
  })
  mo.observe(document.body, { childList: true, subtree: true })
  return Math.round(performance.now())
}

/**
 * Waits for an open and records it, whether the pane came or not (OF-3: the pane stuck on "Opening Lumopolis…" on
 * a fresh macOS app's first open). The record holds each World chunk request the protocol saw since the last
 * record: from the click (`since`) to the request, and from the request to its response and its finish. A request
 * that finished while the pane still waits is an import held after its file was read; a request that finished
 * late is a file read held up (a scan of a newly written file). Later opens reuse the loaded module, so they
 * usually ask for nothing. `first` is the first open since the app launched.
 */
async function timedOpen(label: string, first: boolean, wait: () => Promise<void>, since = Date.now(), clickedAt: number | null = null, pageClock = false): Promise<number> {
  let opened = false
  try {
    await wait()
    opened = true
    return Date.now() - since
  } finally {
    const ms = Date.now() - since
    const span = (from: number, to?: number): number | null => (to === undefined ? null : Math.round((to - from) * 1000))
    const chunk = chunkLog.splice(0).map((r) => ({
      file: r.file,
      clickToRequest: r.wallMs - since,
      requestToResponse: span(r.sent, r.response),
      requestToFinish: span(r.sent, r.finished),
      status: r.status ?? null,
      failed: r.failed ?? null,
    }))
    // The page's own time for the open (paneClockIn), read once the wait is over: null if the pane never came.
    let paneInPage: number | null = null
    if (pageClock && clickedAt !== null) {
      const seenAt = await page.evaluate(() => (window as unknown as { __paneSeenAt?: number | null }).__paneSeenAt ?? null).catch(() => null)
      paneInPage = seenAt === null ? null : Math.round(seenAt) - clickedAt
    }
    const record = { platform: PLATFORM, forced2d: FORCED_2D, retry: test.info().retry, test: test.info().title, label, first, opened, ms, clickedAt, paneInPage, chunk, said: lumopolisLines.splice(0) }
    fs.mkdirSync(OPENS, { recursive: true })
    fs.appendFileSync(path.join(OPENS, 'opens.jsonl'), `${JSON.stringify(record)}\n`)
    console.log(`[world-open] ${JSON.stringify(record)}`)
  }
}

/**
 * A building a person could click: its aim point is on the bare canvas (nothing over it), the renderer picks
 * that building there and a few pixels round it, and it stands as far as can be from the next building's.
 */
async function aim(ids: string[]): Promise<{ id: string; x: number; y: number }> {
  const pt = await page.evaluate((all) => {
    const p = (window as unknown as { __termpolis_world: Probe }).__termpolis_world
    const host = document.querySelector('[data-testid="world-canvas-host"] canvas') as HTMLCanvasElement
    const box = host.getBoundingClientRect()
    const pts = all.map((id) => ({ id, p: p.screenPoint(id) }))
    let best: { id: string; x: number; y: number; gap: number } | null = null
    for (const { id, p: at } of pts) {
      if (!at || at.x < box.left + 8 || at.x > box.right - 8 || at.y < box.top + 8 || at.y > box.bottom - 8) continue
      const round = [[0, 0], [2, 0], [-2, 0], [0, 2], [0, -2]]
      if (!round.every(([dx, dy]) => p.pickAt(at.x + dx, at.y + dy)?.id === id && document.elementFromPoint(at.x + dx, at.y + dy) === host)) continue
      const gap = Math.min(Infinity, ...pts.filter((q) => q.id !== id && q.p).map((q) => Math.hypot(q.p!.x - at.x, q.p!.y - at.y)))
      if (!best || gap > best.gap) best = { id, x: at.x, y: at.y, gap }
    }
    return best
  }, ids)
  expect(pt, `no building of ${ids.length} can be clicked on the bare canvas`).not.toBeNull()
  return pt!
}

/** From the overview (the reset button) wheel in until the districts' buildings are drawn, as world-view.spec.ts does. */
async function toBuildings(): Promise<void> {
  if (await card().count()) await page.locator('[data-testid="world-card-close"]').click()
  await expect(card()).toHaveCount(0)
  await page.mouse.move(2, 400)
  await (await toolbarControl(page, 'world-reset')).click()
  await waitForRest(page)
  const box = (await canvas().boundingBox())!
  // OrbitControls (three r160) divides the wheel delta by `devicePixelRatio | 0` (see world-view.spec.ts).
  await page.evaluate(() => { if ((window.devicePixelRatio | 0) === 0) Object.defineProperty(window, 'devicePixelRatio', { get: () => 1, configurable: true }) })
  const tier = async (): Promise<string> => (await probe<{ tier: string }>('drawn')).tier
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  for (let i = 0; i < 40 && (await tier()) === 'districts'; i++) {
    await page.mouse.wheel(0, -100)
    await page.waitForTimeout(120)
  }
  expect(await tier(), 'wheeling in never reached the buildings').not.toBe('districts')
  await page.mouse.move(2, 400)
  await waitForRest(page, { hoverGone: true })
}

/** Card text a person reads: it names files and folders, and must never show a Windows separator off Windows. */
async function expectNoBackslash(where: string): Promise<void> {
  const text = (await card().innerText()) ?? ''
  if (process.platform !== 'win32') expect(text, `${where} shows a backslash: ${text}`).not.toContain('\\')
}

test.describe.serial('Lumopolis on this platform', () => {
  test.setTimeout(60_000)

  test('1. the palette opens a project under a path with spaces, on WebGL or the 2D list, and the pane works', async () => {
    test.setTimeout(150_000)
    await addTerminal(page, 'Platform', project)
    await paletteType(page, 'Open Lumopolis')
    const result = page.getByRole('button', { name: /^Open Lumopolis\s*See your project as a 3D world/ })
    await expect(result).toBeVisible()
    // OF-8: the map shown follows from the page's WebGL answer, so the test waits for it and knows which to expect. A
    // yes that came after the 2D map showed is held on the 2D map, by design: the answer comes first here.
    const answered = await webglAnswer()
    const asked = await page.evaluate(() => performance.now())
    note(`WebGL answer: ${answered.any ? 'yes' : 'no'}, ${Math.round(answered.atMs ?? -1)} ms after the page started (${Math.round(asked)} ms now)`)
    const clickedAt = await page.evaluate(paneClockIn)
    const clicked = Date.now()
    await result.click()
    let shown = 0
    // Something shows at once: the pane, or its frame saying "Opening Lumopolis…" while the pane's
    // code (the engine and Three.js) loads on first use. On a cold macOS runner that load took over
    // 5 s, with the frame and its words on screen the whole time and the app answering.
    const paneAt = await timedOpen('palette', true, async () => {
      await expect(pane().or(opening())).toBeVisible()
      shown = Date.now() - clicked
      await worldProbe.waitForPane(async () => { await expect(pane()).toBeVisible({ timeout: 60_000 }) }, {
        app, page, userDataDir, clicked, retry: test.info().retry,
        cdp: () => app.context().newCDPSession(page),
        // The capture after a stall (its dumps, Try again's 40 s and the page's fetches) can take over 150 s.
        onStall: () => test.setTimeout(330_000),
      })
    }, clicked, clickedAt, true)
    await expect(projectName()).toHaveText(PROJECT_NAME, { timeout: 30_000 })
    const namedAt = Date.now() - clicked
    mode = answered.any ? 'webgl' : '2d'
    if (FORCED_2D) expect(mode, 'the 2D run said yes to WebGL: WebGL was not turned off').toBe('2d')
    await expect(mode === 'webgl' ? canvas() : fallback(), `WebGL said ${answered.any ? 'yes' : 'no'}: the ${mode === 'webgl' ? '3D' : '2D'} map`).toBeVisible({ timeout: 120_000 })
    const drawnAt = Date.now() - clicked
    if (mode === 'webgl') expect(await fallback().count(), 'WebGL said yes, and the 2D map shows').toBe(0)
    note(`first open: something on screen ${shown} ms after the click, the pane ${paneAt} ms, its project named ${namedAt} ms, the map drawn ${drawnAt} ms`)

    // The GL renderer Chromium gives a page here: SwiftShader names itself in its renderer string.
    const gl = await page.evaluate(() => {
      const c = document.createElement('canvas')
      const g = (c.getContext('webgl2') ?? c.getContext('webgl')) as WebGLRenderingContext | null
      if (!g) return null
      const ext = g.getExtension('WEBGL_debug_renderer_info')
      const info = {
        version: String(g.getParameter(g.VERSION)),
        vendor: String(ext ? g.getParameter(ext.UNMASKED_VENDOR_WEBGL) : g.getParameter(g.VENDOR)),
        renderer: String(ext ? g.getParameter(ext.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER)),
      }
      g.getExtension('WEBGL_lose_context')?.loseContext()
      return info
    })
    const swiftshader = !!gl && /swiftshader/i.test(`${gl.renderer} ${gl.vendor}`)
    const record = { platform: PLATFORM, mode, forced2d: FORCED_2D, swiftshader, gl }
    fs.writeFileSync(path.join(SHOTS, 'renderer.json'), `${JSON.stringify(record, null, 2)}\n`)
    note(mode === '2d' ? `2D list (no WebGL; GL: ${gl ? gl.renderer : 'none'})` : `WebGL${swiftshader ? ' on SwiftShader' : ''}: ${gl ? `${gl.renderer} (${gl.version})` : 'unknown'}`)

    const doc = await worldDoc()
    expect(doc.buildings.length).toBeGreaterThan(1)
    if (mode === 'webgl') {
      await expect(page.locator('[data-testid="world-canvas-host"]')).toHaveCSS('visibility', 'visible', { timeout: 30_000 })
      await waitForRest(page) // the camera's first framing
      await shot('01-opened')
    } else {
      // The 2D list: every building drawn once on its flat map and listed once below it, and one opens its card.
      await shot('00-2d-fallback')
      for (const b of doc.buildings) {
        await expect(fallback().locator(`svg rect[data-kind="building"][data-id="${b.id}"]`), `${b.id} on the flat map`).toHaveCount(1)
        await expect(fallback().locator(`button[data-kind="building"][data-id="${b.id}"]`), `${b.id} in the list`).toHaveCount(1)
      }
      await fallback().locator(`button[data-kind="building"][data-id="${doc.buildings[0].id}"]`).click()
      await expect(card()).toBeVisible()
      await expect(card().locator('h3').first()).toHaveText(doc.buildings[0].name)
      await shot('01-opened')
    }
  })

  test('2. ids, members and line ends use forward slashes, and two file names differing only in case stay two files', async () => {
    const doc = await worldDoc()
    const strings = [
      ...doc.districts.flatMap((d) => [d.id, ...d.members]),
      ...doc.buildings.flatMap((b) => [b.id, b.districtId, ...b.members]),
      ...doc.edges.flatMap((e) => [e.id, e.from, e.to]),
    ]
    const members = doc.buildings.flatMap((b) => b.members)
    expect(members.length).toBeGreaterThan(0)
    expect(strings.filter((s) => s.includes('\\')), 'world ids or members with a backslash').toEqual([])
    // The members are project-relative (the spaces in the project's own path never reach them).
    expect(members.filter((m) => m.includes(PROJECT_NAME) || path.isAbsolute(m)), 'members holding the project path').toEqual([])
    note(`ids and members: ${strings.length} checked, no backslash`)
    if (!CASE_SENSITIVE) {
      note('case pair: skipped (this file system ignores case)')
      return
    }
    for (const f of CASE_PAIR) expect(members.filter((m) => m === f), `${f} in the world's members`).toHaveLength(1)
    note(`case pair: ${CASE_PAIR.join(' and ')} are two members`)
  })

  test('3. wheeling in from the overview reaches the districts\' buildings', async () => {
    test.skip(mode === '2d', 'the 2D list has no camera')
    await toBuildings()
    await shot('02-district-zoom')
  })

  test('4. clicking a building opens its card, with its floors, and no backslash in it', async () => {
    test.skip(mode === '2d', 'test 1 opened a card from the 2D list')
    const doc = await worldDoc()
    // A building with lines, so test 5 has a line label to click.
    const connected = doc.buildings.filter((b) => doc.edges.some((e) => e.from === b.id || e.to === b.id))
    const target = await aim((connected.length ? connected : doc.buildings).map((b) => b.id))
    const b = doc.buildings.find((x) => x.id === target.id)!
    await page.mouse.click(target.x, target.y)
    await expect(card()).toBeVisible()
    await expect(card().locator('h3').first()).toHaveText(b.name)
    await expect(card().locator(`h4:text-is("What's inside") + ul > li > b`)).toHaveText(b.floors.map((f) => f.name))
    await page.mouse.move(2, 400)
    await waitForRest(page, { hoverGone: true })
    await shot('03-building-card')
    await expectNoBackslash('the building card')
  })

  test('5. a line label of the selected building opens the line\'s card', async () => {
    test.skip(mode === '2d', 'the 2D list has no line labels')
    const label = await page.evaluate(() => {
      for (const el of document.querySelectorAll<HTMLElement>('.lw-edge')) {
        if (getComputedStyle(el).display === 'none') continue
        const r = el.getBoundingClientRect()
        const x = r.left + r.width / 2
        const y = r.top + r.height / 2
        const hit = document.elementFromPoint(x, y)
        if (hit && el.contains(hit)) return { x, y, text: el.textContent ?? '' }
      }
      return null
    })
    expect(label, 'no line label of the selection can be clicked').not.toBeNull()
    await page.mouse.click(label!.x, label!.y)
    await expect(card()).toBeVisible()
    await expect(card().locator('h3').first()).toHaveText(label!.text)
    await expect(card().locator('p.muted').first()).toContainText('→')
    await page.mouse.move(2, 400)
    await waitForRest(page, { hoverGone: true })
    await shot('04-line-card')
    await expectNoBackslash('the line card')
  })

  test('6. a double-click on a building shows its floors', async () => {
    test.skip(mode === '2d', 'the 2D list has no floors to open')
    // The line card framed the line close up: back to the overview, then in to the buildings.
    await toBuildings()
    const doc = await worldDoc()
    const target = await aim(doc.buildings.map((b) => b.id))
    await page.mouse.dblclick(target.x, target.y)
    const visual = async (): Promise<{ exploded: string | null; explodeGap: number }> => (await probe<{ visual: { exploded: string | null; explodeGap: number } }>('drawn')).visual
    await expect.poll(async () => (await visual()).exploded, { timeout: 5000 }).toBe(target.id)
    await expect.poll(async () => (await visual()).explodeGap, { timeout: 5000 }).toBeGreaterThan(0)
    await page.mouse.move(2, 400)
    await waitForRest(page, { hoverGone: true })
    await shot('05-floors')
  })

  test('7. a tour plays with its caption, and the 2D map draws an svg whose buildings open cards', async () => {
    test.skip(mode === '2d', 'the 2D list is already shown')
    const tours = await toolbarControl(page, 'world-tours')
    const values = await tours.locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value).filter(Boolean))
    expect(values.length).toBeGreaterThan(0)
    await tours.selectOption(values[0])
    await expect(card().locator('.tour-caption')).toBeVisible({ timeout: 15_000 })
    await waitForRest(page) // the tour's first stop landed
    await shot('06-tour')
    // The tour may end first and take its caption down itself; either way the card goes.
    await page.locator('[data-testid="world-card-close"]').click({ timeout: 5_000 }).catch(() => undefined)
    await expect(card()).toHaveCount(0)

    await (await toolbarControl(page, 'world-map2d')).click()
    await closeMore(page)
    const map = page.locator('svg[role=img]')
    await expect(map).toBeVisible()
    const rects = map.locator('rect[data-kind="building"]')
    expect(await rects.count()).toBeGreaterThan(0)
    await rects.first().click()
    await expect(card()).toBeVisible()
    await waitForPaint(page, 'the 2D card painted')
    await shot('08-2d-map')
    await expectNoBackslash('the 2D map\'s card')
    await page.locator('[data-testid="world-card-close"]').click()
    await (await toolbarControl(page, 'world-map2d')).click()
    await closeMore(page)
    await expect(map).toHaveCount(0)
  })

  test('7a. the 2D map keeps its keyboard order under the Holotable palette, and forced colours keep the chrome readable', async () => {
    // Plan Task 18 (look spec §7). On WebGL the 2D map is the toolbar's switch; on the 2D run it is already shown.
    if (mode === 'webgl') {
      await (await toolbarControl(page, 'world-map2d')).click()
      await closeMore(page)
    }
    await expect(fallback()).toBeVisible()
    const doc = await worldDoc()
    const buttons = fallback().locator('button[data-kind]')
    const listed = await buttons.evaluateAll((bs) => bs.map((b) => `${(b as HTMLElement).dataset.kind}:${(b as HTMLElement).dataset.id}`))
    // Each district, then its parts, in the world's order (fallback2d.ts, A11Y Y1): the order the theme never moves.
    const route = doc.districts.flatMap((d) => [`district:${d.id}`, ...doc.buildings.filter((b) => b.districtId === d.id).map((b) => `building:${b.id}`)])
    expect(listed.slice(0, route.length), 'the 2D list: each district, then its parts, in the world\'s order').toEqual(route)
    // Tab walks the list's buttons in that order, one stop each, and nothing else inside the map takes a stop.
    await buttons.first().focus()
    const walked: string[] = []
    const focused = (): Promise<string> => page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null
      return el?.dataset.kind ? `${el.dataset.kind}:${el.dataset.id}` : `outside:${el?.tagName ?? 'none'}`
    })
    walked.push(await focused())
    for (let i = 1; i < listed.length; i++) {
      await page.keyboard.press('Tab')
      walked.push(await focused())
    }
    expect(walked, 'Tab through the 2D list').toEqual(listed)
    // Enter on a part reached by the keyboard opens its card.
    const first = doc.buildings.find((b) => b.districtId === doc.districts[0].id) ?? doc.buildings[0]
    await fallback().locator(`button[data-kind="building"][data-id="${first.id}"]`).focus()
    await page.keyboard.press('Enter')
    await expect(card()).toBeVisible()
    await expect(card().locator('h3').first()).toHaveText(first.name)

    // Forced colours (Windows High Contrast): the card's words and the project's name hold 4.5:1 over what is behind them.
    await page.emulateMedia({ forcedColors: 'active' })
    try {
      const ratios = await page.evaluate(() => {
        const rgb = (c: string): number[] => (c.match(/[\d.]+/g) ?? []).map(Number)
        const lum = (c: string): number => {
          const [r, g, b] = rgb(c).slice(0, 3).map((v) => {
            const x = v / 255
            return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
          })
          return 0.2126 * r + 0.7152 * g + 0.0722 * b
        }
        const behind = (el: Element | null): string => {
          for (let e = el; e; e = e.parentElement) {
            const bg = getComputedStyle(e).backgroundColor
            const a = rgb(bg)
            if (a.length === 3 || (a.length === 4 && a[3] === 1)) return bg
          }
          return getComputedStyle(document.documentElement).backgroundColor
        }
        const ratio = (sel: string): number | string => {
          const el = document.querySelector(sel)
          if (!el) return `${sel} is missing`
          const [a, b] = [lum(getComputedStyle(el).color), lum(behind(el))]
          return Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100
        }
        return { card: ratio('[data-testid="world-card"] h3'), project: ratio('[data-testid="world-project"]') }
      })
      note(`forced colours: the card's heading ${ratios.card}:1, the project's name ${ratios.project}:1`)
      expect(typeof ratios.card === 'number' && ratios.card >= 4.5, `the card's heading in forced colours: ${ratios.card}`).toBe(true)
      expect(typeof ratios.project === 'number' && ratios.project >= 4.5, `the project's name in forced colours: ${ratios.project}`).toBe(true)
      await shot('08b-forced-colours')
    } finally {
      await page.emulateMedia({ forcedColors: 'none' })
    }
    await page.locator('[data-testid="world-card-close"]').click()
    await expect(card()).toHaveCount(0)
    if (mode === 'webgl') {
      await (await toolbarControl(page, 'world-map2d')).click()
      await closeMore(page)
      await expect(fallback()).toHaveCount(0)
    }
  })

  test('8. the lumopolis command works in bash and zsh, with spaces in the folder', async () => {
    test.skip(process.platform === 'win32', 'lumopolis-openers.spec.ts covers PowerShell on Windows')
    test.skip(FORCED_2D, 'the WebGL run covers the shell command, which does not depend on the renderer')
    test.setTimeout(150_000)
    if (await pane().count()) {
      await page.locator('[data-testid="world-close"]').click()
      await expect(pane()).toHaveCount(0)
    }
    const text = (id: string): Promise<string> =>
      page.evaluate((t) => (window as unknown as { __termpolis_terminal_text?: (id?: string) => string }).__termpolis_terminal_text?.(t) ?? '', id)
    const typeIn = async (id: string, line: string): Promise<void> => {
      await page.locator(`[data-terminal-id="${id}"] .xterm`).click()
      await expect.poll(() => page.evaluate(() => !!document.activeElement?.classList.contains('xterm-helper-textarea')), { message: 'the terminal to have focus' }).toBe(true)
      await page.keyboard.type(line, { delay: 20 })
      await page.keyboard.press('Enter')
    }
    const closePane = async (): Promise<void> => {
      await page.locator('[data-testid="world-close"]').click()
      await expect(pane()).toHaveCount(0)
    }
    // Each shell starts in its own subfolder, so its terminal's globe (named after its folder) finds its id.
    const shells: Array<{ shell: 'bash' | 'zsh'; folder: string }> = [
      { shell: 'bash', folder: path.join(project, 'src', 'renderer') },
      { shell: 'zsh', folder: path.join(project, 'src', 'preload') },
    ]
    for (const { shell, folder } of shells) {
      await page.locator('button:has-text("+ Add Terminal")').first().click()
      const dialog = page.locator('h2:has-text("New Terminal")').locator('..')
      await expect(dialog).toBeVisible()
      const select = dialog.getByRole('combobox', { name: 'Shell' })
      const offered = await select.locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value))
      if (!offered.includes(shell)) {
        // CI installs both shells: there a missing one is a failure, not a skip.
        expect(process.env.CI, `${shell} is not installed (offered: ${offered.join(', ')})`).toBeFalsy()
        note(`lumopolis in ${shell}: skipped, ${shell} is not installed here`)
        // Esc shuts the dialog. Left open, its overlay took every later click (test 9's, on a box without zsh).
        await page.keyboard.press('Escape')
        await expect(dialog).toHaveCount(0)
        continue
      }
      await dialog.locator('input').first().fill(`Lumopolis ${shell}`)
      await dialog.locator('input[placeholder="Home directory"]').fill(folder)
      await select.selectOption(shell)
      await page.getByRole('button', { name: 'Create', exact: true }).click()
      const globe = page.getByRole('button', { name: `Map ${path.basename(folder)} in Lumopolis`, exact: true })
      await expect(globe).toBeVisible({ timeout: 30_000 })
      const id = ((await globe.getAttribute('data-testid')) ?? '').replace('terminal-open-world-', '')
      await expect.poll(async () => (await text(id)).trim().length, { timeout: 30_000 }).toBeGreaterThan(0)
      await waitForShellReady(page, id) // the shell's prompt and its integration are up
      // A start-up question (zsh's compinit asks one about insecure folders) would take the first key typed.
      expect(await text(id), `${shell} asked a question at start-up`).not.toMatch(/insecure directories|\[y\]/)

      // A missing folder with a space in its name: the shell refuses it by name and nothing opens.
      await typeIn(id, "lumopolis 'no such dir'")
      await expect.poll(() => text(id), { timeout: 20_000 }).toContain('lumopolis: no such folder: no such dir')
      await page.waitForTimeout(1000)
      await expect(pane()).toHaveCount(0)

      // Plain lumopolis from a subfolder maps the whole project (its git root, under a path with spaces).
      await typeIn(id, 'lumopolis')
      await timedOpen(`${shell}: lumopolis`, false, () => expect(pane()).toBeVisible({ timeout: 20_000 }))
      await expect(projectName()).toHaveText(PROJECT_NAME, { timeout: 30_000 })
      await closePane()

      // Another project's folder, quoted, from another folder: the spaces reach the pane whole, and the pane
      // maps the folder given, not the project it showed last.
      await typeIn(id, `cd / && lumopolis '${other}'`)
      await timedOpen(`${shell}: lumopolis '<other>'`, false, () => expect(pane()).toBeVisible({ timeout: 20_000 }))
      await expect(projectName()).toHaveText(OTHER_NAME, { timeout: 30_000 })
      const shown = await text(id)
      // The sequence's own start (7377 then its separator): a bare 7377 is in a macOS runner's host name, which the
      // prompt prints (iad20-...-aa9f-7377c6121708-...), and failed the check with nothing leaked.
      expect(shown).not.toContain('7377;')
      expect(shown).not.toMatch(/lumopolis;[0-9a-f]{32}/)
      await closePane()
      note(`lumopolis in ${shell}: the missing folder, plain lumopolis and a quoted folder with spaces all worked`)
    }
  })

  test('9. Design something new opens a design world of three planned parts', async () => {
    // Five opens of up to 20 s each on Windows (100 s), the draft's DRAFT_END_MS (160 s), the planned parts' 60 s, and room.
    test.setTimeout(400_000)
    // Test 8 is skipped on Windows (its `lumopolis` command is the bash and zsh one), so there the pane is still open
    // from test 7, and a run would time one later open against the other platforms' five (test 8's four and this
    // one). On Windows only, close and reopen it five times, so that a soak's later opens count the same on every OS
    // (and most people reopen Lumopolis on Windows).
    const opens = process.platform === 'win32' ? 5 : 1
    for (let i = 0; i < opens; i++) {
      if (process.platform === 'win32' && (await pane().count())) {
        await page.locator('[data-testid="world-close"]').click()
        await expect(pane()).toHaveCount(0)
      }
      if (!(await pane().count())) {
        await paletteType(page, 'Open Lumopolis')
        const clickedAt = await page.evaluate(() => Math.round(performance.now()))
        // Timed from before the click, as test 1 is: click() returns only after the app has handled it, and on Windows
        // the pane was already in the page when it returned in 86 of 100 opens (a median 146 ms the clock missed).
        const clicked = Date.now()
        await page.getByRole('button', { name: /^Open Lumopolis\s*See your project as a 3D world/ }).click()
        // The same wait as test 8's opens: each open makes a new WebGL context, and on a slow macOS runner (SwiftShader)
        // that held the page about 6 s (test 8's traces: 5.9 s and 6.0 s from Enter to the pane), past the default 5 s.
        const label = opens === 1 ? 'palette, test 9' : `palette, test 9, open ${i + 1} of ${opens}`
        const ms = await timedOpen(label, false, () => expect(pane()).toBeVisible({ timeout: 20_000 }), clicked, clickedAt)
        // The open's 20 s, counted from before the click: a click whose own work held the page would pass the wait above.
        expect(ms, `${label}: the pane came ${ms} ms after the click began, past the open's 20 s`).toBeLessThanOrEqual(20_000)
      }
    }
    const home = page.locator('[data-testid="world-home"]')
    await page.getByRole('combobox', { name: 'Worlds' }).selectOption('__home')
    await expect(home).toBeVisible()
    await home.getByRole('button', { name: /^Design something new/ }).click()
    const start = page.getByRole('dialog', { name: 'Design something new' })
    await start.getByPlaceholder('Describe the app you want…').fill(DESCRIPTION)
    await start.getByRole('button', { name: 'Design it' }).click()
    // DSN-F1: the wait is longer than the longest a draft can take (DRAFT_END_MS), so a draft ends here in the design
    // world or in the dialog's error, never in a bare timeout. An error fails the test with the words the dialog shows;
    // main's log of each draft step is attached to a failure (main-log.txt).
    const failed = start.getByRole('alert')
    await expect(projectName().or(failed), 'the draft ended in neither the design world nor an error').toBeVisible({ timeout: DRAFT_END_MS })
    expect((await failed.count()) > 0 ? await failed.textContent() : null, "the draft ended in the dialog's error").toBeNull()
    await expect(projectName()).toHaveText(DESCRIPTION, { timeout: 5_000 })
    await expect(await toolbarControl(page, 'world-layer-planned')).toHaveAttribute('aria-pressed', 'true')
    await closeMore(page)
    if (mode === 'webgl') {
      await expect.poll(async () => [...((await probeOnceLoaded<{ wireframes: string[] }>('drawn'))?.wireframes ?? [])].sort(), { timeout: 60_000 }).toEqual(['catalog', 'orders', 'storefront'])
    } else {
      await expect(fallback()).toBeVisible()
    }
    // The 3D map's framing at rest, read from the world probe; the 2D list has no viewer and so no probe (waitForRest would
    // wait its whole timeout for one), so there the list has painted.
    if (mode === 'webgl') await waitForRest(page)
    else await waitForPaint(page, 'the 2D design list painted')
    await shot('07-design-world')
  })

  test('10. over the whole run, the renderer logged no console errors and threw no page errors', async () => {
    expect(consoleErrors).toEqual([])
  })
})
