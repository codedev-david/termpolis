// OF-37: a memory written, deleted or reloaded while the background HNSW build runs. Writes used to bump the
// build generation and throw the whole build away; only the next search started it again, and nothing saved the
// graph in between, so a store that was written to during its build (code ingest, conversation ingest, an agent's
// memory_write) kept no graph file and rebuilt it in full after every launch. Now the build queues the rows written
// while it runs and inserts the live ones before it publishes and saves; a reload that replaces the store still
// aborts it, and schedules exactly one rebuild.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  initSwarmMemory,
  memoryWrite,
  memoryDelete,
  memorySearch,
  reloadMemoryFromSync,
  _resetForTests,
  _setEmbeddingsAvailable,
  _setEmbedFnForTests,
  _setHnswThresholdForTests,
  _setHnswYieldMsForTests,
  _whenHnswSettledForTests,
  _isHnswReadyForTests,
  _setHnswRebuildDelayMsForTests,
  _hnswBuildsStartedForTests,
  _hnswTopKForTests,
} from '../../src/main/swarmMemory'

vi.mock('electron', () => ({ app: { getPath: () => '/fake' } }))
vi.mock('../../src/main/telemetry', () => ({ recordSwarmError: vi.fn() }))

// Deterministic, distinct, normalized 384-dim vector per text: no model needed.
function vec(text: string): number[] {
  let s = 2166136261 >>> 0
  for (let i = 0; i < text.length; i++) s = (Math.imul(s ^ text.charCodeAt(i), 16777619)) >>> 0
  const v = new Array(384)
  for (let i = 0; i < 384; i++) { s = (Math.imul(s, 1103515245) + 12345) >>> 0; v[i] = s / 0xffffffff - 0.5 }
  const norm = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1
  return v.map((x) => x / norm)
}
const embed = async (text: string): Promise<number[]> => vec(text)

/** The saved graph file's node rows, or null when there is no file. */
function savedRows(dir: string): number[] | null {
  const p = path.join(dir, 'memory-hnsw.json')
  if (!fs.existsSync(p)) return null
  return (JSON.parse(fs.readFileSync(p, 'utf8')) as { graph: { nodes: [number, number, number[]][] } }).graph.nodes.map(([r]) => r)
}

const tick = (): Promise<void> => new Promise<void>((r) => setImmediate(r))
const wait = (ms: number): Promise<void> => new Promise<void>((r) => setTimeout(r, ms))
/** Waits (up to 10 s) until `cond` holds; the side of a timing test where something must happen. */
async function until(cond: () => boolean): Promise<void> {
  const end = Date.now() + 10_000
  while (!cond() && Date.now() < end) await wait(5)
}
/** Ticks until a search-started build has published a fresh graph (the search embeds its query first). */
async function untilReady(maxTicks = 2000): Promise<void> {
  for (let i = 0; i < maxTicks && !_isHnswReadyForTests(); i++) { await tick(); await _whenHnswSettledForTests() }
}

let dir: string
let syncDir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hnsw-q-'))
  syncDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hnsw-q-sync-'))
  _resetForTests()
  _setEmbeddingsAvailable(true)
  _setEmbedFnForTests(embed)
  _setHnswThresholdForTests(5)
  _setHnswYieldMsForTests(0) // yield before every insert: the build really spans ticks
})
afterEach(async () => {
  vi.restoreAllMocks()
  _setEmbedFnForTests(null)
  await _resetForTests()
  for (const d of [dir, syncDir]) try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* ignore */ }
})

async function seed(n: number, tag = 'seeded'): Promise<string[]> {
  const ids: string[] = []
  for (let i = 0; i < n; i++) ids.push((await memoryWrite({ agentId: 'a', kind: 'fact', content: `${tag} memory ${i} on topic ${i * 7}` })).id)
  return ids
}

