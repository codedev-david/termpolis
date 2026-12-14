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
 *
 * DIAG (branch wip/webgldiag, never lands): logs `DIAG ...` lines and saves diag-*.png (test-results) for the half-ink
 * GL frame; no assertion is changed.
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

async function launch(label: string): Promise<{ page: Page; pageErrors: string[]; notes: string[] }> {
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
    args: [...e2eLaunchArgs(label), '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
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

// ---- DIAG (wip/webgldiag, never lands): the half-ink GL frame (soak 49110703777, macOS shard 4: GL shots fell from
// ~12.5k to 6654 text pixels ~1 s after the canvas attached). Logging and saved PNGs only; no assertion changes.

/** DIAG: textPixels' count split into 8 horizontal bands (top to bottom) and 8 vertical bands (left to right). */
function diagBands(png: Buffer): { w: number; h: number; total: number; rows: number[]; cols: number[] } {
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
  const rows = new Array<number>(8).fill(0)
  const cols = new Array<number>(8).fill(0)
  let total = 0
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4
      if (Math.abs(img.data[i] - br) + Math.abs(img.data[i + 1] - bgG) + Math.abs(img.data[i + 2] - bb) > 60) {
        total++
        rows[Math.min(7, Math.floor((y * 8) / img.height))]++
        cols[Math.min(7, Math.floor((x * 8) / img.width))]++
      }
    }
  }
  return { w: img.width, h: img.height, total, rows, cols }
}

function diagBandsText(b: ReturnType<typeof diagBands>): string {
  return `${b.w}x${b.h} ink=${b.total} rows=[${b.rows.join(',')}] cols=[${b.cols.join(',')}]`
}

/** DIAG: the pane's canvases (backing store vs CSS size), devicePixelRatio, the .xterm-screen box, xterm's grid. */
async function diagGeom(page: Page, id: string): Promise<string> {
  return page.evaluate((tid) => {
    const pane = document.querySelector(`[data-terminal-id="${tid}"]`)
    const screen = pane?.querySelector('.xterm-screen')
    const box = screen?.getBoundingClientRect()
    const canvases = screen ? Array.from(screen.querySelectorAll('canvas')) : []
    const cv = canvases.map((c) => `${c.className || 'gl'}:${c.width}x${c.height}/client ${c.clientWidth}x${c.clientHeight}/style ${c.style.width}x${c.style.height}`).join(';')
    const size = (window as unknown as { __termpolis_terminal_size?: (id?: string) => { cols: number; rows: number } | null }).__termpolis_terminal_size?.(tid)
    const b = box ? `${box.x.toFixed(1)},${box.y.toFixed(1)} ${box.width.toFixed(1)}x${box.height.toFixed(1)}` : 'none'
    return `dpr=${window.devicePixelRatio} screen=${b} grid=${size ? `${size.cols}x${size.rows}` : '?'} canvases=[${cv}]`
  }, id)
}

/**
 * DIAG control arm: the WebGL canvas read back with toDataURL. xterm's WebglAddon is built with preserveDrawingBuffer
 * false (TerminalPane.tsx `new WebglAddon()`), so a read after the frame is composited gets a cleared buffer. The read
 * is therefore made in a microtask right after xterm's next draw call on that context (inside the same rAF task,
 * before compositing): drew=true means the PNG is the frame xterm just drew, drew=false (no draw within 500 ms) means
 * it was read without a fresh draw and is likely blank. Only the unclassed canvas in .xterm-screen is asked for its
 * webgl2 context (the 2D layers carry an xterm-*-layer class), so no new context is ever made here.
 */
async function diagReadback(page: Page, id: string): Promise<{ png: Buffer | null; drew: boolean; note: string }> {
  const r = await page.evaluate((tid) => new Promise<{ url: string | null; drew: boolean; note: string }>((resolve) => {
    const screen = document.querySelector(`[data-terminal-id="${tid}"] .xterm-screen`)
    const canvas = screen ? Array.from(screen.querySelectorAll('canvas')).find((c) => !/-layer\b/.test(c.className)) : undefined
    if (!canvas) { resolve({ url: null, drew: false, note: 'no gl canvas' }); return }
    const gl = canvas.getContext('webgl2') as (WebGL2RenderingContext & Record<string, unknown>) | null
    if (!gl) { resolve({ url: null, drew: false, note: 'no webgl2 context on the canvas' }); return }
    const names = ['drawElementsInstanced', 'drawArraysInstanced', 'drawElements', 'drawArrays'] as const
    let done = false
    const restore = (): void => { for (const n of names) delete gl[n] }
    const read = (drew: boolean, note: string): void => {
      if (done) return
      done = true
      restore()
      try { resolve({ url: canvas.toDataURL('image/png'), drew, note: `${note} attrs.pdb=${gl.getContextAttributes()?.preserveDrawingBuffer} lost=${gl.isContextLost()}` }) } catch (e) { resolve({ url: null, drew, note: `toDataURL threw: ${String(e)}` }) }
    }
    for (const n of names) {
      const proto = Object.getPrototypeOf(gl) as Record<string, (...a: unknown[]) => unknown>
      const fn = proto[n]
      gl[n] = function (this: unknown, ...args: unknown[]) {
        const out = fn.apply(gl, args)
        queueMicrotask(() => read(true, `after ${n}`))
        return out
      }
    }
    setTimeout(() => read(false, 'no draw in 500 ms'), 500)
  }), id)
  return { png: r.url ? Buffer.from(r.url.slice(r.url.indexOf(',') + 1), 'base64') : null, drew: r.drew, note: r.note }
}

