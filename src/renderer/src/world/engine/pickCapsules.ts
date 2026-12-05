/**
 * Two exact shortcuts for a line close-up's test of what stands in front of an end (threeRenderer's endsHidden), the
 * work the view does once a resize holds still (SETTLEFREEZE):
 *
 * - A pick tube's capsules (L7). A TubeGeometry's triangles each join two neighbouring rings of corners. Round the
 *   centres of rings j and j + 1 stands a capsule (every point within r_j of the segment between them) holding the
 *   corners of every triangle between those rings; a capsule is convex, so it holds those triangles whole. A click's
 *   ray that passes further than r_j from every segment meets none of the tube's triangles, so the raycast can leave
 *   the tube out and find exactly the hits it finds with it. Rounding is met with room to spare (CAPSULE_EPS), a
 *   segment nearly along the ray is tested through a ball round it, and a test that cannot be judged keeps the tube.
 * - A pick shape's chunk balls (D1): THREE.Sphere.setFromPoints over each PICK_CHUNK triangles' corners, in three's
 *   own arithmetic and order (Box3.setFromPoints, getCenter, the largest distanceToSquared, its square root), with no
 *   Vector3 per corner. The balls come out the same, bit for bit.
 *
 * Nothing here calls three at run time: the renderer hands it a geometry's attributes and a ray in the shape's own space.
 */
import type { BufferGeometry } from 'three'

/** Room on each capsule's radius and on the test's reach, relative to the sizes in play: far above double rounding (~1e-16). */
export const CAPSULE_EPS = 1e-7
/** Below this squared sine of the angle between the ray and a segment, the segment is tested through a ball round it. */
export const CAPSULE_PARALLEL = 1e-6

/** A pick shape's corners, as three's BufferAttribute and InterleavedBufferAttribute give them. */
export interface Corners { readonly count: number; getX(i: number): number; getY(i: number): number; getZ(i: number): number }
/** A shape's index: each three entries, a triangle's corners. */
export interface Corner3 { readonly count: number; getX(i: number): number }
/** A ray, as THREE.Ray holds it: `direction` of length 1. */
export interface RayLike { readonly origin: { x: number; y: number; z: number }; readonly direction: { x: number; y: number; z: number } }

/** A tube's capsules: ring centres (x, y, z each, rings + 1 of them) and the radius round each segment between two. */
export interface TubeCapsules { readonly centres: Float64Array; readonly radii: Float64Array }

/**
 * The balls round each `chunk` triangles of an indexed shape: [x, y, z, radius] each, as
 * new THREE.Sphere().setFromPoints(corners) gives them for that chunk's corners (Vector3.fromBufferAttribute each).
 */
export function chunkBalls(at: Corners, ix: Corner3, chunk: number): Float64Array {
  const corners = ix.count
  const tris = Math.ceil(corners / 3 / chunk)
  const out = new Float64Array(tris * 4)
  for (let k = 0; k < tris; k++) {
    const from = k * chunk * 3
    const to = Math.min(corners, (k + 1) * chunk * 3)
    // Box3.setFromPoints: makeEmpty (+Infinity / -Infinity), then min.min(p) and max.max(p) corner by corner.
    let x0 = +Infinity
    let y0 = +Infinity
    let z0 = +Infinity
    let x1 = -Infinity
    let y1 = -Infinity
    let z1 = -Infinity
    for (let c = from; c < to; c++) {
      const v = ix.getX(c)
      const x = at.getX(v)
      const y = at.getY(v)
      const z = at.getZ(v)
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); z0 = Math.min(z0, z)
      x1 = Math.max(x1, x); y1 = Math.max(y1, y); z1 = Math.max(z1, z)
    }
    // Box3.getCenter: addVectors(min, max).multiplyScalar(0.5). (Its empty case, the origin, needs a box with no
    // corner; every chunk has one, and a NaN corner leaves min and max NaN, which isEmpty does not call empty.)
    const cx = (x0 + x1) * 0.5
    const cy = (y0 + y1) * 0.5
    const cz = (z0 + z1) * 0.5
    // Sphere.setFromPoints: the largest center.distanceToSquared(corner), from 0, by Math.max; then its square root.
    let most = 0
    for (let c = from; c < to; c++) {
      const v = ix.getX(c)
      const dx = cx - at.getX(v)
      const dy = cy - at.getY(v)
      const dz = cz - at.getZ(v)
      most = Math.max(most, dx * dx + dy * dy + dz * dz)
    }
    out[k * 4] = cx
    out[k * 4 + 1] = cy
    out[k * 4 + 2] = cz
    out[k * 4 + 3] = Math.sqrt(most)
  }
  return out
}

