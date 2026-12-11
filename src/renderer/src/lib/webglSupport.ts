/**
 * True only when a real, hardware-accelerated WebGL2 context is available. Gates xterm's
 * WebGL renderer: under software GL (headless CI, VMs, old/blocked drivers) the addon
 * initializes but then throws ASYNCHRONOUSLY (undefined render dimensions / `_isDisposed`
 * on teardown) — a crash that escapes the synchronous guard around loadAddon — so we never
 * load it there and keep the robust DOM renderer. Returns false in non-DOM environments.
 *
 * The probe context is explicitly released before returning. A browser allows only a small
 * number of live WebGL contexts (Chromium's limit is around 16) and silently evicts the
 * oldest when the cap is hit. This ran once per terminal pane, so a probe context merely
 * dropped on the floor — alive until GC gets to it — meant opening and closing terminals
 * could push the contexts that real terminals were rendering with out of the cap. Those
 * panes then fall back to the DOM renderer mid-session, which reads as typing going
 * choppy, with nothing logged to explain it.
 *
 * BUILDFLAKE: a probe is a context made plus a dozen synchronous round trips to the GPU
 * process, and with the GPU busy (software GL drawing the map, macOS CI) one probe on the
 * main thread froze the page for 2.5 to 4.6 s. Every terminal pane probed at mount, so
 * opening Build it's agent terminal stalled the page right after its dialog closed. So:
 * - the answer is kept for the page, and a context lost anywhere in the page (the GPU
 *   process may have restarted, perhaps in software) drops it; an answer the page got
 *   itself with no context at all (no WebGL2, getContext throwing) is not kept;
 * - the app asks in a worker (webglProbe.worker.ts, given by main.tsx), off the main thread,
 *   once at start; a pane that mounts before the answer stays on the DOM renderer and takes
 *   its WebGL lease when the answer comes. Only with no worker given (tests) does the page
 *   ask on its own thread.
 *
 * FLAKES R1 (FR-3): the worker's answer is one page-level state with a generation: pending,
 * then hardware or none, and that answer holds for the generation.
 * - A worker that has not answered in HARDWARE_WEBGL_DEADLINE_MS is terminated, and the answer
 *   is none. A worker error, no OffscreenCanvas or no context is none too.
 * - The probe asks isContextLost() before it reads anything: a lost context is none.
 * - Any context lost in the page starts a new generation; a reply from an older one is ignored.
 * - When an answer comes, every pane still on the DOM renderer and waiting for one is offered it
 *   (watchHardwareWebgl), not just the panes that mount after it.
 *
 * OPENHANG (OF-3): the World pane still asked on the page's thread (createWorldViewer's hasWebGL, at each mount), and
 * with the GPU process stuck that one context froze the whole page: the World's slow line and Try again are timers on
 * the same thread, so they froze with it. Its question, whether the page can make any WebGL context at all, is now the
 * worker's too, answered from the same context as the terminals' (probeWebgl).
 * - The deadline still settles the terminals' answer (hardware) as none, but the worker goes on asking: its late reply
 *   answers the World's question (any) and leaves hardware as it was for the generation (FR-3).
 * - A worker silent for WEBGL_GIVE_UP_MS is terminated, and there is no WebGL for the generation.
 * - OF-34: the deadline's none is provisional. A probe slower than the deadline (a held launch: an endpoint agent holding
 *   each new process) kept a machine with a real GPU on the DOM renderer until a context was lost. So the worker's own
 *   late answer, if hardware, upgrades the terminals, once, for that generation: every pane still on the DOM renderer
 *   and watching takes its lease, and panes after find it kept. A none the worker gave (software GL, no WebGL2, an
 *   error, the give-up) is final as before, and the deadline of an ask made only for the World (askAnyWebglAgain, the
 *   terminals' answer already given) makes nothing provisional.
 * - A lost context forgets both answers. askAnyWebglAgain asks the World's question afresh (the pane found no WebGL and
 *   the window came back to the front); it changes only the World's answer.
 */
