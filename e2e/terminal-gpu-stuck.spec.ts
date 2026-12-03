/**
 * OPENHANG (OF-3), the terminals' half: with the GPU process stuck, a terminal pane that mounts while the page's probe
 * worker has not answered must take typing at once. The pane once made a WebGL context on the page's main thread at
 * each mount (hasHardwareWebgl), a synchronous round trip to the GPU process: with that process stuck, every key
 * typed meanwhile waited for it. (The fix is 0f8c6302 and b1ff9aff: the question is asked once, in a worker.)
 *
 * The GPU is stood still for the whole spec (helpers/gpuStuck.ts), so the probe stays pending throughout. A terminal is
 * opened and its shell made ready; then keys are typed into it, and as they are typed its pane mounts afresh (the
 * Split View switch mounts every terminal pane again, on the same shell). Each key is timed from the moment it was
 * sent (its event's timeStamp, which a frozen page does not move) to its echo on the terminal's line, and the p95
 * must stay within world-view.spec.ts's typing bound.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, removeDirs } from './helpers/world'
import { attachRendererLogOnFailure } from './helpers/rendererLog'
import { GPU_STUCK, type Win } from './helpers/gpuStuck'

attachRendererLogOnFailure()

/** world-view.spec.ts's bound on the p95 keystroke-to-echo time (its P95_BUDGET_MS). */
const P95_BUDGET_MS = 50
/** The keys typed, all plain letters: two runs of the alphabet's first 20, so the line never wraps. */
const KEYS = 'abcdefghijklmnopqrst'.repeat(2)
/** The pane mounts afresh after this many keys, so the keys after it are typed while it mounts. */
const REMOUNT_AFTER = 4
/** The gap between two keys as sent. */
const KEY_GAP_MS = 30
/** The fewest keys that must reach the terminal for the p95 to count. */
const MIN_SAMPLES = 20

let app: ElectronApplication
let page: Page
let userDataDir: string
let project: string

test.beforeAll(async () => {
  ensureE2eBuild()
  project = makeRepo('gpustuckterm', PROJECT_FILES)
  const launched = await launchWorldApp({ init: [GPU_STUCK], webglAnswer: false })
  app = launched.app
  page = launched.page
  userDataDir = launched.userDataDir
})

test.afterAll(async () => {
  await quitApp(app)
  removeDirs([userDataDir, project])
})

type Echo = { down: number[]; echo: number[]; keys: string; done: boolean }
type EchoWin = Win & { __typeEcho?: Echo; __termpolis_terminal_lines?: () => string[] }

test('a terminal pane mounted while the probe is pending takes typing within the typing bound', async () => {
  test.setTimeout(150_000)
  await createTerminal(page, 'Stuck typing', project)
  // The shell is ready: its prompt is on the terminal's line.
  await expect.poll(() => page.evaluate(() => {
    const lines = (window as unknown as EchoWin).__termpolis_terminal_lines?.() ?? []
    return (lines[lines.length - 1] ?? '').trim().length
  }), { timeout: 60_000 }).toBeGreaterThan(0)
  await page.locator('.xterm-helper-textarea').first().focus()
  await page.keyboard.type('echo ')

  // The page's side. A capture-phase keydown stamps each plain letter that reaches a terminal with its event's
  // timeStamp: the time the key was sent, which a page frozen meanwhile does not move. A poll of the terminal's
  // last line stamps each key once the letters typed up to it end the line (the prompt never ends in a letter).
  await page.evaluate(() => {
    const w = window as unknown as EchoWin
    const s: Echo = { down: [], echo: [], keys: '', done: false }
    w.__typeEcho = s
    window.addEventListener('keydown', (e) => {
      if (!/^[a-z]$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return
      if (!(e.target instanceof Element) || !e.target.closest('.xterm')) return
      s.down.push(e.timeStamp)
      s.echo.push(Number.NaN)
      s.keys += e.key
    }, true)
    const poll = (): void => {
      if (s.done) return
      const lines = w.__termpolis_terminal_lines?.() ?? []
      const line = (lines[lines.length - 1] ?? '').trimEnd()
      let seen = 0
      for (let n = s.keys.length; n > 0; n--) if (line.endsWith(s.keys.slice(0, n))) { seen = n; break }
      const now = performance.now()
      for (let i = 0; i < seen; i++) if (Number.isNaN(s.echo[i])) s.echo[i] = now
      setTimeout(poll, 1)
    }
    poll()
  })

  // The keys are sent on a timer without waiting for the page to take each one, as a person types: a page frozen
  // meanwhile takes them late, and their timeStamps say when they were sent.
  const sent: Promise<void>[] = []
  for (let i = 0; i < KEYS.length; i++) {
    sent.push(page.keyboard.press(KEYS[i]))
    if (i === REMOUNT_AFTER - 1) {
      // Split View mounts every terminal pane afresh, on the same shell; clicked from the page so the focus stays put.
      await page.evaluate(() => { setTimeout(() => document.querySelector<HTMLElement>('button[title="Split View"]')?.click(), 0) })
    }
    await new Promise((resolve) => setTimeout(resolve, KEY_GAP_MS))
  }
  await Promise.all(sent)
  await expect.poll(() => page.evaluate(() => {
    const s = (window as unknown as EchoWin).__typeEcho!
    return s.echo.filter((t) => Number.isNaN(t)).length
  }), { timeout: 60_000, message: 'every key that reached the terminal shows on its line' }).toBe(0)
  const r = await page.evaluate(() => {
    const s = (window as unknown as EchoWin).__typeEcho!
    s.done = true
    return { down: s.down.slice(), echo: s.echo.slice(), keys: s.keys }
  })
  await page.keyboard.press('Enter')
  await page.evaluate(() => { document.querySelector<HTMLElement>('button[title="Tab View"]')?.click() })

  const lat = r.down.map((d, i) => r.echo[i] - d).sort((a, b) => a - b)
  const n = lat.length
  const p95 = lat[Math.min(n - 1, Math.ceil(n * 0.95) - 1)]
  const summary = `samples=${n} of ${KEYS.length} keys sent, p50=${lat[Math.floor(n / 2)]?.toFixed(1)} ms p95=${p95?.toFixed(1)} ms max=${lat[n - 1]?.toFixed(1)} ms`
  console.log(`[typing while the probe is pending] ${summary}`)
  test.info().annotations.push({ type: 'typing-while-pending', description: summary })
  expect(n, `too few keys reached the terminal: ${summary}`).toBeGreaterThanOrEqual(MIN_SAMPLES)
  expect(p95, `p95 keystroke echo over budget while the probe is pending: ${summary}`).toBeLessThan(P95_BUDGET_MS)
})
