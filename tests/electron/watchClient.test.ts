// watchClient: main's side of the git watch host (GITUNWATCH). Main holds the ref counts and only posts messages;
// the host (a utilityProcess) opens and closes every watch. These pin what the client promises: the host is forked
// lazily, what main sends before it is ready goes in order once it is, a host that dies is replaced and given every
// held root again (and the renderer told they may have changed), a host that keeps dying is given up on, and quit
// never waits. The transport is a fake: nothing here forks anything.
import { describe, it, expect, vi } from 'vitest'
import { createWatchClient, RESTART_BUDGET, RESTART_WINDOW_MS, type WatchHostTransport } from '../../src/main/watchClient'
import type { WatchHostReply, WatchHostRequest } from '../../src/main/watchHost'

interface FakeHost extends WatchHostTransport {
  sent: WatchHostRequest[]
  killed: number
  reply(m: WatchHostReply): void
  ready(): void
  exit(code?: number): void
}

function fakeHost(opts: { throwOnPost?: () => boolean; throwOnKill?: boolean } = {}): FakeHost {
  let onMsg: ((m: WatchHostReply) => void) | null = null
  let onExit: ((code: number) => void) | null = null
  const h: FakeHost = {
    sent: [],
    killed: 0,
    postMessage: (m) => {
      if (opts.throwOnPost?.()) throw new Error('channel closed')
      h.sent.push(m)
    },
    onMessage: (cb) => { onMsg = cb },
    onExit: (cb) => { onExit = cb },
    kill: () => {
      if (opts.throwOnKill) throw new Error('already gone')
      h.killed++
    },
    reply: (m) => onMsg?.(m),
    ready: () => onMsg?.({ kind: 'ready', bootMs: 120, rss: 30_000_000 }),
    exit: (code = 1) => onExit?.(code),
  }
  return h
}

function rig(opts: { spawnThrows?: () => boolean; hostOpts?: Parameters<typeof fakeHost>[0] } = {}) {
  const hosts: FakeHost[] = []
  let clock = 1_000
  const onChange = vi.fn()
  const log = vi.fn()
  const spawn = vi.fn(() => {
    if (opts.spawnThrows?.()) throw new Error('fork failed')
    const h = fakeHost(opts.hostOpts)
    hosts.push(h)
    return h
  })
  const client = createWatchClient({ spawn, onChange, log, now: () => clock })
  return {
    client, hosts, spawn, onChange, log,
    last: () => hosts[hosts.length - 1],
    tick: (ms: number) => { clock += ms },
  }
}

