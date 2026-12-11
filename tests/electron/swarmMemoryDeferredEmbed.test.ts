// OF-25: a background-lane write (ingest, notes, reflection, code index) is persisted at once WITHOUT its vector, and the
// vector is embedded later, while nobody types, then appended as an {"embPatch":{id,emb}} line. A typing pulse stops a
// queued embed in flight (localEmbedder's deferBackgroundEmbeds); the id goes back on the queue, and one stopped 3 times
// waits for 2 s of quiet. A write someone waits on (the interactive lane) still embeds before it persists.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

vi.mock('electron', () => ({ app: { getPath: () => '/fake' } }))
vi.mock('../../src/main/telemetry', () => ({ recordSwarmError: vi.fn() }))

import {
  initSwarmMemory,
  memoryWrite,
  memoryList,
  memoryBackfillVectors,
  compactSelfShard,
  encodeEmbedding,
  setDeferredEmbeds,
  deferredEmbedStats,
  _drainEmbedQueueForTests,
  _resetForTests,
  _setEmbeddingsAvailable,
  _setEmbedFnForTests,
  _vectorStoreSizeForTests,
} from '../../src/main/swarmMemory'
import { runAsBackgroundEmbeds, EmbedDeferred, setWorkerSpawner, deferBackgroundEmbeds, _resetEmbedderForTests } from '../../src/main/localEmbedder'
import { recordSwarmError } from '../../src/main/telemetry'
import { noteTyping, resetTypingQuiet } from '../../src/main/typingQuiet'
import { edgesFrom } from '../../src/main/memoryGraph'

let dir: string
const storeFile = (): string => path.join(dir, 'swarm-memory.jsonl')
const lines = (): Array<Record<string, unknown>> =>
  fs.readFileSync(storeFile(), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as Record<string, unknown>)
const bg = <T>(fn: () => Promise<T>): Promise<T> => runAsBackgroundEmbeds(fn)
async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !cond(); i++) await new Promise((r) => setTimeout(r, 5))
  expect(cond()).toBe(true)
}

/** A deterministic unit vector from the text, so two stores embed the same words to the same bytes. */
function vecOf(text: string): number[] {
  const v = new Array(384).fill(0)
  for (let i = 0; i < text.length; i++) v[(text.charCodeAt(i) * 7 + i) % 384] += 1
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1
  return v.map((x) => x / n)
}

/** A new process on `dir`: the embed seam is set before the load, which may queue embeds of its own. */
async function freshStore(deferred: boolean, embedFn: ((t: string) => Promise<number[] | null>) | null = null, available: boolean | null = null): Promise<void> {
  await _resetForTests()
  _resetEmbedderForTests()
  resetTypingQuiet()
  _setEmbeddingsAvailable(available)
  _setEmbedFnForTests(embedFn)
  setDeferredEmbeds(deferred)
  initSwarmMemory(dir)
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'of25-defer-'))
  await freshStore(true)
})
afterEach(async () => {
  await _resetForTests()
  _resetEmbedderForTests()
  resetTypingQuiet()
  vi.restoreAllMocks()
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
})

