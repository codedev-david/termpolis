#!/usr/bin/env node
// Real-weights check for a Lumopolis page exported with "Include on-page AI". CI has no weights (e2e/export-page/ai.page.ts
// proves the page with a fake runtime); run this on a machine that does, with a page exported by the app:
//
//   node scripts/pageAiRealCheck.mjs <exported.html> [--browser chromium|msedge|chrome] [--question "..."]... [--min-pass 0.6]
//        [--ready-timeout-s 900] [--answer-timeout-s 180] [--json report.json]
//
// It opens the file over file:// in a browser that is OFFLINE (every request is logged), waits for the on-page AI,
// asks five questions (the fixture world's, or yours with --question), and prints: the page size, the time until the
// page is usable, the time until the AI is ready, each question's first-token time, total time and outcome, the
// validator pass rate (answers that were phrased and passed the validator, of the questions asked) and every request
// the page made that was not the file itself (there must be none). The exit code is 1 when a request left the page,
// the page threw, the CSP refused something, or the pass rate is under --min-pass; 2 for a usage error.
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from '@playwright/test'

const DEFAULT_QUESTIONS = [
  'how does the phone connect to my desktop',
  'where are passwords and API keys kept safe',
  'what handles typing lag',
  'how does it remember things between sessions',
  'where do the terminal shells actually run',
]

function parse(argv) {
  const o = { file: '', browser: 'chromium', questions: [], minPass: 0, readyTimeoutS: 900, answerTimeoutS: 180, json: '' }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const val = () => argv[++i]
    if (a === '--browser') o.browser = val()
    else if (a === '--question') o.questions.push(val())
    else if (a === '--min-pass') o.minPass = Number(val())
    else if (a === '--ready-timeout-s') o.readyTimeoutS = Number(val())
    else if (a === '--answer-timeout-s') o.answerTimeoutS = Number(val())
    else if (a === '--json') o.json = val()
    else if (a.startsWith('--')) return null
    else if (o.file === '') o.file = a
    else return null
  }
  if (o.file === '' || !['chromium', 'msedge', 'chrome'].includes(o.browser) || Number.isNaN(o.minPass) || o.minPass < 0 || o.minPass > 1) return null
  if (o.questions.length === 0) o.questions = DEFAULT_QUESTIONS
  return o
}

const WATCH_CSP = `window.__cspViolations = []; document.addEventListener('securitypolicyviolation', (e) => { window.__cspViolations.push(e.violatedDirective + ' ' + e.blockedURI) })`

async function main() {
  const o = parse(process.argv.slice(2))
  if (!o) {
    console.error('usage: node scripts/pageAiRealCheck.mjs <exported.html> [--browser chromium|msedge|chrome] [--question "..."]... [--min-pass 0..1] [--ready-timeout-s N] [--answer-timeout-s N] [--json report.json]')
    return 2
  }
  const file = path.resolve(o.file)
  if (!fs.existsSync(file)) { console.error(`not found: ${file}`); return 2 }
  const own = pathToFileURL(file).href
  const browser = await chromium.launch(o.browser === 'chromium' ? {} : { channel: o.browser })
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    await context.setOffline(true)
    const requests = []
    context.on('request', (r) => requests.push(r.url()))
    await context.addInitScript(WATCH_CSP)
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(String(e)))

    const t0 = Date.now()
    await page.goto(own, { waitUntil: 'load', timeout: 120_000 })
    await page.locator('.wx-ask-input').waitFor({ state: 'visible', timeout: 120_000 })
    const usableMs = Date.now() - t0
    if (!(await page.evaluate(() => typeof window.__worldExportAi === 'object'))) {
      console.error('This page carries no on-page AI (no window.__worldExportAi). Export it with "Include on-page AI" on.')
      return 1
    }
    const readyState = await page.evaluate((ms) => Promise.race([
      window.__worldExportAi.ready,
      new Promise((resolve) => setTimeout(() => resolve('timeout'), ms)),
    ]), o.readyTimeoutS * 1000)
    const readyWallMs = Date.now() - t0
    const stats0 = await page.evaluate(() => window.__worldExportAi.stats())

    const rows = []
    if (readyState === 'ready') {
      for (const q of o.questions) {
        const before = await page.evaluate(() => window.__worldExportAi.stats().answers.length)
        const input = page.locator('.wx-ask-input')
        await input.fill(q)
        await input.press('Enter')
        let outcome = 'no-answer'
        let firstTokenMs = null
        let totalMs = null
        try {
          await page.waitForFunction((n) => window.__worldExportAi.stats().answers.length > n, before, { timeout: o.answerTimeoutS * 1000 })
          const a = (await page.evaluate(() => window.__worldExportAi.stats().answers)).slice(-1)[0]
          outcome = a.outcome
          firstTokenMs = a.firstTokenMs
          totalMs = a.totalMs
        } catch {
          // the page never finished this one within the time: counted as no answer
        }
        const shown = (await page.locator('.wx-ask-answer').isVisible()) ? ((await page.locator('.wx-ask-answer').innerText()) || '').replace(/\s+/g, ' ').trim() : ''
        rows.push({ question: q, outcome, firstTokenMs, totalMs, shown })
      }
    }
    const violations = await page.evaluate(() => window.__cspViolations ?? [])
    const foreign = requests.filter((u) => u !== own && !u.startsWith('data:') && !u.startsWith('blob:'))
    const phrased = rows.filter((r) => r.outcome === 'phrased').length
    const passRate = rows.length === 0 ? 0 : phrased / rows.length
    const report = {
      file, bytes: fs.statSync(file).size, browser: o.browser, usableMs, aiState: readyState, readyWallMs, readyMs: stats0.readyMs,
      answers: rows, passRate, foreignRequests: foreign, pageErrors: errors, cspViolations: violations,
    }

    const s = (ms) => (ms === null || ms === undefined ? 'n/a' : `${(ms / 1000).toFixed(1)} s`)
    console.log(`File:            ${file} (${(report.bytes / 1048576).toFixed(0)} MB)`)
    console.log(`Browser:         ${o.browser}`)
    console.log(`Usable after:    ${s(usableMs)} (the Ask box is there; search answers)`)
    console.log(`AI state:        ${readyState}${readyState === 'ready' ? `, ready after ${s(stats0.readyMs)} on the page (${s(readyWallMs)} from opening the file)` : ''}`)
    for (const r of rows) console.log(`  [${r.outcome}] first token ${s(r.firstTokenMs)}, total ${s(r.totalMs)}: ${r.question}${r.shown ? `\n      shown: ${r.shown}` : ''}`)
    console.log(`Validator pass:  ${phrased} of ${rows.length} (${(passRate * 100).toFixed(0)}%)`)
    console.log(`Foreign requests: ${foreign.length === 0 ? 'none' : foreign.join(', ')}`)
    console.log(`Page errors:     ${errors.length === 0 ? 'none' : errors.join(' | ')}`)
    console.log(`CSP violations:  ${violations.length === 0 ? 'none' : violations.join(' | ')}`)
    if (o.json) fs.writeFileSync(o.json, `${JSON.stringify(report, null, 2)}\n`)

    const bad = foreign.length > 0 || errors.length > 0 || violations.length > 0 || readyState !== 'ready' || passRate < o.minPass
    return bad ? 1 : 0
  } finally {
    await browser.close()
  }
}

main().then((code) => { process.exitCode = code }, (e) => { console.error(e instanceof Error ? e.message : String(e)); process.exitCode = 1 })
