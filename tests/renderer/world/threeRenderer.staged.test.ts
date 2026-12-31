// threeRenderer.prepare (DRAG-RESID, option C, the lead's rulings of 20:08:14Z and 20:09:18Z): a regrouped world is
// built off the scene, a slice at a time, each slice within its budget (counted here in units, never in wall-clock
// time), while the old world stays drawn and picked. Its shaders are compiled before it is ready. The draw() that follows swaps the built world in whole, at the old world's place
// in the scene, its labels with it, and frees the old one. A newer prepare, prepare(null), a theme change and dispose
// each drop a build under way. A draw with nothing built runs the same build and swap back to back: the scene is the
// same either way.
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createThreeRenderer, type RendererOptions, type ThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import type { SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import { PALETTES, selectColors, type Theme } from '../../../src/renderer/src/world/engine/themes'
import { atRatio, bldg, boxCanvas, cameraOf, rendererOf, conduit, DEFAULT_OPTS, district, FakeWebGLRenderer, gpu, labelTexts, orb, resizeHost, sceneOf, smallCity, smallText, withHarness, worldOf } from './threeHarness'
import { LINE_PICK_MIN_PX, LINE_PICK_REF_PX } from '../../../src/renderer/src/world/engine/viewMath'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))

const h = withHarness()

/** The world drawn first: one district, two plain buildings (noopWake's still city). */
const first = (): SceneModel => ({ districts: [district('d', [0, 0, 0], 20)], buildings: [bldg('p', [-4, 0, 0]), bldg('q', [6, 0, 4])], conduits: [], orbs: [] })
/** smallCity with every kind of part the build makes: a ring, a fog veil, a process shell, an outline, a fading building, a fogged external. */
const rich = (): SceneModel => {
  const c = smallCity()
  c.buildings = [
    bldg('a', [-6, 0, 0], { floors: 3, height: 9, ring: true }),
    bldg('b', [6, 0, 4], { floors: 2, height: 6, look: 'fog', processShell: 'p1' }),
    bldg('c', [60, 0, 0], { floors: 1, height: 4, outline: true, look: 'fading', heat: 2 }),
  ]
  c.orbs = [orb('x', [30, 0, 40], true)]
  c.conduits = [conduit('e1', [-6, 9, 0], [6, 6, 4]), conduit('e2', [6, 6, 4], [30, 2.2, 40], { dashed: true })]
  return c
}
const other = (): SceneModel => ({ ...first(), buildings: [bldg('p', [-4, 0, 0]), bldg('z', [8, 0, -4], { floors: 2, height: 6 })] })
const BLUEPRINT: Theme = { background: '#061a33', district: '#002244', conduit: '#3366ff', glow: '#66ccff', text: '#ffffff', fogDensity: 0.005 }

type StageOpts = Pick<RendererOptions, 'stageUnits' | 'stageSlice' | 'stageWorld' | 'stageCompiled' | 'quality' | 'lookUnits'>
/** Reports the host resized (the last renderer made's observer); the host's size is set by resizeHost first. */
let resized: () => void = () => {}
/** A renderer at 800 by 600, flat, reduced motion on, with first() drawn and a frame shown (its ResizeObserver only answers `resized`). */
function made(over: StageOpts = {}): ThreeRenderer {
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: (entries?: Array<{ target: Element }>) => void) { resized = () => cb([{ target: h.host }]) }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  })
  resizeHost(h.host, 800, 600)
  const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, quality: 'flat', reducedMotion: true, ...over })
  boxCanvas(r.canvas, 800, 600)
  r.draw(first(), smallText(), false)
  h.frames.step()
  return r
}
/**
 * compile and properties as three.js's: each compile answers its materials (`asked` of them so far), whose program is
 * linked once the test says so of all asked for so far (link), and is gone once the material is freed: as three.js, get answers {} for it then.
 * Asked for after made(), whose draw compiles too.
 */
function pendingCompiles(during: (root: THREE.Object3D, target: THREE.Scene) => void = () => {}): { link: () => void; asked: () => number; reads: () => number; used: () => number; lose: () => void; done: () => void } {
  const proto = FakeWebGLRenderer.prototype as unknown as Record<string, unknown>
  const programs = new Map<THREE.Material, { isReady: () => boolean; getUniforms: () => void }>()
  const used = new Set<THREE.Material>()
  let linked = 0
  let asked = 0
  let reads = 0
  let context = 0
  proto.compile = vi.fn((root: THREE.Object3D, _cam: THREE.Camera, target: THREE.Scene) => {
    during(root, target)
    const n = asked++
    const its = context
    const all = new Set<THREE.Material>()
    root.traverse((o) => { const m = (o as THREE.Mesh).material; if (m) for (const x of ([] as THREE.Material[]).concat(m)) all.add(x) })
    for (const m of all) {
      programs.set(m, { isReady: () => n < linked, getUniforms: () => { if (its !== context) throw new TypeError("Cannot read properties of null (reading 'trim')"); used.add(m) } })
      m.addEventListener('dispose', () => programs.delete(m))
    }
    return all
  })
  proto.getRenderTarget = () => null
  proto.setRenderTarget = () => {}
  proto.properties = { get: (m: THREE.Material) => { reads++; return programs.has(m) ? { currentProgram: programs.get(m) } : {} } }
  return { link: () => { linked = asked }, asked: () => asked, reads: () => reads, used: () => used.size, lose: () => { context++; programs.clear() }, done: () => { for (const k of ['compile', 'properties', 'getRenderTarget', 'setRenderTarget']) delete proto[k] } }
}
/** Timer tasks (faked) one at a time until `done`, or `most` of them. */
function tasks(done: () => boolean, most = 500): number {
  let n = 0
  for (; n < most && !done(); n++) vi.advanceTimersByTime(1)
  return n
}
/** Every material under `root`, each with whether it has been freed since (its dispose event). */
function watchFreed(root: THREE.Object3D): () => boolean[] {
  const freed = new Map<THREE.Material, boolean>()
  root.traverse((o) => {
    const m = (o as THREE.Mesh).material
    if (!m) return
    for (const x of ([] as THREE.Material[]).concat(m)) {
      if (freed.has(x)) continue
      freed.set(x, false)
      x.addEventListener('dispose', () => { freed.set(x, true) })
    }
  })
  return () => [...freed.values()]
}
const REAL_RANDOM = Math.random.bind(Math)
/**
 * A numbered stand-in for Math.random, started again from the same seed for each build compared. three's own ids
 * (generateUUID, one per object, material and geometry) are left on the real one: they would move the numbers
 * the world draws with by however many objects were made before, which a staged build makes in another order.
 */
function seeded(): () => void {
  let s = 1
  vi.spyOn(Math, 'random').mockImplementation(() => {
    if ((new Error().stack ?? '').includes('generateUUID')) return REAL_RANDOM()
    s = (s * 16807) % 2147483647
    return (s - 1) / 2147483646
  })
  return () => { s = 1 }
}
const hexOf = (c: unknown): number | null => (c instanceof THREE.Color ? c.getHex() : null)
/** What the scene draws, as plain data: every object of the world in order, and the scene round it. */
function snapshot(r: ThreeRenderer): unknown {
  const scene = sceneOf()
  const world = worldOf(scene)
  const objs: unknown[] = []
  world.traverse((o) => {
    const mesh = o as THREE.Mesh
    const el = (o as unknown as { element?: HTMLElement }).element
    const geo = mesh.geometry as THREE.BufferGeometry | undefined
    objs.push({
      type: o.type, pos: o.position.toArray(), rot: o.rotation.toArray().slice(0, 3), scale: o.scale.toArray(), visible: o.visible,
      order: o.renderOrder, data: JSON.parse(JSON.stringify(o.userData)), children: o.children.length,
      geo: geo ? { type: geo.type, attrs: Object.entries(geo.attributes).map(([k, a]) => [k, Array.from((a as THREE.BufferAttribute).array)]) } : null,
      mats: mesh.material ? ([] as THREE.Material[]).concat(mesh.material).map((m) => {
        const x = m as THREE.MeshStandardMaterial
        return { type: m.type, color: hexOf(x.color), emissive: hexOf(x.emissive), at: x.emissiveIntensity, opacity: m.opacity, transparent: m.transparent, depthWrite: m.depthWrite, visible: m.visible, data: JSON.parse(JSON.stringify(m.userData)) }
      }) : null,
      label: el ? { cls: el.className, text: el.textContent, style: el.style.cssText } : null,
      lamp: o instanceof THREE.PointLight ? [o.color.getHex(), o.intensity, o.distance] : null,
    })
  })
  const counts = r.drawnCounts()
  const ms = r.motionState()
  const grid = scene.children.find((c) => c instanceof THREE.GridHelper) as THREE.GridHelper | undefined
  return {
    objs,
    at: scene.children.indexOf(world),
    kinds: scene.children.map((c) => c.type),
    grid: grid ? (grid.geometry.attributes.position as THREE.BufferAttribute).count : null,
    background: hexOf(scene.background),
    fog: [hexOf((scene.fog as THREE.FogExp2).color), (scene.fog as THREE.FogExp2).density],
    camera: r.getCamera(),
    counts: [counts.processShells, counts.conduits, counts.tier, counts.buildings, counts.districts, counts.slabs, counts.slabLooks],
    motion: [ms.platformSides, ms.platformLights, ms.floorOrder, ms.orbs, ms.exploded, ms.lineLabels],
    shown: ['a', 'b', 'c', 'x', 'p'].map((id) => r.isShown(id)),
  }
}

