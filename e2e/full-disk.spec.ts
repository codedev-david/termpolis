/**
 * The disk fills up while Lumopolis and a terminal are in use. The app goes on answering, and nothing it had saved is lost: every
 * file of its own that read before still reads, and the saved workspaces are still there. With room again, it saves again.
 *
 * A small disk of its own holds the profile, so it takes a computer whose disks the test may mount: Linux in CI.
 */
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { ensureE2eBuild, quitApp } from './helpers/launch'
import { createTerminal, expectPaneOpens, launchWorldApp, makeRepo, paletteType, PROJECT_FILES, removeDirs } from './helpers/world'
import { toolbarControl } from './helpers/worldToolbar'
import { attachRendererLogOnFailure } from './helpers/rendererLog'

attachRendererLogOnFailure()

/** As world-everything-freeze.spec.ts: Windows writes "Not Responding" on a window after 5 s. */
const MAX_GAP_MS = 4_000
const DISK_MB = 500

let app: ElectronApplication | null = null
let page: Page
let project = ''
let work = ''
let disk = ''
let profile = ''

test.skip(process.platform !== 'linux' || !process.env.CI, 'mounts a disk')

async function start(tempToo: boolean): Promise<void> {
  ensureE2eBuild()
  project = makeRepo('full-disk', PROJECT_FILES)
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-full-disk-'))
  disk = path.join(work, 'disk')
  fs.mkdirSync(disk)
  execFileSync('truncate', ['-s', `${DISK_MB}M`, path.join(work, 'disk.img')])
  execFileSync('mkfs.ext4', ['-q', '-m', '0', path.join(work, 'disk.img')])
  execFileSync('sudo', ['mount', '-o', 'loop', path.join(work, 'disk.img'), disk])
  execFileSync('sudo', ['chown', String(process.getuid?.()), disk])
  // Playwright has Chromium keep its shared memory in the temp folder; the app we ship keeps it in /dev/shm.
  const preload = path.join(work, 'shm.cjs')
  fs.writeFileSync(preload, "require('electron').app.commandLine.removeSwitch('disable-dev-shm-usage')\n")
  const tmp = process.env.TMPDIR
  const temp = os.tmpdir()
  process.env.TMPDIR = disk // where launchWorldApp makes the profile
  try {
    const launched = await launchWorldApp({
      preload,
      ...(tempToo ? {} : { env: { TMPDIR: temp } }),
      seed: (dir) => {
        const file = path.join(dir, 'session.json')
        const session = JSON.parse(fs.readFileSync(file, 'utf8')) as object
        fs.writeFileSync(file, JSON.stringify({ ...session, workspaces: [{ id: 'w1', name: 'Kept', terminals: [] }] }))
      },
    })
    app = launched.app
    page = launched.page
    profile = launched.userDataDir
  } finally {
    if (tmp === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = tmp
  }
}

test.afterEach(async () => {
  await quitApp(app)
  app = null
  try { if (disk) execFileSync('sudo', ['umount', '-l', disk]) } catch { /* the runner is thrown away */ }
  removeDirs([project, work])
})

const free = (): number => { const s = fs.statfsSync(disk); return s.bavail * s.bsize }
const filler = () => path.join(disk, 'filler')
/** Every byte taken, and taken again when the app lets some go. */
const fill = (): void => {
  const fd = fs.openSync(filler(), 'a')
  try {
    for (const size of [1 << 20, 4096]) {
      try { for (;;) fs.writeSync(fd, Buffer.alloc(size)) } catch { /* no room for one more of this size */ }
    }
  } finally { fs.closeSync(fd) }
}

/** The app's own files (Chromium's have no .json name), and whether each reads. */
const files = (): Map<string, boolean> => new Map(
  fs.readdirSync(profile, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.json')).map((f) => {
    try { JSON.parse(fs.readFileSync(path.join(profile, f), 'utf8')); return [f, true] } catch { return [f, false] }
  }))
const workspaces = (): string[] => (JSON.parse(fs.readFileSync(path.join(profile, 'session.json'), 'utf8')) as { workspaces: Array<{ name: string }> }).workspaces.map((w) => w.name)

/** Runs in either process: the longest its thread stood still. */
const watch = (): void => {
  const s = ((globalThis as unknown as { __still: { last: number; worst: number } }).__still = { last: Date.now(), worst: 0 })
  // The window's frames too: its thread can go on while nothing is drawn.
  const g = globalThis as unknown as { __frames: number; requestAnimationFrame?(f: () => void): void }
  g.__frames = 0
  const frame = (): void => { g.__frames++; g.requestAnimationFrame?.(frame) }
  g.requestAnimationFrame?.(frame)
  setInterval(() => { const now = Date.now(); s.worst = Math.max(s.worst, now - s.last - 20); s.last = now }, 20)
}
const worst = (): number => (globalThis as unknown as { __still: { worst: number } }).__still.worst

