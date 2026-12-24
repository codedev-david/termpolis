// A conversation file is read whole, and what the read leaves behind is only cleaned away when V8 next needs the room, which
// can be minutes later. If the computer runs out of memory meanwhile, that garbage is on the disk by then: the main process
// stood still 5.6 s to read it back (Windows, 2026-12-23). So a pass that leaves a lot behind is cleaned up after at once.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { promises as fsp } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { tidyAfter, requestCleanUp, TIDY_GROWTH_BYTES } from '../../src/main/heapTidy'
import { configureConversationIngest, resetIngestRuntime } from '../../src/main/ingestRuntime'
import { runConversationIngest } from '../../src/main/conversationIngest'

const MB = 1024 * 1024
/** A heap that stands at `sizes`, one after the other. */
const heap = (...sizes: number[]) => () => (sizes.length > 1 ? sizes.shift() as number : sizes[0])

describe('tidyAfter', () => {
  it('cleans up once after work that left a lot behind, and gives its result', async () => {
    const order: string[] = []
    const cleanUp = vi.fn(async () => { order.push('clean') })
    const log = vi.fn()
    const got = await tidyAfter(async () => { order.push('work'); return 7 }, {
      heapUsed: heap(20 * MB, 20 * MB + TIDY_GROWTH_BYTES, 21 * MB), cleanUp, quiet: async () => { order.push('quiet') }, log,
    })
    expect(got).toBe(7)
    expect(order).toEqual(['work', 'quiet', 'clean'])
    expect(log.mock.calls[0][0]).toMatch(/68 -> 21 MB/)
  })

  it('leaves the heap alone after work that left little', async () => {
    const cleanUp = vi.fn(async () => undefined)
    await tidyAfter(async () => 1, { heapUsed: heap(20 * MB, 20 * MB + TIDY_GROWTH_BYTES - 1), cleanUp })
    expect(cleanUp).not.toHaveBeenCalled()
  })

  it('does not hold up an app that is quitting', async () => {
    const cleanUp = vi.fn(async () => undefined)
    await tidyAfter(async () => 1, { heapUsed: heap(0, 500 * MB), cleanUp, stopped: () => true })
    expect(cleanUp).not.toHaveBeenCalled()
  })

  it('keeps the result when the clean-up fails, and the error when the work does', async () => {
    const cleanUp = vi.fn(async () => { throw new Error('no clean-up here') })
    await expect(tidyAfter(async () => 1, { heapUsed: heap(0, 500 * MB), cleanUp })).resolves.toBe(1)
    await expect(tidyAfter(async () => { throw new Error('work') }, { heapUsed: heap(0, 500 * MB), cleanUp })).rejects.toThrow('work')
  })

  it('requestCleanUp really asks this V8 for one', async () => {
    let gone = false
    const registry = new FinalizationRegistry(() => { gone = true })
    ;(() => { registry.register({ big: new Array(1000).fill(1) }, 0) })()
    await new Promise((r) => setTimeout(r, 0))
    await requestCleanUp()
    await vi.waitFor(() => expect(gone).toBe(true), { timeout: 5_000 })
  })
})

describe('a conversation pass', () => {
  let dir = ''
  beforeEach(async () => { dir = await fsp.mkdtemp(join(tmpdir(), 'tidy-')) })
  afterEach(async () => { resetIngestRuntime(); vi.restoreAllMocks(); await fsp.rm(dir, { recursive: true, force: true }) })

  const pass = async (env: NodeJS.ProcessEnv): Promise<number> => {
    let at = 0
    const used = vi.spyOn(process, 'memoryUsage').mockImplementation((() => ({ heapUsed: (at++ ? 500 : 20) * MB })) as never)
    configureConversationIngest({ userData: dir, appVersion: '2.0.0', isLocked: async () => false, env })
    const said = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    await runConversationIngest({ write: async () => ({}) }, { roots: { claude: dir }, sources: ['claude'] })
    used.mockRestore()
    return said.mock.calls.filter((c) => /cleaned up/.test(String(c[0]))).length
  }

  it('is cleaned up after', async () => { expect(await pass({})).toBe(1) })
  it('is not under the kill switch', async () => { expect(await pass({ TERMPOLIS_INGEST_FAST: 'off' })).toBe(0) })
})
