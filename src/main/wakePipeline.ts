// "Hey Lumo" detection, the part that is arithmetic: a streaming port of openWakeWord's feature pipeline (Apache-2.0,
// David Scripka). Audio comes in as 80 ms frames (1280 samples at 16 kHz) and goes through three small neural nets:
//   1. a mel-spectrogram net over the last 1760 samples (this frame and 480 before it): 8 new mel frames of 32 bands,
//      each scaled x/10 + 2 as openWakeWord does;
//   2. an embedding net over the last 76 mel frames: one 96-number embedding per 80 ms frame;
//   3. the "hey lumo" classifier over the last 16 embeddings (about 1.3 s): one score from 0 to 1.
// The nets themselves are passed in (`WakeNets`), so this file holds no model, no runtime and no I/O: tests feed it
// fakes. Nothing here keeps audio longer than the 1760 samples the first net needs, and nothing is written anywhere.

export const WAKE_SAMPLE_RATE = 16000
/** One frame: 80 ms. */
export const WAKE_FRAME_SAMPLES = 1280
/** The mel net's window: this frame and the 480 samples before it. */
export const MEL_WINDOW_SAMPLES = WAKE_FRAME_SAMPLES + 160 * 3
export const MEL_BANDS = 32
/** Mel frames the embedding net looks at. */
export const EMBED_MEL_FRAMES = 76
export const EMBED_DIM = 96
/** Embeddings the classifier looks at. */
export const CLASSIFIER_FRAMES = 16
/** Frames to run before a score counts: the buffers start empty, and a score from them is not about the room. */
export const WARM_UP_FRAMES = CLASSIFIER_FRAMES + 4
/** A score at or above this, for WAKE_CONSECUTIVE frames in a row, is "Hey Lumo". Chosen on the held-out measurements in the report. */
export const WAKE_THRESHOLD = 0.98
/** Frames (80 ms each) in a row that must reach the threshold (320 ms): one stray loud syllable is not the phrase. 0.98 for 4 frames is about 1.3 false alarms an hour on a stream of ordinary speech (it was 26 an hour at 0.8 for 2); the price is that fewer real "Hey Lumo"s are caught (report: Wake rule). */
export const WAKE_CONSECUTIVE = 4
/** After a detection, how long (frames) the next ones are ignored: the phrase leaves the 1.3 s window slowly. */
export const REFRACTORY_FRAMES = 25

export interface WakeNets {
  /** 1760 (or fewer, at the start) float samples of 16-bit scale -> 8 x 32 mel values, unscaled. */
  mel(samples: Float32Array): Promise<Float32Array>
  /** 76 x 32 scaled mel values -> 96 numbers. */
  embed(mel: Float32Array): Promise<Float32Array>
  /** 16 x 96 embeddings -> a score from 0 to 1. */
  classify(features: Float32Array): Promise<number>
}

export interface WakePipeline {
  /** One 80 ms frame (16-bit scale). Returns the score once warmed up, else null. Frames of another size throw. */
  push(frame: Int16Array | Float32Array): Promise<number | null>
  /** Forgets everything heard: after a pause in the stream, or when the mic closes. */
  reset(): void
}

export function createWakePipeline(nets: WakeNets): WakePipeline {
  let raw = new Float32Array(0)
  let mel: Float32Array[] = []
  let feats: Float32Array[] = []
  let frames = 0
  const clear = (): void => {
    raw = new Float32Array(0)
    mel = []
    // openWakeWord starts the mel buffer at ones: the embedding net always has 76 frames to read.
    for (let i = 0; i < EMBED_MEL_FRAMES; i++) mel.push(new Float32Array(MEL_BANDS).fill(1))
    feats = []
    for (let i = 0; i < CLASSIFIER_FRAMES; i++) feats.push(new Float32Array(EMBED_DIM))
    frames = 0
  }
  clear()
  return {
    async push(frame) {
      if (frame.length !== WAKE_FRAME_SAMPLES) throw new Error('A wake-word frame is exactly 1280 samples.')
      const keep = Math.min(raw.length, MEL_WINDOW_SAMPLES - WAKE_FRAME_SAMPLES)
      const win = new Float32Array(keep + WAKE_FRAME_SAMPLES)
      win.set(raw.subarray(raw.length - keep), 0)
      for (let i = 0; i < WAKE_FRAME_SAMPLES; i++) win[keep + i] = frame[i]
      raw = win
      const m = await nets.mel(win)
      for (let i = 0; i + MEL_BANDS <= m.length; i += MEL_BANDS) {
        const row = new Float32Array(MEL_BANDS)
        for (let b = 0; b < MEL_BANDS; b++) row[b] = m[i + b] / 10 + 2
        mel.push(row)
      }
      if (mel.length > EMBED_MEL_FRAMES + 40) mel = mel.slice(mel.length - EMBED_MEL_FRAMES - 40)
      const last = mel.slice(mel.length - EMBED_MEL_FRAMES)
      const flat = new Float32Array(EMBED_MEL_FRAMES * MEL_BANDS)
      last.forEach((r, i) => flat.set(r, i * MEL_BANDS))
      feats.push(await nets.embed(flat))
      if (feats.length > CLASSIFIER_FRAMES) feats = feats.slice(feats.length - CLASSIFIER_FRAMES)
      frames++
      if (frames < WARM_UP_FRAMES) return null
      const f = new Float32Array(CLASSIFIER_FRAMES * EMBED_DIM)
      feats.forEach((e, i) => f.set(e, i * EMBED_DIM))
      return nets.classify(f)
    },
    reset: clear,
  }
}

/** Turns scores into detections: at or over the threshold for a few frames in a row, once, then quiet for a while. */
export interface WakeDetector {
  /** True on the frame the phrase is first heard. */
  push(score: number | null): boolean
  reset(): void
}

export function createWakeDetector(threshold: number = WAKE_THRESHOLD, refractory: number = REFRACTORY_FRAMES, consecutive: number = WAKE_CONSECUTIVE): WakeDetector {
  let quiet = 0
  let run = 0
  return {
    push(score) {
      if (quiet > 0) { quiet--; run = 0; return false }
      run = score !== null && score >= threshold ? run + 1 : 0
      if (run >= consecutive) { quiet = refractory; run = 0; return true }
      return false
    },
    reset() { quiet = 0; run = 0 },
  }
}
