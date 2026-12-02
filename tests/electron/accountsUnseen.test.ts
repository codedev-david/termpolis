// @vitest-environment node
//
// CH4-1: an edited line typed after an agent's exit (Tab completion, a history recall) records an
// agent started with unknown options (noteUnseenLaunch, SAFETY-R3-1), since the shell may have run
// the agent again. In a terminal that can never show that agent's exit (Git Bash on Windows with a
// PROMPT_COMMAND of its own: no prompt report, and Windows has no foreground read), that guess must
// not count as a live agent for the usage-limit chooser, and a launch typed later replaces it.
// Where the exit can be seen (prompt reports, or the PTY's foreground on macOS and Linux), the guess
// is watched as before, so a relaunch by recall still has its limit seen.
//
// HOLD-C (signoff-decisions.md 2026-11-28): an agent is gone only on the shell's own word (its prompt
// reported since the agent started) or the OS's (the PTY's foreground back at the shell). The exit
// hint is no exit: in a terminal that shows neither, the agent stays on record, and no guess is made.
//
// The real wiring: registerAccountsIpc's limit look, the real noteTypedInput (terminal:write) and
// the output buffers with their kept screen, as index.ts wires them.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { _resetTerminalAccountsForTest, isAccountChangedByHand, noteTypedInput, registerAccountsIpc, terminalAgentStart } from '../../src/main/accountsIpc'
import type { AccountsIpcDeps } from '../../src/main/accountsIpc'
import { _resetSwitchLocksForTest } from '../../src/main/accountSwitch'
import type { SwitchIO } from '../../src/main/accountSwitch'
import { ACCOUNTS_IPC } from '../../src/shared/agentAccounts'
import type { LimitLook } from '../../src/shared/accountLimits'
import { stopKind } from '../../src/shared/agentStatusDetector'
import { appendOutput, liveScreen, readOutputFrom, readOutputTail, reportedFamilies, takeRestarted, watchScreen } from '../../src/main/terminalOutputBuffer'
import type { OutputBuffers } from '../../src/main/terminalOutputBuffer'
import { createSandbox } from './_agentIntegrationManagerFixture'
import type { Sandbox } from './_agentIntegrationManagerFixture'

const E = '\x1b'
const RULE = '─'.repeat(80)
const LIMIT_REPLY = "  ⎿  You've hit your session limit · resets 8:10pm (America/New_York)"
const CLAUDE_IDLE = [RULE, '❯ ', RULE, '  ⏵⏵ bypass permissions on (shift+tab to cycle)']
const CLAUDE_UP = ['', '  Claude Code v2.1.317', '', ...CLAUDE_IDLE]
const CODEX_UP = ['', '  OpenAI Codex', '', '› Ask Codex to do anything', '', '  gpt-5.6-sol medium · ~\\repos\\app']
const CODEX_LIMIT = ["■ You've hit your usage limit. Upgrade to Plus to continue using Codex, or try again at 3:04 PM.", '', '› Ask Codex to do anything', '', '  gpt-5.6-sol medium · ~\\repos\\app']
const HINT = ['', 'Resume this session with:', 'claude --resume 11111111-2222-4333-8444-555555555555']
const CAPTURE = ['❯ go', '', LIMIT_REPLY, '', ...CLAUDE_IDLE]
const SESSION = '22222222-3333-4444-8555-666666666666'
const paint = (rows: string[]): string => `${E}[H${E}[2J` + rows.map((r, i) => `${E}[${i + 1};1H${r}`).join('')
const nl = (rows: string[]): string => rows.join('\r\n')

/** How the shell after an exit tells it: not at all (Git Bash with its own PROMPT_COMMAND, on
 *  Windows), with a prompt report before each prompt, or through the PTY's foreground. */
type Shell = 'silent' | 'reports' | 'foreground'

let sb: Sandbox
let handlers: Map<string, (e: unknown, input?: unknown) => unknown>
let buffers: OutputBuffers
let clock: number
let shell: Shell
/** Who holds the PTY's foreground, for the 'foreground' shell. */
let atShell: boolean

const data = (chunk: string): void => { appendOutput(buffers, 't1', chunk) }
const type = (keys: string): void => { noteTypedInput('t1', keys, clock) }
const prompt = (): string => (shell === 'reports' ? `\r\n${E}]7;file://host/c/repo${E}\\$ ` : '\r\n$ ')

