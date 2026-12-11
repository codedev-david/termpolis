/**
 * Lumopolis's building-cap post-pass in the real app (ls11, ruling 5). The first map's cap repair is a short greedy
 * pass; the full solve runs afterwards in the world host, in slices, and when it finds other moves it saves the world
 * again and pushes it as `regrouped` (worldHost.ts applyRefine). The pane draws a regrouped world in place. This spec
 * proves, on the real solver with no test hook, that such a push:
 *
 *   1. waits while an answer is under way and lands when it ends; the camera does not move (cameraState is equal
 *      before and after, within EPSILON); the open card's building and the hovered building follow their parts to
 *      their new ids (the selection to the building that took most of its files, the hover re-picked under the
 *      pointer).
 *   2. waits while a tour plays (the 2D map's, which steps only when told) and lands when the tour ends, even after
 *      the answer that was running has ended.
 *   3. leaves typing quick: keystroke echo p95 under 50 ms over the keys pressed while post-passes run (test 5 of
 *      world-view.spec.ts, measured here between each world's first save and its regrouped save).
 *
 * The fixture (regroupFiles) is a project whose first map the full solve changes: 121 files in three folders under
 * src, d0 holding 42 (a third of them in an inner folder), d1 28 and d2 50. Found by a search over generated projects
 * (seed 14) with group.ts and refine.ts as they are: the full solve takes three of d0's buildings away and adds three
 * new ones; d1 and d2 stay as they are. The spec never names those ids: it reads which buildings went and which came
 * from the worlds before and after the push. Each test maps a new copy of the project, as one post-pass runs per
 * structure in a world host's life.
 *
 * Timing: the pass starts at the first save, and takes about 3 s of solving on a laptop. In tests 1 and 2 it first
 * waits REFINE_DELAY_MS (a test-only delay, worldHost.ts testHostDeps), so the answer that holds the push starts
 * first; a run where the regrouped push still came first fails saying so (HOOK_NOTE), never silently. The answer is
 * one the mock agent never gives (MOCK_CLAUDE_HANG_MATCH), so it lasts until it is cancelled.
 *
 * The agent is never real: e2e/mocks/mock-claude.cjs, as world-ask.spec.ts sets it up. Labelling is off
 * (launchWorldApp), so the world is named from the code and no model is asked.
 */
import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createTerminal, expectPaneOpens, launchWorldApp, makeRepo, paletteType, removeDirs, type WorldApp } from './helpers/world'
import { closeMore, toolbarControl } from './helpers/worldToolbar'
import { e2eShimEnv, ensureE2eBuild, quitApp } from './helpers/launch'
import { waitForWorldDrawn } from './helpers/worldWait'

/** How far the camera may drift (world units, on each coordinate of its position and target) and still count as still. */
const EPSILON = 1e-3
/** How long a held world is watched for not landing, and the camera for not moving after a world lands. */
const WATCH_MS = 1500

/** Tests 1 and 2: how long each post-pass waits before its first slice, so the answer starts first on any runner. */
const REFINE_DELAY_MS = 8_000
const HOOK_NOTE =
  'the regrouped world was pushed before the answer (or tour) that should hold it had started, despite the ' +
  `${REFINE_DELAY_MS} ms the post-pass waits first (TERMPOLIS_TEST_REFINE_DELAY_MS, worldHost.ts testHostDeps)`

// Test 5 of world-view.spec.ts: the same budget, warm-up, sample floor, typing pace and line length.
const P95_BUDGET_MS = 50
const WARMUP_KEYS = 10
const MIN_SAMPLES = 60
const KEY_GAP_MS = 50
const LINE_KEYS = 20
const MARGIN_COLS = 10
/** Copies of the project compiled one after another for test 3, until MIN_SAMPLES keys fell inside their passes. */
const TYPING_PROJECTS = 8
/** The longest a post-pass may take after its world's first save before test 3 counts it as failed. */
const PASS_TIMEOUT_MS = 30_000

/** The fixture: see the header. Every file is a one-line module with no imports. */
function regroupFiles(): Record<string, string> {
  const files: Record<string, string> = { 'package.json': JSON.stringify({ name: 'regroup', version: '1.0.0' }) }
  ;[42, 28, 50].forEach((n, d) => {
    for (let i = 0; i < n; i++) files[`src/d${d}/${i % 3 === 0 ? 'inner/' : ''}f${i}.ts`] = `export const v${i} = ${i}\n`
  })
  return files
}

interface Part { id: string; members: string[]; districtId: string }
interface Doc { projectKey: string; generatedAt: number; buildings: Part[] }
interface Cam { pos: number[]; target: number[] }
/** window.__termpolis_world (TERMPOLIS_TEST_WORLD_PROBE): the pane's probe, rebuilt for each viewer and world. */
interface Probe {
  screenPoint(id: string): { x: number; y: number } | null
  pickAt(x: number, y: number): { kind: string; id: string } | null
  cameraState(): Cam | null
  position(id: string): number[] | null
  apply(a: { type: string; id?: string }): Promise<void>
  selection(): string[]
  hovered(): string | null
  drawn(): { tier?: string }
}
/** One world:updated push, as the page heard it: its flags, what the pane was doing then, and the world it saved. */
interface Rec { at: number; root: string; regrouped: boolean; statusOnly: boolean; thinking: boolean; touring: boolean; doc: Doc | null }

