// SHELLFLAKE OF-6, the lead's ruling P5 (the split): a console ask must never wait on a host that is below normal or
// that changes its own priority.
//
// OF6F diag x16 showed it waiting on both:
// - asks arrived at a lowered proc host and sat there before the lane raised it (sent->recv p95 1031 ms);
// - the lane's lowering after each answer starved the answer's own post (answer->lane-off p95 2699 ms, max 5995 ms).
//
// Background work (git polls, `where` probes, tree runs) does the lowering, and its synchronous CreateProcess at below
// normal is what an ask queued behind.
//
// Two reds, one per hop:
// - main's side: an ask never goes to the host that runs background work;
// - the host's side: the host that serves asks makes no priority call while one is in it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'events'

const H = vi.hoisted(() => ({ execFile: vi.fn(), exec: vi.fn(), spawn: vi.fn() }))
vi.mock('child_process', () => ({
  default: { execFile: H.execFile, exec: H.exec, spawn: H.spawn },
  execFile: H.execFile,
  exec: H.exec,
  spawn: H.spawn,
}))

import type { ProcRequest, ProcResult, ProcTreeMsg, ProcHostMessage } from '../../src/main/procHost'
import * as procHost from '../../src/main/procHost'
import { handleProcMessage, _resetProcHostForTests } from '../../src/main/procHost'
import { __setHostPriorityDepsForTests } from '../../src/main/hostPriority'
import { setProcSpawner, _resetProcClientForTests, execCaptureOffThread, type ProcTransport } from '../../src/main/procClient'

const NORMAL = 0
const BELOW = 10
const BIN = '/app/Termpolis'
const SCRIPT = '/app/resources/mcp-adapter/termpolis-console-list.cjs'
const LIB = '/app/node_modules/node-pty/lib'

// ---- main's side ---------------------------------------------------------------------------------------------------

interface FakeHost extends ProcTransport {
  role: unknown
  sent: ProcHostMessage[]
  reply(id: number, stdout: string): void
}

function fakeHost(role: unknown): FakeHost {
  let onMsg: ((m: ProcResult | ProcTreeMsg) => void) | null = null
  const t: FakeHost = {
    role,
    sent: [],
    pid: 4000,
    postMessage: (msg) => { t.sent.push(msg) },
    onMessage: (cb) => { onMsg = cb },
    onExit: () => undefined,
    kill: () => undefined,
    reply: (id, stdout) => onMsg?.({ kind: 'result', id, ok: true, stdout, stderr: '' }),
  }
  return t
}

const isConsoleAsk = (m: ProcHostMessage): boolean => m.kind === 'exec' && m.opts?.consoleList !== undefined

describe('main never queues a console ask behind background work', () => {
  let hosts: FakeHost[]
  beforeEach(() => {
    _resetProcClientForTests()
    hosts = []
    setProcSpawner(((role?: unknown) => { const h = fakeHost(role); hosts.push(h); return h }) as Parameters<typeof setProcSpawner>[0])
  })
  afterEach(() => _resetProcClientForTests())

  it('a git poll held in its spawn (a lowered host in CreateProcess) does not hold an ask sent after it', async () => {
    // The background host takes the git poll and is now inside its synchronous spawn: it answers nothing until it returns.
    const git = execCaptureOffThread('git', ['status', '--porcelain', '-b', '-z'], { timeout: 5_000 })
    const ask = execCaptureOffThread(BIN, [SCRIPT, '4242', LIB], { consoleList: 'ask', timeout: 5_000 })
    const askHost = hosts.find((h) => h.sent.some(isConsoleAsk))
    expect(askHost, 'the ask was posted to a host').toBeDefined()
    // The ask's host has nothing ahead of it but other console-list requests.
    expect(askHost!.sent.filter((m) => !isConsoleAsk(m)), 'background work in the host the ask went to').toEqual([])
    const askMsg = askHost!.sent.find(isConsoleAsk) as ProcRequest
    askHost!.reply(askMsg.id, '{"self":1,"list":[1]}')
    // Answered while the git poll is still held: nothing released it.
    await expect(ask).resolves.toEqual({ stdout: '{"self":1,"list":[1]}', stderr: '' })
    void git
  })
})

// ---- the host's side -----------------------------------------------------------------------------------------------

class FakeHelper extends EventEmitter {
  static next = 7000
  pid = FakeHelper.next++
  stdout = Object.assign(new EventEmitter(), { setEncoding: () => undefined })
  written: string[] = []
  stdin = Object.assign(new EventEmitter(), { write: (s: string) => { this.written.push(s); return true }, end: () => undefined })
  kill() { return true }
  say(o: unknown) { this.stdout.emit('data', JSON.stringify(o) + '\n') }
  ready() { this.say({ ready: true, self: this.pid }) }
  seq() { return Number(this.written.at(-1)!.split(' ')[0]) }
  answer(list: number[]) { this.say({ seq: this.seq(), self: this.pid, list: [this.pid, ...list] }) }
}

describe('the host that serves console asks never changes its priority', () => {
  let helpers: FakeHelper[]
  let prio: Array<[number, number]>
  let id = 100
  const flush = async () => { for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(0) }

  /** The host as forked to serve console asks on Windows, booted with the priority calls counted. */
  function askHostBooted(): void {
    __setHostPriorityDepsForTests({
      os: { setPriority: (pid: number, p: number) => { prio.push([pid, p]) }, constants: { priority: { PRIORITY_BELOW_NORMAL: BELOW, PRIORITY_NORMAL: NORMAL } } },
      env: {},
    } as Parameters<typeof __setHostPriorityDepsForTests>[0])
    // Before the split the one proc host served asks, and as forked it had lowered itself (procHost.ts's boot block).
    ;(procHost as unknown as { __setProcHostLoweredForTests: (on: boolean, p: NodeJS.Platform) => void }).__setProcHostLoweredForTests(true, 'win32')
    prio.length = 0
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 })
    _resetProcHostForTests()
    helpers = []
    prio = []
    H.spawn.mockReset()
    H.spawn.mockImplementation(() => { const c = new FakeHelper(); helpers.push(c); return c })
  })
  afterEach(() => {
    _resetProcHostForTests()
    __setHostPriorityDepsForTests(null)
    vi.useRealTimers()
  })

  it('from an ask\'s arrival to its answer being handed back, no priority call is made', async () => {
    askHostBooted()
    const res = handleProcMessage({ kind: 'exec', id: ++id, bin: BIN, args: [SCRIPT, '77', LIB], opts: { consoleList: 'ask', timeout: 1_000, env: {} } })
    await flush()
    const h = helpers.at(-1)!
    if (h.written.length === 0) { h.ready(); await flush() }
    h.answer([88])
    expect((await res)?.ok).toBe(true)
    expect(prio, 'priority calls while the ask was in the host').toEqual([])
  })

  it('a second ask arriving while the first is answered finds the host where the first left it', async () => {
    askHostBooted()
    const first = handleProcMessage({ kind: 'exec', id: ++id, bin: BIN, args: [SCRIPT, '77', LIB], opts: { consoleList: 'ask', timeout: 1_000, env: {} } })
    await flush()
    const h = helpers.at(-1)!
    if (h.written.length === 0) { h.ready(); await flush() }
    h.answer([88])
    await first
    const second = handleProcMessage({ kind: 'exec', id: ++id, bin: BIN, args: [SCRIPT, '78', LIB], opts: { consoleList: 'ask', timeout: 1_000, env: {} } })
    await flush()
    h.answer([89])
    expect((await second)?.ok).toBe(true)
    expect(prio).toEqual([])
  })
})
