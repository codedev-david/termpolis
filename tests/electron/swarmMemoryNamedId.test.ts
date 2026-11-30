// 1.63.3: a memory is found by its own id.
//
// The relay ("Fresh session") has the old session write a handoff note and starts the new one with "Continue from handoff
// <id>: call memory_search for that id first". Neither index reads ids (the embedding and BM25 see content only), so that
// search answered with transcript lines that QUOTE the id, and never with the note itself. An id named in a query now comes
// first, in the order named, ahead of the ranked rows, whatever project, kind, agent or task the search is scoped to. Every
// row a normal read leaves out (deleted, entity stub, downvoted, superseded, held-back lesson, another project's imported
// note) stays out; a retracted note is dropped by the read path's correction overlay, which re-sorts by score.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'

vi.mock('../../src/main/telemetry', () => ({ recordSwarmError: () => {} }))

import {
  initSwarmMemory,
  memoryWrite,
  memorySearch,
  memoryDelete,
  memoryFeedback,
  memoryLink,
  _resetForTests,
  _setEmbeddingsAvailable,
} from '../../src/main/swarmMemory'
import { emptyOverlay, applyCorrection, applyOverlayToRecall } from '../../src/main/memoryCorrection'
import { withoutCandidates } from '../../src/main/lessonSubstance'

let tmpDir: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-memory-named-'))
  _resetForTests()
  initSwarmMemory(tmpDir)
  _setEmbeddingsAvailable(false) // keyword + BM25 path: deterministic on every OS
})

afterEach(() => {
  _resetForTests()
  try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* temp */ }
})

const HANDOFF = 'Handoff. Goal: ship the relay fix. Done: traced the cause. Next step: run the unit tests. Files: relay.ts.'

/** The handoff note, and the transcript line that quotes its id, which is what the search used to answer with. */
async function handoffAndEcho(): Promise<{ note: string; echo: string }> {
  const note = await memoryWrite({ agentId: 'term-1', kind: 'note', content: HANDOFF, project: 'termpolis' })
  const echo = await memoryWrite({ agentId: 'claude-history', kind: 'message', content: `assistant: ${note.id}`, project: 'termpolis' })
  return { note: note.id, echo: echo.id }
}

/** What the memory_search door does to a ranking after the store: held-back lessons out, then the correction overlay (re-sorts by score). */
function served<T extends { id: string; score: number }>(rows: T[], overlay = emptyOverlay()): T[] {
  return applyOverlayToRecall(overlay, withoutCandidates(rows))
}

describe('memorySearch finds a memory by its id (1.63.3)', () => {
  it('a search for a handoff id returns that note at position 1', async () => {
    const { note } = await handoffAndEcho()
    const res = await memorySearch({ query: note, limit: 10, diversify: true })
    expect(res[0]?.id).toBe(note)
    expect(res[0]?.content).toBe(HANDOFF)
  })

  it('the note keeps position 1 through the read path, which re-sorts by score', async () => {
    const { note } = await handoffAndEcho()
    const res = served(await memorySearch({ query: `Continue from handoff ${note}: call memory_search for that id first.`, limit: 10, diversify: true }))
    expect(res[0]?.id).toBe(note)
  })

  it('a named id is found from another project, and kind, agent and task do not hide it', async () => {
    const note = await memoryWrite({ agentId: 'term-1', kind: 'note', content: HANDOFF, project: 'alpha', taskId: 't1' })
    const res = await memorySearch({ query: note.id, project: 'beta', kind: 'fact', agentId: 'someone-else', taskId: 't2', limit: 5 })
    expect(res.map((r) => r.id)).toEqual([note.id])
  })

  it('two ids come back in the order named, ahead of the ranked rows', async () => {
    const a = await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'first handoff about the window', project: 'termpolis' })
    const b = await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'second handoff about the index', project: 'termpolis' })
    const other = await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'deploy staging checklist', project: 'termpolis' })
    const res = await memorySearch({ query: `deploy ${b.id} ${a.id}`, limit: 10, diversify: true })
    expect(res.slice(0, 2).map((r) => r.id)).toEqual([b.id, a.id])
    expect(res.map((r) => r.id)).toContain(other.id)
    expect(served(res).slice(0, 2).map((r) => r.id)).toEqual([b.id, a.id])
  })

  it('a named id that the ranking also found comes back once, and an id named twice comes back once', async () => {
    const a = await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'deploy handoff notes', project: 'termpolis' })
    await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'deploy staging checklist', project: 'termpolis' })
    const res = await memorySearch({ query: `deploy ${a.id} and again ${a.id}`, limit: 10, diversify: true })
    expect(res[0]?.id).toBe(a.id)
    expect(res.filter((r) => r.id === a.id)).toHaveLength(1)
  })

  it('the named ids and the ranked rows together stay within the limit', async () => {
    const a = await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'first handoff about the window', project: 'termpolis' })
    const b = await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'second handoff about the index', project: 'termpolis' })
    await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'deploy staging checklist', project: 'termpolis' })
    expect((await memorySearch({ query: `deploy ${a.id} ${b.id}`, limit: 1 })).map((r) => r.id)).toEqual([a.id])
    const two = await memorySearch({ query: `deploy ${a.id} ${b.id}`, limit: 2, diversify: true })
    expect(two.map((r) => r.id)).toEqual([a.id, b.id])
  })

  it('pin: an id that does not exist leaves the results as they were', async () => {
    await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'deploy staging checklist', project: 'termpolis' })
    await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'deploy production runbook', project: 'termpolis' })
    const missing = await memorySearch({ query: 'deploy mem-1700000000000-9-abcdef', limit: 10, diversify: true })
    const unnamed = await memorySearch({ query: 'deploy xmem-1700000000000-9-abcdef', limit: 10, diversify: true })
    expect(missing.map((r) => [r.id, r.score])).toEqual(unnamed.map((r) => [r.id, r.score]))
    expect(missing).toHaveLength(2)
  })

  it('pin: a search that names no id is served from the cache as it was, the same rows', async () => {
    await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'deploy staging checklist', project: 'termpolis' })
    const first = await memorySearch({ query: 'deploy staging', limit: 10 })
    expect(first).toHaveLength(1)
    expect(await memorySearch({ query: 'deploy staging', limit: 10 })).toBe(first)
  })

  it('a malformed id is not matched, even when a stored row carries it', async () => {
    _resetForTests()
    const rows = [
      'mem-1700000000000-1-abcdef', // well formed: the control
      'xmem-1700000000000-2-abcdef', // something before it
      'mem-1700000000000-3-abcdef0', // seven hex characters
      'mem-170000000-4-abcdef', // nine digits of time
      'mem-1700000000000-5-ABCDEF', // upper-case hex
      'mem-1700000000000--abcdef', // no sequence number
    ]
    fs.writeFileSync(path.join(tmpDir, 'swarm-memory.jsonl'),
      rows.map((id, i) => JSON.stringify({ id, ts: 1_700_000_000_000 + i, agentId: 'a', kind: 'note', content: `quiet row ${['one', 'two', 'three', 'four', 'five', 'six'][i]}` })).join('\n') + '\n')
    initSwarmMemory(tmpDir)
    _setEmbeddingsAvailable(false)
    const res = await memorySearch({ query: rows.join(' '), limit: 10 })
    expect(res.map((r) => r.id)).toEqual([rows[0]])
  })

  it('a search, then a write, then the same search finds the new note', async () => {
    const a = await memoryWrite({ agentId: 'term-1', kind: 'note', content: HANDOFF, project: 'termpolis' })
    const q = `${a.id} rollout`
    expect((await memorySearch({ query: q, limit: 10 })).map((r) => r.id)).toEqual([a.id])
    const b = await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'rollout plan for the second machine', project: 'termpolis' })
    const again = await memorySearch({ query: q, limit: 10 })
    expect(again[0]?.id).toBe(a.id)
    expect(again.map((r) => r.id)).toContain(b.id)
  })
})

