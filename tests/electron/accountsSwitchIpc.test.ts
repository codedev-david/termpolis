// @vitest-environment node
//
// accounts:switch (src/main/accountsIpc.ts): what main checks before a switch, what it hands the
// switch (the terminal's own records, where the conversation's transcript can be and where the
// target looks for it), and what it records after. The switch itself runs for real, against the
// scripted terminal of _switchTerminal.ts, in the sandbox of accountsIpc.test.ts: a scratch home
// under TERMPOLIS_TEST_AGENT_HOME, never a real profile.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import {
  _resetTerminalAccountsForTest, forgetTerminalAccount, isAccountChangedByHand, noteAgentStart, noteTerminalAccount, noteTerminalSession, noteTypedInput, registerAccountsIpc,
  terminalAccountId, terminalAgentStart, terminalSessionId,
} from '../../src/main/accountsIpc'
import type { AccountsIpcDeps } from '../../src/main/accountsIpc'
import { _resetSwitchLocksForTest } from '../../src/main/accountSwitch'
import { ACCOUNTS_IPC } from '../../src/shared/agentAccounts'
import type { AddAccountResult } from '../../src/shared/agentAccounts'
import type { SwitchOutcome } from '../../src/shared/accountSwitch'
import type { LimitLook } from '../../src/shared/accountLimits'
import { loadAccounts } from '../../src/main/agentAccounts'
import { createSandbox, writeJson } from './_agentIntegrationManagerFixture'
import type { Sandbox } from './_agentIntegrationManagerFixture'
import { FakeTerminal, ID } from './_switchTerminal'
import type { TermScript } from './_switchTerminal'

let sb: Sandbox
let handlers: Map<string, (e: unknown, input?: unknown) => unknown>
let sent: Array<{ channel: string; payload: any }>
let term: FakeTerminal
/** Terminals whose output printed the restart line of ~/.claude/claude-run.sh since main last asked (terminalOutputBuffer.ts takeRestarted). */
let restartedIds: Set<string>

function register(over: Partial<AccountsIpcDeps> = {}): void {
  handlers = new Map()
  registerAccountsIpc({ handle: (ch, fn) => { handlers.set(ch, fn) } }, {
    paths: () => sb.paths,
    runtime: () => ({ ...sb.rt, hookShell: 'sh' }),
    integrationConnected: () => true,
    pickFolder: async () => null,
    send: (channel, payload) => { sent.push({ channel, payload }) },
    checkCwd: () => sb.root,
    env: {},
    now: () => 42,
    switchIO: {
      output: (id) => term.io().output(id),
      outputFrom: (id, from) => term.io().outputFrom(id, from),
      end: (id) => term.io().end(id),
      size: () => ({ cols: 80, rows: 24 }),
      write: (id, data) => term.io().write(id, data), lastWrite: (id) => term.io().lastWrite?.(id) ?? null,
      sleep: (ms) => term.io().sleep(ms),
      now: () => term.clock,
      restarted: (id) => restartedIds.delete(id),
      shellAlone: async (id) => (await term.io().shellAlone?.(id)) ?? null,
      inputHolder: async (id) => (await term.io().inputHolder?.(id)) ?? null,
      promptState: (id) => term.io().promptState?.(id) ?? null,
      shell: (id) => term.io().shell?.(id) ?? null,
      agentProof: (id) => term.io().agentProof?.(id) ?? { claims: [], baseline: null },
      noteLaunch: (id, h) => term.io().noteLaunch?.(id, h),
    },
    ...over,
  })
}

async function call<T = any>(channel: string, input?: unknown): Promise<{ success: boolean; data?: T; error?: string }> {
  return (await handlers.get(channel)!(null, input)) as { success: boolean; data?: T; error?: string }
}

async function ok<T = any>(channel: string, input?: unknown): Promise<T> {
  const r = await call<T>(channel, input)
  if (!r.success) throw new Error(`${channel} failed: ${r.error}`)
  return r.data as T
}

async function fails(channel: string, input?: unknown): Promise<string> {
  const r = await call(channel, input)
  if (r.success) throw new Error(`${channel} should have failed`)
  return r.error as string
}

const claude = (over: Partial<TermScript> = {}): TermScript => ({ agent: 'claude', family: 'posix', start: 'idle', exit: 'hint', ...over })

beforeEach(() => {
  sb = createSandbox()
  sent = []
  restartedIds = new Set()
  term = new FakeTerminal(claude())
  _resetTerminalAccountsForTest()
  _resetSwitchLocksForTest()
  register()
})

afterEach(() => {
  _resetTerminalAccountsForTest()
  sb.dispose()
})

/** The default Claude profile and a second one with its own projects/ (nothing shared). */
async function twoClaude(share: string[] = []): Promise<{ main: string; b: string; bDir: string }> {
  mkdirSync(join(sb.paths.claudeDir, 'projects'), { recursive: true })
  writeJson(sb.paths.claudeJson, { oauthAccount: { emailAddress: 'a@example.test' } })
  const r = await ok<AddAccountResult>(ACCOUNTS_IPC.add, { agent: 'claude', label: 'b', folder: 'new', copy: false, share })
  const doc = loadAccounts(sb.paths.userData)
  if (!doc.ok) throw new Error(doc.error)
  return { main: doc.doc.file.accounts.find((a) => a.agent === 'claude' && a.profile === null)!.id, b: r.account.id, bDir: r.account.profile! }
}

const switchTo = (targetId: string, over: Record<string, unknown> = {}): Promise<SwitchOutcome> =>
  ok<SwitchOutcome>(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId, shellType: 'gitbash', ...over })

describe('accounts:switch, before the switch', () => {
  it('needs main\'s terminals, a terminal, and a registered profile account of the terminal\'s agent', async () => {
    const { main, b } = await twoClaude()
    expect(await fails(ACCOUNTS_IPC.switchAccount, { targetId: b })).toBe('which terminal?')
    expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1' })).toBe("that account isn't registered any more")
    expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: 'acc_gone00000000' })).toBe('that account isn\'t registered any more')
    await ok(ACCOUNTS_IPC.add, { agent: 'agy', label: 'g', email: 'g@example.test' })
    const g = loadAccounts(sb.paths.userData)
    const agyId = g.ok ? g.doc.file.accounts.find((a) => a.agent === 'agy')!.id : ''
    expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: agyId })).toBe('the Antigravity CLI switches through its own sign-in')
    noteTerminalAccount('t1', agyId)
    expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: b })).toBe('this terminal runs Gemini / Antigravity CLI, not Claude Code')
    noteTerminalAccount('t1', main)
    expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: main })).toBe('this terminal already runs on main')
    register({ switchIO: undefined })
    expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: b })).toBe('switching accounts isn\'t available')
  })

  it('refuses a target whose profile folder is gone', async () => {
    const { b, bDir } = await twoClaude()
    // Gone, as a folder can be: the registry still lists it. It holds no link (nothing shared).
    renameSync(bDir, `${bDir}-gone`)
    expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: b })).toBe('b\'s profile folder doesn\'t exist')
  })
})