function register(): void {
  handlers = new Map()
  const io = {
    output: (id: string) => {
      const raw = readOutputTail(buffers, id, 1000)
      return raw ? { raw, end: readOutputFrom(buffers, id, 0).nextOffset } : null
    },
    outputFrom: (id: string, from: number) => readOutputFrom(buffers, id, from).output,
    end: (id: string) => readOutputFrom(buffers, id, 0).nextOffset,
    size: () => ({ cols: 80, rows: 24 }),
    screen: (id: string) => liveScreen(buffers, id),
    watch: (id: string) => { watchScreen(buffers, id, { cols: 80, rows: 24 }) },
    reported: (id: string) => reportedFamilies(buffers, id),
    // As index.ts wires it.
    restarted: (id: string) => takeRestarted(buffers, id),
    ...(shell === 'foreground' ? { atShell: () => atShell } : {}),
    write: () => undefined,
    lastWrite: () => null,
    sleep: async () => undefined,
    now: () => clock,
  } as unknown as SwitchIO
  const deps = {
    paths: () => sb.paths,
    runtime: () => ({ ...sb.rt, hookShell: 'sh' }),
    integrationConnected: () => true,
    pickFolder: async () => null,
    send: () => {},
    checkCwd: () => sb.root,
    env: {},
    now: () => clock,
    outputEnd: () => io.end('t1'),
    switchIO: io,
  } as unknown as AccountsIpcDeps
  registerAccountsIpc({ handle: (ch, fn) => { handlers.set(ch, fn) } }, deps)
}

async function lookNow(): Promise<LimitLook> {
  const r = (await handlers.get(ACCOUNTS_IPC.limitLook)!(null, { terminalId: 't1' })) as { success: boolean; data: LimitLook }
  return r.data
}
const opens = (l: LimitLook): boolean => l.live && l.turned && stopKind(l.status) === 'limit'

/** Claude typed at the shell, a turn that ends at its limit, /exit, the shell's prompt. */
async function firstSession(): Promise<void> {
  register()
  data(prompt())
  type('claude\r'); atShell = false; clock += 100
  data('claude\r\n' + paint(CLAUDE_UP))
  await lookNow()
  clock += 3000
  type('go\r')
  data(paint(CAPTURE))
  clock += 100
  expect(opens(await lookNow())).toBe(true)
  clock += 3000
  type('/exit\r')
  data(paint(['❯ go', '', LIMIT_REPLY, ...HINT]))
  atShell = true
  clock += 3000
  await lookNow()
  data(prompt())
  clock += 3000
  // A shell that tells nothing gives no word of the exit: the hint above its prompt is none (HOLD-C).
  expect((await lookNow()).live).toBe(shell === 'silent')
}

/** `ls fo<Tab>`, completed by the shell, entered. */
async function editedLine(): Promise<void> {
  clock += 3000
  type('ls fo\t'); data('ls fo'); type('o.txt\r'); data('o.txt\r\nfoo.txt' + prompt())
  clock += 3000
  await lookNow()
}

beforeEach(() => {
  sb = createSandbox(); clock = 1000; buffers = new Map(); shell = 'silent'; atShell = true
  _resetTerminalAccountsForTest(); _resetSwitchLocksForTest()
})
afterEach(() => { _resetTerminalAccountsForTest(); sb.dispose() })

describe('an agent\'s exit in a terminal that never shows one (CH4-1, HOLD-C)', () => {
  // HOLD-C R1 F2: the record is not the first agent's for ever. A launch typed later replaces it as one started with unknown options,
  // over a record never seen ended: the chip shows the new agent, and the switch from it carries nothing and types nothing.
  it('stays on record after its exit hint and the shell\'s prompt, an edited line or a launch typed after it replacing it as one typed over it', async () => {
    await firstSession()
    const first = terminalAgentStart('t1')
    await editedLine()
    // HOLD-C R2-4: the edited line may have run the agent again (a recall), or gone into the agent before: recorded as round 1's typed
    // launch over a record never seen ended, whose switch types nothing; the first is not read as ended.
    expect(terminalAgentStart('t1')).not.toBe(first)
    expect(terminalAgentStart('t1')).toMatchObject({ agent: 'claude', commands: ['claude'], unsure: true, overUnended: true })
    expect(terminalAgentStart('t1')).not.toHaveProperty('unseen')
    clock += 3000
    type('codex -m gpt-5.6-sol\r'); clock += 100
    data('codex -m gpt-5.6-sol\r\n' + paint(CODEX_UP))
    const l = await lookNow()
    expect(terminalAgentStart('t1')).not.toBe(first)
    expect(terminalAgentStart('t1')).toMatchObject({ agent: 'codex', commands: ['codex'], unsure: true, overUnended: true })
    expect(l).toMatchObject({ agent: 'codex', live: true })
    expect(first?.ended).not.toBe(true)
  })

  // HOLD-C R2-4 (signoff-decisions.md): Up and Enter runs `claude` again with no key naming it, or goes into the agent before if it is
  // still up: the record is the agent recalled, typed over a record never seen ended, as round 1's typed launch.
  it('records a launch recalled with Up and Enter as one typed over a record never seen ended; Up and Enter in the live box changes nothing', async () => {
    await firstSession()
    const first = terminalAgentStart('t1')
    clock += 3000
    type(`${E}[A`); data('claude'); type('\r'); clock += 100
    data('\r\n' + paint(CLAUDE_UP))
    const recalled = terminalAgentStart('t1')
    expect(recalled).not.toBe(first)
    expect(recalled).toMatchObject({ agent: 'claude', commands: ['claude'], unsure: true, overUnended: true })
    expect(recalled).not.toHaveProperty('unseen')
    expect(first?.ended).not.toBe(true)
    // Claude Code's own prompt history, recalled in its box at the screen's foot: a prompt of the agent's, no launch.
    clock += 3000
    type(`${E}[A`); type('\r')
    expect(terminalAgentStart('t1')).toBe(recalled)
  })
})

