import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createNaturalVoice, naturalVoice, FIRST_AUDIO_TIMEOUT_MS, type AudioContextLike, type NaturalVoiceApi } from '../../src/renderer/src/lib/voice/naturalVoice'
import { IDLE, type VoiceEvent, type VoiceState } from '../../src/shared/voice/protocol'

class FakeSource {
  buffer: unknown = null
  onended: (() => void) | null = null
  started: number | null = null
  stopped = 0
  disconnected = 0
  throwOnStop = false
  throwOnDisconnect = false
  connect(): void {}
  disconnect(): void { this.disconnected++; if (this.throwOnDisconnect) throw new Error('x') }
  start(when: number): void { this.started = when }
  stop(): void { this.stopped++; if (this.throwOnStop) throw new Error('x') }
}

class FakeContext implements AudioContextLike {
  currentTime = 1
  state = 'running'
  destination = {}
  sources: FakeSource[] = []
  resumed = 0
  rejectResume = false
  async resume(): Promise<void> { this.resumed++; if (this.rejectResume) throw new Error('no') }
  createBuffer(_c: number, length: number, rate: number) {
    const data = new Float32Array(length)
    return { duration: length / rate, getChannelData: () => data }
  }
  createBufferSource() { const s = new FakeSource(); this.sources.push(s); return s }
}

function rig(over: { ready?: VoiceState; speak?: () => Promise<{ success: boolean; data?: boolean }>; noContext?: boolean; noApi?: boolean; timeout?: number } = {}) {
  const ctx = new FakeContext()
  let handler: (e: VoiceEvent) => void = () => {}
  const stops: Array<number | undefined> = []
  const api: NaturalVoiceApi = {
    voiceStatus: async () => ({ success: true, data: { state: 'off' } }),
    voiceWarm: vi.fn(async () => ({ success: true, data: { state: over.ready ?? 'ready' } })),
    voiceSpeak: vi.fn(over.speak ?? (async () => ({ success: true, data: true }))),
    voiceStop: vi.fn(async (id?: number) => { stops.push(id) }),
    voiceRelease: vi.fn(async () => undefined),
    onVoiceEvent: vi.fn((cb) => { handler = cb; return () => {} }),
  }
  const voice = createNaturalVoice({
    api: () => (over.noApi ? undefined : api),
    context: () => (over.noContext ? null : ctx),
    firstAudioTimeoutMs: over.timeout,
  })
  const emit = (e: VoiceEvent): void => handler(e)
  const audio = (id: number, seq = 0, samples = 2205): VoiceEvent => ({ type: 'audio', id, seq, pcm: new Int16Array(samples).fill(16384), sampleRate: 22050 })
  return { voice, api, ctx, emit, audio, stops }
}

