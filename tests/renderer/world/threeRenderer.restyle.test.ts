// threeRenderer.restyle (LOOK-A2.1, Round 16): a world restyled in place is the world a draw of the new looks makes.
// Two renderers on one frame clock: A draws the world in its old looks and is restyled to the new ones, B draws the new
// looks outright, both at one pose. Then both scenes are walked object by object, in order: every mesh, line, sprite,
// label and instanced batch, its visibility, draw order, transform and every property of its geometry and material
// (colours, glow, opacity, see-through, depth, uniforms, shader text), the batches' instance colours, line colours and
// matrices. Only what names an object (uuid, id) or counts its uploads (version) is left out. The restyle is proved at
// each tier, mid-rise and mid-pulse, and under a selection, a hover and a focus; a world it may not restyle is
// refused, unchanged, and the viewer draws it anew (createWorldViewer.test.ts; which worlds: restyleCheck.test.ts).
import { describe, expect, it, vi, beforeEach } from 'vitest'
import * as THREE from 'three'
import { createThreeRenderer, SETTLE_FRAMES, type SceneText, type ThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import type { SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import {
  batchLayerOf, bldg, boxCanvas, conduit, DEFAULT_OPTS, district, emptyText, floorsOf, gpu, labelsOf, makeHost, orb, withHarness, worldOf,
} from './threeHarness'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))

const h = withHarness()

// The fog veils' sprites are placed and sized at random: one draw and the other place them alike.
beforeEach(() => { vi.spyOn(Math, 'random').mockReturnValue(0.5) })

const IDS = ['a', 'b', 'f', 'h', 'o', 'w', 'c', 'f2']

/** District d1 (a, b, f, h, o, w) and d2 (c, f2), the lines a->b and b->x, the external x, in their old looks. */
function before(): SceneModel {
  return {
    districts: [district('d1', [0, 0, 0], 20, { hue: 200 }), district('d2', [60, 0, 0], 16, { hue: 40 })],
    buildings: [
      bldg('a', [-6, 0, 0], { floors: 3, height: 9, ring: true }),
      bldg('b', [6, 0, 4], { floors: 2, height: 6 }),
      bldg('f', [0, 0, -8], { floors: 1, height: 3, look: 'fog' }),
      bldg('h', [-8, 0, 8], { floors: 2, height: 6, heat: 0.2, processShell: 'p1' }),
      bldg('o', [8, 0, -6], { floors: 3, height: 9, outline: true }),
      bldg('w', [-12, 0, -4], { floors: 2, height: 6, look: 'wire' }),
      bldg('c', [60, 0, 0], { floors: 2, height: 6 }),
      bldg('f2', [66, 0, 4], { floors: 1, height: 3, look: 'fog' }),
    ],
    conduits: [conduit('e1', [-6, 9, 0], [6, 6, 4]), conduit('e2', [6, 6, 4], [30, 2.2, 40], { dashed: true })],
    orbs: [orb('x', [30, 0, 40])],
  }
}

/**
 * The same world in its new looks: a loses its ring, b turns amber, f comes out of the fog, h runs hotter and gains a
 * ring, o (outlined, with a flow column) turns amber and gains a ring, c goes into the fog with a ring (so all of d2 is
 * fog: its slab is built again), f2 stays in the fog and gains a ring, the planned w is as it was.
 */
function after(): SceneModel {
  const m = before()
  const set = (id: string, over: Partial<SceneModel['buildings'][number]>): void => { Object.assign(m.buildings.find((b) => b.id === id) as object, over) }
  set('a', { ring: false })
  set('b', { look: 'amber' })
  set('f', { look: 'solid' })
  set('h', { heat: 0.7, ring: true })
  set('o', { look: 'amber', ring: true })
  set('c', { look: 'fog', ring: true })
  set('f2', { ring: true })
  return m
}

function cityText(): SceneText {
  return emptyText({
    labels: { a: 'Alpha', b: 'Beta', f: 'Foggy', h: 'Hot', o: 'Outlined', w: 'Planned', c: 'Gamma', f2: 'Misty', x: 'External' },
    floors: { a: ['a0', 'a1', 'a2'], b: ['b0', 'b1'], o: ['o0', 'o1', 'o2'] },
    districts: { d1: 'first', d2: 'second' },
    edges: { e1: 'calls', e2: 'reads' },
    processes: { p1: { label: 'Worker', color: '#22c55e' } },
    importance: { a: 3, b: 2, f: 1, h: 2, o: 1, w: 0, c: 1, f2: 0, x: 1 },
  })
}

