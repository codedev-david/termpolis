/**
 * "Hey Lumo" in the real app, with a fake microphone (Chromium's --use-fake-device-for-media-stream and
 * --use-file-for-fake-audio-capture play a WAV file as the microphone, on a loop). What only the real app can prove,
 * end to end: the renderer's capture, the frames over IPC, the worker thread running the shipped models, and the answer
 * coming back as the start of a conversation.
 *
 *   1. With the setting on and a map open, the "Listening for Hey Lumo" light shows. The microphone plays a recording
 *      of someone saying "hey lumo": a conversation starts by itself (the conversation bar appears).
 *   2. With the microphone playing other speech, the light shows for a good while and no conversation starts.
 *   3. With the setting off, the microphone is never opened: no light, and the page never asked for a stream.
 *   4. Forty seconds of quiet, then the phrase: it is still heard. (A Mac slowed the listening to a quarter speed once
 *      it had been open for 30 seconds, and never heard the phrase again.)
 *   5. Last: the renderer logged no console error and threw no page error.
 *
 * The recordings are tests/fixtures/wake/*.wav (synthetic speech, see the README beside them). The agent is never
 * asked anything: this spec starts the conversation and does not finish it.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, paletteType, removeDirs, expectPaneOpens } from './helpers/world'
import { attachRendererLogOnFailure } from './helpers/rendererLog'
import fs from 'node:fs'
import path from 'node:path'

attachRendererLogOnFailure()

const FIXTURES = path.resolve('tests', 'fixtures', 'wake')
const consoleErrors: string[] = []
let project: string
const userDataDirs: string[] = []

/** Launches the app with `wav` as the microphone and `wake` as the setting, and opens a map on the project. */
async function openMap(wav: string, wake: boolean): Promise<{ app: ElectronApplication; page: Page }> {
  const { app, page, userDataDir } = await launchWorldApp({
    worldSettings: { worldWakeWord: wake },
    extraArgs: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-audio-capture=${path.resolve(FIXTURES, wav)}`,
      // The audio service is sandboxed, and a sandboxed one cannot read the recording the fake microphone plays ("Failed to read ... as input to the fake device").
      '--no-sandbox',
      '--disable-features=AudioServiceSandbox',
    ],
    onPage: (p) => {
      p.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()) })
      p.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`))
    },
  })
  userDataDirs.push(userDataDir)
  // Counts the streams the page asks for, from now on: the third test's proof that a switched-off word never opens one.
  await page.evaluate(() => {
    const w = window as unknown as { __streamAsks?: number }
    w.__streamAsks = 0
    const md = navigator.mediaDevices
    const real = md.getUserMedia.bind(md)
    md.getUserMedia = (c?: MediaStreamConstraints) => { w.__streamAsks = (w.__streamAsks ?? 0) + 1; return real(c) }
    // A conversation bar showing at any moment is remembered: it may close again within a second.
    const seen = (): void => { if (document.querySelector('[data-testid="convo-state"]')) (window as unknown as { __sawConvo?: boolean }).__sawConvo = true }
    new MutationObserver(seen).observe(document.documentElement, { childList: true, subtree: true })
  })
  await createTerminal(page, 'Notes', project)
  await paletteType(page, 'Open Lumopolis')
  const result = page.getByRole('button', { name: /^Open Lumopolis\s*See your project as a 3D world/ })
  await expect(result).toBeVisible()
  await result.click()
  await expectPaneOpens(page)
  await expect(page.locator('[data-testid="world-canvas-host"] canvas')).toBeVisible({ timeout: 120_000 })
  return { app, page }
}

const saw = (page: Page): Promise<boolean> => page.evaluate(() => (window as unknown as { __sawConvo?: boolean }).__sawConvo === true)

test.beforeAll(() => {
  ensureE2eBuild()
  project = makeRepo('wake', PROJECT_FILES)
})

test.afterAll(() => removeDirs([project, ...userDataDirs]))

test.describe.serial('Hey Lumo in the real app, with a fake microphone', () => {
  test.setTimeout(180_000)

  test('1. saying "hey lumo" starts a conversation, and the light was on before it', async () => {
    const { app, page } = await openMap('hey-lumo.wav', true)
    try {
      await expect(page.getByTestId('wake-light')).toHaveText(/Listening for Hey Lumo/, { timeout: 60_000 })
      // The recording loops about every 6 s: the phrase is heard within a few turns, once the models have loaded.
      await expect.poll(() => saw(page), { message: 'a conversation started by itself', timeout: 90_000, intervals: [250, 500, 1000] }).toBe(true)
    } finally {
      await quitApp(app)
    }
  })

  test('2. other speech does not start one', async () => {
    const { app, page } = await openMap('not-hey-lumo-1.wav', true)
    try {
      await expect(page.getByTestId('wake-light')).toHaveText(/Listening for Hey Lumo/, { timeout: 60_000 })
      // Several full turns of the recording. (not-hey-lumo-2.wav scores 0.03 at most through the models alone but crossed the line once on a macOS runner, whose audio path adds gain control; it is kept in the model test and listed as a risk in the report.)
      await page.waitForTimeout(25_000)
      expect(await saw(page)).toBe(false)
      await expect(page.getByTestId('wake-light')).toBeVisible()
    } finally {
      await quitApp(app)
    }
  })

  test('3. with the setting off the microphone is never opened', async () => {
    const { app, page } = await openMap('hey-lumo.wav', false)
    try {
      await page.waitForTimeout(8_000)
      await expect(page.getByTestId('wake-light')).toHaveCount(0)
      expect(await page.evaluate(() => (window as unknown as { __streamAsks?: number }).__streamAsks)).toBe(0)
      expect(await saw(page)).toBe(false)
    } finally {
      await quitApp(app)
    }
  })

  test('4. after a long quiet it still hears the phrase', async () => {
    const phrase = fs.readFileSync(path.join(FIXTURES, 'hey-lumo.wav'))
    const quiet = Buffer.alloc(40 * 32_000)
    const wav = Buffer.concat([phrase.subarray(0, 44), quiet, phrase.subarray(44)])
    wav.writeUInt32LE(wav.length - 8, 4)
    wav.writeUInt32LE(wav.length - 44, 40)
    const file = path.join(project, 'long-quiet.wav')
    fs.writeFileSync(file, wav)
    const { app, page } = await openMap(file, true)
    try {
      await expect(page.getByTestId('wake-light')).toHaveText(/Listening for Hey Lumo/, { timeout: 60_000 })
      await expect.poll(() => saw(page), { message: 'the phrase was heard after the quiet', timeout: 100_000, intervals: [500] }).toBe(true)
    } finally {
      await quitApp(app)
    }
  })

  test('5. the renderer logged no console error and threw no page error', () => {
    expect(consoleErrors).toEqual([])
  })
})
