/**
 * WINECHO W1 (OPENHANG diag, branch wip/winecho-diag, NEVER LANDS): is the Windows ~320/600 ms "echo" of
 * terminal-gpu-stuck a misreading of its echo poll (line.endsWith(keys typed so far)) by text the shell draws after the
 * cursor, PSReadLine's inline history prediction, once the same line has been entered?
 *
 * Four tests, D P U X, run in parallel so the soak spreads them one per shard job (one launch per row, a fresh VM each).
 * Each launches the app as terminal-gpu-stuck does (GPU_STUCK init, the probe pending), opens a terminal (the default
 * shell, PowerShell), types a read-back command (PSReadLine version, PredictionSource, ...), then two bursts, each
 * 'echo ' + 40 keys 30 ms apart + Enter, with no remount:
 *   D  default; both bursts type KEYS.
 *   P  `Set-PSReadLineOption -PredictionSource None` typed first; both bursts type KEYS.
 *   U  default; burst 1 types KEYS, burst 2 a different 40-key string (KEYS_U).
 *   X  default; as D (its reading is the up-to-the-cursor measure).
 * Every burst is measured two ways by one page poll: E = terminal-gpu-stuck's (the last line ends with the keys so far)
 * and C = the text left of the cursor ends with them. At keys 5, 10, 15, 19, 20 and 39 (25 ms after the key went down)
 * the cursor's line is dumped: the text left of the cursor and every cell after it with its colour mode, colour and dim
 * attribute (window.__winecho_cursor, a read-only hook in TerminalPane.tsx on this branch).
 * The test prints one row ([WINECHO] ROWPART lines) and asserts only that the row was taken; the readings are scored
 * offline by analyze-winecho.cjs against the pre-registration.
 */
import { test, expect, type Page } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, removeDirs } from './helpers/world'
import { attachRendererLogOnFailure } from './helpers/rendererLog'
import { GPU_STUCK, type Win } from './helpers/gpuStuck'

attachRendererLogOnFailure()
test.describe.configure({ mode: 'parallel' })

const P95_BUDGET_MS = 50
const KEYS = 'abcdefghijklmnopqrst'.repeat(2)
const KEYS_U = 'zyxwvutsrqponmlkjihg'.repeat(2)
const KEY_GAP_MS = 30
const SNAP_AT = [5, 10, 15, 19, 20, 39]
const SNAP_DELAY_MS = 25
const ROW_PREFIX = '[WINECHO] ROWPART '
const PART_CHARS = 50_000
const READBACK = (n: number): string =>
  `Write-Host ('WEV{0} ed={1} ps={2} rl={3} src={4} view={5} hist={6}' -f ${n}, $PSVersionTable.PSEdition, ` +
  `$PSVersionTable.PSVersion, (Get-Module PSReadLine).Version, (Get-PSReadLineOption).PredictionSource, ` +
  `(Get-PSReadLineOption).PredictionViewStyle, @(Get-Content -EA 0 (Get-PSReadLineOption).HistorySavePath).Count)`

type Run = [string, number, number, number, number, boolean]
type Cursor = { cursorX: number; cursorY: number; cols: number; before: string; after: Run[]; typed: Run | null }
type Snap = { k: number; t: number; line: string; cur: Cursor | null }
type Burst = {
  keys: string; t0: number; down: number[]; echoE: number[]; echoC: number[]; snaps: Snap[]; done: boolean
  long: Array<[number, number]>
}
type WinW = Win & {
  __wb?: Burst
  __termpolis_terminal_lines?: () => string[]
  __winecho_cursor?: () => Cursor | null
}

async function lines(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as WinW).__termpolis_terminal_lines?.() ?? [])
}

/** Types the read-back command and returns its output line (null: none within 30 s, e.g. not PowerShell). */
async function readBack(page: Page, n: number): Promise<string | null> {
  await page.keyboard.type(READBACK(n))
  await page.keyboard.press('Enter')
  const want = `WEV${n} `
  let found: string | null = null
  await expect.poll(async () => {
    found = (await lines(page)).map((l) => l.trim()).find((l) => l.startsWith(want)) ?? null
    return found !== null
  }, { timeout: 30_000 }).toBe(true).catch(() => undefined)
  return found
}

