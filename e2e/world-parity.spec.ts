/**
 * Lumopolis draws the same pixels at High, Low and Flat as its reference drawing (stall 3's colour-key costing, lead's
 * steer: the parity pin first). A still scene: reduced motion (no clock), one seeded Math.random for every open (the
 * stars, dust and fog), the camera where the view opens it, labels and panels hidden for the shot. Each tier is opened
 * twice and shot twice an open, so the run's own variance is measured; the shots are written for the per-OS references
 * and the tolerance (the base's run-to-run variance, taken across runs and runners).
 *
 * Where the build has the colour-key diag (window.__dgKey, never merged), each tier is also shot in today's drawing in
 * the same open, and the difference is written beside the rest.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import path from 'path'
import fs from 'fs'
import { PNG } from 'pngjs'
import { ensureE2eBuild, quitApp } from './helpers/launch'
import { bigFiles, createTerminal, expectPaneOpens, launchWorldApp, makeRepo, paletteType, removeDirs } from './helpers/world'

const OUT = path.resolve('test-results/world-perf/parity')
const OS_NAME = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux'
const TIERS = ['high', 'low', 'flat'] as const
const OPENS = 2
const SHOTS = 2
// The colour key against today's drawing in the same open may differ by no more than the base's own variance within an
// open (wip/drag-parity-base: ubuntu 46645434816, windows 46645448622). macOS's is provisional, the largest of the
// others, until its base run (46645464586) lands. Flat is 0 everywhere: the lead's ruling, never raised.
const KEY_TOL: Record<string, Record<string, number>> = {
  linux: { high: 0, low: 35, flat: 0 },
  windows: { high: 0, low: 0, flat: 0 },
  macos: { high: 0, low: 35, flat: 0 },
}
const HIDE = '.lw-labels, [data-testid="world-stage"] > :not([data-testid="world-canvas-host"]) { visibility: hidden !important }'

let app: ElectronApplication
let page: Page
let userDataDir: string
let dir: string

test.beforeAll(async () => {
  ensureE2eBuild()
  fs.mkdirSync(OUT, { recursive: true })
  dir = makeRepo('parity', bigFiles(4))
  ;({ app, page, userDataDir } = await launchWorldApp({ worldSettings: { quality: 'high' } }))
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await createTerminal(page, 'Parity', dir)
})

test.afterAll(async () => {
  await quitApp(app)
  removeDirs([userDataDir, dir])
})

const canvas = () => page.locator('[data-testid="world-canvas-host"] canvas')

interface Diff { width: number; height: number; maxDelta: number; differing: number; over1: number; over2: number; over4: number; meanAbs: number }

/** Per-channel differences of two shots of one size (RGB; the canvas is opaque). */
function diff(a: Buffer, b: Buffer): Diff {
  const pa = PNG.sync.read(a)
  const pb = PNG.sync.read(b)
  if (pa.width !== pb.width || pa.height !== pb.height) return { width: pa.width, height: pa.height, maxDelta: 255, differing: -1, over1: -1, over2: -1, over4: -1, meanAbs: -1 }
  let maxDelta = 0
  let differing = 0
  let over1 = 0
  let over2 = 0
  let over4 = 0
  let sum = 0
  for (let i = 0; i < pa.data.length; i += 4) {
    const d = Math.max(Math.abs(pa.data[i] - pb.data[i]), Math.abs(pa.data[i + 1] - pb.data[i + 1]), Math.abs(pa.data[i + 2] - pb.data[i + 2]))
    sum += d
    if (d > maxDelta) maxDelta = d
    if (d > 0) differing++
    if (d > 1) over1++
    if (d > 2) over2++
    if (d > 4) over4++
  }
  return { width: pa.width, height: pa.height, maxDelta, differing, over1, over2, over4, meanAbs: sum / (pa.width * pa.height) }
}

