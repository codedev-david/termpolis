// @vitest-environment node
// Hand control's controller driven by fakes: the camera only while on, one frame at a time, the recognizer's events become
// the viewer's own camera and click paths, every failure says its plain words, and stop() releases everything from any state.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cameraWords, createHandController, FEEL, IDLE_UI, SILENT_MS, START_LIMITS, type HandControllerDeps, type HandUi, type WorkerLike } from '../../../src/renderer/src/lib/hand/handController'
import { HAND_WORDS } from '../../../src/renderer/src/lib/hand/handEvents'
import type { GestureEvent, Recognizer, RecognizerState } from '../../../src/renderer/src/lib/hand/recognizer'
import type { FromWorker } from '../../../src/renderer/src/lib/hand/trackerProtocol'

class FakeMouseEvent { constructor(public type: string, public init: { clientX: number; clientY: number }) {} }
vi.stubGlobal('MouseEvent', FakeMouseEvent)

const state = (over: Partial<RecognizerState> = {}): RecognizerState => ({ paused: false, exploded: false, op: null, cursor: null, dwell: 0, hands: [], ...over }) as RecognizerState

interface Rig {
  deps: HandControllerDeps
  uis: HandUi[]
  worker: WorkerLike & { postMessage: ReturnType<typeof vi.fn>; terminate: ReturnType<typeof vi.fn>; sent: Array<{ type: string }> }
  track: { stop: ReturnType<typeof vi.fn> }
  video: { srcObject: unknown; readyState: number; currentTime: number; videoWidth: number; videoHeight: number; play: ReturnType<typeof vi.fn>; pause: ReturnType<typeof vi.fn> }
  canvas: { dispatchEvent: ReturnType<typeof vi.fn>; getBoundingClientRect: () => { left: number; top: number; width: number; height: number } }
  rec: { update: ReturnType<typeof vi.fn>; reset: ReturnType<typeof vi.fn>; next: { events: GestureEvent[]; state: RecognizerState } }
  grant: ReturnType<typeof vi.fn>
  move: ReturnType<typeof vi.fn>
  reset: ReturnType<typeof vi.fn>
  ticks: Array<() => void>
  cancelled: number
  clock: { t: number }
  bitmaps: Array<{ close: ReturnType<typeof vi.fn> }>
  tick(): void
  answer(msg?: Partial<Extract<FromWorker, { type: 'hands' }>>): void
}

function rig(opts: { initAnswer?: FromWorker | 'never'; canvas?: boolean; getStream?: () => Promise<unknown>; grant?: (on: boolean) => Promise<{ ok: true } | { ok: false; error: string }>; play?: () => Promise<void>; debug?: () => boolean } = {}): Rig {
  const uis: HandUi[] = []
  const sent: Array<{ type: string }> = []
  const worker = {
    sent,
    onmessage: null as WorkerLike['onmessage'],
    onerror: null as WorkerLike['onerror'],
    postMessage: vi.fn((m: { type: string }) => {
      sent.push(m)
      if (m.type === 'init' && opts.initAnswer !== 'never') queueMicrotask(() => worker.onmessage?.({ data: opts.initAnswer ?? { type: 'ready', delegate: 'GPU' } }))
    }),
    terminate: vi.fn(),
  } as unknown as Rig['worker']
  const track = { stop: vi.fn() }
  const video = { srcObject: null as unknown, readyState: 4, currentTime: 0, videoWidth: 640, videoHeight: 480, play: vi.fn(opts.play ?? (async () => undefined)), pause: vi.fn() }
  const canvas = { dispatchEvent: vi.fn(() => true), getBoundingClientRect: () => ({ left: 10, top: 20, width: 200, height: 100 }) }
  const rec = { update: vi.fn(() => rec.next), reset: vi.fn(), next: { events: [] as GestureEvent[], state: state() }, config: {}, setExploded: vi.fn() }
  const grant = vi.fn(opts.grant ?? (async () => ({ ok: true as const })))
  const move = vi.fn()
  const reset = vi.fn()
  const ticks: Array<() => void> = []
  const clock = { t: 1000 }
  const bitmaps: Array<{ close: ReturnType<typeof vi.fn> }> = []
  const r = { cancelled: 0 } as Rig
  const deps: HandControllerDeps = {
    grant,
    getStream: (opts.getStream ?? (async () => ({ getTracks: () => [track] }))) as HandControllerDeps['getStream'],
    makeWorker: () => worker,
    makeVideo: () => video as unknown as ReturnType<HandControllerDeps['makeVideo']>,
    toBitmap: async () => { const b = { close: vi.fn() }; bitmaps.push(b); return b },
    nextFrame: (cb) => { ticks.push(cb); return () => { r.cancelled++ } },
    now: () => clock.t,
    move,
    reset,
    canvas: () => (opts.canvas === false ? null : canvas),
    recognizer: rec as unknown as Recognizer,
    debug: opts.debug,
    onUi: (u) => uis.push(u),
  }
  Object.assign(r, {
    deps, uis, worker, track, video, canvas, rec, grant, move, reset, ticks, clock, bitmaps,
    tick() { const cb = ticks.pop(); cb?.() },
    answer(msg = {}) { worker.onmessage?.({ data: { type: 'hands', t: 5, hands: [], ms: 12, ...msg } }) },
  })
  return r
}
const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve() }
/** Starts it and runs until on. */
async function on(r: Rig) {
  const c = createHandController(r.deps)
  await c.start()
  return c
}

