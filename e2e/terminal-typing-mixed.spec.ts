/**
 * MACTYPE non-regression, the mixed scenario (diagnostic, never lands): an agent-like stream of small output chunks with
 * keys typed throughout, main against the echo nudge, per OS.
 *
 * The program in the terminal acts like an agent's TUI: in raw mode it streams short coloured lines at a steady pace
 * (STREAM_KIB_S KiB a second, one write per line, each line redrawing the input box below it as "> " plus the keys
 * typed so far) and echoes each typed key at once. Real keys (page.keyboard, trusted events) are typed in bursts while
 * it streams, so the nudge has echoes to act on in the fix arm. At the end it writes a sentinel on the input line.
 *
 * Printed as "[mactype mixed] {...}": drainMs (the stream's first write to the pane holding the sentinel; the stream
 * is paced, so this says whether the pane kept its pace), tailMs (the stream's last write to the sentinel in the pane),
 * the renderer's long tasks (PerformanceObserver, over 50 ms: count and total ms) from the stream's start to the
 * sentinel, each key's echo (its keydown's timeStamp to the first poll that finds it on the cursor line), and the
 * nudge's counters (null where the build has none, as at main). It asserts only that the run was a run.
 */
import { test, expect } from '@playwright/test'
import path from 'path'
import fs from 'fs'
import { quitApp } from './helpers/launch'
import { launchTq, addTerminal, runNode, writeTo, readJson, stats, type TqApp } from './helpers/termquery'

/** The stream's pace and length. */
const STREAM_KIB_S = 16
const STREAM_S = 15
/** Keys typed: BURSTS bursts of BURST_KEYS plain letters, KEY_GAP_MS apart, a burst every BURST_EVERY_MS from 1 s in. */
const BURSTS = 6
const BURST_KEYS = 10
const KEY_GAP_MS = 30
const BURST_EVERY_MS = 2000
const LETTERS = 'abcdefghijklmnopqrstuvw'

const AGENT = String.raw`
const fs = require('fs')
const [out, kibS, secs] = [process.argv[2], Number(process.argv[3]), Number(process.argv[4])]
const E = '\x1b'
const total = kibS * 1024 * secs
const words = ['token', 'stream', 'agent', 'reads', 'the', 'file', 'and', 'writes', 'a', 'patch', 'for', 'review']
let typed = ''
let sent = 0
let writes = 0
let keys = 0
let n = 0
let wroteAt = 0
let buf = ''
process.stdin.setRawMode(true)
process.stdin.resume()
process.stdin.on('data', (d) => {
  for (const c of d.toString('latin1')) {
    if (c === '~') {
      fs.writeFileSync(out, JSON.stringify({ t0, wroteAt, bytes: sent, writes, keys, typed }))
      process.exit(0)
    }
    if (/[a-z]/.test(c)) { typed += c; keys++; process.stdout.write(c) }
  }
})
function line() {
  n++
  let s = ''
  while (s.length < 70) s += words[(n * 7 + s.length) % words.length] + ' '
  return '\r' + E + '[2K' + E + '[38;5;' + (n % 200 + 20) + 'm' + n + ' ' + s + E + '[0m\r\n> ' + typed
}
const t0 = Date.now()
function tick() {
  const due = Math.min(total, (kibS * 1024 * (Date.now() - t0)) / 1000)
  while (sent < due) {
    const l = line()
    sent += Buffer.byteLength(l)
    writes++
    if (!process.stdout.write(l)) { process.stdout.once('drain', tick); return }
  }
  if (sent >= total) {
    wroteAt = Date.now()
    process.stdout.write('\r' + E + '[2K> ' + typed + ' MIX-' + 'SENTINEL')
    return
  }
  setTimeout(tick, 2)
}
tick()
`

interface AgentResult { t0: number; wroteAt: number; bytes: number; writes: number; keys: number; typed: string }
type MixWin = Window & {
  __mix?: { down: number[]; echo: number[]; keys: string; done: boolean; longN: number; longMs: number; paneAt: number }
  __termpolis_cursor_line?: (id: string) => string
  __termpolis_echo_nudge_outcomes?: () => { calls: number; missing: number; failed: number }
}

