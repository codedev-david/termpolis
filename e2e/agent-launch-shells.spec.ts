/**
 * An agent launched from the sidebar really starts, whatever the person's shell files do.
 *
 * 2.0.0-rc.10 (David, 2026-12-22): on Windows a launch types its agent only once the shell's prompt mark has come. A .bashrc that
 * assigns PROMPT_COMMAND took the mark away, so every launch sat at "Starting Claude Code… / Waiting for the shell…" and nothing was
 * ever typed. Each case here clicks the sidebar's own button, answers the folder picker, and waits for the agent to be running and
 * drawn: the mock agents (e2e/mocks/mock-agents.cjs, first on PATH) log their start and draw the real box. The shell files are
 * scratch ones, in the scratch home.
 *
 *   1. to 3. Claude Code, Codex and Gemini from the built-in profiles, with shell files that take the prompt hook over.
 *   4. (Windows) A PROMPT_COMMAND the person made readonly: no mark can come, and the agent still starts.
 *   5. (Windows) A .bashrc that ends in another bash: no mark comes either, and the agent still starts.
 *   6. and 7. (Windows) A profile saved with PowerShell, and one with cmd.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { _electron as electron } from 'playwright'
import fs from 'fs'
import path from 'path'
import { dismissOnboarding, e2eLaunchArgs, e2eUserDataDir, ensureE2eBuild, quitApp } from './helpers/launch'
import { EMAILS, chooserShimEnv, makeChooserHome, readMockLog, removeChooserHome, seedRegistry } from './helpers/chooserFixture'
import type { ChooserHome } from './helpers/chooserFixture'
import { titled } from './helpers/titled'

type Agent = 'claude' | 'codex' | 'agy'

const LABEL = 'agent-launch-shells'
const WIN = process.platform === 'win32'
/** A row of each mock's box footer: the agent has drawn its box and can be typed to. */
const BOX_FOOTER: Record<Agent, string> = { claude: 'bypass permissions on', codex: 'gpt-5.6-sol medium', agy: '? for shortcuts' }
const SAVED = ['powershell', 'cmd'].map((shell) => ({ id: `claude-${shell}`, name: `Saved ${shell}`, icon: 'fa-solid fa-robot', command: 'claude', shell, color: '#D97706' }))

/** What prompt themes and history tools do in a real .bashrc: PROMPT_COMMAND is assigned, not added to. */
const TAKES_THE_HOOK = "PROMPT_COMMAND='history -a'\nPS1='\\w \\$ '\n"

let app: ElectronApplication
let page: Page
let home: ChooserHome
let userData: string

const bashrc = (text: string): void => fs.writeFileSync(path.join(home.home, '.bashrc'), text)

interface Term { id: string; agentCommand: string; shellType: string }
const terminals = (): Promise<Term[]> => page.evaluate(() => {
  const hook = (window as unknown as { __termpolis_test_state?: () => { terminals: Array<Record<string, unknown>> } }).__termpolis_test_state
  return (hook?.().terminals ?? []).map((t) => ({ id: String(t.id), agentCommand: String(t.agentCommand ?? ''), shellType: String(t.shellType ?? '') }))
})
const screen = (id: string): Promise<string> => page.evaluate(
  (terminalId) => (window as unknown as { __termpolis_terminal_text?: (id?: string) => string }).__termpolis_terminal_text?.(terminalId) ?? '', id)
const starts = (agent: Agent): number => readMockLog(home).filter((e) => e.agent === agent && e.event === 'start').length

/** Clicks the launch button whose title starts with `title` and waits until its agent runs and has drawn its box. */
async function launches(title: string, agent: Agent): Promise<void> {
  const before = new Set((await terminals()).map((t) => t.id))
  const started = starts(agent)
  const clicked = Date.now()
  await page.locator(`button${titled(title, '^')}`).first().click()
  let t: Term | undefined
  await expect.poll(async () => {
    const anyway = page.locator('[data-testid="launch-ask-anyway"]')
    if (await anyway.count() > 0) await anyway.first().click({ timeout: 5_000 }).catch(() => undefined)
    t = (await terminals()).find((x) => !before.has(x.id) && x.agentCommand !== '')
    return t !== undefined
  }, { timeout: 60_000, message: `a new terminal for "${title}"` }).toBe(true)
  const id = (t as Term).id
  await expect.poll(() => starts(agent), { timeout: 75_000, message: `"${title}" typed its agent and it started` }).toBe(started + 1)
  console.log(`[agent-launch-shells] ${title} (${(t as Term).shellType}): started ${Date.now() - clicked} ms after the click`)
  await expect.poll(() => screen(id), { timeout: 30_000, message: `the mock ${agent}'s box` }).toContain(BOX_FOOTER[agent])
  await expect(page.locator('[data-testid="launch-stall"]'), 'no "waiting for the shell" card is left').toHaveCount(0)
  // Typed once: a second start would be the agent's command typed into the agent.
  expect(starts(agent)).toBe(started + 1)
}

