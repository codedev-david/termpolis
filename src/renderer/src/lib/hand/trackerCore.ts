// Hand control: the landmarker's use, with no worker, no DOM and no MediaPipe import of its own (the worker shell hands
// it a factory), so it is driven by fakes in the tests. It tries the GPU first (20 fps on a laptop GPU; the CPU gives about
// 9) and falls back to the CPU so a machine with no GPU delegate still works. Where the graphics are drawn in software
// (no card, a virtual machine, a remote session) the "GPU" is all the processors at once, and the whole app waits for
// its turn: there it tries the CPU first, which takes one. Landmarks come back MIRRORED to the
// person's view (a webcam shows the person as in a mirror: their right is the picture's left).
import type { Landmark } from './recognizer'

export type Delegate = 'GPU' | 'CPU'

/** The part of MediaPipe's HandLandmarker this uses. */
export interface RawLandmarker {
  detectForVideo(image: unknown, timestampMs: number): { landmarks: ReadonlyArray<ReadonlyArray<Landmark>> }
  close(): void
}
export type LandmarkerFactory = (delegate: Delegate) => Promise<RawLandmarker>

export interface TrackerCore {
  readonly delegate: Delegate
  /** The hands seen in this picture, each as 21 mirrored landmarks. */
  detect(image: unknown, timestampMs: number): Landmark[][]
  close(): void
}

/** x flipped about the picture's middle, so the person's right is x's greater side. */
export const mirror = (hands: ReadonlyArray<ReadonlyArray<Landmark>>): Landmark[][] =>
  hands.map((h) => h.map((p) => ({ x: 1 - p.x, y: p.y, z: p.z })))

/** Makes the landmarker on the GPU (in `software` graphics on the CPU), or on the other when that will not; throws when neither will. */
export async function createTrackerCore(make: LandmarkerFactory, software = false): Promise<TrackerCore> {
  let delegate: Delegate = software ? 'CPU' : 'GPU'
  let lm: RawLandmarker
  try {
    lm = await make(delegate)
  } catch {
    delegate = software ? 'GPU' : 'CPU'
    lm = await make(delegate)
  }
  return {
    delegate,
    detect: (image, ts) => mirror(lm.detectForVideo(image, ts).landmarks),
    close: () => lm.close(),
  }
}
