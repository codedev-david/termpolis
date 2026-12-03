// TEST ONLY: where a frame's backdrop falls on the canvas, for the painted check's exclusions (OPENDIFF P, look spec
// §5.3 item 4). The world probe reads it (threeRenderer's backdrop()); no product path does. The painted check takes
// its background pixels from what this geometry leaves empty, so every shape here is drawn at least as large as the
// GPU draws it: a pixel it may touch is never taken for background.
import * as THREE from 'three'

/**
 * In the canvas's CSS pixels: the ground grid's lines [x1, y1, x2, y2], the stars' and the dust's points as discs
 * [cx, cy, r], and a screen box [x0, y0, x1, y1] for each object of the layers three
 * draws. `all`: an object reaches past the camera's near plane (or is sized in its shader), so it may cover any pixel. `css` and `buffer`: the canvas's CSS size and its drawing buffer's (a buffer smaller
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
 * Collects a backdrop: segments() adds line pairs (a GridHelper's), points() a point cloud's points as size-attenuated
 * discs (each the disc circumscribing the square pointAcross() gives), box() a world-space box, and layer() a box for
 * each object under a root that three draws (each instance of an instanced mesh, each sprite, each mesh or line).
 *
 * What a box leaves out, and what covers it (the painted check reads shot 2, drawn without bloom):
 * - the projected extent: the box itself, from every vertex (a mesh, a line), every corner of each instance's local
 *   bounds at its matrix (an instanced mesh, each instance below its count), or the sprite's turned square (sprite.glsl); no vertex shader here moves a
 *   vertex (the slab's and the box batch's onBeforeCompile, threeRenderer, add varyings and fragment code only);
 * - the line width: WebGL draws GL lines 1 drawing-buffer pixel wide (r160 LineBasicMaterial's linewidth is 1, and
 *   WebGL ignores more), half a pixel either side of the projected line, inside the check's 1.5 drawing-buffer pixels;
 * - the glow: none in shot 2 (setBloom(false) turns the bloom pass off), and the box batch's outline is drawn inside its
 *   own faces (EDGE_BAND, threeRenderer), never past them;
 * - antialiasing: 1 CSS pixel, the margin's other term (world-responsive.spec.ts: 1.5 * css / buffer + 1 CSS px).
 */
export interface BackdropCollector {
  geometry: BackdropGeometry
  segments(pos: Positions, matrixWorld: THREE.Matrix4): void
  points(pos: Positions, matrixWorld: THREE.Matrix4, material: PointLook, count: number): void
  box(box: THREE.Box3): void
  layer(root: THREE.Object3D): void
}

