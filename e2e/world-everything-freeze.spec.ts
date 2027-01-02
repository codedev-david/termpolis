/**
 * Everything a person does in the app, with Lumopolis, voice and hand control all running, and nothing may freeze.
 *
 * e2e/world-voice-freeze.spec.ts proves the one freeze of 2.0.0-rc.10. This one looks for the next: David found each of them by using
 * the app (2026-12-23), so this uses it for him. A fake microphone says "Hey Lumo", asks something and goes quiet, again and again; a
 * fake camera shows a hand turning, choosing and lifting the map; and meanwhile every action in ACTIONS is done.
 *
 * The profile has months of history (e2e/helpers/monthsOfHistory.ts), which the memory takes in meanwhile.
 *
 * One test, so all of it happens in one run of the app:
 *   1. The map opens, "Hey Lumo" listens and the hand is tracked.
 *   2. With nobody touching the mouse, the gestures move the map and a conversation starts by itself.
 *   3. Every action once, in order. One that cannot be done fails here, by name.
 *   4. Actions at random (SEED) for RANDOM_MS.
 *   5. The same with every processor kept busy by something else, as during a build.
 *   6. The same while the computer's memory fills up little by little and stays nearly full; then freed, and filled as fast as it
 *      goes. The limit is the same as ever, but every program waits for the computer then, so only the time Termpolis itself worked
 *      counts (e2e/helpers/judgedStop.ts). On Windows the app's memory is kept off the disk (src/main/keepInMemory.ts).
 *   7. Everything off: the camera, the microphone and the models' processes are let go.
 *   8. The verdict: how long the window, its drawing and the main process ever stood still, and during which action; no crash.
 *      Memory and how busy the computer was are printed.
 *
 * Nothing leaves the machine: transcription is answered here, the agent is e2e/mocks/mock-claude.cjs, and system dialogs are answered.
 * With the answer model downloaded (scripts/download-brain-model.sh) answers come from it; else a placeholder stands in for the file.
 */
import { test, expect, type CDPSession, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { AWS_PROFILE, AWS_STACK, AZ_GROUP, AZ_SUBSCRIPTION, installStandInAws, installStandInAz } from './helpers/standInCloud'
import { watchFlatOut } from './helpers/flatOut'
import { judgedMs, type Stretch, type Work } from './helpers/judgedStop'
import { dismissOverlays, e2eShimEnv, ensureE2eBuild, installMockClaude, quitApp } from './helpers/launch'
import { BIG_AREAS, bigFiles, createTerminal, expectPaneOpens, launchWorldApp, makeRepo, paletteType, removeDirs } from './helpers/world'
import { closeMore, toolbarControl as toolbarOnce } from './helpers/worldToolbar'
import { seedMonthsOfHistory } from './helpers/monthsOfHistory'
import { attachRendererLogOnFailure, mainLog, rendererLog } from './helpers/rendererLog'
import { titled } from './helpers/titled'
import { MODEL } from '../src/shared/brain/config'
import type { BrainStatus } from '../src/shared/brain/protocol'

attachRendererLogOnFailure()

/** The longest either process may stand still: Windows writes "Not Responding" on a window after 5 s. */
const MAX_GAP_MS = 4_000
/** Gaps shorter than this are not written down. */
const NOTED_MS = 250
const RANDOM_MS = 150_000
const BUSY_MS = 60_000
/** What the memory filler leaves free. */
const LEFT_FREE = 1_000_000_000
/** The memory counts as full from this much before that, until this long after it is given back: what went to disk is still read back then. */
const NEARLY_FULL = 1_000_000_000
const READ_BACK_MS = 15_000
/** The little by little of part 6: 128 MB this often. */
const FILL_EVERY_MS = 500
const SEED = Number(process.env.TERMPOLIS_E2E_SEED ?? 20261223)
const PER_AREA = 14
/** More files, for a project the size of a company's (the soak's `files`). */
const MORE_FILES = Number(process.env.TERMPOLIS_E2E_FILES || 0)
/** The most the map draws: src/main/world/group.ts folds the rest together. */
const BUILDINGS = 60
const QUESTIONS = ['How does it fit together?', 'What does billing do?', 'Show me the search district.', 'What depends on core?']
const FIXTURES = path.resolve('tests', 'fixtures')

let app: ElectronApplication
let page: Page
let project: string
let userDataDir: string
let work: string
let madeModel: string | undefined
let madeDir: string | undefined
let buildingIds: string[] = []
const crashes: string[] = []
const busy: ChildProcess[] = []

/** bigFiles, with every file also importing its namesake in each other folder: a line between nearly every two parts. */
function denseFiles(): Record<string, string> {
  const files = bigFiles(PER_AREA)
  for (const area of BIG_AREAS) {
    for (let i = 0; i < PER_AREA; i++) {
      const cross = BIG_AREAS.filter((o) => o !== area).map((o) => `import { f${i} as ${o}${i} } from '../${o}/m${i}'\n`).join('')
      files[`src/${area}/m${i}.ts`] = cross + files[`src/${area}/m${i}.ts`]
    }
  }
  for (let i = 0; i < MORE_FILES; i++) {
    // Forty folders of ten each; a file uses one before it in its folder and one of another folder.
    const near = i >= 400 ? `import { a as near } from './m${i - 400}'\n` : ''
    const far = i >= 400 ? `import { a as far } from '../../g${(i * 7) % 40}/s${Math.floor(((i * 7) % 400) / 40)}/m${(i * 7) % 400}'\n` : ''
    const body = Array.from({ length: 8 }, (_, k) => `export function ${'abcdefgh'[k]}(x: number): number {\n  const y = x * ${k + 1} + ${i}\n  return y > 10 ? y - ${k} : y\n}\n`).join('')
    files[`packages/g${i % 40}/s${Math.floor((i % 400) / 40)}/m${i}.ts`] = `${near}${far}${body}export const all = [${near ? 'near, far, ' : ''}a, b]\n`
  }
  return files
}

/**
 * Runs in a node of its own: takes memory, with random bytes so it cannot be compressed away, until little is left. A Mac
 * keeps what it calls free near nothing, so there it is the share it could give out (what its own memory pressure goes by).
 * That is read once: a Mac makes room by moving memory to disk, so asked again it always has more to give, until the filler
 * holds as much as the whole computer has. Windows and Linux end up with the same: what was free, less `left`.
 */
const fill = (left: number, everyMs: number, nearly: number): void => {
  const held: Buffer[] = []
  const all = require('os').totalmem()
  const free = () => process.platform === 'darwin'
    ? Number(require('child_process').execFileSync('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_level'])) / 100 * all
    : require('os').freemem()
  const most = process.platform === 'darwin' ? free() - left : Infinity
  let near = false
  const more = () => {
    if (!near && (free() < left + nearly || held.length * 134_217_728 > most - nearly)) {
      near = true
      console.log(`nearly full at ${Date.now()}`)
    }
    if (free() > left && held.length * 134_217_728 < most) {
      held.push(require('crypto').randomFillSync(Buffer.allocUnsafe(134_217_728)))
      setTimeout(more, everyMs)
    } else {
      console.log(`took ${held.length * 128} MB, ${Math.round(free() / 1_048_576)} left`)
      setInterval(() => held.length, 60_000)
    }
  }
  more()
}

/** The fake microphone: "Hey Lumo", someone talking, then quiet long enough to be answered. Chromium plays it round and round. */
function writeSpeech(to: string): void {
  const pcm = (name: string) => fs.readFileSync(path.join(FIXTURES, 'wake', name)).subarray(44)
  const quiet = (seconds: number) => Buffer.alloc(seconds * 32_000)
  const data = Buffer.concat([pcm('hey-lumo.wav'), pcm('not-hey-lumo-1.wav'), quiet(25)])
  const header = Buffer.from(fs.readFileSync(path.join(FIXTURES, 'wake', 'hey-lumo.wav')).subarray(0, 44))
  header.writeUInt32LE(36 + data.length, 4)
  header.writeUInt32LE(data.length, 40)
  fs.writeFileSync(to, Buffer.concat([header, data]))
}

/** The fake camera: tests/fixtures/hand/hands.mjpeg with each picture three times (Chromium plays 30 a second). */
function writeHands(to: string): void {
  const all = fs.readFileSync(path.join(FIXTURES, 'hand', 'hands.mjpeg'))
  const out: Buffer[] = []
  for (let from = 0; from < all.length;) {
    const next = all.indexOf(Buffer.from([0xff, 0xd8, 0xff]), from + 3)
    const frame = all.subarray(from, next === -1 ? all.length : next)
    out.push(frame, frame, frame)
    from += frame.length
  }
  fs.writeFileSync(to, Buffer.concat(out))
}

/** Where brainFiles.ts looks for it in an app started from its main file: beside that file, not in the checkout. */
function installModel(): boolean {
  const real = path.resolve('resources', 'models', 'brain', MODEL.dir, MODEL.file)
  const file = path.resolve('out', 'main', 'resources', 'models', 'brain', MODEL.dir, MODEL.file)
  madeDir = fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.rmSync(file, { force: true })
  madeModel = file
  if (fs.existsSync(real)) fs.linkSync(real, file)
  else fs.writeFileSync(file, 'not a model: e2e/world-everything-freeze.spec.ts')
  return fs.existsSync(real)
}
let realModel = false

/** With the real model there, it ran without a fault and wrote answers: else a run would say nothing about the app with the
 *  model loaded. On a runner kept fully busy an answer can take longer than the app waits, and the plain one is shown then. */
async function modelRan(): Promise<void> {
  const { state, reason, counters } = await page.evaluate(async () => (await (window as unknown as { termpolis: { brainStatus(): Promise<{ data: BrainStatus }> } }).termpolis.brainStatus()).data)
  const most = Math.max(0, ...memory.map((m) => m.processes['termpolis-brain'] ?? 0))
  console.log(`[everything] answers: the model is ${state}${reason ? ` (${reason})` : ''}, took up to ${most} MB; ${JSON.stringify(counters)}`)
  if (!realModel) return
  expect(most, 'the answer model ran').toBeGreaterThan(0)
  expect(counters.fallbacks.error ?? 0, 'faults of the answer model').toBe(0)
  expect(counters.model + (counters.fallbacks.timeout ?? 0), 'answers the model worked on').toBeGreaterThan(0)
}

