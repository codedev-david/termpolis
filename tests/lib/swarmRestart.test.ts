// The swarm restart offer (src/renderer/src/lib/swarmRestart.ts, §9 with R4, R7, R16): which
// accounts a worker that ran out of usage can be restarted on, what the conductor is told at each
// step and in which words, the clock that reassigns an unanswered offer, and the restart itself,
// through the switch main runs (accounts:switch), faked here at the bridge. The store is the app's
// own.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  LOCK_RECHECK_MS, RESTART_WAIT_MS, _resetSwarmRestartForTest, clearSwarmRestarts, closedBeforeMessage, declineRestart, failureText, freshMessage, installSwarmRestart,
  noteConductorClosed, noteWorkerSwitched, offerConductorRun, offerRestart, offerTitle, offeredMessage, pruneSwarmRestarts, restartOn, restartTargets, restartedMessage,
  signInTargets, signInThenRestart, withdrawFromOffer, withdrawnMessage, workerBlocker,
} from '../../src/renderer/src/lib/swarmRestart'
import type { RestartDeps, SwarmRestartGroup } from '../../src/renderer/src/lib/swarmRestart'
import { _resetLimitWatchForTest, noteSwarmStop } from '../../src/renderer/src/lib/limitWatch'
import { _resetStopReportsForTest, carryWorkerStop, isStopCarried, noteWorkerStatus, setSwarmWorkingAgain } from '../../src/renderer/src/lib/swarmStopReports'
import { useTerminalStore } from '../../src/renderer/src/store/terminalStore'
import type { AccountRowView, AccountsView } from '../../src/shared/agentAccounts'
import type { SwitchOutcome, SwitchRequest } from '../../src/shared/accountSwitch'
import type { AgentAccount } from '../../src/shared/agentAccounts'
import type { TerminalSession } from '../../src/renderer/src/types'
import { _resetSwitchLocksForTest, runAccountSwitch } from '../../src/main/accountSwitch'
import type { SwitchIO } from '../../src/main/accountSwitch'
import { FakeTerminal, arm } from '../electron/_switchTerminal'

const NOW = Date.UTC(2026, 9, 23, 12, 0, 0)
const LIMIT = { status: 'blocked' as const, summary: 'usage limit reached (resets 3pm)' }
const WORDS = "You've hit your session limit · resets 3pm"

function row(over: Partial<AccountRowView>): AccountRowView {
  return {
    id: 'acc_m', agent: 'claude', label: 'personal', profile: null, folder: '/h/.claude', isDefault: true, autoOffer: true, order: 0,
    connect: true, origin: 'adopted', folderExists: true, shares: [], lastEmail: 'a@example.test',
    connection: { server: true, hook: true, allow: true }, bypassReady: true, terminals: 0, recopyAvailable: false, ...over,
  }
}
const MAIN = row({})
const CODEDEV = row({ id: 'acc_c', label: 'codedev', profile: '/h/.claude-codedev', isDefault: false, order: 1, lastEmail: 'c@example.test' })
const WORK = row({ id: 'acc_w', label: 'work', profile: '/h/.claude-work', isDefault: false, order: 2, autoOffer: false, lastEmail: 'w@example.test' })
const view = (accounts: AccountRowView[], over: Partial<AccountsView> = {}): AccountsView => ({
  accounts, preferred: {}, chooser: true, hidden: {}, integrationConnected: true, importAvailable: false, drift: [],
  advice: { stopFailureHooks: [], authOverrides: [] }, home: '/h', ...over,
})

function worker(id: string, over: Partial<TerminalSession> = {}): TerminalSession {
  return {
    id, name: `Claude (${id})`, color: '', shellType: 'powershell', cwd: '/repo', fontSize: 13, theme: 'dark', fontFamily: 'mono',
    isSwarm: true, hidden: true, swarmAgent: 'claude', agentAccountId: 'acc_m', ...over,
  }
}
const W1 = { terminalId: 'w1', agentName: 'Claude', role: 'Build UI' }
const W2 = { terminalId: 'w2', agentName: 'Claude', role: 'Tests' }

let deps: RestartDeps
let outcomes: SwitchOutcome[]
let tasks: Array<{ id: string; title?: string; assignedTo: string; status: string }>

function makeDeps(over: Partial<RestartDeps> = {}): RestartDeps {
  return {
    store: useTerminalStore.getState,
    swarm: {
      getTasks: vi.fn(async () => ({ success: true, data: tasks as never })),
      sendMessage: vi.fn(async () => ({ success: true }) as never),
    },
    accounts: {
      switchAccount: vi.fn(async () => ({ success: true as const, data: outcomes.shift() ?? { kind: 'switched' as const, resumed: true } })),
      check: vi.fn(async (id: string) => ({ success: true as const, data: { ...MAIN, id, identity: { email: `${id}@example.test`, signedIn: true, checkedAt: NOW, source: 'auth-status' as const } } })),
      noteLimit: vi.fn(async () => ({ success: true as const, data: undefined })),
      clearLimit: vi.fn(async () => ({ success: true as const, data: undefined })),
      // Main's own view: the renderer's copy as it stands, unless a test says main knows more.
      list: vi.fn(async () => ({ success: true as const, data: useTerminalStore.getState().accountsView as AccountsView })),
      limitLook: vi.fn(async () => ({ success: true as const, data: { turned: false } as never })),
    },
    termpolis: { claudeTrustWorkspace: vi.fn(async () => ({ success: true })) as never, memoryPrepareCodexContext: vi.fn(async () => ({ success: true, data: null })) as never },
    primerEnabled: () => false,
    now: () => NOW,
    newId: () => `g${useTerminalStore.getState().swarmRestarts.length + 1}`,
    focused: () => true,
    notify: vi.fn(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    ...over,
  }
}

const messages = (): string[] => (deps.swarm.sendMessage as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[3] as string)
const groups = (): SwarmRestartGroup[] => useTerminalStore.getState().swarmRestarts
/** v1.54.0's report of a worker's limit, word for word, with its task when one is assigned to it. */
const reassignOf = (w: typeof W1, task?: { id: string; title: string }): string =>
  `${w.agentName} (${w.role}, terminal ${w.terminalId}) is blocked: ${LIMIT.summary}.${task ? ` Its task is "${task.title}" (taskId ${task.id}).` : ''} ` +
  'Check its screen with read_output first: if the limit is there, close its terminal, then give its task to another installed agent.'
const TASK1 = { id: 'task-1', title: 'Build it' }

beforeEach(() => {
  vi.useFakeTimers()
  _resetSwarmRestartForTest()
  _resetLimitWatchForTest()
  _resetStopReportsForTest()
  outcomes = []
  tasks = []
  ;(window as any).swarmAPI = { getTasks: vi.fn(async () => ({ success: true, data: tasks })), sendMessage: vi.fn(async () => ({ success: true })) }
  useTerminalStore.setState({ terminals: [worker('w1'), worker('w2')], accountsView: view([MAIN, CODEDEV, WORK]), accountsByHand: {}, relaunching: {}, swarmRestarts: [] })
  deps = makeDeps()
  // The reports go to the bus the store's swarm loop uses: the same one.
  ;(window as any).swarmAPI = deps.swarm
})

afterEach(() => {
  vi.useRealTimers()
  useTerminalStore.setState({ terminals: [], accountsView: null, accountsByHand: {}, relaunching: {}, swarmRestarts: [] })
  delete (window as any).swarmAPI
})

describe('workerBlocker: who can take a swarm worker over (rule 8, R16)', () => {
  it('needs the account connected, its profile holding Termpolis\'s server, with Agent Integration on', () => {
    const v = view([])
    expect(workerBlocker(MAIN, v)).toBeNull()
    expect(workerBlocker(CODEDEV, v)).toBeNull()
    expect(workerBlocker(MAIN, view([], { integrationConnected: false }))).toBe('not-connected')
    expect(workerBlocker({ ...CODEDEV, connect: false }, v)).toBe('not-connected')
    expect(workerBlocker({ ...CODEDEV, connection: null }, v)).toBe('not-connected')
    expect(workerBlocker({ ...CODEDEV, connection: { server: false, hook: true, allow: true } }, v)).toBe('not-connected')
    // The default profile is connected through Agent Integration itself.
    expect(workerBlocker({ ...MAIN, connect: false }, v)).toBeNull()
  })

  it('needs Claude Code to skip its bypass-permissions warning there; Codex has none', () => {
    expect(workerBlocker({ ...CODEDEV, bypassReady: false }, view([]))).toBe('bypass')
    expect(workerBlocker({ ...CODEDEV, agent: 'codex', bypassReady: false }, view([]))).toBeNull()
  })
})

describe('signInTargets: the accounts a worker could be restarted on once signed in (UI addendum 2.3)', () => {
  const session = { scope: 'account' as const, window: 'session' as const }
  const limited = { accountId: 'acc_m', email: 'a@example.test' }
  const out = { acc_c: { kind: 'signed-out' as const } }

  it('names the accounts the sign-in check found signed out, and no signed-in one', () => {
    expect(signInTargets(view([MAIN, CODEDEV, WORK]), 'claude', limited, NOW, out, session).map((t) => t.row.id)).toEqual(['acc_c'])
    expect(signInTargets(view([MAIN, CODEDEV, WORK]), 'claude', limited, NOW, { acc_c: { kind: 'signed-in', email: 'c@example.test' } }, session)).toEqual([])
    expect(signInTargets(view([MAIN, CODEDEV, WORK]), 'claude', limited, NOW, {}, session)).toEqual([])
  })

  it('leaves out one a worker could not run on once signed in: not connected, no bypass ready, or the work account', () => {
    expect(signInTargets(view([MAIN, { ...CODEDEV, connect: false }]), 'claude', limited, NOW, out, session)).toEqual([])
    expect(signInTargets(view([MAIN, { ...CODEDEV, bypassReady: false }]), 'claude', limited, NOW, out, session)).toEqual([])
    expect(signInTargets(view([MAIN, { ...WORK, id: 'acc_c' }]), 'claude', limited, NOW, out, session)).toEqual([])
  })

  it('leaves out one that is out of usage on the very model the worker hit', () => {
    const modelOut = { ...CODEDEV, limit: { seenAt: NOW - 1000, resetsAt: NOW + 3_600_000, text: "You've hit your Opus limit", scope: 'model' as const, model: 'Opus' } }
    const onOpus = { scope: 'model' as const, window: 'weekly' as const, model: 'Opus' }
    expect(signInTargets(view([MAIN, modelOut]), 'claude', limited, NOW, out, onOpus)).toEqual([])
    expect(signInTargets(view([MAIN, modelOut]), 'claude', limited, NOW, out, session).map((t) => t.row.id)).toEqual(['acc_c'])
  })
})

describe('restartTargets', () => {
  const session = { scope: 'account' as const, window: 'session' as const }

  it('offers the chooser\'s ways out that can take a worker over, never the work account (D14)', () => {
    const t = restartTargets(view([MAIN, CODEDEV, WORK]), 'claude', { accountId: 'acc_m', email: 'a@example.test' }, NOW, {}, session)
    expect(t.map((x) => x.row.id)).toEqual(['acc_c'])
    const blocked = restartTargets(view([MAIN, { ...CODEDEV, bypassReady: false }]), 'claude', { accountId: 'acc_m', email: 'a@example.test' }, NOW, {}, session)
    expect(blocked).toEqual([])
    const signedOut = restartTargets(view([MAIN, CODEDEV]), 'claude', { accountId: 'acc_m', email: 'a@example.test' }, NOW, { acc_c: { kind: 'signed-out' } }, session)
    expect(signedOut).toEqual([])
    // R23: the same sign-in is no way out.
    const same = restartTargets(view([MAIN, { ...CODEDEV, lastEmail: 'a@example.test' }]), 'claude', { accountId: 'acc_m', email: 'a@example.test' }, NOW, {}, session)
    expect(same).toEqual([])
  })

  it('skips an account out of usage on the very model the worker ran out on (R15), not on another', () => {
    const opus = { scope: 'model' as const, window: 'weekly' as const, model: 'Opus' }
    const limit = (text: string) => ({ seenAt: NOW, resetsAt: NOW + 3_600_000, text, scope: 'model' as const })
    const on = (text: string) => restartTargets(view([MAIN, { ...CODEDEV, limit: limit(text) }]), 'claude', { accountId: 'acc_m', email: 'a@example.test' }, NOW, {}, opus)
    expect(on("You've hit your Opus limit")).toEqual([])
    expect(on("You've hit your Sonnet limit").map((x) => x.row.id)).toEqual(['acc_c'])
    expect(restartTargets(view([MAIN, { ...CODEDEV, limit: limit("You've hit your Opus limit") }]), 'claude', { accountId: 'acc_m', email: 'a@example.test' }, NOW, {}, session).map((x) => x.row.id)).toEqual(['acc_c'])
  })
})

describe('what the conductor is told (§9, R16)', () => {
  it('says each step in the design\'s words', () => {
    expect(offeredMessage(W1, LIMIT.summary)).toBe(
      'Claude (Build UI, terminal w1) is blocked: usage limit reached (resets 3pm). Termpolis is offering to restart it on another Claude account, ' +
        'where it keeps its conversation and its task. Don\'t close it or give its task to another agent yet: system will post again.',
    )
    expect(restartedMessage(W1)).toBe(
      'Claude (Build UI, terminal w1) was restarted on another account and resumed its conversation. It is waiting at its prompt: ' +
        'send it \'Continue your task.\' with submit=true (STEP 5).',
    )
    expect(freshMessage(W1)).toBe(
      'Claude (Build UI, terminal w1) restarted on another account without its conversation. Send it its task again with submit=true and the same taskId (STEP 5).',
    )
  })

  it('titles an offer for one worker or several', () => {
    const v = view([MAIN])
    expect(offerTitle({ accountId: 'acc_m', workers: [{ ...W1, summary: '' }] }, v)).toBe('Claude (Build UI), a swarm worker, ran out of usage on personal.')
    expect(offerTitle({ accountId: 'acc_m', workers: [{ ...W1, summary: '' }, { ...W2, summary: '' }] }, v)).toBe("2 of the swarm's workers ran out of usage on personal.")
    expect(offerTitle({ accountId: 'acc_gone', workers: [{ ...W1, summary: '' }, { ...W2, summary: '' }] }, null)).toBe("2 of the swarm's workers ran out of usage.")
  })
})

describe('offerRestart: when it takes a worker\'s limit over', () => {
  it('offers the restart, tells the conductor to wait, and records the limit with the sign-in it hit (R23)', async () => {
    tasks = [{ id: 'task-1', assignedTo: 'w1', status: 'in_progress' }, { id: 'task-0', assignedTo: 'w1', status: 'completed' }]
    expect(await offerRestart(W1, LIMIT, () => WORDS, deps)).toBe(true)
    expect(groups()).toEqual([{
      id: 'g1', agent: 'claude', accountId: 'acc_m', words: WORDS, resetsAt: expect.any(Number),
      workers: [{ ...W1, summary: LIMIT.summary, taskId: 'task-1' }], targets: ['acc_c'], phase: { kind: 'offered' },
    }])
    expect(messages()).toEqual([offeredMessage(W1, LIMIT.summary)])
    expect(deps.accounts.noteLimit).toHaveBeenCalledWith('acc_m', { text: WORDS, resetsAt: groups()[0].resetsAt, scope: 'account', window: 'session', email: 'a@example.test' })
    // Asked once whether codedev is signed in now: no other account is a way out to ask about.
    expect(deps.accounts.check).toHaveBeenCalledTimes(1)
    expect(deps.accounts.check).toHaveBeenCalledWith('acc_c')
    expect(deps.notify).not.toHaveBeenCalled()
  })

  it('reuses a sign-in answer under a minute old, says the detector\'s summary when it has no words, and notifies an unfocused window', async () => {
    useTerminalStore.setState({ accountsView: view([MAIN, { ...CODEDEV, identity: { email: 'c@example.test', signedIn: true, checkedAt: NOW - 1000, source: 'auth-status' } }]) })
    deps = makeDeps({ focused: () => false })
    ;(window as any).swarmAPI = deps.swarm
    expect(await offerRestart(W1, LIMIT, undefined, deps)).toBe(true)
    expect(deps.accounts.check).not.toHaveBeenCalled()
    expect(groups()[0].words).toBe(LIMIT.summary)
    expect(deps.notify).toHaveBeenCalledWith('Claude Code ran out of usage in the swarm', 'Claude (Build UI), a swarm worker, ran out of usage on personal.', expect.any(Function))
    ;(deps.notify as ReturnType<typeof vi.fn>).mock.calls[0][2]()
  })

  it.each([
    ['no accounts view', { accountsView: null }],
    ['a worker the store has no terminal for', { terminals: [] }],
    ['the conductor\'s terminal', { terminals: [worker('w1', { isConductor: true })] }],
    ['a worker whose agent main never recorded', { terminals: [worker('w1', { swarmAgent: undefined })] }],
    ['an Antigravity CLI worker: its one sign-in is every agy terminal\'s', { terminals: [worker('w1', { swarmAgent: 'agy' })] }],
    ['a worker on no account Termpolis knows', { terminals: [worker('w1', { agentAccountId: undefined })] }],
    ['a worker whose account a line typed there changed', { accountsByHand: { w1: true as const } }],
    ['a worker on an account no longer registered', { terminals: [worker('w1', { agentAccountId: 'acc_gone' })] }],
    ['a worker on another agent\'s account', { terminals: [worker('w1', { swarmAgent: 'codex' })] }],
  ])('leaves %s to v1.54.0\'s report', async (_name, state) => {
    useTerminalStore.setState(state as never)
    expect(await offerRestart(W1, LIMIT, () => WORDS, deps)).toBe(false)
    expect(groups()).toEqual([])
    expect(messages()).toEqual([])
  })

  it('leaves it to v1.54.0\'s report when no other account is a way out, before asking anything (D13)', async () => {
    useTerminalStore.setState({ accountsView: view([MAIN, WORK]) })
    expect(await offerRestart(W1, LIMIT, () => WORDS, deps)).toBe(false)
    expect(deps.accounts.check).not.toHaveBeenCalled()
    // The limit is the account's all the same.
    expect(deps.accounts.noteLimit).toHaveBeenCalledTimes(1)
    expect(messages()).toEqual([])
  })

  // D13: with no second account to restart on NOW, the conductor hears v1.54.0's message at the stop and nothing else. An
  // account that is signed out can't take a worker over before a sign-in, so offering it would tell the conductor to
  // wait (and hold it five minutes) for a restart that cannot happen (SWARM-R2 F1). Its sign-in stays on the
  // worker's chip menu and in Settings.
  it('is no offer when the only other account is signed out, and survives a record that fails', async () => {
    deps = makeDeps()
    ;(deps.accounts.check as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { ...CODEDEV, identity: { email: null, signedIn: false, checkedAt: NOW, source: 'auth-status' } } })
    ;(deps.accounts.noteLimit as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('registry locked'))
    expect(await offerRestart(W1, LIMIT, () => WORDS, deps)).toBe(false)
    expect(groups()).toEqual([])
    expect(messages()).toEqual([])
    // Nothing waits: no clock, so five minutes later nobody has been told to wait or to reassign.
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS * 2)
    expect(messages()).toEqual([])
    expect(useTerminalStore.getState().signInSheet).toBeNull()
  })

  it('leaves it to the report when the only account signed out could not take the worker over once signed in', async () => {
    deps = makeDeps()
    useTerminalStore.setState({ accountsView: view([MAIN, { ...CODEDEV, connect: false }, WORK]) })
    ;(deps.accounts.check as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { ...CODEDEV, identity: { email: null, signedIn: false, checkedAt: NOW, source: 'auth-status' } } })
    expect(await offerRestart(W1, LIMIT, () => WORDS, deps)).toBe(false)
    expect(groups()).toEqual([])
  })

  it('puts a second worker that runs out on the same account into the offer open for it', async () => {
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    tasks = [{ id: 'task-2', assignedTo: 'w2', status: 'pending' }]
    expect(await offerRestart(W2, LIMIT, () => WORDS, deps)).toBe(true)
    expect(groups()).toHaveLength(1)
    expect(groups()[0].workers.map((w) => [w.terminalId, w.taskId])).toEqual([['w1', undefined], ['w2', 'task-2']])
    expect(messages()).toEqual([offeredMessage(W1, LIMIT.summary), offeredMessage(W2, LIMIT.summary)])
    // The same worker again: nothing more.
    expect(await offerRestart(W2, LIMIT, () => WORDS, deps)).toBe(true)
    expect(messages()).toHaveLength(2)
  })

  it('makes one offer of two workers that run out on the same account at the same moment', async () => {
    const [a, b] = await Promise.all([offerRestart(W1, LIMIT, () => WORDS, deps), offerRestart(W2, LIMIT, () => WORDS, deps)])
    expect([a, b]).toEqual([true, true])
    expect(groups()).toHaveLength(1)
    expect(groups()[0].workers.map((w) => w.terminalId).sort()).toEqual(['w1', 'w2'])
  })

  it('keeps a worker with no task it can name: the bus\'s task list failing names none', async () => {
    ;(deps.swarm.getTasks as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('bus down'))
    expect(await offerRestart(W1, LIMIT, () => WORDS, deps)).toBe(true)
    expect(groups()[0].workers[0].taskId).toBeUndefined()
  })

  it('opens a new offer for a stop on an account whose offer is already being answered', async () => {
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    useTerminalStore.getState().putSwarmRestart({ ...groups()[0], phase: { kind: 'restarting', targetId: 'acc_c' } })
    expect(await offerRestart(W2, LIMIT, () => WORDS, deps)).toBe(true)
    expect(groups().map((g) => g.workers.map((w) => w.terminalId))).toEqual([['w1'], ['w2']])
  })

  it('leaves a worker to the report when the offer it was joining went while its task was looked up', async () => {
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    ;(deps.swarm.getTasks as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      useTerminalStore.setState({ swarmRestarts: [] })
      return { success: true, data: [] }
    })
    expect(await offerRestart(W2, LIMIT, () => WORDS, deps)).toBe(false)
    expect(groups()).toEqual([])
  })

  it('records a limit with no reset time, and no sign-in for a profile that names none', async () => {
    useTerminalStore.setState({ accountsView: view([{ ...MAIN, lastEmail: null }, CODEDEV]) })
    expect(await offerRestart(W1, { status: 'blocked', summary: 'usage limit reached' }, () => WORDS, deps)).toBe(true)
    expect(deps.accounts.noteLimit).toHaveBeenCalledWith('acc_m', { text: WORDS, resetsAt: null, scope: 'account', window: 'session' })
    expect(groups()[0].resetsAt).toBeNull()
  })

  it('survives a message that can\'t be posted', async () => {
    ;(deps.swarm.sendMessage as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('bus down'))
    expect(await offerRestart(W1, LIMIT, () => WORDS, deps)).toBe(true)
  })
})

