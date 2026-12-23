// Hand control: the controller. It owns everything with a camera in it, so the rule "the camera is on only while the person
// has hand control on" lives in one place: start() asks main for the camera (main refuses unless Settings has it on, and the
// ask comes from the person's click), starts the tracking worker, then the camera; stop() ends every track, the worker and
// main's permission, and is safe to call at any moment, from any state, any number of times.
//
// Frames: one at a time. A picture goes to the worker and the next waits for its answer, so a slow GPU lowers the rate and
// never builds a queue. Each answer goes through the recognizer, and the events it gives drive the viewer: the same
// camera and select paths a mouse uses (viewer.gestureMove, a click on the canvas), never a path of their own.
import { createRecognizer, DEFAULTS, type GestureEvent, type Landmark, type Recognizer, type RecognizerState } from './recognizer'
import { HAND_WORDS } from './handEvents'
import type { FromWorker, ToWorker } from './trackerProtocol'

export type HandStatus = 'off' | 'starting' | 'on'

/** What the pane shows: the toggle, the indicator, the legend's state and the debug overlay. */
export interface HandUi {
  status: HandStatus
  /** Plain words about why it would not start (or stopped); null otherwise. */
  error: string | null
  paused: boolean
  op: string | null
  /** Where the pointing hand is, as a share of the map (0..1), or null. */
  cursor: { x: number; y: number } | null
  /** 0..1 progress of a dwell select. */
  dwell: number
  hands: number
  delegate: 'GPU' | 'CPU' | null
  /** Frames a second, and the worker's time for one (ms). */
  fps: number
  trackMs: number
  /** The last landmarks and poses (for the debug overlay only). */
  landmarks: ReadonlyArray<ReadonlyArray<Landmark>>
  poses: string[]
}

export const IDLE_UI: HandUi = {
  status: 'off', error: null, paused: false, op: null, cursor: null, dwell: 0, hands: 0, delegate: null, fps: 0, trackMs: 0, landmarks: [], poses: [],
}

export interface WorkerLike {
  postMessage(msg: ToWorker, transfer?: Transferable[]): void
  terminate(): void
  onmessage: ((e: { data: FromWorker }) => void) | null
  onerror: ((e: unknown) => void) | null
}
export interface VideoLike {
  srcObject: MediaStream | null
  readyState: number
  currentTime: number
  videoWidth: number
  videoHeight: number
  play(): Promise<void>
  pause(): void
}
export interface StreamLike { getTracks(): Array<{ stop(): void }> }

export interface HandControllerDeps {
  /** Asks main for the camera (or lets it go); main says no unless the Settings switch is on. */
  grant(on: boolean): Promise<{ ok: true } | { ok: false; error: string }>
  /** The camera, video only. */
  getStream(): Promise<StreamLike>
  makeWorker(): WorkerLike
  makeVideo(): VideoLike
  toBitmap(video: VideoLike): Promise<{ close(): void }>
  /** Calls `cb` before the next picture is due; returns how to cancel it. */
  nextFrame(cb: () => void): () => void
  now(): number
  /** The 3D map's camera, and the map's reset: the same ones the mouse and the toolbar use. */
  move(d: { yaw: number; pitch: number; panX: number; panY: number; dolly: number }): void
  reset(): void
  /** The map's canvas (clicks and the hover go there), or null when there is none (the 2D map). */
  canvas(): { getBoundingClientRect(): { left: number; top: number; width: number; height: number }; dispatchEvent(e: Event): boolean } | null
  recognizer?: Recognizer
  /** True while the tuning overlay is on: it wants every frame's landmarks, not only a change of what the pane draws. */
  debug?: () => boolean
  /** Told after each change of what the pane shows. */
  onUi(ui: HandUi): void
}

/** How far the camera turns, slides and zooms for what the hand covers (tuned on the spike; real-webcam tuning is open). */
export const FEEL = { yaw: 3.4, pitch: 2.4, pan: 1.3, zoomTwoHand: 1.6, zoomDepth: 2.2 } as const

/** The plain words for a camera that would not open: getUserMedia's error names. */
export function cameraWords(e: unknown): string {
  const name = typeof e === 'object' && e !== null && 'name' in e ? String((e as { name: unknown }).name) : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') return HAND_WORDS.denied
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') return HAND_WORDS.noCamera
  if (name === 'NotReadableError' || name === 'AbortError' || name === 'TrackStartError') return HAND_WORDS.busy
  if (name === 'TimeoutError') return HAND_WORDS.silent
  return HAND_WORDS.failed
}

/** How long each step of a start may take (ms). A step that never answers ends in a sentence, not in "Starting the camera" for good.
 *  The permission's is the longest: macOS may be asking the user for it. */
