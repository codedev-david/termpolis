// nearRaycast (OPENDIFF R5): a line close-up's search tests each pick shape only in its pieces near the sight line,
// and must pick exactly what the full test (raycaster.intersectObjects) picks. Real three.js raycasting throughout:
// random sight lines over a mixed scene, and the built cases the ruling names (a ray grazing a piece boundary, a hit at
// a ball's surface, a line's threshold hit, grouped, indexed and non-indexed shapes, an instanced mesh, a one-piece
// shape, a sheared parent), the drawRange put back after a throw, and the horizon's fallback.
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  chunksOf, hitsInPieces, nearAudit, PICK_CHUNK, pickNear, pickOf, piecesNear, piecewise, rangesOpen, sameChoice, segmentDist2, stretchOf,
  worldBallsInto, type PickChoice, type PickKinds,
} from '../../../src/renderer/src/world/engine/nearRaycast'
import { seededRandom } from '../../../src/renderer/src/world/engine/seededRandom'

type V = [number, number, number]
const kinds: PickKinds = {
  node: (h) => h.object.userData.node === true,
  edge: (h) => h.object.userData.edge === true,
  touches: (h) => h.object.userData.touch === true,
}
const NODE = { node: true }
const EDGE = { edge: true, touch: false }
const TOUCHED = { edge: true, touch: true }
const mat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })
function mesh(geo: THREE.BufferGeometry, data: object, at: V = [0, 0, 0], m: THREE.Material | THREE.Material[] = mat): THREE.Mesh {
  const o = new THREE.Mesh(geo, m)
  o.position.set(...at)
  Object.assign(o.userData, data)
  return o
}
/** A shape of pieces, each piece one triangle repeated PICK_CHUNK times, given in the world: placed under `parent` (its matrix current). */
function piecesMesh(tris: V[][], data: object, parent?: THREE.Object3D): THREE.Mesh {
  const o = new THREE.Mesh(new THREE.BufferGeometry(), mat)
  Object.assign(o.userData, data)
  if (parent) parent.add(o)
  o.updateMatrixWorld(true)
  const inv = o.matrixWorld.clone().invert()
  const pos: number[] = []
  const index: number[] = []
  tris.forEach((t) => {
    const base = pos.length / 3
    for (const v of t) pos.push(...new THREE.Vector3(...v).applyMatrix4(inv).toArray())
    for (let k = 0; k < PICK_CHUNK; k++) index.push(base, base + 1, base + 2)
  })
  o.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  o.geometry.setIndex(index)
  return o
}
const tube = (pts: V[], r: number): THREE.TubeGeometry => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p))), 48, r, 8)

/** Every object's drawRange as three makes it (the whole shape), and no range left open. */
function rangesBack(objs: THREE.Object3D[]): void {
  for (const o of objs) {
    const g = (o as THREE.Mesh).geometry
    expect([g.drawRange.start, g.drawRange.count]).toEqual([0, Infinity])
  }
  expect(rangesOpen()).toBe(0)
}

interface Shot { near: PickChoice; full: PickChoice; listed: THREE.Object3D[]; parts: number[][]; ray: THREE.Raycaster; reach: number; eye: THREE.Vector3; p: THREE.Vector3 }
/**
 * A click along eye -> p, as a line close-up's search makes it (threeRenderer endsHidden): the pick balls taken
 * (takePickBalls), the shapes with a piece within reach of the segment listed with all their near pieces
 * (pickablesToward), and the near pick (pickNear) beside the full test's of the same shapes. An instanced mesh is
 * always listed (its balls are of one instance's shape): it is tested whole.
 */
