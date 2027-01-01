// threeRenderer: picking and focus. A real Raycaster shot through the real scene at a building, a
// line's pick tube, a district's slab and empty space; the pick tolerance from the buildings' screen
// boxes; where the probe finds a part on screen (screenPoint, linePoints, visibleIds); and how a
// focus, a hover and a selection dim and light the parts.
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { BUFFER_SETTLE_MS, createThreeRenderer, type ThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import { LOOK_CHECK_MEASURE, LOOK_SLICE_MS } from '../../../src/renderer/src/world/engine/bufferFit'
import type { SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import { RIBBON_SEGMENTS, RIBBON_STATE } from '../../../src/renderer/src/world/engine/batching'
import { LABEL_MIN_OPACITY } from '../../../src/renderer/src/world/engine/viewMath'
import { LOOK_CODE } from '../../../src/renderer/src/world/engine/themes'
import type { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js'
import {
  atRatio, bldg, boxBatches, boxCanvas, cameraOf, conduit, DEFAULT_OPTS, district, floorsOf, gpu, installFrames, labelsOf, makeHost, orb, measureHook, resizeHost, sceneOf, searchesBegun, smallCity, smallText,
  withHarness, withData, worldOf, newPose } from './threeHarness'

/** Sphere.setFromPoints itself, before any spy (searches() may spy on it more than once in a test). */
const SPHERE_FROM_POINTS = THREE.Sphere.prototype.setFromPoints

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))

const h = withHarness()

type V = [number, number, number]

/** Where a world point shows on the 800x600 canvas, in client pixels (as the renderer's camera projects it). */
function client(p: THREE.Vector3 | V): { x: number; y: number } {
  const cam = cameraOf()
  cam.updateMatrixWorld()
  const v = (Array.isArray(p) ? new THREE.Vector3(...p) : p.clone()).project(cam)
  return { x: ((v.x + 1) / 2) * 800, y: ((1 - v.y) / 2) * 600 }
}
const dist3 = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const pickAt = (r: ThreeRenderer, p: THREE.Vector3 | V): ReturnType<ThreeRenderer['pick']> => { const c = client(p); return r.pick(c.x, c.y) }

/** Lands the camera at `pos` looking at `target` and draws a frame there. */
function look(r: ThreeRenderer, pos: V, target: V): void {
  void r.flyTo({ pos, target }, true)
  h.frames.step()
}

/**
 * A straight line e at roof height (y 9) from p to q, the tower z behind it (seen from +z), and a
 * dangling line g from q to open ground.
 */
function wall(): SceneModel {
  return {
    districts: [district('d1', [0, 0, 0], 30)],
    buildings: [
      bldg('p', [-20, 0, 0], { floors: 3, height: 9 }),
      bldg('q', [20, 0, 0], { floors: 3, height: 9 }),
      bldg('z', [0, 0, -15], { floors: 10, height: 30 }),
    ],
    conduits: [
      conduit('e', [-20, 0, 0], [20, 0, 0], { ctrl: [0, 0, 0] }), // its ends on p's and q's feet: raised to their roofs, a straight line at y 9
      conduit('g', [20, 0, 0], [40, 0, -30], { ctrl: [30, 0, -15] }), // from q's roof down to open ground
    ],
    orbs: [],
  }
}

function drawn(model: SceneModel = smallCity()): ThreeRenderer {
  const r = createThreeRenderer(h.host, DEFAULT_OPTS)
  boxCanvas(r.canvas, 800, 600)
  r.draw(model, smallText(), false)
  h.frames.step()
  return r
}

const topFloor = (id: string): THREE.Vector3 => {
  const fl = floorsOf(worldOf(sceneOf()), id)
  return fl[fl.length - 1].getWorldPosition(new THREE.Vector3())
}

describe('threeRenderer pick', () => {
  it('nothing is picked, found or seen on a canvas with no box yet', () => {
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    expect(r.drawnCounts().districts).toBe(0) // nothing drawn yet
    r.draw(smallCity(), smallText(), false)
    h.frames.step()
    expect(r.pick(400, 300)).toBeNull()
    expect(r.screenPoint('a')).toBeNull()
    expect(r.screenPoint('e1')).toBeNull()
    expect(r.linePoints('e1')).toEqual([])
    boxCanvas(r.canvas, 800, 0)
    expect(r.pick(400, 300)).toBeNull()
    expect(r.screenPoint('a')).toBeNull()
    expect(r.linePoints('e1')).toEqual([])
    boxCanvas(r.canvas, 800, 600)
    expect(r.screenPoint('nope')).toBeNull()
    expect(r.linePoints('nope')).toEqual([])
    r.dispose()
  })

  it('a building, a line and empty space, close up; at the districts tier a slab picks its district', () => {
    const city = smallCity()
    const r = drawn(city)
    look(r, [-6, 14, 12], [-6, 5, 0])
    expect(r.drawnCounts().tier).toBe('floors')
    expect(pickAt(r, topFloor('a'))).toEqual({ kind: 'node', id: 'a' })
    look(r, [-6, 22, 30], [-6, 5, 0])
    expect(r.drawnCounts().tier).toBe('buildings')
    expect(pickAt(r, topFloor('a'))).toEqual({ kind: 'node', id: 'a' })
    expect(pickAt(r, topFloor('b'))).toEqual({ kind: 'node', id: 'b' })
    // the top of e1's arch, well clear of both roofs (its ends are not on a building's foot: no lift)
    const e1 = city.conduits[0]
    const arch = new THREE.QuadraticBezierCurve3(new THREE.Vector3(...e1.from), new THREE.Vector3(...e1.ctrl), new THREE.Vector3(...e1.to))
    expect(pickAt(r, arch.getPoint(0.5))).toEqual({ kind: 'edge', id: 'e1' })
    expect(r.pick(2, 2)).toBeNull() // the sky
    expect(r.pick(2, 2)).toBeNull() // again, the screen boxes kept from the first
    // far out: the districts tier
    look(r, [0, 60, 90], [10, 0, 10])
    expect(r.drawnCounts().tier).toBe('districts')
    expect(pickAt(r, [0, 0.5, 0])).toEqual({ kind: 'district', id: 'd1' })
    expect(pickAt(r, [60, 0.5, 0])).toEqual({ kind: 'district', id: 'd2' })
    // the external stays an orb: it is in no district
    expect(pickAt(r, [30, 2.2, 40])).toEqual({ kind: 'node', id: 'x' })
    r.dispose()
  })

  // world-hang :127 (A2.1): a new world is drawn, the selection cleared (which tiers the camera where it still stands)
  // and the camera put at the overview at once, all before the next frame; a click in between picked by the tier of
  // the camera before the overview, a building where the overview shows its district.
  it('a camera the rig puts between frames is tiered at once: a pick before the next frame picks what that camera shows', () => {
    const r = drawn()
    look(r, [-6, 22, 30], [-6, 5, 0])
    expect(r.drawnCounts().tier).toBe('buildings')
    r.setSelected(null)
    void r.overview(true) // no frame after it
    expect(r.drawnCounts().tier).toBe('districts')
    expect(pickAt(r, topFloor('a'))).toEqual({ kind: 'district', id: 'd1' })
    expect(pickAt(r, [0, 0.5, 0])).toEqual({ kind: 'district', id: 'd1' })
    // And in again at once: the buildings, before any frame.
    void r.flyTo({ pos: [-6, 22, 30], target: [-6, 5, 0] }, true)
    expect(r.drawnCounts().tier).toBe('buildings')
    expect(pickAt(r, topFloor('a'))).toEqual({ kind: 'node', id: 'a' })
    // The frame after changes neither.
    h.frames.step()
    expect(r.drawnCounts().tier).toBe('buildings')
    expect(pickAt(r, topFloor('a'))).toEqual({ kind: 'node', id: 'a' })
    r.dispose()
  })

  // Every other writer, outside a frame, of what the tier is worked out from (the camera's distance over the overview's,
  // and the parts asked for): the hand (the wheel, through OrbitControls and through the fix below a ratio of 1), a panel's
  // change and a resize (the overview fitted again, a camera moved by hand left where it is), and a new world drawn.
  const wheel = (r: ThreeRenderer, deltaY: number): void => {
    r.canvas.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true, clientX: 400, clientY: 300 }))
  }
  it.each([1, 0.9])('a camera the hand moves between frames (the wheel, at a ratio of %s) is tiered at once: no building is picked on the bare canvas (world-hang :127)', (dpr) => {
    vi.stubGlobal('devicePixelRatio', dpr)
    const r = drawn()
    look(r, [-6, 22, 30], [-6, 5, 0])
    r.setSelected(null)
    expect(r.drawnCounts().tier).toBe('buildings')
    for (let i = 0; i < 100; i++) wheel(r, 100) // out to the furthest the controls allow, past the overview
    expect(r.drawnCounts().tier).toBe('districts')
    expect(pickAt(r, topFloor('a'))).toEqual({ kind: 'district', id: 'd1' })
    h.frames.step()
    expect(r.drawnCounts().tier).toBe('districts')
    expect(pickAt(r, topFloor('a'))).toEqual({ kind: 'district', id: 'd1' })
    r.dispose()
  })

  it('a panel that changes the overview between frames retiers a camera moved by hand at once', () => {
    const r = drawn()
    r.setSelected(null)
    atRatio(r, h.frames, 0.8)
    expect(r.drawnCounts().tier).toBe('districts')
    r.setRightReserve(400, 400) // the city fitted to half the width: its overview stands further back
    const now = r.drawnCounts().tier
    expect(now).not.toBe('districts')
    h.frames.step()
    expect(r.drawnCounts().tier).toBe(now)
    r.dispose()
  })

  it('a resize that changes the overview between frames retiers a camera moved by hand at once', () => {
    let observed: ((entries?: Array<{ target: Element }>) => void) | null = null
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: (entries?: Array<{ target: Element }>) => void) { observed = cb }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    })
    const r = drawn()
    r.setSelected(null)
    atRatio(r, h.frames, 0.8)
    expect(r.drawnCounts().tier).toBe('districts')
    resizeHost(h.host, 300, 600) // the city fitted to a narrow view: its overview stands further back
    boxCanvas(r.canvas, 300, 600)
    ;(observed as unknown as (entries?: Array<{ target: Element }>) => void)([{ target: h.host }])
    const now = r.drawnCounts().tier
    expect(now).not.toBe('districts')
    h.frames.step()
    expect(r.drawnCounts().tier).toBe(now)
    r.dispose()
  })

  it('a wider world drawn between frames retiers a camera moved by hand at once', () => {
    const r = drawn()
    r.setSelected(null)
    atRatio(r, h.frames, 0.8)
    expect(r.drawnCounts().tier).toBe('districts')
    const wide = smallCity()
    wide.districts.push(district('d3', [240, 0, 0], 16))
    wide.buildings.push(bldg('f', [240, 0, 0], { floors: 1, height: 4 }))
    r.draw(wide, smallText(), false) // its overview stands further back
    const now = r.drawnCounts().tier
    expect(now).not.toBe('districts')
    h.frames.step()
    expect(r.drawnCounts().tier).toBe(now)
    r.dispose()
  })

  // A2.1 TIERCOST: heldTier holds no margin at a tier's edge (the spec's fixed ZOOM_FAR and ZOOM_NEAR), so a hand
  // wheeling back and forth over it between frames crosses it on every turn. Each crossing is tiered at once for a pick;
  // the scene is laid out for the tier (the walk over every part, which sets the slabs shown or not) once, by the next frame.
  it("a hand crossing a tier's edge back and forth between frames is tiered at once each time, and laid out once, by the next frame", () => {
    const r = drawn()
    r.setSelected(null)
    atRatio(r, h.frames, 0.73) // just inside the buildings: one turn of the wheel out is past ZOOM_FAR
    expect(r.drawnCounts().tier).toBe('buildings')
    let slab: THREE.Object3D | undefined
    sceneOf().traverse((o) => { if (!slab && Array.isArray(o.userData.slabIds)) slab = o })
    let shown = slab!.visible
    let walks = 0
    Object.defineProperty(slab!, 'visible', { configurable: true, get: () => shown, set: (v: boolean) => { shown = v; walks++ } })
    const district1 = { kind: 'district', id: 'd1' }
    const crossings = (n: number, out: boolean): void => {
      for (let i = 0; i < n; i++, out = !out) {
        wheel(r, out ? 100 : -100)
        expect(r.drawnCounts().tier).toBe(out ? 'districts' : 'buildings')
        expect(pickAt(r, topFloor('a'))).toEqual(out ? district1 : { kind: 'node', id: 'a' })
      }
    }
    crossings(11, true) // ends past the edge, at the districts
    expect(walks).toBe(0)
    h.frames.step()
    expect(walks).toBe(1)
    expect(shown).toBe(true) // laid out for the districts
    expect(pickAt(r, topFloor('a'))).toEqual(district1)
    crossings(10, false) // in and out again, ending at the districts the scene is laid out for: nothing to walk
    h.frames.step()
    expect(walks).toBe(1)
    expect(pickAt(r, topFloor('a'))).toEqual(district1)
    r.dispose()
  })

  it('picking a floor still returns its building id through the instanced pool', () => {
    const r = drawn()
    look(r, [-6, 14, 12], [-6, 5, 0])
    expect(r.drawnCounts().tier).toBe('floors')
    const floors = floorsOf(worldOf(sceneOf()), 'a')
    expect(floors).toHaveLength(3)
    // The floors draw through the solid look's slab pool, not as their own meshes: each one is an instance there.
    const pool = boxBatches(sceneOf()).find((im) => (im.material as THREE.ShaderMaterial).customProgramCacheKey() === 'lw-slab-box' &&
      im.geometry.attributes.aLook.getX(0) === LOOK_CODE.solid) as THREE.InstancedMesh
    expect(pool).toBeDefined()
    const at = new THREE.Matrix4()
    const spots = Array.from({ length: pool.count }, (_, k) => { pool.getMatrixAt(k, at); return new THREE.Vector3().setFromMatrixPosition(at) })
    for (const fl of floors) {
      expect(fl.visible).toBe(false)
      const p = fl.getWorldPosition(new THREE.Vector3())
      expect(spots.some((s) => s.distanceTo(p) < 1e-6)).toBe(true)
      expect(pickAt(r, p)).toEqual({ kind: 'node', id: 'a' })
    }
    r.dispose()
  })

  it('a planned part on no district stays drawn and pickable from far away: a linked build world (round 3 A)', () => {
    // Drawn: its group is shown and a mesh in it (its block, or its floors nearer in) is an instance of a slab pool.
    const shown = (world: THREE.Object3D, id: string): boolean => {
      const g = floorsOf(world, id)[0].parent!.parent!
      const at = new THREE.Matrix4()
      const spots = boxBatches(sceneOf()).flatMap((im) => Array.from({ length: im.count }, (_, k) => { im.getMatrixAt(k, at); return new THREE.Vector3().setFromMatrixPosition(at) }))
      let drawnMesh = false
      g.traverse((o) => {
        if (!(o as THREE.Mesh).isMesh) return
        const p = o.getWorldPosition(new THREE.Vector3())
        if (spots.some((s) => s.distanceTo(p) < 1e-6)) drawnMesh = true
      })
      return g.visible && drawnMesh
    }
    const planned = (id: string, pos: V): ReturnType<typeof bldg> => bldg(id, pos, { floors: 2, height: 6, look: 'wire' })
    // One built part in its district, and two planned parts on the ring outside every district
    const r = drawn({ districts: [district('d1', [0, 0, 0], 12)], buildings: [bldg('a', [0, 0, 0]), planned('w1', [40, 0, 0]), planned('w2', [-40, 0, 0])], conduits: [], orbs: [] })
    expect(r.drawnCounts().tier).toBe('districts')
    const world = worldOf(sceneOf())
    expect(shown(world, 'a')).toBe(false) // under its district's slab
    expect(shown(world, 'w1')).toBe(true)
    expect(shown(world, 'w2')).toBe(true)
    expect(pickAt(r, topFloor('w1'))).toEqual({ kind: 'node', id: 'w1' })
    // isShown: drawn itself, or stood for by its district's slab
    expect(['a', 'w1', 'w2', 'nope'].map((id) => r.isShown(id))).toEqual([true, true, true, false])
    r.dispose()
    // An empty build folder: nothing built yet, so every part is planned and none has a district
    const empty = drawn({ districts: [], buildings: [planned('p1', [20, 0, 0]), planned('p2', [-20, 0, 0])], conduits: [], orbs: [] })
    expect(empty.drawnCounts().tier).toBe('districts')
    expect(shown(worldOf(sceneOf()), 'p1')).toBe(true)
    expect(shown(worldOf(sceneOf()), 'p2')).toBe(true)
    empty.dispose()
  })

  it('a click a few pixels beside a building far away still picks it (the screen boxes)', () => {
    const r = drawn()
    atRatio(r, h.frames, 0.6)
    expect(r.drawnCounts().tier).toBe('buildings')
    // c's right edge on screen, then a little past it
    const fl = floorsOf(worldOf(sceneOf()), 'c')[0]
    const beside = (): [number, number] => {
      const right = client(fl.localToWorld(new THREE.Vector3(2.5, 0, 2.5)))
      const xs = [-2.5, 2.5].flatMap((x) => [-2.5, 2.5].map((z) => client(fl.localToWorld(new THREE.Vector3(x, 0, z))).x))
      return [Math.max(...xs, right.x), right.y]
    }
    const [edge, y] = beside()
    expect(r.pick(edge + 3, y)).toEqual({ kind: 'node', id: 'c' })
    expect(r.pick(edge + 40, y)).toBeNull()
    // the next frame works the boxes out again (from the geometries' kept bounds)
    h.frames.step()
    const [edge2, y2] = beside()
    expect(r.pick(edge2 + 3, y2)).toEqual({ kind: 'node', id: 'c' })
    r.dispose()
  })

  it('a building behind the camera, or one with a corner inside the near plane, has no screen box', () => {
    const r = drawn({ districts: [district('d1', [0, 0, 0], 20)], buildings: [bldg('s', [0, 0, 0], { floors: 1, height: 3 }), bldg('t', [0, 0, -30])], conduits: [], orbs: [] })
    // turned round: s behind the camera
    look(r, [0, 4, 8], [0, 3, 30])
    expect(r.pick(2, 2)).toBeNull()
    r.dispose()
  })

  it('a line in front of a building takes the click only where the ray touches it; a building in front of a line wins', () => {
    const r = drawn(wall())
    look(r, [0, 12, 40], [0, 9, 0])
    expect(r.drawnCounts().tier).not.toBe('districts')
    expect(pickAt(r, [0, 9, 0])).toEqual({ kind: 'edge', id: 'e' })
    // in the fat pick tube, but 0.7 from the line: the tower behind takes it
    expect(pickAt(r, [0, 9.7, 0])).toEqual({ kind: 'node', id: 'z' })
    // near the line's end over p's roof: the building there
    expect(pickAt(r, [-18.5, 9.2, 0])).toEqual({ kind: 'node', id: 'p' })
    // from behind the tower: the tower, though the line is behind it
    look(r, [0, 14, -40], [0, 9, 0])
    expect(r.drawnCounts().tier).toBe('buildings')
    expect(pickAt(r, [0, 9, -12.5])).toEqual({ kind: 'node', id: 'z' })
    r.dispose()
  })

  it('near the end of a line with no building there, the line itself is picked', () => {
    const r = drawn(wall())
    look(r, [40, 30, -10], [40, 0, -30])
    const g = new THREE.QuadraticBezierCurve3(new THREE.Vector3(20, 9, 0), new THREE.Vector3(30, 4.5, -15), new THREE.Vector3(40, 0, -30))
    expect(pickAt(r, g.getPoint(0.98))).toEqual({ kind: 'edge', id: 'g' })
    r.dispose()
  })
})

