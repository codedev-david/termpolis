// threeRenderer's TEST ONLY probe surface for the painted check (OPENDIFF P, Amendment A): holdLoops holds the looping
// motions and the opening turn at one phase, loopState reads that phase, setBloom draws without bloom, and backdrop says
// where the ground grid, the stars, the dust and the layers fall on the canvas. Only the e2e world probe calls them.
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import { DEFAULT_OPTS, emptyText, gpu, rendererOf, sceneOf, smallCity, withHarness } from './threeHarness'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))
// Counts the camera controls' updates: timedUpdate wraps OrbitControls' update once, when the renderer is built.
const controlUpdates = vi.hoisted(() => ({ n: 0 }))
vi.mock('../../../src/renderer/src/world/engine/timedDamping', async (orig) => {
  const real = await orig<typeof import('../../../src/renderer/src/world/engine/timedDamping')>()
  return {
    ...real,
    timedUpdate: (...a: Parameters<typeof real.timedUpdate>): void => {
      real.timedUpdate(...a)
      const update = a[0].update
      a[0].update = (...args: never[]): boolean => { controlUpdates.n++; return update.apply(a[0], args) }
    },
  }
})

const h = withHarness()

/** A city drawn and turning: the clock's first frame, then frames with time passing (the opening turn and the loops run). */
const opened = (): ReturnType<typeof createThreeRenderer> => {
  const r = createThreeRenderer(h.host, DEFAULT_OPTS)
  r.draw(smallCity(), emptyText(), false)
  h.frames.step()
  h.frames.run(10, 20)
  return r
}
const dustOf = (): THREE.Points => sceneOf().children.filter((c) => c instanceof THREE.Points)[1] as THREE.Points

describe('holdLoops (the painted check shoots at one loop phase)', () => {
  it('held, frames with time passing leave the loop clock, the dust and the turn exactly where they were', () => {
    const r = opened()
    r.holdLoops(true)
    h.frames.run(2, 20) // the hold's own frame, and one after it
    const s0 = r.loopState()
    const cam0 = r.getCamera()
    expect(s0.held).toBe(true)
    expect(s0.dustY).toBe(dustOf().geometry.getAttribute('position').getY(0))
    h.frames.run(10, 20)
    r.requestFrame()
    h.frames.run(5, 50)
    expect(r.loopState()).toEqual(s0)
    expect(r.getCamera()).toEqual(cam0) // the camera is held with them, to the last bit
    expect(dustOf().geometry.getAttribute('position').getY(0)).toBe(s0.dustY)
    r.dispose()
  })

  it('unheld (the red: a hold that holds nothing), the same frames move the clock, the dust and the turn', () => {
    const r = opened()
    const s0 = r.loopState()
    expect(s0.held).toBe(false)
    h.frames.run(10, 20)
    const s1 = r.loopState()
    expect(s1.loopTime).toBeGreaterThan(s0.loopTime)
    expect(s1.dustY).not.toBe(s0.dustY)
    expect(s1.turnAngle).not.toBe(s0.turnAngle)
    r.dispose()
  })

  it('released, they go on from where they were held (the release check: the clock moves on the next frames)', () => {
    const r = opened()
    r.holdLoops(true)
    h.frames.run(2, 20)
    const held = r.loopState()
    r.holdLoops(false)
    h.frames.run(5, 20)
    const s = r.loopState()
    expect(s.held).toBe(false)
    expect(s.loopTime).toBeGreaterThan(held.loopTime)
    expect(s.loopTime - held.loopTime).toBeLessThanOrEqual(5 * 0.02 + 1e-9) // on from the held phase, no jump
    expect(s.turnAngle).not.toBe(held.turnAngle)
    r.dispose()
  })

  it('the same hold twice changes nothing, and a disposed renderer ignores it', () => {
    const r = opened()
    r.holdLoops(false) // already unheld
    expect(r.loopState().held).toBe(false)
    r.holdLoops(true)
    r.holdLoops(true)
    expect(r.loopState().held).toBe(true)
    r.dispose()
    r.holdLoops(false)
    expect(r.loopState().held).toBe(true)
  })

  it('a hold over reduced motion: released, the turn stays off (reduced motion still holds it)', () => {
    const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, reducedMotion: true })
    r.draw(smallCity(), emptyText(), false)
    h.frames.step()
    r.holdLoops(true)
    r.holdLoops(false)
    const s0 = r.loopState()
    h.frames.run(10, 20)
    expect(r.loopState()).toEqual(s0)
    r.dispose()
  })
})

