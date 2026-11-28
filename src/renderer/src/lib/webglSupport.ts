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
 */
let known: boolean | null = null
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
}
/** The ask in flight for the current generation, if any. */
let asking: Asking | null = null
/** Panes waiting for an answer, for as long as they wait. */
const watchers = new Set<(hardware: boolean) => void>()
/** Callers of askHardwareWebgl waiting for the next answer. */
let waiters: Array<(hardware: boolean) => void> = []

/** How long the worker has to answer before the page takes none for an answer. */
export const HARDWARE_WEBGL_DEADLINE_MS = 3000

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

/** SwiftShader / llvmpipe / softpipe / ANGLE-software / Microsoft Basic Render: where the addon crashes. */
const isHardware = (renderer: string): boolean => !SOFTWARE.test(renderer)

/** Ends the worker asking, if any: terminated, its deadline cleared. */
function stopAsking(): void {
  const a = asking
  asking = null
  if (!a) return
  clearTimeout(a.timer)
  try { a.worker?.terminate() } catch { /* already gone */ }
}

/** Drop the kept answer (and any in flight) and start a new generation; anyone still waiting is asked for again. */
export function forgetHardwareWebgl(): void {
  known = null
  stopAsking()
  if (watchers.size > 0 || waiters.length > 0) startAsking()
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

/** The worker's answer for its generation: kept and given to everyone waiting. One from an older generation is ignored. */
function answer(ask: Asking, renderer: string | null): void {
  if (asking !== ask) return
  stopAsking()
  const hardware = renderer !== null && isHardware(renderer)
  known = hardware
  // One line per answer, so a run can tell which renderer its terminals were given (FR-5).
  console.info(`[webgl] terminals render on ${hardware ? 'the WebGL canvas' : 'the DOM'} (${rendererNote(renderer)})`)
  const now = waiters
  waiters = []
  for (const resolve of now) resolve(hardware)
  for (const watcher of [...watchers]) {
    try { watcher(hardware) } catch { /* one pane's failure is its own */ }
  }
}

/** Starts the worker for this generation, unless one is asking or the answer is known. */
function startAsking(): void {
  if (asking || known !== null || !ProbeWorker) return
  watchLoss()
  const Ctor = ProbeWorker
  const ask: Asking = { worker: null, timer: undefined }
  asking = ask
  ask.timer = setTimeout(() => answer(ask, null), HARDWARE_WEBGL_DEADLINE_MS)
  try {
    const w = new Ctor()
    ask.worker = w
    w.onmessage = (e: MessageEvent) => answer(ask, typeof e.data === 'string' ? e.data : null)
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

/** Tests: back to a page with no probe worker, no answer and nobody waiting. */
export function resetHardwareWebglForTests(): void {
  ProbeWorker = null
  watchers.clear()
  waiters = []
  forgetHardwareWebgl()
}
