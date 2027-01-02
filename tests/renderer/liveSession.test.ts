import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const conductor = vi.hoisted(() => ({
  conductorSnapshot: vi.fn<() => unknown>(() => null),
  resumeConductor: vi.fn(),
  stopConductor: vi.fn(),
  onConductorLaunched: vi.fn<(cb: () => void) => () => void>(() => () => {}),
}))
const startBridgeForAgent = vi.hoisted(() => vi.fn())
vi.mock('../../src/renderer/src/lib/conductorManager', () => conductor)
vi.mock('../../src/renderer/src/lib/swarmBridgeManager', () => ({ startBridgeForAgent }))

import { addMcpTerminal, noteLiveSession, restoreTerminals, resumeLiveSession } from '../../src/renderer/src/lib/liveSession'
import { useTerminalStore } from '../../src/renderer/src/store/terminalStore'
import type { LiveSession, TerminalSession } from '../../src/renderer/src/types'

const store = () => useTerminalStore.getState()
const terminal = (id: string, more: Partial<TerminalSession> = {}) => ({ id, name: id, color: '#fff', shellType: 'bash', cwd: '/repo', fontSize: 14, theme: 'dark', fontFamily: 'mono', ...more }) as TerminalSession
const agent = (terminalId: string, agentName: string) => ({ terminalId, agentName, role: 'Docs', status: 'working' as const })
const noted = (more: Partial<NonNullable<LiveSession['page']>> = {}): LiveSession => ({
  created: [], page: { terminals: [], swarmActive: false, swarmAgents: [], swarmCompletionSummary: null, conductor: null, ...more },
})
const tick = () => new Promise<void>((r) => queueMicrotask(r))

beforeEach(() => {
  vi.clearAllMocks()
  conductor.conductorSnapshot.mockReturnValue(null)
  ;(window as any).termpolis = { noteLiveSession: vi.fn() }
  useTerminalStore.setState({ terminals: [], swarmAgents: [], swarmActive: false, swarmCompletionSummary: null, swarmNotification: null, activeTerminalId: null })
})
afterEach(() => { delete (window as any).termpolis })

describe('noteLiveSession', () => {
  const notes = () => vi.mocked(window.termpolis.noteLiveSession).mock.calls.map(([n]) => n)

  it('tells main what the page holds at once, every terminal with it, and again once for each change', async () => {
    useTerminalStore.setState({ terminals: [terminal('a')] })
    conductor.conductorSnapshot.mockReturnValue({ state: 'snap' })
    const stop = noteLiveSession()
    await tick()
    expect(notes()).toEqual([{ terminals: [terminal('a')], swarmAgents: [], swarmActive: false, swarmCompletionSummary: null, conductor: { state: 'snap' } }])

    store().addTerminal(terminal('w', { hidden: true, isSwarm: true }))
    store().setSwarmAgents([agent('w', 'Codex')])
    store().setSwarmActive(true)
    await tick()
    expect(notes()).toHaveLength(2)
    expect(notes()[1]).toMatchObject({ terminals: [{ id: 'a' }, { id: 'w', hidden: true, isSwarm: true }], swarmAgents: [{ terminalId: 'w' }], swarmActive: true })

    store().setActiveTerminal('a')
    await tick()
    expect(notes()).toHaveLength(2)
    stop()
    store().setSwarmActive(false)
    await tick()
    expect(notes()).toHaveLength(2)
  })

  it('notes the conductor once it has its task, and stops with the page', async () => {
    const off = vi.fn()
    conductor.onConductorLaunched.mockReturnValueOnce(off)
    const stop = noteLiveSession()
    await tick()
    conductor.onConductorLaunched.mock.calls[0][0]()
    await tick()
    expect(notes()).toHaveLength(2)
    stop()
    expect(off).toHaveBeenCalled()
  })

  it('says nothing after it was stopped, to a window whose bridge may be gone', async () => {
    noteLiveSession()()
    await tick()
    expect(notes()).toEqual([])
  })

  it('does without a bridge that has no such call', async () => {
    ;(window as any).termpolis = {}
    const stop = noteLiveSession()
    await tick()
    stop()
  })
})

