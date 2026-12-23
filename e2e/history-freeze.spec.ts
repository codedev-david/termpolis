/**
 * The history views open and answer on a profile with months of history, on a slow computer.
 *
 * 2.0.0-rc.10 (David, 2026-12-22): "the whole app freezes up if you look at the history". Past AI Sessions drew every session (2,132)
 * and the command history every match (8,685 for one letter); with the computer busy, that held the window for about ten seconds.
 * Here the page's CPU is slowed six times (the DevTools throttle) and the longest time the window did nothing else is measured.
 *
 *   1. Past AI Sessions: opens on 2,132 sessions, shows more on request, and its filter finds the oldest one.
 *   2. Command history: one letter that matches thousands of 9,090 commands.
 *   3. The conversation reader on a long transcript: main keeps answering while it parses.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { _electron as electron } from 'playwright'
import fs from 'fs'
import path from 'path'
import { dismissOnboarding, e2eLaunchArgs, e2eUserDataDir, ensureE2eBuild, quitApp } from './helpers/launch'
import { chooserShimEnv, makeChooserHome, readMockLog, removeChooserHome, seedRegistry, type ChooserHome } from './helpers/chooserFixture'

const LABEL = 'history-freeze'
const SESSIONS = 2_132
const PROJECTS = 198
const COMMANDS = 9_090
const SLOWER = 6
/** The longest the window may do nothing else. Drawing every row takes several times this at the same slowdown. */
const MAX_GAP_MS = 2_500
const MAX_MAIN_GAP_MS = 500
const LONG_TURNS = 40_000

let app: ElectronApplication
let page: Page
let home: ChooserHome
let userData: string

const turn = (role: 'user' | 'assistant', text: string, cwd: string, at: number): string =>
  JSON.stringify({ type: role, sessionId: 's', cwd, timestamp: new Date(at).toISOString(), message: { role, content: role === 'user' ? text : [{ type: 'text', text }] } })

function seedHistory(): void {
  const now = Date.now()
  const root = path.join(home.home, '.claude', 'projects')
  for (let p = 0; p < PROJECTS; p++) fs.mkdirSync(path.join(root, `-work-project-${p}`), { recursive: true })
  for (let i = 0; i < SESSIONS; i++) {
    const cwd = `/work/project-${i % PROJECTS}`
    const at = now - (i + 60) * 60_000
    const file = path.join(root, `-work-project-${i % PROJECTS}`, `session-${i}.jsonl`)
    fs.writeFileSync(file, `${turn('user', `please look at item number ${i}.`, cwd, at)}\n${turn('assistant', 'Done.', cwd, at)}\n`)
    fs.utimesSync(file, at / 1000, at / 1000)
  }
  // The long one: Claude Code's folder name for the project, as the app works it out (every character but a letter or digit is "-").
  const cwd = fs.realpathSync(home.project)
  const dir = path.join(root, cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  fs.mkdirSync(dir, { recursive: true })
  const lines = Array.from({ length: LONG_TURNS }, (_, i) => turn(i % 2 ? 'assistant' : 'user', `${i === 0 ? 'zebra crossing ' : ''}${'words of a long talk '.repeat(100)}`, cwd, now - LONG_TURNS + i))
  fs.writeFileSync(path.join(dir, 'long.jsonl'), `${lines.join('\n')}\n`)

  const history: Record<string, unknown[]> = {}
  for (let i = 0; i < COMMANDS; i++) {
    const terminalId = `old-${i % 558}`
    ;(history[terminalId] ??= []).push({ terminalId, terminalName: `Terminal ${i % 558}`, command: `echo line ${i} of the seeded history`, timestamp: now - i * 1_000 })
  }
  fs.writeFileSync(path.join(userData, 'history.json'), JSON.stringify(history))
}

/** The longest the window did nothing else while `act` ran and for a second after. */
async function longestGap(act: () => Promise<void>): Promise<number> {
  await page.evaluate(() => {
    const g = globalThis as unknown as { __gap: { worst: number; last: number; timer?: ReturnType<typeof setInterval> } }
    clearInterval(g.__gap?.timer)
    g.__gap = { worst: 0, last: performance.now() }
    g.__gap.timer = setInterval(() => {
      const now = performance.now()
      g.__gap.worst = Math.max(g.__gap.worst, now - g.__gap.last)
      g.__gap.last = now
    }, 20)
  })
  await act()
  await page.waitForTimeout(1_000)
  return page.evaluate(() => {
    const g = (globalThis as unknown as { __gap: { worst: number; last: number; timer?: ReturnType<typeof setInterval> } }).__gap
    clearInterval(g.timer)
    return Math.round(Math.max(g.worst, performance.now() - g.last))
  })
}

test.beforeAll(async () => {
  ensureE2eBuild()
  home = makeChooserHome()
  userData = e2eUserDataDir(LABEL)
  seedRegistry(userData, home)
  seedHistory()
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === 'string' && !/^(CLAUDE|CODEX|ANTHROPIC|OPENAI|GEMINI|AGY|TERMPOLIS_LIMIT|PROMPT_COMMAND$)/i.test(k)) env[k] = v
  }
  app = await electron.launch({
    args: e2eLaunchArgs(LABEL),
    env: {
      ...env,
      // On macOS a changed HOME also moves the login keychain; test 3, which needs it, is skipped there.
      ...(process.platform === 'darwin' ? {} : { HOME: home.home, USERPROFILE: home.home }),
      NODE_ENV: 'test',
      TERMPOLIS_TEST_AGENT_HOME: home.home,
      TERMPOLIS_TEST_PROJECT_CWD: home.project,
      MOCK_AGENTS_HOME: home.home,
      MOCK_AGENTS_USERDATA: userData,
      ...chooserShimEnv(),
    },
  })
  page = await app.firstWindow()
  await dismissOnboarding(page)
  await page.waitForLoadState('domcontentloaded')
  // Past AI Sessions sits on an agent's pane.
  const launch = page.locator('button[title^="Launch Claude Code"]').first()
  await expect(launch).toBeVisible({ timeout: 30_000 })
  await launch.click()
  await expect.poll(() => readMockLog(home).some((e) => e.agent === 'claude' && e.event === 'start'), { timeout: 75_000, message: 'the agent started' }).toBe(true)
  await expect(page.getByTestId('past-ai-sessions-btn').first()).toBeVisible({ timeout: 30_000 })
  const cdp = await app.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: SLOWER })
})

