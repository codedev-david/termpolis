// HOLD-C R8 diagnostic (wip only, never merged): compiles the world worldAcceptance.test.ts compiles, captures the
// input compile hands groupProject, then regroups that input with the building cap at every value from "no cap"
// down to the default, printing the uncapped clusters and each cap merge in order, so a base and a head can be
// compared step by step. groupProject is deterministic and the cap loop stops early at a higher cap, so the run at
// cap N is the run at cap N+1 plus one merge.
import { readdirSync } from 'fs'
import { readFile } from 'fs/promises'
import { resolve } from 'path'
import { expect, it, vi } from 'vitest'
import { _resetCodeGraphForTests, buildCodeGraph, graphSnapshot } from '../../src/main/codeGraph'
import type { GroupBuilding } from '../../src/main/world/group'
import * as group from '../../src/main/world/group'

const calls: unknown[][] = []
vi.mock('../../src/main/world/group', async (importOriginal) => {
  const m = await importOriginal<typeof import('../../src/main/world/group')>()
  return {
    ...m,
    groupProject: (...a: Parameters<typeof m.groupProject>) => {
      calls.push(a)
      return m.groupProject(...a)
    }
  }
})

const REPO = resolve(__dirname, '../..').replace(/\\/g, '/')
const KEY = 'lumopolis-acceptance'

function srcFiles(): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = `${dir}/${e.name}`
      if (e.isDirectory()) {
        if (e.name !== 'node_modules') walk(p)
      } else out.push(p)
    }
  }
  walk(`${REPO}/src`)
  return out.sort()
}

const keyOf = (b: GroupBuilding): string => [...b.members].sort().join('|')
const label = (b: GroupBuilding): string => `${[...b.members].sort()[0]}(${b.members.length})`

it('prints the uncapped clusters and every cap merge of the acceptance world', async () => {
  const { compileWorld } = await import('../../src/main/world/compile')
  _resetCodeGraphForTests()
  await buildCodeGraph({ listFiles: async () => srcFiles(), readFile: (f) => readFile(f, 'utf8') }, KEY)
  const snap = graphSnapshot(KEY, REPO)
  await compileWorld(
    { snap, projectKey: KEY, head: { head: '', dirty: false }, previous: null },
    {
      readFile: async (p) => {
        try {
          return await readFile(p, 'utf8')
        } catch {
          return null
        }
      },
      glob: async () => [],
      label: { llm: null, cache: { get: async () => null, set: async () => undefined }, excerpt: async () => '' },
      now: () => 0
    }
  )
  _resetCodeGraphForTests()
  // compile's grouping call: the one with boundaries (firstMap passes none), else the last.
  const full = calls.filter((c) => Array.isArray(c[1]) && (c[1] as unknown[]).length > 0)
  const args = (full.length > 0 ? full[full.length - 1] : calls[calls.length - 1]) as Parameters<typeof group.groupProject>
  console.log(`STEP-DIAG calls ${calls.length}, with boundaries ${full.length}, files ${args[0].files.length}`)
  const real = (await vi.importActual<typeof import('../../src/main/world/group')>('../../src/main/world/group')).groupProject
  const at = (n: number): GroupBuilding[] => real(args[0], args[1], { maxBuildings: n }).buildings
  const uncapped = at(1_000_000)
  console.log(`STEP-DIAG uncapped ${uncapped.length}`)
  for (const b of [...uncapped].sort((a, z) => (keyOf(a) < keyOf(z) ? -1 : 1)))
    console.log('STEP-DIAG cluster ' + JSON.stringify({ d: b.districtId, g: b.growth?.start, m: [...b.members].sort() }))
  let prev = uncapped
  for (let n = uncapped.length - 1; n >= group.DEFAULT_MAX_BUILDINGS; n--) {
    const cur = at(n)
    const was = new Set(prev.map(keyOf))
    const now = new Set(cur.map(keyOf))
    const gone = prev.filter((b) => !now.has(keyOf(b)))
    const made = cur.filter((b) => !was.has(keyOf(b)))
    console.log(`STEP-DIAG merge cap=${n} ${gone.map(label).join(' + ')} -> ${made.map(label).join(' ; ')}`)
    prev = cur
  }
  for (const b of prev) console.log('STEP-DIAG final ' + JSON.stringify({ id: b.id, name: b.name, growth: b.growth, m: [...b.members].sort() }))
  expect(prev.length).toBeLessThanOrEqual(group.DEFAULT_MAX_BUILDINGS)
}, 600_000)
