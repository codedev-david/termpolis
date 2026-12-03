// TEST ONLY: where a frame's backdrop falls on the canvas, for the painted check's exclusions (OPENDIFF P, look spec
// §5.3 item 4). The world probe reads it (threeRenderer's backdrop()); no product path does. The painted check takes
// its background pixels from what this geometry leaves empty, so every shape here is drawn at least as large as the
// GPU draws it: a pixel it may touch is never taken for background.
import * as THREE from 'three'

/**
 * In the canvas's CSS pixels: the ground grid's lines [x1, y1, x2, y2], the stars' and the dust's points as discs
 * [cx, cy, r], and each layer's screen box [x0, y0, x1, y1]. `all`: a layer reaches past the camera's near plane,
 * so it may cover any pixel. `css` and `buffer`: the canvas's CSS size and its drawing buffer's (a buffer smaller
 * than the page is stretched to it, which spreads each shape: the check's margin).
 */
export interface BackdropGeometry {
  css: [number, number]
  buffer: [number, number]
  lines: Array<[number, number, number, number]>
  discs: Array<[number, number, number]>
  boxes: Array<[number, number, number, number]>
  all: boolean
}

interface Positions { count: number; getX(i: number): number; getY(i: number): number; getZ(i: number): number }
/** What a PointsMaterial draws a point with: read live from the material (fitOverview rescales the stars). */
export interface PointLook { size: number; sizeAttenuation: boolean }

/**
 * A point's footprint on the canvas, in CSS pixels across, as three r160 draws it: gl_PointSize (drawing-buffer pixels)
 * is size * pixelRatio, times scale / -z with scale = the canvas's CSS height / 2 when attenuated (WebGLMaterials'
 * refreshUniformsPoints, points.glsl), and a drawing-buffer pixel is 1 / pixelRatio CSS pixels.
 */
export function pointAcross(look: PointLook, cssHeight: number, pixelRatio: number, z: number): number {
  const buffer = look.size * pixelRatio * (look.sizeAttenuation ? (cssHeight * 0.5) / z : 1)
  return buffer / pixelRatio
}

/** Just inside the near plane, so a point clipped onto it projects to a finite place. */
const NEAR_IN = 1 + 1e-6

/**
 * Collects the backdrop seen by `camera` (its pose as last drawn) on a canvas `css` across and down, its drawing buffer
 * `buffer`. segments() adds line pairs (a GridHelper's), points() a point cloud's points as size-attenuated discs
 * (each the disc circumscribing the square pointAcross() gives), box() a layer.
 */
export function backdropOf(camera: THREE.PerspectiveCamera, css: [number, number], buffer: [number, number], pixelRatio: number): {
  geometry: BackdropGeometry
  segments(pos: Positions, matrixWorld: THREE.Matrix4): void
  points(pos: Positions, matrixWorld: THREE.Matrix4, material: PointLook, count: number): void
  box(box: THREE.Box3): void
} {
  camera.updateMatrixWorld()
  const [w, h] = css
  const near = camera.near
  const far = camera.far
  const geometry: BackdropGeometry = { css: [w, h], buffer: [buffer[0], buffer[1]], lines: [], discs: [], boxes: [], all: false }
  const a = new THREE.Vector3()
  const b = new THREE.Vector3()
  /** World to view space (the camera looks down -z; a point is in front when -z > near). */
  const toView = (v: THREE.Vector3, m: THREE.Matrix4): THREE.Vector3 => v.applyMatrix4(m).applyMatrix4(camera.matrixWorldInverse)
  /** View space to CSS pixels, y down. */
  const toCss = (v: THREE.Vector3): [number, number] => {
    const p = v.clone().applyMatrix4(camera.projectionMatrix)
    return [(p.x + 1) / 2 * w, (1 - p.y) / 2 * h]
  }
  return {
    geometry,
    segments(pos, m) {
      for (let i = 0; i + 1 < pos.count; i += 2) {
        toView(a.set(pos.getX(i), pos.getY(i), pos.getZ(i)), m)
        toView(b.set(pos.getX(i + 1), pos.getY(i + 1), pos.getZ(i + 1)), m)
        const za = -a.z, zb = -b.z
        const edge = near * NEAR_IN
        if (za < edge && zb < edge) continue // behind the near plane: not drawn
        // The part in front of the near plane, as the GPU clips it.
        if (za < edge) a.lerp(b, (edge - za) / (zb - za))
        else if (zb < edge) b.lerp(a, (edge - zb) / (za - zb))
        geometry.lines.push([...toCss(a), ...toCss(b)])
      }
    },
    points(pos, m, look, count) {
      for (let i = 0; i < Math.min(count, pos.count); i++) {
        toView(a.set(pos.getX(i), pos.getY(i), pos.getZ(i)), m)
        const z = -a.z
        if (z <= near || z >= far) continue // clipped by the near or far plane (or behind the camera): not drawn
        // GL rasterizes a point as a SQUARE pointAcross() wide; the round look is the map's alpha, which may reach the
        // square's corners, so the disc is the square's circumscribed circle (half its diagonal).
        geometry.discs.push([...toCss(a), (pointAcross(look, h, pixelRatio, z) / 2) * Math.SQRT2])
      }
    },
    box(box) {
      if (box.isEmpty()) return
      let behind = 0
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
      for (let k = 0; k < 8; k++) {
        a.set(k & 1 ? box.max.x : box.min.x, k & 2 ? box.max.y : box.min.y, k & 4 ? box.max.z : box.min.z).applyMatrix4(camera.matrixWorldInverse)
        if (-a.z <= near) { behind++; continue }
        const [x, y] = toCss(a)
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y)
      }
      if (behind === 8) return // wholly behind the camera: not drawn
      if (behind > 0) { geometry.all = true; return } // through the near plane: it may cover any pixel
      geometry.boxes.push([x0, y0, x1, y1])
    },
  }
}

/**
 * Everything under `root` in world space, invisible parts too: each mesh, line and instanced mesh by its positions
 * (each instance at its matrix), each sprite as the square it turns to face the camera with (its scale's diagonal).
 * Nothing is cached or changed on the objects (an instanced mesh's own boundingBox is not read: it is not kept fresh).
 */
export function layerBox(root: THREE.Object3D): THREE.Box3 {
  root.updateWorldMatrix(true, true)
  const out = new THREE.Box3()
  const local = new THREE.Box3()
  const m = new THREE.Matrix4()
  const c = new THREE.Vector3()
  const s = new THREE.Vector3()
  root.traverse((o) => {
    if ((o as THREE.Sprite).isSprite) {
      o.getWorldPosition(c)
      o.getWorldScale(s)
      const r = Math.max(Math.abs(s.x), Math.abs(s.y)) * Math.SQRT1_2
      out.union(new THREE.Box3(c.clone().subScalar(r), c.clone().addScalar(r)))
      return
    }
    const pos = ((o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined)?.getAttribute?.('position')
    if (!pos || pos.count === 0) return
    local.setFromBufferAttribute(pos as THREE.BufferAttribute)
    if ((o as THREE.InstancedMesh).isInstancedMesh) {
      const im = o as THREE.InstancedMesh
      for (let i = 0; i < im.count; i++) {
        im.getMatrixAt(i, m)
        out.union(local.clone().applyMatrix4(m.premultiply(im.matrixWorld)))
      }
    } else out.union(local.clone().applyMatrix4(o.matrixWorld))
  })
  return out
}
