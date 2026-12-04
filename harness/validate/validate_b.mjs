// Harness validation of the arm-B / T4 image with the e2e mock Claude (NO model calls, no login).
// Launches the packaged Termpolis under Xvfb, opens a pane, starts the mock Claude (relay mode)
// in it, drives one prompt and a 120k-context turn, records the window video, and collects
// relay-log, proxy-totals, the mock's transcripts and the profile's settings into OUT.
//
// Run inside a throwaway container of the image:  xvfb-run -a node validate_b.mjs
// Output: $OUT/summary.json (+ video, files). Label: harness-test, never results.
import { createRequire } from 'module'
import fs from 'fs'
import path from 'path'

const require = createRequire('/opt/bench/package.json')
const { _electron: electron } = require('playwright')

const HOME = process.env.HOME || '/home/bench'
const OUT = process.env.OUT || path.join(HOME, 'out')
const BIN = process.env.TERMPOLIS_BIN || '/opt/Termpolis/termpolis'
const userData = path.join(process.env.XDG_CONFIG_HOME || path.join(HOME, '.config'), 'termpolis')
const relayDir = path.join(HOME, 'relay-mock')
const workDir = path.join(HOME, 'work')
const mockBin = '/opt/bench/harness/mock/bin'
const RELAY_FIRST_PROMPT = 'Carry on from the handoff note Termpolis loaded at session start, beginning with its next step.'

