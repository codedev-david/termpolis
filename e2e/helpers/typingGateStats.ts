// OF-24 bar (b'): a typed compile's wall time held against the typing gate's own work booked inside that same compile.
// The world host's test stats file (TERMPOLIS_TEST_TYPING_STATS, worldHost.ts testHostDeps) lists one sample per gate
// turn: [wall clock ms (timeOrigin + now), work booked so far, time rested so far]. The gate books a slice's work at the
// moment its turn is called, so the work done inside a compile is the booked total at its end minus at its start.

/** [wall clock ms, work booked so far in ms, time rested so far in ms] */
export type GateSample = [number, number, number]

export interface CompileCheck {
  wallMs: number
  /** the gate's booked work inside the compile's window */
  workedMs: number
  /** maxStretch x workedMs + slackMs */
  limitMs: number
  ok: boolean
}

/** Work booked by the gate up to a moment: the last sample at or before it; nothing before the first. */
export function workedAt(samples: readonly GateSample[], t: number): number {
  let worked = 0
  for (const s of samples) {
    if (s[0] > t) break
    worked = s[1]
  }
  return worked
}

export function workedBetween(samples: readonly GateSample[], from: number, to: number): number {
  return Math.max(0, workedAt(samples, to) - workedAt(samples, from))
}

/**
 * Each compile (start and end on the page's clock, `origin` its timeOrigin) against maxStretch x its own booked work
 * plus slackMs, the one rest and the host's un-gated hand-offs the gate may add.
 */
export function compileChecks(runs: readonly { start: number; end: number }[], samples: readonly GateSample[], origin: number, maxStretch: number, slackMs: number): CompileCheck[] {
  return runs.map((r) => {
    const wallMs = r.end - r.start
    const workedMs = workedBetween(samples, origin + r.start, origin + r.end)
    const limitMs = maxStretch * workedMs + slackMs
    return { wallMs, workedMs, limitMs, ok: wallMs <= limitMs }
  })
}
