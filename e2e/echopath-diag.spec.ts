/**
 * ECHOPATH-1 (OPENHANG diag, branch wip/echopath-diag, NEVER LANDS): where on its way a keystroke's echo is held after
 * a terminal pane remounts (OF-16 / OF-18, terminal-gpu-stuck.spec.ts).
 *
 * Four tests, R N R N, run in parallel so the soak spreads them one per shard job; each launches the app afresh exactly
 * as terminal-gpu-stuck does (GPU_STUCK init, the probe pending throughout), with the echo-path stamps switched on
 * (TERMPOLIS_ECHOPATH=1 in main, localStorage termpolis.echoPath=1 in the page, src/main/echoPathDiag.ts and
 * src/renderer/src/lib/echoPathDiag.ts). It types 'echo ' and the same 40 keys 30 ms apart:
 *   R  Split View is clicked from the page after key 4 (the remount), as in terminal-gpu-stuck;
 *   N  the control: no click.
 * Before and after the keys, 30 clock ping-pongs each to main and to the page give the clock check. At the end the test
 * prints one row, split into [ECHOPATH] ROWPART lines: the KEYDUMP fields, the stamps of both processes and the clocks.
 * It asserts only that the row was taken (the stamps on, the keys echoed): latency is read offline by
 * analyze-echopath.cjs against the pre-registered readings, never asserted here.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, removeDirs } from './helpers/world'
import { attachRendererLogOnFailure } from './helpers/rendererLog'
import { GPU_STUCK, type Win } from './helpers/gpuStuck'

attachRendererLogOnFailure()
test.describe.configure({ mode: 'parallel' })

const P95_BUDGET_MS = 50
const KEYS = 'abcdefghijklmnopqrst'.repeat(2)
const REMOUNT_AFTER = 4
const KEY_GAP_MS = 30
const PINGS = 30
const ROW_PREFIX = '[ECHOPATH] ROWPART '
const PART_CHARS = 50_000
const EP_ON = `(() => { try { localStorage.setItem('termpolis.echoPath', '1') } catch { /* no storage: the row says the gate was off */ } })()`

type Echo = {
  down: number[]; taken: number[]; echo: number[]; keys: string; done: boolean
  t0: number; remountAt: number; long: Array<[number, number]>; observer?: PerformanceObserver
  /** Polls that found no terminal to read the cursor of (a pane between two mounts). */
  unread: number
}
type Rec = { rec: unknown[]; timeOrigin: number }
type EchoWin = Win & {
  __typeEcho?: Echo; __termpolis_terminal_lines?: () => string[]; __echopath?: Rec
  /** E3': the cursor's logical line up to the cursor, or null with no terminal (TerminalPane.tsx readCursorPrefix). */
  __termpolis_cursor_prefix?: () => string | null
}
type Ping = { off: number; rtt: number }

const nowEpoch = (): number => performance.timeOrigin + performance.now()

/** The min-RTT ping of PINGS: the far clock minus the midpoint of ours, and the round trip. */
async function ping(far: () => Promise<number>): Promise<Ping> {
  let best: Ping = { off: Number.NaN, rtt: Number.POSITIVE_INFINITY }
  for (let i = 0; i < PINGS; i++) {
    const a = nowEpoch()
    const m = await far()
    const b = nowEpoch()
    if (b - a < best.rtt) best = { off: m - (a + b) / 2, rtt: b - a }
  }
  return best
}

async function clocks(app: ElectronApplication, page: Page): Promise<{ main: Ping; rend: Ping }> {
  const main = await ping(() => app.evaluate(() => performance.timeOrigin + performance.now()))
  const rend = await ping(() => page.evaluate(() => performance.timeOrigin + performance.now()))
  return { main, rend }
}

function printRow(row: unknown, tag: string): void {
  const s = JSON.stringify(row)
  const n = Math.max(1, Math.ceil(s.length / PART_CHARS))
  for (let i = 0; i < n; i++) console.log(`${ROW_PREFIX}${tag} ${i + 1}/${n} ${s.slice(i * PART_CHARS, (i + 1) * PART_CHARS)}`)
}

for (const [n, kind] of [[1, 'R'], [2, 'N'], [3, 'R'], [4, 'N']] as const) {
  test(`echo path row ${n} (${kind})`, async () => {
    test.setTimeout(180_000)
    ensureE2eBuild()
    const project = makeRepo(`echopath${n}`, PROJECT_FILES)
    const launched = await launchWorldApp({ init: [GPU_STUCK, EP_ON], webglAnswer: false, env: { TERMPOLIS_ECHOPATH: '1' } })
    const app = launched.app
    const page = launched.page
    const tag = `${kind}${n}-${Date.now().toString(36)}`
    try {
      await createTerminal(page, 'Echo path', project)
      await expect.poll(() => page.evaluate(() => {
        const lines = (window as unknown as EchoWin).__termpolis_terminal_lines?.() ?? []
        return (lines[lines.length - 1] ?? '').trim().length
      }), { timeout: 60_000 }).toBeGreaterThan(0)
      await page.locator('.xterm-helper-textarea').first().focus()
      await page.keyboard.type('echo ')
      // E3': the echo is read at the cursor; with no way to read it the row is not taken (no fallback to the line's end).
      expect(await page.evaluate(() => typeof (window as unknown as EchoWin).__termpolis_cursor_prefix?.()),
        'the text up to the cursor can be read').toBe('string')

      const pre = await clocks(app, page)

      await page.evaluate(() => {
        const w = window as unknown as EchoWin
        const s: Echo = { down: [], taken: [], echo: [], keys: '', done: false, t0: performance.now(), remountAt: Number.NaN, long: [], unread: 0 }
        w.__typeEcho = s
        try {
          s.observer = new PerformanceObserver((list) => { for (const e of list.getEntries()) s.long.push([e.startTime, e.duration]) })
          s.observer.observe({ type: 'longtask', buffered: true })
        } catch { /* no long-task timing */ }
        window.addEventListener('keydown', (e) => {
          if (!/^[a-z]$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return
          if (!(e.target instanceof Element) || !e.target.closest('.xterm')) return
          s.down.push(e.timeStamp)
          s.taken.push(performance.now())
          s.echo.push(Number.NaN)
          s.keys += e.key
        }, true)
        const poll = (): void => {
          if (s.done) return
          // E3': the text up to the cursor, not the line's end (WINECHO W1: what is drawn after the cursor hid the echo).
          const typed = w.__termpolis_cursor_prefix?.() ?? null
          if (typed === null) { s.unread++; setTimeout(poll, 1); return }
          let seen = 0
          for (let k = s.keys.length; k > 0; k--) if (typed.endsWith(s.keys.slice(0, k))) { seen = k; break }
          const now = performance.now()
          for (let i = 0; i < seen; i++) if (Number.isNaN(s.echo[i])) s.echo[i] = now
          setTimeout(poll, 1)
        }
        poll()
      })

      const sent: Promise<void>[] = []
      let splitFound: boolean | null = null
      for (let i = 0; i < KEYS.length; i++) {
        sent.push(page.keyboard.press(KEYS[i]))
        if (kind === 'R' && i === REMOUNT_AFTER - 1) {
          splitFound = await page.evaluate(() => {
            const b = document.querySelector<HTMLElement>('button[title="Split View"]')
            setTimeout(() => {
              const s = (window as unknown as EchoWin).__typeEcho
              if (s) s.remountAt = performance.now()
              b?.click()
            }, 0)
            return b !== null
          })
        }
        await new Promise((resolve) => setTimeout(resolve, KEY_GAP_MS))
      }
      await Promise.all(sent)
      const echoed = await expect.poll(() => page.evaluate(() => {
        const s = (window as unknown as EchoWin).__typeEcho!
        return s.echo.filter((t) => Number.isNaN(t)).length
      }), { timeout: 60_000 }).toBe(0).then(() => true, () => false)

      const keydump = await page.evaluate(() => {
        const s = (window as unknown as EchoWin).__typeEcho!
        s.done = true
        for (const e of s.observer?.takeRecords() ?? []) s.long.push([e.startTime, e.duration])
        return {
          keys: s.keys, t0: s.t0, remountAt: Number.isNaN(s.remountAt) ? null : s.remountAt,
          renderer: (document.querySelector('.xterm .xterm-screen canvas') ? 'webgl' : 'dom') as 'webgl' | 'dom',
          down: s.down, taken: s.taken, echo: s.echo.map((t) => (Number.isNaN(t) ? null : t)),
          long: s.long.filter(([start, dur]) => start + dur >= s.t0),
          cursorUnread: s.unread, atEnd: (window as unknown as EchoWin).__termpolis_cursor_prefix?.() ?? null,
        }
      })

      const post = await clocks(app, page)

      // The stamps, read once. Only the window from 3 s before the typing to now, to keep the row small.
      const rend = await page.evaluate(() => {
        const r = (window as unknown as EchoWin).__echopath
        return r ? { timeOrigin: r.timeOrigin, rec: r.rec.slice() } : null
      })
      const main = await app.evaluate(() => {
        const r = (globalThis as unknown as { __echopathMain?: Rec }).__echopathMain
        return r ? { timeOrigin: r.timeOrigin, rec: r.rec.slice() } : null
      })
      const pageOrigin = await page.evaluate(() => performance.timeOrigin)
      const from = pageOrigin + keydump.t0 - 3000
      const win = (r: Rec | null): Rec | null =>
        r ? { timeOrigin: r.timeOrigin, rec: r.rec.filter((x) => Array.isArray(x) && typeof x[1] === 'number' && x[1] >= from) } : null

      printRow({
        v: 1, tag, kind, os: process.platform, budgetMs: P95_BUDGET_MS, sentKeys: KEYS, remountAfter: REMOUNT_AFTER,
        splitFound, echoed, pageOrigin, keydump, clocks: { pre, post }, main: win(main), rend: win(rend),
      }, tag)

      await page.keyboard.press('Enter')
      if (kind === 'R') await page.evaluate(() => { document.querySelector<HTMLElement>('button[title="Tab View"]')?.click() })

      expect(main, 'main stamps on (TERMPOLIS_ECHOPATH=1)').not.toBeNull()
      expect(rend, 'renderer stamps on (localStorage termpolis.echoPath=1 before the page loaded)').not.toBeNull()
      expect(echoed, 'every key echoed').toBe(true)
      if (kind === 'R') expect(splitFound, 'Split View found').toBe(true)
      // E3': at the end of the burst the text up to the cursor is 'echo ' and then exactly the keys.
      expect(keydump.atEnd, 'the text up to the cursor can be read at the end of the burst').not.toBeNull()
      const cmdAt = (keydump.atEnd ?? '').lastIndexOf('echo ')
      expect(cmdAt, `the command typed is up to the cursor: ${JSON.stringify(keydump.atEnd)}`).toBeGreaterThanOrEqual(0)
      expect((keydump.atEnd ?? '').slice(cmdAt + 'echo '.length), 'the text up to the cursor is the keys typed').toBe(keydump.keys)
    } finally {
      await quitApp(app)
      removeDirs([launched.userDataDir, project])
    }
  })
}
