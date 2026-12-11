// threeRenderer.prepare (DRAG-RESID, option C, the lead's rulings of 20:08:14Z and 20:09:18Z): a regrouped world is
// built off the scene, a slice at a time, each slice within its budget (counted here in units, never in wall-clock
// time), while the old world stays drawn and picked. Its shaders are compiled before it is ready (compileAsync, or a
// timed compile where there is none). The draw() that follows swaps the built world in whole, at the old world's place
// in the scene, its labels with it, and frees the old one. A newer prepare, prepare(null), a theme change and dispose
// each drop a build under way. A draw with nothing built runs the same build and swap back to back: the scene is the
// same either way.
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createThreeRenderer, type RendererOptions, type ThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import type { SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import { PALETTES, selectColors, type Theme } from '../../../src/renderer/src/world/engine/themes'
import { atRatio, bldg, boxCanvas, cameraOf, conduit, DEFAULT_OPTS, district, FakeWebGLRenderer, gpu, labelTexts, orb, resizeHost, sceneOf, smallCity, smallText, withHarness, worldOf } from './threeHarness'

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

type StageOpts = Pick<RendererOptions, 'stageUnits' | 'stageSlice' | 'stageWorld' | 'stageCompiled' | 'quality'>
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
  again() // a build the draw makes (one built off the scene for another view is built again) starts from the same numbers
  r.draw(model(), smallText(), false)
  h.frames.step()
  return { all: { scene: snapshot(r), seen: observed(r, w, hgt) }, r }
}
/**
 * The same scenario's fingerprint (immediate draw), as the code before the staged build drew it: from fb7ec511d (the look
 * work, LOOK-C, on main with Holotable, the hex plates and the pane-divider hold), the last head without prepare. The
 * first pins, from 2eaa79b87 (468b00c9, 024b014b), were the scene before the look work's ribbons, orb pools and selection mark.
 */
const IN_PLACE = { rich: '62397fde4add629e3fcdca330be7f5b4ca8500cc', wide: '568c9cf2d6bd73191ea44163897668345bc9aa50' }