let known: boolean | null = null
/** The terminals' none came from the deadline, not the worker: the worker's late answer may still upgrade it (OF-34). */
let noneByDeadline = false
/** Whether the page can make any WebGL context at all (the World's 3D map): null until the worker answers. */
let anyKnown: boolean | null = null
/** When the World's answer came (performance.now(), ms since the page started): null until it does. */
let anyAt: number | null = null
let lossWatched = false
let ProbeWorker: (new () => Worker) | null = null
/**
 * The worker asking for the current generation. An ask ends when its answer comes or its generation does (a context
 * lost: a forget, which starts the next), so a reply to any ask but the one in `asking` is from an older generation, or
 * a second reply to one already answered, and is ignored.
 */
interface Asking {
  worker: Worker | null
  timer: ReturnType<typeof setTimeout> | undefined
  /** WEBGL_GIVE_UP_MS: the worker is terminated, and there is no WebGL for the generation. */
  giveUp?: ReturnType<typeof setTimeout>
}
/** The ask in flight for the current generation, if any. */
let asking: Asking | null = null
/** Panes waiting for an answer, for as long as they wait. */
const watchers = new Set<(hardware: boolean) => void>()
/** Callers of askHardwareWebgl waiting for the next answer. */
let waiters: Array<(hardware: boolean) => void> = []
/** Waiting for the World's answer (watchAnyWebgl), for as long as they wait. */
const anyWatchers = new Set<(any: boolean) => void>()

/** How long the worker has to answer before the terminals take none for an answer (the worker goes on asking). */
export const HARDWARE_WEBGL_DEADLINE_MS = 3000
/** How long the worker may go on asking before it is terminated and the page takes no WebGL for an answer. */
export const WEBGL_GIVE_UP_MS = 300_000

/** The worker's reply: the WebGL2 renderer's name ('' when hidden, null with no WebGL2 context), and whether any WebGL context could be made. */
export interface WebglProbe {
  renderer: string | null
  any: boolean
}

const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic/i

/**
 * The renderer a fresh context names: '' when the host hides it (no debug extension, which
 * counts as hardware: the behaviour that shipped), null when there is no context at all or it
 * is already lost. The context is handed straight back rather than left for GC.
 */
export function probeRenderer(getGl: () => WebGL2RenderingContext | null): string | null {
  try {
    const gl = getGl()
    if (!gl) return null
    try {
      if (gl.isContextLost()) return null
      const dbg = gl.getExtension('WEBGL_debug_renderer_info')
      return dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : ''
    } finally {
      try { gl.getExtension('WEBGL_lose_context')?.loseContext() } catch { /* nothing to release */ }
    }
  } catch {
    return null
  }
}

/**
 * Both questions from one context: the WebGL2 renderer the terminals need, and, with no WebGL2, whether a WebGL1
 * context can be made instead (createWorldViewer's hasWebGL takes either). `getGl` makes a fresh context of the kind.
 */
export function probeWebgl(getGl: (kind: 'webgl2' | 'webgl') => WebGLRenderingContext | null): WebglProbe {
  const renderer = probeRenderer(() => getGl('webgl2') as WebGL2RenderingContext | null)
  if (renderer !== null) return { renderer, any: true }
  return { renderer: null, any: probeRenderer(() => getGl('webgl') as WebGL2RenderingContext | null) !== null }
}

/** A reply as the page reads it: an older worker's bare renderer name counts as a WebGL2 context, anything else as none. */
function readReply(data: unknown): WebglProbe {
  if (typeof data === 'string') return { renderer: data, any: true }
  if (data !== null && typeof data === 'object') {
    const d = data as Partial<WebglProbe>
    const renderer = typeof d.renderer === 'string' ? d.renderer : null
    return { renderer, any: renderer !== null || d.any === true }
  }
  return { renderer: null, any: false }
}