describe('an edited line after an exit, where the exit can be seen (CH4-1)', () => {
  for (const kind of ['reports', 'foreground'] as const) {
    it(`never opens the chooser on a limit screen a shell prints, twice over (${kind})`, async () => {
      shell = kind
      await firstSession(); await editedLine()
      // The guess is kept for the switch: an agent may have started, with options unknown.
      expect(terminalAgentStart('t1')).toMatchObject({ agent: 'claude', unsure: true, unseen: true })
      clock += 3000
      type('cat limit-a.txt\r')
      data('cat limit-a.txt\r\n' + nl(CAPTURE) + prompt())
      clock += 3000
      expect(opens(await lookNow())).toBe(false)
      type('cat limit-b.txt\r')
      clock += 100
      data('cat limit-b.txt\r\n' + nl(CAPTURE) + prompt())
      clock += 3000
      const l = await lookNow()
      expect(l.live).toBe(false)
      expect(opens(l)).toBe(false)
    })

    it(`records codex typed afterwards as codex, and judges its limit as Codex's (${kind})`, async () => {
      shell = kind
      await firstSession(); await editedLine()
      clock += 3000
      type('codex\r'); atShell = false; clock += 100
      data('codex\r\n' + paint(CODEX_UP))
      expect((await lookNow()).agent).toBe('codex')
      expect(terminalAgentStart('t1')).toMatchObject({ agent: 'codex', commands: ['codex'] })
      clock += 3000
      type('go\r')
      data(paint(['› go', '', ...CODEX_LIMIT]))
      clock += 100
      const l = await lookNow()
      expect(l.agent).toBe('codex')
      expect(opens(l)).toBe(true)
    })

    it(`keeps the whole line of a launch typed with flags afterwards (${kind})`, async () => {
      shell = kind
      await firstSession(); await editedLine()
      clock += 3000
      const line = 'claude --dangerously-skip-permissions --model opus'
      type(`${line}\r`); atShell = false; clock += 100
      data(`${line}\r\n` + paint(CLAUDE_UP))
      await lookNow()
      const start = terminalAgentStart('t1')
      expect(start?.commands).toEqual([line])
      expect(start?.unsure).toBeUndefined()
      expect(start?.unseen).toBeUndefined()
    })

    it(`starts a record with no turn for \`claude --resume\` typed afterwards, so the old limit it draws again is no stop (R4) (${kind})`, async () => {
      shell = kind
      await firstSession(); await editedLine()
      clock += 3000
      const line = `claude --resume ${SESSION}`
      type(`${line}\r`); atShell = false; clock += 100
      data(`${line}\r\n` + paint(CAPTURE))
      clock += 100
      const l = await lookNow()
      expect(terminalAgentStart('t1')).toMatchObject({ commands: [line], agent: 'claude' })
      expect(terminalAgentStart('t1')?.turned).not.toBe(true)
      expect(l.turned).toBe(false)
      expect(opens(l)).toBe(false)
    })

    it(`watches an agent relaunched by recall, and sees its limit (${kind})`, async () => {
      shell = kind
      await firstSession()
      clock += 3000
      // Up, Enter: the shell runs `claude` again, and the keys never name it.
      type(`${E}[A`); data('claude'); type('\r'); atShell = false; clock += 100
      data('\r\n' + paint(CLAUDE_UP))
      expect(terminalAgentStart('t1')).toMatchObject({ agent: 'claude', unsure: true, unseen: true })
      expect((await lookNow()).live).toBe(true)
      clock += 3000
      type('go\r')
      data(paint(CAPTURE))
      clock += 100
      expect(opens(await lookNow())).toBe(true)
    })
  }
})

