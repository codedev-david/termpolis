// typingGate.ts (OF-24, typing priority)
//
// The world host shares the machine's cores with the keyboard. Its process is already below normal priority
// (hostPriority.ts), but on a small machine a below-normal process that never stops still takes the cores the
// renderer needs to show a key. So while keys arrive, the host's work runs in short slices with rests between them.
//
// Main sends a pulse while keys arrive, at most one per TYPING_PULSE_MS (worldClient.noteTyping; the host never learns
// what was typed). The host's work calls turn() at its yield points: each file it reads, each compile stage, each
// post-pass slice. With no pulse in the last TYPING_ACTIVE_MS, a turn adds no wait and starts no timer.
//
// While keys arrive the work runs a DUTY CYCLE (LEAD ruling, OF-24): slices of TYPING_SLICE_MS, and after each one a
// rest that leaves the host TYPING_HOST_SHARE of wall time; the keyboard gets the rest. The account is kept over the
// whole typing spell, work done against time rested, so a sleep that runs late (a busy machine's timers) is taken off
// the next rest, and work that reaches a turn late (one long file read) owes a longer rest, paid at most
// TYPING_MAX_REST_MS at a time. That bounds both sides: while typing, the host takes TYPING_HOST_SHARE of wall time, and
// work never takes more than TYPING_MAX_STRETCH times as long as it would (no starvation). A new spell starts a new
// account, so nothing owed is carried past a pause in the typing. Idle time between two compiles (TYPING_IDLE_GAP_MS or
// more between turns) is not work and is never booked.
//
// It only ever delays, and fails open: with no clock reading or a throwing sleep the work goes ahead.

/** Main sends at most one pulse per this. */
export const TYPING_PULSE_MS = 250
/** A pulse counts as typing for this long: longer than one pulse gap, so a steady typist is never "quiet" between. */
export const TYPING_ACTIVE_MS = 600
/** The most work can be slowed by typing (LEAD ruling, OF-24: 3x). */
export const TYPING_MAX_STRETCH = 3
/** The host's share of wall time while keys arrive: 1 / TYPING_MAX_STRETCH. */
export const TYPING_HOST_SHARE = 1 / TYPING_MAX_STRETCH
/** Work between rests while keys arrive: one frame. */
export const TYPING_SLICE_MS = 16
/** The rest after one full slice: what leaves the host exactly its share. */
export const TYPING_PAUSE_MS = TYPING_SLICE_MS * (TYPING_MAX_STRETCH - 1)
/** Two turns this far apart or more have idle time between them (the keys go on, the work does not): the gap is not
 *  work, so it books nothing and owes no rest. Under it the host was working, or at least was meant to be. */
export const TYPING_IDLE_GAP_MS = 150
/** The longest single rest; more owed (after one long stretch of work) is paid at the next turns. */
export const TYPING_MAX_REST_MS = 100

export interface TypingGateOptions {
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

export interface TypingGateStats {
  /** Pulses received. */
  pulses: number
  /** Rests taken. */
  waits: number
  /** Time spent resting. */
  waitedMs: number
  /** Work done between rests while keys arrive (the account the rests are paid against). */
  workedMs: number
}

export interface TypingGate {
  /** Main says keys are arriving. */
  pulse(): void
  /** A yield point: resolves at once unless keys arrive and the current slice is spent. */
  turn(): Promise<void>
  stats(): TypingGateStats
}

const realSleep = (ms: number): Promise<void> =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms) as unknown as { unref?: () => void }
    t.unref?.()
  })

const DONE: Promise<void> = Promise.resolve()

export function createTypingGate(opts: TypingGateOptions = {}): TypingGate {
  const now = opts.now ?? Date.now
  const sleep = opts.sleep ?? realSleep
  let lastPulse = Number.NEGATIVE_INFINITY
  let sliceStart: number | null = null
  // when the last turn ran (or its rest ended): a longer wait than TYPING_IDLE_GAP_MS since then was idle, not work
  let lastTurn: number | null = null
  // this typing spell's account: work done and time rested since it began
  let worked = 0
  let rested = 0
  let resting: Promise<void> | null = null
  const stats: TypingGateStats = { pulses: 0, waits: 0, waitedMs: 0, workedMs: 0 }
  const read = (): number | null => {
    try {
      const t = now()
      return Number.isFinite(t) ? t : null
    } catch {
      return null
    }
  }
  return {
    pulse() {
      stats.pulses++
      const t = read()
      if (t !== null) lastPulse = t
    },
    turn() {
      if (resting) return resting
      const t = read()
      if (t === null || t - lastPulse >= TYPING_ACTIVE_MS) {
        sliceStart = null
        lastTurn = null
        worked = 0
        rested = 0
        return DONE
      }
      // Time between compiles is not work: the keys go on but nothing runs, so a gap books nothing and a new slice starts.
      // (Booked as work it was repaid at 2x as rests in the next compile: 3.8x after 400 ms, 5.5x after 800 ms.)
      const idle = lastTurn !== null && t - lastTurn >= TYPING_IDLE_GAP_MS
      lastTurn = t
      if (sliceStart === null || idle) {
        sliceStart = t
        return DONE
      }
      const slice = t - sliceStart
      if (slice < TYPING_SLICE_MS) return DONE
      worked += slice
      stats.workedMs += slice
      const owed = Math.min(TYPING_MAX_REST_MS, worked * (TYPING_MAX_STRETCH - 1) - rested)
      if (!(owed > 0)) {
        sliceStart = t
        return DONE
      }
      let rest: Promise<void>
      try {
        rest = sleep(owed)
      } catch {
        rest = DONE
      }
      resting = rest
        .catch(() => undefined)
        .then(() => {
          const after = read()
          const took = after === null ? owed : Math.max(0, after - t)
          stats.waits++
          stats.waitedMs += took
          rested += took
          sliceStart = after
          lastTurn = after
          resting = null
        })
      return resting
    },
    stats: () => ({ ...stats }),
  }
}
