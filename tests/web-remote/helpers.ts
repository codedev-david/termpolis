import type { KeyValueStore } from '../../web-remote/src/core/kv'

/** The page's key-value store, kept in a Map. */
export class MapStore implements KeyValueStore {
  readonly map = new Map<string, string>()
  async get(key: string): Promise<string | null> {
    return this.map.get(key) ?? null
  }
  async set(key: string, value: string): Promise<void> {
    this.map.set(key, value)
  }
  async delete(key: string): Promise<void> {
    this.map.delete(key)
  }
}

/** A clock and timer queue the test drives by hand. */
export class FakeClock {
  time = 1_000_000
  private nextId = 1
  readonly timers = new Map<number, { at: number; fn: () => void }>()

  now = (): number => this.time

  setTimer = (fn: () => void, ms: number): unknown => {
    const id = this.nextId++
    this.timers.set(id, { at: this.time + ms, fn })
    return id
  }

  clearTimer = (timer: unknown): void => {
    this.timers.delete(timer as number)
  }

  /** Moves time forward, firing due timers in order (timers they set fire too). */
  advance(ms: number): void {
    const end = this.time + ms
    for (;;) {
      let nextId: number | null = null
      let nextAt = Number.POSITIVE_INFINITY
      for (const [id, t] of this.timers) {
        if (t.at <= end && t.at < nextAt) {
          nextAt = t.at
          nextId = id
        }
      }
      if (nextId === null) break
      const t = this.timers.get(nextId)
      this.timers.delete(nextId)
      this.time = Math.max(this.time, nextAt)
      t?.fn()
    }
    this.time = end
  }
}
