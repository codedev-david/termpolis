/**
 * The real app with the relay mock (MOCK_CLAUDE_RELAY), for the RELAYDIALOG specs: auto-relay-dialog.spec.ts and
 * auto-relay-dialog-bound.spec.ts. The same setup as auto-relay.spec.ts (whose comment says why each piece is there),
 * plus `dialog(when)`: the next Claude Code session the relay starts shows one of Claude Code's select dialogs, drawn
 * before or after its SessionStart hook, and waits for an answer (e2e/mocks/mock-claude.cjs).
 */
import { expect, type ElectronApplication, type Page } from '@playwright/test'
import { _electron as electron } from 'playwright'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { quitApp, ensureE2eBuild } from './launch'
import { relayPath, relayNote, typedHandoffWrites } from './relayShims'

export const RELAY_FIRST_PROMPT = 'Carry on from the handoff note Termpolis loaded at session start, beginning with its next step.'
export const QUESTION_TEXT = 'Claude Code is asking something in the new session. Answer it and the handoff continues.'
export const DONE_TEXT = /^Fresh session started from handoff (mem-\d{10,}-\d+-[0-9a-f]{6})\.$/

export type LogLine = { ev: string; sid?: string; when?: string; resume?: string | null; firstPrompt?: string | null; nonce?: string | null; terminal?: string | null; event?: string; id?: string | null; message?: string }

/** Why `dir` is not a fresh scratch folder of this run (null when it is one); as in auto-relay.spec.ts. */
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

export interface RelayRig {
  app: ElectronApplication
  page: Page
  relayDir: string
  term: () => string
  logLines: () => LogLine[]
  starts: () => LogLine[]
  /** The background handoff forks so far (1.64.1: the note is written by a hidden fork of the session, nothing typed). */
  forks: () => LogLine[]
  /** The text of the handoff note in memory under `id`, or null. */
  note: (id: string) => Promise<string | null>
  /** The writes to the pane so far that typed a handoff prompt: always 0 since 1.64.1. */
  typedAsks: () => Promise<number>
  transcript: (sid: string) => Array<Record<string, any>>
  /** The next session the relay starts shows a select dialog, drawn before or after its SessionStart hook. */
  dialog: (when: 'before' | 'after') => void
  /** Types into the terminal through its keyboard, as a person does. */
  typeLine: (text: string) => Promise<void>
  /** Presses Enter in the terminal, as a person answering Claude Code's dialog does. */
  pressEnter: () => Promise<void>
  /** Connects Claude Code with the memory hook, opens a terminal and starts Claude in it by hand, with one prompt. */
  ready: () => Promise<LogLine>
  close: () => Promise<void>
}

