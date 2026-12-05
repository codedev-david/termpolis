// consoleListServer.ts: the proc host's kept console-list helper (SHELLFLAKE OF-6 root fix). The helper is faked here
// (a child with piped stdin and stdout that the test drives line by line), so every case runs on every OS; the real
// script and a real console are in consoleListServer.process.test.ts and consoleListServer.win.test.ts.
//
// R-numbers are the red list the lead accepted (progress.md, "helper ruling", RULING 1 and 2).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'events'
import {
  createConsoleListServer, CONSOLE_LIST_BACKOFF_MS, CONSOLE_LIST_CRASH_LIMIT, CONSOLE_LIST_CRASH_WINDOW_MS,
  CONSOLE_LIST_READY_MAX_MS, CONSOLE_LIST_SERVE_ENV, CONSOLE_LIST_DEFAULT_MODE, type ConsoleListOutcome,
} from '../../src/main/consoleListServer'

const BIN = '/app/Termpolis'
const SCRIPT = '/app/resources/mcp-adapter/termpolis-console-list.cjs'
const LIB = '/app/node_modules/node-pty/lib'
const TIMEOUT = 5_000
const OPTS = { env: { ELECTRON_RUN_AS_NODE: '1', KEEP: 'me' }, timeout: TIMEOUT }
const askArgs = (pid: number) => [SCRIPT, String(pid), LIB]

/** A helper the test drives: what was written to its stdin, and lines it prints when told to. */
class FakeHelper extends EventEmitter {
  static next = 5000
  pid = FakeHelper.next++
  /** Emits each write as one 'data' chunk, synchronously: what the server reads is exactly what the test sent. */
  stdout = Object.assign(new EventEmitter(), { setEncoding: () => undefined, write: (s: string) => { this.stdout.emit('data', s) } })
  written: string[] = []
  ended = false
  killed = false
  stdin = Object.assign(new EventEmitter(), {
    write: (s: string) => { if (this.throwOnWrite) throw new Error('EPIPE'); this.written.push(s); return true },
    end: () => { this.ended = true },
  })
  throwOnWrite = false
  constructor(public args: string[], public opts: any) { super() }
  kill() { this.killed = true; return true }
  say(o: unknown) { this.stdout.write(JSON.stringify(o) + '\n') }
  ready() { this.say({ ready: true, self: this.pid }) }
  /** The seqs it has been asked, in order. */
  seqs(): number[] { return this.written.map((w) => Number(w.split(' ')[0])) }
  answer(list: number[], seq = this.seqs().at(-1)!) { this.say({ seq, self: this.pid, list: [this.pid, ...list] }) }
  error(message: string, seq = this.seqs().at(-1)!) { this.say({ seq, error: message }) }
  exit(code = 0) { this.emit('exit', code, null) }
}

let helpers: FakeHelper[]
let oneShot: ReturnType<typeof vi.fn>
let log: ReturnType<typeof vi.fn>
let spawn: ReturnType<typeof vi.fn>
const ONE_SHOT: ConsoleListOutcome = { stdout: JSON.stringify({ self: 1, list: [1, 77] }), stderr: '' }

function server(mode?: 'persistent' | 'spare') {
  return createConsoleListServer({ spawn: spawn as any, oneShot: oneShot as any, log: log as any, ...(mode ? { mode } : {}) })
}
/** Lets stream 'data' events and promise chains run. */
const flush = async () => { for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(0) }
const listOf = (o: ConsoleListOutcome) => JSON.parse(o.stdout).list.filter((p: number) => p !== JSON.parse(o.stdout).self)

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 })
  helpers = []
  oneShot = vi.fn(async () => ONE_SHOT)
  log = vi.fn()
  spawn = vi.fn((_bin: string, args: string[], opts: any) => { const c = new FakeHelper(args, opts); helpers.push(c); return c })
})
afterEach(() => { vi.useRealTimers() })

