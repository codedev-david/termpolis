// Hand control's real parts, with the browser's camera, worker and permission call faked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const w = vi.hoisted(() => ({ made: 0 }))
vi.mock('../../../src/renderer/src/lib/hand/handTracking.worker?worker', () => ({ default: class { constructor() { w.made++ } } }))
import { CAMERA_CONSTRAINTS, realHandDeps } from '../../../src/renderer/src/lib/hand/handRuntime'
import { handDebugOn } from '../../../src/renderer/src/lib/hand/handDebug'
import { HAND_WORDS } from '../../../src/renderer/src/lib/hand/handEvents'

const viewer = { gestureMove: vi.fn(), resetView: vi.fn() }
const make = (v: typeof viewer | null = viewer, host: HTMLElement | null = null) => realHandDeps({ viewer: () => v, host: () => host, onUi: vi.fn() })
type T = { worldHandCamera?: (on: boolean) => Promise<unknown> }
const bridge = (t: T | undefined) => { (window as unknown as { termpolis: unknown }).termpolis = t }

beforeEach(() => { vi.clearAllMocks() })
afterEach(() => { bridge(undefined); delete (window as unknown as { __handDebug?: boolean }).__handDebug; vi.unstubAllGlobals() })

describe('realHandDeps', () => {
  it('asks only for video, small, at most 30 a second, and no sound', () => {
    expect(CAMERA_CONSTRAINTS.audio).toBe(false)
    expect(CAMERA_CONSTRAINTS.video).toMatchObject({ facingMode: 'user', frameRate: { max: 30 } })
  })

  it('asks main for the camera through the bridge, and passes its words on', async () => {
    const ask = vi.fn(async () => ({ success: true, data: { on: true } }))
    bridge({ worldHandCamera: ask })
    expect(await make().grant(true)).toEqual({ ok: true })
    expect(ask).toHaveBeenCalledWith(true)
    bridge({ worldHandCamera: async () => ({ success: false, error: 'No.' }) })
    expect(await make().grant(true)).toEqual({ ok: false, error: 'No.' })
    bridge({ worldHandCamera: async () => ({ success: false }) })
    expect(await make().grant(true)).toEqual({ ok: false, error: HAND_WORDS.failed })
    bridge({ worldHandCamera: async () => { throw new Error('x') } })
    expect(await make().grant(true)).toEqual({ ok: false, error: HAND_WORDS.failed })
  })

  it('has no way to ask without the bridge: starting fails in words, letting go is fine', async () => {
    bridge({})
    expect(await make().grant(true)).toEqual({ ok: false, error: HAND_WORDS.failed })
    expect(await make().grant(false)).toEqual({ ok: true })
  })

  it('opens the camera with those constraints, and makes a worker, a muted inline video and a bitmap', async () => {
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [] }))
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
    const bitmap = { close: vi.fn() }
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap))
    const d = make()
    await d.getStream()
    expect(getUserMedia).toHaveBeenCalledWith(CAMERA_CONSTRAINTS)
    d.makeWorker()
    expect(w.made).toBe(1)
    const v = d.makeVideo() as unknown as HTMLVideoElement
    expect(v.muted).toBe(true)
    expect(v.playsInline).toBe(true)
    expect(await d.toBitmap(v as never)).toBe(bitmap)
  })

  it('times its frames on the page, and a frame can be cancelled', () => {
    const raf = vi.fn((cb: () => void) => { void cb; return 7 })
    const caf = vi.fn()
    vi.stubGlobal('requestAnimationFrame', raf)
    vi.stubGlobal('cancelAnimationFrame', caf)
    const d = make()
    const cancel = d.nextFrame(() => undefined)
    cancel()
    expect(caf).toHaveBeenCalledWith(7)
    expect(typeof d.now()).toBe('number')
  })

  it('moves and resets the open map, and does nothing when there is none', () => {
    const d = make()
    d.move({ yaw: 1, pitch: 0, panX: 0, panY: 0, dolly: 1 })
    d.reset()
    expect(viewer.gestureMove).toHaveBeenCalledWith({ yaw: 1, pitch: 0, panX: 0, panY: 0, dolly: 1 })
    expect(viewer.resetView).toHaveBeenCalled()
    const none = make(null)
    expect(() => { none.move({ yaw: 1, pitch: 0, panX: 0, panY: 0, dolly: 1 }); none.reset() }).not.toThrow()
  })

  it("finds the map's canvas in the host, or none", () => {
    const host = document.createElement('div')
    expect(make(viewer, host).canvas()).toBeNull()
    const canvas = document.createElement('canvas')
    host.appendChild(canvas)
    expect(make(viewer, host).canvas()).toBe(canvas)
    expect(make(viewer, null).canvas()).toBeNull()
  })

  it('reads the hidden tuning flag from storage or from the window, and survives storage that throws', () => {
    expect(handDebugOn()).toBe(false)
    window.localStorage.setItem('termpolis.handDebug', '1')
    expect(handDebugOn()).toBe(true)
    window.localStorage.removeItem('termpolis.handDebug')
    ;(window as unknown as { __handDebug?: boolean }).__handDebug = true
    expect(handDebugOn()).toBe(true)
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    expect(handDebugOn()).toBe(true)
    delete (window as unknown as { __handDebug?: boolean }).__handDebug
    expect(handDebugOn()).toBe(false)
    get.mockRestore()
    expect(make().debug?.()).toBe(false)
  })
})