describe('cameraWords', () => {
  it('names each failure in plain words', () => {
    expect(cameraWords({ name: 'NotAllowedError' })).toBe(HAND_WORDS.denied)
    expect(cameraWords({ name: 'SecurityError' })).toBe(HAND_WORDS.denied)
    for (const n of ['NotFoundError', 'OverconstrainedError', 'DevicesNotFoundError']) expect(cameraWords({ name: n })).toBe(HAND_WORDS.noCamera)
    for (const n of ['NotReadableError', 'AbortError', 'TrackStartError']) expect(cameraWords({ name: n })).toBe(HAND_WORDS.busy)
    expect(cameraWords(new Error('x'))).toBe(HAND_WORDS.failed)
    expect(cameraWords(null)).toBe(HAND_WORDS.failed)
    expect(cameraWords('x')).toBe(HAND_WORDS.failed)
  })
})

describe('createHandController: starting', () => {
  let r: Rig
  beforeEach(() => { r = rig() })

  it('is off and quiet until started, and stop() then does nothing at all', () => {
    const c = createHandController(r.deps)
    expect(c.ui).toBe(IDLE_UI)
    c.stop()
    expect(r.grant).not.toHaveBeenCalled()
    expect(r.uis).toEqual([])
  })

  it('asks main first, then the tracker, then the camera; and is on only then', async () => {
    const order: string[] = []
    r.grant.mockImplementation(async (v: boolean) => { order.push(`grant ${v}`); return { ok: true as const } })
    const deps = { ...r.deps, makeWorker: () => { order.push('worker'); return r.worker }, getStream: async () => { order.push('camera'); return { getTracks: () => [r.track] } } }
    const c = createHandController(deps)
    await c.start()
    expect(order).toEqual(['grant true', 'worker', 'camera'])
    expect(r.uis[0].status).toBe('starting')
    expect(c.ui).toMatchObject({ status: 'on', error: null, delegate: 'GPU' })
    expect(r.video.play).toHaveBeenCalled()
    expect(r.ticks.length).toBe(1)
  })

  it('does not start twice', async () => {
    const c = await on(r)
    await c.start()
    expect(r.grant).toHaveBeenCalledTimes(1)
  })

  it('says why on the 2D map and never asks for the camera', async () => {
    const q = rig({ canvas: false })
    const c = createHandController(q.deps)
    await c.start()
    expect(c.ui).toMatchObject({ status: 'off', error: HAND_WORDS.flat })
    expect(q.grant).not.toHaveBeenCalled()
  })

  it("turns off with main's words when main refuses (setting off, wrong page), and the camera is never opened", async () => {
    const q = rig({ grant: async () => ({ ok: false, error: HAND_WORDS.refused }) })
    const getStream = vi.fn(q.deps.getStream)
    const c = createHandController({ ...q.deps, getStream })
    await c.start()
    expect(c.ui).toMatchObject({ status: 'off', error: HAND_WORDS.refused })
    expect(getStream).not.toHaveBeenCalled()
    expect(q.grant).toHaveBeenLastCalledWith(false)
  })

  it('says the graphics words when the tracker will not start (worker failed, or a worker error), and stops the camera it never opened', async () => {
    const q = rig({ initAnswer: { type: 'failed', reason: 'no gpu' } })
    const c = createHandController(q.deps)
    await c.start()
    expect(c.ui).toMatchObject({ status: 'off', error: HAND_WORDS.noGraphics })
    expect(q.worker.terminate).toHaveBeenCalled()
    expect(q.grant).toHaveBeenLastCalledWith(false)

    const e = rig({ initAnswer: 'never' })
    const c2 = createHandController(e.deps)
    const p = c2.start()
    await flush()
    e.worker.onerror?.({})
    await p
    expect(c2.ui.error).toBe(HAND_WORDS.noGraphics)
  })

  it('names each camera failure, and ends with the worker and main let go', async () => {
    for (const [name, words] of [['NotAllowedError', HAND_WORDS.denied], ['NotFoundError', HAND_WORDS.noCamera], ['NotReadableError', HAND_WORDS.busy], ['Weird', HAND_WORDS.failed]] as const) {
      const q = rig({ getStream: async () => { throw Object.assign(new Error('x'), { name }) } })
      const c = createHandController(q.deps)
      await c.start()
      expect(c.ui).toMatchObject({ status: 'off', error: words })
      expect(q.worker.terminate).toHaveBeenCalled()
      expect(q.grant).toHaveBeenLastCalledWith(false)
    }
  })

  it('fails in plain words when the picture will not play, and stops the camera tracks', async () => {
    const q = rig({ play: async () => { throw new Error('autoplay') } })
    const c = createHandController(q.deps)
    await c.start()
    expect(c.ui).toMatchObject({ status: 'off', error: HAND_WORDS.failed })
    expect(q.track.stop).toHaveBeenCalled()
  })

  it('a stop while main is answering ends the start, and lets main go again', async () => {
    let resolve: (v: { ok: true }) => void = () => undefined
    const q = rig({ grant: (on) => (on ? new Promise((res) => { resolve = res as typeof resolve }) : Promise.resolve({ ok: true as const })) })
    const c = createHandController(q.deps)
    const p = c.start()
    expect(c.ui.status).toBe('starting')
    c.stop()
    resolve({ ok: true })
    await p
    expect(c.ui.status).toBe('off')
    expect(q.grant.mock.calls.map((x) => x[0])).toEqual([true, false, false])
    expect(q.worker.postMessage).not.toHaveBeenCalled()
  })

  it('a stop while main is answering no (refused) says nothing more', async () => {
    let resolve: (v: { ok: false; error: string }) => void = () => undefined
    const q = rig({ grant: (on) => (on ? new Promise((res) => { resolve = res as typeof resolve }) : Promise.resolve({ ok: true as const })) })
    const c = createHandController(q.deps)
    const p = c.start()
    c.stop()
    resolve({ ok: false, error: 'no' })
    await p
    expect(c.ui.error).toBeNull()
  })

  it('a stop while the tracker starts, the camera opens, or the picture plays ends the start and holds nothing', async () => {
    // tracker
    const a = rig({ initAnswer: 'never' })
    const ca = createHandController(a.deps)
    const pa = ca.start()
    await flush()
    ca.stop()
    expect(ca.ui.status).toBe('off')
    void pa // the answer it waited for never comes: nothing holds the camera
    // camera
    let open: (s: unknown) => void = () => undefined
    const b = rig({ getStream: () => new Promise((res) => { open = res }) })
    const cb = createHandController(b.deps)
    const pb = cb.start()
    await flush()
    cb.stop()
    open({ getTracks: () => [b.track] })
    await pb
    expect(b.track.stop).toHaveBeenCalled()
    expect(cb.ui.status).toBe('off')
    // the camera failing after a stop says nothing
    let fail: (e: unknown) => void = () => undefined
    const b2 = rig({ getStream: () => new Promise((_res, rej) => { fail = rej }) })
    const cb2 = createHandController(b2.deps)
    const pb2 = cb2.start()
    await flush()
    cb2.stop()
    fail(new Error('late'))
    await pb2
    expect(cb2.ui.error).toBeNull()
    // play
    let play: () => void = () => undefined
    const c3 = rig({ play: () => new Promise<void>((res) => { play = res }) })
    const cc = createHandController(c3.deps)
    const pc = cc.start()
    await flush()
    cc.stop()
    play()
    await pc
    expect(cc.ui.status).toBe('off')
    expect(c3.ticks.length).toBe(0)
    // play failing after a stop says nothing
    let boom: (e: unknown) => void = () => undefined
    const d = rig({ play: () => new Promise<void>((_res, rej) => { boom = rej }) })
    const cd = createHandController(d.deps)
    const pd = cd.start()
    await flush()
    cd.stop()
    boom(new Error('late'))
    await pd
    expect(cd.ui.error).toBeNull()
  })
})

