import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  initCodeGraph,
  indexFileContent,
  reindexFile,
  rebuildEdges,
  buildCodeGraph,
  persistCodeGraph,
  codeSymbols,
  codeCallers,
  codeCallees,
  codeImpact,
  codeExplore,
  codeGraphStats,
  reindexRepoGraph,
  reindexPaths,
  reindexWatchedChange,
  graphKeyForRoot,
  codeGraphSweepCounters,
  codeGraphReady,
  _resetCodeGraphForTests,
} from '../../src/main/codeGraph'
import { execFileSync } from 'child_process'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codegraph-'))
  _resetCodeGraphForTests()
})
afterEach(() => {
  _resetCodeGraphForTests()
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
})

const A = 'src/a.ts'
const B = 'src/b.ts'
const aSrc = 'export function alpha() {\n  return beta() + 1\n}\nexport function gamma() {\n  return alpha()\n}'
const bSrc = 'export function beta() {\n  return 2\n}'

describe('codeGraph store', () => {
  it('indexes symbols and resolves cross-file caller/callee edges', () => {
    indexFileContent(A, aSrc)
    indexFileContent(B, bSrc)
    rebuildEdges()
    const stats = codeGraphStats()
    expect(stats.files).toBe(2)
    expect(stats.symbols).toBe(3) // alpha, gamma, beta
    // alpha → beta (cross-file), gamma → alpha (same-file)
    expect(codeCallees('alpha').map((s) => s.name)).toContain('beta')
    expect(codeCallers('beta').map((s) => s.name)).toContain('alpha')
    expect(codeCallers('alpha').map((s) => s.name)).toContain('gamma')
  })

  it('computes transitive blast radius (impact)', () => {
    indexFileContent(A, aSrc)
    indexFileContent(B, bSrc)
    rebuildEdges()
    // changing beta impacts alpha (direct) and gamma (via alpha)
    const impacted = codeImpact('beta').map((s) => s.name).sort()
    expect(impacted).toEqual(['alpha', 'gamma'])
  })

  it('prefers a same-file target when a name is ambiguous', () => {
    indexFileContent('x.ts', 'function foo() { return bar() }\nfunction bar() { return 1 }')
    indexFileContent('y.ts', 'function bar() { return 2 }')
    rebuildEdges()
    const callees = codeCallees('foo')
    expect(callees).toHaveLength(1)
    expect(callees[0].file).toBe('x.ts') // same-file bar, not y.ts's
  })

  it('codeExplore returns source (injected reader) + callers + callees', async () => {
    indexFileContent(A, aSrc)
    indexFileContent(B, bSrc)
    rebuildEdges()
    const res = (await codeExplore('alpha', (f) => (f === A ? aSrc : bSrc)))!
    expect(res.symbol.name).toBe('alpha')
    expect(res.source).toContain('return beta()')
    expect(res.callees.map((s) => s.name)).toContain('beta')
    expect(res.callers.map((s) => s.name)).toContain('gamma')
  })

  it('codeExplore falls back to substring match and returns null when nothing matches', async () => {
    indexFileContent(A, aSrc)
    rebuildEdges()
    expect((await codeExplore('alph', () => aSrc))?.symbol.name).toBe('alpha') // substring
    expect(await codeExplore('nonexistent', () => aSrc)).toBeNull()
    expect(await codeExplore('   ', () => aSrc)).toBeNull()
  })

  it('codeSymbols searches by name substring', () => {
    indexFileContent(A, aSrc)
    indexFileContent(B, bSrc)
    rebuildEdges()
    expect(codeSymbols('a').map((s) => s.name).sort()).toEqual(['alpha', 'beta', 'gamma'])
    expect(codeSymbols('gam').map((s) => s.name)).toEqual(['gamma'])
    expect(codeSymbols().length).toBe(3) // no query → all
  })

  it('re-indexing a changed file prunes its old symbols', async () => {
    indexFileContent(A, aSrc)
    rebuildEdges()
    expect(codeSymbols('gamma')).toHaveLength(1)
    await reindexFile(A, 'export function alpha() { return 0 }') // gamma removed
    expect(codeSymbols('gamma')).toHaveLength(0)
    expect(codeSymbols('alpha')).toHaveLength(1)
  })

  it('buildCodeGraph skips secret files and unsupported languages', async () => {
    const files = ['/repo/a.ts', '/repo/.env', '/repo/README.md']
    const contents: Record<string, string> = {
      '/repo/a.ts': aSrc,
      '/repo/.env': 'SECRET_KEY=abcdefghijklmnop',
      '/repo/README.md': '# docs',
    }
    const stats = await buildCodeGraph({
      listFiles: async () => files,
      readFile: async (f) => contents[f],
    })
    expect(stats.symbols).toBe(2) // only a.ts's alpha + gamma
    expect(codeSymbols().every((s) => s.file === '/repo/a.ts')).toBe(true)
  })

  it('buildCodeGraph returns stats on a listFiles failure without throwing', async () => {
    const stats = await buildCodeGraph({ listFiles: async () => { throw new Error('no git') }, readFile: async () => '' })
    expect(stats).toEqual({ files: 0, symbols: 0, edges: 0 })
  })

  it('does NOT create call edges to interfaces/types (name-resolution noise fix)', () => {
    indexFileContent('a.ts', 'export interface Foo { x: number }\nexport function bar() { return 1 }\nexport function caller() { bar(); Foo() }')
    rebuildEdges()
    const callees = codeCallees('caller').map((s) => s.name)
    expect(callees).toContain('bar') // real function call → edge
    expect(callees).not.toContain('Foo') // interface referenced like a call → filtered out
  })

  it('handles unknown-name queries and edge limits gracefully', async () => {
    indexFileContent(A, aSrc)
    rebuildEdges()
    expect(codeCallers('doesNotExist')).toEqual([])
    expect(codeCallees('doesNotExist')).toEqual([])
    expect(codeImpact('doesNotExist')).toEqual([])
    expect(codeSymbols('alpha', 0)).toEqual([]) // limit 0
  })

  it('codeExplore without an injected reader reads from disk (empty source when the file is gone)', async () => {
    indexFileContent('/nowhere/gone.ts', 'export function ghost() { return 1 }')
    rebuildEdges()
    const res = await codeExplore('ghost') // no reader: the file's project is not known (and it is gone) → caught
    expect(res?.symbol.name).toBe('ghost')
    expect(res?.source).toBe('') // source unavailable, structure still returned
  })

  it('buildCodeGraph skips a file whose read fails', async () => {
    const stats = await buildCodeGraph({
      listFiles: async () => ['/repo/ok.ts', '/repo/bad.ts'],
      readFile: async (f) => { if (f.endsWith('bad.ts')) throw new Error('EACCES'); return 'export function ok() {}' },
    })
    expect(stats.symbols).toBe(1) // only ok.ts indexed
  })

  // WP6 W5: a project's graph, built from its folder (the unkeyed graph names no project, so a load keeps none of it).
  it('persists and reloads the graph (edges rebuilt from disk)', async () => {
    const root = path.join(dir, 'repo')
    fs.mkdirSync(path.join(root, 'src'), { recursive: true })
    fs.writeFileSync(path.join(root, A), aSrc)
    fs.writeFileSync(path.join(root, B), bSrc)
    const key = graphKeyForRoot(root)
    initCodeGraph(dir)
    await buildCodeGraph({ listFiles: async () => [path.join(root, A), path.join(root, B)], readFile: (f) => fs.promises.readFile(f, 'utf8'), root }, key)
    expect(fs.existsSync(path.join(dir, `code-graph-${key}.json`))).toBe(true)

    _resetCodeGraphForTests()
    initCodeGraph(dir) // reload
    await codeGraphReady() // the saved paths are confined to the saved folder first (W5)
    expect(codeGraphStats(key).symbols).toBe(3)
    expect(codeCallers('beta', key).map((s) => s.name)).toContain('alpha') // edges rebuilt on load
  })

  // The one synchronous tail left behind when the rest of this file was moved onto setImmediate
  // yields (645 files: 2,777 ms of unbroken starvation -> 68 ms worst case). It runs on the full
  // build AND on the 2-second-debounced file-watch reindex, so an edit storm meant a stall per save.
  it('persists OFF the main thread — the write is awaited, not synchronous', async () => {
    initCodeGraph(dir)
    indexFileContent(A, aSrc)
    const target = path.join(dir, 'code-graph.json')
    try { fs.unlinkSync(target) } catch {}

    const pending = persistCodeGraph()
    // A synchronous writeFileSync would already have put the file on disk by now. That it has NOT
    // is the fix: the thread is free to pump PTYs while the write is in flight.
    expect(fs.existsSync(target)).toBe(false)
    await pending
    expect(fs.existsSync(target)).toBe(true)
  })
})

