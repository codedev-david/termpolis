// threeRenderer: the guards the loop, the ladder, the compile and the test hooks keep against a state they are asked
// to enter twice, a timer that fires late, or a target the frame does not draw into. Each is a line of the renderer
// the other test files never reach (the engine's coverage gate is 100%), and each is pinned here by what it keeps from
// happening: no frame asked for twice, no hold taken again, no program linked into the wrong target.
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createThreeRenderer, type ThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import { SOFTWARE_LOOP_PROBE_MS, TYPING_YIELD_MS } from '../../../src/renderer/src/world/engine/viewMath'
import { boxCanvas, DEFAULT_OPTS, FakeWebGLRenderer, gpu, makeHost, rendererOf, resizeHost, smallCity, smallText, withHarness } from './threeHarness'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))

const h = withHarness()

const SWIFTSHADER = 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)'
const GEFORCE = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)'
const REDUCED = { ...DEFAULT_OPTS, reducedMotion: true }
const frames = (r: ThreeRenderer): number => r.drawnCounts().frames

/** Runs frames until the loop sleeps (no frame asked for), at most `max`. */
function settle(max = 2000): void {
  for (let n = 0; h.frames.pending() > 0 && n < max; n++) h.frames.step()
}
/** A renderer drawn with a small city and run until it sleeps. */
function idle(opts = REDUCED): ThreeRenderer {
  const r = createThreeRenderer(h.host, opts)
  boxCanvas(r.canvas, 800, 600)
  r.draw(smallCity(), smallText(), false)
  settle()
  return r
}
/** Runs screen frames (16 ms) and the timers with them, for `ms`. */
const framesAndTimers = (ms: number): void => {
  for (let t = 0; t < ms; t += 16) {
    vi.advanceTimersByTime(16)
    h.frames.step()
  }
}
const key = (): void => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })) }

describe('the compile, where a composer draws the frame, at every draw', () => {
  it('compiles the fog veil and the box slab into the composer\'s read buffer and then the screen, links what it finds, and puts the renderer\'s own target back', () => {
    const proto = FakeWebGLRenderer.prototype as unknown as Record<string, unknown>
    const own = { name: 'the renderer\'s own' }
    const read = { name: 'the read buffer' }
    let current: unknown = own
    const into: unknown[] = []
    const linked = vi.fn()
    proto.getRenderTarget = vi.fn(() => current)
    proto.setRenderTarget = vi.fn((t: unknown) => { current = t })
    proto.compile = vi.fn(() => { into.push(current) })
    try {
      const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, quality: 'high' })
      expect(gpu.composers.length, 'High draws through a composer').toBeGreaterThan(0)
      ;(gpu.composers[gpu.composers.length - 1] as unknown as { readBuffer?: unknown }).readBuffer = read
      ;(rendererOf() as unknown as { properties: unknown }).properties = { get: () => ({ programs: new Map([['p', { getUniforms: linked }]]) }) }
      into.length = 0
      boxCanvas(r.canvas, 800, 600)
      r.draw(smallCity(), smallText(), false)
      expect(into, 'the frame\'s own target, then the screen').toEqual([read, null])
      expect(current, 'the renderer\'s own target put back').toBe(own)
      expect(linked, 'the draw itself waits for no link').not.toHaveBeenCalled()
      h.frames.step()
      expect(linked, 'each of the two primer parts (the veil\'s sprite, the box slab) linked once, for the one program it has').toHaveBeenCalledTimes(2)
      r.dispose()
    } finally {
      delete proto.getRenderTarget
      delete proto.setRenderTarget
      delete proto.compile
    }
  })
})