/** DIAG: geometry, bands and the read-back control for one shot; saves both PNGs when `save` names them. */
async function diagShot(page: Page, id: string, png: Buffer, save: string | null): Promise<string> {
  const geom = await diagGeom(page, id)
  const rb = await diagReadback(page, id)
  if (save) {
    const shotPath = test.info().outputPath(`diag-${save}-shot.png`)
    fs.writeFileSync(shotPath, png)
    await test.info().attach(`diag-${save}-shot`, { path: shotPath, contentType: 'image/png' })
    if (rb.png) {
      const rbPath = test.info().outputPath(`diag-${save}-readback.png`)
      fs.writeFileSync(rbPath, rb.png)
      await test.info().attach(`diag-${save}-readback`, { path: rbPath, contentType: 'image/png' })
    }
  }
  const rbText = rb.png ? diagBandsText(diagBands(rb.png)) : 'none'
  return `shot{${diagBandsText(diagBands(png))}} ${geom} readback{drew=${rb.drew} ${rb.note} ${rbText}}${save ? ` saved=diag-${save}` : ''}`
}
// ---- end DIAG helpers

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

  test('OF-34: a pane on the DOM with scrollback and streaming output moves to the WebGL canvas, keeps every line, never shows blank, and still echoes', async () => {
    const launched = await launch(`webgl-late-${test.info().retry}`)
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
    let diagBaselinePng: Buffer | null = null // DIAG
    for (let i = 0; i < 10; i++) {
      const shot = await page.screenshot({ clip }) // DIAG: kept (was passed straight to textPixels; same count)
      baseline.push(textPixels(shot))
      if (i === 9) diagBaselinePng = shot // DIAG
      await page.waitForTimeout(50)
    }
    const floor = median(baseline) / 2
    console.log(`text pixels before the release: ${baseline.join(' ')} (floor ${floor})`)
    // DIAG: the DOM baseline's bands and geometry, to set against the GL shots' (its PNG saved as diag-baseline-shot).
    if (diagBaselinePng) {
      const p = test.info().outputPath('diag-baseline-shot.png')
      fs.writeFileSync(p, diagBaselinePng)
      await test.info().attach('diag-baseline-shot', { path: p, contentType: 'image/png' })
      console.log(`DIAG baseline: clip=${JSON.stringify(clip)} shot{${diagBandsText(diagBands(diagBaselinePng))}} ${await diagGeom(page, id)}`)
    }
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
    const diagLines: string[] = [] // DIAG
    let diagSaved = 0 // DIAG: PNG pairs saved (first GL shot + every below-floor shot, at most 8)
    while (Date.now() - released < 20_000 && !enough()) {
      const started = Date.now()
      const gl = (await glPanes(page)).includes(id)
      const shot = await page.screenshot({ clip }) // DIAG: kept (was passed straight to textPixels; same count)
      const text = textPixels(shot)
      if (gl && attachedAt === null) attachedAt = started
      shots.push({ ms: started - released, text, gl })
      // DIAG: every GL shot gets geometry, bands and the read-back control; the first and every below-floor one is saved.
      if (gl) {
        const save = diagSaved < 8 && (diagSaved === 0 || text < floor) ? `swap-${shots.length - 1}-${started - released}ms${text < floor ? '-DARK' : ''}` : null
        if (save) diagSaved++
        diagLines.push(`${started - released}ms ink=${text}${text < floor ? ' DARK' : ''} ${await diagShot(page, id, shot, save)}`)
      }
      const wait = 50 - (Date.now() - started)
      if (wait > 0) await page.waitForTimeout(wait)
    }
    const frameLog = await stopFrameLog(page)
    // DIAG: 3 s more of shots after the asserted window and after the frame log stopped (so neither the shots nor the
    // frame log the assertions read cover more than before), logged only: whether a half-ink state stays or clears.
    const diagPostFrom = Date.now()
    while (Date.now() - diagPostFrom < 3000) {
      const started = Date.now()
      const shot = await page.screenshot({ clip })
      const text = textPixels(shot)
      const save = diagSaved < 8 && text < floor ? `post-${started - released}ms-DARK` : null
      if (save) diagSaved++
      diagLines.push(`post ${started - released}ms ink=${text}${text < floor ? ' DARK' : ''} ${await diagShot(page, id, shot, save)}`)
      const wait = 150 - (Date.now() - started)
      if (wait > 0) await page.waitForTimeout(wait)
    }
    console.log(`DIAG floor=${floor} attachedAt=${attachedAt === null ? 'never' : attachedAt - released}ms\n${diagLines.map((l) => `DIAG ${l}`).join('\n')}`)
    console.log(`shots through the swap (ms:text:gl): ${shots.map((x) => `${x.ms}:${x.text}:${x.gl ? 1 : 0}`).join(' ')}`)
    const t0 = frameLog.runs.length ? frameLog.runs[0][0] : 0
    console.log(`frame log through the swap (${frameLog.frames} frames; ms from its start:state x frames): ${frameLog.runs.map((r) => `${(r[0] - t0).toFixed(0)}:${r[1]}x${r[2]}`).join(' ')}`)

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
