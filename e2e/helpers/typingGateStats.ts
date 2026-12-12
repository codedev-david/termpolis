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

// OF-24 diagnostic: where the time the gate does not book goes. The host's test stats file also lists the calls it served:
// [wall clock ms, 'in', call id, fn] as a call reaches the host and [wall clock ms, 'out', call id] as its result is posted.
// Durations are read as differences on one clock wherever they can be, so a skew between the page's clock and the host's
// moves only the head/tail split and which turns count as inside, never the sums.

export type HostEvent = [number, 'in', number, string] | [number, 'out', number]

/** The gate's idle gap (typingGate.ts TYPING_IDLE_GAP_MS): a slice that began after this long without a turn books nothing. */
export const IDLE_GAP_MS = 150

export interface CompileSplit {
  wallMs: number
  /** the call as the host saw it, in to out; null when no call overlaps the compile */
  hostMs: number | null
  /** wall - host: what the page waited on outside the host (main, the IPC hops), skew-free */
  outsideMs: number | null
  /** host's 'in' minus the page's start, and the page's end minus the host's 'out': their sum is outsideMs; a negative one is skew */
  headMs: number | null
  tailMs: number | null
  /** in to the first gate turn, and the last gate turn to out: host work the gate never books */
  preTurnMs: number | null
  postTurnMs: number | null
  /** first to last gate turn inside the call */
  spanMs: number
  turns: number
  /** booked work and rest between the first and last turn */
  workedMs: number
  restedMs: number
  /** span - worked - rested: what the gate did not book between its turns */
  spanUnbookedMs: number
  /** of that, slices that began after an idle gap (unbooked by design), and the number of them */
  idleLostMs: number
  idleSlices: number
  /** the rest of it: slices under 16 ms, clock hand-offs */
  residualMs: number
}

/** The call whose in-to-out window overlaps [from, to] the most, each call used once. */
function pickCall(events: readonly HostEvent[], from: number, to: number, used: Set<number>): { in: number; out: number; id: number } | null {
  const ins = new Map<number, number>()
  let best: { in: number; out: number; id: number } | null = null
  let bestOverlap = 0
  for (const e of events) {
    if (e[1] === 'in') {
      ins.set(e[2], e[0])
      continue
    }
    const start = ins.get(e[2])
    if (start === undefined || used.has(e[2])) continue
    const overlap = Math.min(e[0], to) - Math.max(start, from)
    if (overlap > bestOverlap) {
      bestOverlap = overlap
      best = { in: start, out: e[0], id: e[2] }
    }
  }
  if (best) used.add(best.id)
  return best
}

export function compileSplits(runs: readonly { start: number; end: number }[], samples: readonly GateSample[], events: readonly HostEvent[], origin: number): CompileSplit[] {
  const used = new Set<number>()
  return runs.map((r) => {
    const from = origin + r.start
    const to = origin + r.end
    const wallMs = r.end - r.start
    const call = pickCall(events, from, to, used)
    const inside = call ? samples.filter((s) => s[0] >= call.in && s[0] <= call.out) : []
    const first = inside[0]
    const last = inside[inside.length - 1]
    let idleLostMs = 0
    let idleSlices = 0
    for (let i = 1; i < inside.length; i++) {
      // The rest taken between two turns is the waited time that grew; the rest of the gap is the slice of work between them.
      const slice = inside[i][0] - inside[i - 1][0] - (inside[i][2] - inside[i - 1][2])
      if (slice >= IDLE_GAP_MS) {
        idleLostMs += slice
        idleSlices++
      }
    }
    const spanMs = first ? last[0] - first[0] : 0
    const workedMs = first ? last[1] - first[1] : 0
    const restedMs = first ? last[2] - first[2] : 0
    const spanUnbookedMs = spanMs - workedMs - restedMs
    return {
      wallMs,
      hostMs: call ? call.out - call.in : null,
      outsideMs: call ? wallMs - (call.out - call.in) : null,
      headMs: call ? call.in - from : null,
      tailMs: call ? to - call.out : null,
      preTurnMs: call && first ? first[0] - call.in : null,
      postTurnMs: call && last ? call.out - last[0] : null,
      spanMs,
      turns: inside.length,
      workedMs,
      restedMs,
      spanUnbookedMs,
      idleLostMs,
      idleSlices,
      residualMs: spanUnbookedMs - idleLostMs,
    }
  })
}