describe('accounts:switch, the run', () => {
  it('switches with main\'s own records, carries the transcript to an unshared profile, and records the result', async () => {
    const { main, b, bDir } = await twoClaude()
    noteTerminalAccount('t1', main)
    noteAgentStart('t1', { at: term.launchedAt, commands: [term.launchLine()] })
    noteTerminalSession('t1', ID)
    writeFileSync(join(sb.paths.claudeDir, 'projects', 'transcript-folder.txt'), 'x')
    mkdirSync(join(sb.paths.claudeDir, 'projects', 'C--repo'))
    writeFileSync(join(sb.paths.claudeDir, 'projects', 'C--repo', `${ID}.jsonl`), '{}\n')
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const outcome = await switchTo(b, { reason: 'usage limit', instructions: 42, stopBusy: true, fresh: 'yes' })
    expect(outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID, carried: true })
    expect(existsSync(join(bDir, 'projects', 'C--repo', `${ID}.jsonl`))).toBe(true)
    expect(terminalAccountId('t1')).toBe(b)
    expect(terminalSessionId('t1')).toBe(ID)
    expect(terminalAgentStart('t1')!.commands[0]).toBe(`export CLAUDE_CONFIG_DIR='${bDir}' && claude --model opus --resume ${ID}`)
    expect(sent).toContainEqual({ channel: ACCOUNTS_IPC.terminalAccount, payload: { terminalId: 't1', accountId: b, byHand: false } })
    expect(sent.filter((s) => s.channel === ACCOUNTS_IPC.switchProgress).map((s) => s.payload.step)).toEqual(['exiting', 'confirming', 'carrying', 'typing', 'waiting'])
    // Labels only, never an email.
    expect(log).toHaveBeenCalledWith('[accounts] switch of a Claude Code terminal from main to b (usage limit): switched')
    expect(JSON.stringify(log.mock.calls)).not.toContain('@')
    log.mockRestore()
  })

  it('says it kept the target\'s newer copy beside the one carried, and starts a new session with an id of its own when asked', async () => {
    const { main, b, bDir } = await twoClaude()
    noteTerminalAccount('t1', main)
    mkdirSync(join(sb.paths.claudeDir, 'projects', 'C--repo'))
    writeFileSync(join(sb.paths.claudeDir, 'projects', 'C--repo', `${ID}.jsonl`), '{}\n')
    mkdirSync(join(bDir, 'projects', 'C--repo'), { recursive: true })
    writeFileSync(join(bDir, 'projects', 'C--repo', `${ID}.jsonl`), '{"a much longer copy":true}\n')
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    expect(await switchTo(b)).toEqual({ kind: 'switched', resumed: true, sessionId: ID, carried: true, kept: `${ID}.jsonl.bak-42`, unseenStart: true })
    // Back to main, asking for a new session: an id of main's own making. The terminal is a new script, so its launch is recorded anew
    // (the record of the first switch's relaunch is an offset in the old one's output).
    term = new FakeTerminal(claude())
    noteAgentStart('t1', { at: term.launchedAt, commands: [term.launchLine()] })
    const fresh = await switchTo(main, { fresh: true })
    expect(fresh).toEqual({ kind: 'fresh', why: 'asked' })
    expect(terminalSessionId('t1')).toMatch(/^[0-9a-f-]{36}$/)
    expect(terminalSessionId('t1')).not.toBe(ID)
    expect(term.ran[1]).toContain(`--session-id ${terminalSessionId('t1')}`)
    log.mockRestore()
  })

  it('refuses a terminal whose shell it wasn\'t told, typing nothing', async () => {
    const { b } = await twoClaude()
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    expect(await ok(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: b })).toEqual({ kind: 'refused', why: 'Termpolis can\'t type an account line into this terminal\'s shell' })
    expect(term.writes).toEqual([])
    log.mockRestore()
  })

  it('carries nothing between profiles that share projects/', async () => {
    const { main, b } = await twoClaude(['projects'])
    noteTerminalAccount('t1', main)
    mkdirSync(join(sb.paths.claudeDir, 'projects', 'C--repo'))
    writeFileSync(join(sb.paths.claudeDir, 'projects', 'C--repo', `${ID}.jsonl`), '{}\n')
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    expect(await switchTo(b)).toEqual({ kind: 'switched', resumed: true, sessionId: ID, unseenStart: true })
    log.mockRestore()
  })

  it('looks for the transcript in every Claude Code profile when it doesn\'t know the terminal\'s, and resumes the session it started', async () => {
    const { b } = await twoClaude()
    term = new FakeTerminal(claude({ exit: 'no-hint' }))
    noteAgentStart('t1', { at: term.launchedAt, commands: [term.launchLine()] })
    noteTerminalSession('t1', ID)
    mkdirSync(join(sb.paths.claudeDir, 'projects', 'C--repo'))
    writeFileSync(join(sb.paths.claudeDir, 'projects', 'C--repo', `${ID}.jsonl`), '{}\n')
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    expect(await switchTo(b)).toEqual({ kind: 'switched', resumed: true, sessionId: ID, carried: true })
    expect(log).toHaveBeenCalledWith('[accounts] switch of a Claude Code terminal from an account Termpolis didn\'t know to b: switched')
    log.mockRestore()
  })

  it('marks the target\'s sign-in expired when the relaunch lands on its sign-in screen (§7.2 step 10)', async () => {
    const { main, b } = await twoClaude()
    noteTerminalAccount('t1', main)
    term = new FakeTerminal(claude({ relaunch: ['sign-in'] }))
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    expect((await switchTo(b)).kind).toBe('sign-in')
    const doc = loadAccounts(sb.paths.userData)
    expect(doc.ok && doc.doc.file.identity[b]).toEqual({ email: null, signedIn: false, checkedAt: 42, source: 'sign-in-screen' })
    expect(doc.ok && doc.doc.file.identity[main]).toBeUndefined()
    // Its row in the view says so.
    const view = await ok<{ accounts: Array<{ id: string; identity?: { source: string } }> }>(ACCOUNTS_IPC.list)
    expect(view.accounts.find((a) => a.id === b)!.identity!.source).toBe('sign-in-screen')
    log.mockRestore()
  })

  it('switches a terminal changed by hand even to the account main last put it on', async () => {
    const { main } = await twoClaude()
    noteTerminalAccount('t1', main)
    noteTypedInput('t1', 'export CLAUDE_CONFIG_DIR=/x\r')
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    expect(await switchTo(main)).toEqual({ kind: 'switched', resumed: true, sessionId: ID, unseenStart: true })
    // No start recorded for this terminal: no flags carried, and the default profile unset.
    expect(term.ran[1]).toBe(`unset CLAUDE_CONFIG_DIR && claude --resume ${ID}`)
    log.mockRestore()
  })

  it('switches a Codex terminal with the instruction the renderer prepared', async () => {
    mkdirSync(join(sb.paths.codexHome, 'sessions'), { recursive: true })
    const r = await ok<AddAccountResult>(ACCOUNTS_IPC.add, { agent: 'codex', label: 'cb', folder: 'new', copy: false })
    term = new FakeTerminal({ agent: 'codex', family: 'powershell', start: 'idle', exit: 'hint' })
    noteAgentStart('t1', { at: term.launchedAt, commands: [term.launchLine()] })
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const outcome = await ok<SwitchOutcome>(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: r.account.id, shellType: 'powershell', instructions: 'Use the memory tools.' })
    expect(outcome).toEqual({ kind: 'switched', resumed: true, sessionId: ID })
    expect(term.ran[1]).toContain(`codex -m gpt-5.6-sol -c "developer_instructions='Use the memory tools.'" resume ${ID}`)
    // Codex's session id is not Claude Code's: none is recorded.
    expect(terminalSessionId('t1')).toBeUndefined()
    log.mockRestore()
  })
})

