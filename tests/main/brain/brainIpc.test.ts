import { describe, it, expect, vi } from 'vitest'
import { registerBrainIpc } from '../../../src/main/brain/ipc'
import type { BrainClient } from '../../../src/main/brain/brainClient'
import { emptyCounters } from '../../../src/shared/brain/protocol'

function setup(over: { enabled?: boolean; installed?: boolean } = {}) {
  const handlers = new Map<string, (e: unknown, a?: unknown) => unknown>()
  const client: BrainClient = {
    status: vi.fn(() => ({ state: 'off' as const, installed: over.installed !== false })),
    installed: vi.fn(async () => over.installed !== false),
    warm: vi.fn(async () => ({ state: 'ready' as const, installed: true })),
    phrase: vi.fn(async () => ''),
    cancel: vi.fn(),
    release: vi.fn(),
  }
  const counters = emptyCounters()
  registerBrainIpc({ handle: (c, l) => { handlers.set(c, l) } }, { client, enabled: () => over.enabled !== false, counters: () => counters })
  return { client, counters, call: (c: string) => handlers.get(c)!({}) }
}

describe('brain IPC', () => {
  it('reports the state with the running counts', async () => {
    const { call, counters } = setup()
    counters.model = 2
    expect(await call('brain:status')).toEqual({ success: true, data: { state: 'off', installed: true, counters: expect.objectContaining({ model: 2 }) } })
  })
  it('warms the brain only when the setting is on and the model is in this copy', async () => {
    const on = setup()
    expect(await on.call('brain:warm')).toMatchObject({ success: true, data: { state: 'off' } })
    expect(on.client.warm).toHaveBeenCalled()
    const off = setup({ enabled: false })
    await off.call('brain:warm')
    expect(off.client.warm).not.toHaveBeenCalled()
    const absent = setup({ installed: false })
    expect(await absent.call('brain:warm')).toMatchObject({ success: true, data: { installed: false } })
    expect(absent.client.warm).not.toHaveBeenCalled()
  })
  it('releases', () => {
    const { call, client } = setup()
    expect(call('brain:release')).toEqual({ success: true, data: true })
    expect(client.release).toHaveBeenCalled()
  })
})