describe('a world built off the scene (prepare)', () => {
  it('is made a slice at a time, each slice within the unit cap; the old world stays drawn and picked until the swap', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const slices: number[] = []
      const r = made({ stageUnits: 4, stageSlice: (u) => slices.push(u) })
      const scene = sceneOf()
      const old = worldOf(scene)
      const oldKids = old.children.length
      const ready = vi.fn()
      r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, ready)
      expect(slices, 'nothing is built inside prepare').toEqual([])
      const ran = tasks(() => {
        expect(worldOf(scene), 'the old world is the one in the scene').toBe(old)
        expect(old.children.length).toBe(oldKids)
        expect(r.isShown('a'), 'the new world is not picked').toBe(false)
        expect(r.isShown('p'), 'the old world is').toBe(true)
        expect(labelTexts(scene, 'bldg')).not.toContain('Alpha')
        return ready.mock.calls.length > 0
      })
      expect(ready).toHaveBeenCalledTimes(1)
      expect(ran).toBeGreaterThan(2)
      expect(slices.length, 'more than one slice').toBeGreaterThan(2)
      for (const u of slices) expect(u, 'each slice within the cap').toBeLessThanOrEqual(4)
      // fit 1, districts 2, their hex plates 1, buildings 4 + 3 + 2, orb 1, slabs 1, two lines 4 each, the tail 1.
      expect(slices.reduce((a, b) => a + b, 0)).toBe(1 + 2 + 1 + 4 + 3 + 2 + 1 + 1 + 8 + 1)
      r.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('drawn once ready: the built world swaps in whole at the old one\'s place, its labels with it, and the old one is freed', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const built: THREE.Group[] = []
      const r = made({ stageWorld: (g) => built.push(g) })
      const scene = sceneOf()
      const old = worldOf(scene)
      const at = scene.children.indexOf(old)
      const oldFreed = watchFreed(old)
      const ready = vi.fn()
      r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, ready)
      tasks(() => ready.mock.calls.length > 0)
      expect(built).toHaveLength(1)
      const next = built[0]
      expect(next.parent, 'built off the scene').toBeNull()
      expect(labelTexts(next, 'bldg')).toContain('Alpha')
      const nextFreed = watchFreed(next)
      expect(oldFreed().some(Boolean), 'the old world untouched before the draw').toBe(false)
      r.draw(rich(), smallText(), false)
      expect(worldOf(scene), 'the built world is the one drawn').toBe(next)
      expect(scene.children.indexOf(next)).toBe(at)
      expect(scene.children.includes(old)).toBe(false)
      expect(old.children).toHaveLength(0)
      // Freed once the new world's first frame is drawn, which takes their programs (T20-RC2: freed before it, the
      // programs were built again in that frame).
      expect(oldFreed().some(Boolean), 'the old world\'s materials kept until the next frame is drawn').toBe(false)
      h.frames.step()
      expect(oldFreed().every(Boolean), 'every material of the old world freed').toBe(true)
      expect(nextFreed().some(Boolean), 'none of the new one').toBe(false)
      expect(labelTexts(scene, 'bldg')).toContain('Alpha')
      expect(r.isShown('a')).toBe(true)
      expect(r.isShown('p')).toBe(false)
      h.frames.step()
      expect(r.drawnCounts().buildings).toBe(3)
      r.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('draws the same scene built off the scene and swapped in as drawn at once', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const again = seeded()
      const a = made()
      again()
      a.draw(rich(), smallText(), false)
      h.frames.step()
      const once = snapshot(a)
      a.dispose()

      const b = made({ stageUnits: 3 })
      again()
      const ready = vi.fn()
      b.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, ready)
      tasks(() => ready.mock.calls.length > 0)
      expect(ready).toHaveBeenCalledTimes(1)
      b.draw(rich(), smallText(), false)
      h.frames.step()
      expect(snapshot(b)).toEqual(once)
      b.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a newer prepare, prepare(null) and dispose each drop the build under way and free it; its ready never comes', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const built: THREE.Group[] = []
      const r = made({ stageUnits: 4, stageWorld: (g) => built.push(g) })
      const readies = [vi.fn(), vi.fn(), vi.fn()]
      const dropBy = [
        (): void => r.prepare({ model: other(), text: smallText(), allEdgeLabels: false }, readies[1]),
        (): void => r.prepare(null),
        (): void => r.dispose(),
      ]
      const models = [rich, smallCity, rich]
      for (let i = 0; i < 3; i++) {
        if (i === 2) r.prepare({ model: models[i](), text: smallText(), allEdgeLabels: false }, readies[2])
        else if (i === 0) r.prepare({ model: models[i](), text: smallText(), allEdgeLabels: false }, readies[0])
        vi.advanceTimersByTime(1) // the first slice
        vi.advanceTimersByTime(1) // and the next
        const g = built[built.length - 1]
        expect(g.children.length, 'part built').toBeGreaterThan(0)
        const freed = watchFreed(g)
        dropBy[i]()
        expect(g.children, `dropped by ${['a newer prepare', 'prepare(null)', 'dispose'][i]}`).toHaveLength(0)
        expect(freed().every(Boolean)).toBe(true)
      }
      vi.advanceTimersByTime(10_000)
      expect(readies[0]).not.toHaveBeenCalled()
      expect(readies[2]).not.toHaveBeenCalled()
      // The newer prepare's own build was dropped by prepare(null) in turn.
      expect(readies[1]).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('compiles the shaders in a task of its own, never in the one that ran the last step', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const did: string[] = []
    const r = made({ stageSlice: () => did.push('slice') })
    const c = pendingCompiles(() => did.push('compile'))
    try {
      r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, vi.fn())
      const each: string[][] = []
      for (let n = 0; n < 500 && c.asked() === 0; n++) { vi.advanceTimersToNextTimer(); each.push(did.splice(0)) }
      expect(each.at(-1)).toEqual(['compile'])
      expect(each.flat().filter((x) => x === 'slice').length).toBeGreaterThan(0)
    } finally {
      c.done()
      vi.useRealTimers()
      r.dispose()
    }
  })

  describe('on a graphics card kept busy by the rest of the page', () => {
    // On a slow Mac its process took 1.3 s for the page's own pixels, and every call of the map's that waits for an answer stood behind it.
    const card = (signalAfter: number | null): void => {
      gpu.gpuName = 'ANGLE (Apple, ANGLE Metal Renderer: Apple Paravirtual device, Unspecified Version)'
      gpu.fences.on = true
      gpu.fences.signalAfter = signalAfter
    }
    const pass = (ms: number): void => { for (let i = 0; i < ms; i++) { h.frames.advance(1); vi.advanceTimersByTime(1) } }

    it('builds and compiles nothing until it has answered', () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      card(600)
      const slices: number[] = []
      const r = made({ stageSlice: (n) => slices.push(n) })
      try {
        r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, vi.fn())
        pass(500)
        expect(slices).toEqual([])
        pass(200)
        expect(slices).toHaveLength(1)
      } finally {
        r.dispose()
      }
    })

    it('uses each program the first time in a task of its own, before the world is ready, not all of them in its first frame', () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      card(5)
      const r = made({})
      const c = pendingCompiles()
      try {
        const ready = vi.fn()
        r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, ready)
        for (let i = 0; i < 2_000 && c.asked() === 0; i++) pass(1)
        c.link()
        let most = 0
        for (let i = 0; i < 4_000 && ready.mock.calls.length === 0; i++) {
          const before = c.used()
          pass(1)
          most = Math.max(most, c.used() - before)
        }
        expect(ready).toHaveBeenCalledTimes(1)
        expect(c.used()).toBeGreaterThan(1)
        expect(most).toBe(1)
      } finally {
        c.done()
        r.dispose()
      }
    })

    it('leaves no fence behind when the build is dropped', () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      card(null)
      const r = made({})
      try {
        const before = gpu.fences.live.size
        r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, vi.fn())
        pass(50)
        expect(gpu.fences.live.size).toBe(before + 1)
        r.prepare(null)
        expect(gpu.fences.live.size).toBe(before)
      } finally {
        r.dispose()
      }
    })

    it('leaves no fence behind when the world is drawn before it is ready', () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      card(null)
      const r = made({})
      try {
        const before = new Set(gpu.fences.live)
        r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, vi.fn())
        pass(50)
        const its = [...gpu.fences.live].filter((f) => !before.has(f))
        expect(its).toHaveLength(1)
        r.draw(rich(), smallText(), false)
        expect(gpu.fences.live.has(its[0])).toBe(false)
      } finally {
        r.dispose()
      }
    })

    it('waits on no fence of a context that was lost', () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      card(null)
      const slices: number[] = []
      const r = made({ stageSlice: (n) => slices.push(n) })
      try {
        r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, vi.fn())
        pass(50)
        expect(slices).toEqual([])
        gpu.contextLost = true // a fence it gives never signals
        rendererOf().domElement.dispatchEvent(new Event('webglcontextlost', { cancelable: true }))
        pass(50)
        expect(slices.length).toBeGreaterThan(0)
      } finally {
        r.dispose()
      }
    })

    // The graphics process killed while a world was being made ready (rc.18's Mac run): the build went on with the
    // programs and a fence of the context that was gone, threw, and was never ready, so the 3D map never came back.
    for (const [when, away] of [['between two of its tasks', 0], ['for a while', 100]] as const) {
      it(`a context lost and given back ${when}, as its programs are used, leaves the build ready, on nothing of the old one`, () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        card(5)
        const built: THREE.Group[] = []
        const r = made({ stageWorld: (g) => built.push(g) })
        const c = pendingCompiles()
        try {
          const ready = vi.fn()
          r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, ready)
          for (let i = 0; i < 2_000 && c.asked() === 0; i++) pass(1)
          c.link()
          for (let i = 0; i < 2_000 && c.used() === 0; i++) pass(1)
          expect(c.used()).toBe(1)
          expect(ready).not.toHaveBeenCalled()

          gpu.contextLost = true
          c.lose()
          rendererOf().domElement.dispatchEvent(new Event('webglcontextlost', { cancelable: true }))
          pass(away)
          gpu.contextLost = false
          c.lose()
          rendererOf().domElement.dispatchEvent(new Event('webglcontextrestored'))
          // Well inside STAGE_GPU_WAIT_MS (5 s): no dead fence is waited on.
          for (let i = 0; i < 1_000 && ready.mock.calls.length === 0; i++) { pass(1); c.link() }

          expect(ready).toHaveBeenCalledTimes(1)
          r.draw(rich(), smallText(), false)
          expect(worldOf(sceneOf()), 'the world made ready is the one drawn').toBe(built[built.length - 1])
        } finally {
          c.done()
          r.dispose()
        }
      })
    }
  })

  describe('drawn in software, while the GPU still draws the last frame', () => {
    // A call to the GPU that asks for an answer then waits for that frame.
    const software = (signalAfter: number | null): void => {
      gpu.gpuName = 'Google SwiftShader'
      gpu.fences.on = true
      gpu.fences.signalAfter = signalAfter
    }
    /** A frame just drawn, its fence not signalled. */
    const drawing = (r: ThreeRenderer): void => {
      for (let i = 0; i < 50 && gpu.fences.live.size === 0; i++) { r.setHovered(i % 2 ? 'a' : null); h.frames.step() }
      expect(gpu.fences.live.size).toBe(1)
    }
    const pass = (ms: number): void => { for (let i = 0; i < ms; i++) { h.frames.advance(1); vi.advanceTimersByTime(1) } }

    it('builds no slice and compiles nothing until that frame is drawn', () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      software(600)
      const slices: number[] = []
      const r = made({ stageSlice: (n) => slices.push(n) })
      const c = pendingCompiles()
      try {
        const ready = vi.fn()
        drawing(r)
        r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, ready)
        pass(400)
        expect(slices).toEqual([])
        pass(400)
        expect(slices.length).toBeGreaterThan(0)
        software(0) // and nothing is drawn after it
        tasks(() => c.asked() > 0)
        c.link()
        tasks(() => ready.mock.calls.length > 0)
        expect(ready).toHaveBeenCalledTimes(1)
      } finally {
        c.done()
        r.dispose()
      }
    })

    it('goes on all the same when that frame never ends', () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      software(null)
      const slices: number[] = []
      const r = made({ stageSlice: (n) => slices.push(n) })
      try {
        drawing(r)
        r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, vi.fn())
        pass(4_000)
        expect(slices).toEqual([])
        pass(1_500)
        expect(slices.length).toBeGreaterThan(0)
      } finally {
        r.dispose()
      }
    })
  })

  it('compiles the built world\'s shaders before it is ready, with the old world hidden, and reports the cost; shaders that never link are waited for 2 s', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const asked: Array<{ root: unknown; target: unknown; oldShown: boolean }> = []
    let old: THREE.Group | null = null
    const built: THREE.Group[] = []
    const compiled: number[] = []
    const r = made({ stageWorld: (g) => built.push(g), stageCompiled: (ms) => compiled.push(ms) })
    const c = pendingCompiles((root, target) => {
      asked.push({ root, target, oldShown: old?.visible ?? true })
      h.frames.advance(37) // what the compile itself takes
    })
    try {
      const scene = sceneOf()
      old = worldOf(scene)
      const ready = vi.fn()
      r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, ready)
      tasks(() => asked.length > 0)
      expect(asked).toHaveLength(1)
      expect(asked[0].root).toBe(built[0])
      expect(asked[0].target, 'lit and fogged as the scene it joins').toBe(scene)
      expect(asked[0].oldShown, 'the old world (its lamps) hidden while compiling').toBe(false)
      expect(old.visible, 'and shown again after').toBe(true)
      expect(compiled).toEqual([37])
      vi.advanceTimersByTime(500)
      expect(ready, 'not ready until the shaders are').not.toHaveBeenCalled()
      c.link()
      tasks(() => ready.mock.calls.length > 0)
      expect(ready).toHaveBeenCalledTimes(1)

      // Shaders that never link (a lost context): ready all the same, after the wait.
      const late = vi.fn()
      r.prepare({ model: other(), text: smallText(), allEdgeLabels: false }, late)
      tasks(() => asked.length > 1)
      vi.advanceTimersByTime(1_900)
      expect(late).not.toHaveBeenCalled()
      vi.advanceTimersByTime(200)
      expect(late).toHaveBeenCalledTimes(1)
      const reads = c.reads()
      vi.advanceTimersByTime(5_000)
      expect(c.reads(), 'asked no more').toBe(reads)
      r.dispose()
    } finally {
      c.done()
      vi.useRealTimers()
    }
  })

  it('a build left undrawn after ready is kept for the same prepare, and freed by another', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const built: THREE.Group[] = []
      const r = made({ stageWorld: (g) => built.push(g) })
      const first = vi.fn()
      r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, first)
      // asked again at once: the build is under way, not done
      // The same world asked for again while it is built: kept, and only the latest asker is told it is ready, once done.
      const one = vi.fn()
      r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, one)
      expect(one, 'not ready before it is built').not.toHaveBeenCalled()
      tasks(() => one.mock.calls.length > 0)
      expect(one).toHaveBeenCalledTimes(1)
      expect(first, 'the earlier asker is not').not.toHaveBeenCalled()
      expect(built, 'the build under way was kept').toHaveLength(1)
      const freed = watchFreed(built[0])
      const two = vi.fn()
      r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, two)
      expect(two, 'the same world, already built: ready at once').toHaveBeenCalledTimes(1)
      expect(built, 'nothing built again').toHaveLength(1)
      r.prepare({ model: other(), text: smallText(), allEdgeLabels: false })
      expect(built[0].children).toHaveLength(0)
      expect(freed().every(Boolean)).toBe(true)
      r.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a theme change starts the build under way over in the new theme, and a build of the old theme is never swapped in', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const built: THREE.Group[] = []
      const r = made({ stageUnits: 4, stageWorld: (g) => built.push(g) })
      const ready = vi.fn()
      r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, ready)
      vi.advanceTimersByTime(1)
      vi.advanceTimersByTime(1)
      const freed = watchFreed(built[0])
      r.setTheme('blueprint', BLUEPRINT)
      tasks(() => ready.mock.calls.length > 0)
      expect(ready).toHaveBeenCalledTimes(1)
      expect(built).toHaveLength(2)
      expect(built[0].children).toHaveLength(0)
      expect(freed().every(Boolean)).toBe(true)
      r.draw(rich(), smallText(), false)
      expect(worldOf(sceneOf())).toBe(built[1])
      // The selection mark's core ring is made in the named theme's palette (look spec §3.5: its ice-white select colour; the districts' platforms are plates now, with no theme colour of their own; the theme object handed with the name is not read).
      const ring = built[1].children.find((c) => (c as THREE.Mesh).userData.select === 'core') as THREE.Mesh
      expect(((ring.material as THREE.MeshBasicMaterial).color).getHex()).toBe(new THREE.Color(selectColors(PALETTES.blueprint).core).getHex())

      // Built, then the theme changes before the draw: the draw builds anew.
      const again = vi.fn()
      r.prepare({ model: other(), text: smallText(), allEdgeLabels: false }, again)
      tasks(() => again.mock.calls.length > 0)
      r.setTheme('neon', { background: '#03050a', district: '#0a0f1c', conduit: '#60a5fa', glow: '#22d3ee', text: '#e2e8f0', fogDensity: 0.006 })
      r.draw(other(), smallText(), false)
      expect(worldOf(sceneOf())).not.toBe(built[2])
      expect(built[2].children).toHaveLength(0)
      r.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a theme worn with the next world drawn (setTheme, later)', () => {
  const ringOf = (g: THREE.Object3D): number =>
    ((g.children.find((c) => (c as THREE.Mesh).userData.select === 'core') as THREE.Mesh).material as THREE.MeshBasicMaterial).color.getHex()
  const core = (t: 'holotable' | 'blueprint'): number => new THREE.Color(selectColors(PALETTES[t]).core).getHex()

  it('leaves the world shown whole in its own theme while the same world is built in the new one, in slices; the draw wears it', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const built: THREE.Group[] = []
      const r = made({ stageUnits: 4, stageWorld: (g) => built.push(g) })
      r.draw(rich(), smallText(), false)
      const scene = sceneOf()
      const shown = worldOf(scene)
      const back = (scene.background as THREE.Color).getHex()
      const host = r.canvas.parentElement as HTMLElement
      const behind = host.style.getPropertyValue('--world-bg')
      r.setTheme('blueprint', BLUEPRINT, true)
      expect(worldOf(scene), 'nothing drawn').toBe(shown)
      const ready = vi.fn()
      r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, ready)
      vi.advanceTimersByTime(1)
      expect(ready, 'in slices').not.toHaveBeenCalled()
      expect(host.style.getPropertyValue('--world-bg')).toBe(behind)
      tasks(() => ready.mock.calls.length > 0)
      expect(worldOf(scene)).toBe(shown)
      expect((scene.background as THREE.Color).getHex()).toBe(back)
      expect(ringOf(built[0])).toBe(core('blueprint'))
      r.draw(rich(), smallText(), false)
      expect(built, 'one build').toHaveLength(1)
      expect(worldOf(scene)).toBe(built[0])
      expect(host.style.getPropertyValue('--world-bg')).not.toBe(behind)
      expect((scene.background as THREE.Color).getHex()).not.toBe(back)
      r.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('the shown theme asked for again before the draw takes it back; with no world drawn yet it is worn at once', () => {
    const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, quality: 'flat', reducedMotion: true })
    const host = r.canvas.parentElement as HTMLElement
    r.setTheme('blueprint', BLUEPRINT, true)
    const blue = host.style.getPropertyValue('--world-bg')
    expect(blue, 'no world yet').toBe(PALETTES.blueprint.background)
    r.draw(rich(), smallText(), false)
    r.setTheme('holotable', BLUEPRINT, true)
    r.setTheme('blueprint', BLUEPRINT, true)
    r.draw(rich(), smallText(), false)
    expect(host.style.getPropertyValue('--world-bg')).toBe(blue)
    r.setTheme('holotable', BLUEPRINT, true)
    r.setTheme('blueprint', BLUEPRINT)
    r.draw(rich(), smallText(), false)
    expect(host.style.getPropertyValue('--world-bg'), 'a theme set at once ends the wait').toBe(blue)
    r.dispose()
  })
})

