/**
 * TERMQUERY perf -- what answering queries off the main thread costs under load, measured the same way at base and at
 * the change, on each OS.
 *
 * Three terminals, all mounted (tab view keeps every pane alive): one floods (a few MB of output, as long as the run),
 * one asks ESC[6n every 50 ms and records how long each answer takes, one receives a key every 50 ms and records how long
 * each took to reach it from the renderer's write. Meanwhile a timer in the main process records its own lag. The spec
 * prints one line, "[termquery perf] {...}", with p50/p95/max of each. It asserts only that the run was a run: every
 * query answered, every key arrived, the flood finished. There is no absolute cap: a runner's speed is not the change's.
 * The verdict is base against head on each OS, from several copies of each: head's median p95 may exceed base's median
 * p95 by no more than base's own spread (the largest minus the smallest p95 of its copies).
 *
 * The programs record to files (never the terminal, which re-renders). Every clock is the same machine's wall clock.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { diagWindow } from './helpers/termquery'
import { _electron as electron } from 'playwright'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { quitApp, ensureE2eBuild } from './helpers/launch'

const ASKER = `
const fs = require('fs')
const [out, n] = [process.argv[2], Number(process.argv[3])]
const ms = []
let waiting = null
let buf = ''
process.stdin.setRawMode(true)
process.stdin.resume()
process.stdin.on('data', (d) => {
  buf += d.toString('latin1')
  let m
  while ((m = buf.match(/\\x1b\\[\\d+;\\d+R/))) {
    buf = buf.slice(m.index + m[0].length)
    if (waiting) { const w = waiting; waiting = null; w() }
  }
})
const ask = () => new Promise((resolve) => {
  const t0 = Date.now()
  const w = () => resolve(Date.now() - t0)
  waiting = w
  process.stdout.write('\\x1b[6n')
  // Only this query's own timeout. An earlier query's timer, firing while this one is in flight, once dropped this
  // query's waiter: its answer was ignored, and the asker waited forever.
  setTimeout(() => { if (waiting === w) { waiting = null; resolve(-1) } }, 3000)
})
;(async () => {
  process.stdout.write('ASK' + 'ER-READY\\r\\n')
  await new Promise((r) => setTimeout(r, 1500))
  for (let i = 0; i < n; i++) {
    ms.push(await ask())
    await new Promise((r) => setTimeout(r, 50))
  }
  fs.writeFileSync(out, JSON.stringify(ms))
  process.stdout.write('ASK' + 'ER-DONE\\r\\n')
})()
`

const TYPIST = `
const fs = require('fs')
const out = process.argv[2]
const got = []
process.stdin.setRawMode(true)
process.stdin.resume()
process.stdin.on('data', (d) => {
  const at = Date.now()
  for (const m of d.toString('latin1').matchAll(/k(\\d+);/g)) got.push(at - Number(m[1]))
  if (d.toString('latin1').includes('Q')) { fs.writeFileSync(out, JSON.stringify(got)); process.stdout.write('TYP' + 'IST-DONE\\r\\n'); process.exit(0) }
})
process.stdout.write('TYP' + 'IST-READY\\r\\n')
`

const FLOOD = `
let i = 0
const end = Date.now() + Number(process.argv[2])
const line = ' ' + 'x'.repeat(100) + '\\n'
function burst() {
  let s = ''
  for (let j = 0; j < 400; j++) s += 'F' + (i++) + line
  if (Date.now() < end) process.stdout.write(s, () => setImmediate(burst))
  else process.stdout.write('FLO' + 'OD-DONE\\n')
}
burst()
`

const stats = (xs: number[]): { n: number; p50: number; p95: number; max: number } => {
  const s = [...xs].sort((a, b) => a - b)
  const at = (q: number): number => s[Math.min(s.length - 1, Math.max(0, Math.ceil(s.length * q) - 1))] ?? -1
  return { n: s.length, p50: at(0.5), p95: at(0.95), max: s[s.length - 1] ?? -1 }
}

test.describe.serial('terminal queries under a flood', () => {
  test.setTimeout(300_000)
  let app: ElectronApplication
  let page: Page
  let dir: string

  test.beforeAll(async () => {
    ensureE2eBuild()
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-tqperf-'))
    fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ terminals: [], workspaces: [], defaultShell: process.platform === 'win32' ? 'powershell' : 'bash', viewMode: 'tabs' }))
    for (const [f, src] of [['asker.cjs', ASKER], ['typist.cjs', TYPIST], ['flood.cjs', FLOOD]]) fs.writeFileSync(path.join(dir, f), src, 'utf8')
    app = await electron.launch({
      args: [path.resolve('out/main/index.js'), `--user-data-dir=${dir}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
      env: { ...process.env, NODE_ENV: 'test', TERMPOLIS_TEST_AGENTS: '1', TERMQUERY_DIAG: path.join(dir, 'tqdiag.jsonl') },
    })
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.waitForTimeout(1500)
    await page.evaluate(() => {
      try { localStorage.setItem('termpolis.onboarding.seen.v1', '1'); localStorage.setItem('termpolis.telemetry.optIn', '0') } catch { /* ignore */ }
    })
    const onboard = page.locator('[aria-labelledby="onboarding-title"]')
    if (await onboard.isVisible({ timeout: 5000 }).catch(() => false)) {
      await page.locator('button:has-text("Skip tour")').first().click({ force: true }).catch(() => {})
      await onboard.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {})
    }
  })

  test.afterAll(async () => {
    await quitApp(app)
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  })

  test('flood in one terminal: query answers in a second, keys in a third, main-thread lag', async () => {
    const ids: string[] = []
    for (const name of ['Flood', 'Asker', 'Typist']) {
      await page.locator('button:has-text("+ Add Terminal")').first().click()
      await page.waitForTimeout(400)
      await page.locator('h2:has-text("New Terminal")').locator('..').locator('input').first().fill(name)
      await page.getByRole('button', { name: 'Create', exact: true }).click()
      await expect.poll(() => page.evaluate(() => ((window as any).__termpolis_test_state?.()?.terminals || []).length), { timeout: 20_000 }).toBe(ids.length + 1)
      ids.push(await page.evaluate(() => { const ts = (window as any).__termpolis_test_state().terminals; return ts[ts.length - 1].id }))
    }
    const [flood, asker, typist] = ids
    await page.waitForTimeout(4000) // the shells' prompts
    const write = (id: string, d: string) => page.evaluate(({ id, d }) => (window as any).termpolis.writeToTerminal(id, d), { id, d })
    const output = (id: string): Promise<string> => page.evaluate(async (id) => {
      const r = await (window as any).termpolis.readTerminalBuffer(id)
      return (r && r.success && r.data && r.data.output) || ''
    }, id)
    const q = (p: string) => `"${p}"`
    const N = 120

    await write(typist, `node ${q(path.join(dir, 'typist.cjs'))} ${q(path.join(dir, 'typist.json'))}\r`)
    await expect.poll(() => output(typist), { timeout: 30_000 }).toContain('TYPIST-READY')

    // The main process's own lag: a 20 ms timer, and how late each tick is.
    await app.evaluate(() => {
      const g = globalThis as unknown as { __tqLag?: number[]; __tqLagTimer?: ReturnType<typeof setInterval> }
      g.__tqLag = []
      let last = Date.now()
      g.__tqLagTimer = setInterval(() => { const now = Date.now(); g.__tqLag!.push(Math.max(0, now - last - 20)); last = now }, 20)
    })

    const floodMs = 25_000
    const floodAt = Date.now()
    await write(flood, `node ${q(path.join(dir, 'flood.cjs'))} ${floodMs}\r`)
    await page.waitForTimeout(1500)
    await write(asker, `node ${q(path.join(dir, 'asker.cjs'))} ${q(path.join(dir, 'asker.json'))} ${N}\r`)
    // A key every 50 ms, stamped with the moment it was sent.
    const keys = await page.evaluate(async ({ id, n }) => {
      for (let i = 0; i < n; i++) {
        await (window as any).termpolis.writeToTerminal(id, `k${Date.now()};`)
        await new Promise((r) => setTimeout(r, 50))
      }
      return n
    }, { id: typist, n: N })
    await expect.poll(() => fs.existsSync(path.join(dir, 'asker.json')), { timeout: 120_000 }).toBe(true)
    await write(typist, 'Q')
    await expect.poll(() => fs.existsSync(path.join(dir, 'typist.json')), { timeout: 30_000 }).toBe(true)
    const lag = await app.evaluate(() => {
      const g = globalThis as unknown as { __tqLag?: number[]; __tqLagTimer?: ReturnType<typeof setInterval> }
      clearInterval(g.__tqLagTimer)
      return g.__tqLag ?? []
    })
    await expect.poll(() => output(flood), { timeout: 120_000 }).toContain('FLOOD-DONE')

    const answers = JSON.parse(fs.readFileSync(path.join(dir, 'asker.json'), 'utf8')) as number[]
    const arrived = JSON.parse(fs.readFileSync(path.join(dir, 'typist.json'), 'utf8')) as number[]
    const line = { os: process.platform, queryAnswerMs: stats(answers.filter((x) => x >= 0)), unanswered: answers.filter((x) => x < 0).length, keyArrivalMs: stats(arrived), keysSent: keys, mainLagMs: stats(lag) }
    console.log(`[termquery perf] ${JSON.stringify(line)}`)
    console.log(`[termquery pdiag] ${JSON.stringify({ os: process.platform, procs: diagWindow(dir, floodAt + 1500, floodAt + floodMs) })}`)
    expect(line.unanswered).toBe(0)
    expect(arrived.length).toBe(keys)
  })
})