describe('watchClient: start', () => {
  it('forks nothing until the first add (a session with no repository never starts the host)', () => {
    const r = rig()
    r.client.setGatesPaused(true)
    r.client.remove('/never-added')
    expect(r.spawn).not.toHaveBeenCalled()
    expect(r.client.stats()).toMatchObject({ spawns: 0, up: false, firstAddAt: null })
  })

  it('forks once on the first add and holds every message, in order, until the host is ready', () => {
    const r = rig()
    r.client.add('/a')
    r.client.add('/b')
    r.client.remove('/a')
    r.client.add('/a')
    expect(r.spawn).toHaveBeenCalledTimes(1)
    expect(r.last().sent).toEqual([])
    r.last().ready()
    expect(r.last().sent).toEqual([
      { kind: 'add', root: '/a' },
      { kind: 'add', root: '/b' },
      { kind: 'remove', root: '/a' },
      { kind: 'add', root: '/a' },
    ])
    expect(r.client.stats()).toMatchObject({ spawns: 1, up: true, firstAddAt: 1_000, lastSpawnAt: 1_000, lastReadyAt: 1_000, bootMs: 120, rss: 30_000_000 })
  })

  it('posts straight to a ready host', () => {
    const r = rig()
    r.client.add('/a')
    r.last().ready()
    r.client.add('/b')
    r.client.remove('/b')
    expect(r.last().sent.slice(1)).toEqual([{ kind: 'add', root: '/b' }, { kind: 'remove', root: '/b' }])
  })

  it('sends the governor pause FIRST when it was on before the host was ready, and nothing when it is off', () => {
    const r = rig()
    r.client.setGatesPaused(true, { staggerMs: 500 })
    r.client.add('/a')
    r.last().ready()
    expect(r.last().sent).toEqual([{ kind: 'gates', paused: true }, { kind: 'add', root: '/a' }])

    const q = rig()
    q.client.setGatesPaused(true)
    q.client.setGatesPaused(false)
    q.client.add('/a')
    q.last().ready()
    expect(q.last().sent).toEqual([{ kind: 'add', root: '/a' }])
  })

  it('forwards the SHED caps to a ready host, and replays them to a host that starts while SHED is on (SRCSTALL)', () => {
    const r = rig()
    r.client.add('/a')
    r.last().ready()
    r.client.setGatesPaused(true, { capMs: 3000, massCapMs: 30_000 })
    expect(r.last().sent.slice(1)).toEqual([{ kind: 'gates', paused: true, capMs: 3000, massCapMs: 30_000 }])
    // The resume carries no caps, and neither does a later pause that was given none: no caps linger from the last SHED.
    r.client.setGatesPaused(false)
    r.client.setGatesPaused(true)
    expect(r.last().sent.slice(2)).toEqual([{ kind: 'gates', paused: false }, { kind: 'gates', paused: true }])

    const q = rig()
    q.client.setGatesPaused(true, { capMs: 3000, massCapMs: 30_000 })
    q.client.add('/a')
    q.last().ready()
    expect(q.last().sent).toEqual([{ kind: 'gates', paused: true, capMs: 3000, massCapMs: 30_000 }, { kind: 'add', root: '/a' }])
  })

  it('forwards the pause, with its stagger, to a ready host', () => {
    const r = rig()
    r.client.add('/a')
    r.last().ready()
    r.client.setGatesPaused(true, { staggerMs: 250 })
    r.client.setGatesPaused(false)
    expect(r.last().sent.slice(1)).toEqual([
      { kind: 'gates', paused: true, staggerMs: 250 },
      { kind: 'gates', paused: false, staggerMs: undefined },
    ])
  })

  it('ignores a second ready and a reply that is not an object', () => {
    const r = rig()
    r.client.add('/a')
    r.last().ready()
    r.last().ready()
    r.last().reply(null as unknown as WatchHostReply)
    r.last().reply({ kind: 'nonsense' } as unknown as WatchHostReply)
    expect(r.last().sent).toEqual([{ kind: 'add', root: '/a' }])
  })

  it('records null boot facts when ready carries none', () => {
    const r = rig()
    r.client.add('/a')
    r.last().reply({ kind: 'ready' } as unknown as WatchHostReply)
    expect(r.client.stats()).toMatchObject({ up: true, bootMs: null, rss: null })
  })

  it('takes a remove of a root it does not hold as nothing', () => {
    const r = rig()
    r.client.add('/a')
    r.last().ready()
    r.client.remove('/b')
    expect(r.last().sent).toEqual([{ kind: 'add', root: '/a' }])
  })

  it('a root held twice is removed once per ref, and a third remove sends nothing', () => {
    const r = rig()
    r.client.add('/a')
    r.client.add('/a')
    r.last().ready()
    r.client.remove('/a')
    r.client.remove('/a')
    r.client.remove('/a')
    expect(r.last().sent).toEqual([
      { kind: 'add', root: '/a' },
      { kind: 'add', root: '/a' },
      { kind: 'remove', root: '/a' },
      { kind: 'remove', root: '/a' },
    ])
  })
})

describe('watchClient: what the host tells main', () => {
  it('delivers a change, and remembers when the first one came', () => {
    const r = rig()
    r.client.add('/a')
    r.last().ready()
    r.tick(700)
    r.last().reply({ kind: 'changed', root: '/a' })
    r.last().reply({ kind: 'changed', root: 7 } as unknown as WatchHostReply)
    expect(r.onChange.mock.calls).toEqual([['/a']])
    expect(r.client.stats().firstChangeAt).toBe(1_700)
  })

  it('passes the host log lines on, and a change handler that throws only logs', () => {
    const r = rig()
    r.onChange.mockImplementation(() => { throw new Error('boom') })
    r.client.add('/a')
    r.last().ready()
    r.last().reply({ kind: 'log', msg: 'git watch: add /a failed (EMFILE)' })
    r.last().reply({ kind: 'log', msg: 5 } as unknown as WatchHostReply)
    r.last().reply({ kind: 'changed', root: '/a' })
    expect(r.log.mock.calls.map((c) => c[0])).toEqual([
      'git watch: add /a failed (EMFILE)',
      'git watch: change handler failed (boom)',
    ])
  })

  it('a change handler that throws something other than an Error is logged as text', () => {
    const r = rig()
    r.onChange.mockImplementation(() => { throw 'plain' })
    r.client.add('/a')
    r.last().ready()
    r.last().reply({ kind: 'changed', root: '/a' })
    expect(r.log).toHaveBeenCalledWith('git watch: change handler failed (plain)')
  })

  it('a log callback that throws changes nothing', () => {
    const spawn = () => fakeHost()
    let h: FakeHost | null = null
    const client = createWatchClient({
      spawn: () => (h = spawn()),
      onChange: () => {},
      log: () => { throw new Error('console is gone') },
    })
    client.add('/a')
    h!.ready()
    expect(() => h!.reply({ kind: 'log', msg: 'x' })).not.toThrow()
  })

  it('ignores what a replaced host still says', () => {
    const r = rig()
    r.client.add('/a')
    const first = r.last()
    first.ready()
    first.exit(1)
    first.reply({ kind: 'changed', root: '/a' })
    first.exit(1)
    expect(r.onChange).not.toHaveBeenCalled()
    expect(r.client.stats().exits).toBe(1)
  })
})