describe('restoreTerminals', () => {
  it('opens on the first terminal shown, not on a hidden one', () => {
    const hidden = terminal('w', { hidden: true })
    expect(restoreTerminals([hidden, terminal('a')])).toEqual({ terminals: [hidden, terminal('a')], activeTerminalId: 'a' })
    expect(restoreTerminals([hidden]).activeTerminalId).toBeNull()
  })

  it('keeps a terminal that came while the session was being read', () => {
    useTerminalStore.setState({ terminals: [terminal('a'), terminal('new')] })
    expect(restoreTerminals([terminal('a')]).terminals.map((t) => t.id)).toEqual(['a', 'new'])
  })

  it('a launch the page had not typed yet never will be: its terminal is a plain shell', () => {
    const [t] = restoreTerminals([terminal('a', { agentCommand: 'claude', agentLaunchPending: true })]).terminals
    expect(t).toMatchObject({ agentLaunchPending: false, agentLaunchFailed: true })
  })
})

describe('resumeLiveSession', () => {
  it('brings back the swarm: its agents still there, its dashboard, its bridges and its conductor', () => {
    useTerminalStore.setState({ terminals: [terminal('c', { isConductor: true }), terminal('w1'), terminal('w2')] })
    const summary = { message: 'done', tasks: [] }
    const snapshot = { state: {} } as never
    resumeLiveSession(noted({ swarmActive: true, swarmAgents: [agent('w1', 'Codex'), agent('w2', 'Claude'), agent('gone', 'Codex')], swarmCompletionSummary: summary, conductor: snapshot }))
    expect(store().swarmAgents.map((a) => a.terminalId)).toEqual(['w1', 'w2'])
    expect(store()).toMatchObject({ swarmActive: true, swarmCompletionSummary: summary, swarmNotification: null })
    expect(startBridgeForAgent.mock.calls).toEqual([['w1', 'Codex']])
    expect(conductor.resumeConductor).toHaveBeenCalledExactlyOnceWith(snapshot)
    expect(conductor.stopConductor).not.toHaveBeenCalled()
  })

  it('adds the terminals agents opened while no page was there', () => {
    resumeLiveSession({ page: null, created: [{ id: 'w1', name: 'Codex (Docs)', shell: 'bash', cwd: '/repo' }] })
    expect(store().terminals).toMatchObject([{ id: 'w1', hidden: true, isSwarm: true }])
    expect(store().swarmAgents).toMatchObject([{ terminalId: 'w1', agentName: 'Codex', role: 'Docs' }])
  })

  it.each([
    ['the swarm is marked as running', { swarmActive: true }, []],
    ['its conductor has a terminal', {}, [terminal('c', { isConductor: true })]],
  ])('ends a swarm that was only starting, and says so, when %s', (_name, page, terminals) => {
    useTerminalStore.setState({ terminals })
    resumeLiveSession(noted(page))
    expect(conductor.stopConductor).toHaveBeenCalled()
    expect(store().swarmActive).toBe(false)
    expect(store().swarmNotification).toMatchObject({ type: 'error', message: expect.stringContaining('start it again') })
  })

  it('leaves a page with no swarm alone', () => {
    resumeLiveSession(noted())
    expect(conductor.stopConductor).not.toHaveBeenCalled()
    expect(conductor.resumeConductor).not.toHaveBeenCalled()
    expect(store().swarmNotification).toBeNull()
  })
})

describe('addMcpTerminal', () => {
  it('adds a terminal once, however it was told of it', () => {
    const data = { id: 'w1', name: 'Codex', shell: 'bash', cwd: '/repo' }
    addMcpTerminal(data)
    addMcpTerminal(data)
    expect(store().terminals).toHaveLength(1)
    expect(store().swarmAgents).toEqual([{ terminalId: 'w1', agentName: 'Codex', role: 'Agent', status: 'starting' }])
  })
})