describe('a named id still honours every exclusion a normal read applies (1.63.3)', () => {
  it('pin: a retracted note stays out of what the door serves', async () => {
    const { note } = await handoffAndEcho()
    const overlay = emptyOverlay()
    applyCorrection(overlay, { id: note, kind: 'retract', reason: 'wrong', by: 'david' })
    expect(served(await memorySearch({ query: note, limit: 10 }), overlay).map((r) => r.id)).not.toContain(note)
  })

  it('pin: a deleted note stays out', async () => {
    const { note } = await handoffAndEcho()
    memoryDelete(note)
    expect((await memorySearch({ query: note, limit: 10 })).map((r) => r.id)).not.toContain(note)
  })

  it('an entity stub stays out unless the search asks for entities', async () => {
    const stub = await memoryWrite({ agentId: 'mneme', kind: 'fact', content: 'relay.ts', memoryType: 'entity' })
    expect((await memorySearch({ query: stub.id, limit: 10 })).map((r) => r.id)).not.toContain(stub.id)
    expect((await memorySearch({ query: stub.id, limit: 10, includeEntities: true }))[0]?.id).toBe(stub.id)
  })

  it('a heavily downvoted note stays out', async () => {
    const { note } = await handoffAndEcho()
    expect((await memorySearch({ query: note, limit: 10 }))[0]?.id).toBe(note)
    memoryFeedback({ id: note, helpful: false })
    memoryFeedback({ id: note, helpful: false })
    expect((await memorySearch({ query: note, limit: 10 }))[0]?.id).toBe(note) // -2: still shown
    memoryFeedback({ id: note, helpful: false })
    expect((await memorySearch({ query: note, limit: 10 })).map((r) => r.id)).not.toContain(note)
  })

  it('a superseded note stays out', async () => {
    const { note } = await handoffAndEcho()
    expect((await memorySearch({ query: note, limit: 10 }))[0]?.id).toBe(note)
    const newer = await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'a later handoff', project: 'termpolis' })
    memoryLink({ from: newer.id, to: note, relation: 'supersedes' })
    expect((await memorySearch({ query: note, limit: 10 })).map((r) => r.id)).not.toContain(note)
  })

  it('pin: a held-back lesson stays out', async () => {
    const lesson = await memoryWrite({ agentId: 'mneme', kind: 'fact', content: 'a held back lesson about retries', tags: ['candidate'] })
    expect((await memorySearch({ query: lesson.id, limit: 10 })).map((r) => r.id)).not.toContain(lesson.id)
    expect(served(await memorySearch({ query: lesson.id, limit: 10 })).map((r) => r.id)).not.toContain(lesson.id)
  })

  it('a note imported from Claude is found by id in its own project, never from another', async () => {
    const imported = await memoryWrite({ agentId: 'claude-notes', source: 'claude-notes', kind: 'note', content: 'David prefers terse reports', project: 'alpha', tags: ['type:user'] })
    expect((await memorySearch({ query: imported.id, project: 'beta', limit: 10 })).map((r) => r.id)).not.toContain(imported.id)
    expect((await memorySearch({ query: imported.id, project: 'alpha', limit: 10 }))[0]?.id).toBe(imported.id)
    expect((await memorySearch({ query: imported.id, limit: 10 }))[0]?.id).toBe(imported.id) // no project: the door's own share rule decides
  })
})