describe('createHandController: running', () => {
  const frames = (r: Rig): number => r.worker.sent.filter((m) => m.type === 'frame').length

  it('sends one frame at a time, and only a new picture', async () => {
    const r = rig()
    await on(r) // the first picture goes as it starts
    await flush()
    expect(frames(r)).toBe(1)
    r.video.currentTime = 0.04
    r.tick(); await flush()
    expect(frames(r)).toBe(1) // the first is still in flight
    r.answer()
    r.tick(); await flush()
    expect(frames(r)).toBe(2) // a new picture, and the worker is free
    r.answer()
    r.tick(); await flush()
    expect(frames(r)).toBe(2) // the camera is still on the picture it sent: not a new one
    expect(r.bitmaps).toHaveLength(2)
  })

  it('waits while the camera has no picture yet', async () => {
    const r = rig()
    r.video.readyState = 1
    await on(r)
    await flush()
    r.video.currentTime = 1
    r.tick(); await flush()
    expect(frames(r)).toBe(0)
    r.video.readyState = 4
    r.tick(); await flush()
    expect(frames(r)).toBe(1)
  })

  it('closes a picture that was made after a stop, and frees the slot when a picture cannot be made', async () => {
    const r = rig()
    const late = { close: vi.fn() }
    let made: (b: { close(): void }) => void = () => undefined
    const c = createHandController({ ...r.deps, toBitmap: () => new Promise((res) => { made = res }) })
    await c.start()
    c.stop() // the first picture is still being made
    made(late)
    await flush()
    expect(late.close).toHaveBeenCalled()
    expect(frames(r)).toBe(0)

    const q = rig()
    const failing = { ...q.deps, toBitmap: vi.fn().mockRejectedValueOnce(new Error('x')).mockImplementation(q.deps.toBitmap) }
    const c2 = createHandController(failing)
    await c2.start() // the first picture cannot be made
    await flush()
    q.video.currentTime = 2
    q.tick(); await flush()
    expect(frames(q)).toBe(1)
  })

  it('turns rotate, pan and zoom events into one camera step', async () => {
    const r = rig()
    await on(r)
    r.rec.next = { events: [
      { type: 'rotate', dx: 0.1, dy: 0.05 } as GestureEvent,
      { type: 'pan', dx: 0.02, dy: -0.01 } as GestureEvent,
      { type: 'zoom', factor: 1.2, source: 'hands' } as GestureEvent,
      { type: 'zoom', factor: 1.1, source: 'depth' } as GestureEvent,
    ], state: state({ op: 'rotate' }) }
    r.answer()
    expect(r.move).toHaveBeenCalledTimes(1)
    const m = r.move.mock.calls[0][0]
    expect(m.yaw).toBeCloseTo(0.1 * FEEL.yaw)
    expect(m.pitch).toBeCloseTo(-0.05 * FEEL.pitch)
    expect(m.panX).toBeCloseTo(0.02 * FEEL.pan)
    expect(m.panY).toBeCloseTo(-0.01 * FEEL.pan)
    expect(m.dolly).toBeCloseTo(Math.pow(1.2, -FEEL.zoomTwoHand) * Math.pow(1.1, -FEEL.zoomDepth))
    expect(r.deps.canvas).toBeDefined()
  })

  it('does not move the camera when nothing moved', async () => {
    const r = rig()
    await on(r)
    r.answer()
    expect(r.move).not.toHaveBeenCalled()
  })

  it('clicks the canvas where the hand selected, and hovers it where the hand points (once per place)', async () => {
    const r = rig()
    await on(r)
    r.rec.next = { events: [{ type: 'select', x: 0.5, y: 0.25 } as GestureEvent], state: state({ cursor: { x: 0.5, y: 0.25 } }) }
    r.answer()
    const calls = r.canvas.dispatchEvent.mock.calls.map((c) => c[0] as unknown as FakeMouseEvent)
    expect(calls.map((e) => e.type)).toEqual(['click', 'pointermove'])
    expect(calls[0].init).toMatchObject({ clientX: 110, clientY: 45 })
    r.rec.next = { events: [], state: state({ cursor: { x: 0.5, y: 0.25 } }) }
    r.answer() // same place: no new hover
    expect(r.canvas.dispatchEvent).toHaveBeenCalledTimes(2)
    r.rec.next = { events: [], state: state({ cursor: null }) }
    r.answer() // the hand left: nothing dispatched
    expect(r.canvas.dispatchEvent).toHaveBeenCalledTimes(2)
  })

  it('does nothing with a click when the map has no canvas any more', async () => {
    const r = rig()
    let has = true
    const c = createHandController({ ...r.deps, canvas: () => (has ? r.canvas : null) })
    await c.start()
    has = false
    r.rec.next = { events: [{ type: 'select', x: 0.5, y: 0.5 } as GestureEvent], state: state() }
    r.answer()
    expect(r.canvas.dispatchEvent).not.toHaveBeenCalled()
  })

  it('resets the view when both palms are pulled apart fast, and ignores the other events', async () => {
    const r = rig()
    await on(r)
    r.rec.next = { events: [{ type: 'explode' } as GestureEvent, { type: 'implode' } as GestureEvent], state: state() }
    r.answer()
    expect(r.reset).toHaveBeenCalledTimes(1)
    expect(r.move).not.toHaveBeenCalled()
  })

  it('shows what the pane needs: paused, cursor, dwell, hands, the rate and the tracker time', async () => {
    const r = rig()
    const c = await on(r)
    r.clock.t = 1050
    r.rec.next = { events: [], state: state({ paused: true, op: 'pan', cursor: { x: 0.3, y: 0.4 }, dwell: 0.5, hands: [{ pose: 'point' }] as RecognizerState['hands'] }) }
    r.answer({ ms: 33, hands: [[{ x: 0.1, y: 0.2, z: 0 }]] })
    expect(c.ui).toMatchObject({ paused: true, op: 'pan', cursor: { x: 0.3, y: 0.4 }, dwell: 0.5, hands: 1, trackMs: 33, poses: ['point'] })
    r.clock.t = 1100
    r.answer()
    r.clock.t = 1150
    r.answer()
    expect(c.ui.fps).toBeGreaterThan(0)
  })

  it('tells the pane only when something it draws changed, unless the tuning overlay is on', async () => {
    const quiet = rig()
    await on(quiet)
    const n = quiet.uis.length
    quiet.answer(); quiet.answer()
    expect(quiet.uis.length).toBe(n + 1) // fps and hands settle once, then nothing new
    const loud = rig({ debug: () => true })
    await on(loud)
    const m = loud.uis.length
    loud.answer(); loud.answer(); loud.answer()
    expect(loud.uis.length).toBe(m + 3)
  })

  it('uses the picture shape for the aspect, or 4:3 before the camera has a size, and ignores a late or odd message', async () => {
    const r = rig()
    await on(r)
    r.video.videoHeight = 0
    r.answer()
    expect(r.rec.update.mock.calls[0][0].aspect).toBeCloseTo(4 / 3)
    r.answer()
    r.worker.onmessage?.({ data: { type: 'ready', delegate: 'GPU' } }) // not a frame answer: ignored
    expect(r.rec.update).toHaveBeenCalledTimes(2)
  })

  it('ignores an answer that arrives after a stop', async () => {
    const r = rig()
    const c = await on(r)
    const onmessage = r.worker.onmessage
    c.stop()
    expect(r.worker.onmessage).toBeNull()
    onmessage?.({ data: { type: 'hands', t: 1, hands: [], ms: 1 } })
    expect(r.rec.update).not.toHaveBeenCalled()
  })

  it('a tick after a stop does nothing and asks for no more', async () => {
    const r = rig()
    const c = await on(r)
    const cb = r.ticks[r.ticks.length - 1]
    c.stop()
    r.ticks.length = 0
    cb()
    expect(r.ticks.length).toBe(0)
  })
})

