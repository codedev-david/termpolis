// qualityGovernor: the rule that picks the 3D map's quality tier from the frame times (look spec §5.1, plan Task 3).
// Pure: the windows are given as traces of frame gaps, cut as the renderer cuts them (120 frames or 2 s).
import { describe, expect, test } from 'vitest'
import { frameStats } from '../../../src/renderer/src/world/engine/frameSampler'
import {
  createGovernor, DROP_P95_MS, DROP_WINDOWS, LOCKOUT_DROPS, MAX_RISES, MIN_WINDOW_FRAMES, RISE_HOLD_MS, RISE_P95_MS,
  SLOW_WINDOW_MS, WINDOW_FRAMES, WINDOW_MS, type Governor,
  createLadder, labelKeep, LABEL_KEEP_NEAREST, LADDER_DOWN_P95_MS, LADDER_LOCKOUT_DROPS, LADDER_SPAN_MS, LADDER_UP_HOLD_MS,
  LADDER_UP_P95_MS, RUNG_FLOOR_PIXELS, RUNG_LOOK, rungPixelRatio, SOFTWARE_START_RUNG, startRung, type Ladder, type Rung,
} from '../../../src/renderer/src/world/engine/qualityGovernor'
import type { TierName } from '../../../src/renderer/src/world/engine/tierBudget'

/** A trace cut into windows as the renderer cuts it: WINDOW_FRAMES frames, or WINDOW_MS of them, whichever first. */
function cut(gaps: readonly number[]): number[][] {
  const out: number[][] = []
  let w: number[] = []
  let ms = 0
  for (const g of gaps) {
    w.push(g)
    ms += g
    if (w.length >= WINDOW_FRAMES || ms >= WINDOW_MS) { out.push(w); w = []; ms = 0 }
  }
  return out
}
/** Feeds each window of `gaps` to `g`; the tiers it changed to, in order. */
function feed(g: Governor, gaps: readonly number[]): TierName[] {
  const seen: TierName[] = []
  for (const w of cut(gaps)) {
    const t = g.onWindow(frameStats(w), w.reduce((a, b) => a + b, 0))
    if (t !== null) seen.push(t)
  }
  return seen
}
/** One window of `n` frames of `ms` each. */
const win = (g: Governor, ms: number, n = WINDOW_FRAMES): TierName | null => g.onWindow(frameStats(Array(n).fill(ms)), ms * n)
const steady = (ms: number, seconds: number): number[] => Array(Math.round((seconds * 1000) / ms)).fill(ms)

/**
 * The spike's High run (look test perf.json, v1, Intel Arc at 1920x1080): 904 frames, p50 13.4, p95 14.3, p99 19.8 and
 * worst 90.7 ms by nearest rank. perf.json keeps the stats, not the gaps, so the trace is built to have exactly those
 * stats, its slow frames spread through the run (a fixed shuffle), as a GC pause or a label relayout falls.
 */
function spikeHighTrace(): number[] {
  const n = 904
  const sorted: number[] = []
  for (let i = 1; i <= n; i++) {
    if (i <= 452) sorted.push(12 + (1.4 * i) / 452) // up to p50 13.4
    else if (i <= 859) sorted.push(13.4 + (0.9 * (i - 452)) / 407) // up to p95 14.3
    else if (i <= 895) sorted.push(14.3 + (5.5 * (i - 859)) / 36) // up to p99 19.8
    else sorted.push(i === n ? 90.7 : 19.8 + (40 * (i - 895)) / 8)
  }
  return sorted.map((_, i) => sorted[(i * 377) % n]) // 377 and 904 share no factor: every gap once
}

