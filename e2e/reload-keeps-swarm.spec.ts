/**
 * A page loaded again ("Reload app", or its process died) goes on where the last one stood: a swarm under way is
 * watched to its end, and no running terminal is lost: not a hidden worker, not one opened a moment before.
 * (e2e/world-everything-freeze.spec.ts, part H, does the same with the map open.)
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { _electron as electron } from 'playwright'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { e2eLaunchArgs, dismissOnboarding, dismissOverlays, e2eUserDataDir, e2eShimEnv, quitApp, ensureE2eBuild, waitForAppReady } from './helpers/launch'

const LABEL = 'reload-keeps-swarm'
const TASK_FILE = path.join(os.homedir(), '.termpolis-conductor-task.md')
const shell = process.platform === 'win32' ? 'powershell' : 'bash'

interface State {
  terminals: { id: string; name: string; hidden?: boolean; isConductor?: boolean }[]
  swarmActive: boolean
  swarmAgents: { terminalId: string; agentName: string; role: string }[]
  swarmCompletionSummary: { message: string } | null
  sessionRestored: boolean
}

let app: ElectronApplication
let page: Page

const userFile = (name: string): string => fs.readFileSync(path.join(e2eUserDataDir(LABEL), name), 'utf-8').trim()

async function mcp(name: string, args: Record<string, unknown>): Promise<any> {
  const res = await fetch(`http://127.0.0.1:${userFile('mcp-port')}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userFile('mcp-token')}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const body = await res.json()
  expect(body.error, `${name} answered`).toBeUndefined()
  // The answer is its first line: a note to the agent can follow it.
  return JSON.parse(body.result.content[0].text.split('\n')[0])
}

/** What a terminal printed, one line of it starting with `line`: the command typed does not, however it is wrapped. */
async function expectPrinted(terminalId: string, line: string, message: string): Promise<void> {
  await expect.poll(async () => (await mcp('read_output', { terminalId })).output
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b\[[0-9;?]*[A-Za-z]/g, '').split(/[\r\n]+/), { message, timeout: 30_000 })
    .toContainEqual(expect.stringMatching(new RegExp(`^${line}\\s*$`)))
}

// Asked through main: Playwright lets go of a page whose process died, though the app loads it again. What is asked
// of a page that goes away meanwhile is never answered: 5 s, and the caller asks again.
const state = (): Promise<State | undefined> => app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows()[0].webContents
  if (w.isCrashed()) return undefined
  return Promise.race([
    w.executeJavaScript('window.__termpolis_test_state?.()').catch(() => undefined),
    new Promise((r) => setTimeout(r, 5_000)),
  ])
}).catch(() => undefined) as Promise<State | undefined>

const restored = async (): Promise<State | undefined> => {
  const s = await state()
  return s?.sessionRestored ? s : undefined
}
const ids = (s: State | undefined): string[] | undefined => s?.terminals.map((t) => t.id).sort()