// ---------------- the lead's review of e37e22dea (2026-12-09): what the swap must keep of the draw ----------------

/** A wide city: three districts hundreds of units apart, so its overview is far back (a scale above 1, the stars and planes pushed out). */
const wide = (): SceneModel => ({
  districts: [district('d1', [0, 0, 0], 40, { hue: 200 }), district('d2', [600, 0, 0], 40, { hue: 40 }), district('d3', [0, 0, 500], 30, { hue: 120 })],
  buildings: [bldg('a', [-6, 0, 0], { floors: 3, height: 9, ring: true }), bldg('b', [600, 0, 4], { floors: 2, height: 6 }), bldg('c', [4, 0, 500], { floors: 1, height: 4 })],
  conduits: [conduit('e1', [-6, 9, 0], [600, 6, 4]), conduit('e2', [600, 6, 4], [4, 2, 500], { dashed: true })],
  orbs: [orb('x', [300, 0, -300], true)],
})
const IDS = ['a', 'b', 'c', 'x', 'e1', 'e2']
/** A fingerprint of plain data, numbers to four places. */
/**
 * A scenario's fingerprint as fb7ec511d could draw it: without the arrival's per-vertex start (aArrive, look spec §3.8,
 * LOOK-E T17), the one attribute added since. Everything else is pinned as it was; the comparison of a staged build with
 * one made at once (toEqual above) still covers aArrive, and arrival.test.ts its values.
 */
