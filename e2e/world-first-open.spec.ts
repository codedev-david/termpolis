/**
 * OPENDIFF: a project's first open in a new app draws one picture, at High, Low and Flat. The first open maps the
 * folder: a first map may be drawn while the compile runs, then the complete world (two draws), or the complete world
 * only (one draw), as the timing falls. Both end at the same pixels: the ground grid sized by the overview the view
 * rests at, the fog placed from each part's own seed. Twelve fresh apps per tier on every system (the race between the
 * first map and the compile falls by each system's timing, so it is checked on each), a still scene (reduced motion),
 * labels and panels hidden for the shot. Tolerance 0.
 */
import { test, expect, type Page } from '@playwright/test'
import path from 'path'
import fs from 'fs'
import { PNG } from 'pngjs'
import { ensureE2eBuild, quitApp } from './helpers/launch'
import { bigFiles, createTerminal, expectPaneOpens, launchWorldApp, makeRepo, paletteType, removeDirs } from './helpers/world'

const OUT = path.resolve('test-results/world-perf/first-open')
const SAMPLES = 12
const HIDE = '.lw-labels, [data-testid="world-stage"] > :not([data-testid="world-canvas-host"]) { visibility: hidden !important }'

test.beforeAll(() => {
  ensureE2eBuild()
  fs.mkdirSync(OUT, { recursive: true })
})

const canvas = (page: Page) => page.locator('[data-testid="world-canvas-host"] canvas')

/** The largest per-channel difference of two shots and the pixels that differ (RGB; the canvas is opaque). */
function diff(a: Buffer, b: Buffer): { maxDelta: number; differing: number } {
  const pa = PNG.sync.read(a)
  const pb = PNG.sync.read(b)
  if (pa.width !== pb.width || pa.height !== pb.height) return { maxDelta: 255, differing: -1 }
  let maxDelta = 0
  let differing = 0
  for (let i = 0; i < pa.data.length; i += 4) {
    const d = Math.max(Math.abs(pa.data[i] - pb.data[i]), Math.abs(pa.data[i + 1] - pb.data[i + 1]), Math.abs(pa.data[i + 2] - pb.data[i + 2]))
    if (d > maxDelta) maxDelta = d
    if (d > 0) differing++
  }
  return { maxDelta, differing }
}

/** A new app, a new folder: the project's first open at `tier`, its shot once the view is still. */
async function firstOpen(tier: string, n: number): Promise<Buffer> {
  const dir = makeRepo(`first-${tier}-${n}`, bigFiles(4))
  const { app, page, userDataDir } = await launchWorldApp({ worldSettings: { quality: tier } })
  try {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await createTerminal(page, 'First', dir)
    await paletteType(page, 'Open Lumopolis')
    await page.getByRole('button', { name: /^Open Lumopolis\s*See your project as a 3D world/ }).click()
    await expectPaneOpens(page)
    await expect(canvas(page)).toBeVisible({ timeout: 240_000 })
    await expect(page.locator('[data-testid="world-canvas-host"]')).toHaveCSS('visibility', 'visible', { timeout: 240_000 })
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __termpolis_world?: { drawn(): { changing: number } } }).__termpolis_world?.drawn().changing ?? -1), { timeout: 60_000 })
      .toBe(0)
    await page.waitForTimeout(2500)
    const drawn = await page.evaluate(() => (window as unknown as { __termpolis_world: { drawn(): { perf: { tier: string } } } }).__termpolis_world.drawn().perf.tier)
    expect(drawn, `the map opened at ${drawn}, not ${tier}`).toBe(tier)
    await page.addStyleTag({ content: HIDE })
    await page.waitForTimeout(300)
    return await canvas(page).screenshot({ path: path.join(OUT, `${process.platform}-${tier}-sample${n}.png`) })
  } finally {
    await quitApp(app)
    removeDirs([userDataDir, dir])
  }
}

for (const tier of ['high', 'low', 'flat']) {
  test(`a project's first open draws one picture at ${tier} over ${SAMPLES} fresh apps (tolerance 0)`, async () => {
    test.setTimeout(1_800_000)
    const shots: Buffer[] = []
    for (let n = 1; n <= SAMPLES; n++) shots.push(await firstOpen(tier, n))
    const against = shots.slice(1).map((b) => diff(shots[0], b))
    console.log(`[first-open] ${process.platform} ${tier}: ${JSON.stringify(against)}`)
    fs.writeFileSync(path.join(OUT, `${process.platform}-${tier}-first-open.json`), `${JSON.stringify(against, null, 2)}\n`)
    const states = 1 + new Set(against.filter((d) => d.maxDelta !== 0).map((d) => d.differing)).size
    expect(against.filter((d) => d.maxDelta !== 0), `${states} image states over ${SAMPLES} first opens`).toEqual([])
  })
}