for (const d of [OUT, userData, relayDir, workDir, path.join(HOME, '.claude')]) fs.mkdirSync(d, { recursive: true })
const summary = { label: 'harness-test', started: new Date().toISOString(), bin: BIN, checks: {}, notes: [] }
const check = (k, ok, detail) => { summary.checks[k] = { ok: !!ok, ...(detail === undefined ? {} : { detail }) }; console.log(`${ok ? 'PASS' : 'FAIL'} ${k}${detail === undefined ? '' : ' ' + JSON.stringify(detail)}`) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const logLines = () => { try { return fs.readFileSync(path.join(relayDir, 'log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] } }
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what}: no answer in ${ms} ms`)), ms))])
const step = (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`)
async function until(fn, ms, step = 250) { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(step) } return v }
try { summary.image = fs.readFileSync('/opt/bench/IMAGE_INFO', 'utf8').trim().split('\n') } catch {}

fs.writeFileSync(path.join(userData, 'session.json'), JSON.stringify({ terminals: [], workspaces: [], viewMode: 'tabs', defaultShell: 'bash' }))

let app, page, term = ''
function collectAndExit() {
  // Collect: relay log, proxy totals, the mock's transcripts and log, the profile's settings, userData names.
  const copy = (src, dst) => { try { fs.cpSync(src, path.join(OUT, dst), { recursive: true }); return true } catch { return false } }
  summary.collected = {
    relay_log: copy(path.join(userData, 'relay-log.jsonl'), 'relay-log.jsonl'),
    proxy_totals: copy(path.join(userData, 'proxy-totals.json'), 'proxy-totals.json'),
    mock_transcripts: copy(relayDir, 'mock-relay'),
    claude_projects: copy(path.join(HOME, '.claude', 'projects'), 'claude-projects'),
    claude_settings: copy(path.join(HOME, '.claude', 'settings.json'), 'claude-settings.json'),
  }
  try { summary.userDataFiles = fs.readdirSync(userData).sort() } catch {}
  summary.ended = new Date().toISOString()
  summary.pass = Object.values(summary.checks).every((c) => c.ok)
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 1))
  console.log(`VALIDATION ${summary.pass ? 'PASS' : 'FAIL'} (${Object.keys(summary.checks).length} checks) out=${OUT}`)
  process.exit(summary.pass ? 0 : 1)
}
// Watchdog: a Playwright call that never answers must not stop the summary being written.
setTimeout(() => { check('watchdog', false, 'validation did not finish in 480 s'); try { app && app.process().kill('SIGKILL') } catch {} ; collectAndExit() }, 480_000).unref()
try {
  app = await electron.launch({
    executablePath: BIN,
    args: ['--no-sandbox', `--user-data-dir=${userData}`],
    env: {
      ...process.env,
      TERMPOLIS_TEST_AGENT_HOME: HOME, // the mock reads the hook command from $HOME/.claude/settings.json
      TERMPOLIS_TEST_USER_DATA_DIR: userData,
      MOCK_CLAUDE_RELAY: relayDir,
      PATH: `${mockBin}:${process.env.PATH}`,
    },
    // Playwright's own screencast is opt-in: under Xvfb it held the first page (run 1 hung in
    // waitForLoadState, run 2 in evaluate). The video of record is ffmpeg's x11grab of the display.
    ...(process.env.BENCH_PW_VIDEO === '1' ? { recordVideo: { dir: path.join(OUT, 'video'), size: { width: 1280, height: 800 } } } : {}),
    timeout: 90_000,
  })
  const appLog = fs.createWriteStream(path.join(OUT, 'app.log'))
  app.process().stdout?.on('data', (d) => appLog.write(d))
  app.process().stderr?.on('data', (d) => appLog.write(d))
  step('launched')
  summary.appVersion = await withTimeout(app.evaluate(({ app }) => app.getVersion()), 15_000, 'main evaluate').catch((e) => `unknown: ${e.message}`)
  step(`version ${summary.appVersion}`)
  // The renderer window: wait for one whose document has loaded and has the preload API, logging what is seen.
  summary.windowsSeen = []
  page = await until(async () => {
    for (const w of app.windows()) {
      const info = await withTimeout(w.evaluate(() => ({ url: location.href, ready: document.readyState, api: !!window.termpolis })), 5000, 'window evaluate').catch((e) => ({ url: w.url(), err: String(e.message).slice(0, 120) }))
      const key = JSON.stringify(info)
      if (!summary.windowsSeen.includes(key)) summary.windowsSeen.push(key)
      if (info.api && info.ready !== 'loading') return w
    }
    return null
  }, 120_000, 1000)
  step(`windows seen: ${summary.windowsSeen.join(' | ')}`)
  if (!page) throw new Error(`no renderer window with the preload API in 120 s; seen: ${summary.windowsSeen.join(' | ')}`)
  await page.setViewportSize({ width: 1280, height: 800 }).catch(() => {})
  await sleep(2000)
  check('app_launched', true, summary.appVersion)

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
  const api = await page.evaluate(() => Object.keys(window.termpolis || {}).filter((k) => /relay|router|agentIntegration|headroom/i.test(k)).sort())
  summary.api = api
  const hasRelay = api.includes('relayReady')
  summary.relayInBuild = hasRelay
  if (!hasRelay) summary.notes.push('This build has no relay API (expected for the 1.63.5 stand-in): relay checks are skipped.')

  if (api.includes('routerConfigure')) summary.router = await page.evaluate(() => window.termpolis.routerConfigure({ mode: 'off' })).catch((e) => String(e))

  const set = await page.evaluate(() => window.termpolis.agentIntegrationSet({ connect: true, primerHook: true })).catch((e) => ({ error: String(e) }))
  const st = await page.evaluate(() => window.termpolis.agentIntegrationStatus?.()).catch(() => null)
  let settings = {}
  try { settings = JSON.parse(fs.readFileSync(path.join(HOME, '.claude', 'settings.json'), 'utf8')) } catch {}
  check('agent_integration', set?.success && /memory-primer-hook\.cjs/.test(JSON.stringify(settings.hooks?.SessionStart ?? [])), { connected: st?.data?.connected, primerHook: st?.data?.primerHook })
  if (hasRelay) {
    const r = await page.evaluate(async () => { const end = Date.now() + 15000; let r = null; while (Date.now() < end) { r = await window.termpolis.relayReady(); if (r && r.ok) break; await new Promise((s) => setTimeout(s, 250)) } return r })
    check('relay_ready', r && r.ok, r)
  }

  await page.locator('button:has-text("+ Add Terminal")').first().click()
  await sleep(500)
  await page.locator('h2:has-text("New Terminal")').locator('..').locator('input').first().fill('bench')
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  term = await until(() => page.evaluate(() => { const els = document.querySelectorAll('[data-terminal-id]'); return els.length ? els[els.length - 1].getAttribute('data-terminal-id') : '' }), 15_000)
  check('pane_opened', !!term, term)
  const shellUp = await until(() => page.evaluate(async (id) => {
    const r = await window.termpolis.readTerminalBuffer?.(id)
    const out = (r && r.success && r.data && r.data.output) || ''
    return out.includes('\x1b]9;9;') || out.includes('\x1b]7;') || /\$ $/m.test(out)
  }, term), 45_000, 500)
  check('shell_prompt', shellUp)

  const typeLine = async (text) => {
    await page.evaluate((id) => document.querySelector(`[data-terminal-id="${id}"] .xterm-helper-textarea`)?.focus(), term)
    await page.keyboard.type(text, { delay: 15 })
    await page.keyboard.press('Enter')
  }
  await typeLine(`cd ${workDir} && claude`)
  const start = await until(() => logLines().find((l) => l.ev === 'start'), 30_000)
  check('mock_claude_started_in_pane', !!start, start)
  check('memory_hook_reaches_app', start && start.dataDirOk && start.port === '9315' && /memory-primer-hook\.cjs$/.test(start.script || ''), start && { dataDirOk: start.dataDirOk, port: start.port, script: start.script })

  await typeLine('Survey the package layout and list the stubbed modules')
  check('prompt_submitted_hook', !!(await until(() => logLines().some((l) => l.ev === 'hook' && l.event === 'UserPromptSubmit'), 20_000)))

  await typeLine('/context-e2e 120000')
  check('context_turn', !!(await until(() => logLines().some((l) => l.ev === 'context' && l.context === 120000), 20_000)))
  if (hasRelay) {
    const chip = page.getByTestId('model-relay-chip')
    const phases = []
    const done = await until(async () => {
      const p = await chip.getAttribute('data-phase', { timeout: 500 }).catch(() => null)
      if (p && phases[phases.length - 1] !== p) phases.push(p)
      return p === 'done' || p === 'failed' || p === 'error'
    }, 240_000, 500)
    const starts = logLines().filter((l) => l.ev === 'start')
    const second = starts[1]
    check('relay_done', done && phases.includes('done'), { phases })
    check('relay_new_session', second && second.firstPrompt === RELAY_FIRST_PROMPT && /^[A-Za-z0-9]{16,64}$/.test(second.nonce || ''), second)
    if (second) {
      const lines = fs.readFileSync(path.join(relayDir, `${second.sid}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
      const att = lines.find((l) => l.type === 'attachment' && l.attachment?.hookEvent === 'SessionStart')
      const ctx = ((att && att.attachment.content) || []).join('\n')
      check('relay_receipt_in_transcript', ctx.includes(`relay ${second.nonce}`) && /\[termpolis-handoff-end [0-9a-f]{16}\]/.test(ctx))
    }
  } else {
    await sleep(20_000)
    check('no_relay_in_standin', (await page.getByTestId('model-relay-chip').count()) === 0)
  }
  await page.screenshot({ path: path.join(OUT, 'final.png') }).catch(() => {})
  summary.errors = logLines().filter((l) => l.ev === 'error')
} catch (e) {
  check('exception', false, String(e && e.stack || e))
  if (page) await page.screenshot({ path: path.join(OUT, 'error.png') }).catch(() => {})
} finally {
  if (app) {
    const v = page && page.video()
    await Promise.race([app.close().catch(() => {}), sleep(30_000)])
    try { app.process().kill('SIGKILL') } catch {}
    if (v) summary.video = await v.path().catch(() => null)
  }
  collectAndExit()
}

