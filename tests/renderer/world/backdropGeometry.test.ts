// backdropGeometry (TEST ONLY, the painted check's exclusions, OPENDIFF P): where the backdrop falls on the canvas, as
// three draws it. Real three.js math throughout (no GPU here).
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { backdropOf, drawsItself, eachDrawn, pointAcross } from '../../../src/renderer/src/world/engine/backdropGeometry'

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

/** The screen bounds [x0, y0, x1, y1] of world points, as Vector3.project puts them. */
const boundsOf = (c: THREE.PerspectiveCamera, pts: THREE.Vector3[]): number[] => {
  const xy = pts.map((p) => projected(c, p))
  return [Math.min(...xy.map((q) => q[0])), Math.min(...xy.map((q) => q[1])), Math.max(...xy.map((q) => q[0])), Math.max(...xy.map((q) => q[1]))]
}
const fixed = (v: number[]): string[] => v.map((x) => x.toFixed(6))
/** Every vertex of a geometry in world space at matrix `m`. */
const verticesAt = (g: THREE.BufferGeometry, m: THREE.Matrix4): THREE.Vector3[] => {
  const pos = g.getAttribute('position')
  return Array.from({ length: pos.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(m))
}
/** The layer boxes `root` gives, seen from `c`. */
const layerOf = (c: THREE.PerspectiveCamera, root: THREE.Object3D): ReturnType<typeof backdropOf>['geometry'] => {
  const out = backdropOf(c, [W, H], [W, H], 1)
  out.layer(root)
  return out.geometry
}
/**
 * Where r160's sprite.glsl puts a sprite's corners in CSS pixels: mvPosition (its centre in view space) plus each
 * corner's ((position.xy - (center - 0.5)) * scale) turned by the material's rotation, scale being the world matrix's
 * first two columns' lengths. Written out here from the shader, apart from the code under test.
 */
const spriteCorners = (c: THREE.PerspectiveCamera, s: THREE.Sprite): Array<[number, number]> => {
  s.updateWorldMatrix(true, false)
  const mv = new THREE.Vector3().setFromMatrixPosition(s.matrixWorld).applyMatrix4(c.matrixWorldInverse)
  const e = s.matrixWorld.elements
  const sx = Math.hypot(e[0], e[1], e[2]), sy = Math.hypot(e[4], e[5], e[6])
  const rot = s.material.rotation
  const pos = s.geometry.getAttribute('position')
  return Array.from({ length: pos.count }, (_, i) => {
    const ax = (pos.getX(i) - (s.center.x - 0.5)) * sx, ay = (pos.getY(i) - (s.center.y - 0.5)) * sy
    const v = new THREE.Vector3(mv.x + Math.cos(rot) * ax - Math.sin(rot) * ay, mv.y + Math.sin(rot) * ax + Math.cos(rot) * ay, mv.z).applyMatrix4(c.projectionMatrix)
    return [(v.x + 1) / 2 * W, (1 - v.y) / 2 * H]
  })
}
const inBox = (p: [number, number], b: number[], eps = 1e-6): boolean => p[0] >= b[0] - eps && p[0] <= b[2] + eps && p[1] >= b[1] - eps && p[1] <= b[3] + eps

describe('layer: a box for each object of a layer three r160 draws', () => {
  it('a mesh and a line by their vertices at their world matrices, one box each', () => {
    const c = cameraAt([0, 20, 60], [0, 0, 0])
    const root = new THREE.Group()
    root.position.set(5, 0, 0)
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2))
    mesh.position.set(0, 5, 0)
    mesh.rotation.set(0.3, 0.7, 0)
    const line = new THREE.Line(new THREE.BufferGeometry().setAttribute('position', attr([[-8, 0, 0], [0, 3, -4], [6, -1, 2]])))
    root.add(mesh, line)
    const g = layerOf(c, root)
    root.updateWorldMatrix(true, true)
    expect(g.boxes.map(fixed)).toEqual([boundsOf(c, verticesAt(mesh.geometry, mesh.matrixWorld)), boundsOf(c, verticesAt(line.geometry, line.matrixWorld))].map(fixed))
    expect(g.all).toBe(false)
  })

  it('each drawn instance (below count) at its own matrix, by its local bounds; none past count', () => {
    const c = cameraAt([0, 20, 60], [0, 0, 0])
    const im = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 2, 1), new THREE.MeshBasicMaterial(), 3)
    const at = [new THREE.Matrix4().makeTranslation(-10, 0, 0), new THREE.Matrix4().makeRotationY(0.6).setPosition(4, 1, -6), new THREE.Matrix4().makeTranslation(500, 0, 0)]
    at.forEach((m, i) => im.setMatrixAt(i, m))
    im.count = 2
    im.position.set(0, 3, 0)
    const g = layerOf(c, im)
    im.updateWorldMatrix(true, false)
    const corners = (m: THREE.Matrix4): THREE.Vector3[] => Array.from({ length: 8 }, (_, k) => new THREE.Vector3(k & 1 ? 0.5 : -0.5, k & 2 ? 1 : -1, k & 4 ? 0.5 : -0.5).applyMatrix4(m.clone().premultiply(im.matrixWorld)))
    expect(g.boxes.map(fixed)).toEqual([boundsOf(c, corners(at[0])), boundsOf(c, corners(at[1]))].map(fixed))
  })

  it("a sprite by the square round its centre that holds its corners at any rotation and centre; tight when a corner is on an axis", () => {
    const c = cameraAt([0, 20, 60], [0, 0, 0])
    const s = new THREE.Sprite(new THREE.SpriteMaterial())
    s.position.set(3, -10, 4)
    s.scale.set(4, 2, 1)
    for (const center of [[0.5, 0.5], [0, 0], [1, 0.25]]) {
      s.center.set(center[0], center[1])
      for (let k = 0; k < 12; k++) {
        s.material.rotation = (k / 12) * Math.PI * 2
        const [box] = layerOf(c, s).boxes
        for (const p of spriteCorners(c, s)) expect(inBox(p, box)).toBe(true)
      }
    }
    // Centre (0, 0): the corner (0.5, 0.5) is ((1, 1) * scale) = (4, 2) from the centre; turned onto +x, it is the box's right edge.
    s.center.set(0, 0)
    s.material.rotation = -Math.atan2(2, 4)
    const [box] = layerOf(c, s).boxes
    expect(Math.max(...spriteCorners(c, s).map((p) => p[0]))).toBeCloseTo(box[2], 6)
  })

  it('a sprite whose size is fixed on the screen (not attenuated) may be anywhere that size: it covers all; behind the near plane, nothing', () => {
    const c = cameraAt([0, 0, 0], [0, 0, -1])
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ sizeAttenuation: false }))
    s.position.set(0, 0, -10)
    expect(layerOf(c, s).all).toBe(true)
    const behind = new THREE.Sprite(new THREE.SpriteMaterial())
    behind.position.set(0, 0, 3)
    const g = layerOf(c, behind)
    expect(g.boxes).toHaveLength(0)
    expect(g.all).toBe(false)
  })

  it("points by the point cloud's discs (a PointsMaterial), or all for any other material (sized in its own shader)", () => {
    const c = cameraAt([0, 0, 0], [0, 0, -1])
    const geo = new THREE.BufferGeometry().setAttribute('position', attr([[0, 0, -10], [1, 1, -20]]))
    const g = layerOf(c, new THREE.Points(geo, new THREE.PointsMaterial({ size: 1.6 })))
    expect(g.discs).toHaveLength(2)
    expect(g.discs[1][2]).toBeCloseTo((pointAcross(ATT, H, 1, 20) / 2) * Math.SQRT2, 9)
    expect(g.boxes).toHaveLength(0)
    expect(layerOf(c, new THREE.Points(geo, new THREE.ShaderMaterial())).all).toBe(true)
    expect(layerOf(c, new THREE.Points(geo, [new THREE.PointsMaterial()])).all).toBe(false) // no group: three draws nothing
  })

  it('through the near plane a mesh may cover anything; wholly behind it, or with no vertex, nothing; skinned or morphed, all', () => {
    const c = cameraAt([0, 0, 0], [0, 0, -1])
    const at = (z: number): THREE.Mesh => { const m = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2)); m.position.set(0, 0, z); return m }
    expect(layerOf(c, at(0)).all).toBe(true)
    const behind = layerOf(c, at(5))
    expect([behind.boxes.length, behind.all]).toEqual([0, false])
    const empty = layerOf(c, new THREE.Mesh(new THREE.BufferGeometry()))
    expect([empty.boxes.length, empty.all]).toEqual([0, false])
    const morphed = at(-10)
    morphed.geometry.morphAttributes.position = [morphed.geometry.getAttribute('position').clone()]
    expect(layerOf(c, morphed).all).toBe(true)
    const skinned = new THREE.SkinnedMesh(new THREE.BoxGeometry(2, 2, 2))
    skinned.position.set(0, 0, -10)
    expect(layerOf(c, skinned).all).toBe(true)
    expect(layerOf(c, at(-10)).all).toBe(false) // the control: a plain mesh in front is a box
  })
})

