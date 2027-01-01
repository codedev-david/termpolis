/**
 * OPENHANG (OF-3): a stuck GPU process froze the whole page as Lumopolis opened. The pane asked for WebGL on the page's
 * main thread (createWorldViewer's hasWebGL, at mount), and making a context there is a synchronous round trip to the
 * GPU process: with that process stuck, the page stopped, the slow line and Try again (timers on the same thread) with
 * it. With the page's probe worker given (the app's main.tsx), the pane must make no context on its own thread to open:
 * it opens at once and waits for the worker's answer.
 *
 * The engine is real here except the viewer, which jsdom cannot draw: hasWebGL is the real probe.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest'
import { render, screen, act, cleanup, fireEvent } from '@testing-library/react'
import type { WorldDoc, WorldEntry, WorldUpdatedEvent } from '../../../src/shared/world/types'
import type { WorldViewerOptions } from '../../../src/renderer/src/world/engine'
import { minimal } from './helpers'

const h = vi.hoisted(() => ({ viewers: [] as any[], presented: 0 }))
vi.mock('../../../src/renderer/src/world/engine', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/renderer/src/world/engine')>()
  return {
    ...real,
    createWorldViewer: vi.fn((host: HTMLElement, opts: WorldViewerOptions) => {
      const v = {
        host, opts,
        load: vi.fn(), setLayers: vi.fn(), setTheme: vi.fn(), setRightReserve: vi.fn(), setBottomReserve: vi.fn(), setCardReserve: vi.fn(), setPanels: vi.fn(), setLabelScale: vi.fn(), setMarks: vi.fn(), showAll: vi.fn(),
        apply: vi.fn(async () => undefined), play: vi.fn(async () => undefined), cancelActions: vi.fn(),
        on: vi.fn(() => () => undefined),
        getSelection: vi.fn(() => []), cameraRegion: vi.fn(() => []), resetView: vi.fn(), setPaused: vi.fn(), requestFrame: vi.fn(), setTitle: vi.fn(), dispose: vi.fn(),
        screenPoint: vi.fn(() => null), linePoints: vi.fn(() => []), pickAt: vi.fn(() => null),
        drawn: vi.fn(() => ({ layers: real.DEFAULT_LAYERS, processShells: 0, conduits: 0, software: false, presented: h.presented })),
        perf: vi.fn(() => null), perfBegin: vi.fn(), perfEnd: vi.fn(() => null), setQuality: vi.fn(), setWorking: vi.fn(),
        cameraState: vi.fn(() => null), setCamera: vi.fn(async () => undefined),
      }
      h.viewers.push(v)
      return v
    }),
  }
})

import { WorldView } from '../../../src/renderer/src/components/World'
import * as webglSupport from '../../../src/renderer/src/lib/webglSupport'

type Res<T> = { success: true; data: T } | { success: false; error: string }
const ok = <T,>(data: T): Res<T> => ({ success: true, data })

function bridge(): void {
  ;(window as any).termpolis = {
    gitFindRoot: vi.fn(async (cwd: string) => ok<string | null>(cwd)),
    worldSourcesList: vi.fn(async () => ok<WorldEntry[]>([])),
    worldGet: vi.fn(async (): Promise<Res<WorldDoc | null>> => ok(minimal())),
    worldCompile: vi.fn(async (): Promise<Res<WorldDoc>> => ok(minimal())),
    worldMapProject: vi.fn(async (root: string) => ok({ key: root, source: { kind: 'project', root }, title: root, lastOpened: 1 } as WorldEntry)),
    worldRelayout: vi.fn(async (): Promise<Res<WorldDoc>> => ok(minimal())),
    onWorldProgress: vi.fn(() => () => undefined),
    onWorldUpdated: vi.fn(() => () => undefined),
  }
}

/** A probe worker that has not answered yet: the GPU process is stuck. */
class NeverAnswers {
  static made: NeverAnswers[] = []
  onmessage: ((e: MessageEvent) => void) | null = null
  onerror: ((e: Event) => void) | null = null
  terminate = vi.fn()
  constructor() { NeverAnswers.made.push(this) }
}
type Probe = { warmHardwareWebgl?: (w: new () => Worker) => void; resetHardwareWebglForTests?: () => void }
const probe = webglSupport as unknown as Probe

