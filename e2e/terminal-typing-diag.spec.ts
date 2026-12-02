/**
 * OPENHANG diagnosis (not for landing): why terminal-gpu-stuck.spec.ts's typing p95 is 270-1530 ms on macOS runners at
 * the fix head (46837898225) while Linux and Windows stay near 25 ms. Four arms, each in its own app: the GPU stood
 * still or free, crossed with the Split View remount after key 4 or none. Each arm prints the latencies in the order
 * the keys were sent, the page's long tasks during the typing, and any main-thread WebGL context made while stuck.
 */
import { test, type ElectronApplication, type Page } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, removeDirs } from './helpers/world'
import { GPU_STUCK, type Win } from './helpers/gpuStuck'

const KEYS = 'abcdefghijklmnopqrst'.repeat(2)
const REMOUNT_AFTER = 4
const KEY_GAP_MS = 30

type Echo = { down: number[]; echo: number[]; keys: string; done: boolean; long: Array<[number, number]>; split: number }
type EchoWin = Win & { __typeEcho?: Echo; __termpolis_terminal_lines?: () => string[] }

for (const stuck of [true, false]) {
  for (const remount of [true, false]) {
    const arm = `${stuck ? 'stuck' : 'free'}-${remount ? 'remount' : 'still'}`
    test.describe.serial(`typing diag ${arm}`, () => {
      let app: ElectronApplication
      let page: Page
      let userDataDir: string
      let project: string
      test.beforeAll(async () => {
        ensureE2eBuild()
        project = makeRepo(`diag${arm.replace('-', '')}`, PROJECT_FILES)
        const launched = await launchWorldApp(stuck ? { init: [GPU_STUCK] } : {})
        app = launched.app
        page = launched.page
        userDataDir = launched.userDataDir
      })
      test.afterAll(async () => {
        await quitApp(app)
        removeDirs([userDataDir, project])
      })
      test(`typing ${arm}`, async () => {
        test.setTimeout(150_000)
        const t0 = Date.now()
        await createTerminal(page, 'Diag typing', project)
        const created = Date.now() - t0
        await test.expect.poll(() => page.evaluate(() => {
          const lines = (window as unknown as EchoWin).__termpolis_terminal_lines?.() ?? []
          return (lines[lines.length - 1] ?? '').trim().length
        }), { timeout: 60_000 }).toBeGreaterThan(0)
        const ready = Date.now() - t0
        await page.locator('.xterm-helper-textarea').first().focus()
        await page.keyboard.type('echo ')
        await page.evaluate(() => {
          const w = window as unknown as EchoWin
          const s: Echo = { down: [], echo: [], keys: '', done: false, long: [], split: -1 }
          w.__typeEcho = s
          try {
            new PerformanceObserver((l) => { for (const e of l.getEntries()) s.long.push([e.startTime, e.duration]) }).observe({ type: 'longtask', buffered: false })
          } catch { /* no long tasks */ }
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
        const sent: Promise<void>[] = []
        for (let i = 0; i < KEYS.length; i++) {
          sent.push(page.keyboard.press(KEYS[i]))
          if (remount && i === REMOUNT_AFTER - 1) {
            await page.evaluate(() => {
              setTimeout(() => {
                (window as unknown as EchoWin).__typeEcho!.split = performance.now()
                document.querySelector<HTMLElement>('button[title="Split View"]')?.click()
              }, 0)
            })
          }
          await new Promise((resolve) => setTimeout(resolve, KEY_GAP_MS))
        }
        await Promise.all(sent)
        await test.expect.poll(() => page.evaluate(() => (window as unknown as EchoWin).__typeEcho!.echo.filter((t) => Number.isNaN(t)).length), { timeout: 60_000 }).toBe(0)
        const r = await page.evaluate(() => {
          const w = window as unknown as EchoWin
          const s = w.__typeEcho!
          s.done = true
          const g = w.__gpuStuck
          return { down: s.down.slice(), echo: s.echo.slice(), long: s.long.slice(), split: s.split, calls: g ? g.calls.slice() : [], probeWorkers: g ? g.probeWorkers : -1 }
        })
        await page.keyboard.press('Enter')
        const origin = r.down[0] ?? 0
        const inOrder = r.down.map((d, i) => `${i}@${(d - origin).toFixed(0)}:${(r.echo[i] - d).toFixed(0)}`).join(' ')
        const sorted = r.down.map((d, i) => r.echo[i] - d).sort((a, b) => a - b)
        const n = sorted.length
        const p95 = sorted[Math.min(n - 1, Math.ceil(n * 0.95) - 1)]
        const long = r.long.filter(([s]) => s >= origin - 500).map(([s, d]) => `${(s - origin).toFixed(0)}+${d.toFixed(0)}`).join(' ')
        console.log(`[DIAG ${process.platform} ${arm}] created ${created} ms, ready ${ready} ms; split at ${r.split < 0 ? 'none' : (r.split - origin).toFixed(0)}; n=${n} p50=${sorted[Math.floor(n / 2)]?.toFixed(1)} p95=${p95?.toFixed(1)} max=${sorted[n - 1]?.toFixed(1)}`)
        console.log(`[DIAG ${process.platform} ${arm}] keys index@sent:latency ${inOrder}`)
        console.log(`[DIAG ${process.platform} ${arm}] long tasks start+ms ${long || 'none'}`)
        console.log(`[DIAG ${process.platform} ${arm}] main-thread contexts ${JSON.stringify(r.calls)} probeWorkers ${r.probeWorkers}`)
      })
    })
  }
}