/** The building a selected building follows to in a regroup: createWorldViewer.ts regroupFollow, for a building. */
function follower(before: Doc, after: Doc, id: string): string | null {
  const want = new Set(before.buildings.filter((b) => b.id === id).flatMap((b) => b.members))
  let best: string | null = null
  let most = 0
  for (const b of after.buildings) {
    const n = b.members.filter((f) => want.has(f)).length
    if (n > most || (n === most && n > 0 && best !== null && b.id < best)) {
      best = b.id
      most = n
    }
  }
  return best
}

const camDiff = (a: Cam, b: Cam): number =>
  Math.max(...a.pos.map((v, i) => Math.abs(v - b.pos[i])), ...a.target.map((v, i) => Math.abs(v - b.target[i])))

/** Calls one of the probe's functions in the page; null while the pane has no probe (no viewer yet, or the 2D map). */
async function probe<T>(page: Page, fn: keyof Probe, ...args: unknown[]): Promise<T | null> {
  return page.evaluate(({ fn, args }) => {
    const p = (window as unknown as { __termpolis_world?: Record<string, (...a: unknown[]) => unknown> }).__termpolis_world
    return p ? ((p[fn](...args) ?? null) as never) : null
  }, { fn, args })
}

/** The app with the mock agent first on PATH (world-ask.spec.ts), and the folders the test removes afterwards. */
async function launchRegroupApp(label: string, errors: string[], refineDelayMs = 0, extraEnv: Record<string, string> = {}): Promise<WorldApp & { temp: string[] }> {
  const shims = e2eShimEnv(label)
  const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), `termpolis-${label}-shim-`))
  const pidDir = fs.mkdtempSync(path.join(os.tmpdir(), `termpolis-${label}-pids-`))
  // Termpolis refuses a .cmd or .bat agent on Windows, so there the mock is a PowerShell script first on PATH.
  if (process.platform === 'win32') {
    const mock = path.resolve('e2e', 'mocks', 'mock-claude.cjs')
    fs.writeFileSync(path.join(shimDir, 'claude.ps1'), `& node '${mock}' @args\nexit $LASTEXITCODE\n`)
  }
  const w = await launchWorldApp({
    env: {
      ...shims,
      PATH: `${shimDir}${path.delimiter}${shims.PATH}`,
      PSExecutionPolicyPreference: 'Bypass',
      MOCK_CLAUDE_WORLD_ANSWER: '1',
      MOCK_CLAUDE_REPLY_DELAY_MS: '300',
      MOCK_CLAUDE_PID_DIR: pidDir,
      // A question with "stalls" in it is never answered while the spec runs: only a cancel ends it.
      MOCK_CLAUDE_HANG_MATCH: 'stalls',
      // worldHost.ts testHostDeps: the pass waits this long before its first slice (the solver itself is real).
      ...(refineDelayMs > 0 ? { TERMPOLIS_TEST_REFINE_DELAY_MS: String(refineDelayMs) } : {}),
      ...extraEnv,
    },
    onPage: (page) => {
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
    },
  })
  return { ...w, temp: [w.userDataDir, shimDir, pidDir] }
}

/**
 * Records every world:updated push in the page (window.__rg): when it came, whether the answer was thinking and a tour
 * was on then, and the world saved, fetched as the pane fetches it.
 */
async function installRecorder(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as {
      __rg: Rec[]
      termpolis: {
        onWorldUpdated: (cb: (e: { root: string; regrouped?: boolean; statusOnly?: boolean }) => void) => () => void
        worldGet: (root: string) => Promise<{ success: boolean; data?: Doc | null }>
      }
    }
    w.__rg = []
    w.termpolis.onWorldUpdated((e) => {
      const rec: Rec = {
        at: performance.now(),
        root: e.root,
        regrouped: e.regrouped === true,
        statusOnly: e.statusOnly === true,
        thinking: document.querySelector('[data-testid="world-ask-thinking"]') !== null,
        touring: document.querySelector('[data-testid="world-card-tour"]') !== null,
        doc: null,
      }
      w.__rg.push(rec)
      void w.termpolis.worldGet(e.root).then((r) => { rec.doc = r && r.success ? (r.data ?? null) : null }, () => undefined)
    })
  })
}

const records = (page: Page): Promise<Rec[]> => page.evaluate(() => (window as unknown as { __rg: Rec[] }).__rg)

/** Opens Lumopolis from the palette on a terminal in `repo`, as world-ask.spec.ts does. */
async function openPane(page: Page, repo: string): Promise<void> {
  await createTerminal(page, 'Regroup', repo)
  await paletteType(page, 'Open Lumopolis')
  const result = page.getByRole('button', { name: /^Open Lumopolis\s*See your project as a 3D world/ })
  await expect(result).toBeVisible()
  await result.click()
  await expectPaneOpens(page)
}

const askBox = (page: Page) => page.getByPlaceholder('Ask about this project…')

/**
 * Waits until the pane has the first saved world: its push came and was fetched, and the pane has drawn it (the
 * probe's generatedAt). An answer started before then would hold that first world as an ordinary one, and the regroup after it would
 * then load as an ordinary world too (WorldView onWorldUpdated: a world held behind an ordinary one is not a regroup).
 */