describe('the clock (R16)', () => {
  it('reassigns a worker nobody answered for in five minutes, as v1.54.0 does, and takes it off the offer', async () => {
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await offerRestart(W2, LIMIT, () => WORDS, deps)
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS - 1)
    expect(messages()).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(messages()[2]).toBe(reassignOf(W1))
    expect(messages()[3]).toBe(reassignOf(W2))
    expect(groups()).toEqual([])
  })

  it('keeps the rest of the offer for a worker that joined later', async () => {
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await vi.advanceTimersByTimeAsync(60_000)
    await offerRestart(W2, LIMIT, () => WORDS, deps)
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS - 60_000)
    expect(messages()).toEqual([offeredMessage(W1, LIMIT.summary), offeredMessage(W2, LIMIT.summary), reassignOf(W1)])
    expect(groups()[0].workers.map((w) => w.terminalId)).toEqual(['w2'])
  })

  it('never tells the conductor to reassign while a relaunch holds the worker: it looks again', async () => {
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    useTerminalStore.setState({ relaunching: { w1: 'account' } })
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS + LOCK_RECHECK_MS * 3)
    expect(messages()).toHaveLength(1)
    useTerminalStore.setState({ relaunching: {} })
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS)
    expect(messages()[1]).toBe(reassignOf(W1))
  })

  it("stops the moment the user acts, and an unanswered question runs a clock of its own", async () => {
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    useTerminalStore.setState({ accountsView: view([{ ...MAIN, autoOffer: false }, CODEDEV]) })
    // The first click counts, though the restart then asks once more (R17).
    await restartOn('g1', 'acc_c', deps)
    expect(groups()[0].phase.kind).toBe('confirm')
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS - 1000)
    expect(messages()).toHaveLength(1)
    // An unanswered question ends like an unanswered offer: the conductor is told as v1.54.0 told it.
    await vi.advanceTimersByTimeAsync(2000)
    expect(messages()[1]).toBe(reassignOf(W1))
    expect(groups()).toEqual([])
  })

  // SWARM-R3-1: the login in a profile is the account, not the folder's nominal row (accounts.sh calls the folders interchangeable login
  // slots, and on 2026-11-02 the default profile held the work login while the registry called it personal). Every swarm worker runs in the
  // default profile, so a worker that ran out there ran out on WORK, and restarting it elsewhere carries a work conversation to another account.
  describe('a profile that holds the work login (SWARM-R3-1)', () => {
    const swapped = (): AccountsView => view([
      { ...MAIN, email: 'a@example.test', lastEmail: 'w@example.test' },
      { ...CODEDEV, email: 'c@example.test', lastEmail: 'c@example.test' },
      { ...WORK, email: 'w@example.test', lastEmail: 'a@example.test' },
    ])

    it('asks the second question before a worker whose profile holds it is moved, and moves nothing until the user says yes', async () => {
      await offerRestart(W1, LIMIT, () => WORDS, deps)
      useTerminalStore.setState({ accountsView: swapped() })
      await restartOn('g1', 'acc_c', deps)
      expect(groups()[0].phase).toMatchObject({ kind: 'confirm', targetId: 'acc_c' })
      expect((groups()[0].phase as { question: string }).question).toBe('personal is signed in as work, which isn\'t offered automatically. Carry this worker\'s conversation to codedev?')
      expect(deps.accounts.switchAccount).not.toHaveBeenCalled()
      await restartOn('g1', 'acc_c', deps, true)
      expect(deps.accounts.switchAccount).toHaveBeenCalledTimes(1)
      expect(deps.accounts.switchAccount).toHaveBeenCalledWith(expect.objectContaining({ targetId: 'acc_c', confirmedCarry: true }))
    })

    it('says "these workers\' conversations" for several, and runs the question\'s clock, as for any other unanswered question', async () => {
      await offerRestart(W1, LIMIT, () => WORDS, deps)
      await offerRestart(W2, LIMIT, () => WORDS, deps)
      useTerminalStore.setState({ accountsView: swapped() })
      await restartOn('g1', 'acc_c', deps)
      expect((groups()[0].phase as { question: string }).question).toContain('Carry these workers\' conversations to codedev?')
      await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS + 1000)
      expect(groups()).toEqual([])
    })

    it('asks nothing of the layout the registry was imported with: the same worker moves at once', async () => {
      await offerRestart(W1, LIMIT, () => WORDS, deps)
      useTerminalStore.setState({ accountsView: view([{ ...MAIN, email: 'a@example.test', lastEmail: 'a@example.test' }, { ...CODEDEV, email: 'c@example.test' }, { ...WORK, email: 'w@example.test', lastEmail: 'w@example.test' }]) })
      await restartOn('g1', 'acc_c', deps)
      expect(deps.accounts.switchAccount).toHaveBeenCalledTimes(1)
      expect(deps.accounts.switchAccount).toHaveBeenCalledWith(expect.not.objectContaining({ confirmedCarry: true }))
    })

    it('offers no restart onto the profile that holds the work login to a worker that ran out elsewhere', async () => {
      // A codedev worker ran out: the default profile holds the work login, so it is no way out (and its own check says so).
      useTerminalStore.setState({ accountsView: swapped(), terminals: [worker('w1', { agentAccountId: 'acc_c' }), worker('w2')] })
      const asked = (id: string) => ({ success: true as const, data: { ...MAIN, id, identity: { email: id === 'acc_m' ? 'w@example.test' : 'c@example.test', signedIn: true, checkedAt: NOW, source: 'auth-status' as const } } })
      ;(deps.accounts as unknown as { check: unknown }).check = vi.fn(async (id: string) => asked(id))
      const offered = await offerRestart(W1, LIMIT, () => WORDS, deps)
      expect(offered).toBe(false)
      expect(groups()).toEqual([])
    })
  })

  it("lets a question that is answered in time go on without the clock", async () => {
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    useTerminalStore.setState({ accountsView: view([{ ...MAIN, autoOffer: false }, CODEDEV]) })
    await restartOn('g1', 'acc_c', deps)
    await restartOn('g1', 'acc_c', deps, true)
    expect(deps.accounts.switchAccount).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS * 2)
    expect(messages().filter((m) => m === reassignOf(W1))).toHaveLength(0)
  })

  it('lets go of each worker\'s timer at the user\'s first click, and when it declines', async () => {
    const clearTimer = vi.fn((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>))
    deps = makeDeps({ clearTimer })
    ;(window as any).swarmAPI = deps.swarm
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await offerRestart(W2, LIMIT, () => WORDS, deps)
    await restartOn('g1', 'acc_c', deps)
    expect(clearTimer).toHaveBeenCalledTimes(2)
    useTerminalStore.setState({ swarmRestarts: [] })
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await declineRestart(groups()[0].id, deps)
    expect(clearTimer).toHaveBeenCalledTimes(3)
  })

  it('does nothing for an offer that is gone', async () => {
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    useTerminalStore.setState({ swarmRestarts: [] })
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS)
    expect(messages()).toHaveLength(1)
  })
})