/** The distance from (x, y, z) to some point of the segment a-b: never less than the distance to the segment itself. */
function toSegment(x: number, y: number, z: number, c: Float64Array, a: number): number {
  const ax = c[a], ay = c[a + 1], az = c[a + 2]
  const ex = c[a + 3] - ax, ey = c[a + 4] - ay, ez = c[a + 5] - az
  const e = ex * ex + ey * ey + ez * ez
  const t = e > 0 ? Math.min(1, Math.max(0, ((x - ax) * ex + (y - ay) * ey + (z - az) * ez) / e)) : 0
  return Math.hypot(x - ax - t * ex, y - ay - t * ey, z - az - t * ez)
}

/**
 * A TubeGeometry's capsules (see the file's head), or null for a shape that is not laid out as one (no tube parameters,
 * no index, a corner count that is not (tubularSegments + 1) x (radialSegments + 1), a triangle reaching past the next
 * ring, morph targets): such a shape is never left out of a raycast.
 */
export function tubeCapsules(geo: BufferGeometry): TubeCapsules | null {
  const p = (geo as { parameters?: { tubularSegments?: number; radialSegments?: number } }).parameters
  const at = geo.getAttribute('position') as Corners | undefined
  const ix = geo.getIndex()
  if (!p || !at || !ix || geo.morphAttributes.position !== undefined) return null
  const n = p.tubularSegments as number
  const per = (p.radialSegments as number) + 1
  if (!(Number.isInteger(n) && Number.isInteger(per) && n >= 1 && per >= 2 && at.count === (n + 1) * per && ix.count % 3 === 0)) return null
  // Each ring's centre: the mean of its corners but the last, which closes the ring on the first (any point would do,
  // as the radii are measured from the segments; this one lies on the tube's path, so the capsules fit it closely).
  const centres = new Float64Array((n + 1) * 3)
  for (let j = 0; j <= n; j++) {
    let x = 0, y = 0, z = 0
    for (let i = 0; i < per - 1; i++) {
      x += at.getX(j * per + i)
      y += at.getY(j * per + i)
      z += at.getZ(j * per + i)
    }
    centres[j * 3] = x / (per - 1)
    centres[j * 3 + 1] = y / (per - 1)
    centres[j * 3 + 2] = z / (per - 1)
  }
  // Each triangle into the segment of its lowest ring; its corners set that segment's radius.
  const radii = new Float64Array(n)
  for (let c = 0; c < ix.count; c += 3) {
    const a = ix.getX(c), b = ix.getX(c + 1), d = ix.getX(c + 2)
    const lo = Math.floor(Math.min(a, b, d) / per)
    const hi = Math.floor(Math.max(a, b, d) / per)
    const k = Math.min(lo, n - 1)
    if (hi > k + 1) return null
    for (const v of [a, b, d]) radii[k] = Math.max(radii[k], toSegment(at.getX(v), at.getY(v), at.getZ(v), centres, k * 3))
  }
  // Room for the rounding of the radii themselves: relative to the radius and to how far the segment's ends lie out.
  for (let k = 0; k < n; k++) {
    const far = Math.abs(centres[k * 3]) + Math.abs(centres[k * 3 + 1]) + Math.abs(centres[k * 3 + 2]) +
      Math.abs(centres[k * 3 + 3]) + Math.abs(centres[k * 3 + 4]) + Math.abs(centres[k * 3 + 5])
    radii[k] += CAPSULE_EPS * (radii[k] + far)
  }
  return { centres, radii }
}