// ---------------- the walk ----------------
type Rec = Record<string, unknown>
/** What names an object or its place in the tree (uuid, id, parent), counts its uploads (version) or is worked out from the rest on use. */
const SKIP = new Set(['uuid', 'id', 'version', 'parent', '_listeners', 'modelViewMatrix', 'normalMatrix', 'boundingSphere', 'boundingBox', 'matrixWorldNeedsUpdate', 'updateRanges', '_updateRange'])
/** A shader as three hands one to onBeforeCompile: what a material's own hook makes of it is compared. */
const stubShader = (): { uniforms: Rec; vertexShader: string; fragmentShader: string } => ({
  uniforms: {},
  vertexShader: ['#include <common>', '#include <begin_vertex>'].join('\n'),
  fragmentShader: ['#include <common>', '#include <color_fragment>', '#include <emissivemap_fragment>', '#include <opaque_fragment>'].join('\n'),
})

/** Every difference (up to 30) between two scenes, by path; [] when they are the same. */
function sceneDiff(sa: THREE.Object3D, sb: THREE.Object3D): string[] {
  sa.updateMatrixWorld(true)
  sb.updateMatrixWorld(true)
  const out: string[] = []
  const seen = new Map<object, object>()
  const open = new Set<object>()
  const layers = new Set<object>([batchLayerOf(sa), batchLayerOf(sb)])
  const near = (x: number, y: number): boolean => Object.is(x, y) || Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(x), Math.abs(y))
  const note = (path: string, what: string): void => { if (out.length < 30) out.push(`${path}: ${what}`) }
  const own = (o: Rec, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k)

  /** An element's markup, its styles in one order: the order they were set in is history, and shows nothing. */
  const markup = (e: Element): string =>
    e.outerHTML.replace(/style="([^"]*)"/g, (_, css: string) => `style="${css.split(';').map((d) => d.trim()).filter(Boolean).sort().join('; ')}"`)

  function walk(path: string, x: unknown, y: unknown, inst: number | null): void {
    if (out.length >= 30 || x === y) return
    if (typeof x !== typeof y) return note(path, `${typeof x} vs ${typeof y}`)
    if (typeof x === 'number') { if (!near(x, y as number)) note(path, `${x} vs ${String(y)}`); return }
    if (typeof x === 'function') { if (String(x) !== String(y)) note(path, 'another function'); return }
    if (x === null || y === null || typeof x !== 'object') return note(path, `${String(x)} vs ${String(y)}`)
    const a = x as Rec
    const b = y as Rec
    // A batch's attributes are read only as far as it draws (inst): compared again under each batch.
    if (inst === null) {
      if (seen.get(a) === b) return
      seen.set(a, b)
    }
    if (open.has(a)) return
    open.add(a)
    try { compare(path, a, b, inst) } finally { open.delete(a) }
  }

  function compare(path: string, a: Rec, b: Rec, inst: number | null): void {
    if (ArrayBuffer.isView(a)) {
      const xa = a as unknown as ArrayLike<number>
      const xb = b as unknown as ArrayLike<number>
      if (!ArrayBuffer.isView(b) || xa.length !== xb.length) return note(path, `length ${xa.length} vs ${String(xb.length)}`)
      for (let i = 0; i < xa.length; i++) if (!near(xa[i], xb[i])) return note(`${path}[${i}]`, `${xa[i]} vs ${xb[i]}`)
      return
    }
    if (Array.isArray(a)) {
      const bb = b as unknown as unknown[]
      if (!Array.isArray(bb) || a.length !== bb.length) return note(path, `length ${a.length} vs ${String(bb.length)}`)
      a.forEach((v, i) => walk(`${path}[${i}]`, v, bb[i], inst))
      return
    }
    if (a instanceof Element) {
      const oa = markup(a)
      const ob = b instanceof Element ? markup(b) : String(b)
      if (oa !== ob) note(path, `${oa} vs ${ob}`)
      return
    }
    if (a.isTexture) {
      // Each renderer paints its own fog texture: alike in what draws.
      for (const k of ['name', 'flipY', 'wrapS', 'wrapT', 'magFilter', 'minFilter', 'colorSpace']) walk(`${path}.${k}`, a[k], b[k], null)
      const ia = a.image as { width?: number; height?: number } | undefined
      const ib = b.image as { width?: number; height?: number } | undefined
      walk(`${path}.image`, [ia?.width, ia?.height], [ib?.width, ib?.height], null)
      return
    }
    if (layers.has(a)) return batches(path, a as unknown as THREE.Group, b as unknown as THREE.Group)
    if (a.isInstancedBufferAttribute) {
      for (const k of ['itemSize', 'normalized', 'meshPerAttribute']) walk(`${path}.${k}`, a[k], b[k], null)
      // Outside a batch (a packet's geometry, which its batch gives line colours) only its shape: the values are the batch's.
      if (inst === null) return
      const n = inst * (a.itemSize as number)
      const xa = a.array as ArrayLike<number>
      const xb = b.array as ArrayLike<number>
      if (xa.length < n || xb.length < n) return note(path, `holds ${xa.length} and ${xb.length}, draws ${n}`)
      for (let i = 0; i < n; i++) if (!near(xa[i], xb[i])) return note(`${path}[${i}]`, `${xa[i]} vs ${xb[i]}`)
      return
    }
    let at = inst
    if (a.isInstancedMesh) {
      if (a.count !== b.count) return note(`${path}.count`, `${String(a.count)} vs ${String(b.count)}`)
      at = a.count as number
    }
    if (a.isMaterial) {
      for (const [k, run] of [['onBeforeCompile', (m: Rec) => { const sh = stubShader(); (m.onBeforeCompile as (s: unknown, r: unknown) => void)(sh, undefined); return sh }],
        ['customProgramCacheKey', (m: Rec) => (m.customProgramCacheKey as () => string)()]] as const) {
        if (own(a, k) || own(b, k)) {
          if (!own(a, k) || !own(b, k)) note(`${path}.${k}`, 'only one has its own')
          else walk(`${path}.${k}()`, run(a), run(b), null)
        }
      }
    }
    const keys = new Set([...Object.keys(a), ...Object.keys(b)])
    for (const k of keys) {
      if (SKIP.has(k) || (a.isMaterial && (k === 'onBeforeCompile' || k === 'customProgramCacheKey'))) continue
      walk(`${path}.${k}`, a[k], b[k], at)
    }
  }

  /**
   * The batch layer as a set: a batch's place among its siblings is the pool's history (an outgrown batch is made
   * again at the end), and three draws them by rank (transparentOrder), not by place. The emptied ones the pool keeps
   * draw nothing.
   */
  function batches(path: string, la: THREE.Group, lb: THREE.Group): void {
    const sig = (im: THREE.InstancedMesh): string => {
      const m = im.material as THREE.MeshStandardMaterial
      const first = Array.from(im.instanceMatrix.array.slice(0, 16), (v) => v.toFixed(6))
      return JSON.stringify([im.userData.batchRank, im.renderOrder, im.count, m.opacity, m.color?.getHex() ?? m.type, first])
    }
    const live = (g: THREE.Group): THREE.InstancedMesh[] =>
      (g.children as THREE.InstancedMesh[]).filter((im) => im.count > 0).sort((p, q) => (sig(p) < sig(q) ? -1 : sig(p) > sig(q) ? 1 : 0))
    const xa = live(la)
    const xb = live(lb)
    if (xa.length !== xb.length) note(`${path}.batches`, `${xa.length} vs ${xb.length}: ${xa.map(sig).join(' ')} | ${xb.map(sig).join(' ')}`)
    else xa.forEach((im, i) => walk(`${path}.batch${sig(im)}`, im, xb[i], null))
    for (const k of new Set([...Object.keys(la), ...Object.keys(lb)])) {
      if (!SKIP.has(k) && k !== 'children') walk(`${path}.${k}`, (la as unknown as Rec)[k], (lb as unknown as Rec)[k], null)
    }
  }

  walk('scene', sa, sb, null)
  return out
}

