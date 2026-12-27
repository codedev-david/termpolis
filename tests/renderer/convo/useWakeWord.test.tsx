import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

const cap = vi.hoisted(() => ({ opens: 0, closes: 0, ok: true, send: null as null | ((f: Int16Array) => void), lost: null as null | (() => void) }))
vi.mock('../../../src/renderer/src/lib/convo/wakeCapture', () => ({
  createWakeCapture: (d: { send: (f: Int16Array) => void; onLost: () => void }) => {
    cap.send = d.send
    cap.lost = d.onLost
    return {
      open: () => { cap.opens++; return Promise.resolve(cap.ok) },
      close: () => { cap.closes++ },
      isOpen: () => false
    }
  }
}))

import { useWakeWord } from '../../../src/renderer/src/hooks/useWakeWord'
import { WAKE_WORD_EVENT } from '../../../src/renderer/src/components/World/worldOpen'

const w = window as unknown as { termpolis: Record<string, unknown>; windowControls?: Record<string, unknown> }
const settle = async (): Promise<void> => { await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() }) }

describe('useWakeWord', () => {
  let detected: (() => void) | null
  let shown: ((v: boolean) => void) | null
  let wakeStop: ReturnType<typeof vi.fn>
  let wakeFrame: ReturnType<typeof vi.fn>
  const setting = (on: unknown, success = true) => {
    w.termpolis.worldSettingsGet = vi.fn(() => Promise.resolve(success ? { success: true, data: { worldWakeWord: on } } : { success: false, error: 'x' }))
  }
  beforeEach(() => {
    cap.opens = 0; cap.closes = 0; cap.ok = true
    detected = null; shown = null
    wakeStop = vi.fn(); wakeFrame = vi.fn()
    w.termpolis = {
      wakeStop, wakeFrame,
      onWakeDetected: (cb: () => void) => { detected = cb; return () => { detected = null } }
    }
    w.windowControls = { onShown: (cb: (v: boolean) => void) => { shown = cb; return () => { shown = null } } }
    setting(true)
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  })
  afterEach(() => { delete w.windowControls })

  it('NEVER opens the microphone while the setting is off', async () => {
    setting(false)
    const { result } = renderHook(() => useWakeWord({ allowed: true, convoIdle: true, onWake: vi.fn() }))
    await settle()
    expect(cap.opens).toBe(0)
    expect(result.current.listening).toBe(false)
  })
  it('only a literal true turns it on', async () => {
    setting('yes')
    renderHook(() => useWakeWord({ allowed: true, convoIdle: true, onWake: vi.fn() }))
    await settle()
    expect(cap.opens).toBe(0)
  })
  it('stays closed when the settings cannot be read, or the call is missing, or it throws', async () => {
    setting(true, false)
    const a = renderHook(() => useWakeWord({ allowed: true, convoIdle: true, onWake: vi.fn() }))
    await settle()
    expect(cap.opens).toBe(0)
    a.unmount()
    w.termpolis.worldSettingsGet = vi.fn(() => Promise.reject(new Error('x')))
    renderHook(() => useWakeWord({ allowed: true, convoIdle: true, onWake: vi.fn() }))
    await settle()
    delete w.termpolis.worldSettingsGet
    renderHook(() => useWakeWord({ allowed: true, convoIdle: true, onWake: vi.fn() }))
    await settle()
    expect(cap.opens).toBe(0)
  })
  it('stays closed when no map is in view or a conversation is under way', async () => {
    const a = renderHook(() => useWakeWord({ allowed: false, convoIdle: true, onWake: vi.fn() }))
    const b = renderHook(() => useWakeWord({ allowed: true, convoIdle: false, onWake: vi.fn() }))
    await settle()
    expect(cap.opens).toBe(0)
    a.unmount(); b.unmount()
  })
  it('opens with the setting on, shows the light and follows a detection', async () => {
    const onWake = vi.fn()
    const { result } = renderHook(() => useWakeWord({ allowed: true, convoIdle: true, onWake }))
    await settle()
    expect(cap.opens).toBe(1)
    expect(result.current.listening).toBe(true)
    cap.send?.(new Int16Array(4))
    expect(wakeFrame).toHaveBeenCalledTimes(1)
    act(() => detected?.())
    expect(onWake).toHaveBeenCalledTimes(1)
  })
  it('no light when the microphone could not be opened', async () => {
    cap.ok = false
    const { result } = renderHook(() => useWakeWord({ allowed: true, convoIdle: true, onWake: vi.fn() }))
    await settle()
    expect(result.current.listening).toBe(false)
  })
  it('closes when the setting is turned off in Settings, and opens when turned on', async () => {
    setting(false)
    const { result } = renderHook(() => useWakeWord({ allowed: true, convoIdle: true, onWake: vi.fn() }))
    await settle()
    act(() => { window.dispatchEvent(new CustomEvent(WAKE_WORD_EVENT, { detail: true })) })
    await settle()
    expect(cap.opens).toBe(1)
    expect(result.current.listening).toBe(true)
    act(() => { window.dispatchEvent(new CustomEvent(WAKE_WORD_EVENT, { detail: false })) })
    await settle()
    expect(cap.closes).toBe(1)
    expect(wakeStop).toHaveBeenCalled()
    expect(result.current.listening).toBe(false)
  })
  it('closes when the window is hidden, minimised or locked, and reopens when it can be seen', async () => {
    const { result } = renderHook(() => useWakeWord({ allowed: true, convoIdle: true, onWake: vi.fn() }))
    await settle()
    act(() => shown?.(false))
    expect(cap.closes).toBe(1)
    expect(result.current.listening).toBe(false)
    act(() => shown?.(true))
    await settle()
    expect(cap.opens).toBe(2)
  })
  it('closes when the page is hidden', async () => {
    renderHook(() => useWakeWord({ allowed: true, convoIdle: true, onWake: vi.fn() }))
    await settle()
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(cap.closes).toBe(1)
  })
  it('closes when a conversation starts, and when the map closes (unmount)', async () => {
    const { rerender, unmount } = renderHook((p: { idle: boolean }) => useWakeWord({ allowed: true, convoIdle: p.idle, onWake: vi.fn() }), { initialProps: { idle: true } })
    await settle()
    rerender({ idle: false })
    expect(cap.closes).toBe(1)
    rerender({ idle: true })
    await settle()
    expect(cap.opens).toBe(2)
    unmount()
    expect(cap.closes).toBe(2)
    expect(wakeStop).toHaveBeenCalled()
  })
  it('a microphone that is unplugged turns the light off, and it listens again on what is there next', async () => {
    vi.useFakeTimers()
    const devices = new EventTarget()
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: devices })
    try {
      const { result, unmount } = renderHook(() => useWakeWord({ allowed: true, convoIdle: true, onWake: vi.fn() }))
      await settle()
      expect(result.current.listening).toBe(true)
      cap.ok = false
      act(() => cap.lost?.())
      expect(result.current.listening).toBe(false)
      // Another microphone may be there already: one more try, not a loop.
      act(() => { vi.advanceTimersByTime(60_000) })
      await settle()
      expect(cap.opens).toBe(2)
      expect(result.current.listening).toBe(false)
      cap.ok = true
      act(() => { devices.dispatchEvent(new Event('devicechange')) })
      await settle()
      expect(cap.opens).toBe(3)
      expect(result.current.listening).toBe(true)
      act(() => cap.lost?.())
      unmount()
      devices.dispatchEvent(new Event('devicechange'))
      vi.advanceTimersByTime(60_000)
      expect(cap.opens).toBe(3)
    } finally {
      vi.useRealTimers()
      delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices
    }
  })
  it('with two maps open, only one holds the microphone', async () => {
    const a = renderHook(() => useWakeWord({ allowed: true, convoIdle: true, onWake: vi.fn() }))
    await settle()
    const b = renderHook(() => useWakeWord({ allowed: true, convoIdle: true, onWake: vi.fn() }))
    await settle()
    expect(cap.opens).toBe(1)
    expect(b.result.current.listening).toBe(false)
    a.unmount(); b.unmount()
  })
  it('works without the optional bridges', async () => {
    w.termpolis = { worldSettingsGet: () => Promise.resolve({ success: true, data: { worldWakeWord: true } }) }
    delete w.windowControls
    const { result, unmount } = renderHook(() => useWakeWord({ allowed: true, convoIdle: true, onWake: vi.fn() }))
    await settle()
    expect(result.current.listening).toBe(true)
    cap.send?.(new Int16Array(4))
    unmount()
  })
})