function shoot(root: THREE.Object3D, objs: THREE.Object3D[], eye: THREE.Vector3, p: THREE.Vector3, threshold = 1): Shot {
  root.updateMatrixWorld(true)
  const own = objs.map((o) => chunksOf((o as THREE.Mesh).geometry))
  const from = new Int32Array(objs.length + 1)
  own.forEach((c, i) => { from[i + 1] = from[i] + c.length / 4 })
  const balls = new Float64Array(from[objs.length] * 4)
  objs.forEach((o, i) => worldBallsInto(o, own[i], balls, from[i]))
  const reach = 1e-3 * (1 + eye.distanceTo(p))
  const listed: THREE.Object3D[] = []
  const parts: number[][] = []
  objs.forEach((o, i) => {
    const ks = (o as THREE.InstancedMesh).isInstancedMesh ? [0] : piecesNear(balls, from[i], from[i + 1], eye, p, reach, true)
    if (ks) { listed.push(o); parts.push(ks) }
  })
  const ray = new THREE.Raycaster(eye.clone(), p.clone().sub(eye).normalize())
  ray.params.Line = { threshold }
  const near = pickNear(ray, listed, parts, eye, p, reach, kinds)
  const full = pickOf(ray.intersectObjects(listed, false), kinds)
  rangesBack(objs)
  return { near, full, listed, parts, ray, reach, eye, p }
}
/** Whether the near hits were used (the horizon met): their first node hit, and the ray's origin, within reach / 2 of the segment. */
function horizonMet(s: Shot): boolean {
  const node = hitsInPieces(s.ray, s.listed, s.parts).find(kinds.node)
  const room = Math.pow(s.reach / 2, 2)
  const o = s.ray.ray.origin
  return !!node && segmentDist2(s.eye, s.p, o.x, o.y, o.z) <= room && segmentDist2(s.eye, s.p, node.point.x, node.point.y, node.point.z) <= room
}
const said = (c: PickChoice): string => c ? `${c.kind} ${c.hit.object.name} face ${c.hit.faceIndex} at ${c.hit.distance}` : 'nothing'
const hitKey = (h: THREE.Intersection): string => `${h.object.uuid}/${h.faceIndex}/${h.instanceId}/${h.distance}`

afterEach(() => {
  nearAudit.check = false
})

/** A mixed scene: indexed shapes of many pieces, one-piece boxes, a non-indexed sphere, grouped shapes, an instanced mesh, lines' tubes and a grid. */
function city(): { root: THREE.Group; objs: THREE.Object3D[]; nodes: THREE.Mesh[] } {
  const root = new THREE.Group()
  const objs: THREE.Object3D[] = []
  const add = (o: THREE.Object3D, name: string): void => { o.name = name; root.add(o); objs.push(o) }
  add(mesh(new THREE.SphereGeometry(4, 24, 16), NODE, [0, 0, 0]), 'sphere')
  add(mesh(new THREE.BoxGeometry(3, 6, 3), NODE, [8, 3, 2]), 'box')
  add(mesh(new THREE.SphereGeometry(2, 12, 8).toNonIndexed(), NODE, [-8, 2, 4]), 'unindexed')
  add(mesh(new THREE.BoxGeometry(2, 2, 2, 4, 4, 4), NODE, [-6, -3, -2], [mat, mat, mat, mat, mat, mat]), 'grouped-materials')
  add(mesh(new THREE.BoxGeometry(2.5, 2.5, 2.5, 6, 6, 6), NODE, [4, -5, -3]), 'grouped-one-material')
  const slabs = new THREE.InstancedMesh(new THREE.BoxGeometry(1.5, 1.5, 1.5), mat, 3)
  slabs.userData.node = true
  ;[[2, 6, -4], [-3, 5, 3], [6, -2, 6]].forEach((at, i) => slabs.setMatrixAt(i, new THREE.Matrix4().makeTranslation(at[0], at[1], at[2])))
  add(slabs, 'instanced')
  add(mesh(tube([[-12, 1, 0], [0, 7, 1], [12, 1, -1]], 0.8), TOUCHED), 'touched-tube')
  add(mesh(tube([[-10, -6, 6], [0, 2, 5], [10, -6, 4]], 0.8), EDGE), 'tube')
  const grid = mesh(new THREE.PlaneGeometry(20, 20, 12, 12), EDGE, [0, 0, -6])
  grid.rotation.set(0.3, 0.2, 0)
  add(grid, 'grid')
  const nodes = objs.filter((o) => o.userData.node && !(o as THREE.InstancedMesh).isInstancedMesh) as THREE.Mesh[]
  root.updateMatrixWorld(true)
  return { root, objs, nodes }
}
/** A point on a random triangle of `m`, in the world. */
function onSurface(m: THREE.Mesh, rnd: () => number): THREE.Vector3 {
  const g = m.geometry
  const pos = g.getAttribute('position')
  const ix = g.getIndex()
  const tris = (ix ? ix.count : pos.count) / 3
  const t = Math.floor(rnd() * tris)
  const corner = (c: number): THREE.Vector3 => new THREE.Vector3().fromBufferAttribute(pos, ix ? ix.getX(3 * t + c) : 3 * t + c)
  let u = rnd()
  let v = rnd()
  if (u + v > 1) { u = 1 - u; v = 1 - v }
  const a = corner(0)
  return a.clone().add(corner(1).sub(a).multiplyScalar(u)).add(corner(2).sub(a).multiplyScalar(v)).applyMatrix4(m.matrixWorld)
}

