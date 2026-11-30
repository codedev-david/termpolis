// WP6 fix round 4, W4-4: what a saved graph is, is decided before any record of it is taken in. A graph of another
// format, or one holding any record a build never writes (an id seen before, a kind outside the known set, a line range
// that starts before line 1 or ends before it starts), was not written by this code: nothing is built from it, no
// record picked out of it, and the project has no graph (the world lists the folder). Each test reads what the code
// tools answer from once the load has settled (an empty listing builds nothing and replaces nothing, so it only waits
// for the load), and uses no call newer than the load it tests, so each fails on a load that inserts first.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  initCodeGraph,
  buildCodeGraph,
  codeSymbols,
  codeCallers,
  codeGraphStats,
  graphKeyForRoot,
  CODE_GRAPH_VERSION,
  _resetCodeGraphForTests,
} from '../../src/main/codeGraph'

let base = ''
let dir = ''
let proj = ''
let file = ''
let key = ''
beforeEach(() => {
  _resetCodeGraphForTests()
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cg-guards-')))
  dir = path.join(base, 'graphs')
  proj = path.join(base, 'proj')
  fs.mkdirSync(dir)
  fs.mkdirSync(proj)
  file = path.join(proj, 'in.ts')
  fs.writeFileSync(file, 'export function inside() { return helper() }\nexport function helper() { return 1 }\n')
  key = graphKeyForRoot(proj)
})
afterEach(() => {
  _resetCodeGraphForTests()
  fs.rmSync(base, { recursive: true, force: true })
})

/** A saved symbol record as a build writes one. */
const rec = (name: string, line: number, over: Record<string, unknown> = {}) =>
  ({ id: `${file}#${name}@${line}`, name, kind: 'function', file, startLine: line, endLine: line, lang: 'typescript', refs: [], ...over })

/** Saves `graph` as the project's, loads it, and lets the load settle. */
async function load(graph: unknown): Promise<void> {
  fs.writeFileSync(path.join(dir, `code-graph-${key}.json`), JSON.stringify(graph))
  initCodeGraph(dir)
  await buildCodeGraph({ listFiles: async () => [], readFile: async () => '' }, key)
}
/** What the code tools have of the project. */
const held = () => ({ names: codeSymbols('', 50, key).map((s) => s.name), callers: codeCallers('helper', key), stats: codeGraphStats(key) })
const NOTHING = { names: [], callers: [], stats: { files: 0, symbols: 0, edges: 0 } }
/** Loads, one at a time, this format's graph of a caller, its callee and `odd`, and gives what each left the code tools. */
async function eachWith(odd: Record<string, Record<string, unknown>>): Promise<Record<string, ReturnType<typeof held>>> {
  const out: Record<string, ReturnType<typeof held>> = {}
  for (const [name, r] of Object.entries(odd)) {
    await load({ version: CODE_GRAPH_VERSION, symbols: [rec('inside', 1, { refs: ['helper'] }), rec('helper', 2), r], imports: [] })
    out[name] = held()
  }
  return out
}
const nothingFor = (names: string[]) => Object.fromEntries(names.map((n) => [n, NOTHING]))

describe('W4-4: a saved graph is judged before anything of it is taken in', () => {
  it('control: the same graph with only records a build writes loads whole', async () => {
    expect(await eachWith({ ok: rec('fine', 3), oneLine: rec('span', 4, { endLine: 4 }), method: rec('m', 5, { kind: 'method', endLine: 8 }) })).toEqual({
      ok: { names: ['inside', 'helper', 'fine'], callers: [expect.objectContaining({ name: 'inside' })], stats: { files: 1, symbols: 3, edges: 1 } },
      oneLine: { names: ['inside', 'helper', 'span'], callers: [expect.objectContaining({ name: 'inside' })], stats: { files: 1, symbols: 3, edges: 1 } },
      method: { names: ['inside', 'helper', 'm'], callers: [expect.objectContaining({ name: 'inside' })], stats: { files: 1, symbols: 3, edges: 1 } },
    })
  })

  it('a graph of a newer format inserts no record and rebuilds no edge', async () => {
    await load({ version: CODE_GRAPH_VERSION + 1, symbols: [rec('inside', 1, { refs: ['helper'] }), rec('helper', 2)], imports: [[file, ['./b']]] })
    expect(held()).toEqual(NOTHING)
  })

  it('a graph holding two records of one id builds nothing', async () => {
    // Well formed but for the id taken (the same name and line give the same id), so the id alone rejects it.
    await load({ version: CODE_GRAPH_VERSION, symbols: [rec('inside', 1, { refs: ['helper'] }), rec('helper', 2), rec('helper', 2, { endLine: 9 })], imports: [] })
    expect(held()).toEqual(NOTHING)
  })

  it('a graph holding a record of a kind no build gives builds nothing', async () => {
    // `toString` is a name every object has: a kind looked up with `in` would take it.
    expect(await eachWith({ widget: rec('widget', 3, { kind: 'widget' }), proto: rec('proto', 3, { kind: 'toString' }) }))
      .toEqual(nothingFor(['widget', 'proto']))
  })

  it('a graph holding a record that starts before line 1 builds nothing', async () => {
    expect(await eachWith({ zero: rec('zero', 0), minus: rec('minus', -3) })).toEqual(nothingFor(['zero', 'minus']))
  })

  it('a graph holding a record that ends before it starts builds nothing', async () => {
    expect(await eachWith({ backwards: rec('backwards', 5, { endLine: 4 }) })).toEqual(nothingFor(['backwards']))
  })
})
