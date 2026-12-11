import { expect, test } from '@playwright/test'
import { access, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSourceRegistry } from '../src/main/world/sources'
import { createWorldStore } from '../src/main/world/worldStore'
import { emptyDesignDoc } from '../src/shared/world/designPatch'
import { validateWorld } from '../src/shared/world/validate'
import { ensureE2eBuild, quitApp } from './helpers/launch'
import { expectPaneOpens, launchWorldApp, removeDirs } from './helpers/world'
import { toolbarControl } from './helpers/worldToolbar'
import { attachRendererLogOnFailure } from './helpers/rendererLog'

// The renderer's log on a failure, and a failure for React's update-depth error in it (OF-39 G1 addition).
attachRendererLogOnFailure()

test.beforeAll(() => ensureE2eBuild())

test('one source file makes one district and one part with no lines or tours', async () => {
  const { app, page, userDataDir } = await launchWorldApp()
  const root = await mkdtemp(join(tmpdir(), 'termpolis-world-one-'))
  try {
    await writeFile(join(root, 'app.ts'), 'export const app = true')
    await page.evaluate((folder) => {
      window.dispatchEvent(new CustomEvent('termpolis:openWorld', { detail: { folder } }))
    }, root)
    await expectPaneOpens(page)
    await expect.poll(() => page.evaluate(async (folder) => {
      const result = await window.termpolis.worldGet(folder)
      if (!result.success || !result.data || result.data.provisional) return null
      const { districts, buildings, edges } = result.data
      return { districts: districts.length, parts: buildings.map((b) => b.members), lines: edges.length }
    }, root), { timeout: 60_000 }).toEqual({ districts: 1, parts: [['app.ts']], lines: 0 })
    const tours = await toolbarControl(page, 'world-tours')
    await expect(tours).toBeDisabled()
    await expect(tours.locator('option')).toHaveText('No tours yet')
  } finally {
    await quitApp(app)
    removeDirs([root, userDataDir])
  }
})

test('an empty design opens in the scene with a hint', async () => {
  const { app, page, userDataDir } = await launchWorldApp()
  try {
    const key = 'design:empty'
    const doc = emptyDesignDoc(key, 5)
    expect(validateWorld(doc).ok).toBe(true)
    await createWorldStore(userDataDir).save(doc)
    await createSourceRegistry(userDataDir, { now: Date.now, exists: (p) => access(p).then(() => true, () => false) }).upsert({ kind: 'design', id: 'empty', title: 'Empty design' })
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('termpolis:openWorld')))
    await expectPaneOpens(page)
    await page.getByTestId('world-home').getByRole('button', { name: /Empty design/ }).click()
    await expect(page.getByTestId('world-canvas-host')).toBeVisible()
    await expect(page.getByTestId('world-view').getByText('Describe what to build.')).toBeVisible()
  } finally {
    await quitApp(app)
    removeDirs([userDataDir])
  }
})
