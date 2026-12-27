// Launch speed (1.64.5): the persisted code graphs (David's: 20 files, 26 MB, 162,745 symbols, ~960 ms to load) were
// read and indexed in whenReady between creating the window and letting its page load, so the window sat blank
// for that long. At launch, initCodeGraph now only lists them; they load one file per turn after the first frame
// (loadCodeGraphInBackground), and any use of the graph before that reads the rest first, synchronously, so no query,
// build or save ever sees a half-listed or doubled graph. On the 2.0 line a read graph is then confined to its folder
// before queries answer from it (WP6), so each test waits for that (codeGraphReady) as every load test here does.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  initCodeGraph,
  buildCodeGraph,
  codeSymbols,
  codeGraphStats,
  codeGraphReady,
  fileSymbols,
  graphKeyForRoot,
  loadCodeGraphInBackground,
  codeGraphFilesPending,
  CODE_GRAPH_VERSION,
  ALL_REPOS,
  _resetCodeGraphForTests,
} from '../../src/main/codeGraph'

let base = ''
let dir = ''
const LAUNCH = { defer: true } // how index.ts calls it at launch
interface Repo { root: string; file: string; key: string }
let a: Repo
let b: Repo

/** A project folder holding one source file, with what a build of it saves: `name` calls `shared`. */
function repo(folder: string, name: string): Repo {
  const root = path.join(base, folder)
  fs.mkdirSync(root)
  const file = path.join(root, `${folder}.ts`)
  fs.writeFileSync(file, `export function ${name}() { return shared() }\nexport function shared() { return 1 }\n`)
  const key = graphKeyForRoot(root)
  const rec = (n: string, line: number, refs: string[] = []) =>
    ({ id: `${file}#${n}@${line}`, name: n, kind: 'function', file, startLine: line, endLine: line, lang: 'typescript', refs })
  const graph = { version: CODE_GRAPH_VERSION, root, symbols: [rec(name, 1, ['shared']), rec('shared', 2)], imports: [] }
  fs.writeFileSync(path.join(dir, `code-graph-${key}.json`), JSON.stringify(graph))
  return { root, file, key }
}

beforeEach(() => {
  _resetCodeGraphForTests()
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cg-lazy-')))
  dir = path.join(base, 'graphs')
  fs.mkdirSync(dir)
  a = repo('alpha', 'alpha')
  b = repo('beta', 'beta')
})
afterEach(() => {
  _resetCodeGraphForTests()
  try { fs.rmSync(base, { recursive: true, force: true }) } catch { /* ignore */ }
})

