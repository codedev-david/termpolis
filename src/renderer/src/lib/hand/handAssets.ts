// Hand control: where MediaPipe's files are. Nothing is downloaded at run time: the model and the WebAssembly build ship in
// the installer (Vite copies each ?url import into out/renderer/assets, inside the app's archive) and are read from there.
//
// Credits (Apache-2.0): MediaPipe Tasks Vision (Google LLC), and the hand_landmarker.task model (Google LLC), float16.
// The `module` build of the wasm loader is the one a module worker can load (importScripts does not exist there).
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url'
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url'
import modelAssetPath from './assets/hand_landmarker.task?url'

export const HAND_ASSETS = { wasmLoaderPath, wasmBinaryPath, modelAssetPath } as const
