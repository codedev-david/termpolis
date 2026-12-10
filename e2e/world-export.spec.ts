/**
 * Lumopolis export in the real app (export plan, Task 13): what only the real Electron app can prove. The unit
 * suites prove the builder, the dialog and the IPC against fakes; e2e/export-page proves an exported file in five
 * browsers. This spec drives the whole path on a real project folder:
 *
 *   1. On an unlabelled world, the command palette's "export lumopolis world" opens the export dialog, which shows
 *      the low-coverage note with the smart Ask switch off (the bundled model is there, so the note, not the
 *      "no model" line, is what turns it off).
 *   2. Export ▸ Interactive world ▸ Export… writes the file (the save dialog answered through
 *      TERMPOLIS_TEST_WORLD_SAVE_FILE), and the file opened in a new window of the app, with every request but its
 *      own file refused, gets ready and answers a keyword Ask.
 *   3. Export ▸ Documentation ▸ Save… writes a page titled "How <project> works" with the cards' "What it does"
 *      heading and the sentence a connection's card says from the code.
 *
 * PROOF=1 records a video of every window under test-results/world-export-proof/ (kept local, never committed): the
 * export, the documentation, both files opened offline and three questions asked of the exported world.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { pathToFileURL } from 'url'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, paletteType, removeDirs, expectPaneOpens } from './helpers/world'
import { ask, askReady, cityClip, decodePng, NO_WEBGL, paint } from './export-page/helpers'
import { closeMore, toolbarControl } from './helpers/worldToolbar'
import { CARD_HEADINGS } from '../src/shared/world/cardFacts'
import { escapeHtml } from '../src/shared/world/html'
import type { WorldDoc } from '../src/shared/world/types'
import { attachRendererLogOnFailure } from './helpers/rendererLog'

attachRendererLogOnFailure()

const PROOF = process.env.PROOF === '1'

/**
 * The bundled embedding model's files (scripts/download-embedding-model.sh). Without them the export dialog shows
 * the "no model" line in place of the low-coverage note, so test 1 has nothing to prove: it skips locally and fails
 * in CI, where the model job must have restored them.
 */
const MODEL_DIR = path.resolve('resources', 'models', 'bge-small-en-v1.5')
const MODEL_FILES = ['tokenizer.json', path.join('onnx', 'model_quantized.onnx')]
const PROOF_DIR = path.resolve('test-results', 'world-export-proof')

let app: ElectronApplication
let page: Page
let userDataDir: string
let project: string
/** Where the exported files go, and the file whose text answers the app's save dialog. */
let outDir: string
let saveAnswer: string
const consoleErrors: string[] = []

/** In the proof video, a pause long enough to see what just happened; nothing otherwise. */
const beat = (ms = 1500): Promise<void> => (PROOF ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve())