describe('a world built off the scene, swapped in at a view of another size', () => {
  it.each([
    ['a narrower view, so another scale and grid', [[400, 600]]],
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

  it('keeps the world built when the view changed but its scale did not; frees it and builds again when the scale did', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const built: THREE.Group[] = []
      const a = scenario(rich, [[780, 600]], true, (g) => built.push(g))
      expect(worldOf(sceneOf()), 'a city at scale 1: the build is drawn').toBe(built[0])
      a.r.dispose()
      built.length = 0
      const b = scenario(wide, [[400, 600]], true, (g) => built.push(g))
      expect(worldOf(sceneOf()), 'the scale changed: the world drawn is not the stale build').not.toBe(built[0])
      expect(built[0].children, 'which is freed').toHaveLength(0)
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

  it('asked for again at another scale, a done build is built again off the scene (ready later, not at once) and that build is the one drawn', () => {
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
      expect(two, 'not the build of the other scale, at once').not.toHaveBeenCalled()
      expect(built).toHaveLength(2)
      expect(freed().every(Boolean)).toBe(true)
      tasks(() => two.mock.calls.length > 0)
      expect(two).toHaveBeenCalledTimes(1)
      r.draw(wide(), smallText(), false)
      expect(worldOf(sceneOf())).toBe(built[1])
      r.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a build that finishes at another scale than it began at starts over rather than say it ready', () => {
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
      expect(ready, 'not ready on the stale fit').not.toHaveBeenCalled()
      expect(built).toHaveLength(2)
      tasks(() => ready.mock.calls.length > 0)
      expect(ready).toHaveBeenCalledTimes(1)
      r.draw(wide(), smallText(), false)
      expect(worldOf(sceneOf())).toBe(built[1])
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
  /** compileAsync that settles when the test says (each call's resolver kept). */
  function pendingCompiles(): { settles: Array<() => void>; asked: () => number; done: () => void } {
    const proto = FakeWebGLRenderer.prototype as unknown as Record<string, unknown>
    const settles: Array<() => void> = []
    proto.compileAsync = vi.fn(() => new Promise<void>((res) => { settles.push(res) }))
    return { settles, asked: () => settles.length, done: () => { delete proto.compileAsync } }
  }

  it('is freed once the compile settles, never before; one whose compile never settles is freed after the wait, and the wait timer is cleared once it is freed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const c = pendingCompiles()
    try {
      const built: THREE.Group[] = []
      const r = made({ stageWorld: (g) => built.push(g) })
      const timers = vi.getTimerCount()
      r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, vi.fn())
      tasks(() => c.asked() > 0)
      const freed = watchFreed(built[0])
      r.prepare(null)
      expect(freed().some(Boolean), 'three still reads its materials').toBe(false)
      expect(built[0].children.length).toBeGreaterThan(0)
      c.settles[0]()
      await Promise.resolve()
      await Promise.resolve()
      expect(freed().every(Boolean), 'freed when it settled').toBe(true)
      expect(vi.getTimerCount(), 'the wait timer went with it').toBe(timers)

      r.prepare({ model: other(), text: smallText(), allEdgeLabels: false }, vi.fn())
      tasks(() => c.asked() > 1)
      const never = watchFreed(built[1])
      const disposals = vi.fn()
      const mats: THREE.Material[] = []
      built[1].traverse((o) => { const m = (o as THREE.Mesh).material; if (m) mats.push(...([] as THREE.Material[]).concat(m)) })
      mats[0].addEventListener('dispose', disposals)
      r.prepare(null)
      vi.advanceTimersByTime(1_900)
      expect(never().some(Boolean)).toBe(false)
      vi.advanceTimersByTime(200)
      expect(never().every(Boolean), 'freed after the wait, the compile never settling').toBe(true)
      // A compile that settles after all, after the wait: the build is not freed twice.
      c.settles[1]()
      await Promise.resolve()
      await Promise.resolve()
      expect(disposals, 'freed once').toHaveBeenCalledTimes(1)
      r.dispose()
    } finally {
      c.done()
      vi.useRealTimers()
    }
  })

  it('a theme change while it compiles starts the build over in the new theme: the old one is freed when its compile settles and is never ready', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const c = pendingCompiles()
    try {
      const built: THREE.Group[] = []
      const r = made({ stageWorld: (g) => built.push(g) })
      const ready = vi.fn()
      r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, ready)
      tasks(() => c.asked() > 0)
      r.setTheme('blueprint', BLUEPRINT)
      c.settles[0]()
      await Promise.resolve()
      await Promise.resolve()
      expect(ready, 'a build of the old theme is not ready').not.toHaveBeenCalled()
      expect(built, 'built again').toHaveLength(2)
      expect(built[0].children, 'the old one freed').toHaveLength(0)
      tasks(() => c.asked() > 1)
      c.settles[1]()
      await Promise.resolve()
      await Promise.resolve()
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
      proto.compileAsync = vi.fn(() => { throw new Error('context lost') })
      const r = made({ stageWorld: (g) => built.push(g), stageCompiled: () => { throw new Error('report failed') } })
      const ready = vi.fn()
      r.prepare({ model: rich(), text: smallText(), allEdgeLabels: false }, ready)
      expect(() => tasks(() => ready.mock.calls.length > 0)).not.toThrow()
      expect(ready).toHaveBeenCalledTimes(1)
      expect(built[0].children, 'freed').toHaveLength(0)
      r.draw(rich(), smallText(), false)
      expect(r.isShown('a')).toBe(true)
      expect(worldOf(sceneOf())).not.toBe(built[0])
      r.dispose()
    } finally {
      delete proto.compileAsync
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
  const out = { frame: frameOf(r), scene: snapshot(r) }
  r.dispose()
  return out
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
    const stay = freshOf(wide, before.length ? before : [[800, 600]])
    expect(stay.frame, 'the view the draw was made in frames it otherwise: the comparison means something').not.toEqual(fresh.frame)
  })

  it.each(paths)('resized after the draw and restyled in place, the frame is the one a draw at the final view gives: %s', (_name, before, after) => {
    const fresh = freshOf(wideFogged, [...before, ...after])
    let restyled = false
    const path = pathOf(wide, before, after, (r) => { restyled = r.restyle(wideFogged(), smallText(), false) })
    expect(restyled, 'restyled in place, not drawn again').toBe(true)
    expect(path.frame).toEqual(fresh.frame)
  })

  it.each(paths)('resized after the draw and drawn again, the frame is the one a draw at the final view gives: %s', (_name, before, after) => {
    const fresh = freshOf(wide, [...before, ...after])
    const path = pathOf(wide, before, after, (r) => r.draw(wide(), smallText(), false))
    expect(path.frame).toEqual(fresh.frame)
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