describe('OF-37: writes during the HNSW build', () => {
  it('(a) a write during a build gives a fresh graph that is saved, with no second search', async () => {
    initSwarmMemory(dir)
    await seed(30)
    void memorySearch({ query: 'seeded memory 3', limit: 5 }) // kicks the background build
    await tick(); await tick()
    expect(_isHnswReadyForTests()).toBe(false) // the build is still running
    await memoryWrite({ agentId: 'code-index', kind: 'note', content: 'a code chunk written while the graph builds' })
    await _whenHnswSettledForTests()

    expect(_isHnswReadyForTests()).toBe(true)
    const rows = savedRows(dir)
    expect(rows).not.toBeNull()
    expect(rows!.length).toBe(31) // the 30 seeded rows and the one written during the build
  })

  it('(b) a constant write stream still ends in a saved graph (no starvation)', async () => {
    initSwarmMemory(dir)
    await seed(40)
    let stop = false
    let streamed = 0
    const stream = (async () => {
      while (!stop) {
        await memoryWrite({ agentId: 'conversation', kind: 'note', content: `streamed chunk ${streamed++} of a long session` })
        await tick()
      }
    })()
    void memorySearch({ query: 'seeded memory 3', limit: 5 })
    await tick()
    const settled = await Promise.race([_whenHnswSettledForTests().then(() => 'settled'), wait(10_000).then(() => 'starved')])
    const readyWhileStreaming = _isHnswReadyForTests()
    stop = true
    await stream

    expect(settled).toBe('settled')
    expect(readyWhileStreaming).toBe(true)
    expect(savedRows(dir)).not.toBeNull()
    expect(streamed).toBeGreaterThan(1) // the stream really ran across the build
    // every row is in the graph: the ones written after the publish went in incrementally
    expect(_hnswTopKForTests(vec(`streamed chunk ${streamed - 1} of a long session`), 1)).toHaveLength(1)
    const all = await memorySearch({ query: `streamed chunk ${streamed - 1} of a long session`, limit: 1 })
    expect(all[0]?.content).toBe(`streamed chunk ${streamed - 1} of a long session`)
  })

  it('(c) a reload during a build schedules exactly one rebuild (debounced, no storm)', async () => {
    _setHnswRebuildDelayMsForTests(400)
    initSwarmMemory(dir, { syncDir })
    await seed(30)
    const before = _hnswBuildsStartedForTests()
    void memorySearch({ query: 'seeded memory 3', limit: 5 })
    await tick(); await tick()
    expect(_hnswBuildsStartedForTests()).toBe(before + 1)
    reloadMemoryFromSync(); reloadMemoryFromSync(); reloadMemoryFromSync() // three store swaps under one build
    await _whenHnswSettledForTests()
    expect(_isHnswReadyForTests()).toBe(false) // the aborted build published nothing
    expect(savedRows(dir)).toBeNull()

    await wait(100)
    expect(_hnswBuildsStartedForTests()).toBe(before + 1) // not before the delay
    await until(() => _hnswBuildsStartedForTests() > before + 1)
    expect(_hnswBuildsStartedForTests()).toBe(before + 2) // one rebuild, with no search
    await _whenHnswSettledForTests()
    expect(_isHnswReadyForTests()).toBe(true)
    expect(savedRows(dir)!.length).toBe(30)
    await wait(600)
    expect(_hnswBuildsStartedForTests()).toBe(before + 2) // and nothing after it
  })

  it('(c) a reload while the rebuild waits does not add a second one', async () => {
    _setHnswRebuildDelayMsForTests(100)
    initSwarmMemory(dir, { syncDir })
    await seed(30)
    const before = _hnswBuildsStartedForTests()
    void memorySearch({ query: 'seeded memory 3', limit: 5 })
    await tick(); await tick()
    reloadMemoryFromSync()
    await _whenHnswSettledForTests()
    reloadMemoryFromSync(); reloadMemoryFromSync() // no build runs now: nothing more is scheduled
    await until(() => _hnswBuildsStartedForTests() > before + 1)
    await _whenHnswSettledForTests()
    await wait(400)
    expect(_hnswBuildsStartedForTests()).toBe(before + 2)
    expect(_isHnswReadyForTests()).toBe(true)
  })

  it('(c) the scheduled rebuild finds a search-started build running and leaves it be', async () => {
    _setHnswRebuildDelayMsForTests(5)
    initSwarmMemory(dir, { syncDir })
    await seed(200)
    const before = _hnswBuildsStartedForTests()
    void memorySearch({ query: 'seeded memory 3', limit: 5 })
    await tick(); await tick()
    reloadMemoryFromSync()
    await _whenHnswSettledForTests()
    void memorySearch({ query: 'seeded memory 4', limit: 5 }) // a new build starts before the timer fires
    await tick(); await tick()
    expect(_hnswBuildsStartedForTests()).toBe(before + 2)
    await wait(30) // the timer fires mid-build: no second build
    await _whenHnswSettledForTests()
    expect(_hnswBuildsStartedForTests()).toBe(before + 2)
    expect(_isHnswReadyForTests()).toBe(true)
  })

  it('(c) builds that keep ending without a graph push the one rebuild back, never add to it', async () => {
    _setHnswRebuildDelayMsForTests(1000)
    initSwarmMemory(dir, { syncDir })
    await seed(200)
    const before = _hnswBuildsStartedForTests()
    void memorySearch({ query: 'seeded memory 3', limit: 5 })
    await tick(); await tick()
    reloadMemoryFromSync() // first build aborts: one rebuild scheduled
    await _whenHnswSettledForTests()
    await wait(500)
    void memorySearch({ query: 'seeded memory 4', limit: 5 }) // a search starts a build before the timer fires
    await tick(); await tick()
    reloadMemoryFromSync() // it aborts too: the pending rebuild is pushed back, not doubled
    await _whenHnswSettledForTests()
    expect(_hnswBuildsStartedForTests()).toBe(before + 2)
    await wait(750) // past the first timer's time, 250 ms short of the pushed-back one
    expect(_hnswBuildsStartedForTests()).toBe(before + 2)
    await until(() => _hnswBuildsStartedForTests() > before + 2)
    await _whenHnswSettledForTests()
    expect(_hnswBuildsStartedForTests()).toBe(before + 3)
    expect(_isHnswReadyForTests()).toBe(true)
    await wait(1200)
    expect(_hnswBuildsStartedForTests()).toBe(before + 3)
  })

  it('a reset drops a pending rebuild', async () => {
    _setHnswRebuildDelayMsForTests(40)
    initSwarmMemory(dir, { syncDir })
    await seed(30)
    expect(_hnswTopKForTests(vec('seeded memory 1'), 1)).toBeNull() // no graph yet
    void memorySearch({ query: 'seeded memory 3', limit: 5 })
    await tick(); await tick()
    reloadMemoryFromSync()
    await _whenHnswSettledForTests()
    await _resetForTests()
    await wait(200)
    expect(_hnswBuildsStartedForTests()).toBe(0) // the timer did not fire into the reset module
  })

  it('(d) a queued row that gets deleted is not inserted', async () => {
    initSwarmMemory(dir)
    await seed(30)
    void memorySearch({ query: 'seeded memory 3', limit: 5 })
    await tick(); await tick()
    const doomed = await memoryWrite({ agentId: 'a', kind: 'note', content: 'written then deleted while the graph builds' })
    const kept = await memoryWrite({ agentId: 'a', kind: 'note', content: 'written and kept while the graph builds' })
    memoryDelete(doomed.id)
    await _whenHnswSettledForTests()

    expect(_isHnswReadyForTests()).toBe(true)
    const rows = savedRows(dir)!
    expect(rows.length).toBe(31) // 30 seeded + the kept one; the deleted one was skipped
    const top = _hnswTopKForTests(vec('written then deleted while the graph builds'), 31)!
    expect(top).not.toContain(doomed.id)
    expect(top).toContain(kept.id)
  })

  it('a seeded row deleted after the build inserted it is counted dead, and the graph is still published and saved', async () => {
    initSwarmMemory(dir)
    const ids = await seed(30)
    void memorySearch({ query: 'seeded memory 3', limit: 5 })
    for (let i = 0; i < 10; i++) await tick() // the first rows are in
    memoryDelete(ids[0])
    await _whenHnswSettledForTests()
    expect(_isHnswReadyForTests()).toBe(true)
    expect(savedRows(dir)).not.toBeNull()
    const hits = await memorySearch({ query: 'seeded memory 0 on topic 0', limit: 10 })
    expect(hits.map((h) => h.id)).not.toContain(ids[0])
  })

  it('a prune during the build that leaves too many dead rows publishes a stale graph, saves nothing, and rebuilds once', async () => {
    _setHnswRebuildDelayMsForTests(20)
    initSwarmMemory(dir)
    const ids = await seed(200)
    const before = _hnswBuildsStartedForTests()
    void memorySearch({ query: 'seeded memory 3', limit: 5 })
    for (let i = 0; i < 80; i++) await tick() // the first 40 rows are in; the build is far from done
    expect(_hnswBuildsStartedForTests()).toBe(before + 1)
    expect(_isHnswReadyForTests()).toBe(false)
    for (const id of ids.slice(0, 40)) memoryDelete(id) // 40 dead of 160 live = 25% > the 15% repair ratio
    await _whenHnswSettledForTests()
    expect(_isHnswReadyForTests()).toBe(false)
    expect(savedRows(dir)).toBeNull()
    await until(() => _hnswBuildsStartedForTests() > before + 1)
    await _whenHnswSettledForTests()
    expect(_hnswBuildsStartedForTests()).toBe(before + 2)
    expect(_isHnswReadyForTests()).toBe(true)
    expect(savedRows(dir)!.length).toBe(160)
  })

  it('(e) search equivalence: top-k from the queued-insert graph equals a full rebuild on a fixed seed', async () => {
    const seeded = (): void => {
      let s = 12345
      vi.spyOn(Math, 'random').mockImplementation(() => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646 })
    }
    initSwarmMemory(dir)
    await seed(150)
    seeded()
    void memorySearch({ query: 'seeded memory 3', limit: 5 })
    await tick(); await tick()
    const queued: string[] = []
    for (let i = 0; i < 40; i++) queued.push((await memoryWrite({ agentId: 'a', kind: 'note', content: `queued while building ${i} about area ${i * 3}` })).content)
    await _whenHnswSettledForTests()
    expect(_isHnswReadyForTests()).toBe(true)
    const queries = [...queued.slice(0, 10), 'seeded memory 7 on topic 49', 'seeded memory 120 on topic 840', 'an unrelated query about trains']
    const fromQueue = queries.map((q) => _hnswTopKForTests(vec(q), 10))

    // A full rebuild of the same store, from the same rows, on the same seed.
    vi.restoreAllMocks()
    await _resetForTests()
    fs.rmSync(path.join(dir, 'memory-hnsw.json'), { force: true })
    _setEmbeddingsAvailable(true)
    _setEmbedFnForTests(embed)
    _setHnswThresholdForTests(5)
    _setHnswYieldMsForTests(0)
    initSwarmMemory(dir)
    seeded()
    void memorySearch({ query: 'seeded memory 3', limit: 5 })
    await untilReady()
    expect(_isHnswReadyForTests()).toBe(true)
    expect(savedRows(dir)!.length).toBe(190)
    const fromRebuild = queries.map((q) => _hnswTopKForTests(vec(q), 10))

    expect(fromQueue.every((t) => t !== null && t.length === 10)).toBe(true)
    expect(fromQueue).toEqual(fromRebuild)
  })
})
