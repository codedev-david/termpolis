// Forking the real brain host. Only index.ts imports this file, so `electron` never reaches a module a utilityProcess
// loads. Integration code: brainClient's logic is what the unit suite drives, through an injected transport.
//
// Not lowered in priority: someone is waiting on this host's answer.
/* c8 ignore start */

import { utilityProcess } from 'electron'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import type { BrainHostOut } from '../../shared/brain/protocol'
import { killUtility } from '../utilityKill'
import type { BrainTransport } from './brainClient'

/** The bundled host entry, emitted next to the main `index.js` (another electron-vite input). */
export function resolveBrainHostPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), 'llamaHost.js')
}

export function createBrainTransport(hostPath: string = resolveBrainHostPath()): BrainTransport {
  const child = utilityProcess.fork(hostPath, [], { serviceName: 'termpolis-brain' })
  return {
    postMessage: (msg) => child.postMessage(msg),
    onMessage: (cb) => { child.on('message', (m: BrainHostOut) => cb(m)) },
    onExit: (cb) => { child.on('exit', (code: number) => cb(code)) },
    kill: () => killUtility(child),
  }
}
/* c8 ignore stop */
