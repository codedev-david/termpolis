/**
 * OF-34: a hardware answer that comes after the probe's deadline. The app asks the GPU question in a worker at launch
 * and waits HARDWARE_WEBGL_DEADLINE_MS (3 s) for it; past that, terminals render on the DOM. A held launch can answer
 * later than that on a machine that has a real GPU, and the late hardware answer now upgrades the panes still on the DOM:
 * each takes its lease through the WebGL budget, which loads the WebGL addon on the LIVE xterm (its buffer is untouched).
 *
 * This spec stands the late answer up for real (GPU_SPOOF_LATE_SCRIPT holds the probe worker's hardware reply until the
 * test releases it, on SwiftShader as webgl-contexts.spec.ts launches), with scrollback in the pane and output streaming
 * into it while the renderer is swapped, and checks what a unit test cannot: the scrollback is kept line for line, the
 * pane ends on the WebGL canvas with one context and no loss (no swap loop), no frame shows the pane blank, and typing
 * still echoes. The blank watch counts a live attached canvas as drawn, so the swap is also checked frame by frame and in
 * PIXELS: a test-only frame log says, every frame from before the release, whether the pane shows DOM text, a canvas
 * that has drawn, or nothing (a canvas attached and not drawn yet counts as blank), and must show no blank frame; the
 * pane is shot every ~50 ms from the release until at least 6 shots on the canvas and 1 s after it attached, and every
 * shot must show the text (at least half the median text pixels of the shots before the release). A copy whose swap
 * neither the frame log nor the shots saw is void.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { PNG } from 'pngjs'
import { HOLD_LOAD_ENV, dismissOnboarding, e2eLaunchArgs, e2eUserDataDir, ensureE2eBuild, firstWindowWithInitScripts, quitApp } from './helpers/launch'
import {
  CONTEXT_RECORD_SCRIPT, GPU_SPOOF_LATE_SCRIPT, frameLogCoversSwap, glPanes, probeWorkers, readContexts, releaseLateAnswer, startBlankWatch,
  startFrameLog, stopBlankWatch, stopFrameLog,
} from './helpers/webglHarness'

const WIN = process.platform === 'win32'
const SHELL = WIN ? 'powershell' : 'bash'
const SCROLLBACK_LINES = 200
/** Lines printed with numbers before the swap (scrollback: more than a screen), the command line itself never matching. */
const PRINT_SCROLLBACK = WIN ? `1..${SCROLLBACK_LINES} | % { "sb_$_" }` : `for i in $(seq 1 ${SCROLLBACK_LINES}); do echo sb_$i; done`
/** Output still streaming while the late answer swaps the renderer (about 10 s of it), then a line only the shell writes. */
const STREAM = WIN
  ? '1..300 | % { "st_$_"; Start-Sleep -Milliseconds 30 }; "st_end_$(6*7)"'
  : 'for i in $(seq 1 300); do echo st_$i; sleep 0.03; done; echo st_end_$((6*7))'

let app: ElectronApplication | null = null

/**
 * MACGPU (diagnostic, wip/macgpu, never lands): the same test under two launches in one job, counterbalanced
 * (harness, swcomp, swcomp, harness). harness = main's launch (forced SwiftShader ANGLE). swcomp = the same plus
 * --disable-gpu-compositing: WebGL stays (the test's subject), the page is composited in software. Each arm logs one
 * MACGPU line (JSON) before the assertions.
 */
type WArm = { name: 'harness' | 'swcomp'; round: number }
const WARMS: WArm[] = [{ name: 'harness', round: 1 }, { name: 'swcomp', round: 1 }, { name: 'swcomp', round: 2 }, { name: 'harness', round: 2 }]

async function launch(label: string, extraArgs: string[] = []): Promise<{ page: Page; pageErrors: string[]; notes: string[] }> {
  const userData = e2eUserDataDir(label)
  fs.writeFileSync(path.join(userData, 'session.json'), JSON.stringify({
    terminals: [],
    workspaces: [{ id: `ws-${label}`, name: `WS-${label}`, terminals: [{
      name: 'T1', color: '#3b82f6', shellType: SHELL, cwd: process.cwd(), fontSize: 14, theme: 'dark', fontFamily: 'monospace',
    }] }],
    defaultShell: SHELL,
    viewMode: 'tabs',
  }))
  fs.writeFileSync(path.join(userData, 'world-settings.json'), JSON.stringify({ worldLabelling: false }))
  const launchedAt = performance.now()
  app = await electron.launch({
    args: [...e2eLaunchArgs(label), '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', ...extraArgs],
    env: {
      ...(process.env as Record<string, string>),
      NODE_ENV: 'test',
      TERMPOLIS_TEST_AGENTS: '1',
      TERMPOLIS_TEST_WEBGL_PROBE: '1',
      TERMPOLIS_SMOKE_SKIP_PICKERS: '1',
      ...HOLD_LOAD_ENV,
    },
  })
  const notes: string[] = []
  const pageErrors: string[] = []
  const page = await firstWindowWithInitScripts(app, [GPU_SPOOF_LATE_SCRIPT, CONTEXT_RECORD_SCRIPT], async (p) => {
    p.on('console', (m) => { const t = m.text(); if (t.startsWith('[webgl]')) notes.push(`${Math.round(performance.now() - launchedAt)} ms: ${t}`) })
    p.on('pageerror', (e) => pageErrors.push(`${e.name}: ${e.message}\n${e.stack ?? ''}`))
  })
  await page.waitForLoadState('domcontentloaded')
  await dismissOnboarding(page)
  return { page, pageErrors, notes }
}