describe('starting the kept helper', () => {
  it('starts the shipped script in serve mode: argv [script, node-pty lib] (the pid goes on stdin), the request env plus the serve switch, hidden, piped', async () => {
    const s = server()
    void s.ask(BIN, askArgs(77), OPTS)
    await flush()
    expect(spawn).toHaveBeenCalledTimes(1)
    const [bin, args, opts] = spawn.mock.calls[0]
    expect(bin).toBe(BIN)
    expect(args).toEqual([SCRIPT, LIB])
    expect(opts.env).toEqual({ ELECTRON_RUN_AS_NODE: '1', KEEP: 'me', [CONSOLE_LIST_SERVE_ENV]: '1' })
    expect(CONSOLE_LIST_SERVE_ENV).toBe('TERMPOLIS_CONSOLE_LIST_SERVE')
    expect(opts.windowsHide).toBe(true)
    expect(opts.stdio).toEqual(['pipe', 'pipe', 'ignore'])
  })

  it('the default mode is the P0 probe\'s pick', () => {
    expect(CONSOLE_LIST_DEFAULT_MODE).toBe('persistent')
    expect(server().mode()).toBe('persistent')
  })
})

describe('R1 a warm ask runs nothing new', () => {
  it('persistent: the second ask goes to the same helper over stdin, no spawn and no one-shot', async () => {
    const s = server('persistent')
    const a1 = s.ask(BIN, askArgs(77), OPTS)
    await flush()
    helpers[0].ready()
    await flush()
    expect(helpers[0].written).toEqual(['1 77\n'])
    helpers[0].answer([77, 900])
    expect(listOf(await a1)).toEqual([77, 900])
    const a2 = s.ask(BIN, askArgs(88), OPTS)
    await flush()
    expect(helpers[0].written).toEqual(['1 77\n', '2 88\n'])
    helpers[0].answer([88])
    const out = await a2
    expect(listOf(out)).toEqual([88])
    expect(JSON.parse(out.stdout).self).toBe(helpers[0].pid)
    expect(out.stderr).toBe('')
    expect(out.error).toBeUndefined()
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(oneShot).not.toHaveBeenCalled()
    expect(s.helperPid()).toBe(helpers[0].pid)
  })

  it('prime starts the helper before the first ask, and that ask is answered with no spawn of its own', async () => {
    const s = server('persistent')
    const primed = s.prime(BIN, [SCRIPT, '0', LIB], OPTS)
    await flush()
    expect(spawn).toHaveBeenCalledTimes(1)
    helpers[0].ready()
    expect(await primed).toBe(true)
    const a = s.ask(BIN, askArgs(77), OPTS)
    await flush()
    helpers[0].answer([77])
    expect(listOf(await a)).toEqual([77])
    expect(spawn).toHaveBeenCalledTimes(1)
    // prime twice: still one helper
    expect(await s.prime(BIN, [SCRIPT, '0', LIB], OPTS)).toBe(true)
    expect(spawn).toHaveBeenCalledTimes(1)
  })

  it('spare: each helper answers one ask and is let go, and the next is started at once, so the next ask is warm too', async () => {
    const s = server('spare')
    const a1 = s.ask(BIN, askArgs(77), OPTS)
    await flush()
    helpers[0].ready()
    await flush()
    helpers[0].answer([77])
    expect(listOf(await a1)).toEqual([77])
    await flush()
    expect(helpers[0].ended).toBe(true)
    expect(spawn).toHaveBeenCalledTimes(2)
    helpers[1].ready()
    await flush()
    const a2 = s.ask(BIN, askArgs(88), OPTS)
    await flush()
    expect(helpers[1].written).toEqual(['2 88\n'])
    helpers[1].answer([88])
    expect(listOf(await a2)).toEqual([88])
    expect(oneShot).not.toHaveBeenCalled()
    // A helper let go exits; that is no failure.
    helpers[0].exit(0)
    helpers[1].exit(0)
    await flush()
    expect(s.mode()).toBe('spare')
  })

  it('spare: a helper whose read failed is let go too, and the failure is the answer', async () => {
    const s = server('spare')
    const a1 = s.ask(BIN, askArgs(77), OPTS)
    await flush()
    helpers[0].ready()
    await flush()
    helpers[0].error('AttachConsole failed')
    const out = await a1
    expect(out.error?.message).toBe('AttachConsole failed')
    expect(out.stdout).toBe('')
    expect(helpers[0].ended).toBe(true)
    expect(spawn).toHaveBeenCalledTimes(2)
  })
})

