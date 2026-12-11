// The 3D map's quality governor (look spec §5.1, plan Task 3): which tier, High, Low or Flat, the map draws at, from
// the frame times the renderer's sampler gives it in windows. Pure: no clock, no WebGL. A window carries the time its
// counted frames cover, so a pause or an idle city (whose frames are not counted) never reads as time at a tier.
//
// The rule:
//   - Drop: High to Low after DROP_WINDOWS windows in a row with a p95 over DROP_P95_MS.high (18.5 ms: the 16.7 ms
//     budget plus 10%); Low to Flat after as many over DROP_P95_MS.low (33 ms). One step at a time.
//   - Rise: one step, after RISE_HOLD_MS of windows whose p95 is under RISE_P95_MS (60% of the higher tier's budget:
//     10 ms to rise to High, 20 to Low), at most MAX_RISES times a session.
//   - No flapping: a tier dropped from LOCKOUT_DROPS times is never entered again in auto mode.
//   - A window of fewer than MIN_WINDOW_FRAMES frames is too few to judge (a window cut short), unless its frames
//     cover SLOW_WINDOW_MS: then they are few because they are slow (High drawn in software runs at 3 to 6 frames a
//     second, and a minimum of 30 frames would keep it at High for good).
//   - A tier the person chose is never changed by the frame times. A lost context's restore and the first-frame
//     watchdog's step are failures, not frame times: they step down in either mode.
import { frameStats, type FrameStats } from './frameSampler'
import type { TierName } from './tierBudget'

/** A window's p95 over this, at the tier named, is over its budget. */
export const DROP_P95_MS = { high: 18.5, low: 33 } as const
/** A window's p95 under this, at the tier named, is fast enough to count toward a rise from it. */
export const RISE_P95_MS = { low: 10, flat: 20 } as const
/** Windows over budget in a row that drop a tier. */
export const DROP_WINDOWS = 2
/** The counted time of fast windows in a row a rise needs. */
export const RISE_HOLD_MS = 10_000
/** Rises a session may take. */
export const MAX_RISES = 1
/** Drops from one tier that lock it out of auto mode for the session. */
export const LOCKOUT_DROPS = 2
/** The fewest frames a window is judged on, unless they cover SLOW_WINDOW_MS. */
export const MIN_WINDOW_FRAMES = 30
/** A window ends after this many counted frames, or WINDOW_MS after it began, whichever comes first (the renderer cuts it). */
export const WINDOW_FRAMES = 120
export const WINDOW_MS = 2000
/** A window of fewer than MIN_WINDOW_FRAMES frames is still judged when they cover this much time. */
export const SLOW_WINDOW_MS = 1000

const DOWN: Record<TierName, TierName | null> = { high: 'low', low: 'flat', flat: null }
const UP: Record<TierName, TierName | null> = { high: null, low: 'high', flat: 'low' }

export interface Governor {
  /**
   * A window of frame times at the tier drawn now, its counted frames covering `spanMs`. Returns the tier to draw at
   * from now on when it changes, else null.
   */
  onWindow(stats: FrameStats, spanMs: number): TierName | null
  /** The lost context came back: one tier lower than before (Flat stays Flat). Counts as a drop from the tier left. */
  onContextRestored(): TierName
  /** The first-frame watchdog asks for less: one tier lower, or null at Flat (the viewer then shows the 2D map). */
  stepDown(): TierName | null
  /**
   * The person picked a tier (it is drawn, and the frame times never change it) or Auto (auto mode goes on from the
   * tier drawn now, below it when that one is locked out). Returns the tier to draw at.
   */
  choose(q: TierName | 'auto'): TierName
  tier(): TierName
  /** Whether the governor picks the tier (Auto), not the person. */
  auto(): boolean
  /** Tiers dropped this session, by the frame times, a restore or the watchdog. */
  drops(): number
}