const flush = async (): Promise<void> => { for (let i = 0; i < 8; i++) await Promise.resolve() }

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('natural voice', () => {
  it('is not ready until prepared, and prepare reports readiness', async () => {
    const r = rig()
    expect(r.voice.isNaturalVoiceReady()).toBe(false)
    expect(await r.voice.prepare()).toBe(true)
    expect(r.voice.isNaturalVoiceReady()).toBe(true)
  })
  it('prepare is false without the API, and when the voice cannot start or the call fails', async () => {
    expect(await rig({ noApi: true }).voice.prepare()).toBe(false)
    expect(await rig({ ready: 'unavailable' }).voice.prepare()).toBe(false)
    const r = rig()
    ;(r.api.voiceWarm as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('x'))
    expect(await r.voice.prepare()).toBe(false)
    const bad = rig()
    ;(bad.api.voiceWarm as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ success: false })
    expect(await bad.voice.prepare()).toBe(false)
  })
  it('state events from main update readiness', async () => {
    const r = rig()
    await r.voice.prepare()
    r.emit({ type: 'state', state: 'off' })
    expect(r.voice.isNaturalVoiceReady()).toBe(false)
  })
  it('a voice put away because nobody used it still counts as ready: speak starts it again and waits', async () => {
    const r = rig()
    await r.voice.prepare()
    r.emit({ type: 'state', state: 'off', reason: IDLE })
    expect(r.voice.isNaturalVoiceReady()).toBe(true)
    r.emit({ type: 'state', state: 'starting' })
    expect(r.voice.isNaturalVoiceReady()).toBe(true)
    const p = r.voice.speak('Hello')
    await flush()
    expect(r.api.voiceWarm).toHaveBeenCalledTimes(2)
    const id = (r.api.voiceSpeak as ReturnType<typeof vi.fn>).mock.calls[0][0] as number
    r.emit(r.audio(id))
    expect(await p).toBe(true)
  })
  it('one that does not come back in time, or at all, leaves the answer to the system voice', async () => {
    const r = rig({ timeout: 500 })
    await r.voice.prepare()
    r.emit({ type: 'state', state: 'off', reason: IDLE })
    ;(r.api.voiceWarm as ReturnType<typeof vi.fn>).mockReturnValueOnce(new Promise(() => undefined))
    const p = r.voice.speak('Hello')
    await vi.advanceTimersByTimeAsync(500)
    expect(await p).toBe(false)
    ;(r.api.voiceWarm as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ success: true, data: { state: 'unavailable' } })
    expect(await r.voice.speak('Hello')).toBe(false)
    expect(r.voice.isNaturalVoiceReady()).toBe(false)
    expect(r.api.voiceSpeak).not.toHaveBeenCalled()
  })
  it('a stop, or a release, while it starts again says nothing', async () => {
    const r = rig()
    await r.voice.prepare()
    r.emit({ type: 'state', state: 'off', reason: IDLE })
    const p = r.voice.speak('Hello')
    r.voice.stop()
    expect(await p).toBe(false)
    r.emit({ type: 'state', state: 'off', reason: IDLE })
    const q = r.voice.speak('Hello')
    r.voice.release()
    expect(await q).toBe(false)
    expect(r.voice.isNaturalVoiceReady()).toBe(false)
    expect(r.api.voiceSpeak).not.toHaveBeenCalled()
  })
  it('speak is false when the voice is not ready, there is no audio, or there is no API', async () => {
    const a = rig()
    expect(await a.voice.speak('Hello')).toBe(false)
    const b = rig({ noContext: true })
    await b.voice.prepare()
    expect(await b.voice.speak('Hello')).toBe(false)
    const c = rig({ noApi: true })
    expect(await c.voice.speak('Hello')).toBe(false)
  })
  it('plays pieces back to back with no gap, reports speaking, and calls onEnd after the last sound', async () => {
    const r = rig()
    await r.voice.prepare()
    const changes: boolean[] = []
    r.voice.onSpeakingChange((s) => changes.push(s))
    const onEnd = vi.fn()
    const p = r.voice.speak('Hello there.', { onEnd, voice: 'male' })
    await flush()
    expect(r.voice.isSpeaking()).toBe(true)
    expect(r.api.voiceSpeak).toHaveBeenCalledWith(1, 'Hello there.', 'male')
    r.emit(r.audio(1, 0))
    expect(await p).toBe(true)
    r.emit(r.audio(1, 1))
    const [a, b] = r.ctx.sources
    expect(a.started).toBeCloseTo(1.03)
    expect(b.started).toBeCloseTo(1.03 + 2205 / 22050)
    r.emit({ type: 'done', id: 1 })
    expect(r.voice.isSpeaking()).toBe(true)
    a.onended!()
    expect(onEnd).not.toHaveBeenCalled()
    b.onended!()
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(r.voice.isSpeaking()).toBe(false)
    expect(changes).toEqual([true, false])
  })
  it('a piece that arrives late is scheduled from now, not in the past', async () => {
    const r = rig()
    await r.voice.prepare()
    const p = r.voice.speak('Hi')
    await flush()
    r.emit(r.audio(1, 0, 100))
    await p
    r.ctx.currentTime = 50
    r.emit(r.audio(1, 1, 100))
    expect(r.ctx.sources[1].started).toBeCloseTo(50.03)
  })
  it('resumes a suspended audio context', async () => {
    const r = rig()
    await r.voice.prepare()
    r.ctx.state = 'suspended'
    r.ctx.rejectResume = true
    const p = r.voice.speak('Hi')
    await flush()
    r.emit(r.audio(1))
    expect(await p).toBe(true)
    expect(r.ctx.resumed).toBe(1)
  })
  it('stop silences at once, tells main, and does not call onEnd for words that never began', async () => {
    const r = rig()
    await r.voice.prepare()
    const onEnd = vi.fn()
    const p = r.voice.speak('Hello', { onEnd })
    await flush()
    r.emit(r.audio(1))
    await p
    r.ctx.sources[0].throwOnStop = true
    r.ctx.sources[0].throwOnDisconnect = true
    r.voice.stop()
    expect(r.ctx.sources[0].stopped).toBe(1)
    expect(r.voice.isSpeaking()).toBe(false)
    expect(onEnd).toHaveBeenCalledTimes(1)
    await flush()
    expect(r.stops).toEqual([1])
    r.voice.stop()
    await flush()
    expect(r.stops).toEqual([1])
    r.emit(r.audio(1, 5))
    expect(r.ctx.sources).toHaveLength(1)
  })
  it('stop before the first words resolves speak with false and no onEnd', async () => {
    const r = rig()
    await r.voice.prepare()
    const onEnd = vi.fn()
    const p = r.voice.speak('Hello', { onEnd })
    await flush()
    r.voice.stop()
    expect(await p).toBe(false)
    expect(onEnd).not.toHaveBeenCalled()
  })
  it('a new speak replaces the one playing (barge-in)', async () => {
    const r = rig()
    await r.voice.prepare()
    const p1 = r.voice.speak('One')
    await flush()
    r.emit(r.audio(1))
    await p1
    const p2 = r.voice.speak('Two')
    await flush()
    expect(r.ctx.sources[0].stopped).toBe(1)
    r.emit(r.audio(1, 3))
    r.emit(r.audio(2))
    expect(await p2).toBe(true)
    expect(r.ctx.sources).toHaveLength(2)
  })
  it('a speak replaced while main is still answering returns false', async () => {
    let release: (v: { success: boolean; data: boolean }) => void = () => {}
    const r = rig({ speak: () => new Promise((res) => { release = res }) })
    await r.voice.prepare()
    const p = r.voice.speak('One')
    await flush()
    r.voice.stop()
    release({ success: true, data: true })
    expect(await p).toBe(false)
  })
  it('is false, and asks to be prepared again, when main says the voice is not ready', async () => {
    const r = rig({ speak: async () => ({ success: true, data: false }) })
    await r.voice.prepare()
    expect(await r.voice.speak('Hi')).toBe(false)
    expect(r.voice.isNaturalVoiceReady()).toBe(false)
    expect(r.voice.isSpeaking()).toBe(false)
  })
  it('is false, and stays ready, when main refuses the request or the call throws', async () => {
    const a = rig({ speak: async () => ({ success: false }) })
    await a.voice.prepare()
    expect(await a.voice.speak('Hi')).toBe(false)
    expect(a.voice.isNaturalVoiceReady()).toBe(true)
    const b = rig({ speak: () => Promise.reject(new Error('x')) })
    await b.voice.prepare()
    expect(await b.voice.speak('Hi')).toBe(false)
    expect(b.voice.isSpeaking()).toBe(false)
  })
  it('gives up when no audio comes in time', async () => {
    const r = rig({ timeout: 500 })
    await r.voice.prepare()
    const onEnd = vi.fn()
    const p = r.voice.speak('Hi', { onEnd })
    await flush()
    await vi.advanceTimersByTimeAsync(501)
    expect(await p).toBe(false)
    expect(r.voice.isSpeaking()).toBe(false)
    expect(onEnd).not.toHaveBeenCalled()
    await flush()
    expect(r.stops).toEqual([1])
  })
  it('the default timeout is the exported one', () => {
    expect(FIRST_AUDIO_TIMEOUT_MS).toBeGreaterThan(1000)
  })
  it('an error before any words gives the answer to the caller; one after ends the speech', async () => {
    const a = rig()
    await a.voice.prepare()
    const pa = a.voice.speak('Hi')
    await flush()
    a.emit({ type: 'error', id: 1, message: 'bad' })
    expect(await pa).toBe(false)
    expect(a.voice.isSpeaking()).toBe(false)

    const b = rig()
    await b.voice.prepare()
    const onEnd = vi.fn()
    const pb = b.voice.speak('Hi', { onEnd })
    await flush()
    b.emit(b.audio(1))
    await pb
    b.emit({ type: 'error', id: 1, message: 'bad' })
    expect(onEnd).not.toHaveBeenCalled()
    b.ctx.sources[0].onended!()
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(b.voice.isSpeaking()).toBe(false)
  })
  it('ignores events for another request and audio when there is no audio context any more', async () => {
    const r = rig()
    await r.voice.prepare()
    const p = r.voice.speak('Hi')
    await flush()
    r.emit({ type: 'done', id: 99 })
    r.emit({ type: 'error', id: 99, message: 'x' })
    expect(r.voice.isSpeaking()).toBe(true)
    r.emit(r.audio(1))
    await p
  })
  it('does nothing with audio when the context is gone', async () => {
    let have = true
    const ctx = new FakeContext()
    let handler: (e: VoiceEvent) => void = () => {}
    const api: NaturalVoiceApi = {
      voiceStatus: async () => ({ success: true }),
      voiceWarm: async () => ({ success: true, data: { state: 'ready' } }),
      voiceSpeak: async () => ({ success: true, data: true }),
      voiceStop: async () => undefined,
      voiceRelease: async () => undefined,
      onVoiceEvent: (cb) => { handler = cb; return () => {} },
    }
    const v = createNaturalVoice({ api: () => api, context: () => (have ? ctx : null), firstAudioTimeoutMs: 100 })
    await v.prepare()
    const p = v.speak('Hi')
    await flush()
    have = false
    handler({ type: 'audio', id: 1, seq: 0, pcm: new Int16Array(4), sampleRate: 22050 })
    await vi.advanceTimersByTimeAsync(101)
    expect(await p).toBe(false)
    expect(ctx.sources).toHaveLength(0)
  })
  it('a listener may remove itself, and stop removes the listener subscription effect', async () => {
    const r = rig()
    await r.voice.prepare()
    const seen: boolean[] = []
    const off = r.voice.onSpeakingChange((s) => seen.push(s))
    off()
    const p = r.voice.speak('Hi')
    await flush()
    r.emit(r.audio(1))
    await p
    expect(seen).toEqual([])
  })
  it('release stops the speech, ends the voice process, and is quiet when never prepared', async () => {
    const r = rig()
    r.voice.release()
    expect(r.api.voiceRelease).not.toHaveBeenCalled()
    await r.voice.prepare()
    r.voice.release()
    expect(r.api.voiceRelease).toHaveBeenCalledTimes(1)
    expect(r.voice.isNaturalVoiceReady()).toBe(false)
    r.voice.release()
    expect(r.api.voiceRelease).toHaveBeenCalledTimes(1)
  })
  it('stop and release tolerate a missing API', async () => {
    const r = rig({ noApi: true })
    expect(() => { r.voice.stop(); r.voice.release() }).not.toThrow()
  })
})