describe('the camera controls under the hold', () => {
  it('unheld, every frame drawn updates the controls once (the turn and the glide); held, no frame does', () => {
    const r = opened()
    const at = (): [number, number] => [controlUpdates.n, r.drawnCounts().frames]
    const [u0, f0] = at()
    h.frames.run(10, 20)
    const [u1, f1] = at()
    expect(f1 - f0).toBeGreaterThan(0)
    expect(u1 - u0).toBe(f1 - f0)
    r.holdLoops(true) // spends the turn's glide: one update of its own
    const [u2, f2] = at()
    r.requestFrame()
    h.frames.run(5, 20)
    const [u3, f3] = at()
    expect(f3 - f2).toBeGreaterThan(0) // frames were drawn while held
    expect(u3 - u2).toBe(0) // and none updated the controls: nothing creeps the camera
    r.holdLoops(false)
    const [u4, f4] = at()
    h.frames.run(5, 20)
    const [u5, f5] = at()
    expect(f5 - f4).toBeGreaterThan(0)
    expect(u5 - u4).toBe(f5 - f4)
    r.dispose()
  })
})

describe('setBloom (the painted check proves its shot is the shipped frame by drawing one without bloom)', () => {
  it('off and on switch the bloom pass, and a composer built while off is built without it', () => {
    const r = opened()
    const bloom = gpu.bloomPasses[gpu.bloomPasses.length - 1]
    expect(bloom.enabled).toBe(true)
    r.setBloom(false)
    expect(bloom.enabled).toBe(false)
    r.setTier('flat') // no composer
    expect(() => r.setBloom(false)).not.toThrow()
    r.setTier('high') // a new composer: still without bloom
    const rebuilt = gpu.bloomPasses[gpu.bloomPasses.length - 1]
    expect(rebuilt).not.toBe(bloom)
    expect(rebuilt.enabled).toBe(false)
    r.setBloom(true)
    expect(rebuilt.enabled).toBe(true)
    r.dispose()
    r.setBloom(false)
    expect(rebuilt.enabled).toBe(true)
  })
})

describe('backdrop (what the painted check must not take for background)', () => {
  it('the canvas and its buffer, the grid lines, a disc per star and per drawn dust point, and the layers', () => {
    const r = opened()
    r.holdLoops(true)
    h.frames.run(2, 20)
    const b = r.backdrop()
    const gl = rendererOf().getContext()
    expect(b.css).toEqual([800, 600])
    expect(b.buffer).toEqual([gl.drawingBufferWidth, gl.drawingBufferHeight])
    expect(b.lines.length).toBeGreaterThan(0)
    const stars = (sceneOf().children.filter((c) => c instanceof THREE.Points)[0] as THREE.Points).geometry.getAttribute('position').count
    // Every star and every drawn dust point is in front of the camera's near plane at the overview (none behind it).
    expect(b.discs.length).toBeLessThanOrEqual(stars + dustOf().geometry.drawRange.count)
    expect(b.discs.length).toBeGreaterThan(dustOf().geometry.drawRange.count)
    expect(b.boxes.length + (b.all ? 1 : 0)).toBeGreaterThan(0)
    for (const d of b.discs) expect(d[2]).toBeGreaterThan(0)
    r.dispose()
  })

  it('no dust where the tier draws none (flat)', () => {
    const r = opened()
    const withDust = r.backdrop().discs.length
    r.setTier('flat')
    h.frames.run(2, 20)
    expect(r.backdrop().discs.length).toBeLessThan(withDust)
    r.dispose()
  })
})