test.describe.serial('a page loaded again', () => {
  test.beforeAll(async () => {
    ensureE2eBuild()
    fs.rmSync(TASK_FILE, { force: true })
    app = await electron.launch({
      args: e2eLaunchArgs(LABEL),
      env: {
        ...process.env,
        NODE_ENV: 'test',
        TERMPOLIS_TEST_AGENTS: '1',
        TERMPOLIS_TEST_TIMING: '1',
        TERMPOLIS_TEST_PROJECT_CWD: path.resolve('.'),
        ...e2eShimEnv(LABEL),
      },
    })
    page = await app.firstWindow()
    await dismissOnboarding(page)
    await waitForAppReady(page)
    await expect.poll(() => { try { return Number(userFile('mcp-port')) > 0 && userFile('mcp-token').length > 20 } catch { return false } },
      { message: 'the MCP server is up', timeout: 30_000 }).toBe(true)
    await page.evaluate(() => (window as any).swarmAPI.clear())
  })

  test.afterAll(async () => {
    await quitApp(app)
    fs.rmSync(TASK_FILE, { force: true })
  })

  test('a swarm whose page is loaded again under way still has its workers, and is seen to end', async () => {
    test.setTimeout(300_000)
    await page.keyboard.press('ControlOrMeta+Shift+S')
    await page.locator('.fixed').filter({ hasText: 'Swarm Dashboard' }).first().locator('button:has-text("Start Swarm")').first().click()
    const wizard = page.locator('.fixed').filter({ has: page.locator('h2:has-text("Start Swarm")') }).first()
    await expect(wizard.getByText('Describe what you want built', { exact: true })).toBeVisible({ timeout: 60_000 })
    await wizard.locator('textarea[placeholder*="contact form"]').first().fill('Build a small contact form')
    await wizard.locator('button:has-text("Launch Swarm")').first().click()

    // The pretend conductor's first worker is there, and it has more to do.
    const before = await page.waitForFunction(() => {
      const s = (window as any).__termpolis_test_state()
      return s.swarmAgents.length > 0 ? s : null
    }, null, { timeout: 90_000, polling: 50 }).then((h) => h.jsonValue() as Promise<State>)
    expect(before.swarmActive).toBe(true)
    expect(before.swarmCompletionSummary).toBeNull()
    await page.reload()

    await expect.poll(async () => (await restored())?.terminals.filter((t) => t.isConductor && t.hidden).length,
      { message: 'the conductor is back, hidden', timeout: 60_000 }).toBe(1)
    await expect.poll(async () => (await restored())?.swarmAgents.map((a) => a.role).sort(),
      { message: 'both workers are there, the one opened meanwhile too', timeout: 60_000 }).toEqual(['Add tests', 'Implement feature'])
    await expect.poll(async () => (await restored())?.swarmCompletionSummary?.message,
      { message: 'the swarm is seen to end', timeout: 90_000 }).toBeTruthy()
    expect((await restored())?.swarmActive).toBe(false)
  })

  test('a terminal opened a moment before is still there, and so is a worker, with what they said', async () => {
    test.setTimeout(300_000)
    await dismissOverlays(page)
    const { terminalId: worker } = await mcp('create_terminal', { name: 'Codex (Build UI)', shell, cwd: os.tmpdir() })
    await mcp('run_command', { terminalId: worker, command: 'echo said-by-the-worker' })
    await expectPrinted(worker, 'said-by-the-worker', 'it runs what is typed')

    await page.locator('button:has-text("+ Add Terminal")').first().click()
    await page.locator('h2:has-text("New Terminal")').locator('..').locator('input').first().fill('just opened')
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    const before = await page.waitForFunction(() => {
      const s = (window as any).__termpolis_test_state()
      return s.terminals.some((t: { name: string }) => t.name === 'just opened') ? s : null
    }, null, { timeout: 60_000, polling: 20 }).then((h) => h.jsonValue() as Promise<State>)
    expect(before.terminals.find((t) => t.id === worker)?.hidden).toBe(true)
    await page.reload()
    const same = async (how: string, all: string[]): Promise<void> => {
      await expect.poll(async () => ids(await restored()), { message: `${how}: the same terminals`, timeout: 60_000 }).toEqual([...all].sort())
      const s = (await restored())!
      expect(s.terminals.find((t) => t.id === worker)?.hidden, `${how}: the worker stays hidden`).toBe(true)
      expect(s.terminals.find((t) => t.name === 'just opened')?.hidden, `${how}: the user's own does not`).toBeFalsy()
      expect(s.swarmAgents.find((a) => a.terminalId === worker), `${how}: and is still a worker`).toMatchObject({ agentName: 'Codex', role: 'Build UI' })
      await mcp('run_command', { terminalId: worker, command: `echo after-${how}` })
      await expectPrinted(worker, `after-${how}`, `${how}: it runs what is typed`)
    }
    await same('reload', before.terminals.map((t) => t.id))

    // Its process dead, and a worker opened while no page is there. The reply to the first can be lost with the page.
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer() })
      .catch((e: Error) => { if (!/context was destroyed/.test(e.message)) throw e })
    const { terminalId: late } = await mcp('create_terminal', { name: 'Claude (Opened meanwhile)', shell, cwd: os.tmpdir() })
    await same('crash', [...before.terminals.map((t) => t.id), late])
    expect((await restored())!.swarmAgents.map((a) => a.role)).toContain('Opened meanwhile')
  })
})
