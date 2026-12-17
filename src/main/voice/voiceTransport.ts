// Forking the real voice host. Only index.ts imports this file, so `electron` never reaches a module a utilityProcess
// loads (see answerHostTransport.ts). Integration code: voiceClient's logic is what the unit suite drives, through an
// injected transport.
//
// Not lowered in priority: someone is waiting on this host's speech (hostPriority.ts is for background hosts).
/* c8 ignore start */

import { utilityProcess } from 'electron'
import { fileURLToPath } from 'url'
import type { VoiceHostOut } from '../../shared/voice/protocol'
import { killUtility } from '../utilityKill'
import type { VoiceTransport } from './voiceClient'

/** The bundled host entry, emitted next to the main `index.js` (another electron-vite input). */
export function resolveVoiceHostPath(): string {
  return fileURLToPath(new URL('./voiceHost.js', import.meta.url))
}

export function createVoiceTransport(hostPath: string = resolveVoiceHostPath()): VoiceTransport {
  const child = utilityProcess.fork(hostPath, [], { serviceName: 'termpolis-voice' })
  return {
    postMessage: (msg) => child.postMessage(msg),
    onMessage: (cb) => { child.on('message', (m: VoiceHostOut) => cb(m)) },
    onExit: (cb) => { child.on('exit', (code: number) => cb(code)) },
    kill: () => killUtility(child),
  }
}
/* c8 ignore stop */
