/**
 * OPENHANG diagnosis 2 (wip/openhang-diag2 only, never for landing). Why terminal-gpu-stuck.spec.ts's typing p95 runs
 * 270-1530 ms on macOS runners while Linux and Windows stay near 25 ms. Diagnosis 1 (46845404133) showed plateaus: many
 * keys' echoes land at one instant, with no long task on the page, in GPU-stuck and GPU-free arms alike.
 *
 * Four tests, one per shard, each running the four arms (GPU stuck or free, crossed with the Split View remount after
 * key 4 or none) in the order of one row of a cyclic Latin square, so each arm runs once in each position. Each arm is
 * its own app. For every key it stamps, on one clock (performance.timeOrigin + performance.now() in the page, in main and
 * in the probe): the keydown on the page, terminal:write received in main, main's write to the pty returned, the echo's
 * first raw pty chunk in main, the coalesced chunk handed to the window, its arrival in the page (preload), and the
 * echo seen in xterm's buffer. Main's loop delay (Node's histogram, 10 ms resolution, read every 100 ms), the page's
 * 10 ms interval drift and its long tasks are recorded too, and a separate node child samples its own 10 ms interval
 * drift for the whole test: if it stalls with the plateaus, the machine stalled, not the app.
 */
import { spawn, type ChildProcess } from 'child_process'
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { test, type ElectronApplication, type Page } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, removeDirs } from './helpers/world'
import { GPU_STUCK, type Win } from './helpers/gpuStuck'

test.describe.configure({ mode: 'parallel' })

const KEYS = 'abcdefghijklmnopqrst'.repeat(2)
const REMOUNT_AFTER = 4
const KEY_GAP_MS = 30
const SHOW_MS = 20

type Arm = { stuck: boolean; remount: boolean; name: string }
const ARMS: Arm[] = [
  { stuck: true, remount: true, name: 'stuck-remount' },
  { stuck: true, remount: false, name: 'stuck-still' },
  { stuck: false, remount: true, name: 'free-remount' },
  { stuck: false, remount: false, name: 'free-still' },
]
// Row r of the cyclic Latin square: arm (r + p) % 4 at position p.
const ORDERS = [0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((p) => ARMS[(r + p) % 4]))

type PageRec = {
  down: number[]
  echo: number[]
  keys: string
  done: boolean
  long: Array<[number, number]>
  lag: Array<[number, number]>
  split: number
}
type DiagWin = Win & {
  __typeEcho?: PageRec
  __termpolis_terminal_lines?: () => string[]
  typingHopsDiag?: { take(): Array<[number, string]>; clear(): void }
}
type MainHops = {
  recv: Array<[number, string]>
  pw: Array<[number, string]>
  raw: Array<[number, string]>
  out: Array<[number, string, boolean]>
  lag: Array<[number, number, number]>
}

const PROBE = `const fs = require('fs'); const f = process.argv[1]
let last = performance.timeOrigin + performance.now()
setInterval(() => {
  const n = performance.timeOrigin + performance.now(); const d = n - last - 10; last = n
  if (d > 15) fs.appendFileSync(f, n.toFixed(1) + ' ' + d.toFixed(1) + '\\n')
}, 10)`

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()#][A-Za-z0-9]|\x1b[=>78DEHMNOZc]|[\x00-\x07\x08\x0b-\x1f\x7f]/g

/** For each key i, the first chunk time at which the chunks' text so far (escapes stripped) holds keys 0..i. */
function echoTimes(chunks: Array<[number, string]>): number[] {
  const at: number[] = KEYS.split('').map(() => Number.NaN)
  let acc = ''
  let next = 0
  for (const [t, d] of chunks) {
    acc += d.replace(ANSI, '')
    while (next < KEYS.length && acc.includes(KEYS.slice(0, next + 1))) at[next++] = t
    if (next >= KEYS.length) break
  }
  return at
}

const f0 = (n: number): string => (Number.isFinite(n) ? n.toFixed(0) : '?')
const pct = (s: number[], q: number): number => s[Math.min(s.length - 1, Math.max(0, Math.ceil(s.length * q) - 1))]

