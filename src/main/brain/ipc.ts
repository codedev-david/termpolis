// IPC for the on-device answerer: the window asks for its state, warms it when the ask box opens, and releases it when
// the world closes. Answers do not come through here (they come back from `world:ask`, which asks this brain itself).

import { ok } from '../ipcResult'
import type { BrainCounters, BrainStatus } from '../../shared/brain/protocol'
import type { BrainClient } from './brainClient'

export interface BrainIpcMain {
  handle(channel: string, listener: (event: unknown, args?: unknown) => unknown): void
}

export interface BrainIpcDeps {
  client: BrainClient
  /** The "Answer on this computer" setting: warming does nothing while it is off. */
  enabled(): boolean
  /** The running counts of how questions were answered, shown beside the state. */
  counters(): BrainCounters
}

export function registerBrainIpc(ipc: BrainIpcMain, deps: BrainIpcDeps): void {
  const { client } = deps
  const status = (): BrainStatus => ({ ...client.status(), counters: { ...deps.counters() } })
  ipc.handle('brain:status', async () => {
    await client.installed()
    return ok(status())
  })
  ipc.handle('brain:warm', async () => {
    if (!deps.enabled() || !(await client.installed())) return ok(status())
    await client.warm()
    return ok(status())
  })
  ipc.handle('brain:release', () => {
    client.release()
    return ok(true)
  })
}