describe('declineRestart', () => {
  it('reassigns every worker of the offer as v1.54.0 does, and takes the offer down', async () => {
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await offerRestart(W2, LIMIT, () => WORDS, deps)
    await declineRestart('g1', deps)
    expect(messages().slice(2)).toEqual([reassignOf(W1), reassignOf(W2)])
    expect(groups()).toEqual([])
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS)
    expect(messages()).toHaveLength(4)
  })

  it('takes down an offer that is done, telling nothing more, and ignores one that is gone', async () => {
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    useTerminalStore.getState().putSwarmRestart({ ...groups()[0], phase: { kind: 'done', lines: [] } })
    await declineRestart('g1', deps)
    expect(groups()).toEqual([])
    await declineRestart('g1', deps)
    expect(messages()).toHaveLength(1)
  })
})

describe('restartOn: the restart', () => {
  async function offered(): Promise<void> {
    tasks = [{ ...TASK1, assignedTo: 'w1', status: 'in_progress' }]
    await offerRestart(W1, LIMIT, () => WORDS, deps)
  }

  it('restarts the worker in place on the account picked, trusting its folder there first, and tells the conductor to continue it', async () => {
    await offered()
    await restartOn('g1', 'acc_c', deps)
    expect(deps.termpolis.claudeTrustWorkspace).toHaveBeenCalledWith('/repo', 'acc_c')
    expect(deps.accounts.switchAccount).toHaveBeenCalledWith({ terminalId: 'w1', targetId: 'acc_c', shellType: 'powershell', reason: 'usage limit, swarm worker' })
    expect(messages()[1]).toBe(restartedMessage(W1))
    expect(groups()[0].phase).toEqual({ kind: 'done', lines: ['Claude (Build UI): on codedev, its conversation resumed.'] })
    // The relaunch lock was held while it ran, and let go.
    expect(useTerminalStore.getState().relaunching).toEqual({})
  })

  it('asks no question about an account that left the registry while the offer was open, and goes on', async () => {
    await offered()
    useTerminalStore.setState({ accountsView: view([CODEDEV]) })
    await restartOn('g1', 'acc_c', deps)
    expect(groups()[0].phase).toEqual({ kind: 'done', lines: ['Claude (Build UI): on codedev, its conversation resumed.'] })
  })

  it('holds the relaunch lock in the store while main switches', async () => {
    await offered()
    let held: unknown = null
    ;(deps.accounts.switchAccount as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      held = useTerminalStore.getState().relaunching.w1
      return { success: true, data: { kind: 'switched', resumed: true } }
    })
    await restartOn('g1', 'acc_c', deps)
    expect(held).toBe('account')
  })

  it('carries the worker\'s stop (R4): the resumed session\'s old limit tells the conductor nothing, until it took a turn', async () => {
    await offered()
    // The swarm loop had noted the stop already, which is what asked for the offer.
    await noteWorkerStatus(W1, LIMIT, () => true)
    await restartOn('g1', 'acc_c', deps)
    const sent = messages().length
    await noteWorkerStatus(W1, LIMIT)
    expect(messages()).toHaveLength(sent)
    ;(deps.accounts.limitLook as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { turned: true } })
    await noteWorkerStatus(W1, LIMIT)
    expect(messages()[sent]).toBe(reassignOf(W1, TASK1))
  })

  it('reads no turn from a look that fails', async () => {
    await offered()
    await noteWorkerStatus(W1, LIMIT, () => true)
    await restartOn('g1', 'acc_c', deps)
    const sent = messages().length
    ;(deps.accounts.limitLook as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ success: false, error: 'gone' })
    await noteWorkerStatus(W1, LIMIT)
    ;(deps.accounts.limitLook as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('ipc down'))
    await noteWorkerStatus(W1, LIMIT)
    expect(messages()).toHaveLength(sent)
  })

  it('tells the conductor to send the task again when the worker restarted without its conversation (Codex\'s path (c))', async () => {
    await offered()
    outcomes = [{ kind: 'fresh', why: 'not-found' }]
    await restartOn('g1', 'acc_c', deps)
    expect(messages()[1]).toBe(freshMessage(W1))
    expect(groups()[0].phase).toEqual({ kind: 'done', lines: ['Claude (Build UI): on codedev, with a new session: the conductor sends its task again.'] })
  })

  it('starts a new session in place when the target can\'t see the conversation', async () => {
    await offered()
    outcomes = [{ kind: 'resume-not-found' }, { kind: 'fresh', why: 'asked' }]
    await restartOn('g1', 'acc_c', deps)
    expect((deps.accounts.switchAccount as ReturnType<typeof vi.fn>).mock.calls[1][0]).toMatchObject({ terminalId: 'w1', targetId: 'acc_c', assumeExited: true, fresh: true })
    expect(messages()[1]).toBe(freshMessage(W1))
  })

  // HOLD-C R1 F1 (signoff-decisions.md): Codex that says "No saved session found" and nothing proves it exited is the switch's
  // exit-unconfirmed (its resume line typed and nothing more: the R1 residual), not resume-not-found, so the restart makes no "it has exited" retry of its own: no key reaches the Codex that
  // stayed up. Main's real switch runs here, behind the bridge, over a terminal whose Codex answers its resume line so and stays.
  it('types nothing more into a Codex worker that says the target can\'t see its session and stays up, and reassigns its task', async () => {
    const CX = row({ id: 'acx_m', agent: 'codex', label: 'personal', folder: '/h/.codex', lastEmail: 'a@example.test' })
    const CX_B = row({ id: 'acx_b', agent: 'codex', label: 'work-b', profile: 'C:\\work', isDefault: false, order: 1, lastEmail: 'b@example.test' })
    useTerminalStore.setState({ terminals: [worker('w1', { name: 'Codex (w1)', swarmAgent: 'codex', agentAccountId: 'acx_m' })], accountsView: view([CX, CX_B]) })
    const target: AgentAccount = { id: 'acx_b', agent: 'codex', label: 'work-b', profile: 'C:\\work', autoOffer: true, order: 1, connect: true, origin: 'created', links: [] }
    // It reports and marks its prompts: a key needs this shell's marks since HOLD-C R5 (H5-1W/U).
    const t = new FakeTerminal({ agent: 'codex', family: 'powershell', os: 'tells', start: 'idle', exit: 'hint', relaunch: ['box'] })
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
    const start = { at: t.launchedAt, commands: [t.launchLine()] }
    const switchAccount = vi.fn(async (req: SwitchRequest) => ({
      success: true as const,
      data: await runAccountSwitch(req, { io: arm(io), agent: 'codex', start, target, newSessionId: () => 'n', record: () => {} }),
    }))
    deps = makeDeps({ accounts: { ...makeDeps().accounts, switchAccount } })
    ;(window as any).swarmAPI = deps.swarm
    tasks = [{ ...TASK1, assignedTo: 'w1', status: 'in_progress' }]
    const W = { terminalId: 'w1', agentName: 'Codex', role: 'Build UI' }
    try {
      await offerRestart(W, LIMIT, () => WORDS, deps)
      await restartOn('g1', 'acx_b', deps)
    } finally {
      _resetSwitchLocksForTest()
    }
    expect(said).toBe(true)
    expect(switchAccount).toHaveBeenCalledTimes(1)
    expect(writesAfter).toEqual([])
    // HOLD-C R2-3: its limit is gone from the screen, replaced by the relaunch's "not found": the conductor is told so, and not to look
    // for the limit; nor that its agent is gone, as the Codex that answered may still be running.
    expect(messages()[1]).toBe(
      `Codex (Build UI, terminal w1) could not be restarted on another account (not found: the other account found no saved session for it), and its agent may still be running there. Its task is "${TASK1.title}" (taskId ${TASK1.id}). ` +
      'Close its terminal and give its task to another installed agent: the limit is no longer on its screen, so there is nothing to look for.',
    )
    expect(messages()[1]).not.toMatch(/read_output|if the limit is there|no longer running/)
    expect((groups()[0].phase as { lines: string[] }).lines[0]).toBe(
      'Codex (Build UI): Codex didn\'t confirm it exited, and the operating system still shows a program running in this worker\'s terminal, so Termpolis typed nothing more. The conductor reassigns its task.',
    )
    // Its resume line was typed, so the line never says Termpolis typed nothing (HOLD-C R1 residual).
    expect((groups()[0].phase as { lines: string[] }).lines[0]).not.toMatch(/typed nothing\./)
  })

  it.each([
    [{ kind: 'busy' } as SwitchOutcome, 'Claude Code was working, so Termpolis typed nothing and left it as it was.'],
    [{ kind: 'agent-alive' } as SwitchOutcome, 'Claude Code didn\'t exit'],
    [{ kind: 'unknown-exit' } as SwitchOutcome, 'Termpolis couldn\'t tell whether Claude Code is still running'],
    [{ kind: 'exit-unconfirmed' } as SwitchOutcome, 'didn\'t confirm it exited'],
    [{ kind: 'refused', why: 'a switch is already running in this terminal' } as SwitchOutcome, 'Termpolis didn\'t switch: a switch is already running in this terminal.'],
  ])('reassigns, as v1.54.0 did, a worker whose agent is still on its limit when the restart failed (%o), saying why', async (outcome, words) => {
    await offered()
    outcomes = [outcome]
    await restartOn('g1', 'acc_c', deps)
    expect(messages()[1]).toBe(reassignOf(W1, TASK1))
    const done = groups()[0].phase as { kind: 'done'; lines: string[] }
    expect(done.lines[0]).toContain(words)
    expect(done.lines[0]).toMatch(/The conductor reassigns its task\.$/)
  })

  // SWARM-R3-2: a restart that failed AFTER the engine had exited the worker's agent leaves a shell prompt, a sign-in screen or a dialog on
  // its screen, not the limit. v1.54.0's report says "check its screen with read_output first: if the limit is there, close its terminal",
  // so a conductor that follows its rules found no limit, left the worker idle, and its task was never given to another agent, though the
  // card told the user "the conductor reassigns its task".
  describe('a restart that failed after the agent was exited (SWARM-R3-2)', () => {
    const AFTER_EXIT: Array<[SwitchOutcome, string]> = [
      [{ kind: 'didnt-start', line: 'x' }, 'the account line never showed, so nothing was entered'],
      [{ kind: 'didnt-start', line: 'x', otherShell: true }, 'a shell of another kind took the terminal\'s place'],
      [{ kind: 'sign-in' }, 'the other account\'s sign-in has expired'],
      [{ kind: 'asks-user', what: 'Bypass Permissions mode' }, 'it stopped at a question only a person can answer'],
      [{ kind: 'no-outcome' }, 'nothing showed within 30 seconds'],
      [{ kind: 'resume-not-found' }, 'the other account could not start it'],
    ]

    it.each(AFTER_EXIT)('tells the conductor what happened (%o) and that the limit is gone from the screen, not to look for it', async (outcome, reason) => {
      await offered()
      outcomes = [outcome, outcome]
      await restartOn('g1', 'acc_c', deps)
      const told = messages()[1]
      expect(told).toBe(
        `Claude (Build UI, terminal w1) could not be restarted on another account (${reason}), and its agent is no longer running there. Its task is "${TASK1.title}" (taskId ${TASK1.id}). ` +
        'Close its terminal and give its task to another installed agent: the limit is no longer on its screen, so there is nothing to look for.',
      )
      expect(told).not.toMatch(/read_output|if the limit is there/)
      // The card says the same thing to the user, as it did.
      expect((groups()[0].phase as { lines: string[] }).lines[0]).toMatch(/The conductor reassigns its task\.$/)
    })

    // HOLD-C R2-3: the relaunch typed and answered "not found", with nothing proving the agent exited: the conductor is told the result
    // is not found and not to look for the limit; an exit-unconfirmed before the relaunch left the limit on screen, and is v1.54.0's report.
    it('tells the conductor the result is not found, not to look for the limit, where the relaunch went out and its agent may still run', async () => {
      await offered()
      outcomes = [{ kind: 'exit-unconfirmed', relaunched: true }]
      await restartOn('g1', 'acc_c', deps)
      expect(messages()[1]).toBe(
        `Claude (Build UI, terminal w1) could not be restarted on another account (not found: the other account found no saved session for it), and its agent may still be running there. Its task is "${TASK1.title}" (taskId ${TASK1.id}). ` +
        'Close its terminal and give its task to another installed agent: the limit is no longer on its screen, so there is nothing to look for.',
      )
      expect((deps.accounts.switchAccount as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1)
    })

    it('says so when the fresh session it fell back on could not start either', async () => {
      await offered()
      outcomes = [{ kind: 'resume-not-found' }, { kind: 'didnt-start', line: 'x' }]
      await restartOn('g1', 'acc_c', deps)
      expect(messages()[1]).toContain('(the account line never showed, so nothing was entered)')
    })

    it('still never tells it to close a worker something else holds: the report waits, and says the same when it comes', async () => {
      await offered()
      outcomes = [{ kind: 'no-outcome' }]
      // Another relaunch takes the terminal the moment this one lets go of it: the report waits for it, as v1.54.0's does.
      let held = false
      let armed = true
      const unsub = useTerminalStore.subscribe((state) => {
        if (state.relaunching.w1) held = true
        else if (held && armed) {
          armed = false
          useTerminalStore.setState({ relaunching: { w1: 'model' } as never })
        }
      })
      await restartOn('g1', 'acc_c', deps)
      unsub()
      expect(messages()).toHaveLength(1)
      useTerminalStore.setState({ relaunching: {} })
      await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS + 1000)
      expect(messages()[1]).toContain('could not be restarted on another account (nothing showed within 30 seconds)')
    })
  })

  it('refuses once the conductor closed the worker, typing nothing and telling it nothing', async () => {
    await offered()
    noteConductorClosed('w1')
    useTerminalStore.setState({ terminals: [] })
    await restartOn('g1', 'acc_c', deps)
    expect(deps.accounts.switchAccount).not.toHaveBeenCalled()
    expect(messages()).toHaveLength(1)
    expect(groups()[0].phase).toEqual({ kind: 'done', lines: ['Claude (Build UI): the conductor closed it, so it wasn\'t restarted.'] })
  })

  it('refuses once the worker\'s task went to another agent, or is gone', async () => {
    await offered()
    tasks = [{ id: 'task-1', assignedTo: 'w9', status: 'in_progress' }]
    await restartOn('g1', 'acc_c', deps)
    expect(deps.accounts.switchAccount).not.toHaveBeenCalled()
    expect(groups()[0].phase).toEqual({ kind: 'done', lines: ['Claude (Build UI): its task went to another agent, so it wasn\'t restarted.'] })
    useTerminalStore.setState({ swarmRestarts: [] })
    _resetSwarmRestartForTest()
    tasks = [{ id: 'task-1', assignedTo: 'w1', status: 'in_progress' }]
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    tasks = []
    await restartOn(groups()[0].id, 'acc_c', deps)
    expect(deps.accounts.switchAccount).not.toHaveBeenCalled()
  })

  it('restarts all the same when the task list can\'t be read', async () => {
    await offered()
    ;(deps.swarm.getTasks as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('bus down'))
    await restartOn('g1', 'acc_c', deps)
    expect(deps.accounts.switchAccount).toHaveBeenCalled()
    ;(deps.swarm.getTasks as ReturnType<typeof vi.fn>).mockResolvedValue({ success: false, error: 'x' })
    useTerminalStore.setState({ swarmRestarts: [] })
    await offerRestart(W2, LIMIT, () => WORDS, deps)
    useTerminalStore.getState().putSwarmRestart({ ...groups()[0], workers: [{ ...groups()[0].workers[0], taskId: 'task-2' }] })
    await restartOn(groups()[0].id, 'acc_c', deps)
    expect(deps.accounts.switchAccount).toHaveBeenCalledTimes(2)
  })

  it("reassigns when the account picked isn't registered any more", async () => {
    await offered()
    await restartOn('g1', 'acc_gone', deps)
    expect(messages()[1]).toBe(reassignOf(W1, TASK1))
    expect((groups()[0].phase as { lines: string[] }).lines[0]).toBe("Claude (Build UI): that account isn't registered any more, so it wasn't restarted: the conductor reassigns its task.")
  })

  it("never tells the conductor to close a worker something else is relaunching (R16): it is offered again", async () => {
    useTerminalStore.setState({ swarmRestarts: [], relaunching: { w1: 'model' } })
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await restartOn(groups()[0].id, 'acc_c', deps)
    expect(deps.accounts.switchAccount).not.toHaveBeenCalled()
    const all = groups()
    expect((all.find((g) => g.phase.kind === 'done')!.phase as { lines: string[] }).lines[0])
      .toBe("Claude (Build UI): something else is relaunching it, so it wasn't restarted. It is offered again once that is done.")
    const again = all.find((g) => g.phase.kind === 'offered')!
    expect(again.workers.map((w) => w.terminalId)).toEqual(['w1'])
    // Only the stop's own "wait" so far: no close.
    expect(messages()).toHaveLength(1)
    // The lock outlasts the clock: still no close ...
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS + LOCK_RECHECK_MS * 3)
    expect(messages()).toHaveLength(1)
    // ... and when it lets go, the conductor is told as v1.54.0 told it.
    useTerminalStore.setState({ relaunching: {} })
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS)
    expect(messages()[1]).toBe(reassignOf(W1))
  })

  it("does not close a worker something else relaunches when the user declines either (R16)", async () => {
    await offered()
    useTerminalStore.setState({ relaunching: { w1: 'account' } })
    await declineRestart('g1', deps)
    expect(messages()).toHaveLength(1)
    useTerminalStore.setState({ relaunching: {} })
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS)
    expect(messages()[1]).toBe(reassignOf(W1, TASK1))
  })

  it("does not tell the conductor to close a terminal that is gone: that it was closed, if the user closed it", async () => {
    await offered()
    useTerminalStore.setState({ terminals: useTerminalStore.getState().terminals.filter((t) => t.id !== 'w1') })
    await declineRestart('g1', deps)
    expect(messages().filter((m) => m.includes('close its terminal'))).toEqual([])
    expect(messages()).toHaveLength(2)
    expect(messages()[1]).toBe(closedBeforeMessage({ ...W1, taskId: 'task-1' }))
  })

  it("tells the conductor nothing of a terminal it closed itself", async () => {
    await offered()
    noteConductorClosed('w1')
    useTerminalStore.setState({ terminals: useTerminalStore.getState().terminals.filter((t) => t.id !== 'w1') })
    await declineRestart('g1', deps)
    expect(messages()).toHaveLength(1)
  })

  it('asks once more before carrying conversations off an account not offered automatically (R17)', async () => {
    useTerminalStore.setState({ accountsView: view([{ ...MAIN, autoOffer: false }, CODEDEV]) })
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await restartOn('g1', 'acc_c', deps)
    expect(groups()[0].phase).toEqual({ kind: 'confirm', targetId: 'acc_c', question: 'personal isn\'t offered automatically. Carry this worker\'s conversation to codedev?' })
    expect(deps.accounts.switchAccount).not.toHaveBeenCalled()
    await restartOn('g1', 'acc_c', deps, true)
    expect(deps.accounts.switchAccount).toHaveBeenCalledTimes(1)
    // For several workers, it says so.
    useTerminalStore.setState({ swarmRestarts: [] })
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await offerRestart(W2, LIMIT, () => WORDS, deps)
    await restartOn(groups()[0].id, 'acc_c', deps)
    expect((groups()[0].phase as { question: string }).question).toBe('personal isn\'t offered automatically. Carry these workers\' conversations to codedev?')
  })

  it('restarts every worker of the offer, each told apart', async () => {
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await offerRestart(W2, LIMIT, () => WORDS, deps)
    outcomes = [{ kind: 'switched', resumed: true }, { kind: 'fresh', why: 'not-found' }]
    await restartOn('g1', 'acc_c', deps)
    expect(messages().slice(2).sort()).toEqual([freshMessage(W2), restartedMessage(W1)].sort())
  })

  it('does nothing for an offer that is gone or under way, and keeps nothing of one taken down meanwhile', async () => {
    await restartOn('nope', 'acc_c', deps)
    await offered()
    useTerminalStore.getState().putSwarmRestart({ ...groups()[0], phase: { kind: 'restarting', targetId: 'acc_c' } })
    await restartOn('g1', 'acc_c', deps)
    expect(deps.accounts.switchAccount).not.toHaveBeenCalled()
    useTerminalStore.getState().putSwarmRestart({ ...groups()[0], phase: { kind: 'offered' } })
    ;(deps.accounts.switchAccount as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      useTerminalStore.setState({ swarmRestarts: [] })
      return { success: true, data: { kind: 'switched', resumed: true } }
    })
    await restartOn('g1', 'acc_c', deps)
    expect(groups()).toEqual([])
  })
})

