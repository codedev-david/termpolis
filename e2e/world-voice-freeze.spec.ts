/**
 * The app keeps answering while Lumopolis reads a big map, and while a person talks to it.
 *
 * 2.0.0-rc.10 (David, 2026-12-22): opening the map with "answer on this computer" on embeds every part's text. When the worker thread
 * passed its bound the whole map was embedded again on Electron's main thread, so every window stood "Not Responding" for a minute or
 * more; it was met on pressing the microphone. What only the real app can prove: with the answer model installed, a map of several
 * hundred parts and voice switched on, the main process never stops, and the voice controls work.
 *
 *   1. The map opens, its parts are read in the background, and "Hey Lumo" listens.
 *   2. The chat box's microphone: press, talk, release; the question is transcribed and answered.
 *   3. Talk with Lumopolis: a conversation starts, and Stop ends it.
 *   4. Hand control turns on (its camera panel shows) and off.
 *   5. Through all of it the main process never stood still for MAX_GAP_MS.
 *
 * Nothing leaves the machine: main's transcription request is answered here, the agent is e2e/mocks/mock-claude.cjs, and the
 * microphone and camera are Chromium's fake ones. The answer model is a placeholder file (it is a build-time resource): it makes the
 * app take the "installed" path, which is all that starts the reading.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { e2eShimEnv, ensureE2eBuild, quitApp } from './helpers/launch'
import { BIG_AREAS, bigFiles, createTerminal, expectPaneOpens, launchWorldApp, makeRepo, paletteType, removeDirs } from './helpers/world'
import { attachRendererLogOnFailure } from './helpers/rendererLog'
import { MODEL } from '../src/shared/brain/config'

attachRendererLogOnFailure()

/** The longest the main process may stand still. The bug held it for a minute; a busy runner's own work is well under this. */
const MAX_GAP_MS = 4_000
/** Enough parts that one pass over them outlasts the worker's 10 s foreground bound (100 parts took 10 s on David's laptop). */
const MIN_PARTS = 600
const PER_AREA = 14
const QUESTION = 'How does it fit together?'

let app: ElectronApplication
let page: Page
let project: string
let userDataDir: string
let shimDir: string
/** The placeholder model and the topmost folder this spec made for it: removed at the end, and nothing else. */
let madeModel: string | undefined
let madeDir: string | undefined

/** bigFiles, with every file also importing its namesake in each other folder: a line between nearly every two parts. */
function denseFiles(): Record<string, string> {
  const files = bigFiles(PER_AREA)
  for (const area of BIG_AREAS) {
    for (let i = 0; i < PER_AREA; i++) {
      const cross = BIG_AREAS.filter((o) => o !== area).map((o) => `import { f${i} as ${o}${i} } from '../${o}/m${i}'\n`).join('')
      files[`src/${area}/m${i}.ts`] = cross + files[`src/${area}/m${i}.ts`]
    }
  }
  return files
}

function installPlaceholderModel(appPath: string): void {
  const dir = path.join(appPath, 'resources', 'models', 'brain', MODEL.dir)
  const file = path.join(dir, MODEL.file)
  if (fs.existsSync(file)) return
  madeDir = fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(file, 'not a model: e2e/world-voice-freeze.spec.ts')
  madeModel = file
}

interface Lag { worst: number; ticks: number }
const lag = (): Promise<Lag> => app.evaluate(() => {
  const g = globalThis as unknown as { __lag: { worst: number; ticks: number; last: number } }
  return { worst: Math.max(g.__lag.worst, Date.now() - g.__lag.last), ticks: g.__lag.ticks }
})

const ask = () => page.getByTestId('world-ask')
const mic = () => ask().getByRole('button', { name: 'Ask by voice' })
const talk = () => page.getByTestId('world-ask-talk')
const answer = () => page.getByTestId('world-answer')

test.beforeAll(async () => {
  ensureE2eBuild()
  project = makeRepo('voice', denseFiles())
  // As e2e/world-ask.spec.ts: Termpolis refuses a .cmd agent on Windows, so there the mock is a PowerShell script first on PATH.
  const shims = e2eShimEnv('world-voice')
  shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-world-voice-shim-'))
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(shimDir, 'claude.ps1'), `& node '${path.resolve('e2e', 'mocks', 'mock-claude.cjs')}' @args\nexit $LASTEXITCODE\n`)
  }
  const launched = await launchWorldApp({
    worldSettings: { worldAnswerLocal: true, worldWakeWord: true, worldSpeakAnswers: true, quality: 'flat' },
    env: { ...shims, PATH: `${shimDir}${path.delimiter}${shims.PATH}`, PSExecutionPolicyPreference: 'Bypass', MOCK_CLAUDE_WORLD_ANSWER: '1' },
    extraArgs: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      // Speech that is not "Hey Lumo", so a conversation starts only when this spec starts one.
      `--use-file-for-fake-audio-capture=${path.resolve('tests', 'fixtures', 'wake', 'not-hey-lumo-1.wav')}`,
      '--no-sandbox',
      '--disable-features=AudioServiceSandbox',
    ],
  })
  app = launched.app
  page = launched.page
  userDataDir = launched.userDataDir
  installPlaceholderModel(await app.evaluate(({ app: a }) => a.getAppPath()))
  await app.evaluate((_electron, text) => {
    const g = globalThis as unknown as { fetch: typeof fetch; __asked: number; __lag: { worst: number; ticks: number; last: number } }
    g.__asked = 0
    const real = g.fetch
    g.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (!url.startsWith('https://api.groq.com/')) return real(input, init)
      g.__asked++
      return new Response(JSON.stringify({ text }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
    g.__lag = { worst: 0, ticks: 0, last: Date.now() }
    setInterval(() => {
      const now = Date.now()
      g.__lag.worst = Math.max(g.__lag.worst, now - g.__lag.last - 20)
      g.__lag.ticks++
      g.__lag.last = now
    }, 20)
  }, QUESTION)
  await page.evaluate(() => (window as unknown as { termpolis: { groqSetApiKey(k: string): Promise<unknown> } }).termpolis.groqSetApiKey('gsk_e2e_dummy_not_used_for_network'))
})

