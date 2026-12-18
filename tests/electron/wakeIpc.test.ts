import { describe, it, expect, vi } from 'vitest'
import { registerWakeIpc, type WakeIpcWindow } from '../../src/main/wakeIpc'
import type { WakeWorkerHandle, WakeWorkerMessage } from '../../src/main/wakeManager'

function rig(on = true, win: WakeIpcWindow | null = null) {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => void>()
  const ipc = { on: (c: string, l: (e: unknown, ...a: unknown[]) => void) => { handlers.set(c, l) } }
  let msg: (m: WakeWorkerMessage) => void = () => undefined
  const h: WakeWorkerHandle = { post: vi.fn(), onMessage: (cb) => { msg = cb }, onGone: () => undefined, terminate: vi.fn() }
  const sent: unknown[][] = []
  const w: WakeIpcWindow = win ?? { isDestroyed: () => false, webContents: { send: (...a) => { sent.push(a) } } }
  const spawn = vi.fn(() => h)
  const gate = registerWakeIpc(ipc, { enabled: () => on, spawn, win: () => w })
  return { handlers, gate, spawn, h, say: (m: WakeWorkerMessage) => msg(m), sent }
}

describe('wake ipc', () => {
  it('registers wake:frame and wake:stop only', () => {
    expect([...rig().handlers.keys()].sort()).toEqual(['wake:frame', 'wake:stop'])
  })
  it('a frame with the setting off does nothing', () => {
    const r = rig(false)
    r.handlers.get('wake:frame')!({}, new Int16Array(1280))
    expect(r.spawn).not.toHaveBeenCalled()
  })
  it('a frame with it on reaches the worker, and a detection and the state are sent to the page', () => {
    const r = rig(true)
    r.handlers.get('wake:frame')!({}, new Int16Array(1280))
    expect(r.h.post).toHaveBeenCalled()
    r.say({ type: 'ready' }); r.say({ type: 'detected', score: 1 })
    expect(r.sent).toEqual([['wake:state', 'starting'], ['wake:state', 'listening'], ['wake:detected']])
  })
  it('wake:stop closes the gate', () => {
    const r = rig(true)
    r.handlers.get('wake:frame')!({}, new Int16Array(1280))
    r.handlers.get('wake:stop')!({})
    expect(r.h.terminate).toHaveBeenCalled()
    expect(r.gate.state()).toBe('off')
  })
  it('says nothing to a window that is gone', () => {
    const sent = vi.fn()
    const r = rig(true, { isDestroyed: () => true, webContents: { send: sent } })
    r.handlers.get('wake:frame')!({}, new Int16Array(1280)); r.say({ type: 'ready' })
    expect(sent).not.toHaveBeenCalled()
  })
})
