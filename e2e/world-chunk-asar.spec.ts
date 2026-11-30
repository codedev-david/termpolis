/**
 * The proof, inside an asar, that Lumopolis's Try again gets a real second load (OF-3).
 *
 * A packaged app loads its page from resources/app.asar, and the e2e suite runs the unpacked out/ folder,
 * so this builds a small app.asar the same shape (a page under the same CSP, an entry chunk, a lazily
 * imported chunk that imports the entry's shared module) and runs Electron on it. It shows that inside the
 * asar a second import() of the same address returns the same module, and that the address with
 * `?attempt=1` (what worldAttemptUrl builds) loads and evaluates the chunk afresh, sharing the modules it
 * imports with the page.
 */
import { test, expect } from '@playwright/test'
import { _electron as electron } from 'playwright'
import { createPackage } from '@electron/asar'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { attachRendererLogOnFailure, recordRenderer } from './helpers/rendererLog'

attachRendererLogOnFailure()

const CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'"

const FILES: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'asar-proof', version: '1.0.0', main: 'main.cjs' }),
  'main.cjs': `
const { app, BrowserWindow } = require('electron')
const path = require('path')
app.whenReady().then(() => {
  const w = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, sandbox: true } })
  w.loadFile(path.join(__dirname, 'out', 'renderer', 'index.html'))
})
`,
  'out/renderer/index.html': `<!doctype html><html><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<script type="module" crossorigin src="./assets/index-proof.js"></script></head><body></body></html>`,
  'out/renderer/assets/shared-proof.js': `globalThis.__sharedEvals = (globalThis.__sharedEvals || 0) + 1
export const shared = { evals: globalThis.__sharedEvals }
`,
  'out/renderer/assets/lumopolis-world.js': `import { shared } from './shared-proof.js'
globalThis.__worldEvals = (globalThis.__worldEvals || 0) + 1
export const evaluation = globalThis.__worldEvals
export const sharedRef = shared
`,
  // The retry's address is built from a variable, as worldAttemptUrl builds it, so nothing rewrites it.
  'out/renderer/assets/index-proof.js': `import { shared } from './shared-proof.js'
const name = 'lumopolis-world.js'
window.__proof = (async () => {
  const first = await import('./lumopolis-world.js')
  const again = await import('./lumopolis-world.js')
  const url = new URL('./' + name + '?attempt=1', import.meta.url).href
  const fresh = await import(/* @vite-ignore */ url)
  return {
    page: location.href,
    retry: url,
    sameRecordAgain: first === again,
    firstEvaluation: first.evaluation,
    freshEvaluation: fresh.evaluation,
    freshIsNewRecord: fresh !== first,
    sharesItsImports: fresh.sharedRef === shared && first.sharedRef === shared,
    sharedEvaluations: globalThis.__sharedEvals,
  }
})().catch((e) => ({ error: String(e && e.stack || e) }))
`,
}

let work: string

test.beforeAll(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-asar-proof-'))
  const src = path.join(work, 'src')
  for (const [name, body] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(src, name)), { recursive: true })
    fs.writeFileSync(path.join(src, name), body)
  }
  await createPackage(src, path.join(work, 'app.asar'))
})

test.afterAll(() => {
  try { fs.rmSync(work, { recursive: true, force: true }) } catch { /* still held */ }
})

test('inside app.asar, the World chunk at ?attempt=1 loads and evaluates afresh', async () => {
  test.setTimeout(60_000)
  const app = await electron.launch({
    args: [path.join(work, 'app.asar'), ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, NODE_ENV: 'test' },
  })
  recordRenderer(app)
  try {
    const page = await app.firstWindow()
    await page.waitForFunction(() => (window as unknown as { __proof?: unknown }).__proof !== undefined)
    const proof = await page.evaluate(() => (window as unknown as { __proof: Promise<Record<string, unknown>> }).__proof)
    expect(proof.error).toBeUndefined()
    // The page really is inside the asar (what insideAsar in worldChunk.ts tests for).
    expect(decodeURIComponent(String(proof.page))).toMatch(/[\\/]app\.asar[\\/]out[\\/]renderer[\\/]index\.html$/)
    expect(decodeURIComponent(String(proof.retry))).toMatch(/[\\/]app\.asar[\\/]out[\\/]renderer[\\/]assets[\\/]lumopolis-world\.js\?attempt=1$/)
    expect(proof).toMatchObject({
      sameRecordAgain: true,
      firstEvaluation: 1,
      freshEvaluation: 2,
      freshIsNewRecord: true,
      sharesItsImports: true,
      sharedEvaluations: 1,
    })
  } finally {
    await app.close()
  }
})