const asBefore = (all: { scene: unknown; seen: unknown }): unknown => {
  const scene = all.scene as { objs: Array<{ geo: { attrs: Array<[string, unknown]> } | null }> }
  return { ...all, scene: { ...scene, objs: scene.objs.map((o) => (o.geo ? { ...o, geo: { ...o.geo, attrs: o.geo.attrs.filter(([k]) => k !== 'aArrive') } } : o)) } }
}
const digestOf = (v: unknown): string => createHash('sha1').update(JSON.stringify(v, (_k, x) => (typeof x === 'number' ? Math.round(x * 1e4) / 1e4 : x))).digest('hex')
/** What a viewer can ask of the drawn world (picks, visible ids, screen and line points) at the overview and at the districts tier, and the camera's planes and the stars. */
function observed(r: ThreeRenderer, w: number, hgt: number): unknown {
  const look = (): unknown => {
    const picks: unknown[] = []
    for (let y = 30; y < hgt; y += 60) for (let x = 30; x < w; x += 70) picks.push(r.pick(x, y))
    return { picks, visible: [...r.visibleIds()].sort(), points: IDS.map((id) => [id, r.screenPoint(id), r.linePoints(id)]) }
  }
  const overview = look()
  atRatio(r, h.frames, 6) // far away: the districts tier, where a pick sees the slabs (farPickables)
  const far = look()
  const cam = cameraOf()
  const stars = sceneOf().children.find((c) => c.type === 'Points')
  return { overview, far, cam: [cam.far, cam.near, cam.aspect, cam.position.toArray()], stars: stars ? stars.scale.toArray() : null }
}
/** `model` drawn once the view has been resized through `sizes`, built off the scene first (the resizes come after it is ready) or at the draw. */
function scenario(model: () => SceneModel, sizes: Array<[number, number]>, staged: boolean, stageWorld?: (g: THREE.Group) => void): { all: { scene: unknown; seen: unknown }; r: ThreeRenderer } {
  const again = seeded()
  const r = made({ stageUnits: 3, stageWorld })
  again()
  if (staged) {
    const ready = vi.fn()
    r.prepare({ model: model(), text: smallText(), allEdgeLabels: false }, ready)
    tasks(() => ready.mock.calls.length > 0)
    expect(ready).toHaveBeenCalledTimes(1)
  }
  for (const [w, hgt] of sizes) {
    resizeHost(h.host, w, hgt)
    boxCanvas(r.canvas, w, hgt)
    resized()
  }
  const [w, hgt] = sizes[sizes.length - 1]
  again() // a build the draw makes starts from the same numbers
  r.draw(model(), smallText(), false)
  h.frames.step()
  return { all: { scene: snapshot(r), seen: observed(r, w, hgt) }, r }
}
/**
 * The same scenario's fingerprint (immediate draw), as the code before the staged build drew it: from fb7ec511d (the look
 * work, LOOK-C, on main with Holotable, the hex plates and the pane-divider hold), the last head without prepare. The
 * first pins, from 2eaa79b87 (468b00c9, 024b014b), were the scene before the look work's ribbons, orb pools and selection mark.
 */
const IN_PLACE = { rich: '62397fde4add629e3fcdca330be7f5b4ca8500cc', wide: 'd9480949c492bd7546104364fc7d1db247d1d6b2' }

describe('a world built off the scene, swapped in at a view of another size', () => {
  it.each([
    ['a narrower view, so another grid (the scale is the world\'s own)', [[400, 600]]],
    ['a portrait view, so another turn', [[300, 900]]],
  ] as Array<[string, Array<[number, number]>]>)(
    'is the world drawn at the final size: %s',
    (_name, size) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const once = scenario(wide, size, false)
        once.r.dispose()
        const staged = scenario(wide, size, true)
        staged.r.dispose()
        expect(staged.all).toEqual(once.all)
        const same = scenario(wide, [[800, 600]], true)
        same.r.dispose()
        expect(same.all, 'a view that did not change draws another one: the comparison means something').not.toEqual(staged.all)
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it('keeps the world built when the view changed, whatever the change: its scale is the world\'s own (OF-44)', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const built: THREE.Group[] = []
      const a = scenario(rich, [[780, 600]], true, (g) => built.push(g))
      expect(worldOf(sceneOf()), 'a city at scale 1: the build is drawn').toBe(built[0])
      expect(built).toHaveLength(1)
      a.r.dispose()
      built.length = 0
      // A narrower view gave wide() another scale before OF-44, and its build was freed and made again: no longer.
      const b = scenario(wide, [[400, 600]], true, (g) => built.push(g))
      expect(worldOf(sceneOf()), 'a big city in a narrower view: the build is drawn too').toBe(built[0])
      expect(built, 'and nothing built again').toHaveLength(1)
      b.r.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a view that stays portrait through the hold band keeps the shown view\'s portrait, not the build\'s: the turn is the one the draw at once gave', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      // 300 by 900 turns the overview (portrait), then 630 by 600 (1.05) is still portrait only because the view was.
      const sizes: Array<[number, number]> = [[300, 900], [630, 600]]
      const once = scenario(rich, sizes, false)
      once.r.dispose()
      const staged = scenario(rich, sizes, true)
      staged.r.dispose()
      expect(staged.all).toEqual(once.all)
      const landscape = scenario(rich, [[630, 600]], false)
      landscape.r.dispose()
      expect(landscape.all, 'the band matters here: from landscape the same size is landscape').not.toEqual(once.all)
    } finally {
      vi.useRealTimers()
    }
  })

  it('asked for again after a resize, a done build is kept, ready at once, and is the one drawn (OF-44)', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const built: THREE.Group[] = []
      const r = made({ stageUnits: 3, stageWorld: (g) => built.push(g) })
      const one = vi.fn()
      r.prepare({ model: wide(), text: smallText(), allEdgeLabels: false }, one)
      tasks(() => one.mock.calls.length > 0)
      const freed = watchFreed(built[0])
      resizeHost(h.host, 400, 600)
      boxCanvas(r.canvas, 400, 600)
      resized()
      const two = vi.fn()
      r.prepare({ model: wide(), text: smallText(), allEdgeLabels: false }, two)
      expect(two, 'the same world: ready at once, whatever the view').toHaveBeenCalledTimes(1)
      expect(built, 'nothing built again').toHaveLength(1)
      r.draw(wide(), smallText(), false)
      expect(worldOf(sceneOf())).toBe(built[0])
      expect(freed().some(Boolean), 'the build drawn is not freed').toBe(false)
      r.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a build resized under way is finished, not begun again, and said ready once (OF-44)', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const built: THREE.Group[] = []
      const r = made({ stageUnits: 3, stageWorld: (g) => built.push(g) })
      const ready = vi.fn()
      r.prepare({ model: wide(), text: smallText(), allEdgeLabels: false }, ready)
      vi.advanceTimersByTime(1) // the fit and some of the city, at 800 by 600
      resizeHost(h.host, 400, 600)
      boxCanvas(r.canvas, 400, 600)
      resized()
      tasks(() => built.length > 1 || ready.mock.calls.length > 0)
      expect(built, 'the build under way is kept').toHaveLength(1)
      expect(ready).toHaveBeenCalledTimes(1)
      r.draw(wide(), smallText(), false)
      expect(worldOf(sceneOf())).toBe(built[0])
      r.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the scene a staged build gives is the one the draw gave before it', () => {
  it('has the same picks, visible ids, screen and line points, planes and stars, built off the scene or at once, and as the in-place draw of fb7ec511d', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      for (const [name, model, size] of [['rich', rich, [[800, 600]]], ['wide', wide, [[400, 600]]]] as Array<[keyof typeof IN_PLACE, () => SceneModel, Array<[number, number]>]>) {
        const once = scenario(model, size, false)
        once.r.dispose()
        const staged = scenario(model, size, true)
        staged.r.dispose()
        expect(staged.all, name).toEqual(once.all)
        expect(digestOf(asBefore(once.all)), `${name}, drawn at once, as before`).toBe(IN_PLACE[name])
        expect(digestOf(asBefore(staged.all)), `${name}, built off the scene`).toBe(IN_PLACE[name])
      }
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the compile, where a composer draws the frame', () => {
  it('compiles into the composer\'s read buffer, the target the frame draws the scene to, and puts the renderer\'s own target back', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const proto = FakeWebGLRenderer.prototype as unknown as Record<string, unknown>
    const own = { name: 'the renderer\'s own' }
    let current: unknown = own
    const into: unknown[] = []
    try {
      proto.getRenderTarget = vi.fn(() => current)
      proto.setRenderTarget = vi.fn((t: unknown) => { current = t })
      proto.compile = vi.fn(() => { into.push(current) })
      const r = made({ quality: 'high' })
      into.length = 0 // the draw's own compile (primeVariants) is the draw's: this is the prepare's
      const composer = gpu.composers[gpu.composers.length - 1] as unknown as { readBuffer?: unknown }
      expect(composer, 'High draws through a composer').toBeDefined()
      const read = { name: 'the read buffer' }
      composer.readBuffer = read
      const ready = vi.fn()
      r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, ready)
      tasks(() => ready.mock.calls.length > 0)
      expect(ready).toHaveBeenCalledTimes(1)
      expect(into, 'compiled once, into the read buffer').toEqual([read])
      expect(current, 'the renderer\'s own target put back').toBe(own)
      r.dispose()
    } finally {
      delete proto.getRenderTarget
      delete proto.setRenderTarget
      delete proto.compile
      vi.useRealTimers()
    }
  })
})

