/**
 * Lumopolis in the real app from a tablet to a 4K monitor, with the pane at its own default width and dragged
 * narrow beside the terminals by its divider: acceptance items 1, 2, 3, 5 and 6 of the responsive brief, measured
 * in the DOM by e2e/helpers/layoutAudit.ts. No text overlaps text, a panel or the toolbar (the map's labels
 * included); no text is cut off; nothing scrolls across; nothing is under 12 CSS px; and the pane's median text is
 * at least the laptop's 12 px times the pane's own scale (uiScale), so on a big screen at DPR 1 it grows.
 *
 * States: the home and its dialogs (Design something new, Open a git repository…, Use a token), a loaded world in
 * 3D with the legend both ways, a building's card, the toolbar's More menu where the pane folds it, the 2D map, an
 * Ask answer, the Export and Document dialogs, and the Build it dialog of a design; and an Ask answer made while memory
 * says it is locked, with the note that says so, at 768x1024 and 5120x2880 (WPA fix M8: the memory process runs behind
 * e2e/mocks/memory-host-lockable.mjs, the real one with a lock switch). Every state is saved as a PNG
 * (RESPONSIVE_SHOTS, default test-results/responsive-shots) for the contact sheet.
 *
 * Sizes: the blocking run checks BLOCKING_VIEWPORTS (768x1024, 1366x768, 1920x1080, 3840x2160) at the pane's
 * default width, and 3840x2160 also with the pane dragged to 640 and 480 px, where the narrow pane's scale floor
 * shows. RESPONSIVE_FULL=1 checks every size of VIEWPORTS (DPR 1 and 2) at all three widths, by hand;
 * RESPONSIVE_ONLY names sizes to look at again. RESPONSIVE_REDUCED=1 (the macOS CI job, whose software-rendered 4K
 * run would not fit the job's time) checks a MacBook's 1280x800 and 1440x900 at DPR 2 at the default width, and the
 * larger dragged to 480 (paneWidths). At 768x1024 the row has no room for the pane beside the terminals,
 * so the pane lies over them, which is checked too.
 *
 * The world is this repository with labelling off (names from the code); the Ask answer and the design are
 * mock-claude's canned ones (MOCK_CLAUDE_WORLD_ANSWER), as in world-ask.spec.ts and lumopolis-sources.spec.ts, the
 * answer a typical short paragraph citing two pieces of evidence (MOCK_CLAUDE_ANSWER_PARAGRAPH, seedEvidence). The
 * Use a token dialog comes from a clone of the local https git server of lumopolis-private-repos.spec.ts, with its
 * fake login helper; nothing is ever signed in or sent, and without that server (no git-http-backend or openssl)
 * that one dialog is skipped and says so.
 */
import { test, expect, type ElectronApplication, type Page, type CDPSession, type Locator } from '@playwright/test'
import { _electron as electron } from 'playwright'
import { randomBytes } from 'crypto'
import { PNG } from 'pngjs'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { quitApp, ensureE2eBuild, e2eShimEnv } from './helpers/launch'
import { progLines, type Prog as DiagProg } from './helpers/dragDiag'
import { auditProblems, layoutAudit, medianFont, paneWidths, responsiveViewports, REDUCED_SPLIT_AT, settleBudget, stillMoving, steady, VIEWPORTS, type AuditOptions, type Viewport } from './helpers/layoutAudit'
import { uiScale } from '../src/shared/world/uiScale'
import { BUFFER_FIT_MEASURE, RESIZE_MEASURE } from '../src/renderer/src/world/engine/bufferFit'
import { DRAG_TRACE, dragVerdict, fitsNamed, pageMeasure, widestGap, type OwnTime, type TraceEvent } from './helpers/dragTrace'
import { CORNER_MAX_LEVELS, cornerPatches, drawnBackground, levelsApart, MAX_WHITE_FRACTION, MIN_LIT_FRACTION, pngMetrics } from './worldPixels'
import { fakeHelperConfig, fixtureSkipReason, startGitHttps, type GitHttps } from '../tests/fixtures/gitHttps/server'

const SHOTS = path.resolve(process.env.RESPONSIVE_SHOTS ?? 'test-results/responsive-shots')
const PANE = '[data-testid="world-view"]'
const PANELS = [
  '[aria-label="Lumopolis controls"]',
  '[data-testid="world-legend"]',
  '[data-testid="world-card"]',
  '[data-testid="world-ask-slot"]',
  '[data-testid="world-notice"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[data-map-panel]', // an open toolbar menu (Bookmarks, More, Export): no map label under it
]
// An open toolbar menu drops over the legend and the map on purpose; what it covers is hidden while it is open.
const WORLD: AuditOptions = { root: PANE, panels: PANELS, popups: ['[data-map-panel]'] }
const RUN = responsiveViewports()
const FULL = process.env.RESPONSIVE_FULL === '1'
/** askRunner's MAP_FAILED: the ask could not read the stored world, and offers Retry. */
const MAP_FAILED = "Lumopolis couldn't load this project's map. Try again."
/** Soft polls: a size that fails one is recorded, and the run goes on to the next. */
const softly = expect.configure({ soft: true })
/** How near the dragged pane must come to the width asked for. */
const SPLIT_TOLERANCE_PX = 8
/** The median text size a laptop shows, before the pane's own scale. */
const LAPTOP_MEDIAN = 12

const missing = fixtureSkipReason()
const gitUser = `u${randomBytes(6).toString('hex')}`
const gitReply = randomBytes(20).toString('hex')
let server: GitHttps | undefined
let gitWork: string | undefined

let app: ElectronApplication
let page: Page
let cdp: CDPSession
let userDataDir: string
/** The memory process's lock switch (e2e/mocks/memory-host-lockable.mjs): the word `locked` in it makes the memory say it is locked. */
let memoryLockFile: string
let shimDir: string
let shims: Record<string, string>
let current: Viewport | null = null

interface Probe { pickAt(x: number, y: number): { kind: string; id: string } | null; drawn(): { changing: number; frames: number; presented: number; software: boolean; buildings: number; visual: { framedAt: number | null; restHeld: string | null } } }

test.beforeAll(async () => {
  ensureE2eBuild()
  fs.mkdirSync(SHOTS, { recursive: true })
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-responsive-ud-'))
  fs.writeFileSync(
    path.join(userDataDir, 'session.json'),
    JSON.stringify({ terminals: [], workspaces: [], defaultShell: process.platform === 'win32' ? 'powershell' : 'bash', viewMode: 'tabs' }),
  )
  // Held at High (look spec §5.1), the tier these checks were set at: the painted check's corners are the background as
  // the composer tone maps it, and its lit share counts the bloom. Auto, drawn in software as here, starts at Flat, which
  // draws the background as it is and lights less of the canvas.
  fs.writeFileSync(path.join(userDataDir, 'world-settings.json'), JSON.stringify({ worldLabelling: false, quality: 'high' }))
  memoryLockFile = path.join(userDataDir, 'test-memory-lock')
  // The Ask's agent is mock-claude (see world-ask.spec.ts for why Windows needs the .ps1).
  shims = e2eShimEnv('world-responsive')
  shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-responsive-shim-'))
  if (process.platform === 'win32') {
    const mock = path.resolve('e2e', 'mocks', 'mock-claude.cjs')
    fs.writeFileSync(path.join(shimDir, 'claude.ps1'), `& node '${mock}' @args
exit $LASTEXITCODE
`)
  }
  // The local git server for the Use a token dialog, with the fake login helper as the only helper git knows
  // (as lumopolis-private-repos.spec.ts runs it). The computer's own login helpers are kept out of the app. The
  // app's Lumopolis git leaves an inherited GIT_CONFIG_GLOBAL out, so the helper config is git's XDG global config
  // ($XDG_CONFIG_HOME/git/config; GIT_CONFIG_GLOBAL names it too). On Windows HOME, which there moves only git's
  // home, points at an empty folder as well, so no ~/.gitconfig of the computer is read.
  const gitEnv: Record<string, string> = {}
  if (missing === null) {
    gitWork = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-responsive-git-'))
    server = await startGitHttps({ user: gitUser, reply: gitReply, dir: path.join(gitWork, 'server') })
    const gitHome = path.join(gitWork, 'home')
    fs.mkdirSync(path.join(gitHome, 'xdg', 'git'), { recursive: true })
    const config = path.join(gitHome, 'xdg', 'git', 'config')
    fs.writeFileSync(config, fakeHelperConfig())
    Object.assign(gitEnv, {
      GIT_SSL_CAINFO: server.caFile,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: config,
      XDG_CONFIG_HOME: path.join(gitHome, 'xdg'),
      ...(process.platform === 'win32' ? { HOME: gitHome } : {}),
      FAKE_HELPER_LOG: path.join(gitWork, 'helper.log'),
      FAKE_HELPER_USER: gitUser,
      FAKE_HELPER_REPLY: gitReply,
    })
  }
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string' && !/^(GCM_|FAKE_HELPER_)/i.test(k)) env[k] = v
  app = await electron.launch({
    args: [
      path.resolve('out/main/index.js'),
      `--user-data-dir=${userDataDir}`,
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
      ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    ],
    env: {
      ...env,
      ...shims,
      ...gitEnv,
      PATH: `${shimDir}${path.delimiter}${shims.PATH}`,
      PSExecutionPolicyPreference: 'Bypass',
      NODE_ENV: 'test',
      TERMPOLIS_SMOKE_SKIP_PICKERS: '1',
      TERMPOLIS_TEST_WORLD_PROBE: '1',
      MOCK_CLAUDE_WORLD_ANSWER: '1',
      MOCK_CLAUDE_ANSWER_PARAGRAPH: '1',
      MOCK_CLAUDE_REPLY_DELAY_MS: '300',
      // The real memory process behind a switch that can make it say it is locked (WPA fix M8, the last world test).
      TERMPOLIS_TEST_MEMORY_HOST_PATH: path.resolve('e2e', 'mocks', 'memory-host-lockable.mjs'),
      TERMPOLIS_TEST_MEMORY_REAL_HOST: path.resolve('out', 'main', 'memoryHost.js'),
      TERMPOLIS_TEST_MEMORY_LOCK_FILE: memoryLockFile,
    },
  })
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  // The session stays attached: Chromium drops a session's emulation when it detaches.
  cdp = await page.context().newCDPSession(page)
  await setViewport(RUN[0])
  await page.evaluate(() => {
    try {
      localStorage.setItem('termpolis.onboarding.seen.v1', '1')
      localStorage.setItem('termpolis.telemetry.optIn', '0')
      localStorage.removeItem('termpolis.world.paneWidth')
    } catch {
      /* ignore */
    }
  })
  const onboardDialog = page.locator('[aria-labelledby="onboarding-title"]')
  if (await onboardDialog.isVisible({ timeout: 5000 }).catch(() => false)) {
    await page.locator('button:has-text("Skip tour")').first().click({ force: true }).catch(() => {})
    await onboardDialog.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {})
  }
})

test.afterAll(async () => {
  await quitApp(app)
  await server?.stop()
  for (const d of [userDataDir, shimDir, gitWork]) {
    try {
      if (d) fs.rmSync(d, { recursive: true, force: true })
    } catch {
      /* temp dir */
    }
  }
})

/** The window's size and DPR now, or 'ok' when it is `v` (within a pixel: the window's own display scaling leaves a
 *  rounding pixel under emulation). */
const sizeNow = (v: Viewport): Promise<string> =>
  page.evaluate(({ w, h, d }) => (Math.abs(innerWidth - w) <= 1 && Math.abs(innerHeight - h) <= 1 && Math.abs(devicePixelRatio - d) < 0.01 ? 'ok' : `${innerWidth}x${innerHeight}@${devicePixelRatio}`), { w: v.width, h: v.height, d: v.dpr })

/** A size's pixels over a 1080p screen's: how much longer than there a frame drawn in software takes, at least 1. */
const frameCost = (s: Viewport | null): number => Math.max(1, s ? (s.width * s.height * s.dpr * s.dpr) / (1920 * 1080) : 1)

async function emulate(v: Viewport): Promise<void> {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: v.width, height: v.height, deviceScaleFactor: v.dpr, mobile: false })
  // The page answers once its frame is drawn: a 5K frame drawn in software, at the size left or the size asked for,
  // can take longer than 10 s on its own.
  const limit = 10_000 * Math.max(frameCost(current), frameCost(v))
  await expect.poll(() => sizeNow(v), { timeout: limit }).toBe('ok')
  // The window's size follows the override at once; the map's renderer hears of it only from its ResizeObserver, at the
  // page's next rendering step, which a 5K frame drawn in software holds off for ~400 ms. Until then a rest read is the
  // old size's (CI-1 46483029173: a rest read before the resize, ended by the resize's re-aim during the still check).
  await expect.poll(viewTaken, { message: `the map's renderer takes the ${v.name} size`, timeout: limit }).toBe('ok')
  // A new pixel ratio at the same CSS size reaches the renderer by its media query's change (onRatio, which wakes the
  // loop), and nothing on the page reads back the ratio it applied (the buffer is cut to the tier's pixel budget): a
  // rendering step reports media query changes before its animation frame callbacks, so two frames' callbacks mean it
  // has been heard.
  if (current && current.dpr !== v.dpr) await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
}

/**
 * 'ok' when the map's renderer has applied its host's size (resizeNow sets the canvas's CSS size to it, the observer
 * having woken the loop first, so a rest read after it is found by a frame drawn at this size), or when no map is up;
 * otherwise both sizes.
 */
const viewTaken = (): Promise<string> =>
  page.evaluate(() => {
    const host = document.querySelector<HTMLElement>('[data-testid="world-canvas-host"]')
    const c = host?.querySelector('canvas')
    if (!host || !c) return 'ok'
    const w = Math.max(1, host.clientWidth)
    const h = Math.max(1, host.clientHeight)
    return c.style.width === `${w}px` && c.style.height === `${h}px` ? 'ok' : `canvas ${c.style.width} by ${c.style.height}, host ${w}x${h}`
  })

/** The mark setViewport leaves on the map's probe: the frames drawn before a size change, and the size. */
type ResizeMark = { frames: number; name: string }

async function setViewport(v: Viewport): Promise<void> {
  if (current === v) return
  const frames = await page.evaluate(() => (window as unknown as { __termpolis_world?: Probe }).__termpolis_world?.drawn().frames ?? null)
  await emulate(v)
  current = v
  // settled() reads it back: its rest must be found by a frame drawn after the change. The mark rides on the probe, so a
  // map opened again since (a new renderer, its frames counted from 0) carries none.
  if (frames !== null) {
    await page.evaluate((m) => {
      const p = (window as unknown as { __termpolis_world?: { e2eResized?: ResizeMark } }).__termpolis_world
      if (p) p.e2eResized = m
    }, { frames, name: v.name })
  }
}

async function shoot(name: string): Promise<void> {
  // A 4K or 5K frame drawn in software takes longer than the default 30 s to capture.
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), timeout: 120_000 })
  await reEmulate()
}

/**
 * Playwright puts the window's own DPR back after a screenshot. The session still holds the same override, so the
 * same one sent again is ignored: clear it, then set it.
 */
async function reEmulate(): Promise<void> {
  if (current && (await sizeNow(current)) !== 'ok') {
    await cdp.send('Emulation.clearDeviceMetricsOverride')
    await emulate(current)
  }
}

/** When the test started, for settleBudget. */
let testStarted = Date.now()
test.beforeEach(() => { testStarted = Date.now() })

/** Waits until the pane's layout has stopped changing (layoutAudit's steady), a soft failure when it never does. The
 *  wait scales by `slowness`: the city's moves run on the clock and end on time, but in the software-rendered 4K
 *  window each sample of the layout waits for a frame, and the label pass and the steady samples after a move take
 *  frames, not time. One wait takes at most a share of the test's time left (settleBudget), so a pane that never
 *  settles still leaves the test its other states. */
async function still(state: string, beforeSample?: () => Promise<void>): Promise<void> {
  const log: string[] = []
  const settled = await steady(page, PANE, settleBudget(15_000 * slowness, test.info().timeout, testStarted), log, beforeSample)
  expect.soft(settled, `${state}: the pane settled${settled ? '' : ` (samples: ${log.join(', ')}; still moving: ${await stillMoving(page, PANE)})`}`).toBe(true)
}

/** Audits the pane (or `root`) as it is now, every problem a soft failure under `state`; returns the median font. */
async function check(state: string, opts: AuditOptions = WORLD): Promise<number> {
  // Audited at the size under test, or the audit says nothing about it.
  if (current) expect(await sizeNow(current), `${state}: the window is at ${current.name}`).toBe('ok')
  await still(state)
  const r = await page.evaluate(layoutAudit, opts)
  expect.soft(r.texts, `${state}: the audit measured no text`).toBeGreaterThan(0)
  expect.soft(auditProblems(r), state).toEqual([])
  return medianFont(r)
}

/** The pane's median text is at least the laptop's times the scale the pane draws at, at its width `paneWidth`. */
function expectMedian(median: number, state: string, v: Viewport, paneWidth: number): void {
  const want = LAPTOP_MEDIAN * uiScale(v.width, v.height, paneWidth)
  expect.soft(median, `${state}: the median text size (want at least ${want.toFixed(1)} px)`).toBeGreaterThanOrEqual(want - 0.5)
}

/**
 * Clicks `target` with the mouse, at the middle of its box on screen. The pane's panels are CSS-zoomed on a big
 * screen, and the Chromium local runs use (Electron 30, before standard zoom) measures a zoomed element in the zoomed
 * box's own pixels, so Playwright's own click aims beside it there: the box is scaled up by the zoom it is under, as
 * src/renderer/src/world/engine/screenRect.ts does (Chromium 128 and later, which CI's Electron is, measures it on
 * screen already). When something else lies at that point, `strict` fails the test; otherwise the press falls back to
 * Enter on the focused element, the one place Electron 30 would force the keyboard, and the run says so.
 */
