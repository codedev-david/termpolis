// The answer host: a utilityProcess that runs the small language model (node-llama-cpp, native, CPU only) off main's
// thread, so a phrasing that takes a few seconds never costs the window or a terminal a frame. The logic is in
// brainHandler.ts (tested with a stand-in); this file only connects it to the parent port.
//
// It never imports electron, and the runtime is loaded by name at run time so a build without the native module still
// starts and says "not ready" (answers then come from the person's own agent, or as the plain extractive answer).
/* c8 ignore start */
import { createBrainHandler, type NodeLlamaLike } from './brainHandler'
import { lowerHostPriority } from '../hostPriority'
import type { BrainHostIn, BrainHostOut } from '../../shared/brain/protocol'

interface ParentPortLike {
  on(event: 'message', cb: (e: { data: BrainHostIn }) => void): void
  postMessage(msg: BrainHostOut): void
}
const parentPort = (process as NodeJS.Process & { parentPort?: ParentPortLike }).parentPort

const LLAMA_MODULE = 'node-llama-cpp'

if (parentPort) {
  // First, so every thread the model starts has it too (Linux counts it by thread): the window and the terminals go before
  // an answer. An answer that then takes too long is given from the map's own facts instead (BRAIN_ANSWER_TIMEOUT_MS).
  lowerHostPriority({ host: 'brain' })
  process.on('unhandledRejection', (reason) => {
    console.error('[brain host] unhandled rejection:', reason)
    process.exit(1)
  })
  const handler = createBrainHandler({
    loadLlama: async () => (await import(/* @vite-ignore */ LLAMA_MODULE)) as NodeLlamaLike,
    post: (m) => {
      // The person reads only that it could not start; the reason goes to the log.
      if (m.type === 'error') console.error('[brain host]', m.message)
      parentPort.postMessage(m)
    },
  })
  parentPort.on('message', (e) => { void handler.handle(e?.data) })
}
/* c8 ignore stop */
