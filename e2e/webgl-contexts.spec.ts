/**
 * WebGL contexts: terminals and the 3D map share Chromium's limit of 16 active contexts per page
 * (content/renderer/webgraphicscontext3d_provider_impl.cc, Chromium 150 in Electron 43). Past it
 * Chromium loses the least recently flushed context with no throw and no warning.
 *
 * The CI runners have no GPU, so the app keeps terminals on the DOM renderer there. These specs put
 * two test-only scripts in the page before it loads (e2e/helpers/webglHarness.ts): a spoof that makes
 * the hardware probe answer yes, and a record of every WebGL context the page makes and loses. The
 * app is launched on SwiftShader, as the map specs are, so the page has WebGL at all.
 *
 * Each test launches its own app on its own profile, so one test's contexts never count in another's.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { HOLD_LOAD_ENV, dismissOnboarding, e2eLaunchArgs, e2eUserDataDir, ensureE2eBuild, firstWindowWithInitScripts, quitApp } from './helpers/launch'
import { makeRepo, PROJECT_FILES, removeDirs } from './helpers/world'
import { toolbarControl } from './helpers/worldToolbar'
import {
  CONTEXT_RECORD_SCRIPT, GPU_SPOOF_SCRIPT, glPanes, liveContexts, loseContext, probeWorkers, readContexts, spoofAnswers,
  startBlankWatch, stopBlankWatch, type RecordedContext,
} from './helpers/webglHarness'
import { HARD_WEBGL_CONTEXTS } from '../src/renderer/src/lib/webglBudget'

const SHELL = process.platform === 'win32' ? 'powershell' : 'bash'
/** The most contexts the app may hold at once: Chromium's 16, less a margin of 4 for anything else on the page (the budget's own constant). */
const HARD_CAP = HARD_WEBGL_CONTEXTS
/** Tab panes that keep a context, the visible one counted: it and the 7 hidden panes shown most recently (src/renderer/src/lib/webglBudget.ts MAX_WEBGL_CONTEXTS). */
const WARM = 8
const GRAPHICS_LOST = 'The 3D map paused: the graphics stopped. It comes back when they do.'

let app: ElectronApplication | null = null
const dirs: string[] = []

interface Launched {
  page: Page
  pageErrors: string[]
  pickFile: string
}

interface LaunchOptions {
  /** Terminals in the profile's one workspace (activated by activateWorkspace). */
  terminals?: number
  viewMode?: 'tabs' | 'split'
  /** The GPU spoof: without it the probe reads SwiftShader and terminals stay on the DOM renderer. */
  spoof?: boolean
}

/** One profile per test and per retry: a retried test must not inherit the failed attempt's session. */
function labelFor(base: string): string {
  return `webgl-${base}-${test.info().retry}`
}

/** The app's [webgl] console lines for the running test, with ms since its launch began (printed after each test). */
let webglNotes: string[] = []

async function launch(base: string, { terminals = 0, viewMode = 'tabs', spoof = true }: LaunchOptions = {}): Promise<Launched> {
  const label = labelFor(base)
  const userData = e2eUserDataDir(label)
  const list = Array.from({ length: terminals }, (_, i) => ({
    name: `T${i + 1}`, color: '#3b82f6', shellType: SHELL, cwd: process.cwd(), fontSize: 14, theme: 'dark', fontFamily: 'monospace',
  }))
  fs.writeFileSync(path.join(userData, 'session.json'), JSON.stringify({
    terminals: [],
    workspaces: terminals > 0 ? [{ id: `ws-${label}`, name: `WS-${label}`, terminals: list }] : [],
    defaultShell: SHELL,
    viewMode,
  }))
  // The map is named from the code alone: no model is asked to describe the parts.
  fs.writeFileSync(path.join(userData, 'world-settings.json'), JSON.stringify({ worldLabelling: false }))
  const pickFile = path.join(userData, 'pick.txt')
  const launchedAt = performance.now()
  app = await electron.launch({
    // Software GL (SwiftShader), as e2e/helpers/world.ts launches the map: a runner with no GPU has no WebGL
    // without it (Chromium no longer falls back to SwiftShader on its own).
    args: [...e2eLaunchArgs(label), '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    env: {
      ...(process.env as Record<string, string>),
      NODE_ENV: 'test',
      TERMPOLIS_TEST_AGENTS: '1',
      TERMPOLIS_TEST_WORLD_PROBE: '1',
      TERMPOLIS_TEST_WEBGL_PROBE: '1',
      TERMPOLIS_SMOKE_SKIP_PICKERS: '1',
      TERMPOLIS_TEST_WORLD_PICK_FILE: pickFile,
      ...HOLD_LOAD_ENV,
    },
  })
  // The window holds its page (HOLD_LOAD_ENV) until the scripts are on it, so they are in its first document.
  // app.context().addInitScript missed a window still attaching when it was added (window-first boot, 1.65.0):
  // SOAK-U 48240093996 ran 6 of this spec's launches with no __webglRecord at all.
  webglNotes = []
  const pageErrors: string[] = []
  const page = await firstWindowWithInitScripts(app, spoof ? [GPU_SPOOF_SCRIPT, CONTEXT_RECORD_SCRIPT] : [CONTEXT_RECORD_SCRIPT], async (p) => {
    // The app's own line per probe answer (webglSupport's settleHardware, FR-5): which renderer the terminals were given
    // and why, so a run whose panes never take WebGL can tell a late worker from a software answer. Logged, not asserted.
    // On before the page loads, so no early line is missed.
    p.on('console', (m) => { const t = m.text(); if (t.startsWith('[webgl]')) webglNotes.push(`${Math.round(performance.now() - launchedAt)} ms: ${t}`) })
    p.on('pageerror', (e) => pageErrors.push(`${e.name}: ${e.message}\n${e.stack ?? ''}`))
  })
  await page.waitForLoadState('domcontentloaded')
  await dismissOnboarding(page)
  return { page, pageErrors, pickFile }
}

