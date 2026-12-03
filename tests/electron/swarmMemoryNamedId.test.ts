// 1.63.3: a memory is found by its own id, when the search asks for it.
//
// The relay ("Fresh session") has the old session write a handoff note and starts the new one with "Continue from handoff
// <id>: call memory_search for that id first". Neither index reads ids (the embedding and BM25 see content only), so that
// search answered with transcript lines that QUOTE the id, and never with the note itself. A search that sets `namedIds`
// (only the MCP memory_search door and the Memory panel's search) puts an id named in its query first, in the order named,
// ahead of the ranked rows; at most 10 ids are taken. A named note obeys the scope the caller set, as a ranked row does, and
// never crosses the project; a note filed under no project is found under any project scope but a strict one. Every other
// caller ranks an id like any other text. Every row a normal read leaves out (deleted, entity stub, downvoted, superseded,
// held-back lesson, another project's imported note) stays out; a retracted note is dropped by the read path's correction
// overlay, which re-sorts by score.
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
  memoryRelated,
  _resetForTests,
  _setEmbeddingsAvailable,
  memoryNoteById,
} from '../../src/main/swarmMemory'
import { emptyOverlay, applyCorrection, applyOverlayToRecall } from '../../src/main/memoryCorrection'
import { withoutCandidates } from '../../src/main/lessonSubstance'
import { projectKeyOf } from '../../src/main/projectKey'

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

/** A search as the MCP memory_search door and the Memory panel make it: an id named in the query is looked up. */
function byId(opts: Parameters<typeof memorySearch>[0]): ReturnType<typeof memorySearch> {
  return memorySearch({ ...opts, namedIds: true })
}

/** What the memory_search door does to a ranking after the store: held-back lessons out, then the correction overlay (re-sorts by score). */
function served<T extends { id: string; score: number }>(rows: T[], overlay = emptyOverlay()): T[] {
  return applyOverlayToRecall(overlay, withoutCandidates(rows))
}