/**
 * Whether `ray` (in the tube's own space, as Mesh.raycast turns the pick ray into it) may meet the tube: false only
 * when it passes further than every capsule's radius from that capsule's segment, beyond room for rounding. Then the
 * tube has no hit on that ray. A tube with no capsules (null), a ray with no direction or a reach that cannot be judged
 * (NaN) may meet it.
 */
export function capsulesMayMeet(caps: TubeCapsules | null, ray: RayLike): boolean {
  if (!caps) return true
  const { centres: c, radii } = caps
  const ox = ray.origin.x, oy = ray.origin.y, oz = ray.origin.z
  const dx = ray.direction.x, dy = ray.direction.y, dz = ray.direction.z
  const a = dx * dx + dy * dy + dz * dz
  if (!(a > 0)) return true
  for (let k = 0; k < radii.length; k++) {
    const qx = c[k * 3], qy = c[k * 3 + 1], qz = c[k * 3 + 2]
    const ex = c[k * 3 + 3] - qx, ey = c[k * 3 + 4] - qy, ez = c[k * 3 + 5] - qz
    const rx = ox - qx, ry = oy - qy, rz = oz - qz
    const e = ex * ex + ey * ey + ez * ez
    const b = dx * ex + dy * ey + dz * ez
    const cr = dx * rx + dy * ry + dz * rz
    const f = ex * rx + ey * ry + ez * rz
    const size = 1 + Math.abs(rx) + Math.abs(ry) + Math.abs(rz) + Math.abs(ex) + Math.abs(ey) + Math.abs(ez)
    const denom = a * e - b * b
    if (!(denom > CAPSULE_PARALLEL * a * e)) {
      // Along the ray, or a segment of no length: every point of the segment lies within half its length of its middle,
      // so the ray passing further than that plus the radius from the middle passes wide of the capsule.
      const mx = rx - ex / 2, my = ry - ey / 2, mz = rz - ez / 2
      const s = Math.max(0, -(dx * mx + dy * my + dz * mz) / a)
      const px = mx + s * dx, py = my + s * dy, pz = mz + s * dz
      const reach = radii[k] + Math.sqrt(e) / 2 + CAPSULE_EPS * (size + s)
      if (!(px * px + py * py + pz * pz > reach * reach)) return true
      continue
    }
    // The nearest points of the ray (s >= 0) and the segment (0 <= t <= 1): the unconstrained pair, clamped as for two
    // segments (Ericson, Real-Time Collision Detection 5.1.9) with the ray's far end left open.
    let s = Math.max(0, (b * f - cr * e) / denom)
    let t = (b * s + f) / e
    if (t < 0) {
      t = 0
      s = Math.max(0, -cr / a)
    } else if (t > 1) {
      t = 1
      s = Math.max(0, (b - cr) / a)
    }
    const px = rx + s * dx - t * ex, py = ry + s * dy - t * ey, pz = rz + s * dz - t * ez
    const reach = radii[k] + CAPSULE_EPS * (size + s)
    if (!(px * px + py * py + pz * pz > reach * reach)) return true
  }
  return false
}

const known = new WeakMap<BufferGeometry, TubeCapsules | null>()
/** A shape's capsules (tubeCapsules), worked out once and kept for as long as the shape: a pick shape is never changed. */
export function capsulesOf(geo: BufferGeometry): TubeCapsules | null {
  const had = known.get(geo)
  if (had !== undefined) return had
  const caps = tubeCapsules(geo)
  known.set(geo, caps)
  return caps
}
