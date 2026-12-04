// Picking along one sight line by testing only the pieces of each shape near it (OPENDIFF R5). A line close-up's
// search asks, for each probe point p of an end, what a click there picks (threeRenderer endsHidden). The shapes it
// tests were already chosen for having a piece near the segment eye-p, yet three's Mesh.raycast then tested every
// triangle of each (about 99% of them pass the shape's bounding-ball test). Here each plain mesh is tested in its
// near pieces only, through geometry.drawRange, set and put back within one synchronous call. The answer is the same
// as the full test's (pickOf): the near hits are the full hits less some, in the same order, and they are used only
// when every hit up to the first node hit is sure to be among them (the horizon); otherwise the full test runs.
import * as THREE from 'three'

/** Triangles a piece holds: piece k is index entries [3 * PICK_CHUNK * k, 3 * PICK_CHUNK * (k + 1)). */
export const PICK_CHUNK = 12
/** A node just behind an edge's fat pick tube, within this much, still wins the click (pickOf). */
export const PICK_NODE_EPS = 1

const chunkBalls = new WeakMap<THREE.BufferGeometry, Float64Array>()
const chunkBall = new THREE.Sphere()
/**
 * Balls round each shape's pieces ([x, y, z, radius] each, in the shape's own space), kept for as long as the shape.
 * A piece's ball is taken over every corner its index entries name (a corner two pieces share counts in both), so it
 * holds each of the piece's triangles (a ball is convex). A shape of one piece, or one with no index, gets its own
 * bounding ball, and is always tested whole.
 */
export function chunksOf(geo: THREE.BufferGeometry): Float64Array {
  const known = chunkBalls.get(geo)
  if (known) return known
  const at = geo.getAttribute('position')
  const ix = geo.getIndex()
  const corners = ix ? ix.count : 0
  const n = ix ? Math.ceil(corners / 3 / PICK_CHUNK) : 1
  if (n === 1) {
    geo.computeBoundingSphere()
    const b = geo.boundingSphere as THREE.Sphere
    const one = new Float64Array([b.center.x, b.center.y, b.center.z, b.radius])
    chunkBalls.set(geo, one)
    return one
  }
  const out = new Float64Array(n * 4)
  const pts: THREE.Vector3[] = []
  for (let k = 0; k < n; k++) {
    pts.length = 0
    for (let c = k * PICK_CHUNK * 3; c < Math.min(corners, (k + 1) * PICK_CHUNK * 3); c++) {
      pts.push(new THREE.Vector3().fromBufferAttribute(at, (ix as THREE.BufferAttribute).getX(c)))
    }
    chunkBall.setFromPoints(pts)
    out.set([chunkBall.center.x, chunkBall.center.y, chunkBall.center.z, chunkBall.radius], k * 4)
  }
  chunkBalls.set(geo, out)
  return out
}

/**
 * How far `m` can stretch a length, at most: the square root of a Gershgorin bound on the largest eigenvalue of the
 * Gram matrix of its 3x3 part. With orthogonal columns (a turn and a scale) that is the longest column, as
 * getMaxScaleOnAxis gives; under a shear the longest column falls short of the true stretch, and this does not.
 */
export function stretchOf(m: THREE.Matrix4): number {
  const e = m.elements
  const aa = e[0] * e[0] + e[1] * e[1] + e[2] * e[2]
  const bb = e[4] * e[4] + e[5] * e[5] + e[6] * e[6]
  const cc = e[8] * e[8] + e[9] * e[9] + e[10] * e[10]
  const ab = Math.abs(e[0] * e[4] + e[1] * e[5] + e[2] * e[6])
  const ac = Math.abs(e[0] * e[8] + e[1] * e[9] + e[2] * e[10])
  const bc = Math.abs(e[4] * e[8] + e[5] * e[9] + e[6] * e[10])
  return Math.sqrt(Math.max(aa + ab + ac, bb + ab + bc, cc + ac + bc))
}