/** Activates the profile's workspace and waits until each of its terminals shows its shell's prompt. */
async function activateWorkspace(page: Page, count: number): Promise<string[]> {
  const expand = page.locator('button[title="Expand sidebar"]')
  if (await expand.isVisible().catch(() => false)) await expand.click()
  await page.locator('aside').getByText(/^WS-webgl-/).first().click()
  await expect.poll(async () => (await terminalIds(page)).length, { timeout: 30_000 }).toBe(count)
  const ids = await terminalIds(page)
  for (const id of ids) {
    await expect.poll(async () => (await terminalText(page, id)).trim().length, { message: `terminal ${id} shows its prompt`, timeout: 60_000 }).toBeGreaterThan(0)
  }
  return ids
}

async function terminalIds(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const s = (window as unknown as { __termpolis_test_state?: () => { terminals: { id: string }[] } }).__termpolis_test_state?.()
    return s ? s.terminals.map((t) => t.id) : []
  })
}

async function terminalText(page: Page, id: string): Promise<string> {
  return page.evaluate((tid) => (window as unknown as { __termpolis_terminal_text?: (id?: string) => string }).__termpolis_terminal_text?.(tid) ?? '', id)
}

async function terminalLines(page: Page, id: string): Promise<string[]> {
  return page.evaluate((tid) => (window as unknown as { __termpolis_terminal_lines?: (id?: string) => string[] }).__termpolis_terminal_lines?.(tid) ?? [], id)
}

async function cursorLine(page: Page, id: string): Promise<string> {
  return page.evaluate((tid) => (window as unknown as { __termpolis_cursor_line?: (id?: string) => string }).__termpolis_cursor_line?.(tid) ?? '', id)
}

async function setActive(page: Page, id: string): Promise<void> {
  await page.evaluate((tid) => (window as unknown as { __setActiveTerminal: (id: string) => void }).__setActiveTerminal(tid), id)
}

async function toSplit(page: Page): Promise<void> {
  await page.locator('button[title="Split View"]').first().click()
  await expect(page.locator('button[title="Tab View"]').first()).toBeVisible()
}

/**
 * Holds every animation frame callback of the page back, in the order they were asked for, until ms have passed or
 * releaseFrames runs them: a frame that stalls and then ends. xterm syncs its scroll area, and draws, in animation frames.
 */
async function holdFrames(page: Page, ms: number): Promise<void> {
  await page.evaluate((delay) => {
    const w = window as unknown as { requestAnimationFrame: typeof requestAnimationFrame; __frameReal?: typeof requestAnimationFrame; __frameHeld?: { cb: FrameRequestCallback; timer: number; done: boolean }[] }
    if (w.__frameReal) return
    const real = w.requestAnimationFrame.bind(window)
    const held: { cb: FrameRequestCallback; timer: number; done: boolean }[] = []
    const run = (item: { cb: FrameRequestCallback; timer: number; done: boolean }): void => {
      if (item.done) return
      item.done = true
      clearTimeout(item.timer)
      item.cb(performance.now())
    }
    w.__frameReal = real
    w.__frameHeld = held
    w.requestAnimationFrame = (cb) => real(() => {
      const item = { cb, timer: 0, done: false }
      item.timer = window.setTimeout(() => run(item), delay)
      held.push(item)
    })
  }, ms)
}

/** Ends the stall: the held frames run now, in order, and animation frames are the browser's again. */
async function releaseFrames(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { requestAnimationFrame: typeof requestAnimationFrame; __frameReal?: typeof requestAnimationFrame; __frameHeld?: { cb: FrameRequestCallback; timer: number; done: boolean }[] }
    if (!w.__frameReal) return
    w.requestAnimationFrame = w.__frameReal
    delete w.__frameReal
    const held = w.__frameHeld ?? []
    delete w.__frameHeld
    for (const item of held) { if (!item.done) { item.done = true; clearTimeout(item.timer); item.cb(performance.now()) } }
  })
}

/** True when the pane draws with the DOM renderer: its rows are in the page with text in them. */
async function onDom(page: Page, id: string): Promise<boolean> {
  return page.evaluate((tid) => {
    const rows = document.querySelector(`[data-terminal-id="${tid}"] .xterm-rows`)
    return !!rows && (rows.textContent ?? '').trim().length > 0
  }, id)
}

/** The budget's own books (TERMPOLIS_TEST_WEBGL_PROBE), or null where the build has no such probe. */
async function ledger(page: Page): Promise<{ held: string[] } | null> {
  return page.evaluate(() => (window as unknown as { __termpolis_webgl?: () => { held: string[] } }).__termpolis_webgl?.() ?? null)
}

