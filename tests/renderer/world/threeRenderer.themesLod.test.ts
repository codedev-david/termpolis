// threeRenderer: each theme's palette reaching the materials, and what each zoom tier draws (semantic zoom).
// The GPU boundary is faked (threeHarness.ts); the scene graph, geometries and materials are real.
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import { TIER_LOOK } from '../../../src/renderer/src/world/engine/tierBudget'
import { THEMES, type ThemeName, memberGain, plateColor, LOOK_CODE, linearRgb, PALETTES } from '../../../src/renderer/src/world/engine/themes'
import { heatMix, type SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import {
  atRatio, batchedBoxes, bldg, boxBatches, boxCanvas, conduit, DEFAULT_OPTS, district, emptyText, floorsOf, gpu, orb,
  FakeWebGLRenderer, packetBatches, sceneOf, smallCity, smallText, withHarness, withData, worldOf,
} from './threeHarness'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))

const h = withHarness()

/** The palette threeRenderer's EXTRAS lists per theme (prototype values), checked against the materials. */
const PALETTE: Record<ThemeName, { fill: number; fillOpacity: number; fillGlow: number; ghost: number; seal: number; amber: number; grid: number; gridOpacity: number; bloom: number; fogTint: number }> = {
  holotable: { fill: 0x0b1220, fillOpacity: 0.88, fillGlow: 0.16, ghost: 0x93c5fd, seal: 0x4ade80, amber: 0xffae42, grid: 0x1e3a5f, gridOpacity: 0.35, bloom: 0.6, fogTint: 0xcbd5e1 },
  blueprint: { fill: 0x0b2a4a, fillOpacity: 0.22, fillGlow: 0.06, ghost: 0xbfdbfe, seal: 0x99f6e4, amber: 0xfde68a, grid: 0x60a5fa, gridOpacity: 0.35, bloom: 0.43, fogTint: 0xe0f2fe },
  glass: { fill: 0xcbd5e1, fillOpacity: 0.32, fillGlow: 0.28, ghost: 0xbfdbfe, seal: 0x6ee7b7, amber: 0xfcd34d, grid: 0x374151, gridOpacity: 0.4, bloom: 0.29, fogTint: 0xf1f5f9 },
}

/** One building of every look, a hot one, a changed one, and a fogged external. */
function looks(): SceneModel {
  return {
    districts: [district('d', [0, 0, 0], 40, { hue: 120 })],
    buildings: [
      bldg('solid', [-15, 0, 0], { ring: true }),
      bldg('wire', [-5, 0, 0], { look: 'wire' }),
      bldg('amber', [5, 0, 0], { look: 'amber' }),
      bldg('fog', [15, 0, 0], { look: 'fog' }),
      bldg('fading', [0, 0, 12], { look: 'fading' }),
      bldg('hot', [0, 0, -12], { heat: 1, outline: true }),
      bldg('lone', [200, 0, 0], { floors: 1, height: 3 }), // on no platform: the theme's glow
    ],
    conduits: [conduit('l', [-15, 9, 0], [5, 9, 0]), conduit('g', [5, 9, 0], [90, 2.2, 0], { dashed: true })],
    orbs: [orb('ext', [90, 0, 0], true)],
  }
}

const fillOf = (root: THREE.Object3D, id: string): THREE.MeshStandardMaterial => floorsOf(root, id)[0].material as THREE.MeshStandardMaterial
const seamOf = (root: THREE.Object3D, id: string): THREE.LineBasicMaterial =>
  ((floorsOf(root, id)[0].parent as THREE.Group).children[1] as THREE.LineSegments).material as THREE.LineBasicMaterial