describe('threeRenderer probe', () => {
  it('screenPoint: a point that picks the building, the orb or the line; null off screen', () => {
    const r = drawn()
    look(r, [-6, 22, 30], [-6, 5, 0])
    for (const id of ['a', 'b']) {
      const pt = r.screenPoint(id) as { x: number; y: number }
      expect(pt).not.toBeNull()
      expect(r.pick(pt.x, pt.y)).toEqual({ kind: 'node', id })
    }
    const pe = r.screenPoint('e1') as { x: number; y: number }
    expect(pe).not.toBeNull()
    expect(r.pick(pe.x, pe.y)).toEqual({ kind: 'edge', id: 'e1' })
    expect(r.screenPoint('c')).toBeNull() // off the picture
    expect(r.screenPoint('x')).toBeNull()
    // far out, the orb is still an orb (it is in no district); a building stands for its district
    look(r, [0, 60, 90], [10, 0, 10])
    const px = r.screenPoint('x') as { x: number; y: number }
    expect(r.pick(px.x, px.y)).toEqual({ kind: 'node', id: 'x' })
    expect(r.screenPoint('a')).toBeNull()
    // looking away from the city
    look(r, [0, 20, -150], [0, 20, -400])
    expect(r.screenPoint('a')).toBeNull()
    expect(r.screenPoint('x')).toBeNull()
    expect(r.screenPoint('e1')).toBeNull()
    expect(r.linePoints('e1')).toEqual([])
    expect(r.visibleIds()).toEqual([])
    r.dispose()
  })

  it('screenPoint: a building hidden behind a tower has none; a line over a tower is found past it', () => {
    const r = drawn(wall())
    look(r, [0, 12, 40], [0, 9, 0])
    const pe = r.screenPoint('e') as { x: number; y: number }
    expect(pe).not.toBeNull()
    expect(r.pick(pe.x, pe.y)).toEqual({ kind: 'edge', id: 'e' })
    // its middle is over the tower: the point found is off to one side, over open ground
    expect(Math.abs(pe.x - client([0, 9, 0]).x)).toBeGreaterThan(5)
    // from far behind the tower, low: p and q are hidden behind it
    look(r, [0, 10, -160], [0, 9, 0])
    const hiddenIds = ['p', 'q'].filter((id) => r.screenPoint(id) === null)
    expect(hiddenIds.length).toBeGreaterThan(0)
    r.dispose()
  })

  // A click's point reaches the page as float32 (Chromium), and a hand is never exact: a line's point
  // must pick the line at its float32 copy and half a pixel round it. The e2e clicked a line at a
  // point a hair from the line crossing it, and the card that opened was the other line's (WVTREE).
  type Pt = { x: number; y: number }
  const ring = (p: Pt): Pt[] => [[0.5, 0], [-0.5, 0], [0, 0.5], [0, -0.5]].map(([dx, dy]) => ({ x: p.x + dx, y: p.y + dy }))
  const picksA = (r: ThreeRenderer, p: Pt): boolean => { const hit = r.pick(p.x, p.y); return hit?.kind === 'edge' && hit.id === 'a' }
  /**
   * Line a, straight along x at y 5, and line b nearer the camera (z 6), no building. From in front
   * and above, b's band on screen lies under a's. The camera is raised until a's middle is a quarter
   * pixel clear of b's band, halfway between where a click on that exact point starts to pick a and
   * where every point of its half-pixel ring does: the exact point and its float32 copy pick a, a
   * point of the ring picks b.
   */
  function grazing(b: ReturnType<typeof conduit>): ThreeRenderer {
    const r = drawn({ districts: [], buildings: [], conduits: [conduit('a', [-10, 5, 0], [10, 5, 0], { ctrl: [0, 5, 0] }), b], orbs: [] })
    const mid = (y0: number): Pt => { look(r, [0, y0, 30], [0, 5, 0]); return client([0, 5, 0]) }
    const centre = (y0: number): boolean => picksA(r, mid(y0))
    const steady = (y0: number): boolean => { const p = mid(y0); return picksA(r, p) && ring(p).every((q) => picksA(r, q)) }
    const edgeOf = (ok: (y0: number) => boolean): number => {
      let lo = 5 // level with the lines: b in front of a
      let hi = 25 // well above: a far clear of b
      expect([ok(lo), ok(hi)]).toEqual([false, true])
      for (let i = 0; i < 30; i++) {
        const m = (lo + hi) / 2
        if (ok(m)) hi = m
        else lo = m
      }
      return hi
    }
    const p = mid((edgeOf(centre) + edgeOf(steady)) / 2)
    expect(picksA(r, p)).toBe(true)
    expect(picksA(r, { x: Math.fround(p.x), y: Math.fround(p.y) })).toBe(true)
    expect(ring(p).map((q) => r.pick(q.x, q.y))).toContainEqual({ kind: 'edge', id: 'b' })
    return r
  }

  it('screenPoint: a line crossed by another gives a point whose float32 copy and half-pixel ring all pick it', () => {
    // b rises to the right: right of a's middle its band covers a, left of it a is clear of it
    const r = grazing(conduit('b', [-10, 3, 6], [10, 7, 6], { ctrl: [0, 5, 6] }))
    const pt = r.screenPoint('a') as Pt
    expect(pt, 'line a: no point').not.toBeNull()
    for (const q of [{ x: Math.fround(pt.x), y: Math.fround(pt.y) }, ...ring(pt)]) {
      expect(r.pick(q.x, q.y), `line a, a click at ${q.x}, ${q.y} near its point ${pt.x}, ${pt.y}`).toEqual({ kind: 'edge', id: 'a' })
    }
    r.dispose()
  })

  it('screenPoint: none for a line with no point that surely picks it (b beside it, half a pixel off, all the way)', () => {
    // b runs beside a past both its ends: every point of a is a quarter pixel from b's band
    const r = grazing(conduit('b', [-20, 5, 6], [20, 5, 6], { ctrl: [0, 5, 6] }))
    expect(r.screenPoint('a'), 'line a').toBeNull()
    r.dispose()
  })

  it('linePoints: the points of a line on screen with no building in front, at any tier', () => {
    const r = drawn(wall())
    look(r, [0, 12, 40], [0, 9, 0])
    const front = r.linePoints('e')
    expect(front.length).toBe(19) // every point: the tower is behind the line
    // from behind the tower, the points behind it are hidden
    look(r, [0, 14, -40], [0, 9, 0])
    const behind = r.linePoints('e')
    expect(behind.length).toBeGreaterThan(0)
    expect(behind.length).toBeLessThan(19)
    // the districts tier: the slab, not the hidden buildings, is what stands in the way (e runs over it, g mostly off it)
    look(r, [0, 10, -60], [0, 9, 0])
    expect(r.drawnCounts().tier).toBe('districts')
    expect(r.linePoints('e')).toEqual([])
    expect(r.linePoints('g').length).toBeGreaterThan(0)
    r.dispose()
  })

  it('visibleIds: the parts whose centre is in the picture', () => {
    const r = drawn()
    atRatio(r, h.frames, 1)
    expect(r.visibleIds().sort()).toEqual(['a', 'b', 'c', 'e1', 'e2', 'x'])
    r.dispose()
  })
})

/** smallCity with a wireframe building w (its seams pulse: their opacity is the pulse's, not the focus's). */
function cityWithWire(): SceneModel {
  const m = smallCity()
  m.buildings.push(bldg('w', [-6, 0, -10], { look: 'wire' }))
  return m
}
/** The ribbon (solid or dashed) that draws every line of that kind (look spec §3.2). */
const ribbonOf = (kind: 'solid' | 'dashed'): THREE.Mesh => worldOf(sceneOf()).children.find((c) => c.userData.ribbon === kind) as THREE.Mesh
/** Line `slot`'s state in ribbon `kind` (RIBBON_STATE), the same on all its vertices, or NaN when they differ. */
const stateOf = (kind: 'solid' | 'dashed', slot: number): number => {
  const a = ribbonOf(kind).geometry.attributes.aState.array as Float32Array
  const per = (RIBBON_SEGMENTS + 1) * 2
  const vs = Array.from(a.slice(slot * per, (slot + 1) * per))
  return vs.every((v) => v === vs[0]) ? vs[0] : NaN
}
const packetsOf = (id: string): THREE.Material[] => {
  const world = worldOf(sceneOf())
  const pick = withData(world, 'edgeId').find((o) => o.userData.edgeId === id) as THREE.Mesh
  const i = world.children.indexOf(pick)
  return world.children.slice(i + 1, i + 4).filter((c) => (c as THREE.Mesh).isMesh && !(c as unknown as { isCSS2DObject?: boolean }).isCSS2DObject)
    .map((c) => (c as THREE.Mesh).material as THREE.Material)
}

describe('threeRenderer focus', () => {
  it('dims the parts outside the focus (x0.12, labels 0.2, packets x0.06), lights those in it (packets x1.9, lines lit in their ribbon), and clears', () => {
    const r = drawn(cityWithWire())
    look(r, [-6, 22, 30], [-6, 5, 0])
    const world = worldOf(sceneOf())
    const fillOf = (id: string): THREE.MeshStandardMaterial => floorsOf(world, id)[0].material as THREE.MeshStandardMaterial
    const base = fillOf('a').opacity
    const wireSeam = (floorsOf(world, 'w')[0].parent as THREE.Object3D).children[1] as THREE.LineSegments
    expect([stateOf('solid', 0), stateOf('dashed', 0)]).toEqual([RIBBON_STATE.rest, RIBBON_STATE.rest])
    const [p1] = packetsOf('e1')
    const [p2] = packetsOf('e2')
    const pb1 = p1.userData.base as number
    const pb2 = p2.userData.base as number
    r.setFocus({ ids: new Set(['a']), edgeIds: new Set(['e1']) })
    expect(fillOf('a').opacity).toBeCloseTo(base)
    expect(fillOf('b').opacity).toBeCloseTo(base * 0.12)
    expect(fillOf('b').userData.f).toBe(0.12)
    expect(stateOf('solid', 0)).toBe(RIBBON_STATE.lit) // e1, in the focus
    expect(stateOf('dashed', 0)).toBe(RIBBON_STATE.dimmed) // e2, outside it
    expect(p1.opacity).toBeCloseTo(Math.min(1, pb1 * 1.9))
    expect(p2.opacity).toBeCloseTo(pb2 * 0.06)
    const wireBefore = (wireSeam.material as THREE.Material).opacity
    expect((wireSeam.material as THREE.Material).userData.f).toBe(0.12)
    expect((wireSeam.material as THREE.Material).opacity).toBe(wireBefore) // the pulse sets it, not the focus
    h.frames.step()
    expect((wireSeam.material as THREE.Material).opacity).toBeLessThan(0.12 + 1e-9)
    // b's name, dimmed to 0.2 by the focus, is too faint to read: it is not drawn at all (F8), and a's (lit) reads in full
    const label = (id: string): CSS2DObject => labelsOf(world, 'bldg').find((l) => l.parent === floorsOf(world, id)[0].parent?.parent) as CSS2DObject
    const name = (id: string): HTMLElement => label(id).element
    expect(label('b').visible).toBe(false)
    expect(label('a').visible).toBe(true)
    expect(name('a').style.opacity).toBe('1')
    // no name on show is drawn fainter than the readable floor
    for (const l of labelsOf(world, 'bldg')) if (l.visible) expect(Number(l.element.style.opacity)).toBeGreaterThanOrEqual(LABEL_MIN_OPACITY)
    // a hovered building's name reads in full, dimmed or not; an unknown id or none hovers nothing
    r.setHovered('b')
    h.frames.step()
    expect(label('b').visible).toBe(true)
    expect(name('b').style.opacity).toBe('1')
    r.setHovered('nope')
    h.frames.step()
    expect(label('b').visible).toBe(false)
    r.setHovered(null)
    // cleared
    r.setFocus(null)
    expect(fillOf('b').opacity).toBeCloseTo(base)
    expect([stateOf('solid', 0), stateOf('dashed', 0)]).toEqual([RIBBON_STATE.rest, RIBBON_STATE.rest])
    expect(p1.opacity).toBeCloseTo(pb1)
    expect(p2.opacity).toBeCloseTo(pb2)
    r.dispose()
  })

  it('hover changes per-edge state without rebuilding the geometry', () => {
    const r = drawn()
    look(r, [-6, 22, 30], [-6, 5, 0])
    const solid = ribbonOf('solid')
    const dashed = ribbonOf('dashed')
    const geos = [solid.geometry, dashed.geometry]
    const positions = [solid.geometry.attributes.position, dashed.geometry.attributes.position]
    const state = solid.geometry.attributes.aState as THREE.BufferAttribute
    const v0 = state.version
    r.setFocus({ ids: new Set(['a', 'b']), edgeIds: new Set(['e1']), hover: true })
    expect([stateOf('solid', 0), stateOf('dashed', 0)]).toEqual([RIBBON_STATE.lit, RIBBON_STATE.dimmed])
    const v1 = state.version
    expect(v1).toBeGreaterThan(v0) // sent to the GPU again
    // the same focus again changes nothing: nothing is sent
    r.setFocus({ ids: new Set(['a', 'b']), edgeIds: new Set(['e1']), hover: true })
    expect(state.version).toBe(v1)
    // the tall and low courses (the buildings and districts tiers) share the one state
    h.frames.step()
    r.setFocus(null)
    expect([stateOf('solid', 0), stateOf('dashed', 0)]).toEqual([RIBBON_STATE.rest, RIBBON_STATE.rest])
    expect(state.version).toBeGreaterThan(v1)
    // nothing was built again: the same geometries, the same vertex buffers
    expect([ribbonOf('solid').geometry, ribbonOf('dashed').geometry]).toEqual(geos)
    expect([ribbonOf('solid').geometry.attributes.position, ribbonOf('dashed').geometry.attributes.position]).toEqual(positions)
    for (const g of geos) for (const a of Object.values(g.attributes)) if (a !== g.attributes.aState) expect((a as THREE.BufferAttribute).version).toBe(0)
    r.dispose()
  })

  it('the ribbon follows the same curve linePoints reports (within 0.5 px at the reference view)', () => {
    const r = drawn()
    look(r, [-6, 22, 30], [-6, 5, 0])
    r.setFocus({ ids: new Set(['a']), edgeIds: new Set() }) // the buildings tier: the lines on the roofs, as linePoints has them
    h.frames.step()
    const solid = ribbonOf('solid')
    solid.updateMatrixWorld()
    const pos = solid.geometry.attributes.position
    // e1 is the solid ribbon's slot 0: cross section s's centre is vertex s * 2 (and s * 2 + 1, the same point)
    const centre = (k: number): { x: number; y: number } => {
      const s = (k * RIBBON_SEGMENTS) / 20
      return client(new THREE.Vector3(pos.getX(s * 2), pos.getY(s * 2), pos.getZ(s * 2)).applyMatrix4(solid.matrixWorld))
    }
    const centres = Array.from({ length: 19 }, (_, i) => centre(i + 1))
    const pts = r.linePoints('e1')
    expect(pts.length).toBeGreaterThan(10)
    for (const p of pts) expect(Math.min(...centres.map((c) => Math.hypot(c.x - p.x, c.y - p.y)))).toBeLessThan(0.5)
    r.dispose()
  })

  it("a hover's passive lines let the click through to the building; the lit lines' labels show, nearest first", () => {
    const r = drawn()
    look(r, [-6, 22, 30], [-6, 5, 0])
    const world = worldOf(sceneOf())
    const label = (id: string): HTMLElement => labelsOf(world, 'edge').find((l) => l.element.textContent === (id === 'e1' ? 'calls' : 'reads'))?.element as HTMLElement
    r.setFocus({ ids: new Set(['a', 'b', 'x']), edgeIds: new Set(['e1', 'e2']), hover: true, passive: new Set(['e1']) })
    expect(label('e1').style.pointerEvents).toBe('none')
    expect(label('e2').style.pointerEvents).toBe('')
    h.frames.step()
    const lit = labelsOf(world, 'edge').filter((l) => l.visible)
    expect(lit.length).toBeGreaterThan(0)
    // a selection's focus (no hover) lights them too
    r.setFocus({ ids: new Set(['a', 'b', 'x']), edgeIds: new Set(['e1', 'e2']) })
    expect(label('e1').style.pointerEvents).toBe('')
    h.frames.step()
    expect(labelsOf(world, 'edge').filter((l) => l.visible).length).toBeGreaterThan(0)
    r.dispose()
  })
})