/** A probe worker the test answers for the GPU process. */
class Answers {
  static made: Answers[] = []
  onmessage: ((e: MessageEvent) => void) | null = null
  onerror: ((e: Event) => void) | null = null
  terminate = vi.fn()
  constructor() { Answers.made.push(this) }
  answer(data: unknown): void { act(() => { this.onmessage?.({ data } as MessageEvent) }) }
}
const YES = { renderer: 'ANGLE (Apple M2)', any: true }
const NO = { renderer: null, any: false }
const last = (): Answers => Answers.made[Answers.made.length - 1]
type Link = { setBusy: (busy: boolean) => void }

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve() })
}

let getContext: MockInstance

beforeEach(() => {
  h.viewers.length = 0
  h.presented = 0
  NeverAnswers.made = []
  Answers.made = []
  localStorage.clear()
  bridge()
  probe.resetHardwareWebglForTests?.()
  getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => null) as never)
})
afterEach(() => {
  cleanup()
  getContext.mockRestore()
  probe.resetHardwareWebglForTests?.()
  vi.useRealTimers()
})

describe('OPENHANG: the World pane with the page probe worker given', () => {
  it('opens at once and makes no WebGL context on the page while the worker has not answered', async () => {
    probe.warmHardwareWebgl?.(NeverAnswers as unknown as new () => Worker)
    render(<WorldView root="/repo" onClose={vi.fn()} />)
    expect(getContext).not.toHaveBeenCalled()
    expect(screen.getByRole('region', { name: 'Lumopolis' })).toBeTruthy()
    await settle()
    expect(getContext).not.toHaveBeenCalled()
    expect(h.viewers).toHaveLength(0)
  })
})

