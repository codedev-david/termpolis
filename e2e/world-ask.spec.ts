/**
 * Lumopolis's Ask bar in the real app (Plan 2, Task 6): the whole path from the question box to the
 * map. The renderer calls preload worldAsk, main's world:ask hands the question to askRunner, which
 * runs the user's agent hidden and read-only (runHeadless, `claude -p ...`) and parses the reply
 * (answerProtocol). The agent is never real: e2e/test-shims puts e2e/mocks/mock-claude.cjs first on
 * PATH, and MOCK_CLAUDE_WORLD_ANSWER=1 makes its `-p` mode print a canned Lumopolis answer that
 * names its question and focuses and opens the card of
 * the first building the prompt names (a real id: the mock reads it from the prompt's WORLD DATA).
 * MOCK_CLAUDE_SLOW_MATCH/MS hold back the reply to a question with a given word, so a second question can arrive while the first
 * is still running.
 *
 *   1. Lumopolis opens on a temp git project and draws its map.
 *   2. A question typed and sent with Enter shows the answer text and opens the building's card.
 *   3. Two questions in a row: only the second is answered.
 *   5. An unsupported answer says so and leaves its building fogged.
 *   6. The camera moves while the answer is still being revealed: the answer appears one sentence
 *      at a time and the mock's [A1] and [A2] markers play its steps as their sentences appear.
 *   6b. Esc mid-answer cancels the question and ends the agent process (WPA): the mock writes its pid
 *      to MOCK_CLAUDE_PID_DIR, and the spec checks it with process.kill(pid, 0), never a process listing.
 *   (unnumbered) The evidence chip, below.
 *   7. The renderer logged no console error and threw no page error (last, so it covers every test).
 *
 * Labelling is off for 1 to 6, so the world has no claims (the labelling run is spawned without a
 * shell and cannot launch a Windows shim). The unnumbered evidence-chip test, skipped on Windows,
 * restarts the app with labelling on (the mock answers the labelling prompt with one claim per
 * building citing an excerpt), waits until the labelled world (saved after the code-labelled one)
 * holds a claim, and checks the [E1] chip and its evidence line. It runs before 7.
 * The launch adds the software GL switches, as world-view.spec.ts does.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { expectPaneOpens, waitWebglAnswer } from './helpers/world'
import { closeMore, toolbarControl } from './helpers/worldToolbar'
import { _electron as electron } from 'playwright'
import { execFileSync } from 'child_process'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { quitApp, ensureE2eBuild, e2eShimEnv } from './helpers/launch'
import { attachRendererLogOnFailure, recordRenderer } from './helpers/rendererLog'

attachRendererLogOnFailure()

let app: ElectronApplication
let page: Page
let userDataDir: string
let project: string
let shimDir: string
let shims: Record<string, string>
let pidDir: string
const consoleErrors: string[] = []
const SLOW_MS = 4000
// DIAG-W5 (never lands): the walked() poll's own samples, kept in memory, dumped on a red; and the forced slow mock start.
const pollLog: string[] = []
const W5_DELAY_MS = Number(process.env.TERMPOLIS_MOCK_START_DELAY_MS ?? '0')

/** Writes `files` under a new temp folder and makes it a git repository with every file staged. */
function makeRepo(label: string, files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `termpolis-world-${label}-`))
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    fs.writeFileSync(path.join(dir, rel), text)
  }
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['add', '-A'], { cwd: dir })
  return dir
}

/** A small Electron-shaped project: main, a forked host, a preload bridge and a renderer that uses it. */
const PROJECT_FILES: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'notes-app', version: '1.0.0', main: 'out/main/index.js' }),
  'src/main/index.ts': [
    "import { app, ipcMain, utilityProcess } from 'electron'",
    "import { join } from 'path'",
    "import { listNotes } from './store'",
    '',
    'app.whenReady().then(() => {',
    "  const host = utilityProcess.fork(join(__dirname, 'notesHost.js'))",
    "  ipcMain.handle('notes:list', async () => listNotes())",
    "  ipcMain.handle('notes:index', async () => host.postMessage({ type: 'index' }))",
    '})',
    '',
  ].join('\n'),
  'src/main/store.ts': "export function listNotes(): string[] {\n  return ['one', 'two']\n}\n",
  'src/main/notesHost.ts': [
    "import { buildIndex } from './indexer'",
    '',
    "process.parentPort.on('message', () => buildIndex())",
    '',
  ].join('\n'),
  'src/main/indexer.ts': 'export function buildIndex(): number {\n  return 1\n}\n',
  'src/preload/index.ts': [
    "import { contextBridge, ipcRenderer } from 'electron'",
    '',
    "contextBridge.exposeInMainWorld('notes', {",
    "  list: () => ipcRenderer.invoke('notes:list'),",
    "  index: () => ipcRenderer.invoke('notes:index'),",
    '})',
    '',
  ].join('\n'),
  'src/renderer/main.ts': "import { render } from './App'\n\nrender(document.body)\n",
  'src/renderer/App.ts': [
    "import { row } from './NoteRow'",
    '',
    'export async function render(el: HTMLElement): Promise<void> {',
    '  const notes = await (window as any).notes.list()',
    "  el.innerHTML = notes.map(row).join('')",
    '}',
    '',
  ].join('\n'),
  'src/renderer/NoteRow.ts': 'export const row = (n: string): string => `<li>${n}</li>`\n',
}

