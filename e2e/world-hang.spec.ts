/**
 * OF-3: a Lumopolis load that never finishes. On a macOS runner the pane once stayed on "Opening Lumopolis…"
 * for 60 s, twice, with the import of the World chunk pending and nothing to do but Close. Now, after
 * WORLD_OPEN_SLOW_MS, the pane says the load is slow and offers Try again, which loads the World chunk again
 * at a new address, and Close.
 *
 * TERMPOLIS_TEST_WORLD_HANG=1 holds the first load forever, as the runner did (components/World/worldChunk.ts;
 * a packaged app ignores it). The retry is a real second load of the built chunk, lumopolis-world.js?attempt=1.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, paletteType, removeDirs } from './helpers/world'
import { attachRendererLogOnFailure, rendererLog } from './helpers/rendererLog'
import { toolbarControl } from './helpers/worldToolbar'

attachRendererLogOnFailure()

let app: ElectronApplication
let page: Page
let userDataDir: string
let project: string
const problems: string[] = []

test.beforeAll(async () => {
  ensureE2eBuild()
  project = makeRepo('hang', PROJECT_FILES)
  const launched = await launchWorldApp({
    env: { TERMPOLIS_TEST_WORLD_HANG: '1' },
    onPage: (p) => {
      p.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()) })
      p.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
    },
  })
  app = launched.app
  page = launched.page
  userDataDir = launched.userDataDir
})

test.afterAll(async () => {
  await quitApp(app)
  removeDirs([userDataDir, project])
})

test.describe.serial('a Lumopolis load that never finishes', () => {
  test.setTimeout(120_000)

  test('1. the pane says so after the wait, and Try again opens the world', async () => {
    await createTerminal(page, 'Hang', project)
    await paletteType(page, 'Open Lumopolis')
    await page.getByRole('button', { name: /^Open Lumopolis\s*See your project as a 3D world/ }).click()

    const opening = page.locator('[data-testid="world-view-opening"]')
    await expect(opening).toBeVisible()
    await expect(opening).toContainText('Opening Lumopolis…')

    const slow = page.locator('[data-testid="world-pane-slow"]')
    await expect(slow).toBeVisible({ timeout: 30_000 })
    await expect(slow.getByRole('heading', { name: 'Lumopolis is taking longer than usual to open' })).toBeVisible()
    await expect(slow).toContainText('It may be stuck. Try again starts it over. Your terminals keep working.')
    await expect(slow.getByRole('button', { name: 'Close' })).toBeVisible()

    // The evidence line, once: the first import, by file name only, whether it settled (it normally has: the
    // switch holds it back from the pane, not from the page), and how far the page got.
    const warned = rendererLog().filter((l) => l.includes('[lumopolis] still opening after'))
    expect(warned).toHaveLength(1)
    expect(warned[0]).toMatch(
      /console\.warning: \[lumopolis\] still opening after \d+ ms; world chunk: attempt 0 \(lumopolis-world\.js\) asked \d+ ms ago, (loaded in \d+ ms|not settled), held by the e2e hang switch; document complete/,
    )
    // File names only: no folder of the user's in the log.
    expect(warned[0].split('console.warning: ')[1]).not.toMatch(/file:|[\\/]/)

    await slow.getByRole('button', { name: 'Try again' }).click()
    await expect(page.locator('[data-testid="world-view"]')).toBeVisible({ timeout: 60_000 })
    await expect(slow).toHaveCount(0)
    await expect(page.locator('[data-testid="world-pane-failed"]')).toHaveCount(0)
  })

  // The held first load evaluated the World chunk, and the retry evaluated it again at its own address: two
  // copies of its top-level code, Three.js's included. The world the retry opened must still work.
  test('2. the world the retry opened works: one canvas, a building can be picked and opened, and it closes', async () => {
    const canvas = page.locator('[data-testid="world-canvas-host"] canvas')
    await expect(canvas).toHaveCount(1)
    // One world drawn: the retry mounted one view, not one per load.
    await expect(page.locator('[data-testid="world-view"] canvas')).toHaveCount(1)
    await expect(page.locator('[data-testid="world-canvas-host"]')).toHaveCSS('visibility', 'visible', { timeout: 30_000 })

    type Probe = {
      screenPoint(id: string): { x: number; y: number } | null
      pickAt(x: number, y: number): { kind: string; id: string } | null
      drawn(): { tier: string }
    }
    type Win = { __termpolis_world?: Probe; termpolis: { gitFindRoot: (c: string) => Promise<{ success: boolean; data?: string }>; worldGet: (c: string) => Promise<{ success: boolean; data?: { buildings: Array<{ id: string; name: string }> } | null }> } }
    const doc = await page.evaluate(async (r) => {
      const api = (window as unknown as Win).termpolis
      const top = await api.gitFindRoot(r)
      const res = await api.worldGet(top.success && top.data ? top.data : r)
      return res.success ? res.data ?? null : null
    }, project)
    expect(doc?.buildings.length ?? 0).toBeGreaterThan(0)

    // From the overview, wheel in until the buildings are drawn (as world-view.spec.ts does).
    const tier = (): Promise<string | undefined> => page.evaluate(() => (window as unknown as Win).__termpolis_world?.drawn().tier)
    await expect.poll(tier, { timeout: 30_000 }).toBeDefined()
    await page.evaluate(() => { if ((window.devicePixelRatio | 0) === 0) Object.defineProperty(window, 'devicePixelRatio', { get: () => 1, configurable: true }) })
    const box = (await canvas.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    // WHDIAG (diagnosis only, A2.1 ruling 1): what the world was at the first read, and how many wheel steps it took.
    const whdiag = (): Promise<unknown> => page.evaluate((ids) => {
      const p = (window as unknown as { __termpolis_world?: { screenPoint(id: string): { x: number; y: number } | null; pickAt(x: number, y: number): { kind: string; id: string } | null; drawn(): Record<string, unknown> } }).__termpolis_world!
      const host = document.querySelector('[data-testid="world-canvas-host"] canvas') as HTMLCanvasElement
      const r = host.getBoundingClientRect()
      const d = p.drawn() as { tier?: unknown; buildings?: unknown; districts?: unknown; slabs?: unknown; presented?: unknown; frames?: unknown; drawnCamera?: unknown; visual?: { flight?: unknown; framedAt?: unknown; restHeld?: unknown; restAt?: unknown } }
      return {
        t: Math.round(performance.now()), tier: d.tier, buildings: d.buildings, districts: d.districts, slabs: d.slabs, presented: d.presented, frames: d.frames,
        camera: d.drawnCamera, flight: d.visual?.flight, framedAt: d.visual?.framedAt, restHeld: d.visual?.restHeld, restAt: d.visual?.restAt,
        rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
        ids: ids.map((id) => {
          const at = p.screenPoint(id)
          if (!at) return [id, null]
          const el = document.elementFromPoint(at.x, at.y) as HTMLElement | null
          return [id, Math.round(at.x), Math.round(at.y), p.pickAt(at.x, at.y), el === host ? 'canvas' : el ? `${el.tagName}.${el.getAttribute('data-testid') ?? ''}` : null]
        }),
      }
    }, doc!.buildings.map((b) => b.id))
    console.log(`[WHDIAG] first read ${JSON.stringify(await whdiag())}`)
    let whSteps = 0
    for (let i = 0; i < 40 && (await tier()) === 'districts'; i++, whSteps++) {
      await page.mouse.wheel(0, -100)
      await page.waitForTimeout(120)
    }
    expect(await tier(), 'wheeling in from the overview never reached the buildings').not.toBe('districts')
    await page.mouse.move(2, 400)
    await page.waitForTimeout(1500)

    // A building the renderer picks at its own point, with the bare canvas there, clicked as a person would.
    const target = await page.evaluate((ids) => {
      const p = (window as unknown as Win).__termpolis_world!
      const host = document.querySelector('[data-testid="world-canvas-host"] canvas') as HTMLCanvasElement
      const r = host.getBoundingClientRect()
      for (const id of ids) {
        const at = p.screenPoint(id)
        if (!at || at.x < r.left + 8 || at.x > r.right - 8 || at.y < r.top + 8 || at.y > r.bottom - 8) continue
        if (p.pickAt(at.x, at.y)?.id === id && document.elementFromPoint(at.x, at.y) === host) return { id, x: at.x, y: at.y }
      }
      return null
    }, doc!.buildings.map((b) => b.id))
    console.log(`[WHDIAG] wheel steps ${whSteps}; at the pick (target ${JSON.stringify(target)}) ${JSON.stringify(await whdiag())}`)
    if (target === null) {
      for (const ms of [500, 1500, 3000]) {
        await page.waitForTimeout(ms)
        console.log(`[WHDIAG] +${ms} ms more ${JSON.stringify(await whdiag())}`)
      }
    }
    expect(target, 'no building can be picked on the bare canvas').not.toBeNull()
    await page.mouse.click(target!.x, target!.y)
    const card = page.locator('[data-testid="world-card"]')
    await expect(card).toBeVisible()
    await expect(card.locator('h3').first()).toHaveText(doc!.buildings.find((b) => b.id === target!.id)!.name)

    await (await toolbarControl(page, 'world-close')).click()
    await expect(page.locator('[data-testid="world-view"]')).toHaveCount(0)
    await expect(page.locator('[data-testid="world-canvas-host"]')).toHaveCount(0)
  })

  test('3. the renderer logged no console errors and threw no page errors', async () => {
    // A second copy of Three.js may say so, as a warning: list what the two copies said, for the report.
    const three = rendererLog().filter((l) => /three/i.test(l) && !l.includes('[lumopolis]'))
    test.info().annotations.push({ type: 'three', description: three.length ? three.join(' | ') : 'nothing' })
    console.log(`[world-hang] Three.js said: ${three.length ? three.join(' | ') : 'nothing'}`)
    for (const l of three) expect(l).not.toMatch(/console\.error|pageerror/)
    expect(problems).toEqual([])
  })
})
