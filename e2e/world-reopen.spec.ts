/**
 * OPENDIFF: the same world opened again in the same session draws the same pixels, at High, Low and Flat. A still scene
 * (reduced motion: no clock), the camera where the view opens it, labels and panels hidden for the shot. Math.random is
 * left as the app has it and is called a different number of times before each open, so a picture that hangs on the
 * page's randomness, or on what an earlier open left behind, shows here. Tolerance 0: not one channel of one pixel.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import path from 'path'
import fs from 'fs'
import { PNG } from 'pngjs'
import { ensureE2eBuild, quitApp } from './helpers/launch'
import { bigFiles, createTerminal, expectPaneOpens, launchWorldApp, makeRepo, paletteType, removeDirs } from './helpers/world'

const OUT = path.resolve('test-results/world-perf/reopen')
const OS_NAME = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux'
const TIERS = ['high', 'low', 'flat'] as const
const OPENS = 3
const HIDE = '.lw-labels, [data-testid="world-stage"] > :not([data-testid="world-canvas-host"]) { visibility: hidden !important }'

let app: ElectronApplication
let page: Page
let userDataDir: string
let dir: string

test.beforeAll(async () => {
  ensureE2eBuild()
  fs.mkdirSync(OUT, { recursive: true })
  dir = makeRepo('reopen', bigFiles(4))
  ;({ app, page, userDataDir } = await launchWorldApp({ worldSettings: { quality: 'high' } }))
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await createTerminal(page, 'Reopen', dir)
})

test.afterAll(async () => {
  await quitApp(app)
  removeDirs([userDataDir, dir])
})

const canvas = () => page.locator('[data-testid="world-canvas-host"] canvas')

/** The largest per-channel difference of two shots, the pixels that differ and their box (RGB; the canvas is opaque). */
function diff(a: Buffer, b: Buffer): { maxDelta: number; differing: number; bbox: number[] } {
  const pa = PNG.sync.read(a)
  const pb = PNG.sync.read(b)
  if (pa.width !== pb.width || pa.height !== pb.height) return { maxDelta: 255, differing: -1, bbox: [pa.width, pa.height, pb.width, pb.height] }
  let maxDelta = 0
  let differing = 0
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -1
  let y1 = -1
  for (let i = 0; i < pa.data.length; i += 4) {
    const d = Math.max(Math.abs(pa.data[i] - pb.data[i]), Math.abs(pa.data[i + 1] - pb.data[i + 1]), Math.abs(pa.data[i + 2] - pb.data[i + 2]))
    if (d > maxDelta) maxDelta = d
    if (d > 0) {
      differing++
      const p = i / 4
      const x = p % pa.width
      const y = Math.floor(p / pa.width)
      x0 = Math.min(x0, x)
      y0 = Math.min(y0, y)
      x1 = Math.max(x1, x)
      y1 = Math.max(y1, y)
    }
  }
  return { maxDelta, differing, bbox: differing ? [x0, y0, x1, y1] : [] }
}

async function settled(): Promise<void> {
  await expect(canvas()).toBeVisible({ timeout: 240_000 })
  await expect(page.locator('[data-testid="world-canvas-host"]')).toHaveCSS('visibility', 'visible', { timeout: 240_000 })
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __termpolis_world?: { drawn(): { changing: number } } }).__termpolis_world?.drawn().changing ?? -1), { timeout: 60_000 })
    .toBe(0)
  await page.waitForTimeout(2500)
}

async function shot(file: string): Promise<Buffer> {
  const style = await page.addStyleTag({ content: HIDE })
  await page.waitForTimeout(300)
  const buf = await canvas().screenshot({ path: path.join(OUT, file) })
  await style.evaluate((el) => el.remove())
  return buf
}

test('the same world opened again draws the same pixels at High, Low and Flat (tolerance 0)', async () => {
  test.setTimeout(900_000)
  const result: Record<string, unknown> = { os: OS_NAME }
  const failures: string[] = []
  for (const tier of TIERS) {
    const shots: Buffer[] = []
    let drawnTier = ''
    for (let o = 0; o < OPENS; o++) {
      await page.evaluate((q) => (window as unknown as { termpolis: { worldSettingsSet(p: { quality: string }): Promise<unknown> } }).termpolis.worldSettingsSet({ quality: q }), tier)
      // The page's own randomness, used a different number of times before each open.
      await page.evaluate((n) => { for (let i = 0; i < n; i++) Math.random() }, 1 + o * 997)
      await paletteType(page, 'Open Lumopolis')
      await page.getByRole('button', { name: /^Open Lumopolis\s*See your project as a 3D world/ }).click()
      await expectPaneOpens(page)
      await settled()
      drawnTier = await page.evaluate(() => (window as unknown as { __termpolis_world: { drawn(): { perf: { tier: string } } } }).__termpolis_world.drawn().perf.tier)
      shots.push(await shot(`${OS_NAME}-${tier}-open${o + 1}.png`))
      await page.locator('[data-testid="world-close"]').click()
      await expect(page.locator('[data-testid="world-view"]')).toHaveCount(0)
    }
    expect(drawnTier, `the map opened at ${drawnTier}, not ${tier}`).toBe(tier)
    const reopened = shots.slice(1).map((b) => diff(shots[0], b))
    result[tier] = reopened
    console.log(`[reopen] ${OS_NAME} ${tier}: ${JSON.stringify(reopened)}`)
    reopened.forEach((d, i) => { if (d.maxDelta !== 0) failures.push(`${tier} open ${i + 2} against open 1: max ${d.maxDelta}, ${d.differing} px in ${JSON.stringify(d.bbox)}`) })
  }
  fs.writeFileSync(path.join(OUT, `${OS_NAME}-reopen.json`), `${JSON.stringify(result, null, 2)}\n`)
  expect(failures, 'every open draws the first open\'s pixels').toEqual([])
})
