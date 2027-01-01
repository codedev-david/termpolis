// DRAG-RESID (option C): a regrouped world is built off the scene first (ThreeRenderer.prepare), the world shown left as
// it is (the doc, the selection, the card, the draw) until the renderer says the build is ready; then it is drawn in
// place as before (ls11), the selection following the part that took most of its files. One that arrives during a
// drag is built during it and drawn when the drag ends. A newer world drops the build under way.
//
// Every other world is built the same way (the last describe): a map opening, or an agent's edit landing in it, built its
// whole city in one task, which held a busy Mac's window for 2 to 5 seconds.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RenderPick, ThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import type { SceneModel } from '../../../src/renderer/src/world/engine/sceneModel'
import type { SceneText } from '../../../src/renderer/src/world/engine/threeRenderer'
import type { WorldDoc } from '../../../src/shared/world/types'
import { createWorldViewer, forgetWebGL, type WorldGraphics, type WorldViewer } from '../../../src/renderer/src/world/engine/createWorldViewer'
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
    draw: vi.fn(), restyle: vi.fn(() => false), setTheme: vi.fn(), setRightReserve: vi.fn(), setBottomReserve: vi.fn(), setCardReserve: vi.fn(), setPanels: vi.fn(), setLabelScale: vi.fn(), setMarks: vi.fn(), setFocus: vi.fn(), setSelected: vi.fn(), setExploded: vi.fn(),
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

/** Every viewer a test made: one left running keeps a timer that fires after the file is over. */
const made: { dispose(): void }[] = []

/** A viewer asked for `doc`, its first world: still being built (`open` says it is ready). */
function opening(doc: WorldDoc) {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ getExtension: () => null } as never)
  let fake: ReturnType<typeof fakeRenderer> | null = null
  createThreeRenderer.mockImplementation((host: HTMLElement) => { fake = fakeRenderer(host); return fake.r as unknown as ThreeRenderer })
  const host = document.createElement('div')
  document.body.appendChild(host)
  const cards: (string | null)[] = []
  const viewer = createWorldViewer(host, { reducedMotion: false, renderCard: (html) => { cards.push(html) } })
  made.push(viewer)
  viewer.load(doc)
  if (!fake) throw new Error('renderer not created')
  const f = fake as ReturnType<typeof fakeRenderer>
  const at = (type: string, init: MouseEventInit = {}): void => {
    f.r.canvas.dispatchEvent(new MouseEvent(type, { clientX: 10, clientY: 10, bubbles: true, ...init }))
  }
  const open = (): void => { f.readies[f.readies.length - 1]() }
  return { viewer, host, cards, at, open, ...f }
}
/** The same with `doc` drawn. */
function setup(doc: WorldDoc) {
  const o = opening(doc)
  o.open()
  o.r.prepare.mockClear()
  return o
}
/** Whatever could go on without the build has gone on. */
const quiet = (): Promise<void> => new Promise((done) => { setTimeout(done, 0) })
const ids = (m: SceneModel): string[] => m.buildings.map((b) => b.id)
const moving = (r: ReturnType<typeof fakeRenderer>['r']) => [r.overview, r.frame, r.flyTo, r.stopFlight, r.stopPulses, r.stopChanges, r.animateChanges, r.keepGhosts]