describe('accounts:agy-switch', () => {
  async function agyAccounts(): Promise<{ g1: string; g2: string }> {
    await ok(ACCOUNTS_IPC.add, { agent: 'agy', label: 'home', email: 'home@example.test' })
    await ok(ACCOUNTS_IPC.add, { agent: 'agy', label: 'work', email: 'work@example.test' })
    const doc = loadAccounts(sb.paths.userData)
    if (!doc.ok) throw new Error(doc.error)
    const [g1, g2] = doc.doc.file.accounts.filter((a) => a.agent === 'agy').map((a) => a.id)
    return { g1, g2 }
  }

  it('needs main\'s terminals, a terminal, a known step and an agy account', async () => {
    const { g2 } = await agyAccounts()
    const { b } = await twoClaude()
    expect(await fails(ACCOUNTS_IPC.agySwitch, { targetId: g2, step: 'exit' })).toBe('which terminal?')
    // No shell named: the step refuses before typing anything.
    expect(await ok(ACCOUNTS_IPC.agySwitch, { terminalId: 't1', targetId: g2, step: 'exit' })).toEqual({ kind: 'refused', why: 'Termpolis can' + "'" + 't type into this terminal' + "'" + 's shell' })
    // The old guided steps, which typed agy's sign-in into the user's terminal, are gone.
    for (const step of ['sign-out', 'login', 'check', 'jump']) expect(await fails(ACCOUNTS_IPC.agySwitch, { terminalId: 't1', targetId: g2, step })).toBe('unknown step')
    expect(await fails(ACCOUNTS_IPC.agySwitch, { terminalId: 't1', targetId: b, step: 'exit' })).toBe('b is not an Antigravity CLI account')
    register({ switchIO: undefined })
    expect(await fails(ACCOUNTS_IPC.agySwitch, { terminalId: 't1', targetId: g2, step: 'exit' })).toBe('switching accounts isn\'t available')
  })

  it('exits agy with main\'s records, and records a resumed terminal on the account it moved to', async () => {
    const { g1, g2 } = await agyAccounts()
    term = new FakeTerminal({ agent: 'agy', family: 'posix', start: 'idle', exit: 'hint', email: 'work@example.test' })
    noteTerminalAccount('t1', g1)
    noteAgentStart('t1', { at: term.launchedAt, commands: [term.launchLine()] })
    const out = await ok<any>(ACCOUNTS_IPC.agySwitch, { terminalId: 't1', targetId: g2, shellType: 'gitbash', step: 'exit' })
    expect(out).toEqual({ kind: 'exited', conversationId: ID })
    expect(terminalAccountId('t1')).toBe(g1)
    const done = await ok(ACCOUNTS_IPC.agySwitch, { terminalId: 't1', targetId: g2, shellType: 'gitbash', step: 'resume', conversationId: out.conversationId })
    expect(done).toEqual({ kind: 'resumed', fresh: false, conversationId: ID, shownEmail: 'work@example.test' })
    expect(terminalAccountId('t1')).toBe(g2)
    expect(terminalAgentStart('t1')!.commands).toEqual([`agy --conversation=${ID}`])
    expect(sent.filter((x) => x.channel === ACCOUNTS_IPC.terminalAccount).map((x) => x.payload)).toEqual([{ terminalId: 't1', accountId: g2, byHand: false }])
  })

  it('takes the user\'s word that agy exited, and no conversation that isn\'t an id', async () => {
    const { g2 } = await agyAccounts()
    term = new FakeTerminal({ agent: 'agy', family: 'posix', start: 'gone-quiet', exit: 'hint' })
    expect(await ok(ACCOUNTS_IPC.agySwitch, { terminalId: 't1', targetId: g2, shellType: 'gitbash', step: 'exit', assumeExited: true })).toEqual({ kind: 'exited', conversationId: null })
    expect(await ok(ACCOUNTS_IPC.agySwitch, { terminalId: 't1', targetId: g2, shellType: 'gitbash', step: 'resume', conversationId: 'not-an-id', assumeExited: 'yes' }))
      .toEqual(expect.objectContaining({ kind: 'resumed', fresh: true, conversationId: null }))
  })

  it('records nothing for a resume that didn\'t come back', async () => {
    const { g1, g2 } = await agyAccounts()
    term = new FakeTerminal({ agent: 'agy', family: 'posix', start: 'gone-quiet', exit: 'hint', relaunch: ['sign-in'] })
    noteTerminalAccount('t1', g1)
    expect(await ok(ACCOUNTS_IPC.agySwitch, { terminalId: 't1', targetId: g2, shellType: 'gitbash', step: 'resume', conversationId: ID })).toEqual(expect.objectContaining({ kind: 'not-resumed' }))
    expect(terminalAccountId('t1')).toBe(g1)
  })
})

describe('accounts:model-hold and accounts:model-release (§7.5)', () => {
  const HELD = 'an account switch or another model change is running in this terminal'
  const SID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'

  it('needs a terminal, and asks for nothing else: what the picker types is only known once the agent has exited', async () => {
    expect(await fails(ACCOUNTS_IPC.modelHold, {})).toBe('which terminal?')
    expect(await fails(ACCOUNTS_IPC.modelHold, { terminalId: 7 })).toBe('which terminal?')
    // Nothing was held by either; a line sent along is not asked for and not looked at.
    expect((await ok<{ key: string }>(ACCOUNTS_IPC.modelHold, { terminalId: 't1', line: 'export CLAUDE_CONFIG_DIR=/x && claude' })).key).toBeTruthy()
  })

  it('holds the terminal once, counts what is typed under the hold as the agent\'s start, and lets go only for its key', async () => {
    register({ outputEnd: () => 99 })
    const { main, b } = await twoClaude()
    noteTerminalAccount('t1', main)
    noteAgentStart('t1', { at: 3, commands: ['claude --model haiku'] })
    const { key } = await ok<{ key: string }>(ACCOUNTS_IPC.modelHold, { terminalId: 't1' })
    expect(await fails(ACCOUNTS_IPC.modelHold, { terminalId: 't1' })).toBe(HELD)
    // A switch waits for it too, typing nothing.
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    expect(await switchTo(b)).toEqual({ kind: 'refused', why: 'a switch is already running in this terminal' })
    expect(term.writes).toEqual([])
    log.mockRestore()
    // The picker's line, as typed under its key: the agent's start is now there, and it reads as
    // Termpolis's own, though nothing registered it beforehand (the exit chose it).
    expect(noteTypedInput('t1', `claude --model opus --resume ${SID}\r`, 43, key)).toBe('own')
    expect(terminalAgentStart('t1')).toEqual({ at: 99, commands: [`claude --model opus --resume ${SID}`], agent: 'claude', time: 43 })
    expect(terminalAccountId('t1')).toBe(main)
    expect(await ok(ACCOUNTS_IPC.modelRelease, { terminalId: 't1', key: 'not-its-key' })).toBe(true)
    expect(await fails(ACCOUNTS_IPC.modelHold, { terminalId: 't1' })).toBe(HELD)
    expect(await ok(ACCOUNTS_IPC.modelRelease, { terminalId: 't1', key })).toBe(true)
    // Again, or with half a request: nothing to let go, and no error.
    expect(await ok(ACCOUNTS_IPC.modelRelease, { terminalId: 't1', key })).toBe(true)
    expect(await ok(ACCOUNTS_IPC.modelRelease, { terminalId: 't1' })).toBe(true)
    expect(await ok(ACCOUNTS_IPC.modelRelease, { key })).toBe(true)
    expect((await ok<{ key: string }>(ACCOUNTS_IPC.modelHold, { terminalId: 't1' })).key).not.toBe(key)
  })

  it('takes a line typed without the hold\'s key, or after it was let go, for any other typed line', async () => {
    register({ outputEnd: () => 99 })
    noteAgentStart('t1', { at: 3, commands: ['claude --model haiku'] })
    const { key } = await ok<{ key: string }>(ACCOUNTS_IPC.modelHold, { terminalId: 't1' })
    expect(noteTypedInput('t1', `claude --model opus --resume ${SID}\r`, 43, 'not-its-key')).toBeNull()
    expect(noteTypedInput('t1', `claude --model opus --resume ${SID}\r`, 43)).toBeNull()
    // A line that is not an agent's start is not the agent's start, key or not.
    expect(noteTypedInput('t1', 'ls -la\r', 43, key)).toBeNull()
    expect(terminalAgentStart('t1')?.commands).toEqual(['claude --model haiku'])
    await ok(ACCOUNTS_IPC.modelRelease, { terminalId: 't1', key })
    expect(noteTypedInput('t1', `claude --model opus --resume ${SID}\r`, 44, key)).toBeNull()
  })

  it('follows the Claude Code session through what the picker types: the one it resumed, none for a new or an unnamed one', async () => {
    register({ outputEnd: () => 99 })
    noteTerminalSession('t1', 'launch-session')
    const { key } = await ok<{ key: string }>(ACCOUNTS_IPC.modelHold, { terminalId: 't1' })
    expect(noteTypedInput('t1', `claude --dangerously-skip-permissions --model opus --resume ${SID}\r`, 43, key)).toBe('own')
    expect(terminalSessionId('t1')).toBe(SID)
    // A new session (the exit named none), or "the latest": the launch's id no longer names it.
    expect(noteTypedInput('t1', 'claude --model opus\r', 44, key)).toBe('own')
    expect(terminalSessionId('t1')).toBeUndefined()
    noteTerminalSession('t1', SID)
    expect(noteTypedInput('t1', 'claude --model opus --continue\r', 45, key)).toBe('own')
    expect(terminalSessionId('t1')).toBeUndefined()
    // Codex and agy keep no session id of Termpolis's: whatever it was is left alone.
    noteTerminalSession('t1', SID)
    expect(noteTypedInput('t1', `codex --model gpt-5.6-sol resume ${SID}\r`, 46, key)).toBe('own')
    expect(noteTypedInput('t1', `agy --model gemini-3.8-flash-high --conversation=${SID}\r`, 47, key)).toBe('own')
    expect(terminalSessionId('t1')).toBe(SID)
  })

  it('keeps the launch\'s own line beside the picker\'s: either one, typed, is Termpolis\'s own', async () => {
    const { b } = await twoClaude()
    const launch = await ok<{ line: string }>(ACCOUNTS_IPC.launchLine, { terminalId: 't1', agent: 'claude', command: 'claude', shellType: 'gitbash', accountId: b })
    const { key } = await ok<{ key: string }>(ACCOUNTS_IPC.modelHold, { terminalId: 't1' })
    // The launch's line sets CLAUDE_CONFIG_DIR: were it forgotten, typing it would read as a change by hand.
    expect(noteTypedInput('t1', `${launch.line}\r`, 43)).toBe('own')
    expect(noteTypedInput('t1', `claude --model opus --resume ${SID}\r`, 44, key)).toBe('own')
    expect(sent.filter((s) => s.channel === ACCOUNTS_IPC.terminalAccount)).toEqual([])
  })

  it('still marks a line typed under the hold that changes the account for what it is: a change by hand', async () => {
    // The picker never types one (its flags are plain words), but a hold's key opens no door for it.
    const { key } = await ok<{ key: string }>(ACCOUNTS_IPC.modelHold, { terminalId: 't1' })
    expect(noteTypedInput('t1', 'export CLAUDE_CONFIG_DIR=/x && claude --model opus\r', 43, key)).toBe('by-hand')
    expect(sent.filter((s) => s.channel === ACCOUNTS_IPC.terminalAccount)).toHaveLength(1)
  })
})