test.afterAll(async () => {
  await quitApp(app)
  if (home) removeChooserHome(home)
})

test.describe('History views on a slow computer with months of history', () => {
  test.setTimeout(180_000)

  test('1. Past AI Sessions', async () => {
    const rows = page.getByTestId('past-ai-session-row')
    const opened = await longestGap(async () => {
      await page.getByTestId('past-ai-sessions-btn').first().click()
      await expect(rows.first()).toBeVisible({ timeout: 90_000 })
    })
    console.log(`[history-freeze] Past AI Sessions: longest gap ${opened} ms, ${await rows.count()} rows`)
    expect(opened).toBeLessThan(MAX_GAP_MS)
    await expect(page.getByText(new RegExp(`${SESSIONS + 1} sessions across`))).toBeVisible()
    const before = await rows.count()
    await page.getByTestId('past-ai-sessions-more').click()
    await expect.poll(() => rows.count()).toBeGreaterThan(before)
    await page.getByPlaceholder(/filter/i).fill(`item number ${SESSIONS - 1}.`)
    await expect(rows).toHaveCount(1, { timeout: 30_000 })
    await page.keyboard.press('Escape')
    if (await rows.count() > 0) await page.keyboard.press('Escape')
    await expect(rows).toHaveCount(0)
  })

  test('2. Command history', async () => {
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+H' : 'Control+Shift+H')
    const box = page.getByPlaceholder(/search.*history/i)
    await expect(box).toBeVisible({ timeout: 30_000 })
    const typed = await longestGap(async () => {
      await box.fill('e')
      await expect(page.getByText('echo line 0 of the seeded history')).toBeVisible({ timeout: 90_000 })
    })
    console.log(`[history-freeze] command history: longest gap ${typed} ms`)
    expect(typed).toBeLessThan(MAX_GAP_MS)
    await page.keyboard.press('Escape')
    await expect(box).toHaveCount(0)
  })

  test('3. The conversation reader on a long transcript', async () => {
    test.skip(process.platform === 'darwin', 'the reader looks in the real home, which a macOS run must not move')
    await app.evaluate(() => {
      const g = globalThis as unknown as { __mainGap: { worst: number; last: number } }
      g.__mainGap = { worst: 0, last: Date.now() }
      setInterval(() => {
        const now = Date.now()
        g.__mainGap.worst = Math.max(g.__mainGap.worst, now - g.__mainGap.last)
        g.__mainGap.last = now
      }, 10)
    })
    const read = await page.evaluate(async (cwd) => {
      const api = (window as unknown as { termpolis: { readActiveConversation(c: string, a: string): Promise<{ data?: Array<{ text: string }> }> } }).termpolis
      const { data } = await api.readActiveConversation(cwd, 'claude')
      return { turns: data?.length ?? 0, zebra: data?.some((t) => t.text.includes('zebra crossing')) ?? false }
    }, home.project)
    const worst = await app.evaluate(() => (globalThis as unknown as { __mainGap: { worst: number } }).__mainGap.worst)
    console.log(`[history-freeze] conversation reader: ${read.turns} turns, main's longest gap ${worst} ms`)
    expect(read).toEqual({ turns: LONG_TURNS, zebra: true })
    expect(worst).toBeLessThan(MAX_MAIN_GAP_MS)
  })
})
