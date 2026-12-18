import { vi } from 'vitest'

/** A MediaStream stand-in whose tracks record that they were stopped. */
export function fakeStream(): { stream: MediaStream; stopped: () => number; tracks: number } {
  let n = 0
  const track = { stop: vi.fn(() => { n++ }) }
  const stream = { getTracks: () => [track, track] } as unknown as MediaStream
  return { stream, stopped: () => n, tracks: 2 }
}

/** An AudioContext stand-in: an analyser with a settable level, a script processor to drive by hand, and a close that records. */
export function fakeContext(rate = 16000, level = { v: 0 }): { ctx: AudioContext; closed: () => boolean; node: { onaudioprocess: ((e: unknown) => void) | null; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }; connects: string[] } {
  let closed = false
  const connects: string[] = []
  const node = { onaudioprocess: null as ((e: unknown) => void) | null, connect: vi.fn(() => connects.push('node->dest')), disconnect: vi.fn() }
  const analyser = {
    fftSize: 0,
    getFloatTimeDomainData: (b: Float32Array) => b.fill(level.v)
  }
  const ctx = {
    sampleRate: rate,
    destination: {},
    createAnalyser: () => analyser,
    createMediaStreamSource: () => ({ connect: vi.fn(() => connects.push('src->x')) }),
    createScriptProcessor: () => node,
    close: vi.fn(() => { closed = true; return Promise.resolve() })
  } as unknown as AudioContext
  return { ctx, closed: () => closed, node, connects }
}
