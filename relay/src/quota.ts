/** Largest frame the relay will forward.
 *
 *  NOT the same number as the desktop fan-out's capacity, and the difference
 *  matters. The fan-out holds 262_144 CHARS (DEFAULT_CAPACITY_CHARS in
 *  outputFanout.ts); a full drain of that becomes considerably more BYTES on the
 *  wire, because it is JSON-encoded first -- where a single ESC byte, which
 *  terminal output is full of, becomes the six characters  -- then UTF-8
 *  encoded, then sealed with a nonce, a counter and a 16-byte tag. Worst case is
 *  roughly a six-fold expansion.
 *
 *  1 MiB covers ordinary output with room to spare. It deliberately does NOT
 *  cover the pathological all-control-characters case: the desktop is responsible
 *  for splitting a drain that seals larger than this, because the alternative --
 *  sizing the relay for the worst case -- hands every connection a 1.6 MiB frame
 *  budget to abuse. */
export const MAX_FRAME_BYTES = 1024 * 1024

/** There is no limit on frames per second, on purpose. Fast typing in the browser
 *  Remote is answered key by key while the screen is pushed as well, and a cap cut
 *  the desktop in the middle of it. What one connection can cost is bounded below. */

/** Bytes one connection may forward before it is cut. 256 MiB is roughly a day of
 *  heavy terminal output; past it, something is wrong. */
export const CONNECTION_BYTE_BUDGET = 256 * 1024 * 1024

export class ByteBudget {
  /** `spent` is a constructor parameter so the count survives an isolate eviction:
   *  a budget rebuilt from zero on every wake-up is a 256 MiB cap that nothing can
   *  ever reach. */
  constructor(
    private readonly limit: number,
    private spent = 0,
  ) {}

  /** What has been spent, for a caller that has to persist it. */
  get used(): number {
    return this.spent
  }

  /** Spend n bytes, or refuse without debiting. A refused spend that still
   *  debited would let a caller drain the budget with frames never forwarded. */
  spend(n: number): boolean {
    if (this.spent + n > this.limit) return false
    this.spent += n
    return true
  }
}

/** Per-connection byte budget, from an optional decimal-string override.
 *
 *  A pure function rather than a method so both branches are reachable from a unit
 *  test: the binding is always set under test (vitest.config.ts) and never set in
 *  production, so as a method one branch or the other was permanently untested.
 *  Anything not a positive finite number -- absent, empty, "abc", "0", "-1",
 *  "Infinity" -- falls back to the compiled-in budget rather than becoming a
 *  budget of NaN, which every comparison would silently pass. */
export function resolveByteBudget(raw: string | undefined): number {
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : CONNECTION_BYTE_BUDGET
}

/** How long a connection may stay silent before the relay closes it.
 *
 *  Five minutes. A socket that never speaks still occupies its role, which holds
 *  it against the real peer's reconnect -- so an abandoned connection is not free,
 *  it is a denial of service against the pairing's own owner. Long enough that a
 *  phone on a slow link or a backgrounded app is not evicted mid-session; short
 *  enough that a forgotten room does not keep a Durable Object billable forever. */
export const IDLE_TIMEOUT_MS = 300_000
