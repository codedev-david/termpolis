// threeRenderer.setMarks: the signs over parts and lines in trouble. They stand where their part is drawn now, outlive a
// redraw, show far out too, and cost a resting map nothing while they do not change (A2.1).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import type { WorldMark } from '../../../src/shared/world/marks'
import { createThreeRenderer, type ThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import type { SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import { bldg, conduit, DEFAULT_OPTS, district, labelsOf, orb, resizeHost, sceneOf, smallText, withHarness } from './threeHarness'

vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: (await import('./threeHarness')).FakeWebGLRenderer }))
vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', async () => ({ EffectComposer: (await import('./threeHarness')).FakeEffectComposer }))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', async () => ({ RenderPass: (await import('./threeHarness')).FakeRenderPass }))
vi.mock('three/examples/jsm/postprocessing/UnrealBloomPass.js', async () => ({ UnrealBloomPass: (await import('./threeHarness')).FakeUnrealBloomPass }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', async () => ({ OutputPass: (await import('./threeHarness')).FakeOutputPass }))

const h = withHarness()
const mark = (id: string, over: Partial<WorldMark> = {}): WorldMark => ({ id, name: `Part ${id}`, level: 'bad', text: '14 errors', ...over })
const city = (over: Partial<SceneModel> = {}): SceneModel => ({
  districts: [district('d', [0, 0, 0], 20)], buildings: [bldg('p', [-4, 0, 0]), bldg('q', [6, 0, 4])],
  conduits: [conduit('e', [-4, 0, 0], [6, 0, 4])], orbs: [orb('o', [0, 0, 26])], ...over,
})
const signs = (): Array<THREE.Object3D & { element: HTMLElement }> => labelsOf(sceneOf(), 'mark')
const sign = (id: string): THREE.Object3D & { element: HTMLElement } => signs().find((s) => s.element.dataset.part === id)!
const beacons = (): THREE.InstancedMesh | undefined => {
  let out: THREE.InstancedMesh | undefined
  sceneOf().traverse((o) => { if (o.name === 'marks') out = o as THREE.InstancedMesh })
  return out
}
const beaconAt = (i: number): THREE.Vector3 => {
  const m = new THREE.Matrix4()
  beacons()!.getMatrixAt(i, m)
  return new THREE.Vector3().setFromMatrixPosition(m)
}
const step = (n = 3): void => { for (let i = 0; i < n; i++) h.frames.step() }

let r: ThreeRenderer
let clicked: string[]
beforeEach(() => {
  clicked = []
  resizeHost(h.host, 800, 600)
  r = createThreeRenderer(h.host, { ...DEFAULT_OPTS, quality: 'flat', reducedMotion: true, onEdgeLabel: (id) => clicked.push(id) })
  r.draw(city(), smallText())
  step()
})
afterEach(() => r.dispose())

describe('setMarks', () => {
  it('draws nothing at all until there is a sign', () => {
    expect(beacons()).toBeUndefined()
    r.setMarks([])
    expect(beacons()).toBeUndefined()
    expect(signs()).toEqual([])
  })

  it('stands a coloured beacon and a sign with the name and the trouble over the part, and over an outside service', () => {
    r.setMarks([mark('p'), mark('o', { level: 'warn', text: 'Slow: 2.3 s' })])
    step()
    expect(signs().map((s) => s.element.textContent)).toEqual(['Part p14 errors', 'Part oSlow: 2.3 s'])
    expect(beacons()!.count).toBe(2)
    const at = beaconAt(0)
    expect([at.x, at.z]).toEqual([-4, 0])
    expect(at.y).toBeGreaterThan(bldg('p', [-4, 0, 0]).height)
    expect(sign('p').position.y).toBeGreaterThan(at.y)
    expect([beaconAt(1).x, beaconAt(1).z]).toEqual([0, 26])
    const c = new THREE.Color()
    beacons()!.getColorAt(1, c)
    expect(c.getHexString()).toBe('ffb547')
    expect(sign('p').visible).toBe(true)
  })

  it('stands the sign of a line over its middle, with no name', () => {
    r.setMarks([mark('e', { name: '', text: 'Failing: 12%' })])
    step()
    expect(sign('e').element.textContent).toBe('Failing: 12%')
    expect(beaconAt(0).x).toBeCloseTo(1, 1)
  })

  it('hides a sign whose part is not on this map, and shows it once a redraw brings the part', () => {
    r.setMarks([mark('gone'), mark('p')])
    step()
    expect(sign('gone').visible).toBe(false)
    expect(beacons()!.count).toBe(1)
    expect(beaconAt(0).x).toBe(-4)
    r.draw(city({ buildings: [bldg('p', [-9, 0, 0]), bldg('gone', [3, 0, 3])], conduits: [] }), smallText())
    step()
    expect(beacons()!.count).toBe(2)
    expect([beaconAt(0).x, beaconAt(1).x]).toEqual([3, -9])
  })

  it('the sign of a part says its name, so the name is not shown twice, unless the part is selected', () => {
    const names = (): THREE.Object3D[] => labelsOf(sceneOf(), 'orb').filter((l) => l.parent!.position.z === 26)
    const name = (): boolean => names()[0].visible
    expect(names()).toHaveLength(1)
    expect(name()).toBe(true)
    r.setMarks([mark('o')])
    step()
    expect(name()).toBe(false)
    r.setSelected('o')
    step()
    expect(name()).toBe(true)
  })

  it('signs for parts that are not drawn now show nothing', () => {
    r.setMarks([mark('elsewhere')])
    step()
    expect(beacons()?.count ?? 0).toBe(0)
    expect(signs().filter((x) => x.visible)).toEqual([])
  })

  it('a click on a sign opens its part', () => {
    r.setMarks([mark('p')])
    step()
    sign('p').element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(clicked).toEqual(['p'])
  })

  it('the same signs again change nothing; other signs replace them; none takes them away and frees them', () => {
    r.setMarks([mark('p')])
    step()
    const first = sign('p')
    const last = (): string => { const n = r.wakeNotes!().slice(-1)[0]; return `${n.what} ${n.changed}` }
    r.setMarks([mark('p')])
    expect(sign('p')).toBe(first)
    expect(last()).toBe('setMarks false')
    r.setMarks([mark('q', { level: 'hint', text: 'Possible: call in a loop' })])
    step()
    expect(last()).toBe('setMarks true')
    expect(signs().map((s) => s.element.dataset.part)).toEqual(['q'])
    const geometry = vi.spyOn(beacons()!.geometry, 'dispose')
    const material = vi.spyOn(beacons()!.material as THREE.Material, 'dispose')
    r.setMarks([])
    step()
    expect([signs().length, beacons(), geometry.mock.calls.length, material.mock.calls.length]).toEqual([0, undefined, 1, 1])
    expect(h.host.querySelectorAll('.lw-mark')).toHaveLength(0)
  })

  it('dispose frees the signs', () => {
    r.setMarks([mark('p')])
    step()
    const geometry = vi.spyOn(beacons()!.geometry, 'dispose')
    r.dispose()
    expect(geometry).toHaveBeenCalledTimes(1)
  })
})
