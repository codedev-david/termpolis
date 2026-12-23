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

/** The part of a WebGL2 context linkWithoutHolding uses. */
export interface Linker {
  linkProgram(program: object): void
  getExtension(name: 'KHR_parallel_shader_compile'): { COMPLETION_STATUS_KHR: number } | null
  getProgramParameter(program: object, what: number): unknown
  flush(): void
}

/** Naps on one program before it is asked for anyway (about 10 s of them): a graphics process that died never says "made". */
const MOST_NAPS = 2_500

/**
 * MediaPipe makes some 57 graphics programs at its first picture and uses each at once, which holds the one graphics process
 * the map draws through until that program is made (half a second at a time on a laptop, 5 s on a small Mac). With this the
 * worker asks whether it is made, and naps in between, so the map draws meanwhile. `gl`: the context, or its prototype.
 */
export function linkWithoutHolding(gl: Linker, nap: () => void): void {
  const link = gl.linkProgram
  gl.linkProgram = function (this: Linker, program) {
    link.call(this, program)
    const ext = this.getExtension('KHR_parallel_shader_compile')
    if (ext === null) return
    this.flush()
    for (let i = 0; i < MOST_NAPS && !this.getProgramParameter(program, ext.COMPLETION_STATUS_KHR); i++) nap()
  }
}
