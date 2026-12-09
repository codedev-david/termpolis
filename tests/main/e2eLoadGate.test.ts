import { afterEach, describe, expect, it, vi } from 'vitest'
import { E2E_HOLD_FALLBACK_MS, E2E_LOAD_GLOBAL, installE2eLoadGate, loadWhenE2eReleased, resetE2eLoadGate } from '../../src/main/e2eLoadGate'

const ON = { NODE_ENV: 'test', TERMPOLIS_E2E_HOLD_LOAD: '1' }
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

afterEach(() => resetE2eLoadGate())

describe('e2eLoadGate', () => {
  it.each([
    ['switch off', { NODE_ENV: 'test' }],
    ['not a test run', { NODE_ENV: 'production', TERMPOLIS_E2E_HOLD_LOAD: '1' }],
    ['switch not 1', { NODE_ENV: 'test', TERMPOLIS_E2E_HOLD_LOAD: 'true' }],
  ])('loads at once and installs nothing: %s', (_label, env) => {
    const host: Record<string, unknown> = {}
    const timer = vi.fn()
    installE2eLoadGate(env, host, timer)
    const load = vi.fn()
    loadWhenE2eReleased({}, load)
    expect(load).toHaveBeenCalledTimes(1)
    expect(host[E2E_LOAD_GLOBAL]).toBeUndefined()
    expect(timer).not.toHaveBeenCalled()
  })

  it('with the switch on, holds the load until the spec releases the latch, which reports that it was reached', async () => {
    const host: Record<string, unknown> = {}
    const unref = vi.fn()
    const timer = vi.fn(() => ({ unref }))
    installE2eLoadGate(ON, host, timer)
    expect(timer).toHaveBeenCalledWith(expect.any(Function), E2E_HOLD_FALLBACK_MS)
    expect(unref).toHaveBeenCalled()
    const load = vi.fn()
    loadWhenE2eReleased({ isDestroyed: () => false }, load)
    await flush()
    expect(load).not.toHaveBeenCalled()
    expect((host[E2E_LOAD_GLOBAL] as () => boolean)()).toBe(true)
    await flush()
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('a release sent before the window exists still lets its load through at once', async () => {
    const host: Record<string, unknown> = {}
    installE2eLoadGate(ON, host, vi.fn())
    ;(host[E2E_LOAD_GLOBAL] as () => boolean)()
    const load = vi.fn()
    loadWhenE2eReleased({}, load)
    await flush()
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('loads after the fallback when nothing releases it', async () => {
    let fire: (() => void) | undefined
    installE2eLoadGate(ON, {}, (fn) => { fire = fn; return undefined })
    const load = vi.fn()
    loadWhenE2eReleased({}, load)
    await flush()
    expect(load).not.toHaveBeenCalled()
    fire?.()
    await flush()
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('never loads into a window closed while it was held', async () => {
    const host: Record<string, unknown> = {}
    installE2eLoadGate(ON, host, vi.fn())
    const load = vi.fn()
    loadWhenE2eReleased({ isDestroyed: () => true }, load)
    ;(host[E2E_LOAD_GLOBAL] as () => boolean)()
    await flush()
    expect(load).not.toHaveBeenCalled()
  })

  it('installs once: a second call keeps the first latch', async () => {
    const first: Record<string, unknown> = {}
    const second: Record<string, unknown> = {}
    installE2eLoadGate(ON, first, vi.fn())
    installE2eLoadGate(ON, second, vi.fn())
    expect(second[E2E_LOAD_GLOBAL]).toBeUndefined()
    const load = vi.fn()
    loadWhenE2eReleased({}, load)
    ;(first[E2E_LOAD_GLOBAL] as () => boolean)()
    await flush()
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('defaults to process.env, globalThis and setTimeout, and is off in a unit run', () => {
    installE2eLoadGate()
    expect((globalThis as Record<string, unknown>)[E2E_LOAD_GLOBAL]).toBeUndefined()
    const load = vi.fn()
    loadWhenE2eReleased({}, load)
    expect(load).toHaveBeenCalledTimes(1)
  })
})
