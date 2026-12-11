// The e2e post-pass fixtures (e2e/helpers/regroupFixtures.ts) keep their outcome on the real compile and solver: the
// first map's cap repair as worldHost saves it, then the pass at the host's own cap, floor and step limit
// (worldHost.ts startRefine). One regroups (world-regroup.spec.ts, world-visual.spec.ts 3c); one finds the first map's
// own moves, so the host marks it refined and pushes nothing (applyRefine sameMoves, world-visual.spec.ts 3d). Either
// one changing here means its e2e would check nothing, so it fails here first, saying which.
import { describe, expect, it } from 'vitest'
import { snapshotFromFiles } from '../../src/main/world/fileSnapshot'
import { compileWorldStaged } from '../../src/main/world/compile'
import { refineSteps, type CapMove } from '../../src/main/world/refine'
import { BUILDING_FILES_MAX } from '../../src/main/world/group'
import { REFINE_TOTAL_STEPS } from '../../src/main/world/worldHost'
import { regroupFiles, sameMovesFiles } from '../../e2e/helpers/regroupFixtures'

/** The first map's cap moves and the pass's, for a project of `files` (null: nothing to repair, so no pass is owed). */
async function capOutcome(files: Record<string, string>): Promise<{ first: CapMove[]; pass: CapMove[] } | null> {
  const root = '/fixture'
  const read = async (p: string): Promise<string | null> => files[p.slice(root.length + 1)] ?? null
  const snap = await snapshotFromFiles(root, { listFiles: async () => Object.keys(files).sort(), read })
  const out = await compileWorldStaged(
    { snap, projectKey: 'fixture', head: { head: 'h', dirty: false }, previous: null },
    { readFile: read, readSource: read, glob: async () => [], now: () => 0, label: { llm: null, cache: { get: async () => null, set: async () => undefined }, excerpt: async () => '' } }
  )
  const cap = out.cache?.grouping?.cap
  if (!cap) return null
  expect(cap.refined, 'a first map is never marked refined').toBe(false)
  const gen = refineSteps(cap.input, { cap: BUILDING_FILES_MAX, rmin: Math.ceil(cap.input.files.length / 180), total: REFINE_TOTAL_STEPS })
  for (;;) {
    const r = gen.next()
    if (r.done === true) return { first: cap.moves, pass: r.value.moves }
  }
}

describe('ls11 e2e fixtures', () => {
  it('regroupFiles: the pass finds other moves than the first map, so a regrouped world is pushed', async () => {
    const o = await capOutcome(regroupFiles())
    expect(o, 'regroupFiles has nothing to repair: no pass runs').not.toBeNull()
    expect(o!.pass, 'regroupFiles: the pass finds the first map\'s own moves, so nothing is pushed').not.toEqual(o!.first)
  })

  it('sameMovesFiles: the pass finds exactly the first map\'s moves, so the host pushes nothing', async () => {
    const o = await capOutcome(sameMovesFiles())
    expect(o, 'sameMovesFiles has nothing to repair: no pass runs').not.toBeNull()
    expect(o!.first.length, 'sameMovesFiles: the first map moves nothing, so the pass has nothing to judge').toBeGreaterThan(0)
    expect(o!.pass, 'sameMovesFiles: the pass finds other moves, so a regrouped world would be pushed').toEqual(o!.first)
  })
})