test.describe.serial('terminal typing in a mixed stream', () => {
  test.setTimeout(300_000)
  let tq: TqApp

  test.beforeAll(async () => { tq = await launchTq('termpolis-tqmix-', { 'agent.cjs': AGENT }, { TERMPOLIS_TEST_ECHO_NUDGE_PROBE: '1' }) })
  test.afterAll(async () => {
    await quitApp(tq.app)
    try { fs.rmSync(tq.dir, { recursive: true, force: true }) } catch { /* ignore */ }
  })

  test('keys typed into an agent-like stream, main against the nudge', async () => {
    const { page, dir } = tq
    const id = await addTerminal(page, 'Agent')
    await page.waitForTimeout(4000) // the shell's prompt
    const cols = await page.evaluate(() => (window as unknown as { __termpolis_terminal_size?: () => { cols: number } | null }).__termpolis_terminal_size?.()?.cols ?? 0)
    expect(cols, 'the input line must not wrap').toBeGreaterThanOrEqual(BURSTS * BURST_KEYS + 30)
    await page.locator('.xterm-helper-textarea').first().focus()

    // The page's side, as terminal-gpu-stuck.spec.ts: a capture-phase keydown stamps each plain letter with its event's
    // timeStamp; a poll of the cursor line stamps each key once the keys typed up to it end the line. Long tasks are
    // counted from here to the sentinel.
    await page.evaluate((id) => {
      const w = window as unknown as MixWin
      const s = { down: [] as number[], echo: [] as number[], keys: '', done: false, longN: 0, longMs: 0, paneAt: 0 }
      w.__mix = s
      new PerformanceObserver((list) => {
        if (s.paneAt) return
        for (const e of list.getEntries()) { s.longN++; s.longMs += e.duration }
      }).observe({ type: 'longtask', buffered: false })
      window.addEventListener('keydown', (e) => {
        if (!/^[a-z]$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return
        if (!(e.target instanceof Element) || !e.target.closest('.xterm')) return
        s.down.push(e.timeStamp)
        s.echo.push(Number.NaN)
        s.keys += e.key
      }, true)
      const poll = (): void => {
        if (s.done) return
        const line = (w.__termpolis_cursor_line?.(id) ?? '').trimEnd()
        if (!s.paneAt && line.includes('MIX-SENTINEL')) s.paneAt = Date.now()
        let seen = 0
        const body = line.replace(/ MIX-SENTINEL$/, '')
        for (let k = s.keys.length; k > 0; k--) if (body.endsWith(s.keys.slice(0, k))) { seen = k; break }
        const now = performance.now()
        for (let i = 0; i < seen; i++) if (Number.isNaN(s.echo[i])) s.echo[i] = now
        setTimeout(poll, 1)
      }
      poll()
    }, id)

    await runNode(page, id, dir, 'agent.cjs', path.join(dir, 'mix.json'), STREAM_KIB_S, STREAM_S)
    // The stream has begun once the input box is on the cursor line.
    await expect.poll(() => page.evaluate((id) => ((window as unknown as MixWin).__termpolis_cursor_line?.(id) ?? '').startsWith('> '), id), { timeout: 30_000 }).toBe(true)
    await page.waitForTimeout(1000)
    const sent: Promise<void>[] = []
    for (let b = 0; b < BURSTS; b++) {
      const t = Date.now()
      for (let k = 0; k < BURST_KEYS; k++) {
        sent.push(page.keyboard.press(LETTERS[(b * BURST_KEYS + k) % LETTERS.length]))
        await new Promise((resolve) => setTimeout(resolve, KEY_GAP_MS))
      }
      if (b < BURSTS - 1) await new Promise((resolve) => setTimeout(resolve, Math.max(0, BURST_EVERY_MS - (Date.now() - t))))
    }
    await Promise.all(sent)
    await expect.poll(() => page.evaluate(() => (window as unknown as MixWin).__mix!.paneAt), { timeout: 120_000, message: 'the sentinel reached the pane' }).toBeGreaterThan(0)
    await expect.poll(() => page.evaluate(() => (window as unknown as MixWin).__mix!.echo.filter((t) => Number.isNaN(t)).length), { timeout: 30_000, message: 'every key shows on the input line' }).toBe(0)
    const m = await page.evaluate(() => {
      const w = window as unknown as MixWin
      const s = w.__mix!
      s.done = true
      return { down: s.down.slice(), echo: s.echo.slice(), keys: s.keys, longN: s.longN, longMs: s.longMs, paneAt: s.paneAt, nudge: w.__termpolis_echo_nudge_outcomes?.() ?? null }
    })
    await writeTo(page, id, '~')
    await expect.poll(() => fs.existsSync(path.join(dir, 'mix.json')), { timeout: 30_000 }).toBe(true)
    const r = readJson<AgentResult>(path.join(dir, 'mix.json'))

    const echo = stats(m.down.map((d, i) => m.echo[i] - d))
    const row = {
      os: process.platform,
      bytes: r.bytes,
      writes: r.writes,
      drainMs: m.paneAt - r.t0,
      tailMs: m.paneAt - r.wroteAt,
      longN: m.longN,
      longMs: Math.round(m.longMs),
      keysSent: BURSTS * BURST_KEYS,
      keysPage: m.keys.length,
      keysAgent: r.keys,
      echo: { n: echo.n, p50: +echo.p50.toFixed(1), p95: +echo.p95.toFixed(1), max: +echo.max.toFixed(1) },
      nudge: m.nudge,
    }
    console.log(`[mactype mixed] ${JSON.stringify(row)}`)
    expect(r.bytes).toBeGreaterThanOrEqual(STREAM_KIB_S * 1024 * STREAM_S)
    expect(m.keys.length).toBe(BURSTS * BURST_KEYS)
    expect(r.keys).toBe(BURSTS * BURST_KEYS)
    expect(r.typed).toBe(m.keys)
  })
})
