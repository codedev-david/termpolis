import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  initCodeGraph,
  buildCodeGraph,
  codeSymbols,
  codeCallers,
  codeExplore,
  codeGraphStats,
  resolveToken,
  resolveCodeRefs,
  activeProjectKey,
  graphKeyForRoot,
  graphStale,
  graphSweeping,
  graphSnapshot,
  codeGraphSweepCounters,
  reindexPaths,
  CODE_GRAPH_VERSION,
  ALL_REPOS,
  _resetCodeGraphForTests,
} from '../../src/main/codeGraph'
import { projectKeyOf } from '../../src/main/projectKey'

let dir: string
const keyA = projectKeyOf('/repos/alpha')!
const keyB = projectKeyOf('/repos/beta')!

const aSrc = 'export function alpha() { return shared() }\nexport function shared() { return 1 }'
const bSrc = 'export function beta() { return shared() }\nexport function shared() { return 2 }'

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-perrepo-'))
  _resetCodeGraphForTests()
})
afterEach(() => {
  _resetCodeGraphForTests()
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
})

async function buildRepo(key: string, file: string, src: string): Promise<void> {
  await buildCodeGraph({ listFiles: async () => [file], readFile: async () => src }, key)
}

describe('per-repo code graph (C1)', () => {
  it('keeps two repos isolated — indexing B does not clobber A', async () => {
    await buildRepo(keyA, '/repos/alpha/a.ts', aSrc)
    await buildRepo(keyB, '/repos/beta/b.ts', bSrc)

    // A still has alpha even though B was indexed after it (no clobber).
    expect(codeSymbols('alpha', 50, keyA).map((s) => s.name)).toEqual(['alpha'])
    expect(codeSymbols('beta', 50, keyA)).toEqual([]) // A never had beta
    expect(codeSymbols('beta', 50, keyB).map((s) => s.name)).toEqual(['beta'])
    expect(codeSymbols('alpha', 50, keyB)).toEqual([]) // B never had alpha
  })

  it('scopes queries: active default, explicit key, and union', async () => {
    await buildRepo(keyA, '/repos/alpha/a.ts', aSrc)
    await buildRepo(keyB, '/repos/beta/b.ts', bSrc) // B built last → active

    expect(codeSymbols('beta').map((s) => s.name)).toEqual(['beta']) // active = B
    expect(codeSymbols('alpha', 50, keyA).map((s) => s.name)).toEqual(['alpha']) // explicit A
    const union = codeSymbols('', 100, ALL_REPOS).map((s) => s.name).sort()
    expect(union).toContain('alpha')
    expect(union).toContain('beta') // union spans both repos
  })

  it('does NOT wipe a non-empty repo graph when discovery returns empty (wipe-bug guard)', async () => {
    await buildRepo(keyA, '/repos/alpha/a.ts', aSrc)
    expect(codeGraphStats(keyA).symbols).toBe(2)

    // A transient non-git failure lists no files — must NOT clear the prior graph.
    const stats = await buildCodeGraph({ listFiles: async () => [], readFile: async () => '' }, keyA)
    expect(stats.symbols).toBe(2) // preserved
    expect(codeSymbols('alpha', 50, keyA).map((s) => s.name)).toEqual(['alpha'])
  })

  it('persists and reloads per-repo graphs independently', async () => {
    initCodeGraph(dir)
    await buildRepo(keyA, '/repos/alpha/a.ts', aSrc)
    await buildRepo(keyB, '/repos/beta/b.ts', bSrc)

    _resetCodeGraphForTests()
    initCodeGraph(dir) // reload from disk

    expect(codeGraphStats(keyA).symbols).toBe(2)
    expect(codeGraphStats(keyB).symbols).toBe(2)
    expect(codeCallers('shared', keyA).map((s) => s.name)).toEqual(['alpha']) // A's edges
    expect(codeCallers('shared', keyB).map((s) => s.name)).toEqual(['beta']) // B's edges — not clobbered
  })

  // WP6 fix round 2, W2-3 (P19/F09 upgrade): a graph saved before WP6 left an oversized file out and kept a file
  // linked out of the folder, and the world compiles from it. A saved graph without this format's version loads (the
  // code tools keep working) but is stale until a full build replaces it; a file edit alone never makes it current.
  it('W2-3: a graph saved before this format is stale until one full build, and a current one is not', async () => {
    const file = path.join(dir, `code-graph-${keyA}.json`)
    const old = { symbols: [{ id: '/repos/alpha/a.ts#alpha@1', name: 'alpha', kind: 'function', file: '/repos/alpha/a.ts', startLine: 1, endLine: 1, lang: 'typescript', refs: [] }], imports: [['/repos/alpha/a.ts', []], ['/repos/alpha/linked-out.ts', []]] }
    fs.writeFileSync(file, JSON.stringify(old))
    initCodeGraph(dir)
    expect(codeSymbols('alpha', 50, keyA).map((s) => s.name)).toEqual(['alpha'])
    expect(graphStale(keyA)).toBe(true)
    // An edit re-indexes one file: still the old graph, and still saved without the version.
    await reindexPaths(['/repos/alpha/a.ts'], async () => aSrc, keyA)
    expect(graphStale(keyA)).toBe(true)
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).version).toBeUndefined()
    _resetCodeGraphForTests()
    initCodeGraph(dir)
    expect(graphStale(keyA)).toBe(true)
    // A sweep that cannot list, or lists nothing over a kept graph, leaves it stale.
    await buildCodeGraph({ listFiles: async () => { throw new Error('gone') }, readFile: async () => '' }, keyA)
    expect(graphStale(keyA)).toBe(true)
    await buildCodeGraph({ listFiles: async () => [], readFile: async () => '' }, keyA)
    expect(graphStale(keyA)).toBe(true)
    // One full build: current, saved with the version, and current again once reloaded.
    await buildRepo(keyA, '/repos/alpha/a.ts', aSrc)
    expect(graphStale(keyA)).toBe(false)
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).version).toBe(CODE_GRAPH_VERSION)
    _resetCodeGraphForTests()
    initCodeGraph(dir)
    expect(graphStale(keyA)).toBe(false)
    expect(codeGraphStats(keyA).symbols).toBe(2)
    // Another version (an older or a newer format) is stale too; a project never saved is not.
    fs.writeFileSync(file, JSON.stringify({ ...old, version: CODE_GRAPH_VERSION - 1 }))
    initCodeGraph(dir)
    expect(graphStale(keyA)).toBe(true)
    expect(graphStale(keyB)).toBe(false)
  })

  // WP6 fix round 3, R3-1: a graph saved in an unknown or a newer format, or one whose payload has the wrong shape, is
  // stale before anything is built from it. Its well-formed records still serve the code tools, a snapshot of it never
  // throws, and one full build saves this format.
  it('R3-1: a graph of an unknown format or the wrong shape is stale before a snapshot is built from it, and a full build saves this format', async () => {
    const file = path.join(dir, `code-graph-${keyA}.json`)
    const good = { id: '/repos/alpha/a.ts#alpha@1', name: 'alpha', kind: 'function', file: '/repos/alpha/a.ts', startLine: 1, endLine: 1, lang: 'typescript', refs: [] }
    const cases: unknown[] = [
      { version: CODE_GRAPH_VERSION + 1, symbols: [good], imports: [['/repos/alpha/a.ts', { from: './b' }]] },
      { version: String(CODE_GRAPH_VERSION), symbols: [good], imports: [['/repos/alpha/a.ts', []]] },
      { version: CODE_GRAPH_VERSION, symbols: [good], imports: [['/repos/alpha/a.ts', { from: './b' }]] },
      { version: CODE_GRAPH_VERSION, symbols: [good], imports: [['/repos/alpha/a.ts', ['./b', 3]]] },
      { version: CODE_GRAPH_VERSION, symbols: [good], imports: [['/repos/alpha/a.ts', []], 'a.ts', null, [7, []]] },
      { version: CODE_GRAPH_VERSION, symbols: [good, { ...good, id: 'r', refs: 'shared' }], imports: [] },
      { version: CODE_GRAPH_VERSION, symbols: [good, { ...good, id: 'r', refs: ['shared', 4] }], imports: [] },
      { version: CODE_GRAPH_VERSION, symbols: [good, 7, null, { ...good, id: 'f', file: 9 }], imports: [] },
      { version: CODE_GRAPH_VERSION, symbols: [good, { ...good, id: 'l', startLine: '1' }, { ...good, id: 'e', endLine: null }], imports: [] },
      { version: CODE_GRAPH_VERSION, symbols: [good, { ...good, id: 7 }, { ...good, id: 'n', name: 7 }, { ...good, id: 'k', kind: 7 }, { ...good, id: 'g', lang: 7 }], imports: [] },
      { version: CODE_GRAPH_VERSION, symbols: { alpha: good }, imports: [] },
      { version: CODE_GRAPH_VERSION, symbols: [good], imports: { 'a.ts': [] } },
    ]
    for (const [i, c] of cases.entries()) {
      _resetCodeGraphForTests()
      fs.writeFileSync(file, JSON.stringify(c))
      initCodeGraph(dir)
      expect({ i, stale: graphStale(keyA) }).toEqual({ i, stale: true })
      const snap = graphSnapshot(keyA, '/repos/alpha', { structureOnly: true })
      for (const imps of Object.values(snap.fileImports)) expect(imps.every((s) => typeof s === 'string')).toBe(true)
      // The well-formed records are kept for the code tools; the rest are dropped.
      const names = codeSymbols('', 50, keyA).map((s) => s.name)
      expect({ i, names }).toEqual({ i, names: Array.isArray((c as { symbols: unknown }).symbols) ? ['alpha'] : [] })
    }
    // A line number JSON reads as Infinity (1e999) is not a line: the symbol is dropped and the graph stale.
    _resetCodeGraphForTests()
    fs.writeFileSync(file, JSON.stringify({ version: CODE_GRAPH_VERSION, symbols: [{ ...good, startLine: 0 }], imports: [] }).replace('"startLine":0', '"startLine":1e999'))
    initCodeGraph(dir)
    expect({ stale: graphStale(keyA), names: codeSymbols('', 50, keyA) }).toEqual({ stale: true, names: [] })
    // A well-formed graph of this format is current.
    _resetCodeGraphForTests()
    fs.writeFileSync(file, JSON.stringify({ version: CODE_GRAPH_VERSION, symbols: [good], imports: [['/repos/alpha/a.ts', ['./b']]] }))
    initCodeGraph(dir)
    expect(graphStale(keyA)).toBe(false)
    expect(graphSnapshot(keyA, '/repos/alpha', { structureOnly: true }).fileImports).toEqual({ 'a.ts': ['./b'] })
    // A newer graph of the wrong shape: one full build saves this format.
    _resetCodeGraphForTests()
    fs.writeFileSync(file, JSON.stringify(cases[0]))
    initCodeGraph(dir)
    await buildRepo(keyA, '/repos/alpha/a.ts', aSrc)
    expect(graphStale(keyA)).toBe(false)
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).version).toBe(CODE_GRAPH_VERSION)
  })

  // WP6 fix round 3, R3-2: a full build fills a new graph beside the one the code tools read, and swaps it in only once
  // complete, so a rebuild (the migration W2-3 starts) never leaves the code tools answering from a part-built graph.
  // An edit re-indexed while it runs is kept by the graph swapped in.
  it('R3-2: the code tools answer from the old graph until a full build is complete, and an edit made during it is kept', async () => {
    await buildRepo(keyA, '/repos/alpha/a.ts', aSrc)
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let reading!: () => void
    const started = new Promise<void>((r) => { reading = r })
    const next = 'export function alpha2() { return shared() }\nexport function shared() { return 3 }'
    // b.ts is listed but read after a.ts: an edit to it during the build is read again by the build, never doubled.
    const bNow = '\nexport function beta() { return 2 }'
    const readFile = async (f: string): Promise<string> => {
      if (f.endsWith('b.ts')) return bNow
      reading()
      await gate
      return next
    }
    const run = buildCodeGraph({ listFiles: async () => ['/repos/alpha/a.ts', '/repos/alpha/b.ts'], readFile }, keyA)
    await started
    expect(codeSymbols('alpha', 50, keyA).map((s) => s.name)).toEqual(['alpha'])
    expect(codeCallers('shared', keyA).map((s) => s.name)).toEqual(['alpha'])
    expect(codeGraphStats(keyA).symbols).toBe(2)
    expect(await reindexPaths(['/repos/alpha/c.ts'], async () => 'export function gamma() { return 1 }', keyA)).toBe(1)
    expect(codeSymbols('gamma', 50, keyA).map((s) => s.name)).toEqual(['gamma'])
    await reindexPaths(['/repos/alpha/b.ts'], async () => 'export function beta() { return 1 }', keyA)
    // An edit deleting a file during the build is kept too.
    await reindexPaths(['/repos/alpha/gone.ts'], async () => 'export function gone() { return 1 }', keyA)
    await reindexPaths(['/repos/alpha/gone.ts'], async () => { throw new Error('ENOENT') }, keyA)
    release()
    await run
    expect(codeSymbols('alpha', 50, keyA).map((s) => s.name)).toEqual(['alpha2'])
    expect(codeCallers('shared', keyA).map((s) => s.name)).toEqual(['alpha2'])
    expect(codeSymbols('gamma', 50, keyA).map((s) => s.name)).toEqual(['gamma'])
    expect(codeSymbols('gone', 50, keyA)).toEqual([])
    expect(codeSymbols('beta', 50, keyA).map((s) => [s.name, s.startLine])).toEqual([['beta', 2]])
    // Once the build has swapped its graph in, a later edit goes to that graph alone, counted once.
    expect(await reindexPaths(['/repos/alpha/d.ts'], async () => 'export function delta() { return 1 }', keyA)).toBe(1)
    expect(codeSymbols('delta', 50, keyA).map((s) => s.name)).toEqual(['delta'])
  })

  // WP6 fix round 3, R3-3 (F09): Explore reads a symbol's file only inside its project (confinedReader), so a legacy
  // graph that kept a path linked out of the folder gives no source for it, while a file in the project still does.
  it('R3-3: Explore gives no source for a graph path whose real file is outside the project, and the source of one inside it', async () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cg-explore-')))
    const proj = path.join(base, 'proj')
    const outside = path.join(base, 'outside')
    const link = path.join(proj, 'linked')
    try {
      fs.mkdirSync(proj)
      fs.mkdirSync(outside)
      fs.writeFileSync(path.join(proj, 'in.ts'), 'export function inside() { return 1 }\n')
      fs.writeFileSync(path.join(outside, 'secret.ts'), 'export function hidden() { return 42 }\n')
      fs.symlinkSync(outside, link, 'junction') // a junction needs no privilege on Windows; a folder link elsewhere
      const key = graphKeyForRoot(proj)
      const inFile = path.join(proj, 'in.ts')
      const outFile = path.join(link, 'secret.ts')
      const sym = (file: string, name: string) => ({ id: `${file}#${name}@1`, name, kind: 'function', file, startLine: 1, endLine: 1, lang: 'typescript', refs: [] })
      const graphFile = path.join(dir, `code-graph-${key}.json`)
      fs.writeFileSync(graphFile, JSON.stringify({ symbols: [sym(inFile, 'inside'), sym(outFile, 'hidden')], imports: [[inFile, []], [outFile, []]] }))
      initCodeGraph(dir)
      expect(graphStale(key)).toBe(true)
      const hidden = await codeExplore('hidden', undefined, key)
      expect(hidden?.symbol.name).toBe('hidden')
      expect(hidden?.source).toBe('')
      expect((await codeExplore('inside', undefined, key))?.source).toBe('export function inside() { return 1 }')
      // A graph holding only the linked part: the folder its files share is outside, and the project is still the bound.
      fs.writeFileSync(graphFile, JSON.stringify({ symbols: [sym(outFile, 'hidden')], imports: [[outFile, []]] }))
      initCodeGraph(dir)
      expect((await codeExplore('hidden', undefined, key))?.source).toBe('')
      // Across every repo, each graph is bound by its own project.
      expect((await codeExplore('hidden', undefined, ALL_REPOS))?.source).toBe('')
      // A path in none of the project's folders (a graph that names a file elsewhere) is not read at all, and across
      // every repo a file inside its project still gives its source.
      const stray = path.join(base, 'stray.ts')
      fs.writeFileSync(stray, 'export function stray() { return 2 }\n')
      fs.writeFileSync(graphFile, JSON.stringify({ symbols: [sym(inFile, 'inside'), sym(stray, 'stray')], imports: [[inFile, []], [stray, []]] }))
      initCodeGraph(dir)
      expect((await codeExplore('stray', undefined, key))?.source).toBe('')
      expect((await codeExplore('inside', undefined, ALL_REPOS))?.source).toBe('export function inside() { return 1 }')
    } finally {
      try { fs.rmdirSync(link) } catch { /* not made */ }
      fs.rmSync(base, { recursive: true, force: true })
    }
  })

  // WP6 fix round 3, R3-5 (assessed, FOLLOW-UP): a listing that finds nothing keeps a stale graph that has symbols, so
  // the migration is tried again at the next launch. That attempt costs the listing alone: no file is read or parsed.
  it('R3-1: a saved file that holds no graph at all (a number, null, text) is skipped, with nothing loaded from it', () => {
    fs.writeFileSync(path.join(dir, `code-graph-${keyA}.json`), '7')
    fs.writeFileSync(path.join(dir, `code-graph-${keyB}.json`), 'null')
    fs.writeFileSync(path.join(dir, 'code-graph.json'), '"graph"')
    initCodeGraph(dir)
    for (const key of [keyA, keyB, '']) {
      expect({ key, stale: graphStale(key), names: codeSymbols('', 50, key) }).toEqual({ key, stale: false, names: [] })
    }
  })

  // R3-2 with two full builds overlapping: an edit made after the first has swapped its graph in, while the second is
  // still filling, is kept by the second too, and an edit to a language read by the line rules (Kotlin: no grammar) too.
  it('R3-2: an edit made while a second full build is still filling is kept when it swaps its graph in', async () => {
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((r) => { releaseFirst = r })
    let releaseSecond!: () => void
    const secondGate = new Promise<void>((r) => { releaseSecond = r })
    const first = buildCodeGraph({ listFiles: async () => ['/repos/alpha/a.ts'], readFile: async () => { await firstGate; return aSrc } }, keyA)
    const second = buildCodeGraph({ listFiles: async () => ['/repos/alpha/a.ts'], readFile: async () => { await secondGate; return aSrc } }, keyA)
    releaseFirst()
    await first
    expect(graphSweeping(keyA)).toBe(true) // the second is still filling
    expect(await reindexPaths(['/repos/alpha/k.kt'], async () => 'fun kotlinFn() {\n  return\n}\n', keyA)).toBe(1)
    releaseSecond()
    await second
    expect(graphSweeping(keyA)).toBe(false)
    expect(codeSymbols('kotlinFn', 50, keyA).map((s) => s.name)).toEqual(['kotlinFn'])
    expect(codeSymbols('alpha', 50, keyA).map((s) => s.name)).toEqual(['alpha'])
  })

  it('R3-5: an empty listing over a stale graph keeps it at the cost of the listing alone, reading and parsing nothing', async () => {
    const file = path.join(dir, `code-graph-${keyA}.json`)
    fs.writeFileSync(file, JSON.stringify({ symbols: [{ id: '/repos/alpha/a.ts#alpha@1', name: 'alpha', kind: 'function', file: '/repos/alpha/a.ts', startLine: 1, endLine: 1, lang: 'typescript', refs: [] }], imports: [['/repos/alpha/a.ts', []]] }))
    initCodeGraph(dir)
    const before = fs.readFileSync(file, 'utf8')
    let listed = 0
    let read = 0
    for (let launch = 0; launch < 3; launch++) {
      await buildCodeGraph({ listFiles: async () => { listed++; return [] }, readFile: async () => { read++; return aSrc }, pause: async () => { read++ } }, keyA)
    }
    expect({ listed, read, parsed: codeGraphSweepCounters().parsed }).toEqual({ listed: 3, read: 0, parsed: 0 })
    expect(graphStale(keyA)).toBe(true)
    expect(codeSymbols('alpha', 50, keyA).map((s) => s.name)).toEqual(['alpha'])
    expect(fs.readFileSync(file, 'utf8')).toBe(before) // nothing saved either
  })

  it('skips corrupt / non-matching files on init', () => {
    // A corrupt graph file and an unrelated file in the dir must not throw or pollute state.
    fs.writeFileSync(path.join(dir, 'code-graph-aaaaaaaaaaaaaaaa.json'), '{ not json')
    fs.writeFileSync(path.join(dir, 'unrelated.json'), '{}')
    initCodeGraph(dir)
    expect(codeGraphStats(ALL_REPOS).symbols).toBe(0) // corrupt skipped, no crash
  })

  it('initCodeGraph tolerates a missing directory', () => {
    initCodeGraph(path.join(dir, 'does-not-exist'))
    expect(codeGraphStats().symbols).toBe(0)
  })
})