test.afterAll(async () => {
  await quitApp(app)
  if (madeModel) fs.rmSync(madeModel, { force: true })
  removeDirs([madeDir, project, userDataDir, shimDir])
})

test.describe.serial('Lumopolis with voice on keeps the app answering', () => {
  test.setTimeout(240_000)

  test('1. a map of several hundred parts opens, and Hey Lumo listens', async () => {
    await createTerminal(page, 'Voice', project)
    await paletteType(page, 'Open Lumopolis')
    await page.getByRole('button', { name: /^Open Lumopolis\s*See your project as a 3D world/ }).click()
    await expectPaneOpens(page)
    await expect(page.locator('[data-testid="world-canvas-host"] canvas')).toBeVisible({ timeout: 120_000 })
    // Asked again now the world is compiled, as opening the pane again does: this open's reading has the whole map to read.
    let parts = 0
    await expect.poll(async () => (parts = await page.evaluate(async (root) => {
      const api = (window as unknown as { termpolis: { gitFindRoot(c: string): Promise<{ success: boolean; data?: string }>; worldGet(r: string): Promise<{ data?: Record<'buildings' | 'externals' | 'edges', unknown[]> }> } }).termpolis
      // Main keys the world by git's own spelling of the root: Windows' temp folder is a short name, macOS' a link.
      const top = await api.gitFindRoot(root)
      const res = await api.worldGet(top.success && top.data ? top.data : root)
      return res.data ? res.data.buildings.length + res.data.externals.length + res.data.edges.length : 0
    }, project)), { message: 'the whole map is compiled', timeout: 60_000, intervals: [1000] }).toBeGreaterThanOrEqual(MIN_PARTS)
    console.log(`[world-voice] ${parts} parts`)
    await expect(page.getByTestId('wake-light')).toHaveText(/Listening for Hey Lumo/, { timeout: 60_000 })
  })

  test('2. the chat box microphone takes a question, and it is answered', async () => {
    await expect(mic()).toBeEnabled({ timeout: 30_000 })
    const box = await mic().boundingBox()
    if (!box) throw new Error('the microphone button has no box')
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await expect(ask().getByRole('button', { name: 'Stop listening' })).toBeVisible({ timeout: 15_000 })
    await page.waitForTimeout(6_000)
    await page.mouse.up()
    await expect(mic()).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __asked: number }).__asked), { message: 'the speech was sent to be transcribed', timeout: 30_000 }).toBeGreaterThan(0)
    await expect(answer()).toBeVisible({ timeout: 60_000 })
    await expect(answer()).not.toHaveText('')
  })

  test('3. a conversation starts from its button, and Stop ends it', async () => {
    await talk().click()
    await expect(page.getByTestId('convo-state')).toBeVisible({ timeout: 15_000 })
    await page.waitForTimeout(10_000)
    // It may have ended by itself (nothing more heard); a running one stops on the button.
    if (await talk().getAttribute('aria-pressed') === 'true') await talk().click()
    await expect(page.getByTestId('convo-state')).toHaveCount(0, { timeout: 15_000 })
  })

  test('4. hand control turns on and off', async () => {
    await page.evaluate(async () => {
      await (window as unknown as { termpolis: { worldSettingsSet(p: { handControl: boolean }): Promise<unknown> } }).termpolis.worldSettingsSet({ handControl: true })
      window.dispatchEvent(new CustomEvent('termpolis:worldHandControl', { detail: true }))
    })
    const hand = page.getByTestId('world-hand')
    await hand.click()
    await expect(page.getByTestId('world-hand-panel')).toBeVisible({ timeout: 30_000 })
    // Tracking, or a plain sentence why this runner cannot (e2e/hand-control.spec.ts checks which).
    await expect(page.getByTestId('world-hand-state').or(page.getByTestId('world-hand-error')).first()).toBeVisible({ timeout: 140_000 })
    console.log(`[world-voice] hand control: ${await page.getByTestId('world-hand-state').or(page.getByTestId('world-hand-error')).first().innerText()}`)
    if (await hand.getAttribute('aria-checked') === 'true') await hand.click()
    await expect(hand).toHaveAttribute('aria-checked', 'false')
  })

  test('5. the main process never stood still', async () => {
    const seen = await lag()
    console.log(`[world-voice] main process: longest gap ${Math.round(seen.worst)} ms over ${seen.ticks} ticks`)
    expect(seen.ticks, 'the sampler ran').toBeGreaterThan(500)
    expect(seen.worst).toBeLessThan(MAX_GAP_MS)
  })
})
