// DRAG-RESID (option C): a regrouped world is built off the scene first (ThreeRenderer.prepare), the world shown left as
// it is (the doc, the selection, the card, the draw) until the renderer says the build is ready; then it is drawn in
// place as before (ls11), the selection following the part that took most of its files. One that arrives during a
// drag is built during it and drawn when the drag ends. A newer world drops the build under way.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RenderPick, ThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import type { SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import type { SceneText } from '../../../src/renderer/src/world/engine/threeRenderer'
import type { WorldDoc } from '../../../src/shared/world/types'
import { createWorldViewer, forgetWebGL } from '../../../src/renderer/src/world/engine/createWorldViewer'
import { building, rich } from './helpers'

const { createThreeRenderer } = vi.hoisted(() => ({ createThreeRenderer: vi.fn() }))
vi.mock('../../../src/renderer/src/world/engine/threeRenderer', () => ({ createThreeRenderer }))

type Next = { model: SceneModel; text: SceneText; allEdgeLabels: boolean } | null
/** A stand-in renderer with prepare: every call recorded, nothing drawn; each build's ready kept for the test to call. */
function fakeRenderer(host: HTMLElement) {
  const canvas = document.createElement('canvas')
  host.appendChild(canvas)
  let hit: RenderPick | null = null
  const readies: Array<() => void> = []
  const perf = { tier: 'high' as const, frames: 0, p50: 0, p95: 0, p99: 0, worst: 0, drops: 0, firstFrameMs: 0, resizeWorstMs: 0 }
  const r = {
    canvas,
    draw: vi.fn(), restyle: vi.fn(() => false), setTheme: vi.fn(), setRightReserve: vi.fn(), setBottomReserve: vi.fn(), setCardReserve: vi.fn(), setPanels: vi.fn(), setLabelScale: vi.fn(), setFocus: vi.fn(), setSelected: vi.fn(), setExploded: vi.fn(),
    prepare: vi.fn((next: Next, ready?: () => void) => { if (next && ready) readies.push(ready) }),
    getCamera: vi.fn(() => ({ pos: [1, 2, 3] as [number, number, number], target: [4, 5, 6] as [number, number, number] })), flyTo: vi.fn(async () => undefined),
    frame: vi.fn(async () => undefined), overview: vi.fn(async () => undefined), pulse: vi.fn(async () => undefined),
    stopPulses: vi.fn(), pick: vi.fn(() => hit), setCursor: vi.fn(), setHovered: vi.fn(), visibleIds: vi.fn(() => ['b1']), isShown: vi.fn(() => true),
    screenPoint: vi.fn(() => null), linePoints: vi.fn(() => []),
    drawnCounts: vi.fn(() => ({ processShells: 0, conduits: 0, changing: 0, tier: 'floors' as const, drawCalls: 0, triangles: 0, buildings: 0, districts: 0, slabs: 0, slabLooks: [], frames: 0, software: false, presented: 0, contextLost: false, perf })),
    perf: vi.fn(() => perf), setTier: vi.fn(), perfBegin: vi.fn(), perfEnd: vi.fn(() => ({ frames: 0, p50: 0, p95: 0, p99: 0, worst: 0 })),
    motionState: vi.fn(() => ({})),
    keepGhosts: vi.fn(), animateChanges: vi.fn(), stopChanges: vi.fn(), setPaused: vi.fn(), setTypingHold: vi.fn(), setReducedMotion: vi.fn(), requestFrame: vi.fn(), stopFlight: vi.fn(),
    dispose: vi.fn(() => { canvas.remove() }),
  }
  return { r, readies, aim: (h: RenderPick | null): void => { hit = h } }
}

/** rich() with files: b1 holds a, b, c; b2 holds d, e, g; b3 holds f. */
const before = (): WorldDoc => {
  const d = rich()
  const set = (id: string, members: string[]): void => { d.buildings.find((b) => b.id === id)!.members = members }
  set('b1', ['a.ts', 'b.ts', 'c.ts'])
  set('b2', ['d.ts', 'e.ts', 'g.ts'])
  set('b3', ['f.ts'])
  return d
}
/** The post-pass's regroup of before(): b2 is gone, d and e now in the new b5, g moved to b1. */
const regrouped = (from: WorldDoc): WorldDoc => {
  const d = JSON.parse(JSON.stringify(from)) as WorldDoc
  d.generatedAt += 1
  d.buildings = d.buildings.filter((b) => b.id !== 'b2')
  d.buildings.find((b) => b.id === 'b1')!.members = ['a.ts', 'b.ts', 'c.ts', 'g.ts']
  d.buildings.push(building('b5', { members: ['d.ts', 'e.ts'] }))
  d.edges = d.edges.map((e) => (e.to === 'b2' ? { ...e, to: 'b5' } : e.from === 'b2' ? { ...e, from: 'b5' } : e))
  d.districts = d.districts.map((x) => ({ ...x, members: x.members.map((m) => (m === 'b2' ? 'b5' : m)) }))
  const positions = { ...d.layout.positions, b5: d.layout.positions.b2 }
  delete positions.b2
  d.layout = { ...d.layout, positions }
  return d
}

