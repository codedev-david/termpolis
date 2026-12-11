// OF-38: the saved graph is keyed by this session's store rows, but the next launch numbers the rows afresh, without
// the gaps deletes left. The file's fingerprint covers only the entry ids, so it still matched and the graph loaded
// mis-wired: live memories it no longer reached were silently missing from search. The file now carries the entry id
// of every graph node, and the load maps each node to the row that entry has now. A file without that map (one saved
// before it existed) or with a broken one is rebuilt once.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  initSwarmMemory,
  memoryWrite,
  memoryDelete,
  memorySearch,
  persistMemoryIndex,
  _resetForTests,
  _setEmbeddingsAvailable,
  _setEmbedFnForTests,
  _setHnswThresholdForTests,
  _setHnswYieldMsForTests,
  _whenHnswSettledForTests,
  _isHnswReadyForTests,
  _hnswTopKForTests,
  _hnswBuildsStartedForTests,
} from '../../src/main/swarmMemory'

vi.mock('electron', () => ({ app: { getPath: () => '/fake' } }))
vi.mock('../../src/main/telemetry', () => ({ recordSwarmError: vi.fn() }))

function vec(text: string): number[] {
  let s = 2166136261 >>> 0
  for (let i = 0; i < text.length; i++) s = (Math.imul(s ^ text.charCodeAt(i), 16777619)) >>> 0
  const v = new Array(384)
  for (let i = 0; i < 384; i++) { s = (Math.imul(s, 1103515245) + 12345) >>> 0; v[i] = s / 0xffffffff - 0.5 }
  const n = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1
  return v.map((x) => x / n)
}
const tick = (): Promise<void> => new Promise<void>((r) => setImmediate(r))
const text = (i: number): string => `relaunch memory ${i} item ${i * 11}`

let dir: string
const file = (): string => path.join(dir, 'memory-hnsw.json')
type Saved = { fp: string; ids?: unknown; graph: { nodes: [number, number, number[]][] } }
const readSaved = (): Saved => JSON.parse(fs.readFileSync(file(), 'utf8')) as Saved
const writeSaved = (o: unknown): void => fs.writeFileSync(file(), JSON.stringify(o))

/** A fresh module state over the same folder: what a relaunch sees. */
async function launch(): Promise<void> {
  await _resetForTests()
  _setEmbeddingsAvailable(true)
  _setEmbedFnForTests(async (t) => vec(t))
  _setHnswThresholdForTests(5)
  _setHnswYieldMsForTests(0)
  initSwarmMemory(dir)
}
/** Searches, then ticks until the graph is ready (loaded or built). */
async function graphUp(): Promise<void> {
  void memorySearch({ query: 'relaunch memory 1', limit: 5 })
  for (let i = 0; i < 3000 && !_isHnswReadyForTests(); i++) { await tick(); await _whenHnswSettledForTests() }
  expect(_isHnswReadyForTests()).toBe(true)
}
/** The live memories that are not the top graph hit for their own text. */
function lost(ids: (string | null)[]): number[] {
  const out: number[] = []
  ids.forEach((id, i) => { if (id !== null && _hnswTopKForTests(vec(text(i)), 1)?.[0] !== id) out.push(i) })
  return out
}

/** 100 memories; 10 deleted before the build (row gaps), 1 after it (a dead graph node); graph saved. */
async function gappedSession(): Promise<(string | null)[]> {
  await launch()
  const ids: (string | null)[] = []
  for (let i = 0; i < 100; i++) ids.push((await memoryWrite({ agentId: 'a', kind: 'fact', content: text(i) })).id)
  for (let i = 0; i < 10; i++) { memoryDelete(ids[i]!); ids[i] = null }
  await graphUp()
  memoryDelete(ids[50]!); ids[50] = null
  persistMemoryIndex()
  expect(fs.existsSync(file())).toBe(true)
  return ids
}

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hnsw-map-')) })
afterEach(async () => {
  _setEmbedFnForTests(null)
  await _resetForTests()
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
})

