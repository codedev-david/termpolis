// backdropGeometry (TEST ONLY, the painted check's exclusions, OPENDIFF P): where the backdrop falls on the canvas, as
// three draws it. Real three.js math throughout (no GPU here).
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { backdropOf, layerBox, pointAcross } from '../../../src/renderer/src/world/engine/backdropGeometry'

const W = 800
const H = 600
/** A camera at `pos` looking at `at`, as the renderer's (fov 50, near 0.5, far 3000). */
const cameraAt = (pos: [number, number, number], at: [number, number, number]): THREE.PerspectiveCamera => {
  const c = new THREE.PerspectiveCamera(50, W / H, 0.5, 3000)
  c.position.set(...pos)
  c.lookAt(...at)
  c.updateMatrixWorld()
  return c
}
/** Where Vector3.project puts a world point, in CSS pixels (y down). */
const projected = (c: THREE.PerspectiveCamera, p: THREE.Vector3): [number, number] => {
  const n = p.clone().project(c)
  return [(n.x + 1) / 2 * W, (1 - n.y) / 2 * H]
}
const attr = (pts: number[][]): THREE.BufferAttribute => new THREE.Float32BufferAttribute(pts.flat(), 3)
const ID = new THREE.Matrix4()
const ATT = { size: 1.6, sizeAttenuation: true }
const FIXED = { size: 3, sizeAttenuation: false }

describe('pointAcross: a point as three r160 draws it (gl_PointSize, in CSS pixels)', () => {
  it('attenuated: size times half the CSS height over the distance, at any pixel ratio', () => {
    expect(pointAcross(ATT, H, 1, 10)).toBeCloseTo(1.6 * 300 / 10, 12)
    expect(pointAcross(ATT, H, 2, 40)).toBeCloseTo(1.6 * 300 / 40, 12)
    expect(pointAcross(ATT, H, 1, 10)).toBeCloseTo(4 * pointAcross(ATT, H, 1, 40), 12)
  })
  it('not attenuated: size CSS pixels at any distance and pixel ratio', () => {
    expect(pointAcross(FIXED, H, 1, 10)).toBe(3)
    expect(pointAcross(FIXED, H, 2, 400)).toBe(3)
  })
})

