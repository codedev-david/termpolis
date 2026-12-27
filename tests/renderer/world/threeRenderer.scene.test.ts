// threeRenderer: building the scene (counts, positions, batching, rebuilds without leaks).
// The GPU boundary is faked (threeHarness.ts); the scene graph, geometries and materials are real.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js'
import { createThreeRenderer, EXTRAS, OUTLINE_SCALE } from '../../../src/renderer/src/world/engine/threeRenderer'
import type { SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import { batchCapacity, LINE_ORDER, PLATFORM_ORDER, programOf, SELECT_ORDER, slabsFor } from '../../../src/renderer/src/world/engine/batching'
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js'
import {
  DISC_MIN_RADIUS, DISC_SCALE, holoMarks, layoutExtent, TRACK_SEGMENTS, memberGain, PALETTES, plateColor, DISC_GAIN,
  DISC_Y, GRADE_FRAG, HEX_SIDES, linearRgb, LOOK_CODE, PLATE_FOCUS, PLATE_FOOT, PLATE_FRAG, SLAB_FRAG, SLAB_GAIN,
  SLAB_STATE, SLAB_VERT, TRACK_Y, THEMES, DEFAULT_THEME, PLATE_REACH, ORB_DIM, ORB_GAIN, ORB_SELECTED, orbGeometry, writeOrbStates, SELECT_COLUMN_ALPHA,
  SELECT_COLUMN_FRAG, SELECT_COLUMN_OVER, SELECT_RING,
} from '../../../src/renderer/src/world/engine/themes'
import { atRatio, bldg, boxBatches, boxCanvas, cameraOf, conduit, DEFAULT_OPTS, district, emptyText, gpu, installFrames, labelsOf, makeHost, orb, rendererOf, sceneOf, smallCity, smallText, stageOf, stagePart, withData, type Frames } from './threeHarness'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))

let frames: Frames
let host: HTMLDivElement
beforeEach(() => {
  gpu.reset()
  frames = installFrames()
  host = makeHost(800, 600)
})
afterEach(() => {
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const worldOf = (scene: THREE.Scene): THREE.Group => scene.children.filter((c) => c instanceof THREE.Group)[0] as THREE.Group
const meshesWith = (root: THREE.Object3D, key: string): THREE.Object3D[] => {
  const out: THREE.Object3D[] = []
  root.traverse((o) => { if (o.userData[key] !== undefined) out.push(o) })
  return out
}

const labelTexts = (root: THREE.Object3D, kind: string): string[] => {
  const out: string[] = []
  root.traverse((o) => { if (o instanceof CSS2DObject && o.element.classList.contains('lw-' + kind)) out.push(o.element.textContent ?? '') })
  return out
}

describe('threeRenderer scene build', () => {
  it('sets up the renderer, the composer chain, the lights and the backdrop', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    const gl = rendererOf()
    expect(gl.args).toEqual([{ antialias: false }]) // the city is drawn into the composer's targets, never the canvas
    expect(gl.pixelRatios).toEqual([1])
    expect(gl.sizes[0]).toEqual([800, 600])
    expect(gl.toneMapping).toBe(THREE.ACESFilmicToneMapping)
    expect(gl.toneMappingExposure).toBe(0.95) // look spec §3.3: the white-out budget
    expect(gl.info.autoReset).toBe(false)
    expect(gl.transparentSort).toBeTypeOf('function')
    expect(host.contains(r.canvas)).toBe(true)
    expect(host.querySelector('.lw-labels')).not.toBeNull()
    const [composer] = gpu.composers
    expect(composer.passes.slice(0, 3)).toEqual([gpu.renderPasses[0], gpu.bloomPasses[0], gpu.outputPasses[0]])
    expect(composer.passes).toHaveLength(4)
    expect(composer.passes[3]).toBeInstanceOf(ShaderPass) // the grade, last: on the finished picture, as the spike's
    const bloom = gpu.bloomPasses[0]
    expect([bloom.resolution.x, bloom.resolution.y, bloom.strength, bloom.radius, bloom.threshold]).toEqual([800, 600, 0.6, 0.5, 0.3])
    const scene = sceneOf()
    expect(scene.children.some((c) => c instanceof THREE.AmbientLight)).toBe(true)
    const sun = scene.children.find((c) => c instanceof THREE.DirectionalLight) as THREE.DirectionalLight
    expect(sun.position.toArray()).toEqual([40, 80, 30])
    const points = scene.children.filter((c) => c instanceof THREE.Points) as THREE.Points[]
    expect(points.map((p) => p.geometry.getAttribute('position').count)).toEqual([3500, 1800])
    expect(r.motionState()).toMatchObject({ bloom: true, stars: 3500, dust: 1800 })
    expect(document.getElementById('lumopolis-world-style')).not.toBeNull()
    r.dispose()
  })

  it("draws the city into render targets without samples, so a multisampled canvas would smooth none of it", async () => {
    // The premise of a canvas without multisampling at high quality: three's EffectComposer makes its targets without
    // samples, and the passes draw the city there. Were that to change, the canvas's setting would be worth a new look.
    const { EffectComposer } = await vi.importActual<typeof import('three/examples/jsm/postprocessing/EffectComposer.js')>('three/examples/jsm/postprocessing/EffectComposer.js')
    const stub = { getPixelRatio: () => 1, getSize: (v: THREE.Vector2) => v.set(8, 8) } as unknown as THREE.WebGLRenderer
    const composer = new EffectComposer(stub)
    expect(composer.renderTarget1.samples).toBe(0)
    expect(composer.renderTarget2.samples).toBe(0)
  })

  it('at Flat: no antialias, a 1x ratio, no composer and no dust; frames render straight', () => {
    vi.stubGlobal('devicePixelRatio', 3)
    const r = createThreeRenderer(host, { quality: 'flat', reducedMotion: false })
    const gl = rendererOf()
    expect(gl.args).toEqual([{ antialias: false }])
    expect(gl.pixelRatios).toEqual([1]) // min(3, 1) (look spec §5)
    expect(gpu.composers).toHaveLength(0)
    frames.step()
    expect(gl.renders).toHaveLength(1)
    expect(r.motionState()).toMatchObject({ bloom: false, dust: 0 })
    r.dispose()
  })

  it('draws districts, buildings, lines and orbs with the right counts and positions', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, 600)
    r.draw(smallCity(), smallText(), false)
    frames.step()
    const counts = r.drawnCounts()
    expect(counts).toMatchObject({ buildings: 3, districts: 2, conduits: 2, processShells: 0 })
    const ms = r.motionState()
    expect(ms.platformSides).toEqual({ d1: HEX_SIDES, d2: HEX_SIDES })
    expect(ms.platformLights).toBe(2)
    expect(ms.orbs).toEqual(['x'])
    expect(ms.floorOrder).toEqual({ a: ['a0', 'a1', 'a2'], b: ['b0', 'b1'], c: [] })
    const world = worldOf(sceneOf())
    const nodeMeshes = meshesWith(world, 'nodeId') as THREE.Mesh[]
    expect(new Set(nodeMeshes.map((m) => m.userData.nodeId))).toEqual(new Set(['a', 'b', 'c', 'x']))
    // a stands at (-6, 0, 0): its three floors' groups sit at the floor centres
    const aFloors = nodeMeshes.filter((m) => m.userData.nodeId === 'a')
    expect(aFloors).toHaveLength(3)
    expect(aFloors.map((m) => m.parent!.position.y)).toEqual([1.5, 4.5, 7.5])
    expect(aFloors[0].parent!.parent!.position.toArray()).toEqual([-6, 0, 0])
    const orbMesh = nodeMeshes.find((m) => m.userData.nodeId === 'x')!
    expect(orbMesh.position.y).toBeCloseTo(2.2)
    const edgeIds = meshesWith(world, 'edgeId').map((o) => o.userData.edgeId)
    expect(new Set(edgeIds)).toEqual(new Set(['e1', 'e2']))
    // labels: buildings, floors, districts, lines
    expect(labelTexts(world, 'bldg').sort()).toEqual(['Alpha', 'Beta', 'External', 'Gamma'])
    expect(labelTexts(world, 'floor')).toEqual(['01 a0 4', '02 a1 12', '03 a2 1', '01 b0 2', '02 b1 3'])
    expect(labelTexts(world, 'district')).toEqual(['D1first', 'D2second'])
    expect(labelTexts(world, 'edge')).toEqual(['calls', 'reads'])
    r.dispose()
  })

  it('a backdrop grid sized to the world sits under it', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    r.draw(smallCity(), smallText(), false)
    const grid = sceneOf().children.find((c) => c instanceof THREE.GridHelper) as THREE.GridHelper
    expect(grid.position.y).toBe(-1.3)
    expect((grid.material as THREE.Material).opacity).toBe(0.35)
    r.draw(smallCity(), smallText(), false)
    expect(sceneOf().children.filter((c) => c instanceof THREE.GridHelper)).toHaveLength(1)
    r.dispose()
  })

  it('rebuilding with a changed model adds, removes and updates objects and frees the old ones', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, 600)
    const scene = sceneOf()
    const baseline = scene.children.length
    r.draw(smallCity(), smallText(), false)
    frames.run(3)
    const withWorld = scene.children.length
    const world = worldOf(scene)
    const old: Array<THREE.BufferGeometry | THREE.Material> = []
    world.traverse((o) => {
      const m = o as THREE.Mesh
      if (m.geometry) old.push(m.geometry)
      if (m.material) old.push(...([] as THREE.Material[]).concat(m.material))
    })
    const freed = new Set<unknown>()
    for (const x of old) x.addEventListener('dispose', () => freed.add(x))
    const next: SceneModel = { ...smallCity(), buildings: [bldg('a', [-6, 0, 0], { floors: 5, height: 15 }), bldg('n', [4, 0, -4])], conduits: [] }
    r.draw(next, smallText(), false)
    frames.run(3)
    // the old objects are gone and freed (shared unit geometry excepted)
    const kept = old.filter((x) => !freed.has(x))
    for (const x of kept) expect((x as THREE.BufferGeometry).isBufferGeometry).toBe(true)
    expect(r.drawnCounts()).toMatchObject({ buildings: 2, conduits: 0 })
    expect(r.motionState().floorOrder.a).toEqual(['a0', 'a1', 'a2']) // five floors, three captions
    expect(labelTexts(worldOf(scene), 'edge')).toEqual([])
    expect(host.querySelectorAll('.lw-edge')).toHaveLength(0)
    // the scene's top level holds what it held after the first draw (no stray groups or grids)
    expect(scene.children.length).toBe(withWorld)
    r.draw({ districts: [], buildings: [], conduits: [], orbs: [] }, emptyText(), false)
    frames.step()
    // nothing of the city is left: only the two (now empty) ribbons and the hidden selection mark
    expect(meshesWith(worldOf(scene), 'nodeId')).toHaveLength(0)
    expect(worldOf(scene).children.filter((c) => c.visible)).toHaveLength(0)
    const left = worldOf(scene).children
    expect(left).toHaveLength(3)
    expect(left.filter((c) => c.userData.ribbon !== undefined).map((c) => c.userData.ribbon)).toEqual(['solid', 'dashed'])
    expect(scene.children.length).toBeGreaterThanOrEqual(baseline)
    r.dispose()
  })

  it('batching stays within batchCapacity, and a 600-file model uses the same few draw groups', () => {
    const big = (floors: number): SceneModel => {
      const buildings = Array.from({ length: 60 }, (_, i) => bldg(`b${i}`, [(i % 10) * 12 - 54, 0, Math.floor(i / 10) * 12 - 30], { floors, height: floors * 3 }))
      const conduits = Array.from({ length: 40 }, (_, i) => conduit(`e${i}`, [buildings[i].pos[0], floors * 3, buildings[i].pos[2]], [buildings[i + 1].pos[0], floors * 3, buildings[i + 1].pos[2]]))
      return { districts: [district('d', [0, 0, 0], 80)], buildings, conduits, orbs: [orb('o', [90, 0, 0])] }
    }
    const run = (floors: number): { calls: number; batches: THREE.InstancedMesh[] } => {
      const r = createThreeRenderer(host, DEFAULT_OPTS)
      boxCanvas(r.canvas, 800, 600)
      r.draw(big(floors), emptyText(), false)
      r.setFocus({ ids: new Set(['b0']), edgeIds: new Set() }) // holds the buildings tier
      frames.run(2)
      const scene = sceneOf()
      const batches: THREE.InstancedMesh[] = []
      scene.traverse((o) => { if (o instanceof THREE.InstancedMesh && o.userData.batchRank !== undefined) batches.push(o) })
      const calls = r.drawnCounts().drawCalls
      r.dispose()
      return { calls, batches }
    }
    const tenFloors = run(10) // 600 floors: a 600-file model
    for (const im of tenFloors.batches) {
      expect(im.count).toBeLessThanOrEqual(im.instanceMatrix.count)
      expect(im.instanceMatrix.count).toBe(batchCapacity(im.count, 0))
    }
    // The 40 lines are the two ribbons' calls now, not one call each: the whole city is a dozen or so (12 measured).
    expect(tenFloors.calls).toBeLessThanOrEqual(40)
    expect(tenFloors.calls).toBeGreaterThanOrEqual(10)
    const twoFloors = run(2)
    expect(twoFloors.batches.length).toBe(tenFloors.batches.length)
  })

  it('a device pixel ratio the window does not give (0) counts as 1', () => {
    vi.stubGlobal('devicePixelRatio', 0)
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    expect(rendererOf().pixelRatios).toEqual([1])
    r.dispose()
  })

  it("a box batch draws through the hologram slab shader, its outline in the shader from each instance's edge colour", () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, 600)
    r.draw(smallCity(), smallText(), false)
    r.setFocus({ ids: new Set(['a']), edgeIds: new Set() }) // holds the buildings tier: block batches
    frames.run(2)
    const batches = boxBatches(sceneOf())
    expect(batches.length).toBeGreaterThan(0)
    for (const im of batches) {
      const m = im.material as THREE.ShaderMaterial
      expect([m.customProgramCacheKey(), m.vertexShader, m.fragmentShader]).toEqual(['lw-slab-box', SLAB_VERT, SLAB_FRAG])
      expect(SLAB_VERT).toContain('attribute vec3 lineColor;')
      expect(SLAB_VERT).toContain('vLine = lineColor;')
      expect(im.geometry.attributes.lineColor.itemSize).toBe(3)
      // Additive light, writing no depth: a floor behind another shows through it.
      expect([m.blending, m.depthWrite]).toEqual([THREE.AdditiveBlending, false])
    }
    r.dispose()
  })

  it('a batch outgrown by a redraw is replaced by a bigger one and freed', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, 600)
    r.draw(smallCity(), smallText(), false)
    r.setFocus({ ids: new Set(['a']), edgeIds: new Set() })
    frames.run(2)
    const before = boxBatches(sceneOf())
    expect(before.every((im) => im.instanceMatrix.count === 16)).toBe(true)
    const freed: THREE.InstancedMesh[] = []
    for (const im of before) im.addEventListener('dispose', () => freed.push(im))
    const many = smallCity()
    many.buildings = [...many.buildings, ...Array.from({ length: 40 }, (_, i) => bldg(`n${i}`, [(i % 8) * 6 - 21, 0, Math.floor(i / 8) * 6 - 30]))]
    r.draw(many, smallText(), false)
    r.setFocus({ ids: new Set(['a']), edgeIds: new Set() })
    frames.run(2)
    const after = boxBatches(sceneOf())
    const grown = after.filter((im) => im.instanceMatrix.count > 16)
    expect(grown.length).toBeGreaterThan(0)
    for (const im of grown) expect(im.instanceMatrix.count).toBe(batchCapacity(im.count, 16))
    expect(freed.length).toBeGreaterThan(0)
    for (const im of freed) expect(after).not.toContain(im)
    r.dispose()
  })

  it('a redraw frees the orb pools\' instance buffers with the pools (three frees an InstancedMesh\'s matrix only on its dispose)', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    r.draw({ ...smallCity(), orbs: [orb('x', [30, 0, 40]), orb('y', [0, 0, -90])] }, smallText(), false)
    const pools: THREE.InstancedMesh[] = []
    sceneOf().traverse((o) => { if (o instanceof THREE.InstancedMesh && o.userData.orbs !== undefined) pools.push(o) })
    expect(pools.length).toBeGreaterThan(0)
    const freed = new Set<THREE.InstancedMesh>()
    for (const p of pools) p.addEventListener('dispose', () => freed.add(p))
    r.draw({ ...smallCity(), orbs: [orb('x', [30, 0, 40])] }, smallText(), false)
    expect([...freed]).toEqual(pools)
    const now: THREE.InstancedMesh[] = []
    sceneOf().traverse((o) => { if (o instanceof THREE.InstancedMesh && o.userData.orbs !== undefined) now.push(o) })
    for (const p of now) expect(pools).not.toContain(p)
    r.dispose()
  })

  it('an outgrown batch hands its material to the bigger one, so its program is not built again', () => {
    // three.js frees a shader program with the last material using it: freed with the old batch, the bigger one
    // compiled the same program again (100 to 250 ms in software, inside one frame of a divider drag).
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, 600)
    r.draw(smallCity(), smallText(), false)
    r.setFocus({ ids: new Set(['a']), edgeIds: new Set() })
    frames.run(2)
    const before = boxBatches(sceneOf())
    const mats = before.map((im) => im.material as THREE.Material)
    const freed: THREE.Material[] = []
    for (const m of mats) m.addEventListener('dispose', () => freed.push(m))
    const many = smallCity()
    many.buildings = [...many.buildings, ...Array.from({ length: 40 }, (_, i) => bldg(`n${i}`, [(i % 8) * 6 - 21, 0, Math.floor(i / 8) * 6 - 30]))]
    r.draw(many, smallText(), false)
    r.setFocus({ ids: new Set(['a']), edgeIds: new Set() })
    frames.run(2)
    const grown = boxBatches(sceneOf()).filter((im) => im.instanceMatrix.count > 16)
    expect(grown.length).toBeGreaterThan(0)
    for (const im of grown) expect(mats).toContain(im.material)
    expect(freed).toEqual([])
    r.dispose()
  })

  it('the batch last dropped of each program keeps its material, so the next batch drawn with that program finds it built', () => {
    // A slab clicked at the overview draws the buildings' batches again: their programs, freed with the last
    // materials using them, were built again (155 ms to 1.4 s on macOS, once past world-visual 3's 5 s).
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, 600)
    r.draw(smallCity(), smallText(), false)
    const freed = new Set<THREE.Material>()
    let frees = 0
    const drawn = (): THREE.Material[] => boxBatches(sceneOf()).map((im) => im.material as THREE.Material)
    const watch = (): THREE.Material[] => {
      const ms = drawn()
      for (const m of ms) m.addEventListener('dispose', () => { freed.add(m); frees++ })
      return ms
    }
    r.setFocus({ ids: new Set(['a']), edgeIds: new Set() })
    frames.run(2)
    const first = watch()
    expect(new Set(first.map(programOf)).size).toBe(first.length) // a program each (lit and dimmed)
    r.setFocus(null)
    frames.run(2)
    expect(drawn()).toEqual([]) // no box batch drawn
    expect(freed.size).toBe(0) // their materials kept, and with them their programs
    r.setFocus({ ids: new Set(['a']), edgeIds: new Set() })
    const gl = rendererOf()
    const render = gl.render.bind(gl)
    const freedAtDraw: number[] = []
    gl.render = (scene, camera): void => {
      freedAtDraw.push(freed.size)
      render(scene, camera)
    }
    frames.run(2)
    const second = watch()
    expect(second.map(programOf).sort()).toEqual(first.map(programOf).sort()) // drawn with the programs kept
    expect(freed.size).toBe(0)
    const draws = freedAtDraw.length
    r.setFocus(null)
    frames.run(2)
    // The newer of two materials of a program is kept (it holds the program built for the scene as it is now),
    // and the older freed once the frame dropping the batches is drawn.
    expect([...freed].sort()).toEqual([...first].sort())
    frames.run(2)
    expect(frees).toBe(first.length) // each freed once
    expect(freedAtDraw.length).toBeGreaterThan(draws)
    expect(freedAtDraw[draws]).toBe(0) // the frame dropping them drew with them alive
    r.dispose()
    expect([...freed].sort()).toEqual([...first, ...second].sort()) // closing the view frees the kept ones
    expect(frees).toBe(first.length + second.length)
  })

  it('closing the view frees the batch materials then and there, each once', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, 600)
    r.draw(smallCity(), smallText(), false)
    r.setFocus({ ids: new Set(['a']), edgeIds: new Set() })
    frames.run(2)
    const mats = boxBatches(sceneOf()).map((im) => im.material as THREE.Material)
    expect(mats.length).toBeGreaterThan(0)
    const freed = new Set<THREE.Material>()
    let frees = 0
    for (const m of mats) m.addEventListener('dispose', () => { freed.add(m); frees++ })
    r.dispose()
    expect(freed.size).toBe(mats.length)
    expect(frees).toBe(mats.length) // a material freed twice on close shows
  })
})