describe("what three r160 draws (projectObject): the layer's boxes skip the rest", () => {
  const c = cameraAt([0, 0, 30], [0, 0, 0])
  const mesh = (x = 0): THREE.Mesh => { const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial()); m.position.x = x; return m }
  const count = (root: THREE.Object3D): number => layerOf(c, root).boxes.length

  it('the control: a visible mesh on the camera\'s layer, with a visible material, is drawn', () => {
    expect(drawsItself(mesh(), c.layers)).toBe(true)
    expect(count(mesh())).toBe(1)
  })

  it('a hidden object is not drawn, and nor is anything under it: a hidden parent hides its visible child (:1288)', () => {
    const hidden = mesh()
    hidden.visible = false
    expect(count(hidden)).toBe(0)
    const parent = new THREE.Group()
    parent.visible = false
    parent.add(mesh(4))
    expect(count(parent)).toBe(0)
    const root = new THREE.Group()
    root.add(parent, mesh(-4))
    expect(layerOf(c, root).boxes.map(fixed)).toEqual(layerOf(c, mesh(-4)).boxes.map(fixed)) // the visible sibling alone
  })

  it("a hidden ancestor of the root hides the root (the render starts at the scene)", () => {
    const scene = new THREE.Group()
    const root = new THREE.Group()
    root.add(mesh())
    scene.add(root)
    expect(count(root)).toBe(1)
    scene.visible = false
    expect(count(root)).toBe(0)
    const seen: THREE.Object3D[] = []
    eachDrawn(root, c.layers, (o) => seen.push(o))
    expect(seen).toHaveLength(0)
  })

  it("the layers test is the object's own: a masked mesh is not drawn, its unmasked child is (:1290)", () => {
    const parent = mesh(-4)
    parent.layers.set(2)
    const child = mesh(8)
    parent.add(child)
    expect(drawsItself(parent, c.layers)).toBe(false)
    expect(drawsItself(child, c.layers)).toBe(true)
    const g = layerOf(c, parent)
    parent.updateWorldMatrix(true, true)
    expect(g.boxes.map(fixed)).toEqual([boundsOf(c, verticesAt(child.geometry, child.matrixWorld))].map(fixed))
    const both = new THREE.Layers()
    both.enableAll()
    expect(drawsItself(parent, both)).toBe(true)
  })

  it('a material that is not visible draws nothing; a sprite too', () => {
    const m = mesh()
    ;(m.material as THREE.Material).visible = false
    expect(count(m)).toBe(0)
    const s = new THREE.Sprite(new THREE.SpriteMaterial())
    expect(count(s)).toBe(1)
    s.material.visible = false
    expect(count(s)).toBe(0)
  })

  it('a material array draws per geometry group whose material is there and visible; with no group, nothing (:1361)', () => {
    const shown = new THREE.MeshBasicMaterial()
    const unseen = new THREE.MeshBasicMaterial({ visible: false })
    const arrayed = (groups: number[]): THREE.Mesh => {
      const g = new THREE.BoxGeometry(1, 1, 1)
      g.clearGroups()
      for (const i of groups) g.addGroup(0, 6, i)
      return new THREE.Mesh(g, [unseen, shown])
    }
    expect(count(arrayed([]))).toBe(0)
    expect(count(arrayed([0]))).toBe(0) // its one material is not visible
    expect(count(arrayed([5]))).toBe(0) // no material at that index
    expect(count(arrayed([0, 5, 1]))).toBe(1)
  })

  it('a group, a light and a bare Object3D draw nothing themselves; their children do', () => {
    for (const o of [new THREE.Group(), new THREE.PointLight(), new THREE.Object3D()]) {
      expect(drawsItself(o, c.layers)).toBe(false)
      o.add(mesh())
      expect(count(o)).toBe(1)
    }
  })
})
