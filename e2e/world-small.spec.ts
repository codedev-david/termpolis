import { expect, test } from '@playwright/test'
import { access, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSourceRegistry } from '../src/main/world/sources'
import { createWorldStore } from '../src/main/world/worldStore'
import { emptyDesignDoc } from '../src/shared/world/designPatch'
import { validateWorld } from '../src/shared/world/validate'
import { e2eShimEnv, ensureE2eBuild, quitApp } from './helpers/launch'
import { AZ_GROUP, AZ_SUBSCRIPTION, installStandInAz } from './helpers/standInAz'
import { expectPaneOpens, launchWorldApp, removeDirs, waitArrived } from './helpers/world'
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

test('a query inside a loop is listed under Bottlenecks, and choosing it opens its card with the place to look', async () => {
  const { app, page, userDataDir } = await launchWorldApp()
  const root = await mkdtemp(join(tmpdir(), 'termpolis-world-slow-'))
  try {
    await writeFile(join(root, 'orders.ts'), [
      "import { db } from './db'",
      'export async function totals(ids: string[]) {',
      '  const out = []',
      '  for (const id of ids) {',
      "    out.push(await db.query('select total from orders where id = $1', [id]))",
      '  }',
      '  return out',
      '}'
    ].join('\n'))
    await writeFile(join(root, 'db.ts'), 'export const db = { query: async (_sql: string, _args: unknown[]) => 0 }')
    await page.evaluate((folder) => {
      window.dispatchEvent(new CustomEvent('termpolis:openWorld', { detail: { folder } }))
    }, root)
    await expectPaneOpens(page)
    await waitArrived(page)
    // The finished map, not the first one drawn from the listing alone.
    await expect.poll(() => page.evaluate(async (folder) => {
      const result = await window.termpolis.worldGet(folder)
      return result.success && result.data && !result.data.provisional ? (result.data.bottlenecks?.list ?? []).map((b) => b.kind) : null
    }, root), { timeout: 60_000 }).toEqual(['loop-call'])

    await (await toolbarControl(page, 'world-bottlenecks')).click()
    const menu = page.getByTestId('world-bottlenecks-menu')
    await expect(menu).toContainText('nothing was timed')
    const found = menu.getByTestId('world-bottleneck-go')
    await expect(found).toHaveCount(1)
    await expect(found).toContainText('Call in a loop')
    await found.click()
    await expect(menu).toHaveCount(0)
    const card = page.getByTestId('world-card')
    await expect(card).toContainText('Possible bottleneck')
    await expect(card).toContainText('orders.ts:5')
  } finally {
    await quitApp(app)
    removeDirs([root, userDataDir])
  }
})

test('the cloud is read only after it is turned on and asked for, with the listed commands alone, and is gone when it is turned off', async () => {
  const cli = await mkdtemp(join(tmpdir(), 'termpolis-world-az-'))
  const az = installStandInAz(cli)
  const { app, page, userDataDir } = await launchWorldApp({ env: az.env(e2eShimEnv('world-cloud')) })
  const root = await mkdtemp(join(tmpdir(), 'termpolis-world-cloud-'))
  try {
    await mkdir(join(root, 'api'))
    await writeFile(join(root, 'api', 'package.json'), JSON.stringify({ name: 'shop-api' }))
    await writeFile(join(root, 'api', 'orders.ts'), 'export const orders = []')
    await page.evaluate((folder) => {
      window.dispatchEvent(new CustomEvent('termpolis:openWorld', { detail: { folder } }))
    }, root)
    await expectPaneOpens(page)
    await waitArrived(page)
    await expect.poll(() => page.evaluate(async (folder) => {
      const result = await window.termpolis.worldGet(folder)
      return result.success && result.data && !result.data.provisional ? Object.values(result.data.runtimeNames).flat() : null
    }, root), { timeout: 60_000 }).toEqual(['shop-api'])

    const menu = page.getByTestId('world-cloud-menu')
    const open = async () => {
      await (await toolbarControl(page, 'world-cloud')).click()
      await expect(menu).toBeVisible()
    }
    await open()
    await expect(menu.getByTestId('world-cloud-commands').locator('li')).toHaveCount(8)
    await menu.getByTestId('world-cloud-on').click()
    await expect(menu.getByTestId('world-cloud-choose')).toBeVisible()
    expect(az.ran(), 'nothing ran before it was asked for').toEqual([])

    await menu.getByTestId('world-cloud-choose').click()
    await menu.getByTestId('world-cloud-subscription').selectOption(AZ_SUBSCRIPTION.id, { timeout: 60_000 })
    await menu.getByLabel(AZ_GROUP).check({ timeout: 60_000 })
    await menu.getByTestId('world-cloud-read').click()
    await expect(menu).toContainText('As of', { timeout: 60_000 })
    const rows = menu.getByTestId('world-cloud-go')
    await expect(rows.first()).toContainText('shop-db')
    await expect(rows.first()).toContainText('Down')
    // It is running, but the stand-in says its last deploy failed (status 3).
    await expect(rows.filter({ hasText: 'shop-api' })).toContainText('Failing')
    await expect(rows.filter({ hasText: 'shop-api' })).toContainText('The last deploy failed.')
    await expect(menu.getByTestId('world-cloud-unmatched')).toContainText('shop-db')

    const card = page.getByTestId('world-card')
    await rows.filter({ hasText: 'shop-api' }).click()
    await expect(menu).toHaveCount(0)
    await expect(card).toContainText('In the cloud')
    await expect(card).toContainText('GET /orders')

    const ran = az.ran()
    const verbs = new Set(ran.map(({ args }) => args.slice(0, args.findIndex((a) => a.startsWith('-'))).join(' ')))
    expect([...verbs].sort()).toEqual(['account list', 'group list', 'resource list', 'rest'])
    for (const { args, cwd } of ran) {
      if (args[0] === 'rest') expect(args.slice(0, 3)).toEqual(['rest', '--method', 'get'])
      expect(cwd, 'never in the project').not.toContain('termpolis-world-cloud-')
    }

    await open()
    await menu.getByTestId('world-cloud-off').click()
    await expect(menu.getByTestId('world-cloud-on')).toBeVisible()
    await expect(card).not.toContainText('In the cloud')
    expect(az.ran(), 'turning it off runs nothing').toHaveLength(ran.length)
  } finally {
    await quitApp(app)
    removeDirs([root, userDataDir, cli])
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
