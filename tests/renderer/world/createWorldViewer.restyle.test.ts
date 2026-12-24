// A2.1 Round 16, M6 (the lead's ruling on spec 1, case 2): CI's late answer changes only the parts' status, and the
// viewer loads it with statusOnly. That load restyles the parts in place, on the real renderer (three.js on the stand-in
// WebGL renderer of threeHarness): no scene is rebuilt (every object of the world stays the same object), a rise under
// way goes on where it was (it neither ends at once nor starts again), the removed part kept fading stays, and the new
// status is drawn (a part whose tests now fail wears the amber outline a gap part wears). Before the fix the statusOnly
// load drew the whole world again (redraw, threeRenderer's drawWorld): the scene was cleared and built anew, ending every
// rise and pulse at once.
import { describe, expect, it, vi } from 'vitest'
import type * as THREE from 'three'
import { createWorldViewer } from '../../../src/renderer/src/world/engine/createWorldViewer'
import type { ThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import type { WorldDoc } from '../../../src/shared/world/types'
import { boxCanvas, sceneOf, withHarness, withData } from './threeHarness'
import { LINE_ORDER } from '../../../src/renderer/src/world/engine/batching'
import { building, rich } from './helpers'

const { made } = vi.hoisted(() => ({ made: [] as ThreeRenderer[] }))

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))
// The real renderer, each one made kept here so the test can watch what the viewer asks of it.
vi.mock('../../../src/renderer/src/world/engine/threeRenderer', async (orig) => {
  const m = await orig<typeof import('../../../src/renderer/src/world/engine/threeRenderer')>()
  return { ...m, createThreeRenderer: (...a: Parameters<typeof m.createThreeRenderer>) => { const r = m.createThreeRenderer(...a); made.push(r); return r } }
})

const h = withHarness()
/** The world given to the viewer is drawn: it is built off the scene first, in tasks of its own. */
const loaded = (viewer: { loading?(): boolean }): Promise<void> => vi.waitFor(() => { expect(viewer.loading?.()).toBe(false) })

type Obj = THREE.Object3D & { isGroup?: boolean; isLineSegments?: boolean }
const groupsOf = (scene: THREE.Object3D): THREE.Group[] => scene.children.filter((c) => (c as Obj).isGroup) as THREE.Group[]
/** The world group (the renderer's first group) and the change layer (its second: the removed parts kept fading). */
const worldGroup = (): THREE.Group => groupsOf(sceneOf())[0]
const changeLayer = (): THREE.Group => groupsOf(sceneOf())[1]
/** Every object under the world group. */
function objectsOf(root: THREE.Object3D): Set<THREE.Object3D> {
  const out = new Set<THREE.Object3D>()
  root.traverse((o) => { if (o !== root) out.add(o) })
  return out
}
/** Building `id`'s group: the parent of its floors' groups (a floor mesh's grandparent). */
const groupOf = (root: THREE.Object3D, id: string): THREE.Object3D => {
  const mesh = withData(root, 'nodeId').find((m) => m.userData.nodeId === id)
  if (!mesh?.parent?.parent) throw new Error(`no building ${id} drawn`)
  return mesh.parent.parent
}
/** The colour of building `id`'s floor seams: its outline's look (amber for a gap, the district's colour for a built part). */
function seamColour(root: THREE.Object3D, id: string): number[] {
  const floor = withData(root, 'nodeId').find((m) => m.userData.nodeId === id)?.parent
  const seam = floor?.children.find((c) => (c as Obj).isLineSegments) as THREE.LineSegments | undefined
  if (!seam) throw new Error(`no seam on ${id}`)
  const c = (seam.material as THREE.LineBasicMaterial).color
  return [c.r, c.g, c.b]
}

/**
 * The three worlds: `before` (rich() and a built part g1); `after`, a full update of it (g1 removed, n1 new, b2 now a
 * gap); and `restatused`, CI's late answer on `after`: the same parts in the same places, b1's tests now failing.
 */