/** SwiftShader / llvmpipe / softpipe / ANGLE-software / Microsoft Basic Render: where the addon crashes. */
const isHardware = (renderer: string): boolean => !SOFTWARE.test(renderer)

/** Ends the worker asking, if any: terminated, its deadline cleared. */
function stopAsking(): void {
  const a = asking
  asking = null
  if (!a) return
  clearTimeout(a.timer)
  clearTimeout(a.giveUp)
  try { a.worker?.terminate() } catch { /* already gone */ }
}

/** Drop the kept answer (and any in flight) and start a new generation; anyone still waiting is asked for again. */
export function forgetHardwareWebgl(): void {
  known = null
  noneByDeadline = false
  anyKnown = null
  anyAt = null
  stopAsking()
  if (watchers.size > 0 || waiters.length > 0 || anyWatchers.size > 0) startAsking()
}

function watchLoss(): void {
  if (lossWatched) return
  // webglcontextlost does not bubble; a capture listener on the document still sees it for
  // every canvas in the page (a probe's own canvas is never in the page).
  document.addEventListener('webglcontextlost', forgetHardwareWebgl, true)
  lossWatched = true
}

/** Ask on this thread. Only for a page with no probe worker (tests); the app asks in the worker. */
export function hasHardwareWebgl(): boolean {
  if (known !== null) return known
  if (typeof document === 'undefined') return false
  watchLoss()
  const renderer = probeRenderer(() => document.createElement('canvas').getContext('webgl2') as WebGL2RenderingContext | null)
  if (renderer === null) return false
  known = isHardware(renderer)
  return known
}

/** What the run's log says the terminals were given. */
const rendererNote = (renderer: string | null): string => (renderer === null ? 'no hardware context' : renderer === '' ? 'renderer hidden' : renderer)

/**
 * The terminals' answer for the generation, once: kept and given to everyone waiting. `why` names it in the log when
 * the worker had not answered.
 */
function settleHardware(renderer: string | null, why?: string): void {
  if (known !== null) return
  const hardware = renderer !== null && isHardware(renderer)
  known = hardware
  // One line per answer, so a run can tell which renderer its terminals were given (FR-5).
  console.info(`[webgl] terminals render on ${hardware ? 'the WebGL canvas' : 'the DOM'} (${why ?? rendererNote(renderer)})`)
  const now = waiters
  waiters = []
  for (const resolve of now) resolve(hardware)
  for (const watcher of [...watchers]) {
    try { watcher(hardware) } catch { /* one pane's failure is its own */ }
  }
}

/**
 * OF-34: the worker's answer after the deadline gave the terminals none. Hardware upgrades them, once (the panes still
 * watching take their lease); anything else leaves the none as it is. Either way the none is no longer provisional.
 */
function settleLate(renderer: string | null): void {
  noneByDeadline = false
  if (renderer === null || !isHardware(renderer)) return
  known = true
  console.info(`[webgl] terminals render on the WebGL canvas (${rendererNote(renderer)}, answered after the ${HARDWARE_WEBGL_DEADLINE_MS} ms deadline)`)
  for (const watcher of [...watchers]) {
    try { watcher(true) } catch { /* one pane's failure is its own */ }
  }
}

/** The World's answer: kept and given to everyone waiting for it. */
function settleAny(any: boolean): void {
  anyKnown = any
  anyAt = performance.now()
  for (const watcher of [...anyWatchers]) {
    try { watcher(any) } catch { /* one watcher's failure is its own */ }
  }
}

/** The worker's reply for its generation. One from an older generation, or a second one, is ignored. */
function answer(ask: Asking, data: unknown): void {
  if (asking !== ask) return
  stopAsking()
  const reply = readReply(data)
  if (noneByDeadline) settleLate(reply.renderer)
  else settleHardware(reply.renderer)
  settleAny(reply.any)
}

/**
 * Starts the worker for this generation, unless one is asking or both answers are known; `again` asks the World's
 * question afresh even so.
 */