describe('persist first (background lane)', () => {
  it('a background write lands on disk at once with no vector and no embed; the vector follows as an embPatch line', async () => {
    const embedFn = vi.fn(async (t: string) => vecOf(t))
    _setEmbedFnForTests(embedFn)
    noteTyping(Date.now()) // someone is typing: the embed must wait
    const e = await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'a conversation chunk' }))
    expect(embedFn).not.toHaveBeenCalled()
    const add = lines().find((l) => l.id === e.id)
    expect(add).toBeTruthy()
    expect(add?.emb).toBeUndefined()
    expect(add?.embedding).toBeUndefined()
    expect(_vectorStoreSizeForTests()).toBe(0)
    expect(memoryList().map((x) => x.id)).toContain(e.id) // findable by words at once
    await _drainEmbedQueueForTests()
    expect(embedFn).toHaveBeenCalledTimes(1)
    expect(_vectorStoreSizeForTests()).toBe(1)
    const patch = lines().find((l) => l.embPatch)
    expect(patch).toEqual({ embPatch: { id: e.id, emb: encodeEmbedding(vecOf('a conversation chunk')) } })
  })

  it('an embPatch line has none of the keys a pre-change reader acts on, so an older version skips it', async () => {
    _setEmbedFnForTests(async (t) => vecOf(t))
    await bg(() => memoryWrite({ agentId: 'ingest', kind: 'note', content: 'old reader check' }))
    await _drainEmbedQueueForTests()
    const patch = lines().find((l) => l.embPatch) as Record<string, unknown>
    // classifyShardLine before OF-25 acts only on: deleted, deletedHash, codeRefsPatch, patch, clearedIds, clearedBefore,
    // reinforce, or id + content (an add). Anything else is 'skip'.
    expect(Object.keys(patch)).toEqual(['embPatch'])
  })

  it('a write someone waits on (not the background lane) still embeds before it persists, deferral on or off', async () => {
    const embedFn = vi.fn(async (t: string) => vecOf(t))
    _setEmbedFnForTests(embedFn)
    noteTyping(Date.now())
    const e = await memoryWrite({ agentId: 'agent', kind: 'decision', content: 'an interactive decision' })
    expect(embedFn).toHaveBeenCalledTimes(1)
    expect(lines().find((l) => l.id === e.id)?.emb).toBe(encodeEmbedding(vecOf('an interactive decision')))
    expect(lines().some((l) => l.embPatch)).toBe(false)
  })

  it('with deferral off (in-process store, main), a background write embeds inline as before', async () => {
    const embedFn = vi.fn(async (t: string) => vecOf(t))
    await freshStore(false, embedFn)
    const e = await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'inline as before' }))
    expect(embedFn).toHaveBeenCalledTimes(1)
    expect(lines().find((l) => l.id === e.id)?.emb).toBe(encodeEmbedding(vecOf('inline as before')))
  })

  it('with the embedder known dead, a background write queues nothing', async () => {
    _setEmbeddingsAvailable(false)
    const embedFn = vi.fn(async (t: string) => vecOf(t))
    _setEmbedFnForTests(embedFn)
    await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'keyword only' }))
    expect(deferredEmbedStats().queued).toBe(0)
  })
})

describe('the gate: a queued embed starts only after 500 ms without a key', () => {
  it('waits for the quiet period, measured from the last key', async () => {
    const calls: number[] = []
    _setEmbedFnForTests(async (t) => { calls.push(Date.now()); return vecOf(t) })
    const typedAt = Date.now()
    noteTyping(typedAt)
    await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'gated chunk' }))
    await new Promise((r) => setTimeout(r, 150))
    noteTyping(Date.now()) // still typing: the clock starts again
    const lastKey = Date.now()
    await _drainEmbedQueueForTests()
    expect(calls).toHaveLength(1)
    expect(calls[0] - lastKey).toBeGreaterThanOrEqual(500 - 20) // timer granularity on Windows
  })
})

describe('the kill: a stopped embed is re-queued, not lost and not counted as a failure', () => {
  it('re-queues an embed stopped by a pulse; stopped 3 times, it waits for 2 s of quiet', async () => {
    const calls: number[] = []
    let n = 0
    _setEmbedFnForTests(async (t) => {
      calls.push(Date.now())
      if (++n <= 3) { noteTyping(Date.now()); throw new EmbedDeferred() } // the pulse that stopped it
      return vecOf(t)
    })
    const e = await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'stopped three times' }))
    await _drainEmbedQueueForTests()
    expect(calls).toHaveLength(4)
    expect(calls[1] - calls[0]).toBeGreaterThanOrEqual(500 - 20)
    expect(calls[2] - calls[1]).toBeGreaterThanOrEqual(500 - 20)
    expect(calls[2] - calls[1]).toBeLessThan(2000)
    expect(calls[3] - calls[2]).toBeGreaterThanOrEqual(2000 - 20)
    expect(deferredEmbedStats()).toMatchObject({ kills: 3, landed: 1, queued: 0 })
    expect(_vectorStoreSizeForTests()).toBe(1)
    expect(lines().filter((l) => l.embPatch)).toHaveLength(1)
    expect((lines().find((l) => l.embPatch)?.embPatch as { id: string }).id).toBe(e.id)
  }, 10_000)

  it('a deferred embed does not latch the store to keyword-only', async () => {
    let n = 0
    _setEmbedFnForTests(async (t) => { if (++n === 1) throw new EmbedDeferred(); return vecOf(t) })
    await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'once stopped' }))
    await _drainEmbedQueueForTests()
    expect(_vectorStoreSizeForTests()).toBe(1)
    // a later background write still defers (it would embed inline, or not at all, had the store latched off)
    await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'second chunk' }))
    expect(deferredEmbedStats().queued).toBe(1)
  })
})

