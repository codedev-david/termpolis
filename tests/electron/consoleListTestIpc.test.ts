import { describe, it, expect, vi } from 'vitest'

// The default reader is terminalManager's: watched here, never a real console read.
const h = vi.hoisted(() => ({ terminalConsoleList: vi.fn(async (_id: string) => ({ list: [4242, 77], own: 1 })) }))
vi.mock('../../src/main/terminalManager', () => ({ terminalConsoleList: h.terminalConsoleList }))

const { registerConsoleListTestIpc, consoleListTestEnabled, CONSOLE_LIST_TEST_CHANNEL, CONSOLE_LIST_TEST_SWITCH } = await import(
  '../../src/main/consoleListTestIpc'
)

type Handler = (e: unknown, arg?: { id?: unknown }) => Promise<unknown>

function fakeIpc(): { handle: ReturnType<typeof vi.fn>; handlerOf: (channel: string) => Handler } {
  const handlers = new Map<string, Handler>()
  const handle = vi.fn((channel: string, fn: Handler) => {
    handlers.set(channel, fn)
  })
  return { handle, handlerOf: (channel) => handlers.get(channel)! }
}

describe('the e2e console-list channel (SHELLFLAKE :425): inert test infrastructure', () => {
  it('is on only when the run is a test run AND the e2e switch asks for it', () => {
    expect(CONSOLE_LIST_TEST_SWITCH).toBe('TERMPOLIS_TEST_CONSOLE_LIST')
    expect(consoleListTestEnabled({ NODE_ENV: 'test', TERMPOLIS_TEST_CONSOLE_LIST: '1' })).toBe(true)
    // Either one missing, or set to anything but its exact value, and it stays off.
    expect(consoleListTestEnabled({ NODE_ENV: 'test' })).toBe(false)
    expect(consoleListTestEnabled({ TERMPOLIS_TEST_CONSOLE_LIST: '1' })).toBe(false)
    expect(consoleListTestEnabled({ NODE_ENV: 'production', TERMPOLIS_TEST_CONSOLE_LIST: '1' })).toBe(false)
    expect(consoleListTestEnabled({ NODE_ENV: 'test', TERMPOLIS_TEST_CONSOLE_LIST: 'true' })).toBe(false)
    expect(consoleListTestEnabled({})).toBe(false)
  })

  it('registers nothing when either switch is unset, so an installed Termpolis has no such channel', () => {
    for (const env of [{}, { NODE_ENV: 'test' }, { TERMPOLIS_TEST_CONSOLE_LIST: '1' }, { NODE_ENV: 'production', TERMPOLIS_TEST_CONSOLE_LIST: '1' }]) {
      const ipc = fakeIpc()
      const read = vi.fn()
      expect(registerConsoleListTestIpc(ipc, env, read)).toBe(false)
      expect(ipc.handle).not.toHaveBeenCalled()
      expect(read).not.toHaveBeenCalled()
    }
    expect(h.terminalConsoleList).not.toHaveBeenCalled()
  })

  it('in a test run that asks for it, answers the terminal\'s console list (pids only) in the IPC envelope', async () => {
    const ipc = fakeIpc()
    const read = vi.fn(async (_id: string) => ({ list: [10, 11], own: 1 }))
    expect(registerConsoleListTestIpc(ipc, { NODE_ENV: 'test', TERMPOLIS_TEST_CONSOLE_LIST: '1' }, read)).toBe(true)
    expect(ipc.handle).toHaveBeenCalledWith(CONSOLE_LIST_TEST_CHANNEL, expect.any(Function))
    expect(CONSOLE_LIST_TEST_CHANNEL).toBe('test:console-list')
    const handler = ipc.handlerOf(CONSOLE_LIST_TEST_CHANNEL)
    expect(await handler({}, { id: 't1' })).toEqual({ success: true, data: { list: [10, 11], own: 1 } })
    expect(read).toHaveBeenCalledWith('t1')
  })

  it('refuses a missing or bad terminal id without reading anything', async () => {
    const ipc = fakeIpc()
    const read = vi.fn()
    registerConsoleListTestIpc(ipc, { NODE_ENV: 'test', TERMPOLIS_TEST_CONSOLE_LIST: '1' }, read)
    const handler = ipc.handlerOf(CONSOLE_LIST_TEST_CHANNEL)
    expect(await handler({})).toEqual({ success: false, error: 'Invalid terminal id' })
    expect(await handler({}, { id: '' })).toEqual({ success: false, error: 'Invalid terminal id' })
    expect(await handler({}, { id: 7 })).toEqual({ success: false, error: 'Invalid terminal id' })
    expect(read).not.toHaveBeenCalled()
  })

  it('answers null when the read fails, never a list', async () => {
    const ipc = fakeIpc()
    registerConsoleListTestIpc(ipc, { NODE_ENV: 'test', TERMPOLIS_TEST_CONSOLE_LIST: '1' }, vi.fn(async () => { throw new Error('helper down') }))
    expect(await ipc.handlerOf(CONSOLE_LIST_TEST_CHANNEL)({}, { id: 't1' })).toEqual({ success: true, data: null })
  })

  it('reads through terminalManager by default', async () => {
    const ipc = fakeIpc()
    registerConsoleListTestIpc(ipc, { NODE_ENV: 'test', TERMPOLIS_TEST_CONSOLE_LIST: '1' })
    expect(await ipc.handlerOf(CONSOLE_LIST_TEST_CHANNEL)({}, { id: 't2' })).toEqual({ success: true, data: { list: [4242, 77], own: 1 } })
    expect(h.terminalConsoleList).toHaveBeenCalledWith('t2')
  })
})
