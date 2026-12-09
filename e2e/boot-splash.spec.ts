/**
 * The launch splash (1.64.7, lib/bootSplash.ts) in the real app, as a person meets it.
 *
 * e2e/global-setup.ts launches every other spec without the splash (TERMPOLIS_TEST_NO_SPLASH=1):
 * it covers the window until the session loads, and those specs click as soon as the page loads.
 * This spec clears that switch, so the splash shows here exactly as it does in a release:
 *   - it is up when the page has loaded, and goes by itself once the app has its session;
 *   - after it, the first-run tour answers its first click;
 *   - a click while it is up takes down the splash and nothing else: the click never reaches the
 *     app underneath.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { quitApp, ensureE2eBuild } from './helpers/launch'

const SPLASH = '#boot-splash'
const TOUR = '[aria-labelledby="onboarding-title"]'

let app: ElectronApplication | null = null
const dirs: string[] = []

async function launchWithSplash(label: string): Promise<Page> {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), `termpolis-splash-${label}-`))
  dirs.push(userDataDir)
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
  delete env.TERMPOLIS_TEST_NO_SPLASH
  app = await electron.launch({
    args: [
      path.resolve('out/main/index.js'),
      `--user-data-dir=${userDataDir}`,
      ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    ],
    env: { ...env, NODE_ENV: 'test' },
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return page
}

test.beforeAll(() => { ensureE2eBuild() })

test.afterEach(async () => {
  await quitApp(app)
  app = null
})

test.afterAll(() => {
  for (const d of dirs) {
    try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* temp dir */ }
  }
})

test('the splash is up at launch, goes by itself once the session loads, and the tour then takes its first click', async () => {
  test.setTimeout(120_000)
  const page = await launchWithSplash('ready')
  // The entry script puts it up before the page's DOMContentLoaded, and it stays at least 0.9 s.
  await expect(page.locator(SPLASH)).toBeAttached({ timeout: 5_000 })
  await expect(page.locator(SPLASH)).toContainText('Taking longer than usual', { useInnerText: false })
  // 1.65.0: the "loading" line is in it from the start, shown once the name card has had its moment.
  await expect(page.locator(SPLASH)).toContainText('Termpolis loading', { useInnerText: false })
  // No click, no key: the app's session arrives and the splash fades out (30 s is its hard cap).
  await expect(page.locator(SPLASH)).toHaveCount(0, { timeout: 30_000 })
  // A fresh profile shows the tour, under the splash all along; its first click is the tour's own.
  const tour = page.locator(TOUR)
  await expect(tour).toBeVisible({ timeout: 15_000 })
  await page.locator('button:has-text("Skip tour")').first().click()
  await expect(tour).toBeHidden({ timeout: 5_000 })
})

test('a click while the splash is up takes down the splash only: it never reaches the app underneath', async () => {
  test.setTimeout(120_000)
  const page = await launchWithSplash('click')
  const tour = page.locator(TOUR)
  // The tour is drawn at the first render, under the splash: find "Skip tour" there.
  const skip = page.locator('button:has-text("Skip tour")').first()
  await expect(skip).toBeAttached({ timeout: 5_000 })
  const box = await skip.boundingBox()
  expect(box).not.toBeNull()
  // Right on "Skip tour", while the splash still covers it (it stays at least 0.9 s, and fading it still covers).
  await expect(page.locator(SPLASH)).toBeAttached()
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2)
  await expect(page.locator(SPLASH)).toHaveCount(0, { timeout: 5_000 })
  // The click was the splash's: the tour is still up, and still answers its own click after.
  await expect(tour).toBeVisible()
  await skip.click()
  await expect(tour).toBeHidden({ timeout: 5_000 })
})
