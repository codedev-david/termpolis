/**
 * Automatic fresh session on a profile connected before v1.55 (AUTORELAY, 1.63.6, T4 run 6).
 *
 * A Termpolis that connected Claude Code before the first-prompt hook existed has a legacy ledger: `legacy: true`
 * and no `promptHook` choice at all. Such a profile gets the SessionStart memory hook alone; UserPromptSubmit,
 * PreCompact and PostCompact are never installed, and Termpolis does not install them by itself. T4 run 6 found
 * that on such a machine no relay ever started, because main learnt which transcript a pane runs only from the
 * prompt hook, and a compaction only from PostCompact.
 *
 * Here the ledger is that one, written before the app starts. The mock Claude runs the hook only for the events
 * settings.json registers it for, the way Claude Code does, and logs every other event as hook-skipped. Nothing in
 * this spec tells main a transcript: main must learn it from the SessionStart hook alone, and the triggers must come
 * from the transcript: a turn that ends at 120k tokens of context, then a /compact typed by hand, then an automatic
 * compaction (stopped with Not now).
 *
 * The hook reads the app's token from the data dir it works out itself (APPDATA on Windows, XDG_CONFIG_HOME on Linux,
 * HOME on macOS), so the app's --user-data-dir is put where the mock points those for the hook. The app's MCP server
 * must have the hook's port, 9315 (workers: 1).
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { _electron as electron } from 'playwright'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { quitApp, ensureE2eBuild } from './helpers/launch'
import { relayPath, typedHandoffWrites, relayNote } from './helpers/relayShims'

const RELAY_FIRST_PROMPT = 'Carry on from the handoff note Termpolis loaded at session start, beginning with its next step.'
// The ledger T4 run 6 found on David's machine: connected before v1.55, the prompt hook never chosen.
const LEGACY_LEDGER = { version: 1, consent: 'granted', primerHook: true, legacy: true, migrations: [], trustedByTermpolis: [] }

let app: ElectronApplication
let page: Page
let root: string
let userData: string
let agentHome: string
let relayDir: string
let term = ''

/** Why `dir` is not a fresh scratch folder of this run (null when it is one): it must sit strictly inside the OS temp
 *  folder, and be neither the real home folder nor hold the real ~/.claude. The run writes the agent configs it tests
 *  into `<dir>/.claude`, and removes `dir` at the end, so a real home must never get here. */
function notScratch(dir: string): string | null {
  const real = (p: string): string => {
    const r = path.resolve(fs.existsSync(p) ? fs.realpathSync.native(p) : p)
    return process.platform === 'win32' || process.platform === 'darwin' ? r.toLowerCase() : r
  }
  if (!dir) return 'no folder'
  const d = real(dir)
  const tmp = real(os.tmpdir())
  const home = real(os.homedir())
  const rel = path.relative(tmp, d)
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return `${d} is not inside the temp folder ${tmp}`
  if (d === home || path.join(d, '.claude') === real(path.join(os.homedir(), '.claude'))) return `${d} is the real home folder`
  const up = path.relative(d, home)
  if (!path.isAbsolute(up) && !up.startsWith('..')) return `${d} holds the real home folder`
  return null
}

type LogLine = { ev: string; sid?: string; resume?: string | null; firstPrompt?: string | null; nonce?: string | null; terminal?: string | null; script?: string | null; dataDirOk?: boolean; port?: string; hooks?: string[]; id?: string | null; event?: string; status?: number; message?: string; context?: number; trigger?: string }