describe('nearRaycast: the near pick is the full pick', () => {
  it('on 600 random sight lines over a mixed scene: the same pick, the same hits up to the first node when the near hits are used, and every range put back', () => {
    const { root, objs, nodes } = city()
    const rnd = seededRandom(20261204)
    const calls = nearAudit.calls
    const fallbacks = nearAudit.fallbacks
    let met = 0
    for (let n = 0; n < 600; n++) {
      const dir = new THREE.Vector3(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1).normalize()
      const eye = dir.multiplyScalar(30 + rnd() * 10)
      // Mostly a point on a building's face (as a line end's probe points are), sometimes one in open air.
      const p = rnd() < 0.8 ? onSurface(nodes[Math.floor(rnd() * nodes.length)], rnd) : new THREE.Vector3(rnd() * 20 - 10, rnd() * 20 - 10, rnd() * 20 - 10)
      const s = shoot(root, objs, eye, p)
      expect(sameChoice(s.near, s.full), `line ${n}: near ${said(s.near)}, full ${said(s.full)}`).toBe(true)
      if (!horizonMet(s)) continue
      met++
      const hits = hitsInPieces(s.ray, s.listed, s.parts)
      const node = hits.find(kinds.node) as THREE.Intersection
      const upTo = (hs: THREE.Intersection[]): string[] => hs.filter((h) => h.distance <= node.distance).map(hitKey)
      expect(upTo(hits), `line ${n}: the hits up to the first node`).toEqual(upTo(s.ray.intersectObjects(s.listed, false)))
    }
    expect(nearAudit.calls - calls).toBe(600)
    expect(met).toBeGreaterThan(300) // the near hits are used on most lines (a point on a face)...
    expect(nearAudit.fallbacks - fallbacks).toBe(600 - met) // ...and every other line falls back to the full test
    expect(600 - met).toBeGreaterThan(20) // (some do: a point in open air, with no node hit near it)
  })

  it('with every piece listed, the hits are the full test\'s, in its order', () => {
    const { root, objs } = city()
    const rnd = seededRandom(7)
    root.updateMatrixWorld(true)
    for (let n = 0; n < 100; n++) {
      const eye = new THREE.Vector3(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1).normalize().multiplyScalar(30)
      const ray = new THREE.Raycaster(eye, eye.clone().negate().add(new THREE.Vector3(rnd() * 8 - 4, rnd() * 8 - 4, rnd() * 8 - 4)).normalize())
      const parts = objs.map((o) => Array.from({ length: chunksOf((o as THREE.Mesh).geometry).length / 4 }, (_, k) => k))
      expect(hitsInPieces(ray, objs, parts).map(hitKey), `ray ${n}`).toEqual(ray.intersectObjects(objs, false).map(hitKey))
      rangesBack(objs)
    }
  })

  it('a ray grazing the boundary of two pieces (the edge triangles 12k + 11 and 12k + 12 share)', () => {
    const root = new THREE.Group()
    const plane = mesh(new THREE.PlaneGeometry(10, 10, 10, 10), NODE, [0, 0, 0])
    root.add(plane)
    const before = mesh(tube([[-8, 0.2, 6], [0, 0.1, 3], [8, 0.2, 6]], 0.5), EDGE)
    root.add(before)
    root.updateMatrixWorld(true)
    const ix = plane.geometry.getIndex() as THREE.BufferAttribute
    const pos = plane.geometry.getAttribute('position')
    let shared: number[] = []
    let k = 0
    for (; 3 * (12 * k + 13) <= ix.count; k++) {
      const a = [0, 1, 2].map((c) => ix.getX(3 * (12 * k + 11) + c))
      const b = [0, 1, 2].map((c) => ix.getX(3 * (12 * k + 12) + c))
      shared = a.filter((v) => b.includes(v))
      if (shared.length === 2) break
    }
    expect(shared).toHaveLength(2)
    const p = new THREE.Vector3().fromBufferAttribute(pos, shared[0]).add(new THREE.Vector3().fromBufferAttribute(pos, shared[1])).multiplyScalar(0.5)
    for (const eye of [new THREE.Vector3(3, 2, 20), new THREE.Vector3(-6, -1, 9), p.clone().add(new THREE.Vector3(0, 0, 15))]) {
      const s = shoot(root, [plane, before], eye, p)
      expect(s.parts[s.listed.indexOf(plane)]).toEqual(expect.arrayContaining([k, k + 1])) // both pieces the edge bounds
      expect(sameChoice(s.near, s.full), `from ${eye.toArray()}: near ${said(s.near)}, full ${said(s.full)}`).toBe(true)
    }
  })

  it('a hit exactly at a ball\'s surface: the corner of a piece farthest from its ball\'s centre', () => {
    const root = new THREE.Group()
    const ball = mesh(new THREE.SphereGeometry(4, 24, 16), NODE, [1, 2, 3])
    root.add(ball)
    root.updateMatrixWorld(true)
    const own = chunksOf(ball.geometry)
    const ix = ball.geometry.getIndex() as THREE.BufferAttribute
    const pos = ball.geometry.getAttribute('position')
    for (const k of [0, 7, own.length / 4 - 1]) {
      const c = new THREE.Vector3(own[4 * k], own[4 * k + 1], own[4 * k + 2])
      let far = new THREE.Vector3().fromBufferAttribute(pos, ix.getX(3 * PICK_CHUNK * k)) // (a corner of the piece, not the origin)
      for (let e = 3 * PICK_CHUNK * k; e < Math.min(ix.count, 3 * PICK_CHUNK * (k + 1)); e++) {
        const v = new THREE.Vector3().fromBufferAttribute(pos, ix.getX(e))
        if (v.distanceTo(c) > far.distanceTo(c)) far = v
      }
      expect(far.distanceTo(c)).toBeCloseTo(own[4 * k + 3], 6)
      const p = far.clone().applyMatrix4(ball.matrixWorld)
      const eye = p.clone().sub(new THREE.Vector3(1, 2, 3)).multiplyScalar(5).add(new THREE.Vector3(1, 2, 3)) // straight out from the sphere's centre
      const s = shoot(root, [ball], eye, p)
      expect(sameChoice(s.near, s.full), `piece ${k}: near ${said(s.near)}, full ${said(s.full)}`).toBe(true)
      expect(s.full?.kind).toBe('node')
    }
  })

  it('a line hit within the raycaster\'s threshold, outside its pieces\' balls: a line is tested whole', () => {
    // An indexed set of segments in three pieces: piece 0 passes 2.5 from the ray (its ball near the sight line, no
    // hit), pieces 1 and 2 pass 1.5 from it at z 10 (a hit within the threshold 2, their balls far from the sight line).
    const pts = [2.5, -5, 5, 2.5, 5, 5, -0.5, 1.5, 10, 0.5, 1.5, 10]
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
    const index: number[] = []
    for (let k = 0; k < 3; k++) for (let s = 0; s < 18; s++) index.push(k === 0 ? 0 : 2, k === 0 ? 1 : 3)
    geo.setIndex(index)
    const line = new THREE.LineSegments(geo, new THREE.LineBasicMaterial())
    Object.assign(line.userData, TOUCHED)
    expect(chunksOf(geo).length / 4).toBe(3)
    expect(piecewise(line)).toBe(false)
    const box = mesh(new THREE.BoxGeometry(2, 2, 2), NODE, [0, 0, 20])
    const root = new THREE.Group()
    root.add(line, box)
    const s = shoot(root, [line, box], new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 20), 2)
    expect(s.parts[s.listed.indexOf(line)]).toEqual([0]) // only piece 0 is near the sight line
    expect(s.full?.kind).toBe('edge') // the line at z 10, 1.5 off the ray: in front of the box (z 19), and touched
    expect(sameChoice(s.near, s.full), `near ${said(s.near)}, full ${said(s.full)}`).toBe(true)
  })

  it('grouped shapes, a shape with no index, an instanced mesh and a one-piece box are tested whole', () => {
    const grouped = mesh(new THREE.BoxGeometry(2, 2, 2, 4, 4, 4), NODE, [0, 0, 0], [mat, mat, mat, mat, mat, mat])
    const unindexed = mesh(new THREE.SphereGeometry(2, 12, 8).toNonIndexed(), NODE)
    const slabs = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1, 4, 4, 4), mat, 2)
    const one = mesh(new THREE.BoxGeometry(1, 1, 1), NODE)
    const many = mesh(new THREE.SphereGeometry(2, 12, 8), NODE)
    expect([grouped, unindexed, slabs, one].map((o) => piecewise(o))).toEqual([false, false, false, false])
    expect(chunksOf(one.geometry)).toHaveLength(4)
    expect(chunksOf(unindexed.geometry)).toHaveLength(4)
    expect(piecewise(many)).toBe(true)
    // Nor a shape drawn in part, a morphed one, or a skinned one.
    const part = mesh(new THREE.SphereGeometry(2, 12, 8), NODE)
    part.geometry.setDrawRange(0, 36)
    const morphed = mesh(new THREE.SphereGeometry(2, 12, 8), NODE)
    morphed.geometry.morphAttributes.position = [morphed.geometry.getAttribute('position').clone()]
    const skinned = new THREE.SkinnedMesh(new THREE.SphereGeometry(2, 12, 8), mat)
    expect([part, morphed, skinned].map((o) => piecewise(o))).toEqual([false, false, false])
    // Each, on its own, picked along sight lines through it: the same as the full test.
    const rnd = seededRandom(31)
    for (const o of [grouped, unindexed, slabs, one, many]) {
      if ((o as THREE.InstancedMesh).isInstancedMesh) {
        o.userData.node = true
        ;(o as THREE.InstancedMesh).setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, 0))
        ;(o as THREE.InstancedMesh).setMatrixAt(1, new THREE.Matrix4().makeTranslation(3, 0, 0))
      }
      const root = new THREE.Group()
      root.add(o)
      root.updateMatrixWorld(true)
      for (let n = 0; n < 40; n++) {
        const p = new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5)
        const eye = new THREE.Vector3(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1).normalize().multiplyScalar(12)
        const s = shoot(root, [o], eye, p)
        expect(sameChoice(s.near, s.full), `${o.type} ${n}: near ${said(s.near)}, full ${said(s.full)}`).toBe(true)
      }
    }
  })

  it('a node seen past the near pieces falls back to the full test: a line beyond the point, in front of the node, still wins', () => {
    // The sight line runs from the origin to p at z 3. The line's piece 0 lies beside it (near, no hit); its piece 1
    // crosses the ray at z 3.5, beyond p, its ball too small to reach the segment. The node's face is at z 5: further
    // than reach / 2 from the segment, so the near hits are not used, and the full test finds the line in front.
    const root = new THREE.Group()
    const line = piecesMesh([
      [[0.05, -1, 1], [1, -1, 1], [0.05, 1, 1]],
      [[-0.2, -0.2, 3.5], [0.4, -0.2, 3.5], [-0.2, 0.4, 3.5]],
    ], TOUCHED, root)
    const node = mesh(new THREE.BoxGeometry(8, 8, 8), NODE, [0, 0, 9])
    root.add(node)
    const fallbacks = nearAudit.fallbacks
    const s = shoot(root, [line, node], new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 3))
    expect(s.parts[s.listed.indexOf(line)]).toEqual([0])
    expect(s.listed).toContain(node)
    expect(horizonMet(s)).toBe(false)
    expect(nearAudit.fallbacks - fallbacks).toBe(1)
    expect(s.full?.kind).toBe('edge')
    expect(sameChoice(s.near, s.full), `near ${said(s.near)}, full ${said(s.full)}`).toBe(true)
  })

  it('under a sheared parent the balls still hold their pieces (stretchOf, not the longest axis)', () => {
    // A parent scaled 4 along x, its child turned 45 degrees: the child's matrix stretches lengths by up to 4, though
    // its longest column is only 2.9 long. The line's piece 1 is a band at z 5 across the ray, 8 long in the world:
    // its ball's centre is 3.5 off the sight line, inside the 4.0 it reaches, outside the 2.9 the longest column gives.
    const root = new THREE.Group()
    const parent = new THREE.Group()
    parent.scale.set(4, 1, 1)
    root.add(parent)
    const turn = new THREE.Group()
    turn.rotation.z = Math.PI / 4
    parent.add(turn)
    root.updateMatrixWorld(true)
    const band: V[][] = [[[3.5 - 4, -0.1, 5], [3.5 + 4, -0.1, 5], [3.5 + 4, 0.1, 5]], [[3.5 - 4, -0.1, 5], [3.5 + 4, 0.1, 5], [3.5 - 4, 0.1, 5]]]
    const line = piecesMesh([[[0.05, -1, 2], [1, -1, 2], [0.05, 1, 2]], ...band], TOUCHED, turn)
    const node = mesh(new THREE.BoxGeometry(2, 2, 2), NODE, [0, 0, 10.5])
    root.add(node)
    root.updateMatrixWorld(true)
    const m = line.matrixWorld
    expect(stretchOf(m)).toBeCloseTo(4, 6)
    expect(m.getMaxScaleOnAxis()).toBeLessThan(3)
    const own = chunksOf(line.geometry)
    const centre = new THREE.Vector3(own[4], own[5], own[6]).applyMatrix4(m)
    const off = Math.hypot(centre.x, centre.y)
    const reach = 1e-3 * 11
    expect(off).toBeGreaterThan(own[7] * m.getMaxScaleOnAxis() + reach) // the longest column would leave piece 1 out
    expect(off).toBeLessThanOrEqual(own[7] * stretchOf(m) + reach)
    const s = shoot(root, [line, node], new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 10))
    expect(s.parts[s.listed.indexOf(line)]).toEqual([0, 1, 2])
    expect(horizonMet(s)).toBe(true)
    expect(s.full?.kind).toBe('edge') // the band at z 5, in front of the node (z 9.5), touched
    expect(sameChoice(s.near, s.full), `near ${said(s.near)}, full ${said(s.full)}`).toBe(true)
  })
})

