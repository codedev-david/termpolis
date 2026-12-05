// pickCapsules: a pick shape's chunk balls come out as THREE.Sphere.setFromPoints gives them, bit for bit (D1), and a
// pick tube's capsules hold its triangles, so a ray they rule out has no hit on the tube as Mesh.raycast finds hits (L7).
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  CAPSULE_EPS, capsulesMayMeet, capsulesOf, chunkBalls, tubeCapsules, type TubeCapsules,
} from '../../../src/renderer/src/world/engine/pickCapsules'

/** A seeded stream of numbers in [0, 1): the same shapes and rays on every run. */
function stream(seed: number): (a: number, b: number) => number {
  let s = seed >>> 0
  return (a, b) => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0
    return a + (b - a) * (s / 4294967296)
  }
}

/** The balls as the renderer worked them out before (a Vector3 per corner, Sphere.setFromPoints per chunk). */
function setFromPointsBalls(geo: THREE.BufferGeometry, chunk: number): number[] {
  const at = geo.getAttribute('position') as THREE.BufferAttribute
  const ix = geo.getIndex() as THREE.BufferAttribute
  const out: number[] = []
  for (let k = 0; k < Math.ceil(ix.count / 3 / chunk); k++) {
    const pts: THREE.Vector3[] = []
    for (let c = k * chunk * 3; c < Math.min(ix.count, (k + 1) * chunk * 3); c++) pts.push(new THREE.Vector3().fromBufferAttribute(at, ix.getX(c)))
    const s = new THREE.Sphere().setFromPoints(pts)
    out.push(s.center.x, s.center.y, s.center.z, s.radius)
  }
  return out
}

const curveOf = (R: (a: number, b: number) => number): THREE.QuadraticBezierCurve3 => new THREE.QuadraticBezierCurve3(
  new THREE.Vector3(R(-300, 300), R(0, 80), R(-300, 300)),
  new THREE.Vector3(R(-300, 300), R(0, 120), R(-300, 300)),
  new THREE.Vector3(R(-300, 300), R(0, 80), R(-300, 300)),
)

/** Every number the same, bit for bit (Object.is: -0 is not 0, NaN is NaN). */
function sameBits(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false
  return true
}

describe('chunkBalls (D1)', () => {
  const R = stream(7)
  const shapes: Array<[string, THREE.BufferGeometry]> = []
  for (let i = 0; i < 40; i++) shapes.push([`pick tube ${i}`, new THREE.TubeGeometry(curveOf(R), 24, R(0.1, 3), 5)])
  for (let i = 0; i < 20; i++) shapes.push([`tube ${i}`, new THREE.TubeGeometry(curveOf(R), 1 + Math.floor(R(0, 70)), R(0.01, 5), 2 + Math.floor(R(0, 9)))])
  for (let i = 0; i < 10; i++) shapes.push([`box ${i}`, new THREE.BoxGeometry(R(0.1, 40), R(0.1, 40), R(0.1, 40))])
  for (let i = 0; i < 10; i++) shapes.push([`sphere ${i}`, new THREE.SphereGeometry(R(0.1, 10), 3 + Math.floor(R(0, 20)), 2 + Math.floor(R(0, 14)))])
  for (let i = 0; i < 30; i++) {
    // Corners of every size (1e-6 to 1e6), repeats, a last chunk part full.
    const nv = 3 + Math.floor(R(0, 60))
    const pos = new Float32Array(nv * 3)
    for (let j = 0; j < pos.length; j++) pos[j] = R(-1, 1) * 10 ** R(-6, 6)
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    g.setIndex(Array.from({ length: 3 * (1 + Math.floor(R(0, 80))) }, () => Math.floor(R(0, nv))))
    shapes.push([`fuzz ${i}`, g])
  }

  it.each([12, 1, 5, 1000])('gives each chunk of %i triangles the ball Sphere.setFromPoints gives, bit for bit', (chunk) => {
    let balls = 0
    for (const [name, g] of shapes) {
      const want = setFromPointsBalls(g, chunk)
      const got = chunkBalls(g.getAttribute('position') as THREE.BufferAttribute, g.getIndex() as THREE.BufferAttribute, chunk)
      expect(sameBits(got, want), name).toBe(true)
      balls += want.length / 4
    }
    // At 1000 a chunk, one ball a shape (the last chunk, part full); at 12 and less, most shapes have several.
    expect(balls).toBeGreaterThan(chunk === 1000 ? shapes.length - 1 : 2 * shapes.length)
  })

  it('takes the corners an interleaved attribute holds', () => {
    const g = new THREE.TubeGeometry(curveOf(stream(3)), 24, 0.8, 5)
    const flat = g.getAttribute('position') as THREE.BufferAttribute
    const buf = new THREE.InterleavedBuffer(new Float32Array(flat.count * 4), 4)
    for (let i = 0; i < flat.count; i++) buf.array.set([flat.getX(i), flat.getY(i), flat.getZ(i), 9], i * 4)
    const inter = new THREE.InterleavedBufferAttribute(buf, 3, 0)
    expect(sameBits(chunkBalls(inter, g.getIndex() as THREE.BufferAttribute, 12), setFromPointsBalls(g, 12))).toBe(true)
  })
})