describe('installSwarmRestart', () => {
  it('is the offer the swarm\'s loop asks, until taken out', async () => {
    const off = installSwarmRestart(() => deps)
    await noteSwarmStop(W1, LIMIT, () => WORDS)
    expect(groups()).toHaveLength(1)
    expect(messages()).toEqual([offeredMessage(W1, LIMIT.summary)])
    off()
    await noteSwarmStop(W2, LIMIT)
    expect(messages()[1]).toBe(reassignOf(W2))
  })
})

// P2: the conductor's own limit ends its `claude -p`, which its run script reports.
describe('offerRestart: when the renderer\'s copy of the view is gone while the limit is recorded', () => {
  it('goes on with the view it started from: the offer is made all the same', async () => {
    ;(deps.accounts.noteLimit as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      useTerminalStore.setState({ accountsView: null })
      return { success: true as const, data: undefined }
    })
    ;(deps.accounts.list as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ success: false as const, error: 'busy' })
    expect(await offerRestart(W1, LIMIT, () => WORDS, deps)).toBe(true)
    expect(groups()).toHaveLength(1)
    expect(groups()[0].accountId).toBe('acc_m')
  })
})

describe('offerConductorRun', () => {
  const SESSION_WORDS = "You've hit your session limit · resets 3pm (America/New_York)"

  it('offers to run the conductor again on a Claude Code account that is a way out and skips the bypass warning, recording its limit', async () => {
    useTerminalStore.setState({ accountsView: view([MAIN, { ...CODEDEV, connect: false, connection: null }, { ...WORK, autoOffer: true, id: 'acc_x', label: 'x', bypassReady: false, order: 3 }]) })
    expect(await offerConductorRun(SESSION_WORDS, 'acc_m', deps)).toBe(true)
    expect(groups()).toEqual([{
      id: 'g1', conductor: true, agent: 'claude', accountId: 'acc_m', words: SESSION_WORDS, resetsAt: expect.any(Number),
      workers: [], targets: ['acc_c'], phase: { kind: 'offered' },
    }])
    expect(deps.accounts.noteLimit).toHaveBeenCalledWith('acc_m', { text: SESSION_WORDS, resetsAt: groups()[0].resetsAt, scope: 'account', window: 'session', email: 'a@example.test' })
    // The conductor is told nothing: it is gone.
    expect(messages()).toEqual([])
    expect(offerTitle(groups()[0], view([MAIN]))).toBe('The swarm\'s conductor ran out of usage on personal.')
  })

  it('notifies an unfocused window, and reads no reset where the words give none', async () => {
    deps = makeDeps({ focused: () => false })
    expect(await offerConductorRun("You've reached your Fable limit.", 'acc_m', deps)).toBe(true)
    expect(groups()[0].resetsAt).toBeNull()
    expect(deps.notify).toHaveBeenCalledWith('The swarm\'s conductor ran out of usage', 'The swarm\'s conductor ran out of usage on personal.', expect.any(Function))
    ;(deps.notify as ReturnType<typeof vi.fn>).mock.calls[0][2]()
  })

  it.each([
    ['no account it ran on', null, view([MAIN, CODEDEV])],
    ['an account no longer registered', 'acc_gone', view([MAIN, CODEDEV])],
    ['no accounts view', 'acc_m', null],
  ])('offers nothing for %s', async (_name, accountId, v) => {
    useTerminalStore.setState({ accountsView: v })
    expect(await offerConductorRun(SESSION_WORDS, accountId, deps)).toBe(false)
    expect(deps.accounts.noteLimit).not.toHaveBeenCalled()
  })

  it('offers nothing, as v1.54.0, when no other account is a way out, even signed in; the limit is recorded', async () => {
    useTerminalStore.setState({ accountsView: view([{ ...MAIN, lastEmail: null }, { ...CODEDEV, bypassReady: false }]) })
    expect(await offerConductorRun(SESSION_WORDS, 'acc_m', deps)).toBe(false)
    expect(deps.accounts.noteLimit).toHaveBeenCalledWith('acc_m', expect.not.objectContaining({ email: expect.anything() }))
    expect(groups()).toEqual([])
  })

  it('offers the sign-in when the only way out turns out signed out, and survives a record that fails', async () => {
    useTerminalStore.setState({ accountsView: view([MAIN, CODEDEV]) })
    ;(deps.accounts.check as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { ...CODEDEV, identity: { email: null, signedIn: false, checkedAt: NOW, source: 'auth-status' } } })
    ;(deps.accounts.noteLimit as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('locked'))
    expect(await offerConductorRun(SESSION_WORDS, 'acc_m', deps)).toBe(true)
    expect(groups()[0]).toMatchObject({ conductor: true, targets: [], signIn: ['acc_c'] })
  })

  // SWARM-R2 F4c: offerRestart hands the limit's kind to restartTargets (restartTargets alone is tested above), so an
  // account out of usage on the model the worker hit is no way out for it, and the worker keeps v1.54.0's report.
  it('leaves out, for a worker, an account out of usage on the very model it ran out on', async () => {
    const modelOut = { ...CODEDEV, limit: { seenAt: NOW - 1000, resetsAt: NOW + 3_600_000, text: "You've hit your Opus limit", scope: 'model' as const, model: 'Opus' } }
    useTerminalStore.setState({ accountsView: view([MAIN, modelOut, WORK]) })
    ;(deps.accounts.list as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: view([MAIN, modelOut, WORK]) })
    expect(await offerRestart(W1, { status: 'blocked', summary: "You've hit your Opus limit" }, () => "You've hit your Opus limit", deps)).toBe(false)
    expect(groups()).toEqual([])
    // The same account is a way out for a session limit: only the model's limit was the obstacle.
    expect(await offerRestart(W1, LIMIT, () => WORDS, deps)).toBe(true)
    expect(groups()[0].targets).toEqual(['acc_c'])
  })

  it('skips an account out of usage on the very model the conductor ran out on', async () => {
    useTerminalStore.setState({ accountsView: view([MAIN, { ...CODEDEV, limit: { seenAt: NOW, resetsAt: NOW + 3_600_000, text: "You've hit your Opus limit", scope: 'model' } }]) })
    expect(await offerConductorRun("You've hit your Opus limit · resets 3pm", 'acc_m', deps)).toBe(false)
  })
})