describe('memorySearch finds a memory by its id when the search asks for it (1.63.3)', () => {
  it('a search for a handoff id returns that note at position 1', async () => {
    const { note } = await handoffAndEcho()
    const res = await byId({ query: note, limit: 10, diversify: true })
    expect(res[0]?.id).toBe(note)
    expect(res[0]?.content).toBe(HANDOFF)
  })

  it('the note keeps position 1 through the read path, which re-sorts by score', async () => {
    const { note } = await handoffAndEcho()
    const res = served(await byId({ query: `Continue from handoff ${note}: call memory_search for that id first.`, limit: 10, diversify: true }))
    expect(res[0]?.id).toBe(note)
  })

  it('pin: a named row carries a score of 1, and keeps first place on the read path when a ranked row ties it at 1', async () => {
    const { note, echo } = await handoffAndEcho()
    const res = await byId({ query: note, limit: 10, diversify: true })
    expect(res[0]).toMatchObject({ id: note, score: 1 })
    expect(res.filter((r) => r.id === note)).toHaveLength(1)
    // A ranked score is 0..1 and can reach 1: keywordScore gives a row that contains the query a 1, and the BM25 soft-OR keeps it.
    expect(res.find((r) => r.id === echo)?.score).toBe(1)
    // The read path re-sorts by score; the sort is stable and the named row comes first, so a tie never moves it down.
    expect(served(res).map((r) => r.id)).toEqual([note, echo])
  })

  it('pin: a search for the bare handoff id, with an echo row that repeats it, serves the note first on the read path', async () => {
    const { note, echo } = await handoffAndEcho()
    // The fresh session's agent most likely calls memory_search with the bare id from the relay prompt. This test stands on order alone.
    const ids = served(await byId({ query: note, limit: 10, diversify: true })).map((r) => r.id)
    expect(ids).toContain(echo)
    expect(ids[0]).toBe(note)
  })

  it('at most 10 ids are taken from one query, the first 10 in the order named', async () => {
    const words = ['amber', 'birch', 'cobalt', 'dune', 'ember', 'fjord', 'garnet', 'harbor', 'indigo', 'juniper', 'krypton']
    const notes: string[] = []
    for (const w of words) notes.push((await memoryWrite({ agentId: 'term-1', kind: 'note', content: `${w} ${w} quiet`, project: 'termpolis' })).id)
    const res = await byId({ query: notes.join(' '), limit: 20 })
    expect(res.map((r) => r.id)).toEqual(notes.slice(0, 10))
    expect(res.map((r) => r.id)).not.toContain(notes[10])
  })

  it('two ids come back in the order named, ahead of the ranked rows', async () => {
    const a = await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'first handoff about the window', project: 'termpolis' })
    const b = await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'second handoff about the index', project: 'termpolis' })
    const other = await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'deploy staging checklist', project: 'termpolis' })
    const res = await byId({ query: `deploy ${b.id} ${a.id}`, limit: 10, diversify: true })
    expect(res.slice(0, 2).map((r) => r.id)).toEqual([b.id, a.id])
    expect(res.map((r) => r.id)).toContain(other.id)
    expect(served(res).slice(0, 2).map((r) => r.id)).toEqual([b.id, a.id])
  })

  it('a named id that the ranking also found comes back once, and an id named twice comes back once', async () => {
    const a = await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'deploy handoff notes', project: 'termpolis' })
    await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'deploy staging checklist', project: 'termpolis' })
    const res = await byId({ query: `deploy ${a.id} and again ${a.id}`, limit: 10, diversify: true })
    expect(res[0]?.id).toBe(a.id)
    expect(res.filter((r) => r.id === a.id)).toHaveLength(1)
  })

  it('the named ids and the ranked rows together stay within the limit', async () => {
    const a = await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'first handoff about the window', project: 'termpolis' })
    const b = await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'second handoff about the index', project: 'termpolis' })
    await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'deploy staging checklist', project: 'termpolis' })
    expect((await byId({ query: `deploy ${a.id} ${b.id}`, limit: 1 })).map((r) => r.id)).toEqual([a.id])
    const two = await byId({ query: `deploy ${a.id} ${b.id}`, limit: 2, diversify: true })
    expect(two.map((r) => r.id)).toEqual([a.id, b.id])
  })

  it('pin: an id that does not exist leaves the results as they were', async () => {
    await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'deploy staging checklist', project: 'termpolis' })
    await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'deploy production runbook', project: 'termpolis' })
    const missing = await byId({ query: 'deploy mem-1700000000000-9-abcdef', limit: 10, diversify: true })
    const unnamed = await byId({ query: 'deploy xmem-1700000000000-9-abcdef', limit: 10, diversify: true })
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
    const res = await byId({ query: rows.join(' '), limit: 10 })
    expect(res.map((r) => r.id)).toEqual([rows[0]])
  })

  it('a search, then a write, then the same search finds the new note', async () => {
    const a = await memoryWrite({ agentId: 'term-1', kind: 'note', content: HANDOFF, project: 'termpolis' })
    const q = `${a.id} rollout`
    expect((await byId({ query: q, limit: 10 })).map((r) => r.id)).toEqual([a.id])
    const b = await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'rollout plan for the second machine', project: 'termpolis' })
    const again = await byId({ query: q, limit: 10 })
    expect(again[0]?.id).toBe(a.id)
    expect(again.map((r) => r.id)).toContain(b.id)
  })
})

