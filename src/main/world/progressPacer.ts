// progressPacer.ts (OF-24 P3, typing priority)
//
// The world host reports a compile's progress many times a second. Each report main forwards is a message the page
// must take and draw, on the same thread that shows a typed key. While keys arrive (a key in the last
// PROGRESS_TYPING_WINDOW_MS), main sends at most one batch per PROGRESS_TYPING_GAP_MS: the newest report of each
// project, so the bar still moves and still ends where the compile ended. With nobody typing every report goes at once.

/** While typing, at most one batch of progress per this. */
export const PROGRESS_TYPING_GAP_MS = 250
/** A key this recent counts as typing. */
export const PROGRESS_TYPING_WINDOW_MS = 1_000

export interface ProgressPacerOptions {
  msSinceTyping: () => number
  now?: () => number
}

export interface ProgressPacer<E extends { projectKey: string }> {
  push(e: E): void
  /** Sends what waits now (main calls it before an `updated` push, so no progress follows a finished world). */
  flush(): void
  /** Drops what waits and stops the timer. */
  dispose(): void
}

export function createProgressPacer<E extends { projectKey: string }>(send: (e: E) => void, opts: ProgressPacerOptions): ProgressPacer<E> {
  const now = opts.now ?? Date.now
  const waiting = new Map<string, E>()
  let lastSent = Number.NEGATIVE_INFINITY
  let timer: ReturnType<typeof setTimeout> | null = null
  const deliver = (e: E): void => {
    try {
      send(e)
    } catch {
      // the window is gone
    }
  }
  const typing = (): boolean => {
    try {
      return opts.msSinceTyping() < PROGRESS_TYPING_WINDOW_MS
    } catch {
      return false
    }
  }
  const flush = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (waiting.size === 0) return
    const batch = [...waiting.values()]
    waiting.clear()
    lastSent = now()
    for (const e of batch) deliver(e)
  }
  return {
    push(e) {
      const t = now()
      if (waiting.size === 0 && (!typing() || t - lastSent >= PROGRESS_TYPING_GAP_MS)) {
        lastSent = t
        deliver(e)
        return
      }
      // A newer report replaces the one waiting (Map keeps the project's first place in the batch).
      waiting.set(e.projectKey, e)
      if (timer === null) timer = setTimeout(flush, Math.max(0, lastSent + PROGRESS_TYPING_GAP_MS - t))
    },
    flush,
    dispose() {
      if (timer !== null) clearTimeout(timer)
      timer = null
      waiting.clear()
    },
  }
}