describe('naturalVoice() (the window singleton)', () => {
  const w = window as unknown as Record<string, unknown>
  afterEach(() => { delete w.termpolis; delete w.AudioContext })

  it('has no natural voice in a window without the voice API, and is one object', async () => {
    const v = naturalVoice()
    expect(v).toBe(naturalVoice())
    delete w.termpolis
    expect(await v.prepare()).toBe(false)
    expect(await v.speak('Hi')).toBe(false)
    w.termpolis = { voiceSpeak: 1 }
    expect(await v.prepare()).toBe(false)
  })
  it('uses the preload API and a Web Audio context made on first use', async () => {
    const made: unknown[] = []
    class Ctx extends FakeContext { constructor(o?: unknown) { super(); made.push(o) } }
    w.AudioContext = Ctx
    let handler: (e: VoiceEvent) => void = () => {}
    w.termpolis = {
      voiceWarm: async () => ({ success: true, data: { state: 'ready' } }),
      voiceSpeak: async () => ({ success: true, data: true }),
      voiceStop: async () => undefined,
      voiceRelease: async () => undefined,
      onVoiceEvent: (cb: (e: VoiceEvent) => void) => { handler = cb; return () => {} },
    }
    const v = naturalVoice()
    v.release()
    expect(await v.prepare()).toBe(true)
    const p = v.speak('Hi')
    await flush()
    handler({ type: 'audio', id: 1, seq: 0, pcm: new Int16Array(10), sampleRate: 22050 })
    expect(await p).toBe(true)
    expect(made).toEqual([{ latencyHint: 'interactive' }])
    v.release()
  })
  it('a window whose audio cannot be made has no natural voice', async () => {
    vi.resetModules()
    const fresh = (await import('../../src/renderer/src/lib/voice/naturalVoice')).naturalVoice
    w.AudioContext = class { constructor() { throw new Error('no audio') } }
    w.termpolis = {
      voiceWarm: async () => ({ success: true, data: { state: 'ready' } }),
      voiceSpeak: async () => ({ success: true, data: true }),
      voiceStop: async () => undefined,
      voiceRelease: async () => undefined,
      onVoiceEvent: () => () => {},
    }
    const v = fresh()
    await v.prepare()
    expect(await v.speak('Hi')).toBe(false)
  })
})
