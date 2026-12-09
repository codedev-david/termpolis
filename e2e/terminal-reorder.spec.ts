/**
 * 1.65.0 terminal reorder, in the real app with real mouse drags (Playwright dragTo drives
 * Chromium's own HTML5 drag and drop, so the drop line, the dataTransfer type and the handlers
 * all run as they do for a user):
 *  - drag a row in the sidebar list above or below another
 *  - the popover's Move up / Move down buttons
 *  - split view panes come in list order; dragging a pane header onto another pane swaps them,
 *    and the sidebar list follows
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { _electron as electron } from 'playwright'
import path from 'path'
import fs from 'fs'
import { e2eLaunchArgs, dismissOnboarding, e2eUserDataDir, quitApp, ensureE2eBuild, dismissOverlays } from './helpers/launch'

const LABEL = 'terminal-reorder'
const NAMES = ['Alpha', 'Bravo', 'Charlie', 'Delta']
let app: ElectronApplication
let page: Page

const launchEnv = { ...process.env, NODE_ENV: 'test', TERMPOLIS_TEST_AGENTS: '1', TERMPOLIS_TEST_TIMING: '1' }

async function launchApp(): Promise<void> {
  app = await electron.launch({ args: e2eLaunchArgs(LABEL), env: launchEnv })
  page = await app.firstWindow()
  await dismissOnboarding(page)
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(2000)
}

async function createTerminal(name: string): Promise<void> {
  await page.locator('button:has-text("+ Add Terminal")').first().click()
  const nameInput = page.locator('h2:has-text("New Terminal")').locator('..').locator('input').first()
  await nameInput.waitFor()
  await nameInput.fill(name)
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(row(name)).toBeVisible({ timeout: 15000 })
}

const row = (name: string) => page.locator('[data-terminal-row]').filter({ hasText: name }).first()

/** The names, top to bottom, as the sidebar shows them. */
async function listOrder(): Promise<string[]> {
  const texts = await page.locator('[data-terminal-row]').allInnerTexts()
  return texts.map(t => NAMES.find(n => t.includes(n)) ?? '?')
}

/** The names of the split view panes in DOM (= layout) order. */
async function paneOrder(): Promise<string[]> {
  const ids = await page.locator('[data-pane]').evaluateAll(els => els.map(e => e.getAttribute('data-pane') ?? ''))
  const byId = await rowIdsToNames()
  return ids.map(id => byId[id] ?? '?')
}

async function rowIdsToNames(): Promise<Record<string, string>> {
  const pairs = await page.locator('[data-terminal-row]').evaluateAll(els =>
    els.map(e => [e.getAttribute('data-terminal-row') ?? '', (e as HTMLElement).innerText]))
  const out: Record<string, string> = {}
  for (const [id, text] of pairs) out[id] = NAMES.find(n => text.includes(n)) ?? '?'
  return out
}

async function dragRow(name: string, target: string, where: 'above' | 'below'): Promise<void> {
  const box = await row(target).boundingBox()
  if (!box) throw new Error(`no box for ${target}`)
  await row(name).dragTo(row(target), {
    targetPosition: { x: Math.min(40, box.width / 2), y: where === 'above' ? 3 : box.height - 3 },
  })
}

async function idOf(name: string): Promise<string> {
  return (await row(name).getAttribute('data-terminal-row')) ?? ''
}

async function setView(mode: 'Split View' | 'Tab View'): Promise<void> {
  // The toggle's title names the view it switches TO.
  const toggle = page.locator(`button[title="${mode}"]`)
  if (await toggle.count()) {
    await toggle.click()
    await page.waitForTimeout(500)
  }
}

test.describe.serial('terminal reorder (1.65.0)', () => {
  test.beforeAll(async () => {
    ensureE2eBuild()
    fs.writeFileSync(
      path.join(e2eUserDataDir(LABEL), 'session.json'),
      JSON.stringify({ terminals: [], workspaces: [], defaultShell: 'powershell', viewMode: 'tabs' }),
    )
    await launchApp()
    for (const n of NAMES) await createTerminal(n)
    await expect.poll(listOrder).toEqual(NAMES)
  })

  test.afterAll(async () => {
    await quitApp(app)
  })

  test('dragging a row below another moves it there', async () => {
    await dragRow('Alpha', 'Charlie', 'below')
    await expect.poll(listOrder).toEqual(['Bravo', 'Charlie', 'Alpha', 'Delta'])
    // No drop line is left behind once the drop is done.
    await expect(page.locator('[data-drop-mark]')).toHaveCount(0)
  })

  test('dragging a row above another moves it there', async () => {
    await dragRow('Delta', 'Bravo', 'above')
    await expect.poll(listOrder).toEqual(['Delta', 'Bravo', 'Charlie', 'Alpha'])
  })

  test('dropping a row on itself changes nothing', async () => {
    await dragRow('Bravo', 'Bravo', 'below')
    await expect.poll(listOrder).toEqual(['Delta', 'Bravo', 'Charlie', 'Alpha'])
  })

  test('the popover Move up / Move down buttons move one step, and stop at the ends', async () => {
    await row('Charlie').click({ button: 'right' })
    const up = page.getByRole('button', { name: 'Move up' })
    await up.click()
    await expect.poll(listOrder).toEqual(['Delta', 'Charlie', 'Bravo', 'Alpha'])
    await up.click()
    await expect.poll(listOrder).toEqual(['Charlie', 'Delta', 'Bravo', 'Alpha'])
    await expect(up).toBeDisabled()
    await page.getByRole('button', { name: 'Move down' }).click()
    await expect.poll(listOrder).toEqual(['Delta', 'Charlie', 'Bravo', 'Alpha'])
    await page.keyboard.press('Escape')
    await dismissOverlays(page)
  })

  test('split view lays the panes out in list order', async () => {
    await setView('Split View')
    await expect(page.locator('[data-pane]')).toHaveCount(NAMES.length)
    await expect.poll(paneOrder).toEqual(['Delta', 'Charlie', 'Bravo', 'Alpha'])
  })

  test('dragging a pane header onto another pane swaps them, and the list follows', async () => {
    const delta = await idOf('Delta')
    const alpha = await idOf('Alpha')
    await page.locator(`[data-pane-header="${delta}"]`).dragTo(page.locator(`[data-pane="${alpha}"]`))
    await expect.poll(paneOrder).toEqual(['Alpha', 'Charlie', 'Bravo', 'Delta'])
    await expect.poll(listOrder).toEqual(['Alpha', 'Charlie', 'Bravo', 'Delta'])
    await expect(page.locator('[data-pane-drop]')).toHaveCount(0)
  })

  test('dragging a sidebar row in split view moves the pane too', async () => {
    await dragRow('Bravo', 'Alpha', 'above')
    await expect.poll(listOrder).toEqual(['Bravo', 'Alpha', 'Charlie', 'Delta'])
    await expect.poll(paneOrder).toEqual(['Bravo', 'Alpha', 'Charlie', 'Delta'])
  })
})
