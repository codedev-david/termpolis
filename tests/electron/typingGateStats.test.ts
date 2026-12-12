import { describe, expect, it } from 'vitest'
import { compileChecks, compileSplits, idleGapChecks, gapWindows, unbookedMisses, workedAt, workedBetween, type CompileSplit, type GateSample, type HostEvent } from '../../e2e/helpers/typingGateStats'

// OF-24 bar (b'): a typed compile's wall time against the gate work booked inside that same compile.
const S: GateSample[] = [
  [1000, 0, 0],
  [1100, 30, 0],
  [1300, 60, 100],
  [1500, 100, 200],
]

describe('the gate work booked up to a moment', () => {
  it('is nothing before the first sample, and the last sample at or before the moment after it', () => {
    expect(workedAt(S, 999)).toBe(0)
    expect(workedAt(S, 1000)).toBe(0)
    expect(workedAt(S, 1099)).toBe(0)
    expect(workedAt(S, 1100)).toBe(30)
    expect(workedAt(S, 1400)).toBe(60)
    expect(workedAt(S, 9999)).toBe(100)
    expect(workedAt([], 1000)).toBe(0)
  })

  it('between two moments is the difference, never negative', () => {
    expect(workedBetween(S, 1000, 1500)).toBe(100)
    expect(workedBetween(S, 1100, 1300)).toBe(30)
    expect(workedBetween(S, 1400, 1100)).toBe(0)
  })
})

describe('the per-compile check', () => {
  const origin = 0
  it('judges a compile by its wall against 3x its own booked work plus 100 ms, and reports the figures', () => {
    // from 1100 to 1500 the gate booked 70 (100 - 30): limit 3 * 70 + 100 = 310, wall 400: over
    expect(compileChecks([{ start: 1100, end: 1500 }], S, origin, 3, 100)).toEqual([{ wallMs: 400, workedMs: 70, limitMs: 310, ok: false }])
    // from 1100 to 1300 it booked 30: limit 190, wall 200: over by 10
    expect(compileChecks([{ start: 1100, end: 1300 }], S, origin, 3, 100)[0]).toMatchObject({ wallMs: 200, workedMs: 30, limitMs: 190, ok: false })
    // from 1110 to 1300 it booked 30: limit 190, wall 190: exactly at the limit is within it
    expect(compileChecks([{ start: 1110, end: 1300 }], S, origin, 3, 100)[0]).toMatchObject({ wallMs: 190, workedMs: 30, limitMs: 190, ok: true })
    // a compile that booked nothing has only the 100 ms
    expect(compileChecks([{ start: 1100, end: 1290 }], S, origin, 3, 100)[0]).toMatchObject({ wallMs: 190, workedMs: 0, limitMs: 100, ok: false })
    expect(compileChecks([{ start: 1100, end: 1190 }], S, origin, 3, 100)[0]).toMatchObject({ wallMs: 90, workedMs: 0, limitMs: 100, ok: true })
  })

  it('reads the page clock through its origin, and checks every compile it is given', () => {
    const runs = [{ start: 100, end: 300 }, { start: 300, end: 500 }]
    const res = compileChecks(runs, S, 1000, 3, 100)
    expect(res.map((c) => c.workedMs)).toEqual([30, 40])
    expect(res.map((c) => c.limitMs)).toEqual([190, 220])
    expect(res.map((c) => c.ok)).toEqual([false, true])
  })
})