async function firstWorldShown(page: Page): Promise<Doc> {
  await expect.poll(async () => (await records(page)).some((r) => !r.regrouped && r.doc !== null), { timeout: 120_000 }).toBe(true)
  const first = (await records(page)).find((r) => !r.regrouped && r.doc !== null) as Rec
  await waitForWorldDrawn(page, (first.doc as Doc).generatedAt, 'the pane drew the first saved world')
  await expect(askBox(page)).toBeEnabled({ timeout: 30_000 })
  return first.doc as Doc
}

/** Starts a question the mock never answers, so the answer is under way until it is cancelled. */
async function askForever(page: Page): Promise<void> {
  await askBox(page).fill('Where does it stalls?')
  await askBox(page).press('Enter')
  await expect(page.getByTestId('world-ask-thinking')).toBeVisible()
}

/** The regrouped push (waits up to 60 s for it), with the worlds before and after it and the ids that went and came. */
async function regrouped(page: Page): Promise<{ rec: Rec; before: Doc; after: Doc; gone: string[]; added: string[] }> {
  await expect.poll(async () => (await records(page)).some((r) => r.regrouped && r.doc !== null), {
    timeout: 60_000,
    message: 'the post-pass never pushed a regrouped world for the fixture',
  }).toBe(true)
  const all = await records(page)
  const at = all.findIndex((r) => r.regrouped && r.doc !== null)
  const before = all.slice(0, at).reverse().find((r) => !r.regrouped && r.doc !== null)?.doc as Doc
  const after = all[at].doc as Doc
  const keep = new Set(after.buildings.map((b) => b.id))
  const had = new Set(before.buildings.map((b) => b.id))
  const gone = before.buildings.map((b) => b.id).filter((id) => !keep.has(id))
  const added = after.buildings.map((b) => b.id).filter((id) => !had.has(id))
  expect(gone.length, 'the regroup took no building away: the fixture no longer regroups').toBeGreaterThan(0)
  expect(added.length, 'the regroup added no building').toBeGreaterThan(0)
  return { rec: all[at], before, after, gone, added }
}

const cam = (page: Page): Promise<Cam | null> => probe<Cam>(page, 'cameraState')

/** Waits until the camera stops (two reads 400 ms apart within a ten-thousandth), and returns where it stopped. */
async function stillCamera(page: Page): Promise<Cam> {
  let last = await cam(page)
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(400)
    const now = await cam(page)
    if (now !== null && last !== null && camDiff(now, last) < 1e-4) return now
    last = now
  }
  throw new Error('the camera never came to rest')
}

/** A point on the bare canvas (nothing over it), as near its middle as can be. */
async function bareCanvasPoint(page: Page): Promise<{ x: number; y: number }> {
  const pt = await page.evaluate(() => {
    const host = document.querySelector('[data-testid="world-canvas-host"] canvas') as HTMLCanvasElement
    const box = host.getBoundingClientRect()
    const cx = box.left + box.width / 2
    const cy = box.top + box.height / 2
    for (let r = 0; r < Math.max(box.width, box.height) / 2; r += 20) {
      for (const [dx, dy] of [[0, 0], [-r, 0], [0, -r], [0, r], [r, 0], [-r, -r], [-r, r], [r, -r], [r, r]]) {
        const x = cx + dx
        const y = cy + dy
        if (x > box.left + 8 && x < box.right - 8 && y > box.top + 8 && y < box.bottom - 8 && document.elementFromPoint(x, y) === host) return { x, y }
      }
    }
    return null
  })
  expect(pt, 'no point of the canvas is bare').not.toBeNull()
  return pt as { x: number; y: number }
}

/**
 * A building a person could point at (world-platform.spec.ts aim): its aim point is on the bare canvas, the renderer
 * picks that building there and two pixels round it. Null when none of `ids` can be.
 */
async function aim(page: Page, ids: string[]): Promise<{ id: string; x: number; y: number } | null> {
  return page.evaluate((all) => {
    const p = (window as unknown as { __termpolis_world: Probe }).__termpolis_world
    const host = document.querySelector('[data-testid="world-canvas-host"] canvas') as HTMLCanvasElement
    const box = host.getBoundingClientRect()
    for (const id of all) {
      const at = p.screenPoint(id)
      if (!at || at.x < box.left + 8 || at.x > box.right - 8 || at.y < box.top + 8 || at.y > box.bottom - 8) continue
      const round = [[0, 0], [2, 0], [-2, 0], [0, 2], [0, -2]]
      if (round.every(([dx, dy]) => p.pickAt(at.x + dx, at.y + dy)?.id === id && document.elementFromPoint(at.x + dx, at.y + dy) === host)) {
        return { id, x: at.x, y: at.y }
      }
    }
    return null
  }, ids)
}

/** Ends the question under way with the ask bar's Cancel button, clicked without moving the pointer (the hover stays). */
async function cancelAsk(page: Page): Promise<void> {
  await page.locator('[data-testid="world-ask"]').getByRole('button', { name: 'Cancel', exact: true }).dispatchEvent('click')
  await expect(page.getByTestId('world-ask-thinking')).toHaveCount(0)
}

