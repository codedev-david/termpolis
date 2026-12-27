// What a watched edit costs the main process, which pumps every terminal. Each saved source file used to rebuild every
// call edge of the project's graph and write the whole graph out again: 260-400 ms on a 46 MB graph, seconds on a bigger
// one, and an agent saves files all day. Now the edges are built when something asks for them, and watched edits are
// saved together, a minute after the first of them or when the app quits.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  ALL_REPOS,
  CODE_SAVE_MS,
  _resetCodeGraphForTests,
  allCodeGraphStats,
  buildCodeGraph,
  codeCallees,
  codeCallers,
  codeGraphReady,
  codeGraphStats,
  codeGraphSweepCounters,
  codeSymbols,
  flushCodeGraphSaves,
  graphKeyForRoot,
  initCodeGraph,
  persistCodeGraph,
  reindexWatchedChange,
} from '../../src/main/codeGraph'

let base = ''
let dir = ''
let root = ''
let key = ''
const read = (f: string): Promise<string> => fs.promises.readFile(f, 'utf8')
const edgeBuilds = (): number => codeGraphSweepCounters().edgeBuilds
const saved = (k = key): string => fs.readFileSync(path.join(dir, `code-graph-${k}.json`), 'utf8')

function write(name: string, body: string): void {
  fs.writeFileSync(path.join(root, name), body)
}
async function build(): Promise<void> {
  const files = fs.readdirSync(root).map((f) => path.join(root, f))
  await buildCodeGraph({ listFiles: async () => files, readFile: read, root }, key)
}
async function edit(name: string, body: string): Promise<void> {
  write(name, body)
  await reindexWatchedChange(root, [name], read)
}

beforeEach(async () => {
  _resetCodeGraphForTests()
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cg-cost-')))
  dir = path.join(base, 'graphs')
  root = path.join(base, 'app')
  fs.mkdirSync(dir)
  fs.mkdirSync(root)
  key = graphKeyForRoot(root)
  write('a.ts', 'export function alpha() { return beta() }\n')
  write('b.ts', 'export function beta() { return 1 }\n')
  initCodeGraph(dir)
  await build()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
  _resetCodeGraphForTests()
  fs.rmSync(base, { recursive: true, force: true })
})

describe('a watched edit', () => {
  it('builds no edges until something asks for them, and then the right ones, once', async () => {
    const before = edgeBuilds()
    await edit('c.ts', 'export function gamma() { return beta() }\n')
    await edit('d.ts', 'export function delta() { return beta() }\n')
    expect(edgeBuilds()).toBe(before)
    expect(codeCallers('beta', key).map((s) => s.name).sort()).toEqual(['alpha', 'delta', 'gamma'])
    expect(codeCallees('gamma', key).map((s) => s.name)).toEqual(['beta'])
    expect(codeGraphStats(key).edges).toBe(3)
    expect(edgeBuilds()).toBe(before + 1)
  })

  it('leaves no edge to a function it took away', async () => {
    expect(codeCallees('alpha', key)).toHaveLength(1)
    await edit('b.ts', 'export const nothing = 1\n')
    expect(codeCallees('alpha', key)).toEqual([])
    expect(codeGraphStats(key).edges).toBe(0)
  })

  it('is saved with the others a minute after the first of them, however many come', async () => {
    const built = saved()
    await edit('c.ts', 'export function gamma() { return 1 }\n')
    await vi.advanceTimersByTimeAsync(CODE_SAVE_MS - 1)
    await edit('d.ts', 'export function delta() { return 1 }\n')
    expect(saved()).toBe(built)
    await vi.advanceTimersByTimeAsync(1)
    vi.useRealTimers()
    await vi.waitFor(() => { expect(saved()).toContain('gamma') })
    expect(saved()).toContain('delta')
  })

  it('is saved at once when the app is quitting, and there is nothing left to save after', async () => {
    await edit('c.ts', 'export function gamma() { return 1 }\n')
    const going = flushCodeGraphSaves()
    expect(going).not.toBeNull()
    await going
    expect(saved()).toContain('gamma')
    expect(flushCodeGraphSaves()).toBeNull()
  })

  it('is not saved a second time when the graph was saved meanwhile', async () => {
    await edit('c.ts', 'export function gamma() { return 1 }\n')
    await persistCodeGraph(key)
    expect(saved()).toContain('gamma')
    expect(flushCodeGraphSaves()).toBeNull()
  })

  it('of a graph a reload dropped is not saved over the reloaded one', async () => {
    await edit('c.ts', 'export function gamma() { return 1 }\n')
    initCodeGraph(dir)
    await codeGraphReady()
    expect(flushCodeGraphSaves()).toBeNull()
  })
})

describe('the counts of every graph', () => {
  it('are the same as counted at once, with a turn of the event loop between graphs', async () => {
    const other = path.join(base, 'lib')
    fs.mkdirSync(other)
    fs.writeFileSync(path.join(other, 'x.ts'), 'export function xa() { return xb() }\nexport function xb() { return 1 }\n')
    await buildCodeGraph({ listFiles: async () => [path.join(other, 'x.ts')], readFile: read, root: other }, graphKeyForRoot(other))
    initCodeGraph(dir)
    await codeGraphReady()
    const before = edgeBuilds()
    const turns: number[] = []
    let going = true
    const watch = (): void => { turns.push(edgeBuilds()); if (going) setImmediate(watch) }
    setImmediate(watch)
    const counts = await allCodeGraphStats()
    going = false
    expect(turns).toContain(before + 1) // the loop ran after the first graph's edges and before the second's
    expect(counts).toEqual({ files: 3, symbols: 4, edges: 2 })
    expect(codeGraphStats(ALL_REPOS)).toEqual(counts)
  })
})

describe('a big graph', () => {
  it('is turned into text in slices, the event loop running between them, and the file holds one whole graph', async () => {
    for (let i = 0; i < 30; i++) {
      write(`f${i}.ts`, Array.from({ length: 100 }, (_, n) => `export function f${i}_${n}() { return beta() }`).join('\n'))
    }
    const real = JSON.stringify
    let run = 0
    let worst = 0
    const spy = vi.spyOn(JSON, 'stringify').mockImplementation(((v: unknown, ...rest: []) => {
      const list = (v as { symbols?: unknown } | null)?.symbols ?? v // the whole graph, or a slice of its symbols
      if (Array.isArray(list) && (list[0] as { refs?: unknown } | undefined)?.refs) {
        if (run === 0) setImmediate(() => { run = 0 })
        run += list.length
        worst = Math.max(worst, run)
      }
      return real(v, ...rest)
    }) as typeof JSON.stringify)
    try {
      await build()
    } finally {
      spy.mockRestore()
    }
    expect(worst).toBeGreaterThan(0)
    expect(worst).toBeLessThanOrEqual(1000)
    const file = JSON.parse(saved()) as { root: string; symbols: Array<{ name: string }>; imports: unknown[] }
    expect(file.root).toBe(root)
    expect(file.symbols.map((s) => s.name)).toEqual(expect.arrayContaining(['alpha', 'f0_0', 'f29_99']))
    expect(file.symbols).toHaveLength(codeSymbols('', 1e6, key).length)
    expect(file.imports).toHaveLength(32)
  })
})
