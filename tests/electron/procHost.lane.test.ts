// procHost.ts + procLane.ts: a console ask holds the proc host's interactive lane from its arrival until it is answered,
// however it ends (SHELLFLAKE OF-6, lead ruling on OF6E). One test per way an ask can end: a list, an error answer, its
// deadline, a helper that goes, the host going (SIGTERM/SIGINT and its exit), and the cap for a hold nothing released.
// The kept helper is faked (consoleListServer spawns it through child_process.spawn) and the priority call is counted
// through hostPriority's os seam, so every case runs on every OS: the platform the lane acts on is the test's to name.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'events'

const H = vi.hoisted(() => ({ execFile: vi.fn(), exec: vi.fn(), spawn: vi.fn() }))
vi.mock('child_process', () => ({
  default: { execFile: H.execFile, exec: H.exec, spawn: H.spawn },
  execFile: H.execFile,
  exec: H.exec,
  spawn: H.spawn,
}))

import {
  handleProcMessage, installHostExitHandlers, _resetProcHostForTests, __setProcHostLoweredForTests, __procLaneHeldForTests,
  type ProcRequest, type ProcResult,
} from '../../src/main/procHost'
import { __setHostPriorityDepsForTests } from '../../src/main/hostPriority'
import { PROC_LANE_CAP_GRACE_MS } from '../../src/main/procLane'

const NORMAL = 0
const BELOW = 10
const BIN = '/app/Termpolis'
const SCRIPT = '/app/resources/mcp-adapter/termpolis-console-list.cjs'
const LIB = '/app/node_modules/node-pty/lib'
const TIMEOUT = 1_000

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
  error(message: string) { this.say({ seq: this.seq(), error: message }) }
  exit(code = 1) { this.emit('exit', code, null) }
}

let helpers: FakeHelper[]
let prio: Array<[number, number]>
let warn: ReturnType<typeof vi.spyOn>
let id = 0
const ask = (pid: number, timeout = TIMEOUT): ProcRequest =>
  ({ kind: 'exec', id: ++id, bin: BIN, args: [SCRIPT, String(pid), LIB], opts: { consoleList: 'ask', timeout, env: {} } }) as ProcRequest
const flush = async () => { for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(0) }
const held = () => __procLaneHeldForTests()
const laneWarnings = () => warn.mock.calls.filter((c) => String(c[0]).startsWith('[proc lane]'))
/** A host on Windows that lowered itself, with the priority calls counted and the given kill-switch environment. */
function host(env: NodeJS.ProcessEnv = {}, platform: NodeJS.Platform = 'win32', lowered = true) {
  __setHostPriorityDepsForTests({
    os: { setPriority: (pid: number, p: number) => { prio.push([pid, p]) }, constants: { priority: { PRIORITY_BELOW_NORMAL: BELOW, PRIORITY_NORMAL: NORMAL } } },
    env,
  })
  __setProcHostLoweredForTests(lowered, platform)
}
/** An ask that reached the kept helper: it is ready and has the ask on its stdin. */
async function asked(pid: number, timeout = TIMEOUT): Promise<{ h: FakeHelper; res: Promise<ProcResult | null> }> {
  const res = handleProcMessage(ask(pid, timeout))
  await flush()
  const h = helpers.at(-1)!
  if (h.written.length === 0) { h.ready(); await flush() }
  expect(h.written.at(-1)).toMatch(new RegExp(` ${pid}\\n$`))
  return { h, res }
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 })
  _resetProcHostForTests()
  helpers = []
  prio = []
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  H.execFile.mockReset()
  H.exec.mockReset()
  H.spawn.mockReset()
  H.spawn.mockImplementation(() => { const c = new FakeHelper(); helpers.push(c); return c })
})
afterEach(() => {
  _resetProcHostForTests()
  __setHostPriorityDepsForTests(null)
  warn.mockRestore()
  vi.useRealTimers()
})