export function createGovernor(o: { start: TierName; mode: 'auto' | 'user' }): Governor {
  let tier = o.start
  let auto = o.mode === 'auto'
  /** Windows over budget in a row, and the counted time of fast windows in a row, at this tier. */
  let over = 0
  let fastMs = 0
  let rises = 0
  let drops = 0
  const droppedFrom: Record<TierName, number> = { high: 0, low: 0, flat: 0 }
  const locked = (t: TierName): boolean => droppedFrom[t] >= LOCKOUT_DROPS
  const enter = (t: TierName): TierName => {
    tier = t
    over = 0
    fastMs = 0
    return t
  }
  const drop = (): TierName | null => {
    const down = DOWN[tier]
    if (down === null) return null
    droppedFrom[tier]++
    drops++
    return enter(down)
  }
  return {
    onWindow(stats, spanMs) {
      if (!auto) return null
      if (stats.frames < MIN_WINDOW_FRAMES && spanMs < SLOW_WINDOW_MS) return null
      const budget = tier === 'flat' ? Infinity : DROP_P95_MS[tier]
      if (stats.p95 > budget) {
        fastMs = 0
        return ++over >= DROP_WINDOWS ? drop() : null
      }
      over = 0
      const up = UP[tier]
      if (up === null || !(stats.p95 < RISE_P95_MS[tier as 'low' | 'flat'])) {
        fastMs = 0
        return null
      }
      fastMs += spanMs
      if (fastMs < RISE_HOLD_MS || rises >= MAX_RISES || locked(up)) return null
      rises++
      return enter(up)
    },
    onContextRestored: () => drop() ?? enter(tier),
    stepDown: drop,
    choose(q) {
      if (q !== 'auto') {
        auto = false
        return enter(q)
      }
      auto = true
      let t = tier
      while (locked(t) && DOWN[t] !== null) t = DOWN[t] as TierName
      return enter(t)
    },
    tier: () => tier,
    auto: () => auto,
    drops: () => drops,
  }
}

// ---------------- the quality ladder (OF-35, LEAD ruling 2026-12-11) ----------------
// Under the tiers, in Auto only: measured frame time steps the canvas's own cost down a rung at a time, so any slow
// machine (not only one whose renderer is named as software) keeps a usable frame rate. A rolling p95 over the last
// LADDER_SPAN_MS of counted frames over LADDER_DOWN_P95_MS steps down; a rise needs LADDER_UP_HOLD_MS of spans under
// LADDER_UP_P95_MS. The band between the two bars changes nothing (hysteresis), and a rung dropped from
// LADDER_LOCKOUT_DROPS times is not risen into again, so no frame times can make the ladder flap.

/** A rung of the ladder: 0 is the tier's own look, each one after it cheaper. */
export type Rung = 0 | 1 | 2 | 3 | 4
/**
 * What each rung draws: the share of the tier's pixel ratio; the names capped (labelKeep) to the kept ones and this
 * many of the nearest of the rest, or null for no cap; the share of the fog sprites shown (1 all, 0.5 every other, 0 none).
 */
export interface RungLook { ratio: number; labelNearest: number | null; fog: 1 | 0.5 | 0 }
/** With the names capped: those of the hovered, selected and focused parts, and this many of the rest, the nearest. */
export const LABEL_KEEP_NEAREST = 10
/**
 * Rung 4 (LEAD 2026-12-11, after the rung-3 proof): the slowest machines. On the canvas only the kept names (hovered,
 * selected, focused, lit, every line's when all are asked for); the rest stay reachable by hover and keyboard focus.
 */
export const RUNG_LOOK: readonly RungLook[] = [
  { ratio: 1, labelNearest: null, fog: 1 },
  { ratio: 0.75, labelNearest: null, fog: 1 },
  { ratio: 0.5, labelNearest: LABEL_KEEP_NEAREST, fog: 1 },
  { ratio: 0.5, labelNearest: LABEL_KEEP_NEAREST, fog: 0.5 },
  { ratio: 0.35, labelNearest: 0, fog: 0 },
]
/**
 * The pixels in all a rung's ratio never takes the drawing buffer under (LEAD 2026-12-11, OF-35, replacing a 480 px
 * long-side floor): below it the map pixelates. The floor spec's pane (about 700 x 1000 CSS px) keeps rung 4's own
 * share (245 x 350, about 86k); a 416 px pane's rung 4 is raised from about 18k to it.
 */
export const RUNG_FLOOR_PIXELS = 80_000

/**
 * The pixel ratio drawn at rung `r` for a view of `w` x `h` CSS pixels, the tier's ratio `tierRatio`: the rung's share
 * of the tier's, raised (up to the tier's whole ratio) to the least ratio whose buffer, as three sizes it (each side
 * the size times the ratio, floored), holds RUNG_FLOOR_PIXELS pixels or more. A view whose whole buffer is not over the
 * floor draws at the tier's whole ratio.
 */
