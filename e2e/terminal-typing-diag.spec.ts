/**
 * MACTYPE diagnosis 5 (wip/mactype-diag5 only, never for landing). Diagnosis 4's free-still typing run, with two
 * changes. Each launch is GL (the SwiftShader flags every diagnosis used) or NOGL (launchWorldApp's noWebGL:
 * --disable-gpu --disable-software-rasterizer, so no GPU-process GL and CPU raster), in a Latin square over launch
 * position. Every launch also records a Chromium trace from main (contentTracing) around its typing window, saved
 * under test-results/diag5-traces/. The page marks each keydown, and each xterm parse, with its wall time in the mark's
 * name, so the trace's clock maps onto the stamps below. Rules: progress.md, 2026-12-02 "MACTYPE diag5".
 *
 * OPENHANG diagnosis 4 (wip/openhang-diag4 only, never for landing). Diagnosis 3 (46931386132) found the macOS typing
 * holds in xterm's write buffer and frames: Chromium deferred timers, MessageChannel and rAF together while input and
 * IPC ran in about 1 ms, the pattern of background throttling (window hidden, unfocused or occluded, or App Nap).
 * This run tells the environment from the product: 16 runs, the 4 arms once per test in a shift-by-1 order, the echo
 * fast path off throughout. Each key and a 100 ms cadence are stamped with the page's document.visibilityState and
 * document.hasFocus(), the main window's isVisible (false when occluded on macOS), isFocused, isMinimized and
 * webContents.isFocused, webPreferences.backgroundThrottling as read back, app.isHidden, the system idle time, and
 * whether a powerSaveBlocker is started; window show/hide/focus/blur/minimize/restore, page visibilitychange,
 * focus/blur and freeze/resume, and every powerMonitor event are logged. Each slow key (>50 ms to xterm's parse) is
 * classed CLEAN (window visible, focused, not minimised or hidden, page visible with focus, no hide/blur/power event
 * over its interval) or ENV (with the states that were off), and fast keys are counted the same way.
 */
import { spawn, type ChildProcess } from 'child_process'
import { mkdtempSync, mkdirSync, readFileSync, existsSync, rmSync } from 'fs'
import { cpus, tmpdir } from 'os'
import { join, resolve as resolvePath } from 'path'
import { test, type ElectronApplication, type Page } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, removeDirs } from './helpers/world'
// No stuck-GPU helper: this variant runs only free-still, and the same file runs at base main (which has no gpuStuck.ts).
type Win = { __gpuStuck?: { calls: unknown[]; probeWorkers: number } }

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
type Cond = Arm & { fix: boolean; label: string; nogl: boolean }
const cond = (a: number, nogl = false): Cond => ({ ...ARMS[a], fix: false, nogl, label: `${ARMS[a].name}-${nogl ? 'nogl' : 'gl'}` })
// The 4 runs of a test: each arm once, fast path off. Row r is the arm order shifted by r, so each arm runs in each
// position once across the 4 tests.
// A/B variant (OPENHANG landing, clause (x)): every run is free-still, 4 per test, at base main and at the chain.
// Diagnosis 5: free-still only, GL (G) or NOGL (N) by row: GNGN, NGNG, GNNG, NGGN, so each position has 2 of each per
// copy (the soak runs 2 copies: 16 launches per arm, each arm 4 times at each position).
const ORDERS = ['GNGN', 'NGNG', 'GNNG', 'NGGN'].map((row) => row.split('').map((a) => cond(3, a === 'N')))
// The trace: the lead's categories, plus blink.user_timing (the page's marks) and V8's compile and detailed GC events
// and the task queues' own events, so rule (B) can name the queue a held task waited in.
const TRACE_CATEGORIES = [
  'blink.scheduler', 'renderer.scheduler', 'toplevel', 'cc', 'gpu', 'viz', 'v8.gc', 'blink.user_timing',
  'v8', 'disabled-by-default-v8.gc', 'disabled-by-default-sequence_manager',
]
const TRACE_BUFFER_KB = 400_000

