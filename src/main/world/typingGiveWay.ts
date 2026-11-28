// typingGiveWay.ts
//
// The world host's compile gives way to the keyboard (TYPEFLAKE). Main's own background work stands aside for typing
// (typingQuiet.ts), but a world compile runs in its own process, and on a small, busy machine (macOS CI: 3 cores, the
// whole machine near 280% of 300%) the compile's reads and scans took close to a core, the page's timers ran up to
// 64 ms late with no long task of its own, and a keystroke's echo with them.
//
// Main tells the host when someone types (worldClient.noteTyping, at most every few hundred ms). For GIVE_WAY_QUIET_MS
// after that, the host's file reads go in slices: GIVE_WAY_SLICE_MS of work, then GIVE_WAY_REST_MS in which no read
// starts, so the compile takes about a quarter of what it would. It is never stopped: a line that never goes quiet
// only slows it. With nobody typing an item costs one clock read: no timer, no rest, no queue.
//
// One gate, first in, first out (FLAKES R1, FR-2). A read's start and its text's hand-back are each an item. An item
// goes in the caller's own turn when nothing waits ahead of it and the slice has room; otherwise it waits in the queue.
// Waiting items are let go one a turn: after each, the gate yields (setImmediate) so what the item set off (a file's
// scan) runs before the slice is checked again, and no task runs much longer than one slice (Opus F2: a rest's end once
// let 32 held texts go at once, and their scans ran back to back). An item's work is called in the turn it is let go,
// so a reader that throws outright throws there, rest or none. drain() settles the waiting items of a stopped run as
// cancelled, and an item whose run stopped is never started, so no read starts once the stop has returned.
//
// It only ever delays and fails open: with no clock or a sleep that throws, the work goes ahead.

/** As typingQuiet's QUIET_MS: how long after a keystroke the compile keeps giving way. */
export const GIVE_WAY_QUIET_MS = 500
/** Work allowed in one slice while someone types. */
export const GIVE_WAY_SLICE_MS = 10
/** The rest after each slice, in which no read starts. */
export const GIVE_WAY_REST_MS = 30
/** What a waiting item of a stopped run rejects with: its work never started. */
export class GiveWayCancelled extends Error {
  constructor() {
    super('stopped before its turn came')
    this.name = 'GiveWayCancelled'
  }
}

/** Whose an item is: a run a person can stop (the host's Stop). */
export interface GiveWayOwner {
  stopped(): boolean
}

export interface GiveWay {
  /** Someone typed (main said so). */
  typed(): void
  /**
   * Calls `work` when the gate lets it go: at once, in this turn, when nothing waits and the slice has room. What
   * `work` throws outright rejects the result (in whichever turn it was called); an owner already stopped rejects it
   * cancelled, `work` uncalled.
   */
  run<T>(work: () => Promise<T>, owner?: GiveWayOwner): Promise<T>
  /** `value` once the gate lets it go: as it is (no promise) when it may go at once, else a promise of it. */
  pass<T>(value: T, owner?: GiveWayOwner): T | Promise<T>
  /** Settles every waiting item whose owner has stopped, as cancelled. */
  drain(): void
}

export interface GiveWayOptions {
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** The yield between two items let go (default: setImmediate). */
  yieldTurn?: (next: () => void) => void
}

const realSleep = (ms: number): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, ms))
const realYield = (next: () => void): void => void setImmediate(next)

interface Item {
  owner: GiveWayOwner | undefined
  go: () => void
  cancel: () => void
}

const cancelled = (): Error => new GiveWayCancelled()

export function createGiveWay(opts: GiveWayOptions = {}): GiveWay {
  const now = opts.now ?? Date.now
  const sleep = opts.sleep ?? realSleep
  const yieldTurn = opts.yieldTurn ?? realYield
  let typedAt = Number.NEGATIVE_INFINITY
  /** When the slice under way started; null: none (the next item while typing starts one). */
  let sliceAt: number | null = null
  const queue: Item[] = []
  /** A rest or a yield is under way: the queue moves on when it ends. */
  let pausing = false

  /** Whether an item may go now (and, while typing, the slice it goes in is started). */
  const room = (): boolean => {
    let t: number
    try {
      t = now()
    } catch {
      return true
    }
    if (t - typedAt >= GIVE_WAY_QUIET_MS) {
      sliceAt = null
      return true
    }
    if (sliceAt === null) sliceAt = t
    return t - sliceAt < GIVE_WAY_SLICE_MS
  }

  const stoppedOwner = (owner: GiveWayOwner | undefined): boolean => owner !== undefined && owner.stopped()

  /** Lets the next waiting item go, or rests first when the slice is used up. */
  const pump = (): void => {
    pausing = false
    const next = queue[0]
    if (!next) return
    if (stoppedOwner(next.owner)) {
      queue.shift()
      next.cancel()
      pump()
      return
    }
    if (!room()) {
      pausing = true
      const over = (): void => {
        sliceAt = null
        pump()
      }
      try {
        sleep(GIVE_WAY_REST_MS).then(over, over)
      } catch {
        over()
      }
      return
    }
    queue.shift()
    next.go()
    pausing = true
    yieldTurn(pump)
  }

  const enqueue = (item: Item): void => {
    queue.push(item)
    if (!pausing) pump()
  }

  const call = <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return work()
    } catch (e) {
      return Promise.reject(e)
    }
  }

  return {
    typed() {
      try {
        typedAt = now()
      } catch {
        // no clock: the compile never gives way
      }
    },
    run(work, owner) {
      if (stoppedOwner(owner)) return Promise.reject(cancelled())
      if (queue.length === 0 && !pausing && room()) return call(work)
      return new Promise((resolve, reject) => {
        enqueue({ owner, go: () => call(work).then(resolve, reject), cancel: () => reject(cancelled()) })
      })
    },
    pass(value, owner) {
      if (stoppedOwner(owner)) return Promise.reject(cancelled())
      if (queue.length === 0 && !pausing && room()) return value
      return new Promise((resolve, reject) => {
        enqueue({ owner, go: () => resolve(value), cancel: () => reject(cancelled()) })
      })
    },
    drain() {
      for (let i = queue.length - 1; i >= 0; i--) {
        const item = queue[i]
        if (!stoppedOwner(item.owner)) continue
        queue.splice(i, 1)
        item.cancel()
      }
    }
  }
}