export function rungPixelRatio(tierRatio: number, r: Rung, w: number, h: number): number {
  const own = tierRatio * RUNG_LOOK[r].ratio
  const px = (k: number): number => Math.floor(w * k) * Math.floor(h * k)
  if (own >= tierRatio || px(own) >= RUNG_FLOOR_PIXELS) return own
  if (px(tierRatio) <= RUNG_FLOOR_PIXELS) return tierRatio
  // Under sqrt(floor / (w h)) no buffer reaches the floor; from there, each step is the next ratio a side's floored
  // size grows at, so the first that reaches it is the least.
  let k = Math.max(own, Math.sqrt(RUNG_FLOOR_PIXELS / (w * h)))
  while (px(k) < RUNG_FLOOR_PIXELS) {
    const fw = Math.floor(w * k)
    const fh = Math.floor(h * k)
    let next = Math.min((fw + 1) / w, (fh + 1) / h)
    // The quotient can round a hair under: the floored side would be a pixel short.
    while (Math.floor(w * next) <= fw && Math.floor(h * next) <= fh) next += next * Number.EPSILON
    k = next
  }
  return Math.min(tierRatio, k)
}
/** The last (cheapest) rung. */
const LAST_RUNG = (RUNG_LOOK.length - 1) as Rung
/** The counted frame time the rolling p95 is taken over. */
export const LADDER_SPAN_MS = 1000
/** A span's p95 over this steps down a rung. */
export const LADDER_DOWN_P95_MS = 80
/** Spans with a p95 under this, for LADDER_UP_HOLD_MS of counted time in a row, step up a rung. */
export const LADDER_UP_P95_MS = 40
export const LADDER_UP_HOLD_MS = 5000
/** Drops from one rung that bar a rise into it for the rest of the session (or until reset). */
export const LADDER_LOCKOUT_DROPS = 2
/** The rung a renderer named as software starts at (WEBGL_debug_renderer_info: SwiftShader, llvmpipe, Basic Render). */
export const SOFTWARE_START_RUNG: Rung = 2

export function startRung(software: boolean): Rung {
  return software ? SOFTWARE_START_RUNG : 0
}

export interface Ladder {
  /** A counted frame drawn `gapMs` after the one before. Returns the rung to draw at from now on when it changes, else null. */
  frame(gapMs: number): Rung | null
  rung(): Rung
  /** Starts again at `start`: no span, hold or lockout carried over. */
  reset(start: Rung): void
}

export function createLadder(start: Rung): Ladder {
  let rung = start
  let span: number[] = []
  let spanMs = 0
  let fastMs = 0
  let droppedFrom = RUNG_LOOK.map(() => 0)
  const enter = (r: Rung): Rung => {
    rung = r
    span = []
    spanMs = 0
    fastMs = 0
    return r
  }
  return {
    frame(gapMs) {
      span.push(gapMs)
      spanMs += gapMs
      // The fewest newest frames that cover the span.
      while (span.length > 1 && spanMs - span[0] >= LADDER_SPAN_MS) spanMs -= span.shift() as number
      if (spanMs < LADDER_SPAN_MS) return null
      const p95 = frameStats(span).p95
      if (p95 > LADDER_DOWN_P95_MS) {
        fastMs = 0
        if (rung === LAST_RUNG) return null
        droppedFrom[rung]++
        return enter((rung + 1) as Rung)
      }
      if (!(p95 < LADDER_UP_P95_MS)) {
        fastMs = 0
        return null
      }
      fastMs += gapMs
      if (fastMs < LADDER_UP_HOLD_MS || rung === 0 || droppedFrom[rung - 1] >= LADDER_LOCKOUT_DROPS) return null
      return enter((rung - 1) as Rung)
    },
    rung: () => rung,
    reset(s) {
      droppedFrom = RUNG_LOOK.map(() => 0)
      enter(s)
    },
  }
}

/**
 * The names kept with the names capped: every one marked `keep` (the hovered, selected and focused parts', the lit
 * lines'), and the `nearest` of the rest nearest the camera (`dist`), the earlier on a tie.
 */
export function labelKeep(items: ReadonlyArray<{ id: string; keep: boolean; dist: number }>, nearest: number): Set<string> {
  const out = new Set<string>()
  const rest: Array<{ id: string; dist: number; i: number }> = []
  items.forEach((x, i) => {
    if (x.keep) out.add(x.id)
    else rest.push({ id: x.id, dist: x.dist, i })
  })
  rest.sort((a, b) => a.dist - b.dist || a.i - b.i)
  for (const x of rest.slice(0, Math.max(0, nearest))) out.add(x.id)
  return out
}
