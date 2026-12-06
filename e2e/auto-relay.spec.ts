/**
 * Automatic fresh session (AUTORELAY, 1.63.6), end to end in the real app.
 *
 * A Claude Code typed by hand into a terminal (the mock in MOCK_CLAUDE_RELAY mode, which keeps a real
 * transcript and runs the memory hook Termpolis registered, unchanged) is compacted. From there nothing is
 * typed by the test: Termpolis counts down, asks Claude for a handoff note, quits it once its transcript
 * says it is idle, starts a new Claude with the nonce, and reads the receipt from the new transcript. The
 * spec then checks Claude Code's side of it: the second session got the note, whole, with its end marker
 * and the nonce, through the SessionStart hook; and Go back resumes the first session by its id.
 *
 * A second compaction is then stopped with Not now: nothing more is typed and no note is written.
 *
 * Then the other trigger: a turn that ends with 119,999 tokens of context starts nothing; one that ends with
 * 120,000 starts the fresh session the same way, read by main from the pane's own transcript.
 *
 * Last, HOOKCAP: Claude Code 2.1.336 gives a session only a 2 KB preview of any hook context over 10,000 characters,
 * and the mock does the same. A note too long for that is refused and Claude is asked once for a shorter one; a note
 * of the longest length allowed reaches the new session whole, with its end marker and the nonce, inside the cap.
 *
 * The hook reads the app's token from the data dir it works out itself (APPDATA on Windows,
 * XDG_CONFIG_HOME on Linux, HOME on macOS), so the app's --user-data-dir is put where the mock points
 * those for the hook. The app's MCP server must have the hook's port, 9315 (workers: 1).
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { _electron as electron } from 'playwright'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { quitApp, ensureE2eBuild } from './helpers/launch'

const RELAY_FIRST_PROMPT = 'Carry on from the handoff note Termpolis loaded at session start, beginning with its next step.'
const HANDOFF_WORDS = 'Write a handoff for a fresh session with memory_write'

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

type LogLine = { ev: string; sid?: string; resume?: string | null; firstPrompt?: string | null; nonce?: string | null; terminal?: string | null; script?: string | null; dataDirOk?: boolean; port?: string; id?: string | null; event?: string; status?: number; message?: string; context?: number; length?: number }

function logLines(): LogLine[] {
  try {
    return fs.readFileSync(path.join(relayDir, 'log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch {
    return []
  }
}
const starts = (): LogLine[] => logLines().filter((l) => l.ev === 'start')
const notes = (): LogLine[] => logLines().filter((l) => l.ev === 'note')

function transcript(sid: string): Array<Record<string, any>> {
  return fs.readFileSync(path.join(relayDir, `${sid}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
}

test.beforeAll(async () => {
  ensureE2eBuild()
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-relay-'))
  userData = process.platform === 'darwin' ? path.join(root, 'Library', 'Application Support', 'termpolis') : path.join(root, 'termpolis')
  fs.mkdirSync(userData, { recursive: true })
  agentHome = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-relay-home-'))
  // Before anything is written there: the agent home is this run's scratch folder, never the real ~ or ~/.claude.
  expect(notScratch(agentHome)).toBeNull()
  // Claude Code is installed in this home: Agent Integration connects only an agent whose config folder exists.
  fs.mkdirSync(path.join(agentHome, '.claude'), { recursive: true })
  relayDir = fs.mkdtempSync(path.join(os.tmpdir(), 'termpolis-relay-runs-'))
  fs.writeFileSync(path.join(userData, 'session.json'), JSON.stringify({
    terminals: [], workspaces: [], viewMode: 'tabs',
    defaultShell: process.platform === 'win32' ? 'powershell' : 'bash',
  }))

  const shimDir = path.resolve('e2e', 'test-shims')
  try { fs.chmodSync(path.join(shimDir, 'claude'), 0o755) } catch { /* windows / already set */ }
  const sep = process.platform === 'win32' ? ';' : ':'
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
      // Every word gap drawn as a move to a column, as Claude Code 2.1.336 draws on Linux and macOS:
      // the relay must read the handoff id out of that, not only out of literal spaces.
      MOCK_CLAUDE_DRAW: 'cha',
      PATH: `${shimDir}${sep}${process.env.PATH ?? ''}`,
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