describe('crash recovery and reload', () => {
  it('a write whose vector never landed (the app quit or crashed) is re-queued at the next load and embedded', async () => {
    const embedFn = vi.fn(async (t: string) => vecOf(t))
    _setEmbedFnForTests(embedFn)
    noteTyping(Date.now() + 60_000) // typing "forever": the embed never runs before the "crash"
    const e = await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'lost to a crash' }))
    expect(embedFn).not.toHaveBeenCalled()
    // crash: the process goes away with the queue
    await freshStore(true, embedFn)
    await _drainEmbedQueueForTests()
    expect(embedFn).toHaveBeenCalledTimes(1)
    expect(_vectorStoreSizeForTests()).toBe(1)
    expect((lines().find((l) => l.embPatch)?.embPatch as { id: string }).id).toBe(e.id)
    // the next load reads the vector from the patch: nothing to embed
    const again = vi.fn(async (t: string) => vecOf(t))
    await freshStore(true, again)
    expect(_vectorStoreSizeForTests()).toBe(1)
    await _drainEmbedQueueForTests()
    expect(again).not.toHaveBeenCalled()
  })

  it('patched and inline vectors are byte-equal: on disk, after reload, and after compaction', async () => {
    const content = 'the same words in two stores'
    // inline store
    await freshStore(false, async (t) => vecOf(t))
    await memoryWrite({ agentId: 'ingest', kind: 'message', content })
    const inlineEmb = lines().find((l) => l.content === content)?.emb
    expect(typeof inlineEmb).toBe('string')
    // deferred store
    const inlineDir = dir
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'of25-defer-b-'))
    try {
      await freshStore(true, async (t) => vecOf(t))
      await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content }))
      await _drainEmbedQueueForTests()
      expect((lines().find((l) => l.embPatch)?.embPatch as { emb: string }).emb).toBe(inlineEmb)
      // reload with no embedder at all: the vector comes from the patch, and compaction bakes it into the add line
      await freshStore(false, null, false)
      expect(_vectorStoreSizeForTests()).toBe(1)
      expect(compactSelfShard({ force: true }).compacted).toBe(true)
      const after = lines()
      expect(after.some((l) => l.embPatch)).toBe(false)
      expect(after.find((l) => l.content === content)?.emb).toBe(inlineEmb)
    } finally {
      try { fs.rmSync(inlineDir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  })

  it('a patch for an entry that is gone (deleted, or never loaded) is ignored; a patch never overwrites a vector', async () => {
    fs.writeFileSync(storeFile(), [
      JSON.stringify({ id: 'mem-1', ts: 1, agentId: 'a', kind: 'note', content: 'has its own vector', hash: 'h1', emb: encodeEmbedding(vecOf('own')) }),
      JSON.stringify({ embPatch: { id: 'mem-1', emb: encodeEmbedding(vecOf('other')) } }),
      JSON.stringify({ embPatch: { id: 'mem-gone', emb: encodeEmbedding(vecOf('x')) } }),
      JSON.stringify({ embPatch: { id: 'mem-1' } }),
      JSON.stringify({ embPatch: 'junk' }),
      '',
    ].join('\n'))
    await freshStore(false, null, false)
    expect(memoryList().map((e) => e.id)).toEqual(['mem-1'])
    expect(_vectorStoreSizeForTests()).toBe(1)
    compactSelfShard({ force: true })
    expect(lines().find((l) => l.id === 'mem-1')?.emb).toBe(encodeEmbedding(vecOf('own')))
  })
})

