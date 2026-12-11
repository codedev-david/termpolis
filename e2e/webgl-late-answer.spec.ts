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
 * still echoes.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { HOLD_LOAD_ENV, dismissOnboarding, e2eLaunchArgs, e2eUserDataDir, ensureE2eBuild, firstWindowWithInitScripts, quitApp } from './helpers/launch'
import {
  CONTEXT_RECORD_SCRIPT, GPU_SPOOF_LATE_SCRIPT, glPanes, probeWorkers, readContexts, releaseLateAnswer, startBlankWatch, stopBlankWatch,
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
    const before = await terminalLines(page, id)
    await startBlankWatch(page, [id])
    const late = await releaseLateAnswer(page)
    expect(late.held, 'one probe worker was held past the deadline').toBe(1)

    await expect.poll(() => glPanes(page), { message: 'the pane moves to the WebGL canvas', timeout: 20_000 }).toContain(id)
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
    expect(await terminalText(page, id), 'the typed characters echoed').toContain('echo late_echo_$((6*7))')

    expect(await probeWorkers(page), 'no second probe: nothing was lost and asked again').toBe(1)
    expect(await glPanes(page)).toEqual([id])
    expect(pageErrors, pageErrors.join('\n---\n')).toEqual([])
    await page.screenshot({ path: test.info().outputPath('late-webgl.png') })
  })
})
