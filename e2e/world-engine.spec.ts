/**
 * Lumopolis engine e2e: the standalone dist-world/world-viewer.js bundle in a real Electron
 * window with software WebGL. Loads the fixture world, clicks a building, checks the inspector
 * card, closes it with Esc. Task 14 adds more.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { _electron as electron } from 'playwright'
import fs from 'fs'
import path from 'path'
import { e2eUserDataDir, quitApp } from './helpers/launch'
import { attachRendererLogOnFailure, recordRenderer } from './helpers/rendererLog'
import { PNG } from 'pngjs'
import { denseWorld, ensureWorldViewerBundle, WORLD_VIEWER_BUNDLE } from './helpers/world'
import { RUNG_FLOOR_PIXELS, rungPixelRatio, type Rung } from '../src/renderer/src/world/engine/qualityGovernor'
import { tierPixelRatio, type TierName } from '../src/renderer/src/world/engine/tierBudget'
import { bufferRatio } from '../src/renderer/src/world/engine/viewMath'
import { boxChange, brighterThan, CORNER_MAX_LEVELS, LIT_MARGIN, pngMetrics, type BoxChange, type PixelBox } from './worldPixels'

attachRendererLogOnFailure()

let app: ElectronApplication
let page: Page
const consoleErrors: string[] = []

test.beforeAll(async () => {
  // Rebuilt when it is missing or older than any engine/validator source, so the spec never passes against a stale bundle.
  ensureWorldViewerBundle()
  // The website loads this one file on its own: it must not import anything (Three is inlined).
  const bundle = fs.readFileSync(WORLD_VIEWER_BUNDLE, 'utf8')
  expect(bundle.match(/^\s*import\s*[\w*{"']/m), 'world-viewer.js must be standalone (no import statements)').toBeNull()
  expect(bundle.match(/(?:^|[^\w$.])import\s*\(/m), 'world-viewer.js must not import() other chunks').toBeNull()
  app = await electron.launch({
    args: [
      path.resolve('tests/e2e/fixtures/world-harness-main.cjs'),
      `--user-data-dir=${e2eUserDataDir('world-engine')}`,
      ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    ],
  })
  recordRenderer(app)
  page = await app.firstWindow()
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()) })
  page.on('pageerror', (err) => { consoleErrors.push(String(err)) })
  await page.waitForSelector('body[data-ready="1"]', { timeout: 30_000 })
})

test.afterAll(async () => {
  await quitApp(app)
})

/** The canvas's box, its view's and the window's, its drawing buffer, and what the renderer drew it at (one read). */
type Sized = {
  w: number; h: number; vw: number; vh: number; ww: number; wh: number; bw: number; bh: number
  /** The size three gave the canvas (renderer.setSize: its style), the CSS pixels the buffer is that size times the ratio of. */
  cssW: number; cssH: number
  dpr: number; tier: TierName; rung: Rung; software: boolean; cap: [number, number]
}
const sized = (): Promise<Sized> => page.locator('#view canvas').evaluate((c: HTMLCanvasElement) => {
  const r = c.getBoundingClientRect()
  const v = (c.parentElement as HTMLElement).getBoundingClientRect()
  const d = (window as unknown as { __worldTest: { drawn(): { software: boolean; perf: { tier: TierName; rung: Rung } } } }).__worldTest.drawn()
  // The GPU's largest buffer, as the renderer reads it (threeRenderer readCap): the context three made on this canvas.
  const gl = c.getContext('webgl2') as WebGL2RenderingContext
  const dims = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array
  const most = Math.min(Number(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE)), Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)))
  return {
    w: r.width, h: r.height, vw: v.width, vh: v.height, ww: window.innerWidth, wh: window.innerHeight, bw: c.width, bh: c.height,
    cssW: parseFloat(c.style.width), cssH: parseFloat(c.style.height),
    dpr: window.devicePixelRatio || 1, tier: d.perf.tier, rung: d.perf.rung, software: d.software, cap: [Math.min(most, dims[0]), Math.min(most, dims[1])] as [number, number],
  }
})
/**
 * The buffer the canvas should have at what the ladder reports (OF-35, LEAD 12-11): its tier's whole pixel ratio
 * (tierPixelRatio), the rung's share of it never under RUNG_FLOOR_PIXELS in the buffer (rungPixelRatio), kept inside the
 * GPU's largest buffer (bufferRatio); each side the CSS size times that, floored, as three sizes it.
 */
const expectedBuffer = (s: Sized): { ratio: number; bw: number; bh: number } => {
  const tierRatio = tierPixelRatio(s.tier, s.dpr, s.cssW, s.cssH, s.cap, s.software)
  const ratio = bufferRatio(rungPixelRatio(tierRatio, s.rung, s.cssW, s.cssH), s.cssW, s.cssH, s.cap)
  return { ratio, bw: Math.floor(s.cssW * ratio), bh: Math.floor(s.cssH * ratio) }
}
/** The canvas's buffer against expectedBuffer: within a pixel of it on each side, else what differs. */
const bufferMismatch = (s: Sized): string => {
  const e = expectedBuffer(s)
  return Math.abs(s.bw - e.bw) <= 1 && Math.abs(s.bh - e.bh) <= 1 ? 'fits' : `buffer ${s.bw}x${s.bh}, expected ${e.bw}x${e.bh} (ratio ${e.ratio}) at ${JSON.stringify(s)}`
}

test('draws the world on a canvas that fills its container, its buffer the ladder\'s rung share of the CSS size', async () => {
  const size = await sized()
  // #view is inset: 0, so it is the window; the canvas must fill (at least 90% of) both.
  expect(size.vw).toBeGreaterThanOrEqual(size.ww * 0.9)
  expect(size.vh).toBeGreaterThanOrEqual(size.wh * 0.9)
  expect(size.w).toBeGreaterThanOrEqual(size.vw * 0.9)
  expect(size.h).toBeGreaterThanOrEqual(size.vh * 0.9)
  // Its drawing buffer is real: the harness draws at Auto (High on a GPU, Flat in software), where the quality ladder
  // (OF-35) is on. The buffer is the rung the ladder reports' share of the tier's ratio times the CSS size (each side
  // within a pixel), and that rung is the one the buffer was drawn at: read in the same task as the buffer. (Polled: a
  // resize still settling has the buffer at the old size for BUFFER_SETTLE_MS.)
  await expect.poll(async () => bufferMismatch(await sized()), { timeout: 10_000 }).toBe('fits')
  // Never pixelated: the buffer holds RUNG_FLOOR_PIXELS pixels or more, or the tier's whole ratio's where that is less.
  const s = await sized()
  const whole = bufferRatio(tierPixelRatio(s.tier, s.dpr, s.cssW, s.cssH, s.cap, s.software), s.cssW, s.cssH, s.cap)
  expect(s.bw * s.bh, `buffer pixels at rung ${s.rung}`).toBeGreaterThanOrEqual(Math.min(RUNG_FLOOR_PIXELS, Math.floor(s.cssW * whole) * Math.floor(s.cssH * whole)))
})

test('a tier the person chose (High, the ladder off) draws at rung 0 and the tier\'s whole pixel ratio', async () => {
  try {
    await page.evaluate(() => (window as unknown as { __worldTest: { setQuality(q: string): void } }).__worldTest.setQuality('high'))
    await expect.poll(async () => {
      await page.evaluate(() => (window as unknown as { __worldTest: { requestFrame(): void } }).__worldTest.requestFrame())
      const s = await sized()
      return s.tier === 'high' && s.rung === 0 ? bufferMismatch(s) : `tier ${s.tier}, rung ${s.rung}`
    }, { timeout: 10_000 }).toBe('fits')
    // The whole ratio: no rung's share of it (rung 0's share is 1), so the buffer is the tier's ratio times the CSS size.
    const s = await sized()
    const whole = tierPixelRatio('high', s.dpr, s.cssW, s.cssH, s.cap, s.software)
    expect(Math.abs(s.bw - Math.floor(s.cssW * bufferRatio(whole, s.cssW, s.cssH, s.cap)))).toBeLessThanOrEqual(1)
  } finally {
    await page.evaluate(() => (window as unknown as { __worldTest: { setQuality(q: string): void } }).__worldTest.setQuality('auto'))
  }
})

test('clicking a building opens its card, Esc closes it', async () => {
  const card = page.locator('#card')
  await expect(card).toBeHidden()
  const pt = await page.evaluate(() => (window as unknown as { __worldTest: { project(id: string): Promise<{ x: number; y: number }> } }).__worldTest.project('b1'))
  await page.mouse.click(pt.x, pt.y)
  await expect(card).toBeVisible()
  await expect(card.locator('h3').first()).toHaveText('Desktop app')
  await page.keyboard.press('Escape')
  await expect(card).toBeHidden()
})

// Watch it grow: fixture B is fixture A plus two buildings (b3, b4).
const WORLD_A = JSON.parse(fs.readFileSync(path.resolve('tests/shared/fixtures/world.min.json'), 'utf8')) as unknown
const WORLD_B = JSON.parse(fs.readFileSync(path.resolve('tests/shared/fixtures/world.grown.json'), 'utf8')) as unknown

