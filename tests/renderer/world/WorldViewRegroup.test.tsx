import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'
import type { AskRequest, AskResult, WorldDoc, WorldEntry, WorldUpdatedEvent } from '../../../src/shared/world/types'
import type { Bookmark, WorldViewerOptions } from '../../../src/renderer/src/world/engine'
import { building, edge, minimal } from './helpers'

// ls11, ruling 4: a regroup must never orphan what points at a part. The building-cap post-pass's regrouped world
// takes a building away (its files go to a new one), and with it the line drawn to it. The pane is mounted the way App
// mounts it, the ask bar in its slot; the engine is real except the WebGL probe and the WebGL viewer, and the
// microphone hook is stubbed.
const h = vi.hoisted(() => ({ viewers: [] as any[] }))
vi.mock('../../../src/renderer/src/world/engine', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/renderer/src/world/engine')>()
  return {
    ...real,
    hasWebGL: () => true,
    createWorldViewer: vi.fn((host: HTMLElement, opts: WorldViewerOptions) => {
      const v = {
        host, opts,
        load: vi.fn(), setLayers: vi.fn(), setTheme: vi.fn(), setRightReserve: vi.fn(), setBottomReserve: vi.fn(), setCardReserve: vi.fn(), setPanels: vi.fn(), setLabelScale: vi.fn(), setMarks: vi.fn(), showAll: vi.fn(),
        apply: vi.fn(async () => undefined), play: vi.fn(async () => undefined), cancelActions: vi.fn(),
        on: vi.fn(() => () => undefined),
        getSelection: vi.fn(() => []), cameraRegion: vi.fn(() => []), resetView: vi.fn(), setPaused: vi.fn(), requestFrame: vi.fn(), setTitle: vi.fn(), dispose: vi.fn(), setQuality: vi.fn(), setWorking: vi.fn(),
        screenPoint: vi.fn(() => null), cameraState: vi.fn(() => ({ pos: [1, 2, 3], target: [4, 5, 6] })), setCamera: vi.fn(async () => undefined),
        drawn: vi.fn(() => ({ layers: real.DEFAULT_LAYERS, processShells: 0, conduits: 0 })),
      }
      h.viewers.push(v)
      return v
    }),
  }
})
vi.mock('../../../src/renderer/src/hooks/useVoiceInput', () => ({
  useVoiceInput: () => ({ status: 'idle', errorMsg: null, notice: null, toggle: () => undefined, cancel: () => undefined }),
}))

import { WorldView } from '../../../src/renderer/src/components/World'
import type { WorldViewProps } from '../../../src/renderer/src/components/World'
import { WorldAsk } from '../../../src/renderer/src/components/World/WorldAsk'

type Res<T> = { success: true; data: T } | { success: false; error: string }
const ok = <T,>(data: T): Res<T> => ({ success: true, data })

const STORE = 'src/main/memory/store.ts'
const DB = 'src/main/memory/db.ts'
const IDX = 'src/main/memory/idx.ts'

/** minimal() with three files in b2 ("Memory host") and its line from b1 named the way the host names lines. */
const first = (): WorldDoc => {
  const d = minimal()
  d.buildings.find((b) => b.id === 'b2')!.members = [STORE, DB, IDX]
  d.edges = [edge('b1>b2', 'b1', 'b2', { label: 'Memory calls' })]
  return d
}
/** A regroup of `from`: building `gone` is taken away, `into` ("name") takes store and db, b1 takes the rest. */
const regroup = (from: WorldDoc, gone: string, into: string, name: string, line: string): WorldDoc => {
  const d = JSON.parse(JSON.stringify(from)) as WorldDoc
  d.generatedAt += 1
  d.buildings = d.buildings.filter((b) => b.id !== gone)
  const b1 = d.buildings.find((b) => b.id === 'b1')!
  b1.members = [...new Set([...b1.members, IDX])]
  d.buildings.push(building(into, { name, districtId: 'd1', members: [STORE, DB] }))
  d.edges = [edge(`b1>${into}`, 'b1', into, { label: line })]
  d.districts = d.districts.map((x) => ({ ...x, members: x.members.map((m) => (m === gone ? into : m)) }))
  const positions = { ...d.layout.positions, [into]: d.layout.positions[gone] }
  delete positions[gone]
  d.layout = { ...d.layout, positions }
  return d
}

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

