// @vitest-environment node
//
// A one-shot agent run (Second Opinion, `termpolis exec`, a linked job, a Lumopolis ask) starts in the background
// proc host, never in main. Starting a process blocks the thread that does it until the system lets it go: a security
// product holding each start for 10 s held every terminal and the whole window for 10 s (10,418 ms in the
// freeze soak of 2026-12-24), because main started the agent itself.
//
// Three parts, each with a fake child or a fake host: the delivery asks the host (secondOpinionDeliver), main's
// side of the streamed child (procClient.spawnOffThread), and the host's side (procHost.runChild).
import { EventEmitter } from 'events'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const H = vi.hoisted(() => ({
  spawn: vi.fn(),
  endProcessTree: vi.fn(async (_pid: number | undefined, _opts?: unknown) => true),
  killProcessTree: vi.fn(),
  signalProcessGroup: vi.fn((_pid: number, _signal: string) => 'sent'),
}))

vi.mock('child_process', async (importOriginal) => {
  const impl = { ...(await importOriginal<typeof import('child_process')>()), spawn: H.spawn }
  return { ...impl, default: impl }
})
// The pids here are made up: nothing real may ever be signalled with one.
vi.mock('../../src/main/processTree', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/processTree')>()),
  endProcessTree: H.endProcessTree, killProcessTree: H.killProcessTree, signalProcessGroup: H.signalProcessGroup,
}))

import { createSecondOpinionDeliver } from '../../src/main/secondOpinionDeliver'
import { PROMPT_TOKEN } from '../../src/main/secondOpinion'
import {
  _resetProcClientForTests, _trackedGroupsForTests, endProcHostGroupsNow, setProcSpawner, shutdownProcHost, spawnOffThread, type ProcTransport,
} from '../../src/main/procClient'
import {
  _resetProcHostForTests, handleProcMessage, runChild, treeGroupsInFlight,
  type ProcChildEvent, type ProcChildMsg, type ProcHostMessage, type ProcHostRole, type ProcResult, type ProcTreeMsg,
} from '../../src/main/procHost'

type FromHost = ProcResult | ProcTreeMsg | ProcChildMsg

class FakeHost implements ProcTransport {
  sent: ProcHostMessage[] = []
  killed = 0
  pid = 77
  private onMsg: (m: FromHost) => void = () => undefined
  private onGone: (code: number) => void = () => undefined
  constructor(readonly role: ProcHostRole) {}
  postMessage(m: ProcHostMessage): void { this.sent.push(m) }
  onMessage(cb: (m: FromHost) => void): void { this.onMsg = cb }
  onExit(cb: (code: number) => void): void { this.onGone = cb }
  kill(): void { this.killed++ }
  say(m: FromHost): void { this.onMsg(m) }
  child(id: number, e: ProcChildEvent): void { this.say({ kind: 'child', id, ...e }) }
  exit(code: number): void { this.onGone(code) }
}

class FakeStream extends EventEmitter {
  encoding: string | undefined
  setEncoding(e: string): this { this.encoding = e; return this }
}
class FakeChild extends EventEmitter {
  stdout: FakeStream | null = new FakeStream()
  stderr: FakeStream | null = new FakeStream()
  kill = vi.fn(() => true)
  constructor(readonly pid: number | undefined = 4242) { super() }
}

let hosts: FakeHost[]
const withHost = (): void => setProcSpawner((role) => { const h = new FakeHost(role); hosts.push(h); return h })
const tick = (): Promise<void> => new Promise((r) => setImmediate(r))

beforeEach(() => {
  hosts = []
  _resetProcClientForTests()
  _resetProcHostForTests()
  vi.clearAllMocks()
  H.spawn.mockReset().mockImplementation(() => new FakeChild())
})
afterEach(() => {
  vi.useRealTimers()
  _resetProcClientForTests()
  _resetProcHostForTests()
})

