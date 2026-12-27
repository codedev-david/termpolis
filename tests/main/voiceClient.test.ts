import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createVoiceClient, MAX_FAILURES, NOT_INSTALLED, START_FAILED, type VoiceTransport } from '../../src/main/voice/voiceClient'
import { IDLE, type VoiceEvent, type VoiceHostIn, type VoiceHostOut } from '../../src/shared/voice/protocol'

class Fake implements VoiceTransport {
  sent: VoiceHostIn[] = []
  killed = 0
  msg: ((m: VoiceHostOut) => void) | null = null
  exit: ((c: number) => void) | null = null
  throwOnKill = false
  postMessage(m: VoiceHostIn): void { this.sent.push(m) }
  onMessage(cb: (m: VoiceHostOut) => void): void { this.msg = cb }
  onExit(cb: (c: number) => void): void { this.exit = cb }
  kill(): void { this.killed++; if (this.throwOnKill) throw new Error('gone') }
}

const FILES = { modelPath: 'm', configPath: 'c', dictPath: 'd' }

function setup(over: { files?: () => Promise<typeof FILES | null>; spawn?: () => VoiceTransport } = {}) {
  const hosts: Fake[] = []
  const events: VoiceEvent[] = []
  const client = createVoiceClient({
    spawn: over.spawn ?? (() => { const h = new Fake(); hosts.push(h); return h }),
    files: over.files ?? (async () => FILES),
    emit: (e) => events.push(e),
    threads: () => 6,
    startTimeoutMs: 1000,
    idleMs: 5000,
  })
  return { client, hosts, events }
}
const tick = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve() }

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

async function ready(s: ReturnType<typeof setup>): Promise<Fake> {
  const p = s.client.warm()
  await tick()
  const h = s.hosts[s.hosts.length - 1]
  h.msg!({ type: 'ready', sampleRate: 22050 })
  await p
  return h
}

