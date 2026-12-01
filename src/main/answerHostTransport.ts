// Forking the real answer host. Only index.ts imports this file, so `electron` never reaches a module a utilityProcess
// loads (see procHostTransport.ts for why that matters).
//
// Integration code: exercised in the running app; answerHostClient's orchestration is what the unit suite drives,
// through an injected transport.
/* c8 ignore start */

import { utilityProcess } from 'electron'
import { fileURLToPath } from 'url'
import type { AnswerHostTransport } from './answerHostClient'
import type { AnswerHostReply } from './answerHost'
import { killUtility } from './utilityKill'

/** The bundled host entry, emitted next to the main `index.js` (another electron-vite input). */
export function resolveAnswerHostPath(): string {
  return fileURLToPath(new URL('./answerHost.js', import.meta.url))
}

export function createAnswerHostTransport(hostPath: string = resolveAnswerHostPath()): AnswerHostTransport {
  const child = utilityProcess.fork(hostPath, [], { serviceName: 'termpolis-answers' })
  return {
    postMessage: (msg) => child.postMessage(msg),
    onMessage: (cb) => { child.on('message', (m: AnswerHostReply) => cb(m)) },
    onExit: (cb) => { child.on('exit', (code: number) => cb(code)) },
    kill: () => killUtility(child),
  }
}
/* c8 ignore stop */
