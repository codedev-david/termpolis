// threeRenderer: the painted check's backdrop and loop hold (look spec §5.3 item 4, amended 2026-12-03; LEAD 12-11,
// folded into threeRenderer, TEST ONLY). backdropOf says where a frame's geometry falls on the canvas, at least as large
// as the GPU draws it, so the check never reads a pixel the frame may have drawn; holdLoops holds the looping motions,
// the opening turn and the camera so two shots are taken at one phase; setBloom draws them without the glow.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { backdropOf, createThreeRenderer, drawsItself, eachDrawn, pointAcross, type ThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import { arrivingLines, RIBBON_LIT_WIDTH, RIBBON_VERT, SLAB_VERT } from '../../../src/renderer/src/world/engine/themes'
import { boxCanvas, DEFAULT_OPTS, gpu, sceneOf, smallCity, smallText, withHarness } from './threeHarness'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))

const h = withHarness()

/** A camera at z = 10 looking down -z at the origin, 90° tall and square: x and y in view at depth d land at ±d on the canvas's edges. */
function eye(): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(90, 1, 1, 100)
  c.position.set(0, 0, 10)
  c.lookAt(0, 0, 0)
  c.updateProjectionMatrix()
  return c
}
/** The backdrop of `objects` (put in a scene) on a 100 x 100 CSS canvas, its buffer `buffer`. */
function seen(objects: THREE.Object3D[], buffer: [number, number] = [100, 100]): ReturnType<typeof backdropOf>['geometry'] {
  const scene = new THREE.Scene()
  for (const o of objects) scene.add(o)
  const b = backdropOf(eye(), [100, 100], buffer, 1)
  for (const o of scene.children) b.layer(o)
  return b.geometry
}
const tri = (pts: number[]): THREE.BufferGeometry => new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
const close = (got: number[], want: number[]): void => { got.forEach((v, i) => expect(v, `[${i}]`).toBeCloseTo(want[i], 4)) }

describe('pointAcross', () => {
  it('is size * scale / z CSS pixels attenuated (scale: half the CSS height), and size itself when not', () => {
    expect(pointAcross({ size: 2, sizeAttenuation: true }, 600, 2, 10)).toBeCloseTo(2 * 300 / 10)
    expect(pointAcross({ size: 2, sizeAttenuation: false }, 600, 2, 10)).toBe(2)
  })
})