async function click(target: Locator, strict = false): Promise<void> {
  await expect(target).toBeVisible()
  const at = await target.evaluate((el) => {
    const r = el.getBoundingClientRect()
    let z = 1
    if (typeof (el as unknown as { currentCSSZoom?: unknown }).currentCSSZoom !== 'number') {
      for (let e: Element | null = el; e; e = e.parentElement) {
        const own = parseFloat(getComputedStyle(e).zoom)
        if (own > 0) z *= own
      }
    }
    const x = (r.left + r.width / 2) * z
    const y = (r.top + r.height / 2) * z
    const hit = document.elementFromPoint(x, y)
    return { x, y, hits: hit !== null && (hit === el || el.contains(hit)), label: el.getAttribute('data-testid') ?? el.textContent ?? '' }
  })
  if (strict) expect(at.hits, `the mouse lands on ${at.label} at ${Math.round(at.x)},${Math.round(at.y)}`).toBe(true)
  if (at.hits) {
    await page.mouse.click(at.x, at.y)
    return
  }
  test.info().annotations.push({ type: 'keyboard press', description: `${at.label}: something else lies at its middle, pressed with Enter` })
  await target.focus()
  await page.keyboard.press('Enter')
}

async function createTerminal(name: string, cwd: string): Promise<void> {
  await page.locator('button:has-text("+ Add Terminal")').first().click()
  const dialog = page.locator('h2:has-text("New Terminal")').locator('..')
  await expect(dialog).toBeVisible()
  await dialog.locator('input').first().fill(name)
  await dialog.locator('input[placeholder="Home directory"]').fill(cwd)
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('main .xterm').first()).toBeVisible({ timeout: 30_000 })
}

async function openPane(): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('ControlOrMeta+k')
  const input = page.getByPlaceholder('Type a command...')
  await expect(input).toBeVisible()
  await input.fill('Open Lumopolis')
  await page.getByRole('button', { name: /^Open Lumopolis\s*See your project as a 3D world/ }).click()
  await expect(page.locator(PANE)).toBeVisible({ timeout: 30_000 })
}

/**
 * Waits until the world is on the canvas and still. The changes a newer world plays (rises, pulses, fades) are
 * counted on the wall clock, so they end about a second after it loads; the wait for them still gets the caller's
 * budget, as a world just swapped in at 5K, drawn in software, once held the count open for over 30 s.
 */
async function settled(compileMs = 120_000): Promise<void> {
  await expect(page.locator('[data-testid="world-canvas-host"] canvas')).toBeVisible({ timeout: compileMs })
  await expect(page.locator('[data-testid="world-canvas-host"]')).toHaveCSS('visibility', 'visible', { timeout: compileMs })
  // #31: a change runs on the wall clock (RISE_MS, PULSE_MS, FADE_MS: 1.2 s at most) and ends on the first frame drawn
  // after it, so a count held open longer means either no frame was drawn (paused, hidden, the GPU still busy) or newer
  // worlds kept starting changes. Each look records the count with the frames drawn and shown, and the test's
  // annotations keep how long the changes took, so a failure says which of the two it was, and a pass says how long a
  // slow machine takes.
  const looks: string[] = []
  const t0 = Date.now()
  let first: { frames: number; presented: number } | null = null
  const read = async (): Promise<number> => {
    const d = await page.evaluate(() => (window as unknown as { __termpolis_world?: Probe }).__termpolis_world?.drawn() ?? null)
    if (!d) return -1
    first ??= { frames: d.frames, presented: d.presented }
    if (d.changing !== 0 || looks.length === 0) looks.push(`${Date.now() - t0}ms changing=${d.changing} frames=${d.frames - first.frames} presented=${d.presented - first.presented}`)
    return d.changing
  }
  let left = -1
  try {
    await expect.poll(async () => (left = await read()), { timeout: compileMs }).toBe(0)
  } finally {
    const d = await page.evaluate(() => (window as unknown as { __termpolis_world?: Probe }).__termpolis_world?.drawn() ?? null).catch(() => null)
    const summary = `${left === 0 ? 'ended' : `still ${left}`} after ${Date.now() - t0} ms (${d?.buildings ?? '?'} buildings${d?.software ? ', software' : ''}); looks: ${looks.slice(0, 4).join(', ')}${looks.length > 6 ? ` ... ${looks.slice(-2).join(', ')}` : looks.length > 4 ? `, ${looks.slice(4).join(', ')}` : ''}`
    test.info().annotations.push({ type: 'world changes', description: summary })
    console.log(`[world changes] ${test.info().title}: ${summary}`) // the soak's list reporter prints a test's output, not its annotations
  }
  // Round 15: the framing at rest, as the renderer reads it (motionState's framedAt): no flight, re-aim or search under
  // way, the names placed, no change running, and a frame presented since that found it so. A change's end above is not
  // enough: the framing it began (a newer world re-aims the camera) can still be under way. Then the pane still, and the
  // rest the same one throughout (nothing moved the camera or a name after it began: a late re-aim is a rest of its own).
  // Each read also says, in the same task, whether the renderer had taken its host's size then (viewTaken's test).
  type Rest = { at: number | null; held: string | null; frames: number; taken: string }
  const rest = async (): Promise<Rest | null> => page.evaluate(() => {
    const d = (window as unknown as { __termpolis_world?: Probe }).__termpolis_world?.drawn()
    if (!d) return null
    const host = document.querySelector<HTMLElement>('[data-testid="world-canvas-host"]')
    const c = host?.querySelector('canvas')
    const w = Math.max(1, host?.clientWidth ?? 0)
    const h = Math.max(1, host?.clientHeight ?? 0)
    const taken = !host || !c || (c.style.width === `${w}px` && c.style.height === `${h}px`) ? 'ok' : `canvas ${c.style.width} by ${c.style.height}, host ${w}x${h}`
    return { at: d.visual.framedAt, held: d.visual.restHeld, frames: d.frames, taken }
  })
  const f0 = Date.now()
  let at = null as Rest | null
  const rested = await expect
    .poll(async () => (at = await rest())?.at ?? null, { timeout: compileMs })
    .not.toBeNull()
    .then(() => true, () => false)
  // At the limit, what held the rest off as the renderer reads it (motionState's restHeld): a flight, a search or check
  // (looking), a resize's settle, a change, the names, or a frame still to come; never a bare timeout.
  if (!rested) at = await rest()
  expect(rested, `the framing never came to rest in ${compileMs} ms: held off by ${at ? at.held ?? 'nothing (at rest on the last look)' : 'no world drawn'} at frame ${at?.frames}`).toBe(true)
  console.log(`[world framed] ${test.info().title}: at rest after ${Date.now() - f0} ms more, frame ${at?.at} of ${at?.frames}`)
  // After a size change (setViewport's mark, taken off here) the rest is one a frame drawn at the new size found, never
  // the rest from before it: a resize wakes the loop, which ends that rest (CI-1 46483029173 read one, at 5120x2880).
  const mark = await page.evaluate(() => {
    const p = (window as unknown as { __termpolis_world?: { e2eResized?: ResizeMark } }).__termpolis_world
    const m = p?.e2eResized ?? null
    if (p) delete p.e2eResized
    return m
  })
  const restFrame = at?.at ?? null
  if (mark && restFrame !== null) {
    expect(restFrame, `the rest read at ${mark.name} is from frame ${restFrame}, drawn before the size change (frame ${mark.frames} had been drawn by then): a stale rest, the renderer had not yet taken the new size`).toBeGreaterThan(mark.frames)
    // A frame drawn after the change is not enough: anything else that wakes the loop (the page's own layout of the
    // pane) can end the old rest and find a new one before the renderer hears of the size (sabotage run 46506326842 let
    // one through in 2 of 5 tries). The rest counts only if the renderer had taken the size when it was read.
    console.log(`[world size] ${test.info().title}: the rest read at ${mark.name}, frame ${restFrame}, size ${at?.taken === 'ok' ? 'taken' : `mismatch (${at?.taken})`}`)
    expect(at?.taken, `the rest read at ${mark.name} is from frame ${restFrame}, read while the renderer still drew the old size (${at?.taken}): a stale rest, the renderer had not yet taken the new size`).toBe('ok')
  }
  // Each of the pane's samples reads the rest again: the first that finds it ended keeps what held it off then.
  let broke = null as Rest | null
  const holds = async (): Promise<void> => {
    if (broke) return
    const now = await rest()
    if (now?.at !== at?.at) broke = now
  }
  await still('the world', holds)
  await holds()
  const why = broke ? (broke.held ? `held off by ${broke.held}` : `a rest of its own began at frame ${broke.at}`) : ''
  expect(broke, `the framing's rest from frame ${at?.at} ended at frame ${broke?.frames}: ${why} (something moved the camera or a name after it came to rest)`).toBeNull()
}

/** Whether the stored world of `root` is still the first map drawn from the file listing (or no world yet): a
 *  repository past the host's first-map size (Termpolis itself) is drawn that way first, with its "Still reading the
 *  files" notice up, and settles in place once the complete world is done. */
const provisional = (root: string): Promise<boolean> =>
  page.evaluate(async (r) => {
    const api = (window as unknown as { termpolis: { gitFindRoot: (c: string) => Promise<{ success: boolean; data?: string }>; worldGet: (c: string) => Promise<{ success: boolean; data?: { provisional?: boolean } | null }> } }).termpolis
    const top = await api.gitFindRoot(r)
    const res = await api.worldGet(top.success && top.data ? top.data : r)
    return !res.success || !res.data || res.data.provisional === true
  }, root)

/**
 * How many times slower than at 1080p a frame is in the window now: the test renders in software, so the time a frame
 * takes grows with the pixels drawn (at 3840x2160 about 226 ms). Waits that hang on frames scale by it.
 */
let slowness = 1

/** Clicks the first building found on a grid across the stage; true when its card opened. */
async function openCard(): Promise<boolean> {
  // A few tries: in the test's software-rendered 4K window a frame takes long enough that the city can
  // settle between finding a building and clicking it.
  for (let attempt = 0; attempt < 3; attempt++) {
    const at = await page.evaluate(() => {
      const probe = (window as unknown as { __termpolis_world?: Probe }).__termpolis_world
      const host = document.querySelector('[data-testid="world-canvas-host"]')
      if (!probe || !host) return null
      const r = host.getBoundingClientRect()
      // A fine grid: on a big monitor the city's buildings are small in a tall pane, and a coarse one misses them all.
      for (let row = 4; row <= 44; row++) {
        for (let col = 4; col <= 44; col++) {
          const x = r.left + (r.width * col) / 48
          const y = r.top + (r.height * row) / 48
          const el = document.elementFromPoint(x, y)
          if (el && host.contains(el) && probe.pickAt(x, y)?.kind === 'node') return { x, y }
        }
      }
      return null
    })
    if (!at) return false
    await page.mouse.click(at.x, at.y)
    // The card opens once the camera has flown to the building: frames are slow in the test's software-rendered window.
    if (await page.locator('[data-testid="world-card"]').waitFor({ state: 'visible', timeout: 15_000 * slowness }).then(() => true, () => false)) return true
  }
  return false
}

/** Clicks the first district slab found on a grid across the stage (from the overview a big city's district is one
 *  slab, and a click on it frames its buildings); false when none is under the bare canvas. */
async function intoDistrict(): Promise<boolean> {
  const at = await page.evaluate(() => {
    const probe = (window as unknown as { __termpolis_world?: Probe }).__termpolis_world
    const host = document.querySelector('[data-testid="world-canvas-host"]')
    if (!probe || !host) return null
    const r = host.getBoundingClientRect()
    for (let row = 4; row <= 44; row++) {
      for (let col = 4; col <= 44; col++) {
        const x = r.left + (r.width * col) / 48
        const y = r.top + (r.height * row) / 48
        const el = document.elementFromPoint(x, y)
        if (el && host.contains(el) && probe.pickAt(x, y)?.kind === 'district') return { x, y }
      }
    }
    return null
  })
  if (!at) return false
  await page.mouse.click(at.x, at.y)
  return true
}

/**
 * Opens a building's card as a person would: a building found from the overview, or else a district stepped into
 * first (a click on its slab frames its buildings). A big city in a tall, narrow pane shows its districts as slabs
 * with no building the grid can hit: at 3840x2160 with the pane at 640 or 480 the termpolis repository's overview
 * opened only the orb of t.example.com, a reserved test host, which Lumopolis no longer draws as an outside service.
 */
async function openCardInCity(where: string): Promise<boolean> {
  if (await openCard()) return true
  if (!(await intoDistrict())) return false
  await glideDone(`district at ${where}`)
  return openCard()
}

async function closeCard(): Promise<void> {
  const card = page.locator('[data-testid="world-card"]')
  if (await card.isVisible()) {
    await page.keyboard.press('Escape')
    if (await card.isVisible()) await click(card.getByRole('button', { name: /close/i }).first())
  }
  await expect(card).toHaveCount(0)
}

/** The pane's measured width, and what the room and the divider say about it. */
async function paneState(): Promise<{ pane: number; main: number; overlays: boolean; position: string; terminals: number; max: number | null }> {
  return page.evaluate((sel) => {
    const pane = document.querySelector(sel) as HTMLElement
    const main = document.querySelector('main') as HTMLElement
    const divider = document.querySelector('[data-testid="world-pane-divider"]')
    return {
      pane: pane.getBoundingClientRect().width,
      main: main.clientWidth,
      overlays: divider === null,
      position: getComputedStyle(pane).position,
      terminals: main.querySelectorAll('.xterm').length,
      max: divider ? Number(divider.getAttribute('aria-valuemax')) : null,
    }
  }, PANE)
}

/**
 * Drags the pane's divider with the mouse until the pane is `width` px wide (null: its default, 40% of the row), as a
 * person does, and checks the measured pane comes within SPLIT_TOLERANCE_PX of it. Returns the pane's width, or null
 * when the row has no room for that width (the run notes it and skips that width). Where the row is too narrow for
 * the pane beside the terminals there is no divider: the pane lies over the terminals across the row's width, and the
 * terminals stay mounted under it.
 */
async function split(width: number | null): Promise<number | null> {
  // The app measures the row after the window changes and lays the pane out again a frame later: wait for it to be
  // either over the terminals across their column or beside them, with the divider's limit measured on the new row
  // (the row less the terminals' 320 px minimum and the 4 px divider), not the last window's.
  await expect.poll(async () => {
    const now = await paneState()
    if (now.overlays) return Math.abs(now.pane - now.main) <= 1
    return now.position !== 'absolute' && now.max !== null && Math.abs(now.max - (now.main + now.pane - 320)) <= 2
  }, { message: 'the pane lies over the terminals or beside them, measured on this window', timeout: 10_000 * frameCost(current) }).toBe(true)
  const s = await paneState()
  if (s.overlays) {
    expect(s.position, 'the pane lies over the terminals').toBe('absolute')
    expect(Math.abs(s.pane - s.main), `the pane covers the terminals' column (${s.pane} of ${s.main} px)`).toBeLessThanOrEqual(1)
    await expect(page.locator('main')).toHaveCount(1)
    return width === null ? Math.round(s.pane) : null
  }
  // The room is the terminals' column, the divider and the pane; the default is 40% of it.
  const target = width ?? Math.max(360, Math.round((s.main + s.pane + 4) * 0.4))
  if (s.max !== null && target > s.max) {
    test.info().annotations.push({ type: 'skipped width', description: `${width} px: the row holds a pane of at most ${s.max} px here` })
    return null
  }
  const divider = page.locator('[data-testid="world-pane-divider"]')
  for (let attempt = 0; attempt < 3; attempt++) {
    const now = (await paneState()).pane
    if (Math.abs(now - target) <= SPLIT_TOLERANCE_PX) break
    const box = await divider.boundingBox()
    if (!box) throw new Error('the divider has no box')
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    // To the right narrows the pane.
    await page.mouse.move(x + (now - target), y, { steps: 5 })
    await page.mouse.up()
    await expect.poll(async () => Math.abs((await paneState()).pane - now) > 0.5 || Math.abs(now - target) <= SPLIT_TOLERANCE_PX, { timeout: 10_000 * frameCost(current) }).toBe(true)
  }
  const got = (await paneState()).pane
  expect(Math.abs(got - target), `the dragged pane is ${Math.round(got)} px, asked for ${target}`).toBeLessThanOrEqual(SPLIT_TOLERANCE_PX)
  return Math.round(got)
}

/** Puts the window at `v` and the pane at `width`; the names a state is reported and saved under, or null to skip. */
async function layoutAt(v: Viewport, width: number | null): Promise<{ w: number; tag: string; name: string } | null> {
  await setViewport(v)
  slowness = Math.max(1, (v.width * v.height * v.dpr * v.dpr) / (1920 * 1080))
  const w = await split(width)
  if (w === null) return null
  return { w, tag: `${v.name} pane ${width === null ? 'default' : width} (${w}px)`, name: `${v.name}-${width === null ? 'default' : `w${width}`}` }
}

/** Every size and width the run checks. */
const LAYOUTS = RUN.flatMap((v) => paneWidths(v).map((width) => ({ v, width })))

/**
 * The toolbar as a person sees it: how many rows its controls take (the close button in the corner and the
 * labelling cost line under the rows left out), and whether the close button sits beside the first row rather
 * than on a row of its own. Measured on screen, apart from how WorldToolbar counts its own rows.
 */
async function toolbarLayout(): Promise<{ rows: number; closeBeside: boolean }> {
  return page.evaluate(() => {
    const bar = document.querySelector('[aria-label="Lumopolis controls"]') as HTMLElement
    const close = bar.querySelector('[data-testid="world-close"]') as HTMLElement
    const rows: Array<{ top: number; bottom: number }> = []
    const boxes = Array.from(bar.querySelectorAll<HTMLElement>(':scope > *, :scope > * > button'))
      .filter((el) => el !== close && el.dataset.testid !== 'world-label-cost' && !el.closest('[role="group"]'))
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width >= 1 && r.height >= 1)
      .sort((a, b) => a.top - b.top)
    for (const r of boxes) {
      const row = rows.find((w) => r.top < w.bottom && r.bottom > w.top)
      if (row) { row.top = Math.min(row.top, r.top); row.bottom = Math.max(row.bottom, r.bottom) } else rows.push({ top: r.top, bottom: r.bottom })
    }
    const c = close.getBoundingClientRect()
    const mid = (c.top + c.bottom) / 2
    return { rows: rows.length, closeBeside: rows.length > 0 && mid >= rows[0].top && mid <= rows[0].bottom }
  })
}