describe('accounts:switch, an account that isn\'t offered automatically (D14, R17)', () => {
  /** The default account and a second one the user marked "Offer automatically" off, as work is. */
  async function withWork(): Promise<{ main: string; work: string; workDir: string }> {
    const { main, b, bDir } = await twoClaude()
    await ok(ACCOUNTS_IPC.update, { id: b, autoOffer: false })
    return { main, work: b, workDir: bDir }
  }
  function aConversation(): void {
    noteAgentStart('t1', { at: term.launchedAt, commands: [term.launchLine()] })
    noteTerminalSession('t1', ID)
    mkdirSync(join(sb.paths.claudeDir, 'projects', 'C--repo'), { recursive: true })
    writeFileSync(join(sb.paths.claudeDir, 'projects', 'C--repo', `${ID}.jsonl`), '{}\n')
  }

  it('refuses a switch onto it that holds no second confirmation, and types nothing', async () => {
    const { main, work } = await withWork()
    noteTerminalAccount('t1', main)
    aConversation()
    expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: work, shellType: 'gitbash' }))
      .toBe('b isn\'t offered automatically, so switching a conversation to or from it needs your confirmation')
    // Anything but a true is no confirmation.
    expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: work, shellType: 'gitbash', confirmedCarry: 'yes' })).toMatch(/isn't offered automatically/)
    expect(term.writes).toEqual([])
    expect(terminalAccountId('t1')).toBe(main)
  })

  it('refuses a switch carrying a conversation off it that holds no second confirmation, and types nothing', async () => {
    const { main, work } = await withWork()
    noteTerminalAccount('t1', work)
    aConversation()
    expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: main, shellType: 'gitbash' }))
      .toBe('b isn\'t offered automatically, so switching a conversation to or from it needs your confirmation')
    expect(term.writes).toEqual([])
    expect(terminalAccountId('t1')).toBe(work)
  })

  it('goes ahead when the request carries the confirmation, onto it and off it', async () => {
    const { main, work } = await withWork()
    noteTerminalAccount('t1', main)
    aConversation()
    const onto = await switchTo(work, { confirmedCarry: true })
    expect(onto.kind).toBe('switched')
    expect(terminalAccountId('t1')).toBe(work)
    term = new FakeTerminal(claude())
    register()
    noteTerminalAccount('t1', work)
    aConversation()
    const off = await switchTo(main, { confirmedCarry: true })
    expect(off.kind).toBe('switched')
    expect(terminalAccountId('t1')).toBe(main)
  })

  it('asks nothing of a switch between accounts that are offered automatically', async () => {
    const { main, b } = await twoClaude()
    noteTerminalAccount('t1', main)
    aConversation()
    expect((await switchTo(b)).kind).toBe('switched')
  })

  describe('when Termpolis doesn\'t know which account the terminal is really on', () => {
    const MAYBE = 'this conversation may be on b, which isn\'t offered automatically, so switching it needs your confirmation'

    /** Work is `b`, never offered; `c` is a third account that is. The conversation is in work's projects. */
    async function workAndAnother(): Promise<{ main: string; work: string; workDir: string; other: AddAccountResult['account'] }> {
      const { main, work, workDir } = await withWork()
      const other = (await ok<AddAccountResult>(ACCOUNTS_IPC.add, { agent: 'claude', label: 'c', folder: 'new', copy: false, share: [] })).account
      mkdirSync(join(workDir, 'projects', 'C--repo'), { recursive: true })
      writeFileSync(join(workDir, 'projects', 'C--repo', `${ID}.jsonl`), '{"work":"conversation"}\n')
      return { main, work, workDir, other }
    }
    const carriedTo = (other: AddAccountResult['account']): boolean => existsSync(join(other.profile!, 'projects', 'C--repo', `${ID}.jsonl`))
    const startedOn = (main: string): void => {
      noteTerminalAccount('t1', main)
      noteAgentStart('t1', { at: term.launchedAt, commands: [term.launchLine()] })
      noteTerminalSession('t1', ID)
    }

    // F-R2-4 (MB04): the question is for a terminal whose account Termpolis does NOT know. One it started on an account that is
    // offered, and nobody changed by hand, is known: asking about work there would ask every switch of a user who has a work
    // account, which is the whole of a work account's holder.
    it('asks nothing of a terminal whose account is known and offered, though a work account exists', async () => {
      const { main, other } = await workAndAnother()
      startedOn(main)
      expect(isAccountChangedByHand('t1')).toBe(false)
      const r = await switchTo(other.id)
      expect(r.kind).toBe('switched')
      expect(terminalAccountId('t1')).toBe(other.id)
    })

    it('asks for the second confirmation when the user pointed the shell at another profile by hand', async () => {
      const { main, workDir, other } = await workAndAnother()
      startedOn(main)
      // Termpolis's record still says main; the shell now runs on work (David's own switch-now does this).
      expect(noteTypedInput('t1', `export CLAUDE_CONFIG_DIR='${workDir}'\r`, 40)).toBe('by-hand')
      expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: other.id, shellType: 'gitbash' })).toBe(MAYBE)
      expect(term.writes).toEqual([])
      expect(carriedTo(other)).toBe(false)
      expect(terminalAccountId('t1')).toBe(main)
    })

    // David's /switch-account <acct> inside Claude, then /exit: ~/.claude/claude-run.sh starts Claude again on the
    // other profile with a prefix assignment, so no line Termpolis can see sets the variable (SW2-1).
    it('asks for it after /switch-account and /exit: the restart on the other profile passes through no line of ours', async () => {
      const { main, other } = await workAndAnother()
      startedOn(main)
      expect(noteTypedInput('t1', '/switch-account work\r', 40)).toBe('by-hand')
      expect(noteTypedInput('t1', '/exit\r', 41)).toBeNull()
      expect(isAccountChangedByHand('t1')).toBe(true)
      expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: other.id, shellType: 'gitbash' })).toBe(MAYBE)
      expect(term.writes).toEqual([])
      expect(carriedTo(other)).toBe(false)
    })

    // SW3-3: Claude draws completions itself, so the keys main sees need not spell /switch-account out. What does not depend on
    // the keys is what David's wrapper prints when it restarts Claude on the other profile.
    it.each([
      ['a completed name', '/switch-acc\t work\r'],
      ['a name picked from the list', '/sw\x1b[B\rwork\r'],
      ['a recalled line', '\x1b[A\r'],
    ])('asks for it after the wrapper restarted Claude (%s): the banner it prints says the account moved', async (_what, keys) => {
      const { main, other } = await workAndAnother()
      startedOn(main)
      noteTypedInput('t1', keys, 40)
      restartedIds.add('t1')
      expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: other.id, shellType: 'gitbash' })).toBe(MAYBE)
      expect(isAccountChangedByHand('t1')).toBe(true)
      expect(sent).toContainEqual({ channel: ACCOUNTS_IPC.terminalAccount, payload: { terminalId: 't1', accountId: main, byHand: true } })
      expect(term.writes).toEqual([])
      expect(carriedTo(other)).toBe(false)
    })

    it('marks the terminal at the next limit look too, once, and the look says so', async () => {
      const { main } = await workAndAnother()
      startedOn(main)
      restartedIds.add('t1')
      expect(await ok(ACCOUNTS_IPC.limitLook, { terminalId: 't1' })).toMatchObject({ accountId: main, byHand: true })
      expect(sent.filter((s) => s.channel === ACCOUNTS_IPC.terminalAccount)).toHaveLength(1)
      await ok(ACCOUNTS_IPC.limitLook, { terminalId: 't1' })
      expect(sent.filter((s) => s.channel === ACCOUNTS_IPC.terminalAccount)).toHaveLength(1)
    })

    it('tells the renderer once for a terminal that is already of an account Termpolis does not know', async () => {
      const { main } = await workAndAnother()
      startedOn(main)
      restartedIds.add('t1')
      await ok(ACCOUNTS_IPC.limitLook, { terminalId: 't1' })
      restartedIds.add('t1')
      await ok(ACCOUNTS_IPC.limitLook, { terminalId: 't1' })
      expect(sent.filter((s) => s.channel === ACCOUNTS_IPC.terminalAccount)).toHaveLength(1)
      expect(restartedIds.has('t1')).toBe(false)
    })

    it('leaves a terminal alone that printed no such line', async () => {
      const { main, other } = await workAndAnother()
      startedOn(main)
      expect(await ok(ACCOUNTS_IPC.limitLook, { terminalId: 't1' })).toMatchObject({ byHand: false })
      expect(isAccountChangedByHand('t1')).toBe(false)
      expect((await switchTo(other.id)).kind).toBe('switched')
    })

    it('forgets a banner printed before Termpolis put the terminal on an account: it is the account that is known now', async () => {
      const { main, other } = await workAndAnother()
      restartedIds.add('t1')
      startedOn(main)
      expect(restartedIds.has('t1')).toBe(false)
      expect((await switchTo(other.id)).kind).toBe('switched')
    })

    it('a main that cannot tell leaves things as they were', async () => {
      const { main, other } = await workAndAnother()
      register({ switchIO: { ...term.io(), now: () => term.clock } })
      startedOn(main)
      expect((await switchTo(other.id)).kind).toBe('switched')
    })

    // A /switch-account cut short by Claude's own completion, typed into the live box: possibly what ran.
    it.each(['/sw', '/switch', '/switch-acc work'])('asks for it after %j completed with Tab in the box: it may have become /switch-account', async (line) => {
      const { main, other } = await workAndAnother()
      startedOn(main)
      expect(noteTypedInput('t1', `${line}\t\r`, 40)).toBe('by-hand')
      expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: other.id, shellType: 'gitbash' })).toBe(MAYBE)
    })

    it('but not after the same words typed whole and plain, or after another command completed', async () => {
      const { main, other } = await workAndAnother()
      startedOn(main)
      expect(noteTypedInput('t1', '/sw\r', 40)).toBeNull()
      expect(noteTypedInput('t1', '/model\t\r', 41)).toBeNull()
      expect(noteTypedInput('t1', '/s\t\r', 42)).toBeNull()
      expect(isAccountChangedByHand('t1')).toBe(false)
      expect((await switchTo(other.id)).kind).toBe('switched')
    })

    it.each(['claude-switch work\r', 'bash ~/.claude/switch-now.sh work\r'])('asks for it after %j as it does after switch-now', async (line) => {
      const { main, other } = await workAndAnother()
      startedOn(main)
      expect(noteTypedInput('t1', line, 40)).toBe('by-hand')
      expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: other.id, shellType: 'gitbash' })).toBe(MAYBE)
      expect(term.writes).toEqual([])
    })

    it('asks for it when the terminal has no record at all (an agent started by hand)', async () => {
      const { other } = await workAndAnother()
      noteAgentStart('t1', { at: term.launchedAt, commands: [term.launchLine()] })
      noteTerminalSession('t1', ID)
      expect(terminalAccountId('t1')).toBeUndefined()
      expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: other.id, shellType: 'gitbash' })).toBe(MAYBE)
      // Anything but a true is no confirmation.
      expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: other.id, shellType: 'gitbash', confirmedCarry: 'yes' })).toBe(MAYBE)
      expect(term.writes).toEqual([])
      expect(carriedTo(other)).toBe(false)
    })

    it('goes ahead, carrying the conversation, once the user confirmed', async () => {
      const { main, workDir, other } = await workAndAnother()
      startedOn(main)
      noteTypedInput('t1', `export CLAUDE_CONFIG_DIR='${workDir}'\r`, 40)
      expect((await switchTo(other.id, { confirmedCarry: true })).kind).toBe('switched')
      expect(carriedTo(other)).toBe(true)
    })

    it('asks nothing when no account of the agent is kept from the automatic offers, whatever the terminal\'s record', async () => {
      const { main, bDir } = await twoClaude()
      startedOn(main)
      noteTypedInput('t1', `export CLAUDE_CONFIG_DIR='${bDir}'\r`, 40)
      mkdirSync(join(sb.paths.claudeDir, 'projects', 'C--repo'), { recursive: true })
      writeFileSync(join(sb.paths.claudeDir, 'projects', 'C--repo', `${ID}.jsonl`), '{}\n')
      const c = (await ok<AddAccountResult>(ACCOUNTS_IPC.add, { agent: 'claude', label: 'c', folder: 'new', copy: false, share: [] })).account
      expect((await switchTo(c.id)).kind).toBe('switched')
    })

    it('does not ask about another agent\'s accounts that aren\'t offered', async () => {
      const { main, b, bDir } = await twoClaude()
      // A Codex account kept from the offers says nothing about where a Claude conversation is.
      const codex = (await ok<AddAccountResult>(ACCOUNTS_IPC.add, { agent: 'codex', label: 'codex-work', folder: 'new', copy: false, share: [] })).account
      await ok(ACCOUNTS_IPC.update, { id: codex.id, autoOffer: false })
      startedOn(main)
      noteTypedInput('t1', `export CLAUDE_CONFIG_DIR='${bDir}'\r`, 40)
      mkdirSync(join(sb.paths.claudeDir, 'projects', 'C--repo'), { recursive: true })
      writeFileSync(join(sb.paths.claudeDir, 'projects', 'C--repo', `${ID}.jsonl`), '{}\n')
      expect((await switchTo(b)).kind).toBe('switched')
    })
  })
})