describe('createHandController: stopping', () => {
  it('stops every camera track, the picture, the worker and main, and the recognizer', async () => {
    const r = rig()
    const c = await on(r)
    c.stop()
    expect(r.track.stop).toHaveBeenCalled()
    expect(r.video.pause).toHaveBeenCalled()
    expect(r.video.srcObject).toBeNull()
    expect(r.worker.sent.some((m) => m.type === 'close')).toBe(true)
    expect(r.worker.terminate).toHaveBeenCalled()
    expect(r.grant).toHaveBeenLastCalledWith(false)
    expect(r.rec.reset).toHaveBeenCalled()
    expect(r.cancelled).toBeGreaterThan(0)
    expect(c.ui).toMatchObject({ status: 'off', error: null })
  })

  it('is safe when a track, the worker or main throws or has gone', async () => {
    const r = rig({ grant: async (on) => { if (!on) throw new Error('gone'); return { ok: true as const } } })
    const c = await on(r)
    r.track.stop.mockImplementation(() => { throw new Error('gone') })
    r.worker.postMessage.mockImplementation(() => { throw new Error('gone') })
    expect(() => c.stop()).not.toThrow()
    expect(r.worker.terminate).toHaveBeenCalled()
    await flush()
  })

  it('is safe to call twice, and clears an error when closed', async () => {
    const r = rig({ canvas: false })
    const c = createHandController(r.deps)
    await c.start()
    expect(c.ui.error).toBe(HAND_WORDS.flat)
    c.stop()
    expect(c.ui.error).toBeNull()
    c.stop()
    expect(r.grant).not.toHaveBeenCalled()
  })

  it('can start again after a stop', async () => {
    const r = rig()
    const c = await on(r)
    c.stop()
    await c.start()
    expect(c.ui.status).toBe('on')
  })

  it('makes its own recognizer when none is given', async () => {
    const r = rig()
    const c = createHandController({ ...r.deps, recognizer: undefined })
    expect(typeof c.recognizer.update).toBe('function')
  })
})