describe('threeRenderer themes', () => {
  for (const name of ['holotable', 'blueprint', 'glass'] as const) {
    it(`${name}: the palette reaches the fills, plates, outlines, rings, grid, fog and bloom`, () => {
      const p = PALETTE[name]
      const th = THEMES[name]
      const r = createThreeRenderer(h.host, DEFAULT_OPTS)
      r.setTheme(name, th) // before a world: only the backdrop changes
      const scene = sceneOf()
      expect((scene.background as THREE.Color).getHex()).toBe(new THREE.Color(th.background).getHex())
      expect((scene.fog as THREE.FogExp2).color.getHex()).toBe(new THREE.Color(th.background).getHex())
      r.draw(looks(), emptyText(), false)
      const world = worldOf(scene)
      const solid = fillOf(world, 'solid')
      expect(solid.color.getHex()).toBe(p.fill)
      expect(solid.opacity).toBeCloseTo(p.fillOpacity)
      expect(solid.emissiveIntensity).toBeCloseTo(p.fillGlow)
      expect(solid.emissive.getHex()).toBe(new THREE.Color().setHSL(120 / 360, 0.75, 0.62).getHex())
      expect(seamOf(world, 'solid').color.getHex()).toBe(solid.emissive.getHex())
      // a building on no platform glows in the theme's colour
      expect(fillOf(world, 'lone').emissive.getHex()).toBe(new THREE.Color(th.glow).getHex())
      // a hot building: brighter, toward the heat colour
      expect(fillOf(world, 'hot').emissiveIntensity).toBeCloseTo(p.fillGlow * heatMix(1).glow)
      // the wireframe: a ghost outline, a nearly clear box that writes no depth
      expect(seamOf(world, 'wire').color.getHex()).toBe(p.ghost)
      expect(fillOf(world, 'wire').opacity).toBeCloseTo(0.07)
      expect(fillOf(world, 'wire').emissiveIntensity).toBeCloseTo(0.05)
      expect(fillOf(world, 'wire').depthWrite).toBe(false)
      expect(seamOf(world, 'amber').color.getHex()).toBe(p.amber)
      // a guessed-at building: thinner, its outline washed toward the fog tint
      expect(fillOf(world, 'fog').opacity).toBeCloseTo(p.fillOpacity * 0.6)
      const washed = new THREE.Color().setHSL(120 / 360, 0.75, 0.62).lerp(new THREE.Color(p.fogTint), 0.4)
      expect(seamOf(world, 'fog').color.getHex()).toBe(washed.getHex())
      expect(fillOf(world, 'fading').depthWrite).toBe(false)
      // the verified ring, the platform, the changed shell
      const ring = world.getObjectsByProperty('type', 'Mesh')
        .find((m) => (m as THREE.Mesh).geometry instanceof THREE.TorusGeometry && (m as THREE.Mesh).geometry.parameters.radius === 1.1) as THREE.Mesh
      expect((ring.material as THREE.MeshBasicMaterial).color.getHex()).toBe(p.seal)
      // The district's hex plate (one instance of the plates' quad), its radius 40, in its hue's plate colour.
      const plate = world.children.find((c) => Array.isArray(c.userData.plateIds)) as THREE.InstancedMesh
      expect(plate.userData.plateIds).toEqual(['d'])
      const pm = new THREE.Matrix4()
      plate.getMatrixAt(0, pm)
      expect(new THREE.Vector3().setFromMatrixScale(pm).x).toBeCloseTo(40)
      const pc = new THREE.Color()
      plate.getColorAt(0, pc)
      expect(pc.getHex()).toBe(new THREE.Color(plateColor(120)).multiplyScalar(memberGain(1)).getHex())
      // the dashed line in the ghost colour; the fogged external in the fog tint
      const dashed = world.children.find((c) => c.userData.ribbon === 'dashed') as THREE.Mesh
      const dc = dashed.geometry.getAttribute('aColor')
      expect(new THREE.Color(dc.getX(0), dc.getY(0), dc.getZ(0)).getHex()).toBe(p.ghost)
      // the fogged external: its instance marked fogged, its pool washing toward the fog tint
      const orbs = world.children.find((c) => c.userData.orbs === 'service') as THREE.InstancedMesh
      expect(orbs.userData.orbIds).toEqual(['ext'])
      expect(orbs.geometry.getAttribute('aFog').getX(0)).toBe(1)
      expect((orbs.material as THREE.ShaderMaterial).uniforms.uFogTint.value).toEqual(linearRgb('#' + new THREE.Color(p.fogTint).getHexString()))
      expect((orbs.material as THREE.ShaderMaterial).uniforms.uColor.value).toEqual(linearRgb(PALETTES[name].orb))
      // the grid, and the bloom (a small city glows at full strength)
      const grid = scene.children.find((c) => c instanceof THREE.GridHelper) as THREE.GridHelper
      const gc = grid.geometry.getAttribute('color')
      expect(new THREE.Color(gc.getX(0), gc.getY(0), gc.getZ(0)).getHex()).toBe(p.grid)
      expect((grid.material as THREE.Material).opacity).toBe(p.gridOpacity)
      expect(gpu.bloomPasses[0].strength).toBeCloseTo(p.bloom)
      r.dispose()
    })
  }

  it('starts in Holotable; a saved neon is Holotable, and an unknown name changes nothing', () => {
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    r.draw(looks(), emptyText(), false)
    expect((sceneOf().background as THREE.Color).getHex()).toBe(new THREE.Color(THEMES.holotable.background).getHex())
    expect(seamOf(worldOf(sceneOf()), 'amber').color.getHex()).toBe(PALETTE.holotable.amber)
    r.setTheme('glass', THEMES.glass)
    expect(seamOf(worldOf(sceneOf()), 'amber').color.getHex()).toBe(PALETTE.glass.amber)
    r.setTheme('neon', THEMES.holotable)
    expect(seamOf(worldOf(sceneOf()), 'amber').color.getHex()).toBe(PALETTE.holotable.amber)
    expect(h.host.style.getPropertyValue('--world-bg')).toBe(THEMES.holotable.background)
    r.setTheme('nope' as never, THEMES.glass)
    expect(h.host.style.getPropertyValue('--world-bg')).toBe(THEMES.holotable.background)
    expect((sceneOf().background as THREE.Color).getHex()).toBe(new THREE.Color(THEMES.holotable.background).getHex())
    r.dispose()
  })

  it('draws the colours of the named theme even when the theme object that came with the name is another one', () => {
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    r.draw(looks(), emptyText(), false)
    r.setTheme('neon', THEMES.glass) // a saved neon with the wrong theme object: Holotable throughout, not glass colours on Holotable extras
    expect(h.host.style.getPropertyValue('--world-bg')).toBe(THEMES.holotable.background)
    expect((sceneOf().background as THREE.Color).getHex()).toBe(new THREE.Color(THEMES.holotable.background).getHex())
    expect(seamOf(worldOf(sceneOf()), 'amber').color.getHex()).toBe(PALETTE.holotable.amber)
    r.setTheme('blueprint', THEMES.holotable)
    expect(h.host.style.getPropertyValue('--world-bg')).toBe(THEMES.blueprint.background)
    expect((sceneOf().background as THREE.Color).getHex()).toBe(new THREE.Color(THEMES.blueprint.background).getHex())
    r.dispose()
  })

  it('a theme change on a drawn world draws it again in the new palette; a busy city glows less', () => {
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    const many: SceneModel = { ...smallCity(), conduits: Array.from({ length: 400 }, (_, i) => conduit(`m${i}`, [-6, 9, 0], [6, 6, 4 + i * 0.01])) }
    r.draw(many, smallText(), false)
    const holoStrength = gpu.bloomPasses[0].strength
    expect(holoStrength).toBeLessThan(PALETTE.holotable.bloom)
    expect(holoStrength).toBeCloseTo(PALETTE.holotable.bloom * 0.5)
    r.setTheme('glass', THEMES.glass)
    const world = worldOf(sceneOf())
    expect(fillOf(world, 'a').color.getHex()).toBe(PALETTE.glass.fill)
    expect(r.drawnCounts().conduits).toBe(400)
    r.dispose()
  })
})