// CH4-3: David's wrapper (~/.claude/claude-run.sh) restarts Claude Code in the same shell after /switch-account then /exit: the
// exit hint (with the --effort it was started with), its banner, Claude's box again. No prompt is shown and no line typed, so
// nothing but the banner says a new run began; the exit hint is no exit (HOLD-C), and the banner replaces the record.
describe("David's wrapper restarting Claude in the same shell (CH4-3)", () => {
  for (const kind of ['silent', 'reports', 'foreground'] as const) {
    it(`watches the restarted agent, and sees its limit (${kind})`, async () => {
      shell = kind
      register()
      data(prompt())
      type('claude\r'); atShell = false; clock += 100
      data('claude\r\n' + paint(CLAUDE_UP))
      await lookNow(); clock += 3000
      type('go\r'); data(paint(['\u276f go', '', '\u25cf done.', '', ...CLAUDE_IDLE])); clock += 3000
      await lookNow(); clock += 3000
      type('/switch-account personal\r'); clock += 500
      type('/exit\r'); data(paint(['\u276f /exit', '', 'Resume this session with:', `claude --effort max --resume ${SESSION}`])); clock += 1500
      expect((await lookNow()).live).toBe(true)
      clock += 800
      data('\r\nSwitching this terminal to personal: starting Claude again on its profile and resuming the conversation...\r\n')
      data(paint(['', '  Claude Code v2.1.317', '', '\u25cf done.', '', ...CLAUDE_IDLE])); clock += 3000
      const after = await lookNow()
      expect(after.live).toBe(true)
      expect(after.turned).toBe(false)
      expect(terminalAgentStart('t1')).toMatchObject({ agent: 'claude', unsure: true })
      expect(terminalAgentStart('t1')).not.toHaveProperty('unseen')
      clock += 3000
      type('go on\r'); data(paint(['\u276f go on', '', LIMIT_REPLY, '', ...CLAUDE_IDLE])); clock += 300
      expect(opens(await lookNow())).toBe(true)
      // The account the wrapper moved it to is still not one Termpolis knows.
      expect(isAccountChangedByHand('t1')).toBe(true)
    })
  }

  it('starts no record for a banner after a record of another agent, or with none', async () => {
    shell = 'silent'
    register()
    data('$ ')
    data('\r\nSwitching this terminal to personal: starting Claude again on its profile and resuming the conversation...\r\n')
    await lookNow()
    expect(terminalAgentStart('t1')).toBeUndefined()
    type('codex\r'); clock += 100
    data('codex\r\n' + paint(CODEX_UP)); clock += 3000
    data('\r\nSwitching this terminal to personal: starting Claude again on its profile and resuming the conversation...\r\n')
    await lookNow()
    expect(terminalAgentStart('t1')).toMatchObject({ agent: 'codex' })
  })
})

// HOLD-C R3, H3-5 (Opus R3-1, accountsIpc.ts:486): a line the agent's own UI at the foot took (a dialog answered with Down and Enter, a
// picker's entry chosen) is no launch over the agent: the record stays as it was, in a Git Bash that shows no exit.
describe('a key the agent\'s own UI took, in a terminal that never shows an exit (H3-5)', () => {
  const DIALOG = ['❯ go', '', '● I will edit the file.', '', RULE, ' Edit file', ' app.ts', ' Do you want to make this edit to app.ts?', ' ❯ 1. Yes', '   2. Yes, allow all edits during this session (shift+tab)', '   3. No, and tell Claude what to do differently (esc)']
  const PICKER = ['', '  Resume Session', '', '❯ Fix the login bug', '  2 hours ago · 14 messages · main', '  Add tests for the parser', '  1 day ago · 30 messages · main', '', '  ↑↓ to navigate · Enter to select · Esc to exit']

  async function upAndAsked(line: string, screen: string[]): Promise<ReturnType<typeof terminalAgentStart>> {
    register()
    data(prompt())
    type('claude\r'); clock += 100
    data('claude\r\n' + paint(CLAUDE_UP))
    await lookNow()
    clock += 3000
    type(line + '\r')
    data(paint(screen))
    clock += 100
    await lookNow()
    return terminalAgentStart('t1')
  }

  it('Opus R3-1: a permission prompt answered with Down, then Enter, leaves the record unchanged', async () => {
    const before = await upAndAsked('go', DIALOG)
    type(`${E}[B`); type('\r')
    expect(terminalAgentStart('t1')).toBe(before)
    expect(terminalAgentStart('t1')).not.toHaveProperty('overUnended')
  })

  it('the /resume picker\'s entry chosen with Down, then Enter, leaves the record unchanged', async () => {
    const before = await upAndAsked('/resume', PICKER)
    type(`${E}[B`); type('\r')
    expect(terminalAgentStart('t1')).toBe(before)
    expect(terminalAgentStart('t1')).not.toHaveProperty('overUnended')
  })
})
