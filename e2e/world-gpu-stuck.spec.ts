/**
 * OPENHANG (OF-3): a stuck GPU process. On macOS runners Lumopolis once stayed on "Opening Lumopolis…" for 60 s
 * with the whole page frozen (CI-1 46570868115; captured in run 46815135088, job 143235918932): the page made WebGL
 * contexts on its own main thread, and making one is a synchronous round trip to the GPU process. The slow line and
 * Try again are timers on that same thread, so they froze with it.
 *
 * This spec stands the GPU process still for the page. Until the test lets it go:
 * - a WebGL context made on the page's main thread busy-waits STUCK_MS first (the round trip a stuck GPU process
 *   never answers), and is recorded as made while stuck;
 * - the probe worker's reply (webglProbe.worker.ts, which asks off the main thread) is held back, as its own
 *   context waits on the same GPU process.
 * TERMPOLIS_TEST_WORLD_HANG=1 also holds the World chunk's first load, so the slow line and Try again must appear and
 * work while the GPU is stuck. The page must answer at once throughout, terminals must stay typeable, and no context
 * may be made on the main thread while stuck. Once the GPU is let go, the 2D map on show stays (OF-8: the World's
 * view never changes under the user) and the toolbar offers the 3D map; picked, the 3D map takes the 2D map's place,
 * and the spec records the residual risk: how long the main thread's own context took then (OF-3 condition 3).
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, paletteType, removeDirs } from './helpers/world'
import { attachRendererLogOnFailure, rendererLog } from './helpers/rendererLog'
import { GPU_STUCK, type Stuck, type Win } from './helpers/gpuStuck'

attachRendererLogOnFailure()

let app: ElectronApplication
let page: Page
let userDataDir: string
let project: string

test.beforeAll(async () => {
  ensureE2eBuild()
  project = makeRepo('gpustuck', PROJECT_FILES)
  const launched = await launchWorldApp({ env: { TERMPOLIS_TEST_WORLD_HANG: '1' }, init: [GPU_STUCK], webglAnswer: false })
  app = launched.app
  page = launched.page
  userDataDir = launched.userDataDir
})

test.afterAll(async () => {
  await quitApp(app)
  removeDirs([userDataDir, project])
})

const stuckState = (): Promise<Stuck | null> =>
  page.evaluate(() => {
    const s = (window as unknown as Win).__gpuStuck
    return s ? { stuck: s.stuck, calls: s.calls.slice(), probeWorkers: s.probeWorkers, held: s.held } as Stuck : null
  })

/** The page answers at once: its main thread is not waiting on the GPU process. */
async function answersAtOnce(when: string): Promise<void> {
  const t = Date.now()
  await page.evaluate(() => 1)
  expect(Date.now() - t, `${when}: the page took ${Date.now() - t} ms to answer`).toBeLessThan(2_000)
}

/** No WebGL context was made on the page's main thread while the GPU process was stuck. */
async function noContextWhileStuck(when: string): Promise<void> {
  const s = await stuckState()
  expect(s, 'the stuck-GPU script is in the page').not.toBeNull()
  expect(s!.calls.filter((c) => c.stuck), `${when}: contexts made on the main thread while the GPU was stuck`).toEqual([])
}

/** A line typed into the terminal shows in it: the terminal takes keys and draws. */
async function terminalTypes(marker: string): Promise<void> {
  // Focused directly: the World pane may lie over the terminal, and a key goes where the focus is.
  await page.locator('.xterm-helper-textarea').first().focus()
  await page.keyboard.type(`echo ${marker}`)
  await page.keyboard.press('Enter')
  await expect(page.locator('.xterm-rows').first()).toContainText(marker, { timeout: 10_000 })
}