describe('accounts:switch, a Codex session that falls back to a new one in place keeps its flags for the next switch (path (c), MODELS-R1-5)', () => {
  it('records the fresh start as the line it typed, so Switch back repeats -m and -s', async () => {
    const first = 'codex -m gpt-5.6-sol -s read-only'
    term = new FakeTerminal({ agent: 'codex', family: 'posix', start: 'idle', exit: 'hint', relaunch: ['not-found', 'box', 'box'], launch: first })
    register()
    mkdirSync(join(sb.paths.codexHome, 'sessions'), { recursive: true })
    const added = await ok<AddAccountResult>(ACCOUNTS_IPC.add, { agent: 'codex', label: 'b', folder: 'new', copy: false, share: [] })
    const doc = loadAccounts(sb.paths.userData)
    if (!doc.ok) throw new Error(doc.error)
    const main = doc.doc.file.accounts.find((a) => a.agent === 'codex' && a.profile === null)!.id
    noteTerminalAccount('t1', main)
    noteAgentStart('t1', { at: term.launchedAt, commands: [first] })
    const hop1 = await switchTo(added.account.id)
    expect(hop1.kind).toBe('fresh')
    const typed1 = term.ran.filter(Boolean)
    expect(typed1[typed1.length - 1]).toContain('-m gpt-5.6-sol')
    expect(typed1[typed1.length - 1]).toContain('-s read-only')
    expect(terminalAgentStart('t1')!.commands[0]).toBe(typed1[typed1.length - 1])
    const before = term.ran.length
    const hop2 = await switchTo(main)
    expect(hop2.kind).not.toBe('refused')
    const typed2 = term.ran.slice(before).filter(Boolean).join('\n')
    expect(typed2).toContain('-m gpt-5.6-sol')
    expect(typed2).toContain('-s read-only')
  })
})

