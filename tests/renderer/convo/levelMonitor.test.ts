import { describe, it, expect, vi } from 'vitest'
import { createLevelMonitor } from '../../../src/renderer/src/lib/convo/levelMonitor'
import { fakeStream, fakeContext } from './mediaFakes'

function setup(gum?: () => Promise<MediaStream>) {
  const s = fakeStream()
  const level = { v: 0.1 }
  const c = fakeContext(48000, level)
  let tick: (() => void) | null = null
  const cleared: unknown[] = []
  const getUserMedia = vi.fn(gum ?? (() => Promise.resolve(s.stream)))
  const m = createLevelMonitor({
    getUserMedia, createContext: () => c.ctx,
    setTimer: (fn) => { tick = fn; return 7 },
    clearTimer: (h) => { cleared.push(h) }
  })
  return { m, s, c, level, getUserMedia, cleared, tick: () => tick?.() }
}
const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve() }

describe('levelMonitor', () => {
  it('asks for the mic with echo cancellation on and reports a level, never a sample', async () => {
    const t = setup()
    const levels: number[] = []
    t.m.start((l) => levels.push(l), () => undefined)
    await settle()
    expect(t.getUserMedia).toHaveBeenCalledWith({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false } })
    t.tick()
    expect(levels).toHaveLength(1)
    expect(levels[0]).toBeCloseTo(Math.sqrt(0.1 / 0.15), 5)
  })
  it('stop releases the tracks, the timer and the audio context', async () => {
    const t = setup()
    t.m.start(() => undefined, () => undefined)
    await settle()
    t.m.stop()
    expect(t.s.stopped()).toBe(2)
    expect(t.cleared).toEqual([7])
    expect(t.c.closed()).toBe(true)
    t.m.stop()
  })
  it('a start again closes the one before it', async () => {
    const t = setup()
    t.m.start(() => undefined, () => undefined)
    await settle()
    t.m.start(() => undefined, () => undefined)
    expect(t.s.stopped()).toBe(2)
    await settle()
  })
  it('a mic that opens after a stop is let go at once and never reports', async () => {
    let release: (s: MediaStream) => void = () => undefined
    const t = setup(() => new Promise<MediaStream>((r) => { release = r }))
    const levels: number[] = []
    t.m.start((l) => levels.push(l), () => undefined)
    t.m.stop()
    release(t.s.stream)
    await settle()
    expect(t.s.stopped()).toBe(2)
    t.tick()
    expect(levels).toEqual([])
  })
  it('a refused mic reports an error; a refusal after a stop does not', async () => {
    const onError = vi.fn()
    const t = setup(() => Promise.reject(new Error('NotAllowedError')))
    t.m.start(() => undefined, onError)
    await settle()
    expect(onError).toHaveBeenCalledWith('denied')
    const late = vi.fn()
    const u = setup(() => Promise.reject(new Error('x')))
    u.m.start(() => undefined, late)
    u.m.stop()
    await settle()
    expect(late).not.toHaveBeenCalled()
  })
  it('an audio context that cannot be made lets the mic go and reports', async () => {
    const s = fakeStream()
    const onError = vi.fn()
    const m = createLevelMonitor({ getUserMedia: () => Promise.resolve(s.stream), createContext: () => { throw new Error('no audio') } })
    m.start(() => undefined, onError)
    await settle()
    expect(s.stopped()).toBe(2)
    expect(onError).toHaveBeenCalledWith('analyser')
  })
  it('an audio context that breaks while it is set up is closed too', async () => {
    const s = fakeStream()
    const close = vi.fn(() => Promise.reject(new Error('x')))
    const m = createLevelMonitor({ getUserMedia: () => Promise.resolve(s.stream), createContext: () => ({ close, createAnalyser: () => { throw new Error('no audio') } }) as unknown as AudioContext })
    m.start(() => undefined, vi.fn())
    await settle()
    expect(s.stopped()).toBe(2)
    expect(close).toHaveBeenCalledTimes(1)
  })
  it('uses the real timers and AudioContext by default', async () => {
    vi.useFakeTimers()
    try {
      const s = fakeStream()
      const c = fakeContext(16000, { v: 0.5 })
      vi.stubGlobal('AudioContext', function () { return c.ctx })
      Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: () => Promise.resolve(s.stream) }, configurable: true })
      const levels: number[] = []
      const m = createLevelMonitor()
      m.start((l) => levels.push(l), () => undefined)
      await vi.advanceTimersByTimeAsync(100)
      expect(levels.length).toBeGreaterThan(0)
      m.stop()
      const n = levels.length
      await vi.advanceTimersByTimeAsync(300)
      expect(levels.length).toBe(n)
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })
})
