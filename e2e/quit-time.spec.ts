/**
 * Quit time E2E (QUITOVERRUN) — drives the REAL Electron app.
 *
 * WHY. will-quit holds the quit while the memory host finishes its writes and the linked job history reaches the disk,
 * then re-issues it. When every one of those waits has already finished by the time will-quit fires, the re-issued
 * quit used to run inside the will-quit emit: Electron runs the microtask queue as an emit returns, while Browser::Quit
 * is still flagged as quitting, and Browser::Quit ignores a quit while it is. The quit was dropped, the main process
 * idled with no window and no watchdog, and Playwright's app.close() overran its 20 s (quitApp) on every OS. The world
 * specs hit it because their window takes long enough to close that every wait finishes first.
 *
 * This spec makes that happen on purpose: the memory host is up (so there is a stop to wait for), there are no shells,
 * and the window takes 3 s to close (a beforeunload handler that keeps the page busy), so the waits are done before
 * will-quit. The quit must then finish well inside the allowance: under 8 s from app.close(), with the re-issued quit
 * going through ("[shutdown] re-quit issued", then a second "[shutdown] start"). The 20 s allowance in quitApp is not
 * touched.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { _electron as electron } from 'playwright'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { quitApp, ensureE2eBuild } from './helpers/launch'

/** The bound, from app.close() to the process gone: the 3 s close, the waits (already done), and the quit itself. */
const QUIT_BOUND_MS = 8_000
/** How long the window takes to close: longer than any wait will-quit holds for needs once it is not stuck. */
const SLOW_CLOSE_MS = 3_000

type Status = { success: boolean; data?: { mode: string } }

test.describe('quit time', () => {
  let app: ElectronApplication | undefined
  let page: Page
  let userDataDir = ''
  const mainOutput: string[] = []

  test.beforeAll(async () => {
    ensureE2eBuild()
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-quit-time-'))
    // No terminals: there are then no shells to wait for, as in the world specs.
    fs.writeFileSync(
      path.join(userDataDir, 'session.json'),
      JSON.stringify({ terminals: [], workspaces: [], defaultShell: process.platform === 'win32' ? 'powershell' : 'bash', viewMode: 'tabs' }),
    )
    app = await electron.launch({
      args: [
        path.resolve('out/main/index.js'),
        `--user-data-dir=${userDataDir}`,
        ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
      ],
      env: { ...process.env, NODE_ENV: 'test', TERMPOLIS_SMOKE_SKIP_PICKERS: '1' },
    })
    const keep = (chunk: Buffer | string): void => {
      for (const line of chunk.toString().split(/\r?\n/)) if (line.trim()) mainOutput.push(line)
    }
    app.process().stdout?.on('data', keep)
    app.process().stderr?.on('data', keep)
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      try {
        localStorage.setItem('termpolis.onboarding.seen.v1', '1')
        localStorage.setItem('termpolis.telemetry.optIn', '0')
      } catch {
        /* ignore */
      }
    })
  })

  test.afterAll(async () => {
    // Only if the test did not get as far as its own quit.
    await quitApp(app)
    try { fs.rmSync(userDataDir, { recursive: true, force: true }) } catch { /* temp dir */ }
  })

  test('a quit whose waits finished before will-quit still ends, well inside the allowance', async () => {
    test.setTimeout(150_000)
    // The memory host is up, so before-quit has a stop for will-quit to wait on.
    await expect
      .poll(
        async () =>
          (await page.evaluate(
            () => (window as unknown as { termpolis: { memoryHostStatus: () => Promise<unknown> } }).termpolis.memoryHostStatus() as Promise<Status>,
          )).data?.mode,
        { timeout: 60_000, intervals: [500, 1000, 2000] },
      )
      .toBe('host')
    // The window takes SLOW_CLOSE_MS to close, so every wait has finished by the time will-quit fires.
    await page.evaluate((ms) => {
      window.addEventListener('beforeunload', () => {
        const end = Date.now() + ms
        while (Date.now() < end) { /* the page is busy closing */ }
      })
    }, SLOW_CLOSE_MS)

    const quitting = app!
    app = undefined
    const started = Date.now()
    await quitApp(quitting)
    const took = Date.now() - started

    const steps = mainOutput.filter((l) => l.startsWith('[shutdown] '))
    console.log(`[quit-time] app.close() took ${took} ms\n${steps.join('\n')}`)
    expect(took).toBeLessThan(QUIT_BOUND_MS)
    // The quit will-quit re-issued is the one that ended the app: it ran before-quit again and went through.
    const reQuit = steps.indexOf('[shutdown] re-quit issued')
    expect(reQuit).toBeGreaterThan(-1)
    const secondStart = steps.indexOf('[shutdown] start', reQuit)
    expect(secondStart).toBeGreaterThan(reQuit)
    expect(steps.slice(secondStart).some((l) => l.startsWith('[shutdown] quit (exit code'))).toBe(true)
  })
})
