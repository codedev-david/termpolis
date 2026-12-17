// Hand control: the controller's real parts (the camera, the worker, the preload's permission call, the page's frames).
// Kept apart from handController.ts so that is driven by fakes in the tests.
import HandTrackingWorker from './handTracking.worker?worker'
import { HAND_WORDS } from './handEvents'
import { handDebugOn } from './handDebug'
import type { HandControllerDeps, HandUi, VideoLike, WorkerLike } from './handController'

export interface HandRuntimeArgs {
  /** The open map's camera and reset (null: no map). */
  viewer: () => { gestureMove(d: { yaw: number; pitch: number; panX: number; panY: number; dolly: number }): void; resetView(): void } | null
  /** The element the map's canvas is in (null: none). */
  host: () => HTMLElement | null
  onUi: (ui: HandUi) => void
}

/** The camera, video only: 640 by 480 at up to 30 frames a second is all the tracker needs, and the lightest on the camera and the GPU. */
export const CAMERA_CONSTRAINTS: MediaStreamConstraints = {
  video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30, max: 30 }, facingMode: 'user' },
  audio: false,
}

export function realHandDeps(args: HandRuntimeArgs): HandControllerDeps {
  return {
    async grant(on) {
      const ask = window.termpolis.worldHandCamera
      if (!ask) return on ? { ok: false, error: HAND_WORDS.failed } : { ok: true }
      try {
        const res = await ask(on)
        return res.success ? { ok: true } : { ok: false, error: res.error || HAND_WORDS.failed }
      } catch {
        return { ok: false, error: HAND_WORDS.failed }
      }
    },
    getStream: () => navigator.mediaDevices.getUserMedia(CAMERA_CONSTRAINTS),
    makeWorker: () => new HandTrackingWorker() as unknown as WorkerLike,
    makeVideo: () => {
      const v = document.createElement('video')
      v.muted = true
      v.playsInline = true
      return v as unknown as VideoLike
    },
    toBitmap: (video) => createImageBitmap(video as unknown as HTMLVideoElement),
    nextFrame: (cb) => {
      const id = requestAnimationFrame(cb)
      return () => cancelAnimationFrame(id)
    },
    now: () => performance.now(),
    move: (d) => args.viewer()?.gestureMove(d),
    reset: () => args.viewer()?.resetView(),
    canvas: () => args.host()?.querySelector('canvas') ?? null,
    debug: handDebugOn,
    onUi: args.onUi,
  }
}
