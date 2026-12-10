// @vitest-environment node
// MANUAL measurement (GROUP_METRIC=1), GROUPSTAB: how often removing one or two import specs makes groupProject bury
// one of the nine named parts (ls11Draws OWN/buried) that the unperturbed tree keeps. Trial t removes 1 + (t % 2) specs,
// each picked by a seeded LCG (seed 12345), so a run is reproducible. Measured 2026-12-09 at main 462fef740, 300 trials:
// ls11 tree 0/300; DSN tree (abad7f321) 6/300 (5 mcpGateway, 1 codeGraph). Run it first whenever worldAcceptance's
// dominance or naming tests go red (escalation rule, LEAD 2026-12-09):
//   GROUP_METRIC=1 npx vitest run tests/manual/groupStability.test.ts --retry=0
// Options: GROUP_METRIC_TREE=ls11|dsn|both (default both), GROUP_METRIC_TRIALS (default 300). The report is printed and
// written to GROUP_METRIC_OUT (default <os tmpdir>/groupStability.txt), since the runner can hold back a passing test's log.
import { appendFileSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { beforeAll, describe, expect, it } from 'vitest'
import type { GraphSnapshot } from '../../src/main/codeGraph'
import type { Boundary } from '../../src/main/world/detectors'
import { groupProject } from '../../src/main/world/group'
import { buried, tree as ls11Tree } from '../electron/ls11Draws'

const run = process.env.GROUP_METRIC === '1' ? describe : describe.skip
const TRIALS = Number(process.env.GROUP_METRIC_TRIALS ?? 300)
const which = process.env.GROUP_METRIC_TREE ?? 'both'
const OUT = process.env.GROUP_METRIC_OUT ?? join(tmpdir(), 'groupStability.txt')
const report = (line: string): void => {
  process.stdout.write(`[groupStability] ${line}\n`)
  appendFileSync(OUT, `${line}\n`)
}

interface Tree { files: string[]; fileImports: Record<string, string[]>; bounds: Boundary[] }
const load = (name: string): Tree =>
  name === 'ls11' ? ls11Tree : JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'world', 'groupstab', 'dsnTree.json'), 'utf8'))

function measure(t: Tree): { base: string[]; hits: Array<[number, string[]]> } {
  const snapOf = (fileImports: Record<string, string[]>): GraphSnapshot => ({ root: '', files: t.files, symbols: [], callEdges: [], fileImports })
  const base = buried(groupProject(snapOf(t.fileImports), t.bounds))
  const keys = Object.keys(t.fileImports).filter((k) => t.fileImports[k].length)
  let a = 12345
  const rnd = (): number => {
    a = (a * 1103515245 + 12345) >>> 0
    return a / 4294967296
  }
  const hits: Array<[number, string[]]> = []
  for (let trial = 0; trial < TRIALS; trial++) {
    const fi = { ...t.fileImports }
    for (let e = 0; e < 1 + (trial % 2); e++) {
      const k = keys[Math.floor(rnd() * keys.length)]
      const l = fi[k].slice()
      l.splice(Math.floor(rnd() * l.length), 1)
      fi[k] = l
    }
    const fresh = buried(groupProject(snapOf(fi), t.bounds)).filter((p) => !base.includes(p))
    if (fresh.length) hits.push([trial, fresh])
  }
  return { base, hits }
}

run('grouping stability under one or two removed imports (manual metric)', () => {
  beforeAll(() => writeFileSync(OUT, `groupStability ${new Date().toISOString()} trials=${TRIALS}\n`))
  for (const name of ['ls11', 'dsn']) {
    it.runIf(which === 'both' || which === name)(`${name} tree`, () => {
      const { base, hits } = measure(load(name))
      for (const [trial, parts] of hits) report(`${name} trial ${trial}: ${JSON.stringify(parts)}`)
      report(`${name}: base buried ${JSON.stringify(base)}; new burials in ${hits.length}/${TRIALS} trials`)
      expect(hits.length).toBeGreaterThanOrEqual(0)
    }, 600_000)
  }
})