function worlds(): { before: WorldDoc; after: WorldDoc; restatused: WorldDoc } {
  const before = rich()
  before.buildings.push(building('g1'))
  const after = rich()
  after.generatedAt = before.generatedAt + 1
  after.buildings.find((b) => b.id === 'b2')!.status = 'gap'
  after.buildings.push(building('n1'))
  const restatused = JSON.parse(JSON.stringify(after)) as WorldDoc
  restatused.generatedAt = after.generatedAt + 1
  restatused.buildings.find((b) => b.id === 'b1')!.status = 'gap'
  return { before, after, restatused }
}

describe('A2.1 M6: a statusOnly load restyles the scene in place, never rebuilding it', () => {
  it('keeps every object of the world, the rise and the fading part under way, and draws the new status', async () => {
    made.length = 0
    // WebGL is there (hasWebGL's probe); jsdom's 2D canvas is not, as the harness has it.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((type: string) => (type === '2d' ? null : { getExtension: () => null })) as never)
    const { before, after, restatused } = worlds()
    const viewer = createWorldViewer(h.host, { reducedMotion: false })
    boxCanvas(h.host.querySelector('canvas') as HTMLCanvasElement, 800, 600)
    viewer.load(before)
    await loaded(viewer)
    h.frames.run(30)
    expect(made).toHaveLength(1)
    const r = made[0]

    // The full update: g1 kept fading, n1 rising, b2 pulsing.
    viewer.load(after, { animateFrom: before })
    await loaded(viewer)
    h.frames.run(4)
    const n1 = groupOf(worldGroup(), 'n1')
    const risen = n1.scale.y
    expect(risen).toBeLessThan(0.99) // n1 is still rising (RISE_MS 900, 64 ms in)
    expect(withData(changeLayer(), 'nodeId').some((m) => m.userData.nodeId === 'g1')).toBe(true)
    const changing = viewer.drawn().changing
    expect(changing).toBeGreaterThan(0)
    const amber = seamColour(worldGroup(), 'b3') // b3 is a gap part
    const built = seamColour(worldGroup(), 'b1')
    expect(built).not.toEqual(amber)

    const objects = objectsOf(worldGroup())
    const watched = (['draw', 'stopChanges', 'keepGhosts', 'animateChanges', 'stopPulses', 'stopFlight', 'overview'] as const).map((k) => vi.spyOn(r, k))

    // CI's late answer: only b1's status changed.
    viewer.load(restatused, { animateFrom: after, statusOnly: true })
    h.frames.step()

    // No scene rebuild: every object of the world is the one it was, and none was added or dropped.
    const now = objectsOf(worldGroup())
    expect([...now].filter((o) => !objects.has(o)).length, 'objects the statusOnly load made').toBe(0)
    expect([...objects].filter((o) => !now.has(o)).length, 'objects the statusOnly load dropped').toBe(0)
    // Nothing under way was stopped or started again: the rise goes on from where it was, the fading part stays.
    for (const s of watched.slice(1)) expect(s).not.toHaveBeenCalled()
    expect(groupOf(worldGroup(), 'n1')).toBe(n1)
    expect(n1.scale.y).toBeGreaterThan(risen)
    expect(n1.scale.y).toBeLessThan(0.99)
    expect(withData(changeLayer(), 'nodeId').some((m) => m.userData.nodeId === 'g1')).toBe(true)
    expect(viewer.drawn().changing).toBe(changing)
    // The new status is drawn: b1 wears a gap part's amber outline.
    expect(seamColour(worldGroup(), 'b1')).toEqual(amber)

    // The rise ends on its own, as it would have without the statusOnly load.
    h.frames.run(60)
    expect(n1.scale.y).toBe(1)
    viewer.dispose()
  })
})

