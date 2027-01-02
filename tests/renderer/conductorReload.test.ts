import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// A swarm runs in main and in its terminals; what watches it runs in the page. A page loaded again (its process
// died, or "Reload app") is a new module here, as it is there, and has only what the last one noted of it.

vi.mock('../../src/renderer/src/lib/sentry', () => ({
  recordSwarmError: vi.fn(),
  Sentry: { addBreadcrumb: vi.fn(), captureException: vi.fn() },
  initSentry: vi.fn(),
}))

type Conductor = typeof import('../../src/renderer/src/lib/conductorManager')
type Store = typeof import('../../src/renderer/src/store/terminalStore')['useTerminalStore']
type Mock = ReturnType<typeof vi.fn>

let conductor: Conductor
let store: Store
let attachWatcher: Mock
let messages: Array<{ id: string; from: string; to: string; type: string; content: string; timestamp: number; read: boolean }>
let tasks: Array<{ id: string; title: string; status: string; createdAt: number }>

async function loadPage(): Promise<void> {
  // Clearing the timers turns the fake clock back to where it began.
  const now = Date.now()
  vi.clearAllTimers()
  vi.setSystemTime(now)
  vi.resetModules()
  conductor = await import('../../src/renderer/src/lib/conductorManager')
  store = (await import('../../src/renderer/src/store/terminalStore')).useTerminalStore
}

function post(from: string, content: string, type = 'info') {
  const m = { id: `m${messages.length + 1}`, from, to: 'all', type, content, timestamp: Date.now(), read: false }
  messages.push(m)
  return m
}

/** What main hands the next page: a copy, as it has crossed to main and back. */
async function reloadPage(keep: (id: string) => boolean = () => true) {
  const snapshot = structuredClone(conductor.conductorSnapshot())
  const { terminals, swarmActive } = store.getState()
  await loadPage()
  store.setState({ terminals: terminals.filter((t) => keep(t.id)), swarmActive })
  if (snapshot) conductor.resumeConductor(snapshot)
  return snapshot
}

async function ready(): Promise<void> {
  const started = conductor.startConductor('/repo')
  await vi.advanceTimersByTimeAsync(7000)
  await started
  expect(conductor.getConductorState().status).toBe('ready')
}

async function launch(): Promise<void> {
  await ready()
  await conductor.sendTask('Build', '/repo')
}

const addWorker = (id: string) => store.setState((s) => ({ terminals: [...s.terminals, { id, name: 'Claude (Docs)', isSwarm: true, hidden: true } as (typeof s.terminals)[number]] }))

beforeEach(async () => {
  vi.useFakeTimers()
  messages = []
  tasks = []
  attachWatcher = vi.fn().mockResolvedValue({ success: true, data: { attached: true } })
  const w = window as any
  w.agentActivity = { attachWatcher }
  w.termpolis = {
    detectAgents: vi.fn().mockResolvedValue({ success: true, data: { claude: true } }),
    createTerminal: vi.fn().mockResolvedValue({ success: true }),
    writeToTerminal: vi.fn(),
    killTerminal: vi.fn().mockResolvedValue({ success: true }),
    readTerminalBuffer: vi.fn().mockResolvedValue({ success: true, data: { output: 'claude 1.0.0 ', length: 12, nextOffset: 12 } }),
    getHomedir: vi.fn().mockResolvedValue({ success: true, data: '/tmp' }),
    getMcpConfigPath: vi.fn().mockResolvedValue({ success: true, data: '/tmp/claude-mcp-config.json' }),
    writeConfigFile: vi.fn().mockResolvedValue({ success: true }),
    gitRevParseHead: vi.fn().mockResolvedValue({ success: true, data: 'pre123abc' }),
  }
  w.swarmAPI = {
    sendMessage: vi.fn(async (from: string, _to: string, type: string, content: string) => ({ success: true, data: post(from, content, type) })),
    getMessages: vi.fn(async () => ({ success: true, data: messages.map((m) => ({ ...m })) })),
    getTasks: vi.fn(async () => ({ success: true, data: tasks.map((t) => ({ ...t })) })),
    clear: vi.fn().mockResolvedValue({ success: true }),
  }
  await loadPage()
})

