// 1.65.1: the native launch splash over a held launch's empty window (src/main/launchSplash.ts), driven through a
// stand-in for the Windows module so every path runs on any platform.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  showLaunchSplash, LOADING_TEXT, NOTE_TEXT, RESIZE_SETTLE_MS,
  type SplashNative, type SplashWindow, type LaunchSplashDeps, type PhysicalBounds,
} from '../../src/main/launchSplash'
import { LOADING_COLOR_HI, LOADING_COLOR_LO, NOTE_COLOR, PULSE_MS, splashLayout, type Bitmap } from '../../src/main/launchSplashFrame'
import * as page from '../../src/renderer/src/lib/bootSplash'

function fakeNative(over: Partial<SplashNative> = {}) {
  const calls = { show: [] as unknown[][], text: [] as unknown[][], close: 0 }
  const native: SplashNative = {
    show: vi.fn((...a: unknown[]) => { calls.show.push(a); return true }),
    text: vi.fn((...a: unknown[]) => { calls.text.push(a); return true }),
    close: vi.fn(() => { calls.close++; return true }),
    ...over,
  }
  return { native, calls }
}

function fakeWindow(destroyed = false) {
  const listeners = new Map<string, Set<() => void>>()
  const win: SplashWindow & { fire(ev: 'move' | 'resize'): void; count(): number } = {
    getNativeWindowHandle: () => Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]),
    isDestroyed: () => destroyed,
    on: (ev, fn) => { if (!listeners.has(ev)) listeners.set(ev, new Set()); listeners.get(ev)!.add(fn); return win },
    removeListener: (ev, fn) => { listeners.get(ev)?.delete(fn); return win },
    fire: (ev) => { for (const fn of [...(listeners.get(ev) ?? [])]) fn() },
    count: () => [...listeners.values()].reduce((n, s) => n + s.size, 0),
  }
  return win
}

function fakeTimers() {
  let seq = 0
  const timers = new Map<number, () => void>()
  return {
    setTimer: (fn: () => void) => { const id = ++seq; timers.set(id, fn); return id },
    clearTimer: (t: unknown) => { timers.delete(t as number) },
    runAll: () => { for (const [id, fn] of [...timers]) { timers.delete(id); fn() } },
    pending: () => timers.size,
  }
}

const solid = (w: number, h: number): Bitmap => ({ width: w, height: h, data: new Uint8Array(w * h * 4).fill(255) })

function setup(opts: { bounds?: PhysicalBounds; native?: Partial<SplashNative>; reducedMotion?: boolean; destroyed?: boolean; dpi?: number; noNative?: boolean } = {}) {
  const { native, calls } = fakeNative(opts.native)
  const win = fakeWindow(opts.destroyed)
  const timers = fakeTimers()
  let bounds: PhysicalBounds = opts.bounds ?? { x: 10.4, y: 20.6, width: 192, height: 108 }
  let dpi = opts.dpi ?? 1
  const image = vi.fn((_which: 'mark' | 'tag', w: number, h: number) => solid(Math.max(1, w), Math.max(1, h)))
  const log = vi.fn()
  const deps: LaunchSplashDeps = {
    native: () => (opts.noNative ? null : native),
    window: win,
    bounds: () => bounds,
    scaleFactor: () => dpi,
    image,
    reducedMotion: () => opts.reducedMotion ?? false,
    now: () => 0,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    log,
  }
  return {
    deps, native, calls, win, timers, image, log,
    setBounds: (b: PhysicalBounds) => { bounds = b },
    setDpi: (d: number) => { dpi = d },
  }
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(50_000) })
afterEach(() => { vi.useRealTimers() })

