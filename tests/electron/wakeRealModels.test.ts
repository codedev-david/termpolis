// "Hey Lumo" against the REAL shipped nets: the three .onnx files in resources/models/wake, run by the same
// onnxruntime-web code the worker runs, over two short recordings (synthetic speech, see tests/fixtures/wake/README.md).
// This is the one test that proves the arithmetic in pipeline.ts matches what the models were trained on: a
// streaming port that is off by a frame or a scale gives a score near zero here.
import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'fs'
import { join, resolve } from 'path'
import { createWakeDetector, createWakePipeline, WAKE_FRAME_SAMPLES, WAKE_THRESHOLD, type WakePipeline } from '../../src/main/wakePipeline'
import { loadWakeNets } from '../../src/main/wakeWorker'

const ROOT = resolve(__dirname, '..', '..')
const MODELS = join(ROOT, 'resources', 'models', 'wake')

/** 16-bit mono 16 kHz PCM out of a canonical 44-byte-header WAV. */
function readWav(name: string): Int16Array {
  const b = readFileSync(join(ROOT, 'tests', 'fixtures', 'wake', name))
  return new Int16Array(b.buffer.slice(b.byteOffset + 44, b.byteOffset + b.length - ((b.length - 44) % 2)))
}

async function scoresOf(pcm: Int16Array, pipeline: WakePipeline): Promise<{ max: number; detections: number }> {
  const detector = createWakeDetector()
  let max = 0
  let detections = 0
  for (let i = 0; i + WAKE_FRAME_SAMPLES <= pcm.length; i += WAKE_FRAME_SAMPLES) {
    const score = await pipeline.push(pcm.slice(i, i + WAKE_FRAME_SAMPLES))
    if (score !== null && score > max) max = score
    if (detector.push(score)) detections++
  }
  return { max, detections }
}

describe('Hey Lumo, real nets', () => {
  let nets: Awaited<ReturnType<typeof loadWakeNets>>
  beforeAll(async () => { nets = await loadWakeNets(MODELS) }, 60_000)

  it('hears "hey lumo" once in a recording of it', async () => {
    const r = await scoresOf(readWav('hey-lumo.wav'), createWakePipeline(nets))
    expect(r.max).toBeGreaterThanOrEqual(WAKE_THRESHOLD)
    expect(r.detections).toBe(1)
  }, 60_000)

  it.each(['not-hey-lumo-1.wav', 'not-hey-lumo-2.wav', 'silence.wav'])('does not hear it in %s', async (name) => {
    const r = await scoresOf(readWav(name), createWakePipeline(nets))
    expect(r.max).toBeLessThan(WAKE_THRESHOLD)
    expect(r.detections).toBe(0)
  }, 60_000)

  it('forgets everything on reset: a phrase split across a reset is not heard', async () => {
    const pcm = readWav('hey-lumo.wav')
    const p = createWakePipeline(nets)
    const half = Math.floor(pcm.length / 2 / WAKE_FRAME_SAMPLES) * WAKE_FRAME_SAMPLES
    const a = await scoresOf(pcm.slice(0, half), p)
    p.reset()
    const b = await scoresOf(pcm.slice(half), p)
    expect(Math.max(a.max, b.max)).toBeLessThan(WAKE_THRESHOLD)
  }, 60_000)
})