describe('R2 one ask at a time', () => {
  it('a second ask waits for the first to be answered before it is written', async () => {
    const s = server('persistent')
    const a1 = s.ask(BIN, askArgs(77), OPTS)
    const a2 = s.ask(BIN, askArgs(88), OPTS)
    await flush()
    helpers[0].ready()
    await flush()
    expect(helpers[0].written).toEqual(['1 77\n'])
    helpers[0].answer([77])
    expect(listOf(await a1)).toEqual([77])
    await flush()
    expect(helpers[0].written).toEqual(['1 77\n', '2 88\n'])
    helpers[0].answer([88])
    expect(listOf(await a2)).toEqual([88])
  })

  it('a queued ask keeps the time it arrived with: its timeout counts from its arrival, never past procClient\'s limit', async () => {
    const s = server('persistent')
    const a1 = s.ask(BIN, askArgs(77), OPTS)
    const a2 = s.ask(BIN, askArgs(88), OPTS)
    let done2: ConsoleListOutcome | null = null
    void a2.then((o) => { done2 = o })
    await flush()
    helpers[0].ready()
    await flush()
    await vi.advanceTimersByTimeAsync(4_000)
    helpers[0].answer([77])
    await a1
    await flush()
    await vi.advanceTimersByTimeAsync(TIMEOUT - 4_000 - 1)
    expect(done2).toBeNull()
    await vi.advanceTimersByTimeAsync(2)
    expect(done2!.error?.killed).toBe(true)
  })
})

describe('R3 a helper that dies with the ask in flight', () => {
  it('answers that ask "cannot tell" at once, starts a new helper for the next ask, and drops a stale line', async () => {
    const s = server('persistent')
    const a1 = s.ask(BIN, askArgs(77), OPTS)
    await flush()
    helpers[0].ready()
    await flush()
    const t0 = Date.now()
    helpers[0].exit(1)
    const out = await a1
    expect(Date.now() - t0).toBeLessThan(10)
    expect(out.error?.message).toMatch(/exited/)
    expect(out.error?.killed).toBeUndefined()
    expect(s.helperPid()).toBeNull()
    // The next ask, past the first backoff, starts another helper, which answers it.
    await vi.advanceTimersByTimeAsync(CONSOLE_LIST_BACKOFF_MS[0])
    const a2 = s.ask(BIN, askArgs(88), OPTS)
    await flush()
    expect(spawn).toHaveBeenCalledTimes(2)
    helpers[1].ready()
    await flush()
    // A late line from the dead helper, for its old seq and even for the new one, answers nothing.
    helpers[0].say({ seq: 1, self: helpers[0].pid, list: [1] })
    helpers[0].say({ seq: 2, self: helpers[0].pid, list: [1] })
    await flush()
    helpers[1].answer([88])
    const out2 = await a2
    expect(listOf(out2)).toEqual([88])
    expect(JSON.parse(out2.stdout).self).toBe(helpers[1].pid)
  })

  it('a helper that goes before it is ready answers the waiting ask "cannot tell"', async () => {
    const s = server('persistent')
    const a1 = s.ask(BIN, askArgs(77), OPTS)
    await flush()
    helpers[0].emit('error', new Error('spawn ENOENT'))
    const out = await a1
    expect(out.error?.message).toMatch(/before it was ready/)
  })

  it('lines it cannot read, and lines for no ask, are skipped', async () => {
    const s = server('persistent')
    const a1 = s.ask(BIN, askArgs(77), OPTS)
    await flush()
    helpers[0].stdout.write('not json\n{"other":1}\n')
    helpers[0].ready()
    await flush()
    helpers[0].say({ seq: 99, list: [1] })
    helpers[0].stdout.write(`{"seq":1,"self":${helpers[0].pid},`)
    await flush()
    helpers[0].stdout.write('"list":[77]}\n')
    expect(listOf(await a1)).toEqual([77])
  })
})