describe('accounts:switch, what the agent was started with comes back with it (carryForSwitch)', () => {
  /** A terminal on the default account whose agent was started with `line`, on a conversation. */
  async function startedWith(line: string): Promise<{ main: string; b: string }> {
    const { main, b } = await twoClaude()
    noteTerminalAccount('t1', main)
    noteAgentStart('t1', { at: term.launchedAt, commands: [line] })
    noteTerminalSession('t1', ID)
    mkdirSync(join(sb.paths.claudeDir, 'projects', 'C--repo'), { recursive: true })
    writeFileSync(join(sb.paths.claudeDir, 'projects', 'C--repo', `${ID}.jsonl`), '{}\n')
    return { main, b }
  }

  it('repeats the permission mode, the denied tools, the added folder and the model, in the order they were given', async () => {
    const { b } = await startedWith('claude --permission-mode plan --disallowedTools Bash --add-dir /srv/data --model sonnet')
    expect((await switchTo(b)).kind).toBe('switched')
    expect(term.ran[term.ran.length - 1]).toMatch(/&& claude --model sonnet --permission-mode plan --disallowedTools Bash --add-dir \/srv\/data --resume /)
  })

  it('repeats the flags of a line Termpolis typed with an account in front of it, and leaves its primer file out', async () => {
    const { b } = await startedWith(`export CLAUDE_CONFIG_DIR='/h/.claude' && claude --dangerously-skip-permissions --append-system-prompt-file "/p/primer.txt" --session-id ${ID}`)
    expect((await switchTo(b)).kind).toBe('switched')
    const typed = term.ran[term.ran.length - 1]
    expect(typed).toMatch(/&& claude --dangerously-skip-permissions --resume /)
    expect(typed).not.toContain('primer')
  })

  it('refuses a line it cannot repeat, before the agent is asked to exit: nothing is typed, and the terminal stays where it was', async () => {
    const { main, b } = await startedWith('claude --dangerously-skip-permissions "fix the login page"')
    const out = await switchTo(b)
    expect(out.kind).toBe('refused')
    expect((out as { why: string }).why).toMatch(/^Claude Code was started with options it cannot repeat/)
    expect(term.writes).toEqual([])
    expect(term.ran).toEqual([])
    expect(terminalAccountId('t1')).toBe(main)
  })

  it('keeps asking nothing of a terminal whose start was never recorded: the bare command, as before', async () => {
    const { b } = await twoClaude()
    noteTerminalAccount('t1', 'whoever')
    expect((await switchTo(b)).kind).toBe('switched')
    expect(term.ran[term.ran.length - 1]).toMatch(/&& claude(?: --resume \S+)?$/)
  })
})

describe('accounts:switch, a profile that routes Anthropic traffic itself (design 5.2)', () => {
  const typedLine = (): string => term.ran[term.ran.length - 1]

  async function profileWith(env: Record<string, string> | null): Promise<{ main: string; b: string }> {
    const { main, b, bDir } = await twoClaude()
    if (env) writeJson(join(bDir, 'settings.json'), { env })
    noteTerminalAccount('t1', main)
    return { main, b }
  }

  it('takes the compression proxy\'s variables out of the line, so the profile\'s own base URL is the one in force', async () => {
    const { b } = await profileWith({ ANTHROPIC_BASE_URL: 'https://gateway.example.test/v1' })
    expect((await switchTo(b)).kind).toBe('switched')
    expect(typedLine()).toMatch(/unset ANTHROPIC_BASE_URL TERMPOLIS_HEADROOM_PROXY && claude/)
  })

  it.each([
    ['an outbound proxy', { HTTPS_PROXY: 'http://proxy.example.test:3128' }],
    ['a cloud provider', { CLAUDE_CODE_USE_BEDROCK: '1' }],
  ])('also when the profile routes by %s', async (_name, env) => {
    const { b } = await profileWith(env)
    expect((await switchTo(b)).kind).toBe('switched')
    expect(typedLine()).toMatch(/unset ANTHROPIC_BASE_URL TERMPOLIS_HEADROOM_PROXY && claude/)
  })

  it('leaves a gateway the user routes Claude through themselves alone: Termpolis\'s proxy stepped aside for it (SAFETY-R1 S4)', async () => {
    // ANTHROPIC_BASE_URL is in Termpolis's own environment (a company gateway), so the terminal inherited it, and
    // taking it out of the shell would send every later launch there around the gateway.
    register({ env: { ANTHROPIC_BASE_URL: 'https://gateway.corp.example.test/v1' } })
    const { b } = await profileWith({ ANTHROPIC_BASE_URL: 'https://other.example.test/v1' })
    expect((await switchTo(b)).kind).toBe('switched')
    expect(typedLine()).not.toContain('unset')
    expect(typedLine()).not.toContain('TERMPOLIS_HEADROOM_PROXY')
  })

  it('leaves it alone too when the target routes nothing of its own', async () => {
    register({ env: { HTTPS_PROXY: 'http://proxy.corp.example.test:3128' } })
    const { b } = await profileWith(null)
    expect((await switchTo(b)).kind).toBe('switched')
    expect(typedLine()).not.toContain('unset')
  })

  it('leaves the line alone for a profile that routes nothing itself', async () => {
    const { b } = await profileWith(null)
    expect((await switchTo(b)).kind).toBe('switched')
    expect(typedLine()).not.toContain('ANTHROPIC_BASE_URL')
    expect(typedLine()).not.toContain('TERMPOLIS_HEADROOM_PROXY')
  })
})

// The opt-in context window (headroom/shapingEnv.ts) rides in a terminal's spawn env, decided for the profile it
// started on; Claude Code lets the variable beat every window settings hold, so a switch to a profile with a
// window of its own takes Termpolis's variable out of the line.
describe('accounts:switch, a profile that holds a context window of its own', () => {
  const typedLine = (): string => term.ran[term.ran.length - 1]

  async function profileWith(settings: Record<string, unknown> | null): Promise<string> {
    const { main, b, bDir } = await twoClaude()
    if (settings) writeJson(join(bDir, 'settings.json'), settings)
    noteTerminalAccount('t1', main)
    return b
  }

  it.each([
    ['in its env block', { env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '250000' } }],
    ['saved', { autoCompactWindow: 250000 }],
  ])("takes Termpolis's window variable out of the line when the window is %s", async (_name, settings) => {
    const b = await profileWith(settings)
    expect((await switchTo(b)).kind).toBe('switched')
    expect(typedLine()).toMatch(/unset CLAUDE_CODE_AUTO_COMPACT_WINDOW && claude/)
  })

  it('takes out the proxy route and the window together for a profile with both', async () => {
    const b = await profileWith({ env: { ANTHROPIC_BASE_URL: 'https://gateway.example.test/v1', CLAUDE_CODE_AUTO_COMPACT_WINDOW: '250000' } })
    expect((await switchTo(b)).kind).toBe('switched')
    expect(typedLine()).toMatch(/unset ANTHROPIC_BASE_URL TERMPOLIS_HEADROOM_PROXY CLAUDE_CODE_AUTO_COMPACT_WINDOW && claude/)
  })

  it("leaves a window the user set in Termpolis's own environment alone: it is theirs, not Termpolis's", async () => {
    register({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000' } })
    const b = await profileWith({ autoCompactWindow: 250000 })
    expect((await switchTo(b)).kind).toBe('switched')
    expect(typedLine()).not.toContain('unset')
  })

  it('leaves the line alone for a profile with no window, or settings that are not valid JSON', async () => {
    const b = await profileWith({ env: { SOMETHING_ELSE: '1' } })
    expect((await switchTo(b)).kind).toBe('switched')
    expect(typedLine()).not.toContain('CLAUDE_CODE_AUTO_COMPACT_WINDOW')
  })
})

describe('accounts:switch, after a relaunch that did not settle (round 1)', () => {
  async function ready(relaunch: Array<'box' | 'sign-in' | 'nothing' | 'asks'>): Promise<{ main: string; b: string }> {
    term = new FakeTerminal(claude({ relaunch }))
    register()
    const { main, b } = await twoClaude()
    noteTerminalAccount('t1', main)
    noteAgentStart('t1', { at: term.launchedAt, commands: [term.launchLine()] })
    noteTerminalSession('t1', ID)
    mkdirSync(join(sb.paths.claudeDir, 'projects', 'C--repo'), { recursive: true })
    writeFileSync(join(sb.paths.claudeDir, 'projects', 'C--repo', `${ID}.jsonl`), '{}\n')
    return { main, b }
  }

  it('names the conversation in the sign-in outcome, so a new terminal can pick it up once the account is signed in', async () => {
    const { b } = await ready(['sign-in'])
    expect(await switchTo(b)).toEqual({ kind: 'sign-in', sessionId: ID })
    // The terminal is on the target from here, whatever its screen shows.
    expect(terminalAccountId('t1')).toBe(b)
  })

  it('lets the same switch be tried again when nothing showed: the card\'s Try again is not refused as "already runs on"', async () => {
    const { b } = await ready(['nothing', 'box'])
    const first = await switchTo(b)
    expect(first.kind).toBe('no-outcome')
    expect(terminalAccountId('t1')).toBe(b)
    // Tried again at once, with the user's word that the agent is gone: the agent launched was never seen running, so the OS's "only
    // the shell" may be the moment before it starts, and nothing is typed (HOLD-C R4, F4). Still no "already runs on".
    const writes = term.writes.length
    expect((await switchTo(b, { assumeExited: true })).kind).toBe('unknown-exit')
    expect(term.writes.length).toBe(writes)
    // Once the shell draws its own prompt again (its verified mark, H4-3), the same Try again switches.
    term.out += term.prompt()
    const again = await switchTo(b, { assumeExited: true })
    expect(again.kind).toBe('switched')
  })

  it('refuses a switch to the account it already runs on once the last one settled', async () => {
    const { b } = await ready(['box'])
    expect((await switchTo(b)).kind).toBe('switched')
    expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: b, shellType: 'gitbash' })).toBe('this terminal already runs on b')
  })

  it('lets the terminal relaunch on its own account once its sign-in ran out during a turn (1.64.7)', async () => {
    const { b } = await ready(['box', 'box'])
    expect((await switchTo(b)).kind).toBe('switched')
    expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: b, shellType: 'gitbash' })).toBe('this terminal already runs on b')
    // A turn, then the CLI asks for a sign-in: the look says so, and a switch onto b (the sheet's continue) is allowed.
    term.agentState = 'busy'
    term.out += term.frame()
    expect((await ok<LimitLook>(ACCOUNTS_IPC.limitLook, { terminalId: 't1' })).signIn).toBeUndefined()
    term.agentState = 'idle'
    // Drawn as Claude Code draws it: the turn's error, its line at the turn's end, then the box.
    const rows = (term as unknown as { rows(): string[] }).rows()
    rows.splice(rows.indexOf('● Done.'), 1, '❯ Build the page.', '  ⎿ API Error: 401 OAuth token has expired · Please run /login', '', '✻ Worked for 3s · done 1:21 AM')
    term.out += '\x1b[H\x1b[2J' + rows.map((r, i) => `\x1b[${i + 1};1H${r}`).join('')
    expect(await ok<LimitLook>(ACCOUNTS_IPC.limitLook, { terminalId: 't1' })).toMatchObject({ signIn: true, accountId: b })
    expect((await switchTo(b)).kind).toBe('switched')
    // Settled again: a third is refused as before.
    expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: b, shellType: 'gitbash' })).toBe('this terminal already runs on b')
  })

  it('forgets an unsettled switch when the terminal goes', async () => {
    const { b } = await ready(['nothing'])
    expect((await switchTo(b)).kind).toBe('no-outcome')
    forgetTerminalAccount('t1')
    noteTerminalAccount('t1', b)
    expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: b, shellType: 'gitbash' })).toBe('this terminal already runs on b')
  })
})