/** One seeded Math.random (mulberry32), the same sequence from every open: the stars, dust and fog land alike. */
async function seed(): Promise<void> {
  await page.evaluate(() => {
    let a = 0x2545f491
    Math.random = (): number => {
      a = (a + 0x6d2b79f5) | 0
      let t = Math.imul(a ^ (a >>> 15), 1 | a)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  })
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

test('pin: the map draws the same pixels at High, Low and Flat on every open (colour-key parity references)', async () => {
  test.setTimeout(900_000)
  const lines: string[] = []
  const result: Record<string, unknown> = { os: OS_NAME }
  const keyMisses: string[] = []
  for (const tier of TIERS) {
    const shots: Buffer[] = []
    const today: Buffer[] = []
    let drawnTier = ''
    let key: unknown = null
    for (let o = 0; o < OPENS; o++) {
      await page.evaluate((q) => (window as unknown as { termpolis: { worldSettingsSet(p: { quality: string }): Promise<unknown> } }).termpolis.worldSettingsSet({ quality: q }), tier)
      await seed()
      await paletteType(page, 'Open Lumopolis')
      await page.getByRole('button', { name: /^Open Lumopolis\s*See your project as a 3D world/ }).click()
      await expectPaneOpens(page)
      await settled()
      drawnTier = await page.evaluate(() => (window as unknown as { __termpolis_world: { drawn(): { perf: { tier: string } } } }).__termpolis_world.drawn().perf.tier)
      console.log(`[probe] ${tier} open${o + 1} ` + JSON.stringify(await page.evaluate(() => { const w = window as unknown as { __dgBuilds?: unknown[]; __dgFog?: number }; const r = { builds: w.__dgBuilds || [], fog: w.__dgFog || 0 }; w.__dgBuilds = []; w.__dgFog = 0; return r })))
      for (let s = 0; s < SHOTS; s++) {
        console.log(`[probe-shot] ${tier} open${o + 1} shot${s + 1} before ` + (await page.evaluate(() => JSON.stringify({ s: (window as unknown as { __dgState: () => unknown }).__dgState(), d: (window as unknown as { __termpolis_world: { drawn(): { changing: number; visual: unknown } } }).__termpolis_world.drawn().changing }))))
        shots.push(await shot(`${OS_NAME}-${tier}-open${o + 1}-shot${s + 1}.png`))
        console.log(`[probe-shot] ${tier} open${o + 1} shot${s + 1} after ` + (await page.evaluate(() => JSON.stringify({ s: (window as unknown as { __dgState: () => unknown }).__dgState(), d: (window as unknown as { __termpolis_world: { drawn(): { changing: number; visual: unknown } } }).__termpolis_world.drawn().changing }))))
        await page.waitForTimeout(700)
      }
      // The colour-key diag build only: today's drawing in the same open, then the colour-key again.
      const hasKey = await page.evaluate(() => typeof (window as unknown as { __dgKey?: unknown }).__dgKey === 'function')
      if (hasKey) {
        key = await page.evaluate(() => (window as unknown as { __dgKey: (on: boolean) => unknown }).__dgKey(false))
        await page.waitForTimeout(2500)
        today.push(await shot(`${OS_NAME}-${tier}-open${o + 1}-today.png`))
        await page.evaluate(() => (window as unknown as { __dgKey: (on: boolean) => unknown }).__dgKey(true))
        await page.waitForTimeout(2500)
        shots.push(await shot(`${OS_NAME}-${tier}-open${o + 1}-shot${SHOTS + 1}.png`))
      }
      await page.locator('[data-testid="world-close"]').click()
      await expect(page.locator('[data-testid="world-view"]')).toHaveCount(0)
    }
    const within = shots.slice(1).map((b) => diff(shots[0], b))
    const vsToday = today.map((b, i) => diff(b, shots[i * (SHOTS + 1)]))
    const todayRepeat = today.length > 1 ? diff(today[0], today[1]) : null
    vsToday.forEach((d, i) => {
      if (d.maxDelta > KEY_TOL[OS_NAME][tier]) keyMisses.push(`${tier} open${i + 1}: colour key vs today max ${d.maxDelta} over ${KEY_TOL[OS_NAME][tier]} (${d.differing} px)`)
    })
    result[tier] = { drawnTier, within, vsToday, todayRepeat, key }
    lines.push(`${tier} (drawn ${drawnTier}): within ${JSON.stringify(within.map((d) => [d.maxDelta, d.differing]))} vsToday ${JSON.stringify(vsToday.map((d) => [d.maxDelta, d.differing, d.over2]))} todayRepeat ${todayRepeat ? JSON.stringify([todayRepeat.maxDelta, todayRepeat.differing]) : '-'}`)
    expect(drawnTier, `the map opened at ${drawnTier}, not ${tier}`).toBe(tier)
  }
  fs.writeFileSync(path.join(OUT, `${OS_NAME}-parity.json`), `${JSON.stringify(result, null, 2)}\n`)
  console.log(lines.map((l) => `[parity] ${l}`).join('\n'))
  expect(keyMisses, 'the colour key draws what today draws, within the base variance').toEqual([])
})
