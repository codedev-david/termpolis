// The git watch host, run in the test's own process: the REAL host handler (watchHost.ts createWatchHostHandler, so
// the real registry and scoped watches over whatever `fs` the test has mocked) behind a transport that hands each
// message straight across. For suites that drive index.ts's git:watch / git:unwatch end to end:
//   vi.mock('../../src/main/watchHostTransport', async () => {
//     const { createInProcessWatchHostTransport } = await import('../helpers/fakeWatchHost')
//     return { createWatchHostTransport: () => createInProcessWatchHostTransport() }
//   })
// Synchronous on purpose: these suites assert which OS watches git:watch opened and git:unwatch did not close, and a
// hop per message would make that depend on how many turns the IPC wrapper happens to take. The client's handling of
// a host that is late, dead or failing is watchClient.test.ts's.
import { createWatchHostHandler, type WatchHostReply, type WatchHostRequest } from '../../src/main/watchHost'
import type { WatchHostTransport } from '../../src/main/watchClient'

export function createInProcessWatchHostTransport(): WatchHostTransport {
  let onMsg: ((m: WatchHostReply) => void) | null = null
  let dead = false
  const handler = createWatchHostHandler({ post: (m) => { if (!dead) onMsg?.(m) } })
  return {
    postMessage: (msg: WatchHostRequest) => { if (!dead) handler.handle(msg) },
    onMessage: (cb) => {
      onMsg = cb
      cb({ kind: 'ready', bootMs: 0, rss: 0 })
    },
    onExit: () => {},
    kill: () => {
      if (dead) return
      try { handler.registry.closeAll() } catch { /* gone */ }
      dead = true
    },
  }
}