/** Writes `o`'s piece balls (chunksOf) into `into` from slot `at` (4 numbers a ball), in the world as `o` stands now. */
export function worldBallsInto(o: THREE.Object3D, own: Float64Array, into: Float64Array, at: number): void {
  const m = o.matrixWorld.elements
  const grow = stretchOf(o.matrixWorld)
  for (let k = 0, j = at * 4; k < own.length; k += 4, j += 4) {
    const x = own[k], y = own[k + 1], z = own[k + 2]
    into[j] = m[0] * x + m[4] * y + m[8] * z + m[12]
    into[j + 1] = m[1] * x + m[5] * y + m[9] * z + m[13]
    into[j + 2] = m[2] * x + m[6] * y + m[10] * z + m[14]
    into[j + 3] = own[k + 3] * grow
  }
}

/** The square of the distance from (x, y, z) to the segment a-b. */
export function segmentDist2(a: THREE.Vector3, b: THREE.Vector3, x: number, y: number, z: number): number {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z
  const len2 = dx * dx + dy * dy + dz * dz
  const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy + (z - a.z) * dz) / len2)) : 0
  return Math.pow(x - a.x - t * dx, 2) + Math.pow(y - a.y - t * dy, 2) + Math.pow(z - a.z - t * dz, 2)
}

/**
 * The pieces (their numbers, rising) of one shape whose world balls, `balls` slots [from, to), come within `reach` of
 * the segment a-b; with `all` false only the first one found (enough to say the shape is near). Null: none.
 */
export function piecesNear(balls: Float64Array, from: number, to: number, a: THREE.Vector3, b: THREE.Vector3, reach: number, all: boolean): number[] | null {
  let ks: number[] | null = null
  for (let j = from * 4, k = 0; j < to * 4; j += 4, k++) {
    if (segmentDist2(a, b, balls[j], balls[j + 1], balls[j + 2]) > Math.pow(balls[j + 3] + reach, 2)) continue
    if (!ks) ks = []
    ks.push(k)
    if (!all) return ks
  }
  return ks
}

/**
 * Whether `o` may be tested in pieces: a plain mesh with an index, one material (with an array of them three tests
 * each group in turn, Mesh.js:222-223, so pieces tested in turn would give equal-distance hits in another order), no
 * morphed positions (the balls are of the unmorphed shape), the whole shape drawn, and more than one piece. A line or
 * a set of points (hit within raycaster.params' threshold, outside the balls), an instanced mesh and all else are
 * tested whole.
 */
export function piecewise(o: THREE.Object3D): o is THREE.Mesh {
  const m = o as THREE.Mesh & { isInstancedMesh?: boolean; isSkinnedMesh?: boolean }
  if (!m.isMesh || m.isInstancedMesh || m.isSkinnedMesh || Array.isArray(m.material)) return false
  const g = m.geometry
  return g.index !== null && !g.morphAttributes.position && g.drawRange.start === 0 && g.drawRange.count === Infinity && chunksOf(g).length > 4
}

let open = 0
/** How many shapes have a drawRange of a piece set right now: 0 whenever anything else runs (a frame drawn). */
export function rangesOpen(): number {
  return open
}

/**
 * The hits of `raycaster` on `objs`, as raycaster.intersectObjects(objs, false) finds them, except that a shape with
 * a list in `parts` (its pieces, rising) that may be tested in pieces (piecewise) is tested in those pieces only:
 * each run of adjacent ones at once, through its geometry's drawRange (three reads it as it tests, Mesh.js:247-248),
 * put back before this returns, a throw included. The shapes are tested in `objs`' order and each one's pieces
 * rising, then the hits sorted nearest first with a stable sort, as intersectObjects does: the hits are the full
 * test's, less those in pieces left out, in the same order.
 */
export function hitsInPieces(raycaster: THREE.Raycaster, objs: readonly THREE.Object3D[], parts: ReadonlyArray<readonly number[] | null>): THREE.Intersection[] {
  const out: THREE.Intersection[] = []
  objs.forEach((o, i) => {
    if (!o.layers.test(raycaster.layers)) return
    const ks = parts[i]
    if (!ks || !piecewise(o)) {
      o.raycast(raycaster, out)
      return
    }
    const range = o.geometry.drawRange
    const s0 = range.start
    const c0 = range.count
    const span = PICK_CHUNK * 3
    open++
    try {
      for (let a = 0; a < ks.length;) {
        let b = a
        while (b + 1 < ks.length && ks[b + 1] === ks[b] + 1) b++
        range.start = ks[a] * span
        range.count = (ks[b] - ks[a] + 1) * span
        o.raycast(raycaster, out)
        a = b + 1
      }
    } finally {
      range.start = s0; range.count = c0
      open--
    }
  })
  return out.sort((a, b) => a.distance - b.distance)
}