test.beforeAll(async () => {
  ensureE2eBuild()
  project = makeRepo('ask', PROJECT_FILES)

  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-world-ask-ud-'))
  fs.writeFileSync(
    path.join(userDataDir, 'session.json'),
    JSON.stringify({ terminals: [], workspaces: [], defaultShell: process.platform === 'win32' ? 'powershell' : 'bash', viewMode: 'tabs' }),
  )
  // Labelling off: its hidden `claude -p` run is spawned without a shell (execFile), which cannot
  // launch a Windows shim, so it would reach the machine's real agent. Without labelling the world
  // has no claims, so no evidence and no chip: the chip is covered by the WorldAnswer unit tests.
  fs.writeFileSync(path.join(userDataDir, 'world-settings.json'), JSON.stringify({ worldLabelling: false }))

  // Termpolis refuses a .cmd or .bat agent on Windows (a hidden run never passes a prompt through
  // cmd.exe), so there the mock is a PowerShell script first on PATH: Get-Command takes it as an
  // external script. Elsewhere e2e/test-shims/claude, which e2eShimEnv puts on PATH, is enough.
  shims = e2eShimEnv('world-ask')
  shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-world-ask-shim-'))
  pidDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-world-ask-pids-'))
  if (process.platform === 'win32') {
    const mock = path.resolve('e2e', 'mocks', 'mock-claude.cjs')
    fs.writeFileSync(path.join(shimDir, 'claude.ps1'), `& node '${mock}' @args
exit $LASTEXITCODE
`)
  }

  await launchApp()
})