describe('code graph query surface (C1/C2 bridge)', () => {
  beforeEach(async () => {
    await buildRepo(keyA, '/repos/alpha/exportThing.ts', aSrc)
    await buildRepo(keyB, '/repos/beta/b.ts', bSrc)
  })

  it('graphKeyForRoot matches projectKeyOf and activeProjectKey tracks the last build', () => {
    expect(graphKeyForRoot('/repos/alpha')).toBe(keyA)
    expect(graphKeyForRoot('bare-name')).toBe('') // no path separator → default graph
    expect(activeProjectKey()).toBe(keyB) // B built last
  })

  it('codeGraphStats unions across all repos with ALL_REPOS', () => {
    const all = codeGraphStats(ALL_REPOS)
    expect(all.symbols).toBe(4) // 2 in A + 2 in B
    expect(codeGraphStats(keyA).symbols).toBe(2)
  })

  it('codeExplore finds a symbol in a non-active repo via explicit key', async () => {
    const res = await codeExplore('alpha', () => aSrc, keyA) // alpha lives in A (not active)
    expect(res?.symbol.name).toBe('alpha')
    expect(res?.callees.map((s) => s.name)).toContain('shared')
    expect(await codeExplore('alpha', () => aSrc, keyB)).toBeNull() // not in B
  })

  it('resolveToken resolves a filename to files and a symbol name to symbols', () => {
    expect(resolveToken('exportThing.ts', keyA).files).toEqual(['/repos/alpha/exportThing.ts'])
    expect(resolveToken('alpha', keyA).symbols.map((s) => s.name)).toEqual(['alpha'])
    expect(resolveToken('', keyA)).toEqual({ symbols: [], files: [] })
    // union across repos: 'shared' exists in both
    expect(resolveToken('shared', ALL_REPOS).symbols).toHaveLength(2)
  })

  it('resolveCodeRefs maps entity names to structured, deduped code anchors', () => {
    const refs = resolveCodeRefs(['alpha', 'exportThing.ts', 'ENOENT'], keyA)
    // 'alpha' → a symbol anchor; 'exportThing.ts' → a file anchor; 'ENOENT' → nothing (no code)
    expect(refs.some((r) => r.symbol === 'alpha' && r.symbolId && r.projectKey === keyA)).toBe(true)
    expect(refs.some((r) => r.file === '/repos/alpha/exportThing.ts' && !r.symbol)).toBe(true)
    expect(refs.every((r) => r.file)).toBe(true) // every ref names a file
    expect(resolveCodeRefs([], keyA)).toEqual([]) // nothing to resolve
  })
})