describe('the quality ladder, asked for the state it has, or after dispose', () => {
  it('on again while on, or off while off, wakes nothing and keeps the rung; after dispose neither does', () => {
    gpu.gpuName = GEFORCE
    const r = idle({ ...REDUCED, quality: 'auto', ladder: true })
    const rung = r.drawnCounts().perf.rung
    expect(h.frames.pending()).toBe(0)
    r.setLadder(true) // already on
    expect(h.frames.pending(), 'no frame asked for').toBe(0)
    expect(r.drawnCounts().perf.rung).toBe(rung)
    r.setLadder(false) // a real change: it draws
    expect(h.frames.pending()).toBe(1)
    settle()
    r.setLadder(false) // already off
    expect(h.frames.pending()).toBe(0)
    r.dispose()
    r.setLadder(true)
    expect(h.frames.pending()).toBe(0)
  })

  it('a rung change on a shrunk buffer takes its scale from the pixels the browser gave, and the buffer stays whole', () => {
    gpu.gpuName = GEFORCE
    vi.stubGlobal('devicePixelRatio', 2)
    resizeHost(h.host, 3840, 2160)
    gpu.allocMax = (3840 * 2160) / 2 // the browser gives half the pixels asked for
    const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, quality: 'auto', ladder: true })
    boxCanvas(r.canvas, 3840, 2160)
    r.draw(smallCity(), smallText(), false)
    h.frames.run(8)
    const whole = (): void => {
      const gl = rendererOf().getContext()
      expect([gl.drawingBufferWidth, gl.drawingBufferHeight]).toEqual([r.canvas.width, r.canvas.height])
    }
    whole()
    expect(r.drawnCounts().perf.rung).toBe(0)
    expect(rendererOf().getPixelRatio(), 'the steps the buffer was fitted down by').toBeCloseTo(0.5625, 4)
    h.frames.run(12, 100) // slow frames: a rung down
    expect(r.drawnCounts().perf.rung).toBe(1)
    expect(rendererOf().getPixelRatio(), 'asked again from the pixels the browser gave: about 0.707').toBeCloseTo(Math.SQRT1_2, 2)
    whole()
    r.dispose()
  })
})