beforeEach(() => { createThreeRenderer.mockReset() })
afterEach(() => {
  for (const v of made.splice(0)) v.dispose()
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

  it('showAll flies out to all of the newest world once it is drawn, and not away from a part that is open', async () => {
    const a = before()
    const { viewer, r, readies, aim, at } = setup(a)
    r.overview.mockClear()
    viewer.load(regrouped(a), { animateFrom: a, regrouped: true })
    viewer.showAll()
    await quiet()
    expect(r.overview, 'the new parts are not drawn yet').not.toHaveBeenCalled()
    readies[readies.length - 1]()
    await quiet()
    expect(r.overview).toHaveBeenCalledTimes(1)
    viewer.showAll()
    await quiet()
    expect(r.overview, 'nothing to wait for').toHaveBeenCalledTimes(2)
    aim({ kind: 'node', id: 'b1' })
    at('click')
    expect(viewer.getSelection()).toEqual(['b1'])
    viewer.showAll()
    await quiet()
    expect(r.overview).toHaveBeenCalledTimes(2)
  })

  it('showAll does nothing once the viewer is closed', async () => {
    const a = before()
    const { viewer, r } = setup(a)
    r.overview.mockClear()
    viewer.load(regrouped(a), { animateFrom: a, regrouped: true })
    viewer.showAll()
    viewer.dispose()
    viewer.showAll()
    await quiet()
    expect(r.overview).not.toHaveBeenCalled()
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
    const asked = r.prepare.mock.calls.length
    r.draw.mockClear()
    at('pointerup')
    expect(r.prepare, 'nothing waits for the end of the drag any more').toHaveBeenCalledTimes(asked)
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

/** before() with one more part, as an agent's edit leaves it. */
const grown = (from: WorldDoc, id = 'b9'): WorldDoc => {
  const d = JSON.parse(JSON.stringify(from)) as WorldDoc
  d.generatedAt += 1
  d.buildings.push(building(id))
  d.layout.positions[id] = [40, 0, 40]
  return d
}
const elsewhere = (from: WorldDoc): WorldDoc => ({ ...(JSON.parse(JSON.stringify(from)) as WorldDoc), projectKey: 'another' })
const drawnIds = (r: ReturnType<typeof fakeRenderer>['r'], n = 0): string[] => ids(r.draw.mock.calls[n][0] as SceneModel)
const layersOf = (host: HTMLElement): string[] => Array.from(host.children).filter((c) => c.tagName === 'CANVAS').map((c) => (c as HTMLElement).style.visibility)

describe('a map opening is built off the scene, so the window is never held for the whole city', () => {
  it('is handed to prepare, and nothing is drawn, or counted as drawn, until it is ready; then it is drawn from the overview', () => {
    const { viewer, r, open } = opening(before())
    expect(r.prepare).toHaveBeenCalledTimes(1)
    expect(r.draw).not.toHaveBeenCalled()
    expect(r.overview).not.toHaveBeenCalled()
    expect(r.setPaused, 'no frame of an empty map').toHaveBeenLastCalledWith(true)
    expect(viewer.drawn().arrival, 'not there yet').toBe('running')
    expect(viewer.loading?.()).toBe(true)
    const asked = r.prepare.mock.calls[0][0] as NonNullable<Next>
    open()
    expect(r.draw).toHaveBeenCalledTimes(1)
    expect(r.draw.mock.calls[0]).toEqual([asked.model, asked.text, asked.allEdgeLabels]) // what was built is what is drawn
    expect(r.overview).toHaveBeenCalledWith(true)
    expect(r.setPaused).toHaveBeenLastCalledWith(false)
    expect(r.prepare, 'the renderer keeps no build it did not draw').toHaveBeenLastCalledWith(null)
    expect(viewer.loading?.()).toBe(false)
  })

  it('stays paused once drawn when the host paused it meanwhile, and starts when the host lets it', () => {
    const { viewer, r, open } = opening(before())
    viewer.setPaused(true)
    viewer.setPaused(false)
    expect(r.setPaused, 'nothing to show yet').toHaveBeenLastCalledWith(true)
    viewer.setPaused(true)
    open()
    expect(r.setPaused).toHaveBeenLastCalledWith(true)
    viewer.setPaused(false)
    expect(r.setPaused).toHaveBeenLastCalledWith(false)
  })

  it.each([
    ['the camera asked for', (v: ReturnType<typeof createWorldViewer>) => { v.cameraState() }],
    ['a point asked for', (v: ReturnType<typeof createWorldViewer>) => { v.screenPoint('b1') }],
    ['a line asked for', (v: ReturnType<typeof createWorldViewer>) => { v.linePoints('e1') }],
    ['a pick', (v: ReturnType<typeof createWorldViewer>) => { v.pickAt(1, 1) }],
  ])('%s needs the map: it is drawn at once, and its ready, when it comes, does nothing', (_what, need) => {
    const { viewer, r, open } = opening(before())
    need(viewer)
    expect(r.draw).toHaveBeenCalledTimes(1)
    expect(r.overview).toHaveBeenCalledTimes(1)
    open()
    expect(r.draw).toHaveBeenCalledTimes(1)
  })

  // Drawn at once for an answer, the rest of the build and its compile were one stop, 4 s on a slow Mac.
  it.each([
    ['an action', (v: WorldViewer) => v.apply({ type: 'openCard', id: 'b1' }), (v: WorldViewer) => v.getSelection()[0] === 'b1'],
    ['a played action', (v: WorldViewer) => v.play([{ type: 'openCard', id: 'b1' }]), (v: WorldViewer) => v.getSelection()[0] === 'b1'],
    ['a saved view', (v: WorldViewer) => v.setCamera({ pos: [9, 2, 3], target: [0, 0, 0] }, true),
      (_v: WorldViewer, r: ReturnType<typeof fakeRenderer>['r']) => r.flyTo.mock.calls.length === 1],
  ])('%s asked for while it opens waits for it, never forcing the rest of the build, and is done once it is drawn', async (_what, ask, done) => {
    const { viewer, r, open } = opening(before())
    const asked = ask(viewer)
    await quiet()
    expect(r.draw).not.toHaveBeenCalled()
    expect(done(viewer, r)).toBe(false)
    open()
    await asked
    expect(r.draw).toHaveBeenCalledTimes(1)
    expect(done(viewer, r)).toBe(true)
  })

  it('a question asked while it opens is told of every part in it, as the overview it opens to shows, and forces nothing', () => {
    const { viewer, r, open } = opening(before())
    expect(viewer.cameraRegion()).toEqual(expect.arrayContaining(['b1', 'b2', 'e1']))
    expect(r.draw).not.toHaveBeenCalled()
    open()
    expect(viewer.cameraRegion()).toEqual(r.visibleIds())
  })

  it('actions asked for while it opens are done in the order asked', async () => {
    const { viewer, open } = opening(before())
    const all = [viewer.apply({ type: 'openCard', id: 'b1' }), viewer.apply({ type: 'openCard', id: 'b2' })]
    open()
    await Promise.all(all)
    expect(viewer.getSelection()).toEqual(['b2'])
  })

  it('of two plays asked for while it opens, only the newer is played', async () => {
    const { viewer, r, open } = opening(before())
    const all = [viewer.play([{ type: 'focus', ids: ['b1'] }]), viewer.play([{ type: 'focus', ids: ['b2'] }])]
    open()
    await Promise.all(all)
    expect(r.frame.mock.calls.map((c) => (c as unknown[])[0])).toEqual([['b2']])
  })

  it.each([
    ['cancelled', (v: WorldViewer) => { v.cancelActions() }],
    ['the view taken down', (v: WorldViewer) => { v.dispose() }],
    ['another project opened', (v: WorldViewer) => { v.load(elsewhere(before())) }],
  ])('%s while they wait: every one settles at once and none is done, then or later', async (_what, stop) => {
    const { viewer, r, open } = opening(before())
    const all = [
      viewer.apply({ type: 'openCard', id: 'b1' }), viewer.play([{ type: 'focus', ids: ['b1'] }]),
      viewer.setCamera({ pos: [9, 2, 3], target: [0, 0, 0] }, true),
    ]
    stop(viewer)
    await Promise.all(all)
    open()
    await quiet()
    expect(viewer.getSelection()).toEqual([])
    expect(r.frame).not.toHaveBeenCalled()
    expect(r.flyTo).not.toHaveBeenCalled()
  })

  it('an action that waits for a second world is done though that one only restyles the first in place', async () => {
    const a = before()
    const { viewer, r, open } = opening(a)
    viewer.load({ ...a, generatedAt: a.generatedAt + 1 }, { statusOnly: true })
    const asked = viewer.apply({ type: 'openCard', id: 'b1' })
    r.restyle.mockReturnValue(true)
    open()
    await quiet()
    expect(viewer.getSelection()).toEqual(['b1'])
    await asked
    expect(r.draw).toHaveBeenCalledTimes(1)
  })

  it('a play asked for while a second world waits is played once that one is there, not on the first', async () => {
    const a = before()
    const { viewer, r, open } = opening(a)
    viewer.load(grown(a), { animateFrom: a })
    const asked = viewer.play([{ type: 'openCard', id: 'b9' }])
    open()
    await quiet()
    expect(viewer.getSelection(), 'the first world has no such part').toEqual([])
    open()
    await asked
    expect(viewer.getSelection()).toEqual(['b9'])
    expect(r.draw).toHaveBeenCalledTimes(2)
  })

  it('an action waits for the newest world there was when it was asked for, and not for those that come after', async () => {
    const a = before()
    const { viewer, open } = opening(a)
    const b = grown(a)
    viewer.load(b, { animateFrom: a })
    const asked = viewer.apply({ type: 'openCard', id: 'b9' })
    open()
    await quiet()
    expect(viewer.getSelection(), 'the first world has no such part').toEqual([])
    viewer.load(grown(b, 'b10'), { animateFrom: b })
    open()
    await asked
    expect(viewer.getSelection()).toEqual(['b9'])
    expect(viewer.loading?.(), 'the last one is still being built').toBe(true)
  })

  it('a switch thrown while it opens is in the world built', () => {
    const { viewer, r, open } = opening(before())
    viewer.setLayers({ allLineLabels: true })
    expect(r.draw).not.toHaveBeenCalled()
    expect(r.prepare).toHaveBeenCalledTimes(2)
    expect((r.prepare.mock.calls[1][0] as NonNullable<Next>).allEdgeLabels).toBe(true)
    open()
    expect(r.draw.mock.calls[0][2]).toBe(true)
  })

  it('a newer world of the project that comes while it opens waits its turn, so worlds coming one after another never keep the map from opening', () => {
    const a = before()
    const { viewer, r, readies, open } = opening(a)
    const b = grown(a)
    viewer.load(b, { animateFrom: a })
    expect(r.prepare).toHaveBeenCalledTimes(1)
    open()
    expect(drawnIds(r)).not.toContain('b9')
    expect(readies).toHaveLength(2)
    expect(viewer.loading?.()).toBe(true)
    open()
    expect(drawnIds(r, 1)).toContain('b9')
    expect(r.animateChanges).toHaveBeenCalledTimes(1)
    expect(viewer.loading?.()).toBe(false)
  })

  it('another project asked for while it opens takes its place: the first is never drawn', () => {
    const a = before()
    const { viewer, r, readies, open } = opening(a)
    viewer.load(grown(a), { animateFrom: a })
    viewer.load(elsewhere(grown(a, 'z1')))
    readies[0]()
    expect(r.draw).not.toHaveBeenCalled()
    open()
    expect(r.draw).toHaveBeenCalledTimes(1)
    expect(drawnIds(r)).toContain('z1')
    expect(viewer.loading?.()).toBe(false)
  })

  it('the first-frame watchdog does not count the time it is built in', () => {
    vi.useFakeTimers()
    try {
      const { r, open } = opening(before())
      vi.advanceTimersByTime(20_000)
      expect(r.setTier, 'no tier given up for a map not drawn yet').not.toHaveBeenCalled()
      open()
      vi.advanceTimersByTime(5_000)
      expect(r.setTier).toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a map closed while it opens draws nothing', () => {
    const { viewer, r, open } = opening(before())
    viewer.dispose()
    open()
    expect(r.draw).not.toHaveBeenCalled()
  })

  it('a world the 3D map cannot draw when its turn comes is shown on the 2D map', () => {
    const { host, r, open } = opening(before())
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    r.draw.mockImplementation(() => { throw new Error('no') })
    open()
    expect(said).toHaveBeenCalled()
    expect(r.dispose).toHaveBeenCalled()
    expect(host.querySelector('section.world-fallback')).not.toBeNull()
  })

  it('graphics given up by the draw itself leave it on the 2D map', () => {
    const { host, r, open } = opening(before())
    const lost = (createThreeRenderer.mock.calls[0][1] as { onContextLost: () => void }).onContextLost
    r.draw.mockImplementation(() => { lost(); lost() })
    open()
    expect(r.dispose).toHaveBeenCalledTimes(1)
    expect(host.querySelector('section.world-fallback [data-id="b1"]')).not.toBeNull()
  })

  it('graphics given up while it opens show it, and what waited behind it, on the 2D map', () => {
    vi.useFakeTimers()
    try {
      const a = before()
      const { viewer, host, r, open } = opening(a)
      viewer.load(grown(a), { animateFrom: a })
      const lost = (createThreeRenderer.mock.calls[0][1] as { onContextLost: () => void }).onContextLost
      lost()
      lost()
      expect(r.dispose).toHaveBeenCalled()
      expect(host.querySelector('section.world-fallback [data-id="b9"]')).not.toBeNull()
      open()
      expect(r.draw).not.toHaveBeenCalled()
      expect(viewer.loading?.()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a newer world is built off the scene too', () => {
  it('an edit: the map stays as it is, in use, until it is ready; then its parts rise and pulse, the view and the card kept', () => {
    const a = before()
    const { viewer, host, r, open, aim, at } = setup(a)
    aim({ kind: 'node', id: 'b1' })
    at('click')
    for (const f of [r.draw, r.setPaused, ...moving(r)]) f.mockClear()
    viewer.load(grown(a), { animateFrom: a })
    expect(r.prepare).toHaveBeenCalledTimes(1)
    expect(r.draw).not.toHaveBeenCalled()
    expect(r.keepGhosts).not.toHaveBeenCalled()
    expect(r.setPaused, 'the map shown goes on').not.toHaveBeenCalled()
    expect(layersOf(host)).toEqual([''])
    viewer.cameraState()
    viewer.screenPoint('b1')
    expect(r.draw, 'read from the map shown').not.toHaveBeenCalled()
    open()
    expect(drawnIds(r)).toContain('b9')
    expect(r.keepGhosts).toHaveBeenCalledTimes(1)
    expect(r.animateChanges).toHaveBeenCalledTimes(1)
    expect(r.overview).not.toHaveBeenCalled()
    expect(viewer.getSelection()).toEqual(['b1'])
  })

  it.each([
    ['two edits: the newest is drawn, changed since the world shown', {}, {}, true],
    ['an edit and then a new test status: still an edit', {}, { statusOnly: true as const }, true],
    ['two regroups: drawn in place', { regrouped: true as const }, { regrouped: true as const }, false],
    ['a regroup and then a new test status: drawn in place', { regrouped: true as const }, { statusOnly: true as const }, false],
  ])('that waited behind another is replaced by a newer one: %s', (_what, first, second, moves) => {
    const a = before()
    const { viewer, r, open } = setup(a)
    const [b, c, d] = [grown(a), grown(a, 'c9'), grown(a, 'd9')]
    viewer.load(b, { animateFrom: a })
    viewer.load(c, { animateFrom: b, ...first })
    viewer.load(d, { ...second })
    open()
    for (const f of [r.draw, r.animateChanges, r.keepGhosts]) f.mockClear()
    open()
    expect(r.draw).toHaveBeenCalledTimes(1)
    expect(drawnIds(r)).toContain('d9')
    expect(drawnIds(r)).not.toContain('c9')
    expect(r.animateChanges).toHaveBeenCalledTimes(moves ? 1 : 0)
  })

  it('a regroup that replaces an edit still waiting is followed: the selection goes where its files went, its card open', () => {
    const a = before()
    const { viewer, r, cards, aim, at, open } = setup(a)
    aim({ kind: 'node', id: 'b2' })
    at('dblclick') // opens b2 floor by floor and selects it
    expect(viewer.getSelection()).toEqual(['b2'])
    const picked = vi.fn()
    viewer.on('select', picked)
    const [b, c] = [grown(a), grown(a, 'c9')]
    viewer.load(b, { animateFrom: a })
    viewer.load(c, { animateFrom: b })
    viewer.load(regrouped(c), { animateFrom: c, regrouped: true })
    open()
    expect(viewer.getSelection()).toEqual(['b2'])
    open()
    expect(viewer.getSelection()).toEqual(['b5'])
    expect(picked).toHaveBeenCalledTimes(1)
    expect(cards[cards.length - 1]).not.toBeNull()
    expect(r.setExploded).toHaveBeenLastCalledWith('b5')
  })

  it('and one whose files are all gone closes its card, said once', () => {
    const a = before()
    const { viewer, cards, open } = setup(a)
    void viewer.apply({ type: 'openCard', id: 'b2' })
    const picked = vi.fn()
    viewer.on('select', picked)
    const [b, c] = [grown(a), grown(a, 'c9')]
    viewer.load(b, { animateFrom: a })
    viewer.load(c, { animateFrom: b })
    const d = regrouped(c)
    d.buildings = d.buildings.filter((x) => x.id !== 'b5')
    d.buildings.find((x) => x.id === 'b1')!.members = ['a.ts', 'b.ts', 'c.ts']
    d.edges = d.edges.filter((e) => e.from !== 'b5' && e.to !== 'b5')
    viewer.load(d, { animateFrom: c, regrouped: true })
    open()
    open()
    expect(viewer.getSelection()).toEqual([])
    expect(picked).toHaveBeenCalledTimes(1)
    expect(cards[cards.length - 1]).toBeNull()
  })

  it('new test statuses that come one after another behind an edit are restyled in place, the newest only', () => {
    const a = before()
    const { viewer, r, open } = setup(a)
    const b = grown(a)
    viewer.load(b, { animateFrom: a })
    viewer.load({ ...b, generatedAt: b.generatedAt + 1 }, { statusOnly: true })
    viewer.load({ ...b, generatedAt: b.generatedAt + 2 }, { statusOnly: true })
    r.restyle.mockReturnValue(true)
    open()
    expect(r.restyle).toHaveBeenCalledTimes(1)
    expect(viewer.loading?.()).toBe(false)
  })

  it('a card asked for in it is found, once it is drawn', async () => {
    const a = before()
    const { viewer, r, open } = setup(a)
    r.draw.mockClear()
    viewer.load(grown(a), { animateFrom: a })
    const asked = viewer.apply({ type: 'openCard', id: 'b9' })
    await quiet()
    expect(r.draw).not.toHaveBeenCalled()
    open()
    await asked
    expect(r.draw).toHaveBeenCalledTimes(1)
    expect(viewer.getSelection()).toEqual(['b9'])
  })

  it('a switch thrown meanwhile shows on the map there is, and in the one being built', () => {
    const a = before()
    const { viewer, r, open } = setup(a)
    r.draw.mockClear()
    viewer.load(grown(a), { animateFrom: a })
    r.restyle.mockReturnValue(true)
    viewer.setLayers({ allLineLabels: true })
    expect((r.restyle.mock.calls as unknown[][]).at(-1)?.[2]).toBe(true)
    expect(r.draw).not.toHaveBeenCalled()
    expect((r.prepare.mock.calls[1][0] as NonNullable<Next>).allEdgeLabels).toBe(true)
    open()
    expect(r.draw).toHaveBeenCalledTimes(1)
    expect(drawnIds(r)).toContain('b9')
  })

  it('another project: the old one\'s map is put away at once, its card closed, and the new one opens from the overview', () => {
    const a = before()
    const { viewer, host, r, open, cards, aim, at } = setup(a)
    aim({ kind: 'node', id: 'b1' })
    at('click')
    const picks: unknown[] = []
    viewer.on('select', (s) => picks.push(s))
    r.draw.mockClear()
    r.overview.mockClear()
    viewer.load(elsewhere(a))
    expect(layersOf(host)).toEqual(['hidden'])
    expect(r.setPaused).toHaveBeenLastCalledWith(true)
    expect(cards[cards.length - 1]).toBeNull()
    expect(picks).toEqual([null])
    expect(r.draw).not.toHaveBeenCalled()
    open()
    expect(layersOf(host)).toEqual([''])
    expect(r.draw).toHaveBeenCalledTimes(1)
    expect(r.overview).toHaveBeenCalledWith(true)
    expect(r.setPaused).toHaveBeenLastCalledWith(false)
  })
})

// Seen on a Mac with its memory full (2026-12-24): a click on "Labels" built every connection on the map in one task and
// held the window for 6.6 seconds.
describe('a map whose graphics come back after a loss is built off the scene too', () => {
  type Gl = { onContextLost: () => void; onContextRestored: () => boolean | void }
  const gl = (): Gl => createThreeRenderer.mock.calls[0][1] as Gl
  const lossOf = (viewer: ReturnType<typeof createWorldViewer>): WorldGraphics[] => {
    const seen: WorldGraphics[] = []
    viewer.on('graphics', (g) => { seen.push(g) })
    gl().onContextLost()
    return seen
  }

  it('it stays put away, no frame drawn, until the build is ready; then it is drawn once and said back', () => {
    const { viewer, r, open } = setup(before())
    const seen = lossOf(viewer)
    r.draw.mockClear()
    r.setPaused.mockClear()
    expect(gl().onContextRestored(), 'the renderer is told the world is drawn for it').toBe(true)
    expect(r.draw).not.toHaveBeenCalled()
    expect(r.prepare).toHaveBeenCalledTimes(1)
    expect(r.setPaused).toHaveBeenLastCalledWith(true)
    expect(seen).toEqual(['lost'])
    expect(viewer.loading?.()).toBe(true)
    open()
    expect(r.draw).toHaveBeenCalledTimes(1)
    expect(r.setPaused).toHaveBeenLastCalledWith(false)
    expect(seen).toEqual(['lost', 'restored'])
  })

  it('a host that pauses and starts it meanwhile starts no frame before the world is there; paused, it stays so', () => {
    const { viewer, r, open } = setup(before())
    lossOf(viewer)
    gl().onContextRestored()
    viewer.setPaused(true)
    viewer.setPaused(false)
    expect(r.setPaused).toHaveBeenLastCalledWith(true)
    viewer.setPaused(true)
    open()
    expect(r.setPaused).toHaveBeenLastCalledWith(true)
  })

  it('with another project opening, that one is built on the new context and drawn', () => {
    const { viewer, r, open } = setup(before())
    const other = { ...before(), projectKey: 'other' }
    viewer.load(other)
    const seen = lossOf(viewer)
    r.draw.mockClear()
    expect(gl().onContextRestored()).toBe(true)
    open()
    expect(r.draw).toHaveBeenCalledTimes(1)
    expect(seen).toEqual(['lost', 'restored'])
    expect(viewer.loading?.()).toBe(false)
  })

  it('one the 3D map cannot draw is shown on the 2D map', () => {
    const { host, viewer, r, open } = setup(before())
    const seen = lossOf(viewer)
    gl().onContextRestored()
    r.draw.mockImplementation(() => { throw new Error('gone again') })
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    open()
    expect(seen).toEqual(['lost', 'flat'])
    expect(host.querySelector('section.world-fallback')).not.toBeNull()
  })
})

describe('a switch or a theme that needs the map drawn anew is built off the scene too', () => {
  const asked = (r: ReturnType<typeof fakeRenderer>['r'], i = -1) => (r.prepare.mock.calls.filter((c) => c[0] !== null).at(i) as [NonNullable<Next>])[0]

  it('a switch: the map stays as it is until the build is ready, and is drawn once with what is selected kept', async () => {
    const { viewer, r, open } = setup(before())
    await viewer.apply({ type: 'openCard', id: 'b1' })
    r.draw.mockClear()
    r.setSelected.mockClear()
    viewer.setLayers({ processes: true })
    expect(r.draw).not.toHaveBeenCalled()
    expect(r.prepare).toHaveBeenCalledTimes(1)
    expect(viewer.loading?.()).toBe(true)
    open()
    expect(r.draw).toHaveBeenCalledTimes(1)
    expect(r.draw.mock.calls[0][0]).toEqual(asked(r).model)
    expect(r.setSelected).toHaveBeenLastCalledWith('b1')
    expect(viewer.loading?.()).toBe(false)
    expect(r.prepare).toHaveBeenLastCalledWith(null)
  })

  it('a second switch thrown before the first is drawn is in the one build drawn', () => {
    const { viewer, r, readies, open } = setup(before())
    r.draw.mockClear()
    viewer.setLayers({ processes: true })
    viewer.setLayers({ allLineLabels: true })
    expect(asked(r).allEdgeLabels).toBe(true)
    open()
    readies[readies.length - 2]()
    expect(r.draw, 'the build replaced says nothing').toHaveBeenCalledTimes(1)
    expect(r.draw.mock.calls[0][2]).toBe(true)
  })

  it('a theme: the renderer is told to wear it with the next world drawn, and the world is built in it', () => {
    const { viewer, r, open } = setup(before())
    r.draw.mockClear()
    viewer.setTheme('blueprint')
    expect(r.setTheme).toHaveBeenLastCalledWith('blueprint', expect.anything(), true)
    expect(r.draw).not.toHaveBeenCalled()
    open()
    expect(r.draw).toHaveBeenCalledTimes(1)
    r.prepare.mockClear()
    viewer.setTheme('blueprint')
    expect(r.prepare, 'the theme there is already').not.toHaveBeenCalled()
  })

  it('fog lifted in place while a theme is built is lifted in the world built', async () => {
    const { viewer, r, open } = setup(before())
    r.draw.mockClear()
    viewer.setTheme('blueprint')
    r.restyle.mockReturnValue(true)
    const asked1 = viewer.apply({ type: 'fog', ids: ['b1'] })
    open()
    await asked1
    r.draw.mockClear()
    viewer.setTheme('holotable')
    r.restyle.mockClear()
    await viewer.apply({ type: 'fog', ids: [] })
    expect(r.restyle).toHaveBeenCalledTimes(1)
    expect(asked(r).model.buildings.some((b) => b.look === 'fog')).toBe(false)
    open()
    expect(r.draw.mock.calls[0][0]).toEqual(asked(r).model)
  })

  it('a card or a highlight asked for meanwhile waits for the new map, and finds it', async () => {
    const { viewer, r, open } = setup(before())
    r.draw.mockClear()
    viewer.setLayers({ processes: true })
    const asked = viewer.apply({ type: 'focus', ids: ['b1'] })
    await quiet()
    expect(r.draw).not.toHaveBeenCalled()
    open()
    await asked
    expect(r.draw).toHaveBeenCalledTimes(1)
    expect(r.draw.mock.invocationCallOrder[0]).toBeLessThan(r.frame.mock.invocationCallOrder.at(-1) as number)
    expect(viewer.loading?.()).toBe(false)
  })

  it('a regrouped world being built takes the switch, and is still drawn', () => {
    const a = before()
    const { viewer, r, open } = setup(a)
    r.draw.mockClear()
    viewer.load(regrouped(a), { regrouped: true })
    viewer.setLayers({ allLineLabels: true })
    expect(ids(asked(r).model)).toContain('b5')
    expect(asked(r).allEdgeLabels).toBe(true)
    open()
    expect(r.draw).toHaveBeenCalledTimes(1)
    expect(drawnIds(r)).toContain('b5')
  })

  it('a highlight asked for while both wait is lit once the regrouped world, with the switch, is drawn', async () => {
    const a = before()
    const { viewer, r, open } = setup(a)
    viewer.load(regrouped(a), { regrouped: true })
    viewer.setLayers({ processes: true })
    r.draw.mockClear()
    r.prepare.mockClear()
    const asked = viewer.apply({ type: 'highlight', ids: ['b1'] })
    await quiet()
    expect(r.draw).not.toHaveBeenCalled()
    expect(r.prepare).not.toHaveBeenCalled()
    open()
    await asked
    expect(r.draw).toHaveBeenCalledTimes(1)
    expect(drawnIds(r)).toContain('b5')
  })

  it('a theme chosen while a newer world is built over the one shown: the newer one is built in it, and drawn once', () => {
    const a = before()
    const { viewer, r, open } = setup(a)
    viewer.load(grown(a), { animateFrom: a })
    const newer = ids(asked(r).model)
    expect(newer, 'another world than the one shown').not.toEqual(drawnIds(r))
    const builds = r.prepare.mock.calls.length
    r.draw.mockClear()
    viewer.setTheme('blueprint')
    expect(r.prepare.mock.calls.length, 'built again').toBe(builds + 1)
    expect(ids(asked(r).model)).toEqual(newer)
    expect(r.draw).not.toHaveBeenCalled()
    open()
    expect(r.draw).toHaveBeenCalledTimes(1)
    expect(drawnIds(r)).toEqual(newer)
    expect(viewer.loading?.()).toBe(false)
  })

  it('a theme chosen while the map opens is in the world built', () => {
    const { viewer, r, open } = opening(before())
    viewer.setTheme('blueprint')
    expect(r.draw).not.toHaveBeenCalled()
    expect(r.prepare).toHaveBeenCalledTimes(2)
    open()
    expect(r.draw).toHaveBeenCalledTimes(1)
  })

  it('a map closed meanwhile draws nothing; one the 3D map cannot draw is shown on the 2D map', () => {
    const a = setup(before())
    a.r.draw.mockClear()
    a.viewer.setLayers({ processes: true })
    a.viewer.dispose()
    a.open()
    expect(a.r.draw).not.toHaveBeenCalled()
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const b = setup(before())
    b.viewer.setLayers({ processes: true })
    b.r.draw.mockImplementation(() => { throw new Error('boom') })
    b.open()
    expect(said).toHaveBeenCalled()
    expect(b.host.querySelector('section.world-fallback')).not.toBeNull()
    expect(b.viewer.loading?.()).toBe(false)
  })
})

describe('what waits for a world being built', () => {
  it('a part clicked on the map meanwhile stays open: the older choice does not take its place', async () => {
    const { viewer, aim, at, open } = setup(before())
    viewer.setLayers({ processes: true })
    const older = viewer.apply({ type: 'openCard', id: 'b1' })
    aim({ kind: 'node', id: 'b3' })
    for (const type of ['pointerdown', 'pointerup', 'click']) at(type)
    expect(viewer.getSelection()).toEqual(['b3'])
    open()
    await older
    expect(viewer.getSelection()).toEqual(['b3'])
  })

  it('goes on when the world behind that one is dropped for one shown in place: none is left to wait for', async () => {
    const a = before()
    const { viewer, r, open } = setup(a)
    const b = { ...grown(a), generatedAt: a.generatedAt + 1 }
    viewer.load(b, { animateFrom: a })
    viewer.load(regrouped(b), { animateFrom: b, regrouped: true })
    let shown = false
    void viewer.apply({ type: 'openCard', id: 'b1' }).then(() => { shown = true })
    open()
    await quiet()
    expect(shown).toBe(false)
    r.restyle.mockReturnValue(true)
    viewer.load({ ...b, generatedAt: b.generatedAt + 1 }, { statusOnly: true })
    await quiet()
    expect(shown).toBe(true)
  })
  it('waits on for a status-only world the renderer cannot restyle in place: it is drawn once it is built', async () => {
    const a = before()
    const { viewer, r, open } = setup(a)
    const b = { ...grown(a), generatedAt: a.generatedAt + 1 }
    viewer.load(b, { animateFrom: a })
    viewer.load(regrouped(b), { animateFrom: b, regrouped: true })
    let shown = false
    void viewer.apply({ type: 'openCard', id: 'b1' }).then(() => { shown = true })
    open()
    await quiet()
    r.restyle.mockReturnValue(false)
    viewer.load({ ...b, generatedAt: b.generatedAt + 1 }, { statusOnly: true })
    await quiet()
    expect(shown, 'the world it waits for is still being built').toBe(false)
    open()
    await quiet()
    expect(shown).toBe(true)
  })
})
