/**
 * What the Lumopolis specs in the real app share: a temp git repository to map, the small Electron-shaped
 * project they map, the app launched on a fresh profile with labelling off and software GL on, and the Add
 * Terminal dialog. e2e/world-view.spec.ts and e2e/world-export.spec.ts both use them; world-visual and world-perf
 * share the generated big world (bigFiles).
 *
 * The fixture projects are temp git repositories (the code graph lists a project's files with `git ls-files`).
 * Labelling is switched off in the temp profile (world-settings.json), so the world is named from the code alone
 * and no model is called. The launch adds Chromium's software GL switches, as the world-engine harness does, so a
 * runner with no GPU still gets WebGL.
 */
import { expect, type ElectronApplication, type Page } from '@playwright/test'
import { _electron as electron } from 'playwright'
import { recordRenderer } from './rendererLog'
import { HOLD_LOAD_ENV, firstWindowWithInitScripts, waitForAppReady } from './launch'
import { execFileSync, execSync } from 'child_process'
import path from 'path'
import fs from 'fs'
import os from 'os'

/**
 * Waits for the Lumopolis pane after the click that opens it. Something shows at once: the pane, or its frame
 * saying "Opening Lumopolis…" while the pane's code (the engine and Three.js) loads on its first use. On a cold
 * macOS runner that load took about 7 s, twice, with the frame and its words on screen the whole time and the app
 * answering, so the pane itself gets 60 s.
 */
export async function expectPaneOpens(page: Page): Promise<void> {
  const pane = page.locator('[data-testid="world-view"]')
  await expect(pane.or(page.locator('[data-testid="world-view-opening"]'))).toBeVisible()
  await expect(pane).toBeVisible({ timeout: 60_000 })
}

/** The standalone viewer bundle the world-engine harness (tests/e2e/fixtures/world-harness.html) loads. */
export const WORLD_VIEWER_BUNDLE = path.resolve('dist-world/world-viewer.js')
const WORLD_VIEWER_SOURCES = ['src/renderer/src/world', 'src/shared/world'].map((d) => path.resolve(d))

/** Newest mtime of any file under the given folders. */
function newestSource(dirs: string[]): number {
  let newest = 0
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else newest = Math.max(newest, fs.statSync(p).mtimeMs)
    }
  }
  for (const d of dirs) walk(d)
  return newest
}

/**
 * Builds WORLD_VIEWER_BUNDLE when it is missing or older than any engine or validator source, so a spec on the harness
 * never passes against a stale bundle (e2e/world-engine.spec.ts).
 */
export function ensureWorldViewerBundle(): void {
  if (!fs.existsSync(WORLD_VIEWER_BUNDLE) || fs.statSync(WORLD_VIEWER_BUNDLE).mtimeMs < newestSource(WORLD_VIEWER_SOURCES)) {
    execSync('npm run build:world-viewer', { cwd: path.resolve('.'), stdio: 'pipe', timeout: 180_000 })
  }
}

/** Writes `files` under a new temp folder and makes it a git repository with every file staged. */
export function makeRepo(label: string, files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `termpolis-world-${label}-`))
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    fs.writeFileSync(path.join(dir, rel), text)
  }
  execFileSync('git', ['init', '-q'], { cwd: dir })
  // safecrlf off: on Windows git warns of line endings once a file, and 20,000 of them overflowed the output kept here.
  execFileSync('git', ['-c', 'core.safecrlf=false', 'add', '-A'], { cwd: dir })
  return dir
}

/** The generated world of e2e/world-visual.spec.ts and e2e/world-perf.spec.ts: `perArea` files in each of 12 folders (14: 168 files): each file imports two in its folder, the last also the first file of the next folder. */
export const BIG_AREAS = ['api', 'core', 'jobs', 'ui', 'data', 'auth', 'mail', 'billing', 'search', 'audit', 'files', 'admin']
export function bigFiles(perArea: number): Record<string, string> {
  const files: Record<string, string> = { 'package.json': JSON.stringify({ name: 'big', version: '1.0.0' }) }
  BIG_AREAS.forEach((area, a) => {
    const next = BIG_AREAS[(a + 1) % BIG_AREAS.length]
    for (let i = 0; i < perArea; i++) {
      const imports = [1, 2].map((k) => (i - k >= 0 ? `import { f${i - k} } from './m${i - k}'\n` : '')).join('')
      const cross = i === perArea - 1 ? `import { f0 as n0 } from '../${next}/m0'\n` : ''
      const call = i === perArea - 1 ? ' + n0(x)' : ''
      files[`src/${area}/m${i}.ts`] = `${imports}${cross}export function f${i}(x: number): number {\n  return x + ${i}${call}\n}\n`
    }
  })
  return files
}