function setup(doc: WorldDoc) {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ getExtension: () => null } as never)
  let fake: ReturnType<typeof fakeRenderer> | null = null
  createThreeRenderer.mockImplementation((host: HTMLElement) => { fake = fakeRenderer(host); return fake.r as unknown as ThreeRenderer })
  const host = document.createElement('div')
  document.body.appendChild(host)
  const cards: (string | null)[] = []
  const viewer = createWorldViewer(host, { reducedMotion: false, renderCard: (html) => { cards.push(html) } })
  viewer.load(doc)
  if (!fake) throw new Error('renderer not created')
  const f = fake as ReturnType<typeof fakeRenderer>
  const at = (type: string, init: MouseEventInit = {}): void => {
    f.r.canvas.dispatchEvent(new MouseEvent(type, { clientX: 10, clientY: 10, bubbles: true, ...init }))
  }
  return { viewer, host, cards, at, ...f }
}
const ids = (m: SceneModel): string[] => m.buildings.map((b) => b.id)
const moving = (r: ReturnType<typeof fakeRenderer>['r']) => [r.overview, r.frame, r.flyTo, r.stopFlight, r.stopPulses, r.stopChanges, r.animateChanges, r.keepGhosts]

beforeEach(() => { createThreeRenderer.mockReset() })
afterEach(() => {
  forgetWebGL()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('a regrouped world built off the scene (DRAG-RESID)', () => {
  it('is handed to prepare and changes nothing shown until it is ready; then it is drawn in place and the selection follows', () => {
    const a = before()
    const { viewer, r, readies, aim, at, cards } = setup(a)
    aim({ kind: 'node', id: 'b2' })
    at('dblclick') // opens b2 floor by floor and selects it
    expect(viewer.getSelection()).toEqual(['b2'])
    for (const f of [r.draw, r.setSelected, r.setExploded, r.prepare, ...moving(r)]) f.mockClear()
    const shown = cards.length
    viewer.load(regrouped(a), { animateFrom: a, regrouped: true })
    expect(r.prepare).toHaveBeenCalledTimes(1)
    const asked = r.prepare.mock.calls[0][0] as NonNullable<Next>
    expect(ids(asked.model)).toContain('b5')
    expect(ids(asked.model)).not.toContain('b2')
    expect(asked.allEdgeLabels).toBe(false)
    expect(r.draw, 'nothing drawn while it is built').not.toHaveBeenCalled()
    expect(viewer.getSelection(), 'the selection is the shown world\'s').toEqual(['b2'])
    expect(r.setSelected).not.toHaveBeenCalled()
    expect(r.setExploded).not.toHaveBeenCalled()
    expect(cards.length).toBe(shown)
    readies[readies.length - 1]()
    expect(r.draw).toHaveBeenCalledTimes(1)
    expect(r.draw.mock.calls[0][0]).toEqual(asked.model) // what was built is what is drawn
    expect(r.draw.mock.calls[0][1]).toEqual(asked.text)
    expect(viewer.getSelection()).toEqual(['b5'])
    expect(r.setSelected).toHaveBeenLastCalledWith('b5')
    expect(r.setExploded).toHaveBeenLastCalledWith('b5')
    expect(cards[cards.length - 1]).toContain('b5')
    for (const f of moving(r)) expect(f).not.toHaveBeenCalled()
  })

  it('one that arrives during a drag is built during it, and drawn when the drag ends', () => {
    const a = before()
    const { viewer, r, readies, at } = setup(a)
    at('pointerdown')
    for (const f of [r.draw, r.prepare, ...moving(r)]) f.mockClear()
    viewer.load(regrouped(a), { animateFrom: a, regrouped: true })
    expect(r.prepare, 'built while the drag goes on').toHaveBeenCalledTimes(1)
    readies[readies.length - 1]()
    expect(r.draw, 'ready, but the drag is under way').not.toHaveBeenCalled()
    at('pointerup')
    // The same world asked for again: the renderer hands back the build it kept (its ready, at once).
    expect(r.prepare).toHaveBeenCalledTimes(2)
    expect(r.prepare.mock.calls[1][0]).toEqual(r.prepare.mock.calls[0][0])
    readies[readies.length - 1]()
    expect(r.draw).toHaveBeenCalledTimes(1)
    for (const f of moving(r)) expect(f).not.toHaveBeenCalled()
  })

  it('a newer world drops the build under way: its ready, if it comes, does nothing', () => {
    const a = before()
    const { viewer, r, readies } = setup(a)
    viewer.load(regrouped(a), { animateFrom: a, regrouped: true })
    const stale = readies[readies.length - 1]
    const b = regrouped(a)
    const c = { ...b, generatedAt: b.generatedAt + 1 }
    r.prepare.mockClear()
    viewer.load(c, { animateFrom: a })
    expect(r.prepare).toHaveBeenCalledWith(null)
    r.draw.mockClear()
    stale()
    expect(r.draw).not.toHaveBeenCalled()
  })

  it('a status-only world that comes while the regrouped one is built is built in its place', () => {
    const a = before()
    const { viewer, r, readies } = setup(a)
    const b = regrouped(a)
    viewer.load(b, { animateFrom: a, regrouped: true })
    const stale = readies[readies.length - 1]
    const c = { ...b, generatedAt: b.generatedAt + 1 }
    viewer.load(c, { statusOnly: true })
    expect(r.prepare).toHaveBeenCalledTimes(2)
    r.draw.mockClear()
    stale()
    expect(r.draw, 'the first build is not drawn').not.toHaveBeenCalled()
    readies[readies.length - 1]()
    expect(r.draw).toHaveBeenCalledTimes(1)
    expect(ids(r.draw.mock.calls[0][0] as SceneModel)).toContain('b5')
  })
  it('a newer world that comes while a done build waits for the drag to end frees the build (prepare(null)), and the waiting world is never drawn', () => {
    const a = before()
    const { viewer, r, readies, at } = setup(a)
    at('pointerdown')
    viewer.load(regrouped(a), { animateFrom: a, regrouped: true })
    readies[readies.length - 1]() // done, and parked: the button is down
    r.prepare.mockClear()
    r.draw.mockClear()
    const c = { ...regrouped(a), generatedAt: a.generatedAt + 5 }
    viewer.load(c, { animateFrom: a })
    expect(r.prepare, 'the kept build is freed').toHaveBeenCalledWith(null)
    r.draw.mockClear()
    at('pointerup')
    expect(r.prepare, 'nothing waits for the end of the drag any more').toHaveBeenCalledTimes(1)
  })

  it('a status-only world of the same parts that comes while a done build waits is built in its place, as one that comes while it is built', () => {
    const a = before()
    const { viewer, r, readies, at } = setup(a)
    at('pointerdown')
    const b = regrouped(a)
    viewer.load(b, { animateFrom: a, regrouped: true })
    readies[readies.length - 1]()
    r.prepare.mockClear()
    r.draw.mockClear()
    viewer.load({ ...b, generatedAt: b.generatedAt + 1 }, { statusOnly: true })
    expect(r.prepare).toHaveBeenCalledTimes(1)
    expect(ids((r.prepare.mock.calls[0][0] as NonNullable<Next>).model), 'the regrouped world, not the old one').toContain('b5')
    expect(r.draw, 'drawn when the drag ends').not.toHaveBeenCalled()
    readies[readies.length - 1]()
    at('pointerup')
    readies[readies.length - 1]()
    expect(r.draw).toHaveBeenCalledTimes(1)
    expect(ids(r.draw.mock.calls[0][0] as SceneModel)).toContain('b5')
  })

  it('once a regrouped world is drawn, the renderer is told to keep no build (prepare(null) after the draw): one it did not take is freed', () => {
    const a = before()
    const { viewer, r, readies } = setup(a)
    viewer.load(regrouped(a), { animateFrom: a, regrouped: true })
    r.prepare.mockClear()
    readies[readies.length - 1]()
    expect(r.draw).toHaveBeenCalled()
    expect(r.prepare).toHaveBeenCalledWith(null)
    const drawn = r.draw.mock.invocationCallOrder[r.draw.mock.invocationCallOrder.length - 1]
    expect(r.prepare.mock.invocationCallOrder[0], 'after the draw').toBeGreaterThan(drawn)
  })
})