// ---- What is measured ----

interface Gap { at: number; ms: number }
/** `frames`: the times nothing was drawn while the window was in view (a thread can be free and the window still stand still). */
interface Sampler { last: number; ticks: number; gaps: Gap[]; states: string[]; drawn: number; draws: number; frames: Gap[]; slow: Slow[] }
/**
 * A frame of a second or more: the ms before it was drawn, in the app's drawing code, and in layout and paint; then the scripts
 * in it (`paused` is waiting for another process, `layout` is layout a script forced).
 */
interface Slow extends Gap { scripts: string[] }
interface FrameEntry extends PerformanceEntry { renderStart: number; styleAndLayoutStart: number; scripts: Array<{ invoker: string; sourceFunctionName: string; sourceURL: string; sourceCharPosition: number; duration: number; pauseDuration: number; forcedStyleAndLayoutDuration: number }> }
interface Done { name: string; from: number; to: number; error?: string }
interface Memory { at: number; total: number; processes: Record<string, number>; cpu: Record<string, number>; busy: number; free: number; view: string }
/** When the samplers started. */
let began = 0
const done: Done[] = []
const memory: Memory[] = []
/** The app's own processes, as last measured. */
let appPids: number[] = []
/** What the app started must rest again: once in thirty Mac runs something outside the app took a whole processor for 50 minutes (2026-12-31). */
const flatOut = watchFlatOut(() => appPids)
/** Programs the app started that never rested. What the computer does itself is only written down. */
const neverRested = (): string[] => {
  for (const p of flatOut.found()) console.log(`[everything] ran flat out, ${p.ours ? 'started by the app' : 'not the app\'s'}: ${p.text}`)
  return flatOut.found().filter((p) => p.ours).map((p) => `never rested: ${p.text}`)
}

/** Runs in either process: notes every time the thread did nothing else for longer than `noted`. */
const sample = (noted: number): void => {
  const g = globalThis as unknown as { __still: Sampler; document?: Document; requestAnimationFrame?(f: () => void): void }
  const s: Sampler = (g.__still = { last: Date.now(), ticks: 0, gaps: [], states: [], drawn: 0, draws: 0, frames: [], slow: [] })
  const draw = () => {
    const now = Date.now()
    if (s.drawn > 0 && now - s.drawn > noted) s.frames.push({ at: now, ms: now - s.drawn })
    s.drawn = now
    s.draws++
    g.requestAnimationFrame?.(draw)
  }
  g.requestAnimationFrame?.(draw)
  if (g.document) {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as FrameEntry[]) {
        if (e.duration < 1_000) continue
        const scripts = [...e.scripts].sort((a, b) => b.duration - a.duration).slice(0, 3)
          .map((x) => `${x.invoker} ${x.sourceFunctionName} ${x.sourceURL.split('/').pop()}:${x.sourceCharPosition} ${Math.round(x.duration)} ms (paused ${Math.round(x.pauseDuration)}, layout ${Math.round(x.forcedStyleAndLayoutDuration)})`)
        const end = e.startTime + e.duration
        const layout = e.styleAndLayoutStart || end
        const drawing = e.renderStart || layout
        const parts = `before ${Math.round(drawing - e.startTime)}, drawing ${Math.round(layout - drawing)}, layout and paint ${Math.round(end - layout)}`
        s.slow.push({ at: Math.round(performance.timeOrigin + end), ms: Math.round(e.duration), scripts: [parts, ...scripts] })
      }
    }).observe({ type: 'long-animation-frame' })
  }
  // A window out of view draws nothing, and need not: counting starts again when it is back.
  g.document?.addEventListener('visibilitychange', () => { s.drawn = g.document?.visibilityState === 'visible' ? Date.now() : 0 })
  setInterval(() => {
    const now = Date.now()
    if (now - s.last - 20 > noted) s.gaps.push({ at: now, ms: now - s.last - 20 })
    s.last = now
    s.ticks++
    const said = g.document?.querySelector('[data-testid="world-hand-state"]')?.textContent
    if (said && !s.states.includes(said)) s.states.push(said)
  }, 20)
}
const read = (): Sampler => {
  const s = (globalThis as unknown as { __still: Sampler }).__still
  const now = Date.now()
  return { ...s, gaps: [...s.gaps, { at: now, ms: now - s.last }], frames: s.drawn > 0 ? [...s.frames, { at: now, ms: now - s.drawn }] : s.frames }
}

const during = (gap: Gap): string => done.filter((d) => d.from <= gap.at && d.to + 1_000 >= gap.at - gap.ms).map((d) => d.name).join(' + ') || `(between actions, ${Math.round((gap.at - gap.ms - began) / 1000)} s after the start)`

/**
 * Playwright calls nearly any lost reply "context was destroyed", and a busy computer can lose two in a row. Asked again
 * for a few seconds, a main process that is really gone still fails.
 */
async function sure<T>(ask: () => Promise<T>): Promise<T> {
  for (let left = 5; ; left--) {
    try {
      return await ask()
    } catch (e) {
      if (left === 0 || !/context was destroyed/.test((e as Error).message)) throw e
      console.log(`[everything] a reply was lost, asked again (${left} left)`)
      await new Promise((r) => setTimeout(r, 500))
    }
  }
}