describe('a build dropped while its shaders compile', () => {
  it('is freed at once, and its materials are not asked for again: three.js\'s compileAsync did, and threw from its timer when the map was closed', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const built: THREE.Group[] = []
    const r = made({ stageWorld: (g) => built.push(g) })
    const c = pendingCompiles()
    try {
      const timers = vi.getTimerCount()
      const drops = [() => r.prepare(null), () => r.dispose()]
      for (const [n, drop] of drops.entries()) {
        const ready = vi.fn()
        r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, ready)
        tasks(() => c.asked() > n)
        vi.advanceTimersByTime(50)
        const freed = watchFreed(built[n])
        const reads = c.reads()
        expect(reads).toBeGreaterThan(0)
        drop()
        expect(freed().every(Boolean)).toBe(true)
        expect(vi.getTimerCount(), 'nothing waits on').toBeLessThanOrEqual(timers)
        vi.advanceTimersByTime(5_000)
        expect(c.reads()).toBe(reads)
        expect(ready).not.toHaveBeenCalled()
      }
    } finally {
      c.done()
      vi.useRealTimers()
    }
  })

  it('a program taken away while it is waited for (the context lost and given back) is waited for no longer', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const r = made()
    const c = pendingCompiles()
    try {
      const ready = vi.fn()
      r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, ready)
      tasks(() => c.asked() > 0)
      ;(rendererOf() as unknown as { properties: unknown }).properties = { get: () => ({}) }
      vi.advanceTimersByTime(10)
      expect(ready).toHaveBeenCalledTimes(1)
      r.dispose()
    } finally {
      c.done()
      vi.useRealTimers()
    }
  })

  it('a theme change while it compiles starts the build over in the new theme: the old one is freed once its shaders link and is never ready', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const built: THREE.Group[] = []
    const r = made({ stageWorld: (g) => built.push(g) })
    const roots: unknown[] = []
    const c = pendingCompiles((root) => roots.push(root))
    try {
      const ready = vi.fn()
      r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, ready)
      tasks(() => roots.includes(built[0]))
      r.setTheme('blueprint', BLUEPRINT)
      c.link()
      vi.advanceTimersByTime(10)
      expect(ready, 'a build of the old theme is not ready').not.toHaveBeenCalled()
      expect(built, 'built again').toHaveLength(2)
      expect(built[0].children, 'the old one freed').toHaveLength(0)
      tasks(() => roots.includes(built[1])) // the change of theme compiles things of its own too
      c.link()
      tasks(() => ready.mock.calls.length > 0)
      expect(ready).toHaveBeenCalledTimes(1)
      r.draw(rich(), smallText(), false)
      expect(worldOf(sceneOf()), 'the new build is the one drawn, not one made at the draw').toBe(built[1])
      r.dispose()
    } finally {
      c.done()
      vi.useRealTimers()
    }
  })

  it('a compile that throws frees the build and says it ready: nothing throws out of the slice, and the draw builds the world itself', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const proto = FakeWebGLRenderer.prototype as unknown as Record<string, unknown>
    try {
      const built: THREE.Group[] = []
      const r = made({ stageWorld: (g) => built.push(g), stageCompiled: () => { throw new Error('report failed') } })
      proto.compile = vi.fn(() => { throw new Error('context lost') })
      const ready = vi.fn()
      r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, ready)
      expect(() => tasks(() => ready.mock.calls.length > 0)).not.toThrow()
      expect(ready).toHaveBeenCalledTimes(1)
      expect(built[0].children, 'freed').toHaveLength(0)
      delete proto.compile
      r.draw(rich(), smallText(), false)
      expect(r.isShown('a')).toBe(true)
      expect(worldOf(sceneOf())).not.toBe(built[0])
      r.dispose()
    } finally {
      delete proto.compile
      vi.useRealTimers()
    }
  })
})

describe('a step that throws', () => {
  /** The Object3D.add after `skip` more of them throws, once (the spy is gone after). */
  const boomOnce = (skip = 0): void => {
    let n = 0
    const add = THREE.Object3D.prototype.add
    const spy = vi.spyOn(THREE.Object3D.prototype, 'add').mockImplementation(function (this: THREE.Object3D, ...o: THREE.Object3D[]) {
      if (n++ < skip) return add.apply(this, o as never)
      spy.mockRestore()
      throw new Error('boom')
    })
  }

  it('in a slice drops the build, says it ready, and leaves the world shown; the draw that follows builds the world itself', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const built: THREE.Group[] = []
      const r = made({ stageUnits: 4, stageWorld: (g) => built.push(g) })
      const old = worldOf(sceneOf())
      const oldFreed = watchFreed(old)
      const ready = vi.fn()
      r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, ready)
      boomOnce()
      tasks(() => ready.mock.calls.length > 0)
      expect(ready).toHaveBeenCalledTimes(1)
      expect(built[0].children, 'the half-built world freed').toHaveLength(0)
      expect(worldOf(sceneOf())).toBe(old)
      expect(oldFreed().some(Boolean)).toBe(false)
      r.draw(rich(), smallText(), false)
      expect(r.isShown('a')).toBe(true)
      r.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('in the draw that finishes a build frees the bank, keeps the world shown, and leaves the renderer\'s state as it was', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const built: THREE.Group[] = []
      const r = made({ stageUnits: 2, stageWorld: (g) => built.push(g) })
      const scene = sceneOf()
      const old = worldOf(scene)
      const oldFreed = watchFreed(old)
      r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, vi.fn())
      vi.advanceTimersByTime(1) // part built
      boomOnce(10)
      expect(() => r.draw(rich(), smallText(), false)).toThrow('boom')
      expect(built[0].children, 'the bank freed').toHaveLength(0)
      expect(worldOf(scene), 'the world shown stays').toBe(old)
      expect(oldFreed().some(Boolean)).toBe(false)
      expect(r.isShown('p')).toBe(true)
      expect(r.isShown('a')).toBe(false)
      // What the draw would redraw (a theme change) is still the world shown, not the one that failed.
      r.setTheme('blueprint', BLUEPRINT)
      expect(r.isShown('p'), 'redrawn from the model drawn before').toBe(true)
      expect(r.isShown('a')).toBe(false)
      r.draw(rich(), smallText(), false)
      expect(r.isShown('a')).toBe(true)
      r.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('in a draw that builds at once frees what was built, keeps the world shown, and leaves the renderer\'s state as it was', () => {
    const r = made()
    const scene = sceneOf()
    const old = worldOf(scene)
    const oldFreed = watchFreed(old)
    const dispose = vi.spyOn(THREE.Material.prototype, 'dispose')
    boomOnce(25) // well into the first buildings
    expect(() => r.draw(rich(), smallText(), false)).toThrow('boom')
    expect(dispose, 'what was built is freed').toHaveBeenCalled()
    expect(worldOf(scene)).toBe(old)
    expect(oldFreed().some(Boolean), 'and only that').toBe(false)
    expect(r.isShown('p')).toBe(true)
    r.setTheme('blueprint', BLUEPRINT)
    expect(r.isShown('p'), 'redrawn from the model drawn before').toBe(true)
    expect(r.isShown('a')).toBe(false)
    r.dispose()
  })
})

// ---------------- LEAD's ruling on the corners (2026-12-11, option A): a frame depends only on the view, never the path ----------------

/** The frame round the world, as plain data: the ground grid (its lines and their reach), the fog, the camera, its planes and the stars. */
function frameOf(r: ThreeRenderer): unknown {
  const scene = sceneOf()
  const grid = scene.children.find((c) => c instanceof THREE.GridHelper) as THREE.GridHelper | undefined
  const pos = grid ? (grid.geometry.attributes.position as THREE.BufferAttribute) : null
  let reach = 0
  if (pos) for (let i = 0; i < pos.count; i++) reach = Math.max(reach, Math.abs(pos.getX(i)), Math.abs(pos.getZ(i)))
  const cam = cameraOf()
  const stars = scene.children.find((c) => c.type === 'Points') as THREE.Points | undefined
  return {
    grid: pos ? [pos.count, reach] : null,
    fog: [hexOf((scene.fog as THREE.FogExp2).color), (scene.fog as THREE.FogExp2).density],
    camera: r.getCamera(),
    planes: [cam.far, cam.near, cam.aspect],
    stars: stars ? [stars.scale.toArray(), (stars.material as THREE.PointsMaterial).size] : null,
  }
}
/**
 * `model` drawn after the view was resized through `before`, then the view resized through `after` (each size a frame
 * shown) and `then` done (a restyle in place, a draw again): the frame's data at rest, and the whole scene's.
 */
function pathOf(model: () => SceneModel, before: Array<[number, number]>, after: Array<[number, number]>, then: (r: ThreeRenderer) => void): { frame: unknown; scene: unknown } {
  const again = seeded()
  const r = made()
  const to = (w: number, hgt: number): void => {
    resizeHost(h.host, w, hgt)
    boxCanvas(r.canvas, w, hgt)
    resized()
    h.frames.step()
  }
  for (const [w, hgt] of before) to(w, hgt)
  again()
  r.draw(model(), smallText(), false)
  h.frames.step()
  for (const [w, hgt] of after) to(w, hgt)
  then(r)
  // At rest: the loop asleep (the fog eases to a resize's density, then is put on it), as a frame is judged.
  for (let i = 0; i < 2000 && h.frames.pending() > 0; i++) h.frames.step()
  expect(h.frames.pending(), 'the loop comes to rest').toBe(0)
  const out = { frame: frameOf(r), scene: inAnyOrder(snapshot(r)) }
  r.dispose()
  return out
}
/**
 * A snapshot with each label's inline style as its declarations sorted: the values compared, not the order the style
 * first set them in (a label styled first at another view sets its properties in another order, to the same values).
 */
function inAnyOrder(snap: unknown): unknown {
  const s = snap as { objs: Array<{ label: { style: string } | null }> }
  for (const o of s.objs) if (o.label) o.label.style = o.label.style.split(';').map((d) => d.trim()).filter(Boolean).sort().join('; ')
  return snap
}
/** The same world drawn fresh at the end of the same resizes: no draw before them. */
const freshOf = (model: () => SceneModel, sizes: Array<[number, number]>): { frame: unknown; scene: unknown } => pathOf(model, sizes, [], () => {})
/** wide() with building b's look changed: a restyle in place (OF-35 (1), a fog step), never a draw. */
const wideFogged = (): SceneModel => {
  const m = wide()
  m.buildings = m.buildings.map((b) => (b.id === 'b' ? { ...b, look: 'fog' as const } : b))
  return m
}