test.beforeAll(async () => {
  ensureE2eBuild()
  project = makeRepo('notes', PROJECT_FILES)
  outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-world-export-'))
  saveAnswer = path.join(outDir, 'save-answer.txt')
  fs.writeFileSync(saveAnswer, '')
  if (PROOF) fs.rmSync(PROOF_DIR, { recursive: true, force: true })
  const launched = await launchWorldApp({
    env: { TERMPOLIS_TEST_WORLD_SAVE_FILE: saveAnswer },
    ...(PROOF ? { videoDir: PROOF_DIR } : {}),
    onPage: (p) => {
      p.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()) })
      p.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`))
    },
  })
  app = launched.app
  page = launched.page
  userDataDir = launched.userDataDir
})

test.afterAll(async () => {
  // Closing the app also finishes the proof video files.
  await quitApp(app)
  removeDirs([userDataDir, project, outDir])
})

const exportDialog = () => page.locator('[data-testid="world-export-dialog"]')
const documentDialog = () => page.locator('[data-testid="world-document-dialog"]')
const toast = () => page.locator('[data-testid="world-export-toast"]')

/** The world main stored for the project, read the way the pane reads it. */
async function worldDoc(): Promise<WorldDoc> {
  const doc = await page.evaluate(async (r) => {
    type Res<T> = { success: boolean; data?: T }
    const api = (window as unknown as { termpolis: { gitFindRoot: (c: string) => Promise<Res<string>>; worldGet: (c: string) => Promise<Res<unknown>> } }).termpolis
    const top = await api.gitFindRoot(r)
    const res = await api.worldGet(top.success && top.data ? top.data : r)
    return res.success ? res.data ?? null : null
  }, project)
  expect(doc, 'the world main stored for the project').not.toBeNull()
  return doc as WorldDoc
}

/**
 * Opens `file` in a new window of the app, with every request but the file itself (and data:/blob:) refused.
 * The page's own CSP (default-src/connect-src 'none') refuses a request before the route sees it, so `foreign`
 * stays empty even for a page that tries to reach out: what such an attempt leaves is a CSP violation on the
 * console, and close() fails on any of those (the export-page suite checks the CSP itself, request by request).
 */
async function openOffline(file: string, opts: { noWebGL?: boolean } = {}): Promise<{ win: Page; foreign: string[]; close(): Promise<void> }> {
  const own = pathToFileURL(file).href
  const [win, id] = await Promise.all([
    app.waitForEvent('window'),
    app.evaluate(async ({ BrowserWindow }) => {
      const w = new BrowserWindow({ width: 1280, height: 800, webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } })
      await w.loadURL('about:blank')
      return w.id
    }),
  ])
  const foreign: string[] = []
  await win.route('**/*', (route) => {
    const url = route.request().url()
    if (url === own || url.startsWith('data:') || url.startsWith('blob:')) return route.continue()
    foreign.push(url)
    return route.abort()
  })
  const errors: string[] = []
  win.on('pageerror', (e) => errors.push(String(e)))
  const refused: string[] = []
  win.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) refused.push(m.text()) })
  if (opts.noWebGL) await win.addInitScript(NO_WEBGL)
  await win.goto(own, { waitUntil: 'load', timeout: 60_000 })
  return {
    win,
    foreign,
    close: async () => {
      expect(errors, 'errors thrown in the opened file').toEqual([])
      expect(refused, 'requests the CSP refused in the opened file').toEqual([])
      await app.evaluate(({ BrowserWindow }, wid) => { BrowserWindow.fromId(wid)?.close() }, id)
    },
  }
}

test.describe.serial('Lumopolis export in the real app', () => {
  test.setTimeout(PROOF ? 240_000 : 120_000)

  test('0. Lumopolis opens on the project and draws its world', async () => {
    // This test's own waits add up to 150 s (expectPaneOpens' 60 s for the pane, then 30 + 30 + 30) besides the
    // terminal and the palette, so its budget covers them and a slow step fails at that step, with its own message.
    test.setTimeout(PROOF ? 300_000 : 180_000)
    await createTerminal(page, 'Notes', project)
    await paletteType(page, 'Open Lumopolis')
    await page.getByRole('button', { name: /^Open Lumopolis\s*See your project as a 3D world/ }).click()
    await expectPaneOpens(page)
    await expect(page.locator('[data-testid="world-project"]')).toHaveText(path.basename(project), { timeout: 30_000 })
    // A cold first map of this project takes about 4-5 s here (open to canvas, 3 cold launches), its status stage
    // under 1 s; 30 s is world-view.spec.ts's budget for the same wait.
    await expect(page.locator('[data-testid="world-canvas-host"] canvas')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('[data-testid="world-export"]')).toBeEnabled({ timeout: 30_000 })
    expect((await worldDoc()).buildings.length).toBeGreaterThan(1)
    await beat()
  })

  test('1. the palette opens the export dialog, and an unlabelled world shows the note with smart Ask off', async () => {
    const missing = MODEL_FILES.filter((f) => !fs.existsSync(path.join(MODEL_DIR, f)))
    if (missing.length > 0) {
      const why = `the bundled embedding model is missing (${missing.join(', ')} in ${MODEL_DIR}); run bash scripts/download-embedding-model.sh`
      if (process.env.CI) throw new Error(`The smart Ask note can't be tested: ${why}. CI restores it from the model job.`)
      test.skip(true, `Skipped: ${why}.`)
    }
    // The e2e turns Describe parts with AI off (helpers/world.ts), so the note says to turn it on.
    await paletteType(page, 'export lumopolis world')
    await page.getByRole('button', { name: /^Export Lumopolis world\s*Save the world as one page/ }).click()
    await expect(exportDialog()).toBeVisible()
    await expect(page.locator('[data-testid="world-export-size"]')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('[data-testid="world-export-note"]')).toHaveText(
      "Most parts aren't described yet, so smart Ask would mostly match file names. Turn on Describe parts with AI in Settings, then press Re-layout, or export with keyword Ask.",
    )
    // The model is there: the switch is off because of the note, not for want of a model.
    await expect(page.locator('[data-testid="world-export-keyword"]')).toHaveCount(0)
    const smart = exportDialog().getByRole('checkbox', { name: /Include smart Ask/ })
    await expect(smart).not.toBeChecked()
    await expect(smart).toBeEnabled()
    await beat()
    await exportDialog().getByRole('button', { name: 'Cancel' }).click()
    await expect(exportDialog()).toHaveCount(0)
  })

  test('2. Export ▸ Interactive world writes the file, and it opens offline in a new window and answers Ask', async () => {
    const file = path.join(outDir, 'notes world.html')
    fs.writeFileSync(saveAnswer, file)
    await page.locator('[data-testid="world-export"]').click()
    await expect(page.locator('[data-testid="world-export-menu"]')).toBeVisible()
    await beat(800)
    await page.locator('[data-testid="world-export-world"]').click()
    await expect(exportDialog()).toBeVisible()
    await expect(page.locator('[data-testid="world-export-size"]')).toBeVisible({ timeout: 30_000 })
    await beat()
    await exportDialog().getByRole('button', { name: 'Export…' }).click()
    await expect(toast()).toContainText(`Exported ${path.basename(file)}`, { timeout: 60_000 })
    await expect(exportDialog()).toHaveCount(0)
    expect(fs.statSync(file).size).toBeGreaterThan(100_000)
    await beat()

    const doc = await worldDoc()
    const opened = await openOffline(file)
    try {
      // Unlabelled, so the export was keyword-only: ready settles to keyword search.
      expect((await askReady(opened.win)).state).toBe('keyword')
      const named = doc.buildings.slice(0, PROOF ? 3 : 1)
      for (const b of named) {
        const ids = await ask(opened.win, b.name)
        expect(ids, `Ask "${b.name}" found that part`).toContain(b.id)
        await beat(2500)
      }
      expect(opened.foreign, 'requests the opened file made beyond itself').toEqual([])
    } finally {
      await opened.close()
    }
  })

  test('2a. an exported world draws the Holotable look, at the tier the engine picks, with the panels the app shows at that tier (look spec 5)', async () => {
    const file = path.join(outDir, 'notes world.html')
    expect(fs.existsSync(file), 'test 2 exported the world').toBe(true)
    const opened = await openOffline(file)
    try {
      const w = opened.win
      expect((await askReady(w)).state).toBe('keyword')
      type View = { software: boolean; tier: string; auto: boolean; shaderErrors: number; frames: number }
      const view = (): Promise<View | null> => w.evaluate(() => (window as unknown as { __worldExport: { view(): View | null } }).__worldExport.view())
      await expect.poll(async () => (await view())?.frames ?? 0, { timeout: 30_000 }).toBeGreaterThan(2)
      const v = (await view()) as View
      // the Holotable shaders compiled (none fell back), and the engine picks the tier (quality 'auto')
      expect(v.shaderErrors, 'Holotable shaders that failed to compile').toBe(0)
      expect(v.auto).toBe(true)
      expect(['high', 'low', 'flat']).toContain(v.tier)
      // Holotable's background (#010409) behind the city, and something of the city drawn on it
      expect(await w.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(1, 4, 9)')
      const shot = await w.screenshot({ clip: await cityClip(w) })
      const lit = paint(shot)
      expect(lit.lit, 'share of the city view that is not background').toBeGreaterThan(0.02)
      const box = await w.locator('.wx-view').boundingBox()
      if (!box) throw new Error('no 3D view on the page')
      const corner = decodePng(await w.screenshot({ clip: { x: box.x + 2, y: box.y + 2, width: 16, height: 16 } })).rgba
      expect([corner[0], corner[1], corner[2]].map((c, i) => Math.abs(c - [1, 4, 9][i])).reduce((a, b) => a + b), 'the view\'s corner is the theme background').toBeLessThanOrEqual(24)
      // The panels: glass (the blur) only over a city a GPU draws at High; opaque with no blur otherwise (look spec 3.7).
      const glass = !v.software && v.tier === 'high'
      const panel = await w.evaluate(() => {
        const el = document.querySelector('.wx-panel:not([hidden])') as HTMLElement | null
        const page = document.querySelector('.wx-page') as HTMLElement
        return { solid: page.hasAttribute('data-solid'), backdrop: el ? getComputedStyle(el).backdropFilter : 'no panel' }
      })
      test.info().annotations.push({ type: 'look', description: `software ${v.software}, tier ${v.tier}, lit ${(lit.lit * 100).toFixed(1)}%, ${lit.colours} colours, panels ${glass ? 'glass' : 'solid'}` })
      expect(panel).toEqual({ solid: !glass, backdrop: glass ? 'blur(10px)' : 'none' })
      expect(opened.foreign, 'requests the opened file made beyond itself').toEqual([])
    } finally {
      await opened.close()
    }
  })

  test('2b. an exported world without WebGL shows the 2D map in the same palette, with opaque panels (look spec 5.3)', async () => {
    const file = path.join(outDir, 'notes world.html')
    const opened = await openOffline(file, { noWebGL: true })
    try {
      const w = opened.win
      expect((await askReady(w)).state).toBe('keyword')
      await expect(w.locator('.wx-map2d')).toBeVisible()
      await expect(w.locator('canvas')).toHaveCount(0)
      expect(await w.evaluate(() => (window as unknown as { __worldExport: { view(): unknown } }).__worldExport.view())).toBeNull()
      // Holotable's background (#010409) behind the map and in its border strip, and its holo blue (#3fd0ff) in the plan
      expect(await w.evaluate(() => getComputedStyle(document.querySelector('.wx-map2d') as HTMLElement).backgroundColor)).toBe('rgb(1, 4, 9)')
      expect(await w.locator('.wx-map2d').innerHTML()).toContain('fill="#3fd0ff"')
      expect(await w.locator('.wx-page').getAttribute('data-solid')).toBe('')
      const backdrop = await w.evaluate(() => {
        const el = document.querySelector('.wx-panel:not([hidden])') as HTMLElement | null
        return el ? getComputedStyle(el).backdropFilter : 'no panel'
      })
      expect(backdrop).toBe('none')
      expect(opened.foreign, 'requests the opened file made beyond itself').toEqual([])
    } finally {
      await opened.close()
    }
  })

  test('3. Export ▸ Documentation writes the project\'s documentation page', async () => {
    const file = path.join(outDir, 'notes documentation.html')
    fs.writeFileSync(saveAnswer, file)
    await page.locator('[data-testid="world-export"]').click()
    await page.locator('[data-testid="world-export-document"]').click()
    await expect(documentDialog()).toBeVisible()
    const name = path.basename(project)
    await expect(documentDialog().getByRole('textbox', { name: 'Title' })).toHaveValue(name)
    await beat()
    await documentDialog().getByRole('button', { name: 'Save…' }).click()
    await expect(toast()).toContainText(`Exported ${path.basename(file)}`, { timeout: 60_000 })
    await expect(documentDialog()).toHaveCount(0)

    const html = fs.readFileSync(file, 'utf8')
    expect(html).toContain(`How ${escapeHtml(name)}`)
    expect(html).toContain(`>${escapeHtml(CARD_HEADINGS.whatItDoes)}<`)
    // A line no model described says, under "How it travels", what the code alone shows. One fixed sentence of the
    // fixture's: src/main/index.ts imports ./store (the main and store buildings), written out here rather than
    // worked out with the generator's own function, so a regression there can't carry the test with it.
    expect(html).toContain(escapeHtml('From the code: main imports code from store.'))

    if (PROOF) {
      const opened = await openOffline(file)
      try {
        await opened.win.evaluate(() => window.scrollTo({ top: 0 }))
        for (let y = 0; y < 6; y++) {
          await opened.win.mouse.wheel(0, 600)
          await beat(900)
        }
        expect(opened.foreign).toEqual([])
      } finally {
        await opened.close()
      }
    }
  })

  test('3b. each dialog of the pane keeps Tab inside it, closes alone on Esc and gives the focus back (A11Y Y4)', async () => {
    const pane = page.locator('[data-testid="world-view"]')
    const inside = (testid: string) => page.evaluate((id) => document.querySelector(`[data-testid="${id}"]`)?.contains(document.activeElement) === true, testid)
    /** Tab and Shift+Tab round the dialog, a focus moved to the toolbar behind it, then Esc: the dialog alone closes. */
    async function holds(testid: string): Promise<void> {
      const box = page.locator(`[data-testid="${testid}"]`)
      await expect(box).toBeVisible()
      // A dialog, but no aria-modal one: the pane behind it is inert instead, so the terminals stay in reach (fix round 1).
      expect(['dialog', 'alertdialog']).toContain(await box.getAttribute('role'))
      await expect(box).not.toHaveAttribute('aria-modal', /.*/)
      await expect.poll(() => inside(testid), `the ${testid} took the focus`).toBe(true)
      for (const key of ['Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
        await page.keyboard.press(key)
        expect(await inside(testid), `${key} kept the focus in the ${testid}`).toBe(true)
      }
      // A focus moved to the pane behind the dialog (a screen reader's cursor) comes back to it. The pane itself is
      // the one place behind it a focus can still go: what is on it is inert.
      await pane.focus()
      await expect.poll(() => inside(testid), `the ${testid} took the focus back`).toBe(true)
      await page.keyboard.press('Escape')
      await expect(box).toHaveCount(0)
      await expect(pane, 'Esc closed the dialog only, never the pane').toBeVisible()
    }

    await page.locator('[data-testid="world-export"]').click()
    await page.locator('[data-testid="world-export-world"]').click()
    await holds('world-export-dialog')
    // The menu item went with its menu: the focus is back on the Export button, which the dialog greyed.
    await expect(page.locator('[data-testid="world-export"]')).toBeFocused()

    await page.locator('[data-testid="world-export"]').click()
    await page.locator('[data-testid="world-export-document"]').click()
    await holds('world-document-dialog')
    await expect(page.locator('[data-testid="world-export"]')).toBeFocused()

    const relayout = page.locator('[data-testid="world-relayout"]')
    const inMore = !(await relayout.isVisible())
    if (inMore) await page.locator('[data-testid="world-more"]').click()
    await relayout.click()
    await expect(page.locator('[data-testid="world-relayout-cancel"]'), 'Cancel, not Re-layout, takes the focus').toBeFocused()
    await holds('world-relayout-confirm')
    // Back on Re-layout, or on the More button when Re-layout was in its menu: the menu gave its button the focus as it
    // closed, before the question opened.
    await expect(page.locator(`[data-testid="${inMore ? 'world-more' : 'world-relayout'}"]`)).toBeFocused()
  })

  test('3c. with Export up, the pane behind it takes no click and no typing, and the terminal is still in reach (A11Y fix round 1, I1)', async () => {
    const dialog = exportDialog()
    const card = page.locator('[data-testid="world-card"]')
    await expect(card).toHaveCount(0)
    // On the 2D map, whose parts are buttons of the page: a click that reached one would open its card.
    const fallback = page.locator('[data-testid="world-fallback"]')
    const to2d = !(await fallback.isVisible())
    if (to2d) {
      await (await toolbarControl(page, 'world-map2d')).click()
      await closeMore(page)
    }
    await expect(fallback.locator('[data-kind="building"]').first()).toBeVisible()
    const askInput = page.locator('[data-testid="world-ask-row"] input')
    await expect(askInput).toBeVisible()
    const terminalInput = '[data-terminal-id] .xterm-helper-textarea'
    const cdp = await page.context().newCDPSession(page)
    const axOf = async (selector: string): Promise<{ ignored: boolean; reasons: string[] }> => {
      const { root } = await cdp.send('DOM.getDocument', { depth: 0 })
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector })
      expect(nodeId, selector).toBeGreaterThan(0)
      const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false })
      const node = nodes[0] as { ignored: boolean; ignoredReasons?: { name: string }[] }
      return { ignored: node.ignored, reasons: (node.ignoredReasons ?? []).map((r) => r.name).sort() }
    }
    const terminalBefore = await axOf(terminalInput)
    expect((await axOf('[data-testid="world-ask-row"] input')).ignored, 'the Ask box is in the tree').toBe(false)
    // The spots to click are picked while the pane is live: points of each part (and of the Ask box) where a hit test
    // lands on that element itself, not clipped by the map's scroll area nor under another layer of the pane.
    const liveSpots = (selector: string): Promise<{ x: number; y: number }[]> => page.evaluate((sel) => {
      const out: { x: number; y: number }[] = []
      for (const el of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
        const r = el.getBoundingClientRect()
        if (r.width === 0 || r.height === 0) continue
        // A grid over the element, not only its centre: a part of the 2D map is a wide row whose centre can sit
        // under the dialog while its ends do not.
        for (const fy of [0.5, 0.25, 0.75]) {
          for (const fx of [0.5, 0.1, 0.9, 0.25, 0.75, 0.05, 0.95]) {
            const x = r.left + r.width * fx
            const y = r.top + r.height * fy
            if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue
            const at = document.elementFromPoint(x, y)
            if (at !== null && el.contains(at)) out.push({ x, y })
          }
        }
      }
      return out
    }, selector)
    // Where Export sits: opened once and cancelled, so the spots can be picked beside it with the pane still live. On a
    // small window (macOS) it covers every row of the 2D map in view, so the map is scrolled until a part shows beside it.
    await page.locator('[data-testid="world-export"]').click()
    await page.locator('[data-testid="world-export-world"]').click()
    await expect(dialog).toBeVisible()
    // Measured once it shows its info: it opens on 'Reading the world…' and grows when the info lands (macOS G1
    // 76cbcb65d: spots picked below the short box lay inside the whole one on the second open), as the second open is.
    await expect(dialog.locator('[data-testid="world-export-size"]')).toBeVisible()
    const box = await dialog.evaluate((d) => {
      const r = d.getBoundingClientRect()
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
    })
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)
    const beside = (p: { x: number; y: number }): boolean => p.x < box.left || p.x > box.right || p.y < box.top || p.y > box.bottom
    const parts = '[data-testid="world-fallback"] [data-kind="building"]'
    let partSpots = (await liveSpots(parts)).filter(beside)
    let geometry = ''
    for (let step = 0; partSpots.length === 0 && step < 60; step++) {
      const moved = await page.evaluate((sel) => {
        let el = document.querySelector<HTMLElement>(sel)?.parentElement ?? null
        while (el !== null && !(el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement
        if (el === null) return 'no scroller'
        const r = el.getBoundingClientRect()
        const before = el.scrollTop
        el.scrollTop = before + Math.max(40, el.clientHeight / 3)
        return el.scrollTop === before ? `scroller ${Math.round(r.top)}-${Math.round(r.bottom)} x ${Math.round(r.left)}-${Math.round(r.right)} at its end` : ''
      }, parts)
      await page.waitForTimeout(100)
      partSpots = (await liveSpots(parts)).filter(beside)
      if (moved !== '') { geometry = moved; break }
    }
    const askSpots = await liveSpots('[data-testid="world-ask-row"] input')
    const where = `dialog ${Math.round(box.top)}-${Math.round(box.bottom)} x ${Math.round(box.left)}-${Math.round(box.right)}, ${geometry}`
    expect(partSpots.length, `a part of the 2D map takes a click beside the dialog (${where})`).toBeGreaterThan(0)
    expect(askSpots.length, 'the Ask box takes a click').toBeGreaterThan(0)
    await page.locator('[data-testid="world-export"]').click()
    await page.locator('[data-testid="world-export-world"]').click()
    await expect(dialog).toBeVisible()
    await expect(dialog.locator('[data-testid="world-export-size"]')).toBeVisible()
    await expect.soft(page.locator('[data-testid="world-pane-scrim"]'), 'a scrim covers the pane').toBeVisible()
    await expect.poll(() => dialog.evaluate((d) => d.contains(document.activeElement)), 'Export took the focus').toBe(true)
    // Real clicks at spots of the pane the dialog leaves uncovered (a part of the 2D map, the Re-layout control or the
    // More button, the Ask box): each lands on the scrim or on an inert control, never on what is under it. The checks
    // are soft, so a run without the fix names every one that let a click through.
    const spot = (spots: { x: number; y: number }[]): Promise<{ x: number; y: number; hit: string } | null> => page.evaluate((list) => {
      const box = (document.querySelector('[data-testid="world-export-dialog"]') as HTMLElement).getBoundingClientRect()
      for (const { x, y } of list) {
        if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) continue
        const at = document.elementFromPoint(x, y) as HTMLElement | null
        return { x, y, hit: at?.dataset.testid ?? at?.tagName.toLowerCase() ?? '' }
      }
      return null
    }, spots)
    const partAt = await spot(partSpots)
    expect(partAt, 'a part of the 2D map lies outside the dialog').not.toBeNull()
    expect.soft(partAt?.hit, 'the scrim lies over the part').toBe('world-pane-scrim')
    await page.mouse.click((partAt as { x: number }).x, (partAt as { y: number }).y)
    await page.waitForTimeout(400)
    await expect.soft(card, 'a click on a part of the 2D map opened no card').toHaveCount(0)
    const relayout = page.locator('[data-testid="world-relayout"]')
    const control = (await relayout.isVisible()) ? relayout : page.locator('[data-testid="world-more"]')
    await control.click({ force: true })
    await page.waitForTimeout(400)
    await expect.soft(page.locator('[data-testid="world-relayout-confirm"]'), 'Re-layout opened no second dialog').toHaveCount(0)
    await expect.soft(page.locator('[data-testid="world-more-menu"]'), 'nor its menu').toHaveCount(0)
    await closeMore(page)
    // A click on the Ask box puts no caret there: what is typed next goes to the dialog, as it did before the click.
    const askAt = await spot(askSpots)
    expect(askAt, 'the Ask box lies outside the dialog').not.toBeNull()
    await page.mouse.click((askAt as { x: number }).x, (askAt as { y: number }).y)
    expect.soft(await askInput.evaluate((el) => el === document.activeElement), 'the Ask box took no focus').toBe(false)
    await page.keyboard.type('xyz')
    await expect.soft(askInput, 'nothing typed reached the Ask box').toHaveValue('')
    expect.soft(await dialog.evaluate((d) => d.contains(document.activeElement)), 'the focus stayed in Export').toBe(true)
    await expect(dialog).toBeVisible()
    // Inert, the pane behind the dialog is out of the accessibility tree; the terminal beside the pane is as it was (an
    // aria-modal dialog would take it out too on macOS, where Chromium prunes the tree to the dialog).
    try {
      expect((await axOf('[data-testid="world-ask-row"] input')).ignored, 'the Ask box is out of the tree').toBe(true)
      expect(await axOf(terminalInput), 'the terminal is in the tree as before').toEqual(terminalBefore)
    } finally {
      await cdp.detach()
    }
    // The terminal can still take the focus: the dialog is modal in the pane only.
    await page.locator(terminalInput).first().focus()
    expect(await page.evaluate(() => document.activeElement?.classList.contains('xterm-helper-textarea')), 'the terminal took the focus').toBe(true)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('[data-testid="world-pane-scrim"]')).toHaveCount(0)
    // Live again: a click at the same spot opens the part's card.
    await page.mouse.click((partAt as { x: number }).x, (partAt as { y: number }).y)
    await expect(card).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(card).toHaveCount(0)
    if (to2d) {
      await (await toolbarControl(page, 'world-map2d')).click()
      await closeMore(page)
    }
  })

  test('4. the renderer logged no error and threw nothing', () => {
    expect(consoleErrors).toEqual([])
  })
})