/** The backdrop seen by `camera` (its pose as last drawn) on a canvas `css` across and down, its drawing buffer `buffer`. */
export function backdropOf(camera: THREE.PerspectiveCamera, css: [number, number], buffer: [number, number], pixelRatio: number): BackdropCollector {
  camera.updateMatrixWorld()
  const [w, h] = css
  const near = camera.near
  const far = camera.far
  const geometry: BackdropGeometry = { css: [w, h], buffer: [buffer[0], buffer[1]], lines: [], discs: [], boxes: [], all: false }
  const a = new THREE.Vector3()
  const b = new THREE.Vector3()
  const s = new THREE.Vector3()
  const inst = new THREE.Matrix4()
  const local = new THREE.Box3()
  /** World to view space (the camera looks down -z; a point is in front when -z > near). */
  const toView = (v: THREE.Vector3, m: THREE.Matrix4): THREE.Vector3 => v.applyMatrix4(m).applyMatrix4(camera.matrixWorldInverse)
  /** View space to CSS pixels, y down. */
  const toCss = (v: THREE.Vector3): [number, number] => {
    const p = v.clone().applyMatrix4(camera.projectionMatrix)
    return [(p.x + 1) / 2 * w, (1 - p.y) / 2 * h]
  }
  /** A mesh's or a line's vertices on the canvas, as one box: the GPU draws nothing outside their projected hull. */
  function vertices(pos: Positions, mw: THREE.Matrix4): void {
    let behind = 0
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (let i = 0; i < pos.count; i++) {
      toView(a.set(pos.getX(i), pos.getY(i), pos.getZ(i)), mw)
      if (-a.z <= near) { behind++; continue }
      const [x, y] = toCss(a)
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y)
    }
    if (behind === pos.count) return // wholly behind the near plane: clipped, not drawn
    if (behind > 0) { geometry.all = true; return } // through the near plane: it may cover any pixel
    geometry.boxes.push([x0, y0, x1, y1])
  }

  /**
   * A sprite as r160's sprite.glsl draws it: its corners lie in the view-space plane of its centre (mvPosition, :15),
   * each at ((position.xy - (center - 0.5)) * scale) turned by the material's rotation (:29-35), scale being the
   * lengths of its world matrix's first two columns (:18-19). The square of half side r (the farthest corner's
   * distance, which the rotation keeps) round its centre holds every rotation of them.
   */
  function sprite(o: THREE.Sprite, pos: Positions): void {
    const look = o.material
    // Not attenuated (:21-27), its size is fixed on the screen whatever its distance (fail safe: no corner is judged).
    if (!look.isSpriteMaterial || !look.sizeAttenuation) { geometry.all = true; return }
    toView(a.set(0, 0, 0), o.matrixWorld)
    if (-a.z <= near) return // its plane is behind the near plane: clipped, not drawn
    s.setFromMatrixScale(o.matrixWorld)
    let r = 0
    for (let i = 0; i < pos.count; i++) r = Math.max(r, Math.hypot((pos.getX(i) - (o.center.x - 0.5)) * s.x, (pos.getY(i) - (o.center.y - 0.5)) * s.y))
    const [x0, y1] = toCss(b.set(a.x - r, a.y - r, a.z))
    const [x1, y0] = toCss(b.set(a.x + r, a.y + r, a.z))
    geometry.boxes.push([x0, y0, x1, y1])
  }
  const self: BackdropCollector = {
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
    layer(root) {
      root.updateWorldMatrix(true, true)
      eachDrawn(root, camera.layers, (o) => {
        const pos = ((o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined)?.getAttribute?.('position')
        if (!pos || pos.count === 0) return
        if ((o as THREE.Sprite).isSprite) return sprite(o as THREE.Sprite, pos)
        if ((o as THREE.Points).isPoints) {
          const look = (o as THREE.Points).material as THREE.PointsMaterial | THREE.Material[]
          // Another material sizes its points in its own shader: they may be any size (fail safe: no corner is judged).
          if (Array.isArray(look) || !look.isPointsMaterial) { geometry.all = true; return }
          return self.points(pos, o.matrixWorld, look, pos.count)
        }
        // Skinning and morphing move the vertices in the shader, away from their positions (fail safe).
        if ((o as THREE.SkinnedMesh).isSkinnedMesh || Object.keys((o as THREE.Mesh).geometry.morphAttributes).length > 0) { geometry.all = true; return }
        if ((o as THREE.InstancedMesh).isInstancedMesh) {
          const im = o as THREE.InstancedMesh
          local.setFromBufferAttribute(pos as THREE.BufferAttribute)
          // Its geometry's local bounds, each corner taken through the instance's matrix (not a world box round them).
          const cube: Positions = {
            count: 8,
            getX: (k) => (k & 1 ? local.max.x : local.min.x),
            getY: (k) => (k & 2 ? local.max.y : local.min.y),
            getZ: (k) => (k & 4 ? local.max.z : local.min.z),
          }
          for (let i = 0; i < im.count; i++) {
            im.getMatrixAt(i, inst)
            vertices(cube, inst.premultiply(im.matrixWorld))
          }
          return
        }
        vertices(pos, o.matrixWorld)
      })
    },
  }
  return self
}

/**
 * Whether three r160 draws `o` itself (its children aside), from a camera with `cameraLayers`, given that no object above
 * it is hidden: WebGLRenderer.projectObject (src/renderers/WebGLRenderer.js) tests the object's own layers against the
 * camera's (:1290-1292; a child is projected whatever its parent's layers, :1390-1394), and pushes to the render list only
 * a sprite whose material is visible (:1312-1330), or a mesh, line or points (:1334) whose material is visible (:1378-1380)
 * or, given a material array, for each geometry group whose material exists and is visible (:1361-1376: no group, nothing).
 * A group, a light, an LOD or a bare Object3D draws nothing itself. Frustum culling (:1314, :1336) is not mirrored: it
 * only takes objects out, so an object counted that the GPU culls makes the backdrop larger, never smaller.
 */
export function drawsItself(o: THREE.Object3D, cameraLayers: THREE.Layers): boolean {
  if (!o.layers.test(cameraLayers)) return false
  const look = (o as THREE.Mesh).material as THREE.Material | THREE.Material[]
  if ((o as THREE.Sprite).isSprite) return (look as THREE.Material).visible
  if (!(o as THREE.Mesh).isMesh && !(o as THREE.Line).isLine && !(o as THREE.Points).isPoints) return false
  if (Array.isArray(look)) return (o as THREE.Mesh).geometry.groups.some((g) => look[g.materialIndex as number]?.visible === true)
  return look.visible
}

/**
 * Calls `visit` on each object under `root` (root too) that three r160 draws itself, in projectObject's order: a hidden
 * object (visible false) is skipped with its whole subtree (:1288), and so is everything under a hidden ancestor of
 * `root` (the render starts at the scene).
 */
export function eachDrawn(root: THREE.Object3D, cameraLayers: THREE.Layers, visit: (o: THREE.Object3D) => void): void {
  for (let p = root.parent; p; p = p.parent) if (!p.visible) return
  const walk = (o: THREE.Object3D): void => {
    if (!o.visible) return
    if (drawsItself(o, cameraLayers)) visit(o)
    for (const c of o.children) walk(c)
  }
  walk(root)
}