describe('an agent run is started by the background proc host, not by main', () => {
  const runs = () => createSecondOpinionDeliver({ tempDir: () => 'C:\\T', env: () => ({ PATH: 'p' }), platform: 'win32', writeFile: () => undefined, unlink: () => undefined })

  it('asks the host for the start, starts nothing in main, and answers with what the host streams back', async () => {
    withHost()
    const answer = runs().deliver('claude', ['-p', PROMPT_TOKEN], 'the prompt', PROMPT_TOKEN, { timeoutMs: 0, cwd: 'C:\\work' })
    expect(H.spawn).not.toHaveBeenCalled()
    expect(hosts.map((h) => h.role)).toEqual(['background'])
    const [msg] = hosts[0].sent
    expect(msg).toMatchObject({ kind: 'spawn', opts: { cwd: 'C:\\work', env: { PATH: 'p' } } })
    hosts[0].child(msg.id, { event: 'spawned', pid: 9001 })
    hosts[0].child(msg.id, { event: 'stdout', data: 'Looks ' })
    hosts[0].child(msg.id, { event: 'stdout', data: 'good.' })
    hosts[0].child(msg.id, { event: 'stderr', data: 'a warning' })
    hosts[0].child(msg.id, { event: 'exit' })
    hosts[0].child(msg.id, { event: 'close', code: 3 })
    expect(await answer).toEqual({ stdout: 'Looks good.', stderr: 'a warning', code: 3 })
  })

  it('a cancel is the host\'s to carry out, so main does not start taskkill either', async () => {
    withHost()
    const ctl = new AbortController()
    const answer = runs().deliver('claude', ['-p', PROMPT_TOKEN], 'x', PROMPT_TOKEN, { timeoutMs: 0, signal: ctl.signal })
    const { id } = hosts[0].sent[0]
    hosts[0].child(id, { event: 'spawned', pid: 9001 })
    hosts[0].child(id, { event: 'stdout', data: 'half' })
    ctl.abort()
    expect(hosts[0].sent[1]).toEqual({ kind: 'cancel', id })
    expect(H.killProcessTree).not.toHaveBeenCalled()
    hosts[0].child(id, { event: 'close', code: null })
    expect(await answer).toEqual({ stdout: 'half', stderr: 'cancelled', code: 1 })
  })

  it('at quit main ends the tree itself, by the pid the host reported, before it returns', async () => {
    withHost()
    const r = runs()
    const answer = r.deliver('claude', ['-p', PROMPT_TOKEN], 'x', PROMPT_TOKEN, { timeoutMs: 0 })
    hosts[0].child(hosts[0].sent[0].id, { event: 'spawned', pid: 9001 })
    r.stopAll()
    expect(H.killProcessTree).toHaveBeenCalledWith(9001, { platform: 'win32', sync: true })
    expect((await answer).stderr).toBe('claude was stopped because Termpolis is quitting')
  })

  it('fails the run, and does not hang, when the host dies under it', async () => {
    withHost()
    const answer = runs().deliver('claude', ['-p', PROMPT_TOKEN], 'x', PROMPT_TOKEN, { timeoutMs: 0 })
    hosts[0].exit(9)
    expect(await answer).toEqual({ stdout: '', stderr: 'proc host exited (code 9) with the call in flight', code: 1 })
  })
})

describe('spawnOffThread', () => {
  const start = () => { const c = spawnOffThread('agent', ['a'], {}); const errors: string[] = []; c.on('error', (e: Error) => errors.push(e.message)); return { c, errors, id: hosts[0]?.sent.at(-1)?.id as number } }

  it('hears nothing more once the child has closed, and a stop is no longer sent', () => {
    withHost()
    const { c, id } = start()
    const close = vi.fn()
    c.on('close', close)
    hosts[0].child(id, { event: 'close', code: 0 })
    hosts[0].child(id, { event: 'close', code: 1 })
    hosts[0].child(999, { event: 'close', code: 1 })
    expect(close.mock.calls).toEqual([[0]])
    c.stopTree()
    expect(hosts[0].sent).toHaveLength(1)
  })

  it('fails every run in flight when the host is shut down', () => {
    withHost()
    const { errors } = start()
    shutdownProcHost()
    expect(errors).toEqual(['proc host shut down'])
  })

  it('macOS and Linux: ends the group a dead host left behind, and forgets it once the run is over', () => {
    withHost()
    const first = start()
    hosts[0].say({ kind: 'tree', id: first.id, pid: 9001 })
    expect(_trackedGroupsForTests()).toEqual([9001])
    hosts[0].child(first.id, { event: 'close', code: 0 })
    expect(_trackedGroupsForTests()).toEqual([])
    const second = start()
    hosts[0].say({ kind: 'tree', id: second.id, pid: 9002 })
    hosts[0].exit(1)
    expect(H.signalProcessGroup).toHaveBeenCalledWith(9002, 'SIGTERM')
    endProcHostGroupsNow()
    expect(H.signalProcessGroup).toHaveBeenLastCalledWith(9002, 'SIGKILL')
  })

  it('throws, and keeps nothing, when the request cannot be sent', () => {
    setProcSpawner((role) => { const h = new FakeHost(role); h.postMessage = () => { throw new Error('could not be cloned') }; hosts.push(h); return h })
    expect(() => spawnOffThread('agent', [], {})).toThrow('could not be cloned')
    expect(() => hosts[0].exit(1)).not.toThrow()
  })

  it('a stop after the host is gone is harmless', () => {
    withHost()
    const { c } = start()
    hosts[0].postMessage = () => { throw new Error('gone') }
    expect(() => c.stopTree()).not.toThrow()
  })

  it('with no host, runs the child here, and a start that fails still finds its listener', async () => {
    const child = new FakeChild(31)
    H.spawn.mockReturnValueOnce(child)
    const { c } = start()
    expect(c.pid).toBe(31)
    const out: string[] = []
    c.stdout.on('data', (d: string) => out.push(d))
    child.stdout!.emit('data', 'hi')
    expect(out).toEqual(['hi'])
    c.stopTree()
    expect(H.endProcessTree).toHaveBeenCalledTimes(1)
    H.spawn.mockImplementationOnce(() => { throw new Error('spawn EMFILE') })
    const failed = start()
    await tick()
    expect(failed.errors).toEqual(['spawn EMFILE'])
  })
})