/** Where the build has the budget probe: the members it says hold a context are exactly the ones the record sees drawing with one. */
async function expectLedgerMatches(page: Page): Promise<void> {
  const books = await ledger(page)
  if (books === null) return
  const record = await readContexts(page)
  const mapLive = liveContexts(record).some((c) => c.kind === 'map' && c.attached)
  const seen = [...(await glPanes(page)), ...(mapLive ? ['world-map'] : [])].sort()
  expect([...books.held].sort(), 'the budget holds exactly the contexts the page draws with').toEqual(seen)
}

function evictions(record: RecordedContext[]): RecordedContext[] {
  return record.filter((c) => c.evicted > 0)
}

const drawn = (page: Page): Promise<{ frames: number; buildings: number } | null> => page.evaluate(() => {
  const w = window as unknown as { __termpolis_world?: { drawn(): { frames: number; buildings: number } } }
  return w.__termpolis_world?.drawn() ?? null
})

/** Opens the map of a small project folder from the Lumopolis home (the folder dialog answered by the pick file). */
async function openMap(page: Page, pickFile: string): Promise<void> {
  const dir = makeRepo('webgl-map', PROJECT_FILES)
  dirs.push(dir)
  fs.writeFileSync(pickFile, dir)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('ControlOrMeta+k')
  const input = page.getByPlaceholder('Type a command...')
  await expect(input).toBeVisible()
  await input.fill('Open Lumopolis')
  await page.getByRole('button', { name: /^Open Lumopolis\s*See your project as a 3D world/ }).click()
  const pane = page.locator('[data-testid="world-view"]')
  await expect(pane).toBeVisible({ timeout: 60_000 })
  const home = page.getByTestId('world-home')
  if (!(await home.isVisible().catch(() => false))) await page.getByRole('combobox', { name: 'Worlds' }).selectOption('__home')
  await expect(home).toBeVisible()
  await home.getByRole('button', { name: /^Open a folder/ }).click()
  await expect(page.locator('[data-testid="world-canvas-host"] canvas')).toBeVisible({ timeout: 120_000 })
  await expect.poll(async () => (await drawn(page))?.buildings ?? 0, { message: 'the map is drawn', timeout: 120_000 }).toBeGreaterThan(0)
}

/**
 * The map shows in 3D: no notice and no 2D fallback, its canvas holds a live context, and the world is built on it.
 * (Frames are drawn only while something moves, so a still map's frame count says nothing by itself.)
 */
async function expectMap3d(page: Page): Promise<void> {
  await expect(page.locator('[data-testid="world-notice"]'), 'no graphics notice').toHaveCount(0)
  await expect(page.locator('[data-testid="world-fallback"]'), 'no 2D fallback').toHaveCount(0)
  const live = liveContexts(await readContexts(page)).filter((c) => c.kind === 'map' && c.attached)
  expect(live.length, 'one live map context on the page').toBe(1)
  await expect.poll(async () => (await drawn(page))?.buildings ?? 0, { message: 'the world is built in 3D', timeout: 30_000 }).toBeGreaterThan(0)
  await expect.poll(async () => (await drawn(page))?.frames ?? 0, { message: 'the 3D map drew frames', timeout: 30_000 }).toBeGreaterThan(0)
}