/** Every processor's time so far: idle, and in all. */
function clocks(): { idle: number; all: number; disk: number; stolen: number } {
  const now = { idle: 0, all: 0, disk: 0, stolen: 0 }
  for (const { times } of os.cpus()) {
    now.idle += times.idle
    now.all += Object.values(times).reduce((a, b) => a + b, 0)
  }
  // Linux counts these apart, in hundredths of a second, and Node leaves them out: waiting for the disk, and held back by
  // the machine a virtual computer runs on. The first is what a full memory does to a real computer, the second is not.
  if (process.platform === 'linux') {
    const cpu = fs.readFileSync('/proc/stat', 'utf8').split('\n')[0].split(/\s+/).slice(1).map(Number)
    now.disk = cpu[4] * 10
    now.stolen = cpu[7] * 10
  }
  return now
}
/** The same four times a second, to tell an app that held its window from a rented computer that stood still itself. */
const ticked: Array<{ at: number } & ReturnType<typeof clocks>> = []
/** During a gap: how much of its time the computer was given (a virtual one can be paused), and how much of that it was busy. */
function computerDuring(g: Gap): string {
  const a = ticked.filter((t) => t.at <= g.at - g.ms).at(-1)
  const b = ticked.find((t) => t.at >= g.at) ?? ticked.at(-1)
  if (!a || !b || b.at <= a.at) return ''
  const all = b.all - a.all
  const share = (ms: number): number => Math.round(100 * ms / ((b.at - a.at) * os.cpus().length))
  const lost = process.platform === 'linux' ? `, waited for the disk ${share(b.disk - a.disk)}%, held back ${share(b.stolen - a.stolen)}%` : ''
  return `; computer ran ${share(all)}% of the time, ${Math.round(100 * (1 - (b.idle - a.idle) / Math.max(1, all)))}% busy${lost}`
}
/** When the memory was full: from the filler's first sign of it until what went to disk was read back. */
const memoryFull: Stretch[] = []
/** In main, four times a second: the processor time main and the window have used so far. */
const watchWork = () => app.evaluate(({ app: a, BrowserWindow }) => {
  const worked: Work[] = ((globalThis as unknown as { __worked: Work[] }).__worked = [])
  setInterval(() => {
    const all = a.getAppMetrics()
    const used = (pid?: number) => all.find((m) => m.pid === pid)?.cpu.cumulativeCPUUsage ?? null
    worked.push({ at: Date.now(), main: used(process.pid), window: used(BrowserWindow.getAllWindows()[0]?.webContents.getOSProcessId()) })
  }, 250)
})
let clock = { idle: 0, all: 0 }
let used: { at: number; sec: Record<number, number> } = { at: 0, sec: {} }
/** Memory (MB) and processor use (% of the computer's, since the last time) of each process, and how busy the computer was (%). */
async function measure(): Promise<Memory> {
  const ask = () => app.evaluate(({ app: a, BrowserWindow }) => {
    const processes: Record<string, number> = {}
    // Not percentCPUUsage: that is since anyone last asked, and watchWork asks all the time.
    const ran: Array<{ pid: number; name: string; sec: number }> = []
    for (const m of a.getAppMetrics()) {
      const name = m.name ?? m.serviceName ?? m.type
      processes[name] = (processes[name] ?? 0) + Math.round(m.memory.workingSetSize / 1024)
      ran.push({ pid: m.pid, name, sec: m.cpu.cumulativeCPUUsage ?? 0 })
    }
    const w = BrowserWindow.getAllWindows()[0]
    return { processes, ran, at: Date.now(), view: [w.isVisible() ? '' : 'not shown', w.isMinimized() ? 'minimized' : '', w.isFocused() ? '' : 'no focus'].filter(Boolean).join(', ') }
  })
  const { processes, ran, at, view } = await sure(ask)
  appPids = ran.map((p) => p.pid)
  const cpu: Record<string, number> = {}
  for (const p of ran) cpu[p.name] = (cpu[p.name] ?? 0) + Math.round(100_000 * Math.max(0, p.sec - (used.sec[p.pid] ?? 0)) / (Math.max(1, at - used.at) * os.cpus().length))
  used = { at, sec: Object.fromEntries(ran.map((p) => [p.pid, p.sec])) }
  const now = clocks()
  const busyShare = Math.round(100 * (1 - (now.idle - clock.idle) / Math.max(1, now.all - clock.all)))
  clock = now
  const m = { at: Date.now(), total: Object.values(processes).reduce((a, b) => a + b, 0), processes, cpu, busy: busyShare, free: Math.round(os.freemem() / 1_048_576), view }
  memory.push(m)
  return m
}
const load = (m: Memory): string => `computer ${m.busy}% busy, ${m.free} MB free; ${Object.entries(m.cpu).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${k} ${v}%`).join(', ')}${m.view && ` (window ${m.view})`}`

// ---- What a person does ----

const byId = (id: string): Locator => page.getByTestId(id)
const ask = () => byId('world-ask')
const canvas = () => page.locator('[data-testid="world-canvas-host"] canvas')
const press = async (keys: string) => {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press(keys)
}

async function palette(text: string): Promise<void> {
  await paletteType(page, text)
  await page.keyboard.press('Enter')
  await expect(page.getByPlaceholder('Type a command...'), `the palette took "${text}"`).toHaveCount(0, { timeout: 20_000 })
}

/** A toolbar control. Once more when More shut again meanwhile: a hand choosing a building is a press outside the menu. */
async function toolbarControl(p: Page, testid: string): Promise<Locator> {
  try {
    return await toolbarOnce(p, testid)
  } catch (e) {
    console.log(`[everything] More shut before ${testid} was reached: ${short(e)}`)
    return toolbarOnce(p, testid)
  }
}

const settingsButton = () => page.getByRole('button', { name: 'Settings', exact: true }).first()
const settingsTabs = () => page.locator('[data-testid^="settings-tab-"]')

/** Back to the map with nothing in front of it. */
async function home(): Promise<void> {
  await dismissOverlays(page)
  if (await settingsTabs().first().isVisible()) {
    await settingsButton().click()
    await expect(settingsTabs()).toHaveCount(0)
  }
  if (!(await byId('world-view').isVisible())) {
    await press('ControlOrMeta+Shift+R')
    await expectPaneOpens(page)
  }
  await closeMore(page)
}

/** Ends a conversation that is going, so the chat box is free. */
async function hush(): Promise<void> {
  if (await byId('world-ask-talk').getAttribute('aria-pressed') === 'true') await byId('world-ask-talk').click()
}

/** Leaves everything alone for a while and says what that costs: how often the window is drawn, and who is busy. */
async function leftAlone(what: string): Promise<void> {
  await measure()
  const { draws } = await page.evaluate(read)
  const from = Date.now()
  await page.waitForTimeout(15_000)
  const now = await page.evaluate(read)
  console.log(`[everything] left alone, ${what}: ${((now.draws - draws) * 1000 / (Date.now() - from)).toFixed(1)} frames a second, ${load(await measure())}`)
}

async function handsOn(): Promise<void> {
  const hand = byId('world-hand')
  if (await hand.getAttribute('aria-checked') !== 'true') await hand.click()
  await expect(byId('world-hand-state').or(byId('world-hand-error')).first()).toBeVisible({ timeout: 140_000 })
}

/** Opens a panel with its shortcut, looks at it, and shuts it the same way or with Escape. `shows`: what only that panel has. */
/** `typed` goes into the panel's box: one letter matches nearly all of the history. */
const panel = (keys: string, shows: () => Locator, shut = keys, typed = '') => async (): Promise<void> => {
  await press(keys)
  await expect(shows()).toBeVisible()
  if (typed) await shows().fill(typed)
  await page.waitForTimeout(1_500)
  await page.keyboard.press(shut)
  await expect(shows()).toHaveCount(0)
}
const button = (name: string) => () => page.getByRole('button', { name, exact: true })
const hint = (text: string | RegExp) => () => page.getByPlaceholder(text)
const heading = (name: string) => () => page.getByRole('heading', { name, exact: true })

const toggle = (testid: string) => async (): Promise<void> => {
  for (let i = 0; i < 2; i++) {
    await (await toolbarControl(page, testid)).click()
    await page.waitForTimeout(700)
  }
}

const everyOption = (testid: string) => async (): Promise<void> => {
  const select = await toolbarControl(page, testid)
  const first = await select.inputValue()
  const values = await select.locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value))
  for (const v of [...values.filter((x) => x !== first), first]) {
    await (await toolbarControl(page, testid)).selectOption(v)
    await page.waitForTimeout(1_200)
  }
}

const settingsTab = (tab: string) => async (): Promise<void> => {
  if (!(await byId(`settings-tab-${tab}`).isVisible())) await settingsButton().click()
  await byId(`settings-tab-${tab}`).click()
  await page.waitForTimeout(1_000)
}

async function inTerminal(line: string): Promise<void> {
  await page.locator('.xterm-helper-textarea:visible, .xterm-screen:visible').first().click({ force: true })
  await page.keyboard.type(line, { delay: 15 })
  await page.keyboard.press('Enter')
}

const terminals = () => page.evaluate(() => ((window as unknown as { __termpolis_test_state?(): { terminals?: unknown[] } }).__termpolis_test_state?.().terminals ?? []).length)

/** Turns one cloud on if it is off, then reads it: again where it read last, or chosen afresh. */
async function readCloud(cloud: 'azure' | 'aws', account: string, group: string): Promise<void> {
  await (await toolbarControl(page, 'world-cloud')).click()
  await byId(`world-cloud-tab-${cloud}`).click()
  const turnOn = byId('world-cloud-on')
  const refresh = byId('world-cloud-refresh')
  const choose = byId('world-cloud-choose')
  await expect(turnOn.or(choose)).toBeVisible()
  if (await turnOn.isVisible()) await turnOn.click()
  await expect(choose).toBeVisible()
  if (await refresh.isVisible()) await refresh.click()
  else {
    await choose.click()
    await byId('world-cloud-account').selectOption(account, { timeout: 60_000 })
    await byId('world-cloud-menu').getByLabel(group).check({ timeout: 60_000 })
    await byId('world-cloud-read').click()
  }
  await expect(refresh).toBeVisible({ timeout: 120_000 })
  await expect(byId('world-cloud-menu')).toContainText('As of')
  await byId('world-cloud-go').first().click()
  await expect(byId('world-cloud-menu')).toHaveCount(0)
}
const ACTIONS: Record<string, () => Promise<void>> = {
  'map: turn it with the mouse': async () => {
    const b = await canvas().boundingBox()
    if (!b) throw new Error('no canvas')
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
    await page.mouse.down()
    for (let i = 1; i <= 30; i++) await page.mouse.move(b.x + b.width / 2 + i * 6, b.y + b.height / 2 + Math.sin(i / 4) * 40)
    await page.mouse.up()
  },
  'map: zoom with the wheel': async () => {
    const b = await canvas().boundingBox()
    if (!b) throw new Error('no canvas')
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
    for (const d of [-300, -300, -300, 300, 300, 300]) { await page.mouse.wheel(0, d); await page.waitForTimeout(120) }
  },
  'map: choose buildings': async () => {
    for (let i = 0; i < 4; i++) {
      const id = buildingIds[(done.length * 7 + i * 13) % buildingIds.length]
      await page.evaluate((b) => (window as unknown as { __termpolis_world?: { apply(a: unknown): Promise<void> } }).__termpolis_world?.apply({ type: 'focus', ids: [b] }), id)
      await page.waitForTimeout(600)
    }
  },
  'map: labels': toggle('world-layer-labels'),
  'map: processes': toggle('world-layer-processes'),
  'map: line labels': toggle('world-layer-allLineLabels'),
  'map: planned': toggle('world-layer-planned'),
  'map: every theme': everyOption('world-theme'),
  'map: every quality': everyOption('world-quality'),
  'map: bottlenecks': async () => {
    const list = await toolbarControl(page, 'world-bottlenecks')
    if (await list.isDisabled()) return
    await list.click()
    await expect(byId('world-bottlenecks-menu')).toBeVisible()
    await page.waitForTimeout(600)
    await press('Escape')
    await expect(byId('world-bottlenecks-menu')).toHaveCount(0)
  },
  'map: read Azure': () => readCloud('azure', AZ_SUBSCRIPTION.id, AZ_GROUP),
  'map: read AWS': () => readCloud('aws', AWS_PROFILE, `${AWS_STACK} (stack)`),
  'map: a tour': async () => {
    const tours = await toolbarControl(page, 'world-tours')
    if (await tours.isDisabled()) return
    await tours.selectOption({ index: 1 })
    await page.waitForTimeout(6_000)
    await press('Escape')
  },
  'map: 2D and back': async () => {
    await toggle('world-map2d')()
    await expect(canvas()).toBeVisible({ timeout: 60_000 })
    await handsOn()
  },
  'map: a saved view': async () => {
    await (await toolbarControl(page, 'world-bookmarks')).click()
    await byId('world-bookmark-name').fill(`View ${done.length}`)
    await byId('world-bookmark-save').click()
    if (!(await byId('world-bookmark-go').first().isVisible())) await byId('world-bookmarks').click()
    await byId('world-bookmark-go').first().click()
    if (!(await byId('world-bookmark-remove').first().isVisible())) await byId('world-bookmarks').click()
    await byId('world-bookmark-remove').first().click()
    // Shut as a person would: in a narrow pane the list covers Export, which the next action may want.
    await page.keyboard.press('Escape')
    await expect(byId('world-bookmarks-menu')).toHaveCount(0)
  },
  'map: reset the view': async () => { await (await toolbarControl(page, 'world-reset')).click() },
  'map: lay it out again': async () => {
    await (await toolbarControl(page, 'world-relayout')).click()
    await byId('world-relayout-go').click()
    await page.waitForTimeout(5_000)
  },
  'map: the export window': async () => {
    await byId('world-export').click()
    await byId('world-export-world').click()
    await expect(byId('world-export-dialog')).toBeVisible()
    await page.waitForTimeout(4_000)
    await page.keyboard.press('Escape')
  },
  'map: the document window': async () => {
    await byId('world-export').click()
    await byId('world-export-document').click()
    await expect(byId('world-document-dialog')).toBeVisible()
    await page.waitForTimeout(1_500)
    await page.keyboard.press('Escape')
  },
  'map: close and open': async () => {
    await press('ControlOrMeta+Shift+R')
    await expect(byId('world-view')).toHaveCount(0)
    await press('ControlOrMeta+Shift+R')
    await expectPaneOpens(page)
    await expect(canvas()).toBeVisible({ timeout: 90_000 })
    await handsOn()
  },
  'hands: off and on': async () => {
    await handsOn()
    if (await byId('world-hand-error').count() > 0) return
    await byId('world-hand').click()
    await expect(byId('world-hand')).toHaveAttribute('aria-checked', 'false')
    await handsOn()
  },
  'voice: ask in writing': async () => {
    await hush()
    const box = ask().locator('input').first()
    await expect(box).toBeEnabled({ timeout: 60_000 })
    await box.fill('What does the billing part do?')
    await box.press('Enter')
    await expect(byId('world-ask-thinking').or(byId('world-ask-answerer')).first()).toBeVisible({ timeout: 60_000 })
    // To the end: what comes next would put the question away before the model has said a word.
    await expect(byId('world-ask-answerer')).toBeVisible({ timeout: 60_000 })
  },
  'voice: ask by microphone': async () => {
    await hush()
    const mic = ask().getByRole('button', { name: 'Ask by voice' })
    await expect(mic).toBeEnabled({ timeout: 60_000 })
    await mic.hover()
    await page.mouse.down()
    await page.waitForTimeout(5_000)
    await page.mouse.up()
    await page.waitForTimeout(2_000)
  },
  'voice: a conversation': async () => {
    await hush()
    await byId('world-ask-talk').click()
    await page.waitForTimeout(8_000)
    await hush()
  },
  ...Object.fromEntries(['general', 'memory', 'security', 'voice', 'keybindings', 'agents', 'shell', 'tokenSavings', 'remote', 'linked', 'agentIntegration', 'accounts', 'mcp', 'processes']
    .map((t) => [`settings: ${t}`, settingsTab(t)])),
  // No room for Settings and the map side by side: they take turns. The camera ends with the map out of sight.
  'settings: in a narrow window': async () => {
    try {
      await sure(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 700)))
      await settingsTab('voice')()
      await expect(byId('world-view')).toBeHidden()
      await press('ControlOrMeta+Shift+R')
      await expect(byId('world-view')).toBeVisible()
      await expect(settingsTabs()).toHaveCount(0)
    } finally {
      await sure(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 800)))
    }
    await handsOn()
  },
  'panel: context': panel('ControlOrMeta+Shift+E', () => page.locator(titled('Close panel (Ctrl+Shift+E)'))),
  'panel: activity': panel('ControlOrMeta+Shift+A', button('Close activity feed')),
  'panel: pins': panel('ControlOrMeta+Shift+B', () => byId('context-pins-panel')),
  'panel: changes': panel('ControlOrMeta+Shift+J', () => page.getByText(/^Changes( \(\d+\))?$/).first()),
  'panel: redundancy': panel('ControlOrMeta+Shift+D', button('Close redundancy panel')),
  'panel: efficiency': panel('ControlOrMeta+Shift+Y', button('Close efficiency panel')),
  'panel: memory': panel('ControlOrMeta+Shift+M', button('Close memory panel')),
  'panel: prompts': panel('ControlOrMeta+Shift+P', heading('Prompt Templates'), 'Escape'),
  'panel: swarm': panel('ControlOrMeta+Shift+S', heading('Swarm Dashboard'), 'Escape'),
  'panel: past conversations': panel('ControlOrMeta+Shift+I', hint('Search AI conversations...'), 'Escape', 'item'),
  'panel: command history': panel('ControlOrMeta+Shift+H', hint(/^Search command history/), 'Escape', 'e'),
  'panel: app log': panel('ControlOrMeta+Shift+O', () => page.getByRole('dialog', { name: 'Application log' }), 'Escape'),
  'app: the sidebar': async () => { await press('ControlOrMeta+b'); await page.waitForTimeout(600); await press('ControlOrMeta+b') },
  'app: tabs and split': async () => { await press('ControlOrMeta+Shift+G'); await page.waitForTimeout(1_000); await press('ControlOrMeta+Shift+G') },
  'app: resize the window': async () => {
    for (const [w, h] of [[1000, 700], [1500, 900], [1280, 800]]) {
      await sure(() => app.evaluate(({ BrowserWindow }, [x, y]) => BrowserWindow.getAllWindows()[0].setSize(x, y), [w, h]))
      await page.waitForTimeout(700)
    }
  },
  'app: save the workspace': async () => {
    const saved = page.getByRole('button', { name: /^Delete Workspace \d+$/ })
    const before = await saved.count()
    await palette('Save Workspace')
    await expect(saved).toHaveCount(before + 1)
    // Away again: every one kept is a row more in the sidebar, which would look like a leak.
    await saved.last().dispatchEvent('click')
    await expect(saved).toHaveCount(before)
  },
  'terminal: type': async () => { await inTerminal('echo the quick brown fox jumps over the lazy dog') },
  'terminal: a flood of output': async () => {
    await inTerminal(process.platform === 'win32' ? '1..20000 | % { "line $_ of a long build log" }' : 'seq 1 60000')
    await page.waitForTimeout(4_000)
  },
  'terminal: split and close': async () => {
    const before = await terminals()
    await palette('Split Right')
    await expect.poll(terminals, { timeout: 20_000 }).toBeGreaterThan(before)
    await page.waitForTimeout(1_500)
    await palette('Close Terminal')
    await expect.poll(terminals, { timeout: 20_000 }).toBe(before)
  },
  'terminal: launch Claude and close it': async () => {
    const before = await terminals()
    await palette('Launch Claude')
    await expect.poll(terminals, { timeout: 60_000 }).toBeGreaterThan(before)
    await page.waitForTimeout(6_000)
    await palette('Close Terminal')
    await expect.poll(terminals, { timeout: 20_000 }).toBe(before)
  },
}

const short = (e: unknown): string => String((e as Error).message ?? e).replace(/\u001b\[[0-9;]*m/g, '').split('\n').filter((l) => l.trim()).slice(0, 14).join(' | ').slice(0, 1_200)

async function picture(of: string): Promise<void> {
  const body = await page.screenshot({ timeout: 15_000 }).catch(() => undefined)
  if (body) await test.info().attach(`${of}.png`, { body, contentType: 'image/png' })
}

/** Does one action and puts the app back as it was. What goes wrong is written down, so the rest is still tried. */
async function act(name: string): Promise<void> {
  const entry: Done = { name, from: Date.now(), to: 0 }
  try {
    await ACTIONS[name]()
    await home()
  } catch (e) {
    entry.error = short(e)
    const focus = await page.evaluate(() => { const f = document.activeElement; return f ? `${f.tagName} ${f.getAttribute('data-testid') ?? f.getAttribute('aria-label') ?? f.className}`.slice(0, 80) : 'nothing' }).catch(() => 'unknown')
    entry.error += ` | focus on ${focus}`
    await picture(name)
    await home().catch((again: Error) => { entry.error += ` | and then: ${again.message.split('\n')[0]}` })
  }
  entry.to = Date.now()
  done.push(entry)
  console.log(`[everything] ${entry.error ? 'FAILED ' : ''}${name} ${entry.to - entry.from} ms, ${load(await measure())}${entry.error ? `: ${entry.error}` : ''}`)
}

/** mulberry32: the same order for the same SEED. */
let state = SEED
const random = (): number => {
  state = (state + 0x6d2b79f5) | 0
  let t = Math.imul(state ^ (state >>> 15), 1 | state)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

async function atRandom(ms: number): Promise<Done[]> {
  const names = Object.keys(ACTIONS)
  const first = done.length
  for (const end = Date.now() + ms; Date.now() < end;) await act(names[Math.floor(random() * names.length)])
  return done.slice(first)
}

const failed = (some: Done[]): string[] => some.filter((d) => d.error).map((d) => `${d.name}: ${d.error}`)

/**
 * Waits until the map is whole and the stand-in Claude has described every part ("Describe parts with AI"); gives the
 * parts' ids. Only a description with evidence goes to the answer model: without them the model is never asked.
 */
async function describedMap(): Promise<string[]> {
  let parts: Array<{ id: string; described: boolean }> = []
  await expect.poll(async () => {
    parts = await page.evaluate(async (root) => {
      interface Doc { buildings: Array<{ id: string; how: Array<{ evidence: unknown[] }> }> }
      const api = (window as unknown as { termpolis: { gitFindRoot(c: string): Promise<{ success: boolean; data?: string }>; worldGet(r: string): Promise<{ data?: Doc }> } }).termpolis
      const top = await api.gitFindRoot(root)
      const doc = (await api.worldGet(top.success && top.data ? top.data : root)).data
      return (doc?.buildings ?? []).map((b) => ({ id: b.id, described: b.how.some((c) => c.evidence.length > 0) }))
    }, project)
    return parts.filter((p) => p.described).length
  }, { message: 'every part of the map is described', timeout: 240_000, intervals: [1000] }).toBeGreaterThanOrEqual(BUILDINGS)
  return parts.map((p) => p.id)
}

test.beforeAll(async () => {
  // Windows writes and commits a project of 20,000 files in more than the usual two minutes.
  if (MORE_FILES > 0) test.setTimeout(900_000)
  ensureE2eBuild()
  setInterval(() => ticked.push({ at: Date.now(), ...clocks() }), 250).unref()
  project = makeRepo('everything', denseFiles())
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-everything-'))
  writeSpeech(path.join(work, 'speech.wav'))
  writeHands(path.join(work, 'hands.mjpeg'))
  realModel = installModel()
  console.log(`[everything] seed ${SEED}, ${MORE_FILES} more files, ${os.cpus().length} processors, answer model: ${realModel ? 'real' : 'placeholder'}`)
  const shims = installStandInAws(path.join(work, 'aws')).env(installStandInAz(path.join(work, 'az')).env(e2eShimEnv('world-everything')))
  const shimDir = path.join(work, 'shim')
  fs.mkdirSync(shimDir)
  installMockClaude(shimDir)
  const home = path.join(work, 'home')
  const launched = await launchWorldApp({
    ownGpu: process.platform === 'darwin',
    seed: (userData) => seedMonthsOfHistory({ home, project, userData }),
    worldSettings: { worldLabelling: true, worldAnswerLocal: true, worldWakeWord: true, worldSpeakAnswers: true, handControl: true, quality: 'auto' },
    env: { ...shims, PATH: `${shimDir}${path.delimiter}${shims.PATH}`, PSExecutionPolicyPreference: 'Bypass', MOCK_CLAUDE_WORLD_ANSWER: '1', TERMPOLIS_TEST_PROJECT_CWD: project, TERMPOLIS_TEST_AGENT_HOME: home,
      // On macOS a changed HOME also moves the login keychain.
      ...(process.platform === 'darwin' ? {} : { HOME: home, USERPROFILE: home }) },
    extraArgs: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-audio-capture=${path.join(work, 'speech.wav')}`,
      `--use-file-for-fake-video-capture=${path.join(work, 'hands.mjpeg')}`,
      '--no-sandbox',
      '--disable-features=AudioServiceSandbox',
    ],
  })
  app = launched.app
  page = launched.page
  userDataDir = launched.userDataDir
  page.setDefaultTimeout(20_000)
  console.log(`[everything] drawn by ${await page.evaluate(() => { const g = document.createElement('canvas').getContext('webgl'); const x = g?.getExtension('WEBGL_debug_renderer_info'); return g ? String(x ? g.getParameter(x.UNMASKED_RENDERER_WEBGL) : 'hidden') : 'no webgl' })}`)
  page.on('crash', () => crashes.push('the window crashed'))
  page.on('pageerror', (e) => crashes.push(`page error: ${e.message}`))
  await app.evaluate(({ app: a, dialog, shell, systemPreferences }, { questions, folder }) => {
    const g = globalThis as unknown as { fetch: typeof fetch; __asked: number; __gone: string[] }
    g.__asked = 0
    g.__gone = []
    const real = g.fetch
    g.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (!url.startsWith('https://api.groq.com/')) return real(input, init)
      return new Response(JSON.stringify({ text: questions[g.__asked++ % questions.length] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
    // A system dialog would stop everything until a person answered it.
    const d = dialog as unknown as Record<string, unknown>
    d.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
    d.showSaveDialog = async () => ({ canceled: true, filePath: '' })
    d.showMessageBox = async () => ({ response: 0, checkboxChecked: false })
    const s = shell as unknown as Record<string, unknown>
    s.openExternal = async () => undefined
    s.openPath = async () => ''
    // So would a Mac's question about the camera; the camera is a fake one.
    if (process.platform === 'darwin') (systemPreferences as unknown as Record<string, unknown>).askForMediaAccess = async () => true
    a.on('child-process-gone', (_e, x) => { if (x.reason !== 'clean-exit' && x.reason !== 'killed') g.__gone.push(`${x.name ?? x.serviceName ?? x.type}: ${x.reason} (${x.exitCode})`) })
    a.on('render-process-gone', (_e, _w, x) => g.__gone.push(`window: ${x.reason}`))
  }, { questions: QUESTIONS, folder: project })
  await app.evaluate((_e, { body, noted }) => { (new Function(`return (${body})`)() as (n: number) => void)(noted) }, { body: sample.toString(), noted: NOTED_MS })
  await page.evaluate(sample, NOTED_MS)
  await watchWork()
  await page.evaluate(watchMedia) // before the first test: what one opens is still open in the next
  await page.evaluate(() => console.info('[lumopolis] "the start" of the times below'))
  began = Date.now()
  await page.evaluate(() => (window as unknown as { termpolis: { groqSetApiKey(k: string): Promise<unknown> } }).termpolis.groqSetApiKey('gsk_e2e_dummy_not_used_for_network'))
})

test.afterAll(async () => {
  for (const c of busy) c.kill()
  await quitApp(app)
  if (madeModel) fs.rmSync(madeModel, { force: true })
  removeDirs([madeDir, project, userDataDir, work])
})

/** One part of the run. What goes wrong is written down with a picture, and the next part still runs in the same app. */
const problems: string[] = []
const part = (name: string, run: () => Promise<void>): Promise<void> => test.step(name, async () => {
  try {
    await run()
  } catch (e) {
    problems.push(`${name}: ${short(e)}`)
    console.log(`[everything] PROBLEM ${problems[problems.length - 1]}`)
    await picture(name)
  }
})

/** When the window was out of view on purpose. */
const away: Array<{ from: number; to: number }> = []

/** How long the window, its drawing and main ever stood still, and during what; and that nothing crashed. */
async function verdict(): Promise<void> {
  crashes.push(...await sure(() => app.evaluate(() => (globalThis as unknown as { __gone: string[] }).__gone)))
  problems.push(...crashes, ...neverRested())
  const main = await sure(() => app.evaluate(() => {
    const s = (globalThis as unknown as { __still: Sampler }).__still
    return { ...s, gaps: [...s.gaps, { at: Date.now(), ms: Date.now() - s.last }] }
  }))
  const win = await page.evaluate(read)
  // Out of view nothing is drawn, and need not be: such a gap counts from when the window was back.
  win.frames = win.frames.map((g) => ({ ...g, ms: Math.max(0, Math.min(g.ms, ...away.filter((w) => w.from < g.at && w.to > g.at - g.ms).map((w) => g.at - w.to))) }))
  const worked = await sure(() => app.evaluate(() => (globalThis as unknown as { __worked: Work[] }).__worked))
  const counted = (who: string, g: Gap) => judgedMs(g, who === 'main' ? 'main' : 'window', memoryFull, worked)
  const line = (who: string, g: Gap) => {
    const ms = counted(who, g)
    return `${who} stood still ${g.ms} ms${ms < g.ms ? ` (${Math.round(ms)} count, the memory was full)` : ''}: ${during(g)}${computerDuring(g)}`
  }
  const table = (who: string, gaps: Gap[]) => [...gaps].sort((a, b) => b.ms - a.ms).slice(0, 15).map((g) => `[everything] ${line(who, g)}`)
  console.log([...table('main', main.gaps), ...table('window', win.gaps), ...table('drawing', win.frames), ...[...win.slow].sort((a, b) => b.ms - a.ms).slice(0, 10).map((f) => `[everything] a frame took ${f.ms} ms: ${during(f)}; ${f.scripts.join(' | ')}`), `[everything] ${win.draws} frames drawn`].join('\n'))
  // What the map did, on the log's own clock.
  console.log(rendererLog().filter((l) => l.includes('[lumopolis]')).slice(0, 60).map((l) => `[everything] ${l}`).join('\n'))
  console.log(mainLog().filter((l) => /cleaned up after/.test(l) || Number(/skipped \d+ ([\d.]+) MB/.exec(l)?.[1] ?? 0) > 20).map((l) => `[everything] ${l}`).join('\n') || '[everything] no large conversation was read')
  if (process.platform === 'win32') {
    const logs = fs.readdirSync(userDataDir).filter((f) => f.startsWith('app.log')).map((f) => fs.readFileSync(path.join(userDataDir, f), 'utf8'))
    const kept = logs.join('\n').split('\n').filter((l) => l.includes('[memory] '))
    console.log(kept.map((l) => `[everything] ${l}`).join('\n'))
    expect(kept.join('\n'), 'Windows was asked to leave the app in memory').toMatch(/Windows keeps \d+ MB/)
  }
  const pick = memory.filter((_, i) => i % Math.ceil(memory.length / 15) === 0 || i === memory.length - 1)
  console.log(pick.map((m) => `[everything] memory ${m.total} MB: ${JSON.stringify(m.processes)}`).join('\n'))
  await test.info().attach('everything.json', { body: JSON.stringify({ seed: SEED, main, win, done, memory }, null, 1), contentType: 'application/json' })
  expect(Math.min(main.ticks, win.ticks), 'both samplers ran').toBeGreaterThan(2_000)
  const froze = [...main.gaps.map((g) => ({ ...g, who: 'main' })), ...win.gaps.map((g) => ({ ...g, who: 'window' })), ...win.frames.map((g) => ({ ...g, who: 'drawing' }))].filter((g) => counted(g.who, g) >= MAX_GAP_MS)
  problems.push(...froze.map((g) => line(g.who, g)))
  mapOpened()
}

/** Its code there, the map must show, however busy the page is (lazyPanel): it stayed on "Opening Lumopolis…" for as long as terminals were at work. */
function mapOpened(): void {
  problems.push(...rendererLog().filter((l) => /still opening after .* loaded in/.test(l)).map((l) => `the map did not open: ${l}`))
}

const freeMB = (): number => Math.round(os.freemem() / 1_048_576)
/** Random actions while the computer's memory fills up, and for BUSY_MS once it is full; then it is given back. */
async function withMemoryFull(name: string, everyMs: number): Promise<void> {
  const before = freeMB()
  const from = Date.now()
  let filledAt = 0
  const filler = spawn(process.execPath, ['-e', `(${fill.toString()})(${LEFT_FREE}, ${everyMs}, ${NEARLY_FULL})`], { stdio: ['ignore', 'pipe', 'inherit'] })
  busy.push(filler)
  const full: Stretch = { from: Infinity, to: Infinity }
  memoryFull.push(full)
  filler.stdout.on('data', (said) => {
    const near = /nearly full at (\d+)/.exec(String(said))
    if (near) full.from = Number(near[1])
    if (/took \d+ MB/.test(String(said))) filledAt = Date.now()
    console.log(`[everything] ${name}: ${String(said).trim()}`)
  })
  const some: Done[] = []
  while (!filledAt && filler.exitCode === null && Date.now() - from < 240_000) some.push(...await atRandom(1_000))
  expect(filledAt, `the memory was filled (the filler's exit code: ${filler.exitCode})`).toBeGreaterThan(0)
  const atFull = freeMB()
  const after = await atRandom(BUSY_MS)
  some.push(...after)
  console.log(`[everything] ${name}: ${before} MB free before, ${atFull} when full (after ${filledAt - from} ms), ${freeMB()} at the end; ${some.length} actions, ${failed(some).length} ran out of time`)
  for (const d of some) d.name = `${name}, ${d.name}`
  expect(after.some((d) => !d.error), `${name}: the app still does what it is asked`).toBe(true)
  filler.kill()
  await expect.poll(() => filler.signalCode ?? filler.exitCode, { message: 'the memory is given back', timeout: 60_000 }).not.toBeNull()
  full.to = Date.now() + READ_BACK_MS
}

// One test on purpose: after a failed test Playwright starts the app again, and the verdict must be about the app all of this was done in.
test.describe.configure({ retries: 0 })
test('Everything at once, and nothing freezes', async () => {
  test.setTimeout(1_800_000)

  await test.step('1. the map opens, Hey Lumo listens, and the hand is tracked', async () => {
    await createTerminal(page, 'Everything', project)
    await palette('Open Lumopolis')
    await expectPaneOpens(page)
    await expect(canvas()).toBeVisible({ timeout: 120_000 })
    buildingIds = await describedMap()
    await expect(byId('wake-light').or(byId('convo-state')).first()).toBeVisible({ timeout: 60_000 })
    await leftAlone('hands off')
    await handsOn()
    await leftAlone('hands on')
    console.log(`[everything] ${buildingIds.length} buildings; hand control: ${await byId('world-hand-state').or(byId('world-hand-error')).first().innerText()}`)
  })

  await part('2. hands move the map and "Hey Lumo" starts a conversation, with nobody at the mouse', async () => {
    const camera = () => page.evaluate(() => JSON.stringify((window as unknown as { __termpolis_world?: { cameraState(): unknown } }).__termpolis_world?.cameraState()))
    // Watched all along: the film also pulls both hands apart, which goes back to the whole map, so two moments can match.
    const views = new Set([await camera()])
    const asked = () => sure(() => app.evaluate(() => (globalThis as unknown as { __asked: number }).__asked))
    const from = Date.now()
    try {
      await expect.poll(asked, { message: 'a spoken question was heard', timeout: 120_000 }).toBeGreaterThan(0)
    } catch (e) {
      // Was there anything to hear? The loudest of one round of the fake microphone, 0 to 1.
      const loudest = await page.evaluate(async () => {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
        const context = new AudioContext()
        const analyser = context.createAnalyser()
        context.createMediaStreamSource(stream).connect(analyser)
        const wave = new Float32Array(analyser.fftSize)
        let most = 0
        for (const end = Date.now() + 32_000; Date.now() < end;) {
          analyser.getFloatTimeDomainData(wave)
          most = Math.max(most, ...wave.map(Math.abs))
          await new Promise((r) => setTimeout(r, 20))
        }
        stream.getTracks().forEach((t) => t.stop())
        await context.close()
        return most
      }).catch((x: Error) => x.message)
      console.log(`[everything] nothing was heard; the microphone's loudest: ${loudest}; ${load(await measure())}`)
      throw e
    }
    do {
      views.add(await camera())
      await page.waitForTimeout(500)
    } while (Date.now() - from < 50_000)
    done.push({ name: 'hands and voice alone', from, to: Date.now() })
    console.log(`[everything] hands and voice alone: ${load(await measure())}`)
    const states = (await page.evaluate(read)).states
    console.log(`[everything] hand states seen: ${states.join(' / ') || 'none'}; error: ${await byId('world-hand-error').allInnerTexts()}`)
    if (await byId('world-hand-error').count() === 0) {
      expect(views.size, 'a gesture moved the map').toBeGreaterThan(1)
      expect(states.length, 'gestures were seen').toBeGreaterThan(1)
    }
  })

  await part('3. every action, once', async () => {
    const first = done.length
    for (const name of Object.keys(ACTIONS)) await act(name)
    problems.push(...failed(done.slice(first)))
  })

  await part('4. actions at random', async () => {
    problems.push(...failed(await atRandom(RANDOM_MS)))
  })

  await part('5. actions at random while every processor is busy', async () => {
    for (const _ of os.cpus()) busy.push(spawn(process.execPath, ['-e', 'for(;;);'], { stdio: 'ignore' }))
    const some = await atRandom(BUSY_MS)
    for (const c of busy.splice(0)) c.kill()
    for (const d of some) d.name = `busy, ${d.name}`
    // Slow is allowed here, so an action may run out of time; standing still is not (part 8).
    console.log(`[everything] busy: ${some.length} actions, ${failed(some).length} ran out of time`)
  })

  await part('6. actions at random while the memory fills up, little by little and then at once', async () => {
    for (const everyMs of [FILL_EVERY_MS, 0]) await withMemoryFull(everyMs ? 'memory filling slowly' : 'memory filled at once', everyMs)
  })
  for (const c of busy.splice(0)) c.kill()

  await part('7. everything off lets go of the camera and the models', async () => {
    await modelRan()
    await home()
    await hush()
    if (await byId('world-hand').getAttribute('aria-checked') === 'true') await byId('world-hand').click()
    await page.evaluate(() => (window as unknown as { termpolis: { worldSettingsSet(p: object): Promise<unknown> } }).termpolis.worldSettingsSet({ worldWakeWord: false, handControl: false }))
    await press('ControlOrMeta+Shift+R')
    await expect(byId('world-view')).toHaveCount(0)
    await expect.poll(async () => Object.keys((await measure()).processes), { message: 'the answer model was let go', timeout: 60_000, intervals: [3000] }).not.toContain('termpolis-brain')
    await expect.poll(() => page.workers().map((w) => w.url()).filter((u) => /hand|tracker/i.test(u)), { timeout: 20_000 }).toEqual([])
  })

  await part('8. nothing froze or crashed', verdict)

  expect(problems).toEqual([])
})

// ---- Nothing is kept that is done with ----

/** The rounds before this many have run fill caches, load what is loaded once, and are not judged. */
const WARM_ROUNDS = 2
const ROUNDS = 6
/** What is still held once everything done with is thrown away: MB in the window and in main, and the window's elements and listeners. */
interface Held { window: number; main: number; nodes: number; listeners: number }
/** The most each may grow in a round of every action: a leak grows by about the same in every round. Measured on all three
 *  systems: 0.5 MB, 0.4 MB (code V8 compiles, level after a dozen rounds), and no more elements or listeners. */
const MAX_A_ROUND: Held = { window: 1.5, main: 1, nodes: 150, listeners: 8 }
/**
 * The same for the window's and the graphics processes together, in MB as the system counts them: what the map's pictures and
 * shapes take is in neither count above. It goes up and down by 100 MB and more; over 14 rounds it stayed level (2026-12-26).
 */
const MAX_DRAWING_A_ROUND = 40
const KINDS = Object.keys(MAX_A_ROUND) as Array<keyof Held>

let cdp: CDPSession | undefined
async function held(): Promise<Held> {
  if (!cdp) {
    cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
  }
  // Twice: what a first collection lets go of by a finalizer goes in the second.
  for (let i = 0; i < 2; i++) await cdp.send('HeapProfiler.collectGarbage')
  const { metrics } = await cdp.send('Performance.getMetrics')
  const of = (name: string) => metrics.find((m) => m.name === name)!.value
  const main = await sure(() => app.evaluate(() => {
    const load = (process as unknown as { getBuiltinModule(id: string): unknown }).getBuiltinModule
    ;(load('node:v8') as typeof import('v8')).setFlagsFromString('--expose-gc')
    const gc = (load('node:vm') as typeof import('vm')).runInNewContext('gc') as () => void
    gc()
    gc()
    const m = process.memoryUsage()
    return m.heapUsed + m.external
  }))
  return { window: of('JSHeapUsedSize') / 1_048_576, main: main / 1_048_576, nodes: of('Nodes'), listeners: of('JSEventListeners') }
}
const text = (h: Held): string => KINDS.map((k) => `${k} ${h[k].toFixed(k === 'nodes' || k === 'listeners' ? 0 : 1)}`).join(', ')

/** What a round adds to each kind: the median step, so one round that caught something under way does not count. */
const middleStep = (levels: number[]): number => {
  const steps = levels.slice(1).map((n, i) => n - levels[i]).sort((a, b) => a - b)
  return (steps[Math.floor((steps.length - 1) / 2)] + steps[Math.ceil((steps.length - 1) / 2)]) / 2
}
const SETTLE_MS = 60_000
/**
 * What is held once the map has caught up with the files. While a new map is built beside the one shown, both are held,
 * and a look at that moment counts two. So one far above the last look is looked at again, for SETTLE_MS at most: what
 * leaks does not come back down by itself, however long it is given, and fails as before.
 */
async function settled(last?: Held): Promise<Held> {
  const from = Date.now()
  let now = await held()
  const first = now
  while (last && KINDS.some((k) => now[k] - last[k] > MAX_A_ROUND[k]) && Date.now() - from < SETTLE_MS) {
    await page.waitForTimeout(2_000)
    now = await held()
  }
  if (now !== first) {
    const onPage = await page.evaluate(() => ({ all: document.getElementsByTagName('*').length, lines: document.getElementsByClassName('lw-edge').length }))
    console.log(`[leak] looked again for ${Date.now() - from} ms: ${text(first)}; then ${text(now)}; on the page ${onPage.all} elements, ${onPage.lines} of them line names`)
  }
  return now
}
const perRound = (levels: Held[]): Held => Object.fromEntries(KINDS.map((k) => [k, middleStep(levels.map((h) => h[k]))])) as unknown as Held
const tooMuch = (levels: Held[]): string[] => {
  const adds = perRound(levels)
  return KINDS.filter((k) => adds[k] > MAX_A_ROUND[k]).map((k) => `${k} grows by ${adds[k].toFixed(1)} a round`)
}

test('Everything at once, again and again, and nothing leaks', async () => {
  test.setTimeout(2_700_000)
  await page.evaluate(() => (window as unknown as { termpolis: { worldSettingsSet(p: object): Promise<unknown> } }).termpolis.worldSettingsSet({ worldWakeWord: true, handControl: true }))
  await createTerminal(page, 'Again', project)
  await home()
  await expect(canvas()).toBeVisible({ timeout: 120_000 })
  await describedMap()
  await handsOn()

  const rounds: Held[] = []
  const drawing: number[] = []
  /** What each action added over the judged rounds. */
  const by: Record<string, Held> = {}
  let before = await held()
  for (let round = 1; round <= ROUNDS; round++) {
    for (const name of Object.keys(ACTIONS)) {
      await act(name)
      await hush()
      const now = await held()
      if (round > WARM_ROUNDS) {
        by[name] ??= { window: 0, main: 0, nodes: 0, listeners: 0 }
        for (const k of KINDS) by[name][k] += now[k] - before[k]
      }
      before = now
    }
    rounds.push(before)
    const m = await measure()
    drawing.push((m.processes.Tab ?? 0) + (m.processes.GPU ?? 0))
    console.log(`[leak] after round ${round}: ${text(before)}; processes ${m.total} MB: ${JSON.stringify(m.processes)}`)
  }
  await modelRan()
  const flat = neverRested()
  const last = rounds.slice(WARM_ROUNDS - 1)
  for (const k of KINDS) {
    const most = Object.entries(by).sort((a, b) => b[1][k] - a[1][k]).slice(0, 5).map(([name, h]) => `${name} ${h[k].toFixed(1)}`)
    console.log(`[leak] ${k} grew most in: ${most.join(', ')}`)
  }
  await test.info().attach('leak.json', { body: JSON.stringify({ rounds, by, memory }, null, 1), contentType: 'application/json' })
  const drawingAdds = middleStep(drawing.slice(WARM_ROUNDS - 1))
  console.log(`[leak] a round adds: ${text(perRound(last))}; window and graphics processes ${drawingAdds.toFixed(0)} MB`)
  expect(flat).toEqual([])
  expect(tooMuch(last)).toEqual([])
  expect(Math.min(...drawing), 'the processes were measured').toBeGreaterThan(0)
  expect(drawingAdds, 'MB a round adds to the window and graphics processes').toBeLessThan(MAX_DRAWING_A_ROUND)
})

// ---- Taken away and given back ----

interface Media { streams: MediaStream[]; unplugged: boolean }
/**
 * Runs in the page: keeps hold of every camera and microphone that is open, and can have them unplugged. Not of a stopped
 * one: its 'ended' handler holds the closed map that opened it, which the leak test then counts, one a round.
 */
const watchMedia = (): void => {
  const md = navigator.mediaDevices
  const real = md.getUserMedia.bind(md)
  const m: Media = ((globalThis as unknown as { __media: Media }).__media = { streams: [], unplugged: false })
  // Defined on the object itself: mediaGuard's own, on the prototype, is read-only, so an assignment does nothing.
  Object.defineProperty(md, 'getUserMedia', { configurable: true, value: async (c?: MediaStreamConstraints) => {
    if (m.unplugged) throw new DOMException('Requested device not found', 'NotFoundError')
    const s = await real(c)
    m.streams = [...m.streams.filter((x) => x.getTracks().some((t) => t.readyState === 'live')), s]
    return s
  } })
}
/** The cameras ("video") and microphones ("audio") that are open. */
const open = (): Promise<string[]> => page.evaluate(() => (globalThis as unknown as { __media: Media }).__media.streams
  .flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').map((t) => t.kind))
const listens = () => byId('wake-light').or(byId('convo-state')).first()

/** Each way out of view and back; the window's own, and what the system says when the screen locks or the computer sleeps. */
const AWAY = ['minimised', 'hidden', 'locked', 'asleep'] as const
const goAway = (how: (typeof AWAY)[number], back: boolean): Promise<boolean> => sure(() => app.evaluate(({ BrowserWindow, powerMonitor }, x) => {
  const w = BrowserWindow.getAllWindows()[0]
  if (x.how === 'minimised') { if (x.back) w.restore(); else w.minimize() }
  if (x.how === 'hidden') { if (x.back) w.show(); else w.hide() }
  if (x.how === 'locked') powerMonitor.emit(x.back ? 'unlock-screen' : 'lock-screen')
  if (x.how === 'asleep') powerMonitor.emit(x.back ? 'resume' : 'suspend')
  return new Promise<boolean>((r) => setTimeout(() => r(x.how === 'minimised' ? w.isMinimized() : true), 1_500))
}, { how, back }))

/** The map is there and draws: turned with the mouse, new frames of it come. In 2D, that it is there. */
async function mapAnswers(): Promise<void> {
  const map = canvas().or(byId('world-fallback')).first()
  await expect(map).toBeVisible({ timeout: 90_000 })
  if (await byId('world-fallback').count() > 0) return
  const frames = () => page.evaluate(() => (window as unknown as { __termpolis_world?: { drawn(): { frames: number } } }).__termpolis_world?.drawn().frames ?? 0)
  const before = await frames()
  await expect.poll(async () => { await ACTIONS['map: turn it with the mouse'](); return frames() }, { message: 'the map draws', timeout: 60_000 }).not.toBe(before)
}

const processes = (): Promise<Array<{ pid: number; name: string }>> => sure(() => app.evaluate(({ app: a }) => a.getAppMetrics().map((m) => ({ pid: m.pid, name: m.name ?? m.serviceName ?? m.type }))))
const terminalIds = (): Promise<string[]> => page.evaluate(() => ((window as unknown as { __termpolis_test_state(): { terminals: Array<{ id: string }> } }).__termpolis_test_state().terminals).map((t) => t.id))
const typeInto = (id: string, line: string): Promise<void> => page.evaluate(([i, l]) => (window as unknown as { termpolis: { writeToTerminal(id: string, data: string): void } }).termpolis.writeToTerminal(i, `${l}\r`), [id, line])

/** Where a typed line was lost: on the way to main, to the shell, or its output on the way back. */
const whereItWent = async (id: string, ran: string): Promise<void> => {
  type Bridge = {
    writeToTerminal(id: string, data: string): void
    __testTerminalWrites(): Promise<{ data?: Array<{ id: string; data: string }> }>
    readTerminalBuffer(id: string, from: number): Promise<unknown>
  }
  try {
    const look = () => page.evaluate(async (i) => {
      const t = (window as unknown as { termpolis: Bridge }).termpolis
      const writes = ((await t.__testTerminalWrites()).data ?? []).filter((w) => w.id === i).slice(-5).map((w) => w.data.slice(0, 200))
      return { writes, buffer: JSON.stringify(await t.readTerminalBuffer(i, 0)).slice(-600) }
    }, id)
    console.log(`[breaks] lost line in ${id}: its program ${fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8') : 'never started'}; main has ${JSON.stringify(await look())}`)
    await typeInto(id, 'echo typed-again')
    await page.waitForTimeout(5_000)
    console.log(`[breaks] lost line in ${id}: after typing again, main has ${JSON.stringify(await look())}`)
  } catch (e) {
    console.log(`[breaks] lost line in ${id}: could not look: ${String(e)}`)
  }
}

const AWAY_ROUNDS = 4
const SWITCH_ROUNDS = 5
const FLOOD_MS = 45_000
const FLOOD_MB = 800

/**
 * What a day does to the app that no action does: the window out of view, the screen locked, the computer asleep; the camera
 * and the microphone unplugged; each of the app's own processes killed, the graphics' too, and at last the window's; three
 * terminals flooded at once; two projects by turns; the memory full, and what comes after. Hands and voice stay on.
 */
test('Everything taken away and given back, and nothing breaks', async () => {
  test.setTimeout(2_700_000)
  const second = makeRepo('second', bigFiles(4))
  await page.evaluate(() => (window as unknown as { termpolis: { worldSettingsSet(p: object): Promise<unknown> } }).termpolis.worldSettingsSet({ worldWakeWord: true, handControl: true }))
  await createTerminal(page, 'First', project)
  await home()
  await expect(canvas()).toBeVisible({ timeout: 120_000 })
  buildingIds = await describedMap()
  await expect(listens()).toBeVisible({ timeout: 60_000 })
  await handsOn()
  console.log(`[breaks] hand control: ${await byId('world-hand-state').or(byId('world-hand-error')).first().innerText()}; open: ${await open()}`)
  // Or "closed" and "open again" below would say nothing.
  expect(new Set(await open()), 'the test sees the camera and the microphone').toEqual(new Set(['audio', 'video']))

  await part('A. out of view and back: the camera and microphone close, and all of it comes back', async () => {
    const levels: Held[] = []
    for (let round = 1; round <= AWAY_ROUNDS; round++) {
      for (const how of AWAY) {
        const from = Date.now()
        if (!(await goAway(how, false))) { console.log(`[breaks] the window cannot be ${how} here`); await goAway(how, true); continue }
        await expect.poll(open, { message: `${how}: the camera and the microphone are closed`, timeout: 10_000 }).toEqual([])
        // Agents go on working meanwhile.
        for (let i = 0; i < 10; i++) {
          fs.appendFileSync(path.join(project, 'src', 'billing', `m${i}.ts`), `export const at${from}n${i} = ${i}\n`)
          await page.waitForTimeout(500)
        }
        expect(await open(), `${how}: they stay closed`).toEqual([])
        await goAway(how, true)
        away.push({ from, to: Date.now() })
        await expect(byId('world-hand'), `${how}: hand control is off, not on without a camera`).toHaveAttribute('aria-checked', 'false')
        await expect(listens(), `${how}: "Hey Lumo" listens again`).toBeVisible({ timeout: 30_000 })
        await handsOn()
        await mapAnswers()
        done.push({ name: `${how} and back`, from, to: Date.now() })
      }
      await hush()
      levels.push(await settled(levels[levels.length - 1]))
      console.log(`[breaks] after ${round} times away in every way: ${text(levels[levels.length - 1])}`)
    }
    expect(tooMuch(levels), 'going away and coming back').toEqual([])
  })

  await part('D. the camera and the microphone unplugged, and plugged in again', async () => {
    const from = Date.now()
    await handsOn()
    await page.evaluate(() => {
      const m = (globalThis as unknown as { __media: Media }).__media
      m.unplugged = true
      for (const t of m.streams.flatMap((s) => s.getTracks())) if (t.readyState === 'live') { t.stop(); t.dispatchEvent(new Event('ended')) }
    })
    await expect(byId('world-hand-error'), 'hand control says so').toBeVisible({ timeout: 60_000 })
    await mapAnswers()
    await page.evaluate(() => {
      (globalThis as unknown as { __media: Media }).__media.unplugged = false
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'))
    })
    await expect.poll(open, { message: 'the microphone is open again', timeout: 30_000 }).toContain('audio')
    await expect(listens()).toBeVisible({ timeout: 30_000 })
    await byId('world-hand').click()
    await expect(byId('world-hand-state')).toBeVisible({ timeout: 140_000 })
    done.push({ name: 'unplugged and back', from, to: Date.now() })
  })

  await part('C. each of the app\'s own processes killed: the app goes on, and they come back', async () => {
    await act('voice: ask in writing')
    // A terminal's shell ends with its process, and a scan's process ends by itself.
    const victims = (await processes()).filter((p) => p.name.startsWith('termpolis-') && !/-proc|-pty|-remote/.test(p.name))
    console.log(`[breaks] to be killed: ${victims.map((p) => p.name).join(', ')}`)
    expect(victims.length).toBeGreaterThan(2)
    for (const { name } of victims) {
      const now = (await processes()).find((p) => p.name === name)
      if (!now) { console.log(`[breaks] ${name} was already gone`); continue }
      process.kill(now.pid)
      const first = done.length
      for (const what of ['map: choose buildings', 'voice: ask in writing', 'map: lay it out again', 'panel: memory']) await act(what)
      problems.push(...failed(done.slice(first)).map((f) => `after ${name} was killed, ${f}`))
      for (const d of done.slice(first)) d.name = `${name} killed, ${d.name}`
    }
    let missing: string[] = []
    for (const end = Date.now() + 90_000; ;) {
      const there = new Set((await processes()).map((p) => p.name))
      missing = victims.map((v) => v.name).filter((n) => !there.has(n))
      if (missing.length === 0 || Date.now() > end) break
      console.log(`[breaks] not back yet: ${missing.join(', ')}`)
      // What answers a question starts when one is asked, not by itself.
      if (missing.includes('termpolis-brain')) await act('voice: ask in writing')
      else await page.waitForTimeout(3_000)
    }
    expect(missing.join(', '), 'killed, and never back').toBe('')
    await handsOn()
  })

  await part('F. three terminals flooded at once while the map is used', async () => {
    const flood = path.join(work, 'flood.js')
    fs.writeFileSync(flood, `const end = Date.now() + ${FLOOD_MS}; let n = 0
require('fs').writeFileSync(process.argv[2], 'started ' + new Date().toISOString())
const more = () => { while (Date.now() < end) { if (!process.stdout.write(('line ' + n++ + ' of a long build log ').repeat(3) + '\\n')) return process.stdout.once('drain', more) } console.log('flood over') }
more()\n`)
    // Not the brain: it holds no output, and the model it answers with, up to 1 GB, loads again after part C killed it.
    const taken = (m: Memory) => m.total - (m.processes['termpolis-brain'] ?? 0)
    const before = taken(await measure())
    const from = Date.now()
    for (const name of ['Flood 2', 'Flood 3']) await createTerminal(page, name, project)
    const ids = await terminalIds()
    for (const [i, id] of ids.entries()) await typeInto(id, `node "${flood}" "${path.join(work, `flood-${i}.txt`)}"`)
    const asked = Date.now()
    await mapAnswers()
    console.log(`[breaks] flooded: the map was there after ${Date.now() - asked} ms`)
    const names = Object.keys(ACTIONS).filter((n) => n.startsWith('map: ') || n.startsWith('voice: '))
    const some: Done[] = []
    for (const end = Date.now() + FLOOD_MS; Date.now() < end;) {
      const first = done.length
      await act(names[Math.floor(random() * names.length)])
      some.push(...done.slice(first))
    }
    for (const d of some) d.name = `flooded, ${d.name}`
    console.log(`[breaks] flooded: ${some.length} actions, ${failed(some).length} ran out of time`)
    expect(some.some((d) => !d.error), 'the app still does what it is asked').toBe(true)
    // A shell that never ran it would make this part say nothing.
    for (const [i, id] of ids.entries()) {
      await expect.poll(() => page.evaluate((i) => (window as unknown as { __termpolis_terminal_lines(id: string): string[] }).__termpolis_terminal_lines(i).slice(-40).join('\n'), id),
        { message: 'every terminal shows the end of its flood', timeout: 60_000 }).toContain('flood over')
        .catch(async (e: unknown) => { await whereItWent(id, path.join(work, `flood-${i}.txt`)); throw e })
    }
    const most = memory.filter((m) => m.at >= from).reduce((a, b) => (taken(b) > taken(a) ? b : a))
    console.log(`[breaks] flooded: ${before} MB before without the brain, at most ${taken(most)} MB: ${JSON.stringify(most.processes)}`)
    // Output nobody had got to yet was once kept without end: 1,900 MB on Linux.
    expect(taken(most) - before, 'MB the flood took').toBeLessThan(FLOOD_MB)
  })
  // Not in the part: what comes next needs one terminal, however the flood went.
  await part('F. two of the flooded terminals closed', async () => {
    for (let n = await terminals(); n > 1; n--) {
      await palette('Close Terminal')
      await expect.poll(terminals, { timeout: 20_000 }).toBe(n - 1)
    }
  })

  await part('G. two projects by turns', async () => {
    await home()
    const old = await terminalIds()
    const [first] = old
    await createTerminal(page, 'Second', second)
    const other = (await terminalIds()).find((i) => !old.includes(i))!
    const levels: Held[] = []
    for (let round = 1; round <= SWITCH_ROUNDS; round++) {
      const from = Date.now()
      for (const [id, root] of [[first, project], [other, second]]) {
        await page.evaluate((i) => (window as unknown as { __setActiveTerminal(id: string): void }).__setActiveTerminal(i), id)
        await expect(byId('world-project')).toHaveText(path.basename(root), { timeout: 60_000 })
        await mapAnswers()
      }
      await hush()
      levels.push(await settled(levels[levels.length - 1]))
      done.push({ name: 'two projects by turns', from, to: Date.now() })
      console.log(`[breaks] after ${round} times both projects: ${text(levels[levels.length - 1])}`)
    }
    // The first round loads what is loaded once.
    expect(tooMuch(levels.slice(1)), 'switching between two projects').toEqual([])
    await palette('Close Terminal')
    await expect.poll(terminals, { timeout: 20_000 }).toBe(1)
    await expect(byId('world-project')).toHaveText(path.basename(project), { timeout: 60_000 })
  })

  await part('E. the memory filled at once and freed, and what comes after', async () => {
    await home()
    await handsOn()
    await withMemoryFull('memory filled at once', 0)
    await handsOn()
    const after = await atRandom(75_000)
    for (const d of after) d.name = `memory just freed, ${d.name}`
    problems.push(...failed(after))
  })
  for (const c of busy.splice(0)) c.kill()

  // Last but the window itself: after a second time the map may stay 2D.
  await part('B. the graphics process killed, twice', async () => {
    for (const time of ['once', 'twice']) {
      const from = Date.now()
      await home()
      const gpu = (await processes()).find((p) => p.name === 'GPU')
      expect(gpu, 'there is a graphics process').toBeTruthy()
      process.kill(gpu!.pid)
      await page.waitForTimeout(6_000)
      await mapAnswers()
      await act('voice: ask in writing')
      await act('terminal: type')
      problems.push(...failed(done.slice(-2)).map((f) => `graphics killed ${time}, ${f}`))
      console.log(`[breaks] graphics killed ${time}: the map is ${await byId('world-fallback').count() > 0 ? '2D' : '3D'}`)
      done.push({ name: `graphics killed ${time}`, from, to: Date.now() })
    }
  })

  await part('nothing froze or crashed', verdict)

  await part('H. the page loaded again, and then its process dead: the terminals are still there, and the map opens', async () => {
    const before = await terminalIds()
    expect(before.length).toBeGreaterThan(0)
    await typeInto(before[0], 'echo said-before-the-reload')
    await page.waitForTimeout(3_000)
    // Asked through main: Playwright lets go of a page whose process died, though the app loads it again.
    // What is asked of a page that goes away meanwhile is never answered: 5 s, and it is asked again.
    const inPage = <T>(js: string): Promise<T | undefined> => app.evaluate(({ BrowserWindow }, code) => {
      const w = BrowserWindow.getAllWindows()[0].webContents
      if (w.isCrashed()) return undefined
      return Promise.race([w.executeJavaScript(code).catch(() => undefined), new Promise((r) => setTimeout(r, 5_000))])
    }, js).catch(() => undefined) as Promise<T | undefined>
    const cameBack = async (how: string): Promise<void> => {
      const step = (what: string): void => console.log(`[breaks] ${how}: ${what}`)
      await expect.poll(() => inPage<string[]>('(() => { const s = window.__termpolis_test_state?.(); return s?.sessionRestored ? s.terminals.map((t) => t.id) : undefined })()'),
        { message: `${how}: the terminals are back`, timeout: 60_000 }).toEqual(before)
      step('the terminals are back')
      const shown = (): Promise<string | undefined> => inPage<string>(`(window.__termpolis_terminal_lines?.(${JSON.stringify(before[0])}) ?? []).join('\\n')`)
      try {
        await expect.poll(shown, { timeout: 60_000 }).toContain('said-before-the-reload')
      } catch {
        // The error's own text starts with the oldest line kept: what matters is the end of it, and of what main kept.
        const kept = await inPage<string>(`window.termpolis.readTerminalBuffer(${JSON.stringify(before[0])}, 0).then((r) => r.data.output)`)
        const end = (text: string | undefined): string => JSON.stringify((text ?? 'no answer').trimEnd().slice(-700))
        console.log(`[breaks] ${how}: main kept ${kept?.length} characters, said in them: ${kept?.includes('said-before-the-reload')}; they end ${end(kept)}`)
        throw new Error(`${how}: with what they said: the terminal ends ${end(await shown())}`)
      }
      step('with what they said')
      const proof = path.join(work, `${how.replace(/\W/g, '-')}.txt`)
      await inPage(`window.termpolis.writeToTerminal(${JSON.stringify(before[0])}, ${JSON.stringify(`node -e "require('fs').writeFileSync('${proof.replace(/\\/g, '/')}', 'x')"\r`)})`)
      await expect.poll(() => fs.existsSync(proof), { message: `${how}: and they still run what is typed`, timeout: 60_000 }).toBe(true)
      step('they run what is typed')
      await inPage(`document.querySelector('[data-testid="world-view"]') || window.dispatchEvent(new KeyboardEvent('keydown', { key: 'R', code: 'KeyR', ctrlKey: ${process.platform !== 'darwin'}, metaKey: ${process.platform === 'darwin'}, shiftKey: true, bubbles: true }))`)
      await expect.poll(() => inPage<boolean>(`!!document.querySelector('[data-testid="world-canvas-host"] canvas, [data-testid="world-fallback"]')`),
        { message: `${how}: the map opens`, timeout: 120_000 }).toBe(true)
      step('the map opens')
    }
    await page.reload()
    await cameBack('loaded again')
    // The page first: once it is dead there is no Playwright page to take a picture of.
    // The reply to this can be lost (see `sure`), and asking again could kill the page that came back. Main says if it died.
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer() })
      .catch((e: Error) => { if (!/context was destroyed/.test(e.message)) throw e })
    await expect.poll(() => sure(() => app.evaluate(() => (globalThis as unknown as { __gone: string[] }).__gone.filter((g) => g.startsWith('window: ')).length)),
      { message: 'the page\'s process died', timeout: 60_000 }).toBe(1)
    await cameBack('its process dead')
    const shot = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64')).catch(() => '')
    if (shot) await test.info().attach('after its process died.png', { body: Buffer.from(shot, 'base64'), contentType: 'image/png' })
  })
  removeDirs([second])

  mapOpened()
  expect(problems).toEqual([])
})
