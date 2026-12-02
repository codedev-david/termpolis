/**
 * TERMQUERY E2E -- a pwsh-like program keeps getting its answers while Settings is open, and closing Settings answers
 * nothing again.
 *
 * .NET's pwsh on Linux and macOS asks the terminal where its cursor is (ESC[6n) before it handles each key, and waits up
 * to about a second for the answer. Up to 1.63 the only thing that answered was xterm.js in a MOUNTED pane, and with
 * Settings open no pane is mounted: every key stalled for that second. Closing Settings remounted the pane, which
 * replayed the history, and xterm answered every ESC[6n in it again: stale positions, typed into the shell.
 *
 * The program here does what pwsh does, in node so it runs on any runner: raw mode, and for each key an ESC[6n and a
 * wait of up to 1 s for the reply. It records per key how long the answer took, and counts every reply that came when
 * it was not waiting for one (a double answer, or one generated from replayed history). Its results go to a file, not
 * the terminal, so nothing the terminal re-renders can fake them.
 *
 * Linux and macOS (the platforms pwsh does this on); Windows' exactly-once is proven per query type on a real ConPTY by
 * tests/electron/terminalAnswersReal.test.ts.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { _electron as electron } from 'playwright'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { quitApp, ensureE2eBuild } from './helpers/launch'

const PROGRAM = `
const fs = require('fs')
const out = process.argv[2]
const keys = []
let stray = 0
let waiting = null
let buf = ''
const save = () => { fs.writeFileSync(out + '.tmp', JSON.stringify({ keys, stray })); fs.renameSync(out + '.tmp', out) }
process.stdin.setRawMode(true)
process.stdin.resume()
const queue = []
let busy = false
async function handle(key) {
  if (key === 'q') { save(); process.stdout.write('\\r\\nBYE\\r\\n'); setTimeout(() => process.exit(0), 100); return }
  const t0 = Date.now()
  const answered = await new Promise((resolve) => {
    waiting = resolve
    process.stdout.write('\\x1b[6n')
    setTimeout(() => { if (waiting === resolve) { waiting = null; resolve(false) } }, 1000)
  })
  keys.push({ key, ms: Date.now() - t0, answered })
  process.stdout.write(key)
  save()
}
async function pump() {
  if (busy) return
  busy = true
  while (queue.length) await handle(queue.shift())
  busy = false
}
process.stdin.on('data', (d) => {
  buf += d.toString('latin1')
  for (;;) {
    const m = buf.match(/\\x1b\\[\\d+;\\d+R/)
    const esc = buf.indexOf('\\x1b')
    if (m && m.index === esc) {
      for (const k of buf.slice(0, m.index)) queue.push(k)
      buf = buf.slice(m.index + m[0].length)
      if (waiting) { const w = waiting; waiting = null; w(true) } else stray++
      continue
    }
    if (esc < 0) { for (const k of buf) queue.push(k); buf = '' }
    else { for (const k of buf.slice(0, esc)) queue.push(k); buf = buf.slice(esc) }
    break
  }
  save()
  void pump()
})
save()
process.stdout.write('QUERY' + 'LOOP-READY\\r\\n')
`

interface Result { keys: Array<{ key: string; ms: number; answered: boolean }>; stray: number }

/** Thirty keys, none of them 'q' (which ends the program). Each phase types the same ones. */
const KEYS = 'abcdefghijklmnoprstuvwxyz01234'

const quantile = (xs: number[], q: number): number => {
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(s.length * q) - 1))]
}
const summary = (xs: number[]): { n: number; p50: number; p95: number; max: number } =>
  ({ n: xs.length, p50: quantile(xs, 0.5), p95: quantile(xs, 0.95), max: quantile(xs, 1) })

/**
 * The run's own noise for "Settings open is slower than mounted": how far the p95 of `open` can exceed the p95 of
 * `mounted` by chance alone. Pool both, split the pool at random into groups of the same sizes, and take the difference
 * of the two p95s; the noise is the 99.9th percentile of 10000 such splits (a permutation test, one-sided, p < 0.001).
 * Seeded, so a run is repeatable from its logged numbers. Same distribution: never red in 300 simulated runs; every key
 * 20 ms slower than mounted: red in all of them.
 */
function p95Noise(mounted: number[], open: number[]): number {
  let seed = 0x2545f491
  const rnd = (): number => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32 }
  const diffs: number[] = []
  for (let i = 0; i < 10_000; i++) {
    const pool = [...mounted, ...open]
    for (let j = pool.length - 1; j > 0; j--) { const k = Math.floor(rnd() * (j + 1)); [pool[j], pool[k]] = [pool[k], pool[j]] }
    diffs.push(quantile(pool.slice(0, open.length), 0.95) - quantile(pool.slice(open.length), 0.95))
  }
  return quantile(diffs, 0.999)
}