describe('a named id still honours every exclusion a normal read applies (1.63.3)', () => {
  it('pin: a retracted note stays out of what the door serves', async () => {
    const { note } = await handoffAndEcho()
    const overlay = emptyOverlay()
    applyCorrection(overlay, { id: note, kind: 'retract', reason: 'wrong', by: 'david' })
    expect(served(await byId({ query: note, limit: 10 }), overlay).map((r) => r.id)).not.toContain(note)
  })

  it('pin: a deleted note stays out', async () => {
    const { note } = await handoffAndEcho()
    memoryDelete(note)
    expect((await byId({ query: note, limit: 10 })).map((r) => r.id)).not.toContain(note)
  })

  it('an entity stub stays out unless the search asks for entities', async () => {
    const stub = await memoryWrite({ agentId: 'mneme', kind: 'fact', content: 'relay.ts', memoryType: 'entity' })
    expect((await byId({ query: stub.id, limit: 10 })).map((r) => r.id)).not.toContain(stub.id)
    expect((await byId({ query: stub.id, limit: 10, includeEntities: true }))[0]?.id).toBe(stub.id)
  })

  it('a heavily downvoted note stays out', async () => {
    const { note } = await handoffAndEcho()
    expect((await byId({ query: note, limit: 10 }))[0]?.id).toBe(note)
    memoryFeedback({ id: note, helpful: false })
    memoryFeedback({ id: note, helpful: false })
    expect((await byId({ query: note, limit: 10 }))[0]?.id).toBe(note) // -2: still shown
    memoryFeedback({ id: note, helpful: false })
    expect((await byId({ query: note, limit: 10 })).map((r) => r.id)).not.toContain(note)
  })

  it('a superseded note stays out', async () => {
    const { note } = await handoffAndEcho()
    expect((await byId({ query: note, limit: 10 }))[0]?.id).toBe(note)
    const newer = await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'a later handoff', project: 'termpolis' })
    memoryLink({ from: newer.id, to: note, relation: 'supersedes' })
    expect((await byId({ query: note, limit: 10 })).map((r) => r.id)).not.toContain(note)
  })

  it('pin: a held-back lesson stays out', async () => {
    const lesson = await memoryWrite({ agentId: 'mneme', kind: 'fact', content: 'a held back lesson about retries', tags: ['candidate'] })
    expect((await byId({ query: lesson.id, limit: 10 })).map((r) => r.id)).not.toContain(lesson.id)
    expect(served(await byId({ query: lesson.id, limit: 10 })).map((r) => r.id)).not.toContain(lesson.id)
  })

  it('a note imported from Claude is found by id in its own project, never from another', async () => {
    const imported = await memoryWrite({ agentId: 'claude-notes', source: 'claude-notes', kind: 'note', content: 'David prefers terse reports', project: 'alpha', tags: ['type:user'] })
    expect((await byId({ query: imported.id, project: 'beta', limit: 10 })).map((r) => r.id)).not.toContain(imported.id)
    expect((await byId({ query: imported.id, project: 'alpha', limit: 10 }))[0]?.id).toBe(imported.id)
    expect((await byId({ query: imported.id, limit: 10 }))[0]?.id).toBe(imported.id) // no project: the door's own share rule decides
  })
})

