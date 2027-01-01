// ls11: the building-cap post-pass regroups a world a moment after it is shown (a few files move between buildings).
// Loaded with `regrouped`, it is drawn in place over a stand-in renderer: the camera never moves, nothing under way is
// stopped, nothing rises or pulses and no toast shows; the selection and the open building stay, and one the regroup
// took away follows the part that took most of its files. While a button is down (a drag) the world waits.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RenderPick, ThreeRenderer } from '../../../src/renderer/src/world/engine/threeRenderer'
import type { WorldDoc } from '../../../src/shared/world/types'
import { createWorldViewer, forgetWebGL, regroupFollow, type WorldSelection } from '../../../src/renderer/src/world/engine/createWorldViewer'
import { building, rich } from './helpers'
import { createElement } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { WorldPaneDivider } from '../../../src/renderer/src/components/World/WorldPaneDivider'

const { createThreeRenderer } = vi.hoisted(() => ({ createThreeRenderer: vi.fn() }))
vi.mock('../../../src/renderer/src/world/engine/threeRenderer', () => ({ createThreeRenderer }))

/** A stand-in renderer: every call recorded, nothing drawn. */
function fakeRenderer(host: HTMLElement) {
  const canvas = document.createElement('canvas')
  host.appendChild(canvas)
  let hit: RenderPick | null = null
  const perf = { tier: 'high' as const, frames: 0, p50: 0, p95: 0, p99: 0, worst: 0, drops: 0, firstFrameMs: 0, resizeWorstMs: 0 }
  const r = {
    canvas,
    draw: vi.fn(), setTheme: vi.fn(), setRightReserve: vi.fn(), setBottomReserve: vi.fn(), setCardReserve: vi.fn(), setPanels: vi.fn(), setLabelScale: vi.fn(), setMarks: vi.fn(), setFocus: vi.fn(), setSelected: vi.fn(), setExploded: vi.fn(),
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
  return { r, aim: (h: RenderPick | null): void => { hit = h } }
}

/** Every viewer setup made: one left running keeps a timer that fires after the file is over. */
const running: { dispose(): void }[] = []

/** rich() with files: b1 holds a, b, c; b2 holds d, e, g; b3 holds f. */
const before = (): WorldDoc => {
  const d = rich()
  const set = (id: string, members: string[]): void => { d.buildings.find((b) => b.id === id)!.members = members }
  set('b1', ['a.ts', 'b.ts', 'c.ts'])
  set('b2', ['d.ts', 'e.ts', 'g.ts'])
  set('b3', ['f.ts'])
  return d
}
/** The post-pass's regroup of before(): b2 is gone, d and e now in the new b5, g moved to b1. Same files, same round. */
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
  const sels: (WorldSelection | null)[] = []
  const viewer = createWorldViewer(host, { reducedMotion: false, renderCard: (html) => { cards.push(html) } })
  running.push(viewer)
  viewer.on('select', (s) => { sels.push(s) })
  viewer.load(doc)
  if (!fake) throw new Error('renderer not created')
  const f = fake as ReturnType<typeof fakeRenderer>
  const at = (type: string, init: MouseEventInit = {}): void => {
    f.r.canvas.dispatchEvent(new MouseEvent(type, { clientX: 10, clientY: 10, bubbles: true, ...init }))
  }
  const toast = (): string | null => {
    const el = host.querySelector<HTMLElement>('.lw-toast')
    return el && !el.hidden ? el.textContent : null
  }
  return { viewer, host, cards, sels, at, toast, ...f }
}

/** Every renderer call that moves the camera or stops something under way. */
const moving = (r: ReturnType<typeof fakeRenderer>['r']) => [r.overview, r.frame, r.flyTo, r.stopFlight, r.stopPulses, r.stopChanges, r.animateChanges, r.keepGhosts]

