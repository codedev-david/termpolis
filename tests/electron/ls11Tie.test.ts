// ls11: the building-cap post-pass reaches the referee's answer, and never ends worse than where it started.
// Keys are [capFail, viol, short, files, atoms]: a building over the cap, anchors the R rule leaves failing, the files
// short of R, then the files and atoms moved. Lower is better, field by field (ls11-design.md, sections 1 and 5).
import { describe, expect, it } from 'vitest'
import { BUILDING_FILES_MAX, groupProject, type Grouping } from '../../src/main/world/group'
import { FIRST_STEPS, firstRepair, refineSync, type CapInput } from '../../src/main/world/refine'
import { buried, drawOf, keyAtMost } from './ls11Draws'

const inputOf = (k: number, d: number): CapInput => {
  const { snap, bounds } = drawOf(k, d)
  const cap = groupProject(snap, bounds).cap
  if (!cap) throw new Error(`draw ${k}/${d} has nothing to repair`)
  return cap.input
}
const key5 = (k: readonly number[]): number[] => k.slice(0, 5)

describe('ls11 post-pass against the referee (ls11Tie)', () => {
  // The three draws where the old engine stopped above the MILP: a tie at the best key that only the tie probe finds.
  it.each([
    [7, [0, 2, 6, 20, 9]],
    [63, [0, 2, 6, 18, 8]],
    [109, [0, 1, 4, 28, 12]],
  ])('draw 8/%i reaches the MILP key', (d, milp) => {
    const r = refineSync(inputOf(8, d))
    expect(key5(r.finalKey)).toEqual(milp)
    expect(r.guard).toBe(0)
  }, 120_000)
})