describe('watchClient: a host that exits', () => {
  it('is forked again at once and given every held root, once per ref, before what came meanwhile', () => {
    const r = rig()
    r.client.add('/a')
    r.client.add('/a')
    r.client.add('/b')
    r.last().ready()
    r.last().exit(9)
    expect(r.spawn).toHaveBeenCalledTimes(2)
    expect(r.client.stats()).toMatchObject({ spawns: 2, exits: 1, up: false })
    r.client.remove('/b')
    r.client.add('/c')
    r.last().ready()
    expect(r.last().sent).toEqual([
      { kind: 'add', root: '/a' },
      { kind: 'add', root: '/a' },
      { kind: 'add', root: '/b' },
      { kind: 'remove', root: '/b' },
      { kind: 'add', root: '/c' },
    ])
    expect(r.log).toHaveBeenCalledWith('git watch host: exited (code 9); starting it again')
  })

  it('tells the renderer every held root may have changed once the new host is ready (and not before)', () => {
    const r = rig()
    r.client.add('/a')
    r.client.add('/b')
    r.last().ready()
    r.last().exit(1)
    expect(r.onChange).not.toHaveBeenCalled()
    r.last().ready()
    expect(r.onChange.mock.calls).toEqual([['/a'], ['/b']])
    // Only once.
    r.last().reply({ kind: 'changed', root: '/a' })
    expect(r.onChange).toHaveBeenCalledTimes(3)
  })

  // OF-30B (git-watch-host.spec.ts :406, 2 of 8 on Windows): the terminal's dot moved from the 8.3 cwd to the long one
  // (git:unwatch, git:watch: one root, let go and taken back) while the new host was starting. The unwatch landed
  // before its ready, the watch after it, so at ready nothing was held and the resync told nobody; the edit made while
  // no host watched was never announced, and main's git cache for the root was never dropped.
  it('a root held when the host died, let go before the new one is ready and taken back after, is still told it may have changed', () => {
    const r = rig()
    r.client.add('/a')
    r.last().ready()
    r.last().exit(1)
    r.client.remove('/a')
    r.last().ready()
    expect(r.onChange).not.toHaveBeenCalled()
    r.client.add('/a')
    expect(r.last().sent).toEqual([{ kind: 'add', root: '/a' }, { kind: 'remove', root: '/a' }, { kind: 'add', root: '/a' }])
    expect(r.onChange.mock.calls).toEqual([['/a']])
    // Once: the next add of it is an ordinary one.
    r.client.remove('/a')
    r.client.add('/a')
    expect(r.onChange).toHaveBeenCalledTimes(1)
  })

  it('a root taken back before the new host is ready is told once, at the ready, not again at its next add', () => {
    const r = rig()
    r.client.add('/a')
    r.last().ready()
    r.last().exit(1)
    r.client.remove('/a')
    r.client.add('/a')
    r.last().ready()
    expect(r.onChange.mock.calls).toEqual([['/a']])
    r.client.add('/a')
    expect(r.onChange).toHaveBeenCalledTimes(1)
  })

  it('a root let go before the host died is not one it missed', () => {
    const r = rig()
    r.client.add('/a')
    r.client.add('/b')
    r.last().ready()
    r.client.remove('/a')
    r.last().exit(1)
    r.last().ready()
    expect(r.onChange.mock.calls).toEqual([['/b']])
    r.client.add('/a')
    expect(r.onChange.mock.calls).toEqual([['/b']])
  })

  it('a root missed across two exits in a row is told once, when it is taken back', () => {
    const r = rig()
    r.client.add('/a')
    r.last().ready()
    r.last().exit(1)
    r.client.remove('/a')
    r.last().exit(1)
    expect(r.spawn).toHaveBeenCalledTimes(2)
    r.client.add('/a')
    expect(r.spawn).toHaveBeenCalledTimes(3)
    expect(r.onChange).not.toHaveBeenCalled()
    r.last().ready()
    expect(r.onChange.mock.calls).toEqual([['/a']])
  })

  it('replaces an exit before ready too: what the dead host never got is in the counts', () => {
    const r = rig()
    r.client.add('/a')
    r.client.remove('/a')
    r.client.add('/b')
    r.last().exit(1)
    r.last().ready()
    expect(r.last().sent).toEqual([{ kind: 'add', root: '/b' }])
  })

  it('with nothing held, waits for the next add to fork', () => {
    const r = rig()
    r.client.add('/a')
    r.last().ready()
    r.client.remove('/a')
    r.last().exit(0)
    expect(r.spawn).toHaveBeenCalledTimes(1)
    r.client.add('/b')
    expect(r.spawn).toHaveBeenCalledTimes(2)
    r.last().ready()
    expect(r.last().sent).toEqual([{ kind: 'add', root: '/b' }])
    expect(r.onChange.mock.calls).toEqual([['/b']])
  })

  it('replays the governor pause to the new host', () => {
    const r = rig()
    r.client.add('/a')
    r.last().ready()
    r.client.setGatesPaused(true)
    r.last().exit(1)
    r.last().ready()
    expect(r.last().sent[0]).toEqual({ kind: 'gates', paused: true })
  })

  it(`gives up after more than ${RESTART_BUDGET} exits within ${RESTART_WINDOW_MS / 1000} s, says so once, and forks nothing again`, () => {
    const r = rig()
    r.client.add('/a')
    for (let i = 0; i < RESTART_BUDGET; i++) { r.last().exit(1); r.tick(100) }
    expect(r.client.stats().stopped).toBe(false)
    r.last().exit(1)
    expect(r.client.stats()).toMatchObject({ stopped: true, exits: RESTART_BUDGET + 1, spawns: RESTART_BUDGET + 1 })
    expect(r.log.mock.calls.filter((c) => /not started again/.test(c[0]))).toEqual([
      [`git watch host: exited ${RESTART_BUDGET + 1} times within ${RESTART_WINDOW_MS / 1000} s; not started again (repositories are still polled)`],
    ])
    r.client.add('/b')
    r.client.remove('/a')
    r.client.setGatesPaused(true)
    expect(r.spawn).toHaveBeenCalledTimes(RESTART_BUDGET + 1)
  })

  it('does not give up on exits spread wider than the window', () => {
    const r = rig()
    r.client.add('/a')
    for (let i = 0; i < RESTART_BUDGET * 3; i++) { r.last().ready(); r.last().exit(1); r.tick(RESTART_WINDOW_MS / RESTART_BUDGET + 1) }
    expect(r.client.stats().stopped).toBe(false)
    expect(r.spawn).toHaveBeenCalledTimes(RESTART_BUDGET * 3 + 1)
  })

  it('counts a fork that throws as an exit, and stops after the budget', () => {
    let fail = true
    const r = rig({ spawnThrows: () => fail })
    r.client.add('/a')
    expect(r.client.stats()).toMatchObject({ stopped: true, exits: RESTART_BUDGET + 1, spawns: 0 })
    expect(r.log).toHaveBeenCalledWith('git watch host: start failed (fork failed)')
    fail = false
    r.client.add('/b')
    expect(r.hosts).toHaveLength(0)
  })

  it('a fork that throws something other than an Error is logged as text', () => {
    let fail = true
    const r = rig({ spawnThrows: () => fail })
    const spawn = r.spawn.getMockImplementation()!
    r.spawn.mockImplementation(() => { if (fail) { fail = false; throw 'no fork' } return spawn() })
    r.client.add('/a')
    expect(r.log).toHaveBeenCalledWith('git watch host: start failed (no fork)')
    expect(r.client.stats()).toMatchObject({ exits: 1, spawns: 1, stopped: false })
  })

  it('a quit that lands while the fork is being made is not followed by another fork', () => {
    const log = vi.fn()
    let calls = 0
    const client = createWatchClient({
      spawn: () => { calls++; client.shutdown(); throw new Error('fork failed') },
      onChange: vi.fn(),
      log,
      now: () => 1_000,
    })
    client.add('/a')
    expect(calls).toBe(1)
    expect(client.stats()).toMatchObject({ stopped: true, exits: 1, spawns: 0 })
    client.add('/b')
    expect(calls).toBe(1)
  })

  it('a post that throws is left to the exit that follows it', () => {
    let throwing = false
    const r = rig({ hostOpts: { throwOnPost: () => throwing } })
    r.client.add('/a')
    r.last().ready()
    throwing = true
    expect(() => r.client.add('/b')).not.toThrow()
    expect(() => r.client.setGatesPaused(true)).not.toThrow()
    throwing = false
    r.last().exit(1)
    r.last().ready()
    expect(r.last().sent).toEqual([{ kind: 'gates', paused: true }, { kind: 'add', root: '/a' }, { kind: 'add', root: '/b' }])
  })

  it('a post that throws while flushing at ready is dropped the same way', () => {
    const r = rig({ hostOpts: { throwOnPost: () => true } })
    r.client.add('/a')
    expect(() => r.last().ready()).not.toThrow()
    expect(r.client.stats().up).toBe(true)
  })
})