describe('each way an ask ends lets go of the lane', () => {
  it('answered with a list: normal while it is in the host, below normal once answered', async () => {
    host()
    const { h, res } = await asked(77)
    expect(held()).toBe(1)
    expect(prio).toEqual([[0, NORMAL]])
    h.answer([88])
    expect((await res)?.ok).toBe(true)
    expect(held()).toBe(0)
    expect(prio).toEqual([[0, NORMAL], [0, BELOW]])
  })

  it('answered with an error', async () => {
    host()
    const { h, res } = await asked(77)
    expect(held()).toBe(1)
    h.error('AttachConsole failed')
    const r = await res
    expect(r?.ok).toBe(false)
    expect(r && !r.ok && r.error?.message).toBe('AttachConsole failed')
    expect(held()).toBe(0)
    expect(prio).toEqual([[0, NORMAL], [0, BELOW]])
  })

  it('its deadline: the server answers "timed out" at the deadline and that lets go, not the cap', async () => {
    host()
    const { res } = await asked(77)
    await vi.advanceTimersByTimeAsync(TIMEOUT - 1)
    expect(held()).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    await flush()
    const r = await res
    expect(r && !r.ok && r.error?.message).toMatch(/timed out/)
    expect(held()).toBe(0)
    expect(prio).toEqual([[0, NORMAL], [0, BELOW]])
    await vi.advanceTimersByTimeAsync(10 * TIMEOUT)
    expect(laneWarnings()).toEqual([])
  })

  it('the helper goes with the ask in flight', async () => {
    host()
    const { h, res } = await asked(77)
    h.exit(1)
    const r = await res
    expect(r && !r.ok && r.error?.message).toMatch(/exited with the ask in flight/)
    expect(held()).toBe(0)
    expect(prio).toEqual([[0, NORMAL], [0, BELOW]])
    expect(laneWarnings()).toEqual([])
  })

  it('the helper goes before it was ready', async () => {
    host()
    const res = handleProcMessage(ask(77))
    await flush()
    expect(held()).toBe(1)
    helpers[0].exit(1)
    const r = await res
    expect(r && !r.ok && r.error?.message).toMatch(/exited before it was ready/)
    expect(held()).toBe(0)
    expect(prio).toEqual([[0, NORMAL], [0, BELOW]])
  })

  it.each(['SIGTERM', 'SIGINT'] as const)('the host is told to go (%s): the lane drops with the ask still in flight', async (sig) => {
    host()
    const proc = Object.assign(new EventEmitter(), { exit: vi.fn() })
    installHostExitHandlers(proc as any, { graceMs: 10 })
    await asked(77)
    expect(held()).toBe(1)
    proc.emit(sig)
    expect(held()).toBe(0)
    expect(prio).toEqual([[0, NORMAL], [0, BELOW]])
    expect(proc.exit).toHaveBeenCalledWith(0)
  })

  it('the host exits (however it got there): the lane drops with the ask still in flight', async () => {
    host()
    const proc = Object.assign(new EventEmitter(), { exit: vi.fn() })
    installHostExitHandlers(proc as any, { graceMs: 10 })
    await asked(77)
    expect(held()).toBe(1)
    proc.emit('exit')
    expect(held()).toBe(0)
    expect(prio).toEqual([[0, NORMAL], [0, BELOW]])
  })

  it('the cap: an ask nothing answers (a one-shot run that never ends) lets go at its deadline plus the grace, logged', async () => {
    host()
    H.spawn.mockImplementation(() => { throw new Error('spawn EPERM') }) // no kept helper: the server runs the one-shot
    H.execFile.mockImplementation(() => new EventEmitter()) // and that one-shot never answers
    void handleProcMessage(ask(77))
    await flush()
    expect(H.execFile).toHaveBeenCalledTimes(1)
    expect(held()).toBe(1)
    await vi.advanceTimersByTimeAsync(TIMEOUT + PROC_LANE_CAP_GRACE_MS - 1)
    expect(held()).toBe(1)
    expect(laneWarnings()).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(held()).toBe(0)
    expect(prio).toEqual([[0, NORMAL], [0, BELOW]])
    expect(laneWarnings()).toHaveLength(1)
    expect(String(laneWarnings()[0][0])).toMatch(/past its 1000 ms deadline/)
  })

  it('the cap counts from the ask\'s own timeout (5 s when it names none)', async () => {
    host()
    H.spawn.mockImplementation(() => { throw new Error('spawn EPERM') })
    H.execFile.mockImplementation(() => new EventEmitter())
    const req = ask(77)
    delete (req as { opts: { timeout?: number } }).opts.timeout
    void handleProcMessage(req)
    await flush()
    await vi.advanceTimersByTimeAsync(5_000 + PROC_LANE_CAP_GRACE_MS - 1)
    expect(held()).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(held()).toBe(0)
  })
})