describe('only a search that asks for it looks a named id up (1.63.3 round 2)', () => {
  it('without namedIds, an id in the query is ranked like any other text: the note is not looked up', async () => {
    const { note, echo } = await handoffAndEcho()
    const res = await memorySearch({ query: note, limit: 10, diversify: true })
    expect(res.map((r) => r.id)).not.toContain(note)
    expect(res.map((r) => r.id)).toContain(echo)
  })

  it("the label search (strictProject, kind decision) never takes in another project's note through its id", async () => {
    const alpha = path.join(tmpDir, 'alpha')
    const beta = path.join(tmpDir, 'beta')
    const foreign = await memoryWrite({ agentId: 'term-1', kind: 'decision', content: 'use the blue palette for maps', project: beta })
    const other = await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'use the red palette for maps', project: alpha })
    const own = await memoryWrite({ agentId: 'term-1', kind: 'decision', content: 'keep labels short in alpha', project: alpha })
    const label = { project: alpha, strictProject: true, rerank: false, kind: 'decision', limit: 5 }
    for (const q of [foreign.id, other.id, `${foreign.id} ${other.id}`]) {
      expect((await memorySearch({ ...label, query: q })).map((r) => r.id)).toEqual([])
      expect((await byId({ ...label, query: q })).map((r) => r.id)).toEqual([]) // the same scope holds when it is asked for
    }
    expect((await byId({ ...label, query: own.id })).map((r) => r.id)).toEqual([own.id])
  })

  it('the strict label scope leaves out a note with no key and a note with no project, even when it is named', async () => {
    const alpha = path.join(tmpDir, 'alpha')
    const legacy = await memoryWrite({ agentId: 'term-1', kind: 'decision', content: 'use the red palette for maps', project: 'alpha' })
    const loose = await memoryWrite({ agentId: 'term-1', kind: 'decision', content: 'use the green palette for maps' })
    expect(legacy.projectKey).toBeUndefined()
    const label = { project: alpha, strictProject: true, rerank: false, kind: 'decision', limit: 5 }
    for (const q of [legacy.id, loose.id]) {
      expect((await memorySearch({ ...label, query: q })).map((r) => r.id)).toEqual([])
      expect((await byId({ ...label, query: q })).map((r) => r.id)).toEqual([])
    }
    expect((await byId({ query: loose.id, project: alpha, kind: 'decision', limit: 5 }))[0]?.id).toBe(loose.id) // not strict: found
  })

  it('related memories over content that quotes ids rank as the same content without them', async () => {
    const a = await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'walrus migration timetable', project: 'termpolis' })
    const b = await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'pelican nesting survey', project: 'termpolis' })
    const near = await memoryWrite({ agentId: 'term-1', kind: 'note', content: 'deploy staging checklist for the relay', project: 'termpolis' })
    const quoting = await memoryWrite({ agentId: 'claude-history', kind: 'message', content: `deploy staging checklist ${a.id} ${b.id}`, project: 'termpolis' })
    const plain = await memoryWrite({ agentId: 'claude-history', kind: 'message', content: 'deploy staging checklist', project: 'termpolis' })
    const fromQuoting = (await memoryRelated({ id: quoting.id, limit: 5 })).map((r) => r.id).filter((id) => id !== plain.id)
    const fromPlain = (await memoryRelated({ id: plain.id, limit: 5 })).map((r) => r.id).filter((id) => id !== quoting.id)
    expect(fromQuoting).not.toContain(a.id)
    expect(fromQuoting).not.toContain(b.id)
    expect(fromQuoting).toEqual(fromPlain)
    expect(fromQuoting[0]).toBe(near.id)
  })
})

describe('a named id obeys the scope the caller set (1.63.3 round 2)', () => {
  it('project, kind, agent and task each hide a note outside them; with no scope it is found from any project', async () => {
    const note = await memoryWrite({ agentId: 'term-1', kind: 'note', content: HANDOFF, project: 'alpha', taskId: 't1' })
    const ids = async (o: object): Promise<string[]> => (await byId({ query: note.id, limit: 5, ...o })).map((r) => r.id)
    expect(await ids({ project: 'beta' })).toEqual([])
    expect(await ids({ kind: 'fact' })).toEqual([])
    expect(await ids({ agentId: 'someone-else' })).toEqual([])
    expect(await ids({ taskId: 't2' })).toEqual([])
    expect(await ids({})).toEqual([note.id])
    expect(await ids({ project: 'alpha', kind: 'note', agentId: 'term-1', taskId: 't1' })).toEqual([note.id])
  })

  it('crossProject never lets a named id cross the project the caller set', async () => {
    const note = await memoryWrite({ agentId: 'term-1', kind: 'note', content: HANDOFF, project: 'alpha' })
    expect((await byId({ query: note.id, project: 'beta', crossProject: true, limit: 5 })).map((r) => r.id)).not.toContain(note.id)
    expect((await byId({ query: note.id, project: 'alpha', crossProject: true, limit: 5 }))[0]?.id).toBe(note.id)
  })

  it('a note filed under no project is found under a project scope, but not one of another kind', async () => {
    const loose = await memoryWrite({ agentId: 'term-1', kind: 'note', content: HANDOFF })
    const repo = path.join(tmpDir, 'repo')
    expect((await byId({ query: loose.id, project: repo, limit: 5 }))[0]?.id).toBe(loose.id)
    expect((await byId({ query: loose.id, project: 'termpolis', limit: 5 }))[0]?.id).toBe(loose.id)
    expect((await byId({ query: loose.id, project: repo, kind: 'fact', limit: 5 })).map((r) => r.id)).toEqual([])
  })
})