describe('threeRenderer Holotable stage', () => {
  /** The disc's uniform values. */
  const discU = (scene: THREE.Scene): Record<string, { value: unknown }> => (stagePart(scene, 'disc')!.material as THREE.ShaderMaterial).uniforms
  /** How many shafts the shafts' mesh draws (each open cylinder of 96 sides is 576 indices), 0 when hidden. */
  const shaftsDrawn = (scene: THREE.Scene): number => {
    const m = stagePart(scene, 'shafts')
    return m && m.visible ? m.geometry.drawRange.count / 576 : 0
  }
  /** The stage parts drawn (each one draw call). */
  const stageDraws = (scene: THREE.Scene): string[] => stageOf(scene).children.filter((c) => c.visible).map((c) => c.userData.stage as string)

  it('the disc radius follows the layout extent', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    const scene = sceneOf()
    expect(stageOf(scene).children).toEqual([]) // no world, no table
    const m: SceneModel = { districts: [district('a', [0, 0, 0], 20), district('b', [40, 0, 0], 10)], buildings: [], conduits: [], orbs: [] }
    r.draw(m, emptyText(), false)
    frames.step()
    // The box round the plates runs -20..50 across and -20..20 down: centre (15, 0), each plate's edge 35 from it.
    expect(layoutExtent(m)).toMatchObject({ center: [15, 0], reach: 35 })
    const disc = stagePart(scene, 'disc')!
    const R = 35 * DISC_SCALE
    expect(discU(scene).uR.value).toBeCloseTo(R, 10)
    expect(disc.position.toArray()).toEqual([15, DISC_Y, 0])
    expect((disc.geometry as THREE.PlaneGeometry).parameters).toMatchObject({ width: R * 2.3, height: R * 2.3 })
    expect(disc.geometry.getAttribute('position').getY(0)).toBeCloseTo(0, 10) // laid flat on the table
    expect(disc.renderOrder).toBeLessThan(0) // drawn first, under the plates (BACKDROP_ORDER)
    const mat = disc.material as THREE.ShaderMaterial
    expect([mat.transparent, mat.depthWrite, mat.blending, mat.extensions.derivatives]).toEqual([true, false, THREE.AdditiveBlending, true])
    // The marks' own disc, in the Holotable palette.
    const mark = holoMarks(m, PALETTES.holotable).stage.find((s) => s.kind === 'disc')
    expect(mark).toMatchObject({ radius: R, center: [15, 0] })
    expect(discU(scene).uCyan.value).toEqual(linearRgb(PALETTES.holotable.holo))
    expect(discU(scene).uAmber.value).toEqual(linearRgb(PALETTES.holotable.attention))
    expect(discU(scene).uGain.value).toBe(DISC_GAIN.bloomed)
    // A world twice as wide: a disc twice the size, and the old one freed: its geometry at once, its material once the
    // next frame is drawn (so the new disc takes its program, T20-FIX).
    const freed: string[] = []
    disc.geometry.addEventListener('dispose', () => { freed.push('geo') })
    mat.addEventListener('dispose', () => { freed.push('mat') })
    r.draw({ ...m, districts: [district('a', [0, 0, 0], 40), district('b', [80, 0, 0], 20)] }, emptyText(), false)
    expect(freed).toEqual(['geo'])
    frames.step()
    expect(freed).toEqual(['geo', 'mat'])
    expect(discU(scene).uR.value).toBeCloseTo(70 * DISC_SCALE, 10)
    expect(stagePart(scene, 'disc')!.position.x).toBe(30)
    // A world without plates still stands on the smallest table; another palette colours it.
    r.setTheme('blueprint', THEMES.blueprint)
    r.draw({ districts: [], buildings: [], conduits: [], orbs: [] }, emptyText(), false)
    expect(discU(scene).uR.value).toBe(DISC_MIN_RADIUS)
    expect(discU(scene).uCyan.value).toEqual(linearRgb(PALETTES.blueprint.holo))
    expect(stagePart(scene, 'disc')!.position.toArray()).toEqual([0, DISC_Y, 0])
    // Dispose frees the stage with the rest.
    const last = stagePart(scene, 'disc')!
    let gone = 0
    last.geometry.addEventListener('dispose', () => { gone++ })
    r.dispose()
    expect(gone).toBe(1)
  })

  it('no track without orbs; the track sits at the orb ring radius', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    const scene = sceneOf()
    r.draw({ ...smallCity(), orbs: [] }, smallText(), false)
    expect(stagePart(scene, 'track')).toBeUndefined()
    // smallCity's one orb stands at (30, 40): 50 from the origin the compiler rings the orbs round.
    r.draw(smallCity(), smallText(), false)
    const track = stagePart(scene, 'track') as unknown as THREE.LineLoop
    expect(track).toBeInstanceOf(THREE.LineLoop)
    const pos = track.geometry.getAttribute('position')
    expect(pos.count).toBe(TRACK_SEGMENTS)
    for (let i = 0; i < pos.count; i += 37) {
      expect(Math.hypot(pos.getX(i), pos.getZ(i))).toBeCloseTo(50, 4)
      expect(pos.getY(i)).toBeCloseTo(TRACK_Y, 6)
    }
    const mat = track.material as THREE.LineBasicMaterial
    expect([mat.transparent, mat.depthWrite, mat.blending]).toEqual([true, false, THREE.AdditiveBlending])
    expect(mat.color.getHex()).toBe(new THREE.Color(PALETTES.holotable.holo).getHex())
    expect(track.renderOrder).toBeLessThan(0)
    // The farthest orb sets the ring.
    r.draw({ ...smallCity(), orbs: [orb('x', [30, 0, 40]), orb('y', [0, 0, -90])] }, smallText(), false)
    const far = (stagePart(scene, 'track') as unknown as THREE.LineLoop).geometry.getAttribute('position')
    expect(Math.hypot(far.getX(0), far.getZ(0))).toBeCloseTo(90, 4)
    r.dispose()
  })

  it('one beam per district rises from the disc to the underside of its plate', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    const scene = sceneOf()
    r.draw(smallCity(), smallText(), false)
    const beams = stagePart(scene, 'beams')!
    const pos = beams.geometry.getAttribute('position')
    expect(pos.count).toBe(2 * 2 * 7) // two open hexagonal prisms (7 vertices round, top and bottom), merged into one draw
    const ys = new Set<number>()
    for (let i = 0; i < pos.count; i++) ys.add(Math.round(pos.getY(i) * 1e5) / 1e5)
    expect([...ys].sort((a, b) => a - b)).toEqual([DISC_Y, PLATE_FOOT])
    // The first prism stands on d1 at the origin inside its rim (radius 20), the second on d2 at (60, 0).
    expect(Math.hypot(pos.getX(0), pos.getZ(0))).toBeCloseTo(20 * 0.86, 4)
    expect(Math.hypot(pos.getX(14) - 60, pos.getZ(14))).toBeCloseTo(16 * 0.86, 4)
    const mat = beams.material as THREE.ShaderMaterial
    expect([mat.transparent, mat.depthWrite, mat.blending, mat.side]).toEqual([true, false, THREE.AdditiveBlending, THREE.DoubleSide])
    // No districts, no beams.
    r.draw({ districts: [], buildings: [], conduits: [], orbs: [orb('x', [5, 0, 5])] }, emptyText(), false)
    expect(stagePart(scene, 'beams')).toBeUndefined()
    r.dispose()
  })

  it('High draws 2 shafts and 1800 dust, Low 1 and 600, Flat none', () => {
    for (const tier of ['high', 'low', 'flat'] as const) {
      gpu.reset()
      const r = createThreeRenderer(host, { quality: tier, reducedMotion: false })
      r.draw(smallCity(), smallText(), false)
      frames.step()
      const scene = sceneOf() // the last frame's (Flat has no composer to read it from before one is drawn)
      const want = { high: [2, 1800], low: [1, 600], flat: [0, 0] }[tier]
      expect([shaftsDrawn(scene), r.motionState().dust], tier).toEqual(want)
      // The disc, the track, the beams and the shafts: one draw each; Flat draws the disc and the track only.
      expect(stageDraws(scene), tier).toEqual(tier === 'flat' ? ['disc', 'track'] : ['disc', 'track', 'beams', 'shafts'])
      r.dispose()
    }
    // The shafts stand on the disc: the wide one as wide as the disc, the narrow one at 62%, their strength per vertex.
    gpu.reset()
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    const scene = sceneOf()
    r.draw(smallCity(), smallText(), false)
    const shafts = stagePart(scene, 'shafts')!
    const R = discU(scene).uR.value as number
    expect(shafts.position.toArray()).toEqual(stagePart(scene, 'disc')!.position.toArray())
    const pos = shafts.geometry.getAttribute('position')
    const k = shafts.geometry.getAttribute('aK')
    expect(k.count).toBe(pos.count)
    expect(Math.hypot(pos.getX(0), pos.getZ(0))).toBeCloseTo(R, 4)
    expect(pos.getY(0)).toBeCloseTo(R * 0.55, 4) // the top ring first; the shaft stands on the disc (its foot at 0)
    expect(k.getX(0)).toBe(1)
    expect(k.getX(pos.count - 1)).toBeCloseTo(0.6, 6)
    expect(Math.hypot(pos.getX(pos.count - 1), pos.getZ(pos.count - 1))).toBeCloseTo(R * 0.62 * 1.02, 4) // the narrow one's foot
    expect(pos.getY(pos.count - 1)).toBeCloseTo(0, 6)
    const mat = shafts.material as THREE.ShaderMaterial
    expect([mat.transparent, mat.depthWrite, mat.blending, mat.side]).toEqual([true, false, THREE.AdditiveBlending, THREE.DoubleSide])
    // A tier change draws its share of the same shafts, and hides the beams at Flat, building nothing again.
    const built = shafts.geometry
    r.setTier('low')
    expect(shaftsDrawn(scene)).toBe(1)
    expect(discU(scene).uGain.value).toBe(DISC_GAIN.bloomed)
    r.setTier('flat')
    expect(stageDraws(scene)).toEqual(['disc', 'track'])
    expect(discU(scene).uGain.value).toBe(DISC_GAIN.flat) // brighter where no bloom adds its glow
    r.setTier('high')
    expect(shaftsDrawn(scene)).toBe(2)
    expect(stageDraws(scene)).toEqual(['disc', 'track', 'beams', 'shafts'])
    expect(stagePart(scene, 'shafts')!.geometry).toBe(built)
    r.dispose()
  })

  it('the grade pass has grain only at High', () => {
    const gradeAt = (i: number): ShaderPass => gpu.composers[i].passes[3] as unknown as ShaderPass
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    const grade = gradeAt(0)
    expect(grade.material.fragmentShader).toBe(GRADE_FRAG)
    expect([grade.uniforms.uVignette.value, grade.uniforms.uGrain.value]).toEqual([0.5, 0.03])
    r.setTier('low')
    expect(gradeAt(0)).toBe(grade) // the same pass
    expect([grade.uniforms.uVignette.value, grade.uniforms.uGrain.value]).toEqual([0.5, 0])
    let freed = 0
    grade.material.addEventListener('dispose', () => { freed++ })
    r.setTier('flat')
    expect(freed).toBe(0) // kept with the composer, for its shader program
    r.setTier('high')
    expect([grade.uniforms.uVignette.value, grade.uniforms.uGrain.value]).toEqual([0.5, 0.03])
    r.dispose()
    expect(freed).toBe(1)
    gpu.reset()
    const low = createThreeRenderer(host, { quality: 'low', reducedMotion: false })
    expect([gradeAt(0).uniforms.uVignette.value, gradeAt(0).uniforms.uGrain.value]).toEqual([0.5, 0])
    low.dispose()
  })

  it('the grain changes at most 2.5 times a second, and never under reduced motion', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    r.draw(smallCity(), smallText(), false)
    const grade = gpu.composers[0].passes[3] as unknown as ShaderPass
    const seeds = new Set<number>()
    for (let i = 0; i < 125; i++) { frames.step(16); seeds.add(grade.uniforms.uSeed.value as number) } // 2 s
    expect(seeds.size).toBeGreaterThan(1)
    expect(seeds.size).toBeLessThanOrEqual(2 * 2.5 + 1)
    r.setReducedMotion(true)
    frames.step(16)
    expect(grade.uniforms.uSeed.value).toBe(0)
    r.dispose()
  })

  it('counts the shader programs that fail to link, in test mode only', () => {
    const plain = createThreeRenderer(host, DEFAULT_OPTS)
    expect(rendererOf().debug.onShaderError).toBeNull()
    // three asks for its error logs unless told not to, and the window stands still for each one.
    expect(rendererOf().debug.checkShaderErrors).toBe(false)
    expect(plain.drawnCounts().shaderErrors).toBe(0)
    plain.dispose()
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const r = createThreeRenderer(host, { ...DEFAULT_OPTS, countShaderErrors: true })
    const { debug } = rendererOf()
    expect(debug.checkShaderErrors).toBe(true)
    debug.onShaderError!({ getProgramInfoLog: () => 'ERROR: 0:12: undeclared identifier' }, {}, {}, {})
    debug.onShaderError!({ getProgramInfoLog: () => null }, {}, {}, {})
    expect(r.drawnCounts().shaderErrors).toBe(2)
    expect(err.mock.calls).toEqual([
      ['[world] a shader program did not link:', 'ERROR: 0:12: undeclared identifier'],
      ['[world] a shader program did not link:', null],
    ])
    r.dispose()
  })
})

