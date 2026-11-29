// @vitest-environment node
//
// One lease per terminal (accountSwitch.ts, HOLD-C R5 H5-4): every main-side writer takes it and checks it, synchronously, right before
// each key. A switch holds it from its start to its outcome, with a hard deadline (LOCK_MS); a prompt sent by submit_prompt or the phone
// holds it from its text to its Enter. A switch asked for while a prompt is being sent waits for it, and refuses if the send outlives its
// own time. The named reds: Codex R4 5 (a slow OS answer outlives the lock), Opus R5 2 (a switch mid-submit, the phone's 150 ms gap
// included) and Opus R5 5 (Esc written, then the deadline).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  HELD_UNTIL_RELEASED, LOCK_MS, POLL_MS, _resetSwitchLocksForTest, byDeadline, gateSays, holdsLease, leaseForSwitch, locks, relaunchLockReason,
  releaseLease, runAccountSwitch, takeLease,
} from '../../src/main/accountSwitch'
import type { SwitchIO, SwitchWiring } from '../../src/main/accountSwitch'
import { writeThenEnter } from '../../src/main/mcpServer'
import type { McpToolHandlers, SubmitClock, TerminalHold } from '../../src/main/mcpServer'
import type { InputHolder } from '../../src/main/shellAlone'
import { RELAUNCH_HELD } from '../../src/shared/accountSwitch'
import type { AgentAccount } from '../../src/shared/agentAccounts'
import { FakeTerminal, arm } from './_switchTerminal'

const TARGET: AgentAccount = { id: 'g2', agent: 'claude', label: 'work', profile: null, autoOffer: true, order: 1, connect: false, origin: 'label', links: [] }

beforeEach(() => _resetSwitchLocksForTest())
afterEach(() => {
  vi.useRealTimers()
  _resetSwitchLocksForTest()
})

/** main's takeTerminal (index.ts), over the real locks. */
function takeTerminal(terminalId: string, ms: number): TerminalHold | string {
  const now = Date.now()
  const lease = takeLease(terminalId, 'submit', now, now + ms)
  return lease ? { held: () => lease.held(), release: () => releaseLease(lease) } : (relaunchLockReason(terminalId, now) ?? 'a switch is already running in this terminal')
}

/** An IO with only what leaseForSwitch reads: a clock that moves when it sleeps, and a hook at each sleep. `yields`: each sleep lets
 *  the event loop turn, as a real one does. */
function clockIO(onSleep: (now: number) => void = () => {}, yields = false): SwitchIO & { slept: number } {
  let now = 1000
  const io = {
    slept: 0,
    output: () => null, outputFrom: () => '', end: () => 0, size: () => ({ cols: 80, rows: 24 }),
    sleep: async (ms: number) => {
      now += ms
      io.slept++
      onSleep(now)
      if (yields) await new Promise((r) => setTimeout(r, 0))
    },
    now: () => now,
  }
  return io as SwitchIO & { slept: number }
}

describe('takeLease, holdsLease, releaseLease', () => {
  it('a lease is the terminal\'s only one: none while anything holds it, and its holder\'s until let go', () => {
    const a = takeLease('t1', 'account', 0)!
    expect(a).toMatchObject({ id: 't1', kind: 'account', deadline: Number.POSITIVE_INFINITY, wrote: 0 })
    expect(a.held()).toBe(true)
    expect(locks.get('t1')!.until).toBe(HELD_UNTIL_RELEASED)
    expect(takeLease('t1', 'submit', 0)).toBeNull()
    expect(relaunchLockReason('t1', 0)).toBe(RELAUNCH_HELD.account)
    releaseLease(a)
    expect(a.held()).toBe(false)
    expect(locks.get('t1')).toBeUndefined()
  })

  it('a lease let go lets go only its own hold, never the one taken after it', () => {
    const a = takeLease('t1', 'submit', 0, 10)!
    // Its time ran out, and another took the terminal.
    expect(relaunchLockReason('t1', 10)).toBeNull()
    const b = takeLease('t1', 'account', 10)!
    releaseLease(a)
    expect(locks.get('t1')!.owner).toBe(b.owner)
    expect(b.held()).toBe(true)
    expect(a.held()).toBe(false)
  })

  it('holds only while its time lasts', () => {
    const a = takeLease('t1', 'submit', 100, 200, 150)!
    expect(a.deadline).toBe(150)
    expect(holdsLease('t1', a.owner, 199)).toBe(true)
    expect(holdsLease('t1', a.owner, 200)).toBe(false)
    expect(holdsLease('t1', Symbol('other'), 150)).toBe(false)
    expect(holdsLease('t2', a.owner, 150)).toBe(false)
  })
})

