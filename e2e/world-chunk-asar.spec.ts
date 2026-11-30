/**
 * The proof, inside an asar, that Lumopolis's Try again gets a real second load (OF-3).
 *
 * A packaged app loads its page from resources/app.asar, and the e2e suite runs the unpacked out/ folder.
 * Two checks:
 *  1. The real build: out/ packed into an app.asar and run. Inside it, the World chunk at the address the
 *     retry builds (lumopolis-world.js?attempt=1, next to the entry chunk) loads and evaluates afresh, and
 *     the e2e hang switch is ignored there, as in a packaged app.
 *  2. A small fixture the same shape (a page under the same CSP, an entry chunk, a lazily imported chunk
 *     that imports a module the page shares), which counts evaluations: a second import() of the same
 *     address returns the same module, the ?attempt=1 address evaluates afresh, and both share imports.
 */
import { test, expect } from '@playwright/test'
import { _electron as electron } from 'playwright'
import { createPackage } from '@electron/asar'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { attachRendererLogOnFailure, recordRenderer } from './helpers/rendererLog'
import { ensureE2eBuild, quitApp } from './helpers/launch'
import { makeRepo, PROJECT_FILES, launchWorldApp, createTerminal, paletteType, removeDirs, expectPaneOpens } from './helpers/world'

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
const retry = './lumopolis-world.js?attempt='
window.__proof = (async () => {
  const first = await import('./lumopolis-world.js')
  const again = await import('./lumopolis-world.js')
  const url = new URL(retry + 1, import.meta.url).href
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
  // The profile too, which is inside it; on Windows the quit app's handles can outlive it by a moment.
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }) } catch { /* still held */ }
})

test('inside app.asar, the World chunk at ?attempt=1 loads and evaluates afresh', async () => {
  test.setTimeout(60_000)
  // A profile of its own, under the run's temporary folder: never an asar-proof folder left in the user's app data.
  const profile = path.join(work, 'profile')
  const app = await electron.launch({
    args: [path.join(work, 'app.asar'), `--user-data-dir=${profile}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, NODE_ENV: 'test' },
  })
  recordRenderer(app)
  try {
    // The fixture really runs on that profile.
    const real = (p: string): string => fs.realpathSync.native(p)
    expect(real(await app.evaluate(({ app: a }) => a.getPath('userData')))).toBe(real(profile))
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

test.describe('the real build, packed into app.asar', () => {
  // Under the repo, so the app's externalized packages still resolve from its node_modules, as they do
  // from the unpacked out/ the other specs run.
  let staging: string
  let project: string
  let userDataDir: string | undefined

  const STAGING_PREFIX = '.asar-proof-'
  /** Removes a staging folder; on Windows the app's handle on app.asar can outlive its quit by a moment. */
  const removeStaging = (dir: string): void => {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }) } catch { /* still held: the next run removes it */ }
  }

  test.beforeAll(async () => {
    test.setTimeout(240_000)
    ensureE2eBuild()
    // A run killed before its afterAll leaves its folder: remove any.
    for (const f of fs.readdirSync('.')) if (f.startsWith(STAGING_PREFIX)) removeStaging(path.resolve(f))
    staging = fs.mkdtempSync(path.resolve(STAGING_PREFIX))
    const src = path.join(staging, 'src')
    fs.mkdirSync(src)
    fs.copyFileSync(path.resolve('package.json'), path.join(src, 'package.json'))
    fs.cpSync(path.resolve('out'), path.join(src, 'out'), { recursive: true })
    await createPackage(src, path.join(staging, 'app.asar'))
    // The built World chunk and its entry, kept with the run's results for the audit of its top-level code.
    const keep = path.resolve('test-results', 'world-chunk')
    fs.mkdirSync(keep, { recursive: true })
    const assets = path.resolve('out', 'renderer', 'assets')
    for (const f of fs.readdirSync(assets)) if (f.endsWith('.js') && (f === 'lumopolis-world.js' || f.startsWith('index-'))) fs.copyFileSync(path.join(assets, f), path.join(keep, f))
    project = makeRepo('asar', PROJECT_FILES)
  })

  // Runs whether the test passed or failed (and after a failed beforeAll).
  test.afterAll(() => {
    removeDirs([project, ...(userDataDir ? [userDataDir] : [])])
    if (staging) removeStaging(staging)
  })

  test('the retry address loads the built World chunk afresh, and the hang switch is ignored', async () => {
    test.setTimeout(120_000)
    const launched = await launchWorldApp({ appPath: path.join(staging, 'app.asar'), env: { TERMPOLIS_TEST_WORLD_HANG: '1' } })
    userDataDir = launched.userDataDir
    const { app, page } = launched
    try {
      const proof: Record<string, unknown> = await page.evaluate(async () => {
        const entry = (document.querySelector('script[type="module"][src]') as HTMLScriptElement).src
        const at = (s: string): string => new URL(s, entry).href
        try {
          const first = await import(/* @vite-ignore */ at('./lumopolis-world.js'))
          const again = await import(/* @vite-ignore */ at('./lumopolis-world.js'))
          const fresh = await import(/* @vite-ignore */ at('./lumopolis-world.js?attempt=1'))
          return {
            page: location.href,
            entry,
            sameRecordAgain: first === again,
            freshIsNewRecord: fresh !== first,
            firstHasView: typeof first.WorldView === 'function',
            freshHasView: typeof fresh.WorldView === 'function',
            freshEvaluatedAgain: fresh.WorldView !== first.WorldView,
          }
        } catch (e) {
          return { error: String((e as Error)?.stack ?? e) }
        }
      })
      expect(proof).not.toHaveProperty('error')
      expect(decodeURIComponent(String(proof.page))).toMatch(/[\\/]app\.asar[\\/]out[\\/]renderer[\\/]index\.html$/)
      expect(decodeURIComponent(String(proof.entry))).toMatch(/[\\/]app\.asar[\\/]out[\\/]renderer[\\/]assets[\\/][^/\\]+\.js$/)
      expect(proof).toMatchObject({
        sameRecordAgain: true,
        freshIsNewRecord: true,
        firstHasView: true,
        freshHasView: true,
        freshEvaluatedAgain: true,
      })

      // Inside app.asar the hang switch does nothing: the pane opens on its first load, never slow.
      await createTerminal(page, 'Asar', project)
      await paletteType(page, 'Open Lumopolis')
      await page.getByRole('button', { name: /^Open Lumopolis\s*See your project as a 3D world/ }).click()
      await expectPaneOpens(page)
      await expect(page.locator('[data-testid="world-pane-slow"]')).toHaveCount(0)
    } finally {
      await quitApp(app)
    }
  })
})