/** A small Electron-shaped project: main, a forked host, a preload bridge and a renderer that uses it. */
export const PROJECT_FILES: Record<string, string> = {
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

export interface WorldAppOptions {
  /** Added to the app's environment (NODE_ENV=test and the world probe are always set). */
  env?: Record<string, string>
  /** Records a video of every window into this folder. */
  videoDir?: string
  /** Called with the first window before it loads, so a spec can listen from the start. */
  onPage?: (page: Page) => void
  /** Launches with the GPU and its software fallback off, so the page has no WebGL and the pane shows its 2D
   *  list, as on a machine without WebGL. */
  noWebGL?: boolean
  /** Draw on the machine's own GPU, not in software. An option, not the variable: one set in a spec reaches every spec after it in the worker. */
  ownGpu?: boolean
  /** Added to the profile's world settings (labelling is always off), e.g. a Quality the map is held at. */
  worldSettings?: Record<string, unknown>
  /** Puts more into the new profile before the app starts. */
  seed?: (userDataDir: string) => void
  /** What Electron runs instead of out/main/index.js, e.g. an app.asar packed from out/. */
  appPath?: string
  /** Added to the launch's arguments, e.g. the OF-3 capture's net-log (worldProbe.ts). */
  extraArgs?: string[]
  /** A script run in main before the app's own, after Playwright's. */
  preload?: string
  /** Scripts run in the page before its own, from its first byte (e.g. world-gpu-stuck.spec.ts's stuck GPU). */
  init?: string[]
  /** false: return without waiting for the page's WebGL answer (waitWebglAnswer), for a spec that holds the probe
   *  on purpose (world-gpu-stuck, terminal-gpu-stuck). On by default. */
  webglAnswer?: boolean
}

/**
 * Waits until the world has arrived (look spec §3.8): up to 1.6 s on the first open in a session, none under reduced
 * motion or at Flat, finished by a click or a key. A check that measures the overview waits for it first, so it never
 * measures a world half drawn.
 */
export async function waitArrived(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __termpolis_world?: { drawn(): { arrival: string } } }).__termpolis_world?.drawn().arrival ?? null), { message: 'the world has arrived', timeout: 30_000 })
    .toBe('done')
}

/**
 * Waits up to 60 s for the page's WebGL answer (the probe worker's, asked at app launch): window.__termpolis_webgl_answer,
 * under the World probe flag. It waits for an answer, yes or no, and asserts neither, so no-WebGL and forced-2D runs
 * work the same. OF-8 holds a yes that comes after a world showed on the 2D map, so a world opened before the answer
 * stays on the 2D map by design; a spec that waits for the 3D map opens its world after this.
 */
export async function waitWebglAnswer(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => {
    const get = (window as unknown as { __termpolis_webgl_answer?: () => { any: boolean | null } }).__termpolis_webgl_answer
    return get ? get().any : null
  }), {
    message: "the page's WebGL answer (the probe worker's) did not come in 60 s",
    timeout: 60_000,
    intervals: [100, 250, 500],
  }).not.toBeNull()
}

export interface WorldApp {
  app: ElectronApplication
  page: Page
  /** The temp profile the app runs on; the spec removes it after quitting. */
  userDataDir: string
}