describe('the per-compile split of unbooked time (OF-24 diagnostic)', () => {
  // The host served call 7 from 1100 to 1700 (wall 1000..1800 on the page: 100 ms in front, 100 ms behind).
  // Its gate turns: 1150 (first), 1400 after a 200 ms slice with 100 rest before it..., see the samples.
  const samples: GateSample[] = [
    [1150, 0, 0],
    [1300, 50, 100], // 150 ms since the last turn: 100 rested, a 50 ms slice, booked
    [1650, 60, 100], // 350 ms with nothing rested: a 350 ms slice after an idle gap, unbooked
  ]
  const events: HostEvent[] = [
    [900, 'in', 3, 'other'], [950, 'out', 3],
    [1100, 'in', 7, 'relayout'], [1700, 'out', 7],
  ]
  it('reads the host call under a compile, and splits the compile into outside, before, between and after', () => {
    const [c] = compileSplits([{ start: 1000, end: 1800 }], samples, events, 0)
    expect(c).toMatchObject({ wallMs: 800, hostMs: 600, outsideMs: 200, headMs: 100, tailMs: 100, preTurnMs: 50, postTurnMs: 50, spanMs: 500, turns: 3, workedMs: 60, restedMs: 100 })
    expect(c.spanUnbookedMs).toBe(340) // 500 - 60 - 100
    expect(c.idleSlices).toBe(1)
    expect(c.idleLostMs).toBe(350)
    expect(c.residualMs).toBe(-10) // the 350 ms idle slice also holds 10 ms the gate did book
  })

  it('reads the page clock through its origin, uses each call once, and picks the call that overlaps the compile most', () => {
    const runs = [{ start: 100, end: 400 }, { start: 400, end: 800 }]
    const ev: HostEvent[] = [
      [1100, 'in', 1, 'relayout'], [1390, 'out', 1],
      [1420, 'in', 2, 'relayout'], [1790, 'out', 2],
      [1500, 'out', 99], // a result whose call was never seen is ignored
    ]
    const res = compileSplits(runs, [], ev, 1000)
    expect(res.map((c) => c.hostMs)).toEqual([290, 370])
    expect(res.map((c) => c.headMs)).toEqual([0, 20])
    expect(res.map((c) => c.preTurnMs)).toEqual([null, null])
    expect(res.map((c) => c.turns)).toEqual([0, 0])
    expect(res[0].spanUnbookedMs).toBe(0)
  })

  it('gives nothing for a compile no call overlaps, and a call is never given to two compiles', () => {
    const one = compileSplits([{ start: 0, end: 100 }, { start: 0, end: 100 }], [], [[10, 'in', 1, 'x'], [90, 'out', 1]], 0)
    expect(one[0].hostMs).toBe(80)
    expect(one[1]).toMatchObject({ hostMs: null, outsideMs: null, headMs: null, tailMs: null, preTurnMs: null, postTurnMs: null })
    expect(compileSplits([{ start: 0, end: 10 }], [[5, 0, 0]], [[50, 'in', 1, 'x'], [60, 'out', 1]], 0)[0].hostMs).toBeNull()
  })

  it('counts no idle slice when every slice is shorter than the idle gap', () => {
    const s: GateSample[] = [[1200, 0, 0], [1300, 40, 60]]
    const [c] = compileSplits([{ start: 1100, end: 1500 }], s, [[1150, 'in', 1, 'x'], [1400, 'out', 1]], 0)
    expect(c).toMatchObject({ idleSlices: 0, idleLostMs: 0, spanMs: 100, spanUnbookedMs: 0, residualMs: 0 })
  })
})

describe('the gate books at the start and end of a compile (OF-24 bar b-second printout)', () => {
  const ev: HostEvent[] = [[1150, 'in', 1, 'x'], [1900, 'out', 1]]
  it('reads rested - (stretch - 1) x worked at the first and last turn, from the start of the typed window', () => {
    // Before the window the counters stood at worked 100, rested 50. At the first turn 130 and 50: rest owed on 30 ms of work, 60.
    // At the last turn 330 and 600: 600 - 50 - 2 x (330 - 100) = 90 of rest ahead of the books (a late sleep).
    const s: GateSample[] = [[1200, 130, 50], [1800, 330, 600]]
    const [c] = compileSplits([{ start: 1100, end: 2000 }], s, ev, 0, { maxStretch: 3, workedMs: 100, restedMs: 50 })
    expect(c).toMatchObject({ creditStartMs: -60, creditEndMs: 90, debtInMs: 60 })
  })

  it('has no debt when the compile starts with rest ahead of the books, and nothing when no turn ran', () => {
    const [a] = compileSplits([{ start: 1100, end: 2000 }], [[1200, 10, 80], [1800, 20, 100]], ev, 0)
    expect(a).toMatchObject({ creditStartMs: 60, debtInMs: 0 })
    const [b] = compileSplits([{ start: 1100, end: 2000 }], [], ev, 0)
    expect(b).toMatchObject({ creditStartMs: null, creditEndMs: null, debtInMs: null })
  })
})

describe('bar b-second: unbooked host time per compile (OF-24)', () => {
  const split = (over: Partial<CompileSplit>): CompileSplit => ({ wallMs: 1000, hostMs: 800, outsideMs: 200, headMs: 100, tailMs: 100, preTurnMs: 5, postTurnMs: 5, spanMs: 790, turns: 40, workedMs: 250, restedMs: 530, spanUnbookedMs: 10, idleLostMs: 0, idleSlices: 0, residualMs: 10, creditStartMs: 0, creditEndMs: 0, debtInMs: 0, ...over })
  it('passes a compile whose unbooked time is within the allowance, however much rest it paid or ran late', () => {
    expect(unbookedMisses([split({}), split({ residualMs: 18 }), split({ residualMs: -98 }), split({ creditStartMs: -296, debtInMs: 296, creditEndMs: 94 })], 18)).toEqual([])
  })
  it('fails one over it, and one with no host call matched', () => {
    expect(unbookedMisses([split({}), split({ residualMs: 18.5 }), split({ hostMs: null, residualMs: 0 })], 18)).toEqual([
      '#2: 18.5 ms unbooked after the idle slices, over 18 ms',
      '#3: no host call matched this compile'
    ])
  })
  it('does not count an idle slice against the allowance (it is reported on its own)', () => {
    expect(unbookedMisses([split({ spanUnbookedMs: 400, idleLostMs: 390, idleSlices: 1, residualMs: 10 })], 18)).toEqual([])
  })
})

