import { describe, expect, it } from 'vitest'
import { compileChecks, compileSplits, workedAt, workedBetween, type GateSample, type HostEvent } from '../../e2e/helpers/typingGateStats'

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
