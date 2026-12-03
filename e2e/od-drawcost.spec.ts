/**
 * ODDRAW: test-only diag for the OPENDIFF draw-cost A/B (lead ruling 2026-12-03); never lands. One launch: the generated
 * big world (bigFiles(14), the same fixture on every arm) at 3840x2160 with the pane at its default width, the rig idle,
 * then 30 draws at a pinned pose (the first building whose id holds 'api', camera at its position + (36, 30, 36)), each
 * timed from its submit to its fence signalled (threeRenderer's __oddraw hook), for the variants full, nogrid, full.
 */
import { test, expect } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { bigFiles, createTerminal, expectPaneOpens, launchWorldApp, makeRepo, paletteType, removeDirs } from './helpers/world'

test('ODDRAW draw cost at 3840x2160, default pane, pinned pose', async () => {
  test.setTimeout(900_000)
  ensureE2eBuild()
  const dir = makeRepo('oddraw', bigFiles(14))
  const { app, page, userDataDir } = await launchWorldApp()
  try {
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 3840, height: 2160, deviceScaleFactor: 1, mobile: false })
    await expect.poll(() => page.evaluate(() => `${innerWidth}x${innerHeight}`), { timeout: 60_000 }).toBe('3840x2160')
    await createTerminal(page, 'Draw', dir)
    await paletteType(page, 'Open Lumopolis')
    await page.getByRole('button', { name: /^Open Lumopolis\s*See your project as a 3D world/ }).click()
    await expectPaneOpens(page)
    await expect(page.locator('[data-testid="world-canvas-host"] canvas')).toBeVisible({ timeout: 240_000 })
    await expect(page.locator('[data-testid="world-canvas-host"]')).toHaveCSS('visibility', 'visible', { timeout: 240_000 })
    const idle = (): Promise<string> => page.evaluate(() => {
      const p = (window as unknown as { __termpolis_world?: { drawn(): { changing: number; presented: number; visual: { flight: { active: boolean } } } } }).__termpolis_world
      if (!p) return 'no probe'
      const d = p.drawn()
      return d.changing === 0 && !d.visual.flight.active && d.presented > 0 ? 'idle' : `changing ${d.changing} flying ${d.visual.flight.active} presented ${d.presented}`
    })
    await expect.poll(idle, { timeout: 240_000 }).toBe('idle')
    await page.waitForTimeout(5000)
    await expect.poll(idle, { timeout: 120_000 }).toBe('idle')
    const tier = await page.evaluate(() => (window as unknown as { __termpolis_world: { drawn(): { perf: { tier: string }; buildings: number } } }).__termpolis_world.drawn().perf.tier)
    for (const variant of ['full', 'nogrid', 'full']) {
      const r = await page.evaluate((v) => (window as unknown as { __oddraw(n: number, v: string, pick: string, off: number[]): Promise<unknown> }).__oddraw(30, v, 'api', [36, 30, 36]), variant)
      console.log(`oddraw ${JSON.stringify({ tier, result: r })}`)
    }
  } finally {
    await quitApp(app)
    removeDirs([dir, userDataDir])
  }
})