// [handed (term.write called), text, parsed (xterm's callback), returned, painted (next frame after parse), terminal id]
type OhWrite = [number, string, number, number, number, string]
type PageRec = {
  down: number[]
  echo: number[]
  keys: string
  done: boolean
  long: Array<[number, number]>
  lag: Array<[number, number]>
  split: number
  /** Per key at keydown: 1 document.visibilityState is visible, 2 document.hasFocus(). */
  vis: number[]
  /** Every 100 ms (a page timer, so it is late when timers are held): [wall, the same bits]. */
  pv: Array<[number, number]>
  /** Page events: visibilitychange, window focus/blur, document freeze/resume, pagehide/pageshow. */
  pev: Array<[number, string]>
}
type Sched = Record<string, unknown>
type DiagWin = Win & {
  __typeEcho?: PageRec
  __termpolis_terminal_lines?: () => string[]
  __termpolis_write_scheduler?: () => Sched
  __ohWrites?: { on: boolean; list: OhWrite[] }
  __OPENHANG_ECHO_FIX?: boolean
  __ohSched0?: Sched | null
  typingHopsDiag?: { take(): Array<[number, string, number, number]>; clear(): void }
}
type MainHops = {
  recv: Array<[number, string, number]>
  pw: Array<[number, string]>
  raw: Array<[number, string]>
  out: Array<[number, string, boolean]>
  lag: Array<[number, number, number]>
  work: Array<[number, string, number]>
  win: Array<[number, number, number, number]>
  ev: Array<[number, string]>
  throttling: boolean | null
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
const stat = (v: number[]): { n: number; miss: number; p50: number; p95: number; max: number } => {
  const s = v.filter(Number.isFinite).sort((a, b) => a - b)
  return { n: s.length, miss: v.length - s.length, p50: s.length ? pct(s, 0.5) : Number.NaN, p95: s.length ? pct(s, 0.95) : Number.NaN, max: s.length ? s[s.length - 1] : Number.NaN }
}
const fmt = (x: ReturnType<typeof stat>): string => `p50=${f0(x.p50)} p95=${f0(x.p95)} max=${f0(x.max)}${x.miss ? ` missing ${x.miss}` : ''}`
const num = (o: Sched | null | undefined, k: string): number => (o && typeof o[k] === 'number' ? (o[k] as number) : Number.NaN)

type Summary = { label: string; slowN: number; slowClean: number; slowEnv: number; fastEnv: number; parsed: number; poll: number; painted: number; echoPath: number; fastPath: number }

async function runArm(c: Cond, tag: string): Promise<Summary & { origin: number; end: number }> {
  ensureE2eBuild()
  const project = makeRepo(`diag5${c.name.replace('-', '')}`, PROJECT_FILES)
  const launched = await launchWorldApp({ noWebGL: c.nogl })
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
    // Diagnosis 5: the trace starts here, and the keys a second later, so tracing's own start is outside the window.
    await app.evaluate(async ({ contentTracing }, o: { cats: string[]; kb: number }) => {
      await contentTracing.startRecording({ included_categories: o.cats, recording_mode: 'record-until-full', trace_buffer_size_in_kb: o.kb })
    }, { cats: TRACE_CATEGORIES, kb: TRACE_BUFFER_KB })
    await new Promise((resolve) => setTimeout(resolve, 1000))
    await app.evaluate(() => (globalThis as unknown as { __typingHops: { clear(): void } }).__typingHops.clear())
    await page.evaluate((fix: boolean) => {
      const w = window as unknown as DiagWin
      w.__OPENHANG_ECHO_FIX = fix
      w.__ohWrites = { on: true, list: [] }
      w.__ohSched0 = w.__termpolis_write_scheduler?.() ?? null
      w.typingHopsDiag?.clear()
      const wall = (): number => performance.timeOrigin + performance.now()
      const s: PageRec = { down: [], echo: [], keys: '', done: false, long: [], lag: [], split: -1, vis: [], pv: [], pev: [] }
      const bits = (): number => (document.visibilityState === 'visible' ? 1 : 0) | (document.hasFocus() ? 2 : 0)
      const pe = (name: string) => (): void => { if (!s.done) s.pev.push([wall(), `${name} ${document.visibilityState}${document.hasFocus() ? ' focus' : ''}`]) }
      document.addEventListener('visibilitychange', pe('visibilitychange'))
      document.addEventListener('freeze', pe('freeze'))
      document.addEventListener('resume', pe('resume'))
      window.addEventListener('focus', pe('focus'))
      window.addEventListener('blur', pe('blur'))
      window.addEventListener('pagehide', pe('pagehide'))
      window.addEventListener('pageshow', pe('pageshow'))
      s.pv.push([wall(), bits()])
      const visTimer = setInterval(() => {
        s.pv.push([wall(), bits()])
        if (s.done) clearInterval(visTimer)
      }, 100)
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
        s.vis.push((document.visibilityState === 'visible' ? 1 : 0) | (document.hasFocus() ? 2 : 0))
        s.keys += e.key
        performance.mark(`diag5-kd-${s.down.length - 1}-${s.down[s.down.length - 1].toFixed(1)}`)
      }, true)
      performance.mark(`diag5-start-${wall().toFixed(1)}`)
      // Diagnosis 2's stamp, kept as the second arm of the stamp: a setTimeout poll of xterm's buffer.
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
    }, c.fix)
    const sent: Promise<void>[] = []
    for (let i = 0; i < KEYS.length; i++) {
      sent.push(page.keyboard.press(KEYS[i]))
      if (c.remount && i === REMOUNT_AFTER - 1) {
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
    // One more second for the last paints and callbacks.
    await new Promise((resolve) => setTimeout(resolve, 1000))
    const r = await page.evaluate(() => {
      const w = window as unknown as DiagWin
      const s = w.__typeEcho!
      s.done = true
      const g = w.__gpuStuck
      const writes = w.__ohWrites ? w.__ohWrites.list.slice() : []
      if (w.__ohWrites) w.__ohWrites.on = false
      w.__OPENHANG_ECHO_FIX = false
      return {
        down: s.down.slice(), echo: s.echo.slice(), vis: s.vis.slice(), pv: s.pv.slice(), pev: s.pev.slice(), long: s.long.slice(), lag: s.lag.slice(), split: s.split,
        arrive: w.typingHopsDiag ? w.typingHopsDiag.take() : [],
        writes, sched0: w.__ohSched0 ?? null, sched1: w.__termpolis_write_scheduler?.() ?? null,
        calls: g ? g.calls.slice() : [], probeWorkers: g ? g.probeWorkers : -1,
        // Which renderer each terminal pane drew with: xterm's WebGL addon adds a canvas to .xterm-screen, the DOM renderer has .xterm-rows.
        renderer: Array.from(document.querySelectorAll('.xterm')).map((x) => (x.querySelector('.xterm-screen canvas') ? 'webgl' : x.querySelector('.xterm-rows') ? 'dom' : 'other')).join(','),
      }
    })
    // Diagnosis 5: an end mark after every echo and parse, the buffer's fill, then the trace to disk.
    await page.evaluate(() => { performance.mark(`diag5-end-${(performance.timeOrigin + performance.now()).toFixed(1)}`) })
    await new Promise((resolve) => setTimeout(resolve, 200))
    const traceDir = resolvePath('test-results', 'diag5-traces')
    mkdirSync(traceDir, { recursive: true })
    const traceFile = join(traceDir, `${tag.replace(/ /g, '-')}-${c.label}.json`)
    const traced = await app.evaluate(async ({ contentTracing }, file: string) => {
      const use = await contentTracing.getTraceBufferUsage()
      const saved = await contentTracing.stopRecording(file)
      return { value: use.value, percentage: use.percentage, saved }
    }, traceFile)
    const gpu = await app.evaluate(async ({ app: a }) => {
      const info = (await a.getGPUInfo('basic').catch(() => null)) as { gpuDevice?: Array<Record<string, unknown>>; machineModelName?: string; machineModelVersion?: string } | null
      return { status: a.getGPUFeatureStatus() as unknown as Record<string, string>, devices: info?.gpuDevice ?? [], model: `${info?.machineModelName ?? '?'} ${info?.machineModelVersion ?? ''}` }
    })
    const m = await app.evaluate(() => {
      const h = (globalThis as unknown as { __typingHops: MainHops }).__typingHops
      return { recv: h.recv.slice(), pw: h.pw.slice(), raw: h.raw.slice(), out: h.out.slice(), lag: h.lag.slice(), work: h.work.slice(), win: h.win.slice(), ev: h.ev.slice(), throttling: h.throttling }
    })
    await page.keyboard.press('Enter')

    // Key i's write in main: the next write after key i-1's that carries key i's letter.
    const recv: number[] = []
    const pw: number[] = []
    const recvBits: number[] = []
    let j = 0
    let mismatch = 0
    for (let i = 0; i < KEYS.length; i++) {
      while (j < m.recv.length && m.recv[j][1] !== KEYS[i]) { j++; mismatch++ }
      recv.push(j < m.recv.length ? m.recv[j][0] : Number.NaN)
      recvBits.push(j < m.recv.length ? m.recv[j][2] : -1)
      pw.push(j < m.pw.length ? m.pw[j][0] : Number.NaN)
      j++
    }
    const raw = echoTimes(m.raw)
    const out = echoTimes(m.out.map(([t, d]) => [t, d] as [number, string]))
    const arr = echoTimes(r.arrive.map(([t, d]) => [t, d] as [number, string]))
    // The typed terminal's xterm writes: the id whose writes carry the most of the keys.
    const ids = Array.from(new Set(r.writes.map((w) => w[5])))
    const byId = (id: string): OhWrite[] => r.writes.filter((w) => w[5] === id)
    const score = (id: string): number => echoTimes(byId(id).map((w) => [w[0], w[1]] as [number, string])).filter(Number.isFinite).length
    ids.sort((a, b) => score(b) - score(a))
    const ws = ids.length ? byId(ids[0]) : []
    const by = (k: 0 | 2 | 4): number[] =>
      echoTimes(ws.filter((w) => Number.isFinite(w[k])).sort((a, b) => a[k] - b[k]).map((w) => [w[k], w[1]] as [number, string]))
    const handed = by(0)
    const parsed = by(2)
    const painted = by(4)
    const origin = r.down[0] ?? 0
    const end = Math.max(...r.echo.filter(Number.isFinite), ...parsed.filter(Number.isFinite)) + 500
    const rel = (t: number): string => f0(t - origin)
    const inWin = (t: number): boolean => t >= origin - 500 && t <= end
    const total = r.down.map((d, i) => parsed[i] - d)
    const sParsed = stat(total)
    const sPoll = stat(r.down.map((d, i) => r.echo[i] - d))
    const sPaint = stat(r.down.map((d, i) => painted[i] - d))
    const hopsOf = (i: number): number[] => [
      recv[i] - r.down[i], pw[i] - recv[i], raw[i] - pw[i], out[i] - raw[i], arr[i] - out[i], handed[i] - arr[i], parsed[i] - handed[i], painted[i] - parsed[i],
    ]
    const HOPS = ['kd>recv', 'recv>pw', 'pw>raw', 'raw>out', 'out>arr', 'arr>handed', 'handed>parsed', 'parsed>painted']
    const slow = total.map((t, i) => (t > 50 ? i : -1)).filter((i) => i >= 0)
    const all = slow.reduce((a, i) => a + total[i], 0)
    const share = HOPS.map((name, k) => {
      const sum = slow.reduce((a, i) => a + (Number.isFinite(hopsOf(i)[k]) ? hopsOf(i)[k] : 0), 0)
      return `${name} ${all > 0 ? ((100 * sum) / all).toFixed(0) : '-'}%`
    }).join(' ')
    // Probes on each arriving chunk: how late a setTimeout(0) and a MessageChannel message posted on arrival ran.
    const arrIn = r.arrive.filter(([t]) => inWin(t))
    const toD = arrIn.map(([t, , to]) => to - t)
    const mcD = arrIn.map(([t, , , mc]) => mc - t)
    const heldMcRan = arrIn.filter(([t, , to, mc]) => to - t > 50 && mc - t <= 10).length
    const heldBoth = arrIn.filter(([t, , to, mc]) => to - t > 50 && mc - t > 10).length
    const slowProbe = slow.map((i) => {
      const a = r.arrive.find(([t]) => t === arr[i])
      return `${i}:to+${a ? f0(a[2] - a[0]) : '?'}/mc+${a ? f0(a[3] - a[0]) : '?'}`
    }).join(' ')
    const echoPath = num(r.sched1, 'echoPath') - num(r.sched0, 'echoPath')
    const fastPath = num(r.sched1, 'fastPath') - num(r.sched0, 'fastPath')
    const p = `[DIAG5 ${process.platform} ${tag} ${c.label}]`
    const st = gpu.status
    const noglOk = !c.nogl ? 'n/a' : /^disabled/.test(st.gpu_compositing ?? '') && !/^enabled/.test(st.webgl ?? '') && !/^enabled/.test(st.webgl2 ?? '') ? 'ok' : 'BAD'
    console.log(`${p} TRACE arm ${c.nogl ? 'NOGL' : 'GL'} ${tag}; file ${traced.saved}; buffer usage value ${traced.value} percentage ${traced.percentage}; cpus ${cpus().length}; multiple_raster_threads ${st.multiple_raster_threads ?? '?'}; gpu_compositing ${st.gpu_compositing ?? '?'}; webgl ${st.webgl ?? '?'}; webgl2 ${st.webgl2 ?? '?'}; rasterization ${st.rasterization ?? '?'}; NOGL-CHECK ${noglOk}`)
    console.log(`${p} RENDERER panes ${r.renderer || 'none'}; GPU model ${gpu.model}; devices ${JSON.stringify(gpu.devices)}; status ${JSON.stringify(gpu.status)}`)
    console.log(`${p} fix ${c.fix ? 'ON' : 'OFF'}; created ${created} ms, ready ${ready} ms; split at ${r.split < 0 ? 'none' : rel(r.split)}; n=${r.down.length}; PARSED(callback) ${fmt(sParsed)}; poll ${fmt(sPoll)}; painted ${fmt(sPaint)}; scheduler echoPath +${f0(echoPath)} fastPath +${f0(fastPath)}; xterm writes ${ws.length} (ids ${ids.length}, all ${r.writes.length}); main writes ${m.recv.length} skipped ${mismatch}; arrived ${r.arrive.length}`)
    console.log(`${p} keys i@sent:total=${HOPS.join('/')} ${r.down.map((d, i) => `${i}@${rel(d)}:${f0(total[i])}=${hopsOf(i).map(f0).join('/')}`).join(' ')}`)
    console.log(`${p} slow keys (parsed >50 ms) ${slow.length}; their latency by hop: ${share}`)
    console.log(`${p} arrival probes (${arrIn.length} chunks): setTimeout(0) ${fmt(stat(toD))}; MessageChannel ${fmt(stat(mcD))}; timeout held >50 ms with MC run <=10 ms: ${heldMcRan}, both held: ${heldBoth}; slow keys' chunk ${slowProbe || 'none'}`)
    console.log(`${p} main loop (100 ms windows, max over ${SHOW_MS} ms or reader late over ${SHOW_MS} ms) t:max/late ${m.lag.filter(([t, mx, late]) => inWin(t) && (mx > SHOW_MS || late > SHOW_MS)).map(([t, mx, late]) => `${rel(t)}:${f0(mx)}/${f0(late)}`).join(' ') || 'none'}; window max ${f0(Math.max(0, ...m.lag.filter(([t]) => inWin(t)).map(([, mx]) => mx)))}`)
    const big = m.lag.filter(([t, mx]) => inWin(t) && mx > 50)
    for (const [t, mx, late] of big) {
      const lo = t - 100 - mx
      const hit = m.work.filter(([s, , ms]) => s + ms >= lo && s <= t)
      console.log(`${p} B window ${rel(t)}:${f0(mx)}/${f0(late)} [${rel(lo)}..${rel(t)}] main did: ${hit.map(([s, w, ms]) => `${rel(s)}+${ms.toFixed(1)} ${w}`).join(', ') || 'nothing timed (no IPC handler >=2 ms, no app event)'}`)
    }
    const wk = m.work.filter(([s, , ms]) => inWin(s) && (ms >= 10 || ms === 0))
    console.log(`${p} main work >=10 ms and app events in window: ${wk.slice(0, 60).map(([s, w, ms]) => `${rel(s)}+${ms.toFixed(1)} ${w}`).join(', ') || 'none'}${wk.length > 60 ? ` (+${wk.length - 60} more)` : ''}`)
    console.log(`${p} page interval drift over ${SHOW_MS} ms t+ms ${r.lag.filter(([t, d]) => inWin(t) && d > SHOW_MS).map(([t, d]) => `${rel(t)}+${f0(d)}`).join(' ') || 'none'}`)
    console.log(`${p} long tasks t+ms ${r.long.filter(([t]) => inWin(t)).map(([t, d]) => `${rel(t)}+${f0(d)}`).join(' ') || 'none'}`)
    console.log(`${p} window ${rel(origin - 500)}..${rel(end)} (origin wall ${origin.toFixed(1)}); main-thread contexts ${JSON.stringify(r.calls)} probeWorkers ${r.probeWorkers}`)
    // Diagnosis 4: the state each key met. Main bits: 1 visible, 2 focused, 4 minimised, 8 webContents focused,
    // 16 backgroundThrottling on, 32 app hidden, 64 powerSaveBlocker started, 128 no window.
    const badMain = (b: number): string[] => {
      if (b < 0) return ['main?']
      if (b & 128) return ['no-window']
      const o: string[] = []
      if (!(b & 1)) o.push('not-visible')
      if (!(b & 2)) o.push('not-focused')
      if (b & 4) o.push('minimized')
      if (!(b & 8)) o.push('wc-not-focused')
      if (b & 16) o.push('throttling-on')
      if (b & 32) o.push('app-hidden')
      return o
    }
    const badPage = (b: number): string[] =>
      (!Number.isFinite(b) || b < 0 ? ['page?'] : [...(b & 1 ? [] : ['page-hidden']), ...(b & 2 ? [] : ['page-no-focus'])])
    const BADEV = /hide|blur|minimize|unresponsive|power |powerSaveBlocker|visibilitychange|freeze|pagehide/
    // A key's state: the main bits at its receipt and in every 100 ms sample from 100 ms before its keydown to 100 ms
    // after its parse, the page bits at its keydown, and any hide/blur/power/freeze event over its interval.
    // webContents focus is reported in STATE but not a class flag (the window's own focus is).
    const stateOf = (i: number): string[] => {
      const lo = r.down[i] - 100
      const hi = Number.isFinite(parsed[i]) ? parsed[i] : r.down[i] + 50
      const flags = new Set<string>([...badMain(recvBits[i]), ...badPage(r.vis[i] ?? Number.NaN)])
      for (const [t, b] of m.win) if (t >= lo && t <= hi + 100) for (const f of badMain(b)) flags.add(f)
      for (const [t, n] of m.ev) if (t >= lo && t <= hi && BADEV.test(n)) flags.add(`ev:${n}`)
      for (const [t, n] of r.pev) if (t >= lo && t <= hi && BADEV.test(n)) flags.add(`pev:${n}`)
      flags.delete('wc-not-focused')
      return Array.from(flags)
    }
    const states = r.down.map((_, i) => stateOf(i))
    const slowClean = slow.filter((i) => states[i].length === 0)
    const slowEnv = slow.filter((i) => states[i].length > 0)
    const fastEnv = r.down.map((_, i) => i).filter((i) => !(total[i] > 50) && states[i].length > 0)
    const bitsSeen = new Map<number, number>()
    for (const [t, b] of m.win) if (inWin(t)) bitsSeen.set(b, (bitsSeen.get(b) ?? 0) + 1)
    const idle = m.win.filter(([t]) => inWin(t)).map(([, , id]) => id)
    const pvSeen = new Map<number, number>()
    for (const [t, b] of r.pv) if (inWin(t)) pvSeen.set(b, (pvSeen.get(b) ?? 0) + 1)
    const pvGaps: string[] = []
    for (let k = 1; k < r.pv.length; k++) {
      const [t] = r.pv[k]
      const d = t - r.pv[k - 1][0]
      if (inWin(t) && d > 150) pvGaps.push(`${rel(t)}+${f0(d)}`)
    }
    console.log(`${p} STATE backgroundThrottling ${m.throttling === null ? 'unread' : m.throttling}; main bits in window (count) ${Array.from(bitsSeen).map(([b, n]) => `${b}[${badMain(b).join(',') || 'clean'}]x${n}`).join(' ') || 'no samples'}; page bits (1 visible 2 focus) ${Array.from(pvSeen).map(([b, n]) => `${b}x${n}`).join(' ') || 'none'}; page 100 ms gaps over 150 ms ${pvGaps.slice(0, 30).join(' ') || 'none'}; system idle s ${idle.length ? `${Math.min(...idle)}..${Math.max(...idle)}` : '?'}; keys page bits ${r.vis.join('')}; keys main bits ${recvBits.join(',')}`)
    console.log(`${p} STATE events in window main ${m.ev.filter(([t]) => inWin(t)).map(([t, n]) => `${rel(t)} ${n}`).join(', ') || 'none'}; page ${r.pev.filter(([t]) => inWin(t)).map(([t, n]) => `${rel(t)} ${n}`).join(', ') || 'none'}; main events before window ${m.ev.filter(([t]) => t < origin - 500).slice(-12).map(([t, n]) => `${rel(t)} ${n}`).join(', ') || 'none'}`)
    console.log(`${p} CLASS slow ${slow.length}: CLEAN ${slowClean.length} [${slowClean.map((i) => `${i}:${f0(total[i])}`).join(' ')}] ENV ${slowEnv.length} [${slowEnv.map((i) => `${i}:${f0(total[i])}=${states[i].join('+')}`).join(' ')}]; fast keys in an off state ${fastEnv.length} [${fastEnv.map((i) => `${i}:${states[i].join('+')}`).join(' ')}]`)
    return { label: c.label, slowN: slow.length, slowClean: slowClean.length, slowEnv: slowEnv.length, fastEnv: fastEnv.length, parsed: sParsed.p95, poll: sPoll.p95, painted: sPaint.p95, echoPath, fastPath, origin, end }
  } finally {
    await quitApp(app)
    removeDirs([launched.userDataDir, project])
  }
}

