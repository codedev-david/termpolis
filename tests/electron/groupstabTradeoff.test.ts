// GROUPSTAB (LEAD ruling 2026-12-09, option b): a RECORD of a known trade-off, not a goal. On DSN's tree (abad7f321,
// tests/fixtures/world/groupstab/dsnTree.json) the building cap (60) leaves six protected leads buried whatever the merge
// order, and the near-tied shortfalls decide which six. Two import edges (annotations.ts -> keyedLock, idMigration) tip the
// choice: with them the first repair leaves worldAdoption's lead buried; without them it leaves the code graph's, and
// codeGraph.ts lands in a 23-file building named 'layout'. Every local change to the merge rule tried (7) fixed this tree
// and raised burials on the ls11 draw corpus (5 -> 9..345, bar draw 8/91 among them), so the choice stays as it is until
// GROUPSTAB-2 (post-2.0-followups.md). If this test or worldAcceptance's dominance/naming tests change, measure with
// tests/manual/groupStability.test.ts first; if the cause is this mechanism, escalate to the lead rather than editing
// group.ts, this record, or annotations.ts's imports.
import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { BUILDING_FILES_MAX, groupProject, type Grouping } from '../../src/main/world/group'
import { firstRepair } from '../../src/main/world/refine'
import type { GraphSnapshot } from '../../src/main/codeGraph'
import type { Boundary } from '../../src/main/world/detectors'
import { buried } from './ls11Draws'

interface DsnTree { files: string[]; fileImports: Record<string, string[]>; bounds: Boundary[] }
const tree = JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'world', 'groupstab', 'dsnTree.json'), 'utf8')) as DsnTree
const EDGES = ['./keyedLock', './idMigration']
const FROM = 'src/main/world/annotations.ts'

function group(withEdges: boolean): Grouping {
  const fileImports = { ...tree.fileImports }
  if (!withEdges) fileImports[FROM] = fileImports[FROM].filter((s) => !EDGES.includes(s))
  const snap: GraphSnapshot = { root: '', files: tree.files, symbols: [], callEdges: [], fileImports }
  return groupProject(snap, tree.bounds)
}
const home = (g: Grouping, f: string): [string, string, number] => {
  const b = g.buildings.find((x) => x.members.includes(f))
  if (!b) throw new Error(`${f} has no building`)
  return [b.id, b.name, b.members.length]
}
/** The protected anchors the first repair could not unbury (rmin as groupProject passes it). */
const leftBuried = (g: Grouping): string[] => {
  const input = (g.cap as NonNullable<Grouping['cap']>).input
  const r = firstRepair(input, { cap: BUILDING_FILES_MAX, rmin: Math.ceil(input.files.length / 180) })
  expect(r.moves).toEqual(g.cap?.moves)
  return r.bad
}

describe('GROUPSTAB forced-burial trade-off on the DSN tree (a record, not a goal)', () => {
  it('pins the fixture: the two edges are present', () => {
    expect(tree.files.length).toBe(834)
    for (const e of EDGES) expect(tree.fileImports[FROM]).toContain(e)
  })

  it('with the two edges: codeGraph.ts heads its own building and worldAdoption is the lead left buried', () => {
    const g = group(true)
    expect(home(g, 'src/main/codeGraph.ts')).toEqual(['b-src-main--codegraph', 'codeGraph', 19])
    expect(buried(g)).toEqual([])
    const bad = leftBuried(g)
    expect(bad).toHaveLength(6)
    expect(bad).toContain('src/main/world/worldAdoption.ts')
    expect(bad).not.toContain('src/main/codeFileFilter.ts')
  })

  it('without them: the code lead is the one left buried and codeGraph.ts sits in "layout" (7 of 23 its own)', () => {
    const g = group(false)
    expect(home(g, 'src/main/codeGraph.ts')).toEqual(['b-src-main--layout', 'layout', 23])
    expect(buried(g)).toEqual(['src/main/codeGraph.ts'])
    const bad = leftBuried(g)
    expect(bad).toHaveLength(6)
    expect(bad).toContain('src/main/codeFileFilter.ts')
    expect(bad).not.toContain('src/main/world/worldAdoption.ts')
  })
})