describe('a frame depends only on the view, never the path that came to it (the corners, LEAD option A)', () => {
  const paths: Array<[string, Array<[number, number]>, Array<[number, number]>]> = [
    ['drawn landscape, then narrowed (the grid must grow)', [], [[400, 600]]],
    ['drawn in a tall narrow pane, then widened (the grid must shrink off the corners)', [[300, 900]], [[800, 600]]],
    ['drawn in a tall narrow pane, then dragged wider in steps', [[240, 1000]], [[400, 900], [700, 700], [1100, 600]]],
  ]
  it.each(paths)('resized after the draw, the frame is the one a draw at the final view gives: %s', (_name, before, after) => {
    const fresh = freshOf(wide, [...before, ...after])
    const path = pathOf(wide, before, after, () => {})
    expect(path.frame).toEqual(fresh.frame)
    expect(path.scene, 'the whole scene too: its line tubes, packets and ribbons (OF-44, LEAD option B)').toEqual(fresh.scene)
    const stay = freshOf(wide, before.length ? before : [[800, 600]])
    expect(stay.frame, 'the view the draw was made in frames it otherwise: the comparison means something').not.toEqual(fresh.frame)
  })

  it.each(paths)('resized after the draw and restyled in place, the frame is the one a draw at the final view gives: %s', (_name, before, after) => {
    const fresh = freshOf(wideFogged, [...before, ...after])
    let restyled = false
    const path = pathOf(wide, before, after, (r) => { restyled = r.restyle(wideFogged(), smallText(), false) })
    expect(restyled, 'restyled in place, not drawn again').toBe(true)
    expect(path.frame).toEqual(fresh.frame)
    // The whole scene (OF-44): the same restyle after a draw at the final view. A fog veil's sprites are placed by
    // Math.random as they are made, so the restyle that makes them is the one compared: the same numbers, in order.
    const same = pathOf(wide, [...before, ...after], [], (r) => { r.restyle(wideFogged(), smallText(), false) })
    expect(path.scene, 'the whole scene too (OF-44)').toEqual(same.scene)
  })

  it.each(paths)('resized after the draw and drawn again, the frame is the one a draw at the final view gives: %s', (_name, before, after) => {
    const fresh = freshOf(wide, [...before, ...after])
    const path = pathOf(wide, before, after, (r) => r.draw(wide(), smallText(), false))
    expect(path.frame).toEqual(fresh.frame)
    // The whole scene (OF-44): the same second draw after a draw at the final view (its random numbers, in order).
    const same = pathOf(wide, [...before, ...after], [], (r) => r.draw(wide(), smallText(), false))
    expect(path.scene, 'the whole scene too (OF-44)').toEqual(same.scene)
  })
  it('a resize sizes the grid again keeping its material (no program built again), and a view with no room keeps the size it had', () => {
    const r = made()
    r.draw(wide(), smallText(), false)
    h.frames.step()
    const gridOf = (): THREE.GridHelper => sceneOf().children.find((c) => c instanceof THREE.GridHelper) as THREE.GridHelper
    const lines = (): number => (gridOf().geometry.attributes.position as THREE.BufferAttribute).count
    const mat = gridOf().material
    const at800 = lines()
    const to = (w: number, hgt: number): void => {
      resizeHost(h.host, w, hgt)
      boxCanvas(r.canvas, w, hgt)
      resized()
      h.frames.step()
    }
    to(400, 600)
    const at400 = lines()
    expect(at400, 'a narrower view stands further back: a wider grid').toBeGreaterThan(at800)
    expect(gridOf().material, 'the same material').toBe(mat)
    to(1, 600)
    expect(lines(), 'no room: the size kept').toBe(at400)
    to(0, 0)
    expect(lines(), 'hidden (0 by 0): the size kept').toBe(at400)
    r.draw(wide(), smallText(), false)
    h.frames.step()
    expect(lines(), 'a draw with no room keeps it too').toBe(at400)
    to(800, 600)
    expect(lines(), 'room again: the view\'s grid').toBe(at800)
    r.dispose()
  })
})

// ---------------- LEAD's ruling on OF-44 (2026-12-11, option B): the world's scale comes from the world, never the pane ----------------

/** The world's line sizes as drawn: each line's pick tube radius and each packet's size (the meshes on the lines' own materials). */
function lineSizes(): { tubes: number[]; packets: number[] } {
  const tubes: number[] = []
  const packets: number[] = []
  worldOf(sceneOf()).traverse((o) => {
    const g = (o as THREE.Mesh).geometry
    if (g instanceof THREE.TubeGeometry) tubes.push(g.parameters.radius)
    else if (o.userData.edgeId === undefined && (o as THREE.Mesh).isMesh && ['SphereGeometry', 'OctahedronGeometry', 'BoxGeometry', 'TetrahedronGeometry', 'IcosahedronGeometry'].includes(g?.type ?? '') && ((o as THREE.Mesh).material as THREE.Material).type === 'MeshBasicMaterial' && o.parent === worldOf(sceneOf())) packets.push(o.scale.x)
  })
  return { tubes, packets }
}
const WIDE_TUBE_AT_REF = '2.0912'
const WIDE_PACKET_AT_REF = '1.0500'
/** `model` drawn fresh in a view of `w` by `hgt`: its line sizes. */
function sizesAt(model: () => SceneModel, w: number, hgt: number): { tubes: number[]; packets: number[] } {
  const r = made()
  resizeHost(h.host, w, hgt)
  boxCanvas(r.canvas, w, hgt)
  resized()
  h.frames.step()
  r.draw(model(), smallText(), false)
  h.frames.step()
  const out = lineSizes()
  r.dispose()
  return out
}

describe("the world's scale is the world's own, never the pane's (OF-44, LEAD option B)", () => {
  it('the same world drawn in any view has the same line tubes and packets', () => {
    const ref = sizesAt(wide, 800, 600)
    expect(ref.tubes.length, 'the world has lines to compare').toBeGreaterThan(0)
    expect(ref.packets.length, 'and packets').toBeGreaterThan(0)
    for (const [w, hgt] of [[400, 600], [300, 900], [240, 1000], [1100, 600], [630, 600], [1600, 500]] as const) {
      expect(sizesAt(wide, w, hgt), `drawn at ${w}x${hgt}`).toEqual(ref)
    }
  })
  it('at the reference view (800 by 600, no panels) the widths are the ones a fit there always gave', () => {
    // Pinned before OF-44: a fit at 800 by 600 gave wide() these tubes and packets; the reference fit keeps them.
    const ref = sizesAt(wide, 800, 600)
    expect(ref.tubes.map((t) => t.toFixed(4))).toEqual(ref.tubes.map(() => WIDE_TUBE_AT_REF))
    expect(ref.packets.map((p) => p.toFixed(4))).toEqual(ref.packets.map(() => WIDE_PACKET_AT_REF))
  })
})

/** wide() drawn in a w by hgt view, at the overview (ratio 1) or far back at the districts tier (ratio 6). */
function drawnAt(model: () => SceneModel, w: number, hgt: number, ratio: number, over: StageOpts = {}): ThreeRenderer {
  const r = made(over)
  resizeHost(h.host, w, hgt)
  boxCanvas(r.canvas, w, hgt)
  resized()
  h.frames.step()
  r.draw(model(), smallText(), false)
  h.frames.step()
  if (ratio !== 1) atRatio(r, h.frames, ratio)
  return r
}
/** The thinnest a line's pick tube shows on screen, in CSS pixels: its radius over a pixel's size at each of 21 points along it. */
function tubeHalfWidths(hgt: number): Map<string, number> {
  const cam = cameraOf()
  cam.updateMatrixWorld()
  const fwd = cam.getWorldDirection(new THREE.Vector3())
  const out = new Map<string, number>()
  sceneOf().traverse((o) => {
    const g = (o as THREE.Mesh).geometry
    if (typeof o.userData.edgeId !== 'string' || !(g instanceof THREE.TubeGeometry)) return
    const px = (g.parameters.path as THREE.Curve<THREE.Vector3>).getPoints(20).map((p) => {
      const depth = p.applyMatrix4(o.matrixWorld).sub(cam.position).dot(fwd)
      return (g.parameters.radius * hgt) / (2 * depth * Math.tan((cam.fov * Math.PI) / 360))
    })
    out.set(o.userData.edgeId as string, Math.min(...px))
  })
  return out
}