ORDERS.forEach((order, row) => {
  test(`typing diag 5, order ${row + 1}: ${order.map((c) => c.label).join(', ')}`, async () => {
    test.setTimeout(1_500_000)
    const dir = mkdtempSync(join(tmpdir(), 'diag5probe-'))
    const file = join(dir, 'drift.txt')
    const probe: ChildProcess = spawn(process.execPath, ['-e', PROBE, file], { stdio: 'ignore' })
    const runs: Array<Summary & { origin: number; end: number }> = []
    try {
      for (let pos = 0; pos < order.length; pos++) runs.push(await runArm(order[pos], `o${row + 1} pos${pos + 1}`))
    } finally {
      probe.kill()
    }
    const drift = existsSync(file)
      ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => l.split(' ').map(Number) as [number, number])
      : []
    for (const w of runs) {
      const hit = drift.filter(([t]) => t >= w.origin - 500 && t <= w.end)
      console.log(`[DIAG5 ${process.platform} o${row + 1} ${w.label}] runner probe drift over 15 ms t+ms ${hit.map(([t, d]) => `${(t - w.origin).toFixed(0)}+${d.toFixed(0)}`).join(' ') || 'none'}`)
    }
    console.log(`[DIAG5 ${process.platform} o${row + 1}] runner probe: ${drift.length} drifts over 15 ms in the whole test, max ${drift.length ? Math.max(...drift.map(([, d]) => d)).toFixed(0) : 0} ms`)
    console.log(`[DIAG5 ${process.platform} o${row + 1}] SUMMARY p95 parsed/poll/painted (echoPath, fastPath) slow CLEAN/ENV, fast-in-off-state: ${runs.map((s) => `${s.label} ${f0(s.parsed)}/${f0(s.poll)}/${f0(s.painted)} (${f0(s.echoPath)}, ${f0(s.fastPath)}) slow ${s.slowN} C${s.slowClean}/E${s.slowEnv} fastOff ${s.fastEnv}`).join('; ')}`)
    rmSync(dir, { recursive: true, force: true })
  })
})