type Visual = { ringAngle: number; fogDrift: number; wirePulse: number; selectionRingAngle: number; discAngle: number; sweep: number; dustDrift: number }
interface Harness {
  load(doc: unknown, opts?: { animateFrom?: unknown }): void
  /** Resolves once the world last loaded is drawn: it is built off the screen, a slice at a time. */
  loaded(): Promise<void>
  requestFrame(): void
  drawn(): { changing: number; visual: Visual; hot: string[]; tier: string; slabs: number; slabLooks: Array<{ id: string; heat: number; hot: boolean; outline: boolean; fading: boolean; fog: boolean }>; frames: number; presented: number; shaderErrors: number; perf: { tier: string } }
  setQuality(q: 'high' | 'low' | 'flat' | 'auto'): void
  setWorking(on: boolean): void
  /** Asks for one more frame (a frame is drawn even where nothing moves). */
  requestFrame(): void
  project(id: string): Promise<{ x: number; y: number }>
  screenPoint(id: string): { x: number; y: number } | null
}
type HarnessWindow = { __worldTest: Harness }

/** Loads A, then B growing from A; returns how many changes were animating right after. */
async function growAtoB(): Promise<number> {
  return page.evaluate(async ([a, b]) => {
    const t = (window as unknown as HarnessWindow).__worldTest
    t.load(a)
    await t.loaded()
    t.load(b, { animateFrom: a })
    await t.loaded()
    return t.drawn().changing
  }, [WORLD_A, WORLD_B] as const)
}

test('with reduced motion a grown world appears at once and the toast says what changed', async () => {
  expect(await growAtoB()).toBe(0)
  await expect(page.locator('#view .lw-toast')).toHaveText('+2 parts')
  await expect(page.locator('#view .lw-toast')).toHaveAttribute('aria-live', 'polite')
})

test('load A, then B with 2 added: after 1 s both are visible and the toast reads +2 parts', async () => {
  await page.goto(page.url().split('?')[0] + '?motion=1')
  await page.waitForSelector('body[data-ready="1"]', { timeout: 30_000 })
  expect(await growAtoB()).toBeGreaterThanOrEqual(2) // b3 and b4 rising
  await page.waitForTimeout(1000)
  // Checked first: the toast goes about 3 s after the load, and the poll below may use up to 2 s more.
  await expect(page.locator('#view .lw-toast')).toHaveText('+2 parts')
  // The rise lasts 900 ms of wall-clock time, but frames on a busy software-GL runner can come late:
  // poll for the settled count instead of asserting it at a fixed instant.
  await expect.poll(() => page.evaluate(() => (window as unknown as HarnessWindow).__worldTest.drawn().changing), { timeout: 2000 }).toBe(0)
  for (const id of ['b3', 'b4']) {
    const point = await page.evaluate(async (bid) => {
      const t = (window as unknown as HarnessWindow).__worldTest
      await t.project(bid)
      return t.screenPoint(bid)
    }, id)
    expect(point, `${id} is drawn and in view`).not.toBeNull()
  }
})

/**
 * The motions as the last frame drew them: the four above, and the Holotable stage's (the disc's arcs, its working
 * sweep, the dust). Only those: the rest of `visual` (which line labels show, say) is layout, not motion.
 */
const readMotion = (): Promise<Visual> => page.evaluate(() => {
  const { ringAngle, fogDrift, wirePulse, selectionRingAngle, discAngle, sweep, dustDrift } = (window as unknown as HarnessWindow).__worldTest.drawn().visual
  return { ringAngle, fogDrift, wirePulse, selectionRingAngle, discAngle, sweep, dustDrift }
})

/**
 * Draws world A at High (the tier whose disc turns and whose dust drifts; software 'auto' would pick Flat) with the
 * world at work (the disc's sweep on), once its first frame is shown, and waits for a frame of it at High.
 */
async function stageAtHighWorking(): Promise<void> {
  await page.waitForSelector('body[data-ready="1"]', { timeout: 30_000 })
  await expect.poll(() => page.evaluate(() => (window as unknown as HarnessWindow).__worldTest.drawn().presented), { timeout: 30_000 }).toBeGreaterThan(0)
  await page.evaluate((a) => {
    const t = (window as unknown as HarnessWindow).__worldTest
    t.setQuality('high')
    t.setWorking(true)
    t.load(a)
  }, WORLD_A)
  await drawnAt('high')
}

/** Waits until the map draws at `tier` (the old look is drawn on until the new one's programs are built) and has drawn a frame of it. */
async function drawnAt(tier: string): Promise<void> {
  await expect.poll(() => page.evaluate(() => (window as unknown as HarnessWindow).__worldTest.drawn().perf.tier), { timeout: 30_000 }).toBe(tier)
  const before = await page.evaluate(async () => {
    const t = (window as unknown as HarnessWindow).__worldTest
    await t.loaded()
    t.requestFrame()
    return t.drawn().frames
  })
  await expect.poll(() => page.evaluate(() => (window as unknown as HarnessWindow).__worldTest.drawn().frames), { timeout: 30_000 }).toBeGreaterThan(before)
}

/**
 * Shrinks the view to 320 x 200. Drawn in software, the looping motions are held where they stand once two frames in a
 * row are dearer than their share (softwareLoopPace), and a High frame of the full 1280 x 800 view is that on a CI
 * runner (the Windows and macOS soaks of 0036771f4 held the disc, the sweep and the dust at every pass). A small view
 * costs a small share of it, so the stage's motion is judged on one, and `loopsHeld` says whether the frame held it.
 * Motion at full size on real GPU hardware is judged by the hardware proof (LOOK-E, Task 20), not here.
 */
const smallView = (): Promise<void> => page.evaluate(() => {
  const v = document.getElementById('view') as HTMLElement
  v.style.inset = 'auto'
  v.style.width = '320px'
  v.style.height = '200px'
})

/** Loads A with its first building guessed (so it is fog), selects the verified one, and reads the four motions 800 ms apart. */
async function motionTwice(): Promise<[Visual, Visual]> {
  await page.waitForSelector('body[data-ready="1"]', { timeout: 30_000 })
  const point = await page.evaluate(async (a) => {
    const t = (window as unknown as HarnessWindow).__worldTest
    const doc = JSON.parse(JSON.stringify(a)) as { buildings: Array<{ id: string; how: Array<{ state: string }>; why: Array<{ state: string }> }> }
    for (const c of [...doc.buildings[0].how, ...doc.buildings[0].why]) c.state = 'inferred'
    t.load(doc)
    return t.project('b2')
  }, WORLD_A)
  await page.mouse.click(point.x, point.y)
  await expect(page.locator('#card')).toBeVisible()
  const first = await readMotion()
  await page.waitForTimeout(800)
  return [first, await readMotion()]
}

/**
 * The whole of `drawn().visual` but its rest bookkeeping (framedAt, restAt and restHeld: frame numbers, which every frame
 * drawn moves on by design, not anything the picture shows) and loopsHeld: the software pace's hold, which follows what
 * each frame costs the GPU (softwareLoopPace: held past 125 ms twice, free again under 100 ms), not anything the picture
 * shows (reduced motion stands every looping motion still either way). G1 (48648434158, 48648426124) read it flip on a
 * runner whose frames crossed those costs between two reads.
 */
const readVisual = (): Promise<Record<string, unknown>> => page.evaluate(() => {
  const v = { ...((window as unknown as HarnessWindow).__worldTest.drawn().visual as unknown as Record<string, unknown>) }
  delete v.framedAt
  delete v.restAt
  delete v.restHeld
  delete v.loopsHeld
  return v
})

/** Frames presented so far (drawn().presented), each read asking for one more. */
const presentedNow = (): Promise<number> => page.evaluate(() => {
  const t = (window as unknown as HarnessWindow).__worldTest
  t.requestFrame()
  return t.drawn().presented
})

