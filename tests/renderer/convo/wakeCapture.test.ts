import { describe, it, expect, vi } from 'vitest'
import { createFrameCutter, createWakeCapture } from '../../../src/renderer/src/lib/convo/wakeCapture'
import { WAKE_FRAME } from '../../../src/renderer/src/lib/convo/wakeFrames'
import { WAKE_FRAME_SAMPLES } from '../../../src/main/wakePipeline'
import { fakeStream, fakeContext } from './mediaFakes'

describe('frame cutter', () => {
  it('the frame size is the pipeline\'s', () => { expect(WAKE_FRAME).toBe(WAKE_FRAME_SAMPLES) })
  it('cuts 16 kHz blocks of any size into 1280-sample frames', () => {
    const frames: Int16Array[] = []
    const cut = createFrameCutter(16000, (f) => frames.push(f))
    cut(new Float32Array(1000).fill(0.5))
    expect(frames).toHaveLength(0)
    cut(new Float32Array(2000).fill(0.5))
    expect(frames).toHaveLength(2)
    expect(frames[0]).toHaveLength(1280)
    expect(frames[0][0]).toBe(16384)
  })
  it('resamples 48 kHz down to 16 kHz: 3 in, 1 out', () => {
    const frames: Int16Array[] = []
    const cut = createFrameCutter(48000, (f) => frames.push(f))
    const ramp = new Float32Array(48000 * 0.08 + 6)
    for (let i = 0; i < ramp.length; i++) ramp[i] = i / ramp.length
    cut(ramp)
    expect(frames).toHaveLength(1)
    expect(frames[0][1]).toBeGreaterThan(frames[0][0])
  })
  it('clips to the 16-bit range', () => {
    const frames: Int16Array[] = []
    const cut = createFrameCutter(16000, (f) => frames.push(f))
    const b = new Float32Array(1280); b.fill(3); b[1] = -3
    cut(b)
    expect(frames[0][0]).toBe(32767)
    expect(frames[0][1]).toBe(-32768)
  })
  it('keeps the position across blocks so no sample is dropped or doubled', () => {
    const a: number[] = []
    const cut = createFrameCutter(16000, (f) => a.push(...f))
    const all = new Float32Array(2560).map((_, i) => (i % 100) / 200)
    cut(all.subarray(0, 700)); cut(all.subarray(700, 2000)); cut(all.subarray(2000))
    expect(a).toHaveLength(2560)
    expect(a[1500]).toBe(Math.round(all[1500] * 32767))
  })
})

