// Switching a terminal's account in place (src/renderer/src/lib/accountSwitchRun.ts, the in-app
// account UI §2.2): the run the account menu, the limit card and a sign-in start; what the pane
// shows meanwhile (the overlay's steps from main's progress), then the toast with Switch back or
// the error card, each card's buttons, the busy agent's queue, and New terminal on <account>.
// Main's switch is the deps' mock.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { AccountRowView, AccountsView } from '../../src/shared/agentAccounts'
import type { SwitchOutcome, SwitchProgress } from '../../src/shared/accountSwitch'
import type { TerminalSession } from '../../src/renderer/src/types'

vi.mock('../../src/renderer/src/lib/agentLaunch', async (orig) => ({ ...(await orig<object>()), launchAgents: vi.fn() }))
vi.mock('../../src/renderer/src/lib/swarmRestart', async (orig) => ({
  ...(await orig<object>()),
  noteWorkerSwitched: vi.fn(async () => undefined),
  liveRestartDeps: vi.fn(() => ({ live: true })),
}))

import { useTerminalStore } from '../../src/renderer/src/store/terminalStore'
import { launchAgents } from '../../src/renderer/src/lib/agentLaunch'
import { liveRestartDeps, noteWorkerSwitched } from '../../src/renderer/src/lib/swarmRestart'
import {
  QUEUE_POLL_MS, TOAST_MS, __resetSignInOffers, actOnRun, cardFor, endpoint, installSwitchQueue, liveRunDeps, newTerminalOn, offerSignInAgain, processQueue, queueSwitch,
  startSwitch, stepLabels, stepsAt, toastFor, toastMs,
} from '../../src/renderer/src/lib/accountSwitchRun'
import type { RunDeps, SwitchRun } from '../../src/renderer/src/lib/accountSwitchRun'
import { _resetSwitchLocksForTest, runAccountSwitch } from '../../src/main/accountSwitch'
import type { SwitchIO } from '../../src/main/accountSwitch'
import type { AgentAccount } from '../../src/shared/agentAccounts'
import { FakeTerminal, arm } from '../electron/_switchTerminal'

function row(over: Partial<AccountRowView>): AccountRowView {
  return {
    id: 'acc_a', agent: 'claude', label: 'personal', profile: null, folder: '/h/.claude', isDefault: true, autoOffer: true,
    order: 0, connect: true, origin: 'adopted', folderExists: true, shares: [], lastEmail: 'a@example.test',
    connection: { server: true, hook: true, allow: true }, bypassReady: true, terminals: 0, recopyAvailable: false, ...over,
  }
}

function view(accounts: AccountRowView[]): AccountsView {
  return {
    accounts, preferred: {}, chooser: true, hidden: {}, integrationConnected: true, importAvailable: false, drift: [],
    advice: { stopFailureHooks: [], authOverrides: [] }, home: '/h',
  }
}

const A = row({ id: 'acc_a', label: 'personal', color: '#22D3EE' })
const B = row({ id: 'acc_b', label: 'codedev', profile: '/h/.claude-b', folder: '/h/.claude-b', isDefault: false, order: 1 })
const CX = row({ id: 'cx', agent: 'codex', label: 'cx' })
const T: TerminalSession = { id: 't1', name: 'Claude Code', color: '#D97706', shellType: 'gitbash', cwd: '/repo', fontSize: 13, theme: 'dark', fontFamily: 'mono', agentCommand: 'claude', agentAccountId: 'acc_a' }
const st = useTerminalStore.getState

function deps(over: { outcome?: SwitchOutcome; check?: unknown; progress?: SwitchProgress[] } = {}) {
  let listener: ((p: SwitchProgress) => void) | null = null
  const off = vi.fn()
  const d = {
    accounts: {
      switchAccount: vi.fn(async () => {
        for (const p of over.progress ?? []) listener?.(p)
        return { success: true as const, data: over.outcome ?? { kind: 'switched' as const, resumed: true } }
      }),
      check: vi.fn(async () => ({ success: true as const, data: (over.check ?? { ...B, identity: { email: 'b@x', signedIn: true, checkedAt: 1, source: 'auth-status' } }) as AccountRowView })),
      onSwitchProgress: vi.fn((cb: (p: SwitchProgress) => void) => { listener = cb; return off }),
      list: vi.fn(async () => ({ success: true as const, data: st().accountsView! })),
      limitLook: vi.fn(async () => ({ success: true as const, data: { live: true, status: { status: 'idle' } } })),
    },
    termpolis: {
      claudeTrustWorkspace: vi.fn(async () => ({ success: true })),
      memoryPrepareCodexContext: vi.fn(async () => ({ success: true, data: { developerInstructions: null } })),
      createTerminal: vi.fn(async () => ({ success: true })),
    },
    primerEnabled: () => true,
    now: () => 1_000,
    newId: () => 'new-1',
  }
  return { d: d as unknown as RunDeps, raw: d, off }
}

