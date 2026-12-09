import { describe, it, expect, beforeEach, vi } from 'vitest'
const { setProxySpawner, onProxyResult, onProxyStash, startProxy, isProxyHealthy, getProxyEnv, stopProxy, pickFreePort, setProxyMode, _resetProxyForTest, setProxyEnabled, isProxyEnabled, isProxyStarted, userRoutingVar, setAgentEnvReader, USER_ROUTING_ENV, PROVIDER_SWITCH_ENV, getProxyMode, whenProxyAnswered, abandonProxyStart } =
  await import('../../src/main/headroomProxy/proxySupervisor')
import type { ProxyTransport } from '../../src/main/headroomProxy/proxySupervisor'

interface Fake { transport: unknown; fire: (m: unknown) => void; fireExit: () => void; fireResult: (r: Record<string, unknown>) => void; fireStash: (stashes: Array<{ token: string; original: string }>) => void; killed: boolean; posted: Array<Record<string, unknown>> }
let fakes: Fake[] = []

function fakeSpawner(): ProxyTransport {
  let msgCb: (m: unknown) => void = () => {}
  let exitCb: (c: number) => void = () => {}
  const f: Fake = {
    transport: {
      postMessage: (m: { kind?: string; port?: number; mode?: string }) => { f.posted.push(m as Record<string, unknown>); if (m?.kind === 'init') msgCb({ kind: 'ready', port: m.port }) },
      onMessage: (cb: (m: unknown) => void) => { msgCb = cb },
      onExit: (cb: (c: number) => void) => { exitCb = cb },
      kill: () => { f.killed = true },
      pid: 1,
    },
    fire: (m: unknown) => msgCb(m),
    fireExit: () => exitCb(1),
    fireResult: (r: Record<string, unknown>) => msgCb({ kind: 'result', ...r }),
    fireStash: (stashes: Array<{ token: string; original: string }>) => msgCb({ kind: 'stash', stashes }),
    killed: false,
    posted: [],
  }
  fakes.push(f)
  return f.transport as ProxyTransport
}

beforeEach(() => { _resetProxyForTest(); fakes = []; setProxySpawner(fakeSpawner) })