describe('R4 a helper that never answers', () => {
  it('answers "cannot tell" as a timeout at the ask\'s 5 s, ends the helper, and the next ask starts another', async () => {
    const s = server('persistent')
    const a1 = s.ask(BIN, askArgs(77), OPTS)
    let out: ConsoleListOutcome | null = null
    void a1.then((o) => { out = o })
    await flush()
    helpers[0].ready()
    await vi.advanceTimersByTimeAsync(TIMEOUT - 1)
    expect(out).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(out!.error?.killed).toBe(true)
    expect(out!.error?.signal).toBe('SIGTERM')
    expect(out!.error?.message).toMatch(/timed out/)
    expect(helpers[0].killed).toBe(true)
    helpers[0].exit(1) // its exit after the kill is not a second failure
    await vi.advanceTimersByTimeAsync(CONSOLE_LIST_BACKOFF_MS[0])
    const a2 = s.ask(BIN, askArgs(88), OPTS)
    await flush()
    expect(spawn).toHaveBeenCalledTimes(2)
    helpers[1].ready()
    await flush()
    helpers[1].answer([88])
    expect(listOf(await a2)).toEqual([88])
    expect(s.mode()).toBe('persistent')
  })

  it('a helper slow to start is waited for within the ask\'s time, and kept: the next ask finds it ready', async () => {
    const s = server('persistent')
    const a1 = s.ask(BIN, askArgs(77), OPTS)
    let out: ConsoleListOutcome | null = null
    void a1.then((o) => { out = o })
    await vi.advanceTimersByTimeAsync(TIMEOUT)
    expect(out!.error?.killed).toBe(true)
    expect(helpers[0].killed).toBe(false)
    helpers[0].ready()
    const a2 = s.ask(BIN, askArgs(88), OPTS)
    await flush()
    expect(helpers[0].written).toEqual(['1 88\n'])
    helpers[0].answer([88])
    expect(listOf(await a2)).toEqual([88])
    expect(spawn).toHaveBeenCalledTimes(1)
  })

  it('a helper never ready is ended at CONSOLE_LIST_READY_MAX_MS and counted as a failure', async () => {
    const s = server('persistent')
    void s.prime(BIN, [SCRIPT, '0', LIB], OPTS)
    await vi.advanceTimersByTimeAsync(CONSOLE_LIST_READY_MAX_MS - 1)
    expect(helpers[0].killed).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(helpers[0].killed).toBe(true)
    // the failure set a backoff: an ask now runs the one-shot
    await s.ask(BIN, askArgs(77), OPTS)
    expect(oneShot).toHaveBeenCalledTimes(1)
    expect(spawn).toHaveBeenCalledTimes(1)
  })

  it('a helper that cannot be written to is ended and the ask answered "cannot tell"', async () => {
    const s = server('persistent')
    const a1 = s.ask(BIN, askArgs(77), OPTS)
    await flush()
    helpers[0].throwOnWrite = true
    helpers[0].ready()
    const out = await a1
    expect(out.error?.message).toMatch(/could not be asked/)
    expect(helpers[0].killed).toBe(true)
    expect(s.helperPid()).toBeNull()
  })
})