describe('leaseForSwitch', () => {
  it('takes a free terminal\'s lease, its deadline LOCK_MS away, held until let go', async () => {
    const io = clockIO()
    const lease = await leaseForSwitch(io, 't1', 'account')
    if (typeof lease === 'string') throw new Error(lease)
    expect(lease.deadline).toBe(1000 + LOCK_MS)
    expect(locks.get('t1')!.until).toBe(HELD_UNTIL_RELEASED)
    expect(io.slept).toBe(0)
  })

  it('refuses at once while another switch, the model picker or a worker\'s restart holds the terminal', async () => {
    for (const kind of ['account', 'model', 'worker'] as const) {
      _resetSwitchLocksForTest()
      locks.set('t1', { until: HELD_UNTIL_RELEASED, kind, owner: Symbol(kind) })
      const io = clockIO()
      expect(await leaseForSwitch(io, 't1', 'account')).toBe('a switch is already running in this terminal')
      expect(io.slept).toBe(0)
    }
  })

  it('Opus R5 2: waits out a prompt being sent, polling, and takes the lease once it is let go', async () => {
    const send = takeLease('t1', 'submit', 1000, 1000 + 5000)!
    const io = clockIO((now) => { if (now >= 1000 + 3 * POLL_MS) releaseLease(send) })
    const lease = await leaseForSwitch(io, 't1', 'account')
    expect(typeof lease).not.toBe('string')
    expect(io.slept).toBe(3)
    expect(locks.get('t1')!.kind).toBe('account')
  })

  it('Opus R5 2: refuses with the send\'s own words once it outlives its time, its hold left for it to let go', async () => {
    const send = takeLease('t1', 'submit', 1000, 1000 + 2 * POLL_MS)!
    const io = clockIO()
    expect(await leaseForSwitch(io, 't1', 'account')).toBe(RELAUNCH_HELD.submit)
    expect(RELAUNCH_HELD.submit).toBe('Termpolis is sending a prompt to this terminal. Try again in a moment.')
    expect(locks.get('t1')!.owner).toBe(send.owner)
  })

  it('takes the lease over a hold of another kind whose time ran out', async () => {
    locks.set('t1', { until: 500, kind: 'model', owner: Symbol('model') })
    const lease = await leaseForSwitch(clockIO(), 't1', 'account')
    expect(typeof lease).not.toBe('string')
    expect(locks.get('t1')!.kind).toBe('account')
  })
})

describe('byDeadline', () => {
  it('is the run\'s outcome when it comes first, and clears its timer', async () => {
    vi.useFakeTimers()
    const late = vi.fn(() => 'late')
    expect(await byDeadline(Promise.resolve('run'), 1000, late)).toBe('run')
    expect(vi.getTimerCount()).toBe(0)
    expect(late).not.toHaveBeenCalled()
  })

  it('is late()\'s once the time passes first, the run still pending', async () => {
    vi.useFakeTimers()
    const out = byDeadline(new Promise<string>(() => {}), 1000, () => 'late')
    await vi.advanceTimersByTimeAsync(999)
    let done = false
    void out.then(() => { done = true })
    await Promise.resolve()
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await out).toBe('late')
  })
})

// A program's name proves nothing (HOLD-C R7 H7-5): agentPrograms is gone. What a stopped switch's card is told of its gate instead (H7-6).
describe('gateSays', () => {
  it('carries the reason of the refused line over the last of the gate, and what was left typed, and nothing more', () => {
    expect(gateSays({ lastRefusal: null })).toEqual({})
    expect(gateSays({ lastRefusal: 'agent-unproven' })).toEqual({ refusal: 'agent-unproven' })
    expect(gateSays({ lastRefusal: 'lease', refusal: 'continuation', left: 'cl' })).toEqual({ refusal: 'continuation', left: 'cl' })
    expect(gateSays({ left: '' })).toEqual({})
  })
})