/** How many square pixels of the boxes of `a` and `b` lie on each other (0 when either is not on screen). */
async function overlapOf(a: string, b: string): Promise<number> {
  return page.evaluate(([sa, sb]) => {
    const x = document.querySelector(sa)
    const y = document.querySelector(sb)
    if (!x || !y) return 0
    const p = x.getBoundingClientRect()
    const q = y.getBoundingClientRect()
    return Math.max(0, Math.min(p.right, q.right) - Math.max(p.left, q.left)) * Math.max(0, Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top))
  }, [a, b] as const)
}

/** The layouts the notice is checked at (fix round 1, I4): the 416 px pane it covered the legend in at 1280x800@2x,
 *  that size's default pane, a tablet and 5K. The macOS reduced run keeps to the MacBook size. */
const NOTICE_LAYOUTS: Array<{ v: Viewport; width: number | null }> = [
  { name: '1280x800@2x', width: 416 },
  { name: '1280x800@2x', width: null },
  { name: '768x1024', width: null },
  { name: '5120x2880', width: null },
]
  .filter((l) => process.env.RESPONSIVE_REDUCED !== '1' || l.name === '1280x800@2x')
  .map((l) => ({ v: VIEWPORTS.find((x) => x.name === l.name) as Viewport, width: l.width }))

/** How many square pixels of the open card and the legend (its button or its panel) lie on each other. */
async function cardOnLegend(): Promise<number> {
  return page.evaluate(() => {
    const card = document.querySelector('[data-testid="world-card"]')
    const legend = document.querySelector('[data-testid="world-legend"]')
    if (!card || !legend) return 0
    const a = card.getBoundingClientRect()
    const b = legend.getBoundingClientRect()
    return Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
  })
}

/**
 * The map labels on show drawn fainter than the readable floor (LABEL_MIN_OPACITY in viewMath, 0.6), by text and
 * opacity. A label is either readable or not drawn: at 1280x800 on macOS a line label and a building name once sat
 * behind the scene at about 15% contrast. A label at opacity 0 (a floor name put away) is not on show.
 */
async function faintLabels(): Promise<string[]> {
  return page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('.lw-labels > *'))
    .map((el) => ({ el, cs: getComputedStyle(el) }))
    .filter(({ cs }) => cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0 && Number(cs.opacity) < 0.6 - 1e-6)
    .map(({ el, cs }) => `${el.textContent ?? ''} (${cs.opacity})`))
}

/**
 * The share of the map's pixels brighter than its background (its most common tone), labels and panels hidden: the
 * stars and the city. At 5120x2880 with the pane 480 wide the overview stood past the camera's far plane once, and
 * the whole map was black.
 */
async function litShare(): Promise<number> {
  const style = await page.addStyleTag({
    content: '.lw-labels, [data-testid="world-stage"] > :not([data-testid="world-canvas-host"]) { visibility: hidden !important }',
  })
  try {
    await page.waitForTimeout(300)
    // A clip of the page, not an element shot: at 5K a frame takes seconds, and an element shot waits for two frames
    // in a row with the canvas still, which once ran out its time after half an hour of sizes. CSS scale keeps the
    // PNG at the layout's own size.
    const box = await page.locator('[data-testid="world-canvas-host"] canvas').first().boundingBox()
    if (!box) return 0
    const png = PNG.sync.read(await page.screenshot({ clip: box, scale: 'css', timeout: 120_000 }))
    await reEmulate()
    const n = png.width * png.height
    const ys = new Uint8Array(n)
    const hist = new Array<number>(256).fill(0)
    for (let p = 0; p < n; p++) {
      const i = p * 4
      ys[p] = Math.round(0.2126 * png.data[i] + 0.7152 * png.data[i + 1] + 0.0722 * png.data[i + 2])
      hist[ys[p]]++
    }
    const bg = hist.indexOf(Math.max(...hist))
    lastLitBackground = bg
    let lit = 0
    for (const y of ys) if (y > bg + 24) lit++
    return lit / n
  } finally {
    await style.evaluate((el) => (el as Element).remove())
  }
}
/** The background tone litShare last measured (0 black, 255 white), for mapCanvasState. */
let lastLitBackground = -1

/**
 * What the map's canvas held, for the message of an unlit map: the shot's background tone, the canvas's size on the
 * page and its drawing buffer's, whether its WebGL context is lost, and the GPU's MAX_RENDERBUFFER_SIZE and
 * MAX_VIEWPORT_DIMS. Asking the canvas for webgl2 hands back the viewer's own context; it makes none.
 */
async function mapCanvasState(): Promise<string> {
  const state = await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="world-canvas-host"] canvas')
    if (!c) return 'no canvas'
    const gl = c.getContext('webgl2') as WebGL2RenderingContext | null
    if (!gl) return `canvas ${c.clientWidth}x${c.clientHeight}, buffer ${c.width}x${c.height}, no webgl2 context`
    const lost = gl.isContextLost()
    const rb = lost ? '?' : String(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE))
    const vp = lost ? '?' : Array.from(gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array).join('x')
    return `canvas ${c.clientWidth}x${c.clientHeight}, buffer ${gl.drawingBufferWidth}x${gl.drawingBufferHeight} of ${c.width}x${c.height}, context lost ${lost}, max renderbuffer ${rb}, max viewport ${vp}`
  })
  return `background ${lastLitBackground}, ${state}`
}

/**
 * Whether the open card shows a typical answer without a scroll: its first heading and the first two items after it
 * (a claim, a sentence or a list entry; true where it has fewer), the second ending above the fade while more lies
 * below (CARD_FADE_PX). At 1366x768 with an answer open the card was held at its 168 px minimum and its first items
 * scrolled.
 */
async function cardShowsTwoItems(): Promise<boolean> {
  return page.evaluate((fade) => {
    const body = document.querySelector('[data-testid="world-card-body"]')
    const h = body?.querySelector('h4')
    if (!body || !h) return true
    const items: Element[] = []
    for (let el = h.nextElementSibling; el && items.length < 2; el = el.nextElementSibling) {
      if (el.tagName === 'H4') continue
      if (el.tagName === 'UL' || el.tagName === 'OL') items.push(...Array.from(el.children).slice(0, 2 - items.length))
      else items.push(el)
    }
    if (items.length === 0) return true
    const end = body.getBoundingClientRect().bottom - (body.hasAttribute('data-more') ? fade : 0)
    return items[items.length - 1].getBoundingClientRect().bottom <= end + 0.5 && body.scrollTop === 0
  }, CARD_FADE_PX)
}

/**
 * Whether the open card shows the start of its first line without a scroll: the first character of the first text
 * under its first heading (the heading itself where nothing follows) ends above the card body's bottom edge. True
 * when the card has no heading. Measured on the character, not the element, since a long claim wraps: a card too
 * short for its first claim once showed the heading and nothing under it.
 */
async function cardShowsFirstLine(): Promise<boolean> {
  return page.evaluate(() => {
    const body = document.querySelector('[data-testid="world-card-body"]')
    const h = body?.querySelector('h4')
    if (!body || !h) return true
    const under = h.nextElementSibling ?? h
    const walk = document.createTreeWalker(under, NodeFilter.SHOW_TEXT, { acceptNode: (n) => ((n.textContent ?? '').trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) })
    const text = walk.nextNode() ?? h.firstChild
    if (!text) return true
    const range = document.createRange()
    range.setStart(text, 0)
    range.setEnd(text, Math.min(1, (text.textContent ?? '').length))
    return range.getBoundingClientRect().bottom <= body.getBoundingClientRect().bottom + 0.5
  })
}

/**
 * The problems of the open card's bottom edge, empty when there are none: a line of text cut by the edge must lie in
 * the fade (WorldCard's CARD_FADE_PX), and the fade must be drawn while anything lies below. A card held at its cap
 * once cut a list item in half at its bottom edge, with nothing to say more lay below.
 */
async function cardEdgeProblems(): Promise<string[]> {
  return page.evaluate((fade) => {
    const body = document.querySelector<HTMLElement>('[data-testid="world-card-body"]')
    if (!body) return []
    const edge = body.getBoundingClientRect().bottom
    const out: string[] = []
    let below = false
    const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, { acceptNode: (n) => ((n.textContent ?? '').trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) })
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const range = document.createRange()
      range.selectNodeContents(n)
      for (const r of Array.from(range.getClientRects())) {
        if (r.height < 1) continue
        if (r.bottom > edge + 0.5) below = true
        // A line the edge cuts starts above it and ends below it; it must start inside the fade.
        if (r.top < edge - 0.5 && r.bottom > edge + 0.5 && r.top < edge - fade - 0.5) {
          out.push(`"${(n.textContent ?? '').trim().slice(0, 30)}" is cut at the edge ${Math.round(edge - r.top)} px into it, above the ${fade} px fade`)
        }
      }
    }
    const cs = getComputedStyle(body) as CSSStyleDeclaration & { webkitMaskImage?: string }
    const mask = cs.maskImage || cs.webkitMaskImage || 'none'
    if (below && (!body.hasAttribute('data-more') || mask === 'none')) out.push('text lies below the edge with no fade drawn')
    return out
  }, CARD_FADE_PX)
}

/** WorldCard's CARD_FADE_PX: how deep the card's bottom edge fades while more lies below. */
const CARD_FADE_PX = 24

/**
 * The problems of the open answer, empty when it reads without a scroll: its scroller at the top, and its first line
 * (the heading) and its first two evidence chips (E1 and E2) wholly inside the scroller's box. A chip that is not
 * there (the answer still appearing, or the prompt carried no evidence) is named.
 */
async function answerProblems(): Promise<string[]> {
  return page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>('[data-testid="world-answer-scroll"]')
    const text = document.querySelector('[data-testid="world-answer-text"]')
    if (!scroller || !text) return ['no answer on show']
    const out: string[] = []
    if (scroller.scrollTop !== 0) out.push(`the answer is scrolled ${scroller.scrollTop} px`)
    const box = scroller.getBoundingClientRect()
    const inside = (r: DOMRect): boolean => r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5 && r.left >= box.left - 0.5 && r.right <= box.right + 0.5
    // The heading: the first paragraph up to its first line break.
    const first = text.firstElementChild
    if (!first) out.push('the answer has no text')
    else {
      const range = document.createRange()
      range.setStart(first, 0)
      const br = first.querySelector('br')
      if (br) range.setEndBefore(br)
      else range.setEnd(first, first.childNodes.length)
      const lines = Array.from(range.getClientRects()).filter((r) => r.width >= 1 && r.height >= 1)
      if (lines.length === 0 || !lines.every(inside)) out.push('the heading is not wholly on show')
    }
    for (const label of ['E1', 'E2']) {
      const chip = scroller.querySelector(`button[data-evidence="${label}"]`)
      if (!chip) out.push(`no ${label} chip`)
      else if (!inside(chip.getBoundingClientRect())) out.push(`the ${label} chip is not wholly on show`)
    }
    return out
  })
}

/** WorldLegend's LEGEND_ASIDE_PX: from this canvas width (in the legend's own pixels) the opened legend's strip is kept clear. */
const LEGEND_ASIDE_PX = 600

/** How long after the divider's mouse-up the page's work is still the drag's (a debounce, a timer, an idle callback it left). */
const DRAG_AFTER_MS = 1500

/**
 * What of the city lies under the opened legend's panel: the building names on show whose boxes meet it, and the
 * buildings a click would pick at a grid of points over it (every 8 px), whatever is drawn over them. Round 3 saw the
 * opened legend lie over the city in a 640 px pane at 1366x768. The panel's box is scaled by the zoom it is under, as
 * click() does, where Chromium measures a zoomed box in its own pixels.
 */
async function underLegend(): Promise<{ names: string[]; buildings: string[] }> {
  return page.evaluate(() => {
    type Pick = { kind: string; id: string } | null
    const legend = document.querySelector('[data-testid="world-legend"]')
    const probe = (window as unknown as { __termpolis_world?: { pickAt(x: number, y: number): Pick } }).__termpolis_world
    if (!legend || !probe) return { names: [], buildings: [] }
    let z = 1
    if (typeof (legend as unknown as { currentCSSZoom?: unknown }).currentCSSZoom !== 'number') {
      for (let e: Element | null = legend; e; e = e.parentElement) {
        const own = parseFloat(getComputedStyle(e).zoom)
        if (own > 0) z *= own
      }
    }
    const b = legend.getBoundingClientRect()
    const L = { left: b.left * z, top: b.top * z, right: b.right * z, bottom: b.bottom * z }
    const meets = (r: DOMRect): boolean => Math.min(r.right, L.right) - Math.max(r.left, L.left) > 0.5 && Math.min(r.bottom, L.bottom) - Math.max(r.top, L.top) > 0.5
    const names = Array.from(document.querySelectorAll<HTMLElement>('.lw-labels > *'))
      .filter((el) => {
        const cs = getComputedStyle(el)
        return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0 && meets(el.getBoundingClientRect())
      })
      .map((el) => el.textContent ?? '')
    const ids = new Set<string>()
    for (let y = L.top + 4; y < L.bottom; y += 8) {
      for (let x = L.left + 4; x < L.right; x += 8) {
        const hit = probe.pickAt(x, y)
        if (hit && hit.kind === 'node') ids.add(hit.id)
      }
    }
    return { names, buildings: Array.from(ids) }
  })
}

/**
 * Waits for the camera's glide to end (the probe's flight) after a change that refits the city, then for the pane to
 * be still. Two frames go first, so a glide the change has yet to start is not read as over.
 */
async function glideDone(state: string): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => {
    const done = setTimeout(resolve, 1000)
    requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(done); resolve() }))
  }))
  await expect.poll(
    () => page.evaluate(() => (window as unknown as { __termpolis_world?: { drawn(): { visual: { flight: { active: boolean } } } } }).__termpolis_world?.drawn().visual.flight.active ?? false),
    { message: `${state}: the camera's glide ends`, timeout: 15_000 * slowness },
  ).toBe(false)
  await still(state)
}

/**
 * With the legend opened and the canvas wide enough for its strip to be kept clear (legendReserveFrom), no building
 * and no building name lies under its panel. `scale` is the pane's uiScale.
 */
async function expectLegendClear(state: string, scale: number): Promise<void> {
  const toggle = page.locator('[data-testid="world-legend-toggle"]')
  if ((await toggle.count()) === 0 || (await toggle.getAttribute('aria-expanded')) !== 'true') return
  const wide = await page.evaluate((min) => {
    const host = document.querySelector('[data-testid="world-canvas-host"]')
    return host !== null && host.getBoundingClientRect().width >= min
  }, LEGEND_ASIDE_PX * scale)
  if (!wide) return
  const under = await underLegend()
  expect.soft(under.buildings, `${state}: no building lies under the opened legend`).toEqual([])
  expect.soft(under.names, `${state}: no building name lies under the opened legend`).toEqual([])
}

/**
 * Gives the stored world's buildings evidence for an answer to cite: labelling is off here, so they have none, and
 * an ask's prompt would carry no E labels. Each building with files and no how-claim gets one, citing its first two
 * files (repository-relative, as the store requires). The ask reads the stored world afresh, so its prompt carries E1
 * and E2 for mock-claude's paragraph; the pane's own copy, and so its cards, stay as drawn. A compile that saves in
 * between drops them again, which answerProblems names as a missing chip. Written whole and moved into place, so the
 * world host never reads half a file. Returns how many buildings were given one.
 */
function seedEvidence(): number {
  const dir = path.join(userDataDir, 'world')
  let seeded = 0
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!name.endsWith('.json') || name.endsWith('.stages.json')) continue
    const file = path.join(dir, name)
    let doc: { buildings?: Array<{ how?: unknown[]; members?: unknown[] }> }
    try {
      doc = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch {
      continue
    }
    if (!Array.isArray(doc.buildings)) continue
    let changed = false
    for (const b of doc.buildings) {
      const files = (Array.isArray(b.members) ? b.members : []).filter((m): m is string => typeof m === 'string' && m !== '' && !path.isAbsolute(m) && !/^[A-Za-z]:/.test(m) && !/(^|[\\/])\.\.([\\/]|$)/.test(m))
      if (!Array.isArray(b.how) || b.how.length > 0 || files.length === 0) continue
      b.how = [{ text: 'It is one part of the whole.', state: 'observed', evidence: files.slice(0, 2).map((ref) => ({ kind: 'file', ref })) }]
      changed = true
      seeded++
    }
    if (!changed) continue
    fs.writeFileSync(`${file}.seed`, JSON.stringify(doc))
    fs.renameSync(`${file}.seed`, file)
  }
  return seeded
}

/** The app log's Lumopolis ask lines from line `from` on (main writes it under the user data folder), and how many lines it has. */
function askLog(from = 0): { lines: string[]; total: number } {
  try {
    const all = fs.readFileSync(path.join(userDataDir, 'app.log'), 'utf8').split(/\r?\n/)
    return { lines: all.slice(from).filter((l) => l.includes('[world] ask:')), total: all.length }
  } catch {
    return { lines: [], total: 0 }
  }
}

/** Opens the toolbar's More menu when the pane folds it (true), so a folded control can be reached. */
async function openMore(): Promise<boolean> {
  const more = page.locator('[data-testid="world-more"]')
  if (!(await more.isVisible())) return false
  if ((await more.getAttribute('aria-expanded')) !== 'true') await click(more)
  await expect(page.locator('[data-testid="world-more-menu"]')).toBeVisible()
  return true
}

async function closeMore(): Promise<void> {
  const more = page.locator('[data-testid="world-more"]')
  if ((await more.count()) === 0 || (await more.getAttribute('aria-expanded')) !== 'true') return
  await click(more)
  await expect(page.locator('[data-testid="world-more-menu"]')).toHaveCount(0)
}