describe('backdropOf', () => {
  const poses: Array<[[number, number, number], [number, number, number]]> = [
    [[0, 80, 120], [0, 0, 0]],
    [[-60, 25, 30], [10, 0, -5]],
    [[5, 300, 1], [0, 0, 0]],
  ]

  it("a point's disc is centred where Vector3.project puts it, for several camera poses", () => {
    const pts = [[0, 0, 0], [12, 3, -7], [-20, 10, 15], [3, -1.3, 9]]
    for (const [pos, at] of poses) {
      const c = cameraAt(pos, at)
      const out = backdropOf(c, [W, H], [W, H], 1)
      out.points(attr(pts), ID, ATT, pts.length)
      expect(out.geometry.discs).toHaveLength(pts.length)
      out.geometry.discs.forEach((d, i) => {
        const [x, y] = projected(c, new THREE.Vector3(...(pts[i] as [number, number, number])))
        expect(d[0]).toBeCloseTo(x, 6)
        expect(d[1]).toBeCloseTo(y, 6)
      })
    }
  })

  it("a point's footprint is the disc round its square (half the diagonal), attenuated with distance or fixed", () => {
    const c = cameraAt([0, 0, 0], [0, 0, -1]) // looking down -z: a point at (0, 0, -d) is d away
    const pts = [[0, 0, -10], [0, 0, -40]]
    for (const [look, ratio] of [[ATT, 1], [ATT, 2], [FIXED, 1], [FIXED, 2]] as const) {
      const out = backdropOf(c, [W, H], [W * ratio, H * ratio], ratio)
      out.points(attr(pts), ID, look, 2)
      const [near, far] = out.geometry.discs
      const side = (d: number): number => (look.sizeAttenuation ? look.size * (H / 2) / d : look.size)
      expect(near[2]).toBeCloseTo((side(10) / 2) * Math.SQRT2, 9)
      expect(far[2]).toBeCloseTo((side(40) / 2) * Math.SQRT2, 9)
      // Not the inscribed disc (half the side): a texture reaching the square's corners would be missed.
      expect(near[2]).toBeGreaterThan(side(10) / 2 + 1e-6)
    }
  })

  it("the point cloud's own matrix places its points (the stars are scaled by fitOverview)", () => {
    const c = cameraAt([0, 50, 100], [0, 0, 0])
    const m = new THREE.Matrix4().makeScale(3, 3, 3)
    const out = backdropOf(c, [W, H], [W, H], 1)
    out.points(attr([[4, 1, -2]]), m, ATT, 1)
    const [x, y] = projected(c, new THREE.Vector3(12, 3, -6))
    expect(out.geometry.discs[0][0]).toBeCloseTo(x, 6)
    expect(out.geometry.discs[0][1]).toBeCloseTo(y, 6)
  })

  it('no footprint for a point behind the camera, on or before the near plane, or past the far plane; only the drawn count', () => {
    const c = cameraAt([0, 0, 0], [0, 0, -1])
    const out = backdropOf(c, [W, H], [W, H], 1)
    out.points(attr([[0, 0, 5], [0, 0, -0.5], [0, 0, -0.3], [0, 0, -3000], [0, 0, -5000], [1, 1, -20], [2, 2, -20]]), ID, ATT, 6)
    expect(out.geometry.discs).toHaveLength(1) // (1, 1, -20); (2, 2, -20) is past the drawn count
    expect(out.geometry.discs[0][0]).toBeCloseTo(projected(c, new THREE.Vector3(1, 1, -20))[0], 6)
  })

  it("a grid segment is drawn to its ends, and one crossing the near plane only from where it crosses; one behind is not drawn", () => {
    const c = cameraAt([0, 0, 0], [0, 0, -1])
    const out = backdropOf(c, [W, H], [W, H], 1)
    out.segments(attr([[-5, -2, -10], [5, -2, -10], [0, -2, 5], [0, -2, -20], [0, 1, 3], [0, 1, 9]]), ID)
    expect(out.geometry.lines).toHaveLength(2)
    const [a, b] = out.geometry.lines
    const pa = projected(c, new THREE.Vector3(-5, -2, -10))
    const pb = projected(c, new THREE.Vector3(5, -2, -10))
    expect([a[0], a[1], a[2], a[3]].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([pa[0], pa[1], pb[0], pb[1]].map((v) => Math.round(v * 1e6) / 1e6))
    // Clipped at the near plane (0.5), a hair inside it (near * (1 + 1e-6), so it projects finite): the near end is
    // there, all finite, and the far end where it projects. Near the near plane a millionth of depth moves the point
    // 0.003 px here, so the expected end is projected at that same depth, not at the plane itself.
    for (const v of b) expect(Number.isFinite(v)).toBe(true)
    const pf = projected(c, new THREE.Vector3(0, -2, -20))
    expect(b[2]).toBeCloseTo(pf[0], 6)
    expect(b[3]).toBeCloseTo(pf[1], 6)
    const atNear = projected(c, new THREE.Vector3(0, -2, -0.5 * (1 + 1e-6)))
    expect(b[0]).toBeCloseTo(atNear[0], 6)
    expect(b[1]).toBeCloseTo(atNear[1], 3)
  })

  it("a layer's box is its 8 corners' screen bounds; through the near plane it may cover anything; wholly behind, nothing", () => {
    const c = cameraAt([0, 0, 0], [0, 0, -1])
    const out = backdropOf(c, [W, H], [W, H], 1)
    const box = new THREE.Box3(new THREE.Vector3(-2, -1, -12), new THREE.Vector3(3, 2, -8))
    out.box(box)
    const xs: number[] = [], ys: number[] = []
    for (let k = 0; k < 8; k++) {
      const [x, y] = projected(c, new THREE.Vector3(k & 1 ? 3 : -2, k & 2 ? 2 : -1, k & 4 ? -8 : -12))
      xs.push(x); ys.push(y)
    }
    expect(out.geometry.boxes[0].map((v) => v.toFixed(6))).toEqual([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map((v) => v.toFixed(6)))
    expect(out.geometry.all).toBe(false)
    out.box(new THREE.Box3(new THREE.Vector3(-1, -1, 2), new THREE.Vector3(1, 1, 4)))
    out.box(new THREE.Box3())
    expect(out.geometry.boxes).toHaveLength(1)
    expect(out.geometry.all).toBe(false)
    out.box(new THREE.Box3(new THREE.Vector3(-1, -1, -4), new THREE.Vector3(1, 1, 4)))
    expect(out.geometry.all).toBe(true)
  })

  it('keeps the canvas and drawing-buffer sizes it was given', () => {
    const out = backdropOf(cameraAt([0, 0, 10], [0, 0, 0]), [W, H], [1200, 900], 1.5)
    expect(out.geometry.css).toEqual([W, H])
    expect(out.geometry.buffer).toEqual([1200, 900])
  })
})

describe('layerBox', () => {
  it('bounds meshes at their world matrices, each instance at its own matrix, and sprites by their scale', () => {
    const root = new THREE.Group()
    root.position.set(100, 0, 0)
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2))
    mesh.position.set(0, 5, 0)
    root.add(mesh)
    const im = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 2)
    im.setMatrixAt(0, new THREE.Matrix4().makeTranslation(-10, 0, 0))
    im.setMatrixAt(1, new THREE.Matrix4().makeTranslation(0, 0, 30))
    root.add(im)
    const sprite = new THREE.Sprite()
    sprite.position.set(0, -20, 0)
    sprite.scale.set(4, 2, 1)
    root.add(sprite)
    const b = layerBox(root)
    const r = 4 * Math.SQRT1_2
    expect(b.min.x).toBeCloseTo(100 - 10.5, 9)
    expect(b.max.x).toBeCloseTo(100 + r, 9)
    expect(b.min.y).toBeCloseTo(-20 - r, 9)
    expect(b.max.y).toBeCloseTo(6, 9)
    expect(b.max.z).toBeCloseTo(30.5, 9)
    expect(b.min.z).toBeCloseTo(-r, 9)
  })

  it('counts only the instances drawn (count), and an empty group is an empty box', () => {
    const im = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 3)
    im.setMatrixAt(0, new THREE.Matrix4())
    im.setMatrixAt(1, new THREE.Matrix4())
    im.setMatrixAt(2, new THREE.Matrix4().makeTranslation(500, 0, 0))
    im.count = 2
    expect(layerBox(im).max.x).toBeCloseTo(0.5, 9)
    expect(layerBox(new THREE.Group()).isEmpty()).toBe(true)
  })
})
