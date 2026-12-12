import { describe, expect, it } from 'vitest'
import { compileChecks, workedAt, workedBetween, type GateSample } from '../../e2e/helpers/typingGateStats'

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