describe('qualityGovernor', () => {
  test('the spike trace has the stats perf.json recorded', () => {
    const s = frameStats(spikeHighTrace())
    expect([s.frames, s.worst]).toEqual([904, 90.7])
    expect(s.p50).toBeCloseTo(13.4, 9)
    expect(s.p95).toBeCloseTo(14.3, 9)
    expect(s.p99).toBeCloseTo(19.8, 9)
  })

  test('the constants are the spec\'s', () => {
    expect([DROP_P95_MS, RISE_P95_MS, DROP_WINDOWS, RISE_HOLD_MS, MAX_RISES, LOCKOUT_DROPS, MIN_WINDOW_FRAMES, WINDOW_FRAMES, WINDOW_MS])
      .toEqual([{ high: 18.5, low: 33 }, { low: 10, flat: 20 }, 2, 10_000, 1, 2, 30, 120, 2000])
    expect(SLOW_WINDOW_MS).toBe(1000)
  })

  test('two windows over 18.5 ms p95 drop High to Low; one does not', () => {
    const g = createGovernor({ start: 'high', mode: 'auto' })
    expect(win(g, 20)).toBeNull()
    expect(win(g, 15)).toBeNull() // a window in budget ends the run
    expect(win(g, 20)).toBeNull()
    expect(win(g, 18.5)).toBeNull() // at 18.5 it is in budget: over means above
    expect(win(g, 20)).toBeNull()
    expect(g.tier()).toBe('high')
    expect(win(g, 20)).toBe('low')
    expect([g.tier(), g.drops()]).toEqual(['low', 1])
    // 20 ms is in Low's budget: it stays
    expect(feed(g, steady(20, 30))).toEqual([])
  })

  test('a fast machine never drops: the spike\'s High run, played for a minute', () => {
    const g = createGovernor({ start: 'high', mode: 'auto' })
    const minute: number[] = []
    while (minute.reduce((a, b) => a + b, 0) < 60_000) minute.push(...spikeHighTrace())
    expect(feed(g, minute)).toEqual([])
    expect([g.tier(), g.drops()]).toEqual(['high', 0])
  })

  test('two windows over 33 ms drop Low to Flat; Flat is the last step the governor takes', () => {
    const g = createGovernor({ start: 'low', mode: 'auto' })
    expect(feed(g, steady(30, 20))).toEqual([]) // in Low's budget
    expect(win(g, 34)).toBeNull()
    expect(win(g, 34)).toBe('flat')
    // Flat has nowhere lower to go: the 2D map is the viewer's, after a second lost context or the watchdog's last step
    expect(feed(g, steady(200, 30))).toEqual([])
    expect([g.tier(), g.drops()]).toEqual(['flat', 1])
  })

  test('High in software (3 to 6 frames a second) reaches Flat through Low in four windows, one step at a time', () => {
    const g = createGovernor({ start: 'high', mode: 'auto' })
    // 2 s windows of 300 ms frames (6 a window, under MIN_WINDOW_FRAMES but slow frames all through them)
    expect(feed(g, steady(300, 4.2))).toEqual(['low'])
    expect(feed(g, steady(150, 4.2))).toEqual(['flat'])
    expect(g.drops()).toBe(2)
  })

  test('a window under 30 frames is ignored, unless its frames are slow enough to fill a second', () => {
    const g = createGovernor({ start: 'high', mode: 'auto' })
    expect(win(g, 30, MIN_WINDOW_FRAMES - 1)).toBeNull() // 870 ms of frames: too few to judge
    expect(win(g, 30, MIN_WINDOW_FRAMES - 1)).toBeNull()
    expect(g.tier()).toBe('high')
    // an ignored window neither counts nor ends a run
    expect(win(g, 20)).toBeNull()
    expect(win(g, 15, 10)).toBeNull()
    expect(win(g, 20)).toBe('low')
    // at Low: 29 frames of 35 ms fill 1015 ms, so they count
    expect(win(g, 35, MIN_WINDOW_FRAMES - 1)).toBeNull()
    expect(win(g, 35, MIN_WINDOW_FRAMES - 1)).toBe('flat')
    // 30 frames are enough to judge, whatever their time
    const h = createGovernor({ start: 'high', mode: 'auto' })
    expect(win(h, 19, MIN_WINDOW_FRAMES)).toBeNull()
    expect(win(h, 19, MIN_WINDOW_FRAMES)).toBe('low')
  })

  test('a rise needs 10 s of windows under 60% of the higher budget, and happens at most once', () => {
    const g = createGovernor({ start: 'high', mode: 'auto' })
    expect(feed(g, steady(40, 4))).toEqual(['low'])
    expect(feed(g, steady(40, 4))).toEqual(['flat'])
    // At Flat, under 20 ms rises to Low after 10 s of such windows (each 120 frames of 19 ms, 2280 ms): the fifth
    for (let i = 0; i < 4; i++) expect(win(g, 19)).toBeNull()
    expect(win(g, 21)).toBeNull() // one over 60% starts the hold again
    for (let i = 0; i < 4; i++) expect(win(g, 19)).toBeNull()
    expect(win(g, 19, MIN_WINDOW_FRAMES - 1)).toBeNull() // too short to judge: it adds nothing to the hold
    expect(win(g, 19)).toBe('low')
    expect(g.tier()).toBe('low')
    // At Low: 10 ms is not under 10, and 9 ms for a minute would rise to High, but the one rise is spent
    expect(feed(g, steady(10, 30))).toEqual([])
    expect(feed(g, steady(9, 60))).toEqual([])
    expect(g.tier()).toBe('low')
  })

  test('a rise to High needs windows under 10 ms (60% of 16.7)', () => {
    const g = createGovernor({ start: 'high', mode: 'auto' })
    expect(feed(g, steady(20, 4))).toEqual(['low'])
    expect(feed(g, steady(10, 30))).toEqual([]) // not under 10
    expect(feed(g, steady(9.9, RISE_HOLD_MS / 1000 - 1))).toEqual([])
    expect(feed(g, steady(9.9, 3))).toEqual(['high'])
  })

  test('a tier dropped from twice is never re-entered in auto mode', () => {
    const g = createGovernor({ start: 'high', mode: 'auto' })
    expect(feed(g, steady(20, 4))).toEqual(['low']) // High dropped from once
    // The person picks High, then Auto again: auto mode goes on from the tier on screen
    expect(g.choose('high')).toBe('high')
    expect(g.choose('auto')).toBe('high')
    expect(feed(g, steady(20, 4))).toEqual(['low']) // twice: High is locked out
    // the rise is not spent, but High is out of reach: a minute of fast frames stays at Low
    expect(feed(g, steady(9, 60))).toEqual([])
    expect(g.tier()).toBe('low')
    // picked again, High is drawn (a chosen tier is the person's); back in Auto it is left at once
    expect(g.choose('high')).toBe('high')
    expect(g.choose('auto')).toBe('low')
    // a tier dropped from once can still be risen to: Low here
    const s = createGovernor({ start: 'low', mode: 'auto' })
    expect(feed(s, steady(40, 4))).toEqual(['flat'])
    expect(feed(s, steady(15, RISE_HOLD_MS / 1000 + 3))).toEqual(['low'])
  })

  test('a user-chosen tier is never changed by the frame times', () => {
    const g = createGovernor({ start: 'high', mode: 'user' })
    expect(feed(g, steady(300, 30))).toEqual([])
    expect([g.tier(), g.auto(), g.drops()]).toEqual(['high', false, 0])
    const f = createGovernor({ start: 'flat', mode: 'user' })
    expect(feed(f, steady(5, 30))).toEqual([])
    expect(f.tier()).toBe('flat')
    // chosen while windows ran: the run so far is forgotten, and Auto starts a run of its own
    const a = createGovernor({ start: 'high', mode: 'auto' })
    expect(win(a, 20)).toBeNull()
    expect(a.choose('low')).toBe('low')
    expect(a.choose('high')).toBe('high')
    expect(a.choose('auto')).toBe('high')
    expect(a.auto()).toBe(true)
    expect(win(a, 20)).toBeNull()
    expect(win(a, 20)).toBe('low')
  })

  test('a context restore starts one tier lower, in either mode, and counts as a drop', () => {
    const g = createGovernor({ start: 'high', mode: 'auto' })
    expect(g.onContextRestored()).toBe('low')
    expect(g.drops()).toBe(1)
    expect(g.onContextRestored()).toBe('flat')
    expect(g.onContextRestored()).toBe('flat')
    expect(g.drops()).toBe(2)
    const u = createGovernor({ start: 'high', mode: 'user' })
    expect(u.onContextRestored()).toBe('low')
    expect(u.auto()).toBe(false)
    // a restore ends a run under way: the next window starts a new one
    const r = createGovernor({ start: 'high', mode: 'auto' })
    expect(win(r, 40)).toBeNull()
    expect(r.onContextRestored()).toBe('low')
    expect(win(r, 40)).toBeNull()
    expect(win(r, 40)).toBe('flat')
    // a restore counts toward the lockout: High lost twice is not risen to again
    const l = createGovernor({ start: 'high', mode: 'auto' })
    l.onContextRestored()
    l.choose('high')
    l.choose('auto')
    l.onContextRestored()
    expect(feed(l, steady(9, 60))).toEqual([])
    expect(l.tier()).toBe('low')
  })

  test('stepDown (the first-frame watchdog) goes one tier at a time, and says when there is none left', () => {
    const g = createGovernor({ start: 'high', mode: 'user' })
    expect(g.stepDown()).toBe('low')
    expect(g.stepDown()).toBe('flat')
    expect(g.stepDown()).toBeNull()
    expect([g.tier(), g.drops()]).toEqual(['flat', 2])
  })
})