// SWARM-R3-1, main's side: the second confirmation (D14, R17) is decided by the login in a profile, as accounts.sh's account_for_email
// decides it, not by the registry row's own flag. The logins move between the folders (on 2026-11-02 the default profile held the work
// login while the registry called it personal), and a switch that carried a work conversation to codedev on the row's word alone
// went through with no question, from the renderer's menu, the limit card, the swarm's restart offer and a worker's chip alike.
describe('accounts:switch, the login in a profile decides whether it is the work account (SWARM-R3-1)', () => {
  const ASK = 'work isn\'t offered automatically, so switching a conversation to or from it needs your confirmation'

  /** personal (the default profile, expecting its own address), codedev, and work (never offered, expecting the work address): and
   *  the logins as they sit now. `swapped`: the default profile holds the WORK login, and the work folder holds the personal one. */
  async function accounts(swapped: boolean): Promise<{ main: string; codedev: string; work: string }> {
    const { main, b, bDir } = await twoClaude()
    const w = await ok<AddAccountResult>(ACCOUNTS_IPC.add, { agent: 'claude', label: 'work', folder: 'new', copy: false, share: [] })
    await ok(ACCOUNTS_IPC.update, { id: main, email: 'a@example.test' })
    await ok(ACCOUNTS_IPC.update, { id: b, email: 'c@example.test' })
    await ok(ACCOUNTS_IPC.update, { id: w.account.id, email: 'w@example.test', autoOffer: false })
    writeJson(sb.paths.claudeJson, { oauthAccount: { emailAddress: swapped ? 'w@example.test' : 'a@example.test' } })
    writeJson(join(bDir, '.claude.json'), { oauthAccount: { emailAddress: 'c@example.test' } })
    writeJson(join(w.account.profile!, '.claude.json'), { oauthAccount: { emailAddress: swapped ? 'a@example.test' : 'w@example.test' } })
    return { main, codedev: b, work: w.account.id }
  }
  const aConversation = (): void => {
    noteAgentStart('t1', { at: term.launchedAt, commands: [term.launchLine()] })
    noteTerminalSession('t1', ID)
    mkdirSync(join(sb.paths.claudeDir, 'projects', 'C--repo'), { recursive: true })
    writeFileSync(join(sb.paths.claudeDir, 'projects', 'C--repo', `${ID}.jsonl`), '{}\n')
  }

  it('refuses a switch off the profile that holds the work login, though its row is offered, and types nothing', async () => {
    const { main, codedev } = await accounts(true)
    noteTerminalAccount('t1', main)
    aConversation()
    expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: codedev, shellType: 'gitbash' })).toBe(ASK)
    expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: codedev, shellType: 'gitbash', confirmedCarry: 'yes' })).toBe(ASK)
    expect(term.writes).toEqual([])
    expect(terminalAccountId('t1')).toBe(main)
  })

  it('goes ahead, carrying the conversation, once the user confirmed', async () => {
    const { main, codedev } = await accounts(true)
    noteTerminalAccount('t1', main)
    aConversation()
    expect((await switchTo(codedev, { confirmedCarry: true })).kind).toBe('switched')
    expect(terminalAccountId('t1')).toBe(codedev)
  })

  it('refuses a switch ONTO the profile that holds the work login, though its row is offered', async () => {
    const { main, codedev } = await accounts(true)
    noteTerminalAccount('t1', codedev)
    aConversation()
    expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: main, shellType: 'gitbash' })).toBe(ASK)
    expect(term.writes).toEqual([])
    expect((await switchTo(main, { confirmedCarry: true })).kind).toBe('switched')
  })

  it('asks nothing between two profiles neither of which holds the work login (the work folder itself holds the personal one)', async () => {
    const { main, codedev } = await accounts(false)
    noteTerminalAccount('t1', main)
    aConversation()
    expect((await switchTo(codedev)).kind).toBe('switched')
  })

  it('asks nothing for a profile that holds another OFFERED account\'s login: two profiles of one login are not work', async () => {
    const { main, codedev } = await accounts(false)
    writeJson(sb.paths.claudeJson, { oauthAccount: { emailAddress: 'c@example.test' } })
    noteTerminalAccount('t1', main)
    aConversation()
    expect((await switchTo(codedev)).kind).toBe('switched')
  })

  it('reads the logins without regard to case: the work login in capitals is still the work login', async () => {
    const { main, codedev } = await accounts(true)
    writeJson(sb.paths.claudeJson, { oauthAccount: { emailAddress: 'W@EXAMPLE.test' } })
    noteTerminalAccount('t1', main)
    aConversation()
    expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: codedev, shellType: 'gitbash' })).toBe(ASK)
  })

  it('asks nothing when no login is known to belong to the work account: an unreadable profile, or no expected email', async () => {
    const { main, codedev, work } = await accounts(true)
    // The work account expects no email any more: there is no login to match.
    await ok(ACCOUNTS_IPC.update, { id: work, email: '' })
    noteTerminalAccount('t1', main)
    aConversation()
    expect((await switchTo(codedev)).kind).toBe('switched')
  })

  it('still asks for the work account itself by its flag, whoever holds its login', async () => {
    const { main, work } = await accounts(true)
    noteTerminalAccount('t1', main)
    aConversation()
    expect(await fails(ACCOUNTS_IPC.switchAccount, { terminalId: 't1', targetId: work, shellType: 'gitbash' })).toBe('work isn\'t offered automatically, so switching a conversation to or from it needs your confirmation')
  })
})