describe('threeRenderer level of detail', () => {
  it('districts: slabs stand for the buildings; buildings: one block each; floors: every floor', () => {
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, 600)
    r.draw(smallCity(), smallText(), false)
    h.frames.step()
    const scene = sceneOf()
    const world = worldOf(scene)
    const groupOf = (id: string): THREE.Object3D => floorsOf(world, id)[0].parent!.parent!
    // At the overview: the districts tier
    expect(r.drawnCounts().tier).toBe('districts')
    expect(groupOf('a').visible).toBe(false)
    expect(r.drawnCounts().slabs).toBe(2)
    expect(r.drawnCounts().slabLooks.map((s) => s.id)).toEqual(['d1', 'd2'])
    expect(batchedBoxes(scene)).toBe(0)
    // the external stays, and the lines run slab top to slab top
    const ext = withData(world, 'nodeId').find((m) => m.userData.nodeId === 'x')!
    expect(ext.parent!.visible).toBe(true)
    // Nearer: the buildings tier, a block per building
    atRatio(r, h.frames, 0.5)
    expect(r.drawnCounts().tier).toBe('buildings')
    expect(groupOf('a').visible).toBe(true)
    expect(r.drawnCounts().slabs).toBe(0)
    expect(r.drawnCounts().slabLooks).toEqual([])
    expect(batchedBoxes(scene)).toBe(3)
    for (const fl of floorsOf(world, 'a')) expect(fl.visible).toBe(false) // drawn by the batch
    expect(packetBatches(scene).reduce((n, im) => n + (im as THREE.InstancedMesh).count, 0)).toBe(5)
    // Nearer still: every floor
    atRatio(r, h.frames, 0.2)
    expect(r.drawnCounts().tier).toBe('floors')
    expect(batchedBoxes(scene)).toBe(6)
    // An open building's floors stay in their look's pool: they move, and each move refills it
    r.setExploded('a')
    h.frames.step()
    expect(batchedBoxes(scene)).toBe(6)
    for (const fl of floorsOf(world, 'a')) expect(fl.visible).toBe(false)
    for (const b of boxBatches(scene)) expect((b as THREE.InstancedMesh).count).toBeLessThanOrEqual((b as THREE.InstancedMesh).instanceMatrix.count)
    r.dispose()
  })

  it('every draw compiles the programs a world switches to with no build (the fog veil, the box slab), with the fog texture, while it draws anyway', () => {
    // Built on first use they were the worst frame after the settle (T20-RC2, ubuntu-24.04): the fog's sprite and its
    // texture in a 344 ms frame, the pulse's box slab in a 55 ms one.
    const proto = FakeWebGLRenderer.prototype as unknown as Record<string, unknown>
    const compiled: Array<{ root: THREE.Object3D; target: unknown; scene: unknown }> = []
    const textures: THREE.Texture[] = []
    let target: unknown = 'the frame\'s'
    proto.compile = vi.fn((root: THREE.Object3D, _c: THREE.Camera, sc: THREE.Scene) => { compiled.push({ root, target, scene: sc }) })
    proto.initTexture = vi.fn((t: THREE.Texture) => { textures.push(t) })
    proto.getRenderTarget = vi.fn(() => target)
    proto.setRenderTarget = vi.fn((t: unknown) => { target = t })
    try {
      const r = createThreeRenderer(h.host, DEFAULT_OPTS)
      const city = (fog: boolean): SceneModel => ({
        districts: [district('f', [0, 0, 0], 15)], buildings: [bldg('f1', [0, 0, 0], fog ? { look: 'fog' } : {})], conduits: [], orbs: [],
      })
      r.draw(city(false), emptyText(), false)
      expect(compiled.length, 'compiled once, for the screen (no composer target here)').toBe(1)
      const { root, scene } = compiled[0]
      expect(scene).toBe(sceneOf())
      expect(compiled[0].target).toBeNull()
      expect(target, 'the target the frame draws into, as it was').toBe('the frame\'s')
      const sprite = root.children.find((o) => o instanceof THREE.Sprite) as THREE.Sprite
      const box = root.children.find((o) => o instanceof THREE.InstancedMesh) as THREE.InstancedMesh
      expect(box.instanceColor, 'coloured per instance, as a batch is').not.toBeNull()
      expect((box.material as THREE.ShaderMaterial).customProgramCacheKey()).toBe('lw-slab-box')
      expect(textures).toEqual([sprite.material.map])
      expect(sprite.material.transparent && !sprite.material.depthWrite).toBe(true)
      // The veil the fog draws later is the sprite compiled: its texture, see-through, writing no depth.
      r.draw(city(true), emptyText(), false)
      expect(compiled.length).toBe(2)
      expect(compiled[1].root, 'the same materials, which keep the programs').toBe(root)
      h.frames.step()
      const veil = worldOf(sceneOf()).getObjectsByProperty('type', 'Sprite').filter((o) => o !== sprite) as THREE.Sprite[]
      expect(veil.length).toBeGreaterThan(0)
      for (const v of veil) expect([v.material.map, v.material.transparent, v.material.depthWrite]).toEqual([sprite.material.map, true, false])
      const freed: THREE.Material[] = []
      for (const m of [sprite.material, box.material as THREE.Material]) m.addEventListener('dispose', () => freed.push(m))
      r.dispose()
      expect(freed, 'freed with the renderer').toHaveLength(2)
    } finally {
      delete proto.compile
      delete proto.initTexture
      delete proto.getRenderTarget
      delete proto.setRenderTarget
    }
  })

  it('a draw frees no material of the world it replaces (the stage, the grid, the world) before the next frame is drawn', () => {
    // T20-FIX (ubuntu-24.04, 2a9ae3fc0): the fog's draw still freed the holo stage's shader materials and the grid's at
    // once, and the next frame built their programs again (122 ms), under a new source id.
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    const city = (n: number): SceneModel => ({
      districts: Array.from({ length: n }, (_, i) => district(`d${i}`, [i * 50, 0, 0], 15)),
      buildings: Array.from({ length: n }, (_, i) => bldg(`b${i}`, [i * 50, 0, 0], {})),
      conduits: [], orbs: [],
    })
    r.draw(city(2), emptyText(), false)
    h.frames.step()
    const mats = new Set<THREE.Material>()
    sceneOf().traverse((o) => { const m = (o as THREE.Mesh).material; if (m) for (const x of ([] as THREE.Material[]).concat(m)) mats.add(x) })
    const freed = new Set<THREE.Material>()
    for (const m of mats) m.addEventListener('dispose', () => freed.add(m))
    r.draw(city(3), emptyText(), false)
    expect([...freed].map((m) => `${m.type} ${m.name}`), 'none freed before the next frame is drawn').toEqual([])
    h.frames.step()
    const still = new Set<THREE.Material>()
    sceneOf().traverse((o) => { const m = (o as THREE.Mesh).material; if (m) for (const x of ([] as THREE.Material[]).concat(m)) still.add(x) })
    const gone = [...mats].filter((m) => !still.has(m))
    expect(gone.length, 'the stage, the grid and the world were drawn again').toBeGreaterThan(0)
    expect(gone.filter((m) => !freed.has(m)), 'and what left the scene is freed after it').toEqual([])
    r.dispose()
  })

  it('a slab look changed builds the slabs again, and their old materials are freed only once the next frame is drawn', () => {
    // three.js frees a shader program (and a ShaderMaterial's shader source) with the last material using it: freed
    // before the new slabs were drawn, the first fog on the map built the slab and line programs again, under a new
    // source id (T20-RC1, Linux: 134 ms in one frame, the worst frame of the fog scenario).
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    const city = (look: 'fog' | undefined): SceneModel => ({
      districts: [district('f', [0, 0, 0], 15), district('g', [50, 0, 0], 15)],
      buildings: [bldg('f1', [0, 0, 0], look ? { look } : {}), bldg('g1', [50, 0, 0], {})],
      conduits: [],
      orbs: [],
    })
    r.draw(city(undefined), emptyText(), false)
    h.frames.step()
    const world = worldOf(sceneOf())
    // the slabs and their outlines (the world's own lines: a building's are its group's)
    const slabParts = (): THREE.Object3D[] => world.children.filter((c) => Array.isArray(c.userData.slabIds) || c instanceof THREE.LineSegments)
    const matsOf = (os: THREE.Object3D[]): THREE.Material[] => os.map((c) => (c as THREE.Mesh).material as THREE.Material)
    const oldMats = new Set(matsOf(slabParts()))
    expect(oldMats.size).toBeGreaterThan(0)
    const freed = new Set<THREE.Material>()
    for (const m of oldMats) m.addEventListener('dispose', () => freed.add(m))
    r.draw(city('fog'), emptyText(), false)
    expect(r.drawnCounts().slabLooks.find((s) => s.id === 'f')?.fog).toBe(true)
    expect(matsOf(slabParts()).some((m) => oldMats.has(m))).toBe(false) // built again, with materials of their own
    expect([...freed], 'kept until a frame has drawn the new slabs (their programs taken)').toEqual([])
    h.frames.step()
    expect(freed.size, 'and freed after it').toBe(oldMats.size)
    r.dispose()
  })

  it('a slab takes the look of its buildings: fogged, fading, and a changed part outlined', () => {
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    const m: SceneModel = {
      districts: [district('f', [0, 0, 0], 15), district('g', [50, 0, 0], 15), district('s', [100, 0, 0], 15)],
      buildings: [
        bldg('f1', [0, 0, 0], { look: 'fog' }),
        bldg('g1', [50, 0, 0], { look: 'fading' }),
        bldg('s1', [100, 0, 0], { outline: true, heat: 0.5 }),
      ],
      conduits: [],
      orbs: [],
    }
    r.draw(m, emptyText(), false)
    h.frames.step()
    const looksNow = r.drawnCounts().slabLooks
    expect(looksNow.map((s) => [s.id, s.fog, s.fading, s.outline, s.hot])).toEqual([
      ['f', true, false, false, false], ['g', false, true, false, false], ['s', false, false, true, true],
    ])
    const world = worldOf(sceneOf())
    const slabs = world.children.filter((c) => Array.isArray(c.userData.slabIds)) as THREE.InstancedMesh[]
    expect(slabs.map((s) => s.userData.slabIds)).toEqual([['f'], ['g'], ['s']])
    // Each slab is a hologram slab of its look (the shader thins fog's fill and pulses fading's), writing no depth, so
    // its outline and seams on its faces never z-fight with it; the lines keep their true depth.
    expect(slabs.map((s) => s.geometry.attributes.aLook.getX(0))).toEqual([LOOK_CODE.fog, LOOK_CODE.fading, LOOK_CODE.solid])
    for (const s of slabs) {
      const sm = s.material as THREE.ShaderMaterial
      expect([sm.customProgramCacheKey(), sm.depthWrite, sm.uniforms.uEdges.value]).toEqual(['lw-slab-hex', false, 0])
    }
    for (const l of world.children.filter((c) => c instanceof THREE.LineSegments) as THREE.LineSegments[]) {
      expect((l.material as THREE.LineBasicMaterial).polygonOffset).toBe(false)
    }
    // the outlines: one per look, and the ghost shell round the changed district
    const lines = world.children.filter((c) => c instanceof THREE.LineSegments && c.visible && !c.parent!.userData.nodeId) as THREE.LineSegments[]
    const shell = lines.find((l) => !(l.material as THREE.LineBasicMaterial).vertexColors)!
    expect((shell.material as THREE.LineBasicMaterial).color.getHex()).toBe(PALETTE.holotable.ghost)
    expect(lines.filter((l) => (l.material as THREE.LineBasicMaterial).vertexColors)).toHaveLength(3)
    r.dispose()
  })

  it('a selection or a focus on parts holds the buildings tier at the overview; a hover does not', () => {
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    r.draw(smallCity(), smallText(), false)
    h.frames.step()
    expect(r.drawnCounts().tier).toBe('districts')
    r.setSelected('a')
    expect(r.drawnCounts().tier).toBe('buildings')
    r.setSelected('nope') // an id not drawn holds nothing
    expect(r.drawnCounts().tier).toBe('districts')
    r.setSelected('e1')
    expect(r.drawnCounts().tier).toBe('buildings')
    r.setSelected(null)
    r.setFocus({ ids: new Set(['a']), edgeIds: new Set(), hover: true })
    expect(r.drawnCounts().tier).toBe('districts')
    r.setFocus({ ids: new Set(['a']), edgeIds: new Set(), hover: true, held: true })
    expect(r.drawnCounts().tier).toBe('buildings')
    r.setFocus(null)
    expect(r.drawnCounts().tier).toBe('districts')
    r.dispose()
  })
})