/** Launches the app on a fresh profile (no terminals, labelling off), with the onboarding tour skipped. */
export async function launchWorldApp(opts: WorldAppOptions = {}): Promise<WorldApp> {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-world-ud-'))
  fs.writeFileSync(
    path.join(userDataDir, 'session.json'),
    JSON.stringify({ terminals: [], workspaces: [], defaultShell: process.platform === 'win32' ? 'powershell' : 'bash', viewMode: 'tabs' }),
  )
  // Names from the code alone: no model is asked to describe the parts.
  fs.writeFileSync(path.join(userDataDir, 'world-settings.json'), JSON.stringify({ worldLabelling: false, ...opts.worldSettings }))
  opts.seed?.(userDataDir)

  const app = await electron.launch({
    args: [
      ...(opts.preload ? ['-r', opts.preload] : []), // Electron reads it only before the app's path
      opts.appPath ?? path.resolve('out/main/index.js'),
      `--user-data-dir=${userDataDir}`,
      // Software GL (SwiftShader), so a runner with no GPU still gets a WebGL context; or, for noWebGL, no GPU
      // and no software fallback, as on a machine without WebGL. The hardware proof (npm run perf:world, plan
      // Task 20) sets TERMPOLIS_PERF_HW=1 to draw on the machine's own GPU: no switch at all.
      ...(opts.noWebGL
        ? ['--disable-gpu', '--disable-software-rasterizer']
        : opts.ownGpu || process.env.TERMPOLIS_PERF_HW === '1'
          ? []
          : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']),
      ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
      ...(opts.extraArgs ?? []),
    ],
    env: { ...process.env, NODE_ENV: 'test', TERMPOLIS_SMOKE_SKIP_PICKERS: '1', TERMPOLIS_TEST_WORLD_PROBE: '1', ...(opts.init?.length ? HOLD_LOAD_ENV : {}), ...opts.env },
    ...(opts.videoDir ? { recordVideo: { dir: opts.videoDir, size: { width: 1280, height: 800 } } } : {}),
  })
  // From launch, so a load that never finishes still leaves the renderer's log behind (OF-3).
  recordRenderer(app)
  try {
    // With init scripts, they are in every document of the window from its first byte.
    const page = opts.init?.length ? await firstWindowWithInitScripts(app, opts.init) : await app.firstWindow()
    opts.onPage?.(page)
    await page.waitForLoadState('domcontentloaded')
    // The app has mounted and its session restore answered (OF-30); the onboarding dialog, if shown, mounts with it.
    await waitForAppReady(page)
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
    if (opts.webglAnswer !== false) await waitWebglAnswer(page)
    return { app, page, userDataDir }
  } catch (error) {
    // A launch that failed may also fail to close (a recording window that never loaded hangs app.close()): the
    // close gets 10 s, then the process is killed, so a failed launch never holds the run until its timeout and
    // the error thrown is still the launch's own (HOLD-B #107).
    let deadline: ReturnType<typeof setTimeout> | undefined
    try {
      const closed = await Promise.race([
        app.close().then(() => true, () => false),
        new Promise<boolean>((done) => { deadline = setTimeout(() => done(false), 10_000) }),
      ])
      if (!closed) {
        try { app.process().kill() } catch { /* already gone */ }
      }
    } finally {
      clearTimeout(deadline)
    }
    throw error
  }
}

/** Adds a terminal whose working folder is `cwd` (the Add Terminal dialog's folder field). */
export async function createTerminal(page: Page, name: string, cwd: string): Promise<void> {
  const ids = (): Promise<string[]> => page.evaluate(() => ((window as any).__termpolis_test_state?.()?.terminals || []).map((t: { id: string }) => t.id))
  const before = new Set(await ids())
  await page.locator('button:has-text("+ Add Terminal")').first().click()
  const dialog = page.locator('h2:has-text("New Terminal")').locator('..')
  await expect(dialog).toBeVisible()
  await dialog.locator('input').first().fill(name)
  await dialog.locator('input[placeholder="Home directory"]').fill(cwd)
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  // Created (OF-30): the store holds a terminal it did not before, and that terminal's pane is mounted.
  let id = ''
  await expect.poll(async () => (id = (await ids()).find((t) => !before.has(t)) ?? ''), { message: 'the new terminal is in the store', timeout: 20_000 }).not.toBe('')
  await page.locator(`[data-terminal-id="${id}"] .xterm-helper-textarea`).waitFor({ state: 'attached', timeout: 20_000 })
}

/** Opens the command palette (with the focus outside any terminal, which would take Ctrl+K itself) and types `text`. */
export async function paletteType(page: Page, text: string): Promise<void> {
  // A focused terminal takes Ctrl+K as a key for the shell: the palette shortcut is the app's
  // only when the focus is outside it, as after clicking away.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('ControlOrMeta+k')
  const input = page.getByPlaceholder('Type a command...')
  await expect(input).toBeVisible()
  await input.fill(text)
}

/** Removes temp folders, ignoring any that are already gone or still held. */
export function removeDirs(dirs: Array<string | undefined>): void {
  for (const d of dirs) {
    try {
      if (d) fs.rmSync(d, { recursive: true, force: true })
    } catch {
      /* temp dir */
    }
  }
}

/**
 * A dense world for the white-out check of the Flat slabs' additive fallback (world-engine): one district of `side`
 * x `side` tall buildings packed a floor's width apart (5 wide, 6 apart, as world.min's two), 6 to 14 floors each, so
 * from the home view and from nearer in, along a low look, many floors lie behind one another on screen.
 */
export function denseWorld(side = 7): Record<string, unknown> {
  const buildings: Array<Record<string, unknown>> = []
  const positions: Record<string, [number, number, number]> = {}
  for (let i = 0; i < side * side; i++) {
    const id = `p${i}`
    const floors = 6 + ((i * 5) % 9)
    const files = Array.from({ length: floors }, (_, k) => `src/dense/${id}/f${k}.ts`)
    buildings.push({
      id, districtId: 'dd', name: `Part ${i}`, techLabel: 'TypeScript', process: 'main',
      floors: files.map((f, k) => ({ name: `Floor ${k}`, tech: ['ts'], members: [f] })),
      stack: ['ts'],
      how: [{ text: `Part ${i} does its share.`, state: 'observed', evidence: [{ kind: 'file', ref: files[0] }] }],
      why: [{ text: 'It keeps the map busy.', state: 'observed', evidence: [{ kind: 'file', ref: files[0] }] }],
      status: 'built', members: files, claims: [], nameState: 'observed',
    })
    positions[id] = [(i % side) * 6, 0, Math.floor(i / side) * 6]
  }
  return {
    version: 1, projectKey: 'd3e5e0000000000d', generatedAt: 1763251200000, sourceRevision: { head: '00000000', dirty: false },
    districts: [{ id: 'dd', name: 'Dense', subtitle: 'Many tall parts close together', hue: 210, members: buildings.map((b) => b.id), nameState: 'observed' }],
    buildings, edges: [], externals: [],
    glossary: { ts: 'TypeScript: JavaScript with types.' },
    cargo: {}, processes: { main: { label: 'Main process', color: '#8888ff' } }, tours: [],
    layout: { seed: 7, positions }, runtimeNames: {}, layers: { plan: [] },
  }
}