/** How a pick reads its hits (pickOf): which are buildings' or orbs' (nodes), which lines' (edges), and whether a line's tube in front of a node is really touched. */
export interface PickKinds {
  node: (h: THREE.Intersection) => boolean
  edge: (h: THREE.Intersection) => boolean
  touches: (h: THREE.Intersection) => boolean
}
/** What a click with these hits (nearest first) picks: a node, a line, or nothing. */
export type PickChoice = { kind: 'node' | 'edge'; hit: THREE.Intersection } | null
/**
 * The hit a click picks. The nearest wins, except that a node just behind an edge's fat pick tube (within
 * PICK_NODE_EPS) still wins: a conduit runs into the building it ends at, and its tube must not swallow clicks on that
 * building's face. In front of a node, only an edge the ray really touches counts.
 */
export function pickOf(hits: readonly THREE.Intersection[], k: PickKinds): PickChoice {
  const node = hits.find(k.node)
  const edge = hits.find((h) => k.edge(h) && (!node || node.distance <= h.distance || k.touches(h)))
  if (node && (!edge || node.distance <= edge.distance + PICK_NODE_EPS)) return { kind: 'node', hit: node }
  return edge ? { kind: 'edge', hit: edge } : null
}
/** Whether two picks are the same: the same kind, shape, instance, triangle and distance. */
export function sameChoice(a: PickChoice, b: PickChoice): boolean {
  if (!a || !b) return a === b
  return a.kind === b.kind && a.hit.object === b.hit.object && a.hit.instanceId === b.hit.instanceId && a.hit.faceIndex === b.hit.faceIndex && a.hit.distance === b.hit.distance
}

/**
 * Counts for the near picks: `calls` made, `fallbacks` to the full test (the horizon not met), and, while `check` is
 * on (tests), `misses`, near picks that the full test picked otherwise (each near pick is then tested in full too).
 * `retakes`: the pick balls taken again because a shape moved while a search was owed (threeRenderer).
 */
export const nearAudit = { check: false, calls: 0, fallbacks: 0, misses: 0, retakes: 0 }

/**
 * What a click along `raycaster`'s ray picks (pickOf), testing `objs` in the pieces `parts` lists (hitsInPieces),
 * given that every piece within `reach` of the segment a-b is listed (the ray runs from a toward b). The near hits
 * are used only if their first node hit lies, as the ray's origin does, within reach / 2 of that segment: the
 * distance to a segment grows no faster than linearly along a ray and is convex, so every point of the ray up to
 * that hit is within reach / 2 too, and every hit there lies in a listed piece (its ball holds it, with reach / 2 to
 * spare for rounding). The near hits up to the node then are the full hits up to it, in the same order, and so is
 * the pick: an edge in front wins only from there, one behind loses to the node. Otherwise the full test runs.
 */
export function pickNear(raycaster: THREE.Raycaster, objs: THREE.Object3D[], parts: ReadonlyArray<readonly number[] | null>, a: THREE.Vector3, b: THREE.Vector3, reach: number, k: PickKinds): PickChoice {
  nearAudit.calls++
  const hits = hitsInPieces(raycaster, objs, parts)
  const node = hits.find(k.node)
  const o = raycaster.ray.origin
  const room = Math.pow(reach / 2, 2)
  let choice: PickChoice
  if (node && segmentDist2(a, b, o.x, o.y, o.z) <= room && segmentDist2(a, b, node.point.x, node.point.y, node.point.z) <= room) {
    choice = pickOf(hits, k)
  } else {
    nearAudit.fallbacks++
    return pickOf(raycaster.intersectObjects(objs, false), k)
  }
  if (nearAudit.check && !sameChoice(choice, pickOf(raycaster.intersectObjects(objs, false), k))) nearAudit.misses++
  return choice
}