async function terminalIds(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const s = (window as unknown as { __termpolis_test_state?: () => { terminals: { id: string }[] } }).__termpolis_test_state?.()
    return s ? s.terminals.map((t) => t.id) : []
  })
}

async function terminalText(page: Page, id: string): Promise<string> {
  return page.evaluate((tid) => (window as unknown as { __termpolis_terminal_text?: (id?: string) => string }).__termpolis_terminal_text?.(tid) ?? '', id)
}

async function terminalLines(page: Page, id: string): Promise<string[]> {
  return page.evaluate((tid) => (window as unknown as { __termpolis_terminal_lines?: (id?: string) => string[] }).__termpolis_terminal_lines?.(tid) ?? [], id)
}

async function onDom(page: Page, id: string): Promise<boolean> {
  return page.evaluate((tid) => {
    const rows = document.querySelector(`[data-terminal-id="${tid}"] .xterm-rows`)
    return !!rows && (rows.textContent ?? '').trim().length > 0
  }, id)
}

async function held(page: Page): Promise<string[] | null> {
  return page.evaluate(() => (window as unknown as { __termpolis_webgl?: () => { held: string[] } }).__termpolis_webgl?.()?.held ?? null)
}

/** The pane's screen area on the page, shot with page.screenshot (no waiting for the element to be still). */
async function screenBox(page: Page, id: string): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await page.locator(`[data-terminal-id="${id}"] .xterm-screen`).first().boundingBox()
  if (!box) throw new Error(`pane ${id} has no screen box`)
  return { x: Math.ceil(box.x), y: Math.ceil(box.y), width: Math.floor(box.width), height: Math.floor(box.height) }
}

/**
 * Text pixels in a shot: pixels away from its background, the shot's most common colour (a terminal screen is mostly
 * background). A canvas attached but not painted shows the background alone, and counts (nearly) none.
 */
