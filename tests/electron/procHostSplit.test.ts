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
// Then what the ruling asks of the split itself: its route table, pinned; each host serving its own route only; the
// ask host's lifecycle the same as the background host's (crash and restart, restart budget, quit); boot priorities.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'events'
import { existsSync, readFileSync, readdirSync } from 'fs'
import { join, relative, sep } from 'path'
import ts from 'typescript'

const H = vi.hoisted(() => ({ execFile: vi.fn(), exec: vi.fn(), spawn: vi.fn() }))
vi.mock('child_process', () => ({
  default: { execFile: H.execFile, exec: H.exec, spawn: H.spawn },
  execFile: H.execFile,
  exec: H.exec,
  spawn: H.spawn,
}))

import type { ProcRequest, ProcResult, ProcTreeMsg, ProcHostMessage } from '../../src/main/procHost'
import {
  handleProcMessage, _resetProcHostForTests, __setProcHostRoleForTests, procRouteOf, procHostRoleFromArgv, bootProcHostPriority,
  PROC_HOST_ASK_ARG, type ProcHostRole, type ProcOptions,
} from '../../src/main/procHost'
import { __setHostPriorityDepsForTests } from '../../src/main/hostPriority'
import {
  setProcSpawner, _resetProcClientForTests, execCaptureOffThread, execShellCaptureOffThread, startProcAskHost, procAskHostActive,
  procHostActive, shutdownProcHost, endProcHostGroupsNow, type ProcTransport,
} from '../../src/main/procClient'

/** A source file's text with LF line endings: a Windows checkout has CRLF, and the assertions below match whole lines. */
const srcText = (file: string): string => readFileSync(file, 'utf8').replace(/\r\n/g, '\n')

const NORMAL = 0
const BELOW = 10
const ABOVE = -7
const BIN = '/app/Termpolis'
const SCRIPT = '/app/resources/mcp-adapter/termpolis-console-list.cjs'
const LIB = '/app/node_modules/node-pty/lib'

// ---- main's side ---------------------------------------------------------------------------------------------------

interface FakeHost extends ProcTransport {
  role: unknown
  sent: ProcHostMessage[]
  killed: number
  reply(id: number, stdout: string): void
  crash(code: number): void
}

function fakeHost(role: unknown): FakeHost {
  let onMsg: ((m: ProcResult | ProcTreeMsg) => void) | null = null
  let onExit: ((code: number) => void) | null = null
  const t: FakeHost = {
    role,
    sent: [],
    killed: 0,
    pid: 4000,
    postMessage: (msg) => { t.sent.push(msg) },
    onMessage: (cb) => { onMsg = cb },
    onExit: (cb) => { onExit = cb },
    kill: () => { t.killed++ },
    reply: (id, stdout) => onMsg?.({ kind: 'result', id, ok: true, stdout, stderr: '' }),
    crash: (code) => onExit?.(code),
  }
  return t
}

/** A call left in flight when a test ends is rejected by the reset: never an unhandled rejection. */
const quiet = <T,>(p: Promise<T>): Promise<T> => { p.catch(() => undefined); return p }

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
    const git = quiet(execCaptureOffThread('git', ['status', '--porcelain', '-b', '-z'], { timeout: 5_000 }))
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