test('reduced motion freezes the ring, fog drift, wireframe pulse and selection ring, and every key of visual', async () => {
  const base = page.url().split('?')[0]
  await page.goto(base) // reduced motion: the harness default
  const [a] = await motionTwice()
  // Frozen is judged across frames drawn: a busy software runner may draw none in 800 ms, and with no frame drawn a
  // ring that turns reads the same twice (look A2 review N9). Two more frames are asked for and waited for.
  const drawnBefore = await presentedNow()
  await expect.poll(async () => (await presentedNow()) - drawnBefore, { message: 'two frames are drawn between the two reads', timeout: 10_000 }).toBeGreaterThanOrEqual(2)
  const b = await readMotion()
  expect(b, 'with reduced motion, nothing moves across the frames drawn').toEqual(a)
  await page.goto(base + '?motion=1')
  const [c] = await motionTwice()
  // Moving, the ring and the fog drift change from frame to frame. Drawn in software on a busy runner, no frame may be
  // drawn in the 800 ms above (the macOS soak 45830192658 read the same ring angle 800 ms apart), so the next drawn
  // frame is waited for: a frozen ring never changes, however long the wait.
  await expect.poll(async () => {
    const d = await readMotion()
    return { ring: d.ringAngle !== c.ringAngle, fog: d.fogDrift !== c.fogDrift }
  }, { message: 'with motion on, the ring turns and the fog drifts', timeout: 10_000 }).toEqual({ ring: true, fog: true })
  // The Holotable stage at High with the world at work: under reduced motion its disc, sweep and dust rest at t = 0
  // (look spec §3.4) however long it is watched. Nothing loops under reduced motion, so a frame is asked for 800 ms
  // later and waited for: the frame drawn then would move whatever was not frozen.
  await page.goto(base)
  await smallView() // the same view as the motion half below, so the two compare like with like
  await stageAtHighWorking()
  // Every key of `visual` (plan Task 18), from a framing at rest (the first framing and the names placed), so what
  // differs 800 ms on is motion and nothing else.
  await expect.poll(() => page.evaluate(() => ((window as unknown as HarnessWindow).__worldTest.drawn().visual as unknown as { framedAt: number | null }).framedAt), { message: 'the framing comes to rest', timeout: 30_000 }).not.toBeNull()
  const s1 = await readMotion()
  const all1 = await readVisual()
  const framesBefore = await page.evaluate(() => (window as unknown as HarnessWindow).__worldTest.drawn().frames)
  await page.waitForTimeout(800)
  await page.evaluate(() => { (window as unknown as HarnessWindow).__worldTest.requestFrame() })
  await expect.poll(() => page.evaluate(() => (window as unknown as HarnessWindow).__worldTest.drawn().frames), { message: 'the frame asked for is drawn', timeout: 30_000 }).toBeGreaterThan(framesBefore)
  const s2 = await readMotion()
  const AT_REST = { discAngle: 0, sweep: 0, dustDrift: 0 }
  expect({ discAngle: s1.discAngle, sweep: s1.sweep, dustDrift: s1.dustDrift }).toEqual(AT_REST)
  expect({ discAngle: s2.discAngle, sweep: s2.sweep, dustDrift: s2.dustDrift }).toEqual(AT_REST)
  expect(await readVisual(), 'with reduced motion, every key of visual is the same 800 ms and a frame later').toEqual(all1)
  await page.goto(base + '?motion=1')
  await smallView()
  await stageAtHighWorking()
  const m = await readMotion()
  // A held pace never reads as a pass or hides as a fail: the same poll asks that no frame held the motions.
  await expect.poll(async () => {
    const d = await readMotion()
    const held = await page.evaluate(() => (window as unknown as HarnessWindow).__worldTest.drawn().visual.loopsHeld)
    return { held, disc: d.discAngle !== m.discAngle, sweep: d.sweep !== m.sweep, dust: d.dustDrift !== m.dustDrift }
  }, { message: 'with motion on at High, the disc turns, the working sweep runs and the dust drifts, and no frame has held them', timeout: 10_000 }).toEqual({ held: false, disc: true, sweep: true, dust: true })
})

test('a building with live latency is drawn hot, and one without is not', async () => {
  await page.goto(page.url().split('?')[0])
  await page.waitForSelector('body[data-ready="1"]', { timeout: 30_000 })
  const hot = await page.evaluate(async (a) => {
    const t = (window as unknown as HarnessWindow).__worldTest
    const doc = JSON.parse(JSON.stringify(a)) as { layers: { live?: unknown } }
    doc.layers.live = { b2: { latencyMs: 600 } }
    t.load(doc)
    await t.loaded()
    return t.drawn().hot
  }, WORLD_A)
  expect(hot).toEqual(['b2'])
})

test('from far away a hot building makes its district slab hot', async () => {
  // The home view is the districts tier, where the buildings hide under their slabs: the slab must
  // carry its hottest building's heat (spec 5.11), as it carries planned, changed, fading and fog.
  await page.goto(page.url().split('?')[0])
  await page.waitForSelector('body[data-ready="1"]', { timeout: 30_000 })
  const looks = (): Promise<{ tier: string; slabs: number; slabLooks: Array<{ id: string; heat: number; hot: boolean; outline: boolean; fading: boolean; fog: boolean }> }> => page.evaluate(() => {
    const d = (window as unknown as HarnessWindow).__worldTest.drawn()
    return { tier: d.tier, slabs: d.slabs, slabLooks: d.slabLooks }
  })
  // Cold first: no live data, no hot slab.
  await expect.poll(async () => (await looks()).tier, { timeout: 5000 }).toBe('districts')
  expect((await looks()).slabLooks).toEqual([{ id: 'd1', heat: 0, hot: false, outline: false, fading: false, fog: false }])
  await page.evaluate(async (a) => {
    const t = (window as unknown as HarnessWindow).__worldTest
    const doc = JSON.parse(JSON.stringify(a)) as { layers: { live?: unknown } }
    doc.layers.live = { b2: { latencyMs: 600 } }
    t.load(doc)
    await t.loaded()
  }, WORLD_A)
  await expect.poll(async () => (await looks()).tier, { timeout: 5000 }).toBe('districts')
  const far = await looks()
  expect(far.slabs).toBe(1)
  expect(far.slabLooks).toHaveLength(1)
  expect(far.slabLooks[0]).toMatchObject({ id: 'd1', hot: true, outline: false, fading: false, fog: false })
  expect(far.slabLooks[0].heat).toBeGreaterThan(0)
})

test('every Holotable shader compiles', async () => {
  // Each tier draws its own share of the stage (the disc, the track, the beams, the shafts, the grade pass at High and
  // Low): every program three.js links for it is checked, and one that fails is counted (countShaderErrors).
  await page.goto(page.url().split('?')[0] + '?motion=1')
  await page.waitForSelector('body[data-ready="1"]', { timeout: 30_000 })
  await expect.poll(() => page.evaluate(() => (window as unknown as HarnessWindow).__worldTest.drawn().presented), { timeout: 30_000 }).toBeGreaterThan(0)
  for (const tier of ['high', 'low', 'flat'] as const) {
    await page.evaluate(([a, q]) => {
      const t = (window as unknown as HarnessWindow).__worldTest
      t.setQuality(q)
      t.setWorking(true)
      t.load(a)
    }, [WORLD_A, tier] as const)
    await drawnAt(tier) // its programs are compiled, linked and used by then
    expect(await page.evaluate(() => (window as unknown as HarnessWindow).__worldTest.drawn().shaderErrors), `shader errors at ${tier}`).toBe(0)
  }
})

/**
 * The signoff's condition on the Flat MAX blend (WP-LOOK-B Task 12, fix round 1): at Flat each slab keeps the brightest
 * layer under it, so a dimmed slab over its brighter plate is lost to the plate, and a fogged or a fading district must
 * still read differently from a lit one through its plate or its slab's outline. On this harness (software GL, reduced
 * motion, the camera locked to one view framing both districts), world.min split into two districts of one building each (twoDistricts), at
 * Flat with the first lit, fogged (every claim of its building guessed at) and fading (a shown proposal takes its
 * building away), each against the lit one, the second district left as it is:
 * - with the slabs as they are, and with every slab drawn as dim as a dimmed one (?slabgain=SLAB_DIM, read back as the
 *   gain the drawn slab materials use), the case the ruling is about, where the plate outshines the slab;
 * - inside the first district's box on screen (drawn().districtBoxes: its plate's halo up to its slab's outline) each
 *   look changes at least FLAT_MIN_INSIDE of the pixels visibly, and the fading one is dimmer there;
 * - outside it at most FLAT_MAX_OUTSIDE change, and inside the second district's box as little, the lit shot drawing
 *   that district there (FLAT_MIN_OTHER): a look drawn on every district fails here; two shots of the same lit world do not differ inside the first box;
 * - what the second district draws there is its own, told layer by layer against the same view without that layer:
 *   without its slab's fill (?slabgain=0, every slab's body at no gain) its box changes by at least FLAT_MIN_BODY, the
 *   first district's box by at least FLAT_MIN_BODY_FIRST (that shot takes the first district's fill away too) and
 *   nothing outside the two boxes does; without its plate, its slab's outline and its ring (?hidedistrict=d2,
 *   RendererOptions.hideDistricts, test only) its box changes by at least FLAT_MIN_PLATE and nothing outside it does,
 *   the first district's box included. A build that drops either layer of that district fails that layer's check only;
 * - each shot is of a frame drawn with the camera the renderer recorded as it presented it (drawn().shown, recorded
 *   only under the harness's test-only recordShown): every frame from the read before the shot to the read after it
 *   was drawn with the same matrices, that camera is the locked one, and every shot of a mode is drawn with the lit
 *   shot's view and projection;
 * - each box lies in the shot, covers under FLAT_MAX_BOX_SHARE of it and the two do not overlap, so "outside" is most of the map;
 * - the slabs blend by MAX (drawn().slabBlend), not the additive fallback.
 * The unit check of the drawn state is threeRenderer.scene's "at Flat a fogged and a fading district still read
 * differently".
 */