describe('reindexRepoGraph (file-watch freshness path)', () => {
  it('runs a from-disk rebuild, degrading to empty stats when the path lists no files', async () => {
    initCodeGraph(dir)
    const stats = await reindexRepoGraph(path.join(dir, 'not-a-repo'))
    expect(stats).toHaveProperty('symbols')
    expect(typeof stats.symbols).toBe('number')
  })

  // WP6 W4-5: a re-index is a full sweep, so it pauses as a build does, once every YIELD_EVERY (16) listed files.
  it('pauses as a full build does once it has listed enough files', async () => {
    const root = path.join(dir, 'repo')
    fs.mkdirSync(root)
    for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(root, `f${i}.ts`), `export function f${i}() { return ${i} }
`)
    execFileSync('git', ['init', '-q'], { cwd: root })
    execFileSync('git', ['add', '-A'], { cwd: root })
    initCodeGraph(dir)
    const before = codeGraphSweepCounters().pauses
    const stats = await reindexRepoGraph(root)
    expect({ files: stats.files, paused: codeGraphSweepCounters().pauses - before }).toEqual({ files: 20, paused: 1 })
  })
})

describe('reindexPaths (incremental file-watch fast path)', () => {
  it('re-indexes only the changed file and rebuilds cross-file edges (others untouched)', async () => {
    indexFileContent(A, aSrc) // alpha, gamma
    indexFileContent(B, bSrc) // beta
    rebuildEdges()
    expect(codeCallees('alpha').map((s) => s.name)).toContain('beta')

    // B changes on disk: beta now calls a new helper. A is NOT in the change set.
    const bSrc2 = 'export function beta() {\n  return delta()\n}\nexport function delta() {\n  return 3\n}'
    const n = await reindexPaths([B], async (f) => (f === B ? bSrc2 : ''))

    expect(n).toBe(2) // beta + delta re-extracted from B
    expect(codeSymbols('delta')).toHaveLength(1) // new symbol picked up
    expect(codeSymbols('alpha')).toHaveLength(1) // A left intact — not wiped
    expect(codeCallees('beta').map((s) => s.name)).toContain('delta') // edges rebuilt
    expect(codeCallees('alpha').map((s) => s.name)).toContain('beta') // cross-file edge still resolves
  })

  it("drops a deleted file's symbols and edges (readFile throws)", async () => {
    indexFileContent(A, aSrc)
    indexFileContent(B, bSrc)
    rebuildEdges()
    expect(codeCallers('beta').map((s) => s.name)).toContain('alpha')

    const n = await reindexPaths([B], async () => { throw new Error('ENOENT') }) // B deleted

    expect(n).toBe(0)
    expect(codeSymbols('beta')).toHaveLength(0) // removed
    expect(codeImpact('beta')).toEqual([]) // its edges gone
    expect(codeSymbols('alpha')).toHaveLength(1) // A intact
  })

  it('prunes but does not index a non-indexable path in the change set', async () => {
    indexFileContent(A, aSrc)
    rebuildEdges()
    const n = await reindexPaths(['/repo/.env'], async () => 'SECRET=aaaaaaaaaaaaaaaa')
    expect(n).toBe(0) // .env is on the secret denylist → skipped before it's read
    expect(codeSymbols('alpha')).toHaveLength(1) // unrelated symbols intact
  })
})