describe('voice client', () => {
  it('starts off', () => {
    expect(setup().client.status()).toEqual({ state: 'off' })
  })
  it('warms: starts the host, sends init, becomes ready; a second warm returns at once', async () => {
    const s = setup()
    const p = s.client.warm()
    expect(s.client.status().state).toBe('starting')
    expect(s.client.warm()).toBe(p)
    await tick()
    expect(s.hosts[0].sent[0]).toEqual({ type: 'init', modelPath: 'm', configPath: 'c', dictPath: 'd', threads: 6 })
    s.hosts[0].msg!({ type: 'ready', sampleRate: 22050 })
    expect(await p).toEqual({ state: 'ready' })
    expect(await s.client.warm()).toEqual({ state: 'ready' })
    expect(s.events.map((e) => (e as { state?: string }).state)).toEqual(['starting', 'ready'])
    expect(s.hosts).toHaveLength(1)
  })
  it('is unavailable, and stays so, when the files are not there', async () => {
    const s = setup({ files: async () => null })
    expect(await s.client.warm()).toEqual({ state: 'unavailable', reason: NOT_INSTALLED })
    expect(await s.client.warm()).toEqual({ state: 'unavailable', reason: NOT_INSTALLED })
    expect(s.hosts).toHaveLength(0)
  })
  it('is unavailable when the file check or the spawn throws', async () => {
    const a = setup({ files: () => Promise.reject(new Error('x')) })
    expect((await a.client.warm()).reason).toBe(START_FAILED)
    const b = setup({ spawn: () => { throw new Error('x') } })
    expect((await b.client.warm()).reason).toBe(START_FAILED)
  })
  it('gives up when the host says it failed to load, and kills it', async () => {
    const s = setup()
    const p = s.client.warm()
    await tick()
    s.hosts[0].msg!({ type: 'error', message: 'no model' })
    expect(await p).toEqual({ state: 'unavailable', reason: 'no model' })
    expect(s.hosts[0].killed).toBe(1)
  })
  it('gives up after the start timeout', async () => {
    const s = setup()
    const p = s.client.warm()
    await tick()
    await vi.advanceTimersByTimeAsync(1001)
    expect(await p).toEqual({ state: 'unavailable', reason: START_FAILED })
  })
  it('a host that exits while starting fails the start', async () => {
    const s = setup()
    const p = s.client.warm()
    await tick()
    s.hosts[0].exit!(1)
    expect((await p).state).toBe('unavailable')
  })
  it('retries a failed start, and stops trying after MAX_FAILURES', async () => {
    const s = setup()
    for (let i = 0; i < MAX_FAILURES; i++) {
      const p = s.client.warm()
      await tick()
      s.hosts[i].exit!(1)
      await p
    }
    expect(s.hosts).toHaveLength(MAX_FAILURES)
    expect((await s.client.warm()).state).toBe('unavailable')
    expect(s.hosts).toHaveLength(MAX_FAILURES)
  })
  it('refuses to speak when not ready', () => {
    expect(setup().client.speak(1, 'hi', 'female')).toBe(false)
  })
  it('passes audio, done and errors for the active request, drops stale ones', async () => {
    const s = setup()
    const h = await ready(s)
    s.events.length = 0
    expect(s.client.speak(3, 'hello', 'male')).toBe(true)
    expect(h.sent[h.sent.length - 1]).toEqual({ type: 'speak', id: 3, text: 'hello', voice: 'male' })
    const pcm = new Int16Array([1, 2])
    h.msg!({ type: 'audio', id: 9, seq: 0, pcm, sampleRate: 22050 })
    h.msg!({ type: 'audio', id: 3, seq: 0, pcm, sampleRate: 22050 })
    h.msg!({ type: 'done', id: 9 })
    h.msg!({ type: 'done', id: 3 })
    h.msg!({ type: 'done', id: 3 })
    expect(s.events).toEqual([{ type: 'audio', id: 3, seq: 0, pcm, sampleRate: 22050 }, { type: 'done', id: 3 }])
    s.client.speak(4, 'x', 'female')
    s.events.length = 0
    h.msg!({ type: 'error', id: 8, message: 'old' })
    h.msg!({ type: 'error', id: 4, message: 'bad' })
    h.msg!({ type: 'error', message: 'general while ready' })
    h.msg!(null as never)
    expect(s.events).toEqual([{ type: 'error', id: 4, message: 'bad' }])
  })
  it('stop: ignores another id, tells the host otherwise, and silences the request', async () => {
    const s = setup()
    const h = await ready(s)
    s.client.speak(5, 'hello', 'female')
    s.client.stop(6)
    expect(h.sent.filter((m) => m.type === 'stop')).toHaveLength(0)
    s.client.stop(5)
    s.client.stop()
    expect(h.sent.filter((m) => m.type === 'stop')).toEqual([{ type: 'stop', id: 5 }, { type: 'stop' }])
    s.events.length = 0
    h.msg!({ type: 'audio', id: 5, seq: 0, pcm: new Int16Array(1), sampleRate: 1 })
    expect(s.events).toEqual([])
  })
  it('stop does not message a host that is not ready', () => {
    const s = setup()
    expect(() => s.client.stop()).not.toThrow()
  })
  it('a host that dies while speaking reports it, and the voice goes off', async () => {
    const s = setup()
    const h = await ready(s)
    s.client.speak(1, 'hello', 'female')
    s.events.length = 0
    h.exit!(1)
    expect(s.events).toContainEqual({ type: 'error', id: 1, message: 'The voice stopped.' })
    expect(s.client.status().state).toBe('off')
  })
  it('ignores messages and exits from a host that was already dropped', async () => {
    const s = setup()
    const h = await ready(s)
    s.client.release()
    s.events.length = 0
    h.msg!({ type: 'done', id: 1 })
    h.exit!(0)
    expect(s.events).toEqual([])
  })
  it('release ends the host, tolerates a host that will not die, and warm starts again', async () => {
    const s = setup()
    const h = await ready(s)
    h.throwOnKill = true
    s.client.release()
    expect(h.killed).toBe(1)
    expect(s.client.status().state).toBe('off')
    await ready(s)
    expect(s.hosts).toHaveLength(2)
  })
  it('release while loading cancels the start without counting a failure', async () => {
    const s = setup()
    const p = s.client.warm()
    await tick()
    s.client.release()
    expect(await p).toEqual({ state: 'off' })
    expect(s.hosts[0].killed).toBe(1)
    s.hosts[0].msg!({ type: 'ready', sampleRate: 1 })
    expect(s.client.status().state).toBe('off')
    await ready(s)
    expect(s.client.status().state).toBe('ready')
  })
  it('release before the files answer cancels the start', async () => {
    let answer: (f: typeof FILES) => void = () => {}
    const s = setup({ files: () => new Promise((r) => { answer = r }) })
    const p = s.client.warm()
    s.client.release()
    expect((await p).state).toBe('off')
    answer(FILES)
    await tick()
    expect(s.hosts).toHaveLength(0)
  })
  it('ends a host nobody has used for the idle time, says so, and a warm brings it back', async () => {
    const s = setup()
    const h = await ready(s)
    vi.advanceTimersByTime(4999)
    expect(h.killed).toBe(0)
    vi.advanceTimersByTime(1)
    expect(h.killed).toBe(1)
    expect(s.events.at(-1)).toEqual({ type: 'state', state: 'off', reason: IDLE })
    await ready(s)
    expect(s.hosts).toHaveLength(2)
    expect(s.client.status()).toEqual({ state: 'ready' })
  })
  it('a warm, an answer read out and a stop each start the idle time again; it never runs out while speaking', async () => {
    const s = setup()
    const h = await ready(s)
    vi.advanceTimersByTime(4000)
    await s.client.warm()
    vi.advanceTimersByTime(4000)
    s.client.speak(1, 'Hello', 'male')
    vi.advanceTimersByTime(20_000)
    await s.client.warm()
    vi.advanceTimersByTime(20_000)
    expect(h.killed).toBe(0)
    h.msg!({ type: 'done', id: 1 })
    vi.advanceTimersByTime(4999)
    s.client.speak(2, 'Hello', 'male')
    vi.advanceTimersByTime(20_000)
    h.msg!({ type: 'error', id: 2, message: 'x' })
    vi.advanceTimersByTime(4999)
    s.client.speak(3, 'Hello', 'male')
    s.client.stop(3)
    vi.advanceTimersByTime(4999)
    expect(h.killed).toBe(0)
    vi.advanceTimersByTime(1)
    expect(h.killed).toBe(1)
  })
  it('a release, or a host that died, leaves no idle time running for the next host', async () => {
    const s = setup()
    await ready(s)
    vi.advanceTimersByTime(4000)
    s.client.release()
    await ready(s)
    vi.advanceTimersByTime(4000)
    expect(s.hosts[1].killed).toBe(0)
    s.hosts[1].exit!(1)
    await ready(s)
    vi.advanceTimersByTime(4000)
    expect(s.hosts[2].killed).toBe(0)
  })
  it('release when nothing runs does nothing', () => {
    const s = setup()
    s.client.release()
    expect(s.client.status()).toEqual({ state: 'off' })
    expect(s.events).toEqual([])
  })
})