const THEMES_SRC = fs.readFileSync(path.resolve('src/renderer/src/world/engine/themes.ts'), 'utf8')
/** A dimmed slab's fill (themes.ts SLAB_DIM), read from the source: the spec runs in Node and does not load Three. */
const SLAB_DIM = Number(/export const SLAB_DIM = ([\d.]+)/.exec(THEMES_SRC)?.[1])
/** The slabs' gain at Flat with MAX (themes.ts SLAB_GAIN.flat), read the same way. */
const SLAB_GAIN_FLAT = Number(/export const SLAB_GAIN = \{ bloomed: [\d.]+, flat: ([\d.]+)/.exec(THEMES_SRC)?.[1])
/** Their cut gain at Flat where they can only add (themes.ts SLAB_GAIN.flatAdded). */
const SLAB_GAIN_ADDED = Number(/export const SLAB_GAIN = \{ bloomed: [\d.]+, flat: [\d.]+, flatAdded: ([\d.]+)/.exec(THEMES_SRC)?.[1])
/**
 * Measured on ubuntu-24.04 with world.min's one district (soak 46349229054): a healthy build changes 31.6 to 33.7% of
 * the box's pixels with the slabs full and 21.3 to 26.5% with them dimmed; with the plate and the outline taken away
 * (soak 46349231713) the dimmed looks change only 1.85 to 1.89%. 6% sits about 3.5x under the healthy floor and 3.2x
 * over the sabotaged ceiling. Outside the box every healthy and sabotaged shot changed 0 pixels; 0.1% leaves room for
 * antialiasing noise and still catches a look that leaks across the map. On the two-district fixture, framed as locked
 * (soak 46360677604), the first district's looks change 28.0 to 30.2% full and 20.3 to 25.0% dimmed; every look leaves
 * the outside and the second district's box unchanged (0 pixels).
 */
const FLAT_MIN_INSIDE = 0.06
const FLAT_MAX_OUTSIDE = 0.001
/** The most of the shot a district's box may cover (one district of world.min covered 11%). */
const FLAT_MAX_BOX_SHARE = 0.5
/**
 * The least share of the second district's box drawn FLAT_OTHER_MARGIN over the lit shot's background in the lit shot, so
 * its staying unchanged is not an empty box staying empty. The world's floor disc under both districts lies under the
 * margin's reach mostly (a margin of LIT_MARGIN let the disc alone fill 41% of a box). Measured on ubuntu-24.04: 31.1%
 * with the slabs full and 15.3% dimmed (soak 46360677604); with a sabotage that drew neither the second district's plate
 * nor any of its slab, 5.7% (soak 46360680818). 10% sits 1.5x under the healthy least and 1.8x over the sabotaged. At
 * the final floors it was 31.1 / 15.3% on Ubuntu (soak 46485664779), 32.1 / 17.3% on Windows (46485670696) and 32.4 /
 * 17.6% on macOS (46485678336). It is a floor, not the gate: a harness that ignores ?hidedistrict still passes it, and
 * only FLAT_MIN_PLATE fails then (0% full and dimmed, sabotage soak 46461548424; FLAT_MIN_BODY does not read
 * ?hidedistrict and passes). With that district's plate and outline never drawn and its slab kept (sabotage soak
 * 46461573837) it holds full (26.4%) and fails dimmed (6.2%), as the dim fill alone is left in the box then.
 */
const FLAT_MIN_OTHER = 0.1
const FLAT_OTHER_MARGIN = 64
/**
 * The least share of the second district's box that changes between the lit shot and the same view drawn with every
 * slab's fill at no gain (?slabgain=0): what that district's slab body puts on screen there. Measured healthy, full /
 * dimmed, at these floors: 19.3 / 11.74% on Ubuntu (soak 46485664779), 18.87 / 11.33% on Windows (46485670696) and
 * 18.84 / 11.29% on macOS (46485678336); the floors sit 2.09x and 2.05x under the least. With that district's slab
 * drawn at no size, its plate and outline kept (sabotage soak 46461563390, at these floors), 0 / 0%: this check fails
 * and FLAT_MIN_PLATE does not (32.1 / 32.1%).
 */
const FLAT_MIN_BODY = { full: 0.09, dimmed: 0.055 }
/**
 * The least share of the first district's box that changes against the same ?slabgain=0 view: its own slab's fill,
 * which that shot takes away from every district, so the body differential reads both districts' fill where each
 * stands. Measured healthy, full / dimmed: 16.22 / 8.39% on Ubuntu (soak 46485664779), 15.84 / 7.82% on Windows
 * (46485670696) and 15.67 / 7.76% on macOS (46485678336); the floors sit about 2x under the least.
 */
const FLAT_MIN_BODY_FIRST = { full: 0.078, dimmed: 0.038 }
/**
 * The least share of the second district's box that changes between the lit shot and the same view drawn with that
 * district's plate, slab outline and ring left out (?hidedistrict=d2, RendererOptions.hideDistricts, test only), its
 * fill drawn: what those put on screen there. Measured healthy, full / dimmed, at these floors: 24.1 / 31.97% on
 * Ubuntu (soak 46485664779), 24.48 / 31.79% on Windows (46485670696) and 24.5 / 31.77% on macOS (46485678336); the
 * floors sit 2.01x and 2.12x under the least. With that district's plate and outline never drawn, its slab kept
 * (sabotage soak 46461573837, at these floors), 0 / 0%: this check fails, FLAT_MIN_BODY does not (20.67 / 14.11%),
 * and FLAT_MIN_OTHER fails dimmed. With a harness that ignores ?hidedistrict (46461548424), this check alone fails.
 */
const FLAT_MIN_PLATE = { full: 0.12, dimmed: 0.15 }
/** How far apart the two districts' buildings stand, and how much farther back than home the locked view is (both boxes lie in the shot, each about 3.5% of it). */
const TWO_APART = 40
const FLAT_FRAME_BACK = 1.8
/**
 * The white-out budget of the Flat slabs (look spec §3.3): with MAX, the worst case over every world, theme and tier is
 * 0.197% white, and the additive fallback (a WebGL 1 context with no EXT_blend_minmax) is held to the same.
 */
const FLAT_WHITE_BUDGET = 0.00197
/**
 * The least share of a nearer view of the dense district drawn over the background (LIT_MARGIN over the home view's
 * background): the white budget means nothing if the floors are not drawn. Measured in soak 46349229054: 40.5 to 81.8%
 * on the fallback and 68.4 to 99.9% with MAX; 10% sits 4x under the least.
 */
const FLAT_MIN_DRAWN = 0.1
/** With every slab at this many times its gain the fallback must white out: the control that shows the budget can fail. */
const FLAT_CONTROL_GAIN = 10
const FLAT_SHOTS = path.resolve('test-results/world-engine')
/** The dense view nearest in and lowest (0.35 of the home distance, 0.3 of its height), which the floors tier draws. */
const FLOORS_VIEW = 'x0.35-lift0.3'

type Cam = { pos: [number, number, number]; target: [number, number, number] }
/** The camera a presented frame was drawn with (drawn().shown): its frame number, pose, transform and projection. */
type Shown = Cam & { presented: number; since: number; view: number[]; projection: number[] }
interface FlatHarness {
  load(doc: unknown): void
  loaded(): Promise<void>
  setQuality(q: 'flat'): void
  setLayers(l: { proposal: string | null }): void
  requestFrame(): void
  cameraState(): Cam | null
  setCamera(s: Cam): Promise<void> | void
  drawn(): {
    tier: string; presented: number; changing: number; shaderErrors: number; perf: { tier: string }; layers: { proposal: string | null }
    slabBlend: string[]; slabGain: number[]; slabs: number; boxes: number
    districtBoxes: Array<{ id: string; box: readonly [number, number, number, number] | null }>
    slabLooks: Array<{ id: string; fog: boolean; fading: boolean }>
    shown: Shown | null
  }
}
type FlatWindow = { __worldTest: FlatHarness; __errors: string[] }
type FlatShot = {
  buf: Buffer; width: number; height: number; tier: string; blend: string[]; gain: number[]; slabs: number; floorBoxes: number
  boxes: Record<string, PixelBox | null>; looks: Array<{ id: string; fog: boolean; fading: boolean }>; shown: Shown
}
type FlatDoc = {
  districts: Array<{ id: string; name: string; hue: number; members: string[] }>
  buildings: Array<{ id: string; districtId: string; how: Array<{ state: string }>; why: Array<{ state: string }> }>
  edges: unknown[]; tours: unknown[]; layout: { positions: Record<string, [number, number, number]> }; layers: { plan: unknown[] }
}

/**
 * world.min with each of its two buildings in a district of its own, 40 apart (the far one moved), with no conduit or
 * tour between them: the Flat check changes the first district's look and holds the second to stay as it was.
 */
function twoDistricts(): FlatDoc {
  const w = structuredClone(WORLD_A) as unknown as FlatDoc
  const d = w.districts[0]
  w.districts = [{ ...d, id: 'd1', members: ['b1'] }, { ...d, id: 'd2', name: 'Memory', hue: 150, members: ['b2'] }]
  for (const b of w.buildings) b.districtId = b.id === 'b1' ? 'd1' : 'd2'
  w.layout.positions.b2 = [TWO_APART, 0, 0]
  w.edges = []
  w.tours = []
  return w
}

/** Opens the harness with `query`, its first frame shown. */
async function openFlat(query: string): Promise<void> {
  await page.goto(page.url().split('?')[0] + query)
  await page.waitForSelector('body[data-ready="1"]', { timeout: 30_000 })
  await expect.poll(() => page.evaluate(() => (window as unknown as FlatWindow).__worldTest.drawn().presented), { timeout: 30_000 }).toBeGreaterThan(0)
}

/**
 * The canvas at Flat with `doc` loaded, `proposal` shown and the camera at `cam` (or where the load leaves it), the
 * overlays hidden: once nothing moves, a frame is asked for and the shot is taken after it is presented (`presented`,
 * read before the ask, advances only once a frame is drawn without throwing). The shot is of a frame drawn with `cam`:
 * the renderer records the camera of every frame it presents (drawn().shown, the harness's recordShown, test only; the
 * unit test pins that each presented frame is recorded), the run of frames drawn with the same matrices that the last
 * one before the read after the shot ends began at or before the frame read before it, the camera then and after is
 * the same, and it is `cam`. No error and no failed shader since.
 */
async function flatShot(file: string, doc: unknown, proposal: string | null, cam: Cam | null): Promise<FlatShot> {
  const t0 = await page.evaluate(() => {
    const w = window as unknown as FlatWindow
    return { errors: w.__errors.length, shader: w.__worldTest.drawn().shaderErrors }
  })
  await page.evaluate(async ([d, p, c]) => {
    const t = (window as unknown as FlatWindow).__worldTest
    t.setQuality('flat')
    t.load(d)
    t.setLayers({ proposal: p })
    await t.loaded()
    if (c) await t.setCamera(c)
  }, [doc, proposal, cam] as const)
  await expect.poll(() => page.evaluate(() => {
    const d = (window as unknown as FlatWindow).__worldTest.drawn()
    return `${d.perf.tier} ${d.layers.proposal} ${d.changing}`
  }), { timeout: 30_000 }).toBe(`flat ${proposal} 0`)
  const style = await page.addStyleTag({ content: '#view *:not(canvas) { visibility: hidden !important } #view canvas { visibility: visible !important }' })
  const before = await page.evaluate(() => {
    const t = (window as unknown as FlatWindow).__worldTest
    const n = t.drawn().presented
    t.requestFrame()
    return n
  })
  await expect.poll(() => page.evaluate(() => (window as unknown as FlatWindow).__worldTest.drawn().presented), { message: `${file}: the frame asked for is presented`, timeout: 30_000 }).toBeGreaterThan(before)
  // The camera the last presented frame was drawn with, as the renderer recorded it then, and that frame's number.
  const atShot = await page.evaluate(() => {
    const d = (window as unknown as FlatWindow).__worldTest.drawn()
    return { presented: d.presented, shown: d.shown }
  })
  const buf = await page.locator('#view canvas').screenshot({ path: path.join(FLAT_SHOTS, file) })
  await style.evaluate((el) => el.remove())
  const after = await page.evaluate(() => {
    const w = window as unknown as FlatWindow
    const d = w.__worldTest.drawn()
    const c = (document.querySelector('#view canvas') as HTMLCanvasElement).getBoundingClientRect()
    return { errors: w.__errors.length, shader: d.shaderErrors, tier: d.tier, blend: d.slabBlend, gain: d.slabGain, slabs: d.slabs, floorBoxes: d.boxes, boxes: d.districtBoxes, looks: d.slabLooks, cssW: c.width, presented: d.presented, shown: d.shown }
  })
  expect({ errors: after.errors, shader: after.shader }, `${file}: no error and no failed shader since`).toEqual(t0)
  // The shot is of a frame presented from the record to the read after it (frames may go on being presented while it
  // is taken), and every one of them was drawn with the recorded camera: the run of frames with the same matrices that
  // the last one ends began at or before the recorded frame, and the last one's camera is the recorded one.
  expect(atShot.presented, `${file}: the frame asked for is presented`).toBeGreaterThan(before)
  expect(after.shown?.since, `${file}: every frame since the record was drawn with its camera`).toBeLessThanOrEqual(atShot.presented)
  const { presented: _p, since: _s, ...camAtShot } = atShot.shown as Shown
  const { presented: _q, since: _t, ...camAfter } = after.shown as Shown
  expect(camAfter, `${file}: the last frame's camera is the recorded one`).toEqual(camAtShot)
  const shown = after.shown as Shown
  if (cam) {
    // Where the camera stood for the frame the shot shows, to a micron (the controls' round trip may move the last bit
    // of a coordinate), as the renderer recorded it while presenting that frame.
    const off = Math.max(...[0, 1, 2].flatMap((i) => [Math.abs(shown.pos[i] - cam.pos[i]), Math.abs(shown.target[i] - cam.target[i])]))
    expect(off, `${file}: the presented frame's camera is locked (${JSON.stringify({ pos: shown.pos, target: shown.target })})`).toBeLessThan(1e-6)
  }
  // The boxes are in the canvas's CSS pixels: scaled to the shot's, and padded by 2 px for the outline's antialiasing.
  const png = PNG.sync.read(buf)
  const k = png.width / after.cssW
  const boxes: Record<string, PixelBox | null> = {}
  for (const { id, box: b } of after.boxes) boxes[id] = b === null ? null : [b[0] * k - 2, b[1] * k - 2, b[2] * k + 2, b[3] * k + 2]
  return { buf, width: png.width, height: png.height, tier: after.tier, blend: after.blend, gain: after.gain, slabs: after.slabs, floorBoxes: after.floorBoxes, boxes, looks: after.looks, shown }
}

/** How far apart two matrices' elements lie at most (a 16-element column-order matrix each). */
const matrixOff = (a: readonly number[], b: readonly number[]): number => (a.length !== b.length ? Infinity : Math.max(...a.map((v, i) => Math.abs(v - b[i]))))

/** The share of the pixels outside every one of `boxes` (clamped to the shot) that changed visibly between `a` and `b`. */
function changedOutside(a: Buffer, b: Buffer, boxes: readonly PixelBox[]): number {
  const pa = PNG.sync.read(a)
  const pb = PNG.sync.read(b)
  if (pa.width !== pb.width || pa.height !== pb.height) throw new Error(`shots differ in size: ${pa.width}x${pa.height} and ${pb.width}x${pb.height}`)
  const inBox = (px: number, py: number): boolean => boxes.some((bx) => px >= Math.floor(bx[0]) && px < Math.ceil(bx[2]) && py >= Math.floor(bx[1]) && py < Math.ceil(bx[3]))
  let n = 0
  let changed = 0
  for (let py = 0; py < pa.height; py++) {
    for (let px = 0; px < pa.width; px++) {
      if (inBox(px, py)) continue
      n++
      const i = (py * pa.width + px) * 4
      if (Math.max(Math.abs(pa.data[i] - pb.data[i]), Math.abs(pa.data[i + 1] - pb.data[i + 1]), Math.abs(pa.data[i + 2] - pb.data[i + 2])) > CORNER_MAX_LEVELS) changed++
    }
  }
  return n === 0 ? 0 : changed / n
}

/** The share of shot `s` that box `b` covers, clamped to the shot. */
const boxShare = (s: FlatShot, b: PixelBox): number =>
  (Math.max(0, Math.min(s.width, b[2]) - Math.max(0, b[0])) * Math.max(0, Math.min(s.height, b[3]) - Math.max(0, b[1]))) / (s.width * s.height)
/** The share of box `b` of PNG shot `buf` (clamped to it) brighter than luminance `y`. */
function drawnIn(buf: Buffer, b: PixelBox, y: number): number {
  const png = PNG.sync.read(buf)
  const [x0, y0] = [Math.max(0, Math.floor(b[0])), Math.max(0, Math.floor(b[1]))]
  const [x1, y1] = [Math.min(png.width, Math.ceil(b[2])), Math.min(png.height, Math.ceil(b[3]))]
  let over = 0
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const i = (py * png.width + px) * 4
      if (0.2126 * png.data[i] + 0.7152 * png.data[i + 1] + 0.0722 * png.data[i + 2] > y) over++
    }
  }
  return over / Math.max(1, (x1 - x0) * (y1 - y0))
}
const apart = (a: PixelBox, b: PixelBox): boolean => a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1]

