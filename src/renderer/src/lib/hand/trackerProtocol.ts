// Hand control: the messages between the page and its tracking worker. The worker file is only a shell that connects
// this to MediaPipe; everything it decides is here, where the tests reach it.
import type { Landmark } from './recognizer'
import { createTrackerCore, type LandmarkerFactory, type TrackerCore } from './trackerCore'

/** Page to worker. A frame is an ImageBitmap the worker owns and closes. */
export type ToWorker =
  | { type: 'init' }
  | { type: 'frame'; bitmap: { close(): void }; t: number }
  | { type: 'close' }

/** Worker to page. */
export type FromWorker =
  | { type: 'ready'; delegate: 'GPU' | 'CPU' }
  | { type: 'failed'; reason: string }
  | { type: 'hands'; t: number; hands: Landmark[][]; ms: number }

export interface WorkerHost {
  handle(msg: ToWorker): Promise<void>
}

/** The worker's brain: `post` sends to the page, `make` builds the landmarker, `now` reads a clock (ms). */
export function createWorkerHost(post: (m: FromWorker) => void, make: LandmarkerFactory, now: () => number): WorkerHost {
  let core: TrackerCore | null = null
  return {
    async handle(msg) {
      if (msg.type === 'init') {
        try {
          core = await createTrackerCore(make)
          post({ type: 'ready', delegate: core.delegate })
        } catch (e) {
          post({ type: 'failed', reason: e instanceof Error ? e.message : String(e) })
        }
        return
      }
      if (msg.type === 'close') {
        core?.close()
        core = null
        return
      }
      // A frame: seen, then the picture is let go whatever came of it. One that arrives with no tracker, or that the
      // landmarker cannot read, answers with no hands, so the page's one-frame-at-a-time loop never waits for nothing.
      const t0 = now()
      let hands: Landmark[][] = []
      try {
        if (core !== null) hands = core.detect(msg.bitmap, msg.t)
      } catch {
        hands = []
      }
      msg.bitmap.close()
      post({ type: 'hands', t: msg.t, hands, ms: now() - t0 })
    },
  }
}