describe('procHost.runChild', () => {
  function run(platform: NodeJS.Platform, child = new FakeChild()) {
    H.spawn.mockReturnValueOnce(child)
    const seen: ProcChildEvent[] = []
    const onGroup = vi.fn()
    const r = runChild('agent', ['a', 'b'], { cwd: '/w', env: { A: '1' } }, (e) => seen.push(e), { platform, onGroup })
    return { r, seen, onGroup, child }
  }

  it.each([['win32', false], ['linux', true]] as const)('%s: no input, no spawn timeout, detached %s, text decoded whole', (platform, detached) => {
    const { seen, onGroup, child } = run(platform)
    expect(H.spawn).toHaveBeenCalledWith('agent', ['a', 'b'], { cwd: '/w', env: { A: '1' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached })
    expect(child.stdout!.encoding).toBe('utf8')
    child.stdout!.emit('data', 'out')
    child.stderr!.emit('data', 'err')
    expect(treeGroupsInFlight()).toEqual(detached ? [4242] : [])
    expect(onGroup.mock.calls).toEqual(detached ? [[4242]] : [])
    child.emit('exit')
    child.emit('close', 2)
    child.emit('close', 2)
    expect(seen).toEqual([
      { event: 'spawned', pid: 4242 }, { event: 'stdout', data: 'out' }, { event: 'stderr', data: 'err' }, { event: 'exit' }, { event: 'close', code: 2 },
    ])
    expect(treeGroupsInFlight()).toEqual([])
  })

  it('reports a start that fails, whether it throws or answers later, and copes with no pid and no pipes', () => {
    const child = new FakeChild(undefined)
    child.stdout = null
    child.stderr = null
    // The default parameter would turn undefined into 4242.
    Object.defineProperty(child, 'pid', { value: undefined })
    const { seen, onGroup } = run('linux', child)
    child.emit('error', new Error('spawn agent ENOENT'))
    child.emit('close', -2)
    expect(seen).toEqual([{ event: 'error', message: 'spawn agent ENOENT' }])
    expect(onGroup).not.toHaveBeenCalled()
    H.spawn.mockImplementationOnce(() => { throw new Error('bad argument') })
    const later: ProcChildEvent[] = []
    runChild('agent', [], {}, (e) => later.push(e)).stop()
    expect(later).toEqual([{ event: 'error', message: 'bad argument' }])
    expect(H.endProcessTree).not.toHaveBeenCalled()
  })

  it('ends the tree once, and a failed taskkill is tried again only while the child lives', () => {
    const { r, child } = run('win32')
    r.stop()
    r.stop()
    expect(H.endProcessTree).toHaveBeenCalledTimes(1)
    const [pid, opts] = H.endProcessTree.mock.calls[0] as [number, { canRetry(): boolean; leader?: unknown }]
    expect(pid).toBe(4242)
    expect(opts.leader).toBeUndefined()
    expect(opts.canRetry()).toBe(true)
    child.emit('exit')
    expect(opts.canRetry()).toBe(false)
  })

  it('Windows: never taskkills a child that has exited, since its pid may be someone else\'s by then', () => {
    const { r, child } = run('win32')
    child.emit('exit')
    r.stop()
    expect(H.endProcessTree).not.toHaveBeenCalled()
  })

  it('macOS and Linux: still signals the group after its leader exited, and never the leader by then', () => {
    const { r, child } = run('linux')
    child.emit('exit')
    r.stop()
    const { leader } = H.endProcessTree.mock.calls[0][1] as { leader(s: string): boolean }
    expect(leader('SIGTERM')).toBe(false)
    expect(child.kill).not.toHaveBeenCalled()
  })

  it('leaves a run that is over alone', () => {
    const { r, child } = run('linux')
    child.emit('close', 0)
    r.stop()
    expect(H.endProcessTree).not.toHaveBeenCalled()
  })
})

describe('the host serves a spawn request', () => {
  it('streams its events under the request\'s id, and a cancel ends its tree', async () => {
    const child = new FakeChild()
    H.spawn.mockReturnValueOnce(child)
    const posted: unknown[] = []
    expect(await handleProcMessage({ kind: 'spawn', id: 5, bin: 'agent', args: [], opts: {} }, (m) => posted.push(m))).toBeNull()
    expect(posted).toContainEqual({ kind: 'child', id: 5, event: 'spawned', pid: 4242 })
    await handleProcMessage({ kind: 'cancel', id: 5 })
    expect(H.endProcessTree).toHaveBeenCalledTimes(1)
    child.emit('close', null)
    expect(posted.at(-1)).toEqual({ kind: 'child', id: 5, event: 'close', code: null })
    await handleProcMessage({ kind: 'cancel', id: 5 })
    expect(H.endProcessTree).toHaveBeenCalledTimes(1)
  })
})