// T11: a worker switched by hand, from its chip in the swarm dashboard, takes the restart's path.
describe('noteWorkerSwitched', () => {
  beforeEach(() => {
    useTerminalStore.setState({ swarmAgents: [{ terminalId: 'w1', agentName: 'Claude', role: 'Build UI', status: 'blocked' }, { terminalId: 'w2', agentName: 'Claude', role: 'Tests', status: 'blocked' }] })
  })

  it('takes the worker off its offer, stops its clock, carries its stop and tells the conductor it resumed', async () => {
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await offerRestart(W2, LIMIT, () => WORDS, deps)
    await noteWorkerStatus(W1, LIMIT, () => true)
    await noteWorkerSwitched('w1', { kind: 'switched', resumed: true }, deps)
    expect(groups()[0].workers.map((w) => w.terminalId)).toEqual(['w2'])
    expect(messages()[2]).toBe(restartedMessage(W1))
    // Carried: the same limit, redrawn, tells the conductor nothing.
    await noteWorkerStatus(W1, LIMIT)
    expect(messages()).toHaveLength(3)
    // Its clock is stopped; the other worker's still runs.
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS)
    expect(messages().slice(3)).toEqual([reassignOf(W2)])
  })

  it('takes the offer down with its last worker, and tells the conductor to send the task again after a new session', async () => {
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    useTerminalStore.getState().putSwarmRestart({ id: 'other', agent: 'codex', accountId: 'acc_x', words: '', resetsAt: null, workers: [{ ...W2, summary: '' }], targets: [], phase: { kind: 'done', lines: [] } })
    await noteWorkerSwitched('w1', { kind: 'fresh', why: 'asked' }, deps)
    expect(groups().map((g) => g.id)).toEqual(['other'])
    expect(messages()[1]).toBe(freshMessage(W1))
  })

  it('says a stop is carried while its worker has taken no turn since, and not once it has (N5)', async () => {
    expect(await isStopCarried('w1')).toBe(false)
    let took = false
    carryWorkerStop('w1', 'usage limit reached', async () => took)
    expect(await isStopCarried('w1')).toBe(true)
    took = true
    expect(await isStopCarried('w1')).toBe(false)
    // A stop nothing was carried for is a stop of the worker's own run.
    await noteWorkerStatus(W2, LIMIT)
    expect(await isStopCarried('w2')).toBe(false)
  })

  it('lets go of the worker\'s timer', async () => {
    const clearTimer = vi.fn((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>))
    deps = makeDeps({ clearTimer })
    ;(window as any).swarmAPI = deps.swarm
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await noteWorkerSwitched('w1', { kind: 'switched', resumed: true }, deps)
    expect(clearTimer).toHaveBeenCalledTimes(1)
  })

  it("carries the stop of a worker switched by hand until it took a turn: the resumed session's old limit, drawn again after quiet reads, is no new stop (R4)", async () => {
    const off = installSwarmRestart(() => deps)
    const IDLE = { status: 'idle' as const, summary: 'Waiting at prompt' }
    await noteSwarmStop(W1, LIMIT)
    expect(messages()).toHaveLength(1)
    // The user switches the worker from its chip; the conductor is told it resumed.
    await noteWorkerSwitched('w1', { kind: 'switched', resumed: true }, deps)
    expect(messages()).toHaveLength(2)
    // The reads between the exit and the resume show no limit, and two of them end an ordinary stop ...
    await noteSwarmStop(W1, IDLE)
    await noteSwarmStop(W1, IDLE)
    // ... so the old limit the resumed session draws again would be told as a new one, unless it is carried.
    await noteSwarmStop(W1, LIMIT)
    expect(messages()).toHaveLength(2)
    expect(groups().filter((g) => g.phase.kind === 'offered')).toEqual([])
    off()
  })

  it('does nothing for a switch that didn\'t run, or for a terminal that is no worker', async () => {
    await noteWorkerSwitched('w1', { kind: 'busy' }, deps)
    await noteWorkerSwitched('nope', { kind: 'switched', resumed: true }, deps)
    expect(messages()).toEqual([])
  })
})

describe('round 1: what the offer does about the conductor, a stale view, a throwing offer and a closed worker', () => {
  const SESSION_WORDS = "You've hit your session limit · resets 3pm (America/New_York)"

  it("gives a worker that runs out beside the conductor's open card an offer of its own, which the conductor's clock never drops", async () => {
    expect(await offerConductorRun(SESSION_WORDS, 'acc_m', deps)).toBe(true)
    expect(groups().map((g) => [g.id, !!g.conductor, g.workers.length])).toEqual([['g1', true, 0]])
    expect(await offerRestart(W1, LIMIT, () => WORDS, deps)).toBe(true)
    // Two cards: the conductor's has no Restart button for a worker, and keeps its own.
    expect(groups().map((g) => [!!g.conductor, g.workers.map((w) => w.terminalId)])).toEqual([[true, []], [false, ['w1']]])
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS)
    expect(messages()[1]).toBe(reassignOf(W1))
    expect(groups().map((g) => !!g.conductor)).toEqual([true])
  })

  it("reads main's accounts after recording the limit, so the account that just ran out is no way out of the next stop", async () => {
    // w1 was restarted onto codedev; main now knows personal is out of usage until 3pm.
    useTerminalStore.setState({ terminals: [worker('w1', { agentAccountId: 'acc_c' }), worker('w2')] })
    const limited = { ...MAIN, limit: { seenAt: NOW, resetsAt: NOW + 3 * 3_600_000, text: WORDS, scope: 'account' as const } }
    ;(deps.accounts.list as ReturnType<typeof vi.fn>).mockImplementation(async () => ({ success: true, data: view([limited, CODEDEV]) }))
    // The renderer's copy is as old as its last read: it still shows personal free.
    expect(useTerminalStore.getState().accountsView!.accounts[0].limit).toBeUndefined()
    expect(await offerRestart({ ...W1 }, LIMIT, () => WORDS, deps)).toBe(false)
    expect(deps.accounts.noteLimit).toHaveBeenCalledWith('acc_c', expect.objectContaining({ text: WORDS }))
    expect(useTerminalStore.getState().accountsView!.accounts[0].limit).toBeDefined()
    expect(groups()).toEqual([])
  })

  it('goes on with the view it had when main cannot be read, or the record fails', async () => {
    ;(deps.accounts.list as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('ipc down'))
    ;(deps.accounts.noteLimit as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('ipc down'))
    expect(await offerRestart(W1, LIMIT, () => WORDS, deps)).toBe(true)
    useTerminalStore.setState({ swarmRestarts: [] })
    ;(deps.accounts.list as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ success: false, error: 'x' })
    expect(await offerRestart(W1, LIMIT, () => WORDS, deps)).toBe(true)
  })

  it("tells the conductor as v1.54.0 did when the offer itself throws, and does not reject", async () => {
    await expect(noteWorkerStatus(W1, LIMIT, async () => { throw new Error('bridge missing') }, () => WORDS)).resolves.toBeUndefined()
    expect(messages()).toEqual([reassignOf(W1)])
    // The stop is the one recorded: the same read again is no new stop.
    await noteWorkerStatus(W1, LIMIT, async () => { throw new Error('bridge missing') }, () => WORDS)
    expect(messages()).toHaveLength(1)
  })

  it('never offers or closes through a worker the conductor already closed', async () => {
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    noteConductorClosed('w1')
    useTerminalStore.setState({ terminals: [worker('w2')] })
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS)
    expect(messages()).toHaveLength(1)
  })
})

describe('what a restart that did not happen says of a worker (UI addendum 1)', () => {
  const outcomes: SwitchOutcome[] = [
    { kind: 'busy' }, { kind: 'unknown-exit' }, { kind: 'exit-unconfirmed' }, { kind: 'agent-alive' }, { kind: 'didnt-start', line: 'x' }, { kind: 'didnt-start', line: 'x', otherShell: true },
    { kind: 'resume-not-found' }, { kind: 'sign-in' }, { kind: 'asks-user', what: 'a menu' }, { kind: 'no-outcome' }, { kind: 'refused', why: 'no way' },
    { kind: 'switched', resumed: true }, { kind: 'fresh', why: 'asked' },
  ]

  it('says the system still showed a program running in the worker\'s terminal, as a statement, when it did', () => {
    expect(failureText({ kind: 'unknown-exit', osSees: true }, 'claude', CODEDEV)).toBe('The operating system still shows a program running in this worker\'s terminal, so Termpolis typed nothing.')
    expect(failureText({ kind: 'exit-unconfirmed', osSees: true }, 'codex', CODEDEV)).toBe('Codex didn\'t confirm it exited, and the operating system still shows a program running in this worker\'s terminal, so Termpolis typed nothing more.')
    expect(failureText({ kind: 'unknown-exit' }, 'claude', CODEDEV)).toBe('Termpolis couldn\'t tell whether Claude Code is still running, so it typed nothing.')
    expect(failureText({ kind: 'exit-unconfirmed' }, 'claude', CODEDEV)).toBe('Claude Code didn\'t confirm it exited, so Termpolis typed nothing more.')
  })

  // HOLD-C R7 H7-6: the gate's reason for typing nothing reaches the worker's line in plain words, and so does what its keys left typed.
  it('says the gate\'s reason and what its keys left typed after the line (H7-6)', () => {
    expect(failureText({ kind: 'unknown-exit', refusal: 'cmd-unsupported' }, 'claude', CODEDEV)).toBe(
      'Termpolis couldn\'t tell whether Claude Code is still running, so it typed nothing. Termpolis never types into Command Prompt. Quit the agent yourself, or open a new terminal in PowerShell or Git Bash.')
    expect(failureText({ kind: 'unknown-exit', osSees: true, refusal: 'agent-unproven' }, 'claude', CODEDEV)).toBe(
      'The operating system still shows a program running in this worker\'s terminal, so Termpolis typed nothing. Termpolis couldn\'t prove that the program holding this terminal is the agent, so it sent it nothing. Quit the agent yourself, then press Try again.')
    expect(failureText({ kind: 'exit-unconfirmed', refusal: 'screen-mismatch', left: 'export CLAUDE_CO' }, 'claude', CODEDEV)).toBe(
      'Claude Code didn\'t confirm it exited, so Termpolis typed nothing more. The shell\'s line doesn\'t show exactly what Termpolis typed (it holds other text, text after the cursor, or not all of it). Clear the line, then press Try again. ' +
      'Termpolis left this typed and not entered: "export CLAUDE_CO". Remove it before you type there.')
    // A refusal with no sentence of its own (the lease ran out) adds nothing.
    expect(failureText({ kind: 'exit-unconfirmed', refusal: 'lease' }, 'claude', CODEDEV)).toBe('Claude Code didn\'t confirm it exited, so Termpolis typed nothing more.')
  })

  it.each(outcomes)('%j: a statement, no question, no command to type, no terminal to look at', (o) => {
    for (const agent of ['claude', 'codex'] as const) {
      const text = failureText(o, agent, CODEDEV)
      expect(text).not.toMatch(/yourself|\/exit|\/quit|\/login|in the terminal|look at|\?/i)
      expect(text.length).toBeGreaterThan(10)
    }
  })

  it('shows it in the offer, with the conductor told to reassign, and no switch-again instruction', async () => {
    outcomes.length = 0
    const list: SwitchOutcome[] = [{ kind: 'exit-unconfirmed' }]
    ;(deps.accounts.switchAccount as ReturnType<typeof vi.fn>).mockImplementation(async () => ({ success: true, data: list.shift() }))
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await restartOn('g1', 'acc_c', deps)
    const line = (groups()[0].phase as { lines: string[] }).lines[0]
    expect(line).toBe("Claude (Build UI): Claude Code didn't confirm it exited, so Termpolis typed nothing more. The conductor reassigns its task.")
    expect(messages()[1]).toBe(reassignOf(W1))
  })

  it('names the worker when its sign-in lapsed, and where to sign it in', () => {
    expect(failureText({ kind: 'sign-in' }, 'codex', CODEDEV)).toBe("codedev's sign-in has expired, so Codex stopped at its sign-in screen. Sign it in again from its card in Settings ▸ Accounts.")
  })
})

describe('the second confirmation for a worker on an account that is not offered automatically (D14, R17)', () => {
  it('travels with the restart that follows the question, and is never sent without it', async () => {
    useTerminalStore.setState({ accountsView: view([{ ...MAIN, autoOffer: false }, CODEDEV]) })
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await restartOn('g1', 'acc_c', deps)
    expect(deps.accounts.switchAccount).not.toHaveBeenCalled()
    await restartOn('g1', 'acc_c', deps, true)
    expect(deps.accounts.switchAccount).toHaveBeenCalledWith(expect.objectContaining({ terminalId: 'w1', targetId: 'acc_c', confirmedCarry: true }))
  })

  it('is not sent for a worker on an account that is offered automatically', async () => {
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await restartOn('g1', 'acc_c', deps)
    expect((deps.accounts.switchAccount as ReturnType<typeof vi.fn>).mock.calls[0][0]).not.toHaveProperty('confirmedCarry')
  })

  it('travels with the fresh-session retry too', async () => {
    useTerminalStore.setState({ accountsView: view([{ ...MAIN, autoOffer: false }, CODEDEV]) })
    outcomes.push({ kind: 'resume-not-found' }, { kind: 'fresh', why: 'asked' })
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await restartOn('g1', 'acc_c', deps, true)
    const calls = (deps.accounts.switchAccount as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0])
    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual(expect.objectContaining({ fresh: true, assumeExited: true, confirmedCarry: true }))
  })
})