/** The writes to the terminal so far that carried the handoff prompt. */
async function handoffAsks(): Promise<number> {
  return page.evaluate(async ({ id, words }) => {
    const r = await (window as any).termpolis.__testTerminalWrites()
    return ((r && r.data) || []).filter((w: any) => w.id === id && typeof w.data === 'string' && w.data.includes(words)).length
  }, { id: term, words: HANDOFF_WORDS })
}

const chip = () => page.getByTestId('model-relay-chip')

test.describe.serial('Automatic fresh session (real app, real hook, mock Claude)', () => {
  test('the profile is ready: connected, with the memory hook', async () => {
    const set = await page.evaluate(() => (window as any).termpolis.agentIntegrationSet({ connect: true, primerHook: true }))
    expect(set?.success, JSON.stringify(set)).toBe(true)
    const status = await page.evaluate(() => (window as any).termpolis.agentIntegrationStatus())
    expect({ connected: status?.data?.connected, primerHook: status?.data?.primerHook }).toEqual({ connected: true, primerHook: true })
    const settings = JSON.parse(fs.readFileSync(path.join(agentHome, '.claude', 'settings.json'), 'utf8'))
    expect(JSON.stringify(settings.hooks?.SessionStart ?? [])).toMatch(/memory-primer-hook\.cjs/)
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

  test('a compaction starts a fresh session from a handoff note, and the new session got that note', async () => {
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
    // The shell's prompt is up (the prompt report Termpolis's shell integration writes) before a key goes in.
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
    expect(first, 'the mock reaches the app through the real hook').toMatchObject({ terminal: term, dataDirOk: true, port: '9315', resume: null, firstPrompt: null, nonce: null })
    expect(first.script).toMatch(/memory-primer-hook\.cjs$/)

    await typeLine('Refactor the parser module so the tests in the suite pass again cleanly')
    await expect.poll(() => logLines().filter((l) => l.ev === 'hook' && l.event === 'UserPromptSubmit').length, { timeout: 20_000 }).toBe(1)
    expect(await handoffAsks()).toBe(0)

    await typeLine('/compact-e2e')
    // The countdown, then everything else without a key from the test.
    await expect(chip()).toHaveAttribute('data-phase', 'countdown', { timeout: 45_000 })
    await expect(page.getByTestId('model-relay-notnow')).toBeVisible()
    await expect(chip()).toHaveAttribute('data-phase', 'done', { timeout: 180_000 })
    const text = (await page.getByTestId('model-relay-text').textContent()) || ''
    const shown = text.match(/^Fresh session started from handoff (mem-\d{10,}-\d+-[0-9a-f]{6})\.$/)
    expect(shown, text).not.toBeNull()
    expect(await handoffAsks()).toBe(1)

    // Claude Code's side: one note, written by the first session; a second session started with the nonce,
    // the fixed first prompt and no resume; its SessionStart hook handed it that note, whole, with the end
    // marker and the nonce; and its first assistant turn came after.
    expect(notes().map((n) => [n.sid, n.id])).toEqual([[first.sid, shown![1]]])
    const all = starts()
    expect(all).toHaveLength(2)
    const second = all[1]
    expect(second.sid).not.toBe(first.sid)
    expect(second).toMatchObject({ terminal: term, resume: null, firstPrompt: RELAY_FIRST_PROMPT })
    expect(second.nonce).toMatch(/^[A-Za-z0-9]{16,64}$/)
    const lines = transcript(second.sid!)
    const att = lines.findIndex((l) => l.type === 'attachment' && l.attachment?.type === 'hook_additional_context' && l.attachment?.hookEvent === 'SessionStart')
    expect(att).toBeGreaterThanOrEqual(0)
    const ctx = (lines[att].attachment.content as string[]).join('\n')
    expect(ctx).toContain(`Handoff from session ${first.sid}. Goal: the e2e relay.`)
    expect(ctx).toMatch(/\[termpolis-handoff-end [0-9a-f]{16}\]/)
    expect(ctx).toContain(`relay ${second.nonce}`)
    expect(lines.slice(att + 1).some((l) => l.type === 'assistant' && l.message?.model !== '<synthetic>')).toBe(true)
    // The first session was quit, never killed mid-turn: it logged its own exit.
    expect(logLines().some((l) => l.ev === 'exit' && l.sid === first.sid)).toBe(true)
    // The note is consumed once: nothing is left pending for this terminal.
    expect(logLines().filter((l) => l.ev === 'error')).toEqual([])

    // Go back quits the fresh session and resumes the first one by its id.
    await expect(page.getByTestId('model-relay-goback')).toBeVisible()
    await page.getByTestId('model-relay-goback').click()
    await expect(chip()).toHaveAttribute('data-phase', 'back', { timeout: 60_000 })
    await expect.poll(() => starts().length, { timeout: 30_000 }).toBe(3)
    expect(starts()[2]).toMatchObject({ sid: first.sid, resume: first.sid, nonce: null, firstPrompt: null })
    expect(logLines().some((l) => l.ev === 'exit' && l.sid === second.sid)).toBe(true)
  })

  test('Not now during the countdown stops it: nothing is typed, no note is written, no session starts', async () => {
    test.setTimeout(120_000)
    await page.getByTestId('model-relay-dismiss').click()
    await expect(chip()).toHaveCount(0)
    const asks = await handoffAsks()
    const before = { starts: starts().length, notes: notes().length }

    await typeLine('/compact-e2e')
    await expect(chip()).toHaveAttribute('data-phase', 'countdown', { timeout: 45_000 })
    await page.getByTestId('model-relay-notnow').click()
    await expect(chip()).toHaveCount(0)
    // Longer than the whole countdown: still nothing.
    await page.waitForTimeout(13_000)
    await expect(chip()).toHaveCount(0)
    expect(await handoffAsks()).toBe(asks)
    expect({ starts: starts().length, notes: notes().length }).toEqual(before)
    expect(logLines().filter((l) => l.ev === 'error')).toEqual([])
  })

  test('a turn that ends at 120k tokens of context starts a fresh session; 119,999 does not', async () => {
    test.setTimeout(300_000)
    const asks = await handoffAsks()
    const before = { starts: starts().length, notes: notes().length }
    const current = starts()[before.starts - 1]
    const contexts = () => logLines().filter((l) => l.ev === 'context')

    await typeLine('/context-e2e 119999')
    await expect.poll(() => contexts().length, { timeout: 20_000 }).toBe(1)
    expect(contexts()[0]).toMatchObject({ sid: current.sid, context: 119_999 })
    // Several of main's checks and longer than a whole countdown: nothing.
    await page.waitForTimeout(13_000)
    await expect(chip()).toHaveCount(0)
    expect(await handoffAsks()).toBe(asks)
    expect({ starts: starts().length, notes: notes().length }).toEqual(before)

    await typeLine('/context-e2e 120000')
    await expect.poll(() => contexts().length, { timeout: 20_000 }).toBe(2)
    await expect(chip()).toHaveAttribute('data-phase', 'countdown', { timeout: 45_000 })
    await expect(page.getByTestId('model-relay-text')).toHaveText(/^Long session: 120k tokens of context\. Fresh session in \d+ s\.$/)
    await expect(chip()).toHaveAttribute('data-phase', 'done', { timeout: 180_000 })
    const text = (await page.getByTestId('model-relay-text').textContent()) || ''
    const shown = text.match(/^Fresh session started from handoff (mem-\d{10,}-\d+-[0-9a-f]{6})\.$/)
    expect(shown, text).not.toBeNull()
    expect(await handoffAsks()).toBe(asks + 1)
    expect(notes().slice(before.notes).map((n) => [n.sid, n.id])).toEqual([[current.sid, shown![1]]])
    const all = starts()
    expect(all).toHaveLength(before.starts + 1)
    const fresh = all[all.length - 1]
    expect(fresh).toMatchObject({ terminal: term, resume: null, firstPrompt: RELAY_FIRST_PROMPT })
    expect(fresh.sid).not.toBe(current.sid)
    expect(fresh.nonce).toMatch(/^[A-Za-z0-9]{16,64}$/)
    const lines = transcript(fresh.sid!)
    const att = lines.findIndex((l) => l.type === 'attachment' && l.attachment?.type === 'hook_additional_context' && l.attachment?.hookEvent === 'SessionStart')
    expect(att).toBeGreaterThanOrEqual(0)
    const ctx = (lines[att].attachment.content as string[]).join('\n')
    expect(ctx).toContain(`Handoff from session ${current.sid}. Goal: the e2e relay.`)
    expect(ctx).toContain(`relay ${fresh.nonce}`)
    expect(logLines().some((l) => l.ev === 'exit' && l.sid === current.sid)).toBe(true)
    expect(logLines().filter((l) => l.ev === 'error')).toEqual([])
  })

  test('HOOKCAP: a note too long for the hook cap is refused and a shorter one asked for; the longest note allowed arrives whole within the cap', async () => {
    test.setTimeout(300_000)
    // The longest note the app takes (RELAY_NOTE_MAX_CHARS, 8,000 at the fix) and one well past it that the app took
    // before the fix (12,000 then), whose injection is over Claude Code's 10,000-character hook cap.
    const MAX_NOTE = 8_000
    const OVER = 11_000
    const CAP = 10_000
    await page.getByTestId('model-relay-dismiss').click()
    await expect(chip()).toHaveCount(0)
    const all0 = starts()
    const current = all0[all0.length - 1]
    const before = { starts: all0.length, notes: notes().length, asks: await handoffAsks() }
    const shorten = async (): Promise<number> => page.evaluate(async (id) => {
      const r = await (window as any).termpolis.__testTerminalWrites()
      return ((r && r.data) || []).filter((w: any) => w.id === id && typeof w.data === 'string' && w.data.includes('Write a shorter one with memory_write')).length
    }, term)
    const shortenBefore = await shorten()
    fs.writeFileSync(path.join(relayDir, 'note-sizes'), `${OVER} ${MAX_NOTE}`)

    await typeLine('/compact-e2e')
    await expect(chip()).toHaveAttribute('data-phase', 'countdown', { timeout: 45_000 })
    await expect(chip()).toHaveAttribute('data-phase', /^(done|failed)$/, { timeout: 240_000 })
    const text = (await page.getByTestId('model-relay-text').textContent()) || ''
    // Claude Code never had to cut a hook's context short.
    expect(logLines().filter((l) => l.ev === 'hook-persisted'), text).toEqual([])
    const shown = text.match(/^Fresh session started from handoff (mem-\d{10,}-\d+-[0-9a-f]{6})\.$/)
    expect(shown, text).not.toBeNull()
    // The over-long note was refused and Claude asked once to shorten it; the shorter note, at the longest length
    // allowed, is the one handed over.
    expect(await handoffAsks()).toBe(before.asks + 1)
    expect(await shorten()).toBe(shortenBefore + 1)
    const written = notes().slice(before.notes)
    expect(written.map((n) => [n.sid, n.length])).toEqual([[current.sid, OVER], [current.sid, MAX_NOTE]])
    expect(written[1].id).toBe(shown![1])
    const all = starts()
    expect(all).toHaveLength(before.starts + 1)
    const fresh = all[all.length - 1]
    expect(fresh).toMatchObject({ terminal: term, resume: null, firstPrompt: RELAY_FIRST_PROMPT })
    const lines = transcript(fresh.sid!)
    const att = lines.findIndex((l) => l.type === 'attachment' && l.attachment?.type === 'hook_additional_context' && l.attachment?.hookEvent === 'SessionStart')
    expect(att).toBeGreaterThanOrEqual(0)
    const ctx = (lines[att].attachment.content as string[]).join('\n')
    expect(ctx.length).toBeLessThanOrEqual(CAP)
    expect(ctx).not.toContain('<persisted-output>')
    // The note whole (its padded text up to its last character), then the end marker and the nonce, in that order.
    const head = `Handoff from session ${current.sid}. Goal: the e2e relay.`
    const noteAt = ctx.indexOf(head)
    expect(noteAt).toBeGreaterThanOrEqual(0)
    const end = ctx.search(/\n\n\[termpolis-handoff-end [0-9a-f]{16}\] relay /)
    expect(end - noteAt).toBe(MAX_NOTE)
    expect(ctx.slice(end)).toMatch(new RegExp(`^\\n\\n\\[termpolis-handoff-end [0-9a-f]{16}\\] relay ${fresh.nonce}(\\n|$)`))
    expect(lines.slice(att + 1).some((l) => l.type === 'assistant' && l.message?.model !== '<synthetic>')).toBe(true)
    expect(logLines().some((l) => l.ev === 'exit' && l.sid === current.sid)).toBe(true)
    expect(logLines().filter((l) => l.ev === 'error')).toEqual([])
  })

  // LEANMODE (1.64.0, C1): with lean mode on, the rule rides the same SessionStart context as the handoff. The longest
  // note allowed and the rule still fit the 9,000-byte budget, nothing is persisted, the note arrives whole with its
  // end marker and the nonce, and the receipt is still found (the chip says the fresh session started).
  test('LEAN: with lean mode on, the longest note and the lean rule arrive together within the budget, and the receipt is verified', async () => {
    test.setTimeout(300_000)
    const MAX_NOTE = 8_000
    const BUDGET = 9_000
    await page.getByTestId('model-relay-dismiss').click()
    await expect(chip()).toHaveCount(0)
    const set = await page.evaluate(() => (window as any).termpolis.agentIntegrationSet({ connect: true, primerHook: true, leanMode: true }))
    expect(set?.success, JSON.stringify(set)).toBe(true)
    expect(set?.data?.status?.leanMode, JSON.stringify(set?.data?.status)).toBe(true)
    expect(fs.existsSync(path.join(agentHome, '.claude', 'skills', 'termpolis-lean', 'SKILL.md'))).toBe(true)
    const all0 = starts()
    const current = all0[all0.length - 1]
    const before = { starts: all0.length, notes: notes().length }
    fs.writeFileSync(path.join(relayDir, 'note-sizes'), `${MAX_NOTE}`)

    await typeLine('/compact-e2e')
    await expect(chip()).toHaveAttribute('data-phase', 'countdown', { timeout: 45_000 })
    await expect(chip()).toHaveAttribute('data-phase', /^(done|failed)$/, { timeout: 240_000 })
    const text = (await page.getByTestId('model-relay-text').textContent()) || ''
    // The receipt was read from the new transcript: only then does the chip say this.
    expect(text, text).toMatch(/^Fresh session started from handoff mem-\d{10,}-\d+-[0-9a-f]{6}\.$/)
    expect(logLines().filter((l) => l.ev === 'hook-persisted'), text).toEqual([])
    expect(notes().slice(before.notes).map((n) => n.length)).toEqual([MAX_NOTE])
    const all = starts()
    expect(all).toHaveLength(before.starts + 1)
    const fresh = all[all.length - 1]
    const lines = transcript(fresh.sid!)
    const att = lines.findIndex((l) => l.type === 'attachment' && l.attachment?.type === 'hook_additional_context' && l.attachment?.hookEvent === 'SessionStart')
    expect(att).toBeGreaterThanOrEqual(0)
    const ctx = (lines[att].attachment.content as string[]).join('\n')
    expect(Buffer.byteLength(ctx, 'utf8')).toBeLessThanOrEqual(BUDGET)
    expect(ctx).not.toContain('<persisted-output>')
    const noteAt = ctx.indexOf(`Handoff from session ${current.sid}. Goal: the e2e relay.`)
    expect(noteAt).toBeGreaterThanOrEqual(0)
    const end = ctx.search(/\n\n\[termpolis-handoff-end [0-9a-f]{16}\] relay /)
    expect(end - noteAt).toBe(MAX_NOTE)
    expect(ctx.slice(end)).toMatch(new RegExp(`^\\n\\n\\[termpolis-handoff-end [0-9a-f]{16}\\] relay ${fresh.nonce}\\n\\nLean mode \\(on in Termpolis\\):`))
    expect(ctx.split('Lean mode (on in Termpolis):')).toHaveLength(2)
    expect(lines.slice(att + 1).some((l) => l.type === 'assistant' && l.message?.model !== '<synthetic>')).toBe(true)
    expect(logLines().filter((l) => l.ev === 'error')).toEqual([])

    const off = await page.evaluate(() => (window as any).termpolis.agentIntegrationSet({ connect: true, leanMode: false }))
    expect(off?.data?.status?.leanMode).toBe(false)
    expect(fs.existsSync(path.join(agentHome, '.claude', 'skills', 'termpolis-lean', 'SKILL.md'))).toBe(false)
  })

  test('GOBACKRACE: Go back presses nothing while the fresh session tears down, and says "back" only once the old session started', async () => {
    test.setTimeout(240_000)
    // A real Claude Code takes seconds to hand the terminal back after the exiting press (4 to 11 s measured), and to
    // come up again; the mock does the same from these files (EXIT_LAG once quitting, START_LAG for the next start).
    const EXIT_LAG = 2_500
    const START_LAG = 4_000
    await expect(chip()).toHaveAttribute('data-phase', 'done')
    const all0 = starts()
    const fresh = all0[all0.length - 1]
    // The session that wrote the note handed over, which Go back resumes.
    const from = notes()[notes().length - 1].sid
    const at = logLines().length
    fs.writeFileSync(path.join(relayDir, 'exit-lag'), String(EXIT_LAG))
    fs.writeFileSync(path.join(relayDir, 'start-lag'), String(START_LAG))
    try {
      await page.getByTestId('model-relay-goback').click()
      // The line is typed and the old session is still coming up (START_LAG): the badge says it is waiting, not back.
      await expect(page.getByTestId('model-relay-text')).toHaveText('Waiting for the old session to start…', { timeout: 60_000 })
      await expect(chip()).toHaveAttribute('data-phase', 'going-back')
      await expect(chip()).toHaveAttribute('data-phase', /^(back|failed)$/, { timeout: 120_000 })
      // Read at the moment the badge settled.
      const after = logLines().slice(at)
      const phase = await chip().getAttribute('data-phase')
      const text = (await page.getByTestId('model-relay-text').textContent()) || ''
      const story = `${phase}: ${text}\n${after.map((l) => JSON.stringify(l)).join('\n')}`
      // Not one key reached the fresh session after its exiting press: each would have landed in the shell.
      expect(after.filter((l) => l.ev === 'stray'), story).toEqual([])
      expect(after.some((l) => l.ev === 'exit' && l.sid === fresh.sid), story).toBe(true)
      expect(phase, story).toBe('back')
      // "back" means the old session started: its start is logged, by its id, and its SessionStart hook ran.
      const started = after.filter((l) => l.ev === 'start')
      expect(started, story).toHaveLength(1)
      expect(started[0], story).toMatchObject({ sid: from, resume: from, terminal: term, nonce: null, firstPrompt: null })
      expect(after.slice(after.indexOf(started[0]) + 1).some((l) => l.ev === 'hook' && l.event === 'SessionStart'), story).toBe(true)
    } finally {
      for (const f of ['exit-lag', 'start-lag']) try { fs.rmSync(path.join(relayDir, f), { force: true }) } catch {}
    }
  })
})
