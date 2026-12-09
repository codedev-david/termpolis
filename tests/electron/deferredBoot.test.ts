// Window first (1.65.0): the helper processes start once, on the renderer's first signal or on the fallback timer.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createDeferredStart, DEFERRED_START_FALLBACK_MS } from '../../src/main/deferredBoot'

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('deferredBoot: the helpers start after the window', () => {
  it('a signal while the app quits starts nothing and is not used up', () => {
    const log = vi.fn()
    let quitting = true
    const d = createDeferredStart({ log, blocked: () => quitting })
    const fn = vi.fn()
    d.run('the remote bridge', fn)
    expect(d.trigger('load-failed')).toBe(false)
    expect(fn).not.toHaveBeenCalled()
    expect(d.startedBy()).toBeNull()
    expect(log).toHaveBeenCalledWith('[helpers] helper processes not started (load-failed): the app is quitting')
    // The quit called off (macOS keeps running with a new window): the next signal starts them.
    quitting = false
    expect(d.trigger('dom-ready')).toBe(true)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('a guard that throws does not keep the helpers from starting', () => {
    const d = createDeferredStart({ log: () => {}, blocked: () => { throw new Error('boom') } })
    const fn = vi.fn()
    d.run('x', fn)
    expect(d.trigger('dom-ready')).toBe(true)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('queues work until the signal, runs it once and in order, and runs later work at once', () => {
    const log = vi.fn()
    const d = createDeferredStart({ log })
    const order: string[] = []
    d.run('a', () => order.push('a'))
    d.run('b', () => order.push('b'))
    expect(order).toEqual([])
    expect(d.startedBy()).toBeNull()
    expect(d.trigger('dom-ready')).toBe(true)
    expect(order).toEqual(['a', 'b'])
    expect(d.startedBy()).toBe('dom-ready')
    expect(log).toHaveBeenCalledWith('[helpers] helper processes starting (dom-ready)')
    // A second signal (the painted IPC after dom-ready) starts nothing twice.
    expect(d.trigger('painted')).toBe(false)
    expect(order).toEqual(['a', 'b'])
    expect(d.startedBy()).toBe('dom-ready')
    d.run('c', () => order.push('c'))
    expect(order).toEqual(['a', 'b', 'c'])
  })

  it('the fallback starts it when no signal comes, once, and arming twice sets one timer', () => {
    const timers: Array<{ fn: () => void; ms: number; unref: ReturnType<typeof vi.fn> }> = []
    const setTimer = vi.fn((fn: () => void, ms: number) => { const t = { fn, ms, unref: vi.fn() }; timers.push(t); return t })
    const clearTimer = vi.fn()
    const d = createDeferredStart({ setTimer, clearTimer, log: () => {} })
    const fn = vi.fn()
    d.run('x', fn)
    d.arm()
    d.arm(5)
    expect(setTimer).toHaveBeenCalledTimes(1)
    expect(timers[0].ms).toBe(DEFERRED_START_FALLBACK_MS)
    expect(timers[0].unref).toHaveBeenCalled()
    timers[0].fn()
    expect(fn).toHaveBeenCalledTimes(1)
    expect(d.startedBy()).toBe('fallback')
    // The timer fired by itself: nothing to clear, and a late signal or arm does nothing.
    expect(clearTimer).not.toHaveBeenCalled()
    expect(d.trigger('dom-ready')).toBe(false)
    d.arm()
    expect(setTimer).toHaveBeenCalledTimes(1)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('a signal before the fallback clears the timer', () => {
    const handle = { unref: vi.fn() }
    const clearTimer = vi.fn()
    const d = createDeferredStart({ setTimer: () => handle, clearTimer, log: () => {} })
    d.arm(1000)
    d.trigger('load-failed')
    expect(clearTimer).toHaveBeenCalledWith(handle)
    expect(d.startedBy()).toBe('load-failed')
  })

  it('the fallback stays the guarantee with the real timers', () => {
    vi.useFakeTimers()
    const d = createDeferredStart({ log: () => {} })
    const fn = vi.fn()
    d.run('x', fn)
    d.arm()
    vi.advanceTimersByTime(DEFERRED_START_FALLBACK_MS - 1)
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fn).toHaveBeenCalledTimes(1)
    // And a signal clears a real timer.
    const e = createDeferredStart({ log: () => {} })
    e.arm(10)
    e.trigger('renderer-gone')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a helper that throws is logged and the others still start; a log that throws is ignored', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const d = createDeferredStart({ log: () => { throw new Error('log down') } })
    const after = vi.fn()
    d.run('the pty host', () => { throw new Error('no fork') })
    d.run('the memory host', after)
    expect(() => d.trigger('painted')).not.toThrow()
    expect(after).toHaveBeenCalled()
    expect(err).toHaveBeenCalledWith('[helpers] the pty host could not start:', expect.any(Error))
    expect(() => d.run('late', () => { throw new Error('late') })).not.toThrow()
    expect(err).toHaveBeenCalledWith('[helpers] late could not start:', expect.any(Error))
  })

  it('logs to the console by default', () => {
    const out = vi.spyOn(console, 'log').mockImplementation(() => {})
    const d = createDeferredStart()
    d.trigger('no-window')
    expect(out).toHaveBeenCalledWith('[helpers] helper processes starting (no-window)')
  })
})