/** Whether each triangle's corners lie within its segment's capsule (THREE.Line3's nearest point, its own rounding). */
function heldIn(g: THREE.TubeGeometry, caps: TubeCapsules): number {
  const at = g.getAttribute('position') as THREE.BufferAttribute
  const ix = g.getIndex() as THREE.BufferAttribute
  const per = g.parameters.radialSegments + 1
  let out = 0
  for (let c = 0; c < ix.count; c += 3) {
    const vs = [ix.getX(c), ix.getX(c + 1), ix.getX(c + 2)]
    const k = Math.min(Math.floor(Math.min(...vs) / per), g.parameters.tubularSegments - 1)
    const seg = new THREE.Line3(new THREE.Vector3().fromArray(caps.centres, k * 3), new THREE.Vector3().fromArray(caps.centres, k * 3 + 3))
    for (const v of vs) {
      const p = new THREE.Vector3().fromBufferAttribute(at, v)
      if (p.distanceTo(seg.closestPointToPoint(p, true, new THREE.Vector3())) > caps.radii[k]) out++
    }
  }
  return out
}

describe('tube capsules (L7)', () => {
  it('hold every corner of every triangle, with room for rounding', () => {
    const R = stream(11)
    for (let i = 0; i < 120; i++) {
      const g = new THREE.TubeGeometry(curveOf(R), 1 + Math.floor(R(0, 40)), R(0.05, 4), 2 + Math.floor(R(0, 7)))
      const caps = tubeCapsules(g) as TubeCapsules
      expect(caps.radii.length).toBe(g.parameters.tubularSegments)
      expect(caps.centres.length).toBe((g.parameters.tubularSegments + 1) * 3)
      expect(heldIn(g, caps), `tube ${i}`).toBe(0)
    }
  })

  it('never rule out a ray that Mesh.raycast finds a hit on (random, grazing and corner rays, moved and scaled tubes)', () => {
    const R = stream(19)
    const raycaster = new THREE.Raycaster()
    const inverse = new THREE.Matrix4()
    const local = new THREE.Ray()
    let hit = 0
    let ruledOut = 0
    for (let i = 0; i < 150; i++) {
      const g = new THREE.TubeGeometry(curveOf(R), 1 + Math.floor(R(0, 40)), R(0.05, 4), 2 + Math.floor(R(0, 7)))
      const caps = capsulesOf(g)
      const at = g.getAttribute('position') as THREE.BufferAttribute
      const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ visible: false }))
      mesh.position.set(R(-50, 50), R(-50, 50), R(-50, 50))
      mesh.rotation.set(R(0, 6), R(0, 6), R(0, 6))
      mesh.scale.setScalar(R(0.2, 3))
      mesh.updateMatrixWorld(true)
      for (let j = 0; j < 240; j++) {
        const from = new THREE.Vector3(R(-600, 600), R(-600, 600), R(-600, 600))
        let dir: THREE.Vector3
        if (j % 4 === 0) dir = new THREE.Vector3(R(-1, 1), R(-1, 1), R(-1, 1)).normalize()
        else {
          // At a corner of the tube, or a hair or a step off one.
          const off = [0, 0, 1e-3, 0.3][j % 4]
          const p = new THREE.Vector3().fromBufferAttribute(at, Math.floor(R(0, at.count))).applyMatrix4(mesh.matrixWorld)
          dir = p.add(new THREE.Vector3(R(-1, 1), R(-1, 1), R(-1, 1)).multiplyScalar(off)).sub(from).normalize()
        }
        raycaster.set(from, dir)
        inverse.copy(mesh.matrixWorld).invert()
        local.copy(raycaster.ray).applyMatrix4(inverse)
        const may = capsulesMayMeet(caps, local)
        const hits = raycaster.intersectObject(mesh, false).length
        if (hits) hit++
        if (!may) ruledOut++
        if (hits && !may) throw new Error(`tube ${i} ray ${j}: a hit was ruled out`)
      }
    }
    expect(hit).toBeGreaterThan(10000) // the rays do meet the tubes
    expect(ruledOut).toBeGreaterThan(5000) // and the capsules do rule rays out
  })

  it('rule out a ray that starts beside the tube and points away from it (the ray has no part behind its origin)', () => {
    const g = new THREE.TubeGeometry(new THREE.LineCurve3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(100, 0, 0)), 10, 1, 6)
    const caps = tubeCapsules(g)
    expect(capsulesMayMeet(caps, new THREE.Ray(new THREE.Vector3(50, 10, 0), new THREE.Vector3(0, 1, 0)))).toBe(false)
    expect(capsulesMayMeet(caps, new THREE.Ray(new THREE.Vector3(50, 10, 0), new THREE.Vector3(0, -1, 0)))).toBe(true)
    // Past an end, pointing on along the tube or back into it.
    expect(capsulesMayMeet(caps, new THREE.Ray(new THREE.Vector3(110, 0, 0), new THREE.Vector3(1, 0, 0)))).toBe(false)
    expect(capsulesMayMeet(caps, new THREE.Ray(new THREE.Vector3(110, 0, 0), new THREE.Vector3(-1, 0, 0)))).toBe(true)
    expect(capsulesMayMeet(caps, new THREE.Ray(new THREE.Vector3(-10, 0, 0), new THREE.Vector3(-1, 0, 0)))).toBe(false)
  })

  it('test a segment nearly along the ray through a ball round it: wide of the ball, ruled out; inside it, kept', () => {
    const g = new THREE.TubeGeometry(new THREE.LineCurve3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(100, 0, 0)), 1, 1, 6)
    const caps = tubeCapsules(g) as TubeCapsules
    // Tilted 1e-4 off the tube (squared sine 1e-8, under CAPSULE_PARALLEL): the ball of radius 1 + 50 round the middle.
    const tilt = new THREE.Vector3(1, 1e-4, 0).normalize()
    expect(capsulesMayMeet(caps, new THREE.Ray(new THREE.Vector3(-20, 3, 0), tilt))).toBe(true) // 3 off: inside the ball
    expect(capsulesMayMeet(caps, new THREE.Ray(new THREE.Vector3(-20, 60, 0), tilt))).toBe(false) // 60 off: wide of it
    // Square across it, 3 off: the capsule alone (radius ~1) rules it out.
    expect(capsulesMayMeet(caps, new THREE.Ray(new THREE.Vector3(50, 3, -20), new THREE.Vector3(0, 0, 1)))).toBe(false)
  })

  it('test a segment of no length (two rings on one centre) through the ball round its one point', () => {
    const g = new THREE.TubeGeometry(new THREE.LineCurve3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(20, 0, 0)), 2, 1, 3)
    const at = g.getAttribute('position') as THREE.BufferAttribute
    const per = 4
    for (let i = 0; i < per; i++) at.setXYZ(per + i, at.getX(i), at.getY(i), at.getZ(i)) // ring 1 onto ring 0
    const caps = tubeCapsules(g) as TubeCapsules
    expect(caps.radii[0]).toBeGreaterThan(0.99)
    expect(caps.radii[0]).toBeLessThan(1.01)
    // Square across the tube at x -0.5: only segment 0's ball (radius ~1 round the origin) can hold it.
    expect(capsulesMayMeet(caps, new THREE.Ray(new THREE.Vector3(-0.5, 0, -20), new THREE.Vector3(0, 0, 1)))).toBe(true)
    expect(capsulesMayMeet(caps, new THREE.Ray(new THREE.Vector3(-1.5, 0, -20), new THREE.Vector3(0, 0, 1)))).toBe(false)
    const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
    const raycaster = new THREE.Raycaster(new THREE.Vector3(-1.5, 0, -20), new THREE.Vector3(0, 0, 1))
    expect(raycaster.intersectObject(mesh, false)).toEqual([])
  })

  it('keep the tube when the test cannot be judged: no capsules, a ray with no direction, a NaN', () => {
    const caps = tubeCapsules(new THREE.TubeGeometry(curveOf(stream(5)), 8, 1, 4))
    const far = new THREE.Vector3(1e4, 1e4, 1e4)
    expect(capsulesMayMeet(null, new THREE.Ray(far, new THREE.Vector3(1, 0, 0)))).toBe(true)
    expect(capsulesMayMeet(caps, new THREE.Ray(far, new THREE.Vector3(0, 0, 0)))).toBe(true)
    expect(capsulesMayMeet(caps, new THREE.Ray(new THREE.Vector3(NaN, 0, 0), new THREE.Vector3(1, 0, 0)))).toBe(true)
    expect(capsulesMayMeet(caps, new THREE.Ray(far, new THREE.Vector3(1, 0, 0)))).toBe(false) // the same far ray, judged
  })

  it('give a shape not laid out as a tube no capsules', () => {
    const tube = (): THREE.TubeGeometry => new THREE.TubeGeometry(curveOf(stream(9)), 8, 1, 4)
    expect(tubeCapsules(new THREE.BoxGeometry(1, 1, 1))).toBeNull() // no tube parameters
    expect(tubeCapsules(tube().toNonIndexed())).toBeNull() // no index
    const noCorners = tube()
    noCorners.deleteAttribute('position')
    expect(tubeCapsules(noCorners)).toBeNull()
    const morph = tube()
    morph.morphAttributes.position = [morph.getAttribute('position') as THREE.BufferAttribute]
    expect(tubeCapsules(morph)).toBeNull()
    const wrongCount = tube()
    ;(wrongCount.parameters as { tubularSegments: number }).tubularSegments = 9
    expect(tubeCapsules(wrongCount)).toBeNull()
    const ragged = tube()
    ragged.setIndex(Array.from((ragged.getIndex() as THREE.BufferAttribute).array).slice(0, -1))
    expect(tubeCapsules(ragged)).toBeNull()
    const reaching = tube()
    const ix = Array.from((reaching.getIndex() as THREE.BufferAttribute).array)
    ix[2] = 5 * 3 // a triangle from ring 0 to ring 3
    reaching.setIndex(ix)
    expect(tubeCapsules(reaching)).toBeNull()
    for (const [tubular, radial] of [[8.5, 4], [0, 4], [8, 0]]) {
      const odd = tube()
      Object.assign(odd.parameters, { tubularSegments: tubular, radialSegments: radial })
      expect(tubeCapsules(odd), `${tubular} x ${radial}`).toBeNull()
    }
    expect(tubeCapsules(tube())).not.toBeNull()
  })

  it('works a shape out once (null as well) and keeps it', () => {
    const g = new THREE.TubeGeometry(curveOf(stream(13)), 8, 1, 4)
    const a = capsulesOf(g)
    expect(capsulesOf(g)).toBe(a)
    const box = new THREE.BoxGeometry(1, 1, 1)
    expect(capsulesOf(box)).toBeNull()
    expect(capsulesOf(box)).toBeNull()
  })

  it('adds room on each radius relative to the sizes in play', () => {
    const g = new THREE.TubeGeometry(new THREE.LineCurve3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(100, 0, 0)), 1, 2, 8)
    const r = (tubeCapsules(g) as TubeCapsules).radii[0]
    // The corners lie 2 from the path (to float32's rounding, ~1e-7); the room is CAPSULE_EPS x (2 + 100), ~1e-5.
    expect(r).toBeGreaterThan(2 + 0.5 * CAPSULE_EPS * 102)
    expect(r).toBeLessThan(2 + 2 * CAPSULE_EPS * 102)
  })
})
