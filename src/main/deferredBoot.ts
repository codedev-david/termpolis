// Window first (1.65.0). On a laptop whose endpoint protection holds every new Termpolis.exe process for seconds, one
// at a time, each helper process main forked before the window (the pty host, the proc host, the memory host, the
// proxy, the remote bridge) queued ahead of the renderer's own process: the window showed only after all of them.
// So the helpers start once the renderer has shown it is running, and the window's process goes first.
//
// The start runs once, on whichever comes first:
//  - a renderer signal: its page is up (dom-ready, which comes after the splash is drawn), its first frame painted, or
//    the page failed / its process went (a window that cannot paint must not keep the app's helpers from starting);
//  - the fallback timer, so they always start, even when no signal ever comes.
// Callers that need a helper before then wait for it (memoryClient's announced start, ptyHostClient's whenPtyHostReady,
// procClient's lazy fork); nothing here may throw into the launch.

/** How long after the window is created the helpers start even if the renderer never says it is running. Long on
 *  purpose: on a held laptop the renderer alone can take this long, and starting the helpers first is what made the
 *  launch slow. A renderer that never says anything at all is the only case this matters. */
export const DEFERRED_START_FALLBACK_MS = 30_000

export type DeferredStartReason = 'dom-ready' | 'painted' | 'load-failed' | 'renderer-gone' | 'fallback' | 'no-window'

export interface DeferredStart {
  /** Start now, if not started yet. Returns whether this call started it. */
  trigger(reason: DeferredStartReason): boolean
  /** Work for the start, run in the order given: queued until it starts, at once after. A throw is logged, never raised. */
  run(label: string, fn: () => void): void
  /** Arms the fallback timer; a no-op once armed or started. */
  arm(fallbackMs?: number): void
  /** Why it started, or null while it has not. */
  startedBy(): DeferredStartReason | null
}

export interface DeferredStartDeps {
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
  log?: (line: string) => void
  /** True while a start must not happen (the app is quitting). A signal then starts nothing and is not used up. */
  blocked?: () => boolean
}

export function createDeferredStart(deps: DeferredStartDeps = {}): DeferredStart {
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const clearTimer = deps.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>))
  const log = deps.log ?? ((line: string) => console.log(line))
  let by: DeferredStartReason | null = null
  let timer: unknown = null
  const queue: Array<{ label: string; fn: () => void }> = []
  const runOne = (label: string, fn: () => void): void => {
    try { fn() } catch (e) { console.error(`[helpers] ${label} could not start:`, e) }
  }
  const trigger = (reason: DeferredStartReason): boolean => {
    if (by) return false
    let isBlocked = false
    try { isBlocked = deps.blocked?.() === true } catch { /* a guard that fails does not stop the start */ }
    if (isBlocked) {
      try { log(`[helpers] helper processes not started (${reason}): the app is quitting`) } catch { /* as below */ }
      return false
    }
    by = reason
    if (timer !== null) { clearTimer(timer); timer = null }
    try { log(`[helpers] helper processes starting (${reason})`) } catch { /* logging is never worth a failed launch */ }
    for (const { label, fn } of queue.splice(0)) runOne(label, fn)
    return true
  }
  return {
    trigger,
    run(label, fn) {
      if (by) runOne(label, fn)
      else queue.push({ label, fn })
    },
    arm(fallbackMs = DEFERRED_START_FALLBACK_MS) {
      if (by || timer !== null) return
      timer = setTimer(() => { timer = null; trigger('fallback') }, fallbackMs)
      ;(timer as { unref?: () => void } | null)?.unref?.()
    },
    startedBy: () => by,
  }
}
