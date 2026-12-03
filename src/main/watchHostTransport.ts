// Forking the real git watch host. Only index.ts imports this file, so `electron` never reaches a module a
// utilityProcess loads (see procHostTransport.ts for why that matters).
//
// Integration code: exercised in the running app; watchClient's orchestration is what the unit suite drives, through
// an injected transport.
//
// CONSOLIDATION (after SHELLFLAKE wip/of6g-m lands): this is the fourth copy of the same dozen lines (proc, answer,
// world). A shared `forkUtilityTransport(entry, serviceName, args)` would serve all four; it is not made here because
// procHostTransport.ts is SHELLFLAKE's to change until it lands.
/* c8 ignore start */

import { utilityProcess } from 'electron'
import { fileURLToPath } from 'url'
import type { WatchHostTransport } from './watchClient'
import type { WatchHostReply } from './watchHost'
import { WATCH_RECORD_ARG } from './watchHostFlags'
import { killUtility } from './utilityKill'

/** The bundled host entry, emitted next to the main `index.js` (another electron-vite input). */
export function resolveWatchHostPath(): string {
  return fileURLToPath(new URL('./watchHost.js', import.meta.url))
}

/** `record`: turn the host's e2e recorder on (index.ts passes it only under NODE_ENV=test in an unpackaged build). */
export function createWatchHostTransport(opts: { record?: boolean } = {}, hostPath: string = resolveWatchHostPath()): WatchHostTransport {
  const child = utilityProcess.fork(hostPath, opts.record ? [WATCH_RECORD_ARG] : [], { serviceName: 'termpolis-watch' })
  return {
    postMessage: (msg) => child.postMessage(msg),
    onMessage: (cb) => { child.on('message', (m: WatchHostReply) => cb(m)) },
    onExit: (cb) => { child.on('exit', (code: number) => cb(code)) },
    kill: () => killUtility(child),
  }
}
/* c8 ignore stop */