describe('a prompt and a switch take turns at the terminal (H5-4)', () => {
  it('Opus R5 2: the phone\'s text, its 150 ms and its Enter are one hold: a switch asked for in the gap waits, and types after the Enter', async () => {
    const order: string[] = []
    const handlers = {
      writeToTerminal: (_id: string, text: string) => { order.push(`write:${JSON.stringify(text)}`) },
      takeTerminal,
    } as unknown as McpToolHandlers
    let inGap: Promise<unknown> | null = null
    const clock: SubmitClock = {
      now: () => Date.now(),
      sleep: async () => {
        // The gap between the text and its Enter: the terminal is the send's, and a switch can't have it.
        expect(relaunchLockReason('t1')).toBe(RELAUNCH_HELD.submit)
        expect(takeLease('t1', 'account')).toBeNull()
        const io = clockIO((now) => { if (now > 1000 + 1000 * POLL_MS) throw new Error('waited too long') }, true)
        inGap = leaseForSwitch(io, 't1', 'account').then((l) => { order.push(typeof l === 'string' ? `refused:${l}` : 'switch'); return l })
        for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
        order.push('settled')
      },
    }
    await writeThenEnter(handlers, 't1', 'hi\r', 150, clock)
    const lease = await inGap!
    expect(order[0]).toBe('write:"hi"')
    expect(order.indexOf('write:"\\r"')).toBeGreaterThan(order.indexOf('settled'))
    expect(order.indexOf('switch')).toBeGreaterThan(order.indexOf('write:"\\r"'))
    expect(typeof lease).not.toBe('string')
  })

  it('Opus R5 2: a prompt asked for while a switch holds the terminal types nothing, with the switch\'s words', async () => {
    takeLease('t1', 'account')
    const writes: string[] = []
    const handlers = { writeToTerminal: (_id: string, t: string) => { writes.push(t) }, takeTerminal } as unknown as McpToolHandlers
    await expect(writeThenEnter(handlers, 't1', 'hi\r', 150, { now: () => 0, sleep: async () => {} })).rejects.toThrow(RELAUNCH_HELD.account)
    expect(writes).toEqual([])
  })
})

/** A Claude Code terminal at its idle box (or its limit menu), after this shell's marked prompt and its launch line; the OS's answer the
 *  caller's. */
function claudeAtBox(holder: () => Promise<InputHolder | null>, start: 'idle' | 'menu' = 'idle'): { t: FakeTerminal; io: SwitchIO } {
  const t = new FakeTerminal({ agent: 'claude', family: 'posix', start, exit: 'hint', foreground: true })
  const wiring: SwitchWiring = { ...t.io(), inputHolder: holder }
  return { t, io: arm(wiring) }
}

describe('a switch behind a prompt that outlives its time (H5-4)', () => {
  it('waits for it, then refuses with its words, typing nothing and leaving its hold to it', async () => {
    const { t, io } = claudeAtBox(async () => ({ shell: false, leader: 4242, comm: 'claude', child: true, group: [4242] }))
    const send = Symbol('submit')
    locks.set('t1', { until: io.now() + 2 * POLL_MS, kind: 'submit', owner: send })
    const outcome = await runAccountSwitch({ terminalId: 't1', targetId: TARGET.id, shellType: 'gitbash' }, {
      io, target: TARGET, agent: 'claude', start: { at: t.launchedAt, commands: [t.launchLine()] }, newSessionId: () => 'n', record: () => {},
    })
    expect(outcome).toEqual({ kind: 'refused', why: RELAUNCH_HELD.submit })
    expect(t.writes).toEqual([])
    expect(locks.get('t1')!.owner).toBe(send)
  })
})