describe('what the deferred vector still does', () => {
  it('links a curated memory to its neighbours when its vector lands', async () => {
    _setEmbedFnForTests(async () => vecOf('one shared vector'))
    const a = await bg(() => memoryWrite({ agentId: 'ingest', kind: 'fact', content: 'first fact' }))
    await _drainEmbedQueueForTests()
    const b = await bg(() => memoryWrite({ agentId: 'ingest', kind: 'fact', content: 'second fact' }))
    await _drainEmbedQueueForTests()
    expect(edgesFrom(b.id).map((x) => x.to)).toContain(a.id)
  })

  it('a dedup hit on a vectorless entry queues it instead of embedding inline', async () => {
    _setEmbeddingsAvailable(false)
    await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'written in an outage' }))
    _setEmbeddingsAvailable(null)
    const embedFn = vi.fn(async (t: string) => vecOf(t))
    _setEmbedFnForTests(embedFn)
    noteTyping(Date.now())
    await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'written in an outage' }))
    expect(embedFn).not.toHaveBeenCalled()
    await _drainEmbedQueueForTests()
    expect(embedFn).toHaveBeenCalledTimes(1)
    expect(_vectorStoreSizeForTests()).toBe(1)
  })

  it('an entry deleted before its vector lands gets no patch', async () => {
    const { memoryDelete } = await import('../../src/main/swarmMemory')
    _setEmbedFnForTests(async (t) => vecOf(t))
    noteTyping(Date.now())
    const e = await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'deleted soon' }))
    memoryDelete(e.id)
    await _drainEmbedQueueForTests()
    expect(lines().some((l) => l.embPatch)).toBe(false)
    expect(_vectorStoreSizeForTests()).toBe(0)
  })

  it('memoryBackfillVectors queues the newest vectorless entries, up to its bound', async () => {
    await freshStore(false, null, false)
    for (let i = 0; i < 5; i++) await memoryWrite({ agentId: 'a', kind: 'note', content: `outage note ${i}` })
    _setEmbeddingsAvailable(null)
    const embedFn = vi.fn(async (t: string) => vecOf(t))
    _setEmbedFnForTests(embedFn)
    expect(memoryBackfillVectors(3)).toBe(3)
    expect(memoryBackfillVectors(3)).toBe(2) // the queued three are skipped, the two left are queued
    expect(memoryBackfillVectors(3)).toBe(0)
    await _drainEmbedQueueForTests()
    expect(embedFn.mock.calls.map((c) => c[0])).toEqual(['outage note 4', 'outage note 3', 'outage note 2', 'outage note 1', 'outage note 0'])
    expect(_vectorStoreSizeForTests()).toBe(5)
    expect(lines().filter((l) => l.embPatch)).toHaveLength(5)
  })
})

