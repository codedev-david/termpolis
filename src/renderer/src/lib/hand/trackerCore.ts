// Hand control: the landmarker's use, with no worker, no DOM and no MediaPipe import of its own (the worker shell hands
// it a factory), so it is driven by fakes in the tests. It tries the GPU first (20 fps on a laptop GPU; the CPU gives about
// 9) and falls back to the CPU only so a machine with no GPU delegate still works. Landmarks come back MIRRORED to the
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

/** Makes the landmarker on the GPU, or on the CPU when the GPU will not; throws when neither will. */
export async function createTrackerCore(make: LandmarkerFactory): Promise<TrackerCore> {
  let delegate: Delegate = 'GPU'
  let lm: RawLandmarker
  try {
    lm = await make('GPU')
  } catch {
    delegate = 'CPU'
    lm = await make('CPU')
  }
  return {
    delegate,
    detect: (image, ts) => mirror(lm.detectForVideo(image, ts).landmarks),
    close: () => lm.close(),
  }
}
