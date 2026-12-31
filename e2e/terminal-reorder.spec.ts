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
import { titled } from './helpers/titled'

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

type Box = { x: number; y: number; width: number; height: number }

/** Both rows' boxes once three reads 100 ms apart agree, so nothing is still moving the list. */
async function stableBoxes(name: string, target: string): Promise<[Box, Box]> {
  const reads: string[] = []
  for (let i = 0; i < 30; i++) {
    const boxes = [await row(name).boundingBox(), await row(target).boundingBox()]
    reads.push(JSON.stringify(boxes))
    if (boxes[0] && boxes[1] && reads.length >= 3 && reads.slice(-3).every(r => r === reads[reads.length - 1])) return boxes as [Box, Box]
    await page.waitForTimeout(100)
  }
  throw new Error(`the boxes of ${name} and ${target} did not settle in 3 s: ${reads.join(' ')}`)
}

/**
 * dragTo presses on the source, then scrolls the target into view if it is not, then moves and releases. A
 * scroll while the button is down moves another row under the press point, and Chromium starts the drag
 * from whatever is under that point when the drag begins: on macOS (a shorter sidebar) Charlie was below
 * the sidebar's scroll region, the region scrolled ~75 px mid-drag, and dragstart named Charlie, which
 * dropped on itself. So both rows are brought into view first, and the drag starts only when both sit
 * wholly inside the region, where dragTo has nothing to scroll.
 */
async function dragRow(name: string, target: string, where: 'above' | 'below'): Promise<void> {
  await row(target).scrollIntoViewIfNeeded()
  await row(name).scrollIntoViewIfNeeded()
  const [from, box] = await stableBoxes(name, target)
  const region = await page.getByTestId('sidebar-scroll').boundingBox()
  if (!region) throw new Error('no box for the sidebar scroll region')
  const inside = (b: Box) => b.y >= region.y && b.y + b.height <= region.y + region.height
  if (!inside(from) || !inside(box)) {
    throw new Error(`${name} and ${target} do not both fit in the sidebar scroll region, so the drag would scroll it: `
      + JSON.stringify({ region, [name]: from, [target]: box }))
  }
  await row(name).dragTo(row(target), {
    targetPosition: { x: Math.min(40, box.width / 2), y: where === 'above' ? 3 : box.height - 3 },
  })
}

async function idOf(name: string): Promise<string> {
  return (await row(name).getAttribute('data-terminal-row')) ?? ''
}

async function setView(mode: 'Split View' | 'Tab View'): Promise<void> {
  // The toggle's title names the view it switches TO.
  const toggle = page.locator(`button${titled(mode)}`)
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
    // The Lumopolis first-run hint sits above the list in the same scroll region; seen as dismissed, it never shows
    // and the region has its height for the rows.
    fs.writeFileSync(path.join(e2eUserDataDir(LABEL), 'world-settings.json'), JSON.stringify({ worldHintDismissed: true }))
    await launchApp()
    // The New badge shows once the Lumopolis settings have answered: from then on the entry's height is final.
    await expect(page.getByTestId('sidebar-lumopolis-new')).toBeVisible({ timeout: 15000 })
    await expect(page.getByTestId('sidebar-lumopolis-hint')).toHaveCount(0)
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