describe('threeRenderer framing', () => {
  it('a line is framed from its side with both ends in view; a building with or without neighbours; straight down', async () => {
    const r = drawn()
    atRatio(r, h.frames, 1)
    await r.frame(['e1'], true)
    h.frames.step()
    for (const id of ['a', 'b']) expect(r.screenPoint(id)).not.toBeNull()
    await r.frame(['a'], true)
    h.frames.step()
    expect(r.screenPoint('a')).not.toBeNull()
    await r.frame(['a'], true, ['b', 'nope'])
    h.frames.step()
    expect(r.screenPoint('b')).not.toBeNull()
    // the camera straight over its target (OrbitControls keeps it a hair off; set here exactly): the framing looks from +z
    void r.flyTo({ pos: [0, 120, 0], target: [0, 0, 0] }, true)
    cameraOf().position.set(0, 120, 0)
    await r.frame(['a'], true)
    const cam = r.getCamera()
    expect(cam.pos[2]).toBeGreaterThan(cam.target[2])
    expect(Math.abs(cam.pos[0] - cam.target[0])).toBeLessThan(1e-6)
    r.dispose()
  })

  it('a line whose ends show nowhere beside the panels (a free strip narrower than the inset) is seen from high above', async () => {
    const r = drawn()
    r.setRightReserve(780, 0) // 20 px left free: no end is END_INSET_PX inside both its edges
    h.frames.step()
    await r.frame(['e1'], true)
    h.frames.step()
    const cam = r.getCamera()
    // the overhead view: high over the line's middle
    expect(cam.pos[1] - cam.target[1]).toBeGreaterThan(Math.hypot(cam.pos[0] - cam.target[0], cam.pos[2] - cam.target[2]))
    r.dispose()
  })

  it.each([120, 80, 60, 48])("frames a clicked building with its name's whole box in the picture, even in a short view %i px tall (F5, M2)", async (tall) => {
    const short = makeHost(800, tall)
    const r = createThreeRenderer(short, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, tall)
    // A wide district, so the close-up is not held in by its cap (most of the overview).
    r.draw({ districts: [district('d', [0, 0, 0], 600)], buildings: [bldg('t', [0, 0, 0], { floors: 10, height: 60 })], conduits: [], orbs: [] }, smallText(), false)
    h.frames.step()
    await r.frame(['t'], true)
    h.frames.step()
    const cam = cameraOf()
    cam.updateMatrixWorld()
    // The name's point (3 over the roof) lies at least the name's half height and the view's inset below the top:
    // the room is reserved at the distance the camera ends at, and as it looks on screen from a camera pitched down.
    const y = ((1 - new THREE.Vector3(0, 63, 0).project(cam).y) / 2) * tall
    expect(y).toBeGreaterThanOrEqual(16 - 0.5)
    r.dispose()
    short.remove()
  })
})

/** Whether a world point is in the picture the renderer last drew. */
function inView(p: V): boolean {
  const cam = cameraOf()
  cam.updateMatrixWorld()
  const v = new THREE.Vector3(...p).project(cam)
  return Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1 && Math.abs(v.z) <= 1
}
/** Eight towers of `height` in a closed ring of radius 6 around [x, 0, z] (their footprints overlap: no gap to see through). */
const ring = (tag: string, x: number, z: number, height: number): ReturnType<typeof bldg>[] =>
  Array.from({ length: 8 }, (_, k) => bldg(`${tag}${k}`, [x + 6 * Math.cos((k * Math.PI) / 4), 0, z + 6 * Math.sin((k * Math.PI) / 4)], { floors: 10, height }))

describe('threeRenderer framing of several parts', () => {
  // A possible bottleneck's two parts, a district's, a tour stop's: framed by their middles alone, two tall neighbours
  // had the camera in among the towers, neither of them to be seen whole.
  it.each([[800, 600], [360, 600], [800, 240]])('shows tall neighbours whole, from the ground to their names, in a view %i x %i px', async (w, tall) => {
    const host = makeHost(w, tall)
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    boxCanvas(r.canvas, w, tall)
    r.draw({
      districts: [district('d', [0, 0, 0], 600)],
      buildings: [bldg('p', [-8, 0, 0], { floors: 20, height: 60 }), bldg('q', [8, 0, 0], { floors: 8, height: 24 }), bldg('s', [0, 0, -14], { floors: 20, height: 60 })],
      conduits: [conduit('e', [-8, 60, 0], [8, 24, 0])],
      orbs: [],
    }, smallText(), false)
    h.frames.step()
    for (const ids of [['p', 'q'], ['p', 'q', 'e'], ['p', 'q', 's']]) {
      await r.frame(ids, true)
      h.frames.step()
      for (const p of [[-8, 0, 0], [-8, 63, 0], [8, 0, 0], [8, 27, 0], ...(ids.includes('s') ? [[0, 0, -14], [0, 63, -14]] : [])] as V[]) expect(inView(p), `${ids} ${p}`).toBe(true)
      const y = ((1 - new THREE.Vector3(-8, 63, 0).project(cameraOf()).y) / 2) * tall
      expect(y).toBeGreaterThanOrEqual(16 - 0.5)
    }
    r.dispose()
    host.remove()
  })

  it.each([['straight behind', 0, 'qp'], ['nearly behind', 2, 'pq'], ['a little to the left behind', -2, 'qp']])('looks from the side at two parts one %s the other, so neither hides the other', async (_, x, [one, two]) => {
    const r = drawn({ districts: [district('d', [0, 0, 0], 60)], buildings: [bldg('p', [0, 0, 8]), bldg('q', [x, 0, -8])], conduits: [], orbs: [] })
    const before = r.getCamera()
    await r.frame([one, 'gone', two], true) // a part that is not on this map is passed over
    h.frames.step()
    // The nearer of the two sides: never swung round to the back.
    const now = r.getCamera()
    expect([0, 2].reduce((n, i) => n + (before.pos[i] - before.target[i]) * (now.pos[i] - now.target[i]), 0)).toBeGreaterThan(0)
    const across = ([px, , pz]: V): number => { const c = r.getCamera(); const s = [c.pos[0] - c.target[0], c.pos[2] - c.target[2]]; return (px * s[1] - pz * s[0]) / Math.hypot(...s) }
    expect(Math.abs(across([0, 0, 8]) - across([x, 0, -8]))).toBeCloseTo(Math.hypot(x, 16), 3)
    // Two that already stand side by side are seen from where the camera is: it does not turn for them again.
    const turned = r.getCamera()
    await r.frame([two, one], true)
    expect(Math.hypot(...r.getCamera().pos.map((v, i) => v - turned.pos[i]))).toBeLessThan(1e-3)
    r.dispose()
  })

  it('never stands further off than the overview for a tall pair in a small city', async () => {
    const host = makeHost(800, 48)
    const r = createThreeRenderer(host, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, 48)
    r.draw({ districts: [district('d', [0, 0, 0], 20)], buildings: [bldg('p', [-8, 0, 0], { height: 60 }), bldg('q', [8, 0, 0], { height: 60 })], conduits: [], orbs: [] }, smallText(), false)
    h.frames.step()
    const off = (): number => { const c = r.getCamera(); return Math.hypot(...c.pos.map((v, i) => v - c.target[i])) }
    const whole = off()
    await r.frame(['p', 'q'], true)
    expect(off()).toBeLessThanOrEqual(whole + 1e-3)
    r.dispose()
    host.remove()
  })
})

describe('threeRenderer line framing', () => {
  it.each([120, 60, 48])("frames a line's close-up with room for both end names over their buildings, in a view %i px tall (F5, M3)", async (tall) => {
    const short = makeHost(800, tall)
    const r = createThreeRenderer(short, DEFAULT_OPTS)
    boxCanvas(r.canvas, 800, tall)
    // A wide district, so the close-up is not held in by its cap (most of the overview).
    r.draw({
      districts: [district('d', [0, 0, 0], 600)],
      buildings: [bldg('p', [-90, 0, 0], { floors: 10, height: 60 }), bldg('q', [90, 0, 0], { floors: 10, height: 60 })],
      // A low, flat line: the end names, not the arch, are the highest things in the shot.
      conduits: [conduit('e', [-90, 60, 0], [90, 60, 0], { ctrl: [0, 30, 0] })],
      orbs: [],
    }, smallText(), false)
    h.frames.step()
    await r.frame(['e'], true)
    h.frames.step()
    const cam = cameraOf()
    cam.updateMatrixWorld()
    // Each end's name point (3 over its roof) lies at least the name's half height and the view's inset below the top.
    for (const x of [-90, 90]) {
      const y = ((1 - new THREE.Vector3(x, 63, 0).project(cam).y) / 2) * tall
      expect(y, `end at ${x}`).toBeGreaterThanOrEqual(16 - 0.5)
    }
    r.dispose()
    short.remove()
  })

  it('a line whose close looks are crossed by another line is framed from further out, both ends and its middle in sight', async () => {
    const r = drawn({
      districts: [district('d1', [0, 0, 0], 30)],
      buildings: [bldg('p', [-10, 0, 0]), bldg('q', [10, 0, 0])],
      conduits: [conduit('e', [-10, 0, 0], [10, 0, 0]), conduit('k', [0, 0, 40], [0, 0, -40], { ctrl: [0, 60, 0] })],
      orbs: [],
    })
    await r.frame(['e'], true)
    h.frames.step()
    const cam = r.getCamera()
    const d = dist3(cam.pos, cam.target)
    expect(d).toBeGreaterThan(40)
    // well clear of k's arch (LINE_CLEAR of the way to the target), with both roofs in the picture
    const k = new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, 0, 40), new THREE.Vector3(0, 60, 0), new THREE.Vector3(0, 0, -40))
    expect(Math.min(...k.getPoints(100).map((q) => q.distanceTo(new THREE.Vector3(...cam.pos))))).toBeGreaterThan(0.45 * d - 3)
    expect([inView([-10, 9, 0]), inView([10, 9, 0])]).toEqual([true, true])
    r.dispose()
  })

  it('a line whose middle runs through towers is framed with both ends in view, the middle hidden wherever the camera stands', async () => {
    // a world 3 km across: the furthest looks tried stand thousands of units back, inside the far plane that goes out with the overview
    const r = drawn({
      districts: [district('d1', [0, 0, 0], 1500)],
      buildings: [bldg('p', [-12, 0, 0]), bldg('q', [12, 0, 0]), ...[-5, 0, 5].map((x, k) => bldg(`t${k}`, [x, 0, 0], { floors: 10, height: 40 }))],
      conduits: [conduit('e', [-12, 0, 0], [12, 0, 0], { ctrl: [0, 0, 0] })],
      orbs: [],
    })
    await r.frame(['e'], true)
    h.frames.step()
    expect([inView([-12, 9, 0]), inView([12, 9, 0])]).toEqual([true, true])
    r.dispose()
  })

  it('a line with one end walled in by towers shows the other end; one with its only building walled in is seen from high above', async () => {
    const r = drawn({
      districts: [district('d1', [0, 0, 0], 40)],
      buildings: [bldg('p', [-12, 0, 0]), bldg('q', [12, 0, 0]), ...ring('w', -12, 0, 200)],
      conduits: [conduit('f', [-12, 0, 0], [12, 0, 0]), conduit('g', [-12, 0, 0], [-12, 0, 30], { ctrl: [-12, 0, 15] })],
      orbs: [],
    })
    await r.frame(['f'], true)
    h.frames.step()
    expect(inView([12, 9, 0])).toBe(true)
    await r.frame(['g'], true)
    const cam = r.getCamera()
    expect(cam.pos[1] - cam.target[1]).toBeGreaterThan(0.8 * Math.hypot(cam.pos[0] - cam.target[0], cam.pos[2] - cam.target[2])) // from above
    r.dispose()
  })

  it('a line whose end shows only through a gap in the towers round it is framed through the gap, both ends clickable (CI: server -> api-foo.com)', async () => {
    // Towers 8 out round p every 22.5 degrees, taller than any lift sees over, with one gap left open on the side away
    // from q: straight across the line p is hidden at every lift and distance, and only a look turned -45 degrees
    // comes through the gap. The clicks spent stepping back along the first look, which hides p from every distance,
    // once used up the whole budget before the camera ever turned, and the close-up showed q beside a p no click
    // could reach (world-visual's server -> api-foo.com in this repository's own world).
    const walls = Array.from({ length: 16 }, (_, k) => k).filter((k) => k < 5 || k > 7)
      .map((k) => bldg(`w${k}`, [8 * Math.cos((k * Math.PI) / 8), 0, 8 * Math.sin((k * Math.PI) / 8)], { floors: 10, height: 200 }))
    const r = drawn({
      districts: [district('d1', [0, 0, 0], 40)],
      buildings: [bldg('p', [0, 0, 0]), bldg('q', [30, 0, 0]), ...walls],
      conduits: [conduit('e', [0, 0, 0], [30, 0, 0])],
      orbs: [],
    })
    r.setSelected('e')
    await r.frame(['e'], true)
    h.frames.step()
    expect(r.screenPoint('q')).not.toBeNull()
    expect(r.screenPoint('p')).not.toBeNull()
    r.dispose()
  })

  it('a look that leaves an end out of a narrow free strip does not count as blocked: the next direction still steps back (I1)', async () => {
    // The gap ring again, with the card leaving a strip 50 px wide. Straight across the line, stepping back ends on a
    // look where p is in the strip but behind the towers (blocked). Each later direction's first look leaves an end out
    // of the strip; that look once kept the earlier "blocked" and the search turned away before stepping back, so the
    // close-up fell back to a look where p could not be clicked. The look turned -45 degrees at lift 2, one step back,
    // shows both.
    const walls = Array.from({ length: 16 }, (_, k) => k).filter((k) => k < 5 || k > 7)
      .map((k) => bldg(`w${k}`, [8 * Math.cos((k * Math.PI) / 8), 0, 8 * Math.sin((k * Math.PI) / 8)], { floors: 10, height: 200 }))
    const r = drawn({
      districts: [district('d1', [0, 0, 0], 40)],
      buildings: [bldg('p', [0, 0, 0]), bldg('q', [30, 0, 0]), ...walls],
      conduits: [conduit('e', [0, 0, 0], [30, 0, 0])],
      orbs: [],
    })
    r.setRightReserve(750, 0)
    h.frames.step()
    r.setSelected('e')
    await r.frame(['e'], true)
    h.frames.step()
    expect(r.screenPoint('q')).not.toBeNull()
    expect(r.screenPoint('p')).not.toBeNull()
    r.dispose()
  })

  /**
   * A line between two towers of `floors` floors (5 apart), 40 apart along x. A ring of walls 8 out round p, taller than p
   * and sunk below the ground (no gap under them), leaves one gap open, on the side away from q (toward -x, +z); a row of
   * taller towers 20 out round p, from 100 to 170 degrees, stands in that gap's way at every lift below 2. The only views
   * that click on p look through the gap from lift 2, turned 135 degrees off straight across the line, and stand further
   * back than the distance that fits the line (116 against 44 for 12 floors).
   */
  function gapAtLift2(floors: number): SceneModel {
    const H = floors * 5
    const walls = Array.from({ length: 16 }, (_, k) => k).filter((k) => k < 5 || k > 7)
      .map((k) => bldg(`w${k}`, [8 * Math.cos((k * Math.PI) / 8), -H * 0.16, 8 * Math.sin((k * Math.PI) / 8)], { floors: 1, height: H * 1.6 }))
    const outer = Array.from({ length: 8 }, (_, k) => ((100 + 10 * k) * Math.PI) / 180)
      .map((a, k) => bldg(`o${k}`, [20 * Math.cos(a), -(H + 25) * 0.1, 20 * Math.sin(a)], { floors: 1, height: (H + 25) / 0.825 }))
    return {
      districts: [district('d1', [0, 0, 0], 60)],
      buildings: [bldg('p', [0, 0, 0], { floors, height: H }), bldg('q', [40, 0, 0], { floors, height: H }), ...walls, ...outer],
      conduits: [conduit('e', [0, H, 0], [40, H, 0])],
      orbs: [],
    }
  }
  it.each([12, 40])('a line between %i-floor towers whose only clear view is turned at lift 2 is framed from there; with a narrow free strip, stepped back (M1)', async (floors) => {
    // The wide search once spent its 150 clicks on the first few directions (a tall end costs a click per floor):
    // the looks at lift 2 were never tried and the close-up showed q beside a p no click could reach.
    const shot = async (free: number): Promise<{ lift: number; turn: number; dist: number }> => {
      const r = drawn(gapAtLift2(floors))
      if (free < 800) { r.setRightReserve(800 - free, 0); h.frames.step() }
      r.setSelected('e')
      await r.frame(['e'], true)
      h.frames.step()
      expect(r.screenPoint('p'), `p, free ${free}`).not.toBeNull()
      expect(r.screenPoint('q'), `q, free ${free}`).not.toBeNull()
      const { pos, target } = r.getCamera()
      const [x, y, z] = [pos[0] - target[0], pos[1] - target[1], pos[2] - target[2]]
      r.dispose()
      return { lift: y / Math.hypot(x, z), turn: (Math.atan2(Math.abs(x), Math.abs(z)) * 180) / Math.PI, dist: Math.hypot(x, y, z) }
    }
    const wide = await shot(800)
    // The card leaves a strip 50 px wide: both ends fit in it only from further back along the same look.
    const strip = await shot(50)
    for (const s of [wide, strip]) {
      expect(s.lift).toBeCloseTo(2, 5)
      expect(s.turn).toBeCloseTo(45, 5)
    }
    expect(strip.dist).toBeGreaterThan(2 * wide.dist)
  })

  it('an upright line (its ends one above the other) is framed from the camera\'s side; a line to an orb, from either side', async () => {
    const m = smallCity()
    m.conduits.push(conduit('v', [-30, 0, 30], [-30, 20, 30]))
    const r = drawn(m)
    await r.frame(['v'], true)
    h.frames.step()
    expect(inView([-30, 10, 30])).toBe(true)
    look(r, [20, 30, 80], [18, 4, 22])
    await r.frame(['e2'], true)
    h.frames.step()
    expect(inView([30, 2.2, 40])).toBe(true)
    look(r, [20, 30, -40], [18, 4, 22])
    await r.frame(['e2'], true)
    h.frames.step()
    expect(inView([30, 2.2, 40])).toBe(true)
    r.dispose()
  })

  it('a line from open ground to open ground through towers, its middle hidden from everywhere, is seen from high above', async () => {
    const r = drawn({
      districts: [district('d1', [0, 0, 0], 30)],
      buildings: [-10, 0, 10].map((x, k) => bldg(`t${k}`, [x, 0, 0], { floors: 10, height: 40 })), // under the line's 30%, 50% and 70%
      conduits: [conduit('e', [-25, 0, 0], [25, 0, 0], { ctrl: [0, 0, 0] })],
      orbs: [],
    })
    await r.frame(['e'], true)
    const cam = r.getCamera()
    const across = Math.hypot(cam.pos[0] - cam.target[0], cam.pos[2] - cam.target[2])
    expect((cam.pos[1] - cam.target[1]) / across).toBeCloseTo(2) // LINE_LIFTS[2]
    r.dispose()
  })
})