describe('OPENHANG: the World pane waits for the worker, never for the GPU', () => {
  const links: Link[] = []
  const players: unknown[] = []
  const askSlot = (player: unknown, _doc: unknown, _key: unknown, link: Link): null => { players.push(player); links.push(link); return null }
  const fallback = (): HTMLElement | null => screen.queryByTestId('world-fallback')
  const host = (): HTMLElement | null => screen.queryByTestId('world-canvas-host')
  const advance = async (ms: number): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
  const fakeTimers = (): void => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] }) }
  async function open(): Promise<void> {
    fakeTimers()
    links.length = 0
    players.length = 0
    probe.warmHardwareWebgl?.(Answers as unknown as new () => Worker)
    render(<WorldView root="/repo" onClose={vi.fn()} askSlot={askSlot as never} />)
    await settle()
  }
  const setBusy = (busy: boolean): void => { act(() => { links[links.length - 1].setBusy(busy) }) }
  /** The toolbar's offer of the 3D map, once a late yes is held (OF-8). */
  const offer = (): HTMLElement | null => screen.queryByTestId('world-3d-ready')
  const pick3d = async (): Promise<void> => {
    fireEvent.click(offer() as HTMLElement)
    await settle()
  }

  it('says it is opening while the worker asks, and a yes then opens the 3D map with no 2D map first', async () => {
    await open()
    expect(screen.getByTestId('world-webgl-pending')).toHaveTextContent('Opening Lumopolis…')
    expect(fallback()).toBeNull()
    expect(players[players.length - 1]).toBeNull()
    last().answer(YES)
    await settle()
    expect(screen.queryByTestId('world-webgl-pending')).toBeNull()
    expect(fallback()).toBeNull()
    expect(h.viewers).toHaveLength(1)
    expect(h.viewers[0].opts.webglAsked).toBe(true)
    expect(host()?.style.visibility).toBe('visible')
    // A context lost in the page asks again; the open 3D map is the viewer's own to look after.
    act(() => { webglSupport.forgetHardwareWebgl() })
    last().answer(NO)
    await settle()
    expect(h.viewers).toHaveLength(1)
    expect(fallback()).toBeNull()
    expect(getContext).not.toHaveBeenCalled()
  })

  for (const answer of ['a yes (the 3D map)', 'no answer within the deadline (the 2D map)'] as const) {
    it(`an empty design opened while the worker asks: no "Describe what to build." under "Opening Lumopolis…", then it shows with ${answer}`, async () => {
      const design: WorldEntry = { key: 'design:d1', source: { kind: 'design', id: 'd1', title: 'Pet shop' }, title: 'Pet shop', lastOpened: 2 }
      const empty: WorldDoc = { ...minimal(), projectKey: 'design:d1', districts: [], buildings: [], edges: [] }
      Object.assign((window as any).termpolis, {
        worldSourcesList: vi.fn(async () => ok<WorldEntry[]>([design])),
        worldDesignGet: vi.fn(async () => ok(empty)),
        worldTouchSource: vi.fn(async () => ok<WorldEntry | null>(null)),
      })
      await open()
      fireEvent.change(screen.getByRole('combobox', { name: 'Worlds' }), { target: { value: 'design:d1' } })
      await settle()
      expect(screen.getByTestId('world-webgl-pending')).toHaveTextContent('Opening Lumopolis…')
      expect(screen.queryByText('Describe what to build.')).toBeNull()
      if (answer === 'a yes (the 3D map)') {
        last().answer(YES)
        await settle()
        expect(h.viewers).toHaveLength(1)
      } else {
        await advance(webglSupport.HARDWARE_WEBGL_DEADLINE_MS)
        expect(fallback()).not.toBeNull()
      }
      expect(screen.queryByTestId('world-webgl-pending')).toBeNull()
      expect(screen.getByText('Describe what to build.')).toBeTruthy()
      expect(getContext).not.toHaveBeenCalled()
    })
  }

  it('an error while it is opening shows the error card alone, never under "Opening Lumopolis…"', async () => {
    // The race: a world saved while the first compile runs (a watched change), then that compile fails, all within the
    // deadline. The pane keeps the saved world and shows the error over it; the error is never held back.
    let updated: ((e: WorldUpdatedEvent) => void) | null = null
    let finish: ((r: Res<WorldDoc>) => void) | null = null
    let gets = 0
    Object.assign((window as any).termpolis, {
      worldGet: vi.fn(async (): Promise<Res<WorldDoc | null>> => ok(gets++ === 0 ? null : minimal())),
      worldCompile: vi.fn(() => new Promise<Res<WorldDoc>>((r) => { finish = r })),
      onWorldUpdated: vi.fn((cb: (e: WorldUpdatedEvent) => void) => { updated = cb; return () => { updated = null } }),
    })
    await open()
    await act(async () => { updated?.({ root: '/repo', projectKey: minimal().projectKey }) })
    await settle()
    expect(screen.getByTestId('world-webgl-pending')).toBeTruthy()
    await act(async () => { finish?.({ success: false, error: 'The compile failed.' }) })
    await settle()
    expect(screen.getByTestId('world-failure')).toHaveTextContent('The compile failed.')
    expect(screen.queryByTestId('world-webgl-pending')).toBeNull()
    expect(screen.queryByText('Opening Lumopolis…')).toBeNull()
  })

  it('offers no tour while it is opening, so none plays before the map the answer brings', async () => {
    await open()
    expect(screen.getByRole('combobox', { name: 'Tours' })).toBeDisabled()
    last().answer(YES)
    await settle()
    expect(screen.getByRole('combobox', { name: 'Tours' })).not.toBeDisabled()
  })

  it('a yes within the deadline waits for the answer under way, then opens the 3D map with no 2D map first', async () => {
    await open()
    // On a design the ask bar is live while the pane opens: a change to the design is an answer under way.
    setBusy(true)
    last().answer(YES)
    await settle()
    expect(h.viewers).toHaveLength(0)
    expect(screen.getByTestId('world-webgl-pending')).toBeTruthy()
    setBusy(false)
    await settle()
    expect(h.viewers).toHaveLength(1)
    expect(screen.queryByTestId('world-webgl-pending')).toBeNull()
    expect(fallback()).toBeNull()
    expect(host()?.style.visibility).toBe('visible')
    expect(getContext).not.toHaveBeenCalled()
  })

  it('a yes within the deadline held by an answer that outlasts it: the 2D map shows at the deadline and stays, the 3D map offered once the answer ends (OF-8)', async () => {
    await open()
    setBusy(true)
    last().answer(YES)
    await settle()
    expect(offer()).toBeNull()
    await advance(webglSupport.HARDWARE_WEBGL_DEADLINE_MS)
    expect(fallback()).not.toBeNull()
    expect(h.viewers).toHaveLength(0)
    expect(offer()).toBeDisabled()
    setBusy(false)
    await settle()
    // The 2D map is on show with the world: it stays, the 3D map offered, and no context is made for it.
    expect(h.viewers).toHaveLength(0)
    expect(fallback()).not.toBeNull()
    expect(offer()).not.toBeDisabled()
    h.presented = 1
    await advance(30_000)
    expect(fallback()).not.toBeNull()
    expect(h.viewers).toHaveLength(0)
  })

  it('a worker that answered before the pane opened: the 3D map at once', async () => {
    fakeTimers()
    probe.warmHardwareWebgl?.(Answers as unknown as new () => Worker)
    last().answer(YES)
    render(<WorldView root="/repo" onClose={vi.fn()} askSlot={askSlot as never} />)
    await settle()
    expect(screen.queryByTestId('world-webgl-pending')).toBeNull()
    expect(h.viewers).toHaveLength(1)
    expect(getContext).not.toHaveBeenCalled()
  })

  it('no answer within the deadline: the 2D map shows; a no keeps it', async () => {
    await open()
    await advance(webglSupport.HARDWARE_WEBGL_DEADLINE_MS - 1)
    expect(screen.getByTestId('world-webgl-pending')).toBeTruthy()
    await advance(1)
    expect(screen.queryByTestId('world-webgl-pending')).toBeNull()
    expect(fallback()).not.toBeNull()
    expect(players[players.length - 1]).not.toBeNull()
    last().answer(NO)
    await settle()
    expect(fallback()).not.toBeNull()
    expect(h.viewers).toHaveLength(0)
  })

  it('a no before the deadline shows the 2D map at once', async () => {
    await open()
    last().answer(NO)
    await settle()
    expect(screen.queryByTestId('world-webgl-pending')).toBeNull()
    expect(fallback()).not.toBeNull()
    expect(h.viewers).toHaveLength(0)
  })

  it("a late yes is held: the 2D map stays with its card and no context is made, the 3D map offered; picked, it is made behind the 2D map and takes its place at its first frame with the open part's card (OF-8)", async () => {
    await open()
    await advance(webglSupport.HARDWARE_WEBGL_DEADLINE_MS)
    expect(offer()).toBeNull()
    fireEvent.click(fallback()!.querySelector('[data-id="b1"]') as Element)
    expect(screen.getByTestId('world-card')).toBeTruthy()
    last().answer(YES)
    await settle()
    // Held: nothing changes under the user, however long it waits; the toolbar offers the 3D map.
    expect(h.viewers).toHaveLength(0)
    expect(fallback()).not.toBeNull()
    expect(screen.getByTestId('world-card')).toBeTruthy()
    expect(offer()).toHaveTextContent('Show 3D map')
    expect(offer()).toHaveAttribute('title', 'The graphics are ready now: show the 3D city in place of the 2D map')
    expect(offer()).not.toBeDisabled()
    expect(screen.getByTestId('world-map2d')).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('world-map2d')).not.toBeDisabled()
    await advance(30_000)
    expect(h.viewers).toHaveLength(0)
    expect(fallback()).not.toBeNull()
    expect(offer()).not.toBeNull()
    expect(localStorage.getItem('termpolis.world.map2d')).toBeNull()
    await pick3d()
    expect(offer()).toBeNull()
    expect(h.viewers).toHaveLength(1)
    const v = h.viewers[0]
    expect(v.opts.webglAsked).toBe(true)
    // Behind the 2D map, drawing: the 2D map and its card stay as they were, the 2D switch waits.
    expect(fallback()).not.toBeNull()
    expect(host()?.style.visibility).toBe('hidden')
    expect(v.setPaused).toHaveBeenLastCalledWith(false)
    expect(screen.getByTestId('world-card')).toBeTruthy()
    expect(screen.getByTestId('world-map2d')).toBeDisabled()
    await advance(500)
    expect(fallback()).not.toBeNull()
    h.presented = 1
    await advance(100)
    expect(fallback()).toBeNull()
    expect(host()?.style.visibility).toBe('visible')
    expect(screen.getByTestId('world-map2d')).not.toBeDisabled()
    expect(screen.getByTestId('world-map2d')).toHaveAttribute('aria-checked', 'false')
    expect(v.apply).toHaveBeenCalledWith({ type: 'openCard', id: 'b1' })
    expect(players[players.length - 1]).toBe(v)
    expect(offer()).toBeNull()
    expect(localStorage.getItem('termpolis.world.map2d')).toBeNull()
    expect(getContext).not.toHaveBeenCalled()
  })

  it('a held yes cannot be picked while an answer is under way; one begun after the pick holds the swap back (OF-8)', async () => {
    await open()
    await advance(webglSupport.HARDWARE_WEBGL_DEADLINE_MS)
    setBusy(true)
    last().answer(YES)
    await settle()
    expect(h.viewers).toHaveLength(0)
    expect(offer()).toBeDisabled()
    setBusy(false)
    await settle()
    expect(h.viewers).toHaveLength(0)
    expect(offer()).not.toBeDisabled()
    await pick3d()
    expect(h.viewers).toHaveLength(1)
    // While it is made, an answer starts on the 2D map: the 3D map waits for it.
    setBusy(true)
    h.presented = 1
    await advance(300)
    expect(fallback()).not.toBeNull()
    setBusy(false)
    await advance(100)
    expect(fallback()).toBeNull()
    // No card was open: none is opened on the 3D map.
    expect(h.viewers[0].apply).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'openCard' }))
  })

  it('a held yes cannot be picked while a 2D tour plays, and its end does not bring the 3D map either (OF-8)', async () => {
    await open()
    await advance(webglSupport.HARDWARE_WEBGL_DEADLINE_MS)
    fireEvent.change(screen.getByRole('combobox', { name: 'Tours' }), { target: { value: 't1' } })
    expect(screen.getByTestId('world-card')).toHaveTextContent('Stop 1 of 1')
    last().answer(YES)
    await settle()
    expect(h.viewers).toHaveLength(0)
    expect(offer()).toBeDisabled()
    expect(screen.getByTestId('world-card')).toHaveTextContent('Stop 1 of 1')
    fireEvent.click(screen.getByTestId('world-card-close'))
    await settle()
    expect(h.viewers).toHaveLength(0)
    expect(fallback()).not.toBeNull()
    expect(offer()).not.toBeDisabled()
    await pick3d()
    expect(h.viewers).toHaveLength(1)
  })

  it("a picked 3D map that draws nothing takes the 2D map's place once the pane gives up waiting (its own watchdog acts then)", async () => {
    await open()
    await advance(webglSupport.HARDWARE_WEBGL_DEADLINE_MS)
    last().answer(YES)
    await settle()
    expect(h.viewers).toHaveLength(0)
    await pick3d()
    await advance(19_000)
    expect(fallback()).not.toBeNull()
    await advance(1_100)
    expect(fallback()).toBeNull()
  })

  it('with the 2D map chosen, a late yes is held with no context made and no offer: the 2D switch is the way to the 3D map (OF-8)', async () => {
    localStorage.setItem('termpolis.world.map2d', '1')
    await open()
    await advance(webglSupport.HARDWARE_WEBGL_DEADLINE_MS)
    last().answer(YES)
    await settle()
    expect(h.viewers).toHaveLength(0)
    expect(fallback()).not.toBeNull()
    expect(offer()).toBeNull()
    expect(screen.getByTestId('world-map2d')).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('world-map2d')).not.toBeDisabled()
    fireEvent.click(screen.getByTestId('world-map2d'))
    await settle()
    expect(localStorage.getItem('termpolis.world.map2d')).toBe('0')
    expect(h.viewers).toHaveLength(1)
    expect(fallback()).not.toBeNull()
    h.presented = 1
    await advance(100)
    expect(fallback()).toBeNull()
    expect(screen.getByTestId('world-map2d')).toHaveAttribute('aria-checked', 'false')
  })

  it('a held yes: the 2D switch turned off picks the 3D map too, the offer going with it (OF-8)', async () => {
    await open()
    await advance(webglSupport.HARDWARE_WEBGL_DEADLINE_MS)
    last().answer(YES)
    await settle()
    expect(h.viewers).toHaveLength(0)
    fireEvent.click(screen.getByTestId('world-map2d'))
    await settle()
    expect(offer()).toBeNull()
    expect(h.viewers).toHaveLength(1)
    h.presented = 1
    await advance(100)
    expect(fallback()).toBeNull()
  })

  it('a held yes is for this open only: the pane opened again shows the 3D map at once, with no offer (OF-8)', async () => {
    await open()
    await advance(webglSupport.HARDWARE_WEBGL_DEADLINE_MS)
    last().answer(YES)
    await settle()
    expect(offer()).not.toBeNull()
    expect(h.viewers).toHaveLength(0)
    cleanup()
    render(<WorldView root="/repo" onClose={vi.fn()} askSlot={askSlot as never} />)
    await settle()
    expect(screen.queryByTestId('world-webgl-pending')).toBeNull()
    expect(h.viewers).toHaveLength(1)
    expect(fallback()).toBeNull()
    expect(offer()).toBeNull()
  })

  it('a no after a held yes withdraws the offer (OF-8)', async () => {
    await open()
    await advance(webglSupport.HARDWARE_WEBGL_DEADLINE_MS)
    last().answer(YES)
    await settle()
    expect(offer()).not.toBeNull()
    // A context lost elsewhere in the page asks again, and this time the answer is no.
    act(() => { webglSupport.forgetHardwareWebgl() })
    last().answer(NO)
    await settle()
    expect(offer()).toBeNull()
    expect(fallback()).not.toBeNull()
    expect(h.viewers).toHaveLength(0)
  })

  it('a late yes with no world open yet is no held one: there is no 2D map to keep, so the world opens on the 3D map (OF-8)', async () => {
    let finish: ((r: Res<WorldDoc>) => void) | null = null
    Object.assign((window as any).termpolis, {
      worldGet: vi.fn(async (): Promise<Res<WorldDoc | null>> => ok(null)),
      worldCompile: vi.fn(() => new Promise<Res<WorldDoc>>((r) => { finish = r })),
    })
    await open()
    await advance(webglSupport.HARDWARE_WEBGL_DEADLINE_MS)
    expect(fallback()).toBeNull()
    last().answer(YES)
    await settle()
    expect(offer()).toBeNull()
    await act(async () => { finish?.(ok(minimal())) })
    await settle()
    expect(h.viewers).toHaveLength(1)
    expect(fallback()).toBeNull()
    expect(host()?.style.visibility).toBe('visible')
    expect(offer()).toBeNull()
    expect(getContext).not.toHaveBeenCalled()
  })

  it('a held yes is offered only with a world on show: none on the home (OF-8)', async () => {
    await open()
    await advance(webglSupport.HARDWARE_WEBGL_DEADLINE_MS)
    last().answer(YES)
    await settle()
    expect(offer()).not.toBeNull()
    fireEvent.change(screen.getByTestId('world-switcher'), { target: { value: '__home' } })
    await settle()
    expect(offer()).toBeNull()
    expect(h.viewers).toHaveLength(0)
  })

  it('with no WebGL, the window coming back to the front asks the worker again; its yes is held on the 2D map and offered, and picked it takes the 2D map\'s place (OF-8)', async () => {
    await open()
    last().answer(NO)
    await settle()
    expect(Answers.made).toHaveLength(1)
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(Answers.made).toHaveLength(1)
    hidden.mockRestore()
    expect(offer()).toBeNull()
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(Answers.made).toHaveLength(2)
    last().answer(YES)
    await settle()
    // Held: the 2D map stays, no context is made, and the toolbar offers the 3D map.
    expect(h.viewers).toHaveLength(0)
    expect(fallback()).not.toBeNull()
    expect(offer()).toHaveTextContent('Show 3D map')
    expect(offer()).not.toBeDisabled()
    await advance(30_000)
    expect(h.viewers).toHaveLength(0)
    // Held, it is not asked for again.
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(Answers.made).toHaveLength(2)
    await pick3d()
    expect(offer()).toBeNull()
    expect(h.viewers).toHaveLength(1)
    expect(fallback()).not.toBeNull()
    h.presented = 1
    await advance(100)
    expect(fallback()).toBeNull()
    expect(localStorage.getItem('termpolis.world.map2d')).toBeNull()
    expect(getContext).not.toHaveBeenCalled()
  })

  it('with no WebGL, a refocus yes during a 2D tour is held and cannot be picked until the tour ends (OF-8)', async () => {
    await open()
    last().answer(NO)
    await settle()
    fireEvent.change(screen.getByRole('combobox', { name: 'Tours' }), { target: { value: 't1' } })
    expect(screen.getByTestId('world-card')).toHaveTextContent('Stop 1 of 1')
    act(() => { window.dispatchEvent(new Event('focus')) })
    last().answer(YES)
    await settle()
    expect(h.viewers).toHaveLength(0)
    expect(offer()).toBeDisabled()
    expect(screen.getByTestId('world-card')).toHaveTextContent('Stop 1 of 1')
    fireEvent.click(screen.getByTestId('world-card-close'))
    await settle()
    expect(h.viewers).toHaveLength(0)
    expect(offer()).not.toBeDisabled()
    await pick3d()
    expect(h.viewers).toHaveLength(1)
  })
})
