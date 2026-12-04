// Arm B transport for session.py: drives the packaged Termpolis with Playwright (under Xvfb).
// Protocol: one JSON command per stdin line, one JSON reply per stdout line ({"ok":true,...}).
//   start {launch}  launch the app, apply the B settings (pre-reg section 8) through its own
//                   UI/IPC, open one pane, wait for the shell, type `launch`
//   type {text}     type a line into the pane and press Enter
//   key {key}       press a key (Control+C, Enter, 2)
//   screen          the pane's buffer, ANSI stripped, last 120 lines
//   phase           the relay chip's data-phase, or null when there is no chip
//   relay           the event names in the app's relay-log.jsonl so far (names only, never a note)
//   stop            copy relay-log, proxy-totals and the settings check to run/, close the app
// BENCH_MOCK=1 puts the bench mock Claude first on PATH (harness tests only).
import { createRequire } from 'module'
import fs from 'fs'
import path from 'path'
import readline from 'readline'

const require = createRequire('/opt/bench/package.json')
const { _electron: electron } = require('playwright')
const HOME = process.env.HOME || '/home/bench'
const RUN = path.join(HOME, 'run')
const BIN = process.env.TERMPOLIS_BIN || '/opt/Termpolis/termpolis'
const userData = path.join(process.env.XDG_CONFIG_HOME || path.join(HOME, '.config'), 'termpolis')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const say = (o) => process.stdout.write(JSON.stringify(o) + '\n')
const note = (m) => process.stdout.write(`[${new Date().toISOString().slice(11, 19)}] ${m}\n`)
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Z0-9]|\x1b[=>78]/g
async function until(fn, ms, step = 250) { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(step) } return v }
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what}: no answer in ${ms} ms`)), ms))])

let app, page, term = ''
const info = {}

async function start(launch) {
  fs.mkdirSync(userData, { recursive: true })
  fs.writeFileSync(path.join(userData, 'session.json'), JSON.stringify({ terminals: [], workspaces: [], viewMode: 'tabs', defaultShell: 'bash' }))
  const env = { ...process.env }
  if (process.env.BENCH_MOCK === '1') env.PATH = `/home/bench/run/tools/mockbin:${env.PATH}`
  app = await electron.launch({ executablePath: BIN, args: ['--no-sandbox', `--user-data-dir=${userData}`], env, timeout: 90_000 })
  const appLog = fs.createWriteStream(path.join(RUN, 'app.log'))
  app.process().stdout?.on('data', (d) => appLog.write(d))
  app.process().stderr?.on('data', (d) => appLog.write(d))
  info.appVersion = await withTimeout(app.evaluate(({ app }) => app.getVersion()), 15_000, 'version').catch((e) => `unknown: ${e.message}`)
  page = await until(async () => {
    for (const w of app.windows()) {
      const ok = await withTimeout(w.evaluate(() => document.readyState !== 'loading' && !!window.termpolis), 5000, 'window').catch(() => false)
      if (ok) return w
    }
    return null
  }, 120_000, 1000)
  if (!page) throw new Error('no renderer window with the preload API in 120 s')
  await page.setViewportSize({ width: 1280, height: 800 }).catch(() => {})
  await sleep(2000)
  await page.evaluate(() => {
    localStorage.setItem('termpolis.onboarding.seen.v1', '1')
    localStorage.setItem('termpolis.telemetry.optIn', '0')
    localStorage.setItem('termpolis.agent.messageRouting', 'off')
  })
  const dlg = page.locator('[aria-labelledby="onboarding-title"]')
  if (await dlg.isVisible({ timeout: 5000 }).catch(() => false)) {
    await page.locator('button:has-text("Skip tour")').first().click({ force: true }).catch(() => {})
    await dlg.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {})
  }
  const api = await page.evaluate(() => Object.keys(window.termpolis || {}))
  info.relayInBuild = api.includes('relayReady')
  if (api.includes('routerConfigure')) info.router = await page.evaluate(() => window.termpolis.routerConfigure({ mode: 'off' })).catch((e) => String(e))
  const set = await page.evaluate(() => window.termpolis.agentIntegrationSet({ connect: true, primerHook: true })).catch((e) => ({ error: String(e) }))
  info.agentIntegration = !!(set && set.success)
  if (!info.agentIntegration) throw new Error(`agentIntegrationSet failed: ${JSON.stringify(set)}`)
  if (info.relayInBuild) {
    const r = await page.evaluate(async () => { const end = Date.now() + 15000; let r = null; while (Date.now() < end) { r = await window.termpolis.relayReady(); if (r && r.ok) break; await new Promise((s) => setTimeout(s, 250)) } return r })
    info.relayReady = !!(r && r.ok)
    if (!info.relayReady) throw new Error(`relay not ready: ${JSON.stringify(r)}`)
  }
  // The bench Stop hook must survive Termpolis's own settings merge.
  const st = JSON.parse(fs.readFileSync(path.join(HOME, '.claude', 'settings.json'), 'utf8'))
  info.stopHookKept = /turn-mark\.sh/.test(JSON.stringify(st.hooks?.Stop ?? []))
  info.primerHook = /memory-primer-hook\.cjs/.test(JSON.stringify(st.hooks?.SessionStart ?? []))
  if (!info.stopHookKept) throw new Error('Termpolis dropped the bench Stop hook')

  await page.locator('button:has-text("+ Add Terminal")').first().click()
  await sleep(500)
  await page.locator('h2:has-text("New Terminal")').locator('..').locator('input').first().fill('bench')
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  term = await until(() => page.evaluate(() => { const els = document.querySelectorAll('[data-terminal-id]'); return els.length ? els[els.length - 1].getAttribute('data-terminal-id') : '' }), 15_000)
  if (!term) throw new Error('pane did not open')
  const shellUp = await until(async () => /\$ $/m.test(await screen()) || (await raw()).includes('\x1b]7;'), 45_000, 500)
  if (!shellUp) throw new Error('no shell prompt in the pane')
  await type(launch)
  return info
}

async function raw() {
  const r = await page.evaluate((id) => window.termpolis.readTerminalBuffer?.(id), term).catch(() => null)
  return (r && r.success && r.data && r.data.output) || ''
}
async function screen() {
  return (await raw()).replace(ANSI, '').split(/\r?\n/).slice(-120).join('\n')
}
async function focus() {
  await page.evaluate((id) => document.querySelector(`[data-terminal-id="${id}"] .xterm-helper-textarea`)?.focus(), term)
}
async function type(text) {
  await focus()
  await page.keyboard.type(text, { delay: 15 })
  await sleep(300)
  await page.keyboard.press('Enter')
}
async function phase() {
  const chip = page.getByTestId('model-relay-chip')
  if ((await chip.count()) === 0) return null
  return chip.first().getAttribute('data-phase', { timeout: 1000 }).catch(() => null)
}
function relayEvents() {
  try {
    return fs.readFileSync(path.join(userData, 'relay-log.jsonl'), 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return String(JSON.parse(l).event || '') } catch { return '?' } })
  } catch { return [] }
}
async function stop() {
  const copy = (src, dst) => { try { fs.cpSync(src, path.join(RUN, dst)); return true } catch { return false } }
  info.relayLog = copy(path.join(userData, 'relay-log.jsonl'), 'relay-log.jsonl')
  info.proxyTotals = copy(path.join(userData, 'proxy-totals.json'), 'proxy-totals.json')
  await page.screenshot({ path: path.join(RUN, 'final.png') }).catch(() => {})
  await Promise.race([app.close().catch(() => {}), sleep(30_000)])
  try { app.process().kill('SIGKILL') } catch {}
  return info
}

const rl = readline.createInterface({ input: process.stdin })
let chain = Promise.resolve()
rl.on('line', (line) => {
  chain = chain.then(async () => {
    let cmd
    try { cmd = JSON.parse(line) } catch { return say({ ok: false, error: 'bad json' }) }
    try {
      if (cmd.op === 'start') say({ ok: true, ...(await start(cmd.launch)) })
      else if (cmd.op === 'type') { await type(cmd.text); say({ ok: true }) }
      else if (cmd.op === 'key') { await focus(); await page.keyboard.press(cmd.key); say({ ok: true }) }
      else if (cmd.op === 'screen') say({ ok: true, text: await screen() })
      else if (cmd.op === 'phase') say({ ok: true, phase: await phase() })
      else if (cmd.op === 'relay') say({ ok: true, events: relayEvents() })
      else if (cmd.op === 'stop') { const r = await stop(); say({ ok: true, ...r }); setTimeout(() => process.exit(0), 200) }
      else say({ ok: false, error: `unknown op ${cmd.op}` })
    } catch (e) {
      note(`error in ${cmd.op}: ${e && e.stack || e}`)
      say({ ok: false, error: String(e && e.message || e) })
    }
  })
})
rl.on('close', () => { chain.then(async () => { if (app) { try { app.process().kill('SIGKILL') } catch {} } process.exit(0) }) })
