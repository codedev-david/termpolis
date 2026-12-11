// loopDelayBridge.ts: covers the moments Node's event-loop-delay histogram cannot see (OF-15, OF-40).
//
// monitorEventLoopDelay records the interval between firings of its own timer. reset() also zeroes the
// histogram's previous-tick marker, so the tick after a reset only re-arms it and records nothing. Two
// blocks are lost that way:
//   - one that has happened but is not yet recorded when the reader resets (Node runs every expired JS timer,
//     the reader's among them, before libuv reaches the histogram's own timer if any JS timer was due first);
//   - one that starts right after the reset, before the histogram's next tick.
// watchUntilRecorded() polls with unref'd 1 ms timers from a given moment until the histogram's count moves
// past what it was at that moment, and hands each gap between two polls to the caller. A block in that span
// delays a poll by its own length, so the caller can fold the gaps into the window's MAX (never into its
// percentiles or count). The histogram sees the same block in the same window at most, and max is idempotent,
// so nothing is counted twice. Per watch: a handful of timer callbacks, one clock read and one count read each.

const nativeSetTimeout = globalThis.setTimeout.bind(globalThis)
const nativeClearTimeout = globalThis.clearTimeout.bind(globalThis)
const realNow = (): number => performance.now()

/** A histogram that never records (disabled, broken) is given up on after at least this many polls AND this long:
 *  a block DURING the wait uses up the time but not the polls. */
export const WATCH_MIN_POLLS = 20
export const WATCH_CAP_MS = 100

export interface CountedHistogram { readonly count?: number }

export interface WatchTiming {
  now?: () => number
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
}

export interface WatchOptions {
  /** Each gap between the start (or the previous poll) and a poll, in milliseconds. */
  onGap: (ms: number) => void
  /** Called once when the watch ends by itself: the count moved, the caller stopped, or it gave up. Not after cancel(). */
  done?: () => void
  /** True ends the watch on the next poll. */
  stopped?: () => boolean
}

/**
 * Starts a watch from now. Returns its cancel function, or null when there is nothing to wait on (the histogram
 * has no count, or no timer could be set): the caller then goes on at once, as before this module existed.
 */
export function watchUntilRecorded(h: CountedHistogram, opts: WatchOptions, timing: WatchTiming = {}): (() => void) | null {
  let c0: unknown
  try { c0 = h.count } catch { return null }
  if (typeof c0 !== 'number') return null
  const base = c0
  const now = timing.now ?? realNow
  const setT = timing.setTimeout ?? ((fn: () => void, ms: number): unknown => nativeSetTimeout(fn, ms))
  const clearT = timing.clearTimeout ?? ((handle: unknown): void => nativeClearTimeout(handle as ReturnType<typeof setTimeout>))
  let t0 = 0
  try { t0 = now() } catch { return null }
  let last = t0
  let polls = 0
  let over = false
  let handle: unknown = null

  const finish = (): void => {
    over = true
    try { opts.done?.() } catch { /* never throw out of a timer callback in the main process */ }
  }
  const poll = (): void => {
    handle = null
    if (over) return
    polls++
    let ready = true
    try {
      const t = now()
      const gap = t - last
      last = t
      try { opts.onGap(gap) } catch { /* the caller's fold is not ours to fix */ }
      ready = (opts.stopped?.() ?? false) || (h.count ?? base) > base || (polls >= WATCH_MIN_POLLS && t - t0 >= WATCH_CAP_MS)
    } catch { /* end it now */ }
    if (ready) { finish(); return }
    try { arm() } catch { finish() }
  }
  const arm = (): void => {
    const t = setT(poll, 1)
    handle = t
    try { (t as { unref?: () => void } | null)?.unref?.() } catch { /* a fake timer handle */ }
  }
  try { arm() } catch { return null }
  return (): void => {
    if (over) return
    over = true
    const pending = handle
    handle = null
    if (pending !== null) { try { clearT(pending) } catch { /* already gone */ } }
  }
}