describe('watchClient: quit', () => {
  it('asks the host to close everything, kills it, never waits, and starts nothing again', () => {
    const r = rig()
    r.client.add('/a')
    const h = r.last()
    h.ready()
    r.client.shutdown()
    expect(h.sent[h.sent.length - 1]).toEqual({ kind: 'closeAll' })
    expect(h.killed).toBe(1)
    expect(r.client.stats()).toMatchObject({ stopped: true, up: false })
    h.exit(0)
    r.client.add('/b')
    expect(r.spawn).toHaveBeenCalledTimes(1)
    expect(r.client.stats().exits).toBe(0)
  })

  it('with no host, does nothing; a host that throws on the way out is ignored', () => {
    const r = rig()
    expect(() => r.client.shutdown()).not.toThrow()
    const q = rig({ hostOpts: { throwOnPost: () => true, throwOnKill: true } })
    q.client.add('/a')
    q.last().ready()
    expect(() => q.client.shutdown()).not.toThrow()
  })

  it('after a restart, shutdown kills the new host and forks nothing more', () => {
    const r = rig()
    r.client.add('/a')
    r.last().ready()
    r.last().exit(1)
    r.client.shutdown()
    expect(r.hosts[1].killed).toBe(1)
    r.hosts[1].exit(0)
    expect(r.spawn).toHaveBeenCalledTimes(2)
  })
})

