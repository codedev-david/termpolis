import { describe, it, expect, vi, afterEach } from 'vitest'

// The renderer's entry point (src/renderer/src/main.tsx), with everything it starts replaced by a recorder, so the test
// sees what it starts and in what order.
const h = vi.hoisted(() => {
  const order: string[] = []
  const render = vi.fn(() => { order.push('render') })
  class Probe {}
  return {
    order,
    render,
    Probe,
    createRoot: vi.fn((_el: Element | null) => { order.push('createRoot'); return { render } }),
    bridge: vi.fn((_console: unknown, _write: (level: string, message: string) => void, _opts: unknown) => { order.push('bridge') }),
    initSentry: vi.fn(() => { order.push('initSentry') }),
    sync: vi.fn(async () => { order.push('syncConsent') }),
    seed: vi.fn(() => { order.push('seedAuto') }),
    router: vi.fn(() => { order.push('router') }),
    warm: vi.fn((_Worker: unknown) => { order.push('warmWebgl') }),
    answer: vi.fn(() => ({ any: null, atMs: null })),
  }
})

vi.mock('../../src/renderer/src/installMediaGuard', () => ({}))
vi.mock('react-dom/client', () => ({ default: { createRoot: h.createRoot } }))
vi.mock('../../src/renderer/src/lib/sentry', () => ({ initSentry: h.initSentry, syncConsentFromMain: h.sync }))
vi.mock('../../src/renderer/src/lib/rendererLogBridge', () => ({ installRendererLogBridge: h.bridge }))
vi.mock('../../src/renderer/src/components/ErrorBoundary/ErrorBoundary', () => ({ ErrorBoundary: () => null }))
vi.mock('../../src/renderer/src/App', () => ({ default: () => null }))
vi.mock('../../src/renderer/src/lib/autoModel', () => ({ seedAutoDefault: h.seed }))
vi.mock('../../src/renderer/src/lib/messageRoute', () => ({ applyRouterSettings: h.router }))
vi.mock('../../src/renderer/src/lib/webglSupport', () => ({ warmHardwareWebgl: h.warm, anyWebglAnswer: h.answer }))
vi.mock('../../src/renderer/src/lib/webglProbe.worker?worker', () => ({ default: h.Probe }))

type Flagged = { termpolisTestFlags?: Record<string, boolean>; __termpolis_webgl_answer?: unknown }

describe('the renderer entry point', () => {
  afterEach(() => {
    delete (globalThis as Flagged).termpolisTestFlags
    delete (window as unknown as Flagged).__termpolis_webgl_answer
    document.body.innerHTML = ''
  })

  // OPENHANG (OF-3): the terminals' GPU check is asked at start in the probe worker, after the first render is handed
  // to React, so nothing on the page's own thread waits on the GPU.
  it('starts the log bridge first, then crash reports, the Auto default and the router, the render, and last the GPU check in its worker', async () => {
    const root = document.createElement('div')
    root.id = 'root'
    document.body.appendChild(root)
    await import('../../src/renderer/src/main')
    expect(h.order).toEqual(['bridge', 'initSentry', 'syncConsent', 'seedAuto', 'router', 'createRoot', 'render', 'warmWebgl'])
    expect(h.createRoot).toHaveBeenCalledWith(root)
    expect(h.warm).toHaveBeenCalledWith(h.Probe)
    // The bridge's writer goes to main's app log, and is quiet on a page with no preload.
    const write = h.bridge.mock.calls[0][1]
    expect(() => write('info', 'hello')).not.toThrow()
    // Not under e2e: no WebGL answer on the window.
    expect((window as unknown as Flagged).__termpolis_webgl_answer).toBeUndefined()
  })

  // OF-8: an e2e run with the World probe reads the World's WebGL answer, and when it came, from the window.
  it("under the World probe flag, puts the World's WebGL answer on the window", async () => {
    vi.resetModules()
    ;(globalThis as Flagged).termpolisTestFlags = { worldProbe: true }
    const root = document.createElement('div')
    root.id = 'root'
    document.body.appendChild(root)
    await import('../../src/renderer/src/main')
    expect((window as unknown as Flagged).__termpolis_webgl_answer).toBe(h.answer)
  })
})