test.describe.serial("at Flat a district's look reads through its plate and outline", () => {
  const measured: Record<string, unknown> = {}
  const note = (key: string, value: unknown): void => {
    measured[key] = value
    test.info().annotations.push({ type: key, description: JSON.stringify(value) })
  }
  test.afterAll(() => {
    fs.mkdirSync(FLAT_SHOTS, { recursive: true })
    fs.writeFileSync(path.join(FLAT_SHOTS, 'flat-measured.json'), JSON.stringify(measured, null, 2))
    console.log('[flat-measured]', JSON.stringify(measured))
  })

  test("a fogged and a fading district read differently from a lit one inside its box and leave the other district as it was, with the slabs full or dimmed", async () => {
    const lit = twoDistricts()
    const fogged = structuredClone(lit)
    for (const b of fogged.buildings) if (b.districtId === 'd1') for (const c of [...b.how, ...b.why]) c.state = 'inferred'
    const fading = structuredClone(lit)
    fading.layers.plan = [{ id: 'trim', title: 'Trim the core', summary: [], buildings: [], edges: [], removes: ['b1'] }]
    const r4 = (c: BoxChange): BoxChange => ({ inside: +c.inside.toFixed(4), outside: +c.outside.toFixed(5), meanA: +c.meanA.toFixed(2), meanB: +c.meanB.toFixed(2) })
    const looksOf = (s: FlatShot): Record<string, string> => Object.fromEntries(s.looks.map((x) => [x.id, x.fading ? 'fading' : x.fog ? 'fog' : 'lit']))

    let cam: Cam | null = null
    type Row = { mode: 'full' | 'dimmed'; fogged: BoxChange; fading: BoxChange; again: BoxChange; otherDrawn: number; body: BoxChange; bodyFirst: number; bodyOutside: number; otherHidden: BoxChange; firstHidden: number; otherFogged: number; otherFading: number; otherAgain: number }
    const results: Row[] = []
    expect(SLAB_DIM, 'SLAB_DIM is read from themes.ts').toBeGreaterThan(0)
    expect(SLAB_GAIN_FLAT, 'SLAB_GAIN.flat is read from themes.ts').toBeGreaterThan(0)
    let noBody: FlatShot | null = null
    for (const mode of [{ name: 'full' as const, query: '', gain: SLAB_GAIN_FLAT }, { name: 'dimmed' as const, query: `?slabgain=${SLAB_DIM}`, gain: SLAB_GAIN_FLAT * SLAB_DIM }]) {
      await openFlat(mode.query)
      if (cam === null) {
        await flatShot('flat-settle.png', lit, null, null)
        const home = await page.evaluate(() => (window as unknown as FlatWindow).__worldTest.cameraState())
        expect(home, 'the home view has a camera').not.toBeNull()
        // The home view keeps the first district near the middle and cuts the second at the edge: the view locked looks at
        // the point between the two from the home view's direction, FLAT_FRAME_BACK times as far, so both lie in the shot.
        const h = home as Cam
        const mid: [number, number, number] = [TWO_APART / 2, h.target[1], 0]
        cam = { pos: [0, 1, 2].map((i) => mid[i] + (h.pos[i] - h.target[i]) * FLAT_FRAME_BACK) as [number, number, number], target: mid }
      }
      const shots = {
        lit: await flatShot(`flat-${mode.name}-lit.png`, lit, null, cam),
        fogged: await flatShot(`flat-${mode.name}-fogged.png`, fogged, null, cam),
        fading: await flatShot(`flat-${mode.name}-fading.png`, fading, 'trim', cam),
        again: await flatShot(`flat-${mode.name}-lit-again.png`, lit, null, cam),
      }
      for (const [k, v] of Object.entries(shots)) {
        expect(v.tier, `${mode.name} ${k}: from far away`).toBe('districts')
        expect(v.blend, `${mode.name} ${k}: the slabs blend by MAX`).toEqual(['max'])
        expect(v.gain, `${mode.name} ${k}: the slabs draw on one gain`).toHaveLength(1)
        expect(v.gain[0], `${mode.name} ${k}: the gain the drawn slabs use`).toBeCloseTo(mode.gain, 6)
        expect(Object.keys(v.boxes).sort(), `${mode.name} ${k}: both districts have a box`).toEqual(['d1', 'd2'])
        expect(v.boxes, `${mode.name} ${k}: the same boxes as lit`).toEqual(shots.lit.boxes)
      }
      expect(shots.lit.boxes.d1, `${mode.name}: the first district's box is on screen`).not.toBeNull()
      expect(shots.lit.boxes.d2, `${mode.name}: the second district's box is on screen`).not.toBeNull()
      const box = shots.lit.boxes.d1 as PixelBox
      const other = shots.lit.boxes.d2 as PixelBox
      // The same lit view with the second district's plate, slab outline and ring left out (its fill and everything
      // else drawn as it is).
      await openFlat(`${mode.query === '' ? '?' : `${mode.query}&`}hidedistrict=d2`)
      const noD2 = await flatShot(`flat-${mode.name}-no-d2.png`, lit, null, cam)
      // And, once, the same lit view with every slab's fill at no gain (the plates and outlines as they are).
      if (noBody === null) {
        await openFlat('?slabgain=0')
        noBody = await flatShot('flat-no-body.png', lit, null, cam)
      }
      for (const [k, v, gain] of [['no-d2', noD2, mode.gain], ['no-body', noBody, 0]] as const) {
        expect(v.tier, `${mode.name} ${k}: from far away`).toBe('districts')
        expect(v.gain, `${mode.name} ${k}: the slabs draw on one gain`).toHaveLength(1)
        expect(v.gain[0], `${mode.name} ${k}: the gain the drawn slabs use`).toBeCloseTo(gain, 6)
        expect(v.boxes, `${mode.name} ${k}: the same boxes as lit`).toEqual(shots.lit.boxes)
        expect.soft(looksOf(v), `${mode.name} ${k}: both districts keep their looks`).toEqual({ d1: 'lit', d2: 'lit' })
      }
      // Every slab's fill is drawn in each: the hidden district loses its plate, outline and ring, not its body.
      expect.soft([shots.lit.slabs, noD2.slabs, noBody.slabs], `${mode.name}: slabs drawn lit, without the second district's plate and outline, and at no gain`).toEqual([2, 2, 2])
      // Every shot compared is drawn with the lit shot's view and projection.
      const compared: Array<[string, FlatShot]> = [...Object.entries(shots), ['no-d2', noD2], ['no-body', noBody]]
      for (const [k, v] of compared) {
        expect(matrixOff(v.shown.view, shots.lit.shown.view), `${mode.name} ${k}: the lit shot's camera transform`).toBeLessThan(1e-6)
        expect(matrixOff(v.shown.projection, shots.lit.shown.projection), `${mode.name} ${k}: the lit shot's projection`).toBeLessThan(1e-9)
      }
      expect(apart(box, other), `${mode.name}: the two boxes do not overlap`).toBe(true)
      for (const [id, b] of [['d1', box], ['d2', other]] as const) {
        expect(b[0] >= 0 && b[1] >= 0 && b[2] <= shots.lit.width && b[3] <= shots.lit.height, `${mode.name}: ${id}'s box ${b.map(Math.round).join(',')} lies in the shot`).toBe(true)
      }
      expect.soft([shots.lit, shots.fogged, shots.fading].map(looksOf), `${mode.name}: the slabs' looks`)
        .toEqual([{ d1: 'lit', d2: 'lit' }, { d1: 'fog', d2: 'lit' }, { d1: 'fading', d2: 'lit' }])
      const row: Row = {
        mode: mode.name,
        fogged: r4(boxChange(shots.lit.buf, shots.fogged.buf, box)),
        fading: r4(boxChange(shots.lit.buf, shots.fading.buf, box)),
        again: r4(boxChange(shots.lit.buf, shots.again.buf, box)),
        otherDrawn: +drawnIn(shots.lit.buf, other, pngMetrics(shots.lit.buf).bgY + FLAT_OTHER_MARGIN).toFixed(4),
        body: r4(boxChange(shots.lit.buf, noBody.buf, other)),
        bodyFirst: +boxChange(shots.lit.buf, noBody.buf, box).inside.toFixed(5),
        bodyOutside: +changedOutside(shots.lit.buf, noBody.buf, [box, other]).toFixed(5),
        otherHidden: r4(boxChange(shots.lit.buf, noD2.buf, other)),
        firstHidden: +boxChange(shots.lit.buf, noD2.buf, box).inside.toFixed(5),
        otherFogged: +boxChange(shots.lit.buf, shots.fogged.buf, other).inside.toFixed(5),
        otherFading: +boxChange(shots.lit.buf, shots.fading.buf, other).inside.toFixed(5),
        otherAgain: +boxChange(shots.lit.buf, shots.again.buf, other).inside.toFixed(5),
      }
      const shares = { d1: +boxShare(shots.lit, box).toFixed(4), d2: +boxShare(shots.lit, other).toFixed(4) }
      note(`flat-${mode.name}`, { gain: shots.lit.gain, box: box.map((v) => Math.round(v)), other: other.map((v) => Math.round(v)), shares, ...row })
      for (const [id, share] of Object.entries(shares)) expect.soft(share, `${mode.name}: ${id}'s box share of the shot`).toBeLessThan(FLAT_MAX_BOX_SHARE)
      results.push(row)
    }
    for (const r of results) {
      expect.soft(r.fogged.inside, `${r.mode}: fogged against lit, changed share inside the district's box`).toBeGreaterThanOrEqual(FLAT_MIN_INSIDE)
      expect.soft(r.fading.inside, `${r.mode}: fading against lit, changed share inside the district's box`).toBeGreaterThanOrEqual(FLAT_MIN_INSIDE)
      expect.soft(r.fading.meanB, `${r.mode}: the fading district is dimmer than the lit one`).toBeLessThan(r.fading.meanA)
      for (const k of ['fogged', 'fading', 'again'] as const) expect.soft(r[k].outside, `${r.mode}: ${k} against lit, changed share outside the box`).toBeLessThanOrEqual(FLAT_MAX_OUTSIDE)
      // The second district is drawn in its box, so its staying unchanged is not an empty box staying empty.
      expect.soft(r.otherDrawn, `${r.mode}: share of the second district's box drawn over the background`).toBeGreaterThanOrEqual(FLAT_MIN_OTHER)
      // And it is the second district's slab body drawn there: without the slabs' fill that box changes, and nothing
      // outside the two boxes does (the first district's body is in its own box, and changes there).
      expect.soft(r.body.inside, `${r.mode}: lit against no-body, changed share inside the second district's box (its slab's fill)`).toBeGreaterThanOrEqual(FLAT_MIN_BODY[r.mode])
      expect.soft(r.bodyFirst, `${r.mode}: lit against no-body, changed share inside the first district's box (its slab's fill)`).toBeGreaterThanOrEqual(FLAT_MIN_BODY_FIRST[r.mode])
      expect.soft(r.bodyOutside, `${r.mode}: lit against no-body, changed share outside both boxes`).toBeLessThanOrEqual(FLAT_MAX_OUTSIDE)
      // And its plate, slab outline and ring: without them that box changes, and nothing else does.
      expect.soft(r.otherHidden.inside, `${r.mode}: lit against no-d2, changed share inside the second district's box (its plate and outline)`).toBeGreaterThanOrEqual(FLAT_MIN_PLATE[r.mode])
      expect.soft(r.otherHidden.outside, `${r.mode}: lit against no-d2, changed share outside the second district's box`).toBeLessThanOrEqual(FLAT_MAX_OUTSIDE)
      expect.soft(r.firstHidden, `${r.mode}: lit against no-d2, changed share inside the first district's box`).toBeLessThanOrEqual(FLAT_MAX_OUTSIDE)
      for (const k of ['otherFogged', 'otherFading', 'otherAgain'] as const) expect.soft(r[k], `${r.mode}: ${k}, changed share inside the second district's box`).toBeLessThanOrEqual(FLAT_MAX_OUTSIDE)
      expect.soft(r.again.inside, `${r.mode}: the same lit district twice, changed share inside`).toBe(0)
    }
  })

  test('on a GPU with no MAX blend the Flat slabs add, and a dense district stays under the white-out budget', async () => {
    const dense = denseWorld()
    type Row = { blend: string; view: string; tier: string; gain: number[]; slabs: number; boxes: number; white: number; drawn: number; mean: number }
    const rows: Row[] = []
    const control: Row[] = []
    const modes = [
      { name: 'max', query: '', blend: ['max'], gain: SLAB_GAIN_FLAT, out: rows },
      { name: 'add', query: '?nomax=1', blend: ['add'], gain: SLAB_GAIN_ADDED, out: rows },
      { name: `add-gain${FLAT_CONTROL_GAIN}`, query: `?nomax=1&slabgain=${FLAT_CONTROL_GAIN}`, blend: ['add'], gain: SLAB_GAIN_ADDED * FLAT_CONTROL_GAIN, out: control },
    ]
    expect(SLAB_GAIN_ADDED, 'SLAB_GAIN.flatAdded is read from themes.ts').toBeGreaterThan(0)
    for (const mode of modes) {
      await openFlat(mode.query)
      const home = await flatShot(`dense-${mode.name}-home.png`, dense, null, null)
      const cam = await page.evaluate(() => (window as unknown as FlatWindow).__worldTest.cameraState()) as Cam
      // The home view is mostly background: its most common luminance is the background the nearer views are drawn over.
      const bgY = pngMetrics(home.buf).bgY
      const at = (k: number, lift: number): Cam => {
        const d = cam.pos.map((v, i) => (v - cam.target[i]) * k) as [number, number, number]
        d[1] *= lift
        return { pos: [cam.target[0] + d[0], cam.target[1] + d[1], cam.target[2] + d[2]], target: cam.target }
      }
      const views: Array<{ view: string; cam: Cam }> = [{ view: 'home', cam }]
      for (const [k, lift] of [[0.6, 1], [0.35, 1], [0.6, 0.45], [0.35, 0.3]] as const) views.push({ view: `x${k}-lift${lift}`, cam: at(k, lift) })
      for (const v of views) {
        const s = v.view === 'home' ? home : await flatShot(`dense-${mode.name}-${v.view}.png`, dense, null, v.cam)
        expect(s.blend, `${mode.name} ${v.view}: the slab blend`).toEqual(mode.blend)
        expect(s.gain, `${mode.name} ${v.view}: the slabs draw on one gain`).toHaveLength(1)
        expect(s.gain[0], `${mode.name} ${v.view}: the gain the drawn slabs use`).toBeCloseTo(mode.gain, 6)
        const m = pngMetrics(s.buf)
        mode.out.push({ blend: mode.name, view: v.view, tier: s.tier, gain: s.gain, slabs: s.slabs, boxes: s.floorBoxes, white: +m.white.toFixed(5), drawn: +brighterThan(s.buf, bgY + LIT_MARGIN).toFixed(4), mean: +m.mean.toFixed(2) })
      }
    }
    note('dense-white', rows)
    note('dense-control', control)
    await openFlat('')
    for (const r of rows) {
      expect.soft(r.white, `${r.blend} ${r.view} (${r.tier}): white share`).toBeLessThanOrEqual(FLAT_WHITE_BUDGET)
      if (r.view === 'home') {
        expect.soft(r.tier, `${r.blend} home: the whole district from far away`).toBe('districts')
        expect.soft(r.slabs, `${r.blend} home: its slab is drawn`).toBeGreaterThan(0)
      } else {
        expect.soft(r.drawn, `${r.blend} ${r.view} (${r.tier}): share drawn over the background`).toBeGreaterThanOrEqual(FLAT_MIN_DRAWN)
        // Below the districts tier the boxes are the buildings' blocks, and at the floors tier their floors (batching's partDrawn).
        if (r.tier !== 'districts') expect.soft(r.boxes, `${r.blend} ${r.view} (${r.tier}): boxes drawn`).toBeGreaterThan(0)
      }
    }
    for (const blend of ['max', 'add']) {
      const near = rows.find((r) => r.blend === blend && r.view === FLOORS_VIEW)
      expect.soft(near?.tier, `${blend} ${FLOORS_VIEW}: the nearest view is at the floors tier`).toBe('floors')
      expect.soft(near?.boxes, `${blend} ${FLOORS_VIEW}: floors drawn at the floors tier`).toBeGreaterThan(0)
    }
    expect.soft(rows.some((r) => r.blend === 'add' && r.tier === 'districts' && r.slabs > 0), 'a fallback view from far away draws the slab').toBe(true)
    // The control: at FLAT_CONTROL_GAIN times the gain the same fallback goes over the budget, so the check above can fail.
    expect.soft(Math.max(...control.map((r) => r.white)), `the add-gain${FLAT_CONTROL_GAIN} control's worst white share`).toBeGreaterThan(FLAT_WHITE_BUDGET)
  })
})