afterEach(() => {
  conductor.stopConductor()
  vi.useRealTimers()
  for (const k of ['termpolis', 'swarmAPI', 'agentActivity']) delete (window as any)[k]
})

describe('a swarm whose page is loaded again', () => {
  it('has nothing to go on with until its conductor has its task', async () => {
    expect(conductor.conductorSnapshot()).toBeNull()
    await ready()
    expect(conductor.conductorSnapshot()).toBeNull()
    await conductor.sendTask('Build', '/repo')
    expect(conductor.conductorSnapshot()?.state).toMatchObject({ status: 'running', taskDescription: 'Build', preSwarmSha: 'pre123abc' })
  })

  it('says when its conductor has its task, which changes nothing in the store', async () => {
    const launched = vi.fn()
    const off = conductor.onConductorLaunched(launched)
    await launch()
    expect(launched).toHaveBeenCalledTimes(1)
    off()
    conductor.stopConductor()
    await launch()
    expect(launched).toHaveBeenCalledTimes(1)
  })

  it('goes on exactly as it stood', async () => {
    await launch()
    addWorker('w1')
    await vi.advanceTimersByTimeAsync(20_000)
    const snapshot = await reloadPage()
    expect(snapshot?.workers).toHaveLength(1)
    expect(conductor.conductorSnapshot()).toEqual(snapshot)
  })

  it('still ends when the conductor says so, and not on what the swarm before it left on the bus', async () => {
    tasks.push({ id: 'old', title: 'Old', status: 'completed', createdAt: 1 })
    post('conductor', 'SWARM COMPLETE: the swarm before', 'result')
    await launch()
    await reloadPage()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(conductor.getConductorState().status).toBe('running')

    post('conductor', 'SWARM COMPLETE: two pages built', 'result')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(conductor.getConductorState().status).toBe('done')
    expect(store.getState().swarmActive).toBe(false)
    expect(store.getState().swarmCompletionSummary).toMatchObject({ message: 'SWARM COMPLETE: two pages built', projectCwd: '/repo', preSwarmSha: 'pre123abc' })
  })

  it('still knows a worker that went while no page was there: its last word is not the conductor\'s', async () => {
    await launch()
    addWorker('w1')
    await vi.advanceTimersByTimeAsync(5_000)
    post('mcp-client', 'SWARM COMPLETE: my part is done', 'result')
    await reloadPage((id) => id !== 'w1')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(conductor.getConductorState().status).toBe('running')
    expect(conductor.conductorSnapshot()?.workers[0].left).toBeLessThan(Infinity)
  })

  it('has its conductor\'s steps in Trace again', async () => {
    await launch()
    attachWatcher.mockClear()
    await reloadPage()
    const { terminalId, sessionId } = conductor.getConductorState()
    await vi.advanceTimersByTimeAsync(0)
    expect(attachWatcher).toHaveBeenCalledExactlyOnceWith(terminalId, '/repo', 'claude', sessionId)
  })

  it('says its conductor stopped when its terminal ended meanwhile', async () => {
    await launch()
    await reloadPage(() => false)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(conductor.getConductorState()).toMatchObject({ status: 'error', error: 'Conductor terminal closed unexpectedly' })
  })

  it('that is over stays over: nothing watches it, and its review still has what it began from', async () => {
    await launch()
    post('conductor', 'SWARM COMPLETE: built', 'result')
    await vi.advanceTimersByTimeAsync(15_000)
    await reloadPage()
    expect(conductor.getConductorState().status).toBe('done')
    expect(conductor.getPreSwarmSha()).toBe('pre123abc')
    ;(window.swarmAPI.getTasks as Mock).mockClear()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(window.swarmAPI.getTasks).not.toHaveBeenCalled()
  })
})
