/**
 * Settings ▸ Processes, driven in the built app (1.64.5).
 *
 * The bug this guards: on a managed Windows PC the tab "hangs forever and never shows any processes to kill". The
 * unit suites prove the 60 s ceiling and the panel's 70 s watchdog with fake timers and fakes; this proves the real
 * chain (panel, preload bridge, IPC, main's scan, the OS) answers in a real window: Scan always ends in a list, the
 * empty text or the basic list, never an endless wait, and Refresh does it again.
 *
 * The scan is the process discovery endpoint security logs, so this runs only on a GitHub Actions runner, never on a
 * developer's machine.
 */

import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { e2eLaunchArgs, dismissOnboarding, quitApp, ensureE2eBuild } from './helpers/launch'
import { titled } from './helpers/titled'

const onRunner = process.env.GITHUB_ACTIONS === 'true'

let app: ElectronApplication
let page: Page

/** One of the states a finished scan leaves on the page. */
const RESOLVED = '[data-testid="processes-empty"], [data-testid="processes-summary"], [data-testid="processes-basic-note"], [data-testid="processes-error"]'

test.describe.serial('Settings ▸ Processes', () => {
  test.skip(!onRunner, 'scans the machine: GitHub Actions runners only')
  test.setTimeout(120_000)

  test.beforeAll(async () => {
    ensureE2eBuild()
    app = await electron.launch({ args: e2eLaunchArgs('processes-settings'), env: { ...process.env, NODE_ENV: 'test' } })
    page = await app.firstWindow()
    await dismissOnboarding(page)
    await page.waitForLoadState('domcontentloaded')
  })

  test.afterAll(async () => {
    if (app) await quitApp(app)
  })

  test('1. the tab scans nothing until Scan is pressed', async () => {
    await page.locator(`button${titled('Settings')}`).click()
    await page.locator('[data-testid="settings-tab-processes"]').click()
    await expect(page.locator('[data-testid="processes-scan"]')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('[data-testid="processes-waiting"]')).toHaveCount(0)
    await expect(page.locator(RESOLVED)).toHaveCount(0)
  })

  for (const [n, button] of [
    ['2', 'processes-scan'],
    ['3', 'processes-refresh'],
  ] as const) {
    test(`${n}. ${button === 'processes-scan' ? 'Scan' : 'Refresh'} resolves well inside the 60 s ceiling, with no error`, async () => {
      const started = Date.now()
      await page.locator(`[data-testid="${button}"]`).click()
      await expect(page.locator(RESOLVED).first()).toBeVisible({ timeout: 75_000 })
      await expect(page.locator('[data-testid="processes-waiting"]')).toHaveCount(0)
      const ms = Date.now() - started
      console.log(`[processes-e2e] ${process.platform}: ${button} resolved in ${(ms / 1000).toFixed(1)} s`)
      await expect(page.locator('[data-testid="processes-error"]')).toHaveCount(0)
      await expect(page.locator('[data-testid="processes-retry"]')).toHaveCount(0)
      expect(ms).toBeLessThan(60_000)
    })
  }
})