// The arrival (look spec §3.8, LOOK-E Task 17): the harness asks for it with ?arrive=1 (as WorldView does on a session's
// first open), at High (?quality=high: Auto in software starts at Flat, which draws none) with motion allowed (?motion=1).
// ?arrive=hold stands it 0.8 s in until a click or a key finishes it, so a spec sees it running however slowly software draws.
type ArrivalWindow = { __worldTest: { drawn(): { arrival: 'running' | 'done'; presented: number; contextLost: boolean }; screenPoint(id: string): { x: number; y: number } | null; setQuality(q: 'high' | 'flat'): void; project(id: string): Promise<{ x: number; y: number }> } }
const arrivalNow = (): Promise<'running' | 'done'> => page.evaluate(() => (window as unknown as ArrivalWindow).__worldTest.drawn().arrival)
/** Opens the harness with `query` and waits for its first presented frame. */
async function openArriving(query: string): Promise<void> {
  await page.goto(`${page.url().split('?')[0]}?${query}`)
  await page.waitForSelector('body[data-ready="1"]', { timeout: 30_000 })
  await expect.poll(() => page.evaluate(() => (window as unknown as ArrivalWindow).__worldTest.drawn().presented), { timeout: 30_000 }).toBeGreaterThan(0)
}
/**
 * The first canvas context's WEBGL_lose_context, the one the renderer draws with. It is got before the loss and kept for
 * the restore: a lost context's getExtension answers null (WebGL 1.0 §5.14.14), which G1 read as a restore refused.
 */