beforeEach(() => { createThreeRenderer.mockReset() })
afterEach(() => {
  for (const v of running.splice(0)) v.dispose()
  forgetWebGL()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('regroupFollow', () => {
  it('names the building that took most of a vanished building\'s files, and the district for a district', () => {
    const a = before()
    const b = regrouped(a)
    expect(regroupFollow(a, b, 'b2', 'building')).toBe('b5')
    expect(regroupFollow(a, b, 'd1', 'district')).toBe('d1')
    expect(regroupFollow(a, b, 'e1', 'edge')).toBeNull()
    expect(regroupFollow(a, b, 'nope', 'building')).toBeNull()
  })

  it('breaks a tie by the smaller id (code-unit order)', () => {
    const a = before()
    const b = regrouped(a)
    b.buildings.find((x) => x.id === 'b5')!.members = ['d.ts']
    b.buildings.find((x) => x.id === 'b1')!.members = ['a.ts', 'b.ts', 'c.ts', 'e.ts', 'g.ts']
    b.buildings.push(building('b0', { members: [] }))
    // b1 now holds e and g (2), b5 holds d (1).
    expect(regroupFollow(a, b, 'b2', 'building')).toBe('b1')
    b.buildings.find((x) => x.id === 'b1')!.members = ['a.ts', 'b.ts', 'c.ts', 'g.ts']
    b.buildings.find((x) => x.id === 'b0')!.members = ['e.ts']
    // b0, b1 and b5 hold one each: the smallest id wins.
    expect(regroupFollow(a, b, 'b2', 'building')).toBe('b0')
  })
})

describe('load with regrouped', () => {
  it('keeps the camera, the selection and the open building; moves nothing, stops nothing, shows no toast', async () => {
    const a = before()
    const { viewer, r, aim, at, sels, toast } = setup(a)
    aim({ kind: 'node', id: 'b1' })
    at('dblclick') // opens b1 floor by floor and selects it
    expect(viewer.getSelection()).toEqual(['b1'])
    for (const f of [r.draw, r.setSelected, r.setExploded, ...moving(r)]) f.mockClear()
    sels.length = 0
    const camera = viewer.cameraState()
    viewer.load(regrouped(a), { animateFrom: a, regrouped: true })
    expect(r.draw).toHaveBeenCalledTimes(1)
    for (const f of moving(r)) expect(f).not.toHaveBeenCalled()
    expect(viewer.cameraState()).toEqual(camera)
    expect(toast()).toBeNull()
    expect(viewer.getSelection()).toEqual(['b1'])
    expect(sels).toEqual([]) // the selection did not change, so nothing is said
    expect(r.setSelected).not.toHaveBeenCalledWith(null)
    expect(r.setExploded).toHaveBeenLastCalledWith('b1')
  })

  it('a selected or open building the regroup took away follows the one that took most of its files', () => {
    const a = before()
    const { viewer, r, aim, at, sels, cards } = setup(a)
    aim({ kind: 'node', id: 'b2' })
    at('dblclick')
    expect(viewer.getSelection()).toEqual(['b2'])
    for (const f of moving(r)) f.mockClear()
    sels.length = 0
    viewer.load(regrouped(a), { animateFrom: a, regrouped: true })
    expect(viewer.getSelection()).toEqual(['b5'])
    expect(sels).toEqual([{ kind: 'building', id: 'b5' }])
    expect(r.setSelected).toHaveBeenLastCalledWith('b5')
    expect(r.setExploded).toHaveBeenLastCalledWith('b5')
    expect(cards[cards.length - 1]).toContain('b5')
    for (const f of moving(r)) expect(f).not.toHaveBeenCalled()
  })

  it('waits while a button is down (a drag), and is drawn when it is let go', () => {
    const a = before()
    const { viewer, r, at } = setup(a)
    at('pointerdown')
    // The first load flew to the overview; only what the regrouped load does counts.
    for (const f of [r.draw, ...moving(r)]) f.mockClear()
    viewer.load(regrouped(a), { animateFrom: a, regrouped: true })
    expect(r.draw).not.toHaveBeenCalled()
    at('pointermove', { buttons: 1 }) // still dragging
    expect(r.draw).not.toHaveBeenCalled()
    at('pointerup')
    expect(r.draw).toHaveBeenCalledTimes(1)
    for (const f of moving(r)) expect(f).not.toHaveBeenCalled()
  })

  it('a drag the system cancels lets go too: the waiting world is drawn', () => {
    const a = before()
    const { viewer, r, at } = setup(a)
    at('pointerdown')
    for (const f of [r.draw, ...moving(r)]) f.mockClear()
    viewer.load(regrouped(a), { animateFrom: a, regrouped: true })
    expect(r.draw).not.toHaveBeenCalled()
    at('pointercancel')
    expect(r.draw).toHaveBeenCalledTimes(1)
    for (const f of moving(r)) expect(f).not.toHaveBeenCalled()
  })

  it('a button let go off the map shows on the next move with no button down', () => {
    const a = before()
    const { viewer, r, at } = setup(a)
    at('pointerdown')
    r.draw.mockClear()
    viewer.load(regrouped(a), { animateFrom: a, regrouped: true })
    at('pointermove', { buttons: 0 })
    expect(r.draw).toHaveBeenCalledTimes(1)
  })

  it('a newer world replaces a regrouped one still waiting for a drag', () => {
    const a = before()
    const { viewer, r, at } = setup(a)
    at('pointerdown')
    const b = regrouped(a)
    viewer.load(b, { animateFrom: a, regrouped: true })
    const c = { ...b, generatedAt: b.generatedAt + 1 }
    viewer.load(c, { animateFrom: a })
    r.draw.mockClear()
    at('pointerup')
    expect(r.draw).not.toHaveBeenCalled() // the waiting regroup was dropped: the newer world is already drawn
  })

  it('a hovered building the regroup took away gives way to what is under the pointer; one that stays stays lit', () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length })
    const a = before()
    const { viewer, r, aim, at } = setup(a)
    const hovers: (string | null)[] = []
    viewer.on('hover', (id) => { hovers.push(id) })
    aim({ kind: 'node', id: 'b2' })
    at('pointermove')
    expect(hovers).toEqual(['b2'])
    aim({ kind: 'node', id: 'b5' })
    viewer.load(regrouped(a), { animateFrom: a, regrouped: true })
    expect(hovers).toEqual(['b2', null, 'b5'])
    expect(r.setHovered).toHaveBeenLastCalledWith('b5')
    for (const f of frames.splice(0)) f(0)
    hovers.length = 0
    const b = regrouped(a)
    const c = { ...b, generatedAt: b.generatedAt + 1 }
    viewer.load(c, { animateFrom: b, regrouped: true })
    expect(hovers).toEqual([]) // b5 is still there: the hover stays on it
    expect(r.setHovered).toHaveBeenLastCalledWith('b5')
  })

  it('after a regroup, each time the map comes to rest the hover is picked again under the still pointer, until the pointer moves', () => {
    vi.stubGlobal('requestAnimationFrame', () => 1)
    const a = before()
    const { viewer, r, aim, at } = setup(a)
    const rest = (createThreeRenderer.mock.calls[createThreeRenderer.mock.calls.length - 1][1] as { onRest: () => void }).onRest
    const hovers: (string | null)[] = []
    viewer.on('hover', (id) => { hovers.push(id) })
    aim({ kind: 'node', id: 'b1' })
    at('pointermove')
    // No regroup yet: the map coming to rest picks nothing.
    aim({ kind: 'node', id: 'b3' })
    rest()
    expect(hovers).toEqual(['b1'])
    // b1 stays in the regroup, but the view settles after it (the ask bar shrank): b3 is under the pointer now.
    viewer.load(regrouped(a), { animateFrom: a, regrouped: true })
    expect(hovers).toEqual(['b1'])
    rest()
    expect(hovers).toEqual(['b1', 'b3'])
    expect(r.setHovered).toHaveBeenLastCalledWith('b3')
    // A move picks for itself: rests after it pick nothing.
    at('pointermove')
    aim({ kind: 'node', id: 'b1' })
    rest()
    expect(hovers).toEqual(['b1', 'b3'])
    // A pointer that left the map is no hover to pick again.
    const b = regrouped(a)
    viewer.load({ ...b, generatedAt: b.generatedAt + 1 }, { animateFrom: b, regrouped: true })
    at('pointerleave')
    rest()
    expect(hovers).toEqual(['b1', 'b3', null])
  })

  it('a regrouped world of another project, or a Re-layout, is loaded as an ordinary world', () => {
    const a = before()
    const { viewer, r } = setup(a)
    const relaid = regrouped(a)
    relaid.layout = { ...relaid.layout, round: 1 }
    r.stopChanges.mockClear()
    viewer.load(relaid, { animateFrom: a, regrouped: true })
    expect(r.stopChanges).toHaveBeenCalled()
    r.overview.mockClear()
    viewer.load({ ...regrouped(a), projectKey: 'elsewhere' }, { regrouped: true })
    expect(r.overview).toHaveBeenCalled()
  })
})