describe('OF-38: the saved graph is mapped to the rows of the next launch', () => {
  it('(1) after a relaunch over a store with gaps, every live memory is the top hit for its own text', async () => {
    const ids = await gappedSession()
    expect(lost(ids)).toEqual([]) // in the session that built it
    await launch()
    await graphUp()
    expect(_hnswBuildsStartedForTests()).toBe(0) // the saved graph was loaded, not rebuilt
    expect(lost(ids)).toEqual([])
    const hits = await memorySearch({ query: text(15), limit: 1 })
    expect(hits[0]?.id).toBe(ids[15])
  })

  it('(2) a clean relaunch triggers no rebuild, twice over', async () => {
    const ids = await gappedSession()
    for (let n = 0; n < 2; n++) {
      await launch()
      await graphUp()
      expect(_hnswBuildsStartedForTests()).toBe(0)
      expect(lost(ids)).toEqual([])
      persistMemoryIndex()
    }
  })

  it('(2) a relaunch with no gaps and no deletes loads the graph too', async () => {
    await launch()
    const ids: string[] = []
    for (let i = 0; i < 60; i++) ids.push((await memoryWrite({ agentId: 'a', kind: 'fact', content: text(i) })).id)
    await graphUp()
    await launch()
    await graphUp()
    expect(_hnswBuildsStartedForTests()).toBe(0)
    expect(lost(ids)).toEqual([])
  })

  const broken: [string, (s: Saved) => unknown][] = [
    ['a short map', (s) => (s.ids as unknown[]).slice(1)],
    ['a map that is not a list', () => ({ 0: 'x' })],
    ['a map with a number in it', (s) => (s.ids as unknown[]).map((v, i) => (i === 3 ? 7 : v))],
    ['a map that names one memory twice', (s) => (s.ids as unknown[]).map((v, i, a) => (i === 4 ? a[5] : v))],
  ]
  for (const [what, breakIt] of broken) {
    it(`(3) ${what} is rejected and the graph rebuilt, and the rebuilt one is saved with a good map`, async () => {
      const ids = await gappedSession()
      const s = readSaved()
      writeSaved({ ...s, ids: breakIt(s) })
      await launch()
      await graphUp()
      expect(_hnswBuildsStartedForTests()).toBe(1)
      expect(lost(ids)).toEqual([])
      const again = readSaved()
      expect(Array.isArray(again.ids)).toBe(true)
      expect((again.ids as unknown[]).length).toBe(again.graph.nodes.length)
    })
  }

  it('a map naming a memory the store does not hold drops that node and inserts the live memory it left out', async () => {
    const ids = await gappedSession()
    const s = readSaved()
    const named = s.ids as (string | null)[]
    const i = named.indexOf(ids[20])
    writeSaved({ ...s, ids: named.map((v, j) => (j === i ? 'no-such-memory' : v)) })
    await launch()
    await graphUp()
    expect(_hnswBuildsStartedForTests()).toBe(0) // still loaded: one node is all it costs
    expect(lost(ids)).toEqual([])
  })

  it('(4) an old file with no map is rebuilt once, then loads normally on the next relaunch', async () => {
    const ids = await gappedSession()
    const s = readSaved()
    delete s.ids
    writeSaved(s) // the format before OF-38: { fp, graph }
    await launch()
    await graphUp()
    expect(_hnswBuildsStartedForTests()).toBe(1)
    expect(lost(ids)).toEqual([])
    await launch()
    await graphUp()
    expect(_hnswBuildsStartedForTests()).toBe(0)
    expect(lost(ids)).toEqual([])
  })

  it('the saved map names each node\'s memory, and a node deleted after the build as null', async () => {
    const ids = await gappedSession()
    const s = readSaved()
    const named = s.ids as (string | null)[]
    expect(named.length).toBe(s.graph.nodes.length)
    expect(named.filter((v) => v === null)).toHaveLength(1) // the one deleted after the build
    expect(new Set(named.filter((v) => v !== null))).toEqual(new Set(ids.filter((v) => v !== null)))
  })
})