describe('R5 bounded restarts', () => {
  /** One failure: a helper started and killed by its own exit, with an ask in flight. */
  async function crash(s: ReturnType<typeof server>) {
    const a = s.ask(BIN, askArgs(77), OPTS)
    await flush()
    const c = helpers.at(-1)!
    c.ready()
    await flush()
    c.exit(1)
    return a
  }

  it('waits 250 ms, 1 s, then 4 s before starting again; an ask in that wait runs the one-shot, never a "cannot tell"', async () => {
    const s = server('persistent')
    await crash(s)
    expect(spawn).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(CONSOLE_LIST_BACKOFF_MS[0] - 1)
    expect(await s.ask(BIN, askArgs(1), OPTS)).toBe(ONE_SHOT)
    expect(spawn).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await crash(s)
    expect(spawn).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(CONSOLE_LIST_BACKOFF_MS[1] - 1)
    expect(await s.ask(BIN, askArgs(1), OPTS)).toBe(ONE_SHOT)
    await vi.advanceTimersByTimeAsync(1)
    const a3 = s.ask(BIN, askArgs(88), OPTS)
    await flush()
    expect(spawn).toHaveBeenCalledTimes(3)
    helpers[2].ready()
    await flush()
    helpers[2].answer([88])
    expect(listOf(await a3)).toEqual([88])
    expect(CONSOLE_LIST_BACKOFF_MS).toEqual([250, 1_000, 4_000])
  })

  it('a good answer resets the backoff', async () => {
    const s = server('persistent')
    await crash(s)
    await vi.advanceTimersByTimeAsync(CONSOLE_LIST_BACKOFF_MS[0])
    const a = s.ask(BIN, askArgs(5), OPTS)
    await flush()
    helpers[1].ready()
    await flush()
    helpers[1].answer([5])
    await a
    helpers[1].exit(1) // a second failure, but the first in a row again: 250 ms, not 1 s
    await vi.advanceTimersByTimeAsync(CONSOLE_LIST_BACKOFF_MS[0])
    void s.ask(BIN, askArgs(6), OPTS)
    await flush()
    expect(spawn).toHaveBeenCalledTimes(3)
  })

  it(`after ${CONSOLE_LIST_CRASH_LIMIT} failures in ${CONSOLE_LIST_CRASH_WINDOW_MS / 1000} s every ask runs the one-shot for good, logged once`, async () => {
    const s = server('persistent')
    for (let i = 0; i < CONSOLE_LIST_CRASH_LIMIT; i++) {
      await crash(s)
      await vi.advanceTimersByTimeAsync(CONSOLE_LIST_BACKOFF_MS[2])
    }
    expect(s.mode()).toBe('oneshot')
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0][0]).toMatch(/failed 3 times in 60 s/)
    for (let i = 0; i < 3; i++) expect(await s.ask(BIN, askArgs(1), OPTS)).toBe(ONE_SHOT)
    await vi.advanceTimersByTimeAsync(10 * CONSOLE_LIST_CRASH_WINDOW_MS)
    expect(await s.ask(BIN, askArgs(1), OPTS)).toBe(ONE_SHOT)
    expect(await s.prime(BIN, [SCRIPT, '0', LIB], OPTS)).toBe(false)
    expect(spawn).toHaveBeenCalledTimes(CONSOLE_LIST_CRASH_LIMIT)
    expect(log).toHaveBeenCalledTimes(1)
    expect([CONSOLE_LIST_CRASH_LIMIT, CONSOLE_LIST_CRASH_WINDOW_MS]).toEqual([3, 60_000])
  })

  it('failures spread wider than the window never add up to the fallback', async () => {
    const s = server('persistent')
    for (let i = 0; i < 5; i++) {
      await crash(s)
      await vi.advanceTimersByTimeAsync(CONSOLE_LIST_CRASH_WINDOW_MS / 2 + 1)
    }
    expect(s.mode()).toBe('persistent')
    expect(log).not.toHaveBeenCalled()
  })

  it('a spawn that throws is a failure, and its ask runs the one-shot', async () => {
    spawn.mockImplementationOnce(() => { throw new Error('EMFILE') })
    const s = server('persistent')
    expect(await s.ask(BIN, askArgs(1), OPTS)).toBe(ONE_SHOT)
    // the failure set the backoff
    expect(await s.ask(BIN, askArgs(1), OPTS)).toBe(ONE_SHOT)
    expect(spawn).toHaveBeenCalledTimes(1)
  })
})

