import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  initCodeGraph,
  buildCodeGraph,
  codeSymbols,
  codeCallers,
  codeCallees,
  codeImpact,
  codeExplore,
  codeGraphReady,
  fileSymbols,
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
  reindexWatchedChange,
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

/** Temp folders a test made, with the folder links in them (each removed before its folder, never followed). */
const made: Array<{ base: string; links: string[] }> = []

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-perrepo-'))
  _resetCodeGraphForTests()
})
afterEach(() => {
  _resetCodeGraphForTests()
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  for (const m of made.splice(0)) {
    for (const l of m.links) try { fs.rmdirSync(l) } catch { /* not made */ }
    fs.rmSync(m.base, { recursive: true, force: true })
  }
})

/** A real project folder holding `in.ts`, and `linked`, a folder link to a folder outside it holding `secret.ts`: the
 *  link a build before WP6 followed. `inside` calls `hidden` and `hidden` calls `inside`, so the link carries edges too. */
function linkedProject(): { base: string; proj: string; key: string; inFile: string; outFile: string } {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cg-linked-')))
  const proj = path.join(base, 'proj')
  const outside = path.join(base, 'outside')
  const link = path.join(proj, 'linked')
  fs.mkdirSync(proj)
  fs.mkdirSync(outside)
  fs.writeFileSync(path.join(proj, 'in.ts'), 'export function inside() { return hidden() }\n')
  fs.writeFileSync(path.join(outside, 'secret.ts'), 'export function hidden() { return inside() }\n')
  fs.symlinkSync(outside, link, 'junction') // a junction needs no privilege on Windows; a folder link elsewhere
  made.push({ base, links: [link] })
  return { base, proj, key: graphKeyForRoot(proj), inFile: path.join(proj, 'in.ts'), outFile: path.join(link, 'secret.ts') }
}
/** A saved symbol record as a build writes one. */
const rec = (file: string, name: string, refs: string[] = [], line = 1) =>
  ({ id: `${file}#${name}@${line}`, name, kind: 'function', file, startLine: line, endLine: line, lang: 'typescript', refs })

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
    // Real folders: a load confines every saved path to the folder saved with it (W5), and a path not on disk goes.
    const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cg-reload-')))
    made.push({ base, links: [] })
    const repos = [['alpha', 'a.ts', aSrc], ['beta', 'b.ts', bSrc]].map(([name, file, src]) => {
      const root = path.join(base, name)
      fs.mkdirSync(root)
      fs.writeFileSync(path.join(root, file), src)
      return { root, key: graphKeyForRoot(root), file: path.join(root, file) }
    })
    initCodeGraph(dir)
    for (const r of repos) await buildCodeGraph({ listFiles: async () => [r.file], readFile: (f) => fs.promises.readFile(f, 'utf8'), root: r.root }, r.key)

    _resetCodeGraphForTests()
    initCodeGraph(dir) // reload from disk
    await codeGraphReady()

    const [a, b] = repos
    expect(codeGraphStats(a.key).symbols).toBe(2)
    expect(codeGraphStats(b.key).symbols).toBe(2)
    expect(codeCallers('shared', a.key).map((s) => s.name)).toEqual(['alpha']) // A's edges
    expect(codeCallers('shared', b.key).map((s) => s.name)).toEqual(['beta']) // B's edges — not clobbered
  })

  // WP6 fix round 2, W2-3 (P19/F09 upgrade): a graph saved before WP6 left an oversized file out and kept a file
  // linked out of the folder, and the world compiles from it. A saved graph without this format's version loads (the
  // code tools keep working, once it is confined to its project: W4-1) but is stale until a full build replaces it; a
  // file edit alone never makes it current.
  it('W2-3: a graph saved before this format is stale until one full build, and a current one is not', async () => {
    const p = linkedProject()
    const file = path.join(dir, `code-graph-${p.key}.json`)
    const old = { symbols: [rec(p.inFile, 'inside')], imports: [[p.inFile, []], [p.outFile, []]] }
    fs.writeFileSync(file, JSON.stringify(old))
    initCodeGraph(dir)
    await codeGraphReady()
    expect(codeSymbols('', 50, p.key).map((s) => s.name)).toEqual(['inside'])
    expect(graphStale(p.key)).toBe(true)
    // An edit re-indexes one file: still the old graph, and still saved without the version.
    await reindexPaths([p.inFile], async () => aSrc, p.key)
    expect(graphStale(p.key)).toBe(true)
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).version).toBeUndefined()
    _resetCodeGraphForTests()
    initCodeGraph(dir)
    await codeGraphReady()
    expect(graphStale(p.key)).toBe(true)
    // A sweep that cannot list, or lists nothing over a kept graph, leaves it stale.
    await buildCodeGraph({ listFiles: async () => { throw new Error('gone') }, readFile: async () => '' }, p.key)
    expect(graphStale(p.key)).toBe(true)
    await buildCodeGraph({ listFiles: async () => [], readFile: async () => '' }, p.key)
    expect(graphStale(p.key)).toBe(true)
    // One full build: current, saved with the version and the folder it was built from, and current once reloaded.
    await buildCodeGraph({ listFiles: async () => [p.inFile], readFile: (f) => fs.promises.readFile(f, 'utf8'), root: p.proj }, p.key)
    expect(graphStale(p.key)).toBe(false)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ version: CODE_GRAPH_VERSION, root: p.proj })
    _resetCodeGraphForTests()
    initCodeGraph(dir)
    await codeGraphReady() // confined to the folder saved with it (W5) first
    expect(graphStale(p.key)).toBe(false)
    expect(codeGraphStats(p.key).symbols).toBe(1)
    // The folder saved with it bounds Explore's reads (W4-3), so Explore reads the source after a restart.
    expect((await codeExplore('inside', undefined, p.key))?.source).toBe('export function inside() { return hidden() }')
    // A folder saved with the graph that is not this project's is not taken as its bound.
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), root: p.base }))
    initCodeGraph(dir)
    expect((await codeExplore('inside', undefined, p.key))?.source).toBe('')
    // Another version (an older or a newer format): nothing is built from it (W4-4), so the project has no graph to
    // take, and the world lists the folder itself. A project never saved has none either.
    fs.writeFileSync(file, JSON.stringify({ ...old, version: CODE_GRAPH_VERSION - 1 }))
    initCodeGraph(dir)
    expect({ stale: graphStale(p.key), names: codeSymbols('', 50, p.key) }).toEqual({ stale: false, names: [] })
    expect(graphStale(keyB)).toBe(false)
  })

  // WP6 fix round 3, R3-1, and round 4, W4-4: what a saved graph is, is decided before any record of it is taken in. One
  // of an unknown or a newer format, or one holding any record of the wrong shape, was not written by this code: nothing
  // is built from it and no record picked out of it, so the project has no graph to take (the world lists the folder),
  // and one full build saves this format. (Each W4-4 guard alone: codeGraphLoadGuards.test.ts.)
  it('R3-1/W4-4: a graph of an unknown format or of the wrong shape builds nothing', async () => {
    const p = linkedProject()
    const file = path.join(dir, `code-graph-${p.key}.json`)
    const f = p.inFile
    const good = rec(f, 'inside')
    // Each bad record fails one guard alone: otherwise it is a record a build writes.
    const bad = (name: string, over: Record<string, unknown>) => ({ ...rec(f, name, [], 2), ...over })
    const none = [
      { version: CODE_GRAPH_VERSION + 1, symbols: [good], imports: [[f, { from: './b' }]] },
      { version: String(CODE_GRAPH_VERSION), symbols: [good], imports: [[f, []]] },
      { version: null, symbols: [good], imports: [[f, []]] },
    ]
    const cases: unknown[] = [
      ...none,
      { version: CODE_GRAPH_VERSION, symbols: [good], imports: [[f, { from: './b' }]] },
      { version: CODE_GRAPH_VERSION, symbols: [good], imports: [[f, ['./b', 3]]] },
      { version: CODE_GRAPH_VERSION, symbols: [good], imports: [[f, []], 'a.ts', null, [7, []], [f, [], 'x']] },
      { version: CODE_GRAPH_VERSION, symbols: [good, bad('r', { refs: 'shared' })], imports: [] },
      { version: CODE_GRAPH_VERSION, symbols: [good, bad('r', { refs: ['shared', 4] })], imports: [] },
      { version: CODE_GRAPH_VERSION, symbols: [good, 7, null, bad('f', { file: 9 })], imports: [] },
      { version: CODE_GRAPH_VERSION, symbols: [good, bad('l', { startLine: '2' }), bad('e', { endLine: null })], imports: [] },
      { version: CODE_GRAPH_VERSION, symbols: [good, bad('i', { id: 7 }), { ...bad('n', {}), name: 7, id: `${f}#7@2` }, bad('g', { lang: 7 })], imports: [] },
      // W4-4: a kind no build gives, a line before line 1 or past the end, a range that ends before it starts, an id
      // that is not the one a build makes from the record, and an id seen before (the lookup would answer the other).
      // One bad record to a graph, as any one refuses the whole graph and would hide the others.
      { version: CODE_GRAPH_VERSION, symbols: [good, bad('k', { kind: 'widget' })], imports: [] },
      { version: CODE_GRAPH_VERSION, symbols: [good, bad('h', { kind: 'hasOwnProperty' })], imports: [] },
      { version: CODE_GRAPH_VERSION, symbols: [good, rec(f, 'z', [], 0)], imports: [] },
      // A line between lines, its id and range as a build would make them from it: only the line is wrong.
      { version: CODE_GRAPH_VERSION, symbols: [good, bad('q', { startLine: 2.5, endLine: 3, id: `${f}#q@2.5` })], imports: [] },
      { version: CODE_GRAPH_VERSION, symbols: [good, bad('b', { endLine: 1 })], imports: [] },
      { version: CODE_GRAPH_VERSION, symbols: [good, bad('d', { id: `${f}#other@2` })], imports: [] },
      { version: CODE_GRAPH_VERSION, symbols: [good, { ...good, endLine: 3 }], imports: [] },
      { version: CODE_GRAPH_VERSION, symbols: { alpha: good }, imports: [] },
      { version: CODE_GRAPH_VERSION, symbols: [good], imports: { 'a.ts': [] } },
      // Text where the symbols go: it holds no record, yet it is not the list a build writes.
      { version: CODE_GRAPH_VERSION, symbols: '', imports: [[f, []]] },
      // A list missing: a build writes both.
      { version: CODE_GRAPH_VERSION, symbols: [good] },
      { version: CODE_GRAPH_VERSION, imports: [[f, []]] },
    ]
    // A line number JSON reads as Infinity (1e999) is not a line either. Its range and id are what a build would make
    // of it (Infinity to Infinity, `@Infinity`), so the line alone is wrong.
    const infinite = JSON.stringify({ version: CODE_GRAPH_VERSION, symbols: [good, { ...rec(f, 'v', [], 0), id: `${f}#v@Infinity` }], imports: [] })
      .replace('"startLine":0', '"startLine":1e999').replace('"endLine":0', '"endLine":1e999')
    // The same records, legacy (no version): nothing either, so no record of a graph of the wrong shape is ever kept.
    const legacy = cases.slice(none.length).map((c) => { const { version: _v, ...rest } = c as Record<string, unknown>; return rest })
    for (const [i, text] of [...cases.map((c) => JSON.stringify(c)), infinite, ...legacy.map((c) => JSON.stringify(c))].entries()) {
      _resetCodeGraphForTests()
      fs.writeFileSync(file, text)
      initCodeGraph(dir)
      const held = () => ({ i, stale: graphStale(p.key), names: codeSymbols('', 50, p.key), stats: codeGraphStats(p.key) })
      const nothing = { i, stale: false, names: [], stats: { files: 0, symbols: 0, edges: 0 } }
      expect(held()).toEqual(nothing)
      await codeGraphReady()
      expect(held()).toEqual(nothing)
      expect(graphSnapshot(p.key, p.proj, { structureOnly: true }).files).toEqual([])
    }
    // A well-formed graph of this format is current once it is confined to its project (W5: stale until then).
    _resetCodeGraphForTests()
    fs.writeFileSync(file, JSON.stringify({ version: CODE_GRAPH_VERSION, symbols: [good], imports: [[f, ['./b']]] }))
    initCodeGraph(dir)
    expect(graphStale(p.key)).toBe(true)
    await codeGraphReady()
    expect(graphStale(p.key)).toBe(false)
    expect(graphSnapshot(p.key, p.proj, { structureOnly: true }).fileImports).toEqual({ 'in.ts': ['./b'] })
    // A newer graph of the wrong shape: one full build saves this format.
    _resetCodeGraphForTests()
    fs.writeFileSync(file, JSON.stringify(none[0]))
    initCodeGraph(dir)
    await buildCodeGraph({ listFiles: async () => [f], readFile: async () => aSrc, root: p.proj }, p.key)
    expect(graphStale(p.key)).toBe(false)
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

  // WP6 fix round 4, W4-1 (R3-5 step 1, F09): a graph saved before this format may hold a path a build followed out of
  // the project through a link. Before any query reads it, every path whose real path is not inside the project is
  // dropped, so no code tool (code_search, callers, impact, resolveToken, Explore) ever names it, even while a listing
  // that finds nothing keeps the graph. A path in none of the project's folders goes too, and so does all of the
  // unkeyed graph, which names no project.
  it('W4-1: a retained legacy graph serves nothing of a path linked out of the project, through any query', async () => {
    const p = linkedProject()
    const stray = path.join(p.base, 'stray.ts')
    fs.writeFileSync(stray, 'export function stray() { return inside() }\n')
    const gone = path.join(p.proj, 'gone.ts')
    const graphFile = path.join(dir, `code-graph-${p.key}.json`)
    fs.writeFileSync(graphFile, JSON.stringify({
      symbols: [rec(p.inFile, 'inside', ['hidden', 'stray', 'ghost']), rec(p.outFile, 'hidden', ['inside']), rec(stray, 'stray', ['inside']), rec(gone, 'ghost', ['inside'])],
      imports: [[p.inFile, []], [p.outFile, []], [stray, []], [gone, []]],
    }))
    fs.writeFileSync(path.join(dir, 'code-graph.json'), JSON.stringify({ symbols: [rec(p.inFile, 'unkeyed')], imports: [[p.inFile, []]] }))
    initCodeGraph(dir)
    // While it is confined the project has no graph to read, and reads as stale.
    expect(graphStale(p.key)).toBe(true)
    expect(codeSymbols('hidden', 50, p.key)).toEqual([])
    await codeGraphReady()
    // A listing that finds nothing keeps what is left, and names the project's folder (a build of it knows it).
    await buildCodeGraph({ listFiles: async () => [], readFile: async () => '', root: p.proj }, p.key)
    expect(graphStale(p.key)).toBe(true)
    for (const key of [p.key, ALL_REPOS]) {
      expect({ key, names: codeSymbols('', 50, key).map((s) => s.name) }).toEqual({ key, names: ['inside'] }) // code_search
      expect(codeCallers('inside', key)).toEqual([]) // callers: hidden, stray and ghost called inside
      expect(codeCallees('inside', key)).toEqual([])
      expect(codeImpact('inside', 6, key)).toEqual([]) // impact
      for (const t of ['hidden', 'secret.ts', 'stray', 'stray.ts', 'ghost']) expect(resolveToken(t, key)).toEqual({ symbols: [], files: [] })
      expect(await codeExplore('hidden', undefined, key)).toBeNull() // Explore
      const ins = await codeExplore('inside', undefined, key)
      expect({ callers: ins?.callers, callees: ins?.callees, source: ins?.source }).toEqual({ callers: [], callees: [], source: 'export function inside() { return hidden() }' })
    }
    expect(fileSymbols(p.outFile)).toEqual([])
    expect(graphSnapshot(p.key, p.proj, { structureOnly: true }).files).toEqual(['in.ts'])
    expect(codeSymbols('', 50, '')).toEqual([]) // the unkeyed graph: nothing kept
    // A graph holding only the linked part keeps nothing, so the project has no graph at all.
    fs.writeFileSync(graphFile, JSON.stringify({ symbols: [rec(p.outFile, 'hidden')], imports: [[p.outFile, []]] }))
    initCodeGraph(dir)
    await codeGraphReady()
    expect({ stale: graphStale(p.key), hidden: await codeExplore('hidden', undefined, ALL_REPOS) }).toEqual({ stale: false, hidden: null })
  })

  // W4-1: a build started while a saved graph is being confined waits for it, so a listing that finds nothing gives
  // what is left of it, with the calls inside the project rebuilt, and not the empty graph the confinement replaces.
  it('W4-1: a build whose listing finds nothing while a saved graph is confined gives what is left of it', async () => {
    const p = linkedProject()
    fs.writeFileSync(path.join(dir, `code-graph-${p.key}.json`), JSON.stringify({
      symbols: [rec(p.inFile, 'inside', ['helper', 'hidden']), rec(p.inFile, 'helper', [], 2), rec(p.outFile, 'hidden', ['inside'])],
      imports: [[p.inFile, []], [p.outFile, []]],
    }))
    initCodeGraph(dir)
    const stats = await buildCodeGraph({ listFiles: async () => [], readFile: async () => '', root: p.proj }, p.key)
    expect(stats).toEqual({ files: 1, symbols: 2, edges: 1 })
    expect({
      stale: graphStale(p.key),
      callers: codeCallers('helper', p.key).map((s) => s.name),
      callees: codeCallees('inside', p.key).map((s) => s.name),
    }).toEqual({ stale: true, callers: ['inside'], callees: ['helper'] })
  })

  // W4-1: a load that a later one replaces installs nothing, and a graph built while one is confined is not replaced.
  it('W4-1: a graph being confined at load gives way to a later load and to a build', async () => {
    const p = linkedProject()
    const graphFile = path.join(dir, `code-graph-${p.key}.json`)
    fs.writeFileSync(graphFile, JSON.stringify({ symbols: [rec(p.inFile, 'inside')], imports: [[p.inFile, []]] }))
    initCodeGraph(dir)
    const first = codeGraphReady() // the first load's confinement, which the next load leaves running
    initCodeGraph(path.join(dir, 'none')) // the next load finds no graph: the first one's is never installed
    await first
    expect(codeSymbols('', 50, ALL_REPOS)).toEqual([])
    initCodeGraph(dir)
    // An edit waits for the confinement, then applies to what is left: by the time it reads the file, the confined
    // graph is in (the confinement awaits the disk, so an edit that did not wait would read in the same turn, before it).
    let atRead: string[] | null = null
    await reindexPaths([path.join(p.proj, 'b.ts')], async () => {
      atRead = codeSymbols('', 50, p.key).map((s) => s.name)
      return 'export function bee() { return 1 }'
    }, p.key)
    expect(atRead).toEqual(['inside'])
    expect(codeSymbols('', 50, p.key).map((s) => s.name).sort()).toEqual(['bee', 'inside'])
    expect(graphStale(p.key)).toBe(true)
    // A graph built while one is being confined stands: the confined one is not put over it. (W5-1: it is a full build;
    // an edit alone never makes a graph.)
    initCodeGraph(dir)
    const sea = path.join(p.proj, 'c.ts')
    await buildCodeGraph({ listFiles: async () => [sea], readFile: async () => 'export function sea() { return 1 }', root: p.proj }, p.key)
    await codeGraphReady()
    expect({ names: codeSymbols('', 50, p.key).map((s) => s.name), stale: graphStale(p.key) }).toEqual({ names: ['sea'], stale: false })
  })

  // R3-2 with a saved graph being confined when the build starts: the build is under way from its call, through its wait
  // for the confinement, until it ends; what is read meanwhile is the confined graph; and a reset during the wait
  // forgets the build as it does one listing. A regression pin: this ordering already held when the test was written
  // (88e8c5a2), so it passed there by design; it keeps the conditional wait from losing it.
  it('R3-2/W4-1: a build that waits for a saved graph being confined is under way from its call, and a reset in the wait forgets it', async () => {
    const p = linkedProject()
    const graphFile = path.join(dir, `code-graph-${p.key}.json`)
    const legacy = JSON.stringify({ symbols: [rec(p.inFile, 'inside', ['hidden']), rec(p.outFile, 'hidden')], imports: [[p.inFile, []], [p.outFile, []]] })
    fs.writeFileSync(graphFile, legacy)
    initCodeGraph(dir)
    expect(graphStale(p.key)).toBe(true) // control: the confinement is in flight
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    let atList: string[] | null = null
    const build = buildCodeGraph({
      listFiles: async () => {
        atList = codeSymbols('', 50, p.key).map((s) => s.name)
        await held
        return [p.inFile]
      },
      readFile: (f) => fs.promises.readFile(f, 'utf8'),
      root: p.proj,
    }, p.key)
    expect(graphSweeping(p.key)).toBe(true) // waiting for the confinement, the build is already under way
    await codeGraphReady()
    await expect.poll(() => atList).toEqual(['inside']) // it lists once the confined graph is in
    expect({ sweeping: graphSweeping(p.key), names: codeSymbols('', 50, p.key).map((s) => s.name) }).toEqual({ sweeping: true, names: ['inside'] })
    release()
    await build
    expect({ sweeping: graphSweeping(p.key), stale: graphStale(p.key), names: codeSymbols('', 50, p.key).map((s) => s.name) })
      .toEqual({ sweeping: false, stale: false, names: ['inside'] })
    // A reset while the build waits for the confinement forgets it, and its end leaves it forgotten.
    fs.writeFileSync(graphFile, legacy)
    initCodeGraph(dir)
    let listed = false
    const forgotten = buildCodeGraph({ listFiles: async () => { listed = true; return [] }, readFile: async () => '' }, p.key)
    expect(graphSweeping(p.key)).toBe(true)
    _resetCodeGraphForTests()
    expect(graphSweeping(p.key)).toBe(false)
    await forgotten
    expect({ listed, sweeping: graphSweeping(p.key) }).toEqual({ listed: true, sweeping: false })
  })

  // WP6 fix round 4, W4-3: Explore reads inside the folder the project was built from, never one worked out from a
  // graph path. On a volume that tells case apart, `repo` and `Repo` are two folders, and where names fold case (as
  // macOS's do) they share a key: a path under `Repo` in `repo`'s graph is not read as `repo`'s.
  // Linux only: of the three runners, only Linux's volume tells case apart by default (APFS on macOS and NTFS on
  // Windows fold it, so `repo` and `Repo` would be one folder there and the test would prove nothing). The platform is
  // faked as darwin so that the key folds case as it does on a Mac, the one platform where both can meet.
  it.runIf(process.platform === 'linux')('W4-3: Explore never reads a sibling folder that shares the project key and differs only in case', async () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cg-case-')))
    made.push({ base, links: [] })
    const lower = path.join(base, 'repo')
    const upper = path.join(base, 'Repo')
    fs.mkdirSync(lower)
    fs.mkdirSync(upper)
    fs.writeFileSync(path.join(lower, 'a.ts'), 'export function inRepo() { return 1 }\n')
    fs.writeFileSync(path.join(upper, 'secret.ts'), 'export function secretFn() { return 42 }\n')
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    try {
      const key = graphKeyForRoot(lower)
      expect(graphKeyForRoot(upper)).toBe(key) // control: the two folders share a key
      const read = (f: string) => fs.promises.readFile(f, 'utf8')
      await buildCodeGraph({ listFiles: async () => [path.join(lower, 'a.ts')], readFile: read, root: lower }, key)
      // Through the production paths, the sibling's watcher event and its build are refused (W5-3: codeGraphW5.test.ts).
      await reindexWatchedChange(upper, ['secret.ts'], read)
      await buildCodeGraph({ listFiles: async () => [path.join(upper, 'secret.ts')], readFile: read, root: upper }, key)
      expect(await codeExplore('secretFn', undefined, key)).toBeNull()
      // Indexed past those gates (reindexPaths names no folder), the sibling's file is still never read for Explore.
      await reindexPaths([path.join(upper, 'secret.ts')], read, key)
      const secret = await codeExplore('secretFn', undefined, key)
      expect({ name: secret?.symbol.name, source: secret?.source }).toEqual({ name: 'secretFn', source: '' })
      expect((await codeExplore('inRepo', undefined, key))?.source).toBe('export function inRepo() { return 1 }')
    } finally {
      Object.defineProperty(process, 'platform', platform)
    }
  })

  // W4-3: with no folder known for the project (a graph built without one), Explore reads nothing.
  it('W4-3: Explore reads no source for a project whose folder no build has named', async () => {
    const p = linkedProject()
    await buildCodeGraph({ listFiles: async () => [p.inFile], readFile: (f) => fs.promises.readFile(f, 'utf8') }, p.key)
    const res = await codeExplore('inside', undefined, p.key)
    expect({ name: res?.symbol.name, source: res?.source }).toEqual({ name: 'inside', source: '' })
  })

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

  // WP6 fix round 3, R3-5, and round 4, W4-1: a listing that finds nothing keeps the graph the project has, with symbols
  // or only imports, so the migration is tried again at the next launch. That attempt costs the listing alone: no file
  // is read or parsed, and nothing is written.
  it('R3-5/W4-1: an empty listing keeps a stale graph, with symbols or only imports, reading, parsing and writing nothing', async () => {
    const p = linkedProject()
    const q = linkedProject()
    const fileP = path.join(dir, `code-graph-${p.key}.json`)
    const fileQ = path.join(dir, `code-graph-${q.key}.json`)
    fs.writeFileSync(fileP, JSON.stringify({ symbols: [rec(p.inFile, 'inside'), rec(p.outFile, 'hidden')], imports: [[p.inFile, []], [p.outFile, []]] }))
    fs.writeFileSync(fileQ, JSON.stringify({ symbols: [], imports: [[q.inFile, ['./b']], [q.outFile, []]] }))
    initCodeGraph(dir)
    await codeGraphReady()
    const saved = [fs.readFileSync(fileP, 'utf8'), fs.readFileSync(fileQ, 'utf8')]
    const writes = vi.spyOn(fs.promises, 'writeFile')
    let listed = 0
    let read = 0
    try {
      for (let launch = 0; launch < 3; launch++) {
        for (const x of [p, q]) {
          await buildCodeGraph({ listFiles: async () => { listed++; return [] }, readFile: async () => { read++; return aSrc }, pause: async () => { read++ }, root: x.proj }, x.key)
        }
      }
      expect({ listed, read, parsed: codeGraphSweepCounters().parsed, writes: writes.mock.calls.length }).toEqual({ listed: 6, read: 0, parsed: 0, writes: 0 })
    } finally {
      writes.mockRestore()
    }
    expect([graphStale(p.key), graphStale(q.key)]).toEqual([true, true])
    expect(codeSymbols('', 50, p.key).map((s) => s.name)).toEqual(['inside'])
    expect(graphSnapshot(q.key, q.proj, { structureOnly: true }).fileImports).toEqual({ 'in.ts': ['./b'] })
    expect([fs.readFileSync(fileP, 'utf8'), fs.readFileSync(fileQ, 'utf8')]).toEqual(saved) // nothing saved either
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