describe("a line's pick reach is on screen, never below LINE_PICK_MIN_PX in any pane (OF-44, LEAD ruling 3)", () => {
  it('the floor is the reference view\'s reach at the districts zoom (800 by 600, no panels: the thinnest of its lines), or 4 CSS px when wider', () => {
    const r = drawnAt(wide, 800, 600, 6)
    const widths = [...tubeHalfWidths(600).values()]
    r.dispose()
    expect(widths.length, 'the world has lines to measure').toBeGreaterThan(0)
    expect(Math.min(...widths), `the thinnest pick tube at the reference's districts zoom, ${LINE_PICK_REF_PX} px`).toBeCloseTo(LINE_PICK_REF_PX, 2)
    expect(LINE_PICK_MIN_PX).toBe(Math.max(LINE_PICK_REF_PX, 4))
    expect(LINE_PICK_MIN_PX).toBe(4)
  })

  // Each pane at the districts zoom, where a line shows thinnest; the landscape ones at the overview too. A portrait
  // pane's overview has no point of e1 over open ground at all (one in 19 of its points is seen, in front of a
  // building), with or without OF-44: what stands in front of a line is not its reach.
  it.each([[800, 600, 6], [400, 600, 6], [300, 900, 6], [240, 1000, 6], [1600, 500, 6], [800, 600, 1], [400, 600, 1], [1600, 500, 1]])('in a %i by %i view at ratio %i, each line has a point a click picks, and a click within the floor of it picks the line too', (w, hgt, ratio) => {
    const r = drawnAt(wide, w, hgt, ratio)
    for (const id of ratio === 6 ? ['e1', 'e2'] : ['e1']) {
      const at = `${id} at ${w}x${hgt}, ratio ${ratio}`
      const pt = r.screenPoint(id)
      expect(pt, `${at}: a point where a click picks the line`).not.toBeNull()
      expect(r.pick(pt!.x, pt!.y), `${at}: a click there`).toEqual({ kind: 'edge', id })
      const near = 0.9 * LINE_PICK_MIN_PX
      for (let k = 0; k < 8; k++) {
        const x = pt!.x + near * Math.cos((k * Math.PI) / 4)
        const y = pt!.y + near * Math.sin((k * Math.PI) / 4)
        expect(r.pick(x, y), `${at}: a click ${near.toFixed(3)} px off it (${k * 45} degrees)`).toEqual({ kind: 'edge', id })
      }
    }
    r.dispose()
  })

  it('at devicePixelRatio 2 the reach is the same in CSS pixels: the same point, and the same clicks round it pick the line', () => {
    // At the default quality, which draws at the screen's ratio (flat, the other tests', keeps 1).
    const sharp: StageOpts = { quality: DEFAULT_OPTS.quality }
    const at1 = drawnAt(wide, 400, 600, 6, sharp)
    const pts1 = ['e1', 'e2'].map((id) => at1.screenPoint(id))
    at1.dispose()
    vi.stubGlobal('devicePixelRatio', 2)
    const r = drawnAt(wide, 400, 600, 6, sharp)
    expect(rendererOf().pixelRatios.at(-1), 'drawn at ratio 2').toBe(2)
    ;['e1', 'e2'].forEach((id, i) => {
      const pt = r.screenPoint(id)
      expect(pt, `${id}: the point at ratio 1`).toEqual(pts1[i])
      const near = 0.9 * LINE_PICK_MIN_PX
      for (let k = 0; k < 8; k++) {
        expect(r.pick(pt!.x + near * Math.cos((k * Math.PI) / 4), pt!.y + near * Math.sin((k * Math.PI) / 4)), `${id}: ${near} CSS px off it at ratio 2 (${k * 45} degrees)`).toEqual({ kind: 'edge', id })
      }
    })
    r.dispose()
  })

  it('two lines in reach of a click: the nearer on screen takes it, either way round', () => {
    // Two lines side by side over open ground, 14 apart, between buildings 600 apart: far back they show a few px apart.
    const pair = (): SceneModel => ({
      districts: [district('d1', [-300, 0, 0], 20, { hue: 200 }), district('d2', [300, 0, 0], 20, { hue: 40 })],
      buildings: [bldg('a', [-300, 0, 0], { floors: 1, height: 3 }), bldg('b', [300, 0, 0], { floors: 1, height: 3 }), bldg('c', [-300, 0, 14], { floors: 1, height: 3 }), bldg('d', [300, 0, 14], { floors: 1, height: 3 })],
      conduits: [conduit('p', [-300, 3, 0], [300, 3, 0]), conduit('q', [-300, 3, 14], [300, 3, 14])],
      orbs: [],
    })
    const r = drawnAt(pair, 800, 600, 6)
    const p = r.screenPoint('p')
    const q = r.screenPoint('q')
    expect(p).not.toBeNull()
    expect(q).not.toBeNull()
    // The two courses at the same place along them (their middles), within two floors of each other on screen.
    const mid = (id: string): { x: number; y: number } => { const ps = r.linePoints(id); return ps[Math.floor(ps.length / 2)] }
    const mp = mid('p')
    const mq = mid('q')
    const gap = Math.hypot(mq.x - mp.x, mq.y - mp.y)
    expect(gap, 'the two lines are within two floors of each other here').toBeLessThan(2 * LINE_PICK_MIN_PX)
    expect(gap, 'and apart').toBeGreaterThan(1)
    // Each click is off both pick tubes (they alone pick nothing there), so the floor decides, and nearer one wins.
    const tube = Math.max(...tubeHalfWidths(600).values())
    for (const [f, id] of [[0.35, 'p'], [0.65, 'q']] as const) {
      expect(Math.min(f, 1 - f) * gap, 'off both tubes').toBeGreaterThan(tube)
      expect(Math.max(f, 1 - f) * gap, 'in reach of both').toBeLessThan(LINE_PICK_MIN_PX)
      const x = mp.x + f * (mq.x - mp.x)
      const y = mp.y + f * (mq.y - mp.y)
      expect(r.pick(x, y), `${(f * 100).toFixed(0)}% of the way from p to q`).toEqual({ kind: 'edge', id })
    }
    r.dispose()
  })

  it("a building's or orb's tolerance keeps its clicks, though a line is within the floor there: the floor only turns a miss into a line", () => {
    // rich's orb x sits beside e2: these clicks miss both, land within PICK_TOLERANCE_PX of x and within the floor of e2.
    for (const [ratio, x, y] of [[1, 434, 358], [1, 442, 358], [6, 386, 314], [6, 382, 318]] as const) {
      const r = drawnAt(rich, 800, 600, ratio)
      const pts = r.linePoints('e2')
      let d = Infinity
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1]
        const b = pts[i]
        const dx = b.x - a.x
        const dy = b.y - a.y
        const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)))
        d = Math.min(d, Math.hypot(a.x + t * dx - x, a.y + t * dy - y))
      }
      expect(d, `(${x}, ${y}) at ratio ${ratio} is within the floor of e2`).toBeLessThan(LINE_PICK_MIN_PX)
      expect(r.pick(x, y), `(${x}, ${y}) at ratio ${ratio}`).toEqual({ kind: 'node', id: 'x' })
      r.dispose()
    }
  })

  // Every pick on a 4 px grid of the pane, at the overview and at the districts zoom: what the floor gives and takes is
  // pinned (LEAD 12-11, r4 accepted). A change here is a change in what a click or hover picks: show LEAD the pair first.
  const DENSE: Record<string, string> = {
    'rich@1': '835d0a230dd3f57fd4b0d7a0a0719a43eee2eac5',
    'rich@6': '94cab2d65fe71d43b6c42fd237ce43a2caf79212',
    'wide@1': 'c8b75879eb7a4d79d32463aa398819832061c365',
    'wide@6': '3d31e19d092e57788a095ef95faf2275994a55ac',
  }
  it.each([['rich', 800, 600, 1], ['rich', 800, 600, 6], ['wide', 400, 600, 1], ['wide', 400, 600, 6]] as const)('every pick on a 4 px grid of %s in a %i by %i view at ratio %i is the pinned one', (name, w, hgt, ratio) => {
    const r = drawnAt(name === 'rich' ? rich : wide, w, hgt, ratio)
    const picks: string[] = []
    for (let y = 2; y < hgt; y += 4) for (let x = 2; x < w; x += 4) { const p = r.pick(x, y); picks.push(p ? `${p.kind}:${p.id}` : '-') }
    r.dispose()
    expect(createHash('sha1').update(JSON.stringify(picks)).digest('hex'), `${name}@${ratio}`).toBe(DENSE[`${name}@${ratio}`])
  })

  it("the probe's lineReach (TEST ONLY, the e2e hover check): a point 0.9 floors off a line that only the floor picks, one 3 floors off that picks nothing, both on the canvas", () => {
    const r = drawnAt(wide, 800, 600, 6)
    const doc = r.canvas.ownerDocument
    const was = doc.elementFromPoint
    doc.elementFromPoint = (() => r.canvas) as typeof doc.elementFromPoint
    try {
      const reach = r.lineReach()
      expect(reach, 'a line has such a point at the districts zoom').not.toBeNull()
      const { id, near, far, px } = reach!
      expect(px).toBeCloseTo(0.9 * LINE_PICK_MIN_PX, 9)
      expect(r.pick(near.x, near.y)).toEqual({ kind: 'edge', id })
      expect(r.pick(far.x, far.y)).toBeNull()
      // Across the line: near and far on one side of it, 2.1 floors apart, near px from its drawn path.
      expect(Math.hypot(far.x - near.x, far.y - near.y)).toBeCloseTo(2.1 * LINE_PICK_MIN_PX, 6)
      const pts = r.linePoints(id)
      const from = (x: number, y: number): number => {
        let d = Infinity
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1]
          const b = pts[i]
          const dx = b.x - a.x
          const dy = b.y - a.y
          const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)))
          d = Math.min(d, Math.hypot(a.x + t * dx - x, a.y + t * dy - y))
        }
        return d
      }
      expect(from(near.x, near.y)).toBeLessThanOrEqual(px + 1e-6)
      expect(from(far.x, far.y)).toBeGreaterThan(LINE_PICK_MIN_PX)
      // 8 px inside the canvas.
      for (const q of [near, far]) expect(q.x >= 8 && q.x <= 792 && q.y >= 8 && q.y <= 592, `${q.x},${q.y}`).toBe(true)
      // Something over the canvas at every point: none.
      doc.elementFromPoint = (() => doc.body) as typeof doc.elementFromPoint
      expect(r.lineReach()).toBeNull()
    } finally {
      doc.elementFromPoint = was
    }
    r.dispose()
    expect(r.lineReach()).toBeNull()
  })

  it("a line picked by the floor, in a pick that yields, aims the shared ray through the click again (a click picked meanwhile aims it elsewhere)", () => {
    const aimedAt = (units: number | undefined): { calls: number; last: [number, number]; near: { x: number; y: number }; id: string; picked: unknown } => {
      const r = drawnAt(wide, 800, 600, 6, units === undefined ? {} : { lookUnits: units })
      const doc = r.canvas.ownerDocument
      const was = doc.elementFromPoint
      doc.elementFromPoint = (() => r.canvas) as typeof doc.elementFromPoint
      const orig = THREE.Raycaster.prototype.setFromCamera
      const seen: Array<[number, number]> = []
      const spy = vi.spyOn(THREE.Raycaster.prototype, 'setFromCamera').mockImplementation(function (this: THREE.Raycaster, coords, cam) {
        seen.push([coords.x, coords.y])
        return orig.call(this, coords, cam)
      })
      try {
        const reach = r.lineReach()!
        expect(reach, 'a line has a point only the floor picks').not.toBeNull()
        seen.length = 0
        const picked = r.pick(reach.near.x, reach.near.y)
        const rect = r.canvas.getBoundingClientRect()
        const ndc: [number, number] = [((reach.near.x - rect.left) / rect.width) * 2 - 1, -((reach.near.y - rect.top) / rect.height) * 2 + 1]
        expect(seen.length).toBeGreaterThan(0)
        expect(seen[seen.length - 1][0]).toBeCloseTo(ndc[0], 9)
        expect(seen[seen.length - 1][1]).toBeCloseTo(ndc[1], 9)
        return { calls: seen.length, last: seen[seen.length - 1], near: reach.near, id: reach.id, picked }
      } finally {
        spy.mockRestore()
        doc.elementFromPoint = was
        r.dispose()
      }
    }
    const whole = aimedAt(undefined)
    expect(whole.picked).toEqual({ kind: 'edge', id: whole.id })
    // One unit a step: the pick yields between its scans, and aims the ray through the click again after each yield.
    const sliced = aimedAt(1)
    expect(sliced.picked).toEqual({ kind: 'edge', id: sliced.id })
    expect(sliced.calls).toBeGreaterThan(whole.calls)
  })

  /** Answers the canvas at every point of the pane (nothing over it), as lineReach asks; the way back. */
  const overCanvas = (r: ThreeRenderer): (() => void) => {
    const doc = r.canvas.ownerDocument
    const was = doc.elementFromPoint
    doc.elementFromPoint = (() => r.canvas) as typeof doc.elementFromPoint
    return () => { doc.elementFromPoint = was }
  }

  it('lineReach has nothing to measure in a pane with no size', () => {
    const r = drawnAt(rich, 800, 600, 0.5)
    const back = overCanvas(r)
    try {
      boxCanvas(r.canvas, 0, 0)
      expect(r.lineReach()).toBeNull()
      boxCanvas(r.canvas, 800, 0)
      expect(r.lineReach()).toBeNull()
    } finally {
      back()
    }
    r.dispose()
  })

  it("nearer than the districts tier, lineReach reads the tubes of the buildings' tier, and what it gives there is still the floor alone", () => {
    let given = 0
    for (const [name, model] of [['wide', wide], ['rich', rich]] as const) {
      for (const ratio of [0.2, 0.3, 0.4, 0.5, 0.6]) {
        const r = drawnAt(model, 800, 600, ratio)
        const back = overCanvas(r)
        try {
          const reach = r.lineReach()
          if (reach) {
            given++
            expect(r.pick(reach.near.x, reach.near.y), `${name} at ${ratio}`).toEqual({ kind: 'edge', id: reach.id })
            expect(r.pick(reach.far.x, reach.far.y), `${name} at ${ratio}`).toBeNull()
          }
        } finally {
          back()
        }
        r.dispose()
      }
    }
    expect(given, 'some view nearer than the districts has such a point').toBeGreaterThan(0)
  })

  it('a pick object that names a line the world has no record of is no line: neither lineReach nor the floor takes it', () => {
    const r = drawnAt(wide, 800, 600, 6)
    const back = overCanvas(r)
    try {
      const reach = r.lineReach()!
      expect(reach, 'a line has a point only the floor picks').not.toBeNull()
      expect(r.pick(reach.near.x, reach.near.y)).toEqual({ kind: 'edge', id: reach.id })
      // Its pick tubes now name a line that is not there (an id that sorts before every real one, so lineReach reads it first).
      worldOf(sceneOf()).traverse((o) => { if (o.userData.edgeId === reach.id) o.userData.edgeId = '!ghost' })
      expect(r.pick(reach.near.x, reach.near.y), 'the floor leaves the ghost out').toBeNull()
      const next = r.lineReach()
      expect(next?.id, 'the lines that are there are read after it').toBeDefined()
      expect(next?.id).not.toBe('!ghost')
      expect(next?.id).not.toBe(reach.id)
    } finally {
      back()
    }
    r.dispose()
  })

  it('a line wholly beyond the far plane has no point on the screen: lineReach finds none and the floor picks none', () => {
    const r = drawnAt(wide, 800, 600, 6)
    const back = overCanvas(r)
    const cam = cameraOf()
    const far = cam.far
    try {
      const reach = r.lineReach()!
      expect(reach).not.toBeNull()
      expect(r.pick(reach.near.x, reach.near.y)).toEqual({ kind: 'edge', id: reach.id })
      cam.far = cam.near + 0.5
      cam.updateProjectionMatrix()
      expect(r.lineReach()).toBeNull()
      expect(r.pick(reach.near.x, reach.near.y)).toBeNull()
    } finally {
      cam.far = far
      cam.updateProjectionMatrix()
      back()
    }
    r.dispose()
  })

  it('a line with no length on the screen (its two ends one point) is picked at that point, and gives lineReach no segment to cross', () => {
    const zero = (): SceneModel => {
      const m = wide()
      m.conduits = [...m.conduits, conduit('a0', [300, 6, -200], [300, 6, -200], { ctrl: [300, 6, -200] })]
      return m
    }
    const r = drawnAt(zero, 800, 600, 6)
    const back = overCanvas(r)
    try {
      const pt = r.linePoints('a0')[0]
      expect(pt, 'the line is drawn at a point').toBeDefined()
      expect(r.pick(pt.x + 0.5 * LINE_PICK_MIN_PX, pt.y)).toEqual({ kind: 'edge', id: 'a0' })
      expect(r.pick(pt.x + 3 * LINE_PICK_MIN_PX, pt.y)).not.toEqual({ kind: 'edge', id: 'a0' })
      // 'a0' is read first by id: it gives nothing, and the lines after it are read.
      expect(r.lineReach()?.id).not.toBe('a0')
    } finally {
      back()
    }
    r.dispose()
  })

  it('whatever a building beside a line, or another line beside it, takes from lineReach, the point it gives is still the floor alone picking that line', () => {
    // A building near where the first segment lineReach reads begins (a quarter along the line), or a second line beside it.
    const beside: Array<[string, number, number]> = []
    for (const x of [140, 146, 152, 158]) for (let dz = -60; dz <= 60; dz += 2) beside.push(['m', x, dz])
    for (const id of ['e0', 'e3']) for (let dz = -60; dz <= 60; dz += 2) beside.push([id, 0, dz])
    let given = 0
    for (const [id, x, dz] of beside) {
      const r = drawnAt(() => {
        const m = wide()
        if (id === 'm') m.buildings = [...m.buildings, bldg('m', [x, 0, 2 + dz], { floors: 1, height: 4 })]
        else m.conduits = [...m.conduits, conduit(id, [-6, 9, dz], [600, 6, 4 + dz])]
        return m
      }, 800, 600, 6)
      const back = overCanvas(r)
      try {
        const reach = r.lineReach()
        if (reach) {
          given++
          expect(r.pick(reach.near.x, reach.near.y), `${id} at ${x}, ${dz}`).toEqual({ kind: 'edge', id: reach.id })
          expect(r.pick(reach.far.x, reach.far.y), `${id} at ${x}, ${dz}`).toBeNull()
        }
      } finally {
        back()
      }
      r.dispose()
    }
    expect(given).toBeGreaterThan(0)
  })

  it('a click further than the floor from every line, over open ground, picks nothing (the floor is a floor, not a wider net)', () => {
    const r = drawnAt(wide, 400, 600, 6)
    const pt = r.screenPoint('e1')!
    expect(pt).not.toBeNull()
    // Off the line across its course on screen: the course from the line's points either side of the screen point.
    const pts = r.linePoints('e1')
    const k = pts.reduce((b, p, i) => (Math.hypot(p.x - pt.x, p.y - pt.y) < Math.hypot(pts[b].x - pt.x, pts[b].y - pt.y) ? i : b), 0)
    const a = pts[Math.max(0, k - 1)]
    const b = pts[Math.min(pts.length - 1, k + 1)]
    const len = Math.hypot(b.x - a.x, b.y - a.y)
    const nx = -(b.y - a.y) / len
    const ny = (b.x - a.x) / len
    for (const s of [1, -1]) {
      const far = r.pick(pt.x + s * nx * 3 * LINE_PICK_MIN_PX, pt.y + s * ny * 3 * LINE_PICK_MIN_PX)
      expect(far === null || far.kind !== 'edge' || far.id !== 'e1', `a click ${3 * LINE_PICK_MIN_PX} px across the line does not pick it`).toBe(true)
    }
    r.dispose()
  })
})