describe('threeRenderer hologram slabs and plates', () => {
  const LOOKS = ['solid', 'wire', 'amber', 'fog', 'fading'] as const
  /** One district, a building of each look in it, and a second solid one. */
  const looks = (): SceneModel => ({
    districts: [district('d', [0, 0, 0], 40, { hue: 200, members: 6 })],
    buildings: [
      ...LOOKS.map((look, i) => bldg(look, [i * 10 - 20, 0, 0], { look, floors: 2, height: 6 })),
      bldg('solid2', [0, 0, 12], { floors: 3, height: 9 }),
    ],
    conduits: [],
    orbs: [],
  })
  const slabMat = (im: THREE.InstancedMesh): THREE.ShaderMaterial => im.material as THREE.ShaderMaterial
  const lookOf = (im: THREE.InstancedMesh): number => im.geometry.attributes.aLook.getX(0)
  const holdBuildings = (r: ReturnType<typeof createThreeRenderer>): void => {
    r.setFocus({ ids: new Set(LOOKS), edgeIds: new Set() }) // holds the buildings tier
    frames.run(2)
  }

  it('each Look maps to its own instance pool and draw call', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, 600)
    r.draw(looks(), emptyText(), false)
    holdBuildings(r)
    const pools = boxBatches(sceneOf())
    expect(pools).toHaveLength(LOOKS.length)
    expect(pools.map(lookOf).sort()).toEqual(LOOKS.map((l) => LOOK_CODE[l]).sort())
    for (const im of pools) {
      const m = slabMat(im)
      expect(m).toBeInstanceOf(THREE.ShaderMaterial)
      expect([m.fragmentShader, m.customProgramCacheKey(), m.uniforms.uEdges.value]).toEqual([SLAB_FRAG, 'lw-slab-box', 1])
      // Every instance in a pool is of its look.
      for (let k = 0; k < im.count; k++) expect(im.geometry.attributes.aLook.getX(k)).toBe(lookOf(im))
    }
    // The two solid buildings share one pool (one draw call); the wire and the fading one, whose looks move, are batched too.
    const solid = pools.find((im) => lookOf(im) === LOOK_CODE.solid) as THREE.InstancedMesh
    expect(solid.count).toBe(2)
    for (const id of LOOKS) for (const p of withData(worldOf(sceneOf()), 'nodeId').filter((m) => m.userData.nodeId === id)) expect(p.visible).toBe(false)
    // The pools share one look: the tier's gain reaches them all, and a tier change moves it.
    for (const im of pools) expect(slabMat(im).uniforms.uGain.value).toBe(SLAB_GAIN.bloomed)
    r.setTier('flat')
    for (const im of pools) expect(slabMat(im).uniforms.uGain.value).toBe(SLAB_GAIN.flat)
    r.dispose()
  })

  it("a slab gain scale (test only) scales every pool's gain, at each tier", () => {
    const r = createThreeRenderer(host, { ...DEFAULT_OPTS, slabGainScale: 0.25 })
    boxCanvas(r.canvas, 800, 600)
    r.draw(looks(), emptyText(), false)
    holdBuildings(r)
    const pools = boxBatches(sceneOf())
    expect(pools).toHaveLength(LOOKS.length)
    for (const im of pools) expect(slabMat(im).uniforms.uGain.value).toBe(SLAB_GAIN.bloomed * 0.25)
    // drawn() reports the gain the slabs draw with (what e2e reads to know a dimmed capture is dimmed), and the boxes drawn.
    expect(r.drawnCounts().slabGain).toEqual([SLAB_GAIN.bloomed * 0.25])
    expect(r.drawnCounts().boxes).toBe(pools.reduce((n, im) => n + im.count, 0))
    expect(r.drawnCounts().boxes).toBeGreaterThan(0)
    r.setTier('flat')
    for (const im of pools) expect(slabMat(im).uniforms.uGain.value).toBe(SLAB_GAIN.flat * 0.25)
    expect(r.drawnCounts().slabGain).toEqual([SLAB_GAIN.flat * 0.25])
    r.dispose()
  })

  it('a slab carries its state, its stack, its heat and its edge colour per instance', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, 600)
    const m = looks()
    m.buildings[0].heat = 1
    r.draw(m, emptyText(), false)
    atRatio(r, frames, 0.2) // the floors tier: a floor per instance
    const solid = (): THREE.InstancedMesh => boxBatches(sceneOf()).find((im) => lookOf(im) === LOOK_CODE.solid) as THREE.InstancedMesh
    const column = (name: string): number[] => Array.from({ length: solid().count }, (_, k) => solid().geometry.attributes[name].getX(k))
    expect(solid().count).toBe(5) // 2 + 3 floors
    // The floors above each floor along its tower: 1, 0 for the two-floor one; 2, 1, 0 for the three.
    expect(column('aStack').sort()).toEqual([0, 0, 1, 1, 2])
    expect(column('aState').every((s) => s === SLAB_STATE.rest)).toBe(true)
    expect(column('aHeat').filter((v) => v > 0)).toHaveLength(2) // the hot building's two floors
    // The amber look's edges are amber.
    const amber = boxBatches(sceneOf()).find((im) => lookOf(im) === LOOK_CODE.amber) as THREE.InstancedMesh
    const lc = amber.geometry.attributes.lineColor
    const want = new THREE.Color(PALETTES.holotable.attention)
    expect([lc.getX(0), lc.getY(0), lc.getZ(0)].map((v) => +v.toFixed(4))).toEqual([want.r, want.g, want.b].map((v) => +Math.fround(v).toFixed(4)))
    // Selected, hovered, related (in the focus), dimmed (out of it).
    r.setFocus({ ids: new Set(['solid', 'solid2']), edgeIds: new Set() })
    r.setSelected('solid')
    frames.step()
    expect(column('aState').sort()).toEqual([SLAB_STATE.related, SLAB_STATE.related, SLAB_STATE.related, SLAB_STATE.selected, SLAB_STATE.selected])
    r.setHovered('solid2')
    frames.step()
    expect(column('aState').sort()).toEqual([SLAB_STATE.hovered, SLAB_STATE.hovered, SLAB_STATE.hovered, SLAB_STATE.selected, SLAB_STATE.selected])
    const wire = boxBatches(sceneOf()).find((im) => lookOf(im) === LOOK_CODE.wire) as THREE.InstancedMesh
    expect(wire.geometry.attributes.aState.getX(0)).toBe(SLAB_STATE.dimmed)
    // The selection alone moving (the focus as it was) moves the states too.
    r.setHovered(null)
    frames.step()
    r.setSelected('solid2')
    frames.step()
    expect(column('aState').sort()).toEqual([SLAB_STATE.related, SLAB_STATE.related, SLAB_STATE.selected, SLAB_STATE.selected, SLAB_STATE.selected])
    r.dispose()
  })

  it('the scan lines move with time at High and Low, stand still at Flat and under reduced motion; the wire and the fading pulse', () => {
    const run = (opts: typeof DEFAULT_OPTS): THREE.ShaderMaterial => {
      const r = createThreeRenderer(host, opts)
      boxCanvas(r.canvas, 800, 600)
      r.draw(looks(), emptyText(), false)
      holdBuildings(r)
      frames.run(3, 200)
      // At Flat there is no render pass: its scene is the renderer's last render (sceneOf would find the earlier run's pass).
      const gl = rendererOf()
      const m = slabMat(boxBatches(opts.quality === 'flat' ? gl.renders[gl.renders.length - 1].scene as THREE.Scene : sceneOf())[0])
      r.dispose()
      return m
    }
    const high = run(DEFAULT_OPTS)
    expect(high.uniforms.uTime.value).toBeGreaterThan(0)
    expect(high.uniforms.uWire.value).toBeGreaterThan(0.1)
    expect(high.uniforms.uWire.value).toBeLessThanOrEqual(1)
    expect(high.uniforms.uFade.value).toBeGreaterThan(0)
    expect(high.uniforms.uFade.value).toBeLessThanOrEqual(1)
    expect(run({ ...DEFAULT_OPTS, quality: 'flat' }).uniforms.uTime.value).toBe(0)
    const still = run({ ...DEFAULT_OPTS, reducedMotion: true })
    expect(still.uniforms.uTime.value).toBe(0)
    expect(still.uniforms.uFade.value).toBeCloseTo(0.3 / 0.45, 6) // the fading look's rest (FADE_MID) over its peak
  })

  it('hex plates replace the platforms: one instanced plate per district, six sides each, its lamp kept', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, 600)
    r.draw(smallCity(), smallText(), false)
    frames.step()
    const world = worldOf(sceneOf())
    const plates = meshesWith(world, 'plateIds') as THREE.InstancedMesh[]
    expect(plates).toHaveLength(1)
    const p = plates[0]
    expect(p.userData.plateIds).toEqual(['d1', 'd2'])
    expect(p.count).toBe(2)
    expect([(p.material as THREE.ShaderMaterial).fragmentShader, p.renderOrder]).toEqual([PLATE_FRAG, PLATFORM_ORDER])
    // No platform cylinder is left, and no rim of one.
    const cylinders: THREE.Object3D[] = []
    // (the selection mark's column is a cylinder of its own, not a platform)
    world.traverse((o) => { if ((o as THREE.Mesh).geometry instanceof THREE.CylinderGeometry && !(o instanceof THREE.InstancedMesh) && o.userData.select === undefined) cylinders.push(o) })
    expect(cylinders).toHaveLength(0)
    expect(r.motionState().platformSides).toEqual({ d1: HEX_SIDES, d2: HEX_SIDES })
    expect(r.motionState().platformLights).toBe(2)
    // Coloured as the stage's plate marks are: the district's plate colour by its member gain.
    const c = new THREE.Color()
    p.getColorAt(0, c)
    const want = new THREE.Color(plateColor(200)).multiplyScalar(memberGain(1))
    expect(c.g).toBeCloseTo(want.g, 5)
    r.dispose()
  })

  it('a plate lights with its selected building, eases there by time, and carries the slab signals at the districts tier', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, 600)
    const city = smallCity()
    city.buildings[2].look = 'fog'
    city.buildings[0].outline = true
    r.draw(city, smallText(), false)
    frames.step()
    const p = meshesWith(worldOf(sceneOf()), 'plateIds')[0] as THREE.InstancedMesh
    const at = p.geometry.attributes
    const pm = p.material as THREE.ShaderMaterial
    expect([at.aLook.getX(1), at.aOutline.getX(0), at.aOutline.getX(1)]).toEqual([LOOK_CODE.fog, 1, 0])
    r.setFocus({ ids: new Set(['a', 'b']), edgeIds: new Set() }) // the selection's focus: d2's part is out of it
    r.setSelected('a')
    frames.step(16)
    const early = at.aFocus.getX(0)
    expect(early).toBeGreaterThan(0)
    expect(early).toBeLessThan(PLATE_FOCUS.selected)
    expect(at.aWave.getX(0)).toBeGreaterThan(0) // a newly selected plate's wave
    frames.run(120)
    expect(at.aFocus.getX(0)).toBeCloseTo(PLATE_FOCUS.selected, 5)
    expect(at.aFocus.getX(1)).toBeCloseTo(PLATE_FOCUS.dimmed, 5) // in no focus of the selection
    // A hovered part lights its plate, out of the focus or not; let go, the plate dims again.
    r.setHovered('c')
    frames.run(120)
    expect(at.aFocus.getX(1)).toBeCloseTo(PLATE_FOCUS.lit, 5)
    r.setHovered(null)
    frames.run(120)
    expect(at.aFocus.getX(1)).toBeCloseTo(PLATE_FOCUS.dimmed, 5)
    r.setFocus(null)
    r.setSelected(null)
    frames.run(120)
    expect(at.aFocus.getX(0)).toBeCloseTo(PLATE_FOCUS.rest, 5)
    // The signals show on the plate only from far away.
    atRatio(r, frames, 0.2)
    expect(pm.uniforms.uFar.value).toBe(0)
    atRatio(r, frames, 3)
    expect(r.drawnCounts().tier).toBe('districts')
    expect(pm.uniforms.uFar.value).toBe(1)
    // The districts' slabs draw through the slab shader too, without box edges (theirs are lines).
    const slabs = worldOf(sceneOf()).children.filter((c) => Array.isArray(c.userData.slabIds)) as THREE.InstancedMesh[]
    for (const s of slabs) {
      expect((s.material as THREE.ShaderMaterial).customProgramCacheKey()).toBe('lw-slab-hex')
      expect((s.material as THREE.ShaderMaterial).uniforms.uEdges.value).toBe(0)
    }
    r.dispose()
  })

  it('a change rising in a district sends a wave across its plate; an empty city builds no plate', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, 600)
    r.draw(smallCity(), smallText(), false)
    frames.step()
    const p = meshesWith(worldOf(sceneOf()), 'plateIds')[0] as THREE.InstancedMesh
    r.animateChanges({ rise: ['c'], pulse: [] })
    frames.step()
    expect(p.geometry.attributes.aWave.getX(1)).toBeGreaterThan(0)
    expect(p.geometry.attributes.aWave.getX(0)).toBe(0)
    r.draw({ districts: [], buildings: [], conduits: [], orbs: [] }, emptyText(), false)
    frames.step()
    expect(meshesWith(worldOf(sceneOf()), 'plateIds')).toHaveLength(0)
    r.dispose()
  })
})