test.describe('WebGL contexts', () => {
  test.setTimeout(240_000)

  test.beforeAll(() => { ensureE2eBuild() })
  test.afterEach(async () => {
    console.log(`webgl answers (${test.info().title.slice(0, 40)}): ${webglNotes.join(' | ') || 'none seen'}`)
    webglNotes = []
    await quitApp(app); app = null
  })
  test.afterAll(() => { removeDirs(dirs) })

  test('pin: under the test GPU spoof, xterm WebGL panes draw, type and tear down with no page error', async () => {
    const { page, pageErrors } = await launch('spike', { terminals: 4 })
    const ids = await activateWorkspace(page, 4)
    await toSplit(page)
    // Every split pane is on screen: each takes a WebGL context in its .xterm.
    await expect.poll(async () => (await glPanes(page)).length, { timeout: 20_000 }).toBe(4)
    expect(await spoofAnswers(page)).toBeGreaterThan(0)
    // The real GL under the spoof (the vendor is not spoofed): SwiftShader on a runner.
    console.log(`spike GL vendor: ${await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2')
      const dbg = gl?.getExtension('WEBGL_debug_renderer_info')
      const vendor = dbg && gl ? String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL)) : 'none'
      gl?.getExtension('WEBGL_lose_context')?.loseContext()
      return vendor
    })}`)
    for (const id of ids) await expect(page.locator(`[data-terminal-id="${id}"] .xterm-rows`)).toHaveCount(0)

    // Typing reaches the shell and its echo comes back into the WebGL pane's buffer.
    const target = ids[1]
    await page.locator(`[data-terminal-id="${target}"] .xterm`).first().click()
    await page.waitForTimeout(1500)
    await page.keyboard.type('echo ctxevict_spike_$((6*7))', { delay: 20 })
    await page.keyboard.press('Enter')
    // bash's arithmetic and PowerShell's subexpression both expand $((6*7)) to 42: only the shell's output says 42.
    await expect.poll(() => terminalText(page, target), { timeout: 20_000 }).toContain('ctxevict_spike_42')

    // A while drawing, then back to tabs and to split again: panes hide and show, and their addons come and go.
    await page.waitForTimeout(8000)
    await page.locator('button[title="Tab View"]').first().click()
    await page.waitForTimeout(5000)
    await toSplit(page)
    await page.waitForTimeout(5000)

    const record = await readContexts(page)
    console.log(`spike contexts: ${JSON.stringify(record.map((c) => [c.id, c.kind, c.contextLost, c.collected, c.lostAt.length, c.evicted]))}`)
    expect(pageErrors, pageErrors.join('\n---\n')).toEqual([])
    await page.screenshot({ path: test.info().outputPath('split-webgl.png') })
  })

  test('pin: without the GPU spoof, SwiftShader reads as software and every terminal stays on the DOM renderer', async () => {
    const { page } = await launch('nospoof', { terminals: 4, spoof: false })
    const ids = await activateWorkspace(page, 4)
    await toSplit(page)
    await page.waitForTimeout(3000)
    for (const id of ids) expect(await onDom(page, id), `terminal ${id} draws with the DOM renderer`).toBe(true)
    expect((await readContexts(page)).filter((c) => c.kind === 'terminal'), 'no terminal made a WebGL context').toEqual([])
  })

  test('pin: Chromium allows 16 active contexts: the 17th loses the least recently flushed, and gives it no restore within 5 s', async () => {
    const { page } = await launch('chromium-limit')
    await page.waitForTimeout(2000)
    expect(liveContexts(await readContexts(page)), 'the page holds no context before the test makes its own').toEqual([])
    const result = await page.evaluate(async () => {
      const made: { canvas: HTMLCanvasElement; gl: WebGL2RenderingContext; lost: number; restored: number }[] = []
      const make = (): void => {
        const canvas = document.createElement('canvas')
        const gl = canvas.getContext('webgl2', { antialias: false }) as WebGL2RenderingContext
        const m = { canvas, gl, lost: 0, restored: 0 }
        canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); m.lost++ })
        canvas.addEventListener('webglcontextrestored', () => { m.restored++ })
        made.push(m)
      }
      const flush = (i: number): void => { const gl = made[i].gl; gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.flush() }
      for (let i = 0; i < 16; i++) { make(); flush(i) }
      await new Promise((r) => setTimeout(r, 200))
      // Every context but #4 draws again: #4 is now the least recently flushed.
      for (let i = 0; i < 16; i++) if (i !== 4) flush(i)
      await new Promise((r) => setTimeout(r, 200))
      make()
      flush(16)
      await new Promise((r) => setTimeout(r, 5000))
      return made.map((m) => ({ lost: m.lost, restored: m.restored, contextLost: m.gl.isContextLost() }))
    })
    expect(result.map((r, i) => (r.lost > 0 ? i : -1)).filter((i) => i >= 0), 'only the least recently flushed context is lost').toEqual([4])
    expect(result[4].restored, 'Chromium does not restore it while the 16 others live').toBe(0)
    expect(result[4].contextLost).toBe(true)
    // The record sees what the page saw: one eviction, on the same context.
    const evicted = evictions(await readContexts(page))
    expect(evicted.length).toBe(1)
  })

  test('pin: tab panes keep up to 8 warm contexts in all, the visible one and the hidden ones shown most recently', async () => {
    const { page } = await launch('warm', { terminals: 10 })
    const ids = await activateWorkspace(page, 10)
    for (const id of ids) { await setActive(page, id); await page.waitForTimeout(700) }
    await expect.poll(async () => (await glPanes(page)).sort(), { timeout: 10_000 }).toEqual(ids.slice(10 - WARM).sort())
    expect(evictions(await readContexts(page))).toEqual([])
    await expectLedgerMatches(page)
  })

  test('R1: 18 visible split panes: Chromium loses no context, at most 12 hold one, and every pane draws in every frame', async () => {
    const { page } = await launch('r1', { terminals: 18 })
    const ids = await activateWorkspace(page, 18)
    await toSplit(page)
    await page.waitForTimeout(2000)
    await startBlankWatch(page, ids)
    await page.waitForTimeout(6000)
    const watch = await stopBlankWatch(page)
    const record = await readContexts(page)
    expect(evictions(record).map((c) => [c.id, c.kind]), 'Chromium lost no context on its own').toEqual([])
    expect(watch.frames, 'the watch saw frames').toBeGreaterThan(30)
    expect(watch.blank, 'no pane showed a blank frame').toEqual({})
    const gl = await glPanes(page)
    expect(gl.length, 'at most 12 panes hold a WebGL context').toBeLessThanOrEqual(HARD_CAP)
    // Under the spoof every pane may draw on WebGL, and the budget gives visible members a context up to its cap
    // (webglBudget.ts rule 1), so exactly the cap hold one: a page whose panes all fell to the DOM fails here.
    expect(gl.length, 'under the spoof, exactly the 12 the budget allows hold a WebGL context').toBe(HARD_CAP)
    expect(liveContexts(record).length, 'the page holds at most 12 live contexts').toBeLessThanOrEqual(HARD_CAP)
    for (const id of ids) if (!gl.includes(id)) expect(await onDom(page, id), `pane ${id} past the 12 draws on the DOM renderer`).toBe(true)
    await expectLedgerMatches(page)
  })

  test('R1 with the map: the open map counts, so with 15 split panes Chromium loses nothing and the map keeps drawing', async () => {
    const { page, pickFile } = await launch('r1map', { terminals: 15 })
    const ids = await activateWorkspace(page, 15)
    await toSplit(page)
    await page.waitForTimeout(2000)
    await openMap(page, pickFile)
    await page.waitForTimeout(3000)
    const record = await readContexts(page)
    expect(evictions(record).map((c) => [c.id, c.kind]), 'Chromium lost no context on its own').toEqual([])
    await expectMap3d(page)
    expect(liveContexts(record).length, 'the page holds at most 12 live contexts').toBeLessThanOrEqual(HARD_CAP)
    expect((await glPanes(page)).length, 'the map takes one of the 12').toBeLessThanOrEqual(HARD_CAP - 1)
    // The map is pinned (ranked first), so it and exactly 11 panes fill the cap (webglBudget.ts rule 1).
    expect((await glPanes(page)).length, 'under the spoof, the map and exactly 11 panes hold the 12').toBe(HARD_CAP - 1)
    for (const id of ids) {
      const gl = await glPanes(page)
      if (!gl.includes(id)) expect(await onDom(page, id), `pane ${id} draws on the DOM renderer`).toBe(true)
    }
    await expectLedgerMatches(page)
  })

  test('R2: a terminal whose context is lost for good draws on the DOM within 250 ms of the lost event, is never blank for 3 s, and draws on WebGL again after the backoff', async () => {
    const { page } = await launch('r2', { terminals: 4 })
    const ids = await activateWorkspace(page, 4)
    await toSplit(page)
    await expect.poll(async () => (await glPanes(page)).length, { timeout: 20_000 }).toBe(4)
    const target = ids[1]
    const before = (await readContexts(page)).find((c) => c.terminalId === target && !c.contextLost && c.attached)
    expect(before, 'the pane holds a context').toBeTruthy()
    // Where the time goes, logged with it: the lost event, the canvas leaving the pane (the DOM renderer put back), the
    // DOM rows written, and the frames between.
    const timing = await page.evaluate(async ([id, tid]) => {
      const rec = (window as unknown as { __webglRecord: { lose: (id: number, ms: number | null) => boolean; read: () => Array<{ id: number; lostAt: number[] }> } }).__webglRecord
      const pane = document.querySelector(`[data-terminal-id="${tid}"]`) as HTMLElement
      const canvases = Array.from(pane.querySelectorAll('canvas'))
      const marks: { detached: number; written: number; returned: number } = { detached: -1, written: -1, returned: -1 }
      // Long tasks between the loss and the first frame with rows (driver time: Chromium tears the context down
      // synchronously in loseContext, then sends the lost event on a 0 ms task).
      const longs: Array<[number, number]> = []
      let po: PerformanceObserver | null = null
      const t0 = performance.now()
      const noteLongs = (list: PerformanceEntryList) => { for (const e of list) longs.push([Math.round(e.startTime - t0), Math.round(e.duration)]) }
      try {
        po = new PerformanceObserver((l) => noteLongs(l.getEntries()))
        po.observe({ type: 'longtask' })
      } catch { po = null }
      const watch = new MutationObserver(() => {
        const t = performance.now() - t0
        if (marks.detached < 0 && canvases.some((c) => !c.isConnected)) marks.detached = t
        const rows = pane.querySelector('.xterm-rows')
        if (marks.written < 0 && rows && (rows.textContent ?? '').trim().length > 0) marks.written = t
      })
      watch.observe(pane, { childList: true, subtree: true, characterData: true })
      const frames: number[] = []
      rec.lose(id as number, null)
      marks.returned = performance.now() - t0
      let elapsed = -1
      for (;;) {
        await new Promise((r) => requestAnimationFrame(r))
        frames.push(Math.round(performance.now() - t0))
        const rows = pane.querySelector('.xterm-rows')
        if (rows && (rows.textContent ?? '').trim().length > 0) { elapsed = performance.now() - t0; break }
        if (performance.now() - t0 > 8000) break
      }
      watch.disconnect()
      if (po) { noteLongs(po.takeRecords()); po.disconnect() }
      const lostAt = rec.read().find((e) => e.id === id)?.lostAt ?? []
      return { elapsed, event: lostAt.length ? lostAt[0] - t0 : -1, returned: Math.round(marks.returned), detached: Math.round(marks.detached), written: Math.round(marks.written), frames, longs }
    }, [before!.id, target] as const)
    const elapsed = timing.elapsed
    // Driver time (the loseContext call returning, then Chromium's lost event) and product time (the lost event to the
    // first frame with DOM rows), apart.
    const product = timing.event >= 0 && elapsed >= 0 ? elapsed - timing.event : -1
    console.log(`R2: the DOM renderer drew ${elapsed.toFixed(0)} ms after the loss (call returned ${timing.returned} ms, lost event ${Math.round(timing.event)} ms, canvas off ${timing.detached} ms, rows written ${timing.written} ms, frames at ${timing.frames.join(',')}); product (lost event to frame) ${product.toFixed(0)} ms, driver share ${elapsed > 0 && timing.event >= 0 ? ((100 * timing.event) / elapsed).toFixed(0) : '-'}%; long tasks ${timing.longs.map(([s, d]) => `${s}+${d}`).join(',') || 'none'}`)
    expect(elapsed, 'the pane drew on the DOM at all').toBeGreaterThanOrEqual(0)
    expect(timing.event, 'the page saw the lost event').toBeGreaterThanOrEqual(0)
    // Product time: from the first lost listener (the harness's own, added first) to the first frame with DOM rows.
    // The time before the event is Chromium's (loseContext tears the context down synchronously, then sends the event
    // on a 0 ms task; 78-883 ms on CI's software GL), logged above with no bound of its own.
    expect(product, 'the DOM renderer drew within 250 ms of the lost event').toBeLessThanOrEqual(250)
    // The user-visible promise, end to end (the spec's "no 3 s blank"): from the loseContext call to that frame.
    expect(elapsed, 'the pane was never blank for 3 s after the loss').toBeLessThan(3000)
    await expect.poll(async () => (await glPanes(page)).includes(target), { message: 'the pane is granted a new context after the backoff', timeout: 8000 }).toBe(true)
    const after = await readContexts(page)
    expect(after.find((c) => c.id === before!.id)!.contextLost, 'the lost context stays lost').toBe(true)
    expect(evictions(after)).toEqual([])
    await expectLedgerMatches(page)
  })

  test('R3: after a loss, a pane shown again draws on WebGL: the budget does not keep counting a context it lost', async () => {
    const { page } = await launch('r3', { terminals: 3 })
    const ids = await activateWorkspace(page, 3)
    await setActive(page, ids[0])
    await expect.poll(async () => (await glPanes(page)).includes(ids[0]), { timeout: 20_000 }).toBe(true)
    const held = (await readContexts(page)).find((c) => c.terminalId === ids[0] && !c.contextLost && c.attached)!
    expect(await loseContext(page, held.id, null)).toBe(true)
    await page.waitForTimeout(4000)
    await setActive(page, ids[1])
    await page.waitForTimeout(1000)
    await setActive(page, ids[0])
    await expect.poll(async () => (await glPanes(page)).includes(ids[0]), { message: 'the pane draws on WebGL again', timeout: 8000 }).toBe(true)
    await expectLedgerMatches(page)
  })

  test('a terminal loss restored at 3.5 s, after the pane gave it up: the pane holds one live context, and no live context is left off the page', async () => {
    const { page } = await launch('late-restore', { terminals: 4 })
    const ids = await activateWorkspace(page, 4)
    await toSplit(page)
    await expect.poll(async () => (await glPanes(page)).length, { timeout: 20_000 }).toBe(4)
    const target = ids[2]
    const held = (await readContexts(page)).find((c) => c.terminalId === target && !c.contextLost && c.attached)!
    expect(await loseContext(page, held.id, 3500)).toBe(true)
    await page.waitForTimeout(6000)
    const record = await readContexts(page)
    expect(record.find((c) => c.id === held.id)!.restoredAt.length, 'the browser did restore the old context').toBe(1)
    expect(await glPanes(page), 'the pane draws on WebGL').toContain(target)
    expect(liveContexts(record).filter((c) => c.attached && c.terminalId === target).length, 'one live context in the pane').toBe(1)
    expect(liveContexts(record).filter((c) => !c.attached).map((c) => [c.id, c.kind]), 'no live context on a canvas off the page').toEqual([])
    expect(evictions(record)).toEqual([])
    await expectLedgerMatches(page)
  })

  // The soak runs twice: as it is, and with every animation frame from the output of round 4 held back (stallMs), the
  // slow frame a new context's first draws can make on a software GPU. Its scroll position is read only once the frame
  // that syncs xterm's scroll area has run.
  const soak = async (name: string, stallMs: number): Promise<void> => {
    const { page, pageErrors } = await launch(name, { terminals: 2 })
    const ids = await activateWorkspace(page, 2)
    await toSplit(page)
    await expect.poll(async () => (await glPanes(page)).length, { timeout: 20_000 }).toBe(2)
    const target = ids[0]
    // DIAGNOSTIC ONLY (wip/ctxevict-diag2, never lands): long tasks, frame gaps >= 100 ms and round marks on one clock.
    await page.evaluate(() => {
      const w = window as unknown as { __lt: { t: number; d: number }[]; __gaps: { t: number; d: number }[]; __marks: { l: string; t: number }[]; __acq?: unknown[] }
      w.__lt = []; w.__gaps = []; w.__marks = []
      try { new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__lt.push({ t: Math.round(e.startTime), d: Math.round(e.duration) }) }).observe({ type: 'longtask', buffered: true }) } catch { /* no longtask */ }
      let last = performance.now()
      const loop = (): void => { const n = performance.now(); if (n - last >= 100) w.__gaps.push({ t: Math.round(last), d: Math.round(n - last) }); last = n; requestAnimationFrame(loop) }
      requestAnimationFrame(loop)
    })
    const diagMark = (l: string): Promise<void> => page.evaluate((x) => { (window as unknown as { __marks: unknown[] }).__marks.push({ l: x, t: Math.round(performance.now()) }) }, l)
    const diagDump = async (why: string): Promise<void> => {
      const o = await page.evaluate(() => { const w = window as unknown as Record<string, unknown>; return { lt: w.__lt, gaps: w.__gaps, marks: w.__marks, acq: w.__acq } })
      console.log(`DIAG2 ${why} ${JSON.stringify(o)}`)
    }
    const pane = page.locator(`[data-terminal-id="${target}"]`)
    const viewport = pane.locator('.xterm-viewport').first()
    const held = async (): Promise<RecordedContext> => {
      await expect.poll(async () => (await glPanes(page)).includes(target), { message: 'the pane draws on WebGL', timeout: 8000 }).toBe(true)
      return (await readContexts(page)).find((c) => c.terminalId === target && !c.contextLost && c.attached)!
    }
    // Typing reaches the shell, the wheel scrolls back and forth through what it printed, and a drag selects a row.
    // The pane draws in every frame of it.
    const round = async (r: number): Promise<void> => {
      await diagMark(`r${r} start`)
      await startBlankWatch(page, [target])
      await pane.locator('.xterm').first().click()
      await page.waitForTimeout(300)
      const rows = SHELL === 'bash' ? `for i in $(seq 1 150); do echo soak${r}_row_$i; done` : `1..150 | % { "soak${r}_row_$_" }`
      await page.keyboard.type(rows, { delay: 5 })
      if (stallMs > 0 && r === 4) await holdFrames(page, stallMs)
      await page.keyboard.press('Enter')
      await expect.poll(() => terminalText(page, target), { message: `round ${r}: the shell's output came back`, timeout: 30_000 }).toContain(`soak${r}_row_150`)
      await page.waitForTimeout(300)
      // xterm syncs the scroll area in an animation frame it asked for when it parsed the output, so it runs before the
      // second of two frames asked for now, however long a frame takes. A fixed wait does not.
      await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      const bottom = await viewport.evaluate((el) => el.scrollTop)
      await releaseFrames(page)
      expect(bottom, `round ${r}: there is scrollback to scroll`).toBeGreaterThan(0)
      const box = (await pane.locator('.xterm-screen').first().boundingBox())!
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.wheel(0, -600)
      await expect.poll(() => viewport.evaluate((el) => el.scrollTop), { message: `round ${r}: the wheel scrolls back` }).toBeLessThan(bottom)
      await page.mouse.wheel(0, 100_000)
      await expect.poll(() => viewport.evaluate((el) => el.scrollTop), { message: `round ${r}: the wheel scrolls to the bottom again` }).toBe(bottom)
      await app!.evaluate(({ clipboard }) => clipboard.writeText(''))
      await page.mouse.move(box.x + 2, box.y + 4)
      await page.mouse.down()
      await page.mouse.move(box.x + Math.min(box.width - 4, 200), box.y + 4, { steps: 5 })
      await page.mouse.up()
      await page.keyboard.press('Control+Shift+C')
      await expect.poll(() => app!.evaluate(({ clipboard }) => clipboard.readText()), { message: `round ${r}: the selection copies the top row` }).toMatch(new RegExp(`soak${r}_row_\\d+`))
      const watch = await stopBlankWatch(page)
      expect(watch.frames, `round ${r}: the watch saw frames`).toBeGreaterThan(0)
      expect(watch.blank, `round ${r}: no blank frame`).toEqual({})
      await diagMark(`r${r} end`)
    }

    try {
    await round(1)
    expect(await glPanes(page), 'round 1 ran on WebGL').toContain(target)
    // Lost and restored by the browser after 1 s: the pane gives the context up at once and takes a new one.
    const first = await held()
    expect(await loseContext(page, first.id, 1000)).toBe(true)
    await expect.poll(() => onDom(page, target), { message: 'the pane draws on the DOM after the loss', timeout: 2000 }).toBe(true)
    await held()
    await diagMark('held before r2')
    await round(2)
    // Lost for good: the DOM at once, and round 3 runs there or on the new context the backoff gives.
    const second = await held()
    expect(await loseContext(page, second.id, null)).toBe(true)
    await expect.poll(() => onDom(page, target), { message: 'the pane draws on the DOM after the loss for good', timeout: 2000 }).toBe(true)
    await diagMark('before r3')
    await round(3)
    await held()
    await diagMark('held before r4')
    await round(4)
    } finally {
      await diagDump('end').catch(() => undefined)
    }
    expect(await glPanes(page), 'round 4 ran on WebGL').toContain(target)
    expect(evictions(await readContexts(page))).toEqual([])
    await expectLedgerMatches(page)
    expect(pageErrors, pageErrors.join('\n---\n')).toEqual([])
  }

  test('soak: a pane types, scrolls and selects on WebGL, and still does after a context lost and restored and after one lost for good', async () => {
    await soak('soak', 0)
  })

  test('soak with the frames of round 4 held back 700 ms: the scroll position is read once the frame that syncs it has run', async () => {
    await soak('soak-held', 700)
  })

  test('R4: the map whose context is lost for good is not stranded: after the 2.5 s wait it draws in 3D again on a new context', async () => {
    const { page, pickFile } = await launch('r4')
    await openMap(page, pickFile)
    const map = liveContexts(await readContexts(page)).find((c) => c.kind === 'map' && c.attached)!
    expect(map, 'the map holds a context').toBeTruthy()
    expect(await loseContext(page, map.id, null)).toBe(true)
    await expect(page.locator('[data-testid="world-notice"]')).toHaveText(GRAPHICS_LOST)
    // Within the 2.5 s wait and a rebuild, the map is on a new context in 3D.
    await expect(page.locator('[data-testid="world-notice"]'), 'the paused notice goes').toHaveCount(0, { timeout: 15_000 })
    await expectMap3d(page)
    const record = await readContexts(page)
    expect(record.find((c) => c.id === map.id)!.contextLost, 'the lost context stays lost').toBe(true)
    // The 2D switch may sit in the More menu at this window size.
    await expect(await toolbarControl(page, 'world-map2d'), 'the 2D switch works').toBeEnabled()
    await expectLedgerMatches(page)
  })

  test('pin: the map whose context comes back at 3.5 s ends in 3D with one live map context', async () => {
    const { page, pickFile } = await launch('map-late')
    await openMap(page, pickFile)
    const map = liveContexts(await readContexts(page)).find((c) => c.kind === 'map' && c.attached)!
    expect(await loseContext(page, map.id, 3500)).toBe(true)
    await page.waitForTimeout(6000)
    await expectMap3d(page)
    const record = await readContexts(page)
    expect(liveContexts(record).filter((c) => !c.attached).map((c) => [c.id, c.kind]), 'no live context on a canvas off the page').toEqual([])
    await expectLedgerMatches(page)
  })

  test('R5: 20 tab terminals shown one by one: a released context is freed at once, so at most 12 are live and Chromium loses none', async () => {
    const { page } = await launch('r5', { terminals: 20 })
    const ids = await activateWorkspace(page, 20)
    let most = 0
    for (const id of [...ids, ...ids]) {
      await setActive(page, id)
      await page.waitForTimeout(400)
      most = Math.max(most, liveContexts(await readContexts(page)).length)
    }
    console.log(`R5: at most ${most} live contexts`)
    expect(evictions(await readContexts(page)).map((c) => [c.id, c.kind]), 'Chromium lost no context on its own').toEqual([])
    expect(most, 'at most 12 live contexts at any step').toBeLessThanOrEqual(HARD_CAP)
    await expect.poll(async () => (await glPanes(page)).sort(), { timeout: 10_000 }).toEqual(ids.slice(20 - WARM).sort())
    await expectLedgerMatches(page)
  })

  test('twenty terminals mounting make one hardware probe context between them', async () => {
    const { page } = await launch('probes', { terminals: 20 })
    await activateWorkspace(page, 20)
    // The probe asks in a worker (webglProbe.worker.ts), one context there: the page itself makes none.
    const probes = (await readContexts(page)).filter((c) => c.kind === 'probe')
    expect(probes.length, 'no probe context on the page').toBe(0)
    expect(await probeWorkers(page), 'one probe worker, so one probe context').toBe(1)
  })

  test('demotion: a focused pane past the 12 takes WebGL, and the pane it pushes out goes to the DOM with no blank frame and its scrollback, cursor and selection kept', async () => {
    const { page } = await launch('demote', { terminals: 18 })
    const ids = await activateWorkspace(page, 18)
    await toSplit(page)
    await page.waitForTimeout(3000)
    const header = (i: number) => page.locator('main').getByText(`T${i + 1}`, { exact: true }).first()

    // A selection in T1's first row, copied once to know its text.
    await header(0).click()
    const screen = page.locator(`[data-terminal-id="${ids[0]}"] .xterm-screen`).first()
    const box = (await screen.boundingBox())!
    await page.mouse.move(box.x + 2, box.y + 4)
    await page.mouse.down()
    await page.mouse.move(box.x + Math.min(box.width - 4, 120), box.y + 4, { steps: 5 })
    await page.mouse.up()
    await page.keyboard.press('Control+Shift+C')
    await page.waitForTimeout(300)
    const selected = await app!.evaluate(({ clipboard }) => clipboard.readText())
    expect(selected.trim().length, 'the selection copied some text').toBeGreaterThan(0)
    await app!.evaluate(({ clipboard }) => clipboard.writeText(''))

    await startBlankWatch(page, ids)
    // Each other pane focused in turn: T1 goes to the back of the line and is pushed out of the 12.
    const swaps: string[] = []
    for (let i = 17; i >= 1; i--) {
      const beforeGl = await glPanes(page)
      const snap = new Map<string, { lines: string[]; cursor: string }>()
      for (const id of ids) snap.set(id, { lines: await terminalLines(page, id), cursor: await cursorLine(page, id) })
      await header(i).click()
      await page.waitForTimeout(500)
      const afterGl = await glPanes(page)
      expect(afterGl, `T${i + 1}, focused, draws on WebGL`).toContain(ids[i])
      for (const id of beforeGl.filter((x) => !afterGl.includes(x))) {
        swaps.push(id)
        expect(await onDom(page, id), `pane ${id} pushed out draws on the DOM`).toBe(true)
        expect(await terminalLines(page, id), `pane ${id} keeps its scrollback`).toEqual(snap.get(id)!.lines)
        expect(await cursorLine(page, id), `pane ${id} keeps its cursor line`).toBe(snap.get(id)!.cursor)
      }
    }
    expect(swaps, 'T1 was pushed out').toContain(ids[0])
    const watch = await stopBlankWatch(page)
    expect(watch.blank, 'no pane showed a blank frame').toEqual({})

    // Back to T1: it takes WebGL again, and its selection is still there to copy.
    await header(0).click()
    await page.waitForTimeout(500)
    expect(await glPanes(page)).toContain(ids[0])
    await page.keyboard.press('Control+Shift+C')
    await page.waitForTimeout(300)
    expect(await app!.evaluate(({ clipboard }) => clipboard.readText()), 'the selection survived both swaps').toBe(selected)
    expect(evictions(await readContexts(page))).toEqual([])
    await expectLedgerMatches(page)
  })

  test('the budget is readable in a test build and holds exactly the contexts the page draws with', async () => {
    const { page } = await launch('ledger', { terminals: 6 })
    await activateWorkspace(page, 6)
    await toSplit(page)
    await page.waitForTimeout(3000)
    expect(await ledger(page), 'the budget probe answers').not.toBeNull()
    await expectLedgerMatches(page)
  })
})
