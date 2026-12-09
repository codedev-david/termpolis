// sweepfollow-r2 R-2 (batch/sweepfollow 3bfb9ef27 N3, on main's design): the conversation ingest's quiet asks the loop
// governor first and the typing gate last, as every code-graph sweep does (sweepPause.ts). The work starts when the last
// wait ends: the governor's wait can run for seconds, so a typing look taken before it is stale by the time the pass
// starts, and the pass would read while the user types again.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const order: string[] = []
vi.mock('../../src/main/loopGovernor', async (orig) => ({
  ...(await orig<typeof import('../../src/main/loopGovernor')>()),
  whenNotShed: vi.fn(async () => { order.push('governor') }),
}))
vi.mock('../../src/main/typingQuiet', async (orig) => ({
  ...(await orig<typeof import('../../src/main/typingQuiet')>()),
  whenTypingQuiet: vi.fn(async () => { order.push('typing') }),
}))

import { configureConversationIngest, getIngestRuntime, resetIngestRuntime } from '../../src/main/ingestRuntime'

beforeEach(() => {
  order.length = 0
  resetIngestRuntime()
})

describe('R-2: the conversation ingest asks the governor first and the typing gate last', () => {
  it('quiet() waits for the governor, then for typing quiet', async () => {
    configureConversationIngest({ userData: 'unused-dir', appVersion: '2.0.0', isLocked: async () => false, paused: () => false, env: {} })
    const rt = getIngestRuntime()
    expect(rt?.legacy).toBe(false)
    await rt!.quiet!()
    expect(order).toEqual(['governor', 'typing'])
  })
})