describe('code graph load after the first paint', () => {
  it('initCodeGraph only lists the persisted graphs; the first use of a project reads that one alone before answering', async () => {
    initCodeGraph(dir, LAUNCH)
    expect(codeGraphFilesPending()).toBe(2)
    codeGraphStats(a.key)
    expect(codeGraphFilesPending()).toBe(1) // the other is left for the background load: reading all of them is one long block
    await loadCodeGraphInBackground()
    expect(codeGraphFilesPending()).toBe(0)
    await codeGraphReady()
    expect(codeGraphStats(a.key).symbols).toBe(2)
    expect(codeGraphStats(b.key).symbols).toBe(2)
  })

  it('every way in reads first: the union stats, a file outline and a symbol search', async () => {
    for (const use of [
      () => codeGraphStats(ALL_REPOS),
      () => fileSymbols(b.file),
      () => codeSymbols('', 10, ALL_REPOS),
    ]) {
      initCodeGraph(dir, LAUNCH)
      expect(codeGraphFilesPending()).toBe(2)
      use()
      expect(codeGraphFilesPending()).toBe(0)
    }
    await codeGraphReady()
    expect(codeGraphStats(ALL_REPOS).symbols).toBe(4)
    expect(fileSymbols(b.file).map((s) => s.name).sort()).toEqual(['beta', 'shared'])
    expect(codeSymbols('', 10, ALL_REPOS).map((s) => s.name).sort()).toEqual(['alpha', 'beta', 'shared', 'shared'])
  })

  it('the background load reads one file per turn, never inside the call that starts it', async () => {
    initCodeGraph(dir, LAUNCH)
    const loading = loadCodeGraphInBackground()
    expect(codeGraphFilesPending()).toBe(2) // nothing read yet: the caller (the paint handler) returns at once
    await loading
    expect(codeGraphFilesPending()).toBe(0)
    await codeGraphReady()
    expect(codeGraphStats(ALL_REPOS)).toEqual({ files: 2, symbols: 4, edges: 2 })
  })

  /** `a`'s saved graph with 12,000 more symbols: taking in a big graph's records took half a second in one go. */
  function manySymbols(): void {
    const file = path.join(dir, `code-graph-${a.key}.json`)
    const graph = JSON.parse(fs.readFileSync(file, 'utf8')) as { symbols: Array<{ id: string; name: string; startLine: number }> }
    const [first] = graph.symbols
    for (let i = 10; i < 12_010; i++) graph.symbols.push({ ...first, id: `${a.file}#n${i}@${i}`, name: `n${i}`, startLine: i, endLine: i } as typeof first)
    fs.writeFileSync(file, JSON.stringify(graph))
  }

  it('the background load takes in a big graph a slice at a time, the event loop running between them', async () => {
    manySymbols()
    fs.rmSync(path.join(dir, `code-graph-${b.key}.json`))
    initCodeGraph(dir, LAUNCH)
    let turns = 0
    const count = (): void => { if (codeGraphFilesPending() === 1) { turns++; setImmediate(count) } }
    setImmediate(count)
    await loadCodeGraphInBackground()
    expect(turns).toBeGreaterThan(4)
    await codeGraphReady()
    expect(codeGraphStats(a.key).symbols).toBe(12_002)
  })

  it('a use of a graph half taken in reads it whole, and it is not doubled', async () => {
    manySymbols()
    initCodeGraph(dir, LAUNCH)
    const loading = loadCodeGraphInBackground()
    for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve))
    codeGraphStats(ALL_REPOS)
    expect(codeGraphFilesPending()).toBe(0)
    await loading
    await codeGraphReady()
    expect(codeGraphStats(ALL_REPOS).symbols).toBe(12_004)
    expect(codeSymbols('n500', 10_000, a.key).filter((s) => s.name === 'n500')).toHaveLength(1)
  })

  it('a build while the background load runs keeps the new graph and loads nothing twice', async () => {
    initCodeGraph(dir, LAUNCH)
    const loading = loadCodeGraphInBackground()
    await buildCodeGraph({ listFiles: async () => [a.file], readFile: async () => 'export function gamma() { return 3 }', root: a.root }, a.key)
    await loading
    await codeGraphReady()
    expect(codeSymbols('', 10, a.key).map((s) => s.name)).toEqual(['gamma'])
    expect(codeGraphStats(b.key).symbols).toBe(2)
  })

  it('a reload (Memory import) during a background load stops the old load; the new one is not doubled', async () => {
    initCodeGraph(dir, LAUNCH)
    const first = loadCodeGraphInBackground()
    initCodeGraph(dir, LAUNCH)
    const second = loadCodeGraphInBackground()
    await Promise.all([first, second])
    await codeGraphReady()
    expect(codeGraphStats(ALL_REPOS).symbols).toBe(4)
  })

  it('a corrupt or missing graph file is skipped, as before', async () => {
    fs.writeFileSync(path.join(dir, 'code-graph-aaaaaaaaaaaaaaaa.json'), '{ not json')
    initCodeGraph(dir, LAUNCH)
    fs.rmSync(path.join(dir, `code-graph-${b.key}.json`))
    await loadCodeGraphInBackground()
    expect(codeGraphFilesPending()).toBe(0)
    await codeGraphReady()
    expect(codeGraphStats(ALL_REPOS).symbols).toBe(2)
  })

  it('a reload without defer (a Memory import) reads every graph at once, as before', async () => {
    initCodeGraph(dir)
    expect(codeGraphFilesPending()).toBe(0)
    await codeGraphReady()
    expect(codeGraphStats(ALL_REPOS).symbols).toBe(4)
  })

  it('with no directory there is nothing to load', async () => {
    initCodeGraph(path.join(dir, 'missing'), LAUNCH)
    expect(codeGraphFilesPending()).toBe(0)
    await loadCodeGraphInBackground()
    expect(codeGraphStats().symbols).toBe(0)
  })
})