// OF-35 (LEAD ruling 2026-12-11): the quality ladder under the tiers. In Auto, measured frame time (a rolling p95 over
// about LADDER_SPAN_MS) steps the canvas down a rung over LADDER_DOWN_P95_MS and back up only after LADDER_UP_HOLD_MS
// under LADDER_UP_P95_MS; a software renderer starts at SOFTWARE_START_RUNG.
describe('quality ladder (OF-35)', () => {
  /** Feeds `gaps` frame by frame; the rungs it changed to, in order. */
  const run = (l: Ladder, gaps: readonly number[]): Rung[] => {
    const seen: Rung[] = []
    for (const g of gaps) {
      const r = l.frame(g)
      if (r !== null) seen.push(r)
    }
    return seen
  }
  /** `seconds` of frames whose time is `cost(rung)` at the rung drawn when each is drawn (a machine). */
  const machine = (l: Ladder, cost: (r: Rung) => number, seconds: number): Rung[] => {
    const seen: Rung[] = []
    for (let t = 0; t < seconds * 1000;) {
      const g = cost(l.rung())
      t += g
      const r = l.frame(g)
      if (r !== null) seen.push(r)
    }
    return seen
  }

  test('the rungs: today\'s look, then a pixel ratio of 0.75, then 0.5 with the label cap, then half the fog too, then 0.35 with only the kept names and no fog', () => {
    expect(RUNG_LOOK).toEqual([
      { ratio: 1, labelNearest: null, fog: 1 },
      { ratio: 0.75, labelNearest: null, fog: 1 },
      { ratio: 0.5, labelNearest: LABEL_KEEP_NEAREST, fog: 1 },
      { ratio: 0.5, labelNearest: LABEL_KEEP_NEAREST, fog: 0.5 },
      { ratio: 0.35, labelNearest: 0, fog: 0 },
    ])
    expect(LABEL_KEEP_NEAREST).toBe(10)
    expect([LADDER_SPAN_MS, LADDER_DOWN_P95_MS, LADDER_UP_P95_MS, LADDER_UP_HOLD_MS]).toEqual([1000, 80, 40, 5000])
  })

  test('the starting rung: 2 when the renderer is drawn in software, 0 on a GPU', () => {
    expect(SOFTWARE_START_RUNG).toBe(2)
    expect(startRung(true)).toBe(2)
    expect(startRung(false)).toBe(0)
    expect(createLadder(startRung(true)).rung()).toBe(2)
  })

  test('steps down once a full span\'s p95 is over the bar, not before the span is full, and one rung at a time', () => {
    const l = createLadder(0)
    // 81 ms frames: the span is full at the 13th (13 x 81 = 1053 ms); the 12 before it cover less than a second.
    expect(run(l, Array(12).fill(81))).toEqual([])
    expect(l.frame(81)).toBe(1)
    // A new span at the new rung: the frames drawn at rung 0 are not judged again.
    expect(run(l, Array(12).fill(81))).toEqual([])
    expect(l.frame(81)).toBe(2)
  })

  test('steps down to rung 4, the last, and no further', () => {
    const l = createLadder(2)
    expect(run(l, Array(13).fill(81))).toEqual([3])
    expect(run(l, Array(13).fill(81))).toEqual([4])
    expect(run(l, Array(200).fill(300))).toEqual([])
    expect(l.rung()).toBe(4)
  })

  test('a p95 at the bar exactly is not over it; one slow frame in a span of more than twenty is not a p95 over it', () => {
    const l = createLadder(0)
    expect(run(l, Array(40).fill(LADDER_DOWN_P95_MS))).toEqual([])
    // 33 frames of 30 ms and one of 200: a span holds one slow frame among 30 or so, and the nearest-rank p95 of 21 to
    // 39 frames is the second slowest, 30 ms. (Over fewer than 21 frames, a second at 20 fps or less, the p95 is the worst.)
    const g = [...Array(33).fill(30), 200]
    expect(run(createLadder(0), [...g, ...g, ...g, ...g])).toEqual([])
  })

  test('steps up only after LADDER_UP_HOLD_MS of spans under the up bar, one rung at a time', () => {
    const l = createLadder(2)
    // 30 ms frames: the span is full after 34 (1020 ms), then the fast time adds up to the hold.
    expect(run(l, Array(34 + Math.floor(LADDER_UP_HOLD_MS / 30) - 2).fill(30))).toEqual([])
    const ups = run(l, Array(10).fill(30))
    expect(ups).toEqual([1])
    expect(l.rung()).toBe(1)
    // The hold starts again at the new rung.
    expect(run(l, Array(100).fill(30))).toEqual([])
  })

  test('hysteresis: frames between the two bars change nothing, however long', () => {
    for (const start of [0, 1, 2, 3, 4] as Rung[]) {
      const l = createLadder(start)
      expect(run(l, Array(3000).fill(60))).toEqual([])
      expect(run(l, Array(3000).fill(LADDER_UP_P95_MS))).toEqual([]) // at the up bar is not under it
      expect(l.rung()).toBe(start)
    }
  })

  test('a slow span between fast ones starts the hold again', () => {
    const l = createLadder(1)
    run(l, Array(150).fill(30)) // 4.5 s
    run(l, Array(20).fill(60)) // a span at 60: not fast
    expect(run(l, Array(150).fill(30))).toEqual([]) // 4.5 s again: still short of the hold
  })

  test('no oscillation: a machine fast enough for a rung settles there and never moves again', () => {
    // The EPYC 7763 floor of diag 2 and the OF-35 proof, roughly: 150 ms at rung 0, 120 at 1, 110 at 2, 100 at 3, 70 at 4.
    const epyc = createLadder(startRung(true))
    expect(machine(epyc, (r) => [150, 120, 110, 100, 70][r], 120)).toEqual([3, 4])
    // A runner that rung 2 suits: from software's start it stays at 2.
    const xeon = createLadder(startRung(true))
    expect(machine(xeon, (r) => [100, 70, 50, 45, 40][r], 120)).toEqual([])
    // A GPU: rung 0 and nothing else.
    const gpu = createLadder(startRung(false))
    expect(machine(gpu, () => 16.7, 120)).toEqual([])
  })

  test('no oscillation: a machine whose rungs straddle the band (fast at one, slow at the next) settles after LADDER_LOCKOUT_DROPS tries', () => {
    // Rung 1 is over the down bar, rung 2 under the up bar: each rise drops again a second later.
    const l = createLadder(2)
    const seen = machine(l, (r) => [200, 90, 30, 25, 20][r], 600)
    expect(LADDER_LOCKOUT_DROPS).toBe(2)
    expect(seen).toEqual([1, 2, 1, 2])
    expect(l.rung()).toBe(2)
    expect(machine(l, (r) => [200, 90, 30, 25, 20][r], 600)).toEqual([])
  })

  test('no oscillation: any frame times change the rung a bounded number of times', () => {
    let seed = 7
    const rnd = (): number => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
    for (let k = 0; k < 200; k++) {
      const l = createLadder(Math.floor(rnd() * 5) as Rung)
      const gaps = Array.from({ length: 20000 }, () => (rnd() < 0.5 ? 10 + rnd() * 30 : 60 + rnd() * 120))
      // Each rung is dropped from at most LADDER_LOCKOUT_DROPS times (a rise into it is barred after), and a rise
      // needs a rung below it: 4 rungs x 2 drops, as many rises again, and the 4 rises a start at rung 4 has.
      expect(run(l, gaps).length).toBeLessThanOrEqual(4 * LADDER_LOCKOUT_DROPS * 2 + 4)
    }
  })

  test('the lockout is one session\'s: a new ladder (each viewer makes its own) and a reset climb a rung the last one was barred from', () => {
    const straddle = (r: Rung): number => [200, 90, 30, 25, 20][r]
    const l = createLadder(2)
    expect(machine(l, straddle, 600)).toEqual([1, 2, 1, 2])
    expect(machine(l, straddle, 600)).toEqual([]) // barred from rung 1 for the rest of this session
    // The next session's viewer makes a new ladder: it tries rung 1 again, up to LADDER_LOCKOUT_DROPS times.
    const next = createLadder(2)
    expect(machine(next, straddle, 600)).toEqual([1, 2, 1, 2])
    // A reset (a restored context, the ladder turned on again) is a new start too.
    l.reset(2)
    expect(machine(l, straddle, 600)).toEqual([1, 2, 1, 2])
  })

  test('reset starts the ladder again at a rung, with no span, hold or lockout carried over', () => {
    const l = createLadder(0)
    expect(run(l, Array(12).fill(100))).toEqual([1]) // the 10th frame fills the span
    l.reset(0)
    expect(l.rung()).toBe(0)
    expect(run(l, Array(9).fill(100))).toEqual([]) // no span carried over: 900 ms is short of one
    expect(l.frame(100)).toBe(1)
  })

  test('the label keep-set: every kept label, and the N nearest of the rest', () => {
    const items = [
      { id: 'far', keep: false, dist: 90 },
      { id: 'hovered', keep: true, dist: 500 },
      { id: 'near', keep: false, dist: 5 },
      { id: 'mid', keep: false, dist: 40 },
      { id: 'selected', keep: true, dist: 300 },
      { id: 'mid2', keep: false, dist: 41 },
    ]
    expect([...labelKeep(items, 2)].sort()).toEqual(['hovered', 'mid', 'near', 'selected'])
    expect([...labelKeep(items, 0)].sort()).toEqual(['hovered', 'selected'])
    expect([...labelKeep(items, 99)].sort()).toEqual(['far', 'hovered', 'mid', 'mid2', 'near', 'selected'])
    // Ties keep the earlier one (the order the labels were asked for), so a still camera keeps the same names.
    expect([...labelKeep([{ id: 'a', keep: false, dist: 1 }, { id: 'b', keep: false, dist: 1 }], 1)]).toEqual(['a'])
    expect(LABEL_KEEP_NEAREST).toBeGreaterThan(0)
  })
})