/** Presses a toolbar control that a narrow pane folds into More, leaving the menu shut. */
async function pressFolded(testid: string): Promise<void> {
  await openMore()
  await click(page.locator(`[data-testid="${testid}"]`))
  await closeMore()
}

const home = (): Locator => page.locator('[data-testid="world-home"]')

async function closePane(): Promise<void> {
  await click(page.locator('[data-testid="world-close"]'))
  await expect(page.locator(PANE)).toHaveCount(0)
}

/** Checks the dialog `testid` at every size and width of the run, opened once by `open` and closed by its Cancel. */
async function checkDialog(testid: string, label: string, open: () => Promise<void>): Promise<void> {
  const dialog = page.locator(`[data-testid="${testid}"]`)
  await open()
  await expect(dialog).toBeVisible({ timeout: 30_000 })
  for (const { v, width } of LAYOUTS) {
    const at = await layoutAt(v, width)
    if (!at) continue
    await check(`${label} dialog at ${at.tag}`, { root: `[data-testid="${testid}"]`, panels: [] })
    await shoot(`app-dialog-${label}-${at.name}`)
  }
  // Esc closes the dialog and only it (the dialog on top: the token dialog leaves the clone dialog under it); the
  // pane stays open.
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.locator(PANE)).toBeVisible()
}

