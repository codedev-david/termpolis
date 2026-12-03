/**
 * MACTYPE effect gate, diag6 (wip/mactype-gate only, never lands). One build, two arms per launch:
 *   B = the echo nudge's kill switch on (localStorage termpolis.echoNudge = '0', set before the page loads; the nudge
 *       reads it at each write), F = the fix as it lands (switch absent).
 * Rows BFBF, FBFB, BFFB, FBBF: one test per row, 4 fresh launches each (fresh app, fresh userData), so with 4 copies
 * each arm runs 32 times and 8 times at each position. Free-still, GL (launchWorldApp's software-GL flags, the default
 * every diagnosis used), the default terminal renderer, UNTRACED (no contentTracing, no performance marks).
 * Schedule per launch, identical in both arms: pane ready, focus, type "echo ", 1 s, then 40 keys KEY_GAP_MS apart.
 * Stamps (diag5's hops): main receipt, pty write, pty raw output, main send, page arrival, handed (term.write called),
 * parsed (xterm's write callback), painted (next frame), and diag2's setTimeout poll of the buffer.
 * Each launch prints one machine-readable line, `[DIAG6] ROW {json}`, read by the gate's analysis:
 *   overlap key i (i >= 1): down[i-1] + total[i-1] > down[i], total = parsed - keydown (diag5 rule);
 *   PRIMARY handed>parsed on overlap keys; nudge outcomes over the 40 keys; per-launch p95 of keydown->parsed.
 * Rules: progress.md, 2026-12-02 "MACTYPE FIX PRE-REGISTRATION" (5) and the lead's amendments.
 */
import { test, type ElectronApplication, type Page } from '@playwright/test'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, removeDirs } from './helpers/world'

test.describe.configure({ mode: 'parallel' })

const KEYS = 'abcdefghijklmnopqrst'.repeat(2)
const KEY_GAP_MS = 30
const SWITCH = 'termpolis.echoNudge'

type ArmName = 'B' | 'F'
const ROWS: ArmName[][] = ['BFBF', 'FBFB', 'BFFB', 'FBBF'].map((r) => r.split('') as ArmName[])

// [handed (term.write called), text, parsed (xterm's callback), returned, painted (next frame after parse), terminal id]
type OhWrite = [number, string, number, number, number, string]
type Outcomes = { calls: number; missing: number; failed: number }
type PageRec = { down: number[]; echo: number[]; keys: string; done: boolean; long: Array<[number, number]> }
type DiagWin = {
  __typeEcho?: PageRec
  __termpolis_terminal_lines?: () => string[]
  __ohWrites?: { on: boolean; list: OhWrite[] }
  __termpolis_echo_nudge_outcomes?: () => Outcomes
  typingHopsDiag?: { take(): Array<[number, string, number, number]>; clear(): void }
}
type MainHops = { recv: Array<[number, string, number]>; pw: Array<[number, string]>; raw: Array<[number, string]>; out: Array<[number, string, boolean]>; clear(): void }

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

const r1 = (n: number): number | null => (Number.isFinite(n) ? Math.round(n * 10) / 10 : null)
const pct = (s: number[], q: number): number => s[Math.min(s.length - 1, Math.max(0, Math.ceil(s.length * q) - 1))]
const p95 = (v: number[]): number => {
  const s = v.filter(Number.isFinite).sort((a, b) => a - b)
  return s.length ? pct(s, 0.95) : Number.NaN
}
const zero: Outcomes = { calls: 0, missing: 0, failed: 0 }