describe('R12 a kept helper that cannot read a second console (RULING 1)', () => {
  it('persistent: the second ask throws FreeConsole, that ask is served by a one-shot, and from then on one helper per ask (spare), no "cannot tell"', async () => {
    const s = server('persistent')
    const a1 = s.ask(BIN, askArgs(77), OPTS)
    await flush()
    helpers[0].ready()
    await flush()
    helpers[0].answer([77])
    await a1
    const a2 = s.ask(BIN, askArgs(88), OPTS)
    await flush()
    helpers[0].error('FreeConsole failed')
    expect(await a2).toBe(ONE_SHOT)
    expect(oneShot).toHaveBeenCalledWith(BIN, askArgs(88), OPTS)
    expect(s.mode()).toBe('spare')
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0][0]).toMatch(/FreeConsole failed/)
    expect(helpers[0].ended).toBe(true)
    // The spare is already started; the next ask is served by it, and it is let go after.
    expect(spawn).toHaveBeenCalledTimes(2)
    helpers[1].ready()
    await flush()
    const a3 = s.ask(BIN, askArgs(99), OPTS)
    await flush()
    helpers[1].answer([99])
    const out3 = await a3
    expect(out3.error).toBeUndefined()
    expect(listOf(out3)).toEqual([99])
    expect(helpers[1].ended).toBe(true)
    expect(spawn).toHaveBeenCalledTimes(3)
    // logged once, however many more
    helpers[2].ready()
    await flush()
    const a4 = s.ask(BIN, askArgs(5), OPTS)
    await flush()
    helpers[2].error('FreeConsole failed')
    expect((await a4).error?.message).toBe('FreeConsole failed')
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('a FreeConsole failure on a helper\'s FIRST ask is that ask\'s answer: a fresh helper would fail it the same way, so no switch', async () => {
    const s = server('persistent')
    const a1 = s.ask(BIN, askArgs(77), OPTS)
    await flush()
    helpers[0].ready()
    await flush()
    helpers[0].error('FreeConsole failed')
    expect((await a1).error?.message).toBe('FreeConsole failed')
    expect(s.mode()).toBe('persistent')
    expect(oneShot).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
  })

  it('any other error from a kept helper is that ask\'s answer, and the helper is kept', async () => {
    const s = server('persistent')
    const a1 = s.ask(BIN, askArgs(77), OPTS)
    await flush()
    helpers[0].ready()
    await flush()
    helpers[0].answer([77])
    await a1
    const a2 = s.ask(BIN, askArgs(88), OPTS)
    await flush()
    helpers[0].error('AttachConsole failed')
    expect((await a2).error?.message).toBe('AttachConsole failed')
    expect(s.mode()).toBe('persistent')
    expect(helpers[0].ended).toBe(false)
    expect(s.helperPid()).toBe(helpers[0].pid)
  })
})

describe('lifecycle', () => {
  it('a request for another script or node-pty folder lets the old helper go and starts one for it', async () => {
    const s = server('persistent')
    void s.prime(BIN, [SCRIPT, '0', LIB], OPTS)
    await flush()
    void s.prime(BIN, [SCRIPT, '0', '/other/lib'], OPTS)
    await flush()
    expect(helpers[0].ended).toBe(true)
    expect(spawn).toHaveBeenCalledTimes(2)
    expect(spawn.mock.calls[1][1]).toEqual([SCRIPT, '/other/lib'])
    helpers[0].exit(0)
    await flush()
    expect(s.helperPid()).toBe(helpers[1].pid)
  })

  it('dispose lets the helper go, and an ask after it runs the one-shot', async () => {
    const s = server('persistent')
    void s.prime(BIN, [SCRIPT, '0', LIB], OPTS)
    await flush()
    s.dispose()
    expect(helpers[0].ended).toBe(true)
    expect(await s.ask(BIN, askArgs(1), OPTS)).toBe(ONE_SHOT)
    expect(await s.prime(BIN, [SCRIPT, '0', LIB], OPTS)).toBe(false)
    expect(spawn).toHaveBeenCalledTimes(1)
    s.dispose()
  })

  it('an ask made after dispose runs the one-shot at once, not queued behind an ask still in flight', async () => {
    const s = server('persistent')
    const a1 = s.ask(BIN, askArgs(1), OPTS)
    await flush()
    helpers[0].ready()
    await flush()
    expect(helpers[0].written).toEqual(['1 1\n'])
    s.dispose()
    let second: ConsoleListOutcome | null = null
    void s.ask(BIN, askArgs(2), OPTS).then((o) => { second = o })
    await flush()
    expect(second).toBe(ONE_SHOT)
    expect(oneShot).toHaveBeenCalledTimes(1)
    expect(helpers[0].written).toEqual(['1 1\n'])
    helpers[0].exit(0)
    expect((await a1).error?.message).toMatch(/exited with the ask in flight/)
    expect(spawn).toHaveBeenCalledTimes(1)
  })

  it('a pid sent after a restart goes to the new helper, never the old one', async () => {
    const s = server('persistent')
    void s.prime(BIN, [SCRIPT, '0', LIB], OPTS)
    await flush()
    helpers[0].ready()
    await flush()
    helpers[0].exit(1)
    await vi.advanceTimersByTimeAsync(CONSOLE_LIST_BACKOFF_MS[0])
    const a = s.ask(BIN, askArgs(42), OPTS)
    await flush()
    helpers[1].ready()
    await flush()
    expect(helpers[0].written).toEqual([])
    expect(helpers[1].written).toEqual(['1 42\n'])
    helpers[1].answer([42])
    expect(listOf(await a)).toEqual([42])
  })
})