// OF-35, LEAD 12-11 (replacing ruling 5's long-side floor): a rung's share of the ratio never takes the drawing buffer
// under RUNG_FLOOR_PIXELS pixels in all (pixelation); the share is raised to reach it, up to the tier's whole ratio.
describe('rungPixelRatio: the rung\'s share, floored at RUNG_FLOOR_PIXELS pixels in the buffer', () => {
  const RUNGS = [0, 1, 2, 3, 4] as const
  /** The buffer's pixels at ratio k, each side the CSS size times k floored, as three sizes it. */
  const px = (w: number, h: number, k: number): number => Math.floor(w * k) * Math.floor(h * k)
  test('the floor is 80,000 pixels', () => {
    expect(RUNG_FLOOR_PIXELS).toBe(80_000)
  })
  test('a big view keeps each rung\'s own share', () => {
    expect(RUNGS.map((r) => rungPixelRatio(1, r, 1920, 1080))).toEqual(RUNG_LOOK.map((l) => l.ratio))
    expect(rungPixelRatio(2, 4, 1920, 1080)).toBe(0.7)
  })
  test('the floor spec\'s pane (700 x 1000) keeps rung 4\'s own share: 245 x 350, about 86k pixels', () => {
    expect(rungPixelRatio(1, 4, 700, 1000)).toBe(0.35)
    expect(px(700, 1000, 0.35)).toBeGreaterThanOrEqual(RUNG_FLOOR_PIXELS)
  })
  test('a 416 x 622 pane is raised to the floor, exactly, at rungs 2 to 4', () => {
    for (const r of [2, 3, 4] as const) {
      const k = rungPixelRatio(1, r, 416, 622)
      expect(k).toBeGreaterThan(RUNG_LOOK[r].ratio)
      expect(px(416, 622, k)).toBeGreaterThanOrEqual(RUNG_FLOOR_PIXELS)
      // The least ratio that does: a hair under it is under the floor.
      expect(px(416, 622, k * (1 - 1e-9))).toBeLessThan(RUNG_FLOOR_PIXELS)
    }
    expect(rungPixelRatio(1, 1, 416, 622)).toBe(0.75) // 312 x 466 = 145k: over the floor already
  })
  test('a view whose whole buffer is under the floor draws at the tier\'s whole ratio', () => {
    for (const r of RUNGS) expect(rungPixelRatio(1, r, 300, 200)).toBe(1)
    for (const r of RUNGS) expect(rungPixelRatio(0.75, r, 400, 300)).toBe(0.75)
    for (const r of RUNGS) expect(rungPixelRatio(1, r, 0, 0)).toBe(1)
  })
  test('over every size, tier ratio and rung: between the share and the whole, the buffer at the floor or the whole, and never raised past the floor', () => {
    for (const tier of [0.5, 0.75, 1, 1.25, 2, 2048 / 1920]) {
      for (let w = 100; w <= 3000; w += 97) {
        for (let h = 100; h <= 3000; h += 89) {
          for (const r of RUNGS) {
            const k = rungPixelRatio(tier, r, w, h)
            const own = tier * RUNG_LOOK[r].ratio
            expect(k).toBeGreaterThanOrEqual(own)
            expect(k).toBeLessThanOrEqual(tier)
            expect(px(w, h, k)).toBeGreaterThanOrEqual(Math.min(RUNG_FLOOR_PIXELS, px(w, h, tier)))
            if (px(w, h, own) >= RUNG_FLOOR_PIXELS) expect(k).toBe(own)
            else if (px(w, h, tier) > RUNG_FLOOR_PIXELS) expect(px(w, h, k * (1 - 1e-9))).toBeLessThan(RUNG_FLOOR_PIXELS)
          }
        }
      }
    }
  })
})