// SAFETY-R3-1, end to end through the real switch: the shell ran a line the keys do not say after an agent Termpolis launched had exited
// (Up and Enter, Ctrl+P, a completion no launch word names). The switch before the new session has a turn finds no hint on screen, and used
// to resume the conversation of the EARLIER launch, with that launch's flags, saying "Conversation resumed". It starts a new session, bare,
// and says its options were not carried.
describe('accounts:switch after a line the shell ran that the keys do not say (SAFETY-R3-1)', () => {
  const quietExit = (): TermScript => claude({ start: 'gone-quiet', exit: 'no-hint' })

  async function afterExit(keys?: string): Promise<{ main: string; b: string }> {
    const ids = await twoClaude()
    term = new FakeTerminal(quietExit())
    // Main's record of where each terminal's output ends: what the typed lines are read against (index.ts wires the buffer's own).
    register({ outputEnd: () => term.out.length })
    // Termpolis's own launch, as the renderer typed it, on its own session; the conversation has a transcript.
    noteTerminalAccount('t1', ids.main)
    noteAgentStart('t1', { at: term.launchedAt, commands: [`claude --dangerously-skip-permissions --session-id ${ID}`], agent: 'claude' })
    noteTerminalSession('t1', ID)
    mkdirSync(join(sb.paths.claudeDir, 'projects', 'C--repo'), { recursive: true })
    writeFileSync(join(sb.paths.claudeDir, 'projects', 'C--repo', `${ID}.jsonl`), '{}\n')
    if (keys !== undefined) {
      noteTypedInput('t1', keys, 40)
      // What the shell then ran was a line the keys do not name: it started Claude Code again, with flags nobody saw, on a new session.
      term.type('claude --model opus --session-id 9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f\r')
    }
    return ids
  }

  it('resumes the launch\'s own conversation, with its flags, when nothing was typed since it exited (the control)', async () => {
    const { b } = await afterExit()
    const r = await switchTo(b)
    expect(r).toMatchObject({ kind: 'switched', resumed: true, sessionId: ID })
    expect(term.ran.join('\n')).toContain(`--resume ${ID}`)
    expect(term.ran.join('\n')).toContain('--dangerously-skip-permissions')
  })

  it.each([
    ['Up and Enter', '\x1b[A\r'],
    ['Ctrl+P and Enter', '\x10\r'],
    ['Ctrl+R and Enter', '\x12\r'],
    ['cla, Tab and Enter', 'cla\t\r'],
    ['a launch later in the line, completed', 'cd repo && cla\t\r'],
  ])('%s: starts a new session, bare, saying its options were not carried, and never resumes the old conversation', async (_what, keys) => {
    const { b } = await afterExit(keys)
    expect(terminalSessionId('t1')).toBeUndefined()
    const r = await switchTo(b)
    expect(r).toMatchObject({ kind: 'fresh', why: 'no-session', unseenStart: true })
    expect(term.ran.join('\n')).not.toContain(`--resume ${ID}`)
    expect(term.ran.join('\n')).not.toContain('--dangerously-skip-permissions')
    expect(term.ran.join('\n')).toContain('--session-id')
  })
})

// HOLD-C R1 F2: the same after a launch typed in a terminal that never shows an exit (Git Bash whose rc sets a PROMPT_COMMAND of its own, on
// Windows: no prompt report, no foreground read). Nothing says the agent before is gone, so the record of the line typed after it is one of an
// agent started with unknown options over a record never seen ended: the switch from it types nothing (unknown-exit), and on the user's word
// that it exited carries none of the earlier launch's flags and resumes none of its conversation.
describe('accounts:switch after a launch typed in a terminal that never shows an exit (SAFETY-R3-1, HOLD-C R1)', () => {
  const OLD_FLAGS = '--dangerously-skip-permissions --model opus'

  async function silentAfterClaude(line: string): Promise<{ b: string; cb: string }> {
    const ids = await twoClaude()
    mkdirSync(join(sb.paths.codexHome, 'sessions'), { recursive: true })
    const cb = (await ok<AddAccountResult>(ACCOUNTS_IPC.add, { agent: 'codex', label: 'cb', folder: 'new', copy: false })).account.id
    term = new FakeTerminal(claude({ start: 'gone-quiet', exit: 'no-hint', reports: false }))
    register({ outputEnd: () => term.out.length })
    // Termpolis's launch of Claude Code on its own session, which has a transcript; the account it runs on is not known.
    noteAgentStart('t1', { at: term.launchedAt, commands: [`claude ${OLD_FLAGS} --session-id ${ID}`], agent: 'claude' })
    noteTerminalSession('t1', ID)
    mkdirSync(join(sb.paths.claudeDir, 'projects', 'C--repo'), { recursive: true })
    writeFileSync(join(sb.paths.claudeDir, 'projects', 'C--repo', `${ID}.jsonl`), '{}\n')
    noteTypedInput('t1', `${line}\r`, 40)
    return { b: ids.b, cb }
  }

  it('a Codex launch after Claude Code: the record is Codex\'s, unsure; the switch types nothing, and on the user\'s word resumes and carries nothing of Claude\'s', async () => {
    const { cb } = await silentAfterClaude('codex -m gpt-5.6-sol')
    expect(terminalAgentStart('t1')).toMatchObject({ agent: 'codex', commands: ['codex'], unsure: true, overUnended: true })
    expect(terminalSessionId('t1')).toBeUndefined()
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    expect(await switchTo(cb)).toEqual({ kind: 'unknown-exit' })
    expect(term.writes).toEqual([])
    // Never seen running, and no prompt mark in this terminal: the OS's "only the shell" may be the moment before Codex starts, and the
    // user's word types nothing either (HOLD-C R4, F4).
    expect(await switchTo(cb, { assumeExited: true })).toEqual({ kind: 'unknown-exit', refusal: 'mark-stale' })
    expect(term.writes).toEqual([])
    // Seen running by the usage-limit look before it exited (limitLook.ts LiveStart.seenUpAt): since HOLD-C R5 (H5-1W/U) the OS's word
    // alone still types nothing; a shell key needs this shell's mark, latest.
    terminalAgentStart('t1')!.seenUpAt = term.launchedAt
    expect(await switchTo(cb, { assumeExited: true })).toEqual({ kind: 'unknown-exit', refusal: 'mark-stale' })
    expect(term.writes).toEqual([])
    // The shell's integration back, its marked prompt the latest thing: the user's word goes on.
    term.s.reports = true
    term.out += term.prompt()
    await switchTo(cb, { assumeExited: true })
    const ran = term.ran.join('\n')
    expect(ran).toContain('codex')
    expect(ran).not.toContain(ID)
    expect(ran).not.toMatch(/--resume|\bresume\b/)
    expect(ran).not.toContain('--dangerously-skip-permissions')
    expect(ran).not.toContain('--model opus')
    expect(ran).not.toContain('gpt-5.6-sol')
    log.mockRestore()
  })

  it('a Claude Code launch after Claude Code: the switch types nothing, and on the user\'s word starts a new session, bare, saying so', async () => {
    const { b } = await silentAfterClaude('claude --model sonnet --session-id 9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f')
    expect(terminalAgentStart('t1')).toMatchObject({ agent: 'claude', commands: ['claude'], unsure: true, overUnended: true })
    expect(terminalSessionId('t1')).toBeUndefined()
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    expect(await switchTo(b)).toEqual({ kind: 'unknown-exit' })
    expect(term.writes).toEqual([])
    expect(await switchTo(b, { assumeExited: true })).toEqual({ kind: 'unknown-exit', refusal: 'mark-stale' })
    expect(term.writes).toEqual([])
    // Seen running by the usage-limit look before it exited (limitLook.ts): the OS's word alone still types nothing since HOLD-C R5 (H5-1W/U).
    terminalAgentStart('t1')!.seenUpAt = term.launchedAt
    expect(await switchTo(b, { assumeExited: true })).toEqual({ kind: 'unknown-exit', refusal: 'mark-stale' })
    expect(term.writes).toEqual([])
    // The shell's integration back, its marked prompt the latest thing: the user's word goes on.
    term.s.reports = true
    term.out += term.prompt()
    const r = await switchTo(b, { assumeExited: true })
    expect(r).toMatchObject({ kind: 'fresh', unseenStart: true })
    const ran = term.ran.join('\n')
    expect(ran).not.toContain(`--resume ${ID}`)
    expect(ran).not.toContain('9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f')
    expect(ran).not.toContain('--dangerously-skip-permissions')
    expect(ran).not.toContain('--model')
    log.mockRestore()
  })
})
