// ls11: the post-pass is a pure function of its input. Where the slices fall, the OS, and other solves in the same
// process never change the moves or the step count, and the step cap stops it exactly where it says (ls11-design.md,
// section 4). The golden hashes are the same constants on Windows, macOS and Linux, which is the cross-OS proof.
import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { groupProject } from '../../src/main/world/group'
import { refineSteps, refineSync, type CapInput, type CapResult } from '../../src/main/world/refine'
import { drawOf } from './ls11Draws'

const inputOf = (d: number): CapInput => {
  const { snap, bounds } = drawOf(8, d)
  const cap = groupProject(snap, bounds).cap
  if (!cap) throw new Error(`draw 8/${d} has nothing to repair`)
  return cap.input
}
/** Drains the generator, counting its yields. */
const drain = (input: CapInput, slice: number): { r: CapResult; yields: number } => {
  const gen = refineSteps(input, { slice })
  let yields = 0
  for (;;) {
    const s = gen.next()
    if (s.done) return { r: s.value, yields }
    yields++
  }
}
const digest = (r: CapResult): string =>
  createHash('sha256')
    .update(`${JSON.stringify([...r.moves].sort((a, b) => a[0] - b[0] || a[1] - b[1]))}:${r.lsSteps}`)
    .digest('hex')

// sha256 of the sorted moves and the step count at the default cap (500,000 steps).
const GOLDEN: Record<number, string> = {
  7: '12b3631bc8a31bb5c35491519dfadf6aed084ea41169832947ed42d17537ba65',
  63: '96c83668fcc837f34e2e4c45f88dccf1590f8db45e67859ef386ab7a77ed960f',
  109: 'aff25f86835c8e2eeeb1161749ddde46cea2799b411c02e008cc58a0a50d8276',
  120: 'c110c89a7087a3e24248596adb9358ee5bdaed83f25866576b0f7151aad43f85',
  147: '6d8d207a23b162d1f84ba54df745d9a470ac8267eef79577dd3ed4dc6a05ec8c',
}

describe('ls11 determinism (ls11Determinism)', () => {
  it.each([7, 63, 109])('draw 8/%i: slices of 1, 7, 1000 and unbounded give the same result', (d) => {
    const input = inputOf(d)
    const runs = [1, 7, 1000, Infinity].map((s) => drain(input, s))
    for (const x of runs) expect(x.r).toEqual(runs[3].r)
    expect(runs[3].yields).toBe(0)
    // A slice of 1 yields at every step the counter crosses, so the solve really was cut into pieces.
    expect(runs[0].yields).toBeGreaterThan(runs[2].yields)
    expect(runs[2].yields).toBeGreaterThan(0)
  }, 300_000)

  it.each(Object.keys(GOLDEN).map(Number))('draw 8/%i matches its golden hash on every OS', (d) => {
    expect(digest(refineSync(inputOf(d)))).toBe(GOLDEN[d])
  }, 120_000)

  it('the step cap stops at its boundary: s steps finish as unbounded, s - 1 is cut short', () => {
    const input = inputOf(7)
    const free = refineSync(input, { total: Infinity })
    expect(free.totalHit).toBe(false)
    const s = free.totalSteps
    expect(s).toBeGreaterThan(0)
    expect(refineSync(input, { total: s })).toEqual(free)
    expect(refineSync(input, { total: s - 1 }).totalHit).toBe(true)
  }, 120_000)

  it('the default cap is 500,000 steps', () => {
    // 8/147 needs more than 500,000 steps unbounded; at the default it stops at the cap and keeps its first key's ground.
    const input = inputOf(147)
    const r = refineSync(input)
    expect(r.totalHit).toBe(true)
    expect(refineSync(input, { total: 500_000 })).toEqual(r)
  }, 300_000)

  it('two solves of the same input in one process agree (no module state leaks)', () => {
    const a = inputOf(63)
    const b = inputOf(7)
    const first = refineSync(a)
    refineSync(b)
    expect(refineSync(a)).toEqual(first)
  }, 120_000)

  it('refine.ts reads no clock, no randomness and no locale', () => {
    const src = readFileSync(join(__dirname, '..', '..', 'src', 'main', 'world', 'refine.ts'), 'utf8')
    for (const banned of [/\bDate\b/, /\bperformance\b/, /Math\.random/, /localeCompare/, /setTimeout/, /setImmediate/]) expect(src).not.toMatch(banned)
  })
})
