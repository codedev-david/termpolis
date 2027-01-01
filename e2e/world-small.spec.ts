import { expect, test, type Locator, type Page } from '@playwright/test'
import { access, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSourceRegistry } from '../src/main/world/sources'
import { createWorldStore } from '../src/main/world/worldStore'
import { emptyDesignDoc } from '../src/shared/world/designPatch'
import { validateWorld } from '../src/shared/world/validate'
import { e2eShimEnv, ensureE2eBuild, quitApp } from './helpers/launch'
import { AWS_PROFILE, AWS_REGION, AWS_STACK, AZ_GROUP, AZ_SUBSCRIPTION, installStandInAws, installStandInAz, type StandIn } from './helpers/standInCloud'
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
    // Opening the list put a sign over the part on the map, and its box takes it away.
    const signs = page.locator('.lw-mark')
    await expect(signs.first()).toContainText('Possible: call in a loop')
    await (await toolbarControl(page, 'world-bottlenecks')).click()
    await menu.getByLabel('Show them on the map').uncheck()
    await expect(signs).toHaveCount(0)
  } finally {
    await quitApp(app)
    removeDirs([root, userDataDir])
  }
})

/** A project the cloud answers name, open on the map, with a stand-in for each cloud's CLI. */
async function withCloudWorld(body: (page: Page, clis: { az: StandIn; aws: StandIn }) => Promise<void>): Promise<void> {
  const cli = await mkdtemp(join(tmpdir(), 'termpolis-world-cli-'))
  const az = installStandInAz(join(cli, 'az'))
  const aws = installStandInAws(join(cli, 'aws'))
  const { app, page, userDataDir } = await launchWorldApp({ env: aws.env(az.env(e2eShimEnv('world-cloud'))) })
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
    await body(page, { az, aws })
  } finally {
    await quitApp(app)
    removeDirs([root, userDataDir, cli])
  }
}

for (const { cloud, account, group, commands, ran: verbs, card: said } of [
  { cloud: 'azure', account: AZ_SUBSCRIPTION.id, group: AZ_GROUP, commands: 8, ran: ['account list', 'group list', 'resource list', 'rest --method'], card: 'GET /orders' },
  { cloud: 'aws', account: AWS_PROFILE, group: `${AWS_STACK} (stack)`, commands: 12, ran: [
    'cloudformation list-stack-resources', 'cloudformation list-stacks', 'cloudwatch describe-alarms', 'cloudwatch get-metric-data', 'configure get', 'configure list-profiles',
    'ecs describe-services', 'rds describe-db-instances', 'resource-groups list-groups', 'xray get-service-graph',
  ], card: 'shop-db' },
] as const) {
  test(`${cloud} is read only after it is turned on and asked for, with the listed commands alone, and is gone when it is turned off`, () => withCloudWorld(async (page, { az, aws }) => {
    const [cli, other] = cloud === 'azure' ? [az, aws] : [aws, az]
    const menu = page.getByTestId('world-cloud-menu')
    const open = async () => {
      await (await toolbarControl(page, 'world-cloud')).click()
      await expect(menu).toBeVisible()
    }
    await open()
    await menu.getByTestId(`world-cloud-tab-${cloud}`).click()
    await expect(menu.getByTestId('world-cloud-commands').locator('li')).toHaveCount(commands)
    await menu.getByTestId('world-cloud-on').click()
    await expect(menu.getByTestId('world-cloud-choose')).toBeVisible()
    expect(cli.ran(), 'nothing ran before it was asked for').toEqual([])

    await menu.getByTestId('world-cloud-choose').click()
    await menu.getByTestId('world-cloud-account').selectOption(account, { timeout: 60_000 })
    await menu.getByLabel(group).check({ timeout: 60_000 })
    if (cloud === 'aws') await expect(menu.getByTestId('world-cloud-region')).toHaveValue(AWS_REGION)
    await menu.getByTestId('world-cloud-read').click()
    await expect(menu).toContainText('As of', { timeout: 60_000 })
    await expect(menu.getByRole('alert')).toHaveCount(0)
    const rows = menu.getByTestId('world-cloud-go')
    await expect(rows.first()).toContainText('shop-db')
    await expect(rows.first()).toContainText('Down')
    // It is running, but the stand-in says its last deploy failed.
    await expect(rows.filter({ hasText: 'shop-api' })).toContainText('Failing')
    await expect(rows.filter({ hasText: 'shop-api' })).toContainText('The last deploy failed.')
    await expect(menu.getByTestId('world-cloud-unmatched')).toContainText('shop-db')

    // The map has flown out to what was read. No sign is drawn under the open panel, so it is shut first.
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    // Both are signed on the 3D map itself, in words, and a sign opens its part.
    // By its whole name: a line's sign names both of its ends ("shop-api → shop-db").
    const sign = (name: string): Locator => page.locator('.lw-mark').filter({ has: page.getByText(name, { exact: true }) })
    await expect(sign('shop-db')).toContainText('Down')
    await expect(sign('shop-api')).toHaveCount(1)

    const card = page.getByTestId('world-card')
    await open()
    await rows.filter({ hasText: 'shop-api' }).click()
    await expect(menu).toHaveCount(0)
    await expect(card).toContainText('In the cloud')
    await expect(card).toContainText(said)

    const ran = cli.ran()
    expect([...new Set(ran.map(({ args }) => args.slice(0, 2).join(' ')))].sort()).toEqual([...verbs])
    for (const { args, cwd } of ran) {
      if (args[0] === 'rest') expect(args.slice(0, 3)).toEqual(['rest', '--method', 'get'])
      expect(cwd, 'never in the project').not.toContain('termpolis-world-cloud-')
    }

    await open()
    await menu.getByTestId('world-cloud-off').click()
    await expect(menu.getByTestId('world-cloud-on')).toBeVisible()
    await expect(card).not.toContainText('In the cloud')
    await expect(page.locator('.lw-mark')).toHaveCount(0)
    expect(cli.ran(), 'turning it off runs nothing').toHaveLength(ran.length)
    expect(other.ran(), 'the other cloud was never asked').toEqual([])
  }))
}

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