test.describe.serial('a stuck GPU process', () => {
  test.setTimeout(180_000)

  test('1. the page answers and a terminal opens and takes typing while the probe is pending', async () => {
    await createTerminal(page, 'Stuck', project)
    await answersAtOnce('a terminal opened')
    await terminalTypes('gpu-stuck-one')
    await answersAtOnce('typed into the terminal')
    await noContextWhileStuck('a terminal opened')
    const s = (await stuckState())!
    expect(s.stuck).toBe(true)
    expect(s.probeWorkers, 'the page asked its probe worker').toBeGreaterThan(0)
  })

  test('2. Lumopolis says it is slow and offers Try again, and the World opens at once on the 2D map', async () => {
    await paletteType(page, 'Open Lumopolis')
    await page.getByRole('button', { name: /^Open Lumopolis\s*See your project as a 3D world/ }).click()
    await expect(page.locator('[data-testid="world-view-opening"]')).toBeVisible()

    const slow = page.locator('[data-testid="world-pane-slow"]')
    await expect(slow).toBeVisible({ timeout: 30_000 })
    await expect(slow).toContainText('It may be stuck. Try again starts it over. Your terminals keep working.')
    await answersAtOnce('the slow line showed')
    await slow.getByRole('button', { name: 'Try again' }).click()

    await expect(page.locator('[data-testid="world-view"]')).toBeVisible({ timeout: 30_000 })
    await answersAtOnce('the World pane mounted')
    // The world loads and shows on the 2D map: the worker's answer is still held back.
    await expect(page.locator('[data-testid="world-fallback"]')).toBeVisible({ timeout: 60_000 })
    await answersAtOnce('the 2D map showed')
    await noContextWhileStuck('the World opened')
    await terminalTypes('gpu-stuck-two')
    const s = (await stuckState())!
    expect(s.stuck).toBe(true)
  })

  // OF-8: the late yes is held. The 2D map on show stays, no context is made for the 3D map, and the toolbar offers
  // it; picked, it takes the 2D map's place. Then a green-side measurement (OF3-RESIDUAL): the main thread's own
  // context for the 3D map, made only once the user picks it. It needs test 2's open World.
  test("3. once the GPU answers, the 2D map stays and the 3D map is offered; picked, it takes the 2D map's place, and the residual main-thread context time is recorded", async () => {
    await page.evaluate(() => (window as unknown as Win).__gpuStuck!.release())
    const offer = page.locator('[data-testid="world-3d-ready"]')
    await expect(offer).toBeVisible({ timeout: 60_000 })
    await expect(offer).toHaveText('Show 3D map')
    await expect(offer).toBeEnabled()
    // Held: the 2D map stays and nothing is made for the 3D map, a while after the yes too.
    await page.waitForTimeout(2_000)
    await expect(page.locator('[data-testid="world-fallback"]')).toBeVisible()
    await expect(page.locator('[data-testid="world-canvas-host"] canvas')).toHaveCount(0)
    expect((await stuckState())!.calls, 'no main-thread WebGL context before the 3D map is picked').toEqual([])
    await answersAtOnce('the 3D map was offered')

    await offer.click()
    await expect(offer).toHaveCount(0)
    const host = page.locator('[data-testid="world-canvas-host"]')
    await expect(host).toHaveCSS('visibility', 'visible', { timeout: 60_000 })
    await expect(page.locator('[data-testid="world-fallback"]')).toHaveCount(0)
    await expect(page.locator('[data-testid="world-canvas-host"] canvas')).toHaveCount(1)
    await answersAtOnce('the 3D map showed')
    await noContextWhileStuck('the 3D map showed')
    await terminalTypes('gpu-stuck-three')

    // The residual risk (OF-3 condition 3): the main thread still makes the 3D map's own context once the 3D map is
    // picked. Every main-thread WebGL context made, and the renderer's own line for the 3D renderer.
    const s = (await stuckState())!
    const mainMs = s.calls.map((c) => c.ms)
    const rendererLines = rendererLog().filter((l) => l.includes('[lumopolis] 3D renderer made in'))
    const rendererMs = rendererLines.map((l) => Number(/made in (\d+) ms/.exec(l)?.[1] ?? NaN)).filter((n) => Number.isFinite(n))
    const line = `OF3-RESIDUAL ${process.platform}: main-thread WebGL contexts ${JSON.stringify(s.calls)} max ${mainMs.length ? Math.max(...mainMs) : 'none'} ms; 3D renderer made in ${rendererMs.join(', ') || 'none'} ms; probe replies held ${s.held}`
    console.log(line)
    test.info().annotations.push({ type: 'of3-residual', description: line })
    expect(mainMs.length, 'the 3D map made its context on the main thread once picked').toBeGreaterThan(0)
    expect(rendererMs.length).toBeGreaterThan(0)
  })
})