describe('nearRaycast: pieces, balls and ranges', () => {
  it('piecesNear lists every piece whose ball comes within reach, rising (all), or the first one only', () => {
    const rnd = seededRandom(99)
    const balls = new Float64Array(4 * 40)
    for (let j = 0; j < balls.length; j += 4) balls.set([rnd() * 20 - 10, rnd() * 20 - 10, rnd() * 20 - 10, rnd() * 3], j)
    let some = 0
    for (let n = 0; n < 1500; n++) { // (1500 seeded sight lines: 78 of them near more than one piece)
      const a = new THREE.Vector3(rnd() * 30 - 15, rnd() * 30 - 15, rnd() * 30 - 15)
      const b = new THREE.Vector3(rnd() * 30 - 15, rnd() * 30 - 15, rnd() * 30 - 15)
      const reach = rnd()
      const from = Math.floor(rnd() * 10)
      const to = from + Math.floor(rnd() * 30)
      const want: number[] = []
      for (let k = 0; k < to - from; k++) {
        const j = (from + k) * 4
        if (segmentDist2(a, b, balls[j], balls[j + 1], balls[j + 2]) <= Math.pow(balls[j + 3] + reach, 2)) want.push(k)
      }
      if (want.length > 1) some++
      expect(piecesNear(balls, from, to, a, b, reach, true), `segment ${n}`).toEqual(want.length ? want : null)
      expect(piecesNear(balls, from, to, a, b, reach, false), `segment ${n}, the first`).toEqual(want.length ? want.slice(0, 1) : null)
    }
    expect(some).toBeGreaterThan(50)
    // A segment of no length: the distance to its one point.
    const a = new THREE.Vector3(1, 2, 3)
    expect(segmentDist2(a, a.clone(), 4, 6, 3)).toBe(25)
  })

  it('stretchOf is the longest axis under a turn and a scale, and more than it under a shear', () => {
    const m = new THREE.Matrix4().compose(new THREE.Vector3(1, 2, 3), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, -1.1, 2.3)), new THREE.Vector3(2, 0.5, 3))
    expect(stretchOf(m)).toBeCloseTo(m.getMaxScaleOnAxis(), 9)
    const shear = new THREE.Matrix4().makeScale(4, 1, 1).multiply(new THREE.Matrix4().makeRotationZ(Math.PI / 4))
    expect(stretchOf(shear)).toBeGreaterThan(shear.getMaxScaleOnAxis() + 1)
    // No length is stretched by more than it.
    const rnd = seededRandom(5)
    for (let n = 0; n < 50; n++) {
      const v = new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize()
      const e = shear.elements
      const w = new THREE.Vector3(e[0] * v.x + e[4] * v.y + e[8] * v.z, e[1] * v.x + e[5] * v.y + e[9] * v.z, e[2] * v.x + e[6] * v.y + e[10] * v.z)
      expect(w.length()).toBeLessThanOrEqual(stretchOf(shear) + 1e-9)
    }
  })

  it('a shape\'s drawRange is the whole shape again after a test in pieces, and after one that throws', () => {
    const sphere = mesh(new THREE.SphereGeometry(4, 24, 16), NODE)
    sphere.updateMatrixWorld(true)
    const ray = new THREE.Raycaster(new THREE.Vector3(0, 0, 20), new THREE.Vector3(0, 0, -1))
    expect(piecewise(sphere)).toBe(true)
    const seen: Array<[number, number, number]> = []
    const raycast = sphere.raycast.bind(sphere)
    sphere.raycast = (rc, out): void => { seen.push([sphere.geometry.drawRange.start, sphere.geometry.drawRange.count, rangesOpen()]); raycast(rc, out) }
    hitsInPieces(ray, [sphere], [[1, 2, 3, 7, 9, 10]])
    const span = 3 * PICK_CHUNK
    expect(seen).toEqual([[span, 3 * span, 1], [7 * span, span, 1], [9 * span, 2 * span, 1]]) // each run of adjacent pieces at once
    rangesBack([sphere])
    sphere.raycast = (): void => { throw new Error('boom') }
    expect(() => hitsInPieces(ray, [sphere], [[2, 5]])).toThrow('boom')
    rangesBack([sphere])
    // A shape not listed in pieces is tested whole, its range untouched.
    seen.length = 0
    sphere.raycast = (rc, out): void => { seen.push([sphere.geometry.drawRange.start, sphere.geometry.drawRange.count, rangesOpen()]); raycast(rc, out) }
    hitsInPieces(ray, [sphere], [null])
    expect(seen).toEqual([[0, Infinity, 0]])
  })

  it('a shape on a layer the raycaster does not test is passed over', () => {
    const sphere = mesh(new THREE.SphereGeometry(4, 24, 16), NODE)
    sphere.layers.set(3)
    sphere.updateMatrixWorld(true)
    const ray = new THREE.Raycaster(new THREE.Vector3(0, 0, 20), new THREE.Vector3(0, 0, -1))
    expect(hitsInPieces(ray, [sphere], [[0, 1, 2]])).toEqual([])
    expect(ray.intersectObjects([sphere], false)).toEqual([])
  })

  it('sameChoice: two picks are the same only with the same kind and hit', () => {
    const o = new THREE.Object3D()
    const hit = (distance: number): THREE.Intersection => ({ distance, point: new THREE.Vector3(), object: o, faceIndex: 1 })
    const node: PickChoice = { kind: 'node', hit: hit(2) }
    expect(sameChoice(null, null)).toBe(true)
    expect(sameChoice(node, null)).toBe(false)
    expect(sameChoice(null, node)).toBe(false)
    expect(sameChoice(node, { kind: 'node', hit: hit(2) })).toBe(true)
    expect(sameChoice(node, { kind: 'edge', hit: hit(2) })).toBe(false)
    expect(sameChoice(node, { kind: 'node', hit: hit(3) })).toBe(false)
  })

  it('the audit counts a near pick the full test picks otherwise (check on)', () => {
    // Listed in the wrong pieces on purpose: the near hits miss the edge in front, and the check counts it.
    const root = new THREE.Group()
    const line = piecesMesh([[[5, 5, 1], [6, 5, 1], [5, 6, 1]], [[-0.2, -0.2, 2], [0.4, -0.2, 2], [-0.2, 0.4, 2]]], TOUCHED, root)
    const node = mesh(new THREE.BoxGeometry(2, 2, 2), NODE, [0, 0, 6])
    root.add(node)
    root.updateMatrixWorld(true)
    const ray = new THREE.Raycaster(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 1))
    nearAudit.check = true
    const misses = nearAudit.misses
    const pick = pickNear(ray, [line, node], [[0], [0]], new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 6), 1e-3 * 7, kinds)
    expect(pick?.kind).toBe('node')
    expect(nearAudit.misses - misses).toBe(1)
    nearAudit.check = false
    expect(pickNear(ray, [line, node], [[0], [0]], new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 6), 1e-3 * 7, kinds)?.kind).toBe('node')
    expect(nearAudit.misses - misses).toBe(1)
  })
})
