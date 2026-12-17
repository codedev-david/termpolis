// The voice host: a utilityProcess that runs the Piper voice (onnxruntime-node, native) off main's thread. The model
// takes ~600 MB and a second or two of CPU for each sentence, which must never cost the window or a terminal a frame.
// The brain is voiceHandler.ts (tested with a stand-in model); this file only connects it to the parent port.
//
// It never imports electron, and the runtime is loaded by name at run time so a bundle without the native module
// still starts and answers "not ready" (the window then uses the system voice).
/* c8 ignore start */
import * as fsp from 'node:fs/promises'
import { createVoiceHandler, type OrtLike } from './voiceHandler'
import type { VoiceHostIn, VoiceHostOut } from '../../shared/voice/protocol'

interface ParentPortLike {
  on(event: 'message', cb: (e: { data: VoiceHostIn }) => void): void
  postMessage(msg: VoiceHostOut): void
}
const parentPort = (process as NodeJS.Process & { parentPort?: ParentPortLike }).parentPort

const ORT_MODULE = 'onnxruntime-node'

if (parentPort) {
  process.on('unhandledRejection', (reason) => {
    console.error('[voice host] unhandled rejection:', reason)
    process.exit(1)
  })
  const handler = createVoiceHandler({
    loadOrt: async () => {
      const mod = (await import(/* @vite-ignore */ ORT_MODULE)) as { default?: OrtLike } & OrtLike
      return mod.default ?? mod
    },
    readText: (p) => fsp.readFile(p, 'utf8'),
    post: (m) => parentPort.postMessage(m),
  })
  parentPort.on('message', (e) => { void handler.handle(e?.data) })
}
/* c8 ignore stop */