describe('load with regrouped, on the 2D list (no WebGL)', () => {
  function flat(doc: WorldDoc) {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    const host = document.createElement('div')
    document.body.appendChild(host)
    const cards: (string | null)[] = []
    const sels: (WorldSelection | null)[] = []
    const viewer = createWorldViewer(host, { reducedMotion: true, renderCard: (html) => { cards.push(html) } })
    viewer.on('select', (s) => { sels.push(s) })
    viewer.load(doc)
    const click = (kind: string, id: string): void => {
      const el = host.querySelector(`[data-kind="${kind}"][data-id="${id}"]`)
      if (!el) throw new Error(`no ${kind} ${id} on the list`)
      el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    }
    return { viewer, host, cards, sels, click }
  }

  it('showAll has nothing to move', () => {
    const { viewer } = flat(before())
    expect(() => { viewer.showAll() }).not.toThrow()
  })

  it('a selected building the regroup took away follows the one that took most of its files', async () => {
    const a = before()
    const { viewer, cards, sels, click } = flat(a)
    expect(createThreeRenderer).not.toHaveBeenCalled()
    click('building', 'b2')
    await vi.waitFor(() => expect(viewer.getSelection()).toEqual(['b2']))
    sels.length = 0
    viewer.load(regrouped(a), { animateFrom: a, regrouped: true })
    expect(viewer.getSelection()).toEqual(['b5'])
    expect(sels).toEqual([{ kind: 'building', id: 'b5' }])
    expect(cards[cards.length - 1]).toContain('b5')
  })

  it('a selected line the regroup took away closes its card and clears the selection', async () => {
    const a = before()
    const { viewer, cards, sels, click } = flat(a)
    click('edge', 'e2')
    await vi.waitFor(() => expect(viewer.getSelection()).toEqual(['e2']))
    expect(cards[cards.length - 1]).not.toBeNull()
    sels.length = 0
    const b = regrouped(a)
    b.edges = b.edges.filter((e) => e.id !== 'e2')
    viewer.load(b, { animateFrom: a, regrouped: true })
    expect(viewer.getSelection()).toEqual([])
    expect(sels).toEqual([null])
    expect(cards[cards.length - 1]).toBeNull()
  })
})

