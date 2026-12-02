// ls11 stability bar (ledger :1359-1361) on this repository's own tree: on the five draws where main's GC3 map buries a
// named part, the first map and the post-pass both bury none, keep every plain building at 32 files or fewer, and keep 60
// buildings or fewer. The three premise draws remove a fixed building or bury a part inside one, which plain moves cannot help: they
// are pinned as premise (ls11-design.md, section 5).
import { describe, expect, it } from 'vitest'
import { BUILDING_FILES_MAX, groupProject, type Grouping } from '../../src/main/world/group'
import { refineSync } from '../../src/main/world/refine'
import { buried, drawOf, fullSnap, premise, tree } from './ls11Draws'

const plainMax = (g: Grouping): number =>
  Math.max(0, ...g.buildings.filter((b) => b.growth?.start !== 'process' && b.growth?.start !== 'service').map((b) => b.members.length))

const stages = (d: number): { first: Grouping; refined: Grouping } => {
  const { snap, bounds } = drawOf(8, d)
  const first = groupProject(snap, bounds)
  const cap = first.cap
  if (!cap) throw new Error(`draw 8/${d} has nothing to repair`)
  const refined = groupProject(snap, bounds, { capMoves: refineSync(cap.input).moves })
  return { first, refined }
}

describe('ls11 stability bar (ls11Bar)', () => {
  it.each([64, 80, 91, 130, 163])('draw 8/%i: dominance 0, at most 32 files and 60 buildings, first map and pass', (d) => {
    const { first, refined } = stages(d)
    for (const g of [first, refined]) {
      expect(buried(g)).toEqual([])
      expect(plainMax(g)).toBeLessThanOrEqual(BUILDING_FILES_MAX)
      expect(g.buildings.length).toBeLessThanOrEqual(60)
    }
    expect(first.cap?.refined).toBe(false)
    expect(refined.cap?.refined).toBe(true)
  }, 120_000)

  it.each([55, 99, 119])('draw 8/%i is a premise draw (it removes a fixed building, or the part it buries sits in one)', (d) => {
    const full = groupProject(fullSnap(), tree.bounds)
    const { first, refined } = stages(d)
    expect(premise(full, first)).toBe(true)
    expect(premise(full, refined)).toBe(true)
  }, 120_000)

  it('the full tree: dominance 0 and the caps hold', () => {
    const g = groupProject(fullSnap(), tree.bounds)
    expect(buried(g)).toEqual([])
    expect(plainMax(g)).toBeLessThanOrEqual(BUILDING_FILES_MAX)
    expect(g.buildings.length).toBeLessThanOrEqual(60)
  }, 120_000)
})
