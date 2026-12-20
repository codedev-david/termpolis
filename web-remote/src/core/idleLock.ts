/** Locks the page after a stretch with no keyboard, pointer or touch input.
 *
 *  The clock is a timestamp compared on a slow tick rather than a timer that is
 *  restarted on every keystroke, and the tick is also run when the tab becomes
 *  visible again: a laptop that slept for an hour has to lock the moment the lid
 *  opens, not whenever a throttled background timer next fires. */

export const AUTO_LOCK_CHOICES = [5, 15, 30, 60] as const
export const DEFAULT_AUTO_LOCK_MINUTES = 15

/** How often the page looks at the clock. */
const TICK_MS = 5000

export function normaliseAutoLockMinutes(value: unknown): number {
  return typeof value === 'number' && (AUTO_LOCK_CHOICES as readonly number[]).includes(value)
    ? value
    : DEFAULT_AUTO_LOCK_MINUTES
}

export interface IdleLockDeps {
  now(): number
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(timer: unknown): void
  /** Minutes of quiet before locking, read each tick so a changed setting applies at once. */
  minutes(): number
  onLock(): void
}

export class IdleLock {
  private last = 0
  private timer: unknown = null
  private running = false

  constructor(private readonly deps: IdleLockDeps) {}

  /** Starts watching, counting from now. */
  start(): void {
    this.stop()
    this.running = true
    this.last = this.deps.now()
    this.arm()
  }

  stop(): void {
    this.running = false
    if (this.timer !== null) this.deps.clearTimer(this.timer)
    this.timer = null
  }

  /** The person did something. */
  touch(): void {
    this.last = this.deps.now()
  }

  /** Locks now if the quiet period is over. Safe to call at any time. */
  check(): void {
    if (!this.running) return
    if (this.deps.now() - this.last >= this.deps.minutes() * 60_000) {
      this.stop()
      this.deps.onLock()
    }
  }

  private arm(): void {
    this.timer = this.deps.setTimer(() => {
      this.timer = null
      this.check()
      if (this.running) this.arm()
    }, TICK_MS)
  }
}