// DRAG-RESID: a regroup drawn while the pane divider is dragged rebuilt every conduit (about 900 ms) in the middle of
// the drag. It waits for the drag to end, as it does for a button down on the map, however the drag ends.
describe('load with regrouped, while the pane divider is dragged', () => {
  /** The real divider, its drag started: what lets it go is up to the test. */
  const dragDivider = () => {
    const view = render(createElement(WorldPaneDivider, { onDrag: vi.fn(), width: 500, min: 360, max: 700 }))
    fireEvent.mouseDown(screen.getByRole('separator'), { clientX: 500 })
    return view
  }
  const waiting = () => {
    const a = before()
    const s = setup(a)
    const view = dragDivider()
    for (const f of [s.r.draw, ...moving(s.r)]) f.mockClear()
    s.viewer.load(regrouped(a), { animateFrom: a, regrouped: true })
    expect(s.r.draw).not.toHaveBeenCalled() // it waits for the drag to end
    return { ...s, a, view }
  }

  it('waits while the divider is dragged, and is drawn once when it is let go', () => {
    const { r } = waiting()
    fireEvent.mouseMove(window, { clientX: 450 })
    expect(r.draw).not.toHaveBeenCalled()
    fireEvent.mouseUp(window)
    expect(r.draw).toHaveBeenCalledTimes(1)
    for (const f of moving(r)) expect(f).not.toHaveBeenCalled()
    fireEvent.mouseUp(window)
    fireEvent.mouseMove(window, { clientX: 400 })
    expect(r.draw).toHaveBeenCalledTimes(1)
  })

  it('a drag the system cancels lets go too: the waiting world is drawn', () => {
    const { r } = waiting()
    fireEvent(window, new Event('pointercancel'))
    expect(r.draw).toHaveBeenCalledTimes(1)
  })

  it('the window losing focus mid-drag lets go too: the waiting world is drawn', () => {
    const { r } = waiting()
    fireEvent.blur(window)
    expect(r.draw).toHaveBeenCalledTimes(1)
  })

  it('the divider unmounting mid-drag (the pane closed) lets go too: the waiting world is drawn', () => {
    const { r, view } = waiting()
    view.unmount()
    expect(r.draw).toHaveBeenCalledTimes(1)
  })

  it('only the latest regrouped world waits', () => {
    const { viewer, r, a } = waiting()
    viewer.load({ ...regrouped(a), generatedAt: a.generatedAt + 2 }, { animateFrom: a, regrouped: true })
    expect(r.draw).not.toHaveBeenCalled()
    fireEvent.mouseUp(window)
    expect(r.draw).toHaveBeenCalledTimes(1)
  })

  it('a world that is not a regroup is drawn at once, as with no drag, and nothing more is drawn when the drag ends', () => {
    const a = before()
    const { viewer, r } = setup(a)
    dragDivider()
    r.draw.mockClear()
    viewer.load(regrouped(a), { animateFrom: a })
    expect(r.draw).toHaveBeenCalled()
    const drawn = r.draw.mock.calls.length
    fireEvent.mouseUp(window)
    expect(r.draw).toHaveBeenCalledTimes(drawn)
  })

  it('a drag that ends while a button is still down on the map leaves the world waiting until the button is let go', () => {
    const a = before()
    const s = setup(a)
    s.at('pointerdown')
    dragDivider()
    for (const f of [s.r.draw, ...moving(s.r)]) f.mockClear()
    s.viewer.load(regrouped(a), { animateFrom: a, regrouped: true })
    fireEvent.mouseUp(window) // the divider let go
    expect(s.r.draw, 'the button on the map still holds it').not.toHaveBeenCalled()
    s.at('pointerup')
    expect(s.r.draw).toHaveBeenCalledTimes(1)
  })

  it('a map closed mid-drag draws nothing when the drag ends', () => {
    const { viewer, r } = waiting()
    viewer.dispose()
    r.draw.mockClear()
    fireEvent.mouseUp(window)
    expect(r.draw).not.toHaveBeenCalled()
  })
})