function bridge(docs: WorldDoc[], askResult?: (req: AskRequest) => Res<AskResult>) {
  const updated = new Set<(e: WorldUpdatedEvent) => void>()
  const worldGet = vi.fn()
  for (const d of docs.slice(0, -1)) worldGet.mockResolvedValueOnce(ok(d))
  worldGet.mockResolvedValue(ok(docs[docs.length - 1]))
  const api = {
    gitFindRoot: vi.fn(async (cwd: string) => ok<string | null>(cwd)),
    worldSourcesList: vi.fn(async () => ok<WorldEntry[]>([])),
    worldGet,
    worldCompile: vi.fn(async (): Promise<Res<WorldDoc>> => ok(docs[0])),
    worldRelayout: vi.fn(async (): Promise<Res<WorldDoc>> => ok(docs[0])),
    onWorldProgress: vi.fn(() => () => undefined),
    onWorldUpdated: vi.fn((cb: (e: WorldUpdatedEvent) => void) => { updated.add(cb); return () => { updated.delete(cb) } }),
    worldAsk: vi.fn(async (req: AskRequest): Promise<Res<AskResult>> => (askResult as (r: AskRequest) => Res<AskResult>)(req)),
    worldAskCancel: vi.fn(async () => ok(true)),
    worldSettingsGet: vi.fn(async () => ok({ worldLabelling: true, worldSpeakAnswers: false })),
  }
  ;(window as any).termpolis = api
  return { api, updated: async (e: WorldUpdatedEvent) => { await act(async () => { for (const cb of updated) cb(e) }) } }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}
const viewer = () => h.viewers[h.viewers.length - 1]
const input = () => screen.getByPlaceholderText('Ask about this project…') as HTMLInputElement
const slot: NonNullable<WorldViewProps['askSlot']> = (v, d, r, link) => <WorldAsk viewer={v} doc={d} root={r ?? ''} link={link} />
async function mount(): Promise<void> {
  render(<WorldView root="/repo" onClose={vi.fn()} askSlot={slot} />)
  await settle()
}
const keyOf = (d: WorldDoc): string => `termpolis.world.bookmarks.${d.projectKey}`
const view = (name: string, selection: string[]): Bookmark => ({ name, camera: { pos: [1, 2, 3], target: [4, 5, 6] }, selection })
const stored = (d: WorldDoc): Array<[string, string[]]> =>
  (JSON.parse(localStorage.getItem(keyOf(d)) as string) as Bookmark[]).map((b) => [b.name, b.selection])
const chip = (label: string) => screen.getByRole('button', { name: new RegExp(`^Evidence ${label}(?: ·|$)`) })

beforeEach(() => {
  h.viewers.length = 0
  localStorage.clear()
  Object.defineProperty(window, 'speechSynthesis', { value: { speak: vi.fn(), cancel: vi.fn() }, configurable: true, writable: true })
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  delete (window as any).termpolis
  delete (window as any).speechSynthesis
})

