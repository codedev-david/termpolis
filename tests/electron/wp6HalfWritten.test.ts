// WP6 evidence only (not for merge): a graph file left half-written by two saves racing on one temp
// file loads as a failure at this base: no throw, no symbols from that file, other graphs unharmed.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { initCodeGraph, buildCodeGraph, codeGraphStats, codeSymbols, ALL_REPOS, _resetCodeGraphForTests } from '../../src/main/codeGraph'
import { projectKeyOf } from '../../src/main/projectKey'

let dir: string
const keyA = projectKeyOf('/repos/alpha')!
const keyB = projectKeyOf('/repos/beta')!
const src = (n: string): string => `export function ${n}() { return 1 }\n`

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-half-'))
  _resetCodeGraphForTests()
})
afterEach(() => {
  _resetCodeGraphForTests()
  fs.rmSync(dir, { recursive: true, force: true })
})

const graphFiles = (): string[] => fs.readdirSync(dir).filter((n) => /^code-graph-.+\.json$/.test(n))

/** Saves A (big, then small) and B; returns A's file and both of A's serialisations. */
async function saved(): Promise<{ fileA: string; big: Buffer; small: Buffer }> {
  initCodeGraph(dir)
  await buildCodeGraph({ listFiles: async () => ['/repos/alpha/a.ts', '/repos/alpha/b.ts'], readFile: async (f) => src(f.endsWith('a.ts') ? 'alpha' : 'alphaTwo') }, keyA)
  const before = new Set(graphFiles())
  expect(before.size).toBe(1)
  const fileA = path.join(dir, [...before][0])
  const big = fs.readFileSync(fileA)
  await buildCodeGraph({ listFiles: async () => ['/repos/alpha/a.ts'], readFile: async () => src('alpha') }, keyA)
  const small = fs.readFileSync(fileA)
  await buildCodeGraph({ listFiles: async () => ['/repos/beta/b.ts'], readFile: async () => src('beta') }, keyB)
  expect(graphFiles()).toHaveLength(2)
  expect(small.length).toBeLessThan(big.length)
  return { fileA, big, small }
}

describe('pin: a half-written graph file loads as a failure', () => {
  const cases: Array<[string, (s: { big: Buffer; small: Buffer }) => Buffer]> = [
    ['cut at half its bytes', ({ small }) => small.subarray(0, Math.floor(small.length / 2))],
    ['cut one byte short', ({ small }) => small.subarray(0, small.length - 1)],
    ['a whole save followed by the tail of a longer one (two writers on one temp file)', ({ big, small }) => Buffer.concat([small, big.subarray(small.length)])],
    ['empty', () => Buffer.alloc(0)],
  ]
  it.each(cases)('%s: no throw, nothing from that file, the other graph loads', async (_name, make) => {
    const s = await saved()
    fs.writeFileSync(s.fileA, make(s))
    _resetCodeGraphForTests()
    expect(() => initCodeGraph(dir)).not.toThrow()
    expect(codeGraphStats(keyA).symbols).toBe(0)
    expect(codeSymbols('alpha', 50, keyA)).toEqual([])
    expect(codeSymbols('', 100, ALL_REPOS).map((x) => x.name)).toEqual(['beta'])
  })
})