describe('wake capture', () => {
  const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve() }
  function setup(gum?: () => Promise<MediaStream>, makeCtx?: () => AudioContext) {
    const s = fakeStream(); const c = fakeContext(16000)
    const sent: Int16Array[] = []
    const getUserMedia = vi.fn(gum ?? (() => Promise.resolve(s.stream)))
    const cap = createWakeCapture({ getUserMedia, createContext: makeCtx ?? (() => c.ctx), send: (f) => sent.push(f) })
    return { cap, s, c, sent, getUserMedia }
  }
  const block = (out = new Float32Array(2560)) => ({ inputBuffer: { getChannelData: () => new Float32Array(2560).fill(0.1) }, outputBuffer: { getChannelData: () => out } })
  it('never plays exact silence, which a Mac slows to a quarter speed after 30 seconds, nor anything a person can hear', async () => {
    const t = setup()
    await t.cap.open()
    const out = new Float32Array(2560)
    t.c.node.onaudioprocess?.(block(out))
    expect(out.some((v) => v !== 0)).toBe(true)
    expect(Math.max(...out.map(Math.abs))).toBeLessThan(1e-6)
  })
  it('does nothing until open(): no getUserMedia, not open', () => {
    const t = setup()
    expect(t.getUserMedia).not.toHaveBeenCalled()
    expect(t.cap.isOpen()).toBe(false)
  })
  it('opens with echo cancellation, sends frames, and close() releases everything', async () => {
    const t = setup()
    expect(await t.cap.open()).toBe(true)
    expect(t.getUserMedia).toHaveBeenCalledWith({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false, channelCount: 1 } })
    expect(t.cap.isOpen()).toBe(true)
    expect(await t.cap.open()).toBe(true)
    expect(t.getUserMedia).toHaveBeenCalledTimes(1)
    t.c.node.onaudioprocess?.(block())
    expect(t.sent).toHaveLength(2)
    t.cap.close()
    expect(t.cap.isOpen()).toBe(false)
    expect(t.s.stopped()).toBe(2)
    expect(t.c.closed()).toBe(true)
    expect(t.c.node.onaudioprocess).toBeNull()
    t.cap.close()
  })
  it('a microphone that goes away (unplugged) is let go and told of, once; closing it ourselves is not that', async () => {
    const lost = vi.fn()
    const track = { stop: vi.fn(), onended: null as (() => void) | null }
    const c = fakeContext(16000)
    const cap = createWakeCapture({ getUserMedia: () => Promise.resolve({ getTracks: () => [track] } as unknown as MediaStream), createContext: () => c.ctx, send: vi.fn(), onLost: lost })
    await cap.open()
    track.onended?.()
    expect(cap.isOpen()).toBe(false)
    expect(c.closed()).toBe(true)
    expect(lost).toHaveBeenCalledTimes(1)
    await cap.open()
    const ended = track.onended
    cap.close()
    ended?.()
    expect(lost).toHaveBeenCalledTimes(1)
  })
  it('a refused mic is false and nothing is open', async () => {
    const t = setup(() => Promise.reject(new Error('NotAllowedError')))
    expect(await t.cap.open()).toBe(false)
    expect(t.cap.isOpen()).toBe(false)
  })
  it('a stream that arrives after close() is stopped and never used', async () => {
    let release: (s: MediaStream) => void = () => undefined
    const t = setup(() => new Promise<MediaStream>((r) => { release = r }))
    const p = t.cap.open()
    t.cap.close()
    release(t.s.stream)
    expect(await p).toBe(false)
    expect(t.s.stopped()).toBe(2)
    expect(t.cap.isOpen()).toBe(false)
    await settle()
  })
  it('an audio context that cannot be made lets the mic go', async () => {
    const t = setup(undefined, () => { throw new Error('no audio') })
    expect(await t.cap.open()).toBe(false)
    expect(t.s.stopped()).toBe(2)
  })
  it('an audio context that breaks while it is set up is closed too', async () => {
    const close = vi.fn(() => Promise.reject(new Error('x')))
    const t = setup(undefined, () => ({ close, createMediaStreamSource: () => { throw new Error('no audio') } }) as unknown as AudioContext)
    expect(await t.cap.open()).toBe(false)
    expect(t.s.stopped()).toBe(2)
    expect(close).toHaveBeenCalledTimes(1)
  })
  it('close() survives a node that is already disconnected', async () => {
    const t = setup()
    await t.cap.open()
    t.c.node.disconnect.mockImplementation(() => { throw new Error('x') })
    expect(() => t.cap.close()).not.toThrow()
  })
  it('writes nothing: no MediaRecorder, storage or fetch is touched', async () => {
    const rec = vi.fn(); vi.stubGlobal('MediaRecorder', rec)
    const fetchSpy = vi.fn(); vi.stubGlobal('fetch', fetchSpy)
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    try {
      const t = setup()
      await t.cap.open()
      t.c.node.onaudioprocess?.(block())
      t.cap.close()
      expect(rec).not.toHaveBeenCalled(); expect(fetchSpy).not.toHaveBeenCalled(); expect(setItem).not.toHaveBeenCalled()
    } finally { vi.unstubAllGlobals(); setItem.mockRestore() }
  })
  it('uses the browser\'s own getUserMedia and AudioContext by default', async () => {
    const s = fakeStream(); const c = fakeContext(16000)
    const gum = vi.fn(() => Promise.resolve(s.stream))
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: gum }, configurable: true })
    let rate = 0
    vi.stubGlobal('AudioContext', function (o: { sampleRate: number }) { rate = o.sampleRate; return c.ctx })
    try {
      const cap = createWakeCapture({ send: () => undefined })
      expect(await cap.open()).toBe(true)
      expect(rate).toBe(16000)
      cap.close()
    } finally { vi.unstubAllGlobals(); Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true }) }
  })
})