/** The gain of every plate, slab and orb disc under `root`: each tier has its own. */
const gains = (root: THREE.Object3D): number[] => {
  const out: number[] = []
  root.traverse((o) => {
    const u = ((o as THREE.Mesh).material as THREE.ShaderMaterial | undefined)?.uniforms?.uGain
    if (u) out.push(u.value as number)
  })
  return out
}

describe('a tier changed while a world is built', () => {
  it('is the built world\'s too, once it is drawn', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const drawnAt = (change: boolean): number[] => {
        const r = made({ quality: change ? 'flat' : 'high' })
        const ready = vi.fn()
        r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, ready)
        tasks(() => ready.mock.calls.length > 0)
        if (change) { r.setTier('high'); tasks(() => r.perf().tier === 'high') }
        expect(r.perf().tier).toBe('high')
        r.draw(rich(), smallText(), false)
        const g = gains(worldOf(sceneOf()))
        r.dispose()
        return g
      }
      const always = drawnAt(false)
      expect(always.length).toBeGreaterThan(1)
      expect(drawnAt(true)).toEqual(always)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a build of the very world shown', () => {
  it.each([
    ['a theme change', (r: ThreeRenderer) => { r.setTheme('blueprint', BLUEPRINT) }],
    ['a draw of the world shown', (r: ThreeRenderer) => { r.draw(first(), smallText(), false) }],
  ])('%s that redraws it leaves whoever waits for the build a build, said ready once', (_what, redraw) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const r = made()
      const ready = vi.fn()
      r.prepare({ model: first(), text: smallText(), allEdgeLabels: false }, ready)
      redraw(r)
      expect(ready).not.toHaveBeenCalled()
      tasks(() => ready.mock.calls.length > 0)
      expect(ready).toHaveBeenCalledTimes(1)
      r.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})