test.beforeAll(async () => {
  ensureE2eBuild()
  home = makeChooserHome()
  userData = e2eUserDataDir(LABEL)
  seedRegistry(userData, home)
  fs.writeFileSync(path.join(home.home, '.bash_profile'), 'if [ -r ~/.bashrc ]; then . ~/.bashrc; fi\n')
  bashrc(TAKES_THE_HOOK)
  fs.writeFileSync(path.join(home.home, '.zshrc'), "precmd() { :; }\nprecmd_functions=()\nPROMPT='%~ %# '\n")
  fs.writeFileSync(path.join(userData, 'session.json'), JSON.stringify({
    terminals: [], workspaces: [], viewMode: 'tabs',
    defaultShell: WIN ? 'powershell' : process.platform === 'darwin' ? 'zsh' : 'bash',
    aiProfiles: WIN ? SAVED : [],
  }))
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    // A developer's own profile variables must not reach the app or its terminals.
    if (typeof v === 'string' && !/^(CLAUDE|CODEX|ANTHROPIC|OPENAI|GEMINI|AGY|TERMPOLIS_LIMIT|PROMPT_COMMAND$)/i.test(k)) env[k] = v
  }
  app = await electron.launch({
    args: e2eLaunchArgs(LABEL),
    env: {
      ...env,
      // The scratch shell files. On macOS only zsh is pointed at them: a changed HOME also moves the login keychain.
      ...(process.platform === 'darwin' ? { ZDOTDIR: home.home } : { HOME: home.home }),
      NODE_ENV: 'test',
      TERMPOLIS_TEST_AGENT_HOME: home.home,
      TERMPOLIS_TEST_PROJECT_CWD: home.project,
      MOCK_AGENTS_HOME: home.home,
      MOCK_AGENTS_USERDATA: userData,
      MOCK_AGY_NEW_EMAIL: EMAILS.agyTwo,
      ...chooserShimEnv(),
    },
  })
  page = await app.firstWindow()
  await dismissOnboarding(page)
  await page.waitForLoadState('domcontentloaded')
  await expect(page.locator(`button${titled('Launch Claude Code', '^')}`).first()).toBeVisible({ timeout: 30_000 })
})

// eslint-disable-next-line no-empty-pattern
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return
  try {
    const log = fs.readFileSync(path.join(userData, 'app.log'), 'utf-8').split('\n').filter((l) => /\[launch\]|\[switch gate\]/.test(l))
    console.log(`[agent-launch-shells] ${testInfo.title}: app.log\n${log.join('\n') || '(no launch lines)'}`)
    for (const t of await terminals()) {
      console.log(`[agent-launch-shells] terminal ${t.id} (${t.shellType}, ${t.agentCommand}):\n${(await screen(t.id)).split('\n').slice(-20).map((r) => JSON.stringify(r)).join('\n')}`)
    }
  } catch (e) {
    console.log(`[agent-launch-shells] ${testInfo.title}: nothing to print (${String(e)})`)
  }
})

test.afterAll(async () => {
  await quitApp(app)
  if (home) removeChooserHome(home)
})

// Not serial: each case launches its own terminal, so one that fails says nothing about the next.
test.describe('An agent launched from the sidebar starts', () => {
  test.setTimeout(200_000)

  test('1. Claude Code, with shell files that take the prompt hook over', () => launches('Launch Claude Code', 'claude'))
  test('2. OpenAI Codex, the same', () => launches('Launch OpenAI Codex', 'codex'))
  test('3. Gemini, the same', () => launches('Launch Gemini', 'agy'))

  test('4. a readonly PROMPT_COMMAND: no mark can come', async () => {
    test.skip(!WIN, 'only a Windows launch waits for the mark')
    bashrc(`${TAKES_THE_HOOK}readonly PROMPT_COMMAND\n`)
    await launches('Launch Claude Code', 'claude')
  })

  test('5. a .bashrc that ends in another bash: no mark comes', async () => {
    test.skip(!WIN, 'only a Windows launch waits for the mark')
    bashrc('unset PROMPT_COMMAND\nexec bash --norc --noprofile\n')
    await launches('Launch Claude Code', 'claude')
  })

  test('6. a profile saved with PowerShell', async () => {
    test.skip(!WIN, 'a Windows shell')
    await launches('Launch Saved powershell', 'claude')
  })

  test('7. a profile saved with cmd', async () => {
    test.skip(!WIN, 'a Windows shell')
    await launches('Launch Saved cmd', 'claude')
  })
})