describe('a worker whose limit lifted while its offer was open (R16)', () => {
  const WORKING = { status: 'working' as const, summary: 'Thinking' }

  it('leaves the offer and its clock when it is read at work again, and the conductor is told there is nothing to wait for', async () => {
    const off = installSwarmRestart(() => deps)
    await noteSwarmStop(W1, LIMIT)
    await noteSwarmStop(W2, LIMIT)
    expect(groups()[0].workers.map((w) => w.terminalId)).toEqual(['w1', 'w2'])
    await noteSwarmStop(W1, WORKING)
    expect(groups()[0].workers.map((w) => w.terminalId)).toEqual(['w2'])
    expect(messages()[2]).toBe(withdrawnMessage(W1))
    // Its clock is gone: only the worker still on offer is told to be closed.
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS)
    expect(messages().slice(3)).toEqual([reassignOf(W2)])
    off()
  })

  it("takes the last worker's offer down with it, and says nothing for a worker that was on none", async () => {
    const off = installSwarmRestart(() => deps)
    await noteSwarmStop(W1, LIMIT)
    await noteSwarmStop(W1, WORKING)
    expect(groups()).toEqual([])
    expect(messages()).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS)
    expect(messages()).toHaveLength(2)
    // A worker that never stopped, working: nothing to withdraw.
    await noteSwarmStop(W2, WORKING)
    expect(messages()).toHaveLength(2)
    off()
  })

  // SWARM-R2 F3: the offer awaits a sign-in check (up to 15 s) before it opens. A worker read at work meanwhile has no
  // offer to leave yet, so the offer, finishing after it, would tell the conductor to wait about a worker that works and,
  // five minutes on, to close it.
  it('opens no offer, and tells the conductor nothing, when the limit lifts while the offer is still being made', async () => {
    const off = installSwarmRestart(() => deps)
    let answer!: () => void
    ;(deps.accounts.check as ReturnType<typeof vi.fn>).mockImplementation((id: string) => new Promise((resolve) => {
      answer = () => resolve({ success: true, data: { ...MAIN, id, identity: { email: `${id}@example.test`, signedIn: true, checkedAt: NOW, source: 'auth-status' } } })
    }))
    const stopping = noteSwarmStop(W1, LIMIT, () => WORDS)
    await vi.advanceTimersByTimeAsync(10)
    await noteSwarmStop(W1, WORKING)
    answer()
    await stopping
    expect(groups()).toEqual([])
    expect(messages()).toEqual([])
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS * 2)
    expect(messages()).toEqual([])
    off()
  })

  it('opens no offer when the limit lifts while the worker\'s task is looked up, after the check has answered', async () => {
    const off = installSwarmRestart(() => deps)
    let answer!: () => void
    ;(deps.swarm.getTasks as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve({ success: true, data: [] }) }))
    const stopping = noteSwarmStop(W1, LIMIT, () => WORDS)
    await vi.advanceTimersByTimeAsync(10)
    await noteSwarmStop(W1, WORKING)
    answer()
    await stopping
    expect(groups()).toEqual([])
    expect(messages()).toEqual([])
    off()
  })

  // The limit lifts while the accounts are asked and none turns out to be a way out: v1.54.0's report, which would tell the conductor
  // to close a worker that is at work, is not sent either (the offer says it has nothing to say).
  it('reports nothing of a worker at work when the limit lifted while the accounts were asked and none was a way out', async () => {
    const off = installSwarmRestart(() => deps)
    let answer!: () => void
    ;(deps.accounts.check as ReturnType<typeof vi.fn>).mockImplementation((id: string) => new Promise((resolve) => {
      answer = () => resolve({ success: true, data: { ...MAIN, id, identity: { email: null, signedIn: false, checkedAt: NOW, source: 'auth-status' } } })
    }))
    const stopping = noteSwarmStop(W1, LIMIT, () => WORDS)
    await vi.advanceTimersByTimeAsync(10)
    await noteSwarmStop(W1, WORKING)
    answer()
    await stopping
    expect(groups()).toEqual([])
    expect(messages()).toEqual([])
    off()
  })

  it('reports nothing of a worker at work when the limit lifted while the limit was recorded', async () => {
    const off = installSwarmRestart(() => deps)
    let release!: () => void
    ;(deps.accounts.noteLimit as ReturnType<typeof vi.fn>).mockImplementation(() => new Promise((resolve) => { release = () => resolve({ success: true, data: undefined }) }))
    const stopping = noteSwarmStop(W1, LIMIT, () => WORDS)
    await vi.advanceTimersByTimeAsync(10)
    await noteSwarmStop(W1, WORKING)
    release()
    await stopping
    expect(groups()).toEqual([])
    expect(messages()).toEqual([])
    expect(deps.accounts.check).not.toHaveBeenCalled()
    off()
  })

  it('joins no open offer when the limit lifts while its task is looked up', async () => {
    const off = installSwarmRestart(() => deps)
    await noteSwarmStop(W1, LIMIT, () => WORDS)
    expect(groups()).toHaveLength(1)
    let answer!: () => void
    ;(deps.swarm.getTasks as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve({ success: true, data: [] }) }))
    const stopping = noteSwarmStop(W2, LIMIT, () => WORDS)
    await vi.advanceTimersByTimeAsync(10)
    await noteSwarmStop(W2, WORKING)
    answer()
    await stopping
    expect(groups()[0].workers.map((x) => x.terminalId)).toEqual(['w1'])
    expect(messages()).toEqual([offeredMessage(W1, LIMIT.summary)])
    off()
  })

  it('leaves an offer that is restarting its worker alone', async () => {
    const off = installSwarmRestart(() => deps)
    await noteSwarmStop(W1, LIMIT)
    useTerminalStore.getState().putSwarmRestart({ ...groups()[0], phase: { kind: 'restarting', targetId: 'acc_c' } })
    await noteSwarmStop(W1, WORKING)
    expect(groups()[0].workers.map((w) => w.terminalId)).toEqual(['w1'])
    expect(messages()).toHaveLength(1)
    off()
  })

  it('still ends the stop when no offer is installed, and when the hook throws', async () => {
    await noteWorkerStatus(W1, LIMIT)
    await noteWorkerStatus(W1, WORKING)
    await noteWorkerStatus(W1, LIMIT)
    expect(messages()).toHaveLength(2)
    setSwarmWorkingAgain(async () => { throw new Error('hook broke') })
    await expect(noteWorkerStatus(W1, WORKING)).resolves.toBeUndefined()
    await noteWorkerStatus(W1, LIMIT)
    expect(messages()).toHaveLength(3)
  })
})

// SWARM-R1 N1: a close-and-reassign deferred under a relaunch lock is cancelled with the rest of the worker's
// timers, and a worker taken off the swarm while on an offer is told to the conductor, which waits on Termpolis.
describe('a close-and-reassign that waits for a relaunch to let go of its worker (N1, R30)', () => {
  const closeAndReassign = (): string[] => messages().filter((m) => m.includes('close its terminal, then give its task to another installed agent'))
  const SWITCHED: SwitchOutcome = { kind: 'switched', resumed: true, sessionId: 'sess-1' }

  beforeEach(async () => {
    useTerminalStore.setState({ swarmAgents: [{ terminalId: 'w1', agentName: 'Claude', role: 'Build UI', status: 'blocked' }] })
    await offerRestart(W1, LIMIT, () => WORDS, deps)
  })

  it('does not fire once a hand switch that held the worker restarted it (declined under the lock)', async () => {
    useTerminalStore.getState().beginRelaunch('w1', 'account')
    await declineRestart(groups()[0].id, deps)
    useTerminalStore.getState().endRelaunch('w1')
    await noteWorkerSwitched('w1', SWITCHED, deps)
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS * 4)
    expect(closeAndReassign()).toEqual([])
    expect(messages()[messages().length - 1]).toBe(restartedMessage(W1))
  })

  it('does not fire once the 5 minutes ran out under the lock and the hand switch then restarted the worker', async () => {
    useTerminalStore.getState().beginRelaunch('w1', 'account')
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS + 100)
    useTerminalStore.getState().endRelaunch('w1')
    await noteWorkerSwitched('w1', SWITCHED, deps)
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS * 4)
    expect(closeAndReassign()).toEqual([])
  })

  it('does fire once, after the lock lets go, when that relaunch did not restart it (declined under the lock)', async () => {
    useTerminalStore.getState().beginRelaunch('w1', 'account')
    await declineRestart(groups()[0].id, deps)
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS * 3)
    expect(closeAndReassign()).toEqual([])
    useTerminalStore.getState().endRelaunch('w1')
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS * 3)
    expect(closeAndReassign()).toHaveLength(1)
  })

  it('does not fire for a worker that is at work again by itself while the close waited', async () => {
    useTerminalStore.getState().beginRelaunch('w1', 'account')
    await declineRestart(groups()[0].id, deps)
    await withdrawFromOffer(W1, deps)
    useTerminalStore.getState().endRelaunch('w1')
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS * 4)
    expect(closeAndReassign()).toEqual([])
  })

  // SWARM-R2 F4a: the lock is checked when the five minutes run out, not only when the close is made. The conductor is
  // told nothing either way (reassign waits too), so the card is what shows it: it stays on screen with its worker while
  // a hand switch holds the worker, and goes only after the lock lets go.
  it('keeps the worker on its card while a hand switch holds it when the five minutes run out, and ends the offer after', async () => {
    useTerminalStore.getState().beginRelaunch('w1', 'account')
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS + LOCK_RECHECK_MS * 3)
    expect(groups()).toHaveLength(1)
    expect(groups()[0].workers.map((w) => w.terminalId)).toEqual(['w1'])
    expect(groups()[0].phase).toEqual({ kind: 'offered' })
    expect(closeAndReassign()).toEqual([])
    useTerminalStore.getState().endRelaunch('w1')
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS * 2)
    expect(groups()).toEqual([])
    expect(closeAndReassign()).toHaveLength(1)
  })

  // SWARM-R2 F2: the clear that a new swarm makes takes a waiting close down too: it belongs to the last swarm's worker, and
  // would tell the next conductor about it once the lock let go.
  it('is cancelled by a clear of the swarm\'s offers, and tells no one when the lock lets go', async () => {
    useTerminalStore.getState().beginRelaunch('w1', 'account')
    await declineRestart(groups()[0].id, deps)
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS * 2)
    clearSwarmRestarts(deps)
    useTerminalStore.getState().endRelaunch('w1')
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS * 4)
    expect(closeAndReassign()).toEqual([])
  })

  it('keeps one waiting close for a worker, not one for each time it was asked', async () => {
    useTerminalStore.getState().beginRelaunch('w1', 'account')
    await declineRestart(groups()[0].id, deps)
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await declineRestart(groups()[0].id, deps)
    useTerminalStore.getState().endRelaunch('w1')
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS * 4)
    expect(closeAndReassign()).toHaveLength(1)
  })
})

describe('a worker closed while it was on an offer (N7)', () => {
  const live = (...ids: string[]): ReadonlySet<string> => new Set(ids)
  const closedMessageOf = (w: typeof W1): string => closedBeforeMessage(w)

  beforeEach(async () => {
    useTerminalStore.setState({ swarmAgents: [{ terminalId: 'w1', agentName: 'Claude', role: 'Build UI', status: 'blocked' }, { terminalId: 'w2', agentName: 'Claude', role: 'Tests', status: 'blocked' }] })
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await offerRestart(W2, LIMIT, () => WORDS, deps)
  })

  it('leaves the offer, stops its clock and tells the conductor it was closed, when the user closed its pane', async () => {
    useTerminalStore.setState({ terminals: [worker('w2')] })
    const clear = vi.spyOn(deps, 'clearTimer')
    await pruneSwarmRestarts(live('w2'), deps)
    expect(clear).toHaveBeenCalledTimes(1)
    expect(groups()[0].workers.map((w) => w.terminalId)).toEqual(['w2'])
    expect(messages()[messages().length - 1]).toBe(closedMessageOf(W1))
    // Its clock is gone: the 5 minutes run out for w2 alone.
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS)
    expect(messages().filter((m) => m.includes('terminal w1')).length).toBe(2)
    expect(messages().filter((m) => m.includes('terminal w2') && m.includes('close its terminal'))).toHaveLength(1)
  })

  it('takes the offer down with its last worker', async () => {
    useTerminalStore.setState({ terminals: [] })
    await pruneSwarmRestarts(live(), deps)
    expect(groups()).toEqual([])
    expect(messages().filter((m) => m === closedMessageOf(W1) || m === closedMessageOf(W2))).toHaveLength(2)
  })

  it('takes a worker off an offer that is asking its question like one that is asking for the account', async () => {
    useTerminalStore.setState({ accountsView: view([{ ...MAIN, autoOffer: false }, CODEDEV, WORK]), swarmRestarts: [] })
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await offerRestart(W2, LIMIT, () => WORDS, deps)
    await restartOn(groups()[0].id, 'acc_c', deps)
    expect(groups()[0].phase.kind).toBe('confirm')
    useTerminalStore.setState({ terminals: [worker('w2')] })
    await pruneSwarmRestarts(live('w2'), deps)
    expect(groups()[0].workers.map((w) => w.terminalId)).toEqual(['w2'])
    expect(groups()[0].phase.kind).toBe('confirm')
    expect(messages()[messages().length - 1]).toBe(closedMessageOf(W1))
  })

  it('tells the conductor nothing of a worker the conductor closed itself', async () => {
    noteConductorClosed('w1')
    useTerminalStore.setState({ terminals: [worker('w2')] })
    const before = messages().length
    await pruneSwarmRestarts(live('w2'), deps)
    expect(messages()).toHaveLength(before)
    expect(groups()[0].workers.map((w) => w.terminalId)).toEqual(['w2'])
  })

  it('leaves a restart under way, a finished offer and the conductor\'s offer alone', async () => {
    useTerminalStore.getState().putSwarmRestart({ ...groups()[0], id: 'under-way', phase: { kind: 'restarting', targetId: 'acc_c' } })
    useTerminalStore.getState().putSwarmRestart({ ...groups()[0], id: 'finished', phase: { kind: 'done', lines: ['x'] } })
    useTerminalStore.getState().putSwarmRestart({ id: 'cond', conductor: true, agent: 'claude', accountId: 'acc_m', words: WORDS, resetsAt: null, workers: [], targets: ['acc_c'], phase: { kind: 'offered' } })
    const before = groups().map((g) => g.id)
    await pruneSwarmRestarts(live('w1', 'w2'), deps)
    expect(groups().map((g) => g.id)).toEqual(before)
    await pruneSwarmRestarts(live(), deps)
    expect(groups().map((g) => g.id).sort()).toEqual(['cond', 'finished', 'under-way'])
  })

  it('tells the conductor when its close-and-reassign finds the worker gone, at a decline and at the end of the wait', async () => {
    useTerminalStore.setState({ terminals: [worker('w2')] })
    await declineRestart(groups()[0].id, deps)
    expect(messages()).toContain(closedMessageOf(W1))
    expect(messages()).toContain(reassignOf(W2))
    // The wait runs out for a worker closed meanwhile: told that, not to close it.
    await offerRestart(W2, LIMIT, () => WORDS, deps)
    useTerminalStore.setState({ terminals: [] })
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS)
    expect(messages()).toContain(closedMessageOf(W2))
    expect(messages().filter((m) => m === reassignOf(W2))).toHaveLength(1)
  })

  it('says why a restart of a closed worker did not happen, and tells the conductor unless it closed it', async () => {
    const id = groups()[0].id
    useTerminalStore.setState({ terminals: [worker('w2')] })
    await restartOn(id, 'acc_c', deps)
    expect(groups().find((g) => g.id === id)!.phase).toEqual({
      kind: 'done',
      lines: ['Claude (Build UI): it was closed, so it wasn\'t restarted.', 'Claude (Tests): on codedev, its conversation resumed.'],
    })
    expect(messages()).toContain(closedMessageOf(W1))
    // The conductor closed the other itself: its line says so, and it is told nothing.
    noteConductorClosed('w2')
    useTerminalStore.setState({ terminals: [] })
    useTerminalStore.getState().putSwarmRestart({ ...groups()[0], id: 'again', workers: [{ ...W2, summary: LIMIT.summary }], phase: { kind: 'offered' } })
    const n = messages().length
    await restartOn('again', 'acc_c', deps)
    expect(groups().find((g) => g.id === 'again')!.phase).toEqual({ kind: 'done', lines: ['Claude (Tests): the conductor closed it, so it wasn\'t restarted.'] })
    expect(messages()).toHaveLength(n)
  })

  it('names its task, when it had one, in what the conductor is told', () => {
    expect(closedBeforeMessage({ ...W1, taskId: 'task-1' })).toContain('taskId task-1')
    expect(closedBeforeMessage(W1)).not.toContain('taskId')
    expect(closedBeforeMessage(W1)).toContain('give it to another installed agent')
  })

  it('forgets the worker\'s offers and clocks when the swarm is cleared, and tells no one', async () => {
    const n = messages().length
    const clear = vi.spyOn(deps, 'clearTimer')
    clearSwarmRestarts(deps)
    expect(clear).toHaveBeenCalledTimes(2)
    expect(groups()).toEqual([])
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS)
    expect(messages()).toHaveLength(n)
  })
})

