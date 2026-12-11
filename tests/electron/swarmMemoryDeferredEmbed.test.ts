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

  it('a loaded entry of a kind the graph does not link gets its vector and no edge', async () => {
    fs.writeFileSync(storeFile(), JSON.stringify({ id: 'mem-odd', ts: 1, agentId: 'a', kind: 'odd', content: 'an odd kind', hash: 'h-odd' }) + '\n')
    await freshStore(true, async () => vecOf('shared'))
    await _drainEmbedQueueForTests()
    expect(deferredEmbedStats().landed).toBe(1)
    expect(edgesFrom('mem-odd')).toEqual([])
  })
})
