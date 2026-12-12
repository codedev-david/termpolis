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
  /**
   * The gate's books at the first and last turn, as rested - (stretch - 1) x worked, counted from the start of the typed window (printed, never
   * asserted): below 0 at the start is rest still owed from earlier work (debtInMs, paid in this compile), above 0 at the end is a late sleep not yet
   * taken off the next rest. The gate resets its own books after a quiet spell and these counters do not, so they are exact only while keys keep arriving.
   */
  creditStartMs: number | null
  creditEndMs: number | null
  debtInMs: number | null
}

/** Where the gate's books stood when the typed window began (its cumulative counters then), and the stretch it promises. */
export interface GateBooks {
  maxStretch: number
  workedMs: number
  restedMs: number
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

export function compileSplits(runs: readonly { start: number; end: number }[], samples: readonly GateSample[], events: readonly HostEvent[], origin: number, books: GateBooks = { maxStretch: 3, workedMs: 0, restedMs: 0 }): CompileSplit[] {
  const credit = (x: GateSample): number => x[2] - books.restedMs - (books.maxStretch - 1) * (x[1] - books.workedMs)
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
      creditStartMs: first ? credit(first) : null,
      creditEndMs: last ? credit(last) : null,
      debtInMs: first ? Math.max(0, -credit(first)) : null,
    }
  })
}

/**
 * OF-24 bar (b''), the gate's accounting and nothing else. Between a compile's first and last gate turn the host spent
 * span = booked work + rest + unbooked, and the gate leaves unbooked only what it says it does: a slice that began after an idle
 * gap (counted apart, idleLostMs) and the one trailing slice shorter than TYPING_SLICE_MS, which books nothing. So what is left after
 * the idle slices (residualMs) may not exceed allowanceMs. A compile with no host call matched cannot be checked and counts as a miss.
 * It does not bound how late a rest ran (rest is booked as it was taken) or how much rest was owed from earlier work: those are
 * printed only. Returns the 1-based compiles that miss, with why.
 */
export function unbookedMisses(splits: readonly CompileSplit[], allowanceMs: number): string[] {
  const out: string[] = []
  splits.forEach((c, i) => {
    if (c.hostMs === null) out.push(`#${i + 1}: no host call matched this compile`)
    else if (c.residualMs > allowanceMs) out.push(`#${i + 1}: ${c.residualMs.toFixed(1)} ms unbooked after the idle slices, over ${allowanceMs} ms`)
  })
  return out
}

// OF-24 idle-gap diagnostic (LEAD 12-12): the spec waits a forced gap between one recompile under typing and the next while
// keys go on arriving, so the gate's first turn in the next compile comes TYPING_IDLE_GAP_MS or more after its last one. The
// gate must book none of that gap as work (typingGate.ts: the idle branch starts a new slice and returns before booking).

export interface IdleGapCheck {
  /** the gate's own gap before the compile's first turn: time since the turn before it, less the rest that turn took */
  gapMs: number | null
  /** work the gate booked at that first turn (its sample minus the one before); 0 when the gap was taken as idle */
  bookedMs: number | null
  /** how long before that first turn the last key went down; null with no key before it */
  keyAgoMs: number | null
  /** the gap is past the idle edge by minGapMs and a key was recent enough that the gate was still in its typing spell */
  exercised: boolean
}

/**
 * Per compile (start on the page's clock, `origin` its timeOrigin): the first gate sample after the first call to reach the
 * host from that start, against the sample before it. keysDown are the page's keydown stamps. A compile whose first turn cannot
 * be found (no call, no sample, or no sample before it) has nulls and is not exercised.
 */
export function idleGapChecks(runs: readonly { start: number }[], samples: readonly GateSample[], events: readonly HostEvent[], origin: number, keysDown: readonly number[], minGapMs: number, maxKeyAgoMs: number): IdleGapCheck[] {
  return runs.map((r) => {
    const from = origin + r.start
    const callIn = events.find((e) => e[1] === 'in' && e[0] >= from)?.[0]
    const i = callIn === undefined ? -1 : samples.findIndex((s) => s[0] >= callIn)
    if (i < 1) return { gapMs: null, bookedMs: null, keyAgoMs: null, exercised: false }
    const first = samples[i]
    const prev = samples[i - 1]
    const gapMs = first[0] - prev[0] - (first[2] - prev[2])
    const bookedMs = first[1] - prev[1]
    let lastKey: number | null = null
    for (const d of keysDown) if (origin + d <= first[0] && (lastKey === null || d > lastKey)) lastKey = d
    const keyAgoMs = lastKey === null ? null : first[0] - (origin + lastKey)
    return { gapMs, bookedMs, keyAgoMs, exercised: gapMs >= minGapMs && keyAgoMs !== null && keyAgoMs <= maxKeyAgoMs }
  })
}

// OF24-IDLEGAP follow-up (A) (LEAD 12-12): where did the forced wait before a recompile go? The gate gap before recompile #1's
// first turn was 0 to 97 ms on 24 of 24 real executions though 400 ms was forced. Per run after the first, what the page and the
// host did between the previous run's end and this run's start, so the lost gap reads as the harness (the wait that elapsed is
// short) or the app (the wait elapsed, but the host took calls or turns in it).

export interface GapWindow {
  /** the wait that elapsed on the page clock: this run's start less the previous run's end */
  waitMs: number
  /** calls that reached the host inside the window, as 'fn@ms after the previous end' */
  calls: string[]
  /** gate turns (samples) inside the window */
  turns: number
  /** work booked and rest taken by the gate inside the window (last sample in it less the one before it) */
  workedMs: number
  restedMs: number
  /** the last gate turn at or before this run's start, as ms before that start; null with none */
  lastTurnAgoMs: number | null
}

/** Per run after the first (starts and ends on the page's clock, `origin` its timeOrigin): the window from the run before ending up to, not including, this run's own start (its own call is not part of the wait). */
export function gapWindows(runs: readonly { start: number; end: number }[], samples: readonly GateSample[], events: readonly HostEvent[], origin: number): GapWindow[] {
  return runs.slice(1).map((r, i) => {
    const from = origin + runs[i].end
    const to = origin + r.start
    const inside = samples.filter((s) => s[0] >= from && s[0] < to)
    const before = samples.filter((s) => s[0] < to)
    const last = before.length > 0 ? before[before.length - 1] : undefined
    const anchor = inside.length > 0 ? samples[samples.indexOf(inside[0]) - 1] ?? inside[0] : undefined
    const end = inside.length > 0 ? inside[inside.length - 1] : undefined
    return {
      waitMs: r.start - runs[i].end,
      calls: events.filter((e): e is Extract<HostEvent, [number, 'in', number, string]> => e[1] === 'in' && e[0] >= from && e[0] < to).map((e) => `${e[3]}@${(e[0] - from).toFixed(0)}`),
      turns: inside.length,
      workedMs: anchor && end ? end[1] - anchor[1] : 0,
      restedMs: anchor && end ? end[2] - anchor[2] : 0,
      lastTurnAgoMs: last ? to - last[0] : null,
    }
  })
}