export async function openRelayRig(extraEnv: Record<string, string> = {}): Promise<RelayRig> {
  ensureE2eBuild()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-relay-'))
  const userData = process.platform === 'darwin' ? path.join(root, 'Library', 'Application Support', 'termpolis') : path.join(root, 'termpolis')
  fs.mkdirSync(userData, { recursive: true })
  const agentHome = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-relay-home-'))
  expect(notScratch(agentHome)).toBeNull()
  fs.mkdirSync(path.join(agentHome, '.claude'), { recursive: true })
  const relayDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-relay-runs-'))
  fs.writeFileSync(path.join(userData, 'session.json'), JSON.stringify({
    terminals: [], workspaces: [], viewMode: 'tabs',
    defaultShell: process.platform === 'win32' ? 'powershell' : 'bash',
  }))

  const shimDir = path.resolve('e2e', 'test-shims')
  try { fs.chmodSync(path.join(shimDir, 'claude'), 0o755) } catch { /* windows / already set */ }
  const app = await electron.launch({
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
      ...extraEnv,
    },
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(1500)
  await page.evaluate(() => {
    try {
      localStorage.setItem('termpolis.onboarding.seen.v1', '1')
      localStorage.setItem('termpolis.telemetry.optIn', '0')
      localStorage.setItem('termpolis.memory.autoPrimerOnLaunch', '0')
      localStorage.setItem('termpolis.memory.autoReprimeOnCompaction', '0')
    } catch {}
  })
  const dlg = page.locator('[aria-labelledby="onboarding-title"]')
  if (await dlg.isVisible({ timeout: 5000 }).catch(() => false)) {
    await page.locator('button:has-text("Skip tour")').first().click({ force: true }).catch(() => {})
    await dlg.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {})
  }

  let term = ''
  const logLines = (): LogLine[] => {
    try {
      return fs.readFileSync(path.join(relayDir, 'log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    } catch {
      return []
    }
  }
  const starts = (): LogLine[] => logLines().filter((l) => l.ev === 'start')
  const focus = async (): Promise<void> => {
    await page.evaluate((id) => (document.querySelector(`[data-terminal-id="${id}"] .xterm-helper-textarea`) as HTMLTextAreaElement | null)?.focus(), term)
  }
  const typeLine = async (text: string): Promise<void> => {
    await focus()
    await page.keyboard.type(text, { delay: 15 })
    await page.keyboard.press('Enter')
  }

  return {
    app,
    page,
    relayDir,
    term: () => term,
    logLines,
    starts,
    forks: () => logLines().filter((l) => l.ev === 'fork'),
    note: (id) => relayNote(page, id),
    typedAsks: () => typedHandoffWrites(page, term),
    transcript: (sid) => fs.readFileSync(path.join(relayDir, `${sid}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)),
    dialog: (when) => fs.writeFileSync(path.join(relayDir, 'dialog-next'), when),
    typeLine,
    pressEnter: async () => {
      await focus()
      await page.keyboard.press('Enter')
    },
    ready: async () => {
      const set = await page.evaluate(() => (window as any).termpolis.agentIntegrationSet({ connect: true, primerHook: true }))
      expect(set?.success, JSON.stringify(set)).toBe(true)
      const isReady = await page.evaluate(async () => {
        const until = Date.now() + 10_000
        let r: any = null
        while (Date.now() < until) {
          r = await (window as any).termpolis.relayReady()
          if (r && r.ok) break
          await new Promise((res) => setTimeout(res, 250))
        }
        return r
      })
      expect(isReady, JSON.stringify(isReady)).toMatchObject({ ok: true })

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
      expect(first).toMatchObject({ terminal: term, resume: null, firstPrompt: null, nonce: null })
      await typeLine('Refactor the parser module so the tests in the suite pass again cleanly')
      await expect.poll(() => logLines().filter((l) => l.ev === 'hook' && l.event === 'UserPromptSubmit').length, { timeout: 20_000 }).toBe(1)
      return first
    },
    close: async () => {
      await quitApp(app)
      for (const dir of [root, agentHome, relayDir]) {
        if (dir && notScratch(dir) === null) try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
      }
    },
  }
}

/**
 * The relayed session's side of a handoff: it started with the nonce and the fixed first prompt; its SessionStart hook
 * handed it the note from `fromSid` with the nonce; and its first prompt and first assistant turn came only after that.
 * So a session that answered a question late still never ran its first prompt without its note.
 */
export function expectNoteBeforeFirstPrompt(rig: RelayRig, fresh: LogLine, fromSid: string): void {
  expect(fresh).toMatchObject({ terminal: rig.term(), resume: null, firstPrompt: RELAY_FIRST_PROMPT })
  expect(fresh.nonce).toMatch(/^[A-Za-z0-9]{16,64}$/)
  const lines = rig.transcript(fresh.sid!)
  const att = lines.findIndex((l) => l.type === 'attachment' && l.attachment?.type === 'hook_additional_context' && l.attachment?.hookEvent === 'SessionStart')
  expect(att).toBeGreaterThanOrEqual(0)
  const ctx = (lines[att].attachment.content as string[]).join('\n')
  expect(ctx).toContain(`Handoff from session ${fromSid}. Goal: the e2e relay.`)
  expect(ctx).toMatch(/\[termpolis-handoff-end [0-9a-f]{16}\]/)
  expect(ctx).toContain(`relay ${fresh.nonce}`)
  const firstUser = lines.findIndex((l) => l.type === 'user')
  expect(firstUser).toBeGreaterThan(att)
  expect(lines.slice(att + 1).some((l) => l.type === 'assistant' && l.message?.model !== '<synthetic>')).toBe(true)
}

/** The log lines from the dialog of session `sid` on: the dialog, then (for "before") the answer before the hook ran. */
export function dialogOrder(rig: RelayRig, sid: string): string[] {
  const lines = rig.logLines()
  const from = lines.findIndex((l) => l.ev === 'dialog' && l.sid === sid)
  if (from < 0) return []
  return lines.slice(from).filter((l) => (l.ev === 'dialog' || l.ev === 'answer') ? l.sid === sid : l.ev === 'hook' && l.event === 'SessionStart')
    .map((l) => l.ev === 'hook' ? 'SessionStart' : l.ev)
}