const newest = () => page.evaluate(() => (window as unknown as { __termpolis_test_state(): { terminals: Array<{ id: string }> } }).__termpolis_test_state().terminals.at(-1)?.id ?? '')
const buffer = (id: string) => page.evaluate((t) =>
  (window as unknown as { termpolis: { readTerminalBuffer(id: string): Promise<unknown> } }).termpolis.readTerminalBuffer(t).then((r) => JSON.stringify(r)), id)
/** The newest terminal is the one on screen. */
async function terminalAnswers(n: number): Promise<void> {
  const id = await newest()
  await page.locator(`[data-terminal-id="${id}"] .xterm-helper-textarea`).focus()
  await page.keyboard.type(`echo answer-$((${n} * 1000 + 7))\n`)
  await expect.poll(() => buffer(id), { message: `the terminal answers (${n})`, timeout: 30_000 }).toContain(`answer-${n * 1000 + 7}`)
}
async function layOutAgain(): Promise<void> {
  await (await toolbarControl(page, 'world-relayout')).click()
  await page.getByTestId('world-relayout-go').click()
  await expect(await toolbarControl(page, 'world-relayout'), 'the map is laid out').toBeEnabled({ timeout: 60_000 })
  await page.keyboard.press('Escape')
}

/** Frames drawn in 4 s. None is a window that shows nothing new, whatever its thread does. */
const frames = () => page.evaluate(() => new Promise<number>((done) => {
  const g = globalThis as unknown as { __frames: number }
  const from = g.__frames
  setTimeout(() => done(g.__frames - from), 4_000)
}))

for (const tempToo of [false, true]) test(`the disk ${tempToo ? 'and the temp folder on it fill' : 'fills'} up: nothing freezes and nothing saved is lost`, async () => {
  test.setTimeout(900_000)
  await start(tempToo)
  await createTerminal(page, 'First', project)
  await paletteType(page, 'Open Lumopolis')
  await page.keyboard.press('Enter')
  await expectPaneOpens(page)
  await expect(page.locator('[data-testid="world-canvas-host"] canvas')).toBeVisible({ timeout: 120_000 })
  await layOutAgain()
  await terminalAnswers(1)
  await expect.poll(workspaces, { timeout: 20_000 }).toEqual(['Kept'])
  const main = app as ElectronApplication
  expect(await main.evaluate(({ app: a }) => a.commandLine.hasSwitch('disable-dev-shm-usage'))).toBe(false)
  await main.evaluate(watch)
  await page.evaluate(watch)
  const before = files()
  console.log(`[full disk] ${before.size} files, ${Math.round(free() / 1e6)} MB free before`)

  for (let round = 2; round <= 7; round++) {
    fill()
    expect(free(), 'the disk is full').toBeLessThan(64 * 1024)
    await terminalAnswers(round)
    const drawn = await frames()
    console.log(`[full disk] round ${round}: ${drawn} frames in 4 s`)
    expect(drawn, 'the window goes on drawing').toBeGreaterThan(0)
    // A terminal more or less is a session to save.
    if (round < 5) await createTerminal(page, `Terminal ${round}`, project)
    await layOutAgain()
    console.log(`[full disk] round ${round}: the map's pane says ${JSON.stringify((await page.getByTestId('world-view').innerText()).replace(/\s+/g, ' ').slice(0, 300))}`)
  }
  const after = files()
  const lost = [...before].filter(([f, read]) => read && after.get(f) !== true).map(([f]) => f)
  const broken = [...after].filter(([f, read]) => !read && !before.has(f)).map(([f]) => f)
  console.log(`[full disk] lost: ${lost.join(', ') || 'none'}; new and unreadable: ${broken.join(', ') || 'none'}`)
  const still = { window: await page.evaluate(worst), main: await main.evaluate(worst) }
  console.log(`[full disk] stood still at most: window ${still.window} ms, main ${still.main} ms`)
  expect.soft(lost, 'files that read before the disk filled up').toEqual([])
  expect.soft(workspaces()).toEqual(['Kept'])
  expect.soft(Math.max(still.window, still.main), 'the longest either stood still').toBeLessThan(MAX_GAP_MS)

  fs.rmSync(filler())
  await createTerminal(page, 'With room again', project)
  await expect.poll(() => fs.readFileSync(path.join(profile, 'session.json'), 'utf8'), { message: 'it saves again', timeout: 20_000 }).toContain('With room again')
  await layOutAgain()

  fill()
  app = null
  await quitApp(main)
  expect(workspaces(), 'after quitting on a full disk').toEqual(['Kept'])
})