/** Starts (or restarts) the app on `userDataDir` and gets past onboarding. */
async function launchApp(): Promise<void> {
  app = await electron.launch({
    args: [
      path.resolve('out/main/index.js'),
      `--user-data-dir=${userDataDir}`,
      // Software GL (SwiftShader), so a runner with no GPU still gets a WebGL context.
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
      ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    ],
    env: {
      ...process.env,
      ...shims,
      PATH: `${shimDir}${path.delimiter}${shims.PATH}`,
      // A local .ps1 may run whatever the machine's execution policy says.
      PSExecutionPolicyPreference: 'Bypass',
      NODE_ENV: 'test',
      TERMPOLIS_SMOKE_SKIP_PICKERS: '1',
      TERMPOLIS_TEST_WORLD_PROBE: '1',
      MOCK_CLAUDE_WORLD_ANSWER: '1',
      MOCK_CLAUDE_REPLY_DELAY_MS: '300',
      // A question with "first" in it gets its reply 4 s late: far later than the second one's.
      MOCK_CLAUDE_SLOW_MATCH: 'first',
      MOCK_CLAUDE_SLOW_MS: String(SLOW_MS),
      MOCK_CLAUDE_PID_DIR: pidDir,
      // DIAG-W4 (never lands): main appends one line per step of an ask here (diagTrace.ts); unset, it does nothing.
      TERMPOLIS_DIAG_TRACE: path.join(pidDir, 'main-trace.log'),
      // A question with "stalls" in it is never answered while the spec runs: only a cancel ends that agent.
      MOCK_CLAUDE_HANG_MATCH: 'stalls',
    },
  })
  recordRenderer(app)
  page = await app.firstWindow()
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()) })
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`))
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(1500)
  await page.evaluate(() => {
    try {
      localStorage.setItem('termpolis.onboarding.seen.v1', '1')
      localStorage.setItem('termpolis.telemetry.optIn', '0')
    } catch {
      /* ignore */
    }
  })
  const onboardDialog = page.locator('[aria-labelledby="onboarding-title"]')
  if (await onboardDialog.isVisible({ timeout: 5000 }).catch(() => false)) {
    await page.locator('button:has-text("Skip tour")').first().click({ force: true }).catch(() => {})
    await onboardDialog.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {})
  }
  // OF-8: worlds open after the page's WebGL answer, so each opens on the 3D map at once (helpers/world.ts).
  await waitWebglAnswer(page)
}

// DIAG-W4 (never lands): after every test, one DIAGW4-STEPS line with the main trace, the mock's trace.log and the renderer's
// __dw2 entries as offsets (ms) from the test's first main line; on a failed test (any test) the three are also attached and kept as files.
const sizeOf = (f: string): number => { try { return fs.statSync(f).size } catch { return 0 } }
const tail = (f: string, from: number): string => { try { return fs.readFileSync(f).subarray(from).toString('utf8') } catch { return '' } }
let traceFrom = { main: 0, mock: 0 }
test.beforeEach(() => {
  traceFrom = { main: sizeOf(path.join(pidDir, 'main-trace.log')), mock: sizeOf(path.join(pidDir, 'trace.log')) }
})
// eslint-disable-next-line no-empty-pattern -- Playwright reads the first argument's fixtures, and this hook uses none
test.afterEach(async ({}, testInfo) => {
  const mainTxt = tail(path.join(pidDir, 'main-trace.log'), traceFrom.main)
  const mockTxt = tail(path.join(pidDir, 'trace.log'), traceFrom.mock)
  let dw2: string[] = []
  try { dw2 = await page.evaluate(() => (globalThis as { __dw2?: string[] }).__dw2 ?? []) } catch { /* the page may be gone */ }
  const epochOf = (l: string): number => Number(l.split(' ')[0])
  const mainLines = mainTxt.split('\n').filter((l) => l !== '')
  const mockLines = mockTxt.split('\n').filter((l) => l !== '')
  const t0 = mainLines.length > 0 ? epochOf(mainLines[0]) : mockLines.length > 0 ? epochOf(mockLines[0]) : 0
  const steps = [
    ...mainLines.map((l) => { const [ms, , ...r] = l.split(' '); return { at: Number(ms) - t0, text: `main ${r.join(' ').replace(/^(ask runner|ipc|deliver): /, '$1 ')}` } }),
    ...mockLines.map((l) => { const [ms, , ...r] = l.split(' '); return { at: Number(ms) - t0, text: `mock ${r.join(' ').slice(0, 50)}` } }),
    ...dw2.filter((l) => epochOf(l) >= t0 - 1000 && t0 > 0).map((l) => { const [ms, ...r] = l.split(' '); return { at: Number(ms) - t0, text: `rend ${r.join(' ').slice(0, 70)}` } }),
  ].sort((x, y) => x.at - y.at)
  console.log(`DIAGW4-STEPS ${JSON.stringify({ test: testInfo.title.slice(0, 30), status: testInfo.status, t0, steps: steps.map((x) => `${x.at} ${x.text}`) })}`)
  if (testInfo.status === testInfo.expectedStatus) return
  const kept: Array<[string, string]> = [
    ['main-trace.txt', mainTxt],
    ['mock-trace.txt', mockTxt],
    ['renderer-dw2.txt', dw2.map((l) => `${epochOf(l) - t0}ms ${l}`).join('\n')],
  ]
  for (const [name, body] of kept) {
    await testInfo.attach(name, { body, contentType: 'text/plain' })
    try { fs.writeFileSync(testInfo.outputPath(name), body) } catch { /* best effort */ }
  }
})

test.afterAll(async () => {
  await quitApp(app)
  for (const d of [userDataDir, project, shimDir, pidDir]) {
    try {
      if (d) fs.rmSync(d, { recursive: true, force: true })
    } catch {
      /* temp dir */
    }
  }
})

/** Adds a terminal whose working folder is `cwd` (the Add Terminal dialog's folder field). */
async function createTerminal(name: string, cwd: string): Promise<void> {
  await page.locator('button:has-text("+ Add Terminal")').first().click()
  const dialog = page.locator('h2:has-text("New Terminal")').locator('..')
  await expect(dialog).toBeVisible()
  await dialog.locator('input').first().fill(name)
  await dialog.locator('input[placeholder="Home directory"]').fill(cwd)
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await page.waitForTimeout(1500)
}

const canvas = () => page.locator('[data-testid="world-canvas-host"] canvas')
const card = () => page.locator('[data-testid="world-card"]')
const askBox = () => page.getByPlaceholder('Ask about this project…')
const answer = () => page.locator('[data-testid="world-answer"]')
const chip = () => answer().getByRole('button', { name: /^Evidence E1(?: ·|$)/ })

/** Claims with evidence in the worlds saved under `userDataDir` (0 while only code labels exist). */
function storedClaims(): number {
  const folder = path.join(userDataDir, 'world')
  let n = 0
  for (const name of fs.existsSync(folder) ? fs.readdirSync(folder) : []) {
    if (!name.endsWith('.json')) continue
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8')) as {
        buildings?: { how?: { evidence?: unknown[] }[]; why?: { evidence?: unknown[] }[] }[]
        edges?: { how?: { evidence?: unknown[] }[]; why?: { evidence?: unknown[] }[] }[]
      }
      for (const part of [...(doc.buildings ?? []), ...(doc.edges ?? [])]) {
        for (const c of [...(part.how ?? []), ...(part.why ?? [])]) if ((c.evidence ?? []).length > 0) n++
      }
    } catch {
      // A file mid-write is read again on the next poll.
    }
  }
  return n
}

/** Types `q` in the Ask bar and sends it with Enter. */
async function ask(q: string): Promise<void> {
  await askBox().fill(q)
  await askBox().press('Enter')
}

test.describe.serial('Lumopolis Ask bar in the real app', () => {
  test.setTimeout(60_000)

  test('1. Lumopolis opens and draws the map', async () => {
    test.setTimeout(150_000)
    await createTerminal('Notes', project)
    // A focused terminal takes Ctrl+K as a key for the shell: the palette shortcut is the app's
    // only when the focus is outside it, as after clicking away.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('ControlOrMeta+k')
    const input = page.getByPlaceholder('Type a command...')
    await expect(input).toBeVisible()
    await input.fill('Open Lumopolis')
    const result = page.getByRole('button', { name: /^Open Lumopolis\s*See your project as a 3D world/ })
    await expect(result).toBeVisible()
    await result.click()

    await expectPaneOpens(page)
    await expect(page.locator('[data-testid="world-fallback"]')).toHaveCount(0)
    await expect(canvas()).toBeVisible({ timeout: 120_000 })
    await expect(page.locator('[data-testid="world-canvas-host"]')).toHaveCSS('visibility', 'visible', { timeout: 30_000 })
    // The Ask bar is on once the viewer is up.
    await expect(askBox()).toBeEnabled({ timeout: 30_000 })
  })

  test('2. a question shows the answer, opens the building card and stays free of raw markers', async () => {
    await expect(card()).toHaveCount(0)
    await ask('How does it fit together?')
    await expect(answer()).toBeVisible({ timeout: 30_000 })
    await expect(answer()).toContainText('Answer to: How does it fit together?')
    // The world-actions block opened the card of the building the agent named.
    await expect(card()).toBeVisible({ timeout: 15_000 })
    await expect(card().locator('h3').first()).not.toHaveText('')
    // ASKFLAKE (look spec 3.7): the card blurs the map behind it only at High on a GPU; drawn in software, or at Low or
    // Flat, it is the opaque gradient with no backdrop filter. Read off the drawn map and the card's computed style.
    await expect.poll(() => page.evaluate(() => {
      const d = (window as unknown as { __termpolis_world?: { drawn(): { software: boolean; perf: { tier: string } } } }).__termpolis_world?.drawn()
      const el = document.querySelector('[data-testid="world-card"]') as HTMLElement | null
      if (!d || !el) return 'no map or no card'
      const c = getComputedStyle(el)
      const glass = !d.software && d.perf.tier === 'high'
      const want = glass ? 'blur(10px)' : 'none'
      if (c.backdropFilter !== want) return `software ${d.software}, tier ${d.perf.tier}: backdrop ${c.backdropFilter}, want ${want}`
      if (!/^linear-gradient\(/.test(c.backgroundImage)) return `background ${c.backgroundImage}`
      if (!glass && /rgba/.test(c.backgroundImage)) return `an opaque card shows the map through: ${c.backgroundImage}`
      return 'ok'
    }), { timeout: 5000 }).toBe('ok')
    // No world-actions fence is left in the answer, and no evidence chip (the world has no claims).
    await expect(chip()).toHaveCount(0)
    await expect(answer()).not.toContainText('world-actions')
  })

  test("3. asking twice quickly yields one answer, the second's", async () => {
    await ask('What runs first?')
    // The mock holds the first reply back 4 s, so the second question lands while it still runs.
    // The pill shows it; the ask bar's one status region, there from the start, says it (M8).
    await expect(page.getByTestId('world-ask-thinking')).toBeVisible()
    await expect(page.getByRole('status').filter({ hasText: 'Thinking…' })).toHaveCount(1)
    const asked = Date.now()
    await ask('Where is the data kept?')
    await expect(answer()).toContainText('Answer to: Where is the data kept?', { timeout: 30_000 })
    await expect(answer()).toHaveCount(1)
    // Wait past the moment the first reply would have printed (bounded wait, then a polled check):
    // had that ask not been cancelled, its answer would have replaced the second's by now.
    await page.waitForTimeout(Math.max(0, asked + SLOW_MS + 1500 - Date.now()))
    await expect(answer()).toContainText('Answer to: Where is the data kept?')
    await expect(answer()).not.toContainText('What runs first?')
    await expect(answer()).toHaveCount(1)
  })

  test('5. an unsupported answer says so and leaves its building fogged', async () => {
    const fogged = (): Promise<string[]> => page.evaluate(
      () => (window as unknown as { __termpolis_world?: { drawn(): { fogged: string[] } } }).__termpolis_world?.drawn().fogged ?? []
    )
    await ask('Why was it built this way?')
    await expect(answer()).toContainText('Answer to: Why was it built this way?', { timeout: 30_000 })
    await expect(answer()).toContainText("evidence doesn't say")
    // The fog step named the first building in the prompt: it is the one fogged now.
    await expect.poll(async () => (await fogged()).length, { timeout: 15_000 }).toBe(1)
    expect((await fogged())[0]).not.toBe('')
    // The next answer lifts it.
    await ask('Where is the data kept?')
    await expect(answer()).toContainText('Answer to: Where is the data kept?', { timeout: 30_000 })
    await expect.poll(fogged, { timeout: 15_000 }).toEqual([])
  })

  test('6. the camera moves while the answer is still being revealed', async () => {
    const highlighted = (): Promise<string[]> => page.evaluate(
      () => (window as unknown as { __termpolis_world?: { drawn(): { highlighted: string[] } } }).__termpolis_world?.drawn().highlighted ?? []
    )
    // A machine set to reduce motion reveals the whole answer at once: this test is about the paced reveal.
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    // The mock answers in two sentences, [A1] focusing a building and [A2] opening its card. The first
    // one holds the question, so a long question keeps the second sentence back for seconds (70 ms a word).
    await ask(`Please explain ${'alpha beta '.repeat(30)}to me?`)
    await expect(answer()).toContainText('Answer to: Please explain', { timeout: 30_000 })
    await expect(answer()).not.toContainText('The first part')
    // The first sentence's step is already playing: its building is highlighted.
    await expect.poll(async () => (await highlighted()).length, { timeout: 15_000 }).toBeGreaterThan(0)
    expect((await highlighted())[0]).not.toBe('')
    // Still only the first sentence: the second (and its [A2] card) has not appeared yet.
    await expect(answer()).not.toContainText('The first part')
    // Then the rest appears at reading pace.
    await expect(answer()).toContainText('The first part is shown in the map', { timeout: 30_000 })
    await expect(card()).toBeVisible({ timeout: 15_000 })
    await expect(answer()).not.toContainText('[A1]')
    await expect(answer()).not.toContainText('[A2]')
    await page.emulateMedia({ reducedMotion: null })
  })

  test('6b. Esc mid-answer cancels the question and ends the agent process', async () => {
    const alive = (pid: number): boolean => {
      try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
    }
    const pidsNow = (): number[] => fs.readdirSync(pidDir).filter((f) => f.endsWith('.pid')).map((f) => Number(f.slice(0, -4)))
    const before = new Set(pidsNow())
    // "stalls": the mock holds its reply back two minutes, so only the cancel can end it.
    await ask('Where does it stalls?')
    // The pill shows it; the ask bar's one status region, there from the start, says it (M8).
    await expect(page.getByTestId('world-ask-thinking')).toBeVisible()
    await expect(page.getByRole('status').filter({ hasText: 'Thinking…' })).toHaveCount(1)
    // DIAG-W5: this poll's own samples (time since the ask, new pid files seen, every pid file now), kept in memory, dumped on a red.
    const t6b = Date.now()
    const log6b: string[] = []
    try {
      await expect.poll(() => {
        let now: number[] = []
        let err = ''
        try { now = pidsNow() } catch (e) { err = ` readdir-failed ${String(e).slice(0, 60)}` }
        const fresh = now.filter((p) => !before.has(p))
        log6b.push(`+${Date.now() - t6b}ms new=[${fresh.join(',')}] all=${now.length}${err}`)
        return fresh.length
      }, { timeout: 30_000 }).toBeGreaterThan(0)
    } catch (e) {
      let dirNow = ''
      try { dirNow = fs.readdirSync(pidDir).map((f) => `${f}@${Math.round(fs.statSync(path.join(pidDir, f)).mtimeMs) - t6b}ms`).join(' ') } catch { dirNow = '(unreadable)' }
      console.log(`DIAGW5-6B ${JSON.stringify({ n: log6b.length, first: log6b.slice(0, 5), last: log6b.slice(-5), before: [...before], dirNow, thinking: await page.getByTestId('world-ask-thinking').count().catch(() => -1) })}`)
      throw e
    }
    const pid = pidsNow().filter((p) => !before.has(p))[0]
    expect(alive(pid)).toBe(true)
    await askBox().press('Escape')
    await expect(page.getByTestId('world-ask-thinking')).toHaveCount(0)
    await expect(page.getByTestId('world-ask-status')).toHaveText('')
    // Ended by the cancel (its tree killed), not by its own reply two minutes from now.
    await expect.poll(() => alive(pid), { timeout: 15_000 }).toBe(false)
    await expect(answer()).toHaveCount(0)
  })

  test('6c. on the 2D map a question is asked and its answer opens the card there (A11Y Y2)', async () => {
    await (await toolbarControl(page, 'world-map2d')).click()
    await closeMore(page)
    await expect(page.locator('[data-testid="world-fallback"]')).toBeVisible()
    if (await card().count() > 0) await card().getByRole('button', { name: 'Close details' }).click()
    await expect(card()).toHaveCount(0)
    await expect(askBox()).toBeEnabled()
    await ask('How does it fit together?')
    await expect(answer()).toContainText('Answer to: How does it fit together?', { timeout: 30_000 })
    // The world-actions block opened the card of the building the agent named, on the 2D map.
    await expect(card()).toBeVisible({ timeout: 15_000 })
    await expect(card().locator('h3').first()).not.toHaveText('')
    await expect(page.locator('[data-testid="world-fallback"]')).toBeVisible()
    await (await toolbarControl(page, 'world-map2d')).click() // back to the 3D map
    await closeMore(page)
    await expect(canvas()).toBeVisible()
  })

  test('6d. a flow answer walks the first line its question carries: the first in view, then the selected one (look spec 3.2, world-view spec 5.6)', async () => {
    type Motion = { ribbons: { solid: string[]; dashed: string[] }; pulseHead: { edge: string; t: number } | null; heads: { slot: number; t: number }[] }
    const motion = (): Promise<Motion | null> => page.evaluate(
      () => (window as unknown as { __termpolis_world?: { drawn(): { visual: Motion } } }).__termpolis_world?.drawn().visual ?? null
    )
    // The head travels only with motion on: reduced motion lights the lines at once and runs none.
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    if (await card().count() > 0) await card().getByRole('button', { name: 'Close details' }).click()
    expect((await motion())?.pulseHead ?? null).toBeNull()
    type Act = { type: 'focus'; ids: string[] } | { type: 'openCard'; id: string } | { type: 'fog'; ids: string[] }
    type Probe = { cameraRegion(): string[]; apply(a: Act): Promise<void> }
    const region = (): Promise<string[]> => page.evaluate(() => (window as unknown as { __termpolis_world: Probe }).__termpolis_world.cameraRegion())
    const apply = (a: Act): Promise<void> =>
      page.evaluate((x) => (window as unknown as { __termpolis_world: Probe }).__termpolis_world.apply(x), a)
    // The line the answer's head runs on, caught while it runs; then the head settles.
    const walked = async (redraw?: () => Promise<void>): Promise<string | undefined> => {
      const seen: { head: Motion['pulseHead'] } = { head: null }
      await expect.poll(async () => {
        // DIAG-W5: the wall-clock start and end of this evaluate, whether the probe existed, the head, the ribbons' head count, the frame counters.
        const a = Date.now()
        const r = await page.evaluate(() => {
          const w = (window as unknown as { __termpolis_world?: { drawn(): { visual: Motion; frames?: number; presented?: number } } }).__termpolis_world
          if (!w) return { ex: false as const, pn: performance.now(), vis: document.visibilityState }
          const d = w.drawn()
          return { ex: true as const, pn: performance.now(), vis: document.visibilityState, ph: d.visual?.pulseHead ?? null, nh: d.visual?.heads?.length ?? -1, fr: d.frames ?? -1, pr: d.presented ?? -1 }
        }).catch((err) => ({ ex: false as const, pn: -1, vis: `err ${String(err).slice(0, 60)}` }))
        const b = Date.now()
        const ph = 'ph' in r ? r.ph : null
        pollLog.push(`${a} +${b - a}ms ex=${r.ex} vis=${r.vis} pn=${r.pn.toFixed(0)} head=${ph ? `${ph.edge}@${ph.t.toFixed(2)}` : 'null'}${'nh' in r ? ` heads=${r.nh} frames=${r.fr} presented=${r.pr}` : ''}`)
        if (ph) seen.head = ph
        return seen.head !== null
      }, { timeout: 15_000, intervals: [50] }).toBe(true)
      if (redraw) {
        // The world is drawn again while the head runs (a fog redraws in place). The head must go on as DRAWN, not only as
        // the renderer's own record of it: the new world's ribbon shows it (a slot of 0 or more on one ribbon) and it moves.
        // One read holds both, so no frame falls between them.
        await redraw()
        const drawn = (): Promise<{ head: Motion['pulseHead']; slots: number[]; t: number } | null> => motion().then((m) => m && ({ head: m.pulseHead, slots: m.heads.map((x) => x.slot), t: m.heads[0]?.t ?? -1 }))
        const first = await drawn()
        expect(first?.head?.edge, 'the pulse is still running after the redraw').toBe(seen.head?.edge)
        expect(first?.slots.filter((x) => x >= 0), 'the head is shown on exactly one ribbon of the new world').toHaveLength(1)
        await expect.poll(async () => { const n = await drawn(); return n?.head === null || (n?.t ?? -1) > (first?.t ?? 9) }, { timeout: 15_000, intervals: [50] }).toBe(true)
      }
      // The head runs on a line one of the two ribbons draws; no mesh of its own stands for it.
      const m = (await motion())!
      expect([...m.ribbons.solid, ...m.ribbons.dashed]).toContain(seen.head?.edge)
      await expect.poll(async () => (await motion())?.pulseHead ?? null, { timeout: 15_000 }).toBeNull()
      return seen.head?.edge
    }
    const before = (await motion())!
    const lines = [...new Set([...before.ribbons.solid, ...before.ribbons.dashed])].sort()
    expect(lines.length).toBeGreaterThan(1)
    // A question carries the selection, the matches and the camera's region, in that order (world-view spec 5.6,
    // askContext.ts), and the mock walks the first line its prompt names. A question with no line in it at all (nothing
    // selected, none in view) cannot be set up here: this fixture's parts are all connected, so every framing of the
    // world holds a line. That path is pinned in tests/electron/worldAskContext.test.ts ('names only the lines the
    // question carries'): a line nobody selected, matched or has in view is not in the prompt at all.
    // Nothing selected: closing the card deselected and sent the camera home. A focus selects nothing; on the first
    // line by id it lands the camera there, and apply() resolves once it has, so the region read next is the one the
    // question sends. "Show me the flow" matches no part (a question is matched as one whole phrase), so the first
    // line the prompt names is the region's first.
    await apply({ type: 'focus', ids: [lines[0]] })
    const first = (await region()).find((id) => lines.includes(id))
    expect(first).toBeTruthy()
    await ask('Show me the flow')
    await expect(answer()).toContainText('Answer to: Show me the flow', { timeout: 30_000 })
    // A part the walked line does not join, so the line stays drawn through the redraw (a line's id is e-<from>--<to>).
    const ends = first!.slice(2).split('--')
    const foggable = (await region()).find((id) => id.startsWith('b-') && !ends.includes(id))
    expect(foggable, 'a part off the walked line is in view').toBeTruthy()
    expect(await walked(() => apply({ type: 'fog', ids: [foggable!] }))).toBe(first)
    await apply({ type: 'fog', ids: [] })
    // A line other than that one is selected, so it leads the question's detail and the answer walks it instead.
    const line = lines.find((id) => id !== first) as string
    await apply({ type: 'openCard', id: line })
    await expect(card()).toBeVisible({ timeout: 15_000 })
    // DIAG-W3 (never lands): no listener, no sampler, no added wait, no mock change. Three timestamps always; on a red path only, one dump before the throw.
    const tEnter = Date.now()
    // DIAG-W5: the page's rAF rate and visibility before the ask (300 ms), and the forced slow start of the mock for THIS ask.
    const rafInfo = await page.evaluate(() => new Promise<string>((resolve) => { let n = 0; const t0 = performance.now(); const tick = (): void => { n++; if (performance.now() - t0 < 300) requestAnimationFrame(tick); else resolve(`raf=${n} in ${(performance.now() - t0).toFixed(0)}ms vis=${document.visibilityState} focus=${document.hasFocus()}`) }; requestAnimationFrame(tick) })).catch((err) => `raf-probe failed ${String(err).slice(0, 60)}`)
    console.log(`DIAGW5-RAF ${rafInfo} delay=${W5_DELAY_MS}`)
    pollLog.length = 0
    if (W5_DELAY_MS > 0) fs.writeFileSync(path.join(pidDir, 'start-delay-ms'), String(W5_DELAY_MS))
    let tAnswer = 0
    try {
      await ask('Show me the flow')
      await expect(answer()).toContainText('Answer to: Show me the flow', { timeout: 30_000 })
      tAnswer = Date.now()
      try { fs.rmSync(path.join(pidDir, 'start-delay-ms'), { force: true }) } catch { /* best effort */ }
      const got = await walked()
      console.log(`DIAGW5-POLL ok n=${pollLog.length} maxEval=${Math.max(...pollLog.map((l) => Number(/\+(\d+)ms/.exec(l)?.[1] ?? 0)))}ms firstHead=${pollLog.findIndex((l) => !l.includes('head=null'))}`)
      console.log(`DIAGW3-TIMES enter=${tEnter} answerText=+${tAnswer - tEnter}ms walked=+${Date.now() - tEnter}ms`)
      expect(got).toBe(line)
    } catch (e) {
      try { fs.rmSync(path.join(pidDir, 'start-delay-ms'), { force: true }) } catch { /* best effort */ }
      console.log(`DIAGW5-POLL red n=${pollLog.length}`)
      const safe = async <T>(f: () => Promise<T>): Promise<T | string> => { try { return await f() } catch (err) { return `(unreadable: ${String(err).slice(0, 80)})` } }
      const drawnAll = await safe(() => page.evaluate(() => {
        const w = (window as unknown as { __termpolis_world?: { drawn(): Record<string, unknown>; cameraRegion(): string[] } }).__termpolis_world
        if (!w) return null
        const d = w.drawn()
        const { visual, highlighted, fogged, hot, contextLost, software, frames, presented, shaderErrors, tier } = d as Record<string, unknown>
        return { visual, highlighted, fogged, hot, contextLost, software, frames, presented, shaderErrors, tier, region: w.cameraRegion() }
      }))
      const steps = await safe(() => page.evaluate((t0) => ((globalThis as { __dw2?: string[] }).__dw2 ?? []).map((l) => { const [ms, ...r] = l.split(' '); return `${Number(ms) - t0}ms ${r.join(' ')}` }).slice(-60), tEnter))
      const pids = (() => { try { return fs.readdirSync(pidDir).filter((f) => f.endsWith('.pid')).map((f) => `${f} at ${Math.round(fs.statSync(path.join(pidDir, f)).mtimeMs) - tEnter}ms`) } catch { return ['(no pid dir)'] } })()
      const dump = {
        error: String(e).slice(0, 300),
        answerTextAt: tAnswer === 0 ? null : tAnswer - tEnter, failedAt: Date.now() - tEnter,
        line,
        drawn: drawnAll,
        steps,
        mockPidFilesMtimeFromEnter: pids,
        pollLog: pollLog.slice(),
        rafInfo,
        answerPanel: await safe(async () => ((await answer().count()) > 0 ? (await answer().textContent())?.slice(0, 300) ?? null : null)),
        answerPanelHtml: await safe(async () => ((await answer().count()) > 0 ? (await answer().evaluate((el) => (el.closest('[data-testid]')?.parentElement ?? el).outerHTML)).slice(0, 1500) : null)),
        cardVisible: await safe(() => card().isVisible()),
        cardText: await safe(async () => ((await card().count()) > 0 ? (await card().textContent())?.slice(0, 200) ?? null : null))
      }
      console.log(`DIAGW3-DUMP ${JSON.stringify(dump)}`)
      throw e
    }
    await page.emulateMedia({ reducedMotion: null })
  })
})

// The [E1] chip needs a labelled world: labelling runs `claude -p` through execFile without a
// shell, which launches the bash shim on Linux and macOS but not a Windows .cmd or .ps1 shim.
test.describe.serial('Lumopolis Ask bar evidence chip (labelling on)', () => {
  test.setTimeout(150_000)
  test.skip(process.platform === 'win32', 'the labelling run uses execFile without a shell, so .cmd/.ps1 shims cannot run')

  test.beforeAll(async () => {
    // Same app again on a fresh user-data folder state, with the default labelling (on).
    const before = consoleErrors.length
    await quitApp(app)
    fs.writeFileSync(
      path.join(userDataDir, 'session.json'),
      JSON.stringify({ terminals: [], workspaces: [], defaultShell: 'bash', viewMode: 'tabs' }),
    )
    fs.rmSync(path.join(userDataDir, 'world'), { recursive: true, force: true })
    fs.writeFileSync(path.join(userDataDir, 'world-settings.json'), JSON.stringify({ worldLabelling: true }))
    await launchApp()
    // Errors logged while the first app quit and this one started are not a test's; the earlier tests' stay.
    consoleErrors.splice(before)
  })

  test('an answer citing [E1] shows a chip, and clicking it shows the evidence', async () => {
    await createTerminal('Notes', project)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('ControlOrMeta+k')
    const input = page.getByPlaceholder('Type a command...')
    await expect(input).toBeVisible()
    await input.fill('Open Lumopolis')
    const result = page.getByRole('button', { name: /^Open Lumopolis\s*See your project as a 3D world/ })
    await expect(result).toBeVisible()
    await result.click()
    // The first world is code-labelled and drawn at once; the labelled one (one hidden agent run
    // per district) is saved behind it and swapped in by an `updated` push.
    await expect(canvas()).toBeVisible({ timeout: 120_000 })
    await expect(askBox()).toBeEnabled({ timeout: 30_000 })
    // Asking before the labelled world is saved would cite no evidence, so wait for a claim in it.
    await expect.poll(storedClaims, { timeout: 120_000, intervals: [500] }).toBeGreaterThan(0)

    await ask('How does it fit together?')
    await expect(answer()).toContainText('Answer to: How does it fit together?', { timeout: 30_000 })
    // The marker became a chip: no raw [E1] text is left in the answer.
    await expect(chip()).toBeVisible()
    await expect(answer().locator('p')).not.toContainText('[E1]')

    // Evidence a model cites is a file, so the chip shows its inline `kind ref` line.
    const evidence = answer().locator('div.font-mono')
    await expect(evidence).toHaveCount(0)
    await chip().click()
    await expect(evidence).toHaveCount(1)
    await expect(evidence).toHaveText(/^file \S+/)
    await chip().click()
    await expect(evidence).toHaveCount(0)
  })
})

// Last, so it covers every test above, including the labelled run.
test.describe.serial('Lumopolis Ask bar console', () => {
  test('7. the renderer logged no console errors and threw no page errors', async () => {
    expect(consoleErrors).toEqual([])
  })
})
