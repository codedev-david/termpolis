/**
 * OPENDIFF diag (never merged): the same world opened three times at High, Low and Flat, a seeded Math.random before
 * each open as DRAG's parity spec seeds it, every open's draw and fit inputs logged (window.__odDiag) with the count of
 * Math.random calls made before each event and the callers of those made before the renderer was built.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import path from 'path'
import fs from 'fs'
import { PNG } from 'pngjs'
import { ensureE2eBuild, quitApp } from './helpers/launch'
import { bigFiles, createTerminal, expectPaneOpens, launchWorldApp, makeRepo, paletteType, removeDirs } from './helpers/world'

const OUT = path.resolve('test-results/world-perf/opendiff')
const OS_NAME = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux'
const TIERS = ['high', 'flat', 'low'] as const
const OPENS = 3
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

function diff(a: Buffer, b: Buffer): { maxDelta: number; differing: number; bbox: number[] } {
  const pa = PNG.sync.read(a)
  const pb = PNG.sync.read(b)
  if (pa.width !== pb.width || pa.height !== pb.height) return { maxDelta: 255, differing: -1, bbox: [] }
  let maxDelta = 0
  let differing = 0
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1
  for (let i = 0; i < pa.data.length; i += 4) {
    const d = Math.max(Math.abs(pa.data[i] - pb.data[i]), Math.abs(pa.data[i + 1] - pb.data[i + 1]), Math.abs(pa.data[i + 2] - pb.data[i + 2]))
    if (d > maxDelta) maxDelta = d
    if (d > 0) {
      differing++
      const p = i / 4
      const x = p % pa.width
      const y = Math.floor(p / pa.width)
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y)
    }
  }
  return { maxDelta, differing, bbox: differing ? [x0, y0, x1, y1] : [] }
}

async function seed(): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __odRand: number; __odCallers: string[]; __odDiag?: unknown[] }
    w.__odRand = 0
    w.__odCallers = []
    w.__odDiag = []
    let a = 0x2545f491
    Math.random = (): number => {
      w.__odRand++
      if (!w.__odDiag?.length && w.__odCallers.length < 80) w.__odCallers.push((new Error().stack ?? '').split('\n').slice(2, 6).map((l) => l.trim()).join(' < '))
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

test('diag: what differs between opens of one world', async () => {
  test.setTimeout(1_200_000)
  const result: Record<string, unknown> = { os: OS_NAME }
  const lines: string[] = []
  for (const tier of TIERS) {
    const shots: Buffer[] = []
    const opens: unknown[] = []
    for (let o = 0; o < OPENS; o++) {
      await page.evaluate((q) => (window as unknown as { termpolis: { worldSettingsSet(p: { quality: string }): Promise<unknown> } }).termpolis.worldSettingsSet({ quality: q }), tier)
      await seed()
      await paletteType(page, 'Open Lumopolis')
      await page.getByRole('button', { name: /^Open Lumopolis\s*See your project as a 3D world/ }).click()
      await expectPaneOpens(page)
      await settled()
      shots.push(await shot(`${OS_NAME}-${tier}-open${o + 1}.png`))
      const log = await page.evaluate(() => {
        const w = window as unknown as { __odDiag?: unknown[]; __odCallers?: string[]; __odRand?: number }
        return { diag: w.__odDiag ?? [], callers: w.__odCallers ?? [], rand: w.__odRand ?? -1 }
      })
      opens.push(log)
      lines.push(`[od] ${tier} open${o + 1} rand ${log.rand} callers ${log.callers.length} events ${JSON.stringify(log.diag)}`)
      await page.locator('[data-testid="world-close"]').click()
      await expect(page.locator('[data-testid="world-view"]')).toHaveCount(0)
    }
    const diffs = shots.slice(1).map((b) => diff(shots[0], b))
    lines.push(`[od] ${tier} open1-vs-later ${JSON.stringify(diffs)}`)
    result[tier] = { diffs, opens }
  }
  fs.writeFileSync(path.join(OUT, `${OS_NAME}-opendiff.json`), `${JSON.stringify(result, null, 2)}\n`)
  console.log(lines.join('\n'))
})