describe('proxy supervisor', () => {
  it('is unhealthy before start, healthy after ready, and exposes the launch env', () => {
    expect(getProxyEnv()).toBeNull()
    startProxy({ port: 9999 })
    expect(isProxyHealthy()).toBe(true)
    expect(getProxyEnv()).toEqual({
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:9999',
      TERMPOLIS_HEADROOM_PROXY: 'http://127.0.0.1:9999',
      CLAUDE_CODE_ENABLE_FINE_GRAINED_TOOL_STREAMING: '1',
      ENABLE_TOOL_SEARCH: 'true',
    })
  })

  it('forwards result messages to the registered consumer', () => {
    const got: Array<Record<string, unknown>> = []
    onProxyResult((r) => got.push(r as unknown as Record<string, unknown>))
    startProxy({ port: 9999 })
    fakes[0].fireResult({ changed: true, stats: { trBlocks: 2 }, usage: { input_tokens: 5 }, stashes: [] })
    expect(got).toHaveLength(1)
    expect((got[0].stats as { trBlocks: number }).trBlocks).toBe(2)
  })

  it('forwards stash messages to the registered consumer', () => {
    const got: Array<{ token: string; original: string }> = []
    onProxyStash((s) => got.push(...s.stashes))
    startProxy({ port: 9999 })
    fakes[0].fireStash([{ token: 'hr_abc', original: 'the original' }])
    expect(got).toEqual([{ token: 'hr_abc', original: 'the original' }])
  })

  it('drops stash messages once the consumer is cleared, rather than calling a stale one', () => {
    const got: Array<{ token: string; original: string }> = []
    onProxyStash((s) => got.push(...s.stashes))
    _resetProxyForTest() // e.g. the app tore the proxy down and rebuilt it
    setProxySpawner(fakeSpawner)
    startProxy({ port: 9999 })
    expect(() => fakes[0].fireStash([{ token: 'hr_abc', original: 'the original' }])).not.toThrow()
    expect(got).toEqual([])
  })

  it('auto-restarts on child crash and recovers health', () => {
    startProxy({ port: 9999 })
    expect(isProxyHealthy()).toBe(true)
    fakes[0].fireExit()
    expect(fakes).toHaveLength(2) // respawned
    expect(isProxyHealthy()).toBe(true)
  })

  it('gives up after flapping so Claude launches direct (env null)', () => {
    startProxy({ port: 9999 })
    for (let i = 0; i < 6; i++) fakes[fakes.length - 1].fireExit()
    expect(isProxyHealthy()).toBe(false)
    expect(getProxyEnv()).toBeNull()
  })

  it('takes health and port only from the child serving now, never from one it replaced', () => {
    startProxy({ port: 9999 })
    fakes[0].fireExit()
    expect(fakes).toHaveLength(2)
    expect(isProxyHealthy()).toBe(true)
    // The replaced child's late words describe nothing that serves.
    fakes[0].fire({ kind: 'error' })
    expect(isProxyHealthy()).toBe(true)
    fakes[0].fire({ kind: 'ready', port: 1234 })
    expect(getProxyEnv({})?.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:9999')
    fakes[1].fire({ kind: 'error' })
    expect(isProxyHealthy()).toBe(false)
    fakes[0].fire({ kind: 'ready', port: 1234 })
    expect(isProxyHealthy()).toBe(false)
  })

  it('restarts the cooldown when the proxy flaps again while the last one waits', () => {
    vi.useFakeTimers()
    try {
      startProxy({ port: 9999 })
      for (let i = 0; i < 6; i++) fakes[fakes.length - 1].fireExit()
      expect(isProxyHealthy()).toBe(false)
      // 10 s later a Settings flip starts it again, and it flaps again before the first cooldown ran out.
      vi.advanceTimersByTime(10_000)
      startProxy({ port: 9999 })
      for (let i = 0; i < 6; i++) fakes[fakes.length - 1].fireExit()
      const spawned = fakes.length
      // The first burst's cooldown is gone: nothing respawns 30 s after it...
      vi.advanceTimersByTime(20_000)
      expect(fakes.length).toBe(spawned)
      expect(isProxyHealthy()).toBe(false)
      // ...only 30 s after the second.
      vi.advanceTimersByTime(10_000)
      expect(fakes.length).toBe(spawned + 1)
      expect(isProxyHealthy()).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stopProxy kills the child and marks unhealthy', () => {
    startProxy({ port: 9999 })
    stopProxy()
    expect(fakes[0].killed).toBe(true)
    expect(isProxyHealthy()).toBe(false)
    expect(getProxyEnv()).toBeNull()
  })

  it('pickFreePort resolves a usable loopback port', async () => {
    const p = await pickFreePort()
    expect(p).toBeGreaterThan(0)
  })

  it('pickFreePort asks for the preferred port first, and takes another when it is busy (v1.58.0)', async () => {
    const net = await import('net')
    const free = await pickFreePort(0)
    expect(free).toBeGreaterThan(0)
    expect(await pickFreePort(free)).toBe(free)
    const busy = net.createServer()
    await new Promise<void>((r) => busy.listen(free, '127.0.0.1', () => r()))
    try {
      const other = await pickFreePort(free)
      expect(other).toBeGreaterThan(0)
      expect(other).not.toBe(free)
    } finally { busy.close() }
  })

  it('carries the wire mode on the child init — default aggressive', () => {
    startProxy({ port: 5000 })
    expect(fakes[0].posted.find((m) => m.kind === 'init')).toMatchObject({ kind: 'init', mode: 'aggressive' })
  })

  it('setProxyMode before start is carried on the first init', () => {
    setProxyMode('balanced')
    startProxy({ port: 5000 })
    expect(fakes[0].posted.find((m) => m.kind === 'init')).toMatchObject({ mode: 'balanced' })
  })

  it('setProxyMode posts a live config message to the running child', () => {
    startProxy({ port: 5000 })
    setProxyMode('conservative')
    expect(fakes[0].posted.some((m) => m.kind === 'config' && m.mode === 'conservative')).toBe(true)
  })

  it('re-applies the current mode on the init of every respawn', () => {
    startProxy({ port: 5000 })
    setProxyMode('conservative')
    fakes[0].fireExit() // child died → supervisor respawns synchronously
    expect(fakes.length).toBe(2)
    expect(fakes[1].posted.find((m) => m.kind === 'init')).toMatchObject({ mode: 'conservative' })
  })

  it('setProxyMode is a safe no-op before any spawn, then still rides the first init', () => {
    expect(() => setProxyMode('balanced')).not.toThrow() // no transport yet
    startProxy({ port: 5000 })
    expect(fakes[0].posted.find((m) => m.kind === 'init')).toMatchObject({ mode: 'balanced' })
  })
})

describe('proxy supervisor — the user decides where Claude traffic goes', () => {
  it('launches direct while the master switch is off, and resumes the moment it is back on', () => {
    startProxy({ port: 9999 })
    expect(isProxyEnabled()).toBe(true)
    setProxyEnabled(false)
    expect(isProxyEnabled()).toBe(false)
    expect(getProxyEnv({})).toBeNull()
    expect(isProxyHealthy()).toBe(true) // a live session pinned to the port is not cut off
    setProxyEnabled(true)
    expect(getProxyEnv({})?.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:9999')
  })

  it('never replaces a base URL or outbound proxy the user configured', () => {
    startProxy({ port: 9999 })
    for (const k of USER_ROUTING_ENV) {
      expect(getProxyEnv({ [k]: 'http://gateway.corp.example:4000' })).toBeNull()
      expect(userRoutingVar({ [k]: 'http://gateway.corp.example:4000' })).toBe(k)
    }
  })

  it('steps aside for a Bedrock, Vertex or Foundry switch — those never talk to api.anthropic.com', () => {
    startProxy({ port: 9999 })
    for (const k of PROVIDER_SWITCH_ENV) {
      for (const on of ['1', 'true', 'TRUE', ' yes ']) {
        expect(userRoutingVar({ [k]: on })).toBe(k)
        expect(getProxyEnv({ [k]: on })).toBeNull()
      }
      for (const off of ['', '  ', '0', 'false', 'False']) {
        expect(userRoutingVar({ [k]: off })).toBeNull()
        expect(getProxyEnv({ [k]: off })).not.toBeNull()
      }
    }
  })

  it('ignores blank values — an empty variable routes nothing', () => {
    startProxy({ port: 9999 })
    expect(userRoutingVar({ ANTHROPIC_BASE_URL: '   ', HTTPS_PROXY: '' })).toBeNull()
    expect(getProxyEnv({ ANTHROPIC_BASE_URL: '' })).not.toBeNull()
  })

  it('is not fooled by the proxy URL a parent Termpolis handed down', () => {
    startProxy({ port: 9999 })
    const inherited = { ANTHROPIC_BASE_URL: 'http://127.0.0.1:61586', TERMPOLIS_HEADROOM_PROXY: 'http://127.0.0.1:61586' }
    expect(userRoutingVar(inherited)).toBeNull()
    expect(getProxyEnv(inherited)?.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:9999')
    // ...but a user base URL that merely sits next to a stale marker is still the user's.
    expect(userRoutingVar({ ANTHROPIC_BASE_URL: 'http://127.0.0.1:4000', TERMPOLIS_HEADROOM_PROXY: 'http://127.0.0.1:61586' })).toBe('ANTHROPIC_BASE_URL')
  })

  it('reads the real process env by default', () => {
    startProxy({ port: 9999 })
    process.env.HTTPS_PROXY = 'http://egress.corp.example:3128'
    try { expect(getProxyEnv()).toBeNull() } finally { delete process.env.HTTPS_PROXY }
    expect(getProxyEnv()).not.toBeNull()
  })

  it('reports the tier it will run — aggressive until told otherwise', () => {
    expect(getProxyMode()).toBe('aggressive')
    setProxyMode('max')
    expect(getProxyMode()).toBe('max')
  })

  it('tracks whether it has been started, so a Settings flip can start it lazily', () => {
    expect(isProxyStarted()).toBe(false)
    startProxy({ port: 9999 })
    expect(isProxyStarted()).toBe(true)
    stopProxy()
    expect(isProxyStarted()).toBe(false)
  })

  it('starts nothing once the app has quit, whatever asks', () => {
    // stopProxy runs only at quit. A Settings flip, or a boot that was still picking its port, would
    // otherwise fork a proxy nobody stops -- holding the app's output open after it exits.
    startProxy({ port: 9999 })
    stopProxy()
    expect(fakes[0].killed).toBe(true)
    startProxy({ port: 9999 })
    expect(fakes).toHaveLength(1)
    expect(isProxyStarted()).toBe(false)
    fakes[0].fireExit() // the kill's own exit
    expect(fakes).toHaveLength(1)
  })

  it('a replaced child dying late neither hides the current one nor spawns another', () => {
    startProxy({ port: 9999 })
    startProxy({ port: 9999 }) // a second start, while the first child still runs
    expect(fakes).toHaveLength(2)
    fakes[0].fireExit()
    expect(fakes).toHaveLength(2)    // no extra child for an exit that isn't the current one's
    expect(isProxyHealthy()).toBe(true)
    stopProxy()
    expect(fakes[1].killed).toBe(true) // and the current one is still the one stop reaches
  })

  it('steps aside for a route set only in Claude Code settings.json', () => {
    startProxy({ port: 9999 })
    for (const k of USER_ROUTING_ENV) {
      setAgentEnvReader(() => ({ [k]: 'http://corp:8080' }))
      expect(userRoutingVar({})).toBe(k)
      expect(getProxyEnv({})).toBeNull()
    }
    setAgentEnvReader(() => ({ CLAUDE_CODE_USE_BEDROCK: '1' }))
    expect(userRoutingVar({})).toBe('CLAUDE_CODE_USE_BEDROCK')
  })

  it('lets settings.json override the launch env, as Claude Code applies it', () => {
    // The inherited base URL is ours (the marker matches) — but settings.json sets its own.
    const inherited = { ANTHROPIC_BASE_URL: 'http://127.0.0.1:61586', TERMPOLIS_HEADROOM_PROXY: 'http://127.0.0.1:61586' }
    expect(userRoutingVar(inherited)).toBeNull()
    setAgentEnvReader(() => ({ ANTHROPIC_BASE_URL: 'https://gateway.corp.example' }))
    expect(userRoutingVar(inherited)).toBe('ANTHROPIC_BASE_URL')
    // …and a switch turned off there beats one left on in the env.
    setAgentEnvReader(() => ({ CLAUDE_CODE_USE_VERTEX: '0' }))
    expect(userRoutingVar({ CLAUDE_CODE_USE_VERTEX: '1' })).toBeNull()
  })

  it('ignores a settings env block it cannot use', () => {
    startProxy({ port: 9999 })
    const ours = 'http://127.0.0.1:9999'
    for (const read of [
      () => null,
      () => { throw new Error('EACCES') },
      () => 'HTTPS_PROXY=http://corp:8080' as unknown as Record<string, unknown>,
      () => ({ HTTPS_PROXY: 8080, ALL_PROXY: null, HTTP_PROXY: { url: 'x' }, ANTHROPIC_BASE_URL: '  ' }),
    ]) {
      setAgentEnvReader(read)
      expect(userRoutingVar({})).toBeNull()
      expect(getProxyEnv({})?.ANTHROPIC_BASE_URL).toBe(ours)
    }
    setAgentEnvReader(null)
    expect(getProxyEnv({})?.ANTHROPIC_BASE_URL).toBe(ours)
  })

  it('judges a launch on an account by its own profile settings.json env, not the default one', () => {
    startProxy({ port: 9999 })
    const ours = getProxyEnv({})?.ANTHROPIC_BASE_URL
    expect(ours).toBeTruthy()
    // The default profile routes elsewhere; the account's profile doesn't, and the reverse.
    setAgentEnvReader(() => ({ ANTHROPIC_BASE_URL: 'http://gateway.corp.example:4000' }))
    expect(userRoutingVar({})).toBe('ANTHROPIC_BASE_URL')
    expect(userRoutingVar({}, { model: 'opus' })).toBeNull()
    expect(userRoutingVar({}, null)).toBeNull()
    expect(getProxyEnv({}, {})?.ANTHROPIC_BASE_URL).toBe(ours)
    setAgentEnvReader(null)
    expect(userRoutingVar({}, { HTTPS_PROXY: 'http://p:8080', N: 5 })).toBe('HTTPS_PROXY')
    expect(userRoutingVar({}, { CLAUDE_CODE_USE_BEDROCK: '1' })).toBe('CLAUDE_CODE_USE_BEDROCK')
    expect(getProxyEnv({}, { ANTHROPIC_BASE_URL: 'http://elsewhere' })).toBeNull()
    // The account's block still wins over the launch env, as Claude Code applies it.
    expect(userRoutingVar({ CLAUDE_CODE_USE_VERTEX: '1' }, { CLAUDE_CODE_USE_VERTEX: '0' })).toBeNull()
    expect(userRoutingVar({}, [] as unknown as Record<string, unknown>)).toBeNull()
    stopProxy()
  })
})

// 1.65.0: the proxy starts after the window, so a Claude launch can come before its first child answers. It waits for
// that answer, bounded, and nothing waits once the first answer (of any kind) is in.
describe('proxy supervisor: the first answer a launch waits for', () => {
  const state = (p: Promise<void>): { done: boolean } => { const s = { done: false }; void p.then(() => { s.done = true }); return s }
  const tick = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve() }

  it('a wait made before the start ends when the first child is ready', async () => {
    let ready: (() => void) | null = null
    setProxySpawner(() => {
      let msgCb: (m: unknown) => void = () => {}
      ready = () => msgCb({ kind: 'ready', port: 4242 })
      return { postMessage: () => {}, onMessage: (cb: (m: unknown) => void) => { msgCb = cb }, onExit: () => {}, kill: () => {}, pid: 1 } as unknown as ProxyTransport
    })
    const w = state(whenProxyAnswered(60_000))
    startProxy({ port: 4242 })
    await tick()
    expect(w.done).toBe(false)
    ready!()
    await tick()
    expect(w.done).toBe(true)
    expect(isProxyHealthy()).toBe(true)
    // Answered once: later waits (a later restart included) hold nothing.
    expect(state(whenProxyAnswered(60_000))).toBeDefined()
    const later = state(whenProxyAnswered(60_000)); await tick(); expect(later.done).toBe(true)
  })

  it('an error, an exit, a failed spawn, an abandoned start or the quit each end the wait', async () => {
    const cases: Array<() => void> = [
      () => { startProxy({ port: 1 }); (fakes.at(-1) as Fake).fire({ kind: 'error' }) },
      () => { setProxySpawner(() => { let e: (c: number) => void = () => {}; queueMicrotask(() => e(1)); return { postMessage: () => {}, onMessage: () => {}, onExit: (cb: (c: number) => void) => { e = cb }, kill: () => {}, pid: 1 } as unknown as ProxyTransport }); startProxy({ port: 1 }) },
      () => { setProxySpawner(() => { throw new Error('no fork') }); startProxy({ port: 1 }) },
      () => { setProxySpawner(null); startProxy({ port: 1 }) },
      () => { setProxySpawner(() => ({ postMessage: () => { throw new Error('closed') }, onMessage: () => {}, onExit: () => {}, kill: () => {}, pid: 1 }) as unknown as ProxyTransport); startProxy({ port: 1 }) },
      () => abandonProxyStart(),
      () => stopProxy(),
    ]
    for (const [i, act] of cases.entries()) {
      _resetProxyForTest(); fakes = []
      setProxySpawner(() => { let msgCb: (m: unknown) => void = () => {}; const t = { postMessage: () => {}, onMessage: (cb: (m: unknown) => void) => { msgCb = cb }, onExit: () => {}, kill: () => {}, pid: 1 }; fakes.push({ transport: t, fire: (m: unknown) => msgCb(m), fireExit: () => {}, fireResult: () => {}, fireStash: () => {}, killed: false, posted: [] }); return t as unknown as ProxyTransport })
      const w = state(whenProxyAnswered(60_000))
      act()
      await tick()
      expect({ i, done: w.done }).toEqual({ i, done: true })
    }
  })

  it('a child that never answers is waited for at most the cap', async () => {
    vi.useFakeTimers()
    try {
      setProxySpawner(() => ({ postMessage: () => {}, onMessage: () => {}, onExit: () => {}, kill: () => {}, pid: 1 }) as unknown as ProxyTransport)
      startProxy({ port: 1 })
      const w = state(whenProxyAnswered(15_000))
      await vi.advanceTimersByTimeAsync(14_999)
      expect(w.done).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(w.done).toBe(true)
    } finally { vi.useRealTimers() }
  })

  it('an answer from a replaced child does not count, and the test reset starts the wait over', async () => {
    abandonProxyStart()
    expect(state(whenProxyAnswered(60_000))).toBeDefined()
    _resetProxyForTest()
    const w = state(whenProxyAnswered(60_000))
    await tick()
    expect(w.done).toBe(false)
    abandonProxyStart()
    await tick()
    expect(w.done).toBe(true)
  })
})