/** One burst: 'echo ', the 40 keys 30 ms apart, both echo measures awaited (30 s), then Enter. */
async function burst(page: Page, keys: string): Promise<Burst & { echoedE: boolean; echoedC: boolean }> {
  await page.keyboard.type('echo ')
  await page.evaluate(({ snapAt, delay }) => {
    const w = window as unknown as WinW
    const b: Burst = { keys: '', t0: performance.now(), down: [], echoE: [], echoC: [], snaps: [], done: false, long: [] }
    w.__wb = b
    try {
      new PerformanceObserver((list) => { for (const e of list.getEntries()) b.long.push([e.startTime, e.duration]) })
        .observe({ type: 'longtask', buffered: false })
    } catch { /* no long-task timing */ }
    const snap = (k: number): void => {
      const ls = w.__termpolis_terminal_lines?.() ?? []
      b.snaps.push({ k, t: performance.now(), line: ls[ls.length - 1] ?? '', cur: w.__winecho_cursor?.() ?? null })
    }
    window.addEventListener('keydown', (e) => {
      if (b.done || w.__wb !== b) return
      if (!/^[a-z]$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return
      if (!(e.target instanceof Element) || !e.target.closest('.xterm')) return
      const k = b.down.length
      b.down.push(e.timeStamp)
      b.echoE.push(Number.NaN)
      b.echoC.push(Number.NaN)
      b.keys += e.key
      if (snapAt.includes(k)) setTimeout(() => snap(k), delay)
    }, true)
    const seen = (text: string): number => {
      for (let n = b.keys.length; n > 0; n--) if (text.endsWith(b.keys.slice(0, n))) return n
      return 0
    }
    const poll = (): void => {
      if (b.done) return
      const ls = w.__termpolis_terminal_lines?.() ?? []
      const nE = seen((ls[ls.length - 1] ?? '').trimEnd())
      const nC = seen(w.__winecho_cursor?.()?.before ?? '')
      const now = performance.now()
      for (let i = 0; i < nE; i++) if (Number.isNaN(b.echoE[i])) b.echoE[i] = now
      for (let i = 0; i < nC; i++) if (Number.isNaN(b.echoC[i])) b.echoC[i] = now
      setTimeout(poll, 1)
    }
    poll()
  }, { snapAt: SNAP_AT, delay: SNAP_DELAY_MS })

  const sent: Promise<void>[] = []
  for (let i = 0; i < keys.length; i++) {
    sent.push(page.keyboard.press(keys[i]))
    await new Promise((resolve) => setTimeout(resolve, KEY_GAP_MS))
  }
  await Promise.all(sent)
  const waitAll = (which: 'echoE' | 'echoC'): Promise<boolean> => expect.poll(() => page.evaluate((m) => {
    const b = (window as unknown as WinW).__wb!
    return b.down.length === 0 ? -1 : b[m].filter((t) => Number.isNaN(t)).length
  }, which), { timeout: 30_000 }).toBe(0).then(() => true, () => false)
  const echoedC = await waitAll('echoC')
  const echoedE = await waitAll('echoE')
  await new Promise((resolve) => setTimeout(resolve, SNAP_DELAY_MS + 20))
  const b = await page.evaluate(() => {
    const x = (window as unknown as WinW).__wb!
    x.done = true
    const nan = (a: number[]): Array<number | null> => a.map((t) => (Number.isNaN(t) ? null : t))
    return { ...x, echoE: nan(x.echoE), echoC: nan(x.echoC) }
  })
  await page.keyboard.press('Enter')
  return { ...(b as unknown as Burst), echoedE, echoedC }
}

function printRow(row: unknown, tag: string): void {
  const s = JSON.stringify(row)
  const n = Math.max(1, Math.ceil(s.length / PART_CHARS))
  for (let i = 0; i < n; i++) console.log(`${ROW_PREFIX}${tag} ${i + 1}/${n} ${s.slice(i * PART_CHARS, (i + 1) * PART_CHARS)}`)
}

for (const arm of ['D', 'P', 'U', 'X'] as const) {
  test(`winecho row ${arm}`, async () => {
    test.setTimeout(180_000)
    ensureE2eBuild()
    const project = makeRepo(`winecho${arm}`, PROJECT_FILES)
    const launched = await launchWorldApp({ init: [GPU_STUCK], webglAnswer: false })
    const app = launched.app
    const page = launched.page
    const tag = `${arm}-${Date.now().toString(36)}`
    try {
      await createTerminal(page, 'Winecho', project)
      await expect.poll(async () => ((await lines(page)).pop() ?? '').trim().length, { timeout: 60_000 }).toBeGreaterThan(0)
      await page.locator('.xterm-helper-textarea').first().focus()
      let setOff: string | null = null
      if (arm === 'P') {
        await page.keyboard.type('Set-PSReadLineOption -PredictionSource None')
        await page.keyboard.press('Enter')
        setOff = 'typed'
      }
      const wev1 = await readBack(page, 1)
      await new Promise((resolve) => setTimeout(resolve, 500))
      const b1 = await burst(page, KEYS)
      await new Promise((resolve) => setTimeout(resolve, 1500))
      const b2 = await burst(page, arm === 'U' ? KEYS_U : KEYS)
      await new Promise((resolve) => setTimeout(resolve, 1000))
      const wev2 = await readBack(page, 2)
      printRow({
        v: 1, tag, arm, os: process.platform, budgetMs: P95_BUDGET_MS, keyGapMs: KEY_GAP_MS, snapAt: SNAP_AT,
        snapDelayMs: SNAP_DELAY_MS, setOff, wev1, wev2, bursts: [b1, b2],
      }, tag)
      expect(wev1, 'read-back 1 printed (PowerShell)').not.toBeNull()
      expect(b1.echoedC && b2.echoedC, 'every key echoed left of the cursor').toBe(true)
    } finally {
      await quitApp(app)
      removeDirs([launched.userDataDir, project])
    }
  })
}