test.describe('Lumopolis regrouped worlds in the real app (ls11, ruling 5)', () => {
  test.beforeAll(() => { ensureE2eBuild() })

  test('1. a regroup waits for the answer under way, then lands in place: the camera stays, the open card and the hover follow their parts', async () => {
    test.setTimeout(300_000)
    const errors: string[] = []
    const repo = makeRepo('regroup-ask', regroupFiles())
    let w: (WorldApp & { temp: string[] }) | null = null
    try {
      w = await launchRegroupApp('regroup-ask', errors, REFINE_DELAY_MS)
      const page = w.page
      await installRecorder(page)
      await openPane(page, repo)
      await expect(page.locator('[data-testid="world-canvas-host"] canvas')).toBeVisible({ timeout: 120_000 })
      await firstWorldShown(page)
      await askForever(page)

      // (a) The regrouped world comes while the answer thinks, and is held: the pane still shows the first world.
      const rg = await regrouped(page)
      expect(rg.rec.thinking, HOOK_NOTE).toBe(true)
      await page.waitForTimeout(WATCH_MS)
      expect(await probe(page, 'position', rg.gone[0]), 'the regrouped world loaded while the answer was thinking').not.toBeNull()
      expect(await probe(page, 'position', rg.added[0])).toBeNull()

      // (c) The card of a building the regroup takes away is open...
      const opened = rg.gone[0]
      await probe(page, 'apply', { type: 'openCard', id: opened })
      await expect(page.locator('[data-testid="world-card"]')).toBeVisible()
      await expect.poll(() => probe<string[]>(page, 'selection')).toEqual([opened])
      await stillCamera(page)
      // (b) ...and the camera is the person's (a wheel notch hands it over: the rig's free mode), so nothing the
      // pane does on its own moves it: the answer ending (the ask bar shrinks), or the regroup landing.
      const wheelAt = await bareCanvasPoint(page)
      await page.mouse.move(wheelAt.x, wheelAt.y)
      // (c) Another building the regroup takes away (or the opened one, when no other can be pointed at) is under
      // the pointer. Each notch that finds none goes nearer, so the buildings are drawn and large enough to point at.
      let hover: { id: string; x: number; y: number } | null = null
      for (let i = 0; i < 15 && hover === null; i++) {
        await page.mouse.wheel(0, -100)
        await stillCamera(page)
        hover = (await aim(page, rg.gone.filter((id) => id !== opened))) ?? (await aim(page, [opened]))
      }
      expect(hover, `none of the buildings the regroup takes away (${rg.gone.join(', ')}) can be pointed at`).not.toBeNull()
      const goneHover = (hover as { id: string; x: number; y: number })
      await page.mouse.move(goneHover.x, goneHover.y)
      await expect.poll(() => probe<string>(page, 'hovered')).toBe(goneHover.id)
      await expect.poll(() => probe<string[]>(page, 'selection')).toEqual([opened])
      const before = await stillCamera(page)

      // The answer ends: the held world lands now, drawn in place.
      await cancelAsk(page)
      const samples: Cam[] = []
      await expect.poll(async () => {
        const c = await cam(page)
        if (c) samples.push(c)
        return (await probe(page, 'position', rg.gone[0])) === null && (await probe(page, 'position', rg.added[0])) !== null
      }, { timeout: 15_000, intervals: [100], message: 'the regrouped world never landed after the answer ended' }).toBe(true)
      const until = Date.now() + WATCH_MS
      while (Date.now() < until) {
        const c = await cam(page)
        if (c) samples.push(c)
        await page.waitForTimeout(100)
      }
      const drift = Math.max(0, ...samples.map((c) => camDiff(c, before)))
      expect(drift, `the camera moved ${drift} while the regroup landed (${samples.length} reads)`).toBeLessThan(EPSILON)

      // (c) The open card's building followed to the building that took most of its files; the card is still open.
      const want = follower(rg.before, rg.after, opened)
      expect(want, 'no building took any of the opened building\'s files').not.toBeNull()
      await expect.poll(() => probe<string[]>(page, 'selection')).toEqual([want])
      await expect(page.locator('[data-testid="world-card"]')).toBeVisible()
      // The hovered building went with the regroup: the hover is whatever is under the pointer now, picked again.
      await expect.poll(async () => {
        const now = await probe<string>(page, 'hovered')
        const under = await probe<{ id: string }>(page, 'pickAt', goneHover.x, goneHover.y)
        return now !== goneHover.id && now === (under?.id ?? null)
      }, { timeout: 5_000, message: 'the hover was not picked again under the pointer after the regroup' }).toBe(true)
      expect(errors).toEqual([])
    } finally {
      await quitApp(w?.app)
      removeDirs([repo, ...(w?.temp ?? [])])
    }
  })

  test('2. a regroup waits for a tour on the 2D map, even after the answer ends, and lands when the tour ends', async () => {
    test.setTimeout(300_000)
    const errors: string[] = []
    const repo = makeRepo('regroup-tour', regroupFiles())
    let w: (WorldApp & { temp: string[] }) | null = null
    try {
      w = await launchRegroupApp('regroup-tour', errors, REFINE_DELAY_MS)
      const page = w.page
      await installRecorder(page)
      await openPane(page, repo)
      await expect(page.locator('[data-testid="world-canvas-host"] canvas')).toBeVisible({ timeout: 120_000 })
      await firstWorldShown(page)
      // The answer holds the regroup while the tour is started (the 2D map's tour needs a few clicks).
      await askForever(page)
      const rg = await regrouped(page)
      expect(rg.rec.thinking || rg.rec.touring, HOOK_NOTE).toBe(true)

      await (await toolbarControl(page, 'world-map2d')).click()
      await closeMore(page)
      const map = page.locator('svg[role=img]')
      await expect(map).toBeVisible()
      const rect = (id: string) => map.locator(`[data-kind="building"][data-id="${id}"]`)
      await expect(rect(rg.gone[0])).toHaveCount(1)
      const tours = await toolbarControl(page, 'world-tours')
      const tourIds = await tours.locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value).filter(Boolean))
      expect(tourIds.length, 'the fixture has no tour').toBeGreaterThan(0)
      await tours.selectOption(tourIds[0])
      await closeMore(page)
      const nav = page.getByTestId('world-card-tour')
      await expect(nav).toBeVisible()

      // The answer ends while the tour is on: the regroup still waits.
      if ((await page.getByTestId('world-ask-thinking').count()) > 0) await cancelAsk(page)
      await page.waitForTimeout(WATCH_MS)
      await expect(nav).toBeVisible()
      await expect(rect(rg.gone[0]), 'the regrouped world loaded while the tour was on').toHaveCount(1)
      await expect(rect(rg.added[0])).toHaveCount(0)

      // The tour ends: the regroup lands.
      await nav.getByRole('button', { name: 'End tour' }).click()
      await expect(rect(rg.gone[0]), 'the regrouped world never landed after the tour ended').toHaveCount(0, { timeout: 15_000 })
      await expect(rect(rg.added[0])).toHaveCount(1)
      expect(errors).toEqual([])
    } finally {
      await quitApp(w?.app)
      removeDirs([repo, ...(w?.temp ?? [])])
    }
  })

  test('3. typing stays quick while the post-pass runs (p95 keystroke echo < 50 ms)', async () => {
    test.setTimeout(240_000)
    const errors: string[] = []
    const repos = Array.from({ length: TYPING_PROJECTS }, (_, k) => makeRepo(`regroup-type${k}`, regroupFiles()))
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-type-'))
    // worldHost.ts testHostDeps: the host writes each turn between post-pass slices here (wall clock).
    const traceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-trace-'))
    const traceFile = path.join(traceDir, 'slices.txt')
    let w: (WorldApp & { temp: string[] }) | null = null
    try {
      w = await launchRegroupApp('regroup-type', errors, 0, { TERMPOLIS_TEST_REFINE_TRACE: traceFile })
      const { app, page } = w
      await createTerminal(page, 'Typing', home)

      // The renderer's side of the measurement, as in test 5 of world-view.spec.ts: a capture-phase keydown stamps
      // each typed letter, and a 1 ms poll of the cursor line stamps each key once its character shows after the
      // marker. `runs` are the post-passes: from a world's first save to its regrouped save.
      const marker = '~#~'
      await page.evaluate((marker) => {
        interface Echo {
          down: number[]; echo: number[]; lineBase: number; lineKeys: string; done: boolean
          compiling: boolean; runs: { start: number; end: number }[]; compileError?: string
        }
        const w = window as unknown as {
          __termpolis_cursor_line?: () => string; __termpolis_terminal_text?: () => string
          __echo: Echo; __echoLine: () => void; __echoText: () => string
        }
        const s: Echo = { down: [], echo: [], lineBase: 0, lineKeys: '', done: false, compiling: false, runs: [] }
        w.__echo = s
        w.__echoLine = () => { s.lineBase = s.down.length; s.lineKeys = '' }
        w.__echoText = () => {
          const line = w.__termpolis_cursor_line?.() ?? ''
          return line.includes(marker) ? line : (w.__termpolis_terminal_text?.() ?? '').replace(/\r?\n/g, '')
        }
        window.addEventListener('keydown', (e) => {
          if (!/^[a-z]$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return
          s.down.push(performance.now())
          s.echo.push(0)
          s.lineKeys += e.key
        }, true)
        const poll = (): void => {
          if (s.done) return
          if (s.lineKeys) {
            const line = w.__echoText()
            const at = line.lastIndexOf(marker)
            if (at >= 0) {
              let n = 0
              while (n < s.lineKeys.length && line[at + marker.length + n] === s.lineKeys[n]) n++
              const now = performance.now()
              for (let k = 0; k < n; k++) if (!s.echo[s.lineBase + k]) s.echo[s.lineBase + k] = now
            }
          }
          setTimeout(poll, 1)
        }
        poll()
      }, marker)

      const letters = 'abcdefghijklmnoprstuvwxy'
      let typed = 0
      type Hooks = { __termpolis_cursor_line?: () => string; __termpolis_terminal_text?: () => string }
      const allEchoed = (): Promise<boolean> =>
        page.evaluate(() => (window as unknown as { __echo: { echo: number[] } }).__echo.echo.every((t) => t > 0))
      const cursorLine = (): Promise<string> => page.evaluate(() => (window as unknown as Hooks).__termpolis_cursor_line?.() ?? '')
      const markerShown = (): Promise<boolean> =>
        page.evaluate((m) => (window as unknown as { __echoText: () => string }).__echoText().includes(m), marker)
      const markerGone = async (): Promise<boolean> => !(await markerShown())
      const state = (): Promise<string> =>
        page.evaluate(() => {
          const w = window as unknown as Hooks & { __echo?: { echo: number[]; lineKeys: string } }
          const a = document.activeElement
          return JSON.stringify({
            cursorLine: w.__termpolis_cursor_line?.() ?? null,
            textTail: (w.__termpolis_terminal_text?.() ?? '').slice(-600),
            focused: a ? `${a.tagName.toLowerCase()}.${a.className}` : null,
            unechoed: w.__echo ? w.__echo.echo.filter((t) => !t).length : null,
            lineKeys: w.__echo?.lineKeys ?? null,
          })
        })
      const until = async (what: string, check: () => Promise<boolean>): Promise<void> => {
        try {
          await expect.poll(check, { timeout: 10_000 }).toBe(true)
        } catch {
          throw new Error(`timed out waiting for ${what}: ${await state()}`)
        }
      }
      const clearLine = (): Promise<void> => page.keyboard.press(process.platform === 'win32' ? 'Escape' : 'Control+u')
      const newLine = async (): Promise<void> => {
        await until('every key to echo', allEchoed)
        await clearLine()
        await until('the cleared line', markerGone)
        await page.evaluate(() => (window as unknown as { __echoLine: () => void }).__echoLine())
        await page.keyboard.type(marker, { delay: KEY_GAP_MS })
        await until('the marker', markerShown)
      }
      const key = async (): Promise<void> => {
        await page.keyboard.press(letters[typed++ % letters.length])
        await page.waitForTimeout(KEY_GAP_MS)
      }
      const focusTerminal = (): Promise<void> => page.evaluate(() => {
        const visible = [...document.querySelectorAll<HTMLTextAreaElement>('.xterm-helper-textarea')].filter((t) => t.closest('.xterm')?.getClientRects().length)
        visible[visible.length - 1]?.focus()
      })

      await focusTerminal()
      await until('the terminal to have focus', () => page.evaluate(() => !!document.activeElement?.classList.contains('xterm-helper-textarea')))
      let prompt = ''
      await until('a settled prompt', async () => {
        const now = (await cursorLine()).trim()
        const settled = now !== '' && now === prompt
        prompt = now
        if (!settled) await page.waitForTimeout(250)
        return settled
      })
      const cols = await page.evaluate(
        () => (window as unknown as { __termpolis_terminal_size?: () => { cols: number } | null }).__termpolis_terminal_size?.()?.cols ?? 0,
      )
      const room = (): number => Math.min(LINE_KEYS, cols - ((prompt.length + 1) % cols) - marker.length - MARGIN_COLS)
      // A runner's own prompt can leave too little of the pane's line (a macOS runner's names its host, 61 characters
      // on one): the shell gets a short prompt first, and the keys that took are not counted. That narrow line is
      // checked first, so the short prompt hides nothing: a command longer than the room left wraps onto the next row,
      // runs, prints in full, and the long prompt comes back.
      if (room() < WARMUP_KEYS && process.platform !== 'win32') {
        const long = `wrapped${'q'.repeat(cols)}`
        const flat = (): Promise<string> =>
          page.evaluate(() => ((window as unknown as Hooks).__termpolis_terminal_text?.() ?? '').replace(/\s+/g, ''))
        await page.keyboard.type(`echo ${long}`)
        await page.keyboard.press('Enter')
        await until('the wrapped command to run', async () => (await flat()).split(long).length - 1 >= 2)
        await until('the long prompt again', async () => (await cursorLine()).trim() === prompt)
        await page.keyboard.type(`unset PROMPT_COMMAND; PS1='$ '`)
        await page.keyboard.press('Enter')
        await until('the short prompt', async () => (await cursorLine()).trim() === '$')
        prompt = '$'
        await page.evaluate(() => {
          const s = (window as unknown as { __echo: { down: number[]; echo: number[]; lineBase: number; lineKeys: string } }).__echo
          s.down = []
          s.echo = []
          s.lineBase = 0
          s.lineKeys = ''
        })
      }
      const lineKeys = room()
      expect(lineKeys, `too little room on the shell line: ${JSON.stringify({ cols, prompt })}`).toBeGreaterThanOrEqual(WARMUP_KEYS)
      // On CI the app is brought to the front first, as test 5 does (never on a developer's machine).
      if (process.env.CI) {
        await app.evaluate(({ app: eapp, BrowserWindow }) => {
          if (process.platform === 'darwin') eapp.focus({ steal: true })
          const bw = BrowserWindow.getAllWindows()[0]
          bw.show()
          bw.focus()
        })
        await focusTerminal()
        await until('the terminal to have focus again', () => page.evaluate(() => !!document.activeElement?.classList.contains('xterm-helper-textarea')))
      }

      // What was busy when a key was slow, on one wall clock (performance.timeOrigin + now) in every process: in the
      // page, a 5 ms timer's late fires, frames over 50 ms apart and long tasks; in main, a 5 ms timer's late fires
      // with the CPU main used meanwhile (a late fire with little CPU means the timer was held back, not main busy).
      await page.evaluate(() => {
        const wall = (): number => performance.timeOrigin + performance.now()
        const b = { gaps: [] as number[][], frames: [] as number[][], long: [] as number[][] }
        ;(window as unknown as { __busy: typeof b }).__busy = b
        let last = wall()
        setInterval(() => { const n = wall(); if (n - last > 20) b.gaps.push([last, n]); last = n }, 5)
        let lastFrame = wall()
        const frame = (): void => { const n = wall(); if (n - lastFrame > 50) b.frames.push([lastFrame, n]); lastFrame = n; requestAnimationFrame(frame) }
        requestAnimationFrame(frame)
        try {
          new PerformanceObserver((l) => { for (const e of l.getEntries()) b.long.push([performance.timeOrigin + e.startTime, performance.timeOrigin + e.startTime + e.duration]) })
            .observe({ type: 'longtask', buffered: true })
        } catch { /* no long-task timing: gaps and frames still say it */ }
      })
      await app.evaluate(() => {
        const g = globalThis as unknown as { __tpLag: number[][] }
        const wall = (): number => performance.timeOrigin + performance.now()
        const cpu = (): number => { const u = process.cpuUsage(); return (u.user + u.system) / 1000 }
        g.__tpLag = []
        let last = wall(), lastCpu = cpu()
        setInterval(() => { const n = wall(), c = cpu(); if (n - last > 20) g.__tpLag.push([last, n, c - lastCpu]); last = n; lastCpu = c }, 5)
      })

      // Warm-up, before any load: typed and echoed, and not counted.
      await page.keyboard.type(marker, { delay: KEY_GAP_MS })
      await until('the marker', markerShown)
      for (let i = 0; i < WARMUP_KEYS; i++) await key()

      // The load: each copy of the project compiled in turn (the pane is closed; the host runs its post-pass after the
      // save all the same), the next one once the last one's regrouped world is saved, until MIN_SAMPLES keys fell
      // inside a pass or the copies run out. A window opens at the world's first save (the pass starts there) and
      // closes at its regrouped save; a pass that pushes no regrouped world within PASS_TIMEOUT_MS fails the test.
      await page.evaluate(({ roots, min, timeoutMs }) => {
        type Res = Promise<{ success: boolean; error?: string }>
        interface Api {
          worldCompile: (r: string) => Res
          onWorldUpdated: (cb: (e: { regrouped?: boolean }) => void) => () => void
        }
        const w = window as unknown as { termpolis: Api; __echo: { down: number[]; compiling: boolean; runs: { start: number; end: number }[]; compileError?: string } }
        const s = w.__echo
        const inside = (): number => s.down.filter((d) => s.runs.some((r) => d >= r.start && d < (r.end || Infinity))).length
        let k = 0
        const next = (): void => {
          if (k >= roots.length || inside() >= min || s.compileError !== undefined) { s.compiling = false; return }
          const root = roots[k++]
          let cur: { start: number; end: number } | null = null
          let timer: ReturnType<typeof setTimeout> | undefined
          // Only this copy's worlds are saved meanwhile: the pane is closed, and each pass ends before the next compile.
          const off = w.termpolis.onWorldUpdated((e) => {
            if (e.regrouped !== true) {
              if (cur === null) {
                cur = { start: performance.now(), end: 0 }
                s.runs.push(cur)
                timer = setTimeout(() => {
                  s.compileError = `no regrouped world within ${timeoutMs} ms of the first save of ${root}`
                  if (cur) cur.end = performance.now()
                  off()
                  s.compiling = false
                }, timeoutMs)
              }
              return
            }
            if (cur === null || cur.end !== 0) return
            cur.end = performance.now()
            clearTimeout(timer)
            off()
            next()
          })
          void w.termpolis.worldCompile(root).then(
            (r) => { if (!r.success) { s.compileError = r.error ?? 'the compile failed'; off(); s.compiling = false } },
            (e: unknown) => { s.compileError = String(e); off(); s.compiling = false },
          )
        }
        s.compiling = true
        next()
      }, { roots: repos, min: MIN_SAMPLES, timeoutMs: PASS_TIMEOUT_MS })
      await newLine()
      const compiling = (): Promise<boolean> => page.evaluate(() => (window as unknown as { __echo: { compiling: boolean } }).__echo.compiling)
      const deadline = Date.now() + 120_000
      let onLine = 0
      const lineKey = async (): Promise<void> => {
        if (onLine === lineKeys) { await newLine(); onLine = 0 }
        await key()
        onLine++
      }
      while ((await compiling()) && Date.now() < deadline) await lineKey()
      for (let i = 0; i < 5; i++) await lineKey()
      await until('every key to echo', allEchoed)
      await clearLine()

      const r = await page.evaluate(() => {
        const s = (window as unknown as { __echo: { down: number[]; echo: number[]; compiling: boolean; runs: { start: number; end: number }[]; compileError?: string; done: boolean } }).__echo
        s.done = true
        const busy = (window as unknown as { __busy: { gaps: number[][]; frames: number[][]; long: number[][] } }).__busy
        return { down: s.down, echo: s.echo, compiling: s.compiling, runs: s.runs, compileError: s.compileError, origin: performance.timeOrigin, busy }
      })
      const mainLag = await app.evaluate(() => (globalThis as unknown as { __tpLag: number[][] }).__tpLag)
      await new Promise((res) => setTimeout(res, 300))
      const turns = (fs.existsSync(traceFile) ? fs.readFileSync(traceFile, 'utf8') : '').trim().split('\n').filter(Boolean).map((l) => l.split(' ').map(Number))
      expect(r.compiling, 'the post-passes were still running after 120 s of typing').toBe(false)
      expect(r.compileError ?? null).toBeNull()
      const runOf = (d: number): number => r.runs.findIndex((x) => d >= x.start && d < x.end)
      const during = r.down.map((d, i) => ({ d, ms: r.echo[i] - d, run: runOf(d) })).filter((x) => x.run >= 0)
      const lat = during.map((x) => x.ms).sort((a, b) => a - b)
      const n = lat.length
      const p95 = lat[Math.min(n - 1, Math.ceil(n * 0.95) - 1)]
      const p50 = lat[Math.floor(n / 2)]
      const runs = r.runs.map((x, k) => `${(x.end - x.start).toFixed(0)} ms/${during.filter((y) => y.run === k).length} keys`).join(', ')
      const idle = r.down.map((d, i) => ({ ms: r.echo[i] - d, run: runOf(d) })).filter((x) => x.run < 0).map((x) => x.ms).sort((a, b) => a - b)
      const idleStats = idle.length ? `n=${idle.length} p50=${idle[Math.floor(idle.length / 2)].toFixed(1)} ms max=${idle[idle.length - 1].toFixed(1)} ms` : 'none'
      const summary = `samples=${n} (of ${r.down.length} keys, ${WARMUP_KEYS} warm-up) over ${r.runs.length} post-passes [${runs}], p50=${p50?.toFixed(1)} ms p95=${p95?.toFixed(1)} ms max=${lat[n - 1]?.toFixed(1)} ms; no pass running: ${idleStats}`
      console.log(`[typing while the post-pass runs] ${summary}`)
      // Where the slow keys fall: each of the eight slowest, as its time into its pass (ms), its share of the pass, and its echo.
      const slow = [...during].sort((x, y) => y.ms - x.ms).slice(0, 8)
        .map((x) => `${(x.d - r.runs[x.run].start).toFixed(0)}ms(${((x.d - r.runs[x.run].start) / (r.runs[x.run].end - r.runs[x.run].start)).toFixed(2)})=${x.ms.toFixed(1)}`)
      console.log(`[typing while the post-pass runs] slowest keys: ${slow.join(' ')}`)
      // The same keys against what was busy (wall clock). Phase: "wait" before the pass's first slice, "solve" through its
      // last turn, "apply" after it (last slice, the compile with the moves, the save and the push). host = the longest
      // slice overlapping the key; main = its timer's longest late fire and the CPU main used then; page = late timer,
      // frame gap, long task. Each is the longest overlap in ms, 0 when none.
      const over = (xs: number[][], a: number, b: number): number[] | undefined =>
        xs.filter((x) => x[0] < b && x[1] > a).sort((x, y) => y[1] - y[0] - (x[1] - x[0]))[0]
      const len = (x: number[] | undefined): string => (x ? (x[1] - x[0]).toFixed(0) : '0')
      const slices = turns.slice(1).map((t, k) => [turns[k][1], t[0]])
      const wallOf = (t: number): number => r.origin + t
      const busyKeys = [...during].sort((x, y) => y.ms - x.ms).slice(0, 8).map((x) => {
        const a = wallOf(x.d), b = a + x.ms, run = r.runs[x.run], rs = wallOf(run.start), re = wallOf(run.end)
        const mine = turns.filter((t) => t[0] >= rs - 2000 && t[0] <= re)
        const phase = mine.length === 0 || a < mine[0][0] ? 'wait' : a <= mine[mine.length - 1][1] ? 'solve' : 'apply'
        const m = over(mainLag, a, b)
        return `t=${(a - rs).toFixed(0)}ms echo=${x.ms.toFixed(1)} ${phase} host=${len(over(slices, a, b))} main=${len(m)}${m ? `/cpu${m[2].toFixed(0)}` : ''}` +
          ` page=${len(over(r.busy.gaps, a, b))}/${len(over(r.busy.frames, a, b))}/${len(over(r.busy.long, a, b))}`
      })
      const inPass = (x: number[]): boolean => r.runs.some((run) => x[0] < wallOf(run.end) && x[1] > wallOf(run.start))
      const worst = (xs: number[][]): string => xs.length ? Math.max(...xs.map((x) => x[1] - x[0])).toFixed(0) : '0'
      console.log(`[typing while the post-pass runs] busy at the slowest keys: ${busyKeys.join(' | ')}`)
      console.log(`[typing while the post-pass runs] during passes: slices=${slices.length} longest=${worst(slices)} ms; main late fires=${mainLag.filter(inPass).length} longest=${worst(mainLag.filter(inPass))} ms; page late timers=${r.busy.gaps.filter(inPass).length} frame gaps=${r.busy.frames.filter(inPass).length} long tasks=${r.busy.long.filter(inPass).length} longest=${worst(r.busy.long.filter(inPass))} ms`)
      expect(n, `too few keys pressed during the post-passes: ${summary}`).toBeGreaterThanOrEqual(MIN_SAMPLES)
      expect(p95, `p95 keystroke echo over budget: ${summary}`).toBeLessThan(P95_BUDGET_MS)
      expect(errors).toEqual([])
    } finally {
      await quitApp(w?.app)
      removeDirs([...repos, home, traceDir, ...(w?.temp ?? [])])
    }
  })
})