describe('showLaunchSplash', () => {
  it("has the page splash's lines word for word", () => {
    expect(LOADING_TEXT).toBe(page.LOADING_TEXT)
    expect(NOTE_TEXT).toBe(page.NOTE_TEXT)
    expect(PULSE_MS).toBe(page.PULSE_MS)
  })

  it('draws the whole window: the picture at its physical size, both lines, and the pulse', () => {
    const t = setup()
    const s = showLaunchSplash(t.deps)!
    expect(s).not.toBeNull()
    expect(s.pulseStartedAt).toBe(50_000)
    expect(t.calls.show).toHaveLength(1)
    const [handle, x, y, w, h, bgra] = t.calls.show[0] as [Buffer, number, number, number, number, Buffer]
    expect([...handle]).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect([x, y, w, h]).toEqual([10, 21, 192, 108])
    expect(bgra.length).toBe(192 * 108 * 4)
    const L = splashLayout(192, 108, 1)
    expect(t.calls.text[0]).toEqual([0, LOADING_TEXT, 0, Math.round(L.loading.y), 192, Math.round(L.loading.y + L.loading.h),
      L.loadingFontPx, L.loadingSpacingPx, LOADING_COLOR_HI, LOADING_COLOR_LO, PULSE_MS, 0])
    expect(t.calls.text[1]).toEqual([1, NOTE_TEXT, Math.round(L.noteSide), 0, 192 - Math.round(L.noteSide), Math.round(L.noteBottom),
      L.noteFontPx, 0, NOTE_COLOR, NOTE_COLOR, 0, 2])
    expect(t.image).toHaveBeenCalledWith('mark', Math.round(L.mark.w), Math.round(L.mark.h))
    expect(t.image).toHaveBeenCalledWith('tag', Math.round(L.tag.w), Math.round(L.tag.h))
    expect(t.log).toHaveBeenCalledWith('[startup] launch splash drawn in 0ms (192x108@1)')
    expect(t.win.count()).toBe(2)
  })

  it('holds the loading line still when the person asked for less motion', () => {
    const t = setup({ reducedMotion: true })
    showLaunchSplash(t.deps)
    expect(t.calls.text[0][10]).toBe(0)
  })

  it('a display that reports no scale counts as 1', () => {
    const t = setup({ dpi: 0 })
    showLaunchSplash(t.deps)
    expect(t.log).toHaveBeenCalledWith('[startup] launch splash drawn in 0ms (192x108@1)')
    t.win.fire('move')
    expect(t.calls.show).toHaveLength(2)
    expect(t.timers.pending()).toBe(0)
  })

  it('still draws with no images (the card without its lettering)', () => {
    const t = setup()
    t.image.mockReturnValue(null as unknown as Bitmap)
    expect(showLaunchSplash(t.deps)).not.toBeNull()
  })

  it('is not shown without a module, or over a window already gone', () => {
    expect(showLaunchSplash(setup({ noNative: true }).deps)).toBeNull()
    const t = setup({ destroyed: true })
    expect(showLaunchSplash(t.deps)).toBeNull()
    expect(t.calls.show).toHaveLength(0)
  })

  it('a window with no size: nothing shown, and the module told to close', () => {
    const t = setup({ bounds: { x: 0, y: 0, width: 0, height: 100 } })
    expect(showLaunchSplash(t.deps)).toBeNull()
    expect(t.calls.show).toHaveLength(0)
    expect(t.calls.close).toBe(1)
    expect(t.win.count()).toBe(0)
  })

  it('a module that could not show it: null, closed, nothing followed', () => {
    const t = setup({ native: { show: vi.fn(() => false) } })
    expect(showLaunchSplash(t.deps)).toBeNull()
    expect(t.calls.close).toBe(1)
    expect(t.win.count()).toBe(0)
  })

  it('a module that throws: logged, null, and a close that throws too is swallowed', () => {
    const t = setup({ native: { show: vi.fn(() => { throw new Error('boom') }), close: vi.fn(() => { throw new Error('gone') }) } })
    expect(showLaunchSplash(t.deps)).toBeNull()
    expect(t.log).toHaveBeenCalledWith('[startup] launch splash failed: boom')
    const u = setup({ native: { text: vi.fn(() => { throw 'odd' }) } })
    expect(showLaunchSplash(u.deps)).toBeNull()
    expect(u.log).toHaveBeenCalledWith('[startup] launch splash failed: odd')
  })

  it('a move at the same size shows the same picture at the new place, with nothing recomposed', () => {
    const t = setup()
    showLaunchSplash(t.deps)
    const first = t.calls.show[0][5]
    t.image.mockClear()
    t.setBounds({ x: 300, y: 400, width: 192, height: 108 })
    t.win.fire('move')
    expect(t.calls.show).toHaveLength(2)
    expect(t.calls.show[1].slice(1, 5)).toEqual([300, 400, 192, 108])
    expect(t.calls.show[1][5]).toBe(first)
    expect(t.image).not.toHaveBeenCalled()
    expect(t.timers.pending()).toBe(0)
  })

  it('a resize is drawn again once, after the window stops changing', () => {
    const t = setup()
    showLaunchSplash(t.deps)
    t.setBounds({ x: 0, y: 0, width: 160, height: 100 })
    t.win.fire('resize')
    t.setBounds({ x: 0, y: 0, width: 150, height: 90 })
    t.win.fire('resize')
    expect(t.timers.pending()).toBe(1)
    expect(t.calls.show).toHaveLength(1)
    t.timers.runAll()
    expect(t.calls.show).toHaveLength(2)
    const [, , , w, h, bgra] = t.calls.show[1] as [Buffer, number, number, number, number, Buffer]
    expect([w, h, bgra.length]).toEqual([150, 90, 150 * 90 * 4])
    expect(t.calls.text).toHaveLength(4)
    expect(RESIZE_SETTLE_MS).toBeGreaterThan(0)
  })

  it('a new display scale at the same size is drawn again too', () => {
    const t = setup()
    showLaunchSplash(t.deps)
    t.setDpi(1.5)
    t.win.fire('move')
    expect(t.timers.pending()).toBe(1)
    t.timers.runAll()
    expect(t.calls.text[2][6]).toBe(Math.round(15 * 1.5))
  })

  it('a redraw that fails, or bounds that throw mid-move, are swallowed', () => {
    const t = setup()
    showLaunchSplash(t.deps)
    t.setBounds({ x: 0, y: 0, width: 100, height: 60 })
    t.win.fire('resize')
    ;(t.native.show as ReturnType<typeof vi.fn>).mockImplementation(() => { throw new Error('gone') })
    expect(() => t.timers.runAll()).not.toThrow()
    t.deps.bounds = () => { throw new Error('destroyed') }
    expect(() => t.win.fire('move')).not.toThrow()
  })

  it('close takes it down, stops following and cancels a pending redraw; twice is harmless', () => {
    const t = setup()
    const s = showLaunchSplash(t.deps)!
    t.setBounds({ x: 0, y: 0, width: 100, height: 60 })
    t.win.fire('resize')
    expect(t.timers.pending()).toBe(1)
    s.close()
    expect(t.calls.close).toBe(1)
    expect(t.timers.pending()).toBe(0)
    expect(t.win.count()).toBe(0)
    s.close()
    expect(t.calls.close).toBe(1)
  })

  it('a redraw already due when it closed does nothing, and a late move does nothing', () => {
    const t = setup()
    const s = showLaunchSplash(t.deps)!
    let due: (() => void) | null = null
    t.deps.setTimer = (fn) => { due = fn; return 1 }
    t.deps.clearTimer = () => { /* the timer has already fired */ }
    t.setBounds({ x: 0, y: 0, width: 100, height: 60 })
    t.win.fire('resize')
    s.close()
    due!()
    expect(t.calls.show).toHaveLength(1)
  })

  it('close survives a window and a module already gone', () => {
    const t = setup({ native: { close: vi.fn(() => { throw new Error('gone') }) } })
    const s = showLaunchSplash(t.deps)!
    t.win.removeListener = () => { throw new Error('destroyed') }
    expect(() => s.close()).not.toThrow()
  })

  it('a move event that arrives after close is ignored', () => {
    const t = setup()
    const captured: Array<() => void> = []
    const on = t.win.on
    t.win.on = (ev, fn) => { captured.push(fn); return on(ev, fn) }
    const s = showLaunchSplash(t.deps)!
    s.close()
    captured[0]()
    expect(t.calls.show).toHaveLength(1)
  })
})