describe('the host that serves console asks sets its priority at boot and never again while it serves', () => {
  let helpers: FakeHelper[]
  let prio: Array<[number, number]>
  let id = 100
  const flush = async () => { for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(0) }

  /** The host as forked to serve console asks on Windows, booted with the priority calls counted: its one boot call,
   *  above normal on itself (P5 (a)), is checked, then cleared, so each test sees only the calls made while serving. */
  function askHostBooted(): void {
    __setHostPriorityDepsForTests({
      os: { setPriority: (pid: number, p: number) => { prio.push([pid, p]) }, constants: { priority: { PRIORITY_BELOW_NORMAL: BELOW, PRIORITY_NORMAL: NORMAL, PRIORITY_ABOVE_NORMAL: ABOVE } } },
      env: {},
    } as Parameters<typeof __setHostPriorityDepsForTests>[0])
    // As procHost.ts's boot block boots it: its role from the argv procHostTransport forks it with, then its priority.
    // (At the red, d7bbc624, there was one proc host, booted lowered: __setProcHostLoweredForTests(true, 'win32').)
    const role = procHostRoleFromArgv(['Termpolis.exe', 'procHost.js', PROC_HOST_ASK_ARG])
    __setProcHostRoleForTests(role)
    bootProcHostPriority(role, { platform: 'win32' })
    expect(prio, "the ask host's boot: one raise, on itself").toEqual([[0, ABOVE]])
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

// ---- the route table, pinned ---------------------------------------------------------------------------------------

const BG_EXEC = { kind: 'exec' as const, id: 1, bin: 'git', args: ['status'], opts: { timeout: 5_000 } }
const consoleReq = (consoleList: NonNullable<ProcOptions['consoleList']>, id = 1) =>
  ({ kind: 'exec' as const, id, bin: BIN, args: [SCRIPT, '77', LIB], opts: { consoleList, timeout: 1_000, env: {} } })

describe('the route table: only the console-list helper goes to the ask host', () => {
  it.each<[string, Parameters<typeof procRouteOf>[0], ProcHostRole]>([
    ['an ask', { kind: 'exec', opts: { consoleList: 'ask' } }, 'ask'],
    ['a prime', { kind: 'exec', opts: { consoleList: 'prime' } }, 'ask'],
    ['a one-shot helper run (the kept helper switched off)', { kind: 'exec', opts: { consoleList: 'once' } }, 'ask'],
    ['a git poll', { kind: 'exec', opts: { timeout: 5_000 } }, 'background'],
    ['an exec with no options', { kind: 'exec' }, 'background'],
    ['a tree run (a labelling run, a terminal\'s tree kill)', { kind: 'exec', opts: { tree: true } }, 'background'],
    ['a shell command (`where`, the login shell\'s PATH)', { kind: 'shell' }, 'background'],
    ['a shell command marked as a console ask', { kind: 'shell', opts: { consoleList: 'ask' } }, 'background'],
  ])('%s goes to the %s host', (_what, req, role) => {
    expect(procRouteOf(req)).toBe(role)
  })

  it('is decided in one place, which a change to has to change this test too', () => {
    // Anything routed to the ask host runs above normal priority ahead of every ask. A new value of `consoleList`, or a new
    // reason to route there, must not slip in unnoticed.
    const src = srcText(join(__dirname, '../../src/main/procHost.ts'))
    expect(src).toContain("consoleList?: 'ask' | 'prime' | 'once'\n")
    const fn = src.slice(src.indexOf('export function procRouteOf('), src.indexOf('\n}\n', src.indexOf('export function procRouteOf(')) + 3)
    expect(fn).toBe([
      "export function procRouteOf(req: { kind: (ProcRequest | ProcSpawnMsg)['kind']; opts?: ProcOptions }): ProcHostRole {",
      "  if (req.kind !== 'exec') return 'background'",
      '  const c = req.opts?.consoleList',
      "  return c === 'ask' || c === 'prime' || c === 'once' ? 'ask' : 'background'",
      '}',
      '',
    ].join('\n'))
    // procClient routes through it, and nothing else in src/main chooses a host.
    const client = srcText(join(__dirname, '../../src/main/procClient.ts'))
    expect(client).toContain('const ch = channels[procRouteOf(req)]')
    expect(client.match(/channels\.ask\b/g)).toEqual(['channels.ask', 'channels.ask', 'channels.ask'])
  })

  it('a host is told its role by its argv alone', () => {
    expect(procHostRoleFromArgv(['Termpolis.exe', 'procHost.js'])).toBe('background')
    expect(procHostRoleFromArgv(['Termpolis.exe', 'procHost.js', PROC_HOST_ASK_ARG])).toBe('ask')
    expect(procHostRoleFromArgv(['Termpolis.exe', 'procHost.js', '--termpolis-proc-role=background'])).toBe('background')
  })
})

describe('each host runs only what is routed to it', () => {
  beforeEach(() => {
    _resetProcHostForTests()
    H.execFile.mockReset()
    H.exec.mockReset()
    H.spawn.mockReset()
    H.execFile.mockImplementation((_b: string, _a: string[], _o: unknown, cb: (e: null, out: string, err: string) => void) => {
      queueMicrotask(() => cb(null, 'ran', ''))
      return {}
    })
  })
  afterEach(() => _resetProcHostForTests())

  it('the ask host refuses background work and runs nothing for it', async () => {
    __setProcHostRoleForTests('ask')
    const git = await handleProcMessage(BG_EXEC)
    const shell = await handleProcMessage({ kind: 'shell', id: 2, cmd: 'where git', opts: {} })
    const tree = await handleProcMessage({ ...BG_EXEC, id: 3, opts: { tree: true, timeout: 5_000 } })
    for (const r of [git, shell, tree]) {
      expect(r?.ok).toBe(false)
      expect(r?.error?.message).toMatch(/a request for the background host reached the ask host/)
    }
    expect(H.execFile).not.toHaveBeenCalled()
    expect(H.exec).not.toHaveBeenCalled()
    expect(H.spawn).not.toHaveBeenCalled()
  })

  it('the background host refuses the console-list helper\'s requests and starts no helper', async () => {
    __setProcHostRoleForTests('background')
    for (const c of ['ask', 'prime', 'once'] as const) {
      const r = await handleProcMessage(consoleReq(c))
      expect(r?.ok).toBe(false)
      expect(r?.error?.message).toMatch(/a request for the ask host reached the background host/)
    }
    expect(H.execFile).not.toHaveBeenCalled()
    expect(H.spawn).not.toHaveBeenCalled()
  })

  it('each runs its own: the background host a git poll, the ask host a one-shot helper run', async () => {
    __setProcHostRoleForTests('background')
    expect(await handleProcMessage(BG_EXEC)).toMatchObject({ ok: true, stdout: 'ran' })
    __setProcHostRoleForTests('ask')
    expect(await handleProcMessage(consoleReq('once', 2))).toMatchObject({ ok: true, stdout: 'ran' })
    expect(H.execFile.mock.calls.map((c) => c[0])).toEqual(['git', BIN])
    // 'once' runs the helper once, never the kept helper.
    expect(H.spawn).not.toHaveBeenCalled()
  })
})

// ---- the ask host stays short work -------------------------------------------------------------------------------

/** Every object-literal property named `consoleList` in a source file that gives it a value other than `undefined`,
 *  as `file:enclosing function`. Only such a request is routed to the ask host (procRouteOf). */
function consoleListSetters(file: string, text: string): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const found: string[] = []
  const fnName = (n: ts.Node): string => {
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
      if ((ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p)) && p.name) return p.name.getText()
      if (ts.isVariableDeclaration(p)) return p.name.getText()
    }
    return '(top level)'
  }
  const visit = (n: ts.Node): void => {
    if (ts.isShorthandPropertyAssignment(n) && n.name.text === 'consoleList') found.push(`${file}:${fnName(n)}`)
    if (ts.isPropertyAssignment(n) && n.name.getText().replace(/['"]/g, '') === 'consoleList' && n.initializer.getText() !== 'undefined') found.push(`${file}:${fnName(n)}`)
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return found
}

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...sourceFiles(p))
    else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

describe('the ask host stays short work: the console-list helper is all it ever runs (it runs above normal, P5 (a))', () => {
  const SRC = join(__dirname, '../../src')

  it('control: the finder sees a consoleList set by name or by shorthand, and skips one cleared to undefined', () => {
    const text = [
      "function a() { run({ consoleList: 'ask' }) }",
      'const b = (consoleList) => run({ consoleList })',
      'function c() { run({ ...o, consoleList: undefined }) }',
    ].join('\n')
    expect(consoleListSetters('x.ts', text)).toEqual(['x.ts:a', 'x.ts:b'])
  })

  it('one place in all of src asks for the ask host: shellAlone.ts runHelper, which runs the shipped helper script', () => {
    const all = sourceFiles(SRC).flatMap((f) => consoleListSetters(relative(SRC, f).split(sep).join('/'), srcText(f)))
    expect(all).toEqual(['main/shellAlone.ts:runHelper'])
    const sa = srcText(join(SRC, 'main/shellAlone.ts'))
    const at = sa.indexOf('function runHelper(')
    expect(at).toBeGreaterThan(-1)
    const fn = sa.slice(at, sa.indexOf('\n}\n', at))
    // Node (Electron as node) on the helper script that prepareShellAlone found, with the pid to read: nothing else.
    expect(fn).toContain('return execCaptureOffThread(process.execPath, [helper, String(pid), nodePtyLibDir()], {')
  })

  it('a request that is not the helper\'s never runs there: every kind of background work is refused and spawns nothing', async () => {
    _resetProcHostForTests()
    H.execFile.mockReset(); H.exec.mockReset(); H.spawn.mockReset()
    __setProcHostRoleForTests('ask')
    try {
      const reqs: ProcRequest[] = [
        BG_EXEC,
        { ...BG_EXEC, id: 2, bin: process.execPath, args: ['-e', '1'] },
        { ...BG_EXEC, id: 3, opts: { tree: true, timeout: 5_000 } },
        { kind: 'shell', id: 4, cmd: 'where git', opts: {} },
      ]
      for (const r of reqs) expect((await handleProcMessage(r))?.ok).toBe(false)
      expect(H.execFile).not.toHaveBeenCalled()
      expect(H.exec).not.toHaveBeenCalled()
      expect(H.spawn).not.toHaveBeenCalled()
    } finally {
      _resetProcHostForTests()
    }
  })
})

// ---- the ask host's lifecycle is the background host's ------------------------------------------------------------

describe('the ask host lives and dies by the same rules as the background host', () => {
  let hosts: FakeHost[]
  const of = (role: ProcHostRole) => hosts.filter((h) => h.role === role)
  const ask = (id = 0) => quiet(execCaptureOffThread(BIN, [SCRIPT, String(4242 + id), LIB], { consoleList: 'ask', timeout: 5_000 }))
  const git = () => quiet(execCaptureOffThread('git', ['status'], { timeout: 5_000 }))
  const call = (role: ProcHostRole) => (role === 'ask' ? ask() : git())

  beforeEach(() => {
    _resetProcClientForTests()
    hosts = []
    H.execFile.mockReset()
    H.exec.mockReset()
    H.execFile.mockImplementation((_b: string, _a: string[], _o: unknown, cb: (e: null, out: string, err: string) => void) => {
      queueMicrotask(() => cb(null, 'in-process', ''))
      return {}
    })
    setProcSpawner((role) => { const h = fakeHost(role); hosts.push(h); return h })
  })
  afterEach(() => _resetProcClientForTests())

  it('each host is forked once, with its role, and only when its route is first used', async () => {
    void git()
    expect(hosts.map((h) => h.role)).toEqual(['background'])
    quiet(execShellCaptureOffThread('where git', { timeout: 5_000 }))
    quiet(execCaptureOffThread('taskkill', ['/T'], { tree: true, timeout: 5_000 }))
    expect(hosts.map((h) => h.role)).toEqual(['background'])
    void ask()
    quiet(execCaptureOffThread(BIN, [SCRIPT, '0', LIB], { consoleList: 'prime', timeout: 5_000 }))
    quiet(execCaptureOffThread(BIN, [SCRIPT, '1', LIB], { consoleList: 'once', timeout: 5_000 }))
    expect(hosts.map((h) => h.role)).toEqual(['background', 'ask'])
    expect(of('ask')[0].sent.map((m) => (m.kind === 'exec' ? m.opts?.consoleList : m.kind))).toEqual(['ask', 'prime', 'once'])
    expect(of('background')[0].sent.every((m) => m.kind === 'shell' || m.opts?.consoleList === undefined)).toBe(true)
  })

  it('startProcAskHost forks the ask host ahead of the first ask, once, and nothing else', () => {
    startProcAskHost()
    startProcAskHost()
    expect(hosts.map((h) => h.role)).toEqual(['ask'])
    expect(procAskHostActive()).toBe(true)
    expect(procHostActive()).toBe(false)
    void ask()
    expect(hosts).toHaveLength(1)
  })

  // The ask host is started at did-finish-load (index.ts), so the first terminal's first ask can reach main while that
  // host is still coming up. Nothing in main waits for it to be ready: the call is posted on the ask host's channel at
  // once (Electron holds a utilityProcess's messages until the child connects), and answered when the host answers.
  const pendingAfterATick = async (p: Promise<unknown>): Promise<boolean> => {
    let settled = false
    p.then(() => { settled = true }, () => { settled = true })
    await new Promise((r) => setTimeout(r, 20))
    return !settled
  }

  it('an ask that arrives while the ask host is still starting waits on that host: not the background host, not a failure', async () => {
    startProcAskHost()
    const h = of('ask')[0]
    // A prime and an ask, before the host has said anything.
    const prime = quiet(execCaptureOffThread(BIN, [SCRIPT, '0', LIB], { consoleList: 'prime', timeout: 5_000 }))
    const first = ask()
    expect(hosts.map((x) => x.role)).toEqual(['ask'])
    expect(h.sent.map((m) => (m.kind === 'exec' ? m.opts?.consoleList : m.kind))).toEqual(['prime', 'ask'])
    expect(await pendingAfterATick(first)).toBe(true)
    expect(H.execFile).not.toHaveBeenCalled()
    expect(procHostActive()).toBe(false)
    // The host comes up and answers: the ask gets the host's answer.
    h.reply((h.sent[0] as ProcRequest).id, '')
    h.reply((h.sent[1] as ProcRequest).id, '{"self":1,"list":[1]}')
    await expect(prime).resolves.toEqual({ stdout: '', stderr: '' })
    await expect(first).resolves.toEqual({ stdout: '{"self":1,"list":[1]}', stderr: '' })
  })

  it('an ask that arrives before the window has loaded starts the ask host itself; the later start adds no second host', async () => {
    const first = ask()
    expect(hosts.map((x) => x.role)).toEqual(['ask'])
    expect(await pendingAfterATick(first)).toBe(true)
    startProcAskHost()
    expect(hosts).toHaveLength(1)
    const h = of('ask')[0]
    h.reply((h.sent[0] as ProcRequest).id, '{"self":1,"list":[1]}')
    await expect(first).resolves.toEqual({ stdout: '{"self":1,"list":[1]}', stderr: '' })
    expect(H.execFile).not.toHaveBeenCalled()
    expect(procHostActive()).toBe(false)
  })

  it.each<ProcHostRole>(['ask', 'background'])('a %s host that crashes rejects its calls alone, and the next call re-forks it', async (role) => {
    const other: ProcHostRole = role === 'ask' ? 'background' : 'ask'
    const mine = call(role)
    const theirs = call(other)
    of(role)[0].crash(9)
    await expect(mine).rejects.toThrow(/proc host exited \(code 9\) with the call in flight/)
    // The other host's call is untouched: answered when its host answers.
    const t = of(other)[0]
    t.reply((t.sent[0] as ProcRequest).id, 'still here')
    await expect(theirs).resolves.toEqual({ stdout: 'still here', stderr: '' })
    void call(role)
    expect(of(role)).toHaveLength(2)
    expect(of(role)[1].role).toBe(role)
  })

  it('the same restart budget: both hosts are forked as often before each falls back to running in-process', async () => {
    // Crash the host with a call in it until a call is no longer sent to a new one; that call runs in-process.
    const forksUntilFallback = async (role: ProcHostRole): Promise<number> => {
      for (let i = 0; i < 20; i++) {
        const before = of(role).length
        const c = call(role)
        if (of(role).length === before) {
          await expect(c).resolves.toEqual({ stdout: 'in-process', stderr: '' })
          return before
        }
        of(role).at(-1)!.crash(1)
        await expect(c).rejects.toThrow(/proc host exited/)
      }
      return -1
    }
    const asks = await forksUntilFallback('ask')
    const bgs = await forksUntilFallback('background')
    expect(asks).toBe(6)
    expect(bgs).toBe(asks)
    // Each ran its in-process call through runExec: the helper once, and git.
    expect(H.execFile.mock.calls.map((c) => c[0])).toEqual([BIN, 'git'])
  })

  it('quit: shutdownProcHost rejects both hosts\' calls, kills both, and neither is forked again', async () => {
    const a = ask()
    const g = git()
    expect(hosts.map((h) => h.role)).toEqual(['ask', 'background'])
    shutdownProcHost()
    await expect(a).rejects.toThrow(/proc host shut down/)
    await expect(g).rejects.toThrow(/proc host shut down/)
    expect(hosts.map((h) => h.killed)).toEqual([1, 1])
    // After the quit's shutdown: nothing forks, not even the start-up start; calls run in-process.
    startProcAskHost()
    await expect(ask()).resolves.toEqual({ stdout: 'in-process', stderr: '' })
    await expect(git()).resolves.toEqual({ stdout: 'in-process', stderr: '' })
    // will-quit's last pass forks nothing and kills nothing again.
    endProcHostGroupsNow()
    expect(hosts).toHaveLength(2)
    expect(hosts.map((h) => h.killed)).toEqual([1, 1])
    expect(procAskHostActive()).toBe(false)
    expect(procHostActive()).toBe(false)
  })
})

// ---- boot priorities -----------------------------------------------------------------------------------------------

describe('boot: the background host lowers itself once, the ask host raises itself once (Windows)', () => {
  let prio: Array<[number, number]>
  let result: string
  let warned: string[]
  const boot = (role: ProcHostRole, env: NodeJS.ProcessEnv = {}, platform: NodeJS.Platform = 'win32', setPriority?: (pid: number, p: number) => void) => {
    prio = []
    warned = []
    __setHostPriorityDepsForTests({
      os: {
        setPriority: setPriority ?? ((pid: number, p: number) => { prio.push([pid, p]) }),
        constants: { priority: { PRIORITY_BELOW_NORMAL: BELOW, PRIORITY_NORMAL: NORMAL, PRIORITY_ABOVE_NORMAL: ABOVE } },
      },
      env,
    } as Parameters<typeof __setHostPriorityDepsForTests>[0])
    result = bootProcHostPriority(role, { platform, warn: (m) => { warned.push(m) } })
    return prio
  }
  afterEach(() => __setHostPriorityDepsForTests(null))

  it.each<[NodeJS.Platform]>([['win32'], ['linux'], ['darwin']])('background on %s: one call, on itself (pid 0), to below normal', (os) => {
    expect(boot('background', {}, os)).toEqual([[0, BELOW]])
    expect(result).toBe('lowered')
  })
  it('ask on Windows: one call, on itself (pid 0), to above normal, and nothing logged', () => {
    expect(boot('ask')).toEqual([[0, ABOVE]])
    expect(result).toBe('raised')
    expect(warned).toEqual([])
  })
  it.each<[NodeJS.Platform]>([['linux'], ['darwin']])('ask on %s: no call at all', (os) => {
    expect(boot('ask', {}, os)).toEqual([])
    expect(result).toBe('none')
  })
  it.each([['1'], ['true'], ['proc'], ['memory, proc']])('TERMPOLIS_NO_HOST_PRIORITY=%s keeps both hosts at normal, with nothing logged', (v) => {
    expect(boot('background', { TERMPOLIS_NO_HOST_PRIORITY: v })).toEqual([])
    expect(boot('ask', { TERMPOLIS_NO_HOST_PRIORITY: v })).toEqual([])
    expect(result).toBe('disabled')
    expect(warned).toEqual([])
  })
  it('a kill switch naming another host leaves both hosts set', () => {
    expect(boot('background', { TERMPOLIS_NO_HOST_PRIORITY: 'memory' })).toEqual([[0, BELOW]])
    expect(boot('ask', { TERMPOLIS_NO_HOST_PRIORITY: 'pty' })).toEqual([[0, ABOVE]])
  })
  it('a raise the OS refuses is logged once and is not fatal: the ask host goes on at normal', () => {
    expect(boot('ask', {}, 'win32', () => { throw new Error('EACCES') })).toEqual([])
    expect(result).toBe('failed')
    expect(warned).toEqual(['[proc host] the ask host could not raise its own priority; it goes on at normal'])
  })
  it('a raise that throws on its own, or a log that throws, still never stops the boot', () => {
    expect(bootProcHostPriority('ask', { platform: 'win32', raise: () => { throw new Error('x') }, warn: () => { throw new Error('y') } })).toBe('failed')
  })
  it('a failed raise goes to console.warn when no log is given; an unsupported one is not logged', () => {
    const w = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(bootProcHostPriority('ask', { platform: 'win32', raise: () => 'failed' })).toBe('failed')
      expect(w).toHaveBeenCalledTimes(1)
      expect(w.mock.calls[0][0]).toMatch(/ask host could not raise its own priority/)
      expect(bootProcHostPriority('ask', { platform: 'win32', raise: () => 'unsupported' })).toBe('unsupported')
      expect(w).toHaveBeenCalledTimes(1)
    } finally {
      w.mockRestore()
    }
  })
  it('the ask host raises with the proc kill switch name, and the background host never raises', () => {
    const calls: string[] = []
    bootProcHostPriority('background', { platform: 'win32', lower: () => { calls.push('lower'); return 'lowered' }, raise: () => { calls.push('raise'); return 'raised' } })
    bootProcHostPriority('ask', { platform: 'win32', lower: () => { calls.push('lower'); return 'lowered' }, raise: () => { calls.push('raise'); return 'raised' } })
    expect(calls).toEqual(['lower', 'raise'])
  })
  it('the proc hosts set their priority only at boot: one lower, one raise, and the lane is gone', () => {
    const src = srcText(join(__dirname, '../../src/main/procHost.ts'))
    expect(src).not.toMatch(/setLanePriority|PRIORITY_NORMAL|PRIORITY_ABOVE_NORMAL|procLane/)
    expect(existsSync(join(__dirname, '../../src/main/procLane.ts'))).toBe(false)
    // The boot block sets the role from argv and the priority from the role, and nothing else touches priority.
    expect(src).toContain('  hostRole = procHostRoleFromArgv(process.argv)\n  bootProcHostPriority(hostRole)\n')
    expect(src.match(/lowerHostPriority\(/g)).toHaveLength(1)
    expect(src.match(/raiseHostPriority\(/g)).toHaveLength(1)
    expect(src).toContain("raiseHostPriority({ host: 'proc' })")
  })
})
