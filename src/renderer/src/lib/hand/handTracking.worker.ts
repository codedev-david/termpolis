// Hand control's tracking worker: a thin shell (no logic of its own: trackerProtocol decides everything) that connects
// the page's messages to MediaPipe's HandLandmarker. It runs off the page's main thread, because the model takes
// about 39 ms a frame on a GPU and would stall the 3D map's own frames on the page.
// Excluded from coverage (vitest.config.ts) as src/main/embedWorker.ts is: it needs a real worker and the real model;
// the e2e with a fake camera runs it in the built app.
import { HandLandmarker } from '@mediapipe/tasks-vision'
import { HAND_ASSETS } from './handAssets'
import { createWorkerHost, type ToWorker } from './trackerProtocol'
import { probeRenderer } from '../webglSupport'
import { softwareRenderer } from '../../world/engine/viewMath'
import type { RawLandmarker } from './trackerCore'

const host = createWorkerHost(
  (m) => postMessage(m),
  async (delegate) => {
    // A module worker cannot importScripts, so the fileset names the module build of the loader.
    const fileset = { wasmLoaderPath: HAND_ASSETS.wasmLoaderPath, wasmBinaryPath: HAND_ASSETS.wasmBinaryPath }
    const lm = await HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: HAND_ASSETS.modelAssetPath, delegate },
      runningMode: 'VIDEO',
      numHands: 2,
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    })
    return lm as unknown as RawLandmarker
  },
  () => performance.now(),
  () => softwareRenderer(probeRenderer(() => new OffscreenCanvas(1, 1).getContext('webgl2'))),
)

self.onmessage = (e: MessageEvent<ToWorker>): void => { void host.handle(e.data) }
