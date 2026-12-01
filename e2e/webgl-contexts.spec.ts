/**
 * WebGL contexts: terminals and the 3D map share Chromium's limit of 16 active contexts per page
 * (content/renderer/webgraphicscontext3d_provider_impl.cc, Chromium 150 in Electron 43). Past it
 * Chromium loses the least recently flushed context with no throw and no warning.
 *
 * The CI runners have no GPU, so the app keeps terminals on the DOM renderer there. These specs put
 * two test-only scripts in the page before it loads (e2e/helpers/webglHarness.ts): a spoof that makes
 * the hardware probe answer yes, and a record of every WebGL context the page makes and loses. The
 * app is launched on SwiftShader, as the map specs are, so the page has WebGL at all.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { dismissOnboarding, e2eLaunchArgs, e2eUserDataDir, ensureE2eBuild, quitApp } from './helpers/launch'
import { CONTEXT_RECORD_SCRIPT, GPU_SPOOF_SCRIPT, liveContexts, readContexts, spoofAnswers } from './helpers/webglHarness'

const SHELL = process.platform === 'win32' ? 'powershell' : 'bash'

let app: ElectronApplication | null = null

interface Launched {
  page: Page
  pageErrors: string[]
  consoleErrors: string[]
}

/** A session holding one workspace of `count` plain terminals, in tab view. */
function seedSession(label: string, count: number): void {
  const terminals = Array.from({ length: count }, (_, i) => ({
    name: `T${i + 1}`, color: '#3b82f6', shellType: SHELL, cwd: process.cwd(), fontSize: 14, theme: 'dark', fontFamily: 'monospace',
  }))
  fs.writeFileSync(path.join(e2eUserDataDir(label), 'session.json'), JSON.stringify({
    terminals: [],
    workspaces: [{ id: `ws-${label}`, name: `WS-${label}`, terminals }],
    defaultShell: SHELL,
    viewMode: 'tabs',
  }))
}

async function launch(label: string): Promise<Launched> {
  app = await electron.launch({
    // Software GL (SwiftShader), as e2e/helpers/world.ts launches the map: a runner with no GPU has no WebGL
    // without it (Chromium no longer falls back to SwiftShader on its own).
    args: [...e2eLaunchArgs(label), '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    env: { ...(process.env as Record<string, string>), NODE_ENV: 'test', TERMPOLIS_TEST_AGENTS: '1' },
  })
  // Before the window exists, so both scripts are in the document from its first byte.
  for (const content of [GPU_SPOOF_SCRIPT, CONTEXT_RECORD_SCRIPT]) await app.context().addInitScript({ content })
  const page = await app.firstWindow()
  const pageErrors: string[] = []
  const consoleErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(`${e.name}: ${e.message}\n${e.stack ?? ''}`))
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()) })
  await page.waitForLoadState('domcontentloaded')
  await dismissOnboarding(page)
  return { page, pageErrors, consoleErrors }
}

async function activateWorkspace(page: Page, label: string, count: number): Promise<string[]> {
  const expand = page.locator('button[title="Expand sidebar"]')
  if (await expand.isVisible().catch(() => false)) await expand.click()
  await page.locator('aside').locator(`text=WS-${label}`).first().click()
  await expect.poll(async () => (await terminalIds(page)).length, { timeout: 30_000 }).toBe(count)
  return terminalIds(page)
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

test.describe.serial('WebGL contexts', () => {
  test.setTimeout(180_000)

  test.beforeAll(() => { ensureE2eBuild() })
  test.afterEach(async () => { await quitApp(app); app = null })

  test('pin: under the test GPU spoof, xterm WebGL panes draw, type and tear down with no page error', async () => {
    const label = `webgl-spike-${test.info().retry}`
    seedSession(label, 4)
    const { page, pageErrors, consoleErrors } = await launch(label)
    const ids = await activateWorkspace(page, label, 4)

    await page.locator('button[title="Split View"]').first().click()
    // Every split pane is on screen: each takes a WebGL context in its .xterm.
    await expect.poll(async () => liveContexts(await readContexts(page)).filter((c) => c.kind === 'terminal' && c.inTerminal).length, { timeout: 20_000 }).toBe(4)
    expect(await spoofAnswers(page)).toBeGreaterThan(0)
    // The real GL under the spoof (the vendor is not spoofed): SwiftShader on a runner.
    console.log(`spike GL vendor: ${await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2')
      const dbg = gl?.getExtension('WEBGL_debug_renderer_info')
      const vendor = dbg && gl ? String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL)) : 'none'
      gl?.getExtension('WEBGL_lose_context')?.loseContext()
      return vendor
    })}`)
    for (const id of ids) await expect(page.locator(`[data-terminal-id="${id}"] .xterm-rows`)).toHaveCount(0)

    // Typing reaches the shell and its echo comes back into the WebGL pane's buffer.
    const target = ids[1]
    await page.locator(`[data-terminal-id="${target}"] .xterm`).first().click()
    await page.waitForTimeout(1500)
    await page.keyboard.type('echo ctxevict_spike_$((6*7))', { delay: 20 })
    await page.keyboard.press('Enter')
    // bash's arithmetic and PowerShell's subexpression both expand $((6*7)) to 42: only the shell's output says 42.
    await expect.poll(() => terminalText(page, target), { timeout: 20_000 }).toContain('ctxevict_spike_42')

    // A while drawing, then back to tabs: the split panes unmount and their addons dispose.
    await page.waitForTimeout(8000)
    await page.locator('button[title="Tab View"]').first().click()
    await page.waitForTimeout(5000)
    await page.locator('button[title="Split View"]').first().click()
    await page.waitForTimeout(5000)

    const record = await readContexts(page)
    console.log(`spike contexts: ${JSON.stringify(record.map((c) => [c.id, c.kind, c.contextLost, c.collected, c.lostAt.length]))}`)
    console.log(`spike console errors: ${JSON.stringify(consoleErrors.slice(0, 20))}`)
    expect(pageErrors, pageErrors.join('\n---\n')).toEqual([])
    await page.screenshot({ path: test.info().outputPath('split-webgl.png') })
  })
})