async function runArm(arm: Arm, tag: string): Promise<void> {
  ensureE2eBuild()
  const project = makeRepo(`diag2${arm.name.replace('-', '')}`, PROJECT_FILES)
  const launched = await launchWorldApp(arm.stuck ? { init: [GPU_STUCK] } : {})
  const app: ElectronApplication = launched.app
  const page: Page = launched.page
  try {
    const t0 = Date.now()
    await createTerminal(page, 'Diag typing', project)
    const created = Date.now() - t0
    await test.expect.poll(() => page.evaluate(() => {
      const lines = (window as unknown as DiagWin).__termpolis_terminal_lines?.() ?? []
      return (lines[lines.length - 1] ?? '').trim().length
    }), { timeout: 60_000 }).toBeGreaterThan(0)
    const ready = Date.now() - t0
    await page.locator('.xterm-helper-textarea').first().focus()
    await page.keyboard.type('echo ')
    await app.evaluate(() => (globalThis as unknown as { __typingHops: { clear(): void } }).__typingHops.clear())
    await page.evaluate(() => {
      const w = window as unknown as DiagWin
      w.typingHopsDiag?.clear()
      const wall = (): number => performance.timeOrigin + performance.now()
      const s: PageRec = { down: [], echo: [], keys: '', done: false, long: [], lag: [], split: -1 }
      w.__typeEcho = s
      try {
        new PerformanceObserver((l) => { for (const e of l.getEntries()) s.long.push([performance.timeOrigin + e.startTime, e.duration]) }).observe({ type: 'longtask', buffered: false })
      } catch { /* no long tasks */ }
      let last = wall()
      const lagTimer = setInterval(() => {
        const n = wall()
        const d = n - last - 10
        last = n
        if (d > 5) s.lag.push([n, d])
        if (s.done) clearInterval(lagTimer)
      }, 10)
      window.addEventListener('keydown', (e) => {
        if (!/^[a-z]$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return
        if (!(e.target instanceof Element) || !e.target.closest('.xterm')) return
        s.down.push(performance.timeOrigin + e.timeStamp)
        s.echo.push(Number.NaN)
        s.keys += e.key
      }, true)
      const poll = (): void => {
        if (s.done) return
        const lines = w.__termpolis_terminal_lines?.() ?? []
        const line = (lines[lines.length - 1] ?? '').trimEnd()
        let seen = 0
        for (let n = s.keys.length; n > 0; n--) if (line.endsWith(s.keys.slice(0, n))) { seen = n; break }
        const now = wall()
        for (let i = 0; i < seen; i++) if (Number.isNaN(s.echo[i])) s.echo[i] = now
        setTimeout(poll, 1)
      }
      poll()
    })
    const sent: Promise<void>[] = []
    for (let i = 0; i < KEYS.length; i++) {
      sent.push(page.keyboard.press(KEYS[i]))
      if (arm.remount && i === REMOUNT_AFTER - 1) {
        await page.evaluate(() => {
          setTimeout(() => {
            (window as unknown as DiagWin).__typeEcho!.split = performance.timeOrigin + performance.now()
            document.querySelector<HTMLElement>('button[title="Split View"]')?.click()
          }, 0)
        })
      }
      await new Promise((resolve) => setTimeout(resolve, KEY_GAP_MS))
    }
    await Promise.all(sent)
    await test.expect.poll(() => page.evaluate(() => (window as unknown as DiagWin).__typeEcho!.echo.filter((t) => Number.isNaN(t)).length), { timeout: 60_000 }).toBe(0)
    const r = await page.evaluate(() => {
      const w = window as unknown as DiagWin
      const s = w.__typeEcho!
      s.done = true
      const g = w.__gpuStuck
      return {
        down: s.down.slice(), echo: s.echo.slice(), long: s.long.slice(), lag: s.lag.slice(), split: s.split,
        arrive: w.typingHopsDiag ? w.typingHopsDiag.take() : [],
        calls: g ? g.calls.slice() : [], probeWorkers: g ? g.probeWorkers : -1,
      }
    })
    const m = await app.evaluate(() => {
      const h = (globalThis as unknown as { __typingHops: MainHops }).__typingHops
      return { recv: h.recv.slice(), pw: h.pw.slice(), raw: h.raw.slice(), out: h.out.slice(), lag: h.lag.slice() }
    })
    await page.keyboard.press('Enter')

    // Key i's write in main: the next write after key i-1's that carries key i's letter.
    const recv: number[] = []
    const pw: number[] = []
    let j = 0
    let mismatch = 0
    for (let i = 0; i < KEYS.length; i++) {
      while (j < m.recv.length && m.recv[j][1] !== KEYS[i]) { j++; mismatch++ }
      recv.push(j < m.recv.length ? m.recv[j][0] : Number.NaN)
      pw.push(j < m.pw.length ? m.pw[j][0] : Number.NaN)
      j++
    }
    const raw = echoTimes(m.raw)
    const out = echoTimes(m.out.map(([t, d]) => [t, d] as [number, string]))
    const arr = echoTimes(r.arrive)
    const origin = r.down[0] ?? 0
    const end = Math.max(...r.echo.filter(Number.isFinite)) + 500
    const rel = (t: number): string => f0(t - origin)
    const total = r.down.map((d, i) => r.echo[i] - d)
    const sorted = total.slice().sort((a, b) => a - b)
    const n = sorted.length
    const hopsOf = (i: number): number[] => [recv[i] - r.down[i], pw[i] - recv[i], raw[i] - pw[i], out[i] - raw[i], arr[i] - out[i], r.echo[i] - arr[i]]
    const HOPS = ['kd>recv', 'recv>pw', 'pw>raw', 'raw>out', 'out>arr', 'arr>parsed']
    const slow = total.map((t, i) => (t > 50 ? i : -1)).filter((i) => i >= 0)
    const share = HOPS.map((name, k) => {
      const sum = slow.reduce((a, i) => a + (Number.isFinite(hopsOf(i)[k]) ? hopsOf(i)[k] : 0), 0)
      const all = slow.reduce((a, i) => a + total[i], 0)
      return `${name} ${all > 0 ? ((100 * sum) / all).toFixed(0) : '-'}%`
    }).join(' ')
    const inWin = (t: number): boolean => t >= origin - 500 && t <= end
    const p = `[DIAG2 ${process.platform} ${tag} ${arm.name}]`
    console.log(`${p} created ${created} ms, ready ${ready} ms; split at ${r.split < 0 ? 'none' : rel(r.split)}; n=${n} p50=${sorted[Math.floor(n / 2)]?.toFixed(1)} p95=${pct(sorted, 0.95)?.toFixed(1)} max=${sorted[n - 1]?.toFixed(1)}; writes ${m.recv.length} skipped ${mismatch}; chunks raw ${m.raw.length} out ${m.out.length} (unsent ${m.out.filter((o) => !o[2]).length}) arrived ${r.arrive.length}`)
    console.log(`${p} keys i@sent:total=${HOPS.join('/')} ${r.down.map((d, i) => `${i}@${rel(d)}:${f0(total[i])}=${hopsOf(i).map(f0).join('/')}`).join(' ')}`)
    console.log(`${p} slow keys (>50 ms) ${slow.length}; their latency by hop: ${share}`)
    console.log(`${p} main loop (100 ms windows, histogram max over ${SHOW_MS} ms or reader late over ${SHOW_MS} ms) t:max/late ${m.lag.filter(([t, mx, late]) => inWin(t) && (mx > SHOW_MS || late > SHOW_MS)).map(([t, mx, late]) => `${rel(t)}:${f0(mx)}/${f0(late)}`).join(' ') || 'none'}; window max ${f0(Math.max(0, ...m.lag.filter(([t]) => inWin(t)).map(([, mx]) => mx)))}`)
    console.log(`${p} page interval drift over ${SHOW_MS} ms t+ms ${r.lag.filter(([t, d]) => inWin(t) && d > SHOW_MS).map(([t, d]) => `${rel(t)}+${f0(d)}`).join(' ') || 'none'}`)
    console.log(`${p} long tasks t+ms ${r.long.filter(([t]) => inWin(t)).map(([t, d]) => `${rel(t)}+${f0(d)}`).join(' ') || 'none'}`)
    console.log(`${p} window ${rel(origin - 500)}..${rel(end)} (origin wall ${origin.toFixed(1)}); main-thread contexts ${JSON.stringify(r.calls)} probeWorkers ${r.probeWorkers}`)
    ;(runArm as unknown as { last?: { origin: number; end: number } }).last = { origin, end }
  } finally {
    await quitApp(app)
    removeDirs([launched.userDataDir, project])
  }
}

ORDERS.forEach((order, row) => {
  test(`typing diag 2, order ${row + 1}: ${order.map((a) => a.name).join(', ')}`, async () => {
    test.setTimeout(900_000)
    const dir = mkdtempSync(join(tmpdir(), 'diag2probe-'))
    const file = join(dir, 'drift.txt')
    const probe: ChildProcess = spawn(process.execPath, ['-e', PROBE, file], { stdio: 'ignore' })
    const windows: Array<{ name: string; origin: number; end: number }> = []
    try {
      for (let pos = 0; pos < order.length; pos++) {
        const arm = order[pos]
        await runArm(arm, `o${row + 1} pos${pos + 1}`)
        const last = (runArm as unknown as { last?: { origin: number; end: number } }).last
        if (last) windows.push({ name: arm.name, ...last })
      }
    } finally {
      probe.kill()
    }
    const drift = existsSync(file)
      ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => l.split(' ').map(Number) as [number, number])
      : []
    for (const w of windows) {
      const hit = drift.filter(([t]) => t >= w.origin - 500 && t <= w.end)
      console.log(`[DIAG2 ${process.platform} o${row + 1} ${w.name}] runner probe drift over 15 ms t+ms ${hit.map(([t, d]) => `${(t - w.origin).toFixed(0)}+${d.toFixed(0)}`).join(' ') || 'none'}`)
    }
    console.log(`[DIAG2 ${process.platform} o${row + 1}] runner probe: ${drift.length} drifts over 15 ms in the whole test, max ${drift.length ? Math.max(...drift.map(([, d]) => d)).toFixed(0) : 0} ms`)
    rmSync(dir, { recursive: true, force: true })
  })
})