// ---------------- two renderers ----------------
interface Pair {
  a: ThreeRenderer
  b: ThreeRenderer
  sceneA: THREE.Scene
  sceneB: THREE.Scene
  /** Both renderers at `ratio` of the overview's distance (1: the overview, the districts tier), one frame on. */
  at(ratio: number): void
  both(f: (r: ThreeRenderer) => void): void
  /** Frames until both have settled. */
  settle(): void
  /** A's scene and counts are B's. */
  same(): void
  done(): void
}

function pair(first: SceneModel, second: SceneModel, text: SceneText = cityText()): Pair {
  const sceneOfLast = (): THREE.Scene => gpu.renderPasses[gpu.renderPasses.length - 1].scene as THREE.Scene
  const a = createThreeRenderer(h.host, { ...DEFAULT_OPTS, reducedMotion: true })
  boxCanvas(a.canvas, 800, 600)
  const sceneA = sceneOfLast()
  const hostB = makeHost(800, 600)
  const b = createThreeRenderer(hostB, { ...DEFAULT_OPTS, reducedMotion: true })
  boxCanvas(b.canvas, 800, 600)
  const sceneB = sceneOfLast()
  expect(sceneB).not.toBe(sceneA)
  a.draw(first, text, false)
  b.draw(second, text, false)
  h.frames.step()
  const counts = (r: ThreeRenderer): Rec => {
    const c = r.drawnCounts()
    return { processShells: c.processShells, conduits: c.conduits, changing: c.changing, tier: c.tier, buildings: c.buildings, districts: c.districts, slabs: c.slabs, slabLooks: c.slabLooks }
  }
  const p: Pair = {
    a, b, sceneA, sceneB,
    at(ratio) {
      for (const r of [a, b]) {
        void r.overview(true)
        const { pos, target } = r.getCamera()
        void r.flyTo({ pos: [0, 1, 2].map((i) => target[i] + (pos[i] - target[i]) * ratio) as [number, number, number], target }, true)
      }
      h.frames.step()
    },
    both(f) { f(a); f(b) },
    settle() { h.frames.run(SETTLE_FRAMES + 60) },
    same() {
      expect(counts(a)).toEqual(counts(b))
      expect(sceneDiff(sceneA, sceneB)).toEqual([])
    },
    done() {
      a.dispose()
      b.dispose()
      hostB.remove()
    },
  }
  return p
}