describe('a start whose step never answers ends in a sentence', () => {
  const never = (): Promise<never> => new Promise(() => undefined)
  const settle = async (r: Rig, ms: number): Promise<ReturnType<typeof createHandController>> => {
    const c = createHandController(r.deps)
    void c.start()
    await vi.advanceTimersByTimeAsync(ms - 1)
    expect(c.ui.status).toBe('starting')
    await vi.advanceTimersByTimeAsync(1)
    expect(c.ui.status).toBe('off')
    expect(r.grant).toHaveBeenLastCalledWith(false)
    return c
  }
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('the permission; a yes that comes after that is given back, and nothing was opened', async () => {
    let answer: (v: { ok: true }) => void = () => undefined
    const r = rig({ grant: (on) => (on ? new Promise((res) => { answer = res }) : Promise.resolve({ ok: true as const })) })
    const c = await settle(r, START_LIMITS.permission)
    expect(c.ui.error).toBe(HAND_WORDS.silent)
    expect(r.grant.mock.calls.map((x) => x[0])).toEqual([true, false])
    answer({ ok: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(r.grant.mock.calls.map((x) => x[0])).toEqual([true, false, false])
    expect(r.worker.postMessage).not.toHaveBeenCalled()
  })

  it('the permission; a late yes never turns the camera off under a newer start', async () => {
    const answers: Array<(v: { ok: true }) => void> = []
    const r = rig({ grant: (on) => (on ? new Promise((res) => { answers.push(res) }) : Promise.resolve({ ok: true as const })) })
    const c = await settle(r, START_LIMITS.permission)
    void c.start()
    answers.forEach((yes) => yes({ ok: true })) // one system prompt answers both
    await vi.advanceTimersByTimeAsync(0)
    expect(c.ui).toMatchObject({ status: 'on', error: null })
    expect(r.grant.mock.calls.map((x) => x[0])).toEqual([true, false, true])
    c.stop()
  })

  it('the permission, when asking for it breaks', async () => {
    const r = rig({ grant: (on) => (on ? Promise.reject(new Error('ipc gone')) : Promise.resolve({ ok: true as const })) })
    const c = createHandController(r.deps)
    await c.start()
    expect(c.ui).toMatchObject({ status: 'off', error: HAND_WORDS.failed })
  })

  it('the tracker', async () => {
    const r = rig({ initAnswer: 'never' })
    const c = await settle(r, START_LIMITS.tracker)
    expect(c.ui.error).toBe(HAND_WORDS.failed)
    expect(r.worker.terminate).toHaveBeenCalled()
  })

  it('the camera; one that opens after that is let go, and a new start can follow', async () => {
    let open: (s: unknown) => void = () => undefined
    const r = rig({ getStream: () => new Promise((res) => { open = res }) })
    const c = await settle(r, START_LIMITS.camera)
    expect(c.ui.error).toBe(HAND_WORDS.silent)
    open({ getTracks: () => [r.track] })
    await vi.advanceTimersByTimeAsync(0)
    expect(r.track.stop).toHaveBeenCalledTimes(1)
    expect(c.ui.status).toBe('off')
    void c.start()
    await vi.advanceTimersByTimeAsync(0)
    open({ getTracks: () => [r.track] })
    await vi.advanceTimersByTimeAsync(0)
    expect(c.ui).toMatchObject({ status: 'on', error: null })
    c.stop()
  })

  it('the picture', async () => {
    const r = rig({ play: never })
    const c = await settle(r, START_LIMITS.picture)
    expect(c.ui.error).toBe(HAND_WORDS.failed)
    expect(r.track.stop).toHaveBeenCalled()
  })
})

describe('createHandController: the tracker or the camera stops answering while it is on', () => {
  /** `ms` of the map's frames going by, 60 a second, each with a new camera picture unless `frozen`. */
  const pass = async (r: Rig, ms: number, frozen = false): Promise<void> => {
    for (let t = 0; t < ms; t += 16) {
      r.clock.t += 16
      if (!frozen) r.video.currentTime += 0.016
      r.tick()
      await Promise.resolve()
    }
  }
  const off = (r: Rig, c: ReturnType<typeof createHandController>): void => {
    expect(c.ui).toMatchObject({ status: 'off', error: HAND_WORDS.stopped })
    expect(r.track.stop).toHaveBeenCalled()
    expect(r.worker.terminate).toHaveBeenCalled()
    expect(r.grant).toHaveBeenLastCalledWith(false)
  }

  it('a worker that crashes turns it off in plain words and lets the camera go; it can be started again', async () => {
    const r = rig()
    const c = await on(r)
    r.worker.onerror?.({})
    off(r, c)
    await c.start()
    expect(c.ui).toMatchObject({ status: 'on', error: null })
  })

  it('a worker that says its tracker is broken does the same', async () => {
    const r = rig()
    const c = await on(r)
    r.worker.onmessage?.({ data: { type: 'failed', reason: 'context lost' } })
    off(r, c)
  })

  it('a worker that never answers a picture does the same, after SILENT_MS and not before', async () => {
    const r = rig()
    const c = await on(r)
    await pass(r, SILENT_MS - 500)
    expect(c.ui.status).toBe('on')
    await pass(r, 1000)
    off(r, c)
  })

  it('a camera that stops sending pictures (unplugged) does the same', async () => {
    const r = rig()
    const c = await on(r)
    await flush()
    r.answer()
    await pass(r, SILENT_MS + 500, true)
    off(r, c)
  })

  it('stays on while answers come, however long it runs', async () => {
    const r = rig()
    const c = await on(r)
    for (let i = 0; i < 6; i++) { await pass(r, SILENT_MS / 2); r.answer() }
    expect(c.ui.status).toBe('on')
  })

  it('time the map drew nothing (a hidden window, a sleeping computer) does not count', async () => {
    const r = rig()
    const c = await on(r)
    r.clock.t += SILENT_MS * 10
    r.tick()
    expect(c.ui.status).toBe('on')
  })
})