describe('ls11 root cause: a pass never ends worse than its first map', () => {
  it('draw 8/38: a building split at the start takes no atom that adds a piece, and the pass keeps its first key', () => {
    // The old rule let descent grow building 15 around a detached atom the exact search could not keep; the W1 answer then
    // replaced the incumbent and ended one failing anchor worse (0,2,10,11,5), which only the whole-map guard caught.
    const r = refineSync(inputOf(8, 38))
    expect(keyAtMost(r.finalKey, r.firstKey)).toBe(true)
    expect(key5(r.finalKey)).toEqual([0, 2, 10, 11, 4])
    expect(r.guard).toBe(0)
  }, 120_000)

  it('draw 8/20: the receiver may stay split, so the over-cap building is repaired', () => {
    // A strict receiver in the exact search (every building that takes an atom must end connected) keeps a building over 32
    // here. The same strictness in the descent alone changes no draw of 8/1..200, with escalation on or off.
    const r = refineSync(inputOf(8, 20))
    expect(r.finalKey[0]).toBe(0)
    expect(key5(r.finalKey)).toEqual([0, 0, 0, 28, 14])
    expect(r.guard).toBe(0)
  }, 120_000)

  it('draw 8/69 ends at its first key with no guard', () => {
    const r = refineSync(inputOf(8, 69))
    expect(key5(r.finalKey)).toEqual(key5(r.firstKey))
    expect(r.guard).toBe(0)
  }, 120_000)

  it.each([
    [39, [0, 0, 0, 11, 5]],
    [45, [0, 0, 0, 33, 10]],
    [61, [0, 0, 0, 17, 9]],
  ])('draw 8/%i: the exact search may answer in the narrow region, so the pass needs no guard', (d, want) => {
    // Without that offer (only the wide region's answer), 8/39 and 8/45 end on the guard and 8/45 and 8/61 one atom worse.
    const r = refineSync(inputOf(8, d))
    expect(key5(r.finalKey)).toEqual(want)
    expect(r.guard).toBe(0)
  }, 120_000)

  it.each([
    [17, [0, 0, 0, 22, 10]],
    [31, [0, 0, 0, 16, 8]],
  ])('draw 8/%i: the rule holds in every phase, over one region graph per cluster', (d, want) => {
    // 8/17 ends one atom worse with the rule off in the descent, or with a strict receiver in the exact search; 8/31
    // keeps its first map (0,0,0,23,5) when the exact search builds a region graph of its own instead of the cluster's.
    const r = refineSync(inputOf(8, d))
    expect(key5(r.finalKey)).toEqual(want)
    expect(r.guard).toBe(0)
  }, 120_000)

  it('the whole-map guard: under the old rule 8/38 ends worse, and the guard puts the first map back', () => {
    // The product never turns these rules off; the switches exist so the guard has a case where it must fire.
    const input = inputOf(8, 38)
    const old = { noSplit: false, escalate: false }
    const r = refineSync(input, old)
    expect(r.guard).toBe(1)
    expect(key5(r.firstKey)).toEqual([0, 2, 10, 11, 4])
    expect(key5(r.finalKey)).toEqual(key5(r.firstKey))
    expect(r.moves).toEqual(firstRepair(input, old).moves)
  }, 120_000)

  it('the first stage alone is the first map the pass starts from', () => {
    const input = inputOf(8, 38)
    const f = firstRepair(input)
    expect(f.firstSteps).toBeLessThanOrEqual(FIRST_STEPS)
    expect(key5(f.finalKey)).toEqual(key5(refineSync(input).firstKey))
  }, 120_000)

  it('the first stage alone, as group.ts runs it, is cut on no draw: 8/147, the longest, runs its 8,623 steps', () => {
    // The cap holds the worst first stage the code allows to 300 ms on low-end hardware: 8/147 ran 8,623 steps in 60.8 ms
    // on the Windows runner, so 100 ms (300 ms over 3) allows 14,182. Every draw of this tree stays under it (ls11-design.md).
    const input = inputOf(8, 147)
    const f = firstRepair(input, { cap: BUILDING_FILES_MAX, rmin: Math.ceil(input.files.length / 180) })
    expect(FIRST_STEPS).toBe(14_182)
    expect(f.firstSteps).toBe(8623)
  }, 120_000)

  // [draw, cap, steps run, first key, pass's final key, pass's evaluation steps]. 8/147 has nothing over the cap at the start, so its caps cut the
  // descent; 8/80 and 8/93 start with buildings over the cap, so theirs cut greedy, and 8/80's 500 cuts it in a later cluster.
  it.each<[number, number, number, number[], number[], number]>([
    [147, 200, 198, [0, 4, 25, 1, 1], [0, 3, 6, 22, 8], 408596],
    [147, 1000, 999, [0, 4, 13, 14, 6], [0, 3, 6, 22, 8], 408611],
    [147, 4000, 3999, [0, 3, 11, 16, 7], [0, 3, 6, 22, 8], 411452],
    [147, 8000, 7998, [0, 3, 6, 22, 8], [0, 3, 6, 22, 8], 411635],
    [80, 22, 22, [2, 3, 12, 0, 0], [0, 0, 0, 23, 11], 1174],
    [80, 100, 100, [2, 2, 7, 6, 3], [0, 0, 0, 23, 11], 1158],
    [80, 500, 500, [1, 1, 2, 19, 10], [0, 0, 0, 23, 11], 760],
    [93, 100, 99, [1, 4, 29, 3, 1], [0, 3, 13, 34, 11], 2974],
  ])('a first stage cut on 8/%i at %i steps stops there with the best map so far, a valid grouping with dominance 0', (d, c, steps, first, last, ls) => {
    const { snap, bounds } = drawOf(8, d)
    const input = inputOf(8, d)
    const f = firstRepair(input, { firstCap: c })
    // The stage never runs past its cap: it stops before an evaluation that would pass it, so the count is exact.
    expect(f.firstSteps).toBeLessThanOrEqual(c)
    expect(f.firstSteps).toBe(steps)
    // The best found so far: each move greedy or the descent took is kept, and the map is no worse than where the stage
    // started (a cap of 0 runs nothing).
    const start = firstRepair(input, { firstCap: 0 })
    expect(start.firstSteps).toBe(0)
    expect(start.moves).toEqual([])
    expect(key5(f.finalKey)).toEqual(first)
    expect(keyAtMost(f.finalKey, start.finalKey)).toBe(true)
    // The cut map is a valid grouping: every file in exactly one building, no named part buried. (A cut inside greedy may
    // leave a building over the cap: that is the best map so far, and the post-pass goes on from it.)
    const g: Grouping = groupProject(snap, bounds, { capMoves: f.moves })
    const all = g.buildings.flatMap((b) => b.members)
    expect(all.length).toBe(snap.files.length)
    expect(new Set(all).size).toBe(snap.files.length)
    expect(buried(g)).toEqual([])
    // The full pass starts from that same cut map and goes on to a map with every plain building at the cap.
    const r = refineSync(input, { firstCap: c })
    expect(r.firstKey).toEqual(f.finalKey)
    expect(r.firstSteps).toBe(f.firstSteps)
    expect(r.splitIllegal).toBe(0)
    expect(r.guard).toBe(0)
    expect(key5(r.finalKey)).toEqual(last)
    // A cluster reached after the cut scores its first map afresh before its kicks (one evaluation), and the steps pin it.
    expect(r.lsSteps).toBe(ls)
    const gr = groupProject(snap, bounds, { capMoves: r.moves })
    expect(buried(gr)).toEqual([])
    expect(Math.max(...gr.buildings.filter((b) => b.growth?.start !== 'process' && b.growth?.start !== 'service').map((b) => b.members.length))).toBeLessThanOrEqual(BUILDING_FILES_MAX)
  }, 300_000)
})