describe('the count', () => {
  it('two asks in the host at once raise once and lower once, after the second is answered', async () => {
    host()
    const first = await asked(77)
    const second = handleProcMessage(ask(78)) // queued behind the first
    await flush()
    expect(held()).toBe(2)
    expect(prio).toEqual([[0, NORMAL]])
    first.h.answer([1])
    await first.res
    await flush()
    expect(held()).toBe(1)
    expect(prio).toEqual([[0, NORMAL]])
    expect(first.h.written.at(-1)).toMatch(/ 78\n$/)
    first.h.answer([2])
    expect((await second)?.ok).toBe(true)
    expect(held()).toBe(0)
    expect(prio).toEqual([[0, NORMAL], [0, BELOW]])
  })

  it('a prime and every other request leave the lane alone', async () => {
    host()
    H.execFile.mockImplementation((_b: string, _a: string[], _o: unknown, cb: (e: null, o: string, s: string) => void) => cb(null, 'ok', ''))
    H.exec.mockImplementation((_c: string, _o: unknown, cb: (e: null, o: string, s: string) => void) => cb(null, 'ok', ''))
    await handleProcMessage({ kind: 'exec', id: ++id, bin: BIN, args: [SCRIPT, '0', LIB], opts: { consoleList: 'prime' } } as ProcRequest)
    await handleProcMessage({ kind: 'exec', id: ++id, bin: 'git', args: ['status'], opts: {} } as ProcRequest)
    await handleProcMessage({ kind: 'shell', id: ++id, cmd: 'where git', opts: {} } as ProcRequest)
    expect(held()).toBe(0)
    expect(prio).toEqual([])
  })
})

describe('who and where', () => {
  it.each(['linux', 'darwin'] as const)('%s: an ask never touches the priority (going back down is refused there)', async (platform) => {
    host({}, platform)
    const { h, res } = await asked(77)
    expect(held()).toBe(0)
    h.answer([88])
    expect((await res)?.ok).toBe(true)
    expect(prio).toEqual([])
  })

  it('with no platform named the lane acts on this machine\'s own: Windows only', async () => {
    host()
    __setProcHostLoweredForTests(true)
    const { h, res } = await asked(77)
    expect(held()).toBe(process.platform === 'win32' ? 1 : 0)
    h.answer([88])
    await res
    expect(prio).toEqual(process.platform === 'win32' ? [[0, NORMAL], [0, BELOW]] : [])
  })

  it('a module that never lowered itself (main, the unit suite) never changes its own priority', async () => {
    host({}, 'win32', false)
    const { h, res } = await asked(77)
    h.answer([88])
    await res
    expect(prio).toEqual([])
  })

  it.each(['1', 'true', 'proc', 'memory, proc'])('kill switch TERMPOLIS_NO_HOST_PRIORITY=%j: no priority call', async (value) => {
    host({ TERMPOLIS_NO_HOST_PRIORITY: value })
    const { h, res } = await asked(77)
    h.answer([88])
    await res
    expect(prio).toEqual([])
  })

  it('the kill switch naming another host leaves this one\'s lane on; every call names this process (pid 0)', async () => {
    host({ TERMPOLIS_NO_HOST_PRIORITY: 'memory' })
    const { h, res } = await asked(77)
    h.answer([88])
    await res
    expect(prio).toEqual([[0, NORMAL], [0, BELOW]])
  })
})