describe('threeRenderer quality tiers (look spec §5)', () => {
  const SWIFTSHADER = 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)'
  const GEFORCE = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)'
  /** The dust: the second point cloud (the stars are the first). */
  const dustOf = (): THREE.Points => (sceneOf().children.filter((c) => c instanceof THREE.Points) as THREE.Points[])[1]
  const lastBloomSize = (i = gpu.bloomPasses.length - 1): [number, number] => {
    const s = gpu.bloomPasses[i].sizes
    return s[s.length - 1]
  }

  it('the table: High draws everything; Low the bloom at half size, no grain, one shaft, 600 dust; Flat no composer, shafts, dust or beams', () => {
    expect(TIER_LOOK).toEqual({
      high: { composer: true, bloom: 'full', grain: true, shafts: 2, dust: 1800, discMoving: true, beams: true, scanLinesMoving: true },
      low: { composer: true, bloom: 'half', grain: false, shafts: 1, dust: 600, discMoving: true, beams: true, scanLinesMoving: true },
      flat: { composer: false, bloom: null, grain: false, shafts: 0, dust: 0, discMoving: false, beams: false, scanLinesMoving: false },
    })
  })

  it('High: at most a 2x ratio, the composer with the bloom at full size, 1800 dust', () => {
    vi.stubGlobal('devicePixelRatio', 3)
    const r = createThreeRenderer(h.host, { quality: 'high', reducedMotion: false })
    expect(gpu.renderers[0].pixelRatios).toEqual([2])
    expect(gpu.composers).toHaveLength(1)
    expect(lastBloomSize()).toEqual([1600, 1200])
    expect(dustOf().geometry.getAttribute('position').count).toBe(1800)
    expect(dustOf().geometry.drawRange.count).toBe(1800)
    expect(r.motionState()).toMatchObject({ bloom: true, dust: 1800 })
    expect(r.perf().tier).toBe('high')
    r.dispose()
  })

  it('Low: three quarters of a 1x ratio, the composer with the bloom at half that size, 600 dust', () => {
    vi.stubGlobal('devicePixelRatio', 3)
    const r = createThreeRenderer(h.host, { quality: 'low', reducedMotion: false })
    expect(gpu.renderers[0].pixelRatios).toEqual([0.75])
    expect(gpu.composers).toHaveLength(1)
    expect(lastBloomSize()).toEqual([300, 225]) // 800 x 600 at 0.75 is 600 x 450; the bloom takes half
    expect(dustOf().geometry.drawRange.count).toBe(600)
    expect(dustOf().visible).toBe(true)
    expect(r.motionState()).toMatchObject({ bloom: true, dust: 600 })
    expect(r.perf().tier).toBe('low')
    r.dispose()
  })

  it('Flat: a 1x ratio, no composer and no dust; frames render straight to the canvas', () => {
    vi.stubGlobal('devicePixelRatio', 3)
    const r = createThreeRenderer(h.host, { quality: 'flat', reducedMotion: false })
    const gl = gpu.renderers[0]
    expect(gl.pixelRatios).toEqual([1])
    expect(gpu.composers).toHaveLength(0)
    h.frames.step()
    expect(gl.renders).toHaveLength(1)
    expect(dustOf().visible).toBe(false)
    expect(r.motionState()).toMatchObject({ bloom: false, dust: 0 })
    expect(r.perf().tier).toBe('flat')
    r.dispose()
  })

  it('auto starts at High on a GPU and at Flat in software', () => {
    for (const [name, tier] of [[GEFORCE, 'high'], [null, 'high'], [SWIFTSHADER, 'flat']] as const) {
      gpu.reset()
      gpu.gpuName = name
      const r = createThreeRenderer(h.host, { quality: 'auto', reducedMotion: false })
      expect(r.perf().tier, String(name)).toBe(tier)
      expect(gpu.composers, String(name)).toHaveLength(tier === 'high' ? 1 : 0)
      r.dispose()
    }
  })

  it('setTier changes pixel ratio, composer, bloom size, dust and shafts per the tier table without rebuilding', () => {
    vi.stubGlobal('devicePixelRatio', 2)
    const r = createThreeRenderer(h.host, { quality: 'high', reducedMotion: false })
    boxCanvas(r.canvas, 800, 600)
    r.draw(smallCity(), smallText(), false)
    h.frames.step()
    const gl = gpu.renderers[0]
    const scene = sceneOf()
    const built = (): Set<THREE.Object3D> => { const s = new Set<THREE.Object3D>(); scene.traverse((o) => { s.add(o) }); return s }
    const before = built()
    const strength = gpu.bloomPasses[0].strength
    expect(gl.pixelRatios[gl.pixelRatios.length - 1]).toBe(2)
    expect(lastBloomSize()).toEqual([1600, 1200])

    r.setTier('low')
    const composer = gpu.composers[0]
    expect(gpu.composers).toHaveLength(1) // the same composer, its targets resized
    expect(composer.disposed).toBe(0)
    expect(gl.pixelRatios[gl.pixelRatios.length - 1]).toBe(0.75)
    expect(lastBloomSize()).toEqual([300, 225])
    expect(r.motionState()).toMatchObject({ bloom: true, dust: 600 })
    expect(r.perf().tier).toBe('low')

    r.setTier('flat')
    expect(composer.disposed).toBe(1) // its render targets freed
    const glow = gpu.bloomPasses[0]
    expect([glow.renderTargetBright, ...glow.renderTargetsHorizontal, ...glow.renderTargetsVertical].map((t) => t.disposed)).toEqual([1, 1, 1, 1, 1])
    // Its passes are kept: they hold the glow's shader programs, which the next High or Low would wait for (up to 5 s
    // on a busy computer) were they built again.
    expect([glow.disposed, gpu.renderPasses[0].disposed, gpu.outputPasses[0].disposed]).toEqual([0, 0, 0])
    expect(gl.pixelRatios[gl.pixelRatios.length - 1]).toBe(1)
    expect(r.motionState()).toMatchObject({ bloom: false, dust: 0 })
    const straight = gl.renders.length
    const composed = composer.renders
    h.frames.step()
    expect(gl.renders.length).toBe(straight + 1) // drawn straight to the canvas
    expect(composer.renders).toBe(composed)

    r.setTier('high')
    expect(gpu.composers).toHaveLength(1) // the composer kept, at the view's size and ratio, with the city's bloom strength
    expect(glow.strength).toBe(strength)
    expect(lastBloomSize()).toEqual([1600, 1200])
    expect(composer.buffers[composer.buffers.length - 1]).toEqual([1600, 1200])
    expect(gl.pixelRatios[gl.pixelRatios.length - 1]).toBe(2)
    expect(r.motionState()).toMatchObject({ bloom: true, dust: 1800 })
    h.frames.step()
    expect(composer.renders).toBe(composed + 1)
    // nothing in the scene was built again or taken away: the dust drawn is a range of the points built once
    const after = built()
    expect([...before].filter((o) => !after.has(o))).toEqual([])
    expect([...after].filter((o) => !before.has(o))).toEqual([])

    // the same tier again changes nothing; after dispose, nothing either
    const sizes = gl.sizes.length
    r.setTier('high')
    expect(gl.sizes.length).toBe(sizes)
    r.dispose()
    r.setTier('low')
    expect(gpu.composers).toHaveLength(1)
    expect(gl.sizes.length).toBe(sizes)
  })

  it('the glow kept through Flat comes back at the ratio of the new tier, at the strength of the city, off if it was set off meanwhile; closed while Flat, it is freed', () => {
    vi.stubGlobal('devicePixelRatio', 1)
    const r = createThreeRenderer(h.host, { quality: 'low', reducedMotion: false })
    boxCanvas(r.canvas, 800, 600)
    r.draw(smallCity(), smallText(), false)
    h.frames.step()
    const glow = gpu.bloomPasses[0]
    const composer = gpu.composers[0]
    r.setTier('flat') // from Low's 0.75 to 1, which is High's here too: no ratio change tells the composer
    glow.strength = -1 // stale: the strength is the city's, set again as the glow comes back
    r.setBloom(false)
    r.setTier('high')
    expect(composer.buffers[composer.buffers.length - 1]).toEqual([800, 600])
    expect(glow.strength).toBeGreaterThan(0)
    expect(glow.enabled).toBe(false)
    r.setTier('flat')
    r.dispose()
    expect([glow.disposed, gpu.renderPasses[0].disposed, gpu.outputPasses[0].disposed]).toEqual([1, 1, 1])
  })

  it('a tier change wakes a sleeping loop, and the frames after it are not counted', () => {
    const r = createThreeRenderer(h.host, { quality: 'flat', reducedMotion: true })
    boxCanvas(r.canvas, 800, 600)
    r.draw(smallCity(), smallText(), false)
    for (let i = 0; i < 300 && h.frames.pending() > 0; i++) h.frames.step(16)
    expect(h.frames.pending()).toBe(0)
    r.setTier('low')
    expect(h.frames.pending()).toBe(1)
    r.dispose()
    const m = createThreeRenderer(h.host, { quality: 'high', reducedMotion: false })
    h.frames.run(40, 16)
    const n = m.perf().frames
    expect(n).toBeGreaterThan(30)
    m.setTier('low')
    h.frames.run(5, 16)
    expect(m.perf().frames).toBe(n)
    h.frames.run(1, 16)
    expect(m.perf().frames).toBe(n + 1)
    m.dispose()
  })

  it('cuts the counted frames into windows of 120 frames, or of 2 s of them, whichever comes first; a tier change starts a new one', () => {
    const seen: Array<[number, number, number]> = []
    const r = createThreeRenderer(h.host, { quality: 'high', reducedMotion: false, onFrameWindow: (s, span) => { seen.push([s.frames, s.p95, span]) } })
    h.frames.run(5, 16) // the first five frames (a wake) are not counted
    expect(seen).toEqual([])
    h.frames.run(119, 16)
    expect(seen).toEqual([])
    h.frames.run(1, 16)
    expect(seen).toEqual([[120, 16, 1920]])
    // slow frames: 2 s of them come first (7 of 300 ms is 2100)
    h.frames.run(6, 300)
    expect(seen).toHaveLength(1)
    h.frames.run(1, 300)
    expect(seen[1]).toEqual([7, 300, 2100])
    // half a window, then a tier change: the next window starts after the change's uncounted frames
    h.frames.run(60, 16)
    r.setTier('low')
    h.frames.run(5 + 119, 16)
    expect(seen).toHaveLength(2)
    h.frames.run(1, 16)
    expect(seen[2]).toEqual([120, 16, 1920])
    r.dispose()
  })

  it('a window may change the tier before its frame is drawn: that frame is drawn at the new tier', () => {
    const box: { r: ReturnType<typeof createThreeRenderer> | null } = { r: null }
    const r = createThreeRenderer(h.host, { quality: 'high', reducedMotion: false, onFrameWindow: () => { box.r?.setTier('flat') } })
    box.r = r
    const gl = gpu.renderers[0]
    h.frames.run(124, 16)
    expect(r.perf().tier).toBe('high')
    const straight = gl.renders.length
    const composed = gpu.composers[0].renders
    h.frames.run(1, 16) // the 120th counted frame: its window drops the tier, and the frame is drawn at Flat
    expect(r.perf().tier).toBe('flat')
    expect(gpu.composers[0].disposed).toBe(1)
    expect(gpu.composers[0].renders).toBe(composed)
    expect(gl.renders.length).toBe(straight + 1)
    expect(h.frames.pending()).toBe(1) // one frame asked for, not two
    r.dispose()
  })
})