describe('the conductor\'s run-again offer reads main\'s accounts, as the worker offer does (N6)', () => {
  it('leaves out an account main already holds as out of usage', async () => {
    const out = { ...CODEDEV, limit: { seenAt: NOW - 1000, resetsAt: NOW + 3_600_000, text: "You've hit your session limit", scope: 'account' as const } }
    ;(deps.accounts.list as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: view([MAIN, out, WORK]) })
    expect(await offerConductorRun(WORDS, 'acc_m', deps)).toBe(false)
    expect(groups()).toEqual([])
  })

  it('records the limit before it reads the view, and uses the view it read', async () => {
    const order: string[] = []
    ;(deps.accounts.noteLimit as ReturnType<typeof vi.fn>).mockImplementation(async () => { order.push('noteLimit'); return { success: true, data: undefined } })
    ;(deps.accounts.list as ReturnType<typeof vi.fn>).mockImplementation(async () => { order.push('list'); return { success: true, data: view([MAIN, CODEDEV, WORK]) } })
    expect(await offerConductorRun(WORDS, 'acc_m', deps)).toBe(true)
    expect(order).toEqual(['noteLimit', 'list'])
    expect(groups()[0]).toMatchObject({ conductor: true, targets: ['acc_c'] })
  })

  it('offers nothing when the account it ran on is gone from main\'s accounts meanwhile', async () => {
    ;(deps.accounts.list as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: view([CODEDEV, WORK]) })
    expect(await offerConductorRun(WORDS, 'acc_m', deps)).toBe(false)
    expect(groups()).toEqual([])
  })

  it('goes on with the view it had when main cannot be read', async () => {
    ;(deps.accounts.list as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('gone'))
    ;(deps.accounts.noteLimit as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('gone'))
    expect(await offerConductorRun(WORDS, 'acc_m', deps)).toBe(true)
    ;(deps.accounts.list as ReturnType<typeof vi.fn>).mockResolvedValue({ success: false, error: 'x' })
    useTerminalStore.setState({ swarmRestarts: [] })
    expect(await offerConductorRun(WORDS, 'acc_m', deps)).toBe(true)
  })
})

describe('a worker hand-switched while the offer asks its question (GAPS)', () => {
  it('leaves the offer in its confirm phase like the offer\'s other phases', async () => {
    useTerminalStore.setState({ accountsView: view([{ ...MAIN, autoOffer: false }, CODEDEV, WORK]), swarmAgents: [{ terminalId: 'w1', agentName: 'Claude', role: 'Build UI', status: 'blocked' }, { terminalId: 'w2', agentName: 'Claude', role: 'Tests', status: 'blocked' }] })
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await offerRestart(W2, LIMIT, () => WORDS, deps)
    await restartOn(groups()[0].id, 'acc_c', deps)
    expect(groups()[0].phase.kind).toBe('confirm')
    await noteWorkerSwitched('w1', { kind: 'switched', resumed: true }, deps)
    expect(groups()[0].workers.map((w) => w.terminalId)).toEqual(['w2'])
    expect(groups()[0].phase.kind).toBe('confirm')
  })

  it('takes a worker at work again off a question that was open for it, and tells the conductor', async () => {
    useTerminalStore.setState({ accountsView: view([{ ...MAIN, autoOffer: false }, CODEDEV, WORK]), swarmAgents: [{ terminalId: 'w1', agentName: 'Claude', role: 'Build UI', status: 'blocked' }] })
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await restartOn(groups()[0].id, 'acc_c', deps)
    expect(groups()[0].phase.kind).toBe('confirm')
    await withdrawFromOffer(W1, deps)
    expect(groups()).toEqual([])
    expect(messages()[messages().length - 1]).toBe(withdrawnMessage(W1))
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS)
    expect(closeAndReassignCount()).toBe(0)
  })
})
const closeAndReassignCount = (): number => messages().filter((m) => m.includes('close its terminal, then give its task to another installed agent')).length

// WHOLE-R1-F2 / UI-R1-J (account-switcher-ui.md 2.3): the sign-in sheet opens from the swarm offer. An account that is
// signed out is a way out once it is signed in, so the offer names it with "Sign in to <it> and restart".
describe('the swarm offer and an account that is signed out (UI addendum 2.3)', () => {
  const signedOut = (...ids: string[]): void => {
    ;(deps.accounts.check as ReturnType<typeof vi.fn>).mockImplementation(async (id: string) => ({
      success: true as const,
      data: { ...MAIN, id, identity: { email: null, signedIn: !ids.includes(id), checkedAt: NOW, source: 'auth-status' as const } },
    }))
  }
  const stopped = async (): Promise<boolean> => {
    useTerminalStore.setState({ swarmAgents: [{ terminalId: 'w1', agentName: 'Claude', role: 'Build UI', status: 'blocked' }] })
    return offerRestart(W1, LIMIT, () => WORDS, deps)
  }

  // A signed-out account is listed beside a real target, never alone (SWARM-R2 F1): a worker's offer exists only when
  // something can take it over now, so the conductor is never held for a restart that waits on a sign-in.
  const third = row({ id: 'acc_t', label: 'third', profile: '/h/.claude-third', isDefault: false, order: 3, lastEmail: 't@example.test' })
  const withSignedOutThird = (): void => {
    useTerminalStore.setState({ accountsView: view([MAIN, CODEDEV, third, WORK]) })
    signedOut('acc_t')
  }

  it('is no offer when the only other account is signed out: no card, no clock, the conductor is told as in v1.54.0', async () => {
    signedOut('acc_c')
    expect(await stopped()).toBe(false)
    expect(groups()).toEqual([])
    expect(messages()).toEqual([])
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS * 2)
    expect(messages()).toEqual([])
    expect(useTerminalStore.getState().signInSheet).toBeNull()
  })

  it('lists the signed-in accounts to restart on and the signed-out ones to sign in to, each apart', async () => {
    withSignedOutThird()
    expect(await stopped()).toBe(true)
    expect(groups()[0]).toMatchObject({ targets: ['acc_c'], signIn: ['acc_t'] })
  })

  it('is not offered when no other account is signed in or could be: the conductor is told as in v1.54.0', async () => {
    signedOut('acc_c')
    useTerminalStore.setState({ accountsView: view([MAIN, { ...CODEDEV, connect: false }, WORK]) })
    expect(await stopped()).toBe(false)
    expect(groups()).toEqual([])
  })

  it('leaves out a signed-out account a worker could not run on after signing in, and one out of usage or the same sign-in', async () => {
    const out = { ...CODEDEV, id: 'acc_o', label: 'out', limit: { seenAt: NOW - 1000, resetsAt: NOW + 3_600_000, text: "You've hit your session limit", scope: 'account' as const } }
    const unbypassed = { ...CODEDEV, id: 'acc_b', label: 'nobypass', bypassReady: false }
    const same = { ...CODEDEV, id: 'acc_s', label: 'same', lastEmail: MAIN.lastEmail }
    useTerminalStore.setState({ accountsView: view([MAIN, out, unbypassed, same, WORK]) })
    signedOut('acc_o', 'acc_b', 'acc_s')
    expect(await stopped()).toBe(false)
  })

  it('leaves a signed-out account out of the sign-in list when it is out of usage on the model the worker ran out on', async () => {
    const opusOut = { ...third, limit: { seenAt: NOW - 1000, resetsAt: NOW + 3_600_000, text: "You've hit your Opus limit", scope: 'model' as const, model: 'Opus' } }
    useTerminalStore.setState({ accountsView: view([MAIN, CODEDEV, opusOut, WORK]) })
    ;(deps.accounts.list as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: view([MAIN, CODEDEV, opusOut, WORK]) })
    signedOut('acc_t')
    useTerminalStore.setState({ swarmAgents: [{ terminalId: 'w1', agentName: 'Claude', role: 'Build UI', status: 'blocked' }] })
    expect(await offerRestart(W1, { status: 'blocked', summary: "You've hit your Opus limit" }, () => "You've hit your Opus limit", deps)).toBe(true)
    expect(groups()[0].targets).toEqual(['acc_c'])
    expect(groups()[0].signIn).toBeUndefined()
  })

  it('stops the clock while the user signs in, opens the sheet for that account, and restarts the worker when it finished', async () => {
    withSignedOutThird()
    await stopped()
    signInThenRestart(groups()[0].id, 'acc_t', deps)
    expect(useTerminalStore.getState().signInSheet).toMatchObject({ accountId: 'acc_t', then: expect.any(Function), doneLabel: 'Restart it on third', cancelled: expect.any(Function) })
    // The 5 minutes pass with the sheet open: the conductor is not told to reassign.
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS * 2)
    expect(messages()).toEqual([offeredMessage(W1, LIMIT.summary)])
    // Signed in: the restart goes on.
    useTerminalStore.getState().signInSheet!.then!()
    await vi.advanceTimersByTimeAsync(10)
    expect(deps.accounts.switchAccount).toHaveBeenCalled()
    expect(messages()[messages().length - 1]).toBe(restartedMessage(W1))
  })

  it('names an account the view no longer holds as "that account" on the sheet\'s button', async () => {
    withSignedOutThird()
    await stopped()
    useTerminalStore.setState({ accountsView: view([MAIN, WORK]) })
    signInThenRestart(groups()[0].id, 'acc_t', deps)
    expect(useTerminalStore.getState().signInSheet).toMatchObject({ accountId: 'acc_t', doneLabel: 'Restart it on that account' })
  })

  it('starts no clock when the sheet is closed after the offer went away or moved on', async () => {
    withSignedOutThird()
    await stopped()
    const id = groups()[0].id
    signInThenRestart(id, 'acc_t', deps)
    const cancelled = useTerminalStore.getState().signInSheet!.cancelled!
    // The offer is restarting its workers now (something else began it), or is gone: nothing waits any more.
    useTerminalStore.getState().putSwarmRestart({ ...groups()[0], phase: { kind: 'restarting', targetId: 'acc_t' } })
    cancelled()
    useTerminalStore.getState().dropSwarmRestart(id)
    cancelled()
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS * 2)
    expect(messages()).toEqual([offeredMessage(W1, LIMIT.summary)])
  })

  // UI2-1: the sheet closed (Esc, the X, Cancel) after the sign-in finished. The card's lists are a snapshot of the offer's
  // time, so it would go on offering a second sign-in (with its re-sign-in warning) to an account that is signed in.
  describe('when the sheet is closed after the sign-in finished', () => {
    const signedInNow = (): AccountsView => view([MAIN, CODEDEV, { ...third, identity: { email: 't@example.test', signedIn: true, checkedAt: NOW, source: 'auth-status' as const } }, WORK])
    const closedAfterSignIn = async (): Promise<void> => {
      withSignedOutThird()
      await stopped()
      signInThenRestart(groups()[0].id, 'acc_t', deps)
      ;(deps.accounts.list as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: signedInNow() })
      useTerminalStore.getState().signInSheet!.cancelled!()
      await vi.advanceTimersByTimeAsync(10)
    }

    it('moves the account from the sign-in list to the restart list, and keeps the others', async () => {
      await closedAfterSignIn()
      expect(groups()[0]).toMatchObject({ targets: ['acc_c', 'acc_t'], phase: { kind: 'offered' } })
      expect(groups()[0].signIn).toBeUndefined()
      expect(useTerminalStore.getState().accountsView?.accounts.find((a) => a.id === 'acc_t')?.identity?.signedIn).toBe(true)
    })

    it('keeps the sign-in of another account that is still signed out', async () => {
      const fourth = row({ id: 'acc_f', label: 'fourth', profile: '/h/.claude-fourth', isDefault: false, order: 4, lastEmail: 'f@example.test' })
      useTerminalStore.setState({ accountsView: view([MAIN, CODEDEV, third, fourth, WORK]) })
      signedOut('acc_t', 'acc_f')
      await stopped()
      expect(groups()[0].signIn).toEqual(['acc_t', 'acc_f'])
      signInThenRestart(groups()[0].id, 'acc_t', deps)
      ;(deps.accounts.list as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: view([MAIN, CODEDEV, { ...third, identity: { email: 't@example.test', signedIn: true, checkedAt: NOW, source: 'auth-status' as const } }, fourth, WORK]) })
      useTerminalStore.getState().signInSheet!.cancelled!()
      await vi.advanceTimersByTimeAsync(10)
      expect(groups()[0]).toMatchObject({ targets: ['acc_c', 'acc_t'], signIn: ['acc_f'] })
    })

    it('changes nothing when the account is still signed out, main cannot be read, or the offer moved on', async () => {
      withSignedOutThird()
      await stopped()
      const id = groups()[0].id
      const before = groups()[0]
      signInThenRestart(id, 'acc_t', deps)
      const cancelled = useTerminalStore.getState().signInSheet!.cancelled!
      // Still signed out in main's view.
      ;(deps.accounts.list as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: view([MAIN, CODEDEV, third, WORK]) })
      cancelled()
      await vi.advanceTimersByTimeAsync(10)
      expect(groups()[0]).toEqual(before)
      // main answers with a failure, or throws.
      ;(deps.accounts.list as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ success: false, error: 'x' })
      cancelled()
      await vi.advanceTimersByTimeAsync(10)
      expect(groups()[0]).toEqual(before)
      ;(deps.accounts.list as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('gone'))
      cancelled()
      await vi.advanceTimersByTimeAsync(10)
      expect(groups()[0]).toEqual(before)
      // Signed in, but the offer is already restarting (or gone) by the time main answers: it is left alone.
      ;(deps.accounts.list as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
        useTerminalStore.getState().putSwarmRestart({ ...groups()[0], phase: { kind: 'restarting', targetId: 'acc_c' } })
        return { success: true, data: signedInNow() }
      })
      cancelled()
      await vi.advanceTimersByTimeAsync(10)
      expect(groups()[0]).toMatchObject({ phase: { kind: 'restarting' }, targets: ['acc_c'], signIn: ['acc_t'] })
    })

    it('ignores an account that was never on the card\'s sign-in list', async () => {
      withSignedOutThird()
      await stopped()
      signInThenRestart(groups()[0].id, 'acc_t', deps)
      const cancelled = useTerminalStore.getState().signInSheet!.cancelled!
      useTerminalStore.getState().putSwarmRestart({ ...groups()[0], signIn: [] })
      ;(deps.accounts.list as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: signedInNow() })
      cancelled()
      await vi.advanceTimersByTimeAsync(10)
      expect(groups()[0]).toMatchObject({ targets: ['acc_c'], signIn: [] })
    })
  })

  it('runs the clock again when the sheet is closed without signing in', async () => {
    withSignedOutThird()
    await stopped()
    signInThenRestart(groups()[0].id, 'acc_t', deps)
    useTerminalStore.getState().signInSheet!.cancelled!()
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS - 10)
    expect(messages()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(20)
    expect(messages()[messages().length - 1]).toBe(reassignOf(W1))
  })

  it('names all of the workers when it restarts several, and does nothing for an offer that is gone or past asking', async () => {
    withSignedOutThird()
    useTerminalStore.setState({ swarmAgents: [{ terminalId: 'w1', agentName: 'Claude', role: 'Build UI', status: 'blocked' }, { terminalId: 'w2', agentName: 'Claude', role: 'Tests', status: 'blocked' }] })
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await offerRestart(W2, LIMIT, () => WORDS, deps)
    const id = groups()[0].id
    signInThenRestart(id, 'acc_t', deps)
    expect(useTerminalStore.getState().signInSheet).toMatchObject({ accountId: 'acc_t', doneLabel: 'Restart all on third' })
    useTerminalStore.getState().closeSignInSheet()
    signInThenRestart('nope', 'acc_t', deps)
    expect(useTerminalStore.getState().signInSheet).toBeNull()
    useTerminalStore.getState().putSwarmRestart({ ...groups()[0], phase: { kind: 'restarting', targetId: 'acc_t' } })
    signInThenRestart(id, 'acc_t', deps)
    expect(useTerminalStore.getState().signInSheet).toBeNull()
  })

  it('is offered for the conductor\'s run-again card too, where its bypass is ready', async () => {
    signedOut('acc_c')
    useTerminalStore.setState({ accountsView: view([MAIN, CODEDEV, { ...MAIN, id: 'acc_n', label: 'nobypass', order: 3, isDefault: false, profile: '/h/.claude-n', bypassReady: false }, WORK]) })
    signedOut('acc_c', 'acc_n')
    expect(await offerConductorRun(WORDS, 'acc_m', deps)).toBe(true)
    expect(groups()[0]).toMatchObject({ conductor: true, targets: [], signIn: ['acc_c'] })
  })
})