describe('edges (green5: every changed line runs)', () => {
  it('with no log given, the switch to the one-shot is written to console.warn', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      spawn.mockImplementation(() => { throw new Error('EMFILE') })
      const s = createConsoleListServer({ spawn: spawn as any, oneShot: oneShot as any, mode: 'persistent' })
      expect(await s.ask(BIN, askArgs(1), OPTS)).toBe(ONE_SHOT)
      await vi.advanceTimersByTimeAsync(CONSOLE_LIST_BACKOFF_MS[0])
      expect(await s.ask(BIN, askArgs(1), OPTS)).toBe(ONE_SHOT)
      await vi.advanceTimersByTimeAsync(CONSOLE_LIST_BACKOFF_MS[1])
      expect(warn).not.toHaveBeenCalled()
      expect(await s.ask(BIN, askArgs(1), OPTS)).toBe(ONE_SHOT)
      expect(spawn).toHaveBeenCalledTimes(CONSOLE_LIST_CRASH_LIMIT)
      expect(s.mode()).toBe('oneshot')
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls[0][0]).toMatch(/failed 3 times in 60 s/)
    } finally {
      warn.mockRestore()
    }
  })

  it('a request with no env gives the helper this process\'s env plus the serve switch', async () => {
    vi.stubEnv('TERMPOLIS_CLS_TEST_MARK', 'from-process')
    try {
      const s = server('persistent')
      void s.ask(BIN, askArgs(77), { timeout: TIMEOUT })
      await flush()
      const opts = spawn.mock.calls[0][2]
      expect(opts.env.TERMPOLIS_CLS_TEST_MARK).toBe('from-process')
      expect(opts.env[CONSOLE_LIST_SERVE_ENV]).toBe('1')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('an ask with no timeout gets 5 s: still waiting at 4999 ms, a timeout at 5000 ms that says so', async () => {
    const s = server('persistent')
    let out: ConsoleListOutcome | null = null
    void s.ask(BIN, askArgs(77), { env: OPTS.env }).then((o) => { out = o })
    await flush()
    // never ready
    await vi.advanceTimersByTimeAsync(4_999)
    expect(out).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(out!.error?.message).toBe('console list timed out after 5000 ms')
    expect(out!.error?.killed).toBe(true)
    expect(out!.error?.signal).toBe('SIGTERM')
  })

  it('a helper that reports an error and then exits is ONE failure (the next start waits 250 ms, not 1 s), and an error on its stdin throws nothing', async () => {
    const s = server('persistent')
    const a1 = s.ask(BIN, askArgs(77), OPTS)
    await flush()
    helpers[0].ready()
    await flush()
    expect(() => helpers[0].stdin.emit('error', new Error('EPIPE'))).not.toThrow()
    helpers[0].emit('error', new Error('read ECONNRESET'))
    helpers[0].exit(1)
    expect((await a1).error?.message).toMatch(/exited with the ask in flight/)
    await vi.advanceTimersByTimeAsync(CONSOLE_LIST_BACKOFF_MS[0])
    const a2 = s.ask(BIN, askArgs(88), OPTS)
    await flush()
    expect(spawn).toHaveBeenCalledTimes(2)
    expect(oneShot).not.toHaveBeenCalled()
    helpers[1].ready()
    await flush()
    helpers[1].answer([88])
    expect(listOf(await a2)).toEqual([88])
  })

  it('a one-shot that rejects still answers its ask with the reason (an Error\'s message, or the value itself), and the queue goes on', async () => {
    spawn.mockImplementation(() => { throw new Error('EMFILE') })
    oneShot.mockRejectedValueOnce(new Error('spawn EACCES')).mockRejectedValueOnce('plain reason')
    const s = server('persistent')
    const a1 = s.ask(BIN, askArgs(1), OPTS)
    const a2 = s.ask(BIN, askArgs(2), OPTS)
    const a3 = s.ask(BIN, askArgs(3), OPTS)
    const o1 = await a1
    const o2 = await a2
    expect([o1.stdout, o1.error?.message]).toEqual(['', 'spawn EACCES'])
    expect([o2.stdout, o2.error?.message]).toEqual(['', 'plain reason'])
    expect(await a3).toBe(ONE_SHOT)
    expect(oneShot).toHaveBeenCalledTimes(3)
  })

  it('spare: a request for another helper while an ask is in flight; the old helper\'s answer lets it go and starts no spare over the new one', async () => {
    const s = server('spare')
    const a1 = s.ask(BIN, askArgs(77), OPTS)
    await flush()
    helpers[0].ready()
    await flush()
    expect(helpers[0].written).toEqual(['1 77\n'])
    void s.prime(BIN, [SCRIPT, '0', '/other/lib'], OPTS)
    await flush()
    expect(spawn).toHaveBeenCalledTimes(2)
    expect(s.helperPid()).toBe(helpers[1].pid)
    helpers[0].answer([77])
    expect(listOf(await a1)).toEqual([77])
    await flush()
    expect(s.helperPid()).toBe(helpers[1].pid)
    expect(spawn).toHaveBeenCalledTimes(2)
    expect(helpers[1].ended).toBe(false)
  })
})

describe('the ready limit (green5: its timer has no guard, so both clears are pinned)', () => {
  it('never ends a helper that became ready, however long it then runs', async () => {
    const s = server('persistent')
    const a1 = s.ask(BIN, askArgs(77), OPTS)
    await flush()
    helpers[0].ready()
    await flush()
    helpers[0].answer([77])
    expect(listOf(await a1)).toEqual([77])
    await vi.advanceTimersByTimeAsync(CONSOLE_LIST_READY_MAX_MS + 1)
    expect(helpers[0].killed).toBe(false)
    expect(s.helperPid()).toBe(helpers[0].pid)
  })

  it('never counts a helper that went before it was ready a second time when the limit passes', async () => {
    const s = server('persistent')
    const a1 = s.ask(BIN, askArgs(77), OPTS)
    await flush()
    helpers[0].exit(1)
    expect((await a1).error?.message).toBe('console-list helper exited before it was ready')
    await vi.advanceTimersByTimeAsync(CONSOLE_LIST_READY_MAX_MS + 1)
    expect(helpers[0].killed).toBe(false)
    // One failure: the backoff is long over, so this ask starts a helper. A second failure at the limit would have
    // set a 1 s backoff from then, and this ask would run the one-shot.
    const a2 = s.ask(BIN, askArgs(88), OPTS)
    await flush()
    expect(spawn).toHaveBeenCalledTimes(2)
    expect(oneShot).not.toHaveBeenCalled()
    helpers[1].ready()
    await flush()
    helpers[1].answer([88])
    expect(listOf(await a2)).toEqual([88])
  })
})