beforeEach(() => {
  __resetSignInOffers()
  // A done switch's toast has a timer: each test's go with its fake clock, never into the next.
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.mocked(launchAgents).mockClear()
  vi.mocked(noteWorkerSwitched).mockClear()
  useTerminalStore.setState({
    terminals: [T], activeTerminalId: 't1', accountsView: view([A, B, CX]), switchRuns: {}, queuedSwitches: {}, relaunching: {},
    signInSheet: null, accountSwitch: null, memoryNotice: null,
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the words', () => {
  it('names each endpoint with its colour, else the agent\'s', () => {
    expect(endpoint(A)).toEqual({ id: 'acc_a', label: 'personal', color: '#22D3EE' })
    expect(endpoint(B).color).toBe('#D97706')
  })

  it('says the three steps, the last a new session when one was asked for', () => {
    const to = endpoint(B)
    expect(stepLabels({ agent: 'claude', to })).toEqual(['Ending this session', 'Starting Claude Code on codedev', 'Resuming your conversation'])
    expect(stepLabels({ agent: 'codex', to, fresh: true })[2]).toBe('Starting a new session')
  })

  it('puts main\'s progress on the steps', () => {
    expect(stepsAt('exiting')).toEqual(['working', 'pending', 'pending'])
    expect(stepsAt('confirming')).toEqual(['working', 'pending', 'pending'])
    expect(stepsAt('carrying')).toEqual(['done', 'working', 'pending'])
    expect(stepsAt('typing')).toEqual(['done', 'working', 'pending'])
    expect(stepsAt('waiting')).toEqual(['done', 'done', 'working'])
  })

  it('says what a success did, and where an old conversation is', () => {
    const run = { agent: 'claude' as const, to: endpoint(B), from: endpoint(A) }
    expect(toastFor({ kind: 'switched', resumed: true }, run)).toBe('Claude Code is on codedev now. Conversation resumed.')
    expect(toastFor({ kind: 'fresh', why: 'not-found' }, run)).toBe('Claude Code is on codedev now, in a new session: codedev can\'t see this conversation. The old one is still in Past AI Sessions, on personal.')
    expect(toastFor({ kind: 'fresh', why: 'not-found' }, { ...run, from: null })).toBe('Claude Code is on codedev now, in a new session: codedev can\'t see this conversation. The old one is still in Past AI Sessions.')
    expect(toastFor({ kind: 'fresh', why: 'no-session' }, run)).toBe('Claude Code is on codedev now, in a new session: it named no conversation to resume.')
    expect(toastFor({ kind: 'fresh', why: 'asked' }, run)).toBe('Claude Code is on codedev now, in a new session.')
  })

  // MODELS-R2-3: a worktree the new session did not go back into is said, whatever made the session new.
  it('says the worktree a new session did not go back into', () => {
    const run = { agent: 'claude' as const, to: endpoint(B), from: endpoint(A) }
    expect(toastFor({ kind: 'fresh', why: 'no-session', leftWorktree: 'feat-x' }, run)).toBe('Claude Code is on codedev now, in a new session: it named no conversation to resume. It started in the main folder, not in the worktree feat-x.')
    expect(toastFor({ kind: 'fresh', why: 'asked', leftWorktree: 'feat-x' }, run)).toBe('Claude Code is on codedev now, in a new session. It started in the main folder, not in the worktree feat-x.')
    expect(toastFor({ kind: 'fresh', why: 'not-found', leftWorktree: 'feat-x' }, run)).toContain('It started in the main folder, not in the worktree feat-x.')
    // Not for a conversation that was resumed.
    expect(toastFor({ kind: 'switched', resumed: true, sessionId: 's' }, run)).not.toContain('worktree')
  })

  // MODELS-R2-4: where Termpolis did not see how the agent was started, its model and options were not carried, and it says so.
  it('says the model and options were not carried when Termpolis did not see how the agent was started', () => {
    const run = { agent: 'claude' as const, to: endpoint(B), from: endpoint(A) }
    const SAID = ' Its model and options were not carried: Termpolis didn\'t see how Claude Code was started.'
    expect(toastFor({ kind: 'switched', resumed: true, unseenStart: true }, run)).toBe(`Claude Code is on codedev now. Conversation resumed.${SAID}`)
    expect(toastFor({ kind: 'fresh', why: 'asked', unseenStart: true }, run)).toBe(`Claude Code is on codedev now, in a new session.${SAID}`)
    expect(toastFor({ kind: 'fresh', why: 'no-session', leftWorktree: 'feat-x', unseenStart: true }, run)).toBe(
      `Claude Code is on codedev now, in a new session: it named no conversation to resume. It started in the main folder, not in the worktree feat-x.${SAID}`,
    )
    expect(toastFor({ kind: 'fresh', why: 'not-found', unseenStart: true }, { ...run, from: null })).toContain(SAID)
    expect(toastFor({ kind: 'switched', resumed: true }, run)).not.toContain('not carried')
    expect(toastFor({ kind: 'switched', resumed: true, unseenStart: true }, { ...run, agent: 'codex' as const })).toContain('how Codex was started')
  })
})

// UI R3-2: a toast of three lines (the new-session words, a worktree left, options not carried) carries a warning, and it was gone after
// a fixed 10 s with no way to read it again. It stays in proportion to its words.
describe('how long a toast stays (R3-2)', () => {
  it('is TOAST_MS for the words of a plain success, and longer for more of them, up to a minute', () => {
    expect(toastMs('')).toBe(TOAST_MS)
    expect(toastMs('Claude Code is on codedev now. Conversation resumed.')).toBe(TOAST_MS)
    expect(toastMs('x'.repeat(100))).toBe(TOAST_MS)
    expect(toastMs('x'.repeat(101))).toBe(TOAST_MS + 100)
    expect(toastMs('x'.repeat(300))).toBe(TOAST_MS + 20_000)
    expect(toastMs('x'.repeat(10_000))).toBe(60_000)
  })

  it('is longer for the warnings a switch can end with than for the plain one', () => {
    const run = { agent: 'claude', to: { id: 'b', label: 'codedev', color: null }, from: { id: 'a', label: 'personal', color: null } } as never
    const plain = toastFor({ kind: 'switched', resumed: true }, run)
    const warned = toastFor({ kind: 'fresh', why: 'not-found', leftWorktree: 'feat-x', unseenStart: true }, run)
    expect(toastMs(plain)).toBe(TOAST_MS)
    expect(toastMs(warned)).toBeGreaterThan(TOAST_MS)
  })

  it('keeps a long toast up past TOAST_MS, and drops it at its own time', async () => {
    vi.useFakeTimers()
    const { d } = deps({ outcome: { kind: 'fresh', why: 'not-found', leftWorktree: 'feat-x', unseenStart: true } })
    await startSwitch('t1', 'acc_b', {}, d)
    const toast = st().switchRuns.t1.toast!
    const ms = toastMs(toast.text)
    expect(ms).toBeGreaterThan(TOAST_MS)
    expect(toast.until).toBe(1_000 + ms)
    await vi.advanceTimersByTimeAsync(TOAST_MS)
    expect(st().switchRuns.t1.status).toBe('done')
    await vi.advanceTimersByTimeAsync(ms - TOAST_MS - 1)
    expect(st().switchRuns.t1.status).toBe('done')
    await vi.advanceTimersByTimeAsync(1)
    expect(st().switchRuns).toEqual({})
  })
})

describe('cardFor: what a switch that didn\'t finish says, and what comes next', () => {
  const run = { agent: 'claude' as const, to: endpoint(B), from: endpoint(A) }
  const kinds = (o: SwitchOutcome, worker = false) => cardFor(o, run, worker)?.actions.map((a) => a.kind)

  it('has no card for a switch that finished, or waits for a busy agent', () => {
    expect(cardFor({ kind: 'switched', resumed: true }, run, false)).toBeNull()
    expect(cardFor({ kind: 'fresh', why: 'asked' }, run, false)).toBeNull()
    expect(cardFor({ kind: 'busy' }, run, false)).toBeNull()
  })

  // HOLD-C R7 H7-6: the card says the gate's reason in plain words, in place of the general advice where it has its own, and what the
  // gate's keys left typed on the line.
  it('says the gate\'s reason for typing nothing and what its keys left typed (H7-6)', () => {
    expect(cardFor({ kind: 'unknown-exit', refusal: 'cmd-unsupported' }, run, false)?.now).toBe('Claude Code is as you left it, on personal. Termpolis never types into Command Prompt. Quit the agent yourself, or open a new terminal in PowerShell or Git Bash.')
    expect(cardFor({ kind: 'unknown-exit', refusal: 'continuation' }, run, false)?.now).toBe('Claude Code is as you left it, on personal. The shell is waiting for the rest of a line (an open quote, loop or heredoc). Finish that line or press Ctrl+C, then press Try again.')
    expect(cardFor({ kind: 'unknown-exit', osSees: true, refusal: 'agent-unproven' }, run, false)?.now).toBe(
      'Claude Code is as you left it, on personal. Termpolis couldn\'t prove that the program holding this terminal is the agent, so it sent it nothing. Quit the agent yourself, then press Try again. Say it has exited only if the terminal is at its prompt.')
    // A reason with no sentence of its own keeps the general advice.
    expect(cardFor({ kind: 'unknown-exit', refusal: 'lease' }, run, false)?.now).toBe('Claude Code is as you left it, on personal. Quit Claude Code yourself, then press Try again.')
    expect(cardFor({ kind: 'exit-unconfirmed', relaunched: true, refusal: 'screen-mismatch', left: '& { $env:CODEX_H' }, run, false)?.now).toBe(
      'Claude Code may still be running here, on codedev. The shell\'s line doesn\'t show exactly what Termpolis typed (it holds other text, text after the cursor, or not all of it). Clear the line, then press Try again. Termpolis left this typed and not entered: "& { $env:CODEX_H". Remove it before you type there.')
    expect(cardFor({ kind: 'exit-unconfirmed', left: 'x' }, run, false)?.now).toBe('Claude Code may still be running here, on personal. Termpolis left this typed and not entered: "x". Remove it before you type there.')
  })

  it('says what happened and what the terminal shows now, in a sentence each', () => {
    expect(cardFor({ kind: 'unknown-exit' }, run, false)).toMatchObject({ what: 'Termpolis couldn\'t tell whether Claude Code is still running, so it typed nothing.', now: 'Claude Code is as you left it, on personal. Quit Claude Code yourself, then press Try again.' })
    expect(cardFor({ kind: 'exit-unconfirmed' }, run, false)).toMatchObject({ what: 'Claude Code didn\'t confirm it exited, so Termpolis typed nothing more.', now: 'Claude Code may still be running here, on personal.' })
    // HOLD-C R2-1: once the relaunch went out, the account it may still be running on is the target's.
    expect(cardFor({ kind: 'exit-unconfirmed', relaunched: true }, run, false)).toMatchObject({ what: 'Claude Code didn\'t confirm it exited, so Termpolis typed nothing more.', now: 'Claude Code may still be running here, on codedev.' })
    expect(cardFor({ kind: 'agent-alive' }, run, false)).toMatchObject({ now: 'Claude Code is still running here, on personal.' })
    expect(cardFor({ kind: 'didnt-start', line: 'x' }, run, false)).toMatchObject({ what: 'The account line never showed in the terminal, so nothing was entered.', now: 'The shell is at its prompt: Claude Code has exited.' })
    expect(cardFor({ kind: 'resume-not-found' }, run, false)).toMatchObject({ what: 'codedev can\'t see this conversation.', now: 'The shell is at its prompt, and the conversation is still on personal.' })
    expect(cardFor({ kind: 'sign-in' }, run, false)).toMatchObject({ what: 'codedev\'s sign-in has expired.', now: 'Claude Code shows its sign-in screen in the terminal, and Termpolis answers none of it.' })
    expect(cardFor({ kind: 'asks-user', what: 'q' }, run, false)).toMatchObject({ what: 'codedev is asking something only you can answer.', now: 'Answer it in the terminal.' })
    expect(cardFor({ kind: 'no-outcome' }, run, false)).toMatchObject({ what: 'Nothing showed in the terminal within 30 seconds.', now: 'Look at the terminal.' })
    expect(cardFor({ kind: 'refused', why: 'no line for this shell' }, run, false)).toMatchObject({ what: 'Termpolis didn\'t switch: no line for this shell.', now: 'Nothing was typed.' })
    // A reason that says itself that nothing was typed, in any case, is not followed by it again.
    expect(cardFor({ kind: 'refused', why: 'Nothing was typed into it' }, run, false)?.now).toBe('')
    expect(cardFor({ kind: 'unknown-exit' }, { ...run, from: null }, false)?.now).toBe('Claude Code is as you left it, on the account it was on. Quit Claude Code yourself, then press Try again.')
  })

  // HOLD-C R1 residual (signoff-decisions.md): Codex's fallback typed its resume line, and Codex answered "No saved session
  // found" with nothing proving it exited. Main's real switch runs here over a terminal whose Codex says so and stays, and the
  // card it gets says Termpolis typed nothing MORE, never that it typed nothing; where the OS still sees a program, it says so.
  // Since HOLD-C R3 (H3-1) /exit goes into a live agent only on the OS's word that it runs, so a real switch that reaches the
  // resume line always has the OS seeing Codex: the card without it is the plain exit-unconfirmed one checked above. Since HOLD-C R5
  // (H5-1W/U) a key needs this shell's marks as well, so the shell here reports and marks its prompts.
  it.each([
    [true,'Codex didn\'t confirm it exited, and the operating system still shows a program running in this terminal, so Termpolis typed nothing more.'],
  ])('says Termpolis typed nothing more where Codex answered its resume line that it found no session and stayed up (OS sees it: %s)', async (osTells, what) => {
    const target: AgentAccount = { id: 'b', agent: 'codex', label: 'codedev', profile: 'C:\\work', autoOffer: true, order: 1, connect: true, origin: 'created', links: [] }
    const t = new FakeTerminal({ agent: 'codex', family: 'powershell', start: 'idle', exit: 'hint', relaunch: ['box'], ...(osTells ? { os: 'tells' as const } : {}) })
    const base = t.io()
    let said = false
    const writesAfter: string[] = []
    const io: SwitchIO = {
      ...base,
      write: (id, key) => {
        if (said) writesAfter.push(key)
        base.write(id, key)
        if (key === '\r' && !said && t.ran.some((line) => line.includes(' resume '))) {
          said = true
          t.out += '\r\nNo saved session found with ID 123\r\n'
        }
      },
    }
    let outcome: SwitchOutcome
    try {
      outcome = await runAccountSwitch({ terminalId: 't1', targetId: 'b', shellType: 'powershell' }, {
        io: arm(io), agent: 'codex', start: { at: t.launchedAt, commands: [t.launchLine()] }, target, newSessionId: () => 'n', record: () => {},
      })
    } finally {
      _resetSwitchLocksForTest()
    }
    expect(said).toBe(true)
    expect(writesAfter).toEqual([])
    const card = cardFor(outcome, { ...run, agent: 'codex' }, false)!
    expect(card.what).toBe(what)
    expect(card.what).not.toMatch(/typed nothing\./)
    // Its resume line was typed on codedev, which the terminal is recorded on now: that is where Codex may still be running (HOLD-C R2-1).
    expect(card.now).toBe(`Codex may still be running here, on codedev.${osTells ? ' Say it has exited only if the terminal is at its prompt.' : ''}`)
  })

  // SAFETY-R2-4: where the operating system itself still showed a program running, the card says so before it offers the
  // user's word that the agent has exited: that word is for a terminal sitting at its prompt, and typing the line into a
  // program that still holds the terminal is not what they mean.
  it('says the system still showed a program running, when it did, and leaves the way on as it was', () => {
    const seen = cardFor({ kind: 'unknown-exit', osSees: true }, run, false)!
    expect(seen.what).toBe('The operating system still shows a program running in this terminal, so Termpolis typed nothing.')
    expect(seen.now).toBe('Claude Code is as you left it, on personal. Quit Claude Code yourself, then press Try again. Say it has exited only if the terminal is at its prompt.')
    expect(seen.actions.map((a) => a.kind)).toEqual(['retry', 'exited', 'new-terminal', 'close'])
    const unconfirmed = cardFor({ kind: 'exit-unconfirmed', osSees: true }, run, false)!
    expect(unconfirmed.what).toBe('Claude Code didn\'t confirm it exited, and the operating system still shows a program running in this terminal, so Termpolis typed nothing more.')
    expect(unconfirmed.now).toBe('Claude Code may still be running here, on personal. Say it has exited only if the terminal is at its prompt.')
    expect(unconfirmed.actions.map((a) => a.kind)).toEqual(['retry', 'exited', 'new-terminal', 'close'])
    // Without the OS's word, the card is the one it always was.
    expect(cardFor({ kind: 'unknown-exit' }, run, false)!.what).toBe('Termpolis couldn\'t tell whether Claude Code is still running, so it typed nothing.')
    expect(cardFor({ kind: 'exit-unconfirmed' }, run, false)!.what).toBe('Claude Code didn\'t confirm it exited, so Termpolis typed nothing more.')
  })

  it('offers a way on for each, New terminal on the account except to a swarm worker', () => {
    expect(kinds({ kind: 'unknown-exit' })).toEqual(['retry', 'exited', 'new-terminal', 'close'])
    expect(kinds({ kind: 'exit-unconfirmed' })).toEqual(['retry', 'exited', 'new-terminal', 'close'])
    expect(kinds({ kind: 'agent-alive' })).toEqual(['retry', 'new-terminal', 'close'])
    expect(kinds({ kind: 'didnt-start', line: 'x' })).toEqual(['exited', 'new-terminal', 'close'])
    expect(kinds({ kind: 'resume-not-found' })).toEqual(['fresh', 'new-terminal', 'close'])
    expect(kinds({ kind: 'sign-in' })).toEqual(['sign-in-and-continue', 'sign-in', 'close'])
    expect(kinds({ kind: 'asks-user', what: 'q' })).toEqual(['close'])
    expect(kinds({ kind: 'no-outcome' })).toEqual(['retry', 'new-terminal', 'close'])
    expect(kinds({ kind: 'refused', why: 'x' })).toEqual(['retry', 'new-terminal', 'close'])
    expect(kinds({ kind: 'refused', why: 'x' }, true)).toEqual(['retry', 'close'])
    expect(kinds({ kind: 'unknown-exit' }, true)).toEqual(['retry', 'exited', 'close'])
    expect(cardFor({ kind: 'resume-not-found' }, run, false)?.actions[0].label).toBe('Start a new session on codedev')
    expect(cardFor({ kind: 'agent-alive' }, run, false)?.actions[1].label).toBe('New terminal on codedev')
  })

  it('gives a switch that took no outcome a way on that does not repeat it: a New terminal on the account (SWITCH-R1 N1)', () => {
    expect(kinds({ kind: 'no-outcome' })).toEqual(['retry', 'new-terminal', 'close'])
    expect(kinds({ kind: 'no-outcome' }, true)).toEqual(['retry', 'close'])
  })

  it('says a shell of another kind took the line\'s place, with nothing to type and a New terminal first (UI-R1-H)', () => {
    const card = cardFor({ kind: 'didnt-start', line: 'x', otherShell: true }, run, false)!
    expect(card.what).toBe('This terminal\'s shell is of another kind than the one Termpolis types for (one was started inside it), so the account line was not entered.')
    expect(card.now).toBe('Claude Code has exited: the terminal is at that shell\'s prompt.')
    expect(card.actions.map((a) => a.kind)).toEqual(['new-terminal', 'close'])
    // Nothing in it asks for a command typed in the terminal.
    expect(`${card.what} ${card.now}`).not.toMatch(/exit it|switch again|type /i)
    // A worker has no New terminal: it keeps Try again beside Close.
    expect(cardFor({ kind: 'didnt-start', line: 'x', otherShell: true }, run, true)!.actions.map((a) => a.kind)).toEqual(['retry', 'close'])
  })
})

describe('startSwitch', () => {
  it('runs nothing for a terminal, agent or account it doesn\'t know, or another agent\'s account', async () => {
    const { d, raw } = deps()
    await startSwitch('nope', 'acc_b', {}, d)
    await startSwitch('t1', 'gone', {}, d)
    await startSwitch('t1', 'cx', {}, d)
    useTerminalStore.setState({ terminals: [{ ...T, agentCommand: undefined }] })
    await startSwitch('t1', 'acc_b', {}, d)
    useTerminalStore.setState({ terminals: [T], accountsView: null })
    await startSwitch('t1', 'acc_b', {}, d)
    expect(raw.accounts.check).not.toHaveBeenCalled()
    expect(raw.accounts.switchAccount).not.toHaveBeenCalled()
    expect(st().switchRuns).toEqual({})
  })

  it('checks the target\'s sign-in, shows the steps as main reports them, and ends with the toast and Switch back', async () => {
    const { d, raw, off } = deps({ progress: [{ terminalId: 'other', step: 'waiting' }, { terminalId: 't1', step: 'typing' }] })
    const seen: SwitchRun[] = []
    // Each new state of the run, as the pane would draw it.
    const unsub = useTerminalStore.subscribe((s) => { if (s.switchRuns.t1 && s.switchRuns.t1 !== seen[seen.length - 1]) seen.push(s.switchRuns.t1) })
    await startSwitch('t1', 'acc_b', {}, d)
    unsub()
    expect(raw.accounts.check).toHaveBeenCalledWith('acc_b')
    expect(seen.map((r) => [r.status, r.steps.join()])).toEqual([
      ['checking', 'pending,pending,pending'],
      ['running', 'working,pending,pending'],
      // Another terminal's progress moves nothing here.
      ['running', 'done,working,pending'],
      ['done', 'done,done,done'],
    ])
    expect(raw.accounts.switchAccount).toHaveBeenCalledWith({ terminalId: 't1', targetId: 'acc_b', shellType: 'gitbash', reason: 'by hand' })
    expect(st().switchRuns.t1).toMatchObject({
      from: { id: 'acc_a', label: 'personal' }, to: { id: 'acc_b', label: 'codedev' },
      toast: { text: 'Claude Code is on codedev now. Conversation resumed.', until: 1_000 + TOAST_MS, back: 'acc_a' },
    })
    // The terminal is free again, the progress listener gone, and the accounts read anew.
    expect(st().relaunching).toEqual({})
    expect(off).toHaveBeenCalled()
    expect(raw.accounts.list).toHaveBeenCalled()
    expect(noteWorkerSwitched).not.toHaveBeenCalled()
  })

  it('drops the toast at its time, but never a switch that took its place', async () => {
    vi.useFakeTimers()
    const { d } = deps()
    await startSwitch('t1', 'acc_b', {}, d)
    expect(st().switchRuns.t1.status).toBe('done')
    await vi.advanceTimersByTimeAsync(TOAST_MS - 1)
    expect(st().switchRuns.t1.status).toBe('done')
    await vi.advanceTimersByTimeAsync(1)
    expect(st().switchRuns).toEqual({})
    // A second switch whose toast shows when the first one's time comes: it stays.
    await startSwitch('t1', 'acc_a', {}, d)
    const first = st().switchRuns.t1
    useTerminalStore.setState({ switchRuns: { t1: { ...first, toast: { ...first.toast!, until: first.toast!.until + 5 } } } })
    await vi.advanceTimersByTimeAsync(TOAST_MS)
    expect(st().switchRuns.t1).toBeDefined()
    // And none at all when it went already.
    useTerminalStore.setState({ switchRuns: {} })
    await startSwitch('t1', 'acc_b', {}, d)
    useTerminalStore.setState({ switchRuns: {} })
    await vi.advanceTimersByTimeAsync(TOAST_MS)
    expect(st().switchRuns).toEqual({})
  })

  it('runs no second switch on a terminal while one runs, and none while a model change types there', async () => {
    const { d, raw } = deps()
    useTerminalStore.setState({ switchRuns: { t1: { terminalId: 't1', agent: 'claude', from: null, to: endpoint(B), reason: 'by hand', status: 'running', steps: ['working', 'pending', 'pending'], answers: {} } } })
    await startSwitch('t1', 'acc_b', {}, d)
    expect(raw.accounts.check).not.toHaveBeenCalled()
    useTerminalStore.setState({ switchRuns: {}, relaunching: { t1: 'model' } })
    await startSwitch('t1', 'acc_b', {}, d)
    expect(raw.accounts.check).not.toHaveBeenCalled()
    expect(st().switchRuns.t1).toMatchObject({ status: 'failed', card: { what: 'A model change or another switch is already running here.', now: 'Nothing was typed.', actions: [{ kind: 'retry' }, { kind: 'close' }] } })
    expect(st().relaunching).toEqual({ t1: 'model' })
  })

  it('types nothing toward a signed-out target: its card offers the sign-in, then the switch', async () => {
    const { d, raw } = deps({ check: { ...B, lastEmail: null, identity: { email: null, signedIn: false, checkedAt: 1, source: 'auth-status' } } })
    await startSwitch('t1', 'acc_b', {}, d)
    expect(raw.accounts.switchAccount).not.toHaveBeenCalled()
    expect(st().relaunching).toEqual({})
    expect(st().switchRuns.t1).toMatchObject({ status: 'failed', card: { what: 'codedev is signed out.', now: 'Nothing was typed.', actions: [{ kind: 'sign-in-and-switch', label: 'Sign in to codedev and switch' }, { kind: 'close' }] } })
  })

  it('asks before switching to a target whose sign-in it can\'t tell', async () => {
    // Neither the agent nor the profile names one.
    useTerminalStore.setState({ accountsView: view([A, { ...B, lastEmail: null }, CX]) })
    const { d, raw } = deps({ check: { ...B, lastEmail: null } })
    await startSwitch('t1', 'acc_b', {}, d)
    expect(raw.accounts.switchAccount).not.toHaveBeenCalled()
    expect(st().switchRuns.t1.card).toEqual({
      what: 'Termpolis couldn\'t tell whether codedev is signed in: Claude Code gave no answer.', now: 'Nothing was typed.',
      actions: [{ kind: 'anyway', label: 'Switch anyway' }, { kind: 'sign-in-and-switch', label: 'Sign in to codedev and switch' }, { kind: 'close', label: 'Close' }],
    })
  })

  it('takes a sign-in it was handed without asking, and a new session when that was the answer', async () => {
    const { d, raw } = deps({ outcome: { kind: 'fresh', why: 'asked' } })
    await startSwitch('t1', 'acc_b', { known: { kind: 'signed-in', email: null }, answers: { assumeExited: true, fresh: true }, reason: 'limit' }, d)
    expect(raw.accounts.check).not.toHaveBeenCalled()
    expect(raw.accounts.switchAccount).toHaveBeenCalledWith(expect.objectContaining({ assumeExited: true, fresh: true, reason: 'limit' }))
    expect(st().switchRuns.t1).toMatchObject({ status: 'done', fresh: true, toast: { text: 'Claude Code is on codedev now, in a new session.' } })
  })

  it('leaves no Switch back for a terminal whose account it didn\'t know', async () => {
    useTerminalStore.setState({ terminals: [{ ...T, agentAccountId: undefined }] })
    const { d } = deps()
    await startSwitch('t1', 'acc_b', {}, d)
    expect(st().switchRuns.t1).toMatchObject({ from: null, toast: { back: null } })
  })

  it('queues the switch when the agent got to work meanwhile, and shows nothing on the pane', async () => {
    useTerminalStore.setState({ queuedSwitches: { t1: { targetId: 'acc_b', reason: 'old' } } })
    const { d } = deps({ outcome: { kind: 'busy' } })
    await startSwitch('t1', 'acc_b', { reason: 'by hand' }, d)
    expect(st().switchRuns).toEqual({})
    expect(st().queuedSwitches).toEqual({ t1: { targetId: 'acc_b', reason: 'by hand' } })
  })

  it('turns a failure into its card, the step at work marked failed', async () => {
    const { d } = deps({ outcome: { kind: 'agent-alive' }, progress: [{ terminalId: 't1', step: 'typing' }] })
    await startSwitch('t1', 'acc_b', {}, d)
    expect(st().switchRuns.t1).toMatchObject({ status: 'failed', steps: ['done', 'failed', 'pending'], card: { now: 'Claude Code is still running here, on personal.' } })
    expect(st().relaunching).toEqual({})
  })

  it('tells a swarm worker\'s conductor how it went, and offers a worker no new terminal', async () => {
    const W: TerminalSession = { ...T, id: 'w1', agentCommand: undefined, isSwarm: true, swarmAgent: 'claude' }
    useTerminalStore.setState({ terminals: [W] })
    const { d } = deps({ outcome: { kind: 'unknown-exit' } })
    await startSwitch('w1', 'acc_b', {}, d)
    expect(noteWorkerSwitched).toHaveBeenCalledWith('w1', { kind: 'unknown-exit' }, { live: true })
    expect(liveRestartDeps).toHaveBeenCalled()
    expect(st().switchRuns.w1.card?.actions.map((a) => a.kind)).toEqual(['retry', 'exited', 'close'])
  })
})

describe('actOnRun: a card\'s or a toast\'s buttons', () => {
  const failed = (over: Partial<SwitchRun> = {}): SwitchRun => ({
    terminalId: 't1', agent: 'claude', from: endpoint(A), to: endpoint(B), reason: 'limit', status: 'failed',
    steps: ['failed', 'pending', 'pending'], answers: {}, card: { what: 'w', now: 'n', actions: [] }, ...over,
  })
  const put = (run: SwitchRun) => useTerminalStore.setState({ switchRuns: { t1: run } })

  it('does nothing without a run', async () => {
    const { d, raw } = deps()
    await actOnRun('t1', 'retry', d)
    expect(raw.accounts.switchAccount).not.toHaveBeenCalled()
  })

  it('switches again on the user\'s word that the agent exited, signed in as already checked', async () => {
    put(failed())
    const { d, raw } = deps()
    await actOnRun('t1', 'exited', d)
    expect(raw.accounts.check).not.toHaveBeenCalled()
    expect(raw.accounts.switchAccount).toHaveBeenCalledWith(expect.objectContaining({ targetId: 'acc_b', assumeExited: true, reason: 'limit' }))
    expect(st().switchRuns.t1.status).toBe('done')
  })

  it('tries again from the start, sign-in check and all', async () => {
    put(failed())
    const { d, raw } = deps()
    await actOnRun('t1', 'retry', d)
    expect(raw.accounts.check).toHaveBeenCalledWith('acc_b')
    expect(raw.accounts.switchAccount).toHaveBeenCalledWith({ terminalId: 't1', targetId: 'acc_b', shellType: 'gitbash', reason: 'limit' })
  })

  it('starts a new session on the target, or switches anyway', async () => {
    put(failed())
    const { d, raw } = deps({ outcome: { kind: 'fresh', why: 'asked' } })
    await actOnRun('t1', 'fresh', d)
    expect(raw.accounts.switchAccount).toHaveBeenLastCalledWith(expect.objectContaining({ assumeExited: true, fresh: true }))
    put(failed())
    await actOnRun('t1', 'anyway', d)
    expect(raw.accounts.check).not.toHaveBeenCalled()
    expect(raw.accounts.switchAccount).toHaveBeenLastCalledWith({ terminalId: 't1', targetId: 'acc_b', shellType: 'gitbash', reason: 'limit' })
  })

  it('switches back to where the terminal was, from the toast', async () => {
    put(failed({ status: 'done', card: undefined, toast: { text: 't', until: 5, back: 'acc_a' } }))
    const { d, raw } = deps()
    await actOnRun('t1', 'back', d)
    expect(raw.accounts.switchAccount).toHaveBeenCalledWith(expect.objectContaining({ targetId: 'acc_a', reason: 'switch back' }))
  })

  it('has no Switch back when it didn\'t know where the terminal was', async () => {
    const run = failed({ status: 'done', card: undefined, toast: { text: 't', until: 5, back: null } })
    put(run)
    const { d, raw } = deps()
    await actOnRun('t1', 'back', d)
    expect(raw.accounts.switchAccount).not.toHaveBeenCalled()
    expect(st().switchRuns.t1).toBe(run)
    put(failed({ toast: undefined }))
    await actOnRun('t1', 'back', d)
    expect(raw.accounts.switchAccount).not.toHaveBeenCalled()
  })

  it('opens the sign-in sheet, alone or with the switch after it', async () => {
    put(failed())
    const { d, raw } = deps()
    await actOnRun('t1', 'sign-in', d)
    expect(st().switchRuns).toEqual({})
    expect(st().signInSheet).toEqual({ accountId: 'acc_b' })
    put(failed())
    await actOnRun('t1', 'sign-in-and-switch', d)
    expect(st().switchRuns).toEqual({})
    const then = st().signInSheet?.then
    expect(st().signInSheet?.accountId).toBe('acc_b')
    then!()
    await vi.waitFor(() => expect(st().switchRuns.t1?.status).toBe('done'))
    // The sheet's sign-in is the check.
    expect(raw.accounts.check).not.toHaveBeenCalled()
    expect(raw.accounts.switchAccount).toHaveBeenCalledWith(expect.objectContaining({ targetId: 'acc_b', reason: 'limit' }))
  })

  it('opens a new terminal on the target, when both are still there', async () => {
    put(failed())
    const { d, raw } = deps()
    await actOnRun('t1', 'new-terminal', d)
    expect(st().switchRuns).toEqual({})
    expect(raw.termpolis.createTerminal).toHaveBeenCalled()
    expect(st().activeTerminalId).toBe('new-1')
    put(failed({ to: { id: 'gone', label: 'gone', color: '#fff' } }))
    raw.termpolis.createTerminal.mockClear()
    await actOnRun('t1', 'new-terminal', d)
    expect(raw.termpolis.createTerminal).not.toHaveBeenCalled()
    expect(st().switchRuns).toEqual({})
  })

  it('closes', async () => {
    put(failed())
    await actOnRun('t1', 'close', deps().d)
    expect(st().switchRuns).toEqual({})
  })
})

describe('newTerminalOn (§7.4)', () => {
  it('opens the agent on the account beside the terminal, and goes there', async () => {
    const { d, raw } = deps()
    const r = await newTerminalOn(T, B, d)
    expect(r).toEqual({ ok: true, id: 'new-1' })
    expect(raw.termpolis.createTerminal).toHaveBeenCalledWith('new-1', 'gitbash', '/repo', undefined, true, expect.anything(), expect.anything())
    expect(st().terminals.map((t) => t.id)).toEqual(['t1', 'new-1'])
    expect(launchAgents).toHaveBeenCalledWith([{ id: 'new-1', agentCommand: 'claude', cwd: '/repo', shellType: 'gitbash', agentAccountId: 'acc_b' }])
    expect(st().activeTerminalId).toBe('new-1')
  })

  it('says why it couldn\'t, and stays', async () => {
    const { d, raw } = deps()
    raw.termpolis.createTerminal.mockResolvedValueOnce({ success: false, error: 'no shell' } as never)
    expect(await newTerminalOn(T, B, d)).toEqual({ ok: false, error: 'Termpolis couldn\'t open the terminal: no shell' })
    expect(st().memoryNotice).toBe('Termpolis couldn\'t open the terminal: no shell')
    expect(st().activeTerminalId).toBe('t1')
  })
})

describe('the queue: a busy agent\'s switch waits for its turn to end', () => {
  it('queues a switch', () => {
    queueSwitch('t1', 'acc_b')
    expect(st().queuedSwitches).toEqual({ t1: { targetId: 'acc_b', reason: 'by hand' } })
    queueSwitch('t1', 'acc_b', 'limit')
    expect(st().queuedSwitches.t1.reason).toBe('limit')
  })

  it('drops a switch whose terminal is gone, and keeps one whose agent is at work or can\'t be looked at', async () => {
    useTerminalStore.setState({ queuedSwitches: { gone: { targetId: 'acc_b', reason: 'r' }, t1: { targetId: 'acc_b', reason: 'r' } } })
    const { d, raw } = deps()
    raw.accounts.limitLook.mockResolvedValueOnce({ success: true, data: { live: true, status: { status: 'working' } } } as never)
    await processQueue(d)
    expect(st().queuedSwitches).toEqual({ t1: { targetId: 'acc_b', reason: 'r' } })
    raw.accounts.limitLook.mockResolvedValueOnce({ success: false, error: 'x' } as never)
    await processQueue(d)
    raw.accounts.limitLook.mockRejectedValueOnce(new Error('ipc gone'))
    await processQueue(d)
    expect(raw.accounts.switchAccount).not.toHaveBeenCalled()
    expect(st().queuedSwitches).toEqual({ t1: { targetId: 'acc_b', reason: 'r' } })
  })

  it('runs it once the agent is done, or its terminal no longer shows it live', async () => {
    useTerminalStore.setState({ queuedSwitches: { t1: { targetId: 'acc_b', reason: 'r' } } })
    const { d, raw } = deps()
    raw.accounts.limitLook.mockResolvedValueOnce({ success: true, data: { live: false, status: { status: 'working' } } } as never)
    await processQueue(d)
    expect(raw.accounts.switchAccount).toHaveBeenCalledWith(expect.objectContaining({ targetId: 'acc_b', reason: 'r' }))
    expect(st().queuedSwitches).toEqual({})
    expect(st().switchRuns.t1.status).toBe('done')
  })

  it('looks every QUEUE_POLL_MS while something waits, one look at a time, until stopped', async () => {
    vi.useFakeTimers()
    const { d, raw } = deps()
    let release!: () => void
    raw.accounts.limitLook.mockImplementation(() => new Promise((resolve) => { release = () => resolve({ success: true, data: { live: true, status: { status: 'working' } } } as never) }))
    const made = vi.fn(() => d)
    const stop = installSwitchQueue(made)
    await vi.advanceTimersByTimeAsync(QUEUE_POLL_MS)
    expect(made).not.toHaveBeenCalled()
    useTerminalStore.setState({ queuedSwitches: { t1: { targetId: 'acc_b', reason: 'r' } } })
    await vi.advanceTimersByTimeAsync(QUEUE_POLL_MS)
    expect(raw.accounts.limitLook).toHaveBeenCalledTimes(1)
    // A look still out: the next tick waits for it.
    await vi.advanceTimersByTimeAsync(QUEUE_POLL_MS)
    expect(raw.accounts.limitLook).toHaveBeenCalledTimes(1)
    release()
    await vi.advanceTimersByTimeAsync(QUEUE_POLL_MS)
    expect(raw.accounts.limitLook).toHaveBeenCalledTimes(2)
    stop()
    release()
    await vi.advanceTimersByTimeAsync(QUEUE_POLL_MS * 3)
    expect(raw.accounts.limitLook).toHaveBeenCalledTimes(2)
  })
})

describe('liveRunDeps', () => {
  it('is the preload\'s bridges, the memory setting, the clock and new ids', () => {
    const accounts = { switchAccount: vi.fn() }
    const termpolis = { createTerminal: vi.fn() }
    ;(window as unknown as { accounts: unknown }).accounts = accounts
    ;(window as unknown as { termpolis: unknown }).termpolis = termpolis
    const d = liveRunDeps()
    expect(d.accounts).toBe(accounts)
    expect(d.termpolis).toBe(termpolis)
    expect(typeof d.primerEnabled()).toBe('boolean')
    expect(Math.abs(d.now() - Date.now())).toBeLessThan(1000)
    expect(d.newId()).toMatch(/^[0-9a-f-]{36}$/)
  })
})

describe("the second confirmation (D14, R17): an account that isn't offered automatically", () => {
  const WK = row({ id: 'acc_w', label: 'work', profile: '/h/.claude-w', folder: '/h/.claude-w', isDefault: false, order: 2, autoOffer: false })
  beforeEach(() => {
    useTerminalStore.setState({ accountsView: view([A, B, WK]), terminals: [T] })
  })

  it("sends the user's yes with the switch, and never sends one the user didn't give", async () => {
    const { d, raw } = deps()
    await startSwitch('t1', 'acc_w', { confirmed: true }, d)
    expect(raw.accounts.switchAccount).toHaveBeenLastCalledWith(expect.objectContaining({ targetId: 'acc_w', confirmedCarry: true }))
    st().dropSwitchRun('t1')
    useTerminalStore.setState({ terminals: [T] })
    await startSwitch('t1', 'acc_b', {}, d)
    expect(raw.accounts.switchAccount.mock.calls[1][0]).not.toHaveProperty('confirmedCarry')
  })

  it('keeps the yes through Try again, a sign-in first, and a wait for a busy agent', async () => {
    const { d, raw } = deps({ outcome: { kind: 'no-outcome' } })
    await startSwitch('t1', 'acc_w', { confirmed: true }, d)
    expect(st().switchRuns.t1.confirmed).toBe(true)
    await actOnRun('t1', 'retry', d)
    expect(raw.accounts.switchAccount).toHaveBeenLastCalledWith(expect.objectContaining({ targetId: 'acc_w', confirmedCarry: true }))
    // A sign-in first: the sheet continuation carries the yes too.
    useTerminalStore.setState({ switchRuns: { t1: { ...st().switchRuns.t1, status: 'failed', card: { what: 'w', now: 'n', actions: [] } } } })
    await actOnRun('t1', 'sign-in-and-switch', d)
    st().signInSheet!.then!()
    await vi.waitFor(() => expect(raw.accounts.switchAccount).toHaveBeenCalledTimes(3))
    expect(raw.accounts.switchAccount).toHaveBeenLastCalledWith(expect.objectContaining({ targetId: 'acc_w', confirmedCarry: true }))
    // A busy agent: it waits in the queue with the yes, and the queue runs it with the yes.
    const busy = deps({ outcome: { kind: 'busy' } })
    st().dropSwitchRun('t1')
    await startSwitch('t1', 'acc_w', { confirmed: true }, busy.d)
    expect(st().queuedSwitches.t1).toEqual({ targetId: 'acc_w', reason: 'by hand', confirmed: true })
    const next = deps()
    next.raw.accounts.limitLook.mockResolvedValue({ success: true, data: { live: true, status: { status: 'idle' } } } as never)
    await processQueue(next.d)
    expect(next.raw.accounts.switchAccount).toHaveBeenLastCalledWith(expect.objectContaining({ targetId: 'acc_w', confirmedCarry: true }))
  })

  it('queues a switch with the yes, or without one', () => {
    queueSwitch('t1', 'acc_w', 'by hand', true)
    expect(st().queuedSwitches.t1).toEqual({ targetId: 'acc_w', reason: 'by hand', confirmed: true })
    queueSwitch('t1', 'acc_b')
    expect(st().queuedSwitches.t1).toEqual({ targetId: 'acc_b', reason: 'by hand' })
  })

  // SWARM-R3-1: the login in a profile is the account. A profile that holds the work login is work's, whatever its row is called: a toast's
  // one click must not carry its conversation back, which only the menu may ask about.
  it('offers no Switch back onto or off a profile that holds the work login, though its row is offered', async () => {
    const swappedView = view([{ ...A, email: 'a@example.test', lastEmail: 'w@example.test' }, { ...B, email: 'b@example.test' }, row({ id: 'acc_w', label: 'work', profile: '/h/.claude-w', folder: '/h/.claude-w', isDefault: false, autoOffer: false, email: 'w@example.test', lastEmail: 'a@example.test', order: 2 })])
    const { d } = deps()
    useTerminalStore.setState({ accountsView: swappedView })
    // personal (holding the work login) -> codedev
    await startSwitch('t1', 'acc_b', { confirmed: true }, d)
    expect(st().switchRuns.t1.toast?.back).toBeNull()
    st().dropSwitchRun('t1')
    // codedev -> personal (holding the work login)
    useTerminalStore.setState({ terminals: [{ ...T, agentAccountId: 'acc_b' }] })
    await startSwitch('t1', 'acc_a', { confirmed: true }, d)
    expect(st().switchRuns.t1.toast?.back).toBeNull()
  })

  it("offers Switch back only between accounts that are offered automatically", async () => {
    const { d } = deps()
    // personal -> codedev: both are, so back goes to personal.
    await startSwitch('t1', 'acc_b', {}, d)
    expect(st().switchRuns.t1.toast?.back).toBe('acc_a')
    st().dropSwitchRun('t1')
    // personal -> work: back would carry a conversation off work, which a toast cannot ask.
    useTerminalStore.setState({ terminals: [T] })
    await startSwitch('t1', 'acc_w', { confirmed: true }, d)
    expect(st().switchRuns.t1.toast?.back).toBeNull()
    st().dropSwitchRun('t1')
    // work -> personal: the same, the other way.
    useTerminalStore.setState({ terminals: [{ ...T, agentAccountId: 'acc_w' }] })
    await startSwitch('t1', 'acc_a', { confirmed: true }, d)
    expect(st().switchRuns.t1.toast?.back).toBeNull()
  })
})

describe('a switch that landed on an expired sign-in has a way on (round 1)', () => {
  const SID = '3f2a9c1e-5b7d-4e8f-a012-3456789abcde'
  const run = { agent: 'claude' as const, to: endpoint(B), from: endpoint(A) }
  const kindsOf = (o: SwitchOutcome, worker = false): string[] => cardFor(o, run, worker)!.actions.map((a) => a.kind)

  it('offers to sign in and carry on in a new terminal, naming the conversation when it is known', () => {
    const withId = cardFor({ kind: 'sign-in', sessionId: SID }, run, false)!
    expect(withId.actions.map((a) => [a.kind, a.label])).toEqual([
      ['sign-in-and-continue', 'Sign in to codedev and continue the conversation in a new terminal'],
      ['sign-in', 'Sign in to codedev'],
      ['close', 'Close'],
    ])
    const without = cardFor({ kind: 'sign-in' }, run, false)!
    expect(without.actions[0]).toEqual({ kind: 'sign-in-and-continue', label: 'Sign in to codedev and open a new terminal' })
    // A swarm worker has no pane to continue in: it signs in and the conductor reassigns.
    expect(kindsOf({ kind: 'sign-in', sessionId: SID }, true)).toEqual(['sign-in', 'close'])
  })

  it('puts the safe answer first where the card asks whether the agent exited', () => {
    expect(kindsOf({ kind: 'unknown-exit' })).toEqual(['retry', 'exited', 'new-terminal', 'close'])
    expect(kindsOf({ kind: 'exit-unconfirmed' })).toEqual(['retry', 'exited', 'new-terminal', 'close'])
    // The shell is at its prompt there, so its "Try again" is the same asserted answer and stays first.
    expect(cardFor({ kind: 'didnt-start', line: 'x' }, run, false)!.actions[0]).toEqual({ kind: 'exited', label: 'Try again' })
  })

  async function signedOutRun() {
    useTerminalStore.setState({ accountsView: view([A, B]), terminals: [{ ...T, agentCommand: 'claude --model opus --dangerously-skip-permissions' }] })
    const { d, raw } = deps({ outcome: { kind: 'sign-in', sessionId: SID } })
    await startSwitch('t1', 'acc_b', {}, d)
    return { d, raw }
  }

  it('remembers the conversation the relaunch was resuming', async () => {
    await signedOutRun()
    expect(st().switchRuns.t1).toMatchObject({ status: 'failed', resumeId: SID })
    expect(st().switchRuns.t1.card!.actions[0].kind).toBe('sign-in-and-continue')
  })

  it('signs the account in from the sheet, then continues the conversation in a new terminal on it, its flags as they were', async () => {
    const { d, raw } = await signedOutRun()
    await actOnRun('t1', 'sign-in-and-continue', d)
    expect(st().switchRuns.t1).toBeUndefined()
    expect(st().signInSheet?.accountId).toBe('acc_b')
    // The sheet's button says it opens a new terminal, not a switch (UI-R1-E).
    expect(st().signInSheet?.doneLabel).toBe('Open a new terminal on codedev')
    expect(raw.termpolis.createTerminal).not.toHaveBeenCalled()
    st().signInSheet!.then!()
    await vi.waitFor(() => expect(raw.termpolis.createTerminal).toHaveBeenCalledTimes(1))
    const command = vi.mocked(launchAgents).mock.calls[0][0][0].agentCommand
    expect(command).toBe(`claude --model opus --dangerously-skip-permissions --resume ${SID}`)
    expect(raw.termpolis.createTerminal.mock.calls[0].slice(5)).toEqual(['acc_b', 'claude'])
    expect(st().terminals.find((t) => t.agentCommand === command)).toMatchObject({ agentAccountId: 'acc_b' })
  })

  it('opens a fresh session when no conversation was named', async () => {
    useTerminalStore.setState({ accountsView: view([A, B]), terminals: [T] })
    const { d, raw } = deps({ outcome: { kind: 'sign-in' } })
    await startSwitch('t1', 'acc_b', {}, d)
    expect(st().switchRuns.t1.resumeId).toBeUndefined()
    await actOnRun('t1', 'sign-in-and-continue', d)
    st().signInSheet!.then!()
    await vi.waitFor(() => expect(raw.termpolis.createTerminal).toHaveBeenCalledTimes(1))
    expect(vi.mocked(launchAgents).mock.calls[0][0][0].agentCommand).toBe('claude')
  })

  it('does nothing once the terminal or the account is gone when the sign-in ends', async () => {
    const { d, raw } = await signedOutRun()
    await actOnRun('t1', 'sign-in-and-continue', d)
    useTerminalStore.setState({ accountsView: view([A]) })
    st().signInSheet!.then!()
    await new Promise((r) => setTimeout(r, 0))
    expect(raw.termpolis.createTerminal).not.toHaveBeenCalled()
  })
})

describe('a queued switch while a model change holds the terminal (round 1)', () => {
  beforeEach(() => {
    useTerminalStore.setState({ accountsView: view([A, B]), terminals: [T], relaunching: {}, queuedSwitches: {}, switchRuns: {} })
  })

  it('waits for the next look instead of being deleted, and nothing is typed or shown meanwhile', async () => {
    const { d, raw } = deps()
    queueSwitch('t1', 'acc_b', 'by hand', true)
    expect(st().beginRelaunch('t1', 'model')).toBe(true)
    await processQueue(d)
    expect(raw.accounts.switchAccount).not.toHaveBeenCalled()
    expect(raw.accounts.check).not.toHaveBeenCalled()
    expect(st().queuedSwitches.t1).toEqual({ targetId: 'acc_b', reason: 'by hand', confirmed: true })
    expect(st().switchRuns.t1).toBeUndefined()
    // The model change is over: the next look runs it.
    st().endRelaunch('t1')
    await processQueue(d)
    expect(raw.accounts.switchAccount).toHaveBeenCalledWith(expect.objectContaining({ targetId: 'acc_b', confirmedCarry: true }))
    expect(st().queuedSwitches).toEqual({})
  })

  it('keeps the queued switch when a start is refused because the terminal is held, and says Try again', async () => {
    const { d } = deps()
    queueSwitch('t1', 'acc_b')
    expect(st().beginRelaunch('t1', 'account')).toBe(true)
    await startSwitch('t1', 'acc_b', {}, d)
    // The refusal is the card's; the request is not lost with it.
    expect(st().queuedSwitches.t1).toEqual({ targetId: 'acc_b', reason: 'by hand' })
    expect(st().switchRuns.t1.card).toMatchObject({ what: 'A model change or another switch is already running here.', actions: [{ kind: 'retry', label: 'Try again' }, { kind: 'close' }] })
    // Try again once it is free runs the switch.
    st().endRelaunch('t1')
    const again = deps()
    await actOnRun('t1', 'retry', again.d)
    expect(again.raw.accounts.switchAccount).toHaveBeenCalledWith(expect.objectContaining({ targetId: 'acc_b' }))
  })

  it('drops the queued switch only once it really starts', async () => {
    const { d, raw } = deps()
    queueSwitch('t1', 'acc_b')
    await startSwitch('t1', 'acc_b', {}, d)
    expect(raw.accounts.switchAccount).toHaveBeenCalledTimes(1)
    expect(st().queuedSwitches).toEqual({})
  })
})

describe('offerSignInAgain: a sign-in that ran out mid-conversation (1.64.7)', () => {
  const signedInA = { ...A, identity: { email: 'a@example.test', signedIn: true, checkedAt: 1, source: 'auth-status' as const } }

  it("opens the sign-in sheet for the terminal's own account, then relaunches it there, resuming, confirmed", async () => {
    const { d, raw } = deps({ check: signedInA })
    const notify = vi.fn()
    expect(offerSignInAgain('t1', 'acc_a', { focused: () => true, notify, run: d })).toBe(true)
    expect(notify).not.toHaveBeenCalled()
    expect(st().signInSheet).toMatchObject({ accountId: 'acc_a', doneLabel: 'Continue the conversation on personal' })
    expect(raw.accounts.switchAccount).not.toHaveBeenCalled()
    st().signInSheet!.then!()
    await vi.waitFor(() => expect(raw.accounts.switchAccount).toHaveBeenCalledTimes(1))
    expect(raw.accounts.switchAccount.mock.calls[0][0]).toMatchObject({ terminalId: 't1', targetId: 'acc_a', confirmedCarry: true, reason: 'signed in again' })
    // A new terminal is not opened: the conversation goes on in this one.
    expect(raw.termpolis.createTerminal).not.toHaveBeenCalled()
  })

  it('with the window in the background, an OS notification opens the sheet when clicked', () => {
    const { d } = deps()
    const notify = vi.fn()
    expect(offerSignInAgain('t1', 'acc_a', { focused: () => false, notify, onFocus: () => {}, run: d })).toBe(true)
    expect(st().signInSheet).toBeNull()
    expect(notify).toHaveBeenCalledWith('personal needs signing in again', expect.stringContaining('Claude Code in "Claude Code" asks for a sign-in'), expect.any(Function))
    notify.mock.calls[0][2]()
    expect(st().signInSheet?.accountId).toBe('acc_a')
    // A second click, with the sheet open, opens nothing over it.
    st().openSignInSheet('acc_b')
    notify.mock.calls[0][2]()
    expect(st().signInSheet?.accountId).toBe('acc_b')
  })

  it("never for another account than the terminal's, a swarm worker, an unknown terminal or account, or over an open sheet, dialog or run", () => {
    const { d } = deps()
    const o = { focused: () => true, notify: vi.fn(), run: d }
    expect(offerSignInAgain('t1', 'acc_b', o)).toBe(false)
    expect(offerSignInAgain('nope', 'acc_a', o)).toBe(false)
    expect(offerSignInAgain('t1', 'gone', o)).toBe(false)
    useTerminalStore.setState({ terminals: [{ ...T, isSwarm: true }] })
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(false)
    useTerminalStore.setState({ terminals: [{ ...T, agentAccountId: 'cx' }] })
    expect(offerSignInAgain('t1', 'cx', o)).toBe(false)
    useTerminalStore.setState({ terminals: [T], signInSheet: { accountId: 'acc_b' } })
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(false)
    useTerminalStore.setState({ signInSheet: null, accountSwitch: { terminalId: 't1' } })
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(false)
    useTerminalStore.setState({ accountSwitch: null, switchRuns: { t1: { terminalId: 't1', status: 'running' } as SwitchRun } })
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(false)
    useTerminalStore.setState({ switchRuns: { t1: { terminalId: 't1', status: 'failed' } as SwitchRun } })
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(true)
    expect(o.notify).not.toHaveBeenCalled()
  })

  it('resumes on the sign-in just made, with no check: main refuses one for a profile a live terminal runs on', async () => {
    // The account list still says signed out: it has not caught up with the sign-in.
    const { d, raw } = deps({ check: { ...A, identity: { email: null, signedIn: false, checkedAt: 1, source: 'auth-status' } } })
    expect(offerSignInAgain('t1', 'acc_a', { focused: () => true, notify: vi.fn(), run: d })).toBe(true)
    st().signInSheet!.then!()
    await vi.waitFor(() => expect(raw.accounts.switchAccount).toHaveBeenCalledTimes(1))
    expect(raw.accounts.check).not.toHaveBeenCalled()
  })

  it('every terminal on the account that ran out goes on after the one sign-in, and none is asked to sign in twice', async () => {
    const { d, raw } = deps()
    const T2 = { ...T, id: 't2', name: 'Claude Code 2' }
    const T3 = { ...T, id: 't3', name: 'Claude Code 3' }
    useTerminalStore.setState({ terminals: [T, T2, T3] })
    const o = { focused: () => true, notify: vi.fn(), run: d }
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(true)
    // The others ask while that sheet is open: they wait on it, and are in the offer.
    const sheet = st().signInSheet
    expect(offerSignInAgain('t2', 'acc_a', o)).toBe(true)
    expect(offerSignInAgain('t2', 'acc_a', o)).toBe(true)
    expect(offerSignInAgain('t3', 'acc_a', o)).toBe(true)
    expect(st().signInSheet).toBe(sheet)
    // t3 is moved to another account before the sign-in is done: it is not carried back.
    useTerminalStore.setState({ terminals: [T, T2, { ...T3, agentAccountId: 'acc_b' }] })
    st().signInSheet!.then!()
    await vi.waitFor(() => expect(raw.accounts.switchAccount).toHaveBeenCalledTimes(2))
    expect(raw.accounts.switchAccount.mock.calls.map((c) => (c[0] as { terminalId: string }).terminalId).sort()).toEqual(['t1', 't2'])
  })

  it('in the background, two terminals that ran out get one notification, and the one sign-in carries both on (review 1)', async () => {
    const { d, raw } = deps()
    const T2 = { ...T, id: 't2', name: 'Claude Code 2' }
    useTerminalStore.setState({ terminals: [T, T2] })
    const notify = vi.fn()
    const o = { focused: () => false, notify, onFocus: () => {}, run: d }
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(true)
    expect(offerSignInAgain('t2', 'acc_a', o)).toBe(true)
    expect(notify).toHaveBeenCalledTimes(1)
    notify.mock.calls[0][2]()
    st().signInSheet!.then!()
    useTerminalStore.setState({ signInSheet: null })
    await vi.waitFor(() => expect(raw.accounts.switchAccount).toHaveBeenCalledTimes(2))
    expect(raw.accounts.switchAccount.mock.calls.map((c) => (c[0] as { terminalId: string }).terminalId).sort()).toEqual(['t1', 't2'])
    // The notification clicked again once it is all done opens no second sign-in.
    notify.mock.calls[0][2]()
    expect(st().signInSheet).toBeNull()
  })

  it('a notification left unclicked opens the sheet once the window is focused again, and only once', () => {
    const { d } = deps()
    let focus: (() => void) | undefined
    const o = { focused: () => false, notify: vi.fn(), onFocus: (fn: () => void) => { focus = fn }, run: d }
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(true)
    expect(st().signInSheet).toBeNull()
    focus!()
    expect(st().signInSheet?.accountId).toBe('acc_a')
    // The notification clicked as well: nothing opens over the sheet.
    const sheet = st().signInSheet
    o.notify.mock.calls[0][2]()
    expect(st().signInSheet).toBe(sheet)
  })

  it('by default it waits on the window\'s own focus event', () => {
    const { d } = deps()
    expect(offerSignInAgain('t1', 'acc_a', { focused: () => false, notify: vi.fn(), run: d })).toBe(true)
    window.dispatchEvent(new Event('focus'))
    expect(st().signInSheet?.accountId).toBe('acc_a')
  })

  it('a sheet cancelled is the answer for every terminal in the offer: no sheet pops back for the next one (review 2)', () => {
    const { d, raw } = deps()
    const T2 = { ...T, id: 't2', name: 'Claude Code 2' }
    useTerminalStore.setState({ terminals: [T, T2] })
    const o = { focused: () => true, notify: vi.fn(), run: d }
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(true)
    expect(offerSignInAgain('t2', 'acc_a', o)).toBe(true)
    const { cancelled } = st().signInSheet!
    st().closeSignInSheet()
    cancelled!()
    // Both answered true, so limitWatch does not ask for them again until their screens move on: no sheet follows,
    // and nothing is relaunched.
    expect(st().signInSheet).toBeNull()
    expect(raw.accounts.switchAccount).not.toHaveBeenCalled()
  })

  it('a sign-in that runs out again after the offer was answered is a new offer', () => {
    const { d } = deps()
    const o = { focused: () => true, notify: vi.fn(), run: d }
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(true)
    st().signInSheet!.cancelled!()
    st().closeSignInSheet()
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(true)
    expect(st().signInSheet?.accountId).toBe('acc_a')
  })

  it("a sheet for the account that the user opened is not the offer's: the terminal is asked about again once it closes", () => {
    const { d } = deps()
    const o = { focused: () => true, notify: vi.fn(), run: d }
    st().openSignInSheet('acc_a')
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(false)
    st().closeSignInSheet()
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(true)
    expect(st().signInSheet?.doneLabel).toBe('Continue the conversation on personal')
  })

  it('a notification clicked while another sheet is up opens nothing over it, and the sheet opens once that one is closed', async () => {
    const { d } = deps()
    const notify = vi.fn()
    let focused = false
    expect(offerSignInAgain('t1', 'acc_a', { focused: () => focused, notify, onFocus: () => {}, run: d })).toBe(true)
    // A terminal asked while another sheet is up is not offered: limitWatch asks again on its next look.
    st().openSignInSheet('acc_b')
    expect(offerSignInAgain('t1', 'acc_a', { focused: () => true, notify, onFocus: () => {}, run: d })).toBe(false)
    focused = true
    notify.mock.calls[0][2]()
    expect(st().signInSheet?.accountId).toBe('acc_b')
    st().closeSignInSheet()
    await vi.waitFor(() => expect(st().signInSheet?.accountId).toBe('acc_a'))
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('two accounts out in the background: on focus one sheet opens, and the other once it is answered, with no second click (review V1)', async () => {
    const { d, raw } = deps()
    const T2 = { ...T, id: 't2', name: 'Claude Code 2', agentAccountId: 'acc_b' }
    useTerminalStore.setState({ terminals: [T, T2] })
    let focused = false
    const focus: Array<() => void> = []
    const o = { focused: () => focused, notify: vi.fn(), onFocus: (fn: () => void) => { focus.push(fn) }, run: d }
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(true)
    expect(offerSignInAgain('t2', 'acc_b', o)).toBe(true)
    expect(o.notify).toHaveBeenCalledTimes(2)
    focused = true
    for (const fn of focus.splice(0)) fn()
    expect(st().signInSheet?.accountId).toBe('acc_a')
    // acc_a cancelled: acc_b's sheet opens by itself.
    const a = st().signInSheet!
    st().closeSignInSheet()
    a.cancelled!()
    await vi.waitFor(() => expect(st().signInSheet?.accountId).toBe('acc_b'))
    const b = st().signInSheet!
    st().closeSignInSheet()
    b.then!()
    await vi.waitFor(() => expect(raw.accounts.switchAccount).toHaveBeenCalledTimes(1))
    expect(raw.accounts.switchAccount.mock.calls[0][0]).toMatchObject({ terminalId: 't2', targetId: 'acc_b' })
  })

  it("a sheet opened over the offer's own (a swarm's offer) leaves it unanswered: it opens again once that one closes, and signing in resumes the terminal (review S-b)", async () => {
    const { d, raw } = deps()
    const o = { focused: () => true, notify: vi.fn(), run: d }
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(true)
    const swarm = vi.fn()
    st().openSignInSheet('acc_b', swarm, { doneLabel: 'Run the conductor again on work' })
    expect(st().signInSheet?.accountId).toBe('acc_b')
    // Replaced, not cancelled: the offer still stands, and a terminal asked meanwhile is not offered over the other sheet.
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(false)
    const other = st().signInSheet!
    st().closeSignInSheet()
    other.then!()
    expect(swarm).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(st().signInSheet?.accountId).toBe('acc_a'))
    const mine = st().signInSheet!
    expect(mine.doneLabel).toBe('Continue the conversation on personal')
    st().closeSignInSheet()
    mine.then!()
    await vi.waitFor(() => expect(raw.accounts.switchAccount).toHaveBeenCalledTimes(1))
    expect(raw.accounts.switchAccount.mock.calls[0][0]).toMatchObject({ terminalId: 't1', targetId: 'acc_a' })
  })

  it("a sheet for the same account opened over the offer's own is the same sign-in: one sign-in does both (review S-b2)", async () => {
    const { d, raw } = deps()
    const o = { focused: () => true, notify: vi.fn(), run: d }
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(true)
    const queued = vi.fn()
    st().openSignInSheet('acc_a', queued, { doneLabel: 'Switch Claude Code 9 to personal' })
    const sheet = st().signInSheet!
    expect(sheet.doneLabel).toBe('Switch Claude Code 9 to personal')
    // The offer goes on with it: a terminal asked meanwhile joins.
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(true)
    st().closeSignInSheet()
    sheet.then!()
    expect(queued).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(raw.accounts.switchAccount).toHaveBeenCalledTimes(1))
    await new Promise((r) => setTimeout(r, 5))
    expect(st().signInSheet).toBeNull()
  })

  it("a cancel of the same account's sheet that replaced the offer's answers both", async () => {
    const { d } = deps()
    const o = { focused: () => true, notify: vi.fn(), run: d }
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(true)
    const gone = vi.fn()
    st().openSignInSheet('acc_a', undefined, { cancelled: gone })
    const sheet = st().signInSheet!
    st().closeSignInSheet()
    sheet.cancelled!()
    expect(gone).toHaveBeenCalledTimes(1)
    await new Promise((r) => setTimeout(r, 5))
    expect(st().signInSheet).toBeNull()
    // Answered: the next look offers afresh.
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(true)
    // A plain sheet opened over that one has nothing to hand back to; a cancel with nothing of its own is fine too.
    st().openSignInSheet('acc_a')
    const plain = st().signInSheet!
    st().closeSignInSheet()
    plain.cancelled!()
  })

  it('a replaced sheet whose offer was answered meanwhile does nothing', async () => {
    const { d } = deps()
    expect(offerSignInAgain('t1', 'acc_a', { focused: () => true, notify: vi.fn(), run: d })).toBe(true)
    const mine = st().signInSheet!
    mine.cancelled!()
    st().openSignInSheet('acc_b')
    st().closeSignInSheet()
    await new Promise((r) => setTimeout(r, 5))
    expect(st().signInSheet).toBeNull()
  })

  it('an offer that gave way waits for the window when the way clears in the background, and a done offer stops waiting', async () => {
    const { d } = deps()
    let focused = true
    const later: Array<() => void> = []
    const o = { focused: () => focused, notify: vi.fn(), onFocus: (fn: () => void) => { later.push(fn) }, run: d }
    useTerminalStore.setState({ accountSwitch: { terminalId: 't9' } as never })
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(false)
    useTerminalStore.setState({ accountSwitch: null })
    // Offered with the chooser shut, then the limit chooser opens over it before the click.
    focused = false
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(true)
    useTerminalStore.setState({ accountSwitch: { terminalId: 't9' } as never })
    o.notify.mock.calls[0][2]()
    expect(st().signInSheet).toBeNull()
    useTerminalStore.setState({ accountSwitch: null })
    await vi.waitFor(() => expect(later.length).toBe(2))
    expect(st().signInSheet).toBeNull()
    focused = true
    later[1]()
    expect(st().signInSheet?.accountId).toBe('acc_a')
    // Its own sheet answered while a wait for it was pending: nothing more opens.
    o.notify.mock.calls[0][2]()
    const sheet = st().signInSheet!
    st().closeSignInSheet()
    sheet.cancelled!()
    await new Promise((r) => setTimeout(r, 5))
    expect(st().signInSheet).toBeNull()
  })

  it('a notification clicked after the terminal moved to another account opens nothing', () => {
    const { d, raw } = deps()
    const notify = vi.fn()
    const o = { focused: () => false, notify, onFocus: () => {}, run: d }
    expect(offerSignInAgain('t1', 'acc_a', o)).toBe(true)
    // Nor over a switch dialog opened since.
    useTerminalStore.setState({ accountSwitch: { terminalId: 't1' } as never })
    notify.mock.calls[0][2]()
    expect(st().signInSheet).toBeNull()
    useTerminalStore.setState({ accountSwitch: null, terminals: [{ ...T, agentAccountId: 'acc_b' }] })
    notify.mock.calls[0][2]()
    expect(st().signInSheet).toBeNull()
    // The offer is dropped with it: the terminal back on the account and the old notification clicked opens nothing.
    useTerminalStore.setState({ terminals: [T] })
    notify.mock.calls[0][2]()
    expect(st().signInSheet).toBeNull()
    expect(raw.accounts.switchAccount).not.toHaveBeenCalled()
  })

  it('a terminal moved off the account while its sheet was open is not carried back when it is done', async () => {
    const { d, raw } = deps()
    expect(offerSignInAgain('t1', 'acc_a', { focused: () => true, notify: vi.fn(), run: d })).toBe(true)
    useTerminalStore.setState({ terminals: [{ ...T, agentAccountId: 'acc_b' }] })
    st().signInSheet!.then!()
    await Promise.resolve()
    expect(raw.accounts.switchAccount).not.toHaveBeenCalled()
  })

  it("with no deps for the run given, the sheet's continue uses the live ones", () => {
    const { raw } = deps()
    ;(window as unknown as { accounts: unknown }).accounts = raw.accounts
    expect(offerSignInAgain('t1', 'acc_a', { focused: () => true, notify: vi.fn() })).toBe(true)
    expect(() => st().signInSheet!.then!()).not.toThrow()
  })
})