describe('watchClient: test seams', () => {
  it('probe asks the ready host and resolves with its answer; null with no ready host', async () => {
    const r = rig()
    await expect(r.client.probe()).resolves.toBeNull()
    r.client.add('/a')
    await expect(r.client.probe()).resolves.toBeNull()
    r.last().ready()
    const p = r.client.probe()
    const asked = r.last().sent[r.last().sent.length - 1] as { kind: 'probe'; id: number }
    expect(asked.kind).toBe('probe')
    r.last().reply({ kind: 'probe', id: asked.id + 100, data: 'not mine' })
    r.last().reply({ kind: 'probe', id: asked.id, data: { watchers: [] } })
    await expect(p).resolves.toEqual({ watchers: [] })
  })

  it('a probe in flight resolves null when the host exits or main shuts it down', async () => {
    const r = rig()
    r.client.add('/a')
    r.last().ready()
    const p1 = r.client.probe()
    r.last().exit(1)
    await expect(p1).resolves.toBeNull()
    r.last().ready()
    const p2 = r.client.probe()
    r.client.shutdown()
    await expect(p2).resolves.toBeNull()
  })

  it('a probe whose post throws resolves null', async () => {
    let throwing = false
    const r = rig({ hostOpts: { throwOnPost: () => throwing } })
    r.client.add('/a')
    r.last().ready()
    throwing = true
    await expect(r.client.probe()).resolves.toBeNull()
  })

  it('killForTest kills only its own host, and says whether there was one', () => {
    const r = rig()
    expect(r.client.killForTest()).toBe(false)
    r.client.add('/a')
    expect(r.client.killForTest()).toBe(true)
    expect(r.last().killed).toBe(1)
    const q = rig({ hostOpts: { throwOnKill: true } })
    q.client.add('/a')
    expect(q.client.killForTest()).toBe(false)
  })
})