// The lead's condition: the MCP memory_search door adds no project of its own (mcpServer.ts forwards args.project, and
// index.ts forwards opts.project, undefined when the agent passes none). The tool tells agents to pass their working
// directory, so either session of a relay may pass it, or not. Each case writes the handoff through the real write path
// as the old session would, then searches as the door forwards the new session's call: the relay's own prompt, diversify
// on, namedIds on, and the door's read path after it.
describe("the relay's real case: the old session's handoff is found by the new session in the same folder (1.63.3 round 2)", () => {
  const PROMPT = (id: string): string => `Continue from handoff ${id}: call memory_search for that id first, then carry on with its next step. If that id is not found, say so before doing anything else.`
  let n = 0
  const relay = async (writeProject: string | undefined, searchProject: string | undefined): Promise<void> => {
    const at = writeProject ? { project: writeProject } : {}
    const content = `${HANDOFF} Relay ${++n}.`
    const note = await memoryWrite({ agentId: 'claude', kind: 'note', content, ...at })
    await memoryWrite({ agentId: 'claude-history', kind: 'message', content: `assistant: ${note.id}`, ...at })
    const res = served(await memorySearch({ query: PROMPT(note.id), limit: 10, project: searchProject, diversify: true, namedIds: true }))
    expect(res[0]).toMatchObject({ id: note.id, content, score: 1 })
  }
  let cwd: string
  beforeEach(() => {
    cwd = path.join(fs.realpathSync.native(tmpDir), 'Project Folder With Long Name')
    fs.mkdirSync(cwd)
  })

  it('neither session passes a project', async () => { await relay(undefined, undefined) })
  it('both pass the working directory', async () => { await relay(cwd, cwd) })
  it('the old one passes it and the new one does not', async () => { await relay(cwd, undefined) })
  it('the old one does not and the new one does', async () => { await relay(undefined, cwd) })
  it('both pass the repository name', async () => { await relay('termpolis', 'termpolis') })

  it.runIf(process.platform === 'win32')('Windows: one session spells the folder in another case', async () => {
    await relay(cwd, cwd.toUpperCase())
    await relay(cwd.toLowerCase(), cwd)
  })

  it.runIf(process.platform === 'win32')('Windows: one session spells the folder by its 8.3 short name', async () => {
    const short = cwd.replace('Project Folder With Long Name', 'PROJEC~1')
    const spelled = fs.existsSync(short) ? short : cwd // 8.3 names may be off for this volume
    expect(projectKeyOf(cwd)).toBeTruthy()
    await relay(cwd, spelled)
    await relay(spelled, cwd)
    await relay(spelled, spelled)
  })
})

// 1.63.6 (AUTORELAY): the automatic fresh session reads the handoff note by its id, with no search at all.
describe('memoryNoteById', () => {
  it('gives the note of exactly that id, with its time and writer', async () => {
    const { note, echo } = await handoffAndEcho()
    const got = memoryNoteById(note)
    expect(got).toEqual({ content: HANDOFF, ts: expect.any(Number), agentId: 'term-1' })
    expect(memoryNoteById(echo)?.content).toBe(`assistant: ${note}`)
  })

  it('gives null for an unknown, empty or deleted id', async () => {
    const { note } = await handoffAndEcho()
    expect(memoryNoteById('mem-1-1-abcdef')).toBeNull()
    expect(memoryNoteById('')).toBeNull()
    expect(memoryNoteById(7 as unknown as string)).toBeNull()
    await memoryDelete(note)
    expect(memoryNoteById(note)).toBeNull()
  })
})