// SWARM-R3-3 (R11): the clear lets go of every timer AND of the handles it kept: a second clear finds none to cancel again, and a new swarm's
// offer for the same terminal starts and withdraws cleanly.
describe('clearSwarmRestarts forgets what it cancelled (SWARM-R3-3)', () => {
  const closeAndReassign = (): string[] => messages().filter((m) => m.includes('close its terminal, then give its task to another installed agent'))

  it('cancels each timer once: a second clear cancels none, and the next offer for the same worker is clean', async () => {
    const clearTimer = vi.fn((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>))
    deps = makeDeps({ clearTimer })
    ;(window as any).swarmAPI = deps.swarm
    useTerminalStore.setState({ swarmAgents: [{ terminalId: 'w1', agentName: 'Claude', role: 'Build UI', status: 'blocked' }] })
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    useTerminalStore.getState().beginRelaunch('w1', 'account')
    await declineRestart(groups()[0].id, deps)
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS * 2)
    clearSwarmRestarts(deps)
    const cancelled = clearTimer.mock.calls.length
    expect(cancelled).toBeGreaterThan(0)
    clearSwarmRestarts(deps)
    expect(clearTimer).toHaveBeenCalledTimes(cancelled)
    useTerminalStore.getState().endRelaunch('w1')
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    expect(groups()).toHaveLength(1)
    await declineRestart(groups()[0].id, deps)
    expect(closeAndReassign()).toHaveLength(1)
  })

  // X06d: the sign-in list is judged on the model the worker ran out on, not on whatever the words say once they are read again.
  it('keeps a signed-out account out of the sign-in list for the model the worker hit, and lists it for an account-wide limit', async () => {
    const third = row({ id: 'acc_t', label: 'third', profile: '/h/.claude-third', isDefault: false, order: 3, lastEmail: 't@example.test' })
    const opusOut = { ...third, limit: { seenAt: NOW - 1000, resetsAt: NOW + 3_600_000, text: "You've hit your Opus limit", scope: 'model' as const, model: 'Opus' } }
    useTerminalStore.setState({ accountsView: view([MAIN, CODEDEV, opusOut, WORK]), swarmAgents: [{ terminalId: 'w1', agentName: 'Claude', role: 'Build UI', status: 'blocked' }] })
    ;(deps.accounts.list as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: view([MAIN, CODEDEV, opusOut, WORK]) })
    ;(deps.accounts.check as ReturnType<typeof vi.fn>).mockImplementation(async (id: string) => ({
      success: true as const, data: { ...MAIN, id, identity: { email: null, signedIn: id !== 'acc_t', checkedAt: NOW, source: 'auth-status' as const } },
    }))
    expect(await offerRestart(W1, { status: 'blocked', summary: "You've hit your Opus limit" }, () => "You've hit your Opus limit", deps)).toBe(true)
    expect(groups()[0].signIn).toBeUndefined()
    useTerminalStore.setState({ swarmRestarts: [] })
    expect(await offerRestart(W1, LIMIT, () => WORDS, deps)).toBe(true)
    expect(groups()[0].signIn).toEqual(['acc_t'])
  })
})

// SWARM-R3-4 (MW2-1, mitigated): a healthy worker whose answer quotes a limit reads as stopped, as in v1.54.0, but the stop now also records
// that limit against the account until its reset time (up to a day), which benches the account for the chooser, the launch ask and every
// later offer. A worker read at work again after such a stop was not stopped (or the limit lifted): the limit the stop recorded goes, as
// "Mark available" would take it, unless the user acted on it (a restart accepted it).
describe('a stop that recorded a limit, and the worker working again (SWARM-R3-4)', () => {
  const stop = async (): Promise<void> => {
    useTerminalStore.setState({ swarmAgents: [{ terminalId: 'w1', agentName: 'Claude', role: 'Build UI', status: 'blocked' }] })
    await offerRestart(W1, LIMIT, () => WORDS, deps)
  }
  const cleared = (): string[] => (deps.accounts.clearLimit as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as string)

  it('takes the limit it recorded back when the worker with an open offer is read at work again', async () => {
    await stop()
    expect((deps.accounts.noteLimit as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0])).toEqual(['acc_m'])
    await withdrawFromOffer(W1, deps)
    expect(cleared()).toEqual(['acc_m'])
    // The view is read again after the limit goes, as it was after it was recorded.
    expect(deps.accounts.list).toHaveBeenCalledTimes(2)
  })

  it('takes it back too when there was no offer to withdraw (no other account was a way out)', async () => {
    useTerminalStore.setState({ accountsView: view([MAIN]) })
    useTerminalStore.setState({ swarmAgents: [{ terminalId: 'w1', agentName: 'Claude', role: 'Build UI', status: 'blocked' }] })
    expect(await offerRestart(W1, LIMIT, () => WORDS, deps)).toBe(false)
    expect(groups()).toEqual([])
    await withdrawFromOffer(W1, deps)
    expect(cleared()).toEqual(['acc_m'])
    // And once: a second read at work has nothing of its own to take back.
    await withdrawFromOffer(W1, deps)
    expect(cleared()).toEqual(['acc_m'])
  })

  it('takes it back for a worker whose offer was declined, once it is at work again', async () => {
    await stop()
    await declineRestart(groups()[0].id, deps)
    await withdrawFromOffer(W1, deps)
    expect(cleared()).toEqual(['acc_m'])
  })

  it('never takes it back once the user acted on it: a restart accepted the limit, and the worker at work on the other account says nothing of it', async () => {
    await stop()
    await restartOn('g1', 'acc_c', deps)
    await withdrawFromOffer(W1, deps)
    expect(cleared()).toEqual([])
  })

  // CH4-5: the account's limit is one record, and two workers' stops can stand on it. One of them at work again says nothing of the other.
  it('keeps the limit while another worker\'s stop on the same account still stands, and takes it back with the last one', async () => {
    useTerminalStore.setState({ swarmAgents: [
      { terminalId: 'w1', agentName: 'Claude', role: 'Build UI', status: 'blocked' },
      { terminalId: 'w2', agentName: 'Claude', role: 'Tests', status: 'blocked' },
    ] })
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await offerRestart(W2, LIMIT, () => WORDS, deps)
    expect(groups()[0].workers.map((w) => w.terminalId)).toEqual(['w1', 'w2'])
    await withdrawFromOffer(W1, deps)
    expect(cleared()).toEqual([])
    expect(groups()[0].workers.map((w) => w.terminalId)).toEqual(['w2'])
    await withdrawFromOffer(W2, deps)
    expect(cleared()).toEqual(['acc_m'])
  })

  it('never takes it back for a worker whose stop recorded nothing', async () => {
    await withdrawFromOffer(W1, deps)
    expect(cleared()).toEqual([])
  })

  it('keeps the view it had when the accounts cannot be read again after the limit goes', async () => {
    await stop()
    const before = useTerminalStore.getState().accountsView
    ;(deps.accounts.list as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ success: false, error: 'busy' })
    await withdrawFromOffer(W1, deps)
    expect(cleared()).toEqual(['acc_m'])
    expect(useTerminalStore.getState().accountsView).toBe(before)
  })

  it('goes on withdrawing the offer when the account will not take the limit back', async () => {
    await stop()
    ;(deps.accounts.clearLimit as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('gone'))
    await withdrawFromOffer(W1, deps)
    expect(groups()).toEqual([])
    expect(messages()[messages().length - 1]).toBe(withdrawnMessage(W1))
  })

  it('forgets what a cleared swarm\'s workers recorded, so a new swarm\'s worker with the same terminal id takes nothing back', async () => {
    await stop()
    clearSwarmRestarts(deps)
    await withdrawFromOffer(W1, deps)
    expect(cleared()).toEqual([])
  })

  it('is what the worker reading at work again does, from the stop tracker', async () => {
    useTerminalStore.setState({ swarmAgents: [{ terminalId: 'w1', agentName: 'Claude', role: 'Build UI', status: 'blocked' }] })
    setSwarmWorkingAgain((worker) => withdrawFromOffer(worker, deps))
    try {
      await noteWorkerStatus(W1, { status: 'blocked', summary: 'usage limit reached (resets 3pm)' }, (w, r, words) => offerRestart(w, r, words, deps), () => WORDS)
      expect(groups()).toHaveLength(1)
      expect(cleared()).toEqual([])
      await noteWorkerStatus(W1, { status: 'working', summary: 'working' }, undefined)
      expect(cleared()).toEqual(['acc_m'])
      expect(groups()).toEqual([])
    } finally {
      setSwarmWorkingAgain(null)
    }
  })
})

describe('a stop record of a worker that left the swarm stands on nothing (SWARM-m2)', () => {
  const cleared = (): string[] => (deps.accounts.clearLimit as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as string)
  it('a worker whose pane was closed no longer stands on the account limit', async () => {
    useTerminalStore.setState({ swarmAgents: [
      { terminalId: 'w1', agentName: 'Claude', role: 'Build UI', status: 'blocked' },
      { terminalId: 'w2', agentName: 'Claude', role: 'Tests', status: 'blocked' },
    ] })
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await offerRestart(W2, LIMIT, () => WORDS, deps)
    // w1's pane is closed (by the user or the conductor)
    useTerminalStore.setState({ terminals: [worker('w2')] })
    await pruneSwarmRestarts(new Set(['w2']), deps)
    expect(groups()[0].workers.map((w) => w.terminalId)).toEqual(['w2'])
    await withdrawFromOffer(W2, deps)
    expect(cleared()).toEqual(['acc_m'])
  })
  it('a worker timed out, reassigned and closed no longer stands on the account limit', async () => {
    useTerminalStore.setState({ swarmAgents: [
      { terminalId: 'w1', agentName: 'Claude', role: 'Build UI', status: 'blocked' },
      { terminalId: 'w2', agentName: 'Claude', role: 'Tests', status: 'blocked' },
    ] })
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS + 10)
    expect(groups()).toEqual([])
    useTerminalStore.setState({ terminals: [worker('w2')] })
    await offerRestart(W2, LIMIT, () => WORDS, deps)
    await withdrawFromOffer(W2, deps)
    expect(cleared()).toEqual(['acc_m'])
  })
  it('with no other account to offer (D13), a closed worker no longer stands on the limit', async () => {
    useTerminalStore.setState({ accountsView: view([MAIN, WORK]), swarmAgents: [
      { terminalId: 'w1', agentName: 'Claude', role: 'Build UI', status: 'blocked' },
      { terminalId: 'w2', agentName: 'Claude', role: 'Tests', status: 'blocked' },
    ] })
    expect(await offerRestart(W1, LIMIT, () => WORDS, deps)).toBe(false)
    useTerminalStore.setState({ terminals: [worker('w2')] })
    expect(await offerRestart(W2, LIMIT, () => WORDS, deps)).toBe(false)
    await withdrawFromOffer(W2, deps)
    expect(cleared()).toEqual(['acc_m'])
  })
  it('a worker still open on the account keeps its limit up (CH4-5)', async () => {
    await offerRestart(W1, LIMIT, () => WORDS, deps)
    await offerRestart(W2, LIMIT, () => WORDS, deps)
    await withdrawFromOffer(W2, deps)
    expect(cleared()).toEqual([])
  })
})

describe('a worker switched by hand off a limited account (SWARM-M1)', () => {
  const cleared = (): string[] => (deps.accounts.clearLimit as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as string)
  it('does not take that account\'s real limit back once at work elsewhere', async () => {
    useTerminalStore.setState({ swarmAgents: [{ terminalId: 'w1', agentName: 'Claude', role: 'Build UI', status: 'blocked' }] })
    const off = installSwarmRestart(() => deps)
    // the swarm loop reads its limit: recorded against acc_m, offer opened
    await noteSwarmStop(W1, LIMIT, () => WORDS)
    await vi.advanceTimersByTimeAsync(0)
    expect((deps.accounts.noteLimit as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe('acc_m')
    expect(groups().length).toBe(1)
    // the user switches w1 by hand (chip menu) to codedev; main reports switched
    useTerminalStore.setState({ terminals: [worker('w1', { agentAccountId: 'acc_c' }), worker('w2')] })
    await noteWorkerSwitched('w1', { kind: 'switched', resumed: true } as never, deps)
    expect(groups()).toEqual([])
    // w1 works on codedev: two reads at work end the carried stop
    await noteSwarmStop(W1, { status: 'working', summary: 'Thinking' } as never)
    await noteSwarmStop(W1, { status: 'working', summary: 'Thinking' } as never)
    await vi.advanceTimersByTimeAsync(0)
    off()
    // acc_m truly ran out: its limit must stand
    expect(cleared()).toEqual([])
  })
})