describe('the queue against a changing store', () => {
  it('through the real embedder: a pulse stops the worker mid-embed, the entry is re-queued, and lands from the next worker', async () => {
    const made: Array<{ answer: ((v: number[] | null) => void) | null }> = []
    setWorkerSpawner(() => {
      const me: { answer: ((v: number[] | null) => void) | null } = { answer: null }
      made.push(me)
      const first = made.length === 1
      return {
        embed: (t: string) => (first ? new Promise<number[] | null>((r) => { me.answer = r }) : Promise.resolve(vecOf(t))),
        dispose: () => { setTimeout(() => me.answer?.(null), 0) }, // embedWorker: an embed in flight answers null on exit
      }
    }, { backgroundOnly: true })
    try {
      const e = await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'through the worker' }))
      await until(() => made[0]?.answer != null)
      noteTyping(Date.now())
      expect(deferBackgroundEmbeds()).toBe(true)
      await _drainEmbedQueueForTests()
      expect(made).toHaveLength(2)
      expect(deferredEmbedStats()).toMatchObject({ kills: 1, landed: 1, queued: 0 })
      expect(lines().find((l) => l.embPatch)).toEqual({ embPatch: { id: e.id, emb: encodeEmbedding(vecOf('through the worker')) } })
    } finally {
      setWorkerSpawner(null)
    }
  })

  it('the embedder found dead while entries wait: the queue is emptied, nothing is patched', async () => {
    _setEmbedFnForTests(null)
    noteTyping(Date.now())
    await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'waiting one' }))
    await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'waiting two' }))
    expect(deferredEmbedStats().queued).toBe(2)
    _setEmbeddingsAvailable(false)
    await _drainEmbedQueueForTests()
    expect(deferredEmbedStats()).toMatchObject({ queued: 0, landed: 0 })
    expect(lines().some((l) => l.embPatch)).toBe(false)
  })

  it('entries deleted while they wait are skipped', async () => {
    const { memoryDelete } = await import('../../src/main/swarmMemory')
    const embedFn = vi.fn(async (t: string) => vecOf(t))
    _setEmbedFnForTests(embedFn)
    noteTyping(Date.now())
    const a = await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'first to go' }))
    const b = await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'second to go' }))
    memoryDelete(a.id)
    memoryDelete(b.id)
    await _drainEmbedQueueForTests()
    expect(embedFn.mock.calls.length).toBeLessThanOrEqual(1) // the one already waiting for quiet may embed; neither lands
    expect(lines().some((l) => l.embPatch)).toBe(false)
    expect(deferredEmbedStats().queued).toBe(0)
  })

  it('a store reopened while an embed is in flight: the old embed lands nowhere, the reload queues the entry again', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let started = false
    _setEmbedFnForTests(async (t) => { started = true; await gate; return vecOf(t) })
    await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'in flight at reopen' }))
    await until(() => started)
    await freshStore(true, async (t) => vecOf(t))
    release()
    await _drainEmbedQueueForTests()
    await new Promise((r) => setTimeout(r, 20)) // the old drainer's last step
    expect(lines().filter((l) => l.embPatch)).toHaveLength(1)
    expect(_vectorStoreSizeForTests()).toBe(1)
  })

  it('a store reopened while a stopped embed unwinds: the old drain ends, the drain of the reload lands the entry once', async () => {
    let calls = 0
    _setEmbedFnForTests(async (t) => {
      calls++
      if (calls === 1) { initSwarmMemory(dir); throw new EmbedDeferred() } // reopened, then stopped for typing
      return vecOf(t)
    })
    await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'stopped at reopen' }))
    await until(() => calls >= 2)
    await _drainEmbedQueueForTests()
    await new Promise((r) => setTimeout(r, 20))
    expect(lines().filter((l) => l.embPatch)).toHaveLength(1)
    expect(deferredEmbedStats()).toMatchObject({ kills: 1, landed: 1, queued: 0 }) // the stop is counted; the old drain retried nothing
    expect(calls).toBe(2)
  })

  it('a failure inside the drain is reported, and the next write starts a new drain', async () => {
    const bad = new Array(384).fill(0)
    Object.defineProperty(bad, 5, { get() { throw new Error('unreadable vector') } })
    _setEmbedFnForTests(async () => bad)
    await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'a bad vector' }))
    await _drainEmbedQueueForTests()
    expect(vi.mocked(recordSwarmError)).toHaveBeenCalledWith('swarmMemory.deferredEmbed.failed', expect.any(Error), {})
    _setEmbedFnForTests(async (t) => vecOf(t))
    await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'a good vector' }))
    await _drainEmbedQueueForTests()
    expect(_vectorStoreSizeForTests()).toBe(1)
  })

  it('a drain that fails while a reload replaces the store leaves the reload\'s drain running: it lands the entry', async () => {
    let reopened = false
    const bad = new Array(384).fill(0)
    Object.defineProperty(bad, 5, {
      get() {
        // the old drain is writing the patch when the store is reopened; it then fails
        if (!reopened) { reopened = true; _setEmbedFnForTests(async (t) => vecOf(t)); initSwarmMemory(dir) }
        throw new Error('unreadable vector')
      },
    })
    _setEmbedFnForTests(async () => bad)
    const e = await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'failing at reopen' }))
    await until(() => reopened)
    await new Promise((r) => setTimeout(r, 20)) // the old drain's failure is reported
    expect(vi.mocked(recordSwarmError)).toHaveBeenCalledWith('swarmMemory.deferredEmbed.failed', expect.any(Error), {})
    await _drainEmbedQueueForTests() // the reload's drain: still the one on record, so the test helper can wait on it
    expect(lines().filter((l) => l.embPatch)).toEqual([{ embPatch: { id: e.id, emb: encodeEmbedding(vecOf('failing at reopen')) } }])
    expect(_vectorStoreSizeForTests()).toBe(1)
  })

  it('a loaded entry of a kind the graph does not link gets its vector and no edge', async () => {
    fs.writeFileSync(storeFile(), JSON.stringify({ id: 'mem-odd', ts: 1, agentId: 'a', kind: 'odd', content: 'an odd kind', hash: 'h-odd' }) + '\n')
    await freshStore(true, async () => vecOf('shared'))
    await _drainEmbedQueueForTests()
    expect(deferredEmbedStats().landed).toBe(1)
    expect(edgesFrom('mem-odd')).toEqual([])
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// LEAD condition (b): a store with embPatch lines, read by the loader as it stood before OF-25 (c27e3bf01). Vendored
// verbatim from c27e3bf01 src/main/swarmMemory.ts: classifyShardLine (lines 547-591) with its encrypted-line branch cut
// (the store here is plaintext; that branch decrypts and is unchanged by OF-25), the per-line switch of reloadFromImpl
// (lines 658-717) and its merge of adds (lines 750-770), with the shard-ownership and clock-skew parts that need module
// state cut. Nothing else is changed. If either function changes how it treats an unknown object line, this copy is the
// one that matters: it is what an install that has not updated yet runs.
type OldShardLineClass =
  | { t: 'add'; entry: OldEntry }
  | { t: 'delete'; id: string }
  | { t: 'deleteHash'; hash: string }
  | { t: 'clear'; before: number }
  | { t: 'clearIds'; ids: string[] }
  | { t: 'reinforce'; deltas: Array<{ id: string; used: number; ts: number }> }
  | { t: 'patch'; hash: string; project: string; projectKey?: string }
  | { t: 'codeRefsPatch'; id: string; codeRefs: unknown[] }
  | { t: 'locked' }
  | { t: 'corrupt' }
  | { t: 'skip' }
type OldEntry = { id: string; ts?: number; content: string; hash?: string; emb?: string; embedding?: number[] }
function oldClassifyShardLine(line: string): OldShardLineClass {
  const s = line.trim()
  if (!s) return { t: 'skip' }
  const plain: string = s
  let obj: { id?: unknown; content?: unknown; deleted?: unknown; deletedHash?: unknown; clearedBefore?: unknown; clearedIds?: unknown; reinforce?: unknown; patch?: unknown; codeRefsPatch?: unknown }
  try { obj = JSON.parse(plain) } catch { return { t: 'corrupt' } }
  if (!obj || typeof obj !== 'object') return { t: 'skip' }
  if (typeof obj.deleted === 'string') return { t: 'delete', id: obj.deleted }
  if (typeof obj.deletedHash === 'string') return { t: 'deleteHash', hash: obj.deletedHash }
  if (obj.codeRefsPatch && typeof obj.codeRefsPatch === 'object') {
    const p = obj.codeRefsPatch as { id?: unknown; codeRefs?: unknown }
    if (typeof p.id === 'string' && Array.isArray(p.codeRefs)) {
      return { t: 'codeRefsPatch', id: p.id, codeRefs: p.codeRefs as unknown[] }
    }
    return { t: 'skip' }
  }
  if (obj.patch && typeof obj.patch === 'object') {
    const p = obj.patch as { hash?: unknown; project?: unknown; projectKey?: unknown }
    if (typeof p.hash === 'string' && typeof p.project === 'string') {
      return { t: 'patch', hash: p.hash, project: p.project, projectKey: typeof p.projectKey === 'string' ? p.projectKey : undefined }
    }
    return { t: 'skip' }
  }
  if (Array.isArray(obj.clearedIds)) return { t: 'clearIds', ids: (obj.clearedIds as unknown[]).filter((x): x is string => typeof x === 'string') }
  if (typeof obj.clearedBefore === 'number') return { t: 'clear', before: obj.clearedBefore }
  if (Array.isArray(obj.reinforce)) {
    const deltas: Array<{ id: string; used: number; ts: number }> = []
    for (const r of obj.reinforce as Array<{ id?: unknown; used?: unknown; ts?: unknown }>) {
      if (r && typeof r.id === 'string' && typeof r.used === 'number') deltas.push({ id: r.id, used: r.used, ts: typeof r.ts === 'number' ? r.ts : 0 })
    }
    return { t: 'reinforce', deltas }
  }
  if (obj.id && typeof obj.content === 'string') return { t: 'add', entry: obj as unknown as OldEntry }
  return { t: 'skip' }
}
/** The c27e3bf01 load of one plaintext shard: what reached the hot window, and the lines it counted as corrupt. */
function oldLoad(file: string): { entries: OldEntry[]; corrupt: number; kinds: Record<string, number> } {
  const adds: OldEntry[] = []
  const tombstones = new Set<string>()
  const tombstonedHashes = new Set<string>()
  let clearEpoch = 0
  let corruptLinesSkipped = 0
  const kinds: Record<string, number> = {}
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const c = oldClassifyShardLine(line)
    kinds[c.t] = (kinds[c.t] ?? 0) + 1
    switch (c.t) {
      case 'add': adds.push(c.entry); break
      case 'delete': tombstones.add(c.id); break
      case 'deleteHash': tombstonedHashes.add(c.hash); break
      case 'clearIds': for (const id of c.ids) tombstones.add(id); break
      case 'clear': if (c.before > clearEpoch && c.before > 0) clearEpoch = c.before; break
      case 'corrupt': corruptLinesSkipped++; break
      default: break
    }
  }
  adds.sort((a, b) => (a.ts || 0) - (b.ts || 0))
  const entries: OldEntry[] = []
  const seenIds = new Set<string>()
  const seenHashes = new Set<string>()
  for (const e of adds) {
    if (seenIds.has(e.id)) continue
    if (tombstones.has(e.id)) continue
    if (e.hash && tombstonedHashes.has(e.hash)) continue
    if ((e.ts || 0) <= clearEpoch) continue
    if (e.hash && seenHashes.has(e.hash)) continue
    seenIds.add(e.id)
    entries.push(e)
    if (e.hash) seenHashes.add(e.hash)
  }
  return { entries, corrupt: corruptLinesSkipped, kinds }
}

describe('an install before OF-25 reading a store written after it (LEAD condition b)', () => {
  it('the c27e3bf01 loader reads a store with embPatch lines: no error, no corrupt line, the right entries, the patches skipped', async () => {
    const { memoryDelete } = await import('../../src/main/swarmMemory')
    _setEmbedFnForTests(async (t) => vecOf(t))
    const kept = await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'a background passage' }))
    const inline = await memoryWrite({ agentId: 'user', kind: 'note', content: 'an interactive note' })
    const gone = await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: 'deleted after its vector landed' }))
    await _drainEmbedQueueForTests()
    memoryDelete(gone.id)
    expect(lines().filter((l) => l.embPatch)).toHaveLength(2)

    let got!: ReturnType<typeof oldLoad>
    expect(() => { got = oldLoad(storeFile()) }).not.toThrow()
    expect(got.corrupt).toBe(0)
    expect(got.kinds.skip).toBeGreaterThanOrEqual(2) // the two embPatch lines (and the trailing blank)
    expect(got.entries.map((e) => e.id).sort()).toEqual([kept.id, inline.id].sort())
    const byId = new Map(got.entries.map((e) => [e.id, e]))
    expect(byId.get(kept.id)?.content).toBe('a background passage')
    expect(byId.get(kept.id)?.emb).toBeUndefined() // the old install has this one keyword-only, as for any vectorless entry
    expect(typeof byId.get(inline.id)?.emb).toBe('string')
  })
})

