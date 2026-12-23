/**
 * Hand control in the real app (package GESTURE): the optional webcam control of the Lumopolis map.
 *
 * What only the real Electron app can prove, with Chromium's synthetic camera
 * (--use-fake-device-for-media-stream, and NOT --use-fake-ui-for-media-stream, which would answer
 * media requests itself and never ask the session's permission handler):
 *
 *   1. Off by default: with the setting off the Lumopolis toolbar has no hand control, and the page
 *      is refused the camera.
 *   2. With the setting on the toolbar shows the control, still off: the camera is still refused.
 *   3. Pressing it turns the camera session on (the "camera on" panel with its Close button shows).
 *      The tracker then either runs or says in plain words why not (no WebGPU/WebGL in this runner,
 *      the model could not load): never a raw error, and never a camera left open.
 *   4. Close turns it off: the control shows off, the panel is gone, and main refuses the camera again.
 *   5. Turning the setting off takes the control away.
 *   6. The renderer threw no page error.
 *
 * The hand tracker itself (MediaPipe, 19.5 MB of wasm and model shipped in the installer) is proven
 * against synthetic landmarks in tests/lib/hand; what a real hand does in front of a real webcam is
 * the manual check in .superpowers/release-2.0/jarvis-report-gesture.md.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, paletteType, removeDirs, expectPaneOpens } from './helpers/world'

let app: ElectronApplication
let page: Page
let userDataDir: string
let project: string
const pageErrors: string[] = []

/** Open the camera in the page; the stream's track kinds, or the error's name. */
async function openCamera(): Promise<string> {
  return page.evaluate(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true })
      const kinds = stream.getTracks().map((t) => t.kind).join('+')
      stream.getTracks().forEach((t) => t.stop())
      return `ok:${kinds}`
    } catch (e) {
      return `error:${(e as Error).name}`
    }
  })
}

const hand = () => page.locator('[data-testid="world-hand"]')

test.beforeAll(async () => {
  ensureE2eBuild()
  project = makeRepo('hand', PROJECT_FILES)
  const launched = await launchWorldApp({
    extraArgs: ['--use-fake-device-for-media-stream'],
    onPage: (p) => { p.on('pageerror', (e) => pageErrors.push(e.message)) },
  })
  app = launched.app
  page = launched.page
  userDataDir = launched.userDataDir
})

test.afterAll(async () => {
  await quitApp(app)
  removeDirs([userDataDir, project])
})

test.describe.serial('Hand control (real app, synthetic camera)', () => {
  test.setTimeout(200_000)

  test('1. off by default: no control on the toolbar, and the camera is refused', async () => {
    await createTerminal(page, 'Hand', project)
    await paletteType(page, 'Open Lumopolis')
    await page.getByRole('button', { name: /^Open Lumopolis\s*See your project as a 3D world/ }).click()
    await expectPaneOpens(page)
    await expect(hand()).toHaveCount(0)
    expect(await openCamera()).toBe('error:NotAllowedError')
  })

  test('2. the setting adds the control to the toolbar, still off and still refused', async () => {
    await page.evaluate(async () => {
      const api = (window as unknown as { termpolis: { worldSettingsSet(p: { handControl: boolean }): Promise<unknown> } }).termpolis
      await api.worldSettingsSet({ handControl: true })
      window.dispatchEvent(new CustomEvent('termpolis:worldHandControl', { detail: true }))
    })
    await expect(hand()).toBeVisible()
    await expect(hand()).toHaveAttribute('aria-checked', 'false')
    await expect(page.locator('[data-testid="world-hand-panel"]')).toHaveCount(0)
    expect(await openCamera(), 'availability alone never opens the camera').toBe('error:NotAllowedError')
  })

  test('3. pressing it turns the camera session on; the tracker runs or says why not in plain words', async () => {
    await hand().click()
    const panel = page.locator('[data-testid="world-hand-panel"]')
    await expect(panel).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('[data-testid="world-hand-off"]')).toBeVisible()
    // Either it is tracking (the state line shows) or it stopped with a sentence (the switch is back off).
    await expect
      .poll(async () => (await page.locator('[data-testid="world-hand-state"]').count()) + (await page.locator('[data-testid="world-hand-error"]').count()), {
        message: 'the panel shows its state or a plain-words error',
        timeout: 140_000,
      })
      .toBeGreaterThan(0)
    const error = page.locator('[data-testid="world-hand-error"]')
    if (await error.count()) {
      const words = (await error.innerText()).trim()
      console.log(`[hand] tracker did not start on this runner: ${words}`)
      expect(words.length, 'a sentence, not an exception').toBeGreaterThan(10)
      expect(words).not.toMatch(/Error:|undefined|\bat \w+ \(/)
      await expect(hand()).toHaveAttribute('aria-checked', 'false')
    } else {
      await expect(hand()).toHaveAttribute('aria-checked', 'true')
      await expect(page.locator('[data-testid="world-hand-dot"]')).toBeVisible()
    }
  })

  test('4. Close turns it off, and main refuses the camera again', async () => {
    const close = page.locator('[data-testid="world-hand-off"]')
    if (await close.count()) await close.click()
    else if ((await hand().getAttribute('aria-checked')) === 'true') await hand().click()
    await expect(hand()).toHaveAttribute('aria-checked', 'false')
    await expect(page.locator('[data-testid="world-hand-dot"]')).toHaveCount(0)
    await expect.poll(openCamera, { message: 'the camera is refused once hand control is off', timeout: 10_000 }).toBe('error:NotAllowedError')
  })

  test('5. turning the setting off takes the control away', async () => {
    await page.evaluate(async () => {
      const api = (window as unknown as { termpolis: { worldSettingsSet(p: { handControl: boolean }): Promise<unknown> } }).termpolis
      await api.worldSettingsSet({ handControl: false })
      window.dispatchEvent(new CustomEvent('termpolis:worldHandControl', { detail: false }))
    })
    await expect(hand()).toHaveCount(0)
    expect(await openCamera()).toBe('error:NotAllowedError')
  })

  test('6. the renderer threw no page error', async () => {
    expect(pageErrors).toEqual([])
  })
})