function startAsking(again = false): void {
  if (asking || !ProbeWorker || (!again && known !== null && anyKnown !== null)) return
  watchLoss()
  const Ctor = ProbeWorker
  const ask: Asking = { worker: null, timer: undefined }
  asking = ask
  ask.timer = setTimeout(() => {
    if (asking !== ask || known !== null) return
    noneByDeadline = true
    settleHardware(null, `no answer in ${HARDWARE_WEBGL_DEADLINE_MS} ms`)
  }, HARDWARE_WEBGL_DEADLINE_MS)
  ask.giveUp = setTimeout(() => {
    if (asking !== ask) return
    console.info(`[webgl] no answer from the GPU in ${WEBGL_GIVE_UP_MS} ms: no WebGL`)
    answer(ask, null)
  }, WEBGL_GIVE_UP_MS)
  try {
    const w = new Ctor()
    ask.worker = w
    w.onmessage = (e: MessageEvent) => answer(ask, e.data)
    w.onerror = () => answer(ask, null)
  } catch {
    answer(ask, null)
  }
}

/**
 * The answer as a pane mounts: kept, or asked here when there is no worker; null while the
 * worker is still asking (watchHardwareWebgl gives it when it comes).
 */
export function hardwareWebglNow(): boolean | null {
  if (known !== null) return known
  if (!ProbeWorker) return hasHardwareWebgl()
  startAsking()
  return known
}

/** The answer, from the worker when one was given: the kept one, or the next to come. */
export function askHardwareWebgl(): Promise<boolean> {
  if (known !== null) return Promise.resolve(known)
  if (!ProbeWorker) return Promise.resolve(hasHardwareWebgl())
  return new Promise<boolean>((resolve) => {
    waiters.push(resolve)
    startAsking()
  })
}

/**
 * A pane waiting for the answer: `onAnswer` is called with each answer that comes while it
 * watches (a context lost meanwhile asks again). Returns the call that stops watching.
 */
export function watchHardwareWebgl(onAnswer: (hardware: boolean) => void): () => void {
  watchers.add(onAnswer)
  startAsking()
  return () => { watchers.delete(onAnswer) }
}

/**
 * Give the page its probe worker and ask at once, at start, while the GPU has little else to
 * do: every pane after that finds the answer kept.
 */
export function warmHardwareWebgl(Worker: new () => Worker): void {
  ProbeWorker = Worker
  startAsking()
}

/**
 * The World's answer as its pane opens: whether the page can make any WebGL context, null while the worker asks
 * (watchAnyWebgl gives it when it comes) and with no worker given (the page then asks on its own thread).
 */
export function anyWebglNow(): boolean | null {
  if (anyKnown !== null || !ProbeWorker) return anyKnown
  startAsking()
  return anyKnown
}

/**
 * E2E only (OF-8, exposed as window.__termpolis_webgl_answer by main.tsx under the World probe flag): the World's
 * answer for this generation and when it came, in ms since the page started; both null while it is asked.
 */
export function anyWebglAnswer(): { any: boolean | null; atMs: number | null } {
  return { any: anyKnown, atMs: anyAt }
}

/** Whether the page asks in its probe worker (the app), so nothing on the page need make a context to ask. */
export function asksInWorker(): boolean {
  return ProbeWorker !== null
}

/** Waiting for the World's answer: `onAnswer` is called with each that comes while it watches. Returns the call that stops watching. */
export function watchAnyWebgl(onAnswer: (any: boolean) => void): () => void {
  anyWatchers.add(onAnswer)
  startAsking()
  return () => { anyWatchers.delete(onAnswer) }
}

/** Asks the World's question afresh, in the worker (a GPU blocked for a while may be back); the answer reaches watchAnyWebgl. */
export function askAnyWebglAgain(): void {
  startAsking(true)
}

/** Tests: back to a page with no probe worker, no answer and nobody waiting. */
export function resetHardwareWebglForTests(): void {
  ProbeWorker = null
  watchers.clear()
  anyWatchers.clear()
  waiters = []
  forgetHardwareWebgl()
}
