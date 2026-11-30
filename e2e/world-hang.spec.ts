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
  test.setTimeout(90_000)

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

    // The evidence line, once, with the World chunk's resource entry and how far the page got.
    const warned = rendererLog().filter((l) => l.includes('[lumopolis] still opening after'))
    expect(warned).toHaveLength(1)
    expect(warned[0]).toMatch(/console\.warning: \[lumopolis\] still opening after \d+ ms; world chunk: .*lumopolis-world\.js.*; document complete/)

    await slow.getByRole('button', { name: 'Try again' }).click()
    await expect(page.locator('[data-testid="world-view"]')).toBeVisible({ timeout: 60_000 })
    await expect(slow).toHaveCount(0)
    await expect(page.locator('[data-testid="world-pane-failed"]')).toHaveCount(0)
  })

  test('2. the renderer logged no console errors and threw no page errors', async () => {
    expect(problems).toEqual([])
  })
})
