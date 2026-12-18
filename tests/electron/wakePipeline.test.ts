import { describe, it, expect } from 'vitest'
import { createWakePipeline, createWakeDetector, WAKE_FRAME_SAMPLES, MEL_WINDOW_SAMPLES, MEL_BANDS, EMBED_MEL_FRAMES, EMBED_DIM, CLASSIFIER_FRAMES, WARM_UP_FRAMES, WAKE_THRESHOLD, WAKE_CONSECUTIVE, REFRACTORY_FRAMES, type WakeNets } from '../../src/main/wakePipeline'

function nets() {
  const calls = { mel: [] as number[], embed: [] as Float32Array[], classify: [] as Float32Array[] }
  const n: WakeNets = {
    mel: async (x) => { calls.mel.push(x.length); return new Float32Array(8 * MEL_BANDS).fill(10) },
    embed: async (x) => { calls.embed.push(x); return new Float32Array(EMBED_DIM).fill(calls.embed.length) },
    classify: async (x) => { calls.classify.push(x); return 0.25 },
  }
  return { n, calls }
}
const frame = (v = 100): Int16Array => new Int16Array(WAKE_FRAME_SAMPLES).fill(v)

describe('wake pipeline', () => {
  it('has openWakeWord\'s shapes', () => {
    expect(WAKE_FRAME_SAMPLES).toBe(1280)
    expect(MEL_WINDOW_SAMPLES).toBe(1760)
    expect(EMBED_MEL_FRAMES).toBe(76)
    expect(CLASSIFIER_FRAMES).toBe(16)
  })
  it('rejects a frame of the wrong size', async () => {
    const p = createWakePipeline(nets().n)
    await expect(p.push(new Int16Array(100))).rejects.toThrow(/1280/)
  })
  it('the first frame feeds the mel net 1280 samples and later ones 1760', async () => {
    const t = nets(); const p = createWakePipeline(t.n)
    await p.push(frame()); await p.push(frame()); await p.push(frame())
    expect(t.calls.mel).toEqual([1280, 1760, 1760])
  })
  it('the mel values are scaled x/10+2, and the embedding net sees 76 frames of 32', async () => {
    const t = nets(); const p = createWakePipeline(t.n)
    await p.push(frame())
    const e = t.calls.embed[0]
    expect(e).toHaveLength(76 * 32)
    expect(e[e.length - 1]).toBe(3)
    expect(e[0]).toBe(1)
  })
  it('scores nothing until warmed up, then every frame', async () => {
    const t = nets(); const p = createWakePipeline(t.n)
    const out: (number | null)[] = []
    for (let i = 0; i < WARM_UP_FRAMES + 2; i++) out.push(await p.push(frame()))
    expect(out.slice(0, WARM_UP_FRAMES - 1).every((x) => x === null)).toBe(true)
    expect(out[WARM_UP_FRAMES - 1]).toBe(0.25)
    expect(out[WARM_UP_FRAMES + 1]).toBe(0.25)
    expect(t.calls.classify[0]).toHaveLength(16 * 96)
  })
  it('works on float frames too, and keeps its buffers bounded over a long stream', async () => {
    const t = nets(); const p = createWakePipeline(t.n)
    for (let i = 0; i < 100; i++) await p.push(new Float32Array(WAKE_FRAME_SAMPLES))
    expect(t.calls.embed.every((e) => e.length === 76 * 32)).toBe(true)
  })
  it('reset forgets what was heard', async () => {
    const t = nets(); const p = createWakePipeline(t.n)
    for (let i = 0; i < WARM_UP_FRAMES; i++) await p.push(frame())
    p.reset()
    expect(await p.push(frame())).toBeNull()
    expect(t.calls.mel[t.calls.mel.length - 1]).toBe(1280)
  })
})

describe('wake detector', () => {
  it('fires after the threshold holds for the consecutive frames, once, then is quiet for the refractory time', () => {
    const d = createWakeDetector()
    expect(d.push(WAKE_THRESHOLD - 0.01)).toBe(false)
    expect(d.push(null)).toBe(false)
    for (let i = 0; i < WAKE_CONSECUTIVE - 1; i++) expect(d.push(WAKE_THRESHOLD)).toBe(false)
    expect(d.push(WAKE_THRESHOLD)).toBe(true)
    for (let i = 0; i < REFRACTORY_FRAMES; i++) expect(d.push(0.99)).toBe(false)
    for (let i = 0; i < WAKE_CONSECUTIVE - 1; i++) expect(d.push(0.99)).toBe(false)
    expect(d.push(0.99)).toBe(true)
  })
  it('a single high frame, or a dip between two, is not the phrase', () => {
    const d = createWakeDetector(0.8, 2, 2)
    expect(d.push(0.95)).toBe(false)
    expect(d.push(0.1)).toBe(false)
    expect(d.push(0.95)).toBe(false)
    expect(d.push(null)).toBe(false)
    expect(d.push(0.95)).toBe(false)
    expect(d.push(0.95)).toBe(true)
  })
  it('reset clears the quiet time and the run, and options set the numbers', () => {
    const d = createWakeDetector(0.9, 2, 1)
    expect(d.push(0.8)).toBe(false)
    expect(d.push(0.95)).toBe(true)
    d.reset()
    expect(d.push(0.95)).toBe(true)
    const e = createWakeDetector(0.9, 2, 2)
    expect(e.push(0.95)).toBe(false)
    e.reset()
    expect(e.push(0.95)).toBe(false)
  })
})