describe('backdropOf', () => {
  it('takes a grid segment as the GPU clips it at the near plane, and none wholly behind it', () => {
    const b = backdropOf(eye(), [100, 100], [100, 100], 1)
    // (1, 0, 0) is 10 in front: x = 50 + 50 * 1/10. (1, 0, 20) is behind: clipped where it crosses depth 1, at x = 100.
    b.segments(tri([1, 0, 0, 1, 0, 20, 1, 0, 11, 1, 0, 20]).getAttribute('position'), new THREE.Matrix4())
    expect(b.geometry.lines).toHaveLength(1)
    close(b.geometry.lines[0], [55, 50, 100, 50])
  })

  it('takes each point of a point cloud in its draw range as the disc round its square, and none clipped', () => {
    const g = tri([0, 0, 0, 0, 0, 9.5, 0, 0, -200, 5, 5, 0, -5, -5, 0])
    g.setDrawRange(0, 4)
    const pts = new THREE.Points(g, new THREE.PointsMaterial({ size: 4, sizeAttenuation: true }))
    const out = seen([pts])
    // Depth 10 (the first): 4 * 50 / 10 = 20 across, a disc of 10√2. Depth 0.5 is in front of near, 200 past far, and
    // the last point lies outside the draw range.
    expect(out.discs).toHaveLength(2)
    close(out.discs[0], [50, 50, 10 * Math.SQRT2])
    close(out.discs[1], [75, 25, 10 * Math.SQRT2])
    expect(out.all).toBe(false)
  })

  it('cannot size the points of any other material, or an edited one: it may cover any pixel', () => {
    expect(seen([new THREE.Points(tri([0, 0, 0]), new THREE.ShaderMaterial())]).all).toBe(true)
    const m = new THREE.PointsMaterial()
    m.onBeforeCompile = () => {}
    expect(seen([new THREE.Points(tri([0, 0, 0]), m)]).all).toBe(true)
  })

  it("boxes a mesh's projected vertices, takes it all when it reaches through the near plane, and none wholly behind it", () => {
    const quad = tri([-1, -1, 0, 1, -1, 0, 1, 1, 0])
    const out = seen([new THREE.Mesh(quad, new THREE.MeshBasicMaterial())])
    expect(out.boxes).toHaveLength(1)
    close(out.boxes[0], [45, 45, 55, 55])
    expect(out.all).toBe(false)
    expect(seen([new THREE.Mesh(tri([0, 0, 0, 0, 0, 12, 1, 0, 0]), new THREE.MeshBasicMaterial())]).all).toBe(true)
    const behind = seen([new THREE.Mesh(tri([0, 0, 11, 0, 0, 12, 1, 0, 11]), new THREE.MeshBasicMaterial())])
    expect(behind).toMatchObject({ boxes: [], all: false })
  })

  it('takes a slab grown after its instance matrix, and a line grown before it, from the ground to its full height', () => {
    const m = new THREE.ShaderMaterial({ vertexShader: SLAB_VERT, fragmentShader: '' })
    // A unit box standing on y = 1 to 3, instanced at y = 2: the slab's grown height runs down to the object's y = 0.
    const slab = new THREE.InstancedMesh(tri([0, 1, 0, 0, 3, 0, 1, 1, 0]), m, 1)
    slab.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 2, 0))
    close(seen([slab]).boxes[0], [50, 25, 55, 50])
    // The same with three's own shader: placed, so only y = 3 to 5.
    const placed = new THREE.InstancedMesh(tri([0, 1, 0, 0, 3, 0, 1, 1, 0]), new THREE.MeshBasicMaterial(), 1)
    placed.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 2, 0))
    close(seen([placed]).boxes[0], [50, 25, 55, 35])
    // Lines grown before the object's matrix: local y = 0 taken through it (y = 2 here), not the object's y = 0.
    const line = new THREE.LineSegments(tri([0, 1, 0, 0, 3, 0]), arrivingLines(new THREE.LineBasicMaterial(), { value: 0 }))
    line.position.set(0, 2, 0)
    close(seen([line]).boxes[0], [50, 25, 50, 40])
  })

  it("widens a ribbon's box by its widest half width, in CSS pixels of the buffer, and takes all of an unknown shader", () => {
    const g = tri([-1, 0, 0, 1, 0, 0])
    g.setAttribute('aWidth', new THREE.Float32BufferAttribute([2, 2], 1))
    g.setAttribute('aSide', new THREE.Float32BufferAttribute([-1, 1], 1))
    const ribbon = (): THREE.Mesh => new THREE.Mesh(g, new THREE.ShaderMaterial({ vertexShader: RIBBON_VERT, fragmentShader: '', uniforms: { uRatio: { value: 1 } } }))
    // At most 2 * RIBBON_LIT_WIDTH * 2 / 2 buffer pixels either side; a buffer half the CSS size makes each 2 CSS pixels.
    const px = 2 * RIBBON_LIT_WIDTH
    close(seen([ribbon()]).boxes[0], [45 - px, 50 - px, 55 + px, 50 + px])
    close(seen([ribbon()], [50, 50]).boxes[0], [45 - 2 * px, 50 - 2 * px, 55 + 2 * px, 50 + 2 * px])
    expect(seen([new THREE.Mesh(g, new THREE.ShaderMaterial({ vertexShader: 'void main() {}', fragmentShader: '' }))]).all).toBe(true)
  })

  it('boxes each instance apart, below its count, from its local bounds through its matrix', () => {
    const im = new THREE.InstancedMesh(tri([-1, -1, 0, 1, 1, 0]), new THREE.MeshBasicMaterial(), 3)
    im.setMatrixAt(0, new THREE.Matrix4().makeTranslation(-5, 0, 0))
    im.setMatrixAt(1, new THREE.Matrix4().makeTranslation(5, 0, 0))
    im.setMatrixAt(2, new THREE.Matrix4().makeTranslation(0, 8, 0))
    im.count = 2
    const out = seen([im])
    expect(out.boxes).toHaveLength(2)
    close(out.boxes[0], [20, 45, 30, 55])
    close(out.boxes[1], [70, 45, 80, 55])
  })

  it("boxes a sprite by the square round its turned corners, and takes all of one sized on the screen", () => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial())
    s.scale.set(2, 2, 1)
    // Corners at ±1 of its centre: a square of half side √2, 50 * √2 / 10 CSS pixels.
    const r = (50 * Math.SQRT2) / 10
    close(seen([s]).boxes[0], [50 - r, 50 - r, 50 + r, 50 + r])
    expect(seen([new THREE.Sprite(new THREE.SpriteMaterial({ sizeAttenuation: false }))]).all).toBe(true)
  })

  it('takes all of a mesh with several materials, a skinned or a morphed one', () => {
    const g = tri([0, 0, 0, 1, 0, 0, 0, 1, 0])
    g.addGroup(0, 3, 0)
    expect(seen([new THREE.Mesh(g, [new THREE.MeshBasicMaterial()])]).all).toBe(true)
    const morphed = tri([0, 0, 0, 1, 0, 0, 0, 1, 0])
    morphed.morphAttributes.position = [new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0], 3)]
    expect(seen([new THREE.Mesh(morphed, new THREE.MeshBasicMaterial())]).all).toBe(true)
    const skinned = new THREE.SkinnedMesh(tri([0, 0, 0, 1, 0, 0, 0, 1, 0]), new THREE.MeshBasicMaterial())
    expect(seen([skinned]).all).toBe(true)
  })

  it('leaves out what three does not draw: hidden objects and their subtrees, other layers, hidden materials, groups and lights', () => {
    const at = (x: number): THREE.Mesh => { const m = new THREE.Mesh(tri([x, 0, 0, x + 1, 0, 0, x, 1, 0]), new THREE.MeshBasicMaterial()); return m }
    const hidden = new THREE.Group()
    hidden.visible = false
    hidden.add(at(0))
    const other = at(1)
    other.layers.set(3)
    const clear = at(2)
    clear.material.visible = false
    const shown = new THREE.Group()
    shown.add(at(-3))
    expect(seen([hidden, other, clear, shown, new THREE.AmbientLight()]).boxes).toHaveLength(1)
    const cam = new THREE.Layers()
    expect(drawsItself(new THREE.Group(), cam)).toBe(false)
    expect(drawsItself(at(0), cam)).toBe(true)
    // A material array draws through a group whose material is visible; with no group, nothing.
    const arr = new THREE.Mesh(tri([0, 0, 0]), [new THREE.MeshBasicMaterial()])
    expect(drawsItself(arr, cam)).toBe(false)
    arr.geometry.addGroup(0, 1, 0)
    expect(drawsItself(arr, cam)).toBe(true)
    // Under a hidden ancestor of the root, nothing is visited.
    const visits: THREE.Object3D[] = []
    eachDrawn(hidden.children[0], cam, (o) => visits.push(o))
    expect(visits).toEqual([])
  })
})