const loseContext = (lose: boolean): Promise<boolean> => page.evaluate((l) => {
  const w = window as unknown as { __arrivalLose?: WEBGL_lose_context | null }
  if (l) {
    const c = document.querySelector('#view canvas') as HTMLCanvasElement
    const gl = (c.getContext('webgl2') ?? c.getContext('webgl')) as WebGLRenderingContext | null
    w.__arrivalLose = gl?.getExtension('WEBGL_lose_context') ?? null
  }
  const ext = w.__arrivalLose
  if (!ext) return false
  if (l) ext.loseContext()
  else ext.restoreContext()
  return true
}, lose)
/**
 * Frames building b1 (the harness's project: a focus, a flight with motion on) and its point that a click picks. The
 * home view is the districts tier, where a click picks the district the building stands in (G1: screenPoint('b1') was
 * null there in every copy), so the building is framed first, as every spec that clicks one does.
 */
async function b1Point(): Promise<{ x: number; y: number } | null> {
  await page.evaluate(() => (window as unknown as ArrivalWindow).__worldTest.project('b1'))
  return page.evaluate(() => (window as unknown as ArrivalWindow).__worldTest.screenPoint('b1'))
}
/**
 * A read of the arrival in the page: when (performance.now, taken before drawn() is called), where (just before a frame
 * callback runs, just after it returned, or a read between frames), what drawn() said, and the frame callback's number.
 * `cbAt` is the time the callback itself began (after the read before it).
 */
type ArrivalRead = { t: number; at: 'before' | 'after' | 'read'; presented: number; arrival: 'running' | 'done'; cb: number; cbAt?: number }
/**
 * Installed before the harness loads (page.addInitScript), and only on a load with ?arrivalclock=1, so every other load
 * of the page is untouched: each requestAnimationFrame callback is read (drawn()) just before it runs and just after it
 * returns, into window.__arrivalReads. The renderer draws its frames from these callbacks, so the reads place each
 * presented frame, and the arrival's start and end, on the page's clock.
 */