// OF-35, LEAD's fog ruling (12-11): the fog an answer runs cost a frame 100 ms of calls on the software floor, because
// viewer.apply(fog) drew the whole world again (redraw: threeRenderer's draw, every building, line and label made anew).
// A fog step changes only what the fog touches: the fogged buildings' looks (fill, seams, slab), their veils, and the
// slab of a district all in the fog. So each step, putting parts into the fog, a planned part among them, lifting it
// (an empty fog, reset, resetView), restyles the world in place: no draw, and every object of the world it had is kept.
describe('OF-35: a fog step restyles the world in place, never drawing it again', () => {
  it('counts no draw over every fog step, and keeps every object of the world but the veils it adds and takes', async () => {
    made.length = 0
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((type: string) => (type === '2d' ? null : { getExtension: () => null })) as never)
    const viewer = createWorldViewer(h.host, { reducedMotion: true })
    boxCanvas(h.host.querySelector('canvas') as HTMLCanvasElement, 800, 600)
    viewer.load(rich())
    await loaded(viewer)
    h.frames.run(30)
    expect(made).toHaveLength(1)
    const r = made[0]
    expect(viewer.drawn().wireframes).toEqual(['b4']) // the planned part, drawn as a wireframe
    const draw = vi.spyOn(r, 'draw')
    const restyle = vi.spyOn(r, 'restyle')
    // A fogged part wears no seal ring (sceneModel): the fog takes it and gives a new one back, as it adds and takes veils.
    // A district's slab (its hexagon batch and outline, drawn from far away) is built again when the look it shows changes
    // (rebuildSlabs: the slabs are batched by look); every building, floor, line and label stays the object it was.
    const ring = (o: THREE.Object3D): boolean => (o as THREE.Mesh).geometry?.type === 'TorusGeometry'
    const slab = (o: THREE.Object3D): boolean => o.parent === worldGroup() && o.renderOrder === LINE_ORDER / 2
    const objects = new Set([...objectsOf(worldGroup())].filter((o) => !ring(o) && !slab(o)))
    expect(objects.size).toBeGreaterThan(50)
    const sprites = (): number => [...objectsOf(worldGroup())].filter((o) => (o as THREE.Sprite).isSprite).length
    const rings = (): number => [...objectsOf(worldGroup())].filter(ring).length
    const veils = sprites()
    const sealed = rings()
    const kept = (): void => {
      const now = objectsOf(worldGroup())
      expect([...objects].filter((o) => !now.has(o)).map((o) => (o as THREE.Mesh).geometry?.type ?? o.type), 'objects of the world a fog step dropped').toEqual([])
    }
    const steps: Array<[string, () => Promise<void> | void, number]> = [
      ['two built parts into the fog', () => viewer.apply({ type: 'fog', ids: ['b1', 'b2'] }), 6],
      ['the planned part into the fog', () => viewer.apply({ type: 'fog', ids: ['b4'] }), 9],
      ['an empty fog lifts it', () => viewer.apply({ type: 'fog', ids: [] }), 0],
      ['a built part into the fog again', () => viewer.apply({ type: 'fog', ids: ['b3'] }), 3],
      ['reset lifts it', () => viewer.apply({ type: 'reset' }), 0],
      ['and the planned part into the fog again', () => viewer.apply({ type: 'fog', ids: ['b4'] }), 3],
      ['resetView lifts it', () => viewer.resetView(), 0],
    ]
    for (const [what, step, added] of steps) {
      await step()
      h.frames.run(4)
      expect(draw, `${what}: the world drawn again`).not.toHaveBeenCalled()
      expect(sprites() - veils, `${what}: the veils`).toBe(added)
      kept()
    }
    expect(restyle).toHaveBeenCalledTimes(steps.length)
    expect(rings()).toBe(sealed)
    expect(viewer.drawn().fogged).toEqual([])
    expect(viewer.drawn().wireframes).toEqual(['b4']) // out of the fog, the planned part is a wireframe again
    viewer.dispose()
  })
})