describe('the idle-gap check (OF-24 forced-gap diagnostic)', () => {
  // two compiles: the first's last turn at 1100 (rest 20 ms after it), then a forced gap, the second's call in at 1500
  const samples: GateSample[] = [
    [1000, 0, 0],
    [1100, 40, 0],
    [1520, 40, 20],
    [1540, 60, 20],
  ]
  const events: HostEvent[] = [
    [990, 'in', 1, 'compile'],
    [1150, 'out', 1],
    [1500, 'in', 2, 'relayout'],
    [1600, 'out', 2],
  ]

  it('reads the gate gap less the rest taken, the work booked at the first turn and the age of the last key', () => {
    const [c] = idleGapChecks([{ start: 450 }], samples, events, 1000, [100, 480, 600], 200, 300)
    expect(c).toEqual({ gapMs: 400, bookedMs: 0, keyAgoMs: 40, exercised: true })
  })

  it('is not exercised when the gap is short of the edge, the last key is old, or no key came before', () => {
    expect(idleGapChecks([{ start: 450 }], samples, events, 1000, [480], 401, 300)[0].exercised).toBe(false)
    expect(idleGapChecks([{ start: 450 }], samples, events, 1000, [100], 200, 300)[0]).toMatchObject({ keyAgoMs: 420, exercised: false })
    expect(idleGapChecks([{ start: 450 }], samples, events, 1000, [600], 200, 300)[0]).toMatchObject({ keyAgoMs: null, exercised: false })
  })

  it('reports work booked across the gap, and nulls when no call, no sample, or no sample before the first turn is found', () => {
    const booked: GateSample[] = [[1000, 0, 0], [1100, 40, 0], [1520, 440, 20]]
    expect(idleGapChecks([{ start: 450 }], booked, events, 1000, [480], 200, 300)[0].bookedMs).toBe(400)
    const none = { gapMs: null, bookedMs: null, keyAgoMs: null, exercised: false }
    expect(idleGapChecks([{ start: 700 }], samples, events, 1000, [480], 200, 300)[0]).toEqual(none)
    expect(idleGapChecks([{ start: 450 }], [[1000, 0, 0]], events, 1000, [480], 200, 300)[0]).toEqual(none)
    expect(idleGapChecks([{ start: -20 }], samples, events, 1000, [480], 200, 300)[0]).toEqual(none)
  })
})

describe('the wait window before a recompile (OF24-IDLEGAP follow-up A)', () => {
  const runs = [{ start: 0, end: 100 }, { start: 500, end: 600 }]

  it('reads a quiet wait: it elapsed whole, the host took no call and no turn in it, the last turn was before it', () => {
    const samples: GateSample[] = [[1000, 0, 0], [1090, 40, 0], [1520, 40, 20]]
    const events: HostEvent[] = [[990, 'in', 1, 'compile'], [1095, 'out', 1], [1500, 'in', 2, 'relayout']]
    expect(gapWindows(runs, samples, events, 1000)).toEqual([{ waitMs: 400, calls: [], turns: 0, workedMs: 0, restedMs: 0, lastTurnAgoMs: 410 }])
  })

  it('reads a wait the host filled: calls and turns inside the window, with the work and rest they booked', () => {
    const samples: GateSample[] = [[1000, 0, 0], [1090, 40, 0], [1150, 60, 0], [1250, 90, 30], [1495, 90, 30]]
    const events: HostEvent[] = [[1120, 'in', 7, 'ingest'], [1130, 'out', 7], [1300, 'in', 8, 'listing']]
    expect(gapWindows(runs, samples, events, 1000)).toEqual([{ waitMs: 400, calls: ['ingest@20', 'listing@200'], turns: 3, workedMs: 50, restedMs: 30, lastTurnAgoMs: 5 }])
  })

  it('reads a wait the harness cut short, and has nothing for a single run', () => {
    expect(gapWindows([{ start: 0, end: 100 }, { start: 130, end: 200 }], [[1050, 0, 0]], [], 1000)[0]).toMatchObject({ waitMs: 30, turns: 0, lastTurnAgoMs: 80 })
    expect(gapWindows([{ start: 0, end: 100 }], [[1050, 0, 0]], [], 1000)).toEqual([])
  })
})