export const START_LIMITS = { permission: 60_000, tracker: 40_000, camera: 20_000, picture: 10_000 } as const

/** How long it may run with no answer to a picture, or no new picture, before it turns itself off (ms of the map's frames going by). */
export const SILENT_MS = 20_000
/** The most one frame of the map adds to that: a window that was hidden, or a computer that slept, is not a tracker that hung. */
const FRAME_MS = 250

/** The step's answer, or a rejection when it takes longer than `ms`. */
function within<T>(step: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const late = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new DOMException('no answer', 'TimeoutError')), ms) })
  return Promise.race([step, late]).finally(() => clearTimeout(timer))
}

export interface HandController {
  start(): Promise<void>
  stop(): void
  readonly ui: HandUi
  readonly recognizer: Recognizer
}

export function createHandController(deps: HandControllerDeps): HandController {
  const recognizer = deps.recognizer ?? createRecognizer({ ...DEFAULTS })
  let ui: HandUi = IDLE_UI
  let run = 0 // each start makes a new one; a stop (or a newer start) ends the older one's awaits
  let worker: WorkerLike | null = null
  let video: VideoLike | null = null
  let stream: StreamLike | null = null
  let cancel: (() => void) | null = null
  let inFlight = false
  let lastTime = -1
  let cursorAt = ''
  let rate = 0
  let lastResult = 0
  let silent = 0
  let lastTick = 0
  let key = ''

  const publish = (patch: Partial<HandUi>, force = false): void => {
    ui = { ...ui, ...patch }
    // Quiet unless something the pane draws changed: the landmarks (debug only) change at every frame.
    const k = [ui.status, ui.error, ui.paused, ui.op, ui.hands, ui.delegate, ui.cursor?.x.toFixed(2), ui.cursor?.y.toFixed(2), ui.dwell.toFixed(1), Math.round(ui.fps / 2)].join('|')
    if (!force && k === key && !(deps.debug?.() ?? false)) return
    key = k
    deps.onUi(ui)
  }

  /** Everything that holds the camera, released. Safe at any moment. */
  function release(): void {
    run++
    cancel?.()
    cancel = null
    try { stream?.getTracks().forEach((t) => t.stop()) } catch { /* a track already gone */ }
    stream = null
    if (video) { video.pause(); video.srcObject = null }
    video = null
    if (worker) {
      worker.onmessage = null
      worker.onerror = null
      try { worker.postMessage({ type: 'close' }) } catch { /* a worker already gone */ }
      worker.terminate()
    }
    worker = null
    inFlight = false
    lastTime = -1
    cursorAt = ''
    rate = 0
    recognizer.reset()
  }

  function fail(words: string): void {
    run++ // a step that answers after this belongs to no start
    release()
    void deps.grant(false).catch(() => undefined)
    publish({ ...IDLE_UI, error: words }, true)
  }

  /** Clicks or hovers the map's canvas at a share of its size, as a pointer there would. */
  function pointAt(type: 'click' | 'pointermove', x: number, y: number): void {
    const c = deps.canvas()
    if (c === null) return
    const r = c.getBoundingClientRect()
    c.dispatchEvent(new MouseEvent(type, { clientX: r.left + x * r.width, clientY: r.top + y * r.height, bubbles: true, cancelable: true }))
  }

  function apply(events: readonly GestureEvent[], state: RecognizerState): void {
    const m = { yaw: 0, pitch: 0, panX: 0, panY: 0, dolly: 1 }
    let moved = false
    for (const e of events) {
      if (e.type === 'rotate') { m.yaw += e.dx * FEEL.yaw; m.pitch -= e.dy * FEEL.pitch; moved = true }
      else if (e.type === 'pan') { m.panX += e.dx * FEEL.pan; m.panY += e.dy * FEEL.pan; moved = true }
      else if (e.type === 'zoom') { m.dolly *= Math.pow(e.factor, -(e.source === 'depth' ? FEEL.zoomDepth : FEEL.zoomTwoHand)); moved = true }
      else if (e.type === 'select') pointAt('click', e.x, e.y)
      else if (e.type === 'explode') deps.reset() // pulling both palms apart fast: back to the whole map
    }
    if (moved) deps.move(m)
    // The pointing hand hovers what it is over, as a mouse would.
    const at = state.cursor ? `${state.cursor.x.toFixed(3)},${state.cursor.y.toFixed(3)}` : ''
    if (at !== cursorAt) {
      cursorAt = at
      if (state.cursor) pointAt('pointermove', state.cursor.x, state.cursor.y)
    }
  }

  function onResult(msg: FromWorker, mine: number): void {
    if (mine !== run) return
    if (msg.type === 'failed') { fail(HAND_WORDS.stopped); return }
    if (msg.type !== 'hands') return
    inFlight = false
    silent = 0
    const now = deps.now()
    if (lastResult > 0) rate = rate === 0 ? 1000 / (now - lastResult) : rate * 0.8 + (1000 / Math.max(1, now - lastResult)) * 0.2
    lastResult = now
    const aspect = video && video.videoHeight > 0 ? video.videoWidth / video.videoHeight : 4 / 3
    const { events, state } = recognizer.update({ t: msg.t, aspect, hands: msg.hands.map((landmarks) => ({ landmarks })) })
    apply(events, state)
    publish({
      paused: state.paused, op: state.op, cursor: state.cursor, dwell: state.dwell, hands: state.hands.length,
      fps: rate, trackMs: msg.ms, landmarks: msg.hands, poses: state.hands.map((h) => h.pose),
    })
  }

  function tick(mine: number): void {
    if (mine !== run) return
    const at = deps.now()
    silent += Math.min(at - lastTick, FRAME_MS)
    lastTick = at
    if (silent > SILENT_MS) { fail(HAND_WORDS.stopped); return }
    cancel = deps.nextFrame(() => tick(mine))
    const v = video
    // Only a new picture goes, and only when the worker is not still on the last.
    if (inFlight || v === null || worker === null || v.readyState < 2 || v.currentTime === lastTime) return
    lastTime = v.currentTime
    inFlight = true
    const w = worker
    void deps.toBitmap(v).then((bitmap) => {
      if (mine !== run) { bitmap.close(); return }
      w.postMessage({ type: 'frame', bitmap, t: deps.now() }, [bitmap as unknown as Transferable])
    }).catch(() => { inFlight = false })
  }

  async function start(): Promise<void> {
    if (ui.status !== 'off') return
    if (deps.canvas() === null) { publish({ ...IDLE_UI, error: HAND_WORDS.flat }, true); return }
    const mine = ++run
    publish({ ...IDLE_UI, status: 'starting' }, true)
    const asking = deps.grant(true)
    // A yes that no start is waiting for any more is given back, unless a newer start is on: main has one permission, and it is that one's.
    void asking.then((g) => { if (g.ok && mine !== run && ui.status === 'off') void deps.grant(false).catch(() => undefined) }, () => undefined)
    let granted: Awaited<typeof asking>
    try { granted = await within(asking, START_LIMITS.permission) } catch (e) { if (mine === run) fail(cameraWords(e)); return }
    if (mine !== run) return
    if (!granted.ok) { fail(granted.error); return }
    // The tracker first, the camera after it: the camera is on only when something is ready to look through it.
    const w = deps.makeWorker()
    worker = w
    const ready = await within(new Promise<FromWorker>((resolve) => {
      w.onmessage = (e) => { if (e.data.type !== 'hands') resolve(e.data) }
      w.onerror = () => resolve({ type: 'failed', reason: 'worker error' })
      w.postMessage({ type: 'init' })
    }), START_LIMITS.tracker).catch(() => null)
    if (mine !== run) return
    if (ready === null) { fail(HAND_WORDS.failed); return }
    if (ready.type !== 'ready') { fail(HAND_WORDS.noGraphics); return }
    const opening = deps.getStream()
    let opened: StreamLike
    try {
      opened = await within(opening, START_LIMITS.camera)
    } catch (e) {
      if (mine === run) fail(cameraWords(e))
      // A camera that opens after the limit is let go at once.
      void opening.then((s) => s.getTracks().forEach((t) => t.stop()), () => undefined)
      return
    }
    if (mine !== run) { opened.getTracks().forEach((t) => t.stop()); return }
    stream = opened
    const v = deps.makeVideo()
    video = v
    v.srcObject = stream as unknown as MediaStream
    try { await within(v.play(), START_LIMITS.picture) } catch { if (mine === run) fail(HAND_WORDS.failed); return }
    if (mine !== run) return
    w.onmessage = (e) => onResult(e.data, mine)
    w.onerror = () => { if (mine === run) fail(HAND_WORDS.stopped) }
    lastResult = 0
    silent = 0
    lastTick = deps.now()
    publish({ status: 'on', error: null, delegate: ready.delegate }, true)
    tick(mine)
  }

  return {
    start,
    stop() {
      const was = ui.status
      release()
      if (was !== 'off') void deps.grant(false).catch(() => undefined)
      if (was !== 'off' || ui.error !== null) publish({ ...IDLE_UI }, true)
    },
    get ui() { return ui },
    recognizer,
  }
}