/**
 * A line card's close-up across resizes (look plan Task 5, WP2 M-a). Each search of a line's close-up bounds every
 * line of the city once (a Sphere fitted to each line's points, then one to each end's probes); the spy counts those, so
 * a resize that searched again would show at once.
 */
describe('threeRenderer line close-up, kept across resizes', () => {
  /** The host's ResizeObserver, called by hand: `resized(w, h)` gives the host that size and tells the renderer. */
  const observe = (): ((w: number, hgt: number) => void) => {
    let observed: ((entries?: Array<{ target: Element }>) => void) | null = null
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: (entries?: Array<{ target: Element }>) => void) { observed = cb }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    })
    return (w, hgt) => {
      resizeHost(h.host, w, hgt)
      boxCanvas(cameraCanvas(), w, hgt)
      ;(observed as unknown as (entries?: Array<{ target: Element }>) => void)([{ target: h.host }])
    }
  }
  let canvasOf: HTMLCanvasElement | null = null
  const cameraCanvas = (): HTMLCanvasElement => canvasOf as HTMLCanvasElement
  /** The line searches begun since the last count (the harness's lookSearch hook, in DEFAULT_OPTS). */
  const searches = (): { count: () => number } => {
    searchesBegun()
    return { count: searchesBegun }
  }
  const open = async (): Promise<{ r: ThreeRenderer; resized: (w: number, hgt: number) => void }> => {
    const resized = observe()
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    canvasOf = r.canvas
    boxCanvas(r.canvas, 800, 600)
    r.draw(smallCity(), smallText(), false)
    h.frames.step()
    await r.frame(['e1'], true)
    h.frames.step()
    return { r, resized }
  }
  const settle = (): void => { for (let i = 0; i < 400 && h.frames.pending() > 0; i++) h.frames.step() }
  const pose = (r: ThreeRenderer): { dist: number; dir: V } => {
    const c = r.getCamera()
    const off: V = [c.pos[0] - c.target[0], c.pos[1] - c.target[1], c.pos[2] - c.target[2]]
    const dist = Math.hypot(...off)
    return { dist, dir: [off[0] / dist, off[1] / dist, off[2] / dist] }
  }
  const angle = (a: V, b: V): number => (Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) * 180) / Math.PI

  it('thirty resizes with a line card open search the line once', async () => {
    const n = searches()
    const { r, resized } = await open()
    const once = n.count()
    expect(once).toBeGreaterThan(0) // the framing's search
    for (let k = 0; k < 30; k++) {
      resized(800 - k * 10, 600)
      h.frames.step()
    }
    expect(n.count()).toBe(0)
    settle()
    for (const id of ['a', 'b']) expect(r.screenPoint(id), id).not.toBeNull()
    r.dispose()
  })

  it('reaim keeps both ends of the line in view at any aspect from 0.5 to 3', async () => {
    const { r, resized } = await open()
    for (const [w, hgt] of [[300, 600], [450, 600], [600, 600], [900, 600], [1200, 600], [1800, 600]]) {
      resized(w, hgt)
      settle()
      for (const id of ['a', 'b']) expect(r.screenPoint(id), `${w}x${hgt}: ${id}`).not.toBeNull()
    }
    r.dispose()
  })

  it('a new layout, an explode or a new framing searches again: a layout or an explode at the settle (a resize never searches), a framing at once', async () => {
    const n = searches()
    const { r, resized } = await open()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      n.count()
      // Round 13 (LR13-5): a resize only re-aims, and the settle's check searches once the size holds, with no look kept.
      const held = (w: number): number => {
        resized(w, 600)
        expect(n.count(), `${w}: the resize`).toBe(0)
        vi.advanceTimersByTime(BUFFER_SETTLE_MS + 1)
        vi.advanceTimersByTime(BUFFER_SETTLE_MS + 1)
        return n.count()
      }
      r.draw(smallCity(), smallText(), false) // the city laid out again (the framing landed: nothing asked again)
      expect(n.count()).toBe(0)
      expect(held(700)).toBeGreaterThan(0)
      expect(held(720)).toBe(0)
      r.setExploded('a')
      expect(held(740)).toBeGreaterThan(0)
      r.setExploded(null)
      expect(held(760)).toBeGreaterThan(0)
      await r.frame(['e1'], true)
      expect(n.count()).toBeGreaterThan(0)
      expect(held(780)).toBe(0)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  /** The tower that stands behind the close-up's first look, where a line card grown to 380x420 re-aims the camera: in front of p. */
  const TOWER = (): ReturnType<typeof bldg> => bldg('t', [-5.6, 0, 95.3], { floors: 10, height: 80 })
  /**
   * A line 80 long in a 400x600 view, framed under a short card (380x100) from straight across it at lift 0.7 (the
   * search's first look), with `extra` buildings round it. `before` runs just before the framing (an explode).
   */
  const longLine = async (extra: Array<ReturnType<typeof bldg>>, before?: (r: ThreeRenderer) => void, opts = DEFAULT_OPTS, lines: Array<ReturnType<typeof conduit>> = []): Promise<ThreeRenderer> => {
    const r = createThreeRenderer(h.host, opts)
    boxCanvas(r.canvas, 400, 600)
    r.draw({
      districts: [district('d1', [0, 0, 0], 120)],
      buildings: [bldg('p', [-40, 0, 0]), bldg('q', [40, 0, 0]), ...extra],
      conduits: [conduit('e', [-40, 0, 0], [40, 0, 0]), ...lines],
      orbs: [],
    }, smallText(), false)
    h.frames.step()
    look(r, [0, 40, 120], [0, 0, 0])
    r.setCardReserve(380, 100)
    r.setSelected('e')
    before?.(r)
    await r.frame(['e'], true)
    settle()
    for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} under the short card`).not.toBeNull()
    return r
  }
  /** Whether the camera stands inside the building at `x`, `z` up to `height` (insideAny's reach). */
  const insideOf = (r: ThreeRenderer, x: number, z: number, height: number): boolean => {
    const c = r.getCamera().pos
    return Math.hypot(c[0] - x, c[2] - z) < 6.5 && c[1] < height + 3
  }

  it('a card that grows after the search and re-aims the camera to where a tower hides an end searches again: both ends stay in view (CI: headroomAdaptiveSteering.test -> mcpAdapterDataDir.test)', async () => {
    // The building card gives way to the taller line card after the search ran: the camera backed out along the kept
    // look, unchecked, and an end stood behind a tower in the close-up (world-visual, this repository's world on Ubuntu).
    const n = searches()
    const r = await longLine([TOWER()])
    const searched = pose(r)
    n.count()
    r.setCardReserve(380, 420)
    settle()
    for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} under the tall card`).not.toBeNull()
    expect(n.count()).toBeGreaterThan(0) // the re-aimed look hides p: dropped, and the search runs again
    expect(angle(pose(r).dir, searched.dir)).toBeGreaterThan(3) // another look, not the kept one further out
    r.dispose()
  })

  it('a panel change that keeps both ends in view, or a close-up that could not show both, is only re-aimed: no search', async () => {
    const n = searches()
    const r = await longLine([])
    const searched = pose(r)
    n.count()
    r.setCardReserve(380, 420)
    settle()
    expect(n.count()).toBe(0)
    expect(pose(r).dist).toBeGreaterThan(1.5 * searched.dist) // the same look, further out
    expect(angle(pose(r).dir, searched.dir)).toBeLessThan(1e-6)
    for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} under the tall card`).not.toBeNull()
    r.dispose()
    // p walled in by towers taller than any look sees over: the close-up shows q only, and a panel change does not
    // search again for a view of p that the search already found nowhere.
    const walled = createThreeRenderer(h.host, DEFAULT_OPTS)
    boxCanvas(walled.canvas, 800, 600)
    walled.draw({
      districts: [district('d1', [0, 0, 0], 40)],
      buildings: [bldg('p', [-12, 0, 0]), bldg('q', [12, 0, 0]), ...ring('w', -12, 0, 200)],
      conduits: [conduit('f', [-12, 0, 0], [12, 0, 0])],
      orbs: [],
    }, smallText(), false)
    h.frames.step()
    walled.setSelected('f')
    await walled.frame(['f'], true)
    settle()
    expect(walled.screenPoint('p')).toBeNull()
    n.count()
    walled.setCardReserve(300, 300)
    settle()
    expect(n.count()).toBe(0)
    expect(walled.screenPoint('q')).not.toBeNull()
    walled.dispose()
  })

  // The card grown to 380x420 re-aims the camera to (0, 87.8, 111) along the searched look. A tower there: its top over
  // the camera (the camera inside it), or just under it (the camera skimming its roof). The rays to the ends pass
  // through its faces from within, or clear over its roof, and come back clear: only the search's own tests that the
  // camera stands clear of every building catch it (insideAny for the one, clearOf for both).
  for (const [where, height] of [['inside a tower', 107.8], ['just over a tower roof', 80]] as const) {
    it(`a card that grows and re-aims the camera to ${where} searches again: the camera is not left there`, async () => {
      const n = searches()
      const r = await longLine([bldg('t', [0, 0, 111], { floors: 12, height })])
      const searched = pose(r)
      n.count()
      r.setCardReserve(380, 420)
      settle()
      expect(n.count()).toBeGreaterThan(0)
      expect(angle(pose(r).dir, searched.dir)).toBeGreaterThan(3) // another look, not the kept one further out
      expect(insideOf(r, 0, 111, height)).toBe(false)
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} under the tall card`).not.toBeNull()
      r.dispose()
    })
  }

  it('a tower opened before its floors rose is checked where they stand after a panel change: an end they now hide searches again', async () => {
    // The close-up is searched as the open tower's floors start to rise (the floors low); once they stand at their
    // height, a card that grows re-aims the camera to where they stand in front of p. The tower is far enough from the
    // camera to leave it clear (clearOf goes by the closed tower's height): only the pick shapes where the floors now
    // stand show p hidden, not those taken at the search.
    const n = searches()
    const r = await longLine([bldg('t', [-26, 0, 40], { floors: 10, height: 34 })], (v) => v.setExploded('t'))
    n.count()
    r.setCardReserve(380, 420)
    settle()
    for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} under the tall card`).not.toBeNull()
    expect(n.count()).toBeGreaterThan(0)
    r.dispose()
  })

  /** The size held: the settle's fit after BUFFER_SETTLE_MS, then the look's check in a task of its own (a 0 ms timer, 1 ms on the fake clock). */
  const HELD_MS = BUFFER_SETTLE_MS + 1

  /**
   * The tower world under a short card in a `w` by `hgt` view the host's ResizeObserver reported, timers faked: the
   * close-up searched at that size, or (`late`) on the 400x600 canvas before the observer's first call, which then
   * reports the size as a drag begins (the size never holds before the divider moves on).
   */
  const dragged = async (w: number, hgt: number, late = false, extra: Array<ReturnType<typeof bldg>> = [], opts = DEFAULT_OPTS): Promise<{ r: ThreeRenderer; resized: (w: number, hgt: number) => void }> => {
    const resized = observe()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const r = createThreeRenderer(h.host, opts)
    canvasOf = r.canvas
    boxCanvas(r.canvas, late ? 400 : w, late ? 600 : hgt)
    r.draw({
      districts: [district('d1', [0, 0, 0], 120)],
      buildings: [bldg('p', [-40, 0, 0]), bldg('q', [40, 0, 0]), TOWER(), ...extra],
      conduits: [conduit('e', [-40, 0, 0], [40, 0, 0])],
      orbs: [],
    }, smallText(), false)
    settle()
    if (!late) resized(w, hgt)
    look(r, [0, 40, 120], [0, 0, 0])
    r.setCardReserve(380, 100)
    r.setSelected('e')
    await r.frame(['e'], true)
    settle()
    if (late) resized(w, hgt)
    else {
      vi.advanceTimersByTime(HELD_MS)
      settle()
    }
    for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at ${w}x${hgt}`).not.toBeNull()
    return { r, resized }
  }

  for (const [[w0, h0], [w1, h1], late] of [[[600, 600], [400, 600], true], [[800, 600], [440, 600], false]] as const) {
    it(`a divider dragged from ${w0}x${h0} to ${w1}x${h1} only re-aims while it moves; once the size holds the look is checked and an end hidden there searches again`, async () => {
      const n = searches()
      const { r, resized } = await dragged(w0, h0, late)
      try {
        n.count()
        // The drag: a resize each frame, 10 ms apart. The kept look is only re-aimed, to where the tower hides p.
        for (let k = 1; k <= 10; k++) {
          resized(Math.round(w0 + ((w1 - w0) * k) / 10), Math.round(h0 + ((h1 - h0) * k) / 10))
          h.frames.step()
          vi.advanceTimersByTime(10)
        }
        settle()
        expect(n.count()).toBe(0) // no search while the divider moves
        expect(r.screenPoint('p')).toBeNull() // the re-aimed look hides p
        // The size holds: the look is checked once, p hidden there, and the search runs again.
        vi.advanceTimersByTime(HELD_MS)
        settle()
        expect(n.count()).toBeGreaterThan(0)
        for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at ${w1}x${h1}`).not.toBeNull()
        // A look that holds is not searched again when the size next holds.
        resized(w1 + 2, h1)
        settle()
        vi.advanceTimersByTime(HELD_MS)
        settle()
        expect(n.count()).toBe(0)
      } finally {
        r.dispose()
        vi.useRealTimers()
      }
    })
  }

  /** The drag from 800x600 to 440x600, a resize each frame 10 ms apart, short of the settle: the kept look re-aimed to where the tower hides p. */
  const dragTo440 = (r: ThreeRenderer, resized: (w: number, hgt: number) => void): void => {
    for (let k = 1; k <= 10; k++) {
      resized(Math.round(800 - (360 * k) / 10), 600)
      h.frames.step()
      vi.advanceTimersByTime(10)
    }
    settle()
    expect(r.screenPoint('p')).toBeNull()
  }

  it('a panel change while a resize has yet to hold only re-aims: the look is checked once, by the settle, at the size the view rests at', async () => {
    const n = searches()
    const { r, resized } = await dragged(800, 600)
    try {
      n.count()
      // In one frame the divider moves and the card grows (the building card giving way to the taller line card).
      resized(440, 600)
      r.setCardReserve(380, 420)
      settle()
      expect(n.count()).toBe(0) // no search before the size holds
      vi.advanceTimersByTime(HELD_MS)
      settle()
      expect(n.count()).toBeGreaterThan(0)
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at 440x600 under the tall card`).not.toBeNull()
      // With no resize pending, a panel's change is checked at once, as before.
      r.setCardReserve(380, 100)
      settle()
      r.setCardReserve(380, 420)
      settle()
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} with the card grown again`).not.toBeNull()
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('the settle fits the buffer in one task and checks the look in the next: a resize between them puts the check off, and once checked a panel change is checked at once', async () => {
    const n = searches()
    const { r, resized } = await dragged(800, 600)
    try {
      n.count()
      dragTo440(r, resized)
      expect(n.count()).toBe(0)
      // The fit's task (the drag's last resize 10 ms ago): the buffer fitted and nothing more, the look's check (its
      // search) left to a task of its own.
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersToNextTimer()
      expect(r.canvas.width / r.canvas.height).toBeCloseTo(440 / 600, 2)
      expect(n.count()).toBe(0)
      expect(vi.getTimerCount()).toBe(1) // the check, still owed
      // The divider moves on before the check's task: the check is put off with the settle, never run at a size passed on the way.
      resized(430, 600)
      h.frames.step()
      vi.advanceTimersByTime(BUFFER_SETTLE_MS - 1)
      settle()
      expect(n.count()).toBe(0)
      expect(r.screenPoint('p')).toBeNull()
      // The size holds: the fit's task, then the check's; the look searches again.
      vi.advanceTimersToNextTimer()
      settle()
      expect(n.count()).toBe(0)
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersToNextTimer()
      settle()
      expect(n.count()).toBeGreaterThan(0)
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at 430x600`).not.toBeNull()
      expect(vi.getTimerCount()).toBe(0)
      // With the check run the settle is over: a tier changed now owes no check, and none is armed.
      r.setTier('low')
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('a pixel ratio change during a drag puts the settle off without dropping its check: an end the drag hid searches again once the size holds', async () => {
    const changes: Array<() => void> = []
    vi.stubGlobal('matchMedia', (media: string) => ({
      media,
      matches: true,
      addEventListener: (_: string, f: () => void) => { changes.push(f) },
      removeEventListener: (_: string, f: () => void) => { changes.splice(changes.indexOf(f), 1) },
    }))
    const n = searches()
    const { r, resized } = await dragged(800, 600)
    try {
      n.count()
      dragTo440(r, resized)
      expect(changes).toHaveLength(1)
      changes[0]() // the window moved to another display
      settle()
      expect(n.count()).toBe(0)
      vi.advanceTimersByTime(HELD_MS)
      settle()
      expect(n.count()).toBeGreaterThan(0)
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at 440x600`).not.toBeNull()
      // A ratio change with no resize pending owes no check: none is armed.
      changes[0]()
      vi.advanceTimersByTime(HELD_MS)
      settle()
      expect(n.count()).toBe(0)
    } finally {
      r.dispose()
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it('a tier changed during a drag fits the buffer at once and puts the settle off without dropping its check: an end the drag hid searches again once the size holds', async () => {
    const n = searches()
    const { r, resized } = await dragged(800, 600)
    try {
      n.count()
      dragTo440(r, resized)
      r.setTier('low') // Auto lowered the quality mid-drag: the waiting buffer fitted here, once
      settle()
      expect(n.count()).toBe(0)
      vi.advanceTimersByTime(HELD_MS)
      settle()
      expect(n.count()).toBeGreaterThan(0)
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at 440x600`).not.toBeNull()
      // A tier change with no resize pending owes no check: none is armed.
      r.setTier('high')
      vi.advanceTimersByTime(HELD_MS)
      settle()
      expect(n.count()).toBe(0)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('a pixel ratio change, then the observer reporting the same size again: the settle fits no buffer but still checks the look', async () => {
    const changes: Array<() => void> = []
    vi.stubGlobal('matchMedia', (media: string) => ({
      media,
      matches: true,
      addEventListener: (_: string, f: () => void) => { changes.push(f) },
      removeEventListener: (_: string, f: () => void) => { changes.splice(changes.indexOf(f), 1) },
    }))
    const n = searches()
    const { r, resized } = await dragged(800, 600)
    try {
      n.count()
      dragTo440(r, resized)
      changes[0]() // the buffer fitted to 440x600 at once
      resized(440, 600) // the same size again: the settle is armed anew
      settle()
      expect(n.count()).toBe(0)
      vi.advanceTimersByTime(HELD_MS)
      settle()
      expect(n.count()).toBeGreaterThan(0) // the buffer has the size; the look is still checked
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at 440x600`).not.toBeNull()
    } finally {
      r.dispose()
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  // Round 10, Codex (MINOR threeRenderer.ts:2642): the host hidden after the fit, the check's task ran before the
  // ResizeObserver told of it and searched at the old size. R10-5: the check reads the host when it runs.
  it('the host hidden between the fit and the check, the observer not yet told: no search, the check still owed, and run once the host is back at the fitted size', async () => {
    const n = searches()
    const { r, resized } = await dragged(800, 600)
    try {
      n.count()
      dragTo440(r, resized)
      vi.advanceTimersToNextTimer() // the fit's task
      expect(n.count()).toBe(0)
      resizeHost(h.host, 0, 0) // the pane hidden: the observer is told after the next task
      vi.advanceTimersToNextTimer() // the check's task
      settle()
      expect(n.count()).toBe(0) // nothing searched at a size the host no longer has
      expect(vi.getTimerCount()).toBe(1) // the settle armed again, the check still owed
      vi.advanceTimersByTime(HELD_MS * 3)
      settle()
      expect(n.count()).toBe(0) // still hidden: still owed, never searched
      expect(vi.getTimerCount()).toBe(1)
      // Shown again at the fitted size before the observer ever told of the hide: the owed check runs, p searched for.
      resizeHost(h.host, 440, 600)
      vi.advanceTimersByTime(HELD_MS)
      settle()
      expect(n.count()).toBeGreaterThan(0)
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at 440x600`).not.toBeNull()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  // Its width or its height alone (440x600 fitted).
  it.each([[430, 600], [440, 590]])('the host resized to %ix%i between the fit and the check, the observer not yet told: no search at the fitted size, the check owed until the new size holds', async (w, ht) => {
    const n = searches()
    const { r, resized } = await dragged(800, 600)
    try {
      n.count()
      dragTo440(r, resized)
      vi.advanceTimersToNextTimer() // the fit's task, at 440x600
      resizeHost(h.host, w, ht) // the divider moves on: the observer is told after the next task
      vi.advanceTimersToNextTimer() // the check's task
      settle()
      expect(n.count()).toBe(0)
      expect(vi.getTimerCount()).toBe(1)
      resized(w, ht) // the observer tells of it
      h.frames.step()
      settle()
      expect(n.count()).toBe(0)
      vi.advanceTimersByTime(HELD_MS)
      settle()
      expect(n.count()).toBeGreaterThan(0)
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at ${w}x${ht}`).not.toBeNull()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  // Round 11, Codex (MEDIUM R10-5, threeRenderer.ts:2635-2649): the fit's timer fitted the buffer at the size it was
  // armed for when the host had been hidden or resized since, the observer not yet told (a fit clears the buffer: a
  // blank canvas until the next redraw). R11-4: the fit reads the host when it runs, and is armed again instead.
  it.each([[0, 0], [430, 600], [440, 500]])('the host at %ix%i when the fit\'s timer runs, the observer not yet told: no fit and no search, the settle armed again; back at the size armed for, it fits and checks', async (w, ht) => {
    const n = searches()
    const { r, resized } = await dragged(800, 600)
    try {
      n.count()
      dragTo440(r, resized)
      const stretched = r.canvas.width // the buffer the drag stretched, not yet fitted to 440
      expect(stretched).not.toBe(440)
      resizeHost(h.host, w, ht) // hidden or moved on: the observer is told after the next task
      vi.advanceTimersToNextTimer() // the fit's task
      settle()
      expect(r.canvas.width).toBe(stretched) // nothing fitted at a size the host no longer has
      expect(n.count()).toBe(0)
      expect(vi.getTimerCount()).toBe(1) // armed again, the fit and the check still owed
      vi.advanceTimersByTime(HELD_MS * 3)
      settle()
      expect(r.canvas.width).toBe(stretched)
      expect(n.count()).toBe(0)
      // Back at the size it was armed for before the observer ever told: the fit, then the owed check.
      resizeHost(h.host, 440, 600)
      vi.advanceTimersByTime(HELD_MS)
      settle()
      expect(r.canvas.width).toBe(440)
      expect(n.count()).toBeGreaterThan(0)
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at 440x600`).not.toBeNull()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  // Round 11, Codex (MEDIUM R10-5, WorldView.tsx:1311): the world's host is hidden by visibility while the flat map
  // shows, its size unchanged, and the look guard searched it. R11-4: a host hidden by its style is hidden as one 1 by 1
  // is: no fit, no check, no search, whether by the settle, a panel's change or a pane shown again; the settle stays
  // owed, and runs once the host shows.
  it("a host hidden by visibility between the fit's task and the check's: no search, the check armed again; shown, it checks", async () => {
    const n = searches()
    const { r, resized } = await dragged(800, 600)
    try {
      n.count()
      dragTo440(r, resized)
      vi.advanceTimersToNextTimer() // the fit's task
      expect(r.canvas.width).toBe(440)
      h.host.style.visibility = 'hidden' // the flat map shown before the check's task
      vi.advanceTimersToNextTimer() // the check's task
      settle()
      expect(n.count()).toBe(0)
      expect(r.screenPoint('p')).toBeNull()
      expect(vi.getTimerCount()).toBe(1) // armed again, the check still owed
      h.host.style.visibility = ''
      vi.advanceTimersByTime(HELD_MS)
      settle()
      expect(n.count()).toBeGreaterThan(0)
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at 440x600`).not.toBeNull()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  // With no settle pending, a hidden host's look is not checked either: neither a pane shown again (resizeNow) nor a
  // panel's change (reframe) searches a host hidden by visibility, or one 1 by 1; each only re-aims, here to where the
  // tower hides p, which a check would search. Shown again at a size, the pane is checked at once.
  it('no settle pending: a pane shown again or a panel change on a host hidden by visibility, or 1 by 1, only re-aims; shown at a size, it checks', async () => {
    const n = searches()
    const { r, resized } = await dragged(800, 600)
    try {
      n.count()
      h.host.style.visibility = 'hidden'
      resized(1, 1)
      settle()
      resized(440, 600) // shown again from 1 by 1, still hidden by visibility: drawn at once, nothing armed
      settle()
      expect(vi.getTimerCount()).toBe(0)
      expect(n.count()).toBe(0)
      expect(r.screenPoint('p')).toBeNull()
      r.setCardReserve(380, 120) // a panel's change on it
      settle()
      expect(n.count()).toBe(0)
      expect(r.screenPoint('p')).toBeNull()
      h.host.style.visibility = ''
      resized(1, 1) // a pane 1 by 1, its style shown
      settle()
      expect(vi.getTimerCount()).toBe(0)
      r.setCardReserve(380, 100)
      settle()
      expect(n.count()).toBe(0)
      // A pane 1 high, or 1 wide, is 1 by 1 or less too.
      for (const [w, ht] of [[440, 1], [1, 600]]) {
        resized(w, ht)
        settle()
        r.setCardReserve(380, 120)
        settle()
        r.setCardReserve(380, 100)
        settle()
        expect(n.count(), `${w}x${ht}`).toBe(0)
        expect(vi.getTimerCount()).toBe(0)
      }
      resized(440, 600) // shown at a size: checked at once, and p searched into view
      settle()
      expect(n.count()).toBeGreaterThan(0)
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at 440x600`).not.toBeNull()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('a host hidden by visibility, its size unchanged: no fit and no search by the settle; shown again, the settle fits and checks', async () => {
    const n = searches()
    const { r, resized } = await dragged(800, 600)
    try {
      n.count()
      dragTo440(r, resized)
      const stretched = r.canvas.width
      h.host.style.visibility = 'hidden' // the flat map shown
      vi.advanceTimersByTime(HELD_MS * 3)
      settle()
      expect(r.canvas.width).toBe(stretched)
      expect(n.count()).toBe(0)
      expect(vi.getTimerCount()).toBe(1) // still owed
      h.host.style.visibility = '' // the world shown again
      vi.advanceTimersByTime(HELD_MS)
      settle()
      expect(r.canvas.width).toBe(440)
      expect(n.count()).toBeGreaterThan(0)
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at 440x600`).not.toBeNull()
      expect(vi.getTimerCount()).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('a pane hidden and shown again at another size is checked at once: an end the new size hides searches again', async () => {
    const n = searches()
    const { r, resized } = await dragged(800, 600)
    try {
      n.count()
      resized(1, 1) // the pane hidden
      settle()
      expect(n.count()).toBe(0) // a hidden view is not checked
      resized(440, 600) // shown again, narrower: drawn at once, no settle to wait for
      settle()
      expect(n.count()).toBeGreaterThan(0)
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at 440x600`).not.toBeNull()
      vi.advanceTimersByTime(HELD_MS)
      settle()
      expect(n.count()).toBe(0)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('a size the divider passes through, where no look shows both ends, does not decide the look where it comes to rest (CI: world-responsive drag, software frames)', async () => {
    // In software, frames (and so the divider's moves) come further apart than BUFFER_SETTLE_MS: the settle fires at
    // sizes the drag only passes through. At 20 px wide no look shows an end inside the view, and the search falls
    // back to the look from high above; from there, re-aimed to 440 px, the tower u stands in front of p. The size the
    // view comes to rest at searches again: both ends show.
    const n = searches()
    const { r, resized } = await dragged(800, 600, false, [bldg('u', [-28, 0, 7], { floors: 10, height: 60 })])
    try {
      n.count()
      resized(20, 600) // the pane nearly shut, held past the settle
      settle()
      vi.advanceTimersByTime(HELD_MS)
      settle()
      expect(n.count()).toBeGreaterThan(0)
      resized(440, 600) // where the divider comes to rest
      settle()
      vi.advanceTimersByTime(HELD_MS)
      settle()
      expect(n.count()).toBeGreaterThan(0)
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at 440x600`).not.toBeNull()
      // A panel's change at that size only re-aims, as does the next settle at the same size.
      r.setCardReserve(380, 140)
      settle()
      resized(440, 600)
      vi.advanceTimersByTime(HELD_MS)
      settle()
      expect(n.count()).toBe(0)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('sliced, a size the divider passed through does not decide the look either: a look that hid an end searches again, a slice a frame, once the view has held at another size (A2.1 port of the drag fix)', async () => {
    // The same drag as above with the search spread over frames (lookSliceMs 0): the look the 20 px wide view fell
    // back to hid an end, and it is searched again at 440 px, not re-aimed there, nor checked as one that showed both.
    // Each slice is a task of its own after a frame (cycle): frames and the fake clock are run until both are spent.
    const sliced = (): void => { for (let i = 0; i < 400; i++) { h.frames.step(); vi.advanceTimersByTime(1) } }
    const n = searches()
    const { r, resized } = await dragged(800, 600, false, [bldg('u', [-28, 0, 7], { floors: 10, height: 60 })], SLICED)
    try {
      n.count()
      resized(20, 600)
      settle()
      vi.advanceTimersByTime(HELD_MS)
      sliced()
      expect(n.count()).toBeGreaterThan(0)
      resized(440, 600)
      settle()
      vi.advanceTimersByTime(HELD_MS)
      sliced()
      expect(n.count()).toBeGreaterThan(0)
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at 440x600, sliced`).not.toBeNull()
      r.setCardReserve(380, 140)
      settle()
      resized(440, 600)
      vi.advanceTimersByTime(HELD_MS)
      sliced()
      expect(n.count()).toBe(0)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('the reaimed shot matches a fresh search within 2% distance and 3 degrees direction at the original aspect', async () => {
    const { r, resized } = await open()
    settle()
    const first = pose(r)
    resized(400, 600)
    settle()
    resized(800, 600)
    settle()
    const back = pose(r)
    expect(Math.abs(back.dist - first.dist) / first.dist).toBeLessThan(0.02)
    expect(angle(back.dir, first.dir)).toBeLessThan(3)
    // and as a fresh search at this size puts it
    r.draw(smallCity(), smallText(), false)
    await r.frame(['e1'], true)
    settle()
    const fresh = pose(r)
    expect(Math.abs(back.dist - fresh.dist) / fresh.dist).toBeLessThan(0.02)
    expect(angle(back.dir, fresh.dir)).toBeLessThan(3)
    r.dispose()
  })

  // ---------------- Round 11b: a check's search spread over frames ----------------

  /** Each slice tries one look (lookSliceMs 0): a test steps the search through its slices. */
  const SLICED = { ...DEFAULT_OPTS, lookSliceMs: 0 }
  /** The spans named LOOK_CHECK_MEASURE since the spy began: the check's own, and each slice of its search after it. */
  // The spy lasts the test (the harness restores every mock after each), and spying again on it within the test hands
  // back the same spy, its calls since the test's first: the calls are counted from this one's start, so two runs in one
  // test (the one-shot's, the real cast's) never count each other's.
  const slices = (): { count: () => number; spans: () => Array<{ start: number; end: number }> } => {
    const spy = vi.spyOn(performance, 'measure')
    const from = spy.mock.calls.length
    const named = (): unknown[][] => spy.mock.calls.slice(from).filter((c) => c[0] === LOOK_CHECK_MEASURE)
    return { count: () => named().length, spans: () => named().map((c) => c[1] as { start: number; end: number }) }
  }
  /** One frame, then the task it queued: a slice runs in a 0 ms timer the frame before it set (timers faked). */
  const cycle = (): void => {
    h.frames.step()
    vi.advanceTimersByTime(1)
  }
  /** Frames until a frame runs no slice (the search ended, or none is under way); how many slices ran. */
  const drain = (s: { count: () => number }): number => {
    const from = s.count()
    let n = from
    for (let k = 0; k < 3000; k++) {
      cycle()
      if (s.count() === n) break
      n = s.count()
    }
    return n - from
  }
  /**
   * Frames until the search after a failed check has measured the world (searches counts it), then one more: the
   * check's steps run first, a slice each, so a search is under way only once they are done.
   */
  const searchUnderWay = (n: { count: () => number }): void => {
    let k = 0
    while (k++ < 50 && n.count() === 0) cycle()
    expect(k).toBeLessThan(50)
    cycle()
  }
  /** The close-up the tall card's search lands on, searched in one go: longLine's tower world, the card grown, settled. */
  const oneGo = async (): Promise<ReturnType<ThreeRenderer['getCamera']>> => {
    const r = await longLine([TOWER()])
    r.setCardReserve(380, 420)
    settle()
    const c = r.getCamera()
    r.dispose()
    return c
  }

  it('a failed check spreads itself and its search over frames, a step a slice, each slice named as the check: the camera keeps its look until it ends, then glides to what the search in one go finds', async () => {
    const want = await oneGo()
    const r = await longLine([TOWER()], undefined, SLICED)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const n = searches()
      const s = slices()
      const before = r.getCamera()
      r.setCardReserve(380, 420)
      expect(s.count()).toBe(0) // the panel's task ran no step of the check (0 ms), and names none
      expect(n.count()).toBe(0) // nor measured the world for a search
      expect(r.getCamera()).toEqual(before)
      // A slice a frame, the camera where it was, until the search ends.
      let k = 0
      for (; k < 3000; k++) {
        cycle()
        if (s.count() === k) break
        expect(s.count()).toBe(k + 1)
        expect(r.getCamera()).toEqual(before)
      }
      expect(k).toBeGreaterThan(3) // the check's steps, then looks, each in a slice of its own
      expect(n.count()).toBe(1) // the world measured once, by the search's first slice
      settle()
      expect(r.getCamera()).toEqual(want) // exactly the search in one go's close-up
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} under the tall card`).not.toBeNull()
      // The look found is kept: the next panel change checks it, a step a slice, and it holds, with no search.
      const kept = pose(r)
      r.setCardReserve(380, 410)
      expect(drain(s)).toBeGreaterThan(0)
      expect(n.count()).toBe(0)
      settle()
      expect(angle(pose(r).dir, kept.dir)).toBeLessThan(1e-6) // the same look, re-aimed
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it(`each slice takes about ${LOOK_SLICE_MS} ms of the thread, the check's own task included: a clock that moves 3 ms each time it is read`, async () => {
    const want = await oneGo()
    const r = await longLine([TOWER()])
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const TICK = 3
    let t = h.frames.now
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (t += TICK))
    try {
      const s = slices()
      const start = t
      r.setCardReserve(380, 420)
      // The panel's task: the check (it reads no clock) and looks until LOOK_SLICE_MS has passed since it began.
      expect(t - start).toBeGreaterThanOrEqual(LOOK_SLICE_MS)
      expect(t - start).toBeLessThanOrEqual(LOOK_SLICE_MS + 3 * TICK)
      expect(drain(s)).toBeGreaterThanOrEqual(2)
      // Each slice runs until LOOK_SLICE_MS has passed, the last until the search ends.
      const spans = s.spans()
      spans.forEach(({ start: a, end: b }, i) => {
        if (i < spans.length - 1) expect(b - a).toBeGreaterThanOrEqual(LOOK_SLICE_MS)
        expect(b - a).toBeLessThanOrEqual(LOOK_SLICE_MS + 2 * TICK)
      })
      now.mockImplementation(() => h.frames.now)
      settle()
      expect(r.getCamera()).toEqual(want)
    } finally {
      now.mockRestore()
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('a new check while a search is under way drops it: one search goes on, a slice a frame, never the dropped one too', async () => {
    const r = await longLine([TOWER()], undefined, SLICED)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const n = searches()
      const s = slices()
      r.setCardReserve(380, 420)
      searchUnderWay(n) // the first search, counted
      r.setCardReserve(380, 430) // the card grows again: the kept look checked again (it still fails), a new search
      const from = s.count()
      for (let k = 1; k <= 5; k++) {
        cycle()
        expect(s.count() - from).toBe(k) // one slice a frame: the dropped search's queued slice does nothing
      }
      drain(s)
      expect(n.count()).toBe(1) // and the second, measuring the world once
      settle()
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} under the taller card`).not.toBeNull()
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('a panel change while a search is under way drops it: the look kept before is checked again and, holding, stays; the dropped search never moves the camera', async () => {
    const r = await longLine([TOWER()], undefined, SLICED)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const searched = pose(r)
      const n = searches()
      const s = slices()
      r.setCardReserve(380, 420)
      // The check's steps, a slice each, until it fails and the search starts, and one slice more.
      for (let k = 0; k < 50 && n.count() === 0; k++) cycle()
      cycle()
      r.setCardReserve(380, 100) // back to the short card: the kept look holds there
      expect(drain(s)).toBeGreaterThan(0) // its check, a step a slice
      expect(n.count()).toBe(0) // and no search
      settle()
      expect(angle(pose(r).dir, searched.dir)).toBeLessThan(1e-6)
      expect(Math.abs(pose(r).dist - searched.dist) / searched.dist).toBeLessThan(1e-6)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('a new framing or a new layout while a search is under way drops it: no slice runs after', async () => {
    for (const change of [
      async (r: ThreeRenderer) => { await r.frame(['e'], true) },
      async (r: ThreeRenderer) => { r.draw({ districts: [district('d1', [0, 0, 0], 120)], buildings: [bldg('p', [-40, 0, 0]), bldg('q', [40, 0, 0]), TOWER()], conduits: [conduit('e', [-40, 0, 0], [40, 0, 0])], orbs: [] }, smallText(), false) },
    ]) {
      const r = await longLine([TOWER()], undefined, SLICED)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const s = slices()
        r.setCardReserve(380, 420)
        cycle()
        await change(r)
        expect(drain(s)).toBe(0)
      } finally {
        r.dispose()
        vi.useRealTimers()
      }
    }
  })

  it('dispose while a search is under way: its queued slice does nothing', async () => {
    const r = await longLine([TOWER()], undefined, SLICED)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const s = slices()
      r.setCardReserve(380, 420)
      cycle()
      r.dispose()
      expect(() => { for (let k = 0; k < 5; k++) cycle() }).not.toThrow()
      expect(s.count()).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a resize while a search is under way pauses it: the settle goes on with it once the size holds (the pose unchanged, begun again at the size that held: Round 14), and it lands', async () => {
    const { r, resized } = await dragged(800, 600, false, [], SLICED)
    try {
      const s = slices()
      const n = searches()
      r.setCardReserve(380, 420)
      searchUnderWay(n)
      const ran = s.count()
      resized(790, 600)
      for (let k = 0; k < 5; k++) cycle()
      expect(s.count()).toBe(ran) // paused: no slice while the size has yet to hold
      vi.advanceTimersByTime(HELD_MS)
      expect(drain(s)).toBeGreaterThan(5)
      expect(n.count()).toBe(1) // the settle went on with the search (Round 13, LR13-5), begun again for the new size (Round 14)
      settle()
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at 790x600`).not.toBeNull()
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('a host hidden by visibility while a search is under way pauses it at its next slice and owes it to the settle: shown again, the search goes on', async () => {
    const { r } = await dragged(800, 600, false, [], SLICED)
    try {
      const s = slices()
      const n = searches()
      r.setCardReserve(380, 420)
      searchUnderWay(n)
      const ran = s.count()
      const camera = r.getCamera()
      h.host.style.visibility = 'hidden'
      for (let k = 0; k < 5; k++) cycle()
      expect(s.count()).toBe(ran) // the next slice found the host hidden: nothing searched, nothing named
      vi.advanceTimersByTime(HELD_MS * 3)
      expect(s.count()).toBe(ran) // the settle, armed again, waits while the host is hidden
      expect(r.getCamera()).toEqual(camera)
      h.host.style.visibility = ''
      vi.advanceTimersByTime(HELD_MS)
      expect(drain(s)).toBeGreaterThan(5)
      expect(n.count()).toBe(0) // the settle went on with the search (Round 13, LR13-5)
      settle()
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} shown again`).not.toBeNull()
    } finally {
      h.host.style.visibility = ''
      r.dispose()
      vi.useRealTimers()
    }
  })

  it("a tower's floors still rising while a search is under way start it over: it lands once they stand, on the world as it then stands", async () => {
    const r = await longLine([bldg('t', [-26, 0, 40], { floors: 10, height: 34 })], undefined, SLICED)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const s = slices()
      // A new layout: no look kept, so the panel change searches. Each start measures the world (M) at its first step.
      const steps = stepsByTask(() => {
        r.setExploded('t')
        r.setCardReserve(380, 420)
      })
      expect(steps[0]).toBe('') // no time to spend: the first start in the first slice
      expect(steps.slice(1).filter((t) => t.startsWith('M')).length).toBeGreaterThan(0) // started over while the floors rose
      settle()
      expect(drain(s)).toBe(0) // and ended
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} under the tall card`).not.toBeNull()
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('a search that ended gives its shot once: a panel change after it re-aims the look it kept, exactly as after the search in one go', async () => {
    const run = async (opts: typeof DEFAULT_OPTS): Promise<Array<ReturnType<ThreeRenderer['getCamera']>>> => {
      const r = await longLine([TOWER()], undefined, opts)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const s = slices()
        r.setCardReserve(380, 420)
        drain(s)
        settle()
        const tall = r.getCamera()
        r.setCardReserve(380, 200) // the look kept holds under the shorter card: only re-aimed, no search
        drain(s)
        settle()
        return [tall, r.getCamera()]
      } finally {
        r.dispose()
        vi.useRealTimers()
      }
    }
    const once = await run(DEFAULT_OPTS)
    expect(once[1]).not.toEqual(once[0]) // the shorter card moved the camera along its look
    expect(await run(SLICED)).toEqual(once)
  })

  it("a search that ends between the looping motions' frames, drawn in software, is drawn on the next frame: the camera sets off at once", async () => {
    // Drawn in software, a city whose only motion is its looping ones (the lines' packets) draws a frame every pace.gap;
    // a change is drawn on the next frame. The search's end is a change: the glide to its look starts on the next frame,
    // wherever it falls between two of the looping motions' frames.
    gpu.gpuName = 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)'
    const held: number[] = []
    for (let late = 0; late < 7; late++) {
      const r = await longLine([TOWER()], undefined, SLICED)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        expect(r.drawnCounts().software).toBe(true)
        const s = slices()
        r.setCardReserve(380, 420)
        // Frames only, the slices' tasks held back: the panel's change is drawn and settles to the looping motions' pace.
        h.frames.run(300 + late)
        const drawn: number[] = []
        for (let k = 0; k < 3000; k++) {
          const was = s.count()
          const n = r.drawnCounts().frames
          h.frames.step()
          drawn.push(r.drawnCounts().frames - n)
          vi.advanceTimersByTime(1)
          if (s.count() === was) break
        }
        held.push(drawn.slice(0, -1).filter((d) => d === 0).length)
        const from = r.getCamera()
        expect(drawn[drawn.length - 1], `${late} frames late`).toBe(1) // the frame after it ended was drawn
        h.frames.step()
        expect(r.getCamera()).not.toEqual(from) // and the camera is on its way
      } finally {
        r.dispose()
        vi.useRealTimers()
      }
    }
    expect(Math.min(...held)).toBeGreaterThan(0) // frames held back to the looping motions' pace while it searched
  })

  it("a kept look whose check alone takes the slice's time leaves every look to the slices: the check's task is timed from the check's start", async () => {
    const want = await oneGo()
    const r = await longLine([TOWER()])
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let t = h.frames.now
    const now = vi.spyOn(performance, 'now').mockImplementation(() => t)
    // What ran in the panel's task, in order: the world measured where it stands (the check's first step: a pose change
    // with nothing moved, newPose, has it measured again), here taking the slice's whole time; and each ball round a
    // line (the measure's last part).
    const ran: string[] = []
    newPose(r)
    measureHook.run = () => {
      ran.push('world')
      t += LOOK_SLICE_MS
    }
    const sphere = THREE.Sphere.prototype.setFromPoints
    const balls = vi.spyOn(THREE.Sphere.prototype, 'setFromPoints').mockImplementation(function (this: THREE.Sphere, ...a: Parameters<typeof sphere>) {
      ran.push('ball')
      return sphere.apply(this, a)
    })
    try {
      const s = slices()
      r.setCardReserve(380, 420)
      // The check began the world's measure, and nothing ran after its first step: the rest waits for the first slice.
      expect(ran).toEqual(['world'])
      measureHook.run = null
      balls.mockRestore()
      now.mockImplementation(() => h.frames.now)
      expect(drain(s)).toBeGreaterThan(0)
      settle()
      expect(r.getCamera()).toEqual(want)
    } finally {
      measureHook.run = null
      balls.mockRestore()
      now.mockRestore()
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('a search that starts while the camera glides keeps the glide going to where it was headed: the camera moves frame by frame as with no search', async () => {
    const glide = async (search: boolean): Promise<Array<ReturnType<ThreeRenderer['getCamera']>>> => {
      const r = await longLine([TOWER()], undefined, SLICED)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        look(r, [0, 40, 120], [0, 0, 0])
        void r.frame(['e'], false) // a glide to the line's close-up
        cycle()
        const s = slices()
        const before = s.count()
        if (search) r.setCardReserve(380, 420) // the tall card: its look fails there, a search a look a slice
        const seen = [r.getCamera()]
        for (let k = 0; k < 4; k++) {
          cycle()
          seen.push(r.getCamera())
        }
        expect(s.count() - before).toBe(search ? 4 : 0) // (still under way)
        return seen
      } finally {
        r.dispose()
        vi.useRealTimers()
      }
    }
    const plain = await glide(false)
    expect(plain[4]).not.toEqual(plain[0]) // gliding
    expect(await glide(true)).toEqual(plain)
  })

  it('a line whose ends show nowhere climbs to the overhead look a step a slice, as far back as the lines near it ask: each step is a look of its own', async () => {
    const climbs = async (z: number): Promise<{ slices: number; camera: ReturnType<ThreeRenderer['getCamera']> }> => {
      // A tall arch far off, its top at the overhead look's first spot (z > 0, the camera's side) or across the city
      // from it (z < 0), so the same world's bounds either way.
      const arch = conduit('f', [-300, 0, z], [300, 0, z], { ctrl: [0, 7046, z] })
      const r = await longLine([], undefined, SLICED, [arch])
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const s = slices()
        const before = s.count()
        r.setCardReserve(700, 590) // no room beside or below it: the whole view free, the look kept (re-aimed)
        expect(s.count()).toBe(before)
        r.setRightReserve(785, 0) // 15 px left free: no end shows END_INSET_PX inside it from any look
        const n = drain(s)
        settle()
        return { slices: n, camera: r.getCamera() }
      } finally {
        r.dispose()
        vi.useRealTimers()
      }
    }
    const away = await climbs(-1696.5)
    const near = await climbs(1696.5)
    // Every look tried and turned down either way, then the overhead look: from its first spot with the arch away,
    // and with the arch there, 5 steps back (1.15 times each) until the camera stands clear of it, a slice a step.
    expect(near.slices - away.slices).toBe(5)
    const off = (c: ReturnType<ThreeRenderer['getCamera']>): number => Math.hypot(c.pos[0] - c.target[0], c.pos[1] - c.target[1], c.pos[2] - c.target[2])
    expect(off(near.camera) / off(away.camera)).toBeCloseTo(1.15 ** 5, 6)
    expect(near.camera.pos[1] - near.camera.target[1]).toBeCloseTo(2 * Math.abs(near.camera.pos[2] - near.camera.target[2]), 3) // the overhead look's lift
  })

  /**
   * The probe rays (a click's raycast, Raycaster.intersectObjects) each task of the check's ran: the panel's, then each
   * slice's after a frame, with every ray taking the slice's whole time on the test clock (Round 11b, B4: one ray at a
   * time, a raycast the most a step can hold).
   */
  const raysByTask = async (r: ThreeRenderer, change: () => void): Promise<number[]> => {
    let t = h.frames.now
    const now = vi.spyOn(performance, 'now').mockImplementation(() => t)
    const cast = THREE.Raycaster.prototype.intersectObjects
    let rays = 0
    const spy = vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
      rays++
      t += LOOK_SLICE_MS
      return cast.apply(this, a)
    })
    const s = slices()
    const out: number[] = []
    try {
      change()
      out.push(rays)
      for (let k = 0; k < 3000; k++) {
        rays = 0
        const was = s.count()
        cycle()
        if (s.count() === was) break
        out.push(rays)
      }
      return out
    } finally {
      spy.mockRestore()
      // The harness's clock again, moved on to where this one got to. Not mockRestore: the spy is the harness's own
      // (vi.spyOn hands back the mock already there), and a restore brings back the real clock, so the settle after
      // would run on wall time (the macOS world suite, 46460317231: it stopped short of the look as the load went).
      h.frames.advance(Math.max(0, t - h.frames.now))
      now.mockImplementation(() => h.frames.now)
    }
  }

  it('a search whose end a tower hides tests one probe ray a step: no task of the check runs two rays when one takes the slice, and it lands where the search in one go does', async () => {
    const want = await oneGo()
    const r = await longLine([TOWER()])
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const n = searches()
      const rays = await raysByTask(r, () => r.setCardReserve(380, 420))
      expect(performance.now(), 'the settle runs on the test clock').toBe(h.frames.now)
      // The kept look, and each look the search turns down before the one it takes, fail before any ray (the tower in
      // the way); the look taken rays p's first probe in the panel's task, and q's in a slice of its own.
      expect(rays).toEqual([1, 1])
      expect(n.count()).toBe(1)
      settle()
      expect(r.getCamera()).toEqual(want)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it("a kept look whose check rays both ends holds a ray a task: the check is spread too, lands on the look re-aimed, as the check in one go, and searches nothing", async () => {
    const one = await longLine([])
    one.setCardReserve(380, 420)
    settle()
    const want = one.getCamera()
    one.dispose()
    const r = await longLine([])
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const n = searches()
      const before = r.getCamera()
      const rays = await raysByTask(r, () => r.setCardReserve(380, 420))
      expect(performance.now(), 'the settle runs on the test clock').toBe(h.frames.now)
      expect(rays).toEqual([1, 1]) // p shows at its first probe, in the panel's task; q at its first, in a slice
      expect(n.count()).toBe(0) // the look held: no search
      expect(want).not.toEqual(before)
      settle()
      expect(r.getCamera()).toEqual(want)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  /**
   * What each task of the check ran, in order (the frames' own work left out): M the scene's matrices, B the pick bounds
   * (each pickable's scale read, a run of them one B; a ray's own reads are its), R a probe ray, each taking the slice's
   * whole time on the harness's clock (Round 11b, B4); S the search's balls round the lines (searches' count), no time.
   * The panel's task first, then each slice's.
   */
  const stepsByTask = (change: () => void): string[] => {
    let log = ''
    let inRay = false
    measureHook.run = () => {
      log += 'M'
      h.frames.advance(LOOK_SLICE_MS)
    }
    const scale = THREE.Matrix4.prototype.getMaxScaleOnAxis
    const b = vi.spyOn(THREE.Matrix4.prototype, 'getMaxScaleOnAxis').mockImplementation(function (this: THREE.Matrix4) {
      if (!inRay) {
        if (!log.endsWith('B')) log += 'B'
        h.frames.advance(LOOK_SLICE_MS)
      }
      return scale.call(this)
    })
    const balls = vi.spyOn(THREE.Sphere.prototype, 'setFromPoints').mockImplementation(function (this: THREE.Sphere, ...a: Parameters<typeof SPHERE_FROM_POINTS>) {
      if (this.isEmpty() && !log.endsWith('S')) log += 'S'
      return SPHERE_FROM_POINTS.apply(this, a)
    })
    const cast = THREE.Raycaster.prototype.intersectObjects
    const ray = vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockImplementation(function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
      log += 'R'
      h.frames.advance(LOOK_SLICE_MS)
      inRay = true
      try {
        return cast.apply(this, a)
      } finally {
        inRay = false
      }
    })
    const s = slices()
    const out: string[] = []
    try {
      change()
      out.push(log)
      for (let k = 0; k < 3000; k++) {
        const was = s.count()
        h.frames.step()
        log = ''
        vi.advanceTimersByTime(1)
        if (s.count() === was) break
        out.push(log)
      }
      return out
    } finally {
      ray.mockRestore()
      balls.mockRestore()
      b.mockRestore()
      measureHook.run = null
    }
  }
  /** What stepsByTask saw for a card grown in longLine's world with `extra`, under `opts`. */
  const stepsOf = async (extra: Array<ReturnType<typeof bldg>>, opts = DEFAULT_OPTS): Promise<string[]> => {
    const r = await longLine(extra, undefined, opts)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      newPose(r) // a pose change with nothing moved: the check measures the world again (Round 13, LR13-2)
      searchesBegun()
      const steps = stepsByTask(() => r.setCardReserve(380, 420))
      return [...steps, `searches ${searchesBegun()}`]
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  }

  it("each part of measuring the world is a step of its own, as each probe ray is: a slice that spent its time on one stops there, the check's and the search's alike", async () => {
    // Round 13 (LR13-1): the world is measured once for the pose and the check and its search share it, the lines' balls
    // (S) a part of that measure. The kept look fails its cheap tests behind the tower (no ray): the matrices, the pick
    // bounds, the lines' balls, then the search's looks (on the same measure, nothing measured again), a ray a task.
    expect(await stepsOf([TOWER()])).toEqual(['M', 'B', 'SR', 'R', 'searches 1'])
    // The kept look holds: the matrices, the pick bounds, the lines' balls, then a ray for each end, and nothing searched.
    expect(await stepsOf([])).toEqual(['M', 'B', 'SR', 'R', 'searches 0'])
    // No time to spend: the panel's task runs none of it, each slice a step (a part of the measure ended is a step).
    expect(await stepsOf([], SLICED)).toEqual(['', 'M', '', 'B', '', 'S', 'R', 'R', 'searches 0'])
    // And the search's: the check's cheap tests a step, the search's start one, then each look's cheap tests a step (the
    // tower in the way of the first six), each ray one.
    expect(await stepsOf([TOWER()], SLICED)).toEqual(['', 'M', '', 'B', '', 'S', '', '', '', '', '', '', '', '', 'R', 'R', 'searches 1'])
  })

  it("a kept look that holds lands as it was kept, re-aimed: kept again from where it stood, the next re-aim would wander, whether it held in the check's own task or a slice", async () => {
    // A held look is not kept again (keepLine): the next panel change re-aims the look as first kept, so a card grown
    // then shortened lands exactly where the shorter card alone does.
    const run = async (opts: typeof DEFAULT_OPTS, cards: number[]): Promise<ReturnType<ThreeRenderer['getCamera']>> => {
      const r = await longLine([], undefined, opts)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const n = searches()
        const s = slices()
        for (const c of cards) {
          r.setCardReserve(380, c)
          drain(s)
          settle()
        }
        expect(n.count()).toBe(0)
        return r.getCamera()
      } finally {
        r.dispose()
        vi.useRealTimers()
      }
    }
    for (const opts of [DEFAULT_OPTS, SLICED]) expect(await run(opts, [420, 300])).toEqual(await run(opts, [300]))
  })

  it("a kept look checked while an open tower's floors still rise is checked over from its first step: one that holds where they stand searches nothing", async () => {
    // The tower stands behind the line, hiding nothing: the close-up searched as its floors start to rise is kept, and
    // the check a grown card starts while they rise starts over each time they move, the check again, never the search.
    const r = await longLine([bldg('t', [0, 0, -40], { floors: 10, height: 34 })])
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      r.setExploded('t')
      void r.frame(['e'], true) // searched in one go, the floors low: kept
      const n = searches()
      const s = slices()
      const steps = stepsByTask(() => r.setCardReserve(380, 420))
      expect(steps.slice(1).filter((t) => t.startsWith('M')).length).toBeGreaterThan(0) // started over while they rose
      expect(n.count()).toBe(0) // each start the check again: the look held where the floors came to stand
      settle()
      expect(drain(s)).toBe(0)
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} under the tall card`).not.toBeNull()
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  // ---------------- Round 12: one pose, one camera owner, a held look never kept again, a framing's search sliced ----------------

  it.each([Infinity, 0])('review clamp %s: a held look clamped to the farthest the camera goes lands as it stands and is not kept again, so the card shortened after it lands back where the framing put it', async (lookSliceMs) => {
    // 800x600, a 73-unit line: the line card 680x595 re-aims the kept look to 430.31 out, clamped to 420. Kept again from
    // there (keepLine), the next re-aim would start from the clamped spot: 64.06 out under the short card, not 65.63.
    // Infinity: the check holds in its own task; 0: in a slice.
    const span = 73
    const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, lookSliceMs })
    boxCanvas(r.canvas, 800, 600)
    r.draw({
      districts: [district('d1', [0, 0, 0], span / 2 + 10)],
      buildings: [bldg('p', [-span / 2, 0, 0]), bldg('q', [span / 2, 0, 0])],
      conduits: [conduit('e', [-span / 2, 0, 0], [span / 2, 0, 0])],
      orbs: [],
    }, smallText(), false)
    h.frames.step()
    look(r, [0, 40, 120], [0, 0, 0])
    r.setCardReserve(380, 100)
    await r.frame(['e'], true)
    settle()
    const before = r.getCamera()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const n = searches()
      const s = slices()
      r.setCardReserve(680, 595)
      drain(s)
      settle()
      const narrow = r.getCamera()
      expect(dist3(narrow.pos, narrow.target)).toBeCloseTo(420, 5)
      r.setCardReserve(380, 100)
      drain(s)
      settle()
      expect(n.count()).toBe(0) // each check held: nothing searched
      expect(dist3(r.getCamera().pos, r.getCamera().target)).toBeCloseTo(dist3(before.pos, before.target), 5)
      expect(r.getCamera()).toEqual(before)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('review cancel: a flight stopped while a search is under way ends it: it never lands, glides or keeps a look', async () => {
    const r = await longLine([TOWER()], undefined, SLICED)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const s = slices()
      r.setCardReserve(380, 420)
      cycle()
      r.stopFlight()
      const before = r.getCamera()
      expect(drain(s)).toBe(0) // no slice runs after the stop
      settle()
      expect(r.getCamera()).toEqual(before)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it.each(['overview', 'flyTo', 'keys', 'hand', 'card closed'])('review owner %s: whatever takes the camera from a framing ends its search under way', async (taker) => {
    const r = await longLine([TOWER()], undefined, SLICED)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const s = slices()
      r.setCardReserve(380, 420)
      cycle()
      cycle()
      if (taker === 'overview') void r.overview(true)
      else if (taker === 'flyTo') void r.flyTo({ pos: [10, 50, 90], target: [0, 0, 0] }, true)
      else if (taker === 'keys') h.host.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }))
      else if (taker === 'hand') {
        // A drag on the canvas (OrbitControls turns by the drag over the canvas's box, which jsdom does not lay out).
        const canvas = r.canvas
        Object.defineProperty(canvas, 'clientWidth', { configurable: true, value: 400 })
        Object.defineProperty(canvas, 'clientHeight', { configurable: true, value: 600 })
        canvas.setPointerCapture = (): void => {}
        canvas.releasePointerCapture = (): void => {}
        canvas.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, button: 0, clientX: 100, clientY: 100, pointerType: 'mouse', bubbles: true }))
        canvas.ownerDocument.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 160, clientY: 120, pointerType: 'mouse', bubbles: true }))
        canvas.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 160, clientY: 120, pointerType: 'mouse', bubbles: true }))
        canvas.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, button: 0, clientX: 160, clientY: 120, pointerType: 'mouse', bubbles: true }))
      } else r.setCardReserve(0, 0)
      expect(drain(s)).toBe(0) // the search's next slice finds it dropped
      if (taker === 'keys') h.host.dispatchEvent(new KeyboardEvent('keyup', { key: 'w', bubbles: true }))
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it("review edit rise: an end's edit rise while a search is under way starts it over each frame it moves, so the look it lands on is measured and rayed on one pose: the one the search in one go finds once the rise is done", async () => {
    const want = await (async (): Promise<ReturnType<ThreeRenderer['getCamera']>> => {
      const r = await longLine([TOWER()])
      r.animateChanges({ rise: ['p'], pulse: [] })
      settle() // the rise done
      r.setCardReserve(380, 420)
      settle()
      const c = r.getCamera()
      r.dispose()
      return c
    })()
    const r = await longLine([TOWER()], undefined, SLICED)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const s = slices()
      r.animateChanges({ rise: ['p'], pulse: [] })
      r.setCardReserve(380, 420)
      expect(drain(s)).toBeGreaterThan(40) // a slice a frame, over the rise's frames (RISE_MS)
      settle()
      expect(r.getCamera()).toEqual(want)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  /** The thread's time on the harness's clock: the scene's matrices `measureMs`, each probe ray `rayMs`; gives the undo. */
  const costs = (measureMs: number, rayMs: number): (() => void) => {
    const C = THREE.Raycaster.prototype
    const cast = C.intersectObjects
    measureHook.run = () => h.frames.advance(measureMs)
    C.intersectObjects = function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
      h.frames.advance(rayMs)
      return cast.apply(this, a)
    } as typeof cast
    return () => {
      measureHook.run = null
      C.intersectObjects = cast
    }
  }
  /**
   * A framing whose own task (LOOK_SHOT_MS here 1.5 ms) measured the world and cast the first ray of its first open look,
   * the rest of its search in its next slice (LOOK_SLICE_MS endless here): `before` runs before the frame that queued
   * the slice, `between` after it. Gives the slices run and the searches begun (searches): the framing's own, and one
   * for each time its search started over, measuring the world again.
   */
  const POSED = { ...DEFAULT_OPTS, lookShotMs: 1.5, lookSliceMs: Infinity }
  const posedRun = (r: ThreeRenderer, before: () => void, between: () => void): { slices: number; searches: number } => {
    const s = slices()
    const n = searches()
    const restore = costs(1, 1)
    try {
      void r.frame(['e'], false)
      expect(n.count()).toBe(1)
      before()
      h.frames.step()
      between()
      vi.advanceTimersByTime(1)
      return { slices: drain(s) + 1, searches: n.count() + 1 }
    } finally {
      restore()
    }
  }
  /** Line e framed in one go from the long line's look, `before` first, once its flight is over. */
  const framedOnce = async (before: (r: ThreeRenderer) => void): Promise<ReturnType<ThreeRenderer['getCamera']>> => {
    const r = await longLine([TOWER()])
    before(r)
    void r.frame(['e'], false)
    settle()
    const c = r.getCamera()
    r.dispose()
    return c
  }

  // Each pose change below is the only one between the search's start and its slice: no part rises in the frame between
  // (the rise is ended, or the frame never comes), no floors move, and the camera keeps its tier.
  it.each(['stopped', 'reduced motion', 'context lost'])('review pose %s: an edit rise ended at once while a search is under way starts it over, so it lands on the look the search in one go finds with the part standing', async (how) => {
    const want = await framedOnce(() => {})
    const r = await longLine([TOWER()], undefined, POSED)
    r.animateChanges({ rise: ['p'], pulse: [] })
    for (let i = 0; i < 10; i++) h.frames.step() // p partway up
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const end = (): void => {
        if (how === 'stopped') r.stopChanges()
        else if (how === 'reduced motion') r.setReducedMotion(true)
        else r.canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true })) // no frame comes after it
      }
      expect(posedRun(r, end, () => {})).toEqual({ slices: 1, searches: 2 })
      if (how === 'context lost') return // nothing moves the camera with no context
      settle()
      expect(r.getCamera()).toEqual(want)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it("review pose rise start: an edit rise begun between a search's frame and its slice starts it over, so it lands on the look the search in one go finds with the part flat", async () => {
    const want = await framedOnce((o) => o.animateChanges({ rise: ['p'], pulse: [] }))
    const r = await longLine([TOWER()], undefined, POSED)
    newPose(r) // a new pose with nothing moved: the framing measures the world in its own task (Round 13, LR13-1)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      expect(posedRun(r, () => {}, () => r.animateChanges({ rise: ['p'], pulse: [] }))).toEqual({ slices: 1, searches: 2 })
      settle()
      expect(r.getCamera()).toEqual(want)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it("review pose tier: a tier change while a search is under way (the lines' far shapes for the near ones) starts it over, so it lands on the look the search in one go finds on the far shapes", async () => {
    const far = (o: ThreeRenderer): void => {
      look(o, [0, 300, 900], [0, 0, 0])
      h.frames.step()
    }
    const want = await framedOnce((o) => {
      far(o)
      o.setSelected(null) // the selection no longer holds the buildings' tier: the districts', with the lines' far shapes
    })
    const r = await longLine([TOWER()], undefined, POSED)
    far(r)
    newPose(r) // a new pose with nothing moved: the framing measures the world in its own task (Round 13, LR13-1)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      expect(posedRun(r, () => r.setSelected(null), () => {})).toEqual({ slices: 1, searches: 2 })
      settle()
      expect(r.getCamera()).toEqual(want)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it("review recheck: a panel's change while a framing's search is under way checks with nothing kept, and keeps the camera where it is headed until that search ends, not at the best look its own task found so far", async () => {
    const r = await longLine([TOWER()], undefined, { ...DEFAULT_OPTS, lookShotMs: 0.5, lookSliceMs: 1.5 })
    newPose(r) // a new pose with nothing moved: the framing measures the world again (Round 13, LR13-1)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const restore = costs(1, 1)
    try {
      const before = r.getCamera()
      void r.frame(['e'], false) // its own task measures the world's matrices (1 ms): no look yet, the flight goes nowhere
      // A new pose again, so the check measures the world afresh as the framing did (the measure is the pose's, LR13-1: on
      // the framing's own, the check's task would have time left to ray both ends and land).
      newPose(r)
      r.setCardReserve(380, 420) // the check's own task (1.5 ms): the world measured, the first open look found and rayed
      for (let i = 0; i < 5; i++) h.frames.step() // frames only: no slice runs (the timers not advanced)
      expect(r.getCamera()).toEqual(before)
      restore()
      const s = slices()
      expect(drain(s)).toBeGreaterThan(0) // the search under way
    } finally {
      restore()
      r.dispose()
      vi.useRealTimers()
    }
  })

  it("review one search: the settle's check asked while a framing's search is under way drops that search: a slice a frame, never two", async () => {
    const resized = observe()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const r = createThreeRenderer(h.host, { ...SLICED, lookShotMs: 0 })
    canvasOf = r.canvas
    try {
      boxCanvas(r.canvas, 400, 600)
      r.draw({
        districts: [district('d1', [0, 0, 0], 120)],
        buildings: [bldg('p', [-40, 0, 0]), bldg('q', [40, 0, 0]), TOWER()],
        conduits: [conduit('e', [-40, 0, 0], [40, 0, 0])],
        orbs: [],
      }, smallText(), false)
      settle()
      resized(400, 600)
      vi.advanceTimersByTime(HELD_MS)
      settle()
      look(r, [0, 40, 120], [0, 0, 0])
      r.setCardReserve(380, 100)
      r.setSelected('e')
      resized(440, 600) // a divider let go: its settle pending
      h.frames.step()
      void r.frame(['e'], false) // a framing searched only in slices (none in its own task)
      cycle()
      const s = slices()
      vi.advanceTimersByTime(HELD_MS) // the settle, its check asked with the framing's search under way
      const at = s.count()
      expect(at).toBeGreaterThan(0)
      for (let i = 1; i <= 5; i++) {
        cycle()
        expect(s.count()).toBe(at + i)
      }
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  /** The all-miss fixture: p and q with line e, and `towers` towers of 6 floors off to the side. */
  const oneShotWorld = (towers: number): SceneModel => ({
    districts: [district('d1', [0, 0, 0], 650)],
    buildings: [
      bldg('p', [-40, 0, 0]), bldg('q', [40, 0, 0]),
      ...Array.from({ length: towers }, (_, i) => bldg('x' + i, [350 + (i % 40) * 15, 0, -150 + Math.floor(i / 40) * 15], { floors: 6, height: 30 })),
    ],
    conduits: [conduit('e', [-40, 0, 0], [40, 0, 0])],
    orbs: [],
  })
  type OneShotCam = ReturnType<ThreeRenderer['getCamera']>
  // Every probe ray misses (no end ever shows), so the search tries every look: each ray costs `rayMs` of the thread,
  // the scene's matrices `measureMs` and the pick bounds `measureMs` over all the buildings, on the harness's clock.
  // With `realCast` false the ray is counted and charged but three's own cast is not run: its result is thrown away
  // and its cost is the harness's, so the search is the same, and over 1002 buildings the real casts alone took the
  // test to 92 s of its 120 s on a coverage run (CI-1, A2.1 R15). The 30-building test below runs them.
  // The prototypes are patched by hand: a spy would record each of the millions of calls the rays make.
  const oneShot = async (towers: number, realCast: boolean, rayMs: number, measureMs: number, lookShotMs?: number): Promise<{ start: OneShotCam; flown: OneShotCam; camera: OneShotCam; own: number[]; rays: number; casts: number; moved: number; rest: OneShotCam | null }> => {
    // A clock of its own from the harness's start, so each run of a test reads the same times as the others (the last
    // run's renderer is disposed, and nothing in the engine keeps a time between renderers).
    h.frames = installFrames()
    const r = createThreeRenderer(h.host, lookShotMs === undefined ? DEFAULT_OPTS : { ...DEFAULT_OPTS, lookShotMs })
    boxCanvas(r.canvas, 800, 600)
    r.draw(oneShotWorld(towers), smallText(), false)
    h.frames.step()
    look(r, [0, 40, 120], [0, 0, 0])
    r.setCardReserve(380, 100)
    r.setSelected('e')
    h.frames.step()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let rays = 0
    let casts = 0
    let inRay = false
    const X = THREE.Matrix4.prototype
    const C = THREE.Raycaster.prototype
    const scale = X.getMaxScaleOnAxis
    const cast = C.intersectObjects
    measureHook.run = () => h.frames.advance(measureMs)
    X.getMaxScaleOnAxis = function (this: THREE.Matrix4) {
      if (!inRay) h.frames.advance(measureMs / (towers + 2))
      return scale.call(this)
    }
    C.intersectObjects = function (this: THREE.Raycaster, ...a: Parameters<typeof cast>) {
      rays++
      h.frames.advance(rayMs)
      if (realCast) {
        casts++
        inRay = true
        try {
          cast.apply(this, a)
        } finally {
          inRay = false
        }
      }
      return []
    } as typeof cast
    const restore = (): void => {
      measureHook.run = null
      X.getMaxScaleOnAxis = scale
      C.intersectObjects = cast
    }
    try {
      const s = slices()
      const start = r.getCamera()
      const t0 = performance.now()
      void r.frame(['e'], true)
      const own = [performance.now() - t0]
      const flown = r.getCamera()
      // The slices run before the camera first moves from where the framing's own task left it (-1: never).
      // And where the camera stood before the frame whose slice landed the search.
      let moved = -1
      let rest: OneShotCam | null = null
      for (let k = 0, n = s.count(); k < 3000; k++) {
        const pre = r.getCamera()
        cycle()
        if (moved < 0 && JSON.stringify(r.getCamera()) !== JSON.stringify(flown)) moved = n
        if (s.count() === n) break
        rest = pre
        n = s.count()
      }
      for (const sp of s.spans()) own.push(sp.end - sp.start)
      restore()
      // The glide to the look landed on, if any: frames until the camera holds still (the lines' packets loop on, so
      // frames never stop coming).
      let at = r.getCamera()
      for (let k = 0, still = 0; k < 200 && still < 3; k++) {
        h.frames.step()
        const now = r.getCamera()
        still = JSON.stringify(now) === JSON.stringify(at) ? still + 1 : 0
        at = now
      }
      return { start, flown, camera: at, own, rays, casts, moved, rest }
    } finally {
      restore()
      r.dispose()
      vi.useRealTimers()
    }
  }
  // review one-shot over 1002 buildings: five searches, each a few seconds with no coverage and 20 s or more with it on a
  // Windows runner, so one test of all five ran out its 120 s (coverage at 3830ba50, A2.1 R15). Each test runs at most two
  // of them, the ones it adds; a search another test already ran is kept (they are deterministic: the harness's clock).
  const shotRuns = new Map<string, ReturnType<typeof oneShot>>()
  const run = (rayMs: number, measureMs: number, lookShotMs?: number): ReturnType<typeof oneShot> => {
    const key = `${rayMs} ${measureMs} ${lookShotMs}`
    let r = shotRuns.get(key)
    if (!r) {
      r = oneShot(1000, false, rayMs, measureMs, lookShotMs)
      shotRuns.set(key, r)
      r.catch(() => shotRuns.delete(key)) // a failed search is run again by the next test that asks for it
    }
    return r
  }
  it('review one-shot: a new framing in a 1002-building world whose rays all miss searches no more than LOOK_SHOT_MS in its own task, flies at once to the best look so far, no task over 50 ms', async () => {
    const once = await run(0, 0) // the clock never moves: the whole search in the framing's own task
    expect(once.own.length).toBe(1)
    const sliced = await run(0.25, 1)
    expect(sliced.rays).toBe(once.rays)
    expect(sliced.rays * 0.25).toBeGreaterThan(200) // in one go, this search would hold the thread for more than 200 ms
    expect(sliced.own.length).toBeGreaterThan(10)
    expect(sliced.own[0]).toBeGreaterThanOrEqual(16) // LOOK_SHOT_MS of the framing's own task, searching
    expect(Math.max(...sliced.own)).toBeLessThan(50)
    expect(sliced.flown).not.toEqual(sliced.start) // the flight set off at once (instant: put there) to a look found
  }, 120000)
  it("review one-shot: a framing whose own task stops at the near pass's first open look flies there, as the sliced search does, and lands where the search in one go does", async () => {
    const once = await run(0, 0)
    const sliced = await run(0.25, 1)
    // The near pass's first open look: the framing's own task stopped just after it (the world measured in 7 ms, then
    // the look's first ray), and the one the task above went on from, as the best so far.
    const early = await run(0.25, 1, 7.1)
    expect(early.flown).not.toEqual(early.start)
    expect(sliced.flown).toEqual(early.flown)
    expect(sliced.camera).toEqual(once.camera)
  }, 120000)
  it("review one-shot: a framing whose own task stops late flies to the wide pass's best so far, and lands where the search in one go does", async () => {
    const once = await run(0, 0)
    const sliced = await run(0.25, 1)
    // The best look so far, at whatever point the framing's own task stops: the first open look of the near pass (where
    // the task above stopped), then the wide pass's best (here its first clear look, as every look hides both ends).
    const late = await run(0.25, 1, Math.floor(sliced.rays * 0.25 * 0.9))
    expect(late.own.length).toBeGreaterThan(1)
    expect(late.flown).not.toEqual(sliced.flown)
    expect(late.camera).toEqual(once.camera)
  }, 120000)
  it('review one-shot: a framing whose own task finds no look sets off in the slice that finds one, headed for it until the search lands, no task over 50 ms', async () => {
    const once = await run(0, 0)
    const early = await run(0.25, 1, 7.1)
    // A framing whose own task finds no look (here it searches not at all): its flight sets off in the slice that finds
    // one, while the search goes on, and is re-aimed where it lands.
    const first = await run(0.25, 1, 0)
    expect(first.flown).toEqual(first.start)
    expect(first.moved).toBeGreaterThan(0)
    expect(first.moved).toBeLessThan(first.own.length - 2)
    expect(Math.max(...first.own)).toBeLessThan(50)
    expect(first.camera).toEqual(once.camera)
    // Headed for that first open look until the search lands (the glide there long over), not for each better one the
    // wide pass finds on the way.
    expect(first.rest).toEqual(early.flown)
  }, 120000)

  it('the real cast on the probe path: a 30-building world whose rays all miss searches the same rays, sliced the same way, and lands on the same look with three\'s cast run as with it skipped', async () => {
    const real = await oneShot(28, true, 0.25, 1)
    const skipped = await oneShot(28, false, 0.25, 1)
    const once = await oneShot(28, true, 0, 0)
    expect(real.rays).toBeGreaterThan(0)
    expect(real.casts).toBe(real.rays) // every probe ray ran three's real cast, and none threw
    expect(skipped.casts).toBe(0)
    expect(skipped.rays).toBe(real.rays)
    expect(once.rays).toBe(real.rays)
    // Each run starts its own clock (oneShot), so the slices read the same times; to a millionth of a ms besides, as
    // floating sums of the same steps may still differ in their last bits.
    const ms = (own: number[]): number[] => own.map((x) => Math.round(x * 1e6) / 1e6)
    expect(ms(skipped.own)).toEqual(ms(real.own))
    expect(skipped.flown).toEqual(real.flown)
    expect(skipped.camera).toEqual(real.camera)
    expect(real.camera).toEqual(once.camera)
  })
})
