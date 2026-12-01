// HOLD-C R8 diagnostic (wip only, never merged): the world worldAcceptance.test.ts compiles for this repository's src/, built the same
// way, with every building's members and growth printed between markers, so the base's and the head's grouping can be compared.
import { readdirSync } from 'fs'
import { readFile } from 'fs/promises'
import { resolve } from 'path'
import { expect, it } from 'vitest'
import { _resetCodeGraphForTests, buildCodeGraph, graphSnapshot } from '../../src/main/codeGraph'
import { compileWorld } from '../../src/main/world/compile'

const REPO = resolve(__dirname, '../..').replace(/\/g, '/')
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

it('prints every building of the acceptance world with its members and growth', async () => {
  _resetCodeGraphForTests()
  await buildCodeGraph({ listFiles: async () => srcFiles(), readFile: (f) => readFile(f, 'utf8') }, KEY)
  const snap = graphSnapshot(KEY, REPO)
  const world = await compileWorld(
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
  const dump = world.buildings.map((b) => ({ id: b.id, name: b.name, districtId: b.districtId, growth: b.growth, members: b.members }))
  console.log('WORLD-DIAG-BEGIN')
  for (const d of dump) console.log('WORLD-DIAG ' + JSON.stringify(d))
  console.log('WORLD-DIAG-END')
  expect(dump.length).toBeGreaterThan(0)
}, 300_000)