function arrivalClockProbe(): void {
  if (new URLSearchParams(location.search).get('arrivalclock') !== '1') return
  type Reads = { __arrivalReads: ArrivalRead[]; __worldTest?: { drawn(): { presented: number; arrival: 'running' | 'done' } } }
  const w = window as unknown as Reads
  const reads: ArrivalRead[] = []
  w.__arrivalReads = reads
  const raf = window.requestAnimationFrame.bind(window)
  let n = 0
  const look = (at: ArrivalRead['at'], cb: number): ArrivalRead | null => {
    const t = performance.now()
    const test = w.__worldTest
    if (!test || reads.length >= 20_000) return null
    const d = test.drawn()
    const r: ArrivalRead = { t, at, presented: d.presented, arrival: d.arrival, cb }
    reads.push(r)
    return r
  }
  window.requestAnimationFrame = (f: FrameRequestCallback): number => raf((ts) => {
    const cb = ++n
    const before = look('before', cb)
    if (before) before.cbAt = performance.now()
    try {
      f(ts)
    } finally {
      look('after', cb)
    }
  })
}
/**
 * The arrival on its own clock, from the reads. Its clock starts (stepArrival) inside the second frame that draws it,
 * before that frame's render: no earlier than the callback began (`fromLow`) and no later than it returned (`from`).
 * drawn() ends an arrival whose time is up (drawnCounts), so every read that says running was taken before from + 1.6 s:
 * the last one is `lastRunning`, the first read after it that says done is `firstDone`. Measured from `from` (the latest
 * the clock can have started, so a correct arrival never reads over the bar), the end is `endClockMs` and the gap since
 * the read before it is `periodBeforeMs`: endClockMs <= 1600 + periodBeforeMs holds exactly when lastRunning - from <= 1.6 s.
 * `outside`: presented frames seen between callbacks before the clock started, which would misplace the second frame.
 */
function arrivalClock(reads: ArrivalRead[]): { found: boolean; fromLow: number; from: number; frame2RenderMs: number; endClockMs: number; periodBeforeMs: number; outside: number; reads: number } {
  const byCb = new Map<number, { before?: ArrivalRead; after?: ArrivalRead }>()
  for (const r of reads) {
    if (r.at === 'read') continue
    const e = byCb.get(r.cb) ?? {}
    e[r.at] = r
    byCb.set(r.cb, e)
  }
  // The frames that drew the arrival: callbacks that presented a frame with the arrival running before them.
  const arriving = [...byCb.values()].filter((e) => e.before && e.after && e.before.arrival === 'running' && e.after.presented > e.before.presented)
  const none = { found: false, fromLow: 0, from: 0, frame2RenderMs: 0, endClockMs: 0, periodBeforeMs: 0, outside: 0, reads: reads.length }
  const second = arriving[1]
  if (!second?.before || !second.after) return none
  const fromLow = second.before.cbAt ?? second.before.t
  const from = second.after.t
  let outside = 0
  for (let i = 1; i < reads.length && reads[i].t <= from; i++) {
    const a = reads[i - 1]
    const b = reads[i]
    if (b.presented > a.presented && !(a.at === 'before' && b.at === 'after' && a.cb === b.cb)) outside++
  }
  const at = reads.findIndex((r) => r === second.after)
  const doneAt = reads.findIndex((r, i) => i > at && r.arrival === 'done')
  if (doneAt < 0) return { ...none, fromLow, from, outside }
  let last = doneAt - 1
  while (last > at && reads[last].arrival !== 'running') last--
  if (reads[last].arrival !== 'running') return { ...none, fromLow, from, outside }
  const firstDone = reads[doneAt].t
  return { found: true, fromLow, from, frame2RenderMs: from - fromLow, endClockMs: firstDone - from, periodBeforeMs: firstDone - reads[last].t, outside, reads: reads.length }
}

test.describe('the arrival', () => {
  test('the arrival ends by 1.6 s and every layer reaches 1', async () => {
    // Every frame callback is read just before and after it runs (arrivalClockProbe), on this load only.
    await page.addInitScript(arrivalClockProbe)
    await openArriving('motion=1&quality=high&arrive=1&arrivalclock=1')
    // Its clock starts on the frame after the first (that one compiles the shaders); from the second frame presented it
    // takes ARRIVAL.end (1.6 s) of wall-clock time, and is read done at once after (drawnCounts ends it on the clock).
    // Read in the page every 20 ms as well: when the second frame is presented, and when the arrival is first read done.
    // That wall-clock span is recorded, not checked: a read waits behind frames drawn in software (one long task each),
    // and two of them can sit in it (macOS G1 76cbcb65d: 2775.9 ms). The bar is on the arrival's own clock (below).
    const took = await page.evaluate(() => new Promise<{ ran: boolean; ms: number }>((resolve, reject) => {
      const w = window as unknown as ArrivalWindow & { __arrivalReads?: ArrivalRead[] }
      const t = w.__worldTest
      let from: number | null = null
      // The page is ready once the world is drawn, and on a slow computer the arrival may be over before the first read here.
      let ran = (w.__arrivalReads ?? []).some((r) => r.presented > 1 && r.arrival === 'running')
      const giveUp = performance.now() + 30_000
      const read = (): void => {
        const at = performance.now()
        const d = t.drawn()
        w.__arrivalReads?.push({ t: at, at: 'read', presented: d.presented, arrival: d.arrival, cb: 0 })
        if (from === null && d.presented > 1) from = performance.now()
        if (d.arrival === 'running') ran = true
        if (from !== null && d.arrival === 'done') { resolve({ ran, ms: performance.now() - from }); return }
        if (performance.now() > giveUp) { reject(new Error('the arrival never finished')); return }
        setTimeout(read, 20)
      }
      read()
    }))
    const clock = arrivalClock(await page.evaluate(() => (window as unknown as { __arrivalReads?: ArrivalRead[] }).__arrivalReads ?? []))
    console.log('[arrival-clock]', JSON.stringify({ wallClockMs: took.ms, ...clock }))
    expect(took.ran, 'the arrival ran').toBe(true)
    expect(clock.outside, 'every frame presented before the clock started came from a frame callback').toBe(0)
    expect(clock.found, 'the reads place the second frame and the end').toBe(true)
    expect(clock.endClockMs, 'done on its own clock by 1.6 s and the period of the frame before').toBeLessThanOrEqual(1600 + clock.periodBeforeMs)
    // Every layer at 1: drawn whole, the world draws as one never arrived. A pick of the fixture's building works.
    expect(await b1Point()).not.toBeNull()
  })

  test('a click during the arrival opens the card and finishes the arrival', async () => {
    await openArriving('motion=1&quality=high&arrive=hold')
    expect(await arrivalNow()).toBe('running')
    // Everything stands at its place from the first frame (only uniforms move): the building is where a click finds it.
    // Framing it does not finish the arrival (only a click, a key, reduced motion, Flat or a lost context does).
    const pt = await b1Point()
    expect(await arrivalNow(), 'a framing leaves the arrival running').toBe('running')
    expect(pt, 'b1 is on screen during the arrival').not.toBeNull()
    await page.mouse.click((pt as { x: number }).x, (pt as { y: number }).y)
    await expect(page.locator('#card')).toBeVisible()
    await expect(page.locator('#card h3').first()).toHaveText('Desktop app')
    expect(await arrivalNow()).toBe('done')
  })

  test('a key during the arrival finishes it', async () => {
    await openArriving('motion=1&quality=high&arrive=hold')
    expect(await arrivalNow()).toBe('running')
    await page.locator('#view').focus() // the viewer's host takes the keys (it sets its tabindex)
    await page.keyboard.press('Shift')
    expect(await arrivalNow()).toBe('done')
  })

  test('reduced motion, Flat and a restore skip it', async () => {
    // Reduced motion (the harness default without ?motion=1): never runs.
    await openArriving('quality=high&arrive=hold')
    expect(await arrivalNow()).toBe('done')
    // Flat: never runs; and Flat picked while it runs finishes it.
    await openArriving('motion=1&quality=flat&arrive=hold')
    expect(await arrivalNow()).toBe('done')
    await openArriving('motion=1&quality=high&arrive=hold')
    expect(await arrivalNow()).toBe('running')
    await page.evaluate(() => (window as unknown as ArrivalWindow).__worldTest.setQuality('flat'))
    expect(await arrivalNow()).toBe('done')
    // A lost context finishes it, and the restore draws the world whole: it does not run again.
    await openArriving('motion=1&quality=high&arrive=hold')
    expect(await arrivalNow()).toBe('running')
    expect(await loseContext(true), 'the context can be lost on purpose').toBe(true)
    await expect.poll(() => page.evaluate(() => (window as unknown as ArrivalWindow).__worldTest.drawn().contextLost), { timeout: 10_000 }).toBe(true)
    expect(await arrivalNow()).toBe('done')
    const before = await page.evaluate(() => (window as unknown as ArrivalWindow).__worldTest.drawn().presented)
    expect(await loseContext(false)).toBe(true)
    await expect.poll(() => page.evaluate(() => (window as unknown as ArrivalWindow).__worldTest.drawn().presented), { timeout: 30_000 }).toBeGreaterThan(before)
    expect(await arrivalNow()).toBe('done')
    // Back to the harness's default page for the specs after.
    await page.goto(page.url().split('?')[0])
    await page.waitForSelector('body[data-ready="1"]', { timeout: 30_000 })
  })
})

test('logs no console errors', async () => {
  expect(consoleErrors).toEqual([])
  // The harness's own early collector also sees errors raised before the spec's listeners attached.
  const early = await page.evaluate(() => (window as unknown as { __errors: string[] }).__errors)
  expect(early).toEqual([])
})