function logLines(): LogLine[] {
  try {
    return fs.readFileSync(path.join(relayDir, 'log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch {
    return []
  }
}
const starts = (): LogLine[] => logLines().filter((l) => l.ev === 'start')
/** Main's own relay log (userData/relay-log.jsonl): one JSON line per step. */
function relayLog(): Array<{ event?: string; sessionId?: string; calls?: unknown[] }> {
  try {
    return fs.readFileSync(path.join(userData, 'relay-log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch {
    return []
  }
}
// 1.64.1: the handoff note is written by a hidden fork of the session (claude -p --resume --fork-session), nothing typed.
const forks = (): LogLine[] => logLines().filter((l) => l.ev === 'fork')
const ran = (event: string): number => logLines().filter((l) => l.ev === 'hook' && l.event === event).length
const skipped = (event: string): number => logLines().filter((l) => l.ev === 'hook-skipped' && l.event === event).length

function transcript(sid: string): Array<Record<string, any>> {
  return fs.readFileSync(path.join(relayDir, `${sid}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
}

/** The events in the profile's settings.json that run Termpolis's memory hook. */
function hookEvents(): string[] {
  const settings = JSON.parse(fs.readFileSync(path.join(agentHome, '.claude', 'settings.json'), 'utf8'))
  return Object.entries((settings.hooks ?? {}) as Record<string, unknown>)
    .filter(([, groups]) => /memory-primer-hook\.cjs/.test(JSON.stringify(groups)))
    .map(([event]) => event)
    .sort()
}

test.beforeAll(async () => {
  ensureE2eBuild()
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-relay-legacy-'))
  userData = process.platform === 'darwin' ? path.join(root, 'Library', 'Application Support', 'termpolis') : path.join(root, 'termpolis')
  fs.mkdirSync(userData, { recursive: true })
  agentHome = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-relay-legacy-home-'))
  // Before anything is written there: the agent home is this run's scratch folder, never the real ~ or ~/.claude.
  expect(notScratch(agentHome)).toBeNull()
  // Claude Code is installed in this home: Agent Integration connects only an agent whose config folder exists.
  fs.mkdirSync(path.join(agentHome, '.claude'), { recursive: true })
  relayDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-relay-legacy-runs-'))
  fs.writeFileSync(path.join(userData, 'session.json'), JSON.stringify({
    terminals: [], workspaces: [], viewMode: 'tabs',
    defaultShell: process.platform === 'win32' ? 'powershell' : 'bash',
  }))
  fs.writeFileSync(path.join(userData, 'agent-integration.json'), JSON.stringify(LEGACY_LEDGER))

  const shimDir = path.resolve('e2e', 'test-shims')
  try { fs.chmodSync(path.join(shimDir, 'claude'), 0o755) } catch { /* windows / already set */ }
  app = await electron.launch({
    args: [path.resolve('out/main/index.js'), `--user-data-dir=${userData}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: {
      ...process.env,
      NODE_ENV: 'test',
      TERMPOLIS_TEST_AGENTS: '1',
      TERMPOLIS_TEST_AGENT_HOME: agentHome,
      TERMPOLIS_TEST_SHIM_DIR: shimDir,
      TERMPOLIS_TEST_USER_DATA_DIR: userData,
      MOCK_CLAUDE_RELAY: relayDir,
      MOCK_CLAUDE_DRAW: 'cha',
      PATH: relayPath(shimDir),
    },
  })
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(1500)
  await page.evaluate(() => {
    try {
      localStorage.setItem('termpolis.onboarding.seen.v1', '1')
      localStorage.setItem('termpolis.telemetry.optIn', '0')
      localStorage.setItem('termpolis.memory.autoPrimerOnLaunch', '0')
      // The compaction re-primer pastes into the agent on its own; this spec is about the relay alone.
      localStorage.setItem('termpolis.memory.autoReprimeOnCompaction', '0')
    } catch {}
  })
  const dlg = page.locator('[aria-labelledby="onboarding-title"]')
  if (await dlg.isVisible({ timeout: 5000 }).catch(() => false)) {
    await page.locator('button:has-text("Skip tour")').first().click({ force: true }).catch(() => {})
    await dlg.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {})
  }
})

test.afterAll(async () => {
  await quitApp(app)
  for (const dir of [root, agentHome, relayDir]) {
    if (dir && notScratch(dir) === null) try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
  }
})

/** Types into the terminal through its keyboard, as a person does: the pane sees each key and the Enter. */
async function typeLine(text: string): Promise<void> {
  await page.evaluate((id) => (document.querySelector(`[data-terminal-id="${id}"] .xterm-helper-textarea`) as HTMLTextAreaElement | null)?.focus(), term)
  await page.keyboard.type(text, { delay: 15 })
  await page.keyboard.press('Enter')
}

/** The writes to the terminal so far that typed a handoff prompt: always 0 since 1.64.1. */
const handoffAsks = (): Promise<number> => typedHandoffWrites(page, term)

const chip = () => page.getByTestId('model-relay-chip')

/** The relay ran to its end from the trigger just given: nothing typed, one more fork of `from` that wrote the note, one more session,
 *  started with the nonce, whose SessionStart hook handed it that note; and `from` quit by itself. */
async function relayedFrom(from: LogLine, before: { starts: number; forks: number; asks: number }): Promise<LogLine> {
  await expect(chip()).toHaveAttribute('data-phase', 'done', { timeout: 180_000 })
  const text = (await page.getByTestId('model-relay-text').textContent()) || ''
  const shown = text.match(/^Fresh session started from handoff (mem-\d{10,}-\d+-[0-9a-f]{6})\.$/)
  expect(shown, text).not.toBeNull()
  expect(await handoffAsks()).toBe(before.asks)
  expect(forks().slice(before.forks).map((f) => f.sid)).toEqual([from.sid])
  expect(await relayNote(page, shown![1])).toContain(`Handoff from session ${from.sid}. Goal: the e2e relay.`)
  const all = starts()
  expect(all).toHaveLength(before.starts + 1)
  const fresh = all[all.length - 1]
  expect(fresh).toMatchObject({ terminal: term, resume: null, firstPrompt: RELAY_FIRST_PROMPT, hooks: ['SessionStart'] })
  expect(fresh.sid).not.toBe(from.sid)
  expect(fresh.nonce).toMatch(/^[A-Za-z0-9]{16,64}$/)
  const lines = transcript(fresh.sid!)
  const att = lines.findIndex((l) => l.type === 'attachment' && l.attachment?.type === 'hook_additional_context' && l.attachment?.hookName === 'SessionStart:startup')
  expect(att).toBeGreaterThanOrEqual(0)
  const ctx = (lines[att].attachment.content as string[]).join('\n')
  expect(ctx).toContain(`Handoff from session ${from.sid}. Goal: the e2e relay.`)
  expect(ctx).toMatch(/\[termpolis-handoff-end [0-9a-f]{16}\]/)
  expect(ctx).toContain(`relay ${fresh.nonce}`)
  expect(logLines().some((l) => l.ev === 'exit' && l.sid === from.sid)).toBe(true)
  expect(logLines().filter((l) => l.ev === 'error')).toEqual([])
  return fresh
}

test.describe.serial('Automatic fresh session on a legacy profile: the SessionStart hook alone', () => {
  test('the legacy ledger keeps its choice: the SessionStart hook is installed, no other memory hook, and the profile is ready', async () => {
    // The app re-applies the integration at start; the SessionStart hook is there once it has.
    await expect.poll(() => { try { return hookEvents() } catch { return [] } }, { timeout: 20_000 }).toEqual(['SessionStart'])
    const ledger = JSON.parse(fs.readFileSync(path.join(userData, 'agent-integration.json'), 'utf8'))
    expect(ledger).toMatchObject({ consent: 'granted', legacy: true, primerHook: true })
    expect(ledger.promptHook).toBeUndefined()
    const status = await page.evaluate(() => (window as any).termpolis.agentIntegrationStatus())
    expect({ connected: status?.data?.connected, primerHook: status?.data?.primerHook, promptHook: status?.data?.promptHook }).toEqual({ connected: true, primerHook: true, promptHook: false })
    const ready = await page.evaluate(async () => {
      const until = Date.now() + 10_000
      let r: any = null
      while (Date.now() < until) {
        r = await (window as any).termpolis.relayReady()
        if (r && r.ok) break
        await new Promise((res) => setTimeout(res, 250))
      }
      return r
    })
    expect(ready, JSON.stringify(ready)).toMatchObject({ ok: true })
  })

  test('a Claude typed by hand that ends a turn at 120k tokens of context starts a fresh session', async () => {
    test.setTimeout(300_000)
    await page.locator('button:has-text("+ Add Terminal")').first().click()
    await page.waitForTimeout(400)
    await page.locator('h2:has-text("New Terminal")').locator('..').locator('input').first().fill('relay')
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    term = await page.evaluate(async () => {
      const until = Date.now() + 10_000
      while (Date.now() < until) {
        const ts = (window as any).__termpolis_test_state?.()?.terminals || []
        if (ts.length) return ts[ts.length - 1].id as string
        await new Promise((res) => setTimeout(res, 200))
      }
      return ''
    })
    expect(term).not.toBe('')
    const shellUp = await page.evaluate(async (id) => {
      const until = Date.now() + 45_000
      while (Date.now() < until) {
        const r = await (window as any).termpolis.readTerminalBuffer(id)
        const out: string = (r && r.success && r.data && r.data.output) || ''
        if (out.includes('\x1b]9;9;') || out.includes('\x1b]7;')) return true
        await new Promise((res) => setTimeout(res, 250))
      }
      return false
    }, term)
    expect(shellUp).toBe(true)

    await typeLine('claude')
    await expect.poll(() => starts().length, { timeout: 30_000 }).toBe(1)
    const first = starts()[0]
    expect(first, 'the mock reaches the app through the real hook, registered for SessionStart alone').toMatchObject({ terminal: term, dataDirOk: true, port: '9315', resume: null, firstPrompt: null, nonce: null, hooks: ['SessionStart'] })
    expect(first.script).toMatch(/memory-primer-hook\.cjs$/)
    await expect.poll(() => ran('SessionStart'), { timeout: 20_000 }).toBe(1)

    await typeLine('Refactor the parser module so the tests in the suite pass again cleanly')
    // Claude Code runs no prompt hook here: it is not installed.
    await expect.poll(() => skipped('UserPromptSubmit'), { timeout: 20_000 }).toBe(1)
    expect(ran('UserPromptSubmit')).toBe(0)

    const contexts = () => logLines().filter((l) => l.ev === 'context')
    const before = { starts: starts().length, forks: forks().length, asks: await handoffAsks() }
    await typeLine('/context-e2e 120000')
    await expect.poll(() => contexts().length, { timeout: 20_000 }).toBe(1)
    expect(contexts()[0]).toMatchObject({ sid: first.sid, context: 120_000 })
    await expect(chip()).toHaveAttribute('data-phase', 'countdown', { timeout: 45_000 })
    await expect(page.getByTestId('model-relay-text')).toHaveText(/^Long session: 120k tokens of context\. Fresh session in \d+ s\.$/)
    const fresh = await relayedFrom(first, before)
    expect(ran('UserPromptSubmit')).toBe(0)
    // AFTERLOG (T4 run 9): main heard of the fresh session once, from its SessionStart, before its first request, and
    // no prompt hook re-notes it here. Its first five requests still reach main's relay log, once.
    const after = (): Array<{ sessionId?: string; calls?: unknown[] }> => relayLog().filter((l) => l.event === 'after' && l.sessionId === fresh.sid)
    expect(after()).toEqual([])
    for (const step of ['Next step one', 'Next step two', 'Next step three', 'Next step four']) await typeLine(step)
    await expect.poll(() => after().length, { timeout: 30_000 }).toBe(1)
    expect(after()[0].calls).toHaveLength(5)
    await typeLine('Next step five')
    await page.waitForTimeout(7_000)
    expect(after()).toHaveLength(1)
    expect(ran('UserPromptSubmit')).toBe(0)
  })

  test('a /compact typed by hand starts a fresh session', async () => {
    test.setTimeout(300_000)
    await page.getByTestId('model-relay-dismiss').click()
    await expect(chip()).toHaveCount(0)
    const all = starts()
    const current = all[all.length - 1]
    const before = { starts: all.length, forks: forks().length, asks: await handoffAsks() }
    const compactStarts = ran('SessionStart')

    await typeLine('/compact-manual-e2e')
    await expect.poll(() => logLines().filter((l) => l.ev === 'compacted' && l.trigger === 'manual').length, { timeout: 20_000 }).toBe(1)
    // Claude Code ran SessionStart for the compaction (source compact) and nothing else.
    expect(ran('SessionStart')).toBe(compactStarts + 1)
    await expect(chip()).toHaveAttribute('data-phase', 'countdown', { timeout: 45_000 })
    await expect(page.getByTestId('model-relay-text')).toHaveText(/^Compacted\. Fresh session in \d+ s\.$/)
    await relayedFrom(current, before)
    expect(ran('UserPromptSubmit') + ran('PostCompact') + ran('PreCompact')).toBe(0)
  })

  test('an automatic compaction starts the countdown too, and Not now stops it with nothing typed', async () => {
    test.setTimeout(120_000)
    await page.getByTestId('model-relay-dismiss').click()
    await expect(chip()).toHaveCount(0)
    const before = { starts: starts().length, forks: forks().length, asks: await handoffAsks() }

    await typeLine('/compact-e2e')
    await expect.poll(() => skipped('PostCompact'), { timeout: 20_000 }).toBe(1)
    expect(ran('PostCompact')).toBe(0)
    await expect(chip()).toHaveAttribute('data-phase', 'countdown', { timeout: 45_000 })
    await expect(page.getByTestId('model-relay-text')).toHaveText(/^Compacted\. Fresh session in \d+ s\.$/)
    await page.getByTestId('model-relay-notnow').click()
    await expect(chip()).toHaveCount(0)
    // Longer than the whole countdown: still nothing.
    await page.waitForTimeout(13_000)
    await expect(chip()).toHaveCount(0)
    expect({ starts: starts().length, forks: forks().length, asks: await handoffAsks() }).toEqual(before)
    expect(logLines().filter((l) => l.ev === 'error')).toEqual([])
  })
})