describe('every vectorless entry gets its vector (LEAD condition c)', () => {
  const N = 450
  function seedVectorless(n: number): string[] {
    const ids: string[] = []
    const out: string[] = []
    for (let i = 0; i < n; i++) {
      const id = `mem-old-${i}`
      ids.push(id)
      out.push(JSON.stringify({ id, ts: 1_000 + i, agentId: 'a', kind: 'message', content: `outage passage ${i}`, hash: `h-${i}` }))
    }
    fs.writeFileSync(storeFile(), out.join('\n') + '\n')
    return ids
  }

  it('the load queues the newest 200; each time the queue runs dry the next batch follows, until all have one (entry 201 included)', async () => {
    const ids = seedVectorless(N)
    const order: string[] = []
    const peakQueued: number[] = []
    await freshStore(true, async (t) => { order.push(t); peakQueued.push(deferredEmbedStats().queued); return vecOf(t) })
    expect(deferredEmbedStats().queued).toBe(200) // a bounded batch, not the whole backlog
    await _drainEmbedQueueForTests()
    expect(Math.max(...peakQueued)).toBeLessThanOrEqual(200)
    expect(order).toHaveLength(N)
    expect(order[0]).toBe(`outage passage ${N - 1}`) // newest first
    expect(order[200]).toBe(`outage passage ${N - 201}`) // entry 201 opens the second batch
    expect(new Set(lines().filter((l) => l.embPatch).map((l) => (l.embPatch as { id: string }).id))).toEqual(new Set(ids))
    expect(_vectorStoreSizeForTests()).toBe(N)
    expect(deferredEmbedStats()).toMatchObject({ queued: 0, landed: N })
  })

  it('progress survives a restart: the next load embeds only what is still without a vector', async () => {
    seedVectorless(N)
    let n = 0
    // 260 land, then the user types "forever" and the app quits with the rest waiting
    await freshStore(true, async (t) => { if (++n === 260) noteTyping(Date.now() + 3_600_000); return vecOf(t) })
    await until(() => n >= 260)
    await new Promise((r) => setTimeout(r, 20))
    const landedBefore = lines().filter((l) => l.embPatch).length
    expect(landedBefore).toBe(260)
    const second: string[] = []
    await freshStore(true, async (t) => { second.push(t); return vecOf(t) })
    expect(_vectorStoreSizeForTests()).toBe(260) // the landed ones load with their vectors
    await _drainEmbedQueueForTests()
    expect(second).toHaveLength(N - 260)
    expect(lines().filter((l) => l.embPatch)).toHaveLength(N) // one patch per entry, never two
    expect(_vectorStoreSizeForTests()).toBe(N)
  })

  it('a passage that embeds to nothing is not retried by the same sweep (no loop); the sweep ends; the next load tries it again', async () => {
    seedVectorless(5)
    const first = vi.fn(async (t: string) => (t === 'outage passage 2' ? null : vecOf(t)))
    await freshStore(true, first)
    await _drainEmbedQueueForTests()
    expect(first).toHaveBeenCalledTimes(5)
    expect(_vectorStoreSizeForTests()).toBe(4)
    const second = vi.fn(async (t: string) => vecOf(t))
    await freshStore(true, second)
    await _drainEmbedQueueForTests()
    expect(second.mock.calls.map((c) => c[0])).toEqual(['outage passage 2'])
    expect(_vectorStoreSizeForTests()).toBe(5)
  })
})