async function runLaunch(arm: ArmName, tag: string): Promise<void> {
  ensureE2eBuild()
  const project = makeRepo(`diag6${arm}`, PROJECT_FILES)
  // The arm is fixed before the page's first script runs: B sets the kill switch, F makes sure it is absent.
  const init = arm === 'B'
    ? `try { localStorage.setItem(${JSON.stringify(SWITCH)}, '0') } catch {}`
    : `try { localStorage.removeItem(${JSON.stringify(SWITCH)}) } catch {}`
  const launched = await launchWorldApp({ env: { TERMPOLIS_TEST_ECHO_NUDGE_PROBE: '1' }, init: [init] })
  const app: ElectronApplication = launched.app
  const page: Page = launched.page
  try {
    await createTerminal(page, 'Diag typing', project)
    await test.expect.poll(() => page.evaluate(() => {
      const lines = (window as unknown as DiagWin).__termpolis_terminal_lines?.() ?? []
      return (lines[lines.length - 1] ?? '').trim().length
    }), { timeout: 60_000 }).toBeGreaterThan(0)
    await page.locator('.xterm-helper-textarea').first().focus()
    await page.keyboard.type('echo ')
    await new Promise((resolve) => setTimeout(resolve, 1000))
    await app.evaluate(() => (globalThis as unknown as { __typingHops: MainHops }).__typingHops.clear())
    const before = await page.evaluate(() => {
      const w = window as unknown as DiagWin
      w.__ohWrites = { on: true, list: [] }
      w.typingHopsDiag?.clear()
      const wall = (): number => performance.timeOrigin + performance.now()
      const s: PageRec = { down: [], echo: [], keys: '', done: false, long: [] }
      w.__typeEcho = s
      try {
        new PerformanceObserver((l) => { for (const e of l.getEntries()) s.long.push([performance.timeOrigin + e.startTime, e.duration]) }).observe({ type: 'longtask', buffered: false })
      } catch { /* no long tasks */ }
      window.addEventListener('keydown', (e) => {
        if (!/^[a-z]$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return
        if (!(e.target instanceof Element) || !e.target.closest('.xterm')) return
        s.down.push(performance.timeOrigin + e.timeStamp)
        s.echo.push(Number.NaN)
        s.keys += e.key
      }, true)
      // Diagnosis 2's second stamp: a setTimeout poll of xterm's buffer.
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
      let sw: string | null = null
      try { sw = localStorage.getItem('termpolis.echoNudge') } catch { sw = 'unreadable' }
      return { outcomes: w.__termpolis_echo_nudge_outcomes?.() ?? null, sw }
    })
    const sent: Promise<void>[] = []
    for (let i = 0; i < KEYS.length; i++) {
      sent.push(page.keyboard.press(KEYS[i]))
      await new Promise((resolve) => setTimeout(resolve, KEY_GAP_MS))
    }
    await Promise.all(sent)
    // A launch whose echoes do not all arrive is reported, not failed: validity is the gate's rule, not the test's.
    let allEchoed = true
    try {
      await test.expect.poll(() => page.evaluate(() => (window as unknown as DiagWin).__typeEcho!.echo.filter((t) => Number.isNaN(t)).length), { timeout: 60_000 }).toBe(0)
    } catch { allEchoed = false }
    await new Promise((resolve) => setTimeout(resolve, 1000))
    const r = await page.evaluate(() => {
      const w = window as unknown as DiagWin
      const s = w.__typeEcho!
      s.done = true
      const writes = w.__ohWrites ? w.__ohWrites.list.slice() : []
      if (w.__ohWrites) w.__ohWrites.on = false
      let sw: string | null = null
      try { sw = localStorage.getItem('termpolis.echoNudge') } catch { sw = 'unreadable' }
      return {
        down: s.down.slice(), echo: s.echo.slice(), long: s.long.slice(), writes, sw,
        outcomes: w.__termpolis_echo_nudge_outcomes?.() ?? null,
        arrive: w.typingHopsDiag ? w.typingHopsDiag.take() : [],
        renderer: Array.from(document.querySelectorAll('.xterm')).map((x) => (x.querySelector('.xterm-screen canvas') ? 'webgl' : x.querySelector('.xterm-rows') ? 'dom' : 'other')).join(','),
      }
    })
    const m = await app.evaluate(() => {
      const h = (globalThis as unknown as { __typingHops: MainHops }).__typingHops
      return { recv: h.recv.slice(), pw: h.pw.slice(), raw: h.raw.slice(), out: h.out.slice() }
    })
    await page.keyboard.press('Enter')

    // Key i's write in main: the next write after key i-1's that carries key i's letter.
    const recv: number[] = []
    const pw: number[] = []
    let j = 0
    for (let i = 0; i < KEYS.length; i++) {
      while (j < m.recv.length && m.recv[j][1] !== KEYS[i]) j++
      recv.push(j < m.recv.length ? m.recv[j][0] : Number.NaN)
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
    const n = r.down.length
    const total = r.down.map((d, i) => parsed[i] - d)
    const hp = r.down.map((_, i) => parsed[i] - handed[i])
    const overlap: number[] = []
    for (let i = 1; i < n; i++) if (r.down[i - 1] + total[i - 1] > r.down[i]) overlap.push(i)
    const nonOverlap = r.down.map((_, i) => i).filter((i) => !overlap.includes(i))
    const stampsOk = n === KEYS.length && allEchoed &&
      r.down.every((_, i) => Number.isFinite(handed[i]) && Number.isFinite(parsed[i]) && Number.isFinite(r.echo[i]))
    const o0 = before.outcomes ?? zero
    const o1 = r.outcomes ?? zero
    const origin = r.down[0] ?? 0
    const end = Math.max(origin, ...parsed.filter(Number.isFinite)) + 500
    const longIn = r.long.filter(([t]) => t >= origin && t <= end)
    const kdRecv = r.down.map((d, i) => recv[i] - d)
    const pwRaw = r.down.map((_, i) => raw[i] - pw[i])
    const row = {
      os: process.platform, tag, arm, n, allEchoed, stampsOk,
      probe: r.outcomes !== null && before.outcomes !== null,
      sw: [before.sw, r.sw],
      nudge: { calls: o1.calls - o0.calls, missing: o1.missing - o0.missing, failed: o1.failed - o0.failed },
      renderer: r.renderer,
      p95Parsed: r1(p95(total)), p95Poll: r1(p95(r.down.map((d, i) => r.echo[i] - d))), p95Painted: r1(p95(r.down.map((d, i) => painted[i] - d))),
      overlap, overlapHp: overlap.map((i) => r1(hp[i])),
      nonOverlapHpMax: r1(Math.max(...nonOverlap.map((i) => hp[i]).filter(Number.isFinite), Number.NEGATIVE_INFINITY)),
      hopB: { pwRawOver20: pwRaw.filter((x) => x > 20).length, pwRawMax: r1(Math.max(...pwRaw.filter(Number.isFinite))), kdRecvOver20: kdRecv.filter((x) => x > 20).length, kdRecvMax: r1(Math.max(...kdRecv.filter(Number.isFinite))) },
      longTasks: { count: longIn.length, totalMs: r1(longIn.reduce((a, [, d]) => a + d, 0)) },
      total: total.map(r1), hp: hp.map(r1),
      hops: r.down.map((d, i) => [recv[i] - d, pw[i] - recv[i], raw[i] - pw[i], out[i] - raw[i], arr[i] - out[i], handed[i] - arr[i], hp[i], painted[i] - parsed[i]].map(r1)),
      writes: ws.length,
    }
    console.log(`[DIAG6] ROW ${JSON.stringify(row)}`)
  } finally {
    await quitApp(app)
    removeDirs([launched.userDataDir, project])
  }
}

ROWS.forEach((row, k) => {
  test(`typing diag 6 (MACTYPE effect gate), row ${k + 1}: ${row.join('')}`, async () => {
    test.setTimeout(1_200_000)
    for (let pos = 0; pos < row.length; pos++) await runLaunch(row[pos], `r${k + 1} pos${pos + 1}`)
  })
})