function textPixels(png: Buffer): number {
  const img = PNG.sync.read(png)
  const counts = new Map<number, number>()
  for (let i = 0; i < img.data.length; i += 4) {
    const key = (img.data[i] << 16) | (img.data[i + 1] << 8) | img.data[i + 2]
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  let bg = 0
  let most = -1
  for (const [key, n] of counts) if (n > most) { most = n; bg = key }
  const [br, bgG, bb] = [(bg >> 16) & 255, (bg >> 8) & 255, bg & 255]
  let text = 0
  for (let i = 0; i < img.data.length; i += 4) {
    if (Math.abs(img.data[i] - br) + Math.abs(img.data[i + 1] - bgG) + Math.abs(img.data[i + 2] - bb) > 60) text++
  }
  return text
}

function median(xs: number[]): number {
  const sorted = [...xs].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

async function run(page: Page, line: string): Promise<void> {
  await page.keyboard.type(line, { delay: 10 })
  await page.keyboard.press('Enter')
}

test.describe('WebGL: a hardware answer after the deadline', () => {
  test.setTimeout(240_000)
  let notes: string[] = []

  test.beforeAll(() => { ensureE2eBuild() })
  test.afterEach(async () => {
    console.log(`webgl answers: ${notes.join(' | ') || 'none seen'}`)
    notes = []
    await quitApp(app); app = null
  })

  for (const arm of WARMS) test(`[${arm.name} ${arm.round}] OF-34: a pane on the DOM with scrollback and streaming output moves to the WebGL canvas, keeps every line, never shows blank, and still echoes`, async () => {
    const launched = await launch(`webgl-late-${arm.name}${arm.round}-${test.info().retry}`, arm.name === 'swcomp' ? ['--disable-gpu-compositing'] : [])
    const { page, pageErrors } = launched
    notes = launched.notes

    // The deadline passes with the worker's reply held: the app settles on the DOM.
    await expect.poll(() => notes.some((n) => n.includes('terminals render on the DOM (no answer in')), { message: 'the deadline settled the DOM', timeout: 60_000 }).toBe(true)

    const expand = page.locator('button[title="Expand sidebar"]')
    if (await expand.isVisible().catch(() => false)) await expand.click()
    await page.locator('aside').getByText(/^WS-webgl-late-/).first().click()
    await expect.poll(async () => (await terminalIds(page)).length, { timeout: 30_000 }).toBe(1)
    const [id] = await terminalIds(page)
    await expect.poll(async () => (await terminalText(page, id)).trim().length, { message: 'the shell shows its prompt', timeout: 60_000 }).toBeGreaterThan(0)
    await page.locator(`[data-terminal-id="${id}"] .xterm`).first().click()
    await page.waitForTimeout(1000)

    // Scrollback: numbered lines, more than a screen of them.
    await run(page, PRINT_SCROLLBACK)
    await expect.poll(async () => (await terminalLines(page, id)).filter((l) => /^sb_\d+$/.test(l.trim())).length, { timeout: 30_000 }).toBe(SCROLLBACK_LINES)
    expect(await onDom(page, id), 'before the answer the pane draws on the DOM').toBe(true)
    expect(await glPanes(page), 'before the answer no pane holds a context').toEqual([])
    expect((await readContexts(page)).filter((c) => c.kind === 'terminal'), 'no terminal context yet').toEqual([])

    // Output streams; while it does, the late hardware answer comes.
    await run(page, STREAM)
    await expect.poll(async () => (await terminalLines(page, id)).some((l) => /^st_\d+$/.test(l.trim())), { message: 'the stream is running', timeout: 30_000 }).toBe(true)
    await page.waitForTimeout(1000)
    // The text pixels of the pane on the DOM, streaming: the baseline every shot through the swap is held to.
    const clip = await screenBox(page, id)
    const baseline: number[] = []
    for (let i = 0; i < 10; i++) {
      baseline.push(textPixels(await page.screenshot({ clip })))
      await page.waitForTimeout(50)
    }
    const floor = median(baseline) / 2
    console.log(`text pixels before the release: ${baseline.join(' ')} (floor ${floor})`)
    expect(median(baseline), 'the pane shows text before the release').toBeGreaterThan(0)

    const before = await terminalLines(page, id)
    await startBlankWatch(page, [id])
    // The swap's evidence (LEAD ruling): a test-only frame log of the pane, every frame from before the release until
    // the shots end, says text, canvas drawn, or blank. It must show no blank frame; the shots confirm in pixels.
    await startFrameLog(page, id)
    await page.waitForTimeout(200) // frames on the DOM before the release
    const late = await releaseLateAnswer(page)
    expect(late.held, 'one probe worker was held past the deadline').toBe(1)

    // Shot every ~50 ms from the release until at least 6 shots with the canvas attached AND 1 s after it attached
    // (20 s at most, when it never does).
    const released = Date.now()
    const shots: { ms: number; text: number; gl: boolean }[] = []
    let attachedAt: number | null = null
    const enough = (): boolean => attachedAt !== null && Date.now() - attachedAt >= 1000 && shots.filter((x) => x.gl).length >= 6
    while (Date.now() - released < 20_000 && !enough()) {
      const started = Date.now()
      const gl = (await glPanes(page)).includes(id)
      const text = textPixels(await page.screenshot({ clip }))
      if (gl && attachedAt === null) attachedAt = started
      shots.push({ ms: started - released, text, gl })
      const wait = 50 - (Date.now() - started)
      if (wait > 0) await page.waitForTimeout(wait)
    }
    const frameLog = await stopFrameLog(page)
    console.log(`shots through the swap (ms:text:gl): ${shots.map((x) => `${x.ms}:${x.text}:${x.gl ? 1 : 0}`).join(' ')}`)
    const t0 = frameLog.runs.length ? frameLog.runs[0][0] : 0
    console.log(`frame log through the swap (${frameLog.frames} frames; ms from its start:state x frames): ${frameLog.runs.map((r) => `${(r[0] - t0).toFixed(0)}:${r[1]}x${r[2]}`).join(' ')}`)

    {
      // MACGPU: the arm's line, before any assertion on the swap.
      const gpu = await Promise.race([
        app!.evaluate(({ app: a }) => a.getGPUFeatureStatus() as unknown as Record<string, string>).catch(() => null),
        new Promise<null>((done) => setTimeout(() => done(null), 5_000)),
      ])
      const glShots = shots.filter((x) => x.gl)
      const line = {
        v: 1, spec: 'webgl-late', arm: arm.name, round: arm.round, os: process.platform, runner: process.env.RUNNER_NAME ?? null,
        floor, baselineMedian: median(baseline), shots: shots.length, glShots: glShots.length,
        dark: shots.filter((x) => x.text < floor).length, darkGl: glShots.filter((x) => x.text < floor).length,
        minGlText: glShots.length ? Math.min(...glShots.map((x) => x.text)) : null,
        medianGlText: glShots.length ? median(glShots.map((x) => x.text)) : null,
        blankFrames: frameLog.runs.filter((r) => r[1] === 'blank').reduce((m, r) => m + r[2], 0), frames: frameLog.frames,
        attachedMs: attachedAt === null ? null : attachedAt - released,
        gpu: gpu ? { compositing: gpu.gpu_compositing ?? null, webgl: gpu.webgl ?? null, raster: gpu.rasterization ?? null } : null,
      }
      console.log('[MACGPU] ' + JSON.stringify(line))
    }
    await expect.poll(() => glPanes(page), { message: 'the pane moves to the WebGL canvas', timeout: 20_000 }).toContain(id)
    // A copy whose swap neither the frame log nor the shots saw is VOID, never a pass.
    const logCovers = frameLogCoversSwap(frameLog.runs)
    const shotsCover = shots.some((x) => !x.gl) && shots.some((x) => x.gl)
    expect(logCovers || shotsCover, 'VOID: the swap has neither frame-log nor shot coverage').toBe(true)
    expect(frameLog.runs.filter((r) => r[1] === 'blank'), 'the frame log shows no blank frame through the swap').toEqual([])
    expect(shots.filter((x) => x.gl).length, 'shots were taken with the canvas attached').toBeGreaterThanOrEqual(6)
    const dark = shots.filter((x) => x.text < floor)
    expect(dark, `every shot through the swap shows the text (at least ${floor} text pixels)`).toEqual([])
    expect(notes.some((n) => n.includes('answered after the 3000 ms deadline')), 'the app logs the late upgrade').toBe(true)
    await expect.poll(() => terminalText(page, id), { message: 'the stream ends', timeout: 60_000 }).toContain('st_end_42')
    const watch = await stopBlankWatch(page)
    expect(watch.frames, 'the watch saw frames').toBeGreaterThan(0)
    expect(watch.blank, 'no frame showed the pane blank').toEqual({})

    // Scrollback kept: every line there before the swap (all but the one the stream was writing) is there after it,
    // unchanged and in place; the numbered lines are all there in order; the stream reached the buffer whole.
    const after = await terminalLines(page, id)
    expect(after.slice(0, before.length - 1), 'the buffer before the swap is kept line for line').toEqual(before.slice(0, -1))
    expect(after.filter((l) => /^sb_\d+$/.test(l.trim())).map((l) => l.trim()), 'every scrollback line, in order').toEqual(Array.from({ length: SCROLLBACK_LINES }, (_, i) => `sb_${i + 1}`))
    expect(after.filter((l) => /^st_\d+$/.test(l.trim())).map((l) => l.trim()), 'every streamed line, in order').toEqual(Array.from({ length: 300 }, (_, i) => `st_${i + 1}`))

    // On the WebGL canvas, one context, never lost: no swap back and forth.
    await expect(page.locator(`[data-terminal-id="${id}"] .xterm-rows`), 'the DOM rows are gone').toHaveCount(0)
    const terminal = (await readContexts(page)).filter((c) => c.kind === 'terminal')
    expect(terminal.length, 'the pane made one terminal context').toBe(1)
    expect(terminal[0].lostAt, 'and it was never lost').toEqual([])
    expect(terminal[0].contextLost).toBe(false)
    const books = await held(page)
    if (books !== null) expect(books, 'the budget holds the pane').toEqual([id])

    // Typing still echoes, into the WebGL pane.
    await page.locator(`[data-terminal-id="${id}"] .xterm`).first().click()
    await page.waitForTimeout(500)
    await run(page, 'echo late_echo_$((6*7))')
    await expect.poll(() => terminalText(page, id), { message: 'the typed line and its output', timeout: 20_000 }).toContain('late_echo_42')
    // Logical lines: a long prompt (a macOS runner's hostname) wraps the typed line across a row break, which the
    // row-joined text splits with a newline (OF34F3).
    expect((await terminalLines(page, id)).join('\n'), 'the typed characters echoed').toContain('echo late_echo_$((6*7))')

    expect(await probeWorkers(page), 'no second probe: nothing was lost and asked again').toBe(1)
    expect(await glPanes(page)).toEqual([id])
    expect(pageErrors, pageErrors.join('\n---\n')).toEqual([])
    await page.screenshot({ path: test.info().outputPath('late-webgl.png') })
  })
})