describe('the store does not grow without bound (LEAD condition d)', () => {
  it('one patch per entry for life, each no bigger than the inline vector plus its id; the compaction gate folds them in by itself', async () => {
    const embedFn = vi.fn(async (t: string) => vecOf(t))
    _setEmbedFnForTests(embedFn)
    const N = 100
    for (let i = 0; i < N; i++) await bg(() => memoryWrite({ agentId: 'ingest', kind: 'message', content: `chunk ${i} of an ingest` }))
    await _drainEmbedQueueForTests()
    const patches = (): string[] => fs.readFileSync(storeFile(), 'utf8').split('\n').filter((l) => l.includes('"embPatch"'))
    expect(patches()).toHaveLength(N)
    for (const l of patches()) {
      const p = (JSON.parse(l) as { embPatch: { id: string; emb: string } }).embPatch
      // exactly the vector's bytes plus the id and the fixed wrapper {"embPatch":{"id":"","emb":""}} (31 bytes)
      expect(Buffer.byteLength(l)).toBe(p.emb.length + p.id.length + 31)
    }
    // reloads (each re-reads the patches) add none: an entry with a vector is never queued again
    for (let k = 0; k < 3; k++) {
      await freshStore(true, embedFn)
      await _drainEmbedQueueForTests()
    }
    expect(embedFn).toHaveBeenCalledTimes(N)
    expect(patches()).toHaveLength(N)
    // N adds + N patches = 2N lines, half of them foldable: the gate's own dead-weight rule (no force) compacts
    const r = compactSelfShard()
    expect(r).toMatchObject({ compacted: true, before: 2 * N, after: N })
    expect(patches()).toHaveLength(0)
    const adds = lines().filter((l) => typeof l.content === 'string')
    expect(adds).toHaveLength(N)
    expect(adds.every((l) => typeof l.emb === 'string')).toBe(true)
    // and the vectors are the ones that landed
    await freshStore(false, null, false)
    expect(_vectorStoreSizeForTests()).toBe(N)
  })
})