describe('reindexWatchedChange (watch action: incremental + full-sweep fallback)', () => {
  it('incrementally indexes the changed files, resolving relative paths against root', async () => {
    const root = path.join(dir, 'repo')
    const key = graphKeyForRoot(root)
    // The project has a graph: an edit with none starts the full build instead (W5-1, codeGraphW5.test.ts).
    await buildCodeGraph({ listFiles: async () => [path.join(root, B)], readFile: async () => bSrc, root }, key)
    await reindexWatchedChange(root, ['src/a.ts'], async () => aSrc)
    expect(codeSymbols('alpha', 50, key).map((s) => s.file)).toContain(path.join(root, 'src/a.ts'))
  })

  // WP6 W4-3: the watched folder is the project's root, so Explore reads a watched file's source. With no graph yet the
  // change starts the full build of that folder (W5-1). A regression pin for the root: it held before W5 too.
  it('pin: a watched change makes its folder the project root that Explore reads inside', async () => {
    const root = path.join(dir, 'watched')
    fs.mkdirSync(path.join(root, 'src'), { recursive: true })
    fs.writeFileSync(path.join(root, 'src/a.ts'), aSrc)
    execFileSync('git', ['init', '-q'], { cwd: root })
    execFileSync('git', ['add', '-A'], { cwd: root })
    const key = graphKeyForRoot(root)
    await reindexWatchedChange(root, ['src/a.ts'], async (f) => fs.promises.readFile(f, 'utf8'))
    expect((await codeExplore('alpha', undefined, key))?.source).toContain('function alpha')
  })

  it('falls back to a full repo re-sweep when the change set is empty (no throw on a non-repo)', async () => {
    initCodeGraph(dir)
    await expect(
      reindexWatchedChange(path.join(dir, 'not-a-repo'), [], async () => ''),
    ).resolves.toBeUndefined()
  })
})

describe('buildCodeGraph — tree-sitter integration + heuristic fallback', () => {
  it('extracts supported languages via AST and falls back to heuristic for the rest (mix)', async () => {
    const files = ['/repo/a.ts', '/repo/infra.tf']
    const contents: Record<string, string> = {
      '/repo/a.ts': 'export function alpha() { return beta() }\nexport function beta() { return 1 }',
      '/repo/infra.tf': 'resource "aws_s3_bucket" "b" {\n  bucket = "x"\n}',
    }
    const stats = await buildCodeGraph({ listFiles: async () => files, readFile: async (f) => contents[f] })
    expect(codeSymbols('alpha')).toHaveLength(1) // TS via tree-sitter
    expect(codeCallees('alpha').map((s) => s.name)).toContain('beta') // AST edge
    expect(stats.symbols).toBeGreaterThanOrEqual(2) // .tf added via heuristic — build didn't crash on the mix
  })
})
