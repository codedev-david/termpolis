// threeRenderer.prepare (DRAG-RESID, option C, the lead's rulings of 20:08:14Z and 20:09:18Z): a regrouped world is
// built off the scene, a slice at a time, each slice within its budget (counted here in units, never in wall-clock
// time), while the old world stays drawn and picked. Its shaders are compiled before it is ready (compileAsync, or a
// timed compile where there is none). The draw() that follows swaps the built world in whole, at the old world's place
// in the scene, its labels with it, and frees the old one. A newer prepare, prepare(null), a theme change and dispose
// each drop a build under way. A draw with nothing built runs the same build and swap back to back: the scene is the
// same either way.
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createThreeRenderer, type RendererOptions, type ThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import type { SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import type { Theme } from '../../../src/renderer/src/world/engine/themes'
import { bldg, boxCanvas, conduit, DEFAULT_OPTS, district, FakeWebGLRenderer, labelTexts, orb, resizeHost, sceneOf, smallCity, smallText, withHarness, worldOf } from './threeHarness'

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

type StageOpts = Pick<RendererOptions, 'stageUnits' | 'stageSlice' | 'stageWorld' | 'stageCompiled'>
/** A renderer at 800 by 600, flat, reduced motion on, its ResizeObserver inert, with first() drawn and a frame shown. */
function made(over: StageOpts = {}): ThreeRenderer {
  vi.stubGlobal('ResizeObserver', class {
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
/** A numbered stand-in for Math.random, started again from the same seed for each build compared. */
function seeded(): () => void {
  let s = 1
  vi.spyOn(Math, 'random').mockImplementation(() => {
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
      // fit 1, districts 2, buildings 4 + 3 + 2, orb 1, slabs 1, two lines 4 each, the tail 1.
      expect(slices.reduce((a, b) => a + b, 0)).toBe(1 + 2 + 4 + 3 + 2 + 1 + 1 + 8 + 1)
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

  it('compiles the built world\'s shaders before it is ready, with the old world hidden, and reports the cost; a renderer with only compile is timed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const proto = FakeWebGLRenderer.prototype as unknown as Record<string, unknown>
    try {
      const built: THREE.Group[] = []
      const compiled: Array<[string, number]> = []
      const asked: Array<{ root: unknown; target: unknown; oldShown: boolean }> = []
      let old: THREE.Group | null = null
      let settle: (() => void) | null = null
      proto.compileAsync = vi.fn((root: THREE.Object3D, _cam: THREE.Camera, target: THREE.Scene) => {
        asked.push({ root, target, oldShown: old?.visible ?? true })
        h.frames.advance(37) // the compile's own synchronous part
        return new Promise<void>((res) => { settle = res })
      })
      const r = made({ stageWorld: (g) => built.push(g), stageCompiled: (how, ms) => compiled.push([how, ms]) })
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
      expect(compiled).toEqual([['async', 37]])
      expect(ready, 'not ready until the shaders are').not.toHaveBeenCalled()
      settle!()
      await Promise.resolve()
      await Promise.resolve()
      expect(ready).toHaveBeenCalledTimes(1)

      // A compile that never settles (a lost context): ready all the same, after its wait.
      const late = vi.fn()
      r.prepare({ model: other(), text: smallText(), allEdgeLabels: false }, late)
      tasks(() => asked.length > 1)
      expect(late).not.toHaveBeenCalled()
      vi.advanceTimersByTime(5_000)
      expect(late).toHaveBeenCalledTimes(1)

      // Only compile: timed, and ready without waiting.
      delete proto.compileAsync
      proto.compile = vi.fn(() => { h.frames.advance(12) })
      const now = vi.fn()
      r.prepare({ model: smallCity(), text: smallText(), allEdgeLabels: false }, now)
      tasks(() => now.mock.calls.length > 0)
      expect(proto.compile).toHaveBeenCalledTimes(1)
      expect(compiled.at(-1)).toEqual(['sync', 12])
      expect(now).toHaveBeenCalledTimes(1)
      r.dispose()
    } finally {
      delete proto.compileAsync
      delete proto.compile
      vi.useRealTimers()
    }
  })

  it('a build left undrawn after ready is kept for the same prepare, and freed by another', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const built: THREE.Group[] = []
      const r = made({ stageWorld: (g) => built.push(g) })
      const one = vi.fn()
      r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, one)
      tasks(() => one.mock.calls.length > 0)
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
      const platform = built[1].children[0].children[0] as THREE.Mesh
      expect(((platform.material as THREE.MeshStandardMaterial).color).getHex()).toBe(new THREE.Color(BLUEPRINT.district).getHex())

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