/** Building `id`'s group in `scene`. */
const groupOf = (scene: THREE.Scene, id: string): THREE.Object3D => (floorsOf(worldOf(scene), id)[0].parent as THREE.Object3D).parent as THREE.Object3D
const rings = (g: THREE.Object3D): number => g.children.filter((o) => (o as THREE.Mesh).geometry?.type === 'TorusGeometry').length
const veil = (g: THREE.Object3D): number => g.children.filter((o) => (o as THREE.Sprite).isSprite).length
const fillOf = (scene: THREE.Scene, id: string, k = 0): THREE.MeshStandardMaterial => floorsOf(worldOf(scene), id)[k].material as THREE.MeshStandardMaterial
const seamOf = (scene: THREE.Scene, id: string, k = 0): THREE.LineBasicMaterial =>
  ((floorsOf(worldOf(scene), id)[k].parent as THREE.Object3D).children.find((o) => (o as THREE.LineSegments).isLineSegments) as THREE.LineSegments).material as THREE.LineBasicMaterial

describe('ThreeRenderer.restyle: the world drawn in its new looks', () => {
  it('pin: the walk sees a difference: the old looks are not the new ones, and one seam colour apart is found', () => {
    const p = pair(before(), after())
    p.at(0.5)
    expect(sceneDiff(p.sceneA, p.sceneB).length).toBeGreaterThan(0)
    p.done()
    const q = pair(after(), after())
    q.at(0.5)
    q.settle()
    q.same()
    seamOf(q.sceneA, 'b').color.offsetHSL(0, 0, 0.01)
    expect(sceneDiff(q.sceneA, q.sceneB).join('\n')).toMatch(/color/)
    q.done()
  })

  it.each([
    ['the districts tier', 1, 'districts'],
    ['the buildings tier', 0.5, 'buildings'],
    ['the floors tier', 0.2, 'floors'],
  ] as const)('restyled at %s, it is object for object the world a draw of the new looks makes, there and at every other tier', (_, ratio, tier) => {
    const p = pair(before(), after())
    p.at(ratio)
    expect(p.a.drawnCounts().tier).toBe(tier)
    expect(p.a.restyle(after(), cityText(), false)).toBe(true)
    p.settle()
    p.same()
    for (const r of [1, 0.5, 0.2, ratio]) {
      p.at(r)
      p.settle()
      p.same()
    }
    p.done()
  })

  it('building by building: the rings, the fog veils, the seams and the glow are the ones a draw makes', () => {
    const p = pair(before(), after())
    p.at(0.2)
    expect(p.a.restyle(after(), cityText(), false)).toBe(true)
    p.settle()
    const want: Record<string, [number, number]> = { a: [0, 0], b: [0, 0], f: [0, 0], h: [1, 0], o: [1, 0], w: [0, 0], c: [1, 3], f2: [1, 3] }
    for (const id of IDS) {
      const ga = groupOf(p.sceneA, id)
      const gb = groupOf(p.sceneB, id)
      expect([rings(ga), veil(ga)], id).toEqual(want[id])
      expect([rings(gb), veil(gb)], id).toEqual(want[id])
      expect(ga.children.length, id).toBe(gb.children.length)
      floorsOf(worldOf(p.sceneA), id).forEach((_, k) => {
        expect(fillOf(p.sceneA, id, k).emissive.getHex(), `${id} glow`).toBe(fillOf(p.sceneB, id, k).emissive.getHex())
        expect(fillOf(p.sceneA, id, k).emissiveIntensity, `${id} glow`).toBeCloseTo(fillOf(p.sceneB, id, k).emissiveIntensity, 9)
        expect(fillOf(p.sceneA, id, k).opacity, `${id} opacity`).toBeCloseTo(fillOf(p.sceneB, id, k).opacity, 9)
        expect(seamOf(p.sceneA, id, k).color.getHex(), `${id} seam`).toBe(seamOf(p.sceneB, id, k).color.getHex())
      })
    }
    // Amber seams: not the district's hue any more.
    expect(seamOf(p.sceneA, 'b').color.getHex()).not.toBe(seamOf(p.sceneA, 'a').color.getHex())
    p.done()
  })

  it('restyled mid-rise and mid-pulse: the rise and the pulse go on round the new looks, each frame the frame of the world drawn in them', () => {
    const p = pair(before(), after())
    p.at(0.5)
    p.both((r) => r.animateChanges({ rise: ['b', 'c'], pulse: ['h', 'o', 'b'] }))
    h.frames.run(25) // 400 ms of the 900 ms rise and the 1200 ms pulse
    expect(p.a.drawnCounts().changing).toBeGreaterThan(0)
    expect(p.a.restyle(after(), cityText(), false)).toBe(true)
    h.frames.step()
    for (const id of ['b', 'c']) {
      expect(groupOf(p.sceneA, id).scale.y, id).toBeLessThan(1)
      expect(groupOf(p.sceneA, id).scale.y, id).toBeCloseTo(groupOf(p.sceneB, id).scale.y, 9)
    }
    const pulsing: Record<string, number> = {}
    for (const id of ['h', 'o', 'b']) {
      pulsing[id] = fillOf(p.sceneA, id).emissiveIntensity
      expect(pulsing[id], id).toBeCloseTo(fillOf(p.sceneB, id).emissiveIntensity, 9)
    }
    p.same()
    h.frames.run(5)
    p.same()
    h.frames.run(80) // past the pulse's 1200 ms
    expect(p.a.drawnCounts().changing).toBe(0)
    for (const id of ['h', 'o', 'b']) expect(fillOf(p.sceneA, id).emissiveIntensity, id).toBeLessThan(pulsing[id])
    for (const id of ['b', 'c']) expect(groupOf(p.sceneA, id).scale.y, id).toBeCloseTo(1, 9)
    p.settle()
    p.same()
    p.done()
  })

  // The pin for changeAnimation's setGlow (its comment points here). setGlow carries a running pulse's offset onto the
  // new glow; what a frame draws is the pulse's own value from its base, which tick writes before the draw whatever the
  // fill held between frames. That is why setGlow writing the bare glow (rs-setglow-no-carry) draws the same frames,
  // the lead's equivalence ruling; this fails if a frame ever draws a pulsing fill's glow without writing it first.
  it('pin: restyled mid-pulse, the glow a frame draws is the pulse\'s own value round the new glow, whatever the fill held between frames', () => {
    const p = pair(before(), after())
    p.at(0.5)
    p.both((r) => r.animateChanges({ rise: [], pulse: ['h', 'o', 'b'] }))
    h.frames.run(25) // 400 ms of the 1200 ms pulse
    expect(p.a.restyle(after(), cityText(), false)).toBe(true)
    for (const id of ['h', 'o', 'b']) fillOf(p.sceneA, id).emissiveIntensity = 99 // no glow a pulse has
    h.frames.step()
    expect(p.a.drawnCounts().changing).toBeGreaterThan(0)
    for (const id of ['h', 'o', 'b']) expect(fillOf(p.sceneA, id).emissiveIntensity, id).toBeCloseTo(fillOf(p.sceneB, id).emissiveIntensity, 9)
    p.same()
    p.done()
  })

  // OF-35 (LEAD 12-11): an answer's fog step restyles in place, a planned (wire) part or a removed (fading) one included:
  // its fill's depth, its seams' ghost pulse and its fading go with the look, each frame the frame a draw would make.
  const looked = (over: Record<string, SceneModel['buildings'][number]['look']>): SceneModel => {
    const m = before()
    for (const b of m.buildings) if (over[b.id] !== undefined) b.look = over[b.id]
    return m
  }
  it.each([
    ['the planned w into the fog', {}, { w: 'fog' }],
    ['the planned w out of the fog', { w: 'fog' }, {}],
    ['the removed c into the fog', { c: 'fading' }, { c: 'fog' }],
    ['the removed c out of the fog', { c: 'fog' }, { c: 'fading' }],
    ['all of d1 into the fog, the planned w among them', {}, { a: 'fog', b: 'fog', h: 'fog', o: 'fog', w: 'fog' }],
  ] as const)('OF-35: %s, restyled, is the world a draw of it makes, at every tier', (_, from, to) => {
    const p = pair(looked(from), looked(to))
    p.at(0.5)
    expect(p.a.restyle(looked(to), cityText(), false)).toBe(true)
    p.settle()
    p.same()
    for (const r of [1, 0.2, 0.5]) {
      p.at(r)
      p.settle()
      p.same()
    }
    p.done()
  })

  it('a building with no ring put into the fog: its veil stands where a draw puts it, after its floors and before its name', () => {
    const into = (): SceneModel => {
      const m = before()
      m.buildings[1].look = 'fog' // b: no ring
      return m
    }
    const p = pair(before(), into())
    p.at(0.5)
    expect(p.a.restyle(into(), cityText(), false)).toBe(true)
    p.settle()
    expect([rings(groupOf(p.sceneA, 'b')), veil(groupOf(p.sceneA, 'b'))]).toEqual([0, 3])
    p.same()
    p.done()
  })

  it('a fading district\'s slab built again (a fading building in it runs hotter): the old slab\'s materials are pulsed no more', () => {
    const fading = (heat: number): SceneModel => {
      const m = before()
      for (const b of m.buildings) if (b.id === 'c' || b.id === 'f2') b.look = 'fading' // all of d2: its slab fades
      m.buildings[6].heat = heat // c
      return m
    }
    const p = pair(fading(0), fading(0.6))
    p.at(0.5)
    const world = worldOf(p.sceneA)
    const kids = [...world.children]
    expect(p.a.restyle(fading(0.6), cityText(), false)).toBe(true)
    const gone = kids.filter((o) => !world.children.includes(o))
    expect(gone.length, 'the slabs were built again').toBeGreaterThan(0)
    const mats = gone.map((o) => (o as THREE.Mesh).material as THREE.Material)
    for (const m of mats) m.opacity = -1 // disposed: nothing writes it now
    p.settle()
    for (const m of mats) expect(m.opacity, 'a disposed slab material, pulsed').toBe(-1)
    p.done()
  })

  // LOOKB: a slab's geometry is its own (the hexagon cloned for its per-slab attributes, its outline built per draw), so a rebuilt slab's old geometry is disposed whole.
  it('a district\'s slab built again disposes the old slab\'s geometry, its mesh and its outline, and none of it is the shared hexagon', () => {
    const fog = (look: 'solid' | 'fog'): SceneModel => {
      const m = before()
      for (const b of m.buildings) if (b.id === 'c' || b.id === 'f2') b.look = look // all of d2: its slab changes look
      return m
    }
    const p = pair(fog('solid'), fog('fog'))
    p.at(0.5)
    const world = worldOf(p.sceneA)
    const kids = [...world.children]
    const disposed = new Set<THREE.BufferGeometry>()
    for (const o of kids) {
      const g = (o as THREE.Mesh).geometry
      if (g) g.addEventListener('dispose', () => disposed.add(g))
    }
    expect(p.a.restyle(fog('fog'), cityText(), false)).toBe(true)
    const gone = kids.filter((o) => !world.children.includes(o)) as THREE.Mesh[]
    expect(gone.length, 'the slabs were built again').toBeGreaterThan(0)
    for (const o of gone) expect(disposed.has(o.geometry), `${o.type} geometry disposed`).toBe(true)
    p.done()
  })

  it('restyled under a selection, a hover and a focus that dims a building, it is the world drawn in the new looks under the same, and stays so as they change', () => {
    const p = pair(before(), after())
    p.at(0.5)
    p.both((r) => {
      r.setSelected('b')
      r.setHovered('c')
      r.setFocus({ ids: new Set(IDS.filter((id) => id !== 'h')), edgeIds: new Set(['e1']) })
    })
    h.frames.step()
    expect(p.a.restyle(after(), cityText(), false)).toBe(true)
    p.settle()
    p.same()
    // The dimmed building's new fill: dimmed as B's is.
    expect(fillOf(p.sceneA, 'h').opacity).toBeCloseTo(fillOf(p.sceneB, 'h').opacity, 9)
    expect(fillOf(p.sceneA, 'h').opacity).toBeLessThan(fillOf(p.sceneA, 'a').opacity)
    // Selection, hover and focus moved on: what restyle added (rings, veils) and recoloured is dimmed and lit as a draw's.
    p.both((r) => {
      r.setSelected('o')
      r.setHovered('a')
      r.setFocus({ ids: new Set(['h', 'c', 'f2']), edgeIds: new Set() })
    })
    p.settle()
    p.same()
    p.both((r) => {
      r.setSelected(null)
      r.setHovered(null)
      r.setFocus(null)
    })
    p.settle()
    p.same()
    p.done()
  })

  const refused: Array<[string, (m: SceneModel, t: SceneText) => void]> = [
    ['a floor more', (m) => { m.buildings[1].floors = 3 }],
    ['the buildings in another order', (m) => { m.buildings.reverse() }],
    ['a look to the planned wire', (m) => { m.buildings[1].look = 'wire' }],
    ['the planned wire to solid', (m) => { m.buildings[5].look = 'solid' }],
    ['a look to fading', (m) => { m.buildings[1].look = 'fading' }], // b, solid: a fogged one may go to fading (OF-35)
    ['a line of another colour', (m) => { m.conduits[0].color = '#f87171' }],
    ['a caption', (_, t) => { t.labels.a = 'Renamed' }],
  ]
  it.each(refused)('refuses %s, changing nothing: the world stays the one drawn before', (_, change) => {
    const p = pair(before(), before())
    p.at(0.5)
    const m = before()
    const t = cityText()
    change(m, t)
    expect(p.a.restyle(m, t, false)).toBe(false)
    p.settle()
    p.same()
    p.done()
  })

  it('refuses before any draw', () => {
    const fresh = createThreeRenderer(h.host, { ...DEFAULT_OPTS, reducedMotion: true })
    expect(fresh.restyle(after(), cityText(), false)).toBe(false)
    expect(fresh.drawnCounts().buildings).toBe(0)
    fresh.dispose()
  })

  // The switch used to draw the whole city again for the names alone: on a busy computer without a graphics card the
  // picture stood still for 5.6 s (Tests on main, 2026-12-24).
  it('names every line, and none again, in the world it stands in: no object is made or dropped, and the names are a draw\'s', () => {
    const p = pair(before(), before())
    p.at(0.5)
    p.settle()
    const lines = (scene: THREE.Scene): string[] => labelsOf(scene, 'edge').filter((o) => o.element.style.display !== 'none' && o.visible).map((o) => `${o.element.textContent} ${o.element.style.transform}`)
    const parts = (): THREE.Object3D[] => { const all: THREE.Object3D[] = []; worldOf(p.sceneA).traverse((o) => { all.push(o) }); return all }
    const stood = parts()
    const none = lines(p.sceneA)
    expect(p.a.restyle(before(), cityText(), true)).toBe(true)
    p.b.draw(before(), cityText(), true)
    expect(lines(p.sceneA).length, 'named at once, before the next frame').toBeGreaterThan(none.length)
    p.settle()
    p.same()
    expect(lines(p.sceneA)).toEqual(lines(p.sceneB))
    const now = parts()
    expect(now.length === stood.length && now.every((o, i) => o === stood[i]), 'the same objects').toBe(true)
    expect(p.a.restyle(before(), cityText(), false)).toBe(true)
    p.settle()
    expect(lines(p.sceneA)).toEqual(none)
    p.done()
  })
})