describe('the loop\'s timers that fire after the loop has moved on', () => {
  it('a probe timer that fires after a change\'s frames let the hold go draws nothing of its own', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      gpu.gpuName = SWIFTSHADER
      gpu.fences.on = true
      gpu.fences.signalAfter = 600
      const r = idle(DEFAULT_OPTS)
      expect(r.motionState().loopsHeld).toBe(true)
      expect(h.frames.pending()).toBe(0)
      // A change's frames, cheap now: the hold goes, with the probe's timer still waiting.
      gpu.fences.signalAfter = 40
      r.setHovered('a')
      for (let i = 0; i < 40 && r.motionState().loopsHeld; i++) h.frames.step()
      expect(r.motionState().loopsHeld).toBe(false)
      const n = frames(r)
      const pending = h.frames.pending()
      vi.advanceTimersByTime(SOFTWARE_LOOP_PROBE_MS * 2) // the probe's timer fires
      expect(frames(r), 'no frame of its own').toBe(n)
      expect(h.frames.pending(), 'no frame asked for').toBe(pending)
      expect(r.motionState().loopsHeld).toBe(false)
      r.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a yield timer that fires after a change has woken the loop asks for no second frame', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      gpu.gpuName = SWIFTSHADER
      gpu.fences.on = true
      gpu.fences.signalAfter = 40
      const r = idle(DEFAULT_OPTS)
      framesAndTimers(500)
      key()
      framesAndTimers(48) // the frame already asked for sees the key and yields
      expect(h.frames.pending()).toBe(0)
      r.setHovered('a') // a change wakes the loop: its frame is asked for
      expect(h.frames.pending()).toBe(1)
      h.frames.advance(TYPING_YIELD_MS + 100) // the keys are long past; no frame has run yet
      vi.advanceTimersByTime(TYPING_YIELD_MS + 100) // the yield timer fires
      expect(h.frames.pending(), 'the change\'s frame is the one asked for').toBe(1)
      const n = frames(r)
      h.frames.step()
      expect(frames(r)).toBe(n + 1)
      r.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a yield timer callback that comes after dispose, a pause or a lost context asks for nothing', () => {
    gpu.gpuName = SWIFTSHADER
    gpu.fences.on = true
    gpu.fences.signalAfter = 40
    const states: Array<[string, (r: ThreeRenderer) => void]> = [
      ['disposed', (r) => r.dispose()],
      ['paused', (r) => r.setPaused(true)],
      ['lost', (r) => { r.canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true })) }],
    ]
    for (const [name, end] of states) {
      const late: Array<() => void> = []
      // The timers of the loop are caught, not run: the callback is the one a timer queued before the state ended
      // (each state clears its timers, so a browser never calls it; this is the guard against one that does).
      const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => {
        if (fn.name === 'endYield') late.push(fn)
        return 0
      }) as unknown as typeof setTimeout)
      try {
        const r = idle(DEFAULT_OPTS)
        h.frames.run(30)
        key()
        h.frames.run(4) // a frame sees the key and yields: the timer is queued
        expect(late.length, `${name}: a yield timer was queued`).toBe(1)
        end(r)
        expect(h.frames.pending(), `${name}: no frame queued`).toBe(0)
        late[0]()
        expect(h.frames.pending(), `${name}: the late callback asks for none`).toBe(0)
        r.dispose()
      } finally {
        spy.mockRestore()
        h.host.remove()
      }
      h.host = makeHost(800, 600)
    }
  })

  it('a loop whose clock has not started (a hold that ends before its first frame) asks for its frame all the same, as a wake does', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    // THREE.Clock's `running`, read as false while `stopped`: the clock a loop has before its first frame.
    const state = new WeakMap<object, boolean>()
    let stopped = false
    Object.defineProperty(THREE.Clock.prototype, 'running', {
      configurable: true,
      get(this: object): boolean { return stopped ? false : state.get(this) ?? false },
      set(this: object, v: boolean) { state.set(this, v) },
    })
    try {
      gpu.gpuName = SWIFTSHADER
      gpu.fences.on = true
      // The yield's end.
      gpu.fences.signalAfter = 40
      const a = idle(DEFAULT_OPTS)
      framesAndTimers(500)
      key()
      framesAndTimers(48)
      expect(h.frames.pending()).toBe(0)
      stopped = true
      h.frames.advance(TYPING_YIELD_MS + 100)
      vi.advanceTimersByTime(TYPING_YIELD_MS + 100)
      expect(h.frames.pending(), 'the loop goes on').toBe(1)
      stopped = false
      h.frames.step()
      a.dispose()
      // The probe's.
      gpu.fences.signalAfter = 600
      h.host.remove()
      h.host = makeHost(800, 600)
      const b = idle(DEFAULT_OPTS)
      expect(b.motionState().loopsHeld).toBe(true)
      expect(h.frames.pending()).toBe(0)
      stopped = true
      vi.advanceTimersByTime(SOFTWARE_LOOP_PROBE_MS + 50)
      expect(h.frames.pending(), 'the probe frame is asked for').toBe(1)
      stopped = false
      h.frames.step()
      b.dispose()
    } finally {
      delete (THREE.Clock.prototype as unknown as Record<string, unknown>).running
      vi.useRealTimers()
    }
  })

  it('disposed while a yield is waiting for the keys, the timer goes with it', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      gpu.gpuName = SWIFTSHADER
      gpu.fences.on = true
      gpu.fences.signalAfter = 40
      const r = idle(DEFAULT_OPTS)
      framesAndTimers(500)
      key()
      framesAndTimers(48)
      expect(vi.getTimerCount(), 'the yield\'s timer waits').toBeGreaterThan(0)
      r.dispose()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the test hooks, asked for the state they hold', () => {
  it('holdLoops and setBloom ask for no frame when they change nothing, and none after dispose; bloom off on a tier without one draws again', () => {
    gpu.gpuName = GEFORCE
    const r = idle({ ...REDUCED, quality: 'high' })
    expect(h.frames.pending()).toBe(0)
    r.setBloom(true) // it is on
    r.holdLoops(false) // not held
    expect(h.frames.pending(), 'the same state again asks for nothing').toBe(0)
    r.holdLoops(true)
    expect(h.frames.pending()).toBe(1)
    settle()
    r.holdLoops(true)
    r.setBloom(false)
    expect(h.frames.pending(), 'only the glow\'s change asks for a frame').toBe(1)
    settle()
    r.setBloom(false)
    expect(h.frames.pending()).toBe(0)
    r.dispose()
    r.holdLoops(false)
    r.setBloom(true)
    expect(h.frames.pending()).toBe(0)
    // Flat has no glow pass: bloom off is noted and drawn again, with nothing to switch.
    const flat = idle({ ...REDUCED, quality: 'flat' })
    flat.setBloom(false)
    expect(h.frames.pending()).toBe(1)
    settle()
    flat.setBloom(true)
    expect(h.frames.pending()).toBe(1)
    flat.dispose()
  })
})