test.describe.serial('Lumopolis at every screen size', () => {
  test('the home and its dialogs fit at every size and width', async () => {
    test.setTimeout(900_000)
    await openPane()
    await expect(home()).toBeVisible({ timeout: 30_000 })
    for (const { v, width } of LAYOUTS) {
      const at = await layoutAt(v, width)
      if (!at) continue
      expectMedian(await check(`home at ${at.tag}`), `home at ${at.tag}`, v, at.w)
      await shoot(`app-home-${at.name}`)
    }
    await checkDialog('world-design-start', 'design', () => click(home().getByRole('button', { name: /^Design something new/ })))
    await checkDialog('world-clone', 'clone', () => click(home().getByRole('button', { name: /^Open a git repository/ })))
    if (server) {
      // Use a token: a clone of the local server meets its sign-in and offers it. The dialog is checked and cancelled.
      await setViewport(RUN[0])
      await split(null)
      await click(home().getByRole('button', { name: /^Open a git repository/ }))
      const clone = page.locator('[data-testid="world-clone"]')
      await clone.getByPlaceholder('https://github.com/owner/repo.git').fill(server.url)
      await click(clone.getByRole('button', { name: 'Clone', exact: true }))
      await expect(page.locator('[data-testid="world-clone-use-token"]')).toBeVisible({ timeout: 60_000 })
      await checkDialog('world-repo-access', 'token', () => click(page.locator('[data-testid="world-clone-use-token"]')))
      await click(clone.getByRole('button', { name: 'Cancel', exact: true }))
      await expect(clone).toHaveCount(0)
    } else {
      test.info().annotations.push({ type: 'skipped dialog', description: `Use a token: the local https git server cannot run here: ${missing}` })
    }
    await closePane()
  })

  test('a loaded world, its card, More menu, 2D map, answer and dialogs fit at every size and width', async () => {
    // The full matrix walks 11 sizes at three widths, the 5K ones at several seconds a frame.
    test.setTimeout(FULL ? 10_800_000 : 3_000_000)
    await setViewport(RUN[RUN.length - 1])
    await createTerminal('Repo', path.resolve('.'))
    await openPane()
    await settled(180_000)
    // The loaded world is the complete one: the first map from the listing is replaced in place, its notice with it.
    if (await provisional(path.resolve('.'))) {
      await expect.poll(() => provisional(path.resolve('.')), { timeout: 240_000 }).toBe(false)
      await settled(180_000)
    }
    let clickedZoomed = false
    for (const { v, width } of LAYOUTS) {
      const at = await layoutAt(v, width)
      if (!at) continue
      await settled()
      const { tag, name } = at
      if (width === null && (v.name === '768x1024' || (await paneState()).overlays)) {
        expect((await paneState()).terminals, `the terminals stay mounted under the pane at ${tag}`).toBeGreaterThan(0)
      }
      expectMedian(await check(`world at ${tag}`), `world at ${tag}`, v, at.w)
      // The toolbar keeps to two rows, its close button beside the first (at 1280x800 on Linux it once took four
      // rows, the close button alone on the last).
      const bar = await toolbarLayout()
      expect.soft(bar.rows, `the toolbar keeps to two rows at ${tag}`).toBeLessThanOrEqual(2)
      expect.soft(bar.closeBeside, `the close button sits beside the toolbar's first row at ${tag}`).toBe(true)
      expect.soft(await faintLabels(), `no map label is drawn too faint to read at ${tag}`).toEqual([])
      const lit = await litShare()
      // An unlit map says what the canvas held (mapCanvasState), so a blank map in CI tells a lost WebGL context or an
      // oversized drawing buffer apart from a slow capture.
      const why = lit > 0.0005 ? '' : ` (${await mapCanvasState()})`
      expect.soft(lit, `the stars and the city are drawn on the map at ${tag}${why}`).toBeGreaterThan(0.0005)
      const scale = uiScale(v.width, v.height, at.w)
      await expectLegendClear(`world at ${tag}`, scale)
      await shoot(`app-world-${name}`)

      const toggle = page.locator('[data-testid="world-legend-toggle"]')
      if (await toggle.isVisible()) {
        const before = await toggle.getAttribute('aria-expanded')
        // One real mouse click on a zoomed button (the pane draws at 1.5 at 4K), where it must land.
        const zoomed = uiScale(v.width, v.height, at.w) > 1
        await click(toggle, zoomed && !clickedZoomed)
        if (zoomed) clickedZoomed = true
        await expect(toggle).not.toHaveAttribute('aria-expanded', before ?? '')
        // Opened or closed, the legend refits the city to what it leaves free: the glide ends before anything is measured.
        await glideDone(`legend toggled at ${tag}`)
        await check(`legend toggled at ${tag}`)
        await expectLegendClear(`legend toggled at ${tag}`, scale)
        await shoot(`app-legend-${name}`)
        await click(toggle)
        await expect(toggle).toHaveAttribute('aria-expanded', before ?? '')
      }

      expect.soft(await openCardInCity(tag), `a building's card opened at ${tag}`).toBe(true)
      // The card never lies on the legend (at 1280x800 on Linux it once covered most of the Legend button).
      expect.soft(await cardOnLegend(), `the card leaves the legend clear at ${tag}`).toBe(0)
      expect.soft(await cardShowsFirstLine(), `the card shows its first heading and the line under it at ${tag}`).toBe(true)
      expect.soft(await cardShowsTwoItems(), `the card shows its first heading and two items under it at ${tag}`).toBe(true)
      expect.soft(await cardEdgeProblems(), `the card cuts no line at its bottom edge outside its fade at ${tag}`).toEqual([])
      // With a part selected the rest is dimmed: names too faint to read are put away, not drawn as a smudge.
      expect.soft(await faintLabels(), `no map label is drawn too faint to read with the card open at ${tag}`).toEqual([])
      await check(`card at ${tag}`)
      await shoot(`app-card-${name}`)
      await closeCard()

      if (await openMore()) {
        await check(`More menu at ${tag}`)
        await shoot(`app-more-${name}`)
        await closeMore()
      }

      const host = page.locator('[data-testid="world-canvas-host"]')
      await pressFolded('world-map2d')
      await expect(host).toHaveCSS('visibility', 'hidden')
      await check(`2D map at ${tag}`)
      await shoot(`app-map2d-${name}`)
      await pressFolded('world-map2d')
      await expect(host).toHaveCSS('visibility', 'visible')

      if (width === null) {
        const askBox = page.getByPlaceholder('Ask about this project…')
        // Evidence for the answer to cite, given again before each ask in case a compile saved the world meanwhile.
        const seeded = seedEvidence()
        const logFrom = askLog().total
        const askT0 = Date.now()
        await askBox.fill('How does the memory search work?')
        await askBox.press('Enter')
        // The answer comes from a mock agent started through PowerShell, which can take a while to start on a busy
        // machine, so the wait is the app's own limits: 15 s to load the world, 10 s for each of the matches, the run
        // environment and the memory primer (which took over 100 s here before it had a limit), and 90 s for the agent.
        // The ask runner's own worst case (map load, three steps, the agent), plus slack for handing back and drawing the answer.
        const ASK_MS = 15_000 + 3 * 10_000 + 90_000 + 30_000
        const answer = page.locator('[data-testid="world-answer"]')
        const alert = page.getByRole('alert').filter({ has: page.getByRole('button', { name: 'Retry' }) })
        // Retry is pressed only for the map that could not be read (askRunner's MAP_FAILED), as a person would; any
        // other failure fails here. Each retry is recorded with the app log's reason, and a size that needs more than
        // one is a soft failure: round 3 saw the 15 s read run out twice in a row at 3440x1440.
        let retries = 0
        for (;;) {
          await expect(answer.or(alert).first()).toBeVisible({ timeout: ASK_MS })
          if (await answer.isVisible()) break
          const said = (await alert.first().textContent()) ?? ''
          expect(said, `the ask at ${tag} failed`).toContain(MAP_FAILED)
          retries++
          test.info().annotations.push({ type: 'ask retried', description: `${tag}, retry ${retries}: ${askLog(logFrom).lines.join(' | ') || 'nothing in the app log'}` })
          if (retries > 3) break
          await click(alert.first().getByRole('button', { name: 'Retry' }))
        }
        expect.soft(retries, `the map was read for the ask at ${tag} with at most one retry`).toBeLessThanOrEqual(1)
        await expect(answer).toBeVisible({ timeout: ASK_MS })
        const asked = askLog(logFrom).lines
        test.info().annotations.push({ type: 'ask time', description: `${Math.round((Date.now() - askT0) / 1000)} s at ${tag}${asked.length > 0 ? `; ${asked.join(' | ')}` : ''}` })
        // The answer reads without a scroll: its heading and the two pieces of evidence it cites.
        await softly.poll(answerProblems, { message: `the answer's heading and its E1 and E2 read without a scroll at ${tag} (${seeded} buildings given evidence)`, timeout: 10_000 }).toEqual([])
        await check(`answer at ${tag}`)
        // The answer's card reads without a scroll even with the answer's taller ask bar under it.
        await softly.poll(cardShowsTwoItems, { message: `the answer's card shows its first heading and two items under it at ${tag}`, timeout: 10_000 }).toBe(true)
        expect.soft(await cardEdgeProblems(), `the answer's card cuts no line at its bottom edge outside its fade at ${tag}`).toEqual([])
        // The heights the two share the pane by, for the report.
        const heights = await page.evaluate(() => {
          const h = (sel: string): number => Math.round(document.querySelector(sel)?.getBoundingClientRect().height ?? 0)
          return `card ${h('[data-testid="world-card"]')} px, answer ${h('[data-testid="world-answer"]')} px (text ${h('[data-testid="world-answer-scroll"]')} px)`
        })
        test.info().annotations.push({ type: 'answer heights', description: `${tag}: ${heights}` })
        await shoot(`app-answer-${name}`)
        await click(page.getByRole('button', { name: 'Close answer' }))
        await expect(page.locator('[data-testid="world-answer"]')).toHaveCount(0)
        // An answer shows its first part in the map, with that part's card open: shut it, so the next size starts
        // from the bare world.
        await closeCard()
      }

      for (const [item, testid, label] of [['world-export-world', 'world-export-dialog', 'export'], ['world-export-document', 'world-document-dialog', 'document']] as const) {
        await click(page.locator('[data-testid="world-export"]'))
        await click(page.locator(`[data-testid="${item}"]`))
        // The Document dialog opens after a picture of the map is taken on the next frame: in the test's
        // software-rendered 4K window a frame and the picture take seconds, not the milliseconds a GPU takes.
        await expect(page.locator(`[data-testid="${testid}"]`)).toBeVisible({ timeout: 30_000 })
        await check(`${label} dialog at ${tag}`, { root: `[data-testid="${testid}"]`, panels: [] })
        await shoot(`app-dialog-${label}-${name}`)
        await page.keyboard.press('Escape')
        if (await page.locator(`[data-testid="${testid}"]`).isVisible()) await click(page.locator(`[data-testid="${testid}"]`).getByRole('button', { name: /^(Cancel|Close)$/ }).first())
        await expect(page.locator(`[data-testid="${testid}"]`)).toHaveCount(0)
      }
    }
    expect(clickedZoomed, 'a zoomed button was clicked with the mouse').toBe(RUN.some((v) => uiScale(v.width, v.height) > 1))
  })

  test('the canvas is painted, never blank or white, at 3840x2160 and 5120x2880', async () => {
    // Look spec §5.3: a 4K or 5K drawing buffer the GPU cannot hold must not leave a blank or white canvas. Each tier
    // draws inside its pixel budget, and the theme's background sits behind the canvas. The reduced run (software-drawn
    // macOS) checks 3840x2160 only, as it does for its other checks.
    test.setTimeout(1_800_000)
    const names = process.env.RESPONSIVE_REDUCED === '1' ? ['3840x2160'] : ['3840x2160', '5120x2880']
    const sizes = VIEWPORTS.filter((v) => names.includes(v.name))
    expect(sizes).toHaveLength(names.length)
    if (!(await page.locator(PANE).isVisible())) {
      // Run on its own (the world test before it opens the world, and leaves it open).
      await setViewport(sizes[0])
      await createTerminal('Repo', path.resolve('.'))
      await openPane()
    }
    await settled(180_000)
    for (const v of sizes) {
      await setViewport(v)
      await settled()
      const host = page.locator('[data-testid="world-canvas-host"]')
      await expect(host, `the 3D map is still up at ${v.name} (the watchdog did not drop it to 2D)`).toBeVisible()
      const bg = await host.evaluate((el) => getComputedStyle(el).getPropertyValue('--world-bg').trim())
      expect(bg, `the canvas host carries the theme background at ${v.name}`).toMatch(/^#[0-9a-f]{6}$/i)
      const style = await page.addStyleTag({
        content: '.lw-labels, [data-testid="world-stage"] > :not([data-testid="world-canvas-host"]) { visibility: hidden !important }',
      })
      let buf: Buffer
      try {
        await page.waitForTimeout(300)
        // A clip of the page at CSS scale, as litShare takes it: an element shot of a 5K software frame can run out its time.
        const box = await host.locator('canvas').first().boundingBox()
        expect(box, `the map has a canvas at ${v.name}`).not.toBeNull()
        buf = await page.screenshot({ clip: box!, scale: 'css', timeout: 120_000, path: path.join(SHOTS, `app-painted-${v.name}.png`) })
        await reEmulate()
      } finally {
        await style.evaluate((el) => (el as Element).remove())
      }
      const m = pngMetrics(buf)
      const why = m.lit > MIN_LIT_FRACTION ? '' : ` (${await mapCanvasState()})`
      softly(m.lit, `the city is drawn at ${v.name}: ${(m.lit * 100).toFixed(2)}% lit${why}`).toBeGreaterThan(MIN_LIT_FRACTION)
      softly(m.white, `the canvas is not whited out at ${v.name}: ${(m.white * 100).toFixed(3)}% white`).toBeLessThan(MAX_WHITE_FRACTION)
      // The corners are the theme background as the frame draws it (tone mapped, drawnBackground), not blank or white.
      const corners = cornerPatches(buf)
      const theme = drawnBackground(bg)
      console.log(`[world-responsive] painted ${v.name}: lit ${(m.lit * 100).toFixed(2)}%, white ${(m.white * 100).toFixed(3)}%, theme ${bg} drawn rgb ${theme.join(',')}, corners ${corners.map((c) => c.join(',')).join(' / ')}`)
      for (const [i, c] of corners.entries()) {
        softly(levelsApart(c, theme), `corner ${i} at ${v.name} is the theme background ${bg} (drawn rgb ${theme.join(',')}), not blank or white (it is rgb ${c.join(',')})`).toBeLessThanOrEqual(CORNER_MAX_LEVELS)
      }
    }
  })

  test('an answer made while memory is locked, or with no saved notes matching, says so, and fits with that note at 768x1024 and the largest size the run checks (WPA fix M8, WPA2 M8)', async () => {
    test.setTimeout(1_800_000)
    // A reduced run (the macOS CI job, which renders in software) checks its own largest size, 1440x900@2x, instead of 5K:
    // a software-drawn 5120x2880 world starves the runner's few cores, as the reduced run's own header says. Every other run checks 5K.
    const big = process.env.RESPONSIVE_REDUCED === '1' ? REDUCED_SPLIT_AT : '5120x2880'
    const sizes = VIEWPORTS.filter((v) => v.name === '768x1024' || v.name === big)
    expect(sizes).toHaveLength(2)
    if (!(await page.locator(PANE).isVisible())) {
      // Run on its own (the world test before it opens the world, and leaves it open).
      await setViewport(sizes[0])
      await createTerminal('Repo', path.resolve('.'))
      await openPane()
    }
    await settled(180_000)
    if (await provisional(path.resolve('.'))) {
      await expect.poll(() => provisional(path.resolve('.')), { timeout: 240_000 }).toBe(false)
      await settled(180_000)
    }
    // The memory process's switch (e2e/mocks/memory-host-lockable.mjs): `locked` says the store is locked; `empty` (WPA2 M8)
    // answers every search and listing with no notes, a healthy store with nothing saved for the question.
    const NOTES = [
      { word: 'locked', text: 'Answered without project memory (memory is locked).', name: 'locked' },
      { word: 'empty', text: 'No saved notes matched this question, so this answer comes from the code alone.', name: 'empty' },
    ]
    for (const n of NOTES) {
      try {
        fs.writeFileSync(memoryLockFile, n.word)
        // The store only locks by reloading, which tells main the memory changed and drops the Ask's cached primers. The switch
        // above reloads nothing, so a delete (of nothing) stands in for that: every delete crosses the same change boundary.
        await page.evaluate(() => (window as unknown as { termpolis: { memoryDelete: (id: string) => Promise<unknown> } }).termpolis.memoryDelete('wpa-m8-no-such-note'))
        for (const v of sizes) {
          const at = await layoutAt(v, null)
          expect(at, `the pane opens at its default width at ${v.name}`).not.toBeNull()
          if (!at) continue
          await settled()
          const askBox = page.getByPlaceholder('Ask about this project…')
          seedEvidence()
          await askBox.fill('How does the memory search work?')
          await askBox.press('Enter')
          // The ask runner's own worst case (map load, three steps, the agent), plus slack for handing back and drawing the answer.
          const ASK_MS = 15_000 + 3 * 10_000 + 90_000 + 30_000
          const answer = page.locator('[data-testid="world-answer"]')
          const alert = page.getByRole('alert').filter({ has: page.getByRole('button', { name: 'Retry' }) })
          for (let retries = 0; ; retries++) {
            await expect(answer.or(alert).first()).toBeVisible({ timeout: ASK_MS })
            if (await answer.isVisible()) break
            expect((await alert.first().textContent()) ?? '', `the ask at ${at.tag} failed`).toContain(MAP_FAILED)
            expect(retries, `the map was read for the ask at ${at.tag}`).toBeLessThan(3)
            await click(alert.first().getByRole('button', { name: 'Retry' }))
          }
          // The answer says it was made without the project memory, and why (askPrimer: the store is locked, or no notes matched).
          const note = page.locator('[data-testid="world-answer-memory"]')
          await expect(note).toHaveText(n.text, { timeout: 10_000 })
          // The note lies inside the answer panel, whole: not cut off at its edge, and nothing scrolls across.
          const box = await note.evaluate((el) => {
            const panel = el.closest('[data-testid="world-answer"]') as HTMLElement
            const r = el.getBoundingClientRect()
            const p = panel.getBoundingClientRect()
            return { inside: r.left >= p.left - 1 && r.right <= p.right + 1 && r.width > 0 && r.height > 0, wide: el.scrollWidth <= el.clientWidth + 1, across: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 }
          })
          expect.soft(box, `the ${n.name} note fits in the answer at ${at.tag}`).toEqual({ inside: true, wide: true, across: true })
          await check(`answer with the ${n.name} note at ${at.tag}`)
          await shoot(`app-answer-${n.name}-${at.name}`)
          await click(page.getByRole('button', { name: 'Close answer' }))
          await expect(answer).toHaveCount(0)
          await closeCard()
        }
      } finally {
        fs.writeFileSync(memoryLockFile, '')
      }
    }
  })

  test("a folder past the map's cap: its files note keeps clear of the legend, open or shut, and of a card", async () => {
    // Fix round 1, I4: the notice slot is laid out in the free area (noticeBox). A folder of more files than a map
    // walks keeps its "Showing the first …" note up on the complete world, so it can be measured at leisure.
    test.setTimeout(1_800_000)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-responsive-capped-'))
    try {
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'capped', version: '1.0.0' }))
      for (let f = 0; f < 81; f++) {
        const folder = path.join(dir, 'src', `f${String(f).padStart(2, '0')}`)
        fs.mkdirSync(folder, { recursive: true })
        await Promise.all(Array.from({ length: 250 }, (_, i) => fs.promises.writeFile(path.join(folder, `m${i}.ts`), `export const v${i} = ${i}\n`)))
      }
      const mapped = await page.evaluate(
        (r) => (window as unknown as { termpolis: { worldMapProject: (c: string) => Promise<{ success: boolean; error?: string }> } }).termpolis.worldMapProject(r),
        dir,
      )
      expect(mapped.error ?? '').toBe('')
      await page.evaluate((folder) => window.dispatchEvent(new CustomEvent('termpolis:openWorld', { detail: { folder } })), dir)
      await expect(page.locator(PANE)).toBeVisible({ timeout: 60_000 })
      const NOTE = '[data-testid="world-notice"]'
      // The first map from the listing comes first, with its "Still reading" note: the note every big project shows
      // while its files are read keeps clear of the legend, open or shut, and inside the pane (fix round 2, m6).
      const reading = page.locator(NOTE, { hasText: 'Still reading the files' })
      await expect(reading).toBeVisible({ timeout: 300_000 })
      const toggle = page.locator('[data-testid="world-legend-toggle"]')
      for (let pass = 0; pass < 2; pass++) {
        if (!(await reading.isVisible())) break
        const state = `legend ${(await toggle.getAttribute('aria-expanded')) === 'true' ? 'open' : 'shut'} on the first map`
        expect.soft(await overlapOf(NOTE, '[data-testid="world-legend"]'), `the first map's note leaves the legend clear, ${state}`).toBe(0)
        const inside = await page.evaluate(([n, p]) => {
          const a = document.querySelector(n)?.getBoundingClientRect()
          const b = document.querySelector(p)?.getBoundingClientRect()
          return !!a && !!b && a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1
        }, [NOTE, PANE] as const)
        expect.soft(inside, `the first map's note lies inside the pane, ${state}`).toBe(true)
        await shoot(`app-notice-first-map-${pass}`)
        await click(toggle)
      }
      const note = page.locator(NOTE, { hasText: 'Showing the first ' })
      await expect(note).toBeVisible({ timeout: 600_000 })
      await settled(600_000)
      // Every layout the pane fits is measured: only a set pane width the row cannot hold is skipped (fix round 2, m6).
      let measured = 0
      for (const { v, width } of NOTICE_LAYOUTS) {
        const at = await layoutAt(v, width)
        if (!at) continue
        measured++
        await settled()
        const { tag, name } = at
        await expect(note).toBeVisible()
        for (let pass = 0; pass < 2; pass++) {
          const state = `legend ${(await toggle.getAttribute('aria-expanded')) === 'true' ? 'open' : 'shut'} at ${tag}`
          await glideDone(state)
          expect.soft(await overlapOf(NOTE, '[data-testid="world-legend"]'), `the notice leaves the legend clear, ${state}`).toBe(0)
          await check(`notice, ${state}`)
          await shoot(`app-notice-${name}-${pass}`)
          await click(toggle)
        }
        // A card open over the city, with the legend as it opens by default: the notice clears both. A city this big
        // shows its districts as slabs from the overview, so a district is stepped into (a click on its slab) first.
        let opened = await openCardInCity(tag)
        if (!opened) {
          // At 5K a frame drawn in software can outlast the camera's flight to the building, so the card is opened at
          // the laptop size and the window taken back to this size with it still open: it is measured here all the same.
          const laptop = VIEWPORTS.find((x) => x.name === '1280x800@2x') as Viewport
          await layoutAt(laptop, null)
          await settled()
          if (await openCardInCity(`${tag}, opened at the laptop size`)) {
            await layoutAt(v, width)
            await settled()
            opened = await page.locator('[data-testid="world-card"]').isVisible()
          }
        }
        expect.soft(opened, `a building's card opened at ${tag}`).toBe(true)
        await glideDone(`card at ${tag}`)
        await expect(note).toBeVisible()
        expect.soft(await overlapOf(NOTE, '[data-testid="world-card"]'), `the notice leaves the card clear at ${tag}`).toBe(0)
        expect.soft(await overlapOf(NOTE, '[data-testid="world-legend"]'), `the notice leaves the legend clear with a card open at ${tag}`).toBe(0)
        await check(`notice with a card at ${tag}`)
        // Inside a district of thousands of parts, a 5K frame drawn in software takes longer than a capture may: the
        // card's measures above are the check there, and the picture is taken at the smaller sizes.
        if (v.width * v.height <= 3840 * 2160) await shoot(`app-notice-card-${name}`)
        await closeCard()
      }
      expect(measured, 'the notice was measured at every layout with a default pane, at least').toBeGreaterThanOrEqual(NOTICE_LAYOUTS.filter((l) => l.width === null).length)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test('dragging the pane divider with a line card open stays smooth', async () => {
    // Look plan Task 5 (WP2 M-a): a line's close-up is searched once and only re-aimed on each resize, so the drag never
    // waits on a search, while the divider moves 300 px in 40 steps over 2 s, as a hand drags it. The rules and their
    // limits are dragVerdict's and DRAG_LIMITS' (e2e/helpers/dragTrace.ts, unit-tested in tests/scripts/dragTrace.test.ts),
    // with the numbers behind each in look plan A2.1 note (10). Each one is judged on the thread's clock,
    // from a trace of the drag (ownTimes): a resize's or a task's own time is the thread time of the work that holds it plus
    // the waits the trace names inside it (the GPU process, an IPC, a blocking call: on the Windows runner SwiftShader's
    // frame presentation takes the CPU from the page, so a task of 200 ms on the wall is 10 to 50 ms of its own), and each
    // is also held to a ceiling on the wall, for a wait the trace does not name. From the first move to DRAG_AFTER_MS after
    // the mouse-up (a debounce, a timer, an idle callback the drag left is the drag's too): every resize the renderer timed
    // is named (RESIZE_MEASURE, counted against RendererPerf.resizeCount), at least 80% of them are timed on the thread's
    // clock (in the trace, in the work around each; one the trace dropped is timed on the wall), and each
    // takes under 16 ms of its own and 50 ms on the wall; no long task but a buffer fit's runs over 200 ms of its own or
    // 350 ms on the wall; a fit is named (BUFFER_FIT_MEASURE: the buffer fitted once the size holds, BUFFER_SETTLE_MS, then
    // the fence and the wake), each one the trace places in one task it holds (one it drops, names at another length, or
    // holds across two tasks or in none fails the drag, Round 11), and each takes no more than 200 ms of thread time in its
    // measure, 1000 ms on the wall beyond its waits on the GPU (in software its GL calls wait for the GPU process, 50 ms to
    // 5.2 s on the macOS runner) and 2 s on the wall on Windows and ubuntu, 8 s on macOS, and the drag's fits no more than
    // DRAG_LIMITS.fitCpuTotal ms of thread time in all; only a fit's measured time is the fit's, so the rest of the task
    // that holds it is held to a resize's limits, under 16 ms of its own and 50 ms on the wall (note (k), Round 11); and
    // the page handles the drag's pointer moves, and its release, no more than 5 s
    // apart on Windows, 7 s on macOS and 2 s on ubuntu. The trace loses no events, and holds the page's marker once, on
    // one thread (Round 6, approved 2026-11-28). Long animation frames cannot time this (look plan Task 5 deviation, PENDING
    // SIGN-OFF): the app's pages are file:// pages, whose long animation frames name no scripts. The frame drawn right after
    // a fit once waited inside the page for the GPU process to make the new buffer; the fit now puts in a fence that frame
    // waits for. On ubuntu-24.04 a shader program freed with a batch outgrown was built again for its replacement; the
    // renderer now keeps the program's material.
    test.setTimeout(1_500_000)
    const v = VIEWPORTS.find((x) => x.name === '1920x1080') as Viewport
    await setViewport(v)
    slowness = 1
    if (!(await page.locator(PANE).isVisible())) {
      await createTerminal('Repo', path.resolve('.'))
      await openPane()
    }
    // The repository's own world, whose line is picked below: the test before this one leaves its big project's world in
    // the pane (and deletes the project), so the world is asked for by folder, as any opener does.
    const root = await page.evaluate(async (r) => {
      const top = await (window as unknown as { termpolis: { gitFindRoot: (c: string) => Promise<{ success: boolean; data?: string }> } }).termpolis.gitFindRoot(r)
      return top.success && top.data ? top.data : r
    }, path.resolve('.'))
    await page.evaluate((folder) => window.dispatchEvent(new CustomEvent('termpolis:openWorld', { detail: { folder } })), root)
    await expect(page.locator(PANE)).toBeVisible({ timeout: 60_000 })
    await settled(180_000)
    if (await provisional(root)) {
      await expect.poll(() => provisional(root), { timeout: 240_000 }).toBe(false)
      await settled(180_000)
    }
    const width = await split(null)
    expect(width, 'the pane sits beside the terminals at 1920x1080').not.toBeNull()
    expect((await paneState()).overlays, 'the pane has a divider at 1920x1080').toBe(false)
    // A line between two buildings, its card opened as the agent opens one, with both ends in view in its close-up. The
    // world opens from far away, where its buildings stand under their districts' slabs and none can be pointed at, and a
    // district shown folded into parts draws no building of its own, so a line of the doc may have an end that is never
    // on the map: each line is tried in its own close-up until one shows both ends.
    const lines = await page.evaluate(async (r) => {
      type Doc = { buildings: { id: string }[]; edges: { id: string; from: string; to: string }[] }
      const api = (window as unknown as { termpolis: { gitFindRoot: (c: string) => Promise<{ success: boolean; data?: string }>; worldGet: (c: string) => Promise<{ success: boolean; data?: Doc | null }> } }).termpolis
      const top = await api.gitFindRoot(r)
      const res = await api.worldGet(top.success && top.data ? top.data : r)
      if (!res.success || !res.data) return []
      const ids = new Set(res.data.buildings.map((x) => x.id))
      return res.data.edges.filter((x) => x.from !== x.to && ids.has(x.from) && ids.has(x.to)).map((x) => ({ id: x.id, from: x.from, to: x.to }))
    }, path.resolve('.'))
    expect(lines.length, 'the world has a line between two buildings').toBeGreaterThan(0)
    // Both ends of the line on the canvas: in its box, as the probe projects them (null: not drawn, or not to be pointed at).
    const endsInView = (ends: string[]): Promise<string[]> => page.evaluate((ends) => {
      const probe = (window as unknown as { __termpolis_world: { screenPoint(id: string): { x: number; y: number } | null } }).__termpolis_world
      const r = (document.querySelector('[data-testid="world-canvas-host"] canvas') as HTMLCanvasElement).getBoundingClientRect()
      return ends.filter((x) => {
        const p = probe.screenPoint(x)
        return !p || p.x < r.left || p.x > r.right || p.y < r.top || p.y > r.bottom
      })
    }, ends)
    const tried: string[] = []
    let line: { id: string; from: string; to: string } | null = null
    for (const l of lines.slice(0, 12)) {
      await page.evaluate((id) => (window as unknown as { __termpolis_world: { apply(a: { type: 'openCard'; id: string }): Promise<void> } }).__termpolis_world.apply({ type: 'openCard', id }), l.id)
      await expect(page.locator('[data-testid="world-card"]'), `the card of line ${l.id} is open`).toBeVisible({ timeout: 30_000 })
      await glideDone(`the card of line ${l.id} opened`)
      const out = await endsInView([l.from, l.to])
      if (out.length === 0) { line = l; break }
      tried.push(`${l.id} (not in view: ${out.join(', ')})`)
      await closeCard()
    }
    if (!line) throw new Error(`no line of the world showed both ends in its close-up; tried ${lines.length} of ${lines.length > 12 ? '12 first' : 'them'}: ${tried.join('; ')}`)
    const { from, to } = line
    console.log(`[world-responsive] divider drag: line ${line.id}, both ends in view in its close-up, after ${tried.length} other line(s)${tried.length ? `: ${tried.join('; ')}` : ''}`)
    // DIAG (wip/drag-diag-a21): the renderer's program log on for the drag.
    await page.evaluate(() => { const g = window as unknown as { __dragDiag: boolean; __dgProgs: unknown[]; __dgFr: unknown[] }; g.__dgFr = []; g.__dgProgs = []; g.__dragDiag = true })
    await page.evaluate(() => {
      const w = window as unknown as { __longTasks: Array<{ start: number; ms: number }>; __moves: number[]; __longObs?: PerformanceObserver; __worldPerf: { begin(): void } }
      w.__longTasks = []
      w.__moves = []
      window.addEventListener('pointermove', () => { w.__moves.push(performance.now()) }, { capture: true })
      window.addEventListener('pointerup', () => { (window as unknown as { __upAt: number }).__upAt = performance.now() }, { capture: true, once: true })
      w.__longObs = new PerformanceObserver((list) => { for (const t of list.getEntries()) w.__longTasks.push({ start: t.startTime, ms: t.duration }) })
      w.__longObs.observe({ type: 'longtask', buffered: false })
      ;(window as unknown as { __benchAt: number }).__benchAt = performance.now()
      w.__worldPerf.begin()
    })
    // The tasks are timed only where the page can time them: a page without long tasks would see none.
    expect(await page.evaluate(() => PerformanceObserver.supportedEntryTypes.includes('longtask')), 'the page times its long tasks').toBe(true)
    // A trace of the drag, for the page's own time in each resize and each long task (ownTimes).
    const trace = await page.context().newCDPSession(page)
    const traced: TraceEvent[] = []
    trace.on('Tracing.dataCollected', (e) => { traced.push(...(e.value as unknown as TraceEvent[])) })
    // Whether the trace lost events (its buffer full): it may have dropped any task or wait, which the drag fails.
    const traceDone = new Promise<boolean>((resolve) => trace.once('Tracing.tracingComplete', (e) => resolve(!!(e as { dataLossOccurred?: boolean }).dataLossOccurred)))
    await trace.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: DRAG_TRACE } } as never)
    // The page's marker for this drag (look plan A2.1 note (10), Round 6, approved 2026-11-28): a name of its own, its
    // \`:from\` measure named in a task of its own once the trace runs, from an instant to the same instant, before the
    // first move, and its \`:to\` measure from that instant to the drag's end, named last. The thread that names both is
    // the page's (ownTimes), whatever else the trace holds (another renderer's measures, a second page), and only the
    // work between them counts as traced.
    const marker = `world-drag-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    const markFrom = await page.evaluate((m) => {
      const t = performance.now()
      performance.measure(`${m}:from`, { start: t, end: t })
      return t
    }, marker)
    const box = await page.locator('[data-testid="world-pane-divider"]').boundingBox()
    if (!box) throw new Error('the divider has no box')
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    // To the right narrows the pane: 300 px in 40 steps, one every 50 ms.
    for (let k = 1; k <= 40; k++) {
      await page.mouse.move(x + (300 * k) / 40, y)
      await page.waitForTimeout(50)
    }
    await page.mouse.up()
    // The page's work after the drag is the drag's too, up to DRAG_AFTER_MS after the mouse-up.
    await page.waitForTimeout(DRAG_AFTER_MS)
    const after = await page.evaluate(([fitName, resizeName, afterMs]) => {
      const w = window as unknown as { __longTasks: Array<{ start: number; ms: number }>; __moves: number[]; __benchAt: number; __longObs?: PerformanceObserver; __worldPerf: { end(): { frames: number } }; __termpolis_world: { drawn(): { perf: { resizeWorstMs: number; resizeCount: number; tier: string } } } }
      // The tasks the observer has not handed over yet are taken too: one that ended just now is still the drag's.
      for (const t of w.__longObs?.takeRecords() ?? []) w.__longTasks.push({ start: t.startTime, ms: t.duration })
      w.__longObs?.disconnect()
      const perf = w.__termpolis_world.drawn().perf
      const upAt = (window as unknown as { __upAt: number }).__upAt
      const fits = performance.getEntriesByName(fitName, 'measure').map((m) => ({ start: m.startTime, end: m.startTime + m.duration }))
      const first = w.__moves[0]
      // A task from the first move to DRAG_AFTER_MS after the mouse-up is the drag's; one that holds a fit's measure (to 1
      // ms) is the fit, as the page tags it: the check asks the trace where it holds the task (look plan A2.1 note (10),
      // Round 7) and logs the tasks it tags otherwise.
      const tasks = w.__longTasks.filter((x) => x.start + x.ms > first && x.start < upAt + afterMs)
        .map((x) => ({ start: x.start, ms: x.ms, fit: fits.some((f) => f.start >= x.start - 1 && f.end <= x.start + x.ms + 1) }))
      // The resizes named in the frame-time window, as the renderer counts them (resizeCount).
      const resizes = performance.getEntriesByName(resizeName, 'measure').filter((m) => m.startTime >= w.__benchAt).map((m) => ({ start: m.startTime, ms: m.duration }))
      return { resizeWorstMs: perf.resizeWorstMs, resizeCount: perf.resizeCount, tier: perf.tier, tasks, resizes, fits, moves: w.__moves, upAt, frames: w.__worldPerf.end().frames }
    }, [BUFFER_FIT_MEASURE, RESIZE_MEASURE, DRAG_AFTER_MS] as const)
    // DIAG: the programs three made or released from the first move to DRAG_AFTER_MS after the mouse-up.
    {
      const d = await page.evaluate(() => {
        const g = window as unknown as { __dragDiag: boolean; __dgProgs?: unknown[]; __dgGl?: unknown; __dgWin?: unknown[]; __dgFr?: unknown[] }
        g.__dragDiag = false
        const fb = performance.getEntriesByType('measure').filter((m) => m.name.startsWith('dg:fb') || m.name === 'dg:fitbuffer').map((m) => ({ name: m.name, start: m.startTime, ms: m.duration }))
        const checks = performance.getEntriesByName('world-look-check', 'measure').map((m) => ({ start: m.startTime, ms: m.duration }))
        return { fr: (g.__dgFr || []) as unknown[], checks, progs: (g.__dgProgs || []) as unknown[], gl: g.__dgGl || null, fb, win: (g.__dgWin || []) as Array<{ t: number; p95: number; frames: number; span: number; tier: string; shadow: string; step: string | null }> }
      })
      const ps = d.progs as DiagProg[]
      const first = after.moves[0]
      const inDrag = (p: DiagProg): boolean => p.t >= first && p.t <= after.upAt + DRAG_AFTER_MS
      const made = ps.filter((p) => p.op === 'made' && inDrag(p))
      const lines = [`GL ${JSON.stringify(d.gl)}`, `drag: programs made ${made.length}, released ${ps.filter((p) => p.op === 'released' && inDrag(p)).length}, builds ${ps.filter((p) => p.op === 'build' && inDrag(p)).length}, materials freed ${ps.filter((p) => p.op === 'free' && inDrag(p)).length}; tier ${after.tier}; moves ${after.moves.length}; up +${(after.upAt - first).toFixed(0)}`]
      const rel = (t: number): string => (t - first).toFixed(0)
      lines.push(`drag: fitBuffer ${d.fb.filter((m) => m.name === 'dg:fitbuffer').map((m) => `@${rel(m.start)}+${m.ms.toFixed(1)}`).join(', ') || 'none'}`)
      lines.push(`drag: fitBuffer parts ${d.fb.filter((m) => m.name !== 'dg:fitbuffer' && m.ms >= 1).map((m) => `${m.name.slice(6)}@${rel(m.start)}+${m.ms.toFixed(1)}`).join(', ') || 'none over 1 ms'}`)
      lines.push(`drag: auto shadow steps ${d.win.filter((x) => x.step).map((x) => `@${rel(x.t)} ${x.shadow}->${x.step} (p95 ${x.p95.toFixed(1)})`).join(', ') || 'none'}; windows ${d.win.length}`)
      lines.push(`drag: windows ${d.win.map((x) => `@${rel(x.t)} p95 ${x.p95.toFixed(1)} n${x.frames}/${x.span.toFixed(0)}ms ${x.shadow}${x.step ? '->' + x.step : ''}`).join(', ')}`)
      lines.push(...progLines(ps, first))
      lines.push(`diag: moves ${after.moves.map((m) => (m - first).toFixed(0)).join(' ')}`)
      console.log(lines.slice(0, 2).map((l) => `[drag-diag] ${l}`).join(String.fromCharCode(10)))
      fs.writeFileSync(test.info().outputPath('drag-diag.txt'), lines.join(String.fromCharCode(10)))
      fs.writeFileSync(test.info().outputPath('drag-frames.json'), JSON.stringify({ first, upAt: after.upAt, moves: after.moves, fr: d.fr, win: d.win, fits: d.fb.filter((m) => m.name === 'dg:fitbuffer'), checks: d.checks }))
    }
    // The fits named in the long tasks' window (fitsNamed), and the widest gap between the moves the page handled, the
    // release's after the last one included (widestGap).
    const named = fitsNamed(after.fits, after.moves[0], after.upAt + DRAG_AFTER_MS)
    const gap = widestGap(after.moves, after.upAt)
    // Each span handed to the check, recorded into the trace under a name of its own (pageMeasure), from its start to its
    // end on the page's clock, while the trace runs (look plan A2.1 note (10), Round 11): the browser puts a measure on
    // the trace's clock as it does every User Timing measure (blink.user_timing), so the check finds each span by its
    // name beside the work that holds it, and no number of the page's is put on the trace's clock. Then the marker's
    // `:to`, named last.
    const spans = [
      ...after.resizes.map((x, k) => ({ name: pageMeasure(marker, 'resize', k), start: x.start, end: x.start + x.ms })),
      ...after.tasks.map((x, k) => ({ name: pageMeasure(marker, 'task', k), start: x.start, end: x.start + x.ms })),
      ...named.map((x, k) => ({ name: pageMeasure(marker, 'fit', k), start: x.start, end: x.start + x.ms })),
    ]
    await page.evaluate(([xs, m, t]) => {
      for (const x of xs) performance.measure(x.name, { start: x.start, end: x.end })
      performance.measure(`${m}:to`, { start: t, end: performance.now() })
    }, [spans, marker, markFrom] as const)
    await trace.send('Tracing.end')
    const dataLoss = await traceDone
    await trace.detach().catch(() => {})
    const verdict = dragVerdict({ events: traced, resizes: after.resizes, resizeCount: after.resizeCount, tasks: after.tasks, fits: named, widestGap: gap, platform: process.platform, marker, dataLoss })
    const { own, others, fits } = verdict
    const show = (xs: Array<{ wall: number }>): string => xs.map((x) => x.wall.toFixed(0)).join(', ') || 'none'
    const pairs = (xs: OwnTime[], over: number): string => xs.filter((x) => x.wall > over).map((x) => `${x.wall.toFixed(1)}/${x.own.toFixed(1)}${x.waited >= 0.05 ? ` (${x.waited.toFixed(1)} waited)` : ''}${x.matched ? '' : ' (not traced)'}${x.by && x.own >= 4 ? ` [in ${x.by}]` : ''}`).join(', ') || 'none'
    const threads = (xs: OwnTime[]): string => xs.map((x) => `${x.wall.toFixed(0)}/${x.cpu.toFixed(0)}${x.waited >= 0.5 ? ` (${x.waited.toFixed(0)} waited, ${x.gpu.toFixed(0)} on the GPU)` : ''}${x.matched ? '' : ' (not traced)'}`).join(', ') || 'none'
    console.log(`[world-responsive] divider drag with a line card open: worst resize ${after.resizeWorstMs.toFixed(1)} ms, ${after.resizes.length} of ${after.resizeCount} resizes named, ${after.frames} frames, tier ${after.tier}, ${after.moves.length} moves (widest gap ${gap.toFixed(0)} ms, the release's included), ${named.length} fits named; long tasks from the first move to ${DRAG_AFTER_MS} ms after the mouse-up ${show(others)}, the fits ${show(fits)}`)
    console.log(`[world-responsive] divider drag on the thread's clock: ${own.traced} of ${after.resizes.length} resizes found by name in the trace on ${own.thread} (recorded: ${own.recorded.resize} resizes, ${own.recorded.task} of ${after.tasks.length} long tasks, ${own.recorded.fit} of ${named.length} fits), ${own.resizes.filter((x) => x.matched).length} and ${others.filter((x) => x.matched).length} of ${others.length} long tasks timed on it; wall/own ms of the resizes over 4 ms ${pairs(own.resizes, 4)}; of the long tasks ${pairs(others, 0)}; wall/thread ms of the fits' tasks ${threads(fits)}`)
    // The thread time of all the fits' tasks (fitCpuTotal), and the begin/end pairs the trace logs on the page's thread, by name.
    const be = Object.entries(own.pairs).sort((p, q) => q[1] - p[1]).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'
    // A begin or an end it leaves in doubt (an end of another name than the open begin's, one with none open, a begin never ended) is charged as a wait to the edge of the trace.
    const doubt = own.unpaired.map((u) => `${u.kind} ${u.name || '(unnamed)'} at ${u.at.toFixed(1)}`).join(', ') || 'none'
    console.log(`[world-responsive] divider drag trace: ${dataLoss ? 'events lost' : 'no events lost'}; the marker ${own.marker.held ? 'held' : 'not held'} (${own.marker.from} from, ${own.marker.to} to, on ${own.marker.threads.join(', ') || 'no thread'})`)
    console.log(`[world-responsive] divider drag fits: ${own.fitCpu.toFixed(1)} ms of the thread in all, ${own.fitsTraced} of ${named.length} fits in a task the trace holds; begin/end pairs on the page's thread: ${be}; unpaired: ${doubt}`)
    // The long tasks the trace tags otherwise than the page (its 1 ms), and the worst a fit's measure lies outside every
    // task the trace holds (Round 7); each fit's wall, thread and GPU-waited ms in its measure, and why the trace does not
    // place one (dropped, unmatched, straddles, untasked: each fails the drag, Round 11); and each task that holds fits,
    // on the wall and of its own, the fits' measured time (less the grain each) taken off, and what is left of it, held to
    // a resize's limits (Round 11, note (k)); and each look check after a settle (LOOK_CHECK_MEASURE) on the wall and on
    // the thread, logged apart: a task like any other, under the same limits.
    const retagged = verdict.retagged.map((t) => `${t.start.toFixed(1)}+${t.ms.toFixed(0)} ms (the page: ${t.page ? 'a fit\'s' : 'no fit\'s'})`).join(', ') || 'none'
    const unplaced = own.fits.filter((f) => f.reason).map((f) => `${f.start.toFixed(2)}+${f.ms.toFixed(2)} ms ${f.reason as string}`).join(', ') || 'none'
    console.log(`[world-responsive] divider drag tags: long tasks the trace tags otherwise ${retagged}; a fit's measure at most ${own.fitSkew.toFixed(3)} ms outside a task the trace holds; fits not placed ${unplaced}`)
    const fitEach = own.fits.map((f) => `${f.wall.toFixed(2)}/${f.cpu.toFixed(2)}/${f.gpu.toFixed(2)}${f.reason ? ` (${f.reason})` : ''}`).join(', ') || 'none'
    console.log(`[world-responsive] divider drag fit measures: wall/thread/GPU-waited ms ${fitEach}`)
    const rests = own.fitTasks.map((t) => `${t.wall.toFixed(1)}/${t.own.toFixed(1)} less ${t.off.toFixed(2)} of ${t.fits} = ${t.restWall.toFixed(1)}/${t.restOwn.toFixed(1)}`).join(', ') || 'none'
    const worst = own.fitTasks.length ? `${Math.max(...own.fitTasks.map((t) => t.restWall)).toFixed(1)}/${Math.max(...own.fitTasks.map((t) => t.restOwn)).toFixed(1)}` : 'none'
    console.log(`[world-responsive] divider drag remainders after the fits: worst wall/own ms ${worst}; each task's wall/own less the fits' = what is left ${rests}`)
    const looks = own.looks.map((x) => `${x.wall.toFixed(1)}/${Number.isNaN(x.own) ? 'in no task' : x.own.toFixed(1)}`).join(', ') || 'none'
    // Round 13 (LR13-1): the slices' thread time, each a work-unit-capped step of the search (LOOK_UNITS), as a diagnostic.
    const lookOwn = own.looks.filter((x) => !Number.isNaN(x.own)).map((x) => x.own)
    console.log(`[world-responsive] divider drag look checks: wall/own ms ${looks}; worst own (thread CPU) ${lookOwn.length ? Math.max(...lookOwn).toFixed(1) : 'none'} ms of ${own.looks.length}`)
    expect((await paneState()).pane, 'the drag narrowed the pane').toBeLessThan((width as number) - 200)
    for (const c of verdict.checks) softly(c.fails, c.rule).toEqual([])
    await glideDone('the divider dragged')
    // The size held: the buffer is fitted to the narrowed view (its shape, at whatever pixel ratio the tier draws at).
    await expect.poll(() => page.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>('[data-testid="world-canvas-host"] canvas')
      return c ? Math.abs(c.width / c.height - c.clientWidth / c.clientHeight) : Infinity
    }), { message: "the drawing buffer is fitted to the view's new shape once the drag holds still", timeout: 10_000 }).toBeLessThan(0.02)
    expect(await endsInView([from, to]), 'both ends of the line are in view after the drag').toEqual([])
    await expect(page.locator('[data-testid="world-card"]'), 'the line card is still open').toBeVisible()
    // DIAG (attribution, lead 2026-12-01): where a drawn frame's time goes while the divider is dragged (the exact arm:
    // the buffer fitted to the box on every move), and in still frames at the narrowest and widest pane. Each drawn
    // frame's page time by phase (__dgAttr); with 'finish' the GPU's work before the draw and the draw's own waited for
    // apart; with 'obj' each object drawn waited for on its own. Two pairs, three modes each.
    const ATTR_ONLY = true
    {
      type TG = { __dgHold: boolean; __dragDiag: boolean; __dgArm?: string; __dgAttr?: Array<Record<string, unknown>>; __dgFinish?: boolean; __dgObj?: boolean; __dgSpin?: number }
      const at: string[] = []
      const out: Array<Record<string, unknown>> = []
      try {
        const div = page.locator('[data-testid="world-pane-divider"]')
        const aria = (): Promise<{ now: number; min: number; max: number }> => div.evaluate((e) => ({ now: Number(e.getAttribute('aria-valuenow')), min: Number(e.getAttribute('aria-valuemin')), max: Number(e.getAttribute('aria-valuemax')) }))
        const lim = await aria()
        const back = lim.now
        const setPane = async (w: number): Promise<void> => {
          const a = await aria()
          const b = await div.boundingBox()
          if (!b) throw new Error('the divider has no box')
          const x0 = b.x + b.width / 2
          const y0 = b.y + b.height / 2
          const over = w <= lim.min ? 40 : w >= lim.max ? -40 : 0
          await page.mouse.move(x0, y0)
          await page.mouse.down()
          for (let k = 1; k <= 10; k++) await page.mouse.move(x0 + ((a.now - w + over) * k) / 10, y0)
          await page.mouse.up()
          await page.waitForTimeout(DRAG_AFTER_MS)
        }
        const begin = (mode: string): Promise<number> => page.evaluate((m) => {
          const g = window as unknown as TG
          g.__dgArm = 'exact'
          g.__dragDiag = true
          g.__dgAttr = []
          g.__dgFinish = m === 'finish'
          g.__dgObj = m === 'obj'
          return performance.now()
        }, mode)
        const end = (from: number): Promise<{ fr: Array<Record<string, unknown>>; fits: Array<{ start: number; ms: number }> }> => page.evaluate((f) => {
          const g = window as unknown as TG
          const fr = g.__dgAttr || []
          g.__dgAttr = undefined
          g.__dgFinish = false
          g.__dgObj = false
          g.__dragDiag = false
          const fits = performance.getEntriesByName('dg:fitbuffer', 'measure').filter((e) => e.startTime >= f).map((e) => ({ start: e.startTime, ms: e.duration }))
          return { fr, fits }
        }, from)
        const spin = async (mode: string, stage: string, pair: number): Promise<void> => {
          const t0 = await begin(mode)
          await page.evaluate(() => { (window as unknown as TG).__dgSpin = 12 })
          await page.waitForFunction(() => !((window as unknown as TG).__dgSpin), undefined, { timeout: 120_000 })
          const d = await end(t0)
          out.push({ pair, mode, stage, t0, ...d })
        }
        const drag = async (mode: string, pair: number): Promise<void> => {
          const b = await div.boundingBox()
          if (!b) throw new Error('the divider has no box')
          const x0 = b.x + b.width / 2
          const y0 = b.y + b.height / 2
          const span = lim.max - lim.min
          await page.mouse.move(x0, y0)
          const t0 = await begin(mode)
          await page.evaluate(() => { (window as unknown as TG).__dgHold = true })
          await page.mouse.down()
          for (let k = 1; k <= 20; k++) {
            await page.mouse.move(x0 - (span * k) / 20 - (k === 20 ? 40 : 0), y0)
            await page.waitForTimeout(50)
          }
          for (let k = 1; k <= 20; k++) {
            await page.mouse.move(x0 - span + (span * k) / 20 + (k === 20 ? 40 : 0), y0)
            await page.waitForTimeout(50)
          }
          await page.mouse.up()
          const tUp = await page.evaluate(() => { (window as unknown as TG).__dgHold = false; return performance.now() })
          await page.waitForTimeout(DRAG_AFTER_MS)
          const d = await end(t0)
          out.push({ pair, mode, stage: 'drag', t0, tUp, ...d })
        }
        const pct = (xs: number[], q: number): number => { if (!xs.length) return 0; const o = [...xs].sort((p, r) => p - r); return o[Math.min(o.length - 1, Math.floor(q * o.length))] }
        for (let pair = 0; pair < 2; pair++) {
          for (const mode of ['plain', 'finish', 'obj']) {
            await setPane(lim.min)
            await spin(mode, 'narrow-still', pair)
            await drag(mode, pair)
            await setPane(lim.max)
            await spin(mode, 'wide-still', pair)
          }
        }
        await setPane(back)
        for (const r of out) {
          const fr = r.fr as Array<Record<string, number>>
          const gaps: number[] = []
          for (let i = 1; i < fr.length; i++) gaps.push(fr[i].t - fr[i - 1].t)
          const mean = (k: string): number => fr.length ? fr.reduce((p, f) => p + (Number(f[k]) || 0), 0) / fr.length : 0
          at.push(`attr ${r.mode} pair ${r.pair} ${r.stage}: ${fr.length} frames, gap p50/p95/max ${pct(gaps, 0.5).toFixed(1)}/${pct(gaps, 0.95).toFixed(1)}/${gaps.length ? Math.max(...gaps).toFixed(1) : '0'}; mean ms upd ${mean('upd').toFixed(1)} names ${mean('names').toFixed(1)} batch ${mean('batch').toFixed(1)} pre ${mean('pre').toFixed(1)} submit ${mean('submit').toFixed(1)} fin ${mean('fin').toFixed(1)} labels ${mean('labels').toFixed(1)} total ${mean('total').toFixed(1)} fenceWait ${mean('fw').toFixed(1)} fit ${mean('fit').toFixed(1)}; fits ${(r.fits as unknown[]).length}`)
        }
      } catch (e) {
        at.push(`attr: failed ${String(e).slice(0, 300)}`)
        await page.mouse.up()
        await page.evaluate(() => { const g = window as unknown as TG; g.__dgHold = false; g.__dgArm = 'release'; g.__dragDiag = false; g.__dgAttr = undefined; g.__dgFinish = false; g.__dgObj = false; g.__dgSpin = 0 })
      }
      await page.evaluate(() => { const g = window as unknown as TG; g.__dgHold = false; g.__dgArm = 'release' })
      const gl = await page.evaluate(() => {
        const c = document.createElement('canvas').getContext('webgl2')
        const x = c ? c.getExtension('WEBGL_debug_renderer_info') : null
        return c && x ? String(c.getParameter(x.UNMASKED_RENDERER_WEBGL)) : 'unknown'
      })
      at.unshift(`attr GL ${gl}`)
      console.log(at.map((l) => `[drag-attr] ${l}`).join(String.fromCharCode(10)))
      fs.writeFileSync(test.info().outputPath('attr-diag.txt'), at.join(String.fromCharCode(10)))
      fs.writeFileSync(test.info().outputPath('attr-diag.json'), JSON.stringify({ os: process.platform, out }))
    }
    if (!ATTR_ONLY) {
    // DIAG (hold look 1, lead 2026-12-01): after the release, how soon the drawn frame is as sharp as a fitted one. The
    // divider held (no fit), moved 300 px in 20 moves 50 ms apart, let go; every frame from the release on is read back
    // from the canvas (its sharpness, buffer, box, camera aspect) until 2.5 s after, then 10 settled frames 1.5 s later.
    // Each leg widens or narrows the view; three legs each way.
    const rl: string[] = []
    try {
      type RG = { __dgHold: boolean; __dragDiag: boolean; __dgGrab?: number; __dgSharp?: Array<{ t: number; frame: number; buf: number[]; css: number[]; ratio: number; sharp: number; aspect: number }> }
      const div = page.locator('[data-testid="world-pane-divider"]')
      for (let rep = 0; rep < 6; rep++) {
        const dx = rep % 2 === 0 ? -300 : 300
        const b = await div.boundingBox()
        if (!b) throw new Error('the divider has no box')
        const x0 = b.x + b.width / 2
        const y0 = b.y + b.height / 2
        await page.mouse.move(x0, y0)
        await page.evaluate(() => { const g = window as unknown as RG; g.__dgHold = true; g.__dragDiag = true })
        await page.mouse.down()
        for (let k = 1; k <= 20; k++) {
          await page.mouse.move(x0 + (dx * k) / 20, y0)
          await page.waitForTimeout(50)
        }
        await page.waitForTimeout(300)
        const tUp = await page.evaluate(() => { const g = window as unknown as RG; g.__dgSharp = []; g.__dgGrab = 400; return performance.now() })
        await page.mouse.up()
        await page.evaluate(() => { (window as unknown as RG).__dgHold = false })
        await page.waitForTimeout(2500)
        const after = await page.evaluate(() => { const g = window as unknown as RG; g.__dgGrab = 0; const s = g.__dgSharp || []; g.__dgSharp = []; return s })
        await page.waitForTimeout(1500)
        await page.evaluate(() => { const g = window as unknown as RG; g.__dgSharp = []; g.__dgGrab = 10 })
        for (let k = 0; k < 15; k++) {
          await page.evaluate(() => { (window as unknown as { __dgWake?: () => void }).__dgWake?.() })
          await page.waitForTimeout(100)
        }
        const settled = await page.evaluate(() => { const g = window as unknown as RG; g.__dgGrab = 0; const s = g.__dgSharp || []; g.__dgSharp = []; g.__dragDiag = false; return s })
        const ref = settled.map((f) => f.sharp).sort((p, q) => p - q)
        const med = ref.length ? ref[Math.floor(ref.length / 2)] : 0
        const fitW = settled.length ? settled[settled.length - 1].buf[0] : 0
        const fitH = settled.length ? settled[settled.length - 1].buf[1] : 0
        const firstFit = after.findIndex((f) => f.buf[0] === fitW && f.buf[1] === fitH)
        const held = firstFit > 0 ? after.slice(0, firstFit) : []
        const post = firstFit >= 0 ? after.slice(firstFit, firstFit + 3) : []
        const r = (s: number): string => (med > 0 ? (s / med).toFixed(3) : 'n/a')
        rl.push(`release ${dx < 0 ? 'wide' : 'narrow'} ${rep}: ${after.length} frames read after the release (${held.length} still held, the last held ${held.length ? `${held[held.length - 1].buf.join('x')} over ${held[held.length - 1].css.join('x')} sharp/fitted ${r(held[held.length - 1].sharp)}` : 'none'}); first fitted frame ${firstFit >= 0 ? `${(after[firstFit].t - tUp).toFixed(0)} ms after the release, buffer ${after[firstFit].buf.join('x')} over ${after[firstFit].css.join('x')}` : 'none'}; frames 1..3 after the fit sharp/fitted ${post.map((f) => r(f.sharp)).join(' ')}; settled band ${ref.length ? `${r(ref[0])}..${r(ref[ref.length - 1])} of ${ref.length}` : 'none'} (median ${med.toFixed(3)}); camera aspect held ${held.length ? held[held.length - 1].aspect.toFixed(4) : 'n/a'} vs box ${held.length ? (held[held.length - 1].css[0] / held[held.length - 1].css[1]).toFixed(4) : 'n/a'}, fitted ${settled.length ? settled[0].aspect.toFixed(4) : 'n/a'}`)
      }
    } catch (e) {
      rl.push(`release: failed ${String(e).slice(0, 300)}`)
      await page.mouse.up()
      await page.evaluate(() => { const g = window as unknown as { __dgHold: boolean; __dgGrab?: number }; g.__dgHold = false; g.__dgGrab = 0 })
    }
    console.log(rl.map((l) => `[drag-rel] ${l}`).join(String.fromCharCode(10)))
    fs.writeFileSync(test.info().outputPath('release-diag.txt'), rl.join(String.fromCharCode(10)))
    const runAB = true as boolean // conditions 3 and the third arm: release-only, stepped (a fit past 1.25x), full (allocated once)
    if (runAB)
    // DIAG (drag A/B, lead 2026-12-01): four arms of a held drag (window.__dgArm: release, exact, capped, scissor), three
    // pairs, each arm's order turned by one per pair. Each run: the pane fitted at its narrowest, held, widened to its
    // widest in 20 moves 50 ms apart, shot there still held, narrowed back in 20 moves, let go. Every page frame timed by a
    // frame-callback probe (its interval: what the page's frames took, whatever held them); the shot's frames left out.
    {
      type AG = { __dgHold: boolean; __dragDiag: boolean; __dgArm?: string; __dgMaxCss?: number; __abT: number[]; __abOn: boolean }
      const ab: string[] = []
      const rows: Array<Record<string, unknown>> = []
      try {
        const host = page.locator('[data-testid="world-canvas-host"]')
        const div = page.locator('[data-testid="world-pane-divider"]')
        const sharpOf = async (name: string): Promise<{ sharp: number; buf: number[]; css: number[] }> => {
          const bx = await host.boundingBox()
          if (!bx) throw new Error('the canvas host has no box')
          const png = PNG.sync.read(await page.screenshot({ clip: bx, scale: 'css', timeout: 120_000, path: test.info().outputPath(`${name}.png`) }))
          const lum = (i: number): number => 0.299 * png.data[i] + 0.587 * png.data[i + 1] + 0.114 * png.data[i + 2]
          let sum = 0
          let n = 0
          for (let yy = 0; yy < png.height - 1; yy++) {
            for (let xx = 0; xx < png.width - 1; xx++) {
              const i = (yy * png.width + xx) * 4
              sum += Math.abs(lum(i) - lum(i + 4)) + Math.abs(lum(i) - lum(i + png.width * 4))
              n++
            }
          }
          const info = await page.evaluate(() => {
            const c = document.querySelector<HTMLCanvasElement>('[data-testid="world-canvas-host"] canvas')
            return c ? { buf: [c.width, c.height], css: [c.clientWidth, c.clientHeight] } : { buf: [0, 0], css: [0, 0] }
          })
          return { sharp: sum / Math.max(1, n), ...info }
        }
        const aria = (): Promise<{ now: number; min: number; max: number }> => div.evaluate((e) => ({ now: Number(e.getAttribute('aria-valuenow')), min: Number(e.getAttribute('aria-valuemin')), max: Number(e.getAttribute('aria-valuemax')) }))
        const lim = await aria()
        const back = lim.now
        // The pane to a width, not held, 10 moves, then fitted (the settle) and still.
        const setPane = async (w: number): Promise<void> => {
          const a = await aria()
          const b = await div.boundingBox()
          if (!b) throw new Error('the divider has no box')
          const x0 = b.x + b.width / 2
          const y0 = b.y + b.height / 2
          const over = w <= lim.min ? 40 : w >= lim.max ? -40 : 0
          await page.mouse.move(x0, y0)
          await page.mouse.down()
          for (let k = 1; k <= 10; k++) await page.mouse.move(x0 + ((a.now - w + over) * k) / 10, y0)
          await page.mouse.up()
          await page.waitForTimeout(DRAG_AFTER_MS)
        }
        const pct = (xs: number[], q: number): number => { if (!xs.length) return 0; const o = [...xs].sort((p, r) => p - r); return o[Math.min(o.length - 1, Math.floor(q * o.length))] }
        const arms = ['release', 'exact', 'stepped', 'full', 'fulldraw']
        for (let pair = 0; pair < 3; pair++) {
          // The reference: the pane at its widest, fitted, still.
          await page.evaluate(() => { const g = window as unknown as AG; g.__dgHold = false; g.__dgArm = 'release' })
          await setPane(lim.max)
          await page.waitForTimeout(1500)
          const ref = await sharpOf(`ab-ref-${pair}`)
          await page.evaluate((m) => { (window as unknown as AG).__dgMaxCss = m }, ref.css[0])
          ab.push(`ab pair ${pair}: reference at the widest: buffer ${ref.buf.join('x')} css ${ref.css.join('x')} sharpness ${ref.sharp.toFixed(3)}; pane ${lim.min}..${lim.max}`)
          for (let j = 0; j < arms.length; j++) {
            const arm = arms[(j + pair) % arms.length]
            await setPane(lim.min)
            if (arm === 'full' || arm === 'fulldraw') {
              // Allocated once, before the drag: the narrowest box shot fitted, then drawn in the full-width targets
              // (the edge: what the unused part of the targets bleeds into the box's right edge).
              // The scene held still for the three shots (lead 2026-12-01: the pair differs only by the arm) through the
              // app's own reduced-motion follow (setReducedMotion: the clock frozen, auto-rotate off); fitted2 is the
              // control, the same fitted box 1.5 s later.
              await page.emulateMedia({ reducedMotion: 'reduce' })
              await page.waitForTimeout(1500)
              const nfit = await sharpOf(`ab-${arm}-${pair}-narrow-fitted`)
              await page.waitForTimeout(1500)
              const nfit2 = await sharpOf(`ab-${arm}-${pair}-narrow-fitted2`)
              const pre = await page.evaluate(([m, md, mh]) => (window as unknown as { __dgPrealloc: (w: number, mode: string, h: number) => string }).__dgPrealloc(m as number, md as string, mh as number), [ref.css[0], arm === 'full' ? 'clear' : 'draw', ref.css[1]])
              await page.waitForTimeout(1500)
              const nfull = await sharpOf(`ab-${arm}-${pair}-narrow-full`)
              await page.emulateMedia({ reducedMotion: 'no-preference' })
              await page.waitForTimeout(500)
              ab.push(`ab ${arm} pair ${pair}: allocated ${pre}; at the narrowest fitted sharp ${nfit.sharp.toFixed(3)} then ${nfit2.sharp.toFixed(3)} (buffer ${nfit.buf.join('x')} css ${nfit.css.join('x')}), in the full targets ${nfull.sharp.toFixed(3)} (buffer ${nfull.buf.join('x')} css ${nfull.css.join('x')})`)
            }
            const b = await div.boundingBox()
            if (!b) throw new Error('the divider has no box')
            const x0 = b.x + b.width / 2
            const y0 = b.y + b.height / 2
            const span = lim.max - lim.min
            await page.mouse.move(x0, y0)
            const t0 = await page.evaluate((a) => {
              const g = window as unknown as AG
              g.__dgArm = a
              g.__dragDiag = true
              g.__abT = []
              g.__abOn = true
              const tick = (t: number): void => { if (!g.__abOn) return; g.__abT.push(t); requestAnimationFrame(tick) }
              requestAnimationFrame(tick)
              g.__dgHold = true
              return performance.now()
            }, arm)
            await page.mouse.down()
            for (let k = 1; k <= 20; k++) {
              await page.mouse.move(x0 - (span * k) / 20 - (k === 20 ? 40 : 0), y0)
              await page.waitForTimeout(50)
            }
            const tW = await page.evaluate(() => performance.now())
            const held = await sharpOf(`ab-${arm}-${pair}-held`)
            const tW2 = await page.evaluate(() => performance.now())
            for (let k = 1; k <= 20; k++) {
              await page.mouse.move(x0 - span + (span * k) / 20 + (k === 20 ? 40 : 0), y0)
              await page.waitForTimeout(50)
            }
            await page.mouse.up()
            const tUp = await page.evaluate(() => { (window as unknown as AG).__dgHold = false; return performance.now() })
            await page.waitForTimeout(DRAG_AFTER_MS)
            const d = await page.evaluate((from) => {
              const g = window as unknown as AG
              g.__abOn = false
              g.__dragDiag = false
              const m = (name: string): Array<{ start: number; ms: number }> => performance.getEntriesByName(name, 'measure').filter((e) => e.startTime >= from).map((e) => ({ start: e.startTime, ms: e.duration }))
              return { t: g.__abT, fits: m('dg:fitbuffer'), first: m('dg:firstfull'), now: performance.now() }
            }, t0)
            // Each probe interval [start, end]; one that overlaps the shot is left out.
            const iv: Array<{ s: number; e: number; ms: number }> = []
            for (let i = 1; i < d.t.length; i++) iv.push({ s: d.t[i - 1], e: d.t[i], ms: d.t[i] - d.t[i - 1] })
            const clean = iv.filter((x) => !(x.s < tW2 && x.e > tW))
            const hold = clean.filter((x) => x.e <= tUp).map((x) => x.ms)
            const rel = clean.filter((x) => x.e > tUp).map((x) => x.ms)
            const all = [...hold, ...rel]
            const fh = d.fits.filter((f) => f.start < tUp)
            const fr = d.fits.filter((f) => f.start >= tUp)
            const firstFit = d.first[0]
            const afterFirst = firstFit ? clean.filter((x) => x.e > firstFit.start && x.s < firstFit.start + firstFit.ms + 300).map((x) => x.ms) : []
            const row = {
              pair, arm,
              fitsHeld: fh.length, fitMsHeld: fh.reduce((p, f) => p + f.ms, 0), fitWorstHeld: fh.reduce((p, f) => Math.max(p, f.ms), 0),
              fitsRelease: fr.length, fitMsRelease: fr.reduce((p, f) => p + f.ms, 0),
              worst: all.length ? Math.max(...all) : 0, over200: all.filter((x) => x > 200).length, over100: all.filter((x) => x > 100).length,
              holdWorst: hold.length ? Math.max(...hold) : 0, holdOver200: hold.filter((x) => x > 200).length, holdP50: pct(hold, 0.5), holdP95: pct(hold, 0.95), holdFrames: hold.length,
              relWorst: rel.length ? Math.max(...rel) : 0, relOver200: rel.filter((x) => x > 200).length,
              sharpHeld: held.sharp, sharpRef: ref.sharp, sharpRatio: held.sharp / Math.max(1e-9, ref.sharp), heldBuf: held.buf, heldCss: held.css,
              firstFullMs: firstFit ? firstFit.ms : null, firstFullWorstFrame: afterFirst.length ? Math.max(...afterFirst) : null,
              holdMs: tUp - t0, shotMs: tW2 - tW,
            }
            rows.push(row)
            ab.push(`ab ${arm} pair ${pair}: fits held ${row.fitsHeld} (${row.fitMsHeld.toFixed(1)} ms, worst ${row.fitWorstHeld.toFixed(1)}), at release ${row.fitsRelease} (${row.fitMsRelease.toFixed(1)} ms); worst frame ${row.worst.toFixed(1)} ms, over 200 ${row.over200}, over 100 ${row.over100}; hold p50/p95 ${row.holdP50.toFixed(1)}/${row.holdP95.toFixed(1)} of ${row.holdFrames}, worst ${row.holdWorst.toFixed(1)}; release worst ${row.relWorst.toFixed(1)}; sharpness held/ref ${row.sharpRatio.toFixed(3)} (held buffer ${held.buf.join('x')} css ${held.css.join('x')}); first full-width fit ${firstFit ? `${firstFit.ms.toFixed(1)} ms, worst frame round it ${(row.firstFullWorstFrame as number).toFixed(1)}` : 'none'}`)
          }
        }
        await page.evaluate(() => { const g = window as unknown as AG; g.__dgHold = false; g.__dgArm = 'release'; g.__dragDiag = false })
        await setPane(back)
      } catch (e) {
        ab.push(`ab: failed ${String(e).slice(0, 300)}`)
        await page.mouse.up()
        await page.evaluate(() => { const g = window as unknown as AG; g.__dgHold = false; g.__dgArm = 'release'; g.__dragDiag = false; g.__abOn = false })
      }
      console.log(ab.map((l) => `[drag-ab] ${l}`).join(String.fromCharCode(10)))
      fs.writeFileSync(test.info().outputPath('ab-diag.txt'), ab.join(String.fromCharCode(10)))
      fs.writeFileSync(test.info().outputPath('ab-diag.json'), JSON.stringify({ os: process.platform, rows }))
    }
    // DIAG (lead's steer 1): the divider held through pauses the settle would fit in (200 ms each, over BUFFER_SETTLE_MS)
    // with the renderer's hold on (window.__dgHold): the fits made while held, and the stale buffer shot mid-drag beside the
    // fitted one at the same size, widened 300 px and then narrowed back.
    const hl: string[] = []
    try {
      type HG = { __dgHold: boolean; __dragDiag: boolean }
      type Shot = { sharp: number; buf: number[]; css: number[]; dpr: number }
      const host = page.locator('[data-testid="world-canvas-host"]')
      const shot = async (name: string): Promise<Shot> => {
        const box = await host.boundingBox()
        if (!box) throw new Error('the canvas host has no box')
        const png = PNG.sync.read(await page.screenshot({ clip: box, scale: 'css', timeout: 120_000, path: test.info().outputPath(`${name}.png`) }))
        const lum = (i: number): number => 0.299 * png.data[i] + 0.587 * png.data[i + 1] + 0.114 * png.data[i + 2]
        let sum = 0
        let n = 0
        for (let y = 0; y < png.height - 1; y++) {
          for (let x = 0; x < png.width - 1; x++) {
            const i = (y * png.width + x) * 4
            sum += Math.abs(lum(i) - lum(i + 4)) + Math.abs(lum(i) - lum(i + png.width * 4))
            n++
          }
        }
        const info = await page.evaluate(() => {
          const c = document.querySelector<HTMLCanvasElement>('[data-testid="world-canvas-host"] canvas')
          return c ? { buf: [c.width, c.height], css: [c.clientWidth, c.clientHeight], dpr: window.devicePixelRatio } : { buf: [0, 0], css: [0, 0], dpr: 0 }
        })
        return { sharp: sum / Math.max(1, n), ...info }
      }
      const fits = (): Promise<number> => page.evaluate(() => performance.getEntriesByName('dg:fitbuffer').length)
      const hold = (on: boolean): Promise<void> => page.evaluate((v) => { const g = window as unknown as HG; g.__dgHold = v; g.__dragDiag = true }, on)
      const bh = await page.locator('[data-testid="world-pane-divider"]').boundingBox()
      if (!bh) throw new Error('the divider has no box')
      const xh = bh.x + bh.width / 2
      const yh = bh.y + bh.height / 2
      const leg = async (name: string, fromX: number, toX: number): Promise<void> => {
        await hold(true)
        const f0 = await fits()
        for (let k = 1; k <= 20; k++) {
          await page.mouse.move(fromX + ((toX - fromX) * k) / 20, yh)
          await page.waitForTimeout(200)
        }
        const f1 = await fits()
        const held = await shot(`hold-${name}-held`)
        const f2 = await fits()
        await hold(false)
        await page.waitForTimeout(1500)
        const fitted = await shot(`hold-${name}-fitted`)
        const ratio = fitted.css[0] > 0 ? fitted.buf[0] / fitted.css[0] : 0
        const sx = ratio > 0 && held.css[0] > 0 ? held.buf[0] / (held.css[0] * ratio) : 0
        const sy = ratio > 0 && held.css[1] > 0 ? held.buf[1] / (held.css[1] * ratio) : 0
        hl.push(`hold ${name}: fits while held ${f1 - f0} (in the held shot ${f2 - f1}); held buffer ${held.buf.join('x')} over css ${held.css.join('x')}, fitted buffer ${fitted.buf.join('x')} over css ${fitted.css.join('x')} (ratio ${ratio.toFixed(3)}, dpr ${fitted.dpr}); stretch x ${sx.toFixed(3)} y ${sy.toFixed(3)}; sharpness held ${held.sharp.toFixed(3)} fitted ${fitted.sharp.toFixed(3)} (held/fitted ${(held.sharp / Math.max(1e-9, fitted.sharp)).toFixed(3)})`)
      }
      await page.mouse.move(xh, yh)
      await page.mouse.down()
      await leg('wide', xh, xh - 300)
      await leg('narrow', xh - 300, xh)
      await page.mouse.up()
      await page.waitForTimeout(DRAG_AFTER_MS)
      await page.evaluate(() => { const g = window as unknown as HG; g.__dgHold = false; g.__dragDiag = false })
    } catch (e) {
      hl.push(`hold: failed ${String(e).slice(0, 300)}`)
      await page.mouse.up()
      await page.evaluate(() => { (window as unknown as { __dgHold: boolean }).__dgHold = false })
    }
    console.log(hl.map((l) => `[drag-diag] ${l}`).join(String.fromCharCode(10)))
    fs.writeFileSync(test.info().outputPath('hold-diag.txt'), hl.join(String.fromCharCode(10)))
    // DIAG (lead, item 4): the drag again with the renderer's hold on (no fit until the mouse-up), then 20 s of orbit on
    // the canvas, every drawn frame and window logged and the Auto shadow begun afresh at the tier drawn: whether a
    // window in the hold steps it, and whether a slowdown after the release still does.
    {
      type GG = { __dgHold: boolean; __dragDiag: boolean; __dgFr: unknown[]; __dgWin: Array<{ t: number; p95: number; frames: number; span: number; shadow: string; step: string | null }>; __dgShadow?: unknown }
      const gv: string[] = []
      try {
        await page.evaluate(() => { const g = window as unknown as GG; g.__dgFr = []; g.__dgWin = []; delete g.__dgShadow; g.__dragDiag = true })
        const bg = await page.locator('[data-testid="world-pane-divider"]').boundingBox()
        if (!bg) throw new Error('the divider has no box')
        const xg = bg.x + bg.width / 2
        const yg = bg.y + bg.height / 2
        await page.mouse.move(xg, yg)
        const downAt = await page.evaluate(() => { (window as unknown as GG).__dgHold = true; return performance.now() })
        await page.mouse.down()
        for (let k = 1; k <= 40; k++) {
          await page.mouse.move(xg - (300 * k) / 40, yg)
          await page.waitForTimeout(50)
        }
        await page.mouse.up()
        const upAt = await page.evaluate(() => { (window as unknown as GG).__dgHold = false; return performance.now() })
        await page.waitForTimeout(DRAG_AFTER_MS)
        const cb = await page.locator('[data-testid="world-canvas-host"]').boundingBox()
        if (!cb) throw new Error('the canvas host has no box')
        const orbitFrom = await page.evaluate(() => performance.now())
        const cx = cb.x + cb.width / 2
        const cy = cb.y + cb.height * 0.75
        for (let s = 0; s < 10; s++) {
          await page.mouse.move(cx - 100, cy)
          await page.mouse.down()
          const t0 = Date.now()
          for (let t = 0; t < 2000; t = Date.now() - t0) {
            await page.mouse.move(cx - 100 + (200 * t) / 2000, cy)
            await page.waitForTimeout(50)
          }
          await page.mouse.up()
        }
        await page.mouse.move(2, 400)
        const d = await page.evaluate(() => {
          const g = window as unknown as GG
          g.__dragDiag = false
          const fits = performance.getEntriesByName('dg:fitbuffer', 'measure').map((m) => ({ start: m.startTime, ms: m.duration }))
          const checks = performance.getEntriesByName('world-look-check', 'measure').map((m) => ({ start: m.startTime, ms: m.duration }))
          return { now: performance.now(), fr: g.__dgFr, win: g.__dgWin, fits, checks }
        })
        fs.writeFileSync(test.info().outputPath('gov-diag.json'), JSON.stringify({ downAt, upAt, orbitFrom, orbitTo: d.now, fr: d.fr, win: d.win, fits: d.fits.filter((f) => f.start >= downAt), checks: d.checks.filter((c) => c.start >= downAt) }))
        const ph = (t: number): string => (t < upAt ? 'held' : t < orbitFrom ? 'released' : 'orbit')
        gv.push(`gov: held ${(upAt - downAt).toFixed(0)} ms, orbit ${(d.now - orbitFrom).toFixed(0)} ms; fits ${d.fits.filter((f) => f.start >= downAt).map((f) => `${ph(f.start)}@${(f.start - downAt).toFixed(0)}+${f.ms.toFixed(1)}`).join(', ') || 'none'}`)
        gv.push(`gov: shadow steps ${d.win.filter((x) => x.step).map((x) => `${ph(x.t)}@${(x.t - downAt).toFixed(0)} ${x.shadow}->${x.step} (p95 ${x.p95.toFixed(1)})`).join(', ') || 'none'}; windows ${d.win.map((x) => `${ph(x.t)}@${(x.t - downAt).toFixed(0)} p95 ${x.p95.toFixed(1)} n${x.frames}/${x.span.toFixed(0)}`).join(', ')}`)
        // The pane back to the width the next diag starts from (it drags back from the main drag's end).
        const br = await page.locator('[data-testid="world-pane-divider"]').boundingBox()
        if (br) {
          await page.mouse.move(br.x + br.width / 2, br.y + br.height / 2)
          await page.mouse.down()
          for (let k = 1; k <= 10; k++) await page.mouse.move(br.x + br.width / 2 + 30 * k, br.y + br.height / 2)
          await page.mouse.up()
          await page.waitForTimeout(DRAG_AFTER_MS)
        }
      } catch (e) {
        gv.push(`gov: failed ${String(e).slice(0, 300)}`)
        await page.mouse.up()
        await page.evaluate(() => { const g = window as unknown as GG; g.__dgHold = false; g.__dragDiag = false })
      }
      console.log(gv.map((l) => `[drag-diag] ${l}`).join(String.fromCharCode(10)))
      fs.writeFileSync(test.info().outputPath('gov-diag.txt'), gv.join(String.fromCharCode(10)))
    }
    // DIAG (ruling 3): the governor's step down forced at the 20th of 40 moves of a drag back: the programs it makes and
    // how long its frames take.
    const tl: string[] = []
    try {
      const t0 = await page.evaluate(() => {
        const g = window as unknown as { __dragDiag: boolean; __dgProgs: unknown[]; __dgLT: Array<{ start: number; ms: number }>; __dgObs?: PerformanceObserver; __dgTier0: string; __termpolis_world: { drawn(): { perf: { tier: string } } } }
        g.__dgProgs = []
        g.__dgLT = []
        g.__dgObs = new PerformanceObserver((l) => { for (const e of l.getEntries()) g.__dgLT.push({ start: e.startTime, ms: e.duration }) })
        g.__dgObs.observe({ type: 'longtask', buffered: false })
        g.__dgTier0 = g.__termpolis_world.drawn().perf.tier
        g.__dragDiag = true
        return performance.now()
      })
      const b2 = await page.locator('[data-testid="world-pane-divider"]').boundingBox()
      if (!b2) throw new Error('the divider has no box')
      const x2 = b2.x + b2.width / 2
      const y2 = b2.y + b2.height / 2
      await page.mouse.move(x2, y2)
      await page.mouse.down()
      let stepAt = 0
      let step2 = 0
      for (let k = 1; k <= 40; k++) {
        await page.mouse.move(x2 - (300 * k) / 40, y2)
        if (k === 15 || k === 30) {
          const t = await page.evaluate(() => { const t = performance.now(); (window as unknown as { __dgStepDown: () => boolean }).__dgStepDown(); return t })
          if (k === 15) stepAt = t
          else step2 = t
        }
        await page.waitForTimeout(50)
      }
      await page.mouse.up()
      const upAt = await page.evaluate(() => performance.now())
      await page.waitForTimeout(DRAG_AFTER_MS)
      const r = await page.evaluate((from) => {
        const g = window as unknown as { __dragDiag: boolean; __dgProgs: unknown[]; __dgLT: Array<{ start: number; ms: number }>; __dgObs?: PerformanceObserver; __dgTier0: string; __termpolis_world: { drawn(): { perf: { tier: string } } } }
        for (const e of (g.__dgObs ? g.__dgObs.takeRecords() : [])) g.__dgLT.push({ start: e.startTime, ms: e.duration })
        if (g.__dgObs) g.__dgObs.disconnect()
        g.__dragDiag = false
        const ms = performance.getEntriesByType('measure').filter((m) => m.startTime >= from && (m.name === 'dg:settier' || m.name === 'dg:batch-render' || m.name.startsWith('dg:st-') || m.name.startsWith('dg:fb') || m.name === 'dg:fitbuffer')).map((m) => ({ name: m.name, start: m.startTime, ms: m.duration }))
        return { progs: g.__dgProgs, lts: g.__dgLT, ms, tier0: g.__dgTier0, tier1: g.__termpolis_world.drawn().perf.tier }
      }, t0)
      const ps = r.progs as DiagProg[]
      const at = (t: number): string => (t - stepAt).toFixed(0)
      tl.push(`tier step: ${r.tier0} -> ${r.tier1}, asked at moves 15 (@0) and 30 (@${at(step2)}); programs made ${ps.filter((p) => p.op === 'made').length}, released ${ps.filter((p) => p.op === 'released').length}, builds ${ps.filter((p) => p.op === 'build').length}, freed ${ps.filter((p) => p.op === 'free').length}; up @${at(upAt)}`)
      tl.push(`tier step: setTier ${r.ms.filter((m) => m.name === 'dg:settier').map((m) => `@${at(m.start)}+${m.ms.toFixed(1)}`).join(', ') || 'none'}`)
      tl.push(`tier step: parts ${r.ms.filter((m) => m.name.startsWith('dg:st-') || (m.name.startsWith('dg:fb') && m.ms >= 1) || m.name === 'dg:fitbuffer').map((m) => `${m.name.slice(6)}@${at(m.start)}+${m.ms.toFixed(1)}`).join(', ')}`)
      const fr = r.ms.filter((m) => m.name === 'dg:batch-render')
      tl.push(`tier step: batch+render frames over 8 ms ${fr.filter((m) => m.ms > 8).map((m) => `@${at(m.start)}+${m.ms.toFixed(0)}`).join(', ') || 'none'}; worst before the steps ${Math.max(0, ...fr.filter((m) => m.start < stepAt).map((m) => m.ms)).toFixed(1)}, between ${Math.max(0, ...fr.filter((m) => m.start >= stepAt && m.start < step2).map((m) => m.ms)).toFixed(1)}, after the second ${Math.max(0, ...fr.filter((m) => m.start >= step2).map((m) => m.ms)).toFixed(1)}`)
      tl.push(`tier step: long tasks ${r.lts.map((x) => `@${at(x.start)}+${x.ms.toFixed(0)}`).join(', ') || 'none'}`)
      const made2 = ps.filter((p) => p.op === 'made' && p.t >= step2)
      tl.push(`tier step: programs made after the second step ${made2.length}, in frames ${[...new Set(made2.map((p) => at(p.t)))].join(', ') || 'none'}`)
      tl.push(...progLines(ps, stepAt))
    } catch (e) {
      tl.push(`tier step: failed ${String(e).slice(0, 300)}`)
    }
    console.log(tl.slice(0, 5).map((l) => `[drag-diag] ${l}`).join(String.fromCharCode(10)))
    fs.writeFileSync(test.info().outputPath('tier-diag.txt'), tl.join(String.fromCharCode(10)))
    }
    await closeCard()
  })

  test("a design's Build it dialog fits at every size and width", async () => {
    test.setTimeout(900_000)
    await setViewport(RUN[RUN.length - 1])
    await split(null)
    await page.getByRole('combobox', { name: 'Worlds' }).selectOption('__home')
    await expect(home()).toBeVisible()
    await click(home().getByRole('button', { name: /^Design something new/ }))
    const start = page.getByRole('dialog', { name: 'Design something new' })
    await start.getByPlaceholder('Describe the app you want…').fill('A small shop with a catalog and orders')
    await click(start.getByRole('button', { name: 'Design it' }))
    await expect(page.locator('[data-testid="world-build-it-open"]')).toBeVisible({ timeout: 60_000 })
    await checkDialog('world-build-it', 'build', () => click(page.locator('[data-testid="world-build-it-open"]')))
  })
})