describe('a renderer that can compile ahead: the first frame, a new world, and a tier change that turns the glow on or off', () => {
  interface Prog { type: string; name: string; cacheKey: string; isReady(): boolean; getUniforms(): unknown }
  /** Whether the programs asked about now are built (one found built stays so). */
  let linked = false
  /** compile as three has it: a program for each scene at each target, listed at once and ready when `linked` says. */
  function compiles(run: (c: { asked: unknown[]; hidden(): number; target(): unknown; link(on: boolean): void; more(): void }) => void): void {
    const proto = FakeWebGLRenderer.prototype as unknown as Record<string, unknown>
    let target: unknown = 'own'
    let extra = 0
    let hidden = 0
    const asked: unknown[] = []
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    proto.getRenderTarget = () => target
    proto.setRenderTarget = (t: unknown) => { target = t }
    proto.compile = function (this: FakeWebGLRenderer, scene: THREE.Object3D, camera: THREE.Camera) {
      expect(camera).toBeInstanceOf(THREE.Camera)
      asked.push(scene)
      hidden = 0
      scene.traverse((o) => { if (!o.visible) hidden++ })
      const list = this.info.programs as unknown as Prog[]
      const cacheKey = `${String(target)} ${extra}`
      if (!list.some((p) => p.cacheKey === cacheKey)) {
        let ready = false
        list.push({ type: 'x', name: '', cacheKey, isReady: () => (ready ||= linked), getUniforms: () => ({}) })
      }
    }
    try {
      run({ asked, hidden: () => hidden, target: () => target, link: (on) => { linked = on }, more: () => { extra++ } })
    } finally {
      for (const k of ['getRenderTarget', 'setRenderTarget', 'compile']) delete proto[k]
      vi.useRealTimers()
    }
  }
  const shown = (quality: 'flat' | 'high', over: Partial<Parameters<typeof createThreeRenderer>[1]> = {}): ReturnType<typeof createThreeRenderer> => {
    const r = createThreeRenderer(h.host, { quality, reducedMotion: false, ...over })
    boxCanvas(r.canvas, 800, 600)
    r.draw(smallCity(), smallText(), false)
    linked = true
    look()
    linked = false
    return r
  }
  /** The loop's next frame, the wait for programs it finds asked for, and the frame after it. */
  const look = (ms = 50): void => {
    h.frames.step()
    vi.advanceTimersByTime(ms)
    h.frames.advance(ms)
    h.frames.step()
  }

  it('the first frame, and the first of a new world, come once their programs are built; the picture before stays meanwhile', () => {
    compiles(({ link, more }) => {
      link(false)
      const r = createThreeRenderer(h.host, { quality: 'flat', reducedMotion: false })
      boxCanvas(r.canvas, 800, 600)
      for (let i = 0; i < 5; i++) look()
      expect(r.drawnCounts().presented, 'nothing drawn that would wait for a program').toBe(0)
      link(true)
      look()
      const empty = r.drawnCounts().presented
      expect(empty).toBeGreaterThan(0)
      link(false)
      more()
      r.draw(smallCity(), smallText(), false)
      h.frames.step()
      r.setHovered('b1')
      for (let i = 0; i < 5; i++) look()
      expect(r.drawnCounts().presented).toBe(empty)
      link(true)
      look()
      expect(r.drawnCounts().presented).toBeGreaterThan(empty)
      const then = r.drawnCounts().presented
      r.draw(smallCity(), smallText(), false)
      h.frames.step()
      expect(r.drawnCounts().presented, 'a world with nothing new to build is drawn at once').toBe(then + 1)
      r.dispose()
    })
  })

  it('a frame whose programs are never built is drawn after 3 s, before the first-frame watchdog looks for a lesser tier', () => {
    compiles(({ link }) => {
      link(false)
      const r = createThreeRenderer(h.host, { quality: 'high', reducedMotion: false })
      boxCanvas(r.canvas, 800, 600)
      for (let i = 0; i < 30; i++) look()
      expect(r.drawnCounts().presented).toBe(0)
      for (let i = 0; i < 10; i++) look()
      expect(r.drawnCounts().presented).toBeGreaterThan(0)
      r.dispose()
    })
  })

  it('closed while its first frame waits, it leaves no timer', () => {
    compiles(({ link }) => {
      link(false)
      const r = createThreeRenderer(h.host, { quality: 'flat', reducedMotion: false })
      boxCanvas(r.canvas, 800, 600)
      h.frames.step()
      expect(vi.getTimerCount()).toBe(1)
      r.dispose()
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  it('draws on without the glow until its programs are built, then with it, and tells the viewer', () => {
    compiles(({ asked, hidden, target, link }) => {
      const landed = vi.fn()
      const r = shown('flat', { onTierLanded: landed })
      const gl = gpu.renderers[0]
      asked.length = 0
      const renders = gl.renders.length
      r.setTier('high')
      expect(asked.map((o) => o === sceneOf()), 'the scene compiled as the composer draws it').toEqual([true])
      expect(hidden(), 'no program built for a part that is not shown').toBe(0)
      let parts = 0
      sceneOf().traverse((o) => { if (!o.visible) parts++ })
      expect(parts, 'though the scene has some, and its own traverse again').toBeGreaterThan(0)
      expect(gl.renders.length, 'and nothing drawn by it').toBe(renders)
      expect(target(), 'the target of the renderer put back').toBe('own')
      const glow = gpu.composers[0]
      const composed = glow.renders
      vi.advanceTimersByTime(1_000)
      h.frames.step()
      expect([glow.renders, gl.renders.length], 'drawn straight to the canvas').toEqual([composed, renders + 1])
      expect([r.perf().tier, r.motionState().bloom]).toEqual(['flat', false])
      expect(landed).not.toHaveBeenCalled()

      link(true)
      vi.advanceTimersByTime(1_000)
      expect([r.perf().tier, r.motionState().bloom]).toEqual(['high', true])
      expect(landed).toHaveBeenCalledTimes(1)
      const before = glow.renders
      h.frames.step()
      expect(glow.renders).toBe(before + 1)
      expect(gpu.composers).toHaveLength(1)
      r.dispose()
    })
  })

  it('draws on with the glow until the programs of Flat are built; its frames meanwhile are not judged', () => {
    compiles(({ asked, link }) => {
      const windows = vi.fn()
      const r = shown('high', { onFrameWindow: windows })
      const glow = gpu.composers[0]
      asked.length = 0
      r.setTier('flat')
      expect(asked.map((o) => o === sceneOf())).toEqual([true])
      const composed = glow.renders
      h.frames.run(400, 16)
      expect(glow.renders).toBe(composed + 400)
      expect(windows, 'the governor already counts on Flat').not.toHaveBeenCalled()
      link(true)
      vi.advanceTimersByTime(1_000)
      expect(r.perf().tier).toBe('flat')
      h.frames.run(400, 16)
      expect(glow.renders).toBe(composed + 400)
      expect(windows).toHaveBeenCalled()
      r.dispose()
    })
  })

  it('a world drawn again meanwhile has its own new programs waited for too', () => {
    compiles(({ link, more }) => {
      const r = shown('flat')
      r.setTier('high')
      link(true)
      gpu.renderers[0].info.programs.forEach((p) => (p as unknown as Prog).isReady())
      link(false)
      more()
      vi.advanceTimersByTime(1_000)
      expect(r.perf().tier).toBe('flat')
      link(true)
      vi.advanceTimersByTime(1_000)
      expect(r.perf().tier).toBe('high')
      r.dispose()
    })
  })

  it('changed back while it waits, it stays as it was; asked again, nothing more is compiled; closed, it never lands', () => {
    compiles(({ asked, link }) => {
      const landed = vi.fn()
      const r = shown('flat', { onTierLanded: landed })
      r.setTier('high')
      asked.length = 0
      r.setTier('high')
      expect(asked).toEqual([])
      r.setTier('flat')
      link(true)
      vi.advanceTimersByTime(1_000)
      expect(r.perf().tier).toBe('flat')
      link(false)
      gpu.renderers[0].info.programs.length = 0
      r.setTier('high')
      r.dispose()
      link(true)
      vi.advanceTimersByTime(1_000)
      expect(landed).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  it('changes at once with nothing drawn yet to keep, with the context lost, between two tiers with the glow, or when the compile throws', () => {
    compiles(({ asked }) => {
      const first = createThreeRenderer(h.host, { quality: 'high', reducedMotion: false })
      first.setTier('flat')
      expect(first.perf().tier).toBe('flat')
      first.dispose()
      const r = shown('high')
      asked.length = 0
      r.setTier('low')
      expect(r.perf().tier).toBe('low')
      gpu.contextLost = true
      r.setTier('flat')
      gpu.contextLost = false
      expect(r.perf().tier).toBe('flat')
      expect(asked).toEqual([])
      ;(FakeWebGLRenderer.prototype as unknown as Record<string, unknown>).compile = () => { throw new Error('context lost') }
      const composed = gpu.composers.at(-1)!.renders
      r.setTier('high')
      expect(r.perf().tier).toBe('high')
      const before = gpu.composers.at(-1)!.renders
      expect(before).toBeGreaterThanOrEqual(composed)
      h.frames.step()
      expect(gpu.composers.at(-1)!.renders, 'the renderer draws again').toBe(before + 1)
      r.dispose()
    })
  })

  it('a compile that starts to fail while it waits does not keep the change waiting', () => {
    compiles(({ link }) => {
      const r = shown('flat')
      r.setTier('high')
      ;(FakeWebGLRenderer.prototype as unknown as Record<string, unknown>).compile = () => { throw new Error('context lost') }
      link(true)
      vi.advanceTimersByTime(1_000)
      expect(r.perf().tier).toBe('high')
      expect(vi.getTimerCount()).toBe(0)
      r.dispose()
    })
  })

  /** The map drawn, then a new world whose programs are not built: the picture before is on the canvas. */
  const waiting = (c: { link(on: boolean): void; more(): void }, over: Partial<Parameters<typeof createThreeRenderer>[1]> = {}): ReturnType<typeof createThreeRenderer> => {
    const r = shown('flat', over)
    c.more()
    r.draw(smallCity(), smallText(), false)
    return r
  }
  const newRatio = (ratio: number): void => {
    vi.stubGlobal('devicePixelRatio', ratio)
    ratioChanged?.()
  }
  let ratioChanged: (() => void) | undefined
  const hearRatio = (): void => {
    vi.stubGlobal('matchMedia', () => ({ addEventListener: (_t: string, cb: () => void) => { ratioChanged = cb }, removeEventListener: () => {} }))
  }

  it('a new pixel ratio while a new world waits keeps the picture: the buffer is fitted as the next frame is drawn', () => {
    hearRatio()
    compiles((c) => {
      const r = waiting(c)
      const gl = gpu.renderers[0]
      const [fits, before] = [gl.sizes.length, r.drawnCounts().presented]
      newRatio(0.5)
      for (let i = 0; i < 5; i++) look()
      expect(gl.sizes.length, 'a fit clears the canvas').toBe(fits)
      expect(r.drawnCounts().presented).toBe(before)
      c.link(true)
      look()
      expect(gl.sizes.length).toBe(fits + 1)
      expect(gl.getPixelRatio()).toBe(0.5)
      expect(r.drawnCounts().presented).toBeGreaterThan(before)
      r.dispose()
    })
  })

  it('a viewer that gives the map up over the buffer fitted late has nothing more drawn', () => {
    hearRatio()
    compiles((c) => {
      const box: { r?: ReturnType<typeof createThreeRenderer> } = {}
      const r = waiting(c, { onBufferShrunk: () => { box.r?.dispose() } })
      box.r = r
      const drawn = gpu.renderers[0].renders.length
      gpu.allocMax = 10
      newRatio(0.5)
      c.link(true)
      look()
      expect(gpu.renderers[0].renders.length).toBe(drawn)
      expect(h.frames.pending()).toBe(0)
    })
  })

  it('a context given back has no picture to keep: the lesser tier lands at once, also one that was waiting', () => {
    compiles(() => {
      for (const already of [false, true]) {
        const r = shown('high')
        if (already) {
          r.setTier('flat')
          expect(r.perf().tier).toBe('high')
        }
        r.canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }))
        r.canvas.dispatchEvent(new Event('webglcontextrestored'))
        r.setTier('flat')
        expect(r.perf().tier).toBe('flat')
        r.dispose()
      }
    })
  })

  it('an empty map given back its context waits for its programs too', () => {
    compiles(({ link }) => {
      link(true)
      const r = createThreeRenderer(h.host, { quality: 'flat', reducedMotion: false })
      boxCanvas(r.canvas, 800, 600)
      look()
      const before = r.drawnCounts().presented
      expect(before).toBeGreaterThan(0)
      link(false)
      r.canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }))
      gpu.renderers[0].info.programs.length = 0
      r.canvas.dispatchEvent(new Event('webglcontextrestored'))
      look()
      expect(r.drawnCounts().presented).toBe(before)
      link(true)
      look()
      expect(r.drawnCounts().presented).toBeGreaterThan(before)
      r.dispose()
    })
  })

  it('a tier whose programs are never built lands after 10 s all the same', () => {
    compiles(({ more }) => {
      const r = shown('high')
      more()
      r.setTier('flat')
      for (let i = 0; i < 100; i++) look()
      expect(r.perf().tier).toBe('high')
      for (let i = 0; i < 30; i++) look()
      expect(r.perf().tier).toBe('flat')
      r.dispose()
    })
  })

  /** `n` programs just built, the first use of each `ms` long (three asks the GPU process about it, and waits); how many were used. */
  const unused = (n: number, ms: number): (() => number) => {
    let used = 0
    for (let i = 0; i < n; i++) {
      let known = false
      const p: Prog = { type: 'x', name: '', cacheKey: `unused ${i}`, isReady: () => true, getUniforms: () => { if (!known) { known = true; used++; h.frames.advance(ms) } } }
      ;(gpu.renderers[0].info.programs as unknown as Prog[]).push(p)
    }
    return () => used
  }

  it('the first use of each program comes before the change lands, a few at a time, never all of them in one go', () => {
    compiles(({ link }) => {
      const r = shown('flat')
      r.setTier('high')
      const used = unused(20, 100)
      link(true)
      let longest = 0
      for (let i = 0; i < 200 && r.perf().tier === 'flat'; i++) {
        const from = performance.now()
        vi.advanceTimersToNextTimer()
        longest = Math.max(longest, performance.now() - from)
      }
      expect(r.perf().tier).toBe('high')
      expect(used(), 'none left for the frame that lands').toBe(20)
      expect(longest, 'the window held by one at a time').toBeLessThan(200)
      r.dispose()
    })
  })

  /** Runs the loop and its timers until a frame is drawn: the longest the window was held. */
  const heldUntilDrawn = (r: ReturnType<typeof createThreeRenderer>): number => {
    const drawn = r.drawnCounts().presented
    let longest = 0
    for (let i = 0; i < 200 && r.drawnCounts().presented === drawn; i++) {
      const from = performance.now()
      if (vi.getTimerCount() > 0) vi.advanceTimersToNextTimer()
      else h.frames.step()
      longest = Math.max(longest, performance.now() - from)
    }
    expect(r.drawnCounts().presented).toBeGreaterThan(drawn)
    return longest
  }

  it('the first frame, and the first of a new world, use their programs a few at a time too, never all of them in one go', () => {
    compiles(({ link, more }) => {
      link(true)
      const r = createThreeRenderer(h.host, { quality: 'flat', reducedMotion: false })
      boxCanvas(r.canvas, 800, 600)
      const first = unused(40, 100) // over the 3 s a frame waits for programs to be built
      h.frames.step()
      expect(r.drawnCounts().readying, 'the viewer hears that it is under way').toBe(true)
      expect(heldUntilDrawn(r), 'the window held by one at a time').toBeLessThan(200)
      expect([first(), r.drawnCounts().readying]).toEqual([40, undefined])
      more()
      const next = unused(20, 100)
      r.draw(smallCity(), smallText(), false)
      expect(heldUntilDrawn(r)).toBeLessThan(200)
      expect(next()).toBe(20)
      r.dispose()
    })
  })

  it('programs a world drawn meanwhile needs are used a few at a time as well, before the frame', () => {
    compiles(({ link }) => {
      link(true)
      const r = createThreeRenderer(h.host, { quality: 'flat', reducedMotion: false })
      boxCanvas(r.canvas, 800, 600)
      const first = unused(3, 100)
      const proto = FakeWebGLRenderer.prototype as unknown as { compile(...a: unknown[]): void }
      const compile = proto.compile
      let later: (() => number) | null = null
      proto.compile = function (...a) {
        compile.apply(this, a)
        if (first() === 3) later ??= unused(3, 100)
      }
      expect(heldUntilDrawn(r)).toBeLessThan(200)
      expect(later!()).toBe(3)
      r.dispose()
    })
  })

  it('a frame that takes over a second to draw is logged, with what of it was the rendering', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const slow = (): string[] => info.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('to draw at'))
    const r = createThreeRenderer(h.host, { quality: 'flat', reducedMotion: false })
    boxCanvas(r.canvas, 800, 600)
    r.draw(smallCity(), smallText(), false)
    h.frames.run(5)
    expect(r.drawnCounts().presented).toBeGreaterThan(0)
    expect(slow()).toEqual([])
    gpu.onRender = () => { gpu.onRender = null; h.frames.advance(1_200) }
    r.setTheme('glass', THEMES.glass)
    h.frames.run(5)
    expect(slow()).toHaveLength(1)
    expect(slow()[0]).toMatch(/a frame took 1200 ms to draw at flat, 1200 of it rendering, \d+ programs/)
    info.mockRestore()
    r.dispose()
  })

  it('a world drawn while the first frame uses its programs has its own waited for', () => {
    compiles(({ link, more }) => {
      link(true)
      const r = createThreeRenderer(h.host, { quality: 'flat', reducedMotion: false })
      boxCanvas(r.canvas, 800, 600)
      const used = unused(5, 100)
      h.frames.step()
      link(false)
      more()
      r.draw(smallCity(), smallText(), false)
      vi.advanceTimersByTime(1_000)
      h.frames.step()
      expect([used(), r.drawnCounts().presented]).toEqual([5, 0])
      link(true)
      vi.advanceTimersByTime(1_000)
      h.frames.step()
      expect(r.drawnCounts().presented).toBeGreaterThan(0)
      r.dispose()
    })
  })

  it('a graphics card so slow that the first uses take over 10 s: the change still waits for each of them', () => {
    compiles(({ link }) => {
      const r = shown('flat')
      r.setTier('high')
      const used = unused(20, 900)
      link(true)
      for (let i = 0; i < 200 && r.perf().tier === 'flat'; i++) vi.advanceTimersToNextTimer()
      expect(r.perf().tier).toBe('high')
      expect(used(), 'none left for the frame that lands').toBe(20)
      r.dispose()
    })
  })

  it('no frame is drawn while the programs are used the first time: each would wait for it; the map draws on once it lands', () => {
    compiles(({ link }) => {
      const r = shown('flat')
      r.setTier('high')
      unused(20, 100)
      link(true)
      vi.advanceTimersToNextTimer()
      const drawn = r.drawnCounts().presented
      r.setHovered('b1')
      h.frames.step()
      expect([r.perf().tier, r.drawnCounts().presented]).toEqual(['flat', drawn])
      vi.advanceTimersByTime(1_000)
      expect(r.perf().tier).toBe('high')
      h.frames.step()
      expect(r.drawnCounts().presented).toBeGreaterThan(drawn)
      r.dispose()
    })
  })

  it('a new world drawn while the programs are used the first time: the map draws on while its own are built', () => {
    compiles(({ link, more }) => {
      const r = shown('flat')
      r.setTier('high')
      const used = unused(2, 100)
      link(true)
      vi.advanceTimersToNextTimer()
      link(false)
      more()
      r.setHovered('b1')
      h.frames.step()
      const drawn = r.drawnCounts().presented
      vi.advanceTimersByTime(1_000)
      expect([used(), r.perf().tier]).toEqual([2, 'flat'])
      h.frames.step()
      expect(r.drawnCounts().presented).toBe(drawn + 1)
      link(true)
      vi.advanceTimersByTime(1_000)
      expect(r.perf().tier).toBe('high')
      r.dispose()
    })
  })

  it('changed back while the programs are used the first time, the map draws on', () => {
    compiles(({ link }) => {
      const r = shown('flat')
      r.setTier('high')
      unused(20, 100)
      link(true)
      vi.advanceTimersToNextTimer()
      const drawn = r.drawnCounts().presented
      h.frames.step()
      r.setTier('flat')
      h.frames.step()
      expect([r.perf().tier, r.drawnCounts().presented]).toEqual(['flat', drawn + 1])
      r.dispose()
    })
  })

  it('drawn in software, the programs are used only once the last frame is off the GPU', () => {
    gpu.gpuName = 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)'
    gpu.fences.on = true
    gpu.fences.signalAfter = null
    compiles(({ link }) => {
      const r = shown('flat')
      r.setTier('high')
      const used = unused(3, 1)
      link(true)
      vi.advanceTimersByTime(500)
      expect([used(), r.perf().tier]).toEqual([0, 'flat'])
      gpu.fences.signalAfter = 0
      vi.advanceTimersByTime(500)
      expect([used(), r.perf().tier]).toEqual([3, 'high'])
      r.dispose()
    })
  })

  it('what only the tier asked for shows is compiled with the rest, and stays hidden until it lands', () => {
    compiles(({ link }) => {
      const proto = FakeWebGLRenderer.prototype as unknown as { compile(s: THREE.Object3D, c: THREE.Camera): void }
      const own = proto.compile
      const seen = new Set<string>()
      proto.compile = function (s, c) {
        s.traverse((o) => { seen.add((o.userData.stage as string | undefined) ?? o.name) })
        own.call(this, s, c)
      }
      const r = shown('flat')
      const parts = (): string[] => {
        const on: string[] = []
        sceneOf().traverseVisible((o) => { on.push((o.userData.stage as string | undefined) ?? o.name) })
        return ['beams', 'shafts', 'holo-dust'].filter((n) => on.includes(n))
      }
      expect(parts()).toEqual([])
      expect(seen.has('beams'), 'nothing more is built for the tier drawn').toBe(false)
      r.setTier('high')
      expect(['beams', 'shafts', 'holo-dust'].filter((n) => seen.has(n))).toEqual(['beams', 'shafts', 'holo-dust'])
      expect(parts()).toEqual([])
      link(true)
      vi.advanceTimersByTime(1_000)
      expect(parts()).toEqual(['beams', 'shafts', 'holo-dust'])
      r.dispose()
    })
  })

  it('Flat asked for while the city arrives ends the arrival at once', () => {
    compiles(() => {
      const r = shown('high', { arrival: true })
      expect(r.drawnCounts().arrival).toBe('running')
      r.setTier('flat')
      expect(r.drawnCounts().arrival).toBe('done')
      r.dispose()
    })
  })
})