async function launch(): Promise<{ app: ElectronApplication; page: Page; dir: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-termquery-'))
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ terminals: [], workspaces: [], defaultShell: 'bash', viewMode: 'tabs' }))
  const app = await electron.launch({
    args: [path.resolve('out/main/index.js'), `--user-data-dir=${dir}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, NODE_ENV: 'test', TERMPOLIS_TEST_AGENTS: '1' },
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(1500)
  await page.evaluate(() => {
    try {
      localStorage.setItem('termpolis.onboarding.seen.v1', '1')
      localStorage.setItem('termpolis.telemetry.optIn', '0')
    } catch { /* ignore */ }
  })
  const onboard = page.locator('[aria-labelledby="onboarding-title"]')
  if (await onboard.isVisible({ timeout: 5000 }).catch(() => false)) {
    await page.locator('button:has-text("Skip tour")').first().click({ force: true }).catch(() => {})
    await onboard.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {})
  }
  return { app, page, dir }
}

test.describe.serial('terminal queries with Settings open', () => {
  test.skip(process.platform === 'win32', 'pwsh asks before every key on Linux and macOS; Windows is covered on a real ConPTY by the unit suite')
  test.setTimeout(240_000)
  let app: ElectronApplication
  let page: Page
  let dir: string
  let termId = ''
  let resultFile = ''

  const write = (data: string) => page.evaluate(({ id, d }) => (window as any).termpolis.writeToTerminal(id, d), { id: termId, d: data })
  const result = (): Result => JSON.parse(fs.readFileSync(resultFile, 'utf8')) as Result
  const output = async (): Promise<string> => page.evaluate(async (id) => {
    const r = await (window as any).termpolis.readTerminalBuffer(id)
    return (r && r.success && r.data && r.data.output) || ''
  }, termId)
  /** Types `keys` one at a time, as a person (or a worker's account switch) does, and waits until the program took each. */
  async function typeKeys(keys: string): Promise<void> {
    const before = result().keys.length
    for (const k of keys) {
      await write(k)
      await page.waitForTimeout(40)
    }
    await expect.poll(() => result().keys.length, { timeout: keys.length * 1500 + 10_000 }).toBe(before + keys.length)
  }

  test.beforeAll(async () => {
    ensureE2eBuild()
    ;({ app, page, dir } = await launch())
    fs.writeFileSync(path.join(dir, 'queryloop.cjs'), PROGRAM, 'utf8')
    resultFile = path.join(dir, 'queryloop.json')
    await page.locator('button:has-text("+ Add Terminal")').first().click()
    await page.waitForTimeout(400)
    await page.locator('h2:has-text("New Terminal")').locator('..').locator('input').first().fill('QueryLoop')
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    await expect.poll(() => page.evaluate(() => ((window as any).__termpolis_test_state?.()?.terminals || []).length), { timeout: 20_000 }).toBe(1)
    termId = await page.evaluate(() => (window as any).__termpolis_test_state().terminals[0].id)
    await page.waitForTimeout(2500) // the shell's prompt
    await write(`node "${path.join(dir, 'queryloop.cjs')}" "${resultFile}"\r`)
    await expect.poll(output, { timeout: 30_000 }).toContain('QUERYLOOP-READY')
  })

  test.afterAll(async () => {
    await quitApp(app)
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  })

  let mountedBefore: number[] = []
  let settingsOpen: number[] = []

  test('1. with the pane mounted, every key is answered once', async () => {
    const from = result().keys.length
    await typeKeys(KEYS)
    const keys = result().keys.slice(from)
    mountedBefore = keys.map((k) => k.ms)
    console.log(`[termquery e2e] ${process.platform} mounted before Settings: ${JSON.stringify(summary(mountedBefore))} ms ${JSON.stringify(mountedBefore)}`)
    expect(keys.every((k) => k.answered), JSON.stringify(keys)).toBe(true)
    expect(result().stray).toBe(0)
  })

  test('2. with Settings open (no pane anywhere), every key is still answered', async () => {
    await page.locator('button[title="Settings"]').first().click()
    await expect(page.locator('h1:has-text("Settings")')).toBeVisible({ timeout: 10_000 })
    await expect(page.locator('.xterm')).toHaveCount(0) // the premise: no pane is mounted
    const from = result().keys.length
    await typeKeys(KEYS)
    const keys = result().keys.slice(from)
    settingsOpen = keys.map((k) => k.ms)
    // Logged before any assertion, so a red run (the base: about 1000 ms a key) still prints its numbers.
    console.log(`[termquery e2e] ${process.platform} Settings open: ${JSON.stringify(summary(settingsOpen))} ms ${JSON.stringify(settingsOpen)}`)
    expect(keys.every((k) => k.answered), JSON.stringify(keys)).toBe(true)
    expect(result().stray).toBe(0)
  })

  test('3. closing Settings remounts the pane, which replays the queries and answers none of them; Settings open is no slower than mounted', async () => {
    expect((await output()).split('\x1b[6n').length - 1).toBeGreaterThanOrEqual(2 * KEYS.length) // the history holds them
    await page.locator('button[title="Settings"]').first().click()
    await expect(page.locator('.xterm').first()).toBeVisible({ timeout: 10_000 })
    await page.waitForTimeout(3000) // a replay's answers, if any, have arrived
    expect(result().stray).toBe(0)
    const from = result().keys.length
    await typeKeys(KEYS) // and the remounted pane leaves the answers to the model: once each
    await page.waitForTimeout(1500)
    const keys = result().keys.slice(from)
    const mountedAfter = keys.map((k) => k.ms)
    expect(keys.every((k) => k.answered), JSON.stringify(keys)).toBe(true)
    expect(result().stray).toBe(0)

    // No absolute bar: Settings open must answer as fast as the same loop does with the pane mounted, in this run, on
    // this runner. Its p95 may exceed the mounted p95 by no more than this run's own noise.
    const mounted = [...mountedBefore, ...mountedAfter]
    const noise = p95Noise(mounted, settingsOpen)
    const verdict = { os: process.platform, mountedBefore: summary(mountedBefore), mountedAfter: summary(mountedAfter), mounted: summary(mounted), settingsOpen: summary(settingsOpen), p95Excess: quantile(settingsOpen, 0.95) - quantile(mounted, 0.95), noise }
    console.log(`[termquery e2e] verdict ${JSON.stringify(verdict)}`)
    expect(verdict.p95Excess, JSON.stringify(verdict)).toBeLessThanOrEqual(noise)

    await write('q')
    await expect.poll(output, { timeout: 10_000 }).toContain('BYE')
    expect(result().stray).toBe(0)
  })
})
