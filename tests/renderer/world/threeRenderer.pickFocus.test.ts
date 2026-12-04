// threeRenderer: picking and focus. A real Raycaster shot through the real scene at a building, a
// line's pick tube, a district's slab and empty space; the pick tolerance from the buildings' screen
// boxes; where the probe finds a part on screen (screenPoint, linePoints, visibleIds); and how a
// focus, a hover and a selection dim and light the parts.
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { BUFFER_SETTLE_MS, createThreeRenderer, SEARCH_SLICE_MS, type ThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import type { SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import { focusOpacity } from '../../../src/renderer/src/world/engine/interaction'
import { LABEL_MIN_OPACITY } from '../../../src/renderer/src/world/engine/viewMath'
import { nearAudit, rangesOpen } from '../../../src/renderer/src/world/engine/nearRaycast'
import type { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js'
import {
  atRatio, bldg, boxCanvas, cameraOf, conduit, DEFAULT_OPTS, district, FakeWebGLRenderer, floorsOf, labelsOf, makeHost, orb, resizeHost, sceneOf, smallCity, smallText,
  withHarness, withData, worldOf,
} from './threeHarness'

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

  it('a planned part on no district stays drawn and pickable from far away: a linked build world (round 3 A)', () => {
    // Drawn: its group is shown and a mesh in it (its block, or its floors nearer in) is too.
    const shown = (world: THREE.Object3D, id: string): boolean => {
      const g = floorsOf(world, id)[0].parent!.parent!
      let drawnMesh = false
      g.traverseVisible((o) => { if ((o as THREE.Mesh).isMesh) drawnMesh = true })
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
const tubeOf = (id: string): THREE.Material => {
  const pick = withData(worldOf(sceneOf()), 'edgeId').find((o) => o.userData.edgeId === id) as THREE.Mesh
  // the drawn line shares the pick tube's course: the world child just before it
  const world = worldOf(sceneOf())
  return (world.children[world.children.indexOf(pick) - 1] as THREE.Mesh).material as THREE.Material
}
const packetsOf = (id: string): THREE.Material[] => {
  const world = worldOf(sceneOf())
  const pick = withData(world, 'edgeId').find((o) => o.userData.edgeId === id) as THREE.Mesh
  const i = world.children.indexOf(pick)
  return world.children.slice(i + 1, i + 4).filter((c) => (c as THREE.Mesh).isMesh && !(c as unknown as { isCSS2DObject?: boolean }).isCSS2DObject)
    .map((c) => (c as THREE.Mesh).material as THREE.Material)
}

describe('threeRenderer focus', () => {
  it('dims the parts outside the focus (x0.12, labels 0.2, packets x0.06), lights those in it (packets x1.9, tubes by focusOpacity), and clears', () => {
    const r = drawn(cityWithWire())
    look(r, [-6, 22, 30], [-6, 5, 0])
    const world = worldOf(sceneOf())
    const fillOf = (id: string): THREE.MeshStandardMaterial => floorsOf(world, id)[0].material as THREE.MeshStandardMaterial
    const base = fillOf('a').opacity
    const wireSeam = (floorsOf(world, 'w')[0].parent as THREE.Object3D).children[1] as THREE.LineSegments
    const tube1 = tubeOf('e1')
    const tube2 = tubeOf('e2')
    const tb1 = tube1.userData.base as number
    const tb2 = tube2.userData.base as number
    const [p1] = packetsOf('e1')
    const [p2] = packetsOf('e2')
    const pb1 = p1.userData.base as number
    const pb2 = p2.userData.base as number
    r.setFocus({ ids: new Set(['a']), edgeIds: new Set(['e1']) })
    expect(fillOf('a').opacity).toBeCloseTo(base)
    expect(fillOf('b').opacity).toBeCloseTo(base * 0.12)
    expect(fillOf('b').userData.f).toBe(0.12)
    expect(tube1.opacity).toBeCloseTo(focusOpacity(tb1, true))
    expect(tube2.userData.f).toBeCloseTo(focusOpacity(tb2, false) / tb2) // dashed: its opacity is the pulse's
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
    expect(tube1.opacity).toBeCloseTo(tb1)
    expect(p1.opacity).toBeCloseTo(pb1)
    expect(p2.opacity).toBeCloseTo(pb2)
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
  /**
   * The searches run since the last count: each search measures a ball round each line's path (Sphere.setFromPoints);
   * nothing else on a framing's path does (a kept look's check and the ends' balls use Box3), so a call counts one.
   */
  const searches = (): { count: () => number } => {
    const spy = vi.spyOn(THREE.Sphere.prototype, 'setFromPoints')
    let from = 0
    return { count: () => { const n = spy.mock.calls.length - from; from = spy.mock.calls.length; return n } }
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
  /**
   * The angle between two unit directions in degrees, as atan2(|a x b|, a . b): true down to rounding. acos of the dot
   * cannot tell anything under 8.5e-7 degrees from 0 (the dot one ULP under 1), so a bound near it there means "at most
   * a ULP or two", not the angle.
   */
  const sightAngle = (a: V, b: V): number => {
    const c: V = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
    return (Math.atan2(Math.hypot(c[0], c[1], c[2]), a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) * 180) / Math.PI
  }

  it('sightAngle measures a small angle between two directions within 1e-9 degrees of it', () => {
    const a: V = [2 / 7, 3 / 7, 6 / 7]
    const k: V = [3 / Math.sqrt(13), -2 / Math.sqrt(13), 0] // at right angles to a
    const ka: V = [k[1] * a[2] - k[2] * a[1], k[2] * a[0] - k[0] * a[2], k[0] * a[1] - k[1] * a[0]]
    for (const deg of [0, 1e-7, 5e-7, 1e-6, 2e-6, 0.5, 3]) {
      const t = (deg * Math.PI) / 180
      const b: V = [0, 1, 2].map((i) => a[i] * Math.cos(t) + ka[i] * Math.sin(t)) as V // a turned by t about k
      expect(Math.abs(sightAngle(a, b) - deg), `${deg} degrees`).toBeLessThan(1e-9)
      expect(Math.abs(sightAngle(b, a) - deg), `${deg} degrees, the other way`).toBeLessThan(1e-9)
    }
  })
  /**
   * The most steps a line's search takes: one measuring the world, then one per look tried: two sides x LINE_LIFTS (4)
   * x LINE_BACKS (3), then LINE_WIDE_LIFTS (5) x LINE_TURNS (6) x at most LINE_BACK_MOST (8) back-offs. Each slice
   * runs at least one step however SEARCH_SLICE_MS falls, so a search ends within SEARCH_STEPS_MOST + 1 slices.
   */
  const SEARCH_STEPS_MOST = 1 + 2 * 4 * 3 + 5 * 6 * 8
  /** Runs the search's slices, one zero timer each, to the end; throws past SEARCH_STEPS_MOST + 1 (a search that never ends). */
  const searchDone = (): number => {
    let k = 0
    while (vi.getTimerCount() > 0) {
      if (++k > SEARCH_STEPS_MOST + 1) throw new Error(`the search ran more than ${SEARCH_STEPS_MOST + 1} slices`)
      vi.advanceTimersToNextTimer()
    }
    return k
  }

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

  it('a new layout, an explode or a new framing searches again', async () => {
    const n = searches()
    const { r, resized } = await open()
    n.count()
    r.draw(smallCity(), smallText(), false) // the city laid out again
    resized(700, 600)
    expect(n.count()).toBeGreaterThan(0)
    resized(720, 600)
    expect(n.count()).toBe(0)
    r.setExploded('a')
    resized(740, 600)
    expect(n.count()).toBeGreaterThan(0)
    r.setExploded(null)
    resized(760, 600)
    expect(n.count()).toBeGreaterThan(0)
    await r.frame(['e1'], true)
    expect(n.count()).toBeGreaterThan(0)
    resized(780, 600)
    expect(n.count()).toBe(0)
    r.dispose()
  })

  /** The tower that stands behind the close-up's first look, where a line card grown to 380x420 re-aims the camera: in front of p. */
  const TOWER = (): ReturnType<typeof bldg> => bldg('t', [-5.6, 0, 95.3], { floors: 10, height: 80 })
  /**
   * A line 80 long in a 400x600 view, framed under a short card (380x100) from straight across it at lift 0.7 (the
   * search's first look), with `extra` buildings round it. `before` runs just before the framing (an explode).
   */
  const longLine = async (extra: Array<ReturnType<typeof bldg>>, before?: (r: ThreeRenderer) => void): Promise<ThreeRenderer> => {
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    boxCanvas(r.canvas, 400, 600)
    r.draw({
      districts: [district('d1', [0, 0, 0], 120)],
      buildings: [bldg('p', [-40, 0, 0]), bldg('q', [40, 0, 0]), ...extra],
      conduits: [conduit('e', [-40, 0, 0], [40, 0, 0])],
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

  /**
   * The tower world under a short card in a `w` by `hgt` view the host's ResizeObserver reported, timers faked: the
   * close-up searched at that size, or (`late`) on the 400x600 canvas before the observer's first call, which then
   * reports the size as a drag begins (the size never holds before the divider moves on).
   */
  /** The tower world: the line e from p to q, and the tower t that hides p from where a narrow view re-aims to. */
  const towerWorld = (): SceneModel => ({
    districts: [district('d1', [0, 0, 0], 120)],
    buildings: [bldg('p', [-40, 0, 0]), bldg('q', [40, 0, 0]), TOWER()],
    conduits: [conduit('e', [-40, 0, 0], [40, 0, 0])],
    orbs: [],
  })
  const dragged = async (w: number, hgt: number, late = false): Promise<{ r: ThreeRenderer; resized: (w: number, hgt: number) => void }> => {
    const resized = observe()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const r = createThreeRenderer(h.host, DEFAULT_OPTS)
    canvasOf = r.canvas
    boxCanvas(r.canvas, late ? 400 : w, late ? 600 : hgt)
    r.draw(towerWorld(), smallText(), false)
    settle()
    if (!late) resized(w, hgt)
    look(r, [0, 40, 120], [0, 0, 0])
    r.setCardReserve(380, 100)
    r.setSelected('e')
    await r.frame(['e'], true)
    settle()
    if (late) resized(w, hgt)
    else {
      vi.advanceTimersByTime(BUFFER_SETTLE_MS)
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
        vi.advanceTimersByTime(BUFFER_SETTLE_MS)
        settle()
        expect(n.count()).toBeGreaterThan(0)
        for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at ${w1}x${h1}`).not.toBeNull()
        // A look that holds is not searched again when the size next holds.
        resized(w1 + 2, h1)
        settle()
        vi.advanceTimersByTime(BUFFER_SETTLE_MS)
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
      vi.advanceTimersByTime(BUFFER_SETTLE_MS)
      searchDone() // the search the settle owes runs in the tasks after it
      settle()
      expect(r.motionState().flight.active).toBe(false) // no search still owed, and the camera at rest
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
      vi.advanceTimersByTime(BUFFER_SETTLE_MS)
      searchDone() // the search the settle owes runs in the tasks after it
      settle()
      expect(r.motionState().flight.active).toBe(false) // no search still owed, and the camera at rest
      expect(n.count()).toBeGreaterThan(0)
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at 440x600`).not.toBeNull()
      // A ratio change with no resize pending owes no check: none is armed.
      changes[0]()
      vi.advanceTimersByTime(BUFFER_SETTLE_MS)
      settle()
      expect(n.count()).toBe(0)
    } finally {
      r.dispose()
      vi.useRealTimers()
      vi.unstubAllGlobals()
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
      vi.advanceTimersByTime(BUFFER_SETTLE_MS)
      searchDone() // the search the settle owes runs in the tasks after it
      settle()
      expect(r.motionState().flight.active).toBe(false) // no search still owed, and the camera at rest
      expect(n.count()).toBeGreaterThan(0) // the buffer has the size; the look is still checked
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at 440x600`).not.toBeNull()
    } finally {
      r.dispose()
      vi.useRealTimers()
      vi.unstubAllGlobals()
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
      vi.advanceTimersByTime(0) // the check's search runs in the tasks right after the resize's (SEARCH_SLICE_MS)
      settle()
      expect(n.count()).toBeGreaterThan(0)
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at 440x600`).not.toBeNull()
      vi.advanceTimersByTime(BUFFER_SETTLE_MS)
      settle()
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

  // ---- The settle's search, in slices after it (OPENDIFF, sliced search; ruling 2026-12-04 09:31Z) ----
  // Once a drag holds, the settle only checks the kept look: a look that fails there owes a search, which runs in
  // slices of SEARCH_SLICE_MS each, in tasks of their own after the settle's (a zero timer here: jsdom schedules no
  // tasks), so no task of the drag's end carries a whole search. The camera's flight counts as under way while one is
  // owed (an e2e's glideDone waits for it). A resize keeps it (R4, "finish, don't restart"; ruling 2026-12-04 12:51Z):
  // its slices run on at each new size, a settle while it is owed starts no other, and as it lands its look is checked
  // at the size the view has then, as a settle checks a kept look: one that fails there starts exactly one search
  // more. At most one search is ever owed. A panel's change, a new framing or layout, an explode, a pane hidden or the
  // view closed drops it: no step of a dropped search runs after, nor does it move the camera.

  /** Runs the zero timers that carry the search's slices, one task each: how many ran. */
  const drain = (): number => {
    let k = 0
    while (vi.getTimerCount() > 0 && k < 10000) { vi.advanceTimersToNextTimer(); k++ }
    return k
  }
  /** performance.now moves `step` ms each time it is read (the frames' clock with it), 0: it stands still. */
  const clock = (step: number): void => {
    vi.mocked(performance.now).mockImplementation(() => { h.frames.advance(step); return h.frames.now })
  }
  /** The tower world dragged from 800x600 to 440x600, where the re-aimed look hides p, and the settle run alone: a search owed. */
  const owedSearch = async (): Promise<{ r: ThreeRenderer; resized: (w: number, hgt: number) => void; n: { count: () => number } }> => {
    const n = searches()
    const { r, resized } = await dragged(800, 600)
    n.count()
    dragTo440(r, resized)
    vi.advanceTimersToNextTimer() // the settle, and nothing after it
    expect(n.count()).toBe(0) // the settle's task searches nothing: it found the look hides p, and owes the search
    expect(r.motionState().flight.active).toBe(true) // the search owed counts as a flight under way
    return { r, resized, n }
  }
  /** Calls to Object3D.lookAt from here on: each step of a search aims its scout camera (endsHidden); the timers alone draw no frame. */
  const aims = (): { count: () => number } => {
    const spy = vi.spyOn(THREE.Object3D.prototype, 'lookAt')
    const from = spy.mock.calls.length
    return { count: () => spy.mock.calls.length - from }
  }

  it('once a drag holds, the settle searches nothing in its own task: the search runs in the tasks after it, and the flight is under way till it lands', async () => {
    const { r, n } = await owedSearch()
    try {
      expect(drain()).toBeGreaterThan(0)
      expect(n.count()).toBe(1) // one search, after the settle
      expect(r.motionState().flight.active).toBe(true) // the camera now glides to the look it found
      settle()
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at 440x600`).not.toBeNull()
      expect(r.motionState().flight.active).toBe(false)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it(`each slice of the search stops once SEARCH_SLICE_MS has passed, and the slices find the same look however the time falls`, async () => {
    const looks: Array<{ dist: number; dir: V }> = []
    const slices: number[] = []
    // A clock that stands still: one slice runs it all. One over the budget at each read: one step a slice. Half the
    // budget and a little: two steps a slice. Ten times the budget: one step a slice whatever the budget, so the steps
    // counted there pin the others (a budget scaled up keeps their ratio, not their count).
    for (const step of [0, SEARCH_SLICE_MS + 1, SEARCH_SLICE_MS / 2 + 1, SEARCH_SLICE_MS * 10]) {
      const { r } = await owedSearch()
      try {
        clock(step)
        slices.push(drain())
        clock(0)
        settle()
        for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at 440x600 (clock ${step})`).not.toBeNull()
        looks.push(pose(r))
      } finally {
        r.dispose()
        vi.useRealTimers()
      }
    }
    const [still, steps, halves, far] = slices
    expect(still).toBe(1)
    expect(far).toBeGreaterThan(4) // the setup and every look tried: a step each
    expect(steps).toBe(far) // one over SEARCH_SLICE_MS stops a slice after one step, as ten times it does
    expect(halves).toBe(Math.ceil(steps / 2))
    for (const look of looks.slice(1)) {
      expect(Math.abs(look.dist - looks[0].dist)).toBeLessThan(1e-9)
      expect(sightAngle(look.dir, looks[0].dir)).toBeLessThan(1e-6)
    }
  })

  it('a resize while the search is owed keeps it: its slices run on at the new size, it lands there, and the size that holds searches no more', async () => {
    const { r, resized, n } = await owedSearch()
    try {
      clock(SEARCH_SLICE_MS + 1)
      vi.advanceTimersToNextTimer() // two slices: the setup and the first look tried
      vi.advanceTimersToNextTimer()
      clock(0)
      expect(n.count()).toBe(1) // the owed search's setup
      resized(600, 600) // the divider moves on
      expect(r.motionState().flight.active).toBe(true) // the search still owed
      const a = aims()
      vi.advanceTimersToNextTimer() // its next slice: the clock standing still, the rest of it
      expect(a.count()).toBeGreaterThan(0) // it ran on
      expect(vi.getTimerCount()).toBe(1) // it landed: the settle is all that waits
      vi.advanceTimersByTime(BUFFER_SETTLE_MS) // the size holds: the look it found holds there
      expect(drain()).toBe(0) // no search more
      settle()
      expect(n.count()).toBe(0)
      expect(r.motionState().flight.active).toBe(false)
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at 600x600`).not.toBeNull()
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('the view closed while the search is owed drops it: no step of it runs after', async () => {
    const { r } = await owedSearch()
    try {
      r.dispose()
      const n = aims()
      vi.advanceTimersByTime(1000)
      expect(n.count()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('the card closed while the search is owed drops it: no step of it runs after, and the flight is not left under way', async () => {
    const { r } = await owedSearch()
    try {
      r.setCardReserve(0, 0)
      const n = aims()
      vi.advanceTimersByTime(1000)
      expect(n.count()).toBe(0)
      settle()
      expect(r.motionState().flight.active).toBe(false)
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  it('a new layout before the size holds leaves no look kept: the settle owes the whole search, and runs it after its own task', async () => {
    const n = searches()
    const { r, resized } = await dragged(800, 600)
    try {
      n.count()
      dragTo440(r, resized)
      r.setExploded(null) // laid out again: the kept look is dropped
      vi.advanceTimersToNextTimer() // the settle
      expect(n.count()).toBe(0)
      expect(r.motionState().flight.active).toBe(true)
      drain()
      expect(n.count()).toBe(1)
      settle()
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at 440x600`).not.toBeNull()
    } finally {
      r.dispose()
      vi.useRealTimers()
    }
  })

  for (const [what, act] of [
    ['a new framing', async (r: ThreeRenderer) => { await r.frame(['e'], true) }],
    ['a new layout', async (r: ThreeRenderer) => { r.setExploded(null) }],
  ] as const) {
    it(`${what} while the search is owed drops it: no step of it runs after`, async () => {
      const { r } = await owedSearch()
      try {
        await act(r)
        const n = aims()
        vi.advanceTimersByTime(1000)
        expect(n.count()).toBe(0)
      } finally {
        r.dispose()
        vi.useRealTimers()
      }
    })
  }

  describe('where the browser schedules tasks (scheduler.postTask)', () => {
    /** A scheduler whose posted tasks wait in `posted` till run. */
    const scheduler = (): Array<{ fn: () => void; priority: unknown }> => {
      const posted: Array<{ fn: () => void; priority: unknown }> = []
      vi.stubGlobal('scheduler', { postTask: (fn: () => void, o?: { priority?: unknown }) => { posted.push({ fn, priority: o?.priority }); return Promise.resolve() } })
      return posted
    }
    const run = (posted: Array<{ fn: () => void }>): number => {
      let k = 0
      while (posted.length > 0 && k < 10000) { (posted.shift() as { fn: () => void }).fn(); k++ }
      return k
    }

    it('the slices are posted as user-visible tasks, not timers, and find both ends', async () => {
      const posted = scheduler()
      const { r } = await owedSearch()
      try {
        expect(vi.getTimerCount()).toBe(0) // no slice waits on a timer
        expect(posted.map((p) => p.priority)).toEqual(['user-visible'])
        expect(run(posted)).toBeGreaterThan(0)
        settle()
        for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at 440x600`).not.toBeNull()
        expect(r.motionState().flight.active).toBe(false)
      } finally {
        r.dispose()
        vi.useRealTimers()
        vi.unstubAllGlobals()
      }
    })

    it('a resize while the search is owed keeps it there too: its posted slice runs on and lands', async () => {
      const posted = scheduler()
      const { r, resized, n } = await owedSearch()
      try {
        resized(600, 600)
        const a = aims()
        clock(0)
        expect(run(posted)).toBe(1) // the clock standing still: the whole search in its one slice
        expect(a.count()).toBeGreaterThan(0)
        expect(n.count()).toBe(1) // the one owed: no other
        expect(posted).toHaveLength(0)
      } finally {
        r.dispose()
        vi.useRealTimers()
        vi.unstubAllGlobals()
      }
    })

    // ---- R4, "finish, don't restart" (ruling 2026-12-04 12:51Z) ----
    /** Runs the first posted slice alone. */
    const one = (posted: Array<{ fn: () => void }>): void => { (posted.shift() as { fn: () => void }).fn() }
    /** The owed search's first slice run alone, one step: its setup, which measures the world as it stands then. */
    const setUp = (posted: Array<{ fn: () => void }>): void => {
      clock(SEARCH_SLICE_MS + 1)
      one(posted)
      clock(0)
      expect(posted).toHaveLength(1) // its next slice
    }
    const bothEnds = (r: ThreeRenderer, at: string): void => {
      for (const id of ['p', 'q']) expect(r.screenPoint(id), `${id} at ${at}`).not.toBeNull()
    }

    it('a settle while the search is owed starts no other: the one owed runs on and lands', async () => {
      const posted = scheduler()
      const { r, resized, n } = await owedSearch()
      try {
        setUp(posted)
        expect(n.count()).toBe(1)
        resized(440, 600) // the observer reports the size again: a settle armed anew
        vi.advanceTimersByTime(BUFFER_SETTLE_MS) // it fires, the look kept still hiding p
        expect(posted).toHaveLength(1) // the owed search's next slice, and no other search's
        expect(run(posted)).toBe(1) // the rest of it, the clock standing still
        expect(n.count()).toBe(0) // no search but the one owed
        settle()
        expect(r.motionState().flight.active).toBe(false)
        bothEnds(r, '440x600')
      } finally {
        r.dispose()
        vi.useRealTimers()
        vi.unstubAllGlobals()
      }
    })

    it('a resize and a settle while a search is owed with no look kept start no other either', async () => {
      const posted = scheduler()
      const n = searches()
      const { r, resized } = await dragged(800, 600)
      try {
        n.count()
        dragTo440(r, resized)
        r.setExploded(null) // laid out again: the kept look is dropped
        vi.advanceTimersToNextTimer() // the settle: no look kept, the whole search owed
        expect(posted).toHaveLength(1)
        expect(n.count()).toBe(0)
        resized(440, 600) // the observer reports the size again: the camera only re-aimed, a settle armed anew
        expect(n.count()).toBe(0) // the resize searches nothing at once: the camera stays where it is till the owed one lands
        vi.advanceTimersByTime(BUFFER_SETTLE_MS) // the settle fires, still with no look kept
        expect(n.count()).toBe(0)
        expect(posted).toHaveLength(1) // the owed search's slice, and no other search's
        clock(0)
        expect(run(posted)).toBe(1)
        expect(n.count()).toBe(1) // the one owed
        settle()
        expect(r.motionState().flight.active).toBe(false)
        bothEnds(r, '440x600')
      } finally {
        r.dispose()
        vi.useRealTimers()
        vi.unstubAllGlobals()
      }
    })

    it('a landing whose look holds at the size the view has then starts no search more', async () => {
      const posted = scheduler()
      const { r, resized, n } = await owedSearch()
      try {
        setUp(posted)
        resized(600, 600) // the size changes while it is owed
        const a = aims()
        expect(run(posted)).toBe(1) // the rest of it, at 600x600, and its landing
        expect(a.count()).toBeGreaterThan(0)
        expect(n.count()).toBe(1) // its own setup only: the look it found holds where it landed
        expect(posted).toHaveLength(0)
        settle()
        expect(r.motionState().flight.active).toBe(false)
        bothEnds(r, '600x600')
      } finally {
        r.dispose()
        vi.useRealTimers()
        vi.unstubAllGlobals()
      }
    })

    it('after the size changed, a landing whose look fails where the world stands then starts exactly one search more', async () => {
      // p's floors rise far above the view after the search measured the world (an opening building's floors stand
      // elsewhere as it lands than at its setup): the steps go on with the world as measured, and find the look they
      // find with p in place; the landing's check measures it again, finds p out of the view, and searches once more,
      // at the size the view has. What that one finds stands: found at one size, it is not checked again.
      const posted = scheduler()
      const { r, resized, n } = await owedSearch()
      try {
        setUp(posted)
        expect(n.count()).toBe(1)
        resized(600, 600)
        for (const fl of floorsOf(worldOf(sceneOf()), 'p')) (fl.parent as THREE.Object3D).position.y += 5000
        expect(run(posted)).toBe(2) // the rest of the owed search; then the one it starts, whole in one slice
        expect(n.count()).toBe(1) // exactly one search more
        expect(posted).toHaveLength(0)
        settle()
        expect(r.motionState().flight.active).toBe(false)
      } finally {
        r.dispose()
        vi.useRealTimers()
        vi.unstubAllGlobals()
      }
    })

    // p's floors far above the view from the setup on: the search finds no look with p in view (its best, unclear).
    // Found across a size change its steps tried part of the looks at the old size: it searches once more, whole at the
    // size the view has. Found at one size it is the search's own answer there, and stands. (One test each: a test
    // leaves its host at the size it was last given.)
    for (const change of [true, false]) {
      it(change
        ? 'after the size changed, a landing with no look clear of the ends searches exactly once more, at the size the view has'
        : 'at an unchanged size, a landing with no look clear of the ends searches no more, the same size reported again', async () => {
        const posted = scheduler()
        const { r, resized, n } = await owedSearch()
        try {
          for (const fl of floorsOf(worldOf(sceneOf()), 'p')) (fl.parent as THREE.Object3D).position.y += 5000
          setUp(posted)
          expect(n.count()).toBe(1)
          resized(change ? 600 : 440, 600) // the observer reports a new size, or the same one again
          run(posted)
          expect(n.count(), `size changed: ${change}`).toBe(change ? 1 : 0)
          expect(posted).toHaveLength(0)
          settle()
          expect(r.motionState().flight.active).toBe(false)
        } finally {
          r.dispose()
          vi.useRealTimers()
          vi.unstubAllGlobals()
        }
      })
    }

    for (const [what, act] of [
      ['a new framing', async (r: ThreeRenderer) => { await r.frame(['e'], true) }],
      ['a new layout', async (r: ThreeRenderer) => { r.draw(towerWorld(), smallText(), false) }],
      ['a panel\'s change', async (r: ThreeRenderer) => { r.setCardReserve(380, 420) }],
      ['an explode', async (r: ThreeRenderer) => { r.setExploded('p') }],
      ['a pane hidden', async (_r: ThreeRenderer, resized: (w: number, hgt: number) => void) => { resized(1, 1) }],
      ['the view closed', async (r: ThreeRenderer) => { r.dispose() }],
    ] as const) {
      it(`${what} drops a search a resize kept: its posted slice runs no step and posts no other`, async () => {
        const posted = scheduler()
        const { r, resized } = await owedSearch()
        try {
          setUp(posted)
          resized(600, 600) // kept
          clock(SEARCH_SLICE_MS + 1)
          one(posted) // a step at the new size
          clock(0)
          expect(posted).toHaveLength(1) // it ran on, and posted its next slice
          await act(r, resized)
          const a = aims()
          expect(run(posted)).toBe(1) // the dropped search's slice, which stops
          expect(a.count()).toBe(0)
          expect(posted).toHaveLength(0)
        } finally {
          r.dispose()
          vi.useRealTimers()
          vi.unstubAllGlobals()
        }
      })
    }

    it('across a drag of 40 resizes with settles and slices between them, at most one search is ever owed, and the drag ends with both ends in view', async () => {
      // The divider swings round 440 (where the kept look hides p), the size holding at 440 every fourth resize (a
      // settle fires while the search is owed) and a slice of one step running every other resize. A search owed has
      // one slice posted, and one dropped leaves its slice posted till it runs: more than one posted is more than one
      // search started.
      const posted = scheduler()
      const { r, resized } = await owedSearch()
      try {
        let most = posted.length
        for (let k = 0; k < 40; k++) {
          resized(440 + [0, 10, 0, -10][k % 4], 600)
          if (k % 4 === 0) vi.advanceTimersByTime(BUFFER_SETTLE_MS)
          most = Math.max(most, posted.length)
          if (k % 2 === 1 && posted.length > 0) {
            clock(SEARCH_SLICE_MS + 1)
            one(posted)
            clock(0)
          }
          most = Math.max(most, posted.length)
        }
        expect(most).toBe(1)
        resized(440, 600)
        vi.advanceTimersByTime(BUFFER_SETTLE_MS)
        run(posted)
        settle()
        expect(r.motionState().flight.active).toBe(false)
        bothEnds(r, '440x600')
      } finally {
        r.dispose()
        vi.useRealTimers()
        vi.unstubAllGlobals()
      }
    })

    // ---- R5, near picking (approved 2026-12-04): each pick shape tested in its pieces near the sight line ----
    it('R5: an owed search tests the pick tubes in their pieces near each sight line, picks as the full test does, and every frame between its slices finds the ranges put back', async () => {
      const posted = scheduler()
      const { r } = await owedSearch()
      const raycast = THREE.Mesh.prototype.raycast
      const ranged: number[] = []
      const cast = vi.spyOn(THREE.Mesh.prototype, 'raycast').mockImplementation(function (this: THREE.Mesh, rc: THREE.Raycaster, out: THREE.Intersection[]) {
        if (this.geometry.drawRange.count !== Infinity) ranged.push(this.geometry.drawRange.count)
        raycast.call(this, rc, out)
      })
      const render = FakeWebGLRenderer.prototype.render
      const open: number[] = []
      const drawn = vi.spyOn(FakeWebGLRenderer.prototype, 'render').mockImplementation(function (this: FakeWebGLRenderer, scene: THREE.Object3D, camera: THREE.Camera) {
        open.push(rangesOpen())
        render.call(this, scene, camera)
      })
      const calls = nearAudit.calls
      const misses = nearAudit.misses
      nearAudit.check = true
      try {
        // A slice at a time, the clock moving past SEARCH_SLICE_MS at each read (one step a slice), a frame drawn after each.
        clock(SEARCH_SLICE_MS + 1)
        let k = 0
        for (; posted.length > 0 && k < 2000; k++) {
          one(posted)
          r.setHovered(k % 2 === 0 ? 'q' : null)
          h.frames.step()
        }
        clock(0)
        expect(posted).toHaveLength(0)
        expect(k).toBeGreaterThanOrEqual(2) // the search ran in more than one slice, a frame between them
        expect(nearAudit.calls - calls).toBeGreaterThan(0) // its clicks were tested near
        expect(nearAudit.misses - misses).toBe(0) // and each picked what the full test picks
        expect(ranged.length).toBeGreaterThan(0) // a pick shape was tested in pieces
        expect(open.length).toBeGreaterThan(0)
        expect(open.filter((n) => n !== 0)).toEqual([]) // no frame drawn with a range open
        sceneOf().traverse((o) => {
          const m = o as THREE.Mesh
          if (m.isMesh) expect([m.geometry.drawRange.start, m.geometry.drawRange.count], m.name).toEqual([0, Infinity])
        })
        r.setHovered(null)
        settle()
        expect(r.motionState().flight.active).toBe(false)
        bothEnds(r, '440x600')
      } finally {
        nearAudit.check = false
        cast.mockRestore()
        drawn.mockRestore()
        r.dispose()
        vi.useRealTimers()
        vi.unstubAllGlobals()
      }
    })

    it.each([false, true])('R5: a pick shape moved between two slices of an owed search (moved: %s) has its balls taken again before the next slice, and only then', async (moved) => {
      const posted = scheduler()
      const { r } = await owedSearch()
      try {
        setUp(posted) // its setup takes the balls of the world as it stands
        const retakes = nearAudit.retakes
        if (moved) floorsOf(worldOf(sceneOf()), 't')[0].position.x += 0.25 // a tower's floor eases between the slices
        expect(run(posted)).toBe(1) // the rest of it, the clock standing still
        expect(nearAudit.retakes - retakes).toBe(moved ? 1 : 0)
      } finally {
        r.dispose()
        vi.useRealTimers()
        vi.unstubAllGlobals()
      }
    })

    // ---- R6, the stamp in place of the scene's matrices brought up to date at every slice (ruling 2026-12-04 16:14Z) ----
    it('R6: with nothing moved, no slice after the first brings the scene\'s matrices up to date or takes the balls again, a frame drawn between slices', async () => {
      const posted = scheduler()
      const { r } = await owedSearch()
      const updates = vi.spyOn(sceneOf(), 'updateMatrixWorld')
      try {
        setUp(posted)
        const retakes = nearAudit.retakes
        clock(SEARCH_SLICE_MS + 1) // one step a slice
        const perSlice: number[] = []
        for (let k = 0; posted.length > 0 && k < 2000; k++) {
          const before = updates.mock.calls.length
          one(posted)
          if (posted.length > 0) perSlice.push(updates.mock.calls.length - before) // a slice that did not land
          h.frames.step()
        }
        clock(0)
        expect(posted).toHaveLength(0)
        expect(perSlice.length).toBeGreaterThanOrEqual(2) // the search ran on across slices
        expect(perSlice.filter((n) => n !== 0)).toEqual([])
        expect(nearAudit.retakes - retakes).toBe(0)
        settle()
        bothEnds(r, '440x600')
      } finally {
        updates.mockRestore()
        r.dispose()
        vi.useRealTimers()
        vi.unstubAllGlobals()
      }
    })

    it('R6: a floor\'s shape edited between two slices (its position attribute, its matrix unchanged) has its balls taken again before the next slice', async () => {
      const posted = scheduler()
      const { r } = await owedSearch()
      try {
        setUp(posted)
        const retakes = nearAudit.retakes
        const floor = floorsOf(worldOf(sceneOf()), 't')[0]
        const was = floor.matrixWorld.clone()
        const at = floor.geometry.getAttribute('position')
        at.setY(0, at.getY(0) + 0.1)
        at.needsUpdate = true // three's flag for an edited attribute: its version goes up
        expect(run(posted)).toBe(1) // the rest of it, the clock standing still
        expect(nearAudit.retakes - retakes).toBe(1)
        expect(floor.matrixWorld.equals(was)).toBe(true)
      } finally {
        r.dispose()
        vi.useRealTimers()
        vi.unstubAllGlobals()
      }
    })
  })
})
