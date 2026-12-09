/**
 * The native launch splash (1.65.1, main/launchSplash.ts + native/launchsplash) in the real app, Windows only.
 *
 * When the endpoint holds a launch, the window stays empty until the page paints. A launch that follows a held one
 * (the `launch-held` flag in the profile, launchNotice.ts) draws the splash natively over the window at once, and the
 * page's own splash (lib/bootSplash.ts) starts already settled under it and takes over unseen at the first paint:
 *   - the native splash is drawn (the module loaded, the frame composed, the window shown);
 *   - the page's splash starts settled, not with its intro;
 *   - the native one is gone once the page has painted;
 *   - the app answers its first click afterwards (the native window never takes a click: HTTRANSPARENT).
 */
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { quitApp, ensureE2eBuild } from './helpers/launch'

const SPLASH = '#boot-splash'
const TOUR = '[aria-labelledby="onboarding-title"]'

let app: ElectronApplication | null = null
const dirs: string[] = []

test.skip(process.platform !== 'win32', 'the native launch splash is Windows only')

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

function appLog(dir: string): string {
  try { return fs.readFileSync(path.join(dir, 'app.log'), 'utf8') } catch { return '' }
}

test('after a held launch the splash is drawn natively at once, hands over to the page, and the app takes its first click', async () => {
  test.setTimeout(120_000)
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-native-splash-'))
  dirs.push(userDataDir)
  const flag = path.join(userDataDir, 'launch-held')
  fs.writeFileSync(flag, '1')

  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
  delete env.TERMPOLIS_TEST_NO_SPLASH
  app = await electron.launch({
    args: [path.resolve('out/main/index.js'), `--user-data-dir=${userDataDir}`],
    env: { ...env, NODE_ENV: 'test' },
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')

  // The page's splash read the native one's state before its first frame, so it starts settled (no intro).
  await expect(page.locator(`${SPLASH}.bs-settled`)).toBeAttached({ timeout: 5_000 })

  // The native one was shown at once (the last launch was held) and drew its frame.
  await expect.poll(() => appLog(userDataDir), { timeout: 30_000 }).toMatch(/launch splash shown \d+ms after the window \(last launch held: true\)/)
  expect(appLog(userDataDir)).toMatch(/launch splash drawn in \d+ms \(\d+x\d+@/)
  expect(appLog(userDataDir)).not.toMatch(/launch splash (failed|could not show)/)

  // Once the page has painted the native splash is gone: its state answers null. (Whether the flag is kept for the
  // next launch depends on how long this one took: tests/main/launchNotice.test.ts covers that with a fake clock.)
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { termpolisLaunch?: { nativeSplash?: () => unknown } }).termpolisLaunch?.nativeSplash?.() ?? null,
  ), { timeout: 30_000 }).toBeNull()

  // The page's splash goes once the session loads, and the first click is the app's.
  await expect(page.locator(SPLASH)).toHaveCount(0, { timeout: 30_000 })
  const tour = page.locator(TOUR)
  await expect(tour).toBeVisible({ timeout: 15_000 })
  await page.locator('button:has-text("Skip tour")').first().click()
  await expect(tour).toBeHidden({ timeout: 5_000 })
})
