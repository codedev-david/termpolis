// ls11 G5: small cap inputs that reach the post-pass's rarer arms (a kick, the exact W1/W2 search, the soft phase, the
// ejection chain, a budget or total stop, the no-split and escalate rules), each pinned to the result the solver gave.
// fixtures/refineArms.json holds each input, its options and that result: the inputs came from a random search for ones
// that run those arms, so a change to any of them shows up here as a changed result.
import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { _refineHelpersForTest, exactStep, firstRepair, refineSteps, refineSync, type CapInput, type CapOptions, type CapResult } from '../../src/main/world/refine'

interface ArmCase { name: string; input: CapInput; opts: CapOptions; want: CapResult; first: CapResult }
const cases = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'refineArms.json'), 'utf8')) as ArmCase[]

/** Lexicographic order on keys: negative when a is better. */
const order = (a: readonly number[], b: readonly number[]): number => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i]
  return 0
}

describe('ls11 post-pass arms (ls11RefineArms)', () => {
  it.each(cases.map((c) => [c.name, c] as const))('%s gives its recorded result', (_n, c) => {
    const r = refineSync(structuredClone(c.input), c.opts)
    expect(r).toEqual(c.want)
    expect(order(r.finalKey, r.firstKey)).toBeLessThanOrEqual(0)
    expect(r.finalIllegal).toBe(0)
    expect(firstRepair(structuredClone(c.input), c.opts)).toEqual(c.first)
  })

  it.each(cases.map((c) => [c.name, c] as const))('%s gives the same result run in slices', (_n, c) => {
    const g = refineSteps(structuredClone(c.input), { ...c.opts, slice: 3 })
    let x = g.next()
    while (!x.done) x = g.next()
    expect(x.value).toEqual(c.want)
    expect(refineSync(structuredClone(c.input), { ...c.opts, slice: 3 })).toEqual(c.want)
  })

  it('a slice that is not positive is refused before any work', () => {
    const input = cases[0].input
    for (const slice of [0, -1, Number.NaN]) {
      expect(() => refineSteps(input, { slice }).next()).toThrow(RangeError)
      expect(() => refineSync(input, { slice })).toThrow('refine: slice must be positive')
    }
  })
})

describe('ls11 refine helpers, called directly (ls11RefineArms)', () => {
  const { cmp, req, compositions } = _refineHelpersForTest

  it('cmp orders strings and calls equal ones equal', () => {
    expect(cmp('a', 'b')).toBe(-1)
    expect(cmp('b', 'a')).toBe(1)
    expect(cmp('a', 'a')).toBe(0)
  })

  it('req passes a value through and refuses a missing one', () => {
    expect(req(0)).toBe(0)
    expect(() => req(undefined)).toThrow('refine: internal lookup missed')
  })

  it('exactStep: a spent budget stops, a better answer is taken, a worse one is lost at width 1 and kept out at width 2', () => {
    expect(exactStep(1, 'budget', false, false)).toBe('budget')
    expect(exactStep(2, 'budget', true, true)).toBe('budget')
    expect(exactStep(1, 'ok', false, false)).toBe('take')
    expect(exactStep(2, 'ok', false, true)).toBe('take')
    expect(exactStep(1, 'ok', true, false)).toBe('lost')
    expect(exactStep(2, 'ok', true, true)).toBe('keep')
  })

  it('exactStep: no answer goes on, except at width 2 after width 1 lost, where the incumbent stays', () => {
    expect(exactStep(1, null, false, false)).toBe('next')
    expect(exactStep(2, null, false, false)).toBe('next')
    expect(exactStep(2, null, false, true)).toBe('keep')
  })

  it('compositions of nothing into one part is empty, and of S into q parts sums to S', () => {
    expect([...compositions(1, 0)]).toEqual([])
    const all = [...compositions(2, 3)]
    expect(all.length).toBeGreaterThan(0)
    for (const c of all) expect(c.reduce((a, b) => a + b, 0)).toBe(3)
  })
})