describe('threeRenderer hologram: draw calls, the blend the GPU allows, hexagons and freeing', () => {
  /**
   * A fixed city with lines: d1 with a planned part in it (its slab ringed), d2 all fogged, d3 wire and
   * amber (a solid slab), and `edges` lines among the six buildings, a third of them dashed.
   */
  const wired = (edges: number): SceneModel => {
    const buildings = [
      bldg('a', [-6, 0, 0], { floors: 3, height: 9 }),
      bldg('b', [6, 0, 4], { floors: 2, height: 6, outline: true }),
      bldg('c', [60, 0, 0], { floors: 1, height: 4, look: 'fog' }),
      bldg('d', [64, 0, 6], { floors: 2, height: 6, look: 'fog' }),
      bldg('e', [0, 0, 60], { floors: 4, height: 12, look: 'wire' }),
      bldg('f', [6, 0, 66], { floors: 2, height: 6, look: 'amber' }),
    ]
    const conduits = Array.from({ length: edges }, (_, i) => {
      const f = buildings[i % 6]
      const t = buildings[(i + 1 + (i % 5)) % 6]
      return conduit(`e${i}`, [f.pos[0], f.height, f.pos[2]], [t.pos[0], t.height, t.pos[2]], { dashed: i % 3 === 0 })
    })
    const districts = [district('d1', [0, 0, 0], 20, { hue: 200 }), district('d2', [60, 0, 0], 20, { hue: 40 }), district('d3', [0, 0, 60], 20, { hue: 300 })]
    return { districts, buildings, conduits, orbs: [] }
  }
  /** The scene the renderer drew last (at Flat there is no render pass to ask). */
  const lastScene = (): THREE.Scene => { const gl = rendererOf(); return gl.renders[gl.renders.length - 1].scene as THREE.Scene }
  /** The hologram's own meshes: the district slabs, their outlines and ring, the plates, and the building pools (the slab material on the boxes). */
  const hologramMeshes = (scene: THREE.Scene): THREE.Object3D[] => [
    ...worldOf(scene).children.filter((c) => Array.isArray(c.userData.slabIds) || Array.isArray(c.userData.plateIds) || ((c as THREE.LineSegments).isLineSegments === true && c.renderOrder === LINE_ORDER / 2)),
    ...boxBatches(scene),
  ]
  /**
   * The frame's draw calls (drawnCounts), and those of the same frame drawn again with the hologram's
   * meshes hidden. The fakes count the scene's own draws only: FakeEffectComposer renders its RenderPass
   * and nothing else, so the bloom, grade and output passes at High and Low are in neither number.
   */
  const drawsAt = (quality: 'high' | 'low' | 'flat', ratio: number, edges: number): { tier: string; total: number; without: number } => {
    const r = createThreeRenderer(host, { ...DEFAULT_OPTS, quality })
    boxCanvas(r.canvas, 800, 600)
    r.draw(wired(edges), emptyText(), false)
    frames.step()
    atRatio(r, frames, ratio)
    frames.run(3)
    const { tier, drawCalls: total } = r.drawnCounts()
    for (const o of hologramMeshes(lastScene())) o.visible = false
    r.requestFrame()
    frames.step()
    const without = r.drawnCounts().drawCalls
    r.dispose()
    return { tier, total, without }
  }
  const TIERS = ['high', 'low', 'flat'] as const

  it('the slabs and plates take at most 24, 24 and 6 draw calls at the districts tier, and a pool per look present and the plates nearer in', () => {
    // Task 12's share of the overview budget (plan Task 13's required acceptance, coordinator ruling 2026-11-27).
    const SHARE = { high: 24, low: 24, flat: 6 }
    for (const q of TIERS) {
      const far = drawsAt(q, 3, 12)
      expect(far.tier).toBe('districts')
      // A slab and its outline per slab look (solid: d1 and d3; fog: d2), d1's ring, the one plate mesh.
      expect(far.total - far.without).toBe(2 * 2 + 1 + 1)
      expect(far.total - far.without).toBeLessThanOrEqual(SHARE[q])
      const near = drawsAt(q, 0.5, 12)
      expect(near.tier).toBe('buildings')
      // A pool per look present (solid, fog, wire, amber), the plate mesh: the slabs stand in for the boxes, adding none.
      expect(near.total - near.without).toBe(4 + 1)
    }
  })

  // Plan Task 13's required acceptance (coordinator ruling 2026-11-27): the lines are two merged light ribbons, so
  // their number no longer adds draw calls.
  it('the overview of a city of 400 lines stays within 80, 55 and 40 draw calls at High, Low and Flat', () => {
    const BUDGET = { high: 80, low: 55, flat: 40 }
    for (const q of TIERS) expect(drawsAt(q, 1, 400).total).toBeLessThanOrEqual(BUDGET[q])
  })

  it("from far away each district's box on screen runs from its plate's halo to the top of its slab's outline, and nearer in there is none", () => {
    const districts = [district('a', [0, 0, 0], 20), district('b', [70, 0, 10], 12)]
    const buildings = [bldg('x', [0, 0, 0], { floors: 6, height: 18 }), bldg('y', [70, 0, 10])]
    const r = createThreeRenderer(host, { quality: 'flat', reducedMotion: true })
    boxCanvas(r.canvas, 800, 600)
    r.draw({ districts, buildings, conduits: [], orbs: [] }, emptyText(), false)
    frames.step()
    atRatio(r, frames, 3)
    frames.run(3)
    const far = r.drawnCounts()
    expect(far.tier).toBe('districts')
    const cam = cameraOf()
    cam.updateMatrixWorld()
    const v = new THREE.Vector3()
    // The eight corners of the plate's quad (PLATE_REACH of the radius) up to the outline's top (OUTLINE_SCALE of the slab's height).
    const expected = slabsFor(districts, buildings).map((sl, i) => {
      const reach = districts[i].radius * PLATE_REACH
      const xs: number[] = []
      const ys: number[] = []
      for (let k = 0; k < 8; k++) {
        v.set(sl.x + (k & 1 ? reach : -reach), sl.y + (k & 2 ? sl.height * OUTLINE_SCALE : 0), sl.z + (k & 4 ? reach : -reach)).project(cam)
        xs.push(((v.x + 1) / 2) * 800)
        ys.push(((1 - v.y) / 2) * 600)
      }
      return { id: sl.id, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] }
    })
    expect(far.districtBoxes.map((d) => d.id)).toEqual(['a', 'b'])
    far.districtBoxes.forEach((d, i) => {
      expect(d.box).not.toBeNull()
      d.box?.forEach((n, k) => expect(n).toBeCloseTo(expected[i].box[k], 3))
    })
    atRatio(r, frames, 0.5)
    expect(r.drawnCounts().tier).toBe('buildings')
    expect(r.drawnCounts().districtBoxes).toEqual([])
    r.dispose()
  })

  it('a hidden district (test only) loses its plate, its slab outline and its ring and nothing else: its slab fill, the others, the buildings, the floors, the stage, the lines, the labels, picking and the framing are as they were', () => {
    const districts = [district('a', [0, 0, 0], 20), district('b', [70, 0, 10], 12)]
    // y is a planned part: its slab wears the proposed-colour ring, which is the slab's too.
    const buildings = [bldg('x', [0, 0, 0], { floors: 6, height: 18 }), bldg('y', [70, 0, 10], { outline: true })]
    // A line from x to y (its ends at the buildings' places): from far away they stand on the two slabs' tops (slabHeight).
    const conduits = [conduit('e1', [0, 0, 0], [70, 0, 10])]
    const text = emptyText({ districts: { a: 'Alpha', b: 'Beta' }, edges: { e1: 'calls' }, labels: { x: 'Ex', y: 'Why' } })
    const centre = { a: [0, 0], b: [70, 10] } as const
    const drawn = (o: THREE.Object3D): boolean => ((o as THREE.Mesh).material as THREE.Material).visible
    /** Instance k of an instanced mesh: its matrix and, when it has one, its colour. */
    const instance = (im: THREE.InstancedMesh, k: number): number[] => [
      ...Array.from(im.instanceMatrix.array.slice(k * 16, k * 16 + 16)),
      ...(im.instanceColor ? Array.from(im.instanceColor.array.slice(k * 3, k * 3 + 3)) : []),
    ]
    /** Each instance of the meshes whose userData[key] names their districts, by district. */
    const byDistrict = (world: THREE.Object3D, key: 'plateIds' | 'slabIds', onlyDrawn = true): Record<string, number[][]> => {
      const out: Record<string, number[][]> = {}
      for (const im of meshesWith(world, key).filter((o) => !onlyDrawn || drawn(o)) as THREE.InstancedMesh[]) {
        expect(im.count).toBe((im.userData[key] as string[]).length)
        ;(im.userData[key] as string[]).forEach((id, k) => (out[id] ??= []).push(instance(im, k)))
      }
      return out
    }
    /** The slab outlines' and rings' vertices (position and colour), by the district whose slab each is on. */
    const outlineOf = (world: THREE.Object3D): Record<string, number[][]> => {
      const out: Record<string, number[][]> = {}
      const lines = world.children.filter((c) => (c as THREE.LineSegments).isLineSegments === true && c.renderOrder === LINE_ORDER / 2 && drawn(c)) as THREE.LineSegments[]
      for (const o of lines) {
        const pos = o.geometry.attributes.position
        const col = o.geometry.attributes.color
        for (let k = 0; k < pos.count; k++) {
          const id = Math.hypot(pos.getX(k) - centre.a[0], pos.getZ(k) - centre.a[1]) < Math.hypot(pos.getX(k) - centre.b[0], pos.getZ(k) - centre.b[1]) ? 'a' : 'b'
          ;(out[id] ??= []).push([pos.getX(k), pos.getY(k), pos.getZ(k), ...(col ? [col.getX(k), col.getY(k), col.getZ(k)] : [])])
        }
      }
      return out
    }
    /** Every building box drawn: its pool's look and its matrix, in a fixed order. */
    const boxes = (): string[] => boxBatches(sceneOf()).flatMap((im) => Array.from({ length: im.count }, (_, k) => `${im.geometry.attributes.aLook.getX(k)}:${instance(im, k).map((n) => n.toFixed(6)).join(',')}`)).sort()
    const shot = (hideDistricts?: string[]) => {
      const r = createThreeRenderer(host, { quality: 'flat', reducedMotion: true, ...(hideDistricts ? { hideDistricts } : {}) })
      boxCanvas(r.canvas, 800, 600)
      r.draw({ districts, buildings, conduits, orbs: [] }, text, false)
      frames.step()
      // The framing: the overview, and a flight to each district's buildings.
      const framing: unknown[] = []
      for (const ids of [null, ['x'], ['y'], ['x', 'y']]) {
        void (ids ? r.frame(ids, true) : r.overview(true))
        framing.push(r.getCamera())
      }
      atRatio(r, frames, 3)
      frames.run(3)
      const world = worldOf(sceneOf())
      const disc = stagePart(sceneOf(), 'disc') as THREE.Mesh
      const far = {
        tier: r.drawnCounts().tier,
        slabsDrawn: r.drawnCounts().slabs,
        districtBoxes: r.drawnCounts().districtBoxes,
        plates: byDistrict(world, 'plateIds'),
        slabs: byDistrict(world, 'slabIds'),
        // Every slab built, drawn or not: what a ray from far away can meet (all of them drawn).
        slabsBuilt: byDistrict(world, 'slabIds', false),
        // The line's course (the drawn line and its pick tube), its ends on the slabs' tops. Only the conduits' ribbons
        // (one mesh for the solid lines, one for the dashed, each hidden while it has no line) sit at LINE_ORDER on their
        // own; the packets' batches there are instanced.
        lines: world.children.filter((c) => c.renderOrder === LINE_ORDER && c.visible && (c as THREE.InstancedMesh).isInstancedMesh !== true).map((c) => Array.from((c as THREE.Mesh).geometry.attributes.position.array)),
        pickTubes: meshesWith(world, 'edgeId').map((o) => [o.userData.edgeId, Array.from((o as THREE.Mesh).geometry.attributes.position.array)]),
        // The labels: each one's words, its place and how it is shown (the layout keeps them off the slabs' boxes).
        labels: ['district', 'bldg', 'floor', 'edge'].flatMap((k) => labelsOf(sceneOf(), k).map((o) => [k, o.element.textContent, o.position.toArray(), o.visible, o.element.style.cssText])),
        // What a click picks, over the whole view and on each district's middle.
        picks: [
          ...Array.from({ length: 15 * 20 }, (_, i) => r.pick(20 + (i % 20) * 40, 20 + Math.floor(i / 20) * 40)),
          ...Object.values(centre).map(([cx, cz]) => {
            const p = new THREE.Vector3(cx, 1, cz).project(cameraOf())
            return r.pick(((p.x + 1) / 2) * 800, ((1 - p.y) / 2) * 600)
          }),
        ],
        outlines: outlineOf(world),
        looks: r.drawnCounts().slabLooks,
        rings: world.children.filter((c) => (c as THREE.LineSegments).isLineSegments === true && c.renderOrder === LINE_ORDER / 2 && !((c as THREE.LineSegments).material as THREE.LineBasicMaterial).vertexColors).length,
        disc: [disc.position.toArray(), (disc.geometry as THREE.PlaneGeometry).parameters, (disc.material as THREE.ShaderMaterial).uniforms.uR.value],
        stage: stageOf(sceneOf()).children.map((c) => c.userData.stage as string),
      }
      atRatio(r, frames, 0.5)
      frames.run(2)
      const near = { tier: r.drawnCounts().tier, boxes: boxes() }
      atRatio(r, frames, 0.2)
      frames.run(2)
      const floors = { tier: r.drawnCounts().tier, boxes: boxes() }
      r.dispose()
      return { framing, far, near, floors }
    }
    const all = shot()
    // By default (and with an empty list) every district has its plate and its slab: production never sets the option.
    expect(all.far.tier).toBe('districts')
    expect(Object.keys(all.far.plates).sort()).toEqual(['a', 'b'])
    expect(Object.keys(all.far.slabs).sort()).toEqual(['a', 'b'])
    expect(Object.keys(all.far.outlines).sort()).toEqual(['a', 'b'])
    expect(all.far.slabsDrawn).toBe(2)
    expect(all.far.rings).toBe(1)
    // The readers below see something to compare: a line, its pick tube, the labels, slabs a click meets, a framing per view.
    // Exactly the one solid ribbon (the one conduit's) and its one pick tube, so a stray mesh at that order shows up.
    expect(all.far.lines.length).toBe(1)
    expect(all.far.pickTubes.map((t) => t[0])).toEqual(['e1'])
    expect(all.far.labels.filter((l) => l[0] === 'district').map((l) => l[1]).sort()).toEqual(['AAlpha', 'BBeta'])
    expect(all.far.picks).toContainEqual({ kind: 'district', id: 'a' })
    expect(all.far.picks).toContainEqual({ kind: 'district', id: 'b' })
    expect(new Set(all.framing.map((f) => JSON.stringify(f))).size).toBeGreaterThan(1)
    expect(shot([])).toEqual(all)
    expect(all.far.slabsBuilt).toEqual(all.far.slabs)
    const hid = shot(['b'])
    // b has no plate and no outline; a's are the same instances, colours and vertices.
    expect(hid.far.plates).toEqual({ a: all.far.plates.a })
    // b's slab fill is drawn as it was, the same instance in the same pool: a click on it picks b as before, so
    // picking is unchanged across the view.
    expect(hid.far.slabs).toEqual(all.far.slabs)
    expect(hid.far.slabsBuilt).toEqual(all.far.slabsBuilt)
    expect(hid.far.picks).toEqual(all.far.picks)
    // The line's ends stand where they stood (b's slab height kept), and so do its pick tube and its label.
    expect(hid.far.lines).toEqual(all.far.lines)
    expect(hid.far.pickTubes).toEqual(all.far.pickTubes)
    // Every label's words, place and showing, b's name included.
    expect(hid.far.labels).toEqual(all.far.labels)
    // The camera frames the city and each part as before.
    expect(hid.framing).toEqual(all.framing)
    expect(hid.far.outlines).toEqual({ a: all.far.outlines.a })
    expect(hid.far.slabsDrawn).toBe(2)
    expect(hid.far.rings).toBe(0)
    // Its height and its signals stay (what its box, the lines' ends and its plate's look are made from).
    expect(hid.far.looks).toEqual(all.far.looks)
    // The stage is sized from the districts, which are all still there: the same disc, the same parts.
    expect(hid.far.disc).toEqual(all.far.disc)
    expect(hid.far.stage).toEqual(all.far.stage)
    // b's box is still given (what a spec compares the shots with and without it in), and a's is where it was.
    expect(hid.far.districtBoxes).toEqual(all.far.districtBoxes)
    // Hiding the first district instead: b keeps its plate, outline and ring, every slab its fill, as they were.
    const hidA = shot(['a'])
    expect(hidA.far.plates).toEqual({ b: all.far.plates.b })
    expect(hidA.far.outlines).toEqual({ b: all.far.outlines.b })
    expect(hidA.far.slabs).toEqual(all.far.slabs)
    expect([hidA.far.slabsDrawn, hidA.far.rings]).toEqual([2, 1])
    expect(hidA.far.picks).toEqual(all.far.picks)
    // Nearer in, every building's boxes and floors are drawn as they were.
    expect([all.near.tier, all.floors.tier]).toEqual(['buildings', 'floors'])
    expect(all.near.boxes.length).toBe(2)
    expect(all.floors.boxes.length).toBe(6 + 3)
    expect(hid.near).toEqual(all.near)
    expect(hid.floors).toEqual(all.floors)
  })

  it('637 conduits draw in two calls: the solid ribbon and the dashed one', () => {
    for (const q of TIERS) {
      const many = drawsAt(q, 1, 637)
      expect(many.total).toBe(drawsAt(q, 1, 30).total) // more lines, no more draw calls
      const r = createThreeRenderer(host, { ...DEFAULT_OPTS, quality: q })
      boxCanvas(r.canvas, 800, 600)
      r.draw(wired(637), emptyText(), false)
      frames.step()
      const ribbons = worldOf(lastScene()).children.filter((c) => c.userData.ribbon !== undefined) as THREE.Mesh[]
      expect(ribbons.map((m) => m.userData.ribbon)).toEqual(['solid', 'dashed'])
      expect(ribbons.every((m) => m.visible && m.renderOrder === LINE_ORDER)).toBe(true)
      const before = r.drawnCounts().drawCalls
      expect(r.motionState().ribbonDraws).toBe(2)
      for (const m of ribbons) m.visible = false
      r.requestFrame()
      frames.step()
      expect(before - r.drawnCounts().drawCalls).toBe(2)
      expect(r.motionState().ribbonDraws).toBe(0)
      // every line is in one of them, the dashed ones (every third here) in the dashed one
      const ms = r.motionState()
      expect(ms.ribbons.solid.length + ms.ribbons.dashed.length).toBe(637)
      expect(ms.ribbons.dashed).toEqual(Array.from({ length: 637 }, (_, i) => `e${i}`).filter((_, i) => i % 3 === 0))
      r.dispose()
    }
  })

  it('an empty ribbon is not drawn, and a city without lines adds no ribbon draw call', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, 600)
    const solidOnly = wired(0)
    solidOnly.conduits = [conduit('s', [-6, 9, 0], [6, 6, 4])]
    r.draw(solidOnly, emptyText(), false)
    frames.step()
    const ribbonsOf = (): THREE.Mesh[] => worldOf(lastScene()).children.filter((c) => c.userData.ribbon !== undefined) as THREE.Mesh[]
    expect(ribbonsOf().map((m) => [m.userData.ribbon, m.visible])).toEqual([['solid', true], ['dashed', false]])
    expect(r.motionState().ribbons).toEqual({ solid: ['s'], dashed: [] })
    expect(r.motionState().ribbonDraws).toBe(1)
    r.draw(wired(0), emptyText(), false)
    frames.step()
    expect(ribbonsOf().map((m) => m.visible)).toEqual([false, false])
    expect(r.motionState().ribbons).toEqual({ solid: [], dashed: [] })
    expect(r.motionState().ribbonDraws).toBe(0)
    r.dispose()
  })

  it("a line's ribbon light is its cargo's colour, a dashed one the ghost colour that pulses, and from far away both ride on the slabs", () => {
    const districts = [district('a', [0, 0, 0], 20), district('b', [70, 0, 10], 12)]
    // Each line runs between two short buildings, so its course on the slabs (as tall as each district's tallest) is not its course on the roofs.
    const buildings = [bldg('x', [0, 0, 0], { floors: 6, height: 18 }), bldg('z', [8, 0, 4], { floors: 1, height: 3 }), bldg('y', [70, 0, 10], { floors: 6, height: 18 }), bldg('w', [74, 0, 14], { floors: 1, height: 3 })]
    const conduits = [conduit('s', [8, 0, 4], [74, 0, 14], { color: '#ff0000' }), conduit('g', [74, 0, 14], [8, 0, 4], { dashed: true, color: '#ff0000' })]
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, 600)
    r.draw({ districts, buildings, conduits, orbs: [] }, emptyText(), false)
    frames.step()
    const [solid, dashed] = worldOf(sceneOf()).children.filter((c) => c.userData.ribbon !== undefined) as Array<THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>>
    expect([solid.userData.ribbon, dashed.userData.ribbon]).toEqual(['solid', 'dashed'])
    // Every vertex of a ribbon carries its line's light: the solid one its cargo's red, the dashed one the theme's ghost.
    const colours = (m: THREE.Mesh): string[] => [...new Set(Array.from({ length: m.geometry.getAttribute('aColor').count }, (_, k) => [0, 1, 2].map((c) => m.geometry.getAttribute('aColor').getComponent(k, c).toFixed(4)).join(',')))]
    const want = (c: THREE.Color): string[] => [c.toArray().map((n) => n.toFixed(4)).join(',')]
    expect(colours(solid)).toEqual(want(new THREE.Color('#ff0000')))
    expect(colours(dashed)).toEqual(want(new THREE.Color(EXTRAS[DEFAULT_THEME].ghost)))
    // The dashed ribbon pulses as the ghosts do: its gain moves from frame to frame, never past its resting gain.
    const gains: number[] = []
    for (let i = 0; i < 12; i++) {
      frames.step(130)
      gains.push(dashed.material.uniforms.uGain.value as number)
    }
    expect(new Set(gains.map((g) => g.toFixed(4))).size).toBeGreaterThan(3)
    expect(Math.max(...gains)).toBeLessThanOrEqual(0.85 + 1e-9)
    expect(Math.min(...gains)).toBeGreaterThanOrEqual(0.85 * 0.1 - 1e-9)
    // From far away (the districts tier) each ribbon draws its course on the slabs, and nearer in its course on the roofs again.
    atRatio(r, frames, 0.5)
    frames.run(2)
    expect(r.drawnCounts().tier).not.toBe('districts')
    const near = { solid: solid.geometry, dashed: dashed.geometry }
    atRatio(r, frames, 3)
    frames.run(3)
    expect(r.drawnCounts().tier).toBe('districts')
    for (const m of [solid, dashed]) {
      const tall = m === solid ? near.solid : near.dashed
      expect(m.geometry).not.toBe(tall)
      expect(Array.from(m.geometry.getAttribute('position').array)).not.toEqual(Array.from(tall.getAttribute('position').array))
      // the same line, so the same light in the same slots
      expect(Array.from(m.geometry.getAttribute('aColor').array)).toEqual(Array.from(tall.getAttribute('aColor').array))
    }
    atRatio(r, frames, 0.5)
    frames.run(2)
    expect(r.drawnCounts().tier).not.toBe('districts')
    expect(solid.geometry).toBe(near.solid)
    expect(dashed.geometry).toBe(near.dashed)
    r.dispose()
  })

  it('the Flat slabs keep the brightest layer where the GPU has MAX blending, and add on the cut gain where it has not', () => {
    const reported: unknown[] = []
    const flatSlabs = (): THREE.ShaderMaterial[] => {
      const r = createThreeRenderer(host, { ...DEFAULT_OPTS, quality: 'flat' })
      boxCanvas(r.canvas, 800, 600)
      r.draw(wired(0), emptyText(), false)
      frames.step()
      atRatio(r, frames, 0.5)
      const scene = lastScene()
      const mats = [...boxBatches(scene), ...worldOf(scene).children.filter((c) => Array.isArray(c.userData.slabIds))].map((m) => (m as THREE.Mesh).material as THREE.ShaderMaterial)
      reported.push(r.drawnCounts().slabBlend)
      r.dispose()
      expect(mats.length).toBeGreaterThan(4)
      return mats
    }
    const blends = (ms: THREE.ShaderMaterial[]): unknown[] => [...new Set(ms.map((m) => `${m.blending}/${m.blendEquation}/${m.uniforms.uGain.value}`))]
    const max = `${THREE.CustomBlending}/${THREE.MaxEquation}/${SLAB_GAIN.flat}`
    const added = `${THREE.AdditiveBlending}/${THREE.AddEquation}/${SLAB_GAIN.flatAdded}`
    expect(blends(flatSlabs())).toEqual([max]) // WebGL 2: MAX is core
    gpu.webgl2 = false
    expect(blends(flatSlabs())).toEqual([added]) // WebGL 1 without EXT_blend_minmax
    gpu.glExtensions.add('EXT_blend_minmax')
    expect(blends(flatSlabs())).toEqual([max])
    // drawn() reports the path the slabs are on (what e2e reads to know it measures MAX, not the fallback).
    expect(reported).toEqual([['max'], ['add'], ['max']])
  })

  it('at Flat a fogged and a fading district still read differently from a lit one, through their plates and outlines', () => {
    // Signoff ruling, WP-LOOK-B Task 12: at Flat the slabs blend by MAX, so a dimmed slab over its brighter plate is lost
    // to the plate. The look must then show where MAX takes nothing away: on the plate under the slab (added, drawn
    // before it, and lit by the look from far away) and on the slab's outline (normal blending, over both). world-engine's
    // 'a fogged and a fading district read differently from a lit one inside its box' measures the same in pixels.
    const FOG_TINT = EXTRAS[DEFAULT_THEME].fogTint // the theme the renderer opens on
    const buildings = [
      bldg('a', [-6, 0, 0]), bldg('b', [6, 0, 4]),
      bldg('c', [60, 0, 0], { look: 'fog' }), bldg('d', [64, 0, 6], { look: 'fog' }),
      bldg('e', [0, 0, 60], { look: 'fading' }), bldg('f', [6, 0, 66], { look: 'fading' }),
    ]
    const at: Record<string, [number, number, number]> = { lit: [0, 0, 0], fog: [60, 0, 0], fading: [0, 0, 60] }
    const districts = Object.entries(at).map(([id, pos]) => district(id, pos, 20, { hue: 200 }))
    const r = createThreeRenderer(host, { quality: 'flat', reducedMotion: true })
    boxCanvas(r.canvas, 800, 600)
    r.draw({ districts, buildings, conduits: [], orbs: [] }, emptyText(), false)
    frames.step()
    atRatio(r, frames, 3)
    frames.run(3)
    const drawn = r.drawnCounts()
    expect(drawn.tier).toBe('districts')
    expect(drawn.slabLooks.map((s) => [s.id, s.fog, s.fading])).toEqual([['lit', false, false], ['fog', true, false], ['fading', false, true]])
    const world = worldOf(lastScene())
    // The case the ruling names: the slabs keep the brightest layer.
    const slabs = world.children.filter((c) => Array.isArray(c.userData.slabIds)) as THREE.InstancedMesh[]
    expect(slabs).toHaveLength(3)
    for (const s of slabs) {
      const m = s.material as THREE.ShaderMaterial
      expect([m.blending, m.blendEquation, m.blendSrc, m.blendDst]).toEqual([THREE.CustomBlending, THREE.MaxEquation, THREE.OneFactor, THREE.OneFactor])
    }
    // The plate: added under the slabs (drawn first), lit by each district's look from far away, the fading one dimmed.
    const plate = world.children.find((c) => Array.isArray(c.userData.plateIds)) as THREE.InstancedMesh
    const pm = plate.material as THREE.ShaderMaterial
    expect(pm.blending).toBe(THREE.AdditiveBlending)
    for (const s of slabs) expect(plate.renderOrder).toBeLessThan(s.renderOrder)
    expect(pm.uniforms.uFar.value).toBe(1)
    const lookAt = (id: string): number => plate.geometry.attributes.aLook.getX((plate.userData.plateIds as string[]).indexOf(id))
    expect([lookAt('lit'), lookAt('fog'), lookAt('fading')]).toEqual([LOOK_CODE.solid, LOOK_CODE.fog, LOOK_CODE.fading])
    expect(pm.uniforms.uFade.value).toBeCloseTo(2 / 3, 5) // FADE_MID over the pulse's peak, held under reduced motion
    // The outlines: drawn as they are, over the plate and the slab; the fogged one washed toward the fog tint, the
    // fading one faded.
    const outlines = world.children.filter((c) => (c as THREE.LineSegments).isLineSegments === true && c.renderOrder === LINE_ORDER / 2 && ((c as THREE.LineSegments).material as THREE.LineBasicMaterial).vertexColors) as THREE.LineSegments[]
    expect(outlines).toHaveLength(3)
    const outlineOf = (id: string): THREE.LineSegments => outlines.find((o) => {
      const p = o.geometry.attributes.position
      return Math.hypot(p.getX(0) - at[id][0], p.getZ(0) - at[id][2]) < 30 // its own district's rim, 60 from the others'
    }) as THREE.LineSegments
    const colourOf = (id: string): THREE.Color => {
      const c = outlineOf(id).geometry.attributes.color
      return new THREE.Color(c.getX(0), c.getY(0), c.getZ(0))
    }
    for (const id of Object.keys(at)) expect((outlineOf(id).material as THREE.LineBasicMaterial).blending).toBe(THREE.NormalBlending)
    expect(colourOf('fog').getHex()).toBe(colourOf('lit').clone().lerp(new THREE.Color(FOG_TINT), 0.4).getHex())
    expect(colourOf('fog').getHex()).not.toBe(colourOf('lit').getHex())
    const fadingLine = outlineOf('fading').material as THREE.LineBasicMaterial
    const litLine = outlineOf('lit').material as THREE.LineBasicMaterial
    expect([fadingLine.transparent, fadingLine.depthWrite]).toEqual([true, false])
    expect(fadingLine.opacity).toBeCloseTo(0.3, 5) // FADE_MID, under reduced motion
    expect([litLine.transparent, litLine.opacity]).toEqual([false, 1])
    r.dispose()
  })

  it('a district slab and its outline are hexagons, their corners where the plate shader puts them', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, 600)
    r.draw(wired(0), emptyText(), false)
    frames.step()
    atRatio(r, frames, 3)
    const world = worldOf(lastScene())
    const slabs = world.children.filter((c) => Array.isArray(c.userData.slabIds)) as THREE.InstancedMesh[]
    for (const s of slabs) expect((s.geometry as THREE.CylinderGeometry).parameters.radialSegments).toBe(HEX_SIDES)
    const centres = new Map<string, THREE.Vector3>()
    for (const s of slabs) {
      (s.userData.slabIds as string[]).forEach((id, k) => {
        const m = new THREE.Matrix4()
        s.getMatrixAt(k, m)
        centres.set(id, new THREE.Vector3().setFromMatrixPosition(m))
      })
    }
    expect([...centres.keys()].sort()).toEqual(['d1', 'd2', 'd3'])
    const outlines = world.children.filter((c) => (c as THREE.LineSegments).isLineSegments === true && c.renderOrder === LINE_ORDER / 2 && ((c as THREE.LineSegments).material as THREE.LineBasicMaterial).vertexColors)
    expect(outlines).toHaveLength(2) // the solid look's and the fog look's
    let corners = 0
    const step = 360 / HEX_SIDES
    for (const o of outlines) {
      const pos = (o as THREE.LineSegments).geometry.attributes.position
      for (let k = 0; k < pos.count; k++) {
        // Each vertex is on a corner of its own district's hexagon: at a multiple of 360 / HEX_SIDES degrees round it.
        const near = [...centres.values()].map((c) => ({ c, d: Math.hypot(pos.getX(k) - c.x, pos.getZ(k) - c.z) })).sort((u, v) => u.d - v.d)[0]
        const deg = (Math.atan2(pos.getX(k) - near.c.x, pos.getZ(k) - near.c.z) * 180) / Math.PI
        expect(Math.abs((((deg % step) + step + step / 2) % step) - step / 2)).toBeLessThan(1e-3)
        corners++
      }
    }
    expect(corners).toBeGreaterThan(3 * HEX_SIDES * 4)
    r.dispose()
  })

  it('a redraw frees the plates once and takes them out of the world, and the renderer does not free them again', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, 600)
    r.draw(smallCity(), smallText(), false)
    frames.step()
    const p = meshesWith(worldOf(sceneOf()), 'plateIds')[0] as THREE.InstancedMesh
    const freed = { geometry: 0, material: 0 }
    p.geometry.addEventListener('dispose', () => { freed.geometry++ })
    ;(p.material as THREE.Material).addEventListener('dispose', () => { freed.material++ })
    r.draw(smallCity(), smallText(), false)
    frames.step()
    expect(freed).toEqual({ geometry: 1, material: 1 })
    expect(p.parent).toBeNull()
    expect(meshesWith(worldOf(sceneOf()), 'plateIds')[0]).not.toBe(p)
    r.dispose()
    expect(freed).toEqual({ geometry: 1, material: 1 })
  })
  it('a hidden district (test only) leaves picking alone where two same-look slabs meet a ray at the same distance', () => {
    // b and c are the same empty district in the same place: every ray meets their slabs at the same distance, and the
    // pick is the one first in instance order (b). a stands apart in the same look.
    const districts = [district('a', [0, 0, 0], 20), district('b', [70, 0, 10], 12), district('c', [70, 0, 10], 12)]
    const picks = (hideDistricts?: string[]): unknown[] => {
      const r = createThreeRenderer(host, { quality: 'flat', reducedMotion: true, ...(hideDistricts ? { hideDistricts } : {}) })
      boxCanvas(r.canvas, 800, 600)
      r.draw({ districts, buildings: [], conduits: [], orbs: [] }, emptyText(), false)
      frames.step()
      atRatio(r, frames, 3)
      frames.run(3)
      expect(r.drawnCounts().tier).toBe('districts')
      expect(r.drawnCounts().slabLooks.map((s) => s.id)).toEqual(['a', 'b', 'c'])
      // Over the whole view, and at points on each slab's top (its middle and a ring at half its radius): from this far
      // the slabs are small, and the grid alone may miss them.
      const onSlabs = districts.flatMap((d) => Array.from({ length: 9 }, (_, k) => {
        const reach = k === 0 ? 0 : d.radius / 2
        const p = new THREE.Vector3(d.pos[0] + reach * Math.cos(k * Math.PI / 4), 1, d.pos[2] + reach * Math.sin(k * Math.PI / 4)).project(cameraOf())
        return r.pick(((p.x + 1) / 2) * 800, ((1 - p.y) / 2) * 600)
      }))
      const out = [...Array.from({ length: 15 * 20 }, (_, i) => r.pick(20 + (i % 20) * 40, 20 + Math.floor(i / 20) * 40)), ...onSlabs]
      r.dispose()
      return out
    }
    const all = picks()
    // The tie is there: b is picked on the slab b and c share, and c never is.
    expect(all).toContainEqual({ kind: 'district', id: 'b' })
    expect(all).not.toContainEqual({ kind: 'district', id: 'c' })
    expect(all).toContainEqual({ kind: 'district', id: 'a' })
    expect(picks(['b'])).toEqual(all)
    expect(picks(['c'])).toEqual(all)
    expect(picks(['a', 'b'])).toEqual(all)
  })

  it('a draw that throws partway leaves the world shown as it was, its own district boxes: neither the last world\'s height under the next districts nor a NaN one', () => {
    const r = createThreeRenderer(host, { quality: 'flat', reducedMotion: true })
    boxCanvas(r.canvas, 800, 600)
    const districts = [district('a', [0, 0, 0], 20), district('b', [70, 0, 10], 12)]
    r.draw({ districts, buildings: [bldg('x', [0, 0, 0], { floors: 6, height: 18 })], conduits: [], orbs: [] }, emptyText(), false)
    frames.step()
    atRatio(r, frames, 3)
    expect(r.drawnCounts().tier).toBe('districts')
    expect(r.drawnCounts().districtBoxes.map((d) => d.id)).toEqual(['a', 'b'])
    // The next world's names throw once its plates are made and before its slabs are (buildBuilding reads them).
    const text = emptyText()
    // Armed for that one draw: the next draw compares its text with this one's (the world it asks no frame for), which reads the names too (LOOKB: A2.1's same-world check).
    let armed = true
    const names = text.labels
    Object.defineProperty(text, 'labels', { get: () => { if (armed) throw new Error('no names'); return names } })
    const next = [district('a', [0, 0, 0], 20), district('n', [-70, 0, 10], 12)]
    expect(() => r.draw({ districts: next, buildings: [bldg('x', [0, 0, 0], { floors: 2, height: 4 })], conduits: [], orbs: [] }, text, false)).toThrow('no names')
    armed = false
    expect(r.drawnCounts().tier).toBe('districts')
    // The next world is built off the scene and swapped in whole (DRAG-RESID): one that throws leaves the world shown
    // whole as it was (a draw in place left none), so its districts and boxes are its own, not the next world's.
    const kept = r.drawnCounts().districtBoxes
    expect(kept.map((d) => d.id)).toEqual(['a', 'b'])
    for (const d of kept) for (const v of d.box ?? [NaN]) expect(Number.isFinite(v)).toBe(true)
    // A whole draw after it gives every district its box again.
    r.draw({ districts: next, buildings: [bldg('x', [0, 0, 0], { floors: 2, height: 4 })], conduits: [], orbs: [] }, emptyText(), false)
    frames.step()
    atRatio(r, frames, 3)
    const boxes = r.drawnCounts().districtBoxes
    expect(boxes.map((d) => d.id)).toEqual(['a', 'n'])
    for (const d of boxes) for (const v of d.box ?? [NaN]) expect(Number.isFinite(v)).toBe(true)
    r.dispose()
  })

  it('the stars are Math.random\'s, as before, and with starSeed (test only) the same sky on every load, spread the same way', () => {
    const starsOf = (seed?: number): Float32Array => {
      const r = createThreeRenderer(host, { ...DEFAULT_OPTS, ...(seed === undefined ? {} : { starSeed: seed }) })
      const pts = sceneOf().children.filter((c) => (c as THREE.Points).isPoints === true && (c as THREE.Points).geometry.attributes.position.count === 3500)
      expect(pts).toHaveLength(1)
      const out = Float32Array.from((pts[0] as THREE.Points).geometry.attributes.position.array as Float32Array)
      r.dispose()
      return out
    }
    /** The sky the base placed from these draws: per star a radius, an angle round the up axis and a height, in turn. */
    const skyOf = (draws: number[]): Float32Array => {
      const p = new Float32Array(draws.length)
      for (let i = 0; i < draws.length / 3; i++) {
        const r = 500 + draws[i * 3] * (1400 - 500)
        const th = draws[i * 3 + 1] * Math.PI * 2
        const ph = Math.acos(draws[i * 3 + 2] * 2 - 1)
        p[i * 3] = r * Math.sin(ph) * Math.cos(th)
        p[i * 3 + 1] = Math.abs(r * Math.cos(ph)) * 0.8 + 20
        p[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th)
      }
      return p
    }
    // Production (no seed): every star from Math.random, three draws each in that order, as at the base.
    const draws: number[] = []
    let k = 0
    const random = vi.spyOn(Math, 'random').mockImplementation(() => { const v = ((k++ * 0.618034) % 1); draws.push(v); return v })
    const sky = starsOf()
    // Other parts draw from Math.random too (each object's uuid): the stars' 10500 draws run on end somewhere among them.
    const at = draws.findIndex((_, i) => i + 3500 * 3 <= draws.length && skyOf(draws.slice(i, i + 3)).slice(0, 3).every((v, j) => v === sky[j]))
    expect(at).toBeGreaterThanOrEqual(0)
    expect(sky).toEqual(skyOf(draws.slice(at, at + 3500 * 3)))
    random.mockRestore()
    expect(starsOf()).not.toEqual(sky)
    // Seeded: the same sky whatever Math.random gives, and another seed another sky.
    const first = starsOf(0x5eed)
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    expect(starsOf(0x5eed)).toEqual(first)
    vi.restoreAllMocks()
    expect(starsOf(0x5eed)).toEqual(first)
    expect(starsOf(1)).not.toEqual(first)
    // Spread as Math.random spreads them: a shell 500 to 1400 out with a uniform radius, a uniform angle round the up
    // axis and a uniform height on the sphere (folded up, 0.8 tall, 20 over the ground).
    const n = first.length / 3
    expect(n).toBe(3500)
    let sumR = 0, sumX = 0, sumZ = 0, sumUp = 0
    const seen = new Set<string>()
    for (let i = 0; i < n; i++) {
      const [x, y, z] = [first[i * 3], first[i * 3 + 1], first[i * 3 + 2]]
      const up = (y - 20) / 0.8
      const r = Math.hypot(x, up, z)
      expect(up).toBeGreaterThanOrEqual(0)
      expect(r).toBeGreaterThanOrEqual(500 - 1e-3)
      expect(r).toBeLessThanOrEqual(1400 + 1e-3)
      sumR += r; sumX += x; sumZ += z; sumUp += up / r
      seen.add(`${x},${y},${z}`)
    }
    expect(seen.size).toBe(n)
    expect(Math.abs(sumR / n - 950)).toBeLessThan(20)
    expect(Math.abs(sumX / n)).toBeLessThan(40)
    expect(Math.abs(sumZ / n)).toBeLessThan(40)
    expect(Math.abs(sumUp / n - 0.5)).toBeLessThan(0.02)
  })

  it('with recordShown (test only), records the camera each frame is presented with, with the frame\'s number and the first frame drawn with the same matrices, and keeps it until the next one is', () => {
    const r = createThreeRenderer(host, { quality: 'flat', reducedMotion: true, recordShown: true })
    boxCanvas(r.canvas, 800, 600)
    r.draw(smallCity(), smallText(), false)
    frames.step()
    atRatio(r, frames, 2)
    const now = (): unknown => {
      const cam = cameraOf()
      return { presented: r.drawnCounts().presented, ...r.getCamera(), view: Array.from(cam.matrixWorld.elements), projection: Array.from(cam.projectionMatrix.elements) }
    }
    const first = r.drawnCounts().presented
    expect(first).toBeGreaterThan(0)
    const since = (r.drawnCounts().shown as { since: number }).since
    expect(since).toBeLessThanOrEqual(first)
    expect(r.drawnCounts().shown).toEqual({ ...(now() as object), since })
    // More frames with the camera still: each is recorded, and the run still starts where it did.
    r.requestFrame()
    frames.step()
    r.requestFrame()
    frames.step()
    expect(r.drawnCounts().presented).toBe(first + 2)
    expect(r.drawnCounts().shown).toEqual({ ...(now() as object), since })
    const shown = r.drawnCounts().shown
    // The camera moves with no frame drawn: the record is still the presented frame's, not the live camera's.
    const { pos, target } = r.getCamera()
    cameraOf().position.x += 30
    expect(r.getCamera().pos).not.toEqual(pos)
    expect(r.drawnCounts().shown).toEqual(shown)
    cameraOf().position.x -= 30
    void r.flyTo({ pos: [pos[0] + 30, pos[1] + 5, pos[2] - 12], target }, true)
    frames.step()
    const moved = r.drawnCounts().presented
    expect(moved).toBeGreaterThan((shown as { presented: number }).presented)
    // A frame drawn from somewhere else starts a new run.
    expect(r.drawnCounts().shown).toEqual({ ...(now() as object), since: moved })
    // Only the projection changes (a wider lens): a new run too.
    const lens = cameraOf()
    lens.fov += 5
    lens.updateProjectionMatrix()
    r.requestFrame()
    frames.step()
    const wide = r.drawnCounts().presented
    expect(wide).toBeGreaterThan(moved)
    expect(r.drawnCounts().shown).toEqual({ ...(now() as object), since: wide })
    r.dispose()
  })

  it('without recordShown (production) a presented frame records nothing: no copy of the camera\'s matrices and no matrix update for it, and shown stays null', () => {
    // Three still frames asked for one at a time, counting per frame the camera's matrix updates and the copies of its
    // two matrices (Array.from of their elements, what the record keeps).
    const perFrame = (record: boolean): { updates: number[]; copies: number[]; shown: 'null' | 'kept' } => {
      const r = createThreeRenderer(host, { quality: 'flat', reducedMotion: true, ...(record ? { recordShown: true } : {}) })
      boxCanvas(r.canvas, 800, 600)
      r.draw(smallCity(), smallText(), false)
      frames.step()
      atRatio(r, frames, 2)
      const cam = cameraOf()
      const updates = vi.spyOn(cam, 'updateMatrixWorld')
      const from = vi.spyOn(Array, 'from')
      const copies = (): number => from.mock.calls.filter(([a]) => a === cam.matrixWorld.elements || a === cam.projectionMatrix.elements).length
      const out = { updates: [] as number[], copies: [] as number[] }
      for (let i = 0; i < 3; i++) {
        const [u, c, p] = [updates.mock.calls.length, copies(), r.drawnCounts().presented]
        r.requestFrame()
        frames.step()
        expect(r.drawnCounts().presented).toBe(p + 1)
        out.updates.push(updates.mock.calls.length - u)
        out.copies.push(copies() - c)
      }
      const shown = r.drawnCounts().shown === null ? 'null' as const : 'kept' as const
      updates.mockRestore()
      from.mockRestore()
      r.dispose()
      return { ...out, shown }
    }
    // 4 is not slack: the frame's own 2 (layLabels; CSS2DRenderer.render for the parentless camera, three's 4x4 recompute
    // that main has too) and the 2 drawnCounts() calls above (districtBoxes). Before the option the record made it 5 and 2 copies.
    // The record adds one update and its two copies, and only when asked for.
    expect({ off: perFrame(false), on: perFrame(true) }).toEqual({
      off: { updates: [4, 4, 4], copies: [0, 0, 0], shown: 'null' },
      on: { updates: [5, 5, 5], copies: [2, 2, 2], shown: 'kept' },
    })
  })

  it("writing the orbs' light again with nothing changed reports no change, the dimmed and selected ones included (single precision)", () => {
    const ids = ['in', 'out', 'sel', 'both']
    const focus = new Set(['in', 'sel'])
    const out = new Float32Array(ids.length)
    expect(writeOrbStates(ids, focus, 'sel', out)).toBe(true)
    expect(Array.from(out)).toEqual([1, Math.fround(ORB_DIM), Math.fround(ORB_SELECTED), Math.fround(ORB_DIM)])
    // ORB_DIM and ORB_SELECTED have no exact single-precision form, so an unrounded compare would upload every frame.
    expect(Math.fround(ORB_DIM)).not.toBe(ORB_DIM)
    expect(writeOrbStates(ids, focus, 'sel', out)).toBe(false)
    expect(writeOrbStates(ids, focus, 'both', out)).toBe(true)
    expect(out[3]).toBe(Math.fround(ORB_DIM * ORB_SELECTED))
    expect(writeOrbStates(ids, focus, 'both', out)).toBe(false)
    expect(writeOrbStates(ids, null, null, out)).toBe(true)
    expect(writeOrbStates(ids, null, null, out)).toBe(false)
  })

  it('agent and service orbs draw different glyphs from one instanced pool each', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, 600)
    const m = smallCity()
    m.orbs = [orb('s1', [30, 0, 40]), orb('ag', [-30, 0, 40], false, 'agent', 0.5), orb('s2', [40, 0, -30], true, 'service', 1)]
    r.draw(m, smallText(), false)
    frames.step()
    const world = worldOf(sceneOf())
    const pools = world.children.filter((c) => c.userData.orbs !== undefined) as Array<THREE.InstancedMesh<THREE.BufferGeometry, THREE.ShaderMaterial>>
    expect(pools.map((p) => [p.userData.orbs, p.userData.orbIds, p.count])).toEqual([['agent', ['ag'], 1], ['service', ['s1', 's2'], 2]])
    const [agent, service] = pools
    // the glyphs: a service is the gridded sphere, an agent a smaller core in a ring (more vertices, no grid)
    expect(service.geometry.getAttribute('position').count).toBe(orbGeometry('service', 2.2).getAttribute('position').count)
    expect(agent.geometry.getAttribute('position').count).toBe(orbGeometry('agent', 2.2).getAttribute('position').count)
    expect(agent.geometry.getAttribute('position').count).not.toBe(service.geometry.getAttribute('position').count)
    expect([agent.material.uniforms.uGrid.value, service.material.uniforms.uGrid.value]).toEqual([0, 1])
    expect(agent.material.uniforms.uGain.value).toBe(ORB_GAIN.bloomed)
    // its front faces only: a sphere's back would add its light twice
    expect([agent.material.side, service.material.side]).toEqual([THREE.FrontSide, THREE.FrontSide])
    expect(agent.material.customProgramCacheKey()).not.toBe(service.material.customProgramCacheKey())
    // heat and fog per instance; each orb's centre stands ORB_R over its place
    expect(Array.from(service.geometry.getAttribute('aHeat').array)).toEqual([0, 1])
    expect(Array.from(service.geometry.getAttribute('aFog').array)).toEqual([0, 1])
    expect(Array.from(agent.geometry.getAttribute('aHeat').array)).toEqual([0.5])
    const at = new THREE.Matrix4()
    service.getMatrixAt(1, at)
    // (the instance matrix is single precision: 2.2 comes back as 2.2000000476...)
    expect(new THREE.Vector3().setFromMatrixPosition(at).toArray().map((v) => Math.round(v * 1e5) / 1e5)).toEqual([40, 2.2, -30])
    // the old per-orb sphere is only the pick proxy now: it draws nothing
    const proxy = meshesWith(world, 'nodeId').find((o) => o.userData.nodeId === 's1') as THREE.Mesh
    expect((proxy.material as THREE.Material).visible).toBe(false)
    // one draw call per pool, however many orbs
    const before = r.drawnCounts().drawCalls
    for (const p of pools) p.visible = false
    r.requestFrame()
    frames.step()
    expect(before - r.drawnCounts().drawCalls).toBe(2)
    for (const p of pools) p.visible = true
    // the light: lit at rest, dimmed outside a focus, brighter when selected
    const state = (p: THREE.InstancedMesh): number[] => Array.from(p.geometry.getAttribute('aState').array as Float32Array)
    expect([...state(agent), ...state(service)]).toEqual([1, 1, 1])
    const v0 = service.geometry.getAttribute('aState').version
    r.setSelected('s2')
    expect(state(service)).toEqual([1, Math.fround(ORB_SELECTED)])
    expect(service.geometry.getAttribute('aState').version).toBeGreaterThan(v0) // a change goes to the GPU
    r.setFocus({ ids: new Set(['s1', 'b']), edgeIds: new Set() })
    expect(state(agent)).toEqual([Math.fround(ORB_DIM)])
    expect(state(service)).toEqual([1, Math.fround(ORB_DIM * ORB_SELECTED)])
    const v = service.geometry.getAttribute('aState').version
    r.setFocus({ ids: new Set(['s1', 'b']), edgeIds: new Set() }) // nothing changed: no upload
    expect(service.geometry.getAttribute('aState').version).toBe(v)
    // a tier change takes the gain without a redraw
    r.setTier('flat')
    expect(service.material.uniforms.uGain.value).toBe(ORB_GAIN.flat)
    // a rising orb rises: its instance starts flat with its group and follows it up, the frame it lands included
    const scaleY = (): number => { const mm = new THREE.Matrix4(); service.getMatrixAt(0, mm); return new THREE.Vector3().setFromMatrixScale(mm).y }
    r.animateChanges({ rise: ['s1'], pulse: [] })
    expect(scaleY()).toBeLessThan(0.01)
    frames.run(5, 100)
    expect(scaleY()).toBeGreaterThan(0.01)
    expect(scaleY()).toBeLessThan(1)
    frames.run(6, 100)
    expect(scaleY()).toBe(1)
    r.animateChanges({ rise: ['s1'], pulse: [] })
    r.stopChanges() // stopped, it stands at once
    expect(scaleY()).toBe(1)
    // a redraw with no agents builds only the service pool, and one with no orbs none
    r.draw({ ...m, orbs: [orb('s1', [30, 0, 40])] }, smallText(), false)
    expect(worldOf(sceneOf()).children.filter((c) => c.userData.orbs !== undefined).map((c) => c.userData.orbs)).toEqual(['service'])
    r.draw({ ...m, orbs: [] }, smallText(), false)
    expect(worldOf(sceneOf()).children.filter((c) => c.userData.orbs !== undefined)).toEqual([])
    r.dispose()
  })

  it('the selection column alpha never exceeds 0.35', () => {
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, 600)
    r.draw(smallCity(), smallText(), false)
    r.setSelected('a')
    frames.step()
    const parts: THREE.Mesh[] = []
    worldOf(sceneOf()).traverse((o) => { if (o.userData.select !== undefined) parts.push(o as THREE.Mesh) })
    expect(parts.map((p) => p.userData.select)).toEqual(['core', 'separator', 'core', 'separator', 'column'])
    const column = parts[4] as THREE.Mesh<THREE.CylinderGeometry, THREE.ShaderMaterial>
    expect(SELECT_COLUMN_ALPHA).toBe(0.35)
    expect(column.material.uniforms.uAlpha.value).toBe(SELECT_COLUMN_ALPHA)
    // the shader clamps it whatever the uniform is set to, and adds no more than that share of the colour
    expect(SELECT_COLUMN_FRAG).toContain(`min(uAlpha, ${SELECT_COLUMN_ALPHA})`)
    expect(SELECT_COLUMN_FRAG).toMatch(/min\(uColor \* a, vec3\(HOLO_MAX\)\)/)
    expect(column.material.blending).toBe(THREE.AdditiveBlending)
    expect(column.material.depthWrite).toBe(false)
    // Review Focus 3: the light is the rim's alone (face on, over the part's own slabs, it adds nothing), on the front
    // wall alone (the back wall's would add again through it)
    expect(SELECT_COLUMN_FRAG).toMatch(/clamp\(1\.0 - vH, 0\.0, 1\.0\) \* edge;/)
    expect(column.material.side).toBe(THREE.FrontSide)
    expect(column.material.uniforms.uColor.value).toEqual(linearRgb(PALETTES.holotable.select))
    // as tall as building a (9) and SELECT_COLUMN_OVER over it, standing up from the flat ring
    expect(column.scale.toArray()).toEqual([3.75, 9 + SELECT_COLUMN_OVER, 3.75]) // three quarters of a floor's width
    column.updateWorldMatrix(true, false)
    const up = new THREE.Vector3(0, 1, 0).transformDirection(column.matrixWorld)
    expect(up.y).toBeCloseTo(1, 6)
    // draw order: the column, then the strokes, then the rings, all after the lines
    expect(column.renderOrder).toBe(SELECT_ORDER.column)
    expect(SELECT_ORDER.column).toBeGreaterThan(LINE_ORDER)
    expect(SELECT_ORDER.separator).toBeGreaterThan(SELECT_ORDER.column)
    expect(SELECT_ORDER.core).toBeGreaterThan(SELECT_ORDER.separator)
    const tube = (p: THREE.Object3D): number => ((p as THREE.Mesh).geometry as THREE.TorusGeometry).parameters.tube
    expect([tube(parts[0]), tube(parts[1]), tube(parts[2]), tube(parts[3])]).toEqual([SELECT_RING.tube, SELECT_RING.tube + SELECT_RING.stroke, SELECT_RING.hexTube, SELECT_RING.hexTube + SELECT_RING.stroke])
    expect(((parts[2] as THREE.Mesh).geometry as THREE.TorusGeometry).parameters.tubularSegments).toBe(6) // the hex ring
    // an orb's column is an orb's height and width
    r.setSelected('x')
    expect(column.scale.toArray()).toEqual([2.2 * 1.2, 4.4 + SELECT_COLUMN_OVER, 2.2 * 1.2])
    r.dispose()
  })
})
