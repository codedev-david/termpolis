/**
 * OPENHANG (OF-3): a stuck GPU process, stood still for the page (world-gpu-stuck.spec.ts, terminal-gpu-stuck.spec.ts).
 * Until window.__gpuStuck.release() is called:
 * - a WebGL context made on the page's main thread busy-waits STUCK_MS first (the round trip a stuck GPU process
 *   never answers), and is recorded as made while stuck;
 * - the probe worker's reply (webglProbe.worker.ts, which asks off the main thread) is held back, as its own
 *   context waits on the same GPU process.
 * Passed to launchWorldApp's `init`, so it is in the page from its first byte.
 */
/** How long one context made on the main thread blocks while the GPU process is stuck. */
export const STUCK_MS = 25_000

export const GPU_STUCK = `(() => {
  const STUCK_MS = ${STUCK_MS}
  const state = { stuck: true, calls: [], probeWorkers: 0, held: 0, replies: [] }
  const release = []
  state.release = () => {
    state.stuck = false
    for (const go of release.splice(0)) go()
  }
  window.__gpuStuck = state
  const get = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    if (!/webgl/i.test(String(type))) return get.call(this, type, ...rest)
    const start = performance.now()
    const stuck = state.stuck
    if (stuck) { const until = start + STUCK_MS; while (performance.now() < until) { /* the GPU process never answers */ } }
    const made = get.call(this, type, ...rest)
    state.calls.push({ type: String(type), stuck, ms: Math.round(performance.now() - start) })
    return made
  }
  const Base = window.Worker
  window.Worker = class extends Base {
    constructor(url, options) {
      super(url, options)
      if (!/webglProbe/i.test(String(url))) return
      state.probeWorkers++
      let onmessage = null
      Object.defineProperty(this, 'onmessage', { configurable: true, get: () => onmessage, set: (fn) => { onmessage = fn } })
      Base.prototype.addEventListener.call(this, 'message', (e) => {
        // OF41-A (diag, never lands): each probe reply as it arrives (held or not), with its epoch time.
        state.replies.push({ at: performance.timeOrigin + performance.now(), data: e.data })
        const deliver = () => { if (typeof onmessage === 'function') onmessage.call(this, e) }
        if (!state.stuck) { deliver(); return }
        state.held++
        release.push(deliver)
      })
    }
  }
})()`

export type Stuck = { stuck: boolean; calls: Array<{ type: string; stuck: boolean; ms: number }>; probeWorkers: number; held: number; replies: Array<{ at: number; data: unknown }>; release(): void }
export type Win = { __gpuStuck?: Stuck }