describe('the switch\'s deadline (H5-4)', () => {
  it('Codex R4 5: an OS answer that outlives the lock: unknown-exit at LOCK_MS, nothing typed, the lease let go, and the late answer types nothing', async () => {
    vi.useFakeTimers()
    let answer: (h: InputHolder) => void = () => {}
    let asks = 0
    const { t, io } = claudeAtBox(() => { asks++; return new Promise((r) => { answer = r }) })
    const run = runAccountSwitch({ terminalId: 't1', targetId: TARGET.id, shellType: 'gitbash' }, {
      io, target: TARGET, agent: 'claude', start: { at: t.launchedAt, commands: [t.launchLine()] }, newSessionId: () => 'n', record: () => {},
    })
    await vi.advanceTimersByTimeAsync(LOCK_MS - 1)
    expect(asks).toBe(1)
    expect(locks.get('t1')!.kind).toBe('account')
    await vi.advanceTimersByTimeAsync(1)
    // Typed nothing (the OS's liveness look before the gate saw the agent running).
    expect(await run).toEqual({ kind: 'unknown-exit', osSees: true })
    expect(locks.get('t1')).toBeUndefined()
    // The answer comes at last, the agent's: the gate's next ask and its write find the lease gone.
    answer({ shell: false, leader: 4242, comm: 'claude', child: true, group: [4242] })
    await vi.advanceTimersByTimeAsync(10_000)
    answer({ shell: false, leader: 4242, comm: 'claude', child: true, group: [4242] })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(t.writes).toEqual([])
  })

  it('the OS never answers at all before the deadline: unknown-exit with no word that the OS saw anything, nothing typed', async () => {
    vi.useFakeTimers()
    const t = new FakeTerminal({ agent: 'claude', family: 'posix', start: 'idle', exit: 'hint', foreground: true })
    const silent = () => new Promise<never>(() => {})
    const io = arm({ ...t.io(), shellAlone: silent, inputHolder: silent })
    const run = runAccountSwitch({ terminalId: 't1', targetId: TARGET.id, shellType: 'gitbash' }, {
      io, target: TARGET, agent: 'claude', start: { at: t.launchedAt, commands: [t.launchLine()] }, newSessionId: () => 'n', record: () => {},
    })
    await vi.advanceTimersByTimeAsync(LOCK_MS)
    expect(await run).toEqual({ kind: 'unknown-exit' })
    expect(t.writes).toEqual([])
    expect(locks.get('t1')).toBeUndefined()
  })

  it('Opus R5 5: Esc written, then the deadline: exit-unconfirmed, never "as you left it"', async () => {
    vi.useFakeTimers()
    let asks = 0
    const agent: InputHolder = { shell: false, leader: 4242, comm: 'claude', child: true, group: [4242] }
    // The OS answers at once for the Esc that closes the limit menu (two asks, a bracketed pair), then never again.
    const { t, io } = claudeAtBox(() => (++asks <= 2 ? Promise.resolve(agent) : new Promise(() => {})), 'menu')
    const run = runAccountSwitch({ terminalId: 't1', targetId: TARGET.id, shellType: 'gitbash' }, {
      io, target: TARGET, agent: 'claude', start: { at: t.launchedAt, commands: [t.launchLine()] }, newSessionId: () => 'n', record: () => {},
    })
    await vi.advanceTimersByTimeAsync(LOCK_MS)
    const outcome = await run
    expect(t.writes).toEqual(['\x1b'])
    expect(outcome).toEqual({ kind: 'exit-unconfirmed', osSees: true })
    expect(locks.get('t1')).toBeUndefined()
  })

  it('Opus R5 5: Esc written, then the gate refuses the next key: exit-unconfirmed, never "as you left it"', async () => {
    let asks = 0
    const agent: InputHolder = { shell: false, leader: 4242, comm: 'claude', child: true, group: [4242] }
    // The agent's for the Esc; then the OS sees only the shell, where the agent's key is no key.
    const { t, io } = claudeAtBox(async () => (++asks <= 2 ? agent : { shell: true }), 'menu')
    const outcome = await runAccountSwitch({ terminalId: 't1', targetId: TARGET.id, shellType: 'gitbash' }, {
      io, target: TARGET, agent: 'claude', start: { at: t.launchedAt, commands: [t.launchLine()] }, newSessionId: () => 'n', record: () => {},
    })
    expect(t.writes).toEqual(['\x1b'])
    expect(outcome).toMatchObject({ kind: 'exit-unconfirmed' })
  })
})