describe('a regrouped world orphans no saved view and no evidence chip (ls11, ruling 4)', () => {
  it('a saved view that selected a building and a line the regroup took away selects their followers, and restores to them', async () => {
    const a = first()
    const b = regroup(a, 'b2', 'b5', 'Memory store', 'Store calls')
    localStorage.setItem(keyOf(a), JSON.stringify([view('memory', ['b2', 'b1>b2']), view('app', ['b1'])]))
    const br = bridge([a, b])
    await mount()
    const v = viewer()
    await br.updated({ root: '/repo', projectKey: a.projectKey, regrouped: true })
    await settle()
    expect(v.load).toHaveBeenLastCalledWith(b, { animateFrom: a, regrouped: true })
    expect(stored(a)).toEqual([['memory', ['b5', 'b1>b5']], ['app', ['b1']]])
    // The toolbar's list is the rewritten one: restoring the view opens the building that took b2 over.
    fireEvent.click(screen.getByTestId('world-bookmarks'))
    const go = screen.getAllByTestId('world-bookmark-go').find((el) => el.textContent === 'memory') as HTMLElement
    v.apply.mockClear()
    v.resetView.mockClear()
    fireEvent.click(go)
    await settle()
    expect(v.apply).toHaveBeenCalledWith({ type: 'openCard', id: 'b5' })
    expect(v.resetView).not.toHaveBeenCalled()
  })

  it('an ordinary world (no regroup) leaves the saved views as they are', async () => {
    const a = first()
    const b = regroup(a, 'b2', 'b5', 'Memory store', 'Store calls')
    const saved = JSON.stringify([view('memory', ['b2', 'b1>b2'])])
    localStorage.setItem(keyOf(a), saved)
    const br = bridge([a, b])
    await mount()
    await br.updated({ root: '/repo', projectKey: a.projectKey })
    await settle()
    expect(viewer().load).toHaveBeenLastCalledWith(b, { animateFrom: a })
    expect(localStorage.getItem(keyOf(a))).toBe(saved)
  })

  it('an answer\'s chips follow a regroup held while its tour ran, and a second regroup after it', async () => {
    const a = first()
    const b = regroup(a, 'b2', 'b5', 'Memory store', 'Store calls')
    const c = regroup(b, 'b5', 'b6', 'Store host', 'Host calls')
    const text = 'It keeps notes [E1] in a file [E2].'
    const br = bridge([a, b, c], (req) => ok({
      askId: req.askId, ok: true,
      answer: { text, sentences: [{ text, actions: [0], sep: '' }], actions: [{ type: 'reset' }], evidence: [], dropped: 0, unsupported: [], uncited: false },
      summary: 's',
      cited: { E1: { kind: 'symbol', ref: 'b2', items: ['b2', 'b1>b2'] }, E2: { kind: 'file', ref: DB, items: ['b1>b2'] } },
    } as AskResult))
    await mount()
    const v = viewer()
    const tour = deferred<undefined>()
    v.play.mockImplementationOnce(() => tour.promise)
    fireEvent.change(input(), { target: { value: 'Where are notes kept?' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await settle()
    expect(chip('E1')).toHaveTextContent('E1 · Memory host')

    // The regroup waits while the answer's tour runs, then loads in place.
    await br.updated({ root: '/repo', projectKey: a.projectKey, regrouped: true })
    await settle()
    expect(v.load).toHaveBeenCalledTimes(1)
    await act(async () => { tour.resolve(undefined) })
    await settle()
    expect(v.load).toHaveBeenLastCalledWith(b, { animateFrom: a, regrouped: true })
    expect(chip('E1')).toHaveTextContent('E1 · Memory store')
    expect(chip('E2')).toHaveTextContent('E2 · Store calls')
    v.apply.mockClear()
    fireEvent.click(chip('E1'))
    await settle()
    expect(v.apply.mock.calls).toEqual([[{ type: 'openCard', id: 'b5' }], [{ type: 'highlight', ids: ['b5', 'b1>b5'] }]])

    // A second regroup moves b5 on to b6: the chips cited b2 two worlds ago, and still find it.
    await br.updated({ root: '/repo', projectKey: a.projectKey, regrouped: true })
    await settle()
    expect(v.load).toHaveBeenLastCalledWith(c, { animateFrom: b, regrouped: true })
    expect(chip('E1')).toHaveTextContent('E1 · Store host')
    v.apply.mockClear()
    fireEvent.click(chip('E2'))
    await settle()
    expect(v.apply.mock.calls).toEqual([[{ type: 'openCard', id: 'b1>b6' }], [{ type: 'highlight', ids: ['b1>b6'] }]])
  })

  it('a regroup that comes while a tour plays (no answer running) waits for the tour, then loads in place', async () => {
    const a = first()
    const b = regroup(a, 'b2', 'b5', 'Memory store', 'Store calls')
    const br = bridge([a, b])
    await mount()
    const v = viewer()
    act(() => { v.opts.onTourStop?.({ n: 1, of: 2, caption: 'The app.' }) })
    await br.updated({ root: '/repo', projectKey: a.projectKey, regrouped: true })
    await settle()
    expect(v.load).toHaveBeenCalledTimes(1)
    // The next stop is no end: the regroup still waits.
    act(() => { v.opts.onTourStop?.({ n: 2, of: 2, caption: 'The store.' }) })
    await settle()
    expect(v.load).toHaveBeenCalledTimes(1)
    act(() => { v.opts.onTourStop?.(null) })
    await settle()
    expect(v.load).toHaveBeenCalledTimes(2)
    expect(v.load).toHaveBeenLastCalledWith(b, { animateFrom: a, regrouped: true })
  })

  it("on the 2D map a regroup moves the open card to the part that took its building's files; a card whose part stays keeps it", async () => {
    const a = first()
    const b = regroup(a, 'b2', 'b5', 'Memory store', 'Store calls')
    const c = { ...JSON.parse(JSON.stringify(b)) as WorldDoc, generatedAt: b.generatedAt + 1 }
    c.buildings.find((x) => x.id === 'b1')!.name = 'Desk app'
    const br = bridge([a, b, c])
    await mount()
    fireEvent.click(screen.getByTestId('world-map2d'))
    fireEvent.click(screen.getByTestId('world-fallback').querySelector('svg rect[data-id="b2"]') as Element)
    const card = () => screen.queryByTestId('world-card')
    expect(card()).toHaveTextContent('Memory host')
    await br.updated({ root: '/repo', projectKey: a.projectKey, regrouped: true })
    await settle()
    expect(card()).toHaveTextContent('Memory store')
    // b5 is still there in the next regroup: the card stays on it.
    await br.updated({ root: '/repo', projectKey: a.projectKey, regrouped: true })
    await settle()
    expect(card()).toHaveTextContent('Memory store')
  })

  it('a regroup held for an answer waits on when the answer ends while a tour still plays, and loads when the tour ends', async () => {
    const a = first()
    const b = regroup(a, 'b2', 'b5', 'Memory store', 'Store calls')
    const text = 'It keeps notes.'
    const br = bridge([a, b], (req) => ok({
      askId: req.askId, ok: true,
      answer: { text, sentences: [{ text, actions: [0], sep: '' }], actions: [{ type: 'reset' }], evidence: [], dropped: 0, unsupported: [], uncited: false },
      summary: 's',
      cited: {},
    } as AskResult))
    await mount()
    const v = viewer()
    const steps = deferred<undefined>()
    v.play.mockImplementationOnce(() => steps.promise)
    fireEvent.change(input(), { target: { value: 'Where are notes kept?' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await settle()
    act(() => { v.opts.onTourStop?.({ n: 1, of: 2, caption: 'The app.' }) })
    await br.updated({ root: '/repo', projectKey: a.projectKey, regrouped: true })
    await settle()
    expect(v.load).toHaveBeenCalledTimes(1)
    // The answer is over, the tour is not: the regroup still waits.
    await act(async () => { steps.resolve(undefined) })
    await settle()
    expect(v.load).toHaveBeenCalledTimes(1)
    act(() => { v.opts.onTourStop?.(null) })
    await settle()
    expect(v.load).toHaveBeenCalledTimes(2)
    expect(v.load).toHaveBeenLastCalledWith(b, { animateFrom: a, regrouped: true })
  })

  it('a regroup landing while an ordinary world is held is no regroup: the newest loads as an ordinary world', async () => {
    const a = first()
    const c = regroup(a, 'b2', 'b5', 'Memory store', 'Store calls')
    const d = regroup(a, 'b2', 'b6', 'Store host', 'Host calls')
    const text = 'It keeps notes.'
    const br = bridge([a, c, d], (req) => ok({
      askId: req.askId, ok: true,
      answer: { text, sentences: [{ text, actions: [0], sep: '' }], actions: [{ type: 'reset' }], evidence: [], dropped: 0, unsupported: [], uncited: false },
      summary: 's',
      cited: {},
    } as AskResult))
    await mount()
    const v = viewer()
    const steps = deferred<undefined>()
    v.play.mockImplementationOnce(() => steps.promise)
    fireEvent.change(input(), { target: { value: 'Where are notes kept?' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await settle()
    await br.updated({ root: '/repo', projectKey: a.projectKey })
    await settle()
    await br.updated({ root: '/repo', projectKey: a.projectKey, regrouped: true })
    await settle()
    expect(v.load).toHaveBeenCalledTimes(1)
    await act(async () => { steps.resolve(undefined) })
    await settle()
    expect(v.load).toHaveBeenCalledTimes(2)
    expect(v.load).toHaveBeenLastCalledWith(d, { animateFrom: a })
  })

  it('on the 2D map a card on a line the regroup took away closes; a card on a part outside the project stays', async () => {
    const a = first()
    const b = regroup(a, 'b2', 'b5', 'Memory store', 'Store calls')
    const c = { ...JSON.parse(JSON.stringify(b)) as WorldDoc, generatedAt: b.generatedAt + 1 }
    const br = bridge([a, b, c])
    await mount()
    fireEvent.click(screen.getByTestId('world-map2d'))
    const open = (kind: string, id: string): void => {
      fireEvent.click(screen.getByTestId('world-fallback').querySelector(`button[data-kind="${kind}"][data-id="${id}"]`) as Element)
    }
    const card = () => screen.queryByTestId('world-card')
    open('edge', 'b1>b2')
    expect(card()).toHaveTextContent('Memory calls')
    await br.updated({ root: '/repo', projectKey: a.projectKey, regrouped: true })
    await settle()
    // A line has no part to follow: its card goes with it.
    expect(card()).toBeNull()
    open('building', 'x1')
    expect(card()).toHaveTextContent('Claude Code')
    await br.updated({ root: '/repo', projectKey: a.projectKey, regrouped: true })
    await settle()
    expect(card()).toHaveTextContent('Claude Code')
  })

  it('on the 2D map an answer that opened a district the regroup renamed leaves the card closed (the 2D map has no district card)', async () => {
    const a = first()
    const b = regroup(a, 'b2', 'b5', 'Memory store', 'Store calls')
    b.districts = b.districts.map((x) => ({ ...x, id: 'd3', name: 'Core services' }))
    b.buildings = b.buildings.map((x) => ({ ...x, districtId: 'd3' }))
    const text = 'The core.'
    const br = bridge([a, b], (req) => ok({
      askId: req.askId, ok: true,
      answer: { text, sentences: [{ text, actions: [0], sep: '' }], actions: [{ type: 'openCard', id: 'd1' }], evidence: [], dropped: 0, unsupported: [], uncited: false },
      summary: 's',
      cited: {},
    } as AskResult))
    await mount()
    fireEvent.click(screen.getByTestId('world-map2d'))
    await settle()
    fireEvent.change(input(), { target: { value: 'What is the core?' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await settle()
    expect(screen.queryByTestId('world-card')).toBeNull()
    await br.updated({ root: '/repo', projectKey: a.projectKey, regrouped: true })
    await settle()
    expect(screen.queryByTestId('world-card')).toBeNull()
    expect(screen.getByTestId('world-fallback').querySelector('button[data-kind="district"][data-id="d3"]')).toHaveTextContent('Core services')
  })
})