describe('the renderer: backdrop, holdLoops, loopState and setBloom', () => {
  /** A high-quality renderer (bloom, stars, dust) at 800 x 600, in motion, with smallCity drawn and a frame shown. */
  function made(): ThreeRenderer {
    const r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, quality: 'high', reducedMotion: false })
    boxCanvas(r.canvas, 800, 600)
    r.draw(smallCity(), smallText(), false)
    h.frames.step()
    return r
  }

  it("names the grid's lines, the stars' and the dust's discs and the city's boxes, in CSS pixels, judging corners", () => {
    const r = made()
    h.frames.run(10)
    const b = r.backdrop()
    const gl = (r as unknown as { canvas: HTMLCanvasElement }).canvas
    expect(b.css).toEqual([800, 600])
    expect(b.buffer).toEqual([gl.width || 800, gl.height || 600])
    expect(b.lines.length).toBeGreaterThan(0)
    expect(b.discs.length).toBeGreaterThan(0)
    expect(b.boxes.length).toBeGreaterThan(0)
    // Nothing in the overview reaches through the near plane or moves its vertices where the backdrop cannot follow.
    expect(b.all).toBe(false)
    // The dust's discs follow its draw range (the tier's count), not its buffer.
    const dust = sceneOf().children.filter((c) => (c as THREE.Points).isPoints) as THREE.Points[]
    expect(dust.length).toBeGreaterThan(0)
    r.dispose()
  })

  it('holds the looping clock, the dust, the opening turn and the camera where they stand, and lets them go on', () => {
    const r = made()
    h.frames.run(20)
    const moving = r.loopState()
    expect(moving).toMatchObject({ held: false, paced: false })
    h.frames.run(20)
    expect(r.loopState().loopTime).toBeGreaterThan(moving.loopTime)
    r.holdLoops(true)
    h.frames.step()
    const held = r.loopState()
    const cam = r.getCamera()
    expect([...cam.pos, ...cam.target].every(Number.isFinite)).toBe(true)
    expect(held.held).toBe(true)
    // Held, the loop goes to sleep (the painted check waits for it to stop drawing): nothing turns or loops on.
    h.frames.run(120)
    expect(h.frames.pending()).toBe(0)
    // Drawn every frame while held (the painted check asks for its frames): nothing moves, not by a last bit.
    const drawn = r.drawnCounts().frames
    for (let i = 0; i < 120; i++) { r.requestFrame(); h.frames.step() }
    expect(r.drawnCounts().frames - drawn).toBe(120)
    expect(r.loopState()).toEqual(held)
    expect(r.getCamera()).toEqual(cam)
    r.holdLoops(false)
    h.frames.run(20)
    const after = r.loopState()
    expect(after.held).toBe(false)
    expect(after.loopTime).toBeGreaterThan(held.loopTime)
    expect(after.turnAngle).not.toBe(held.turnAngle)
    r.dispose()
  })

  it('holds a hand\'s glide where it stands too, the frame loop\'s controls update held, and lets it glide on', () => {
    const r = made()
    const canvas = r.canvas
    // OrbitControls turns by the drag over the canvas's box: jsdom lays out nothing, so it is given one.
    Object.defineProperty(canvas, 'clientWidth', { configurable: true, value: 800 })
    Object.defineProperty(canvas, 'clientHeight', { configurable: true, value: 600 })
    canvas.setPointerCapture = (): void => {}
    canvas.releasePointerCapture = (): void => {}
    canvas.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, button: 0, clientX: 100, clientY: 100, pointerType: 'mouse', bubbles: true }))
    canvas.ownerDocument.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 260, clientY: 140, pointerType: 'mouse', bubbles: true }))
    canvas.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 260, clientY: 140, pointerType: 'mouse', bubbles: true }))
    canvas.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, button: 0, clientX: 260, clientY: 140, pointerType: 'mouse', bubbles: true }))
    h.frames.step()
    const gliding = r.getCamera()
    h.frames.step()
    expect(r.getCamera()).not.toEqual(gliding) // the drag's glide is under way
    r.holdLoops(true)
    h.frames.step()
    const cam = r.getCamera()
    expect([...cam.pos, ...cam.target].every(Number.isFinite)).toBe(true)
    for (let i = 0; i < 60; i++) { r.requestFrame(); h.frames.step() }
    expect(r.getCamera()).toEqual(cam)
    r.holdLoops(false)
    h.frames.step()
    expect(r.getCamera()).not.toEqual(cam) // what was left of the glide is spent after the hold, not lost
    r.dispose()
  })

  it('draws without the bloom while set off, on a composer built later too, and with it again', () => {
    const r = made()
    expect(gpu.bloomPasses[0].enabled).not.toBe(false)
    r.setBloom(false)
    expect(gpu.bloomPasses[0].enabled).toBe(false)
    expect(r.motionState().bloom).toBe(true) // the tier's bloom: only the frames go without it
    // A composer built again (Flat has none): its bloom is off too.
    r.setTier('flat')
    r.setTier('high')
    h.frames.step()
    expect(gpu.bloomPasses).toHaveLength(2)
    expect(gpu.bloomPasses[gpu.bloomPasses.length - 1].enabled).toBe(false)
    r.setBloom(true)
    expect(gpu.bloomPasses[gpu.bloomPasses.length - 1].enabled).toBe(true)
    r.dispose()
  })

  it('static: no product code calls the painted check\'s switches; only the renderer, the viewer and the e2e probe call them', () => {
    const root = join(__dirname, '../../../src')
    const files: string[] = []
    const walk = (dir: string): void => {
      for (const d of readdirSync(dir, { withFileTypes: true })) {
        if (d.isDirectory()) walk(join(dir, d.name))
        else if (/\.(ts|tsx|js|jsx|mts|cts)$/.test(d.name)) files.push(join(dir, d.name))
      }
    }
    walk(root)
    const found = new Set<string>()
    for (const f of files) {
      if (/\.(holdLoops|loopState|setBloom|backdrop)\(|\bbackdropOf\(/.test(readFileSync(f, 'utf8'))) found.add(f.slice(root.length + 1).split('\\').join('/'))
    }
    expect([...found].sort()).toEqual(['renderer/src/components/World/WorldView.tsx', 'renderer/src/world/engine/createWorldViewer.ts', 'renderer/src/world/engine/threeRenderer.ts'])
  })
})
