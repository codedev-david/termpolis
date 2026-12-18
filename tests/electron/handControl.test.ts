// Hand control's camera, main side (src/main/handControl.ts): the only way the camera flag goes on.
import { describe, expect, it, vi } from 'vitest'
import { dropCameraOnLeave, HAND_CAMERA_CHANNEL, HAND_CAMERA_WORDS, registerHandControlIpc, withHandControlGate, type HandControlDeps } from '../../src/main/handControl'

const APP = { id: 'app' }

function setup(over: Partial<HandControlDeps> = {}) {
  let handler: (event: unknown, args?: unknown) => Promise<unknown> = async () => undefined
  const ipc = { handle: vi.fn((channel: string, h: typeof handler) => { expect(channel).toBe(HAND_CAMERA_CHANNEL); handler = h }) }
  const deps: HandControlDeps = {
    setting: vi.fn(() => true),
    isAppContents: vi.fn((s: unknown) => s === APP),
    setCamera: vi.fn(),
    askOs: vi.fn(async () => true),
    ...over,
  }
  registerHandControlIpc(ipc, deps)
  return { deps, ask: (on: unknown, event: unknown = { sender: APP, senderFrame: { parent: null } }) => handler(event, on === undefined ? undefined : { on }) }
}

describe('world:hand-camera', () => {
  it('turns the camera flag on for the app page with the setting on', async () => {
    const { ask, deps } = setup()
    expect(await ask(true)).toEqual({ success: true, data: { on: true } })
    expect(deps.setCamera).toHaveBeenLastCalledWith(true)
  })

  it('turns it off at once on a request to turn it off, and for anything that is not a literal true', async () => {
    const { ask, deps } = setup()
    for (const on of [false, 'yes', 1, null, undefined]) {
      expect(await ask(on)).toEqual({ success: true, data: { on: false } })
      expect(deps.setCamera).toHaveBeenLastCalledWith(false)
    }
    expect(deps.askOs).not.toHaveBeenCalled()
    // no arguments at all, and arguments that are not an object
    const bare = setup()
    expect(await bare.ask(undefined)).toEqual({ success: true, data: { on: false } })
  })

  it('refuses a page that is not the app window, and a frame inside it, with the flag left off', async () => {
    const a = setup()
    expect(await a.ask(true, { sender: { id: 'other' }, senderFrame: { parent: null } })).toEqual({ success: false, error: HAND_CAMERA_WORDS.refused })
    expect(a.deps.setCamera).not.toHaveBeenCalledWith(true)
    const b = setup()
    expect(await b.ask(true, { sender: APP, senderFrame: { parent: {} } })).toEqual({ success: false, error: HAND_CAMERA_WORDS.refused })
    const c = setup()
    expect(await c.ask(true, null)).toEqual({ success: false, error: HAND_CAMERA_WORDS.refused })
    const d = setup()
    expect(await d.ask(true, { sender: APP })).toEqual({ success: true, data: { on: true } })
    expect(b.deps.setCamera).not.toHaveBeenCalledWith(true)
  })

  it('refuses while the Settings switch is off, and asks the system for nothing', async () => {
    const { ask, deps } = setup({ setting: vi.fn(() => false) })
    expect(await ask(true)).toEqual({ success: false, error: HAND_CAMERA_WORDS.settingOff })
    expect(deps.askOs).not.toHaveBeenCalled()
    expect(deps.setCamera).not.toHaveBeenCalledWith(true)
  })

  it('refuses when the system says no, and when the system check throws', async () => {
    const denied = setup({ askOs: vi.fn(async () => false) })
    expect(await denied.ask(true)).toEqual({ success: false, error: HAND_CAMERA_WORDS.osDenied })
    expect(denied.deps.setCamera).not.toHaveBeenCalledWith(true)
    const broke = setup({ askOs: vi.fn(async () => { throw new Error('x') }) })
    expect(await broke.ask(true)).toEqual({ success: false, error: HAND_CAMERA_WORDS.osFailed })
    expect(broke.deps.setCamera).not.toHaveBeenCalledWith(true)
  })

  it('refuses when the switch went off while the system prompt was open', async () => {
    const calls = [true, false]
    const { ask, deps } = setup({ setting: vi.fn(() => calls.shift() as boolean) })
    expect(await ask(true)).toEqual({ success: false, error: HAND_CAMERA_WORDS.settingOff })
    expect(deps.setCamera).not.toHaveBeenCalledWith(true)
  })

  it('a refused request also drops an earlier grant (the flag fails closed)', async () => {
    const { ask, deps } = setup({ setting: vi.fn(() => false) })
    await ask(true)
    expect(deps.setCamera).toHaveBeenCalledWith(false)
  })
})

describe('withHandControlGate', () => {
  it('turns the camera flag off when a set leaves hand control off, and leaves it when on', () => {
    const state = { handControl: true, other: 1 }
    const store = { get: () => ({ ...state }), set: vi.fn((p: Partial<typeof state>) => Object.assign(state, p)) && ((p: Partial<typeof state>) => ({ ...Object.assign(state, p) })), ready: async () => undefined }
    const setCamera = vi.fn()
    const gated = withHandControlGate(store, setCamera)
    expect(gated.ready).toBe(store.ready)
    expect(gated.set({ other: 2 })).toEqual({ handControl: true, other: 2 })
    expect(setCamera).not.toHaveBeenCalled()
    expect(gated.set({ handControl: false })).toEqual({ handControl: false, other: 2 })
    expect(setCamera).toHaveBeenCalledWith(false)
    expect(gated.get()).toEqual({ handControl: false, other: 2 })
  })
})

describe('dropCameraOnLeave', () => {
  it('turns the flag off on a main-frame navigation, a gone renderer and a destroyed window, not on in-page or subframe ones', () => {
    const on: Record<string, (...a: unknown[]) => void> = {}
    const wc = { on: vi.fn((e: string, l: (...a: unknown[]) => void) => { on[e] = l; return wc }) }
    const setCamera = vi.fn()
    dropCameraOnLeave(wc, setCamera)
    on['did-start-navigation']({}, 'u', true, true)   // in the same document
    on['did-start-navigation']({}, 'u', false, false) // a frame inside
    expect(setCamera).not.toHaveBeenCalled()
    on['did-start-navigation']({}, 'u', false, true)
    expect(setCamera).toHaveBeenCalledTimes(1)
    on['render-process-gone']()
    on['destroyed']()
    expect(setCamera).toHaveBeenCalledTimes(3)
    expect(setCamera).toHaveBeenLastCalledWith(false)
  })

  it('does nothing for a window with no events (a test double, or no window)', () => {
    const setCamera = vi.fn()
    expect(() => dropCameraOnLeave({} as never, setCamera)).not.toThrow()
    expect(() => dropCameraOnLeave(undefined as never, setCamera)).not.toThrow()
    expect(setCamera).not.toHaveBeenCalled()
  })
})
