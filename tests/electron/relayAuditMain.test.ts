// @vitest-environment node
// RELAYFIX (1.65.2), audit A7, A8, A10 and A12: the handoff notes a relay drops are removed from memory, a compaction
// starts one relay per session, the sessions that started one survive a restart, and a crash's leftovers are swept.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync, appendFileSync, readFileSync, readdirSync, existsSync, utimesSync, symlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createRelayMain, CONTEXT_FIRED_SAVED, CONTEXT_FIRED_KEPT, PANES_KEPT } from '../../src/main/relayMain'

const NOTE = 'Goal: ship. Next step: run the tests.'
let dir: string
let clock: number
const ready = vi.fn(async (_a: string | undefined) => ({ ok: true as const }))
const noteById = vi.fn(async (_id: string) => ({ content: NOTE, ts: 2_000 }))

const made: Array<ReturnType<typeof createRelayMain>> = []
function mk(extra: Partial<Parameters<typeof createRelayMain>[0]> = {}) {
  const m = createRelayMain({ dir: join(dir, 'pending'), noteById, ready, now: () => clock, logFile: join(dir, 'relay-log.jsonl'), ...extra })
  made.push(m)
  return m
}
const jl = (...o: unknown[]): string => o.map((x) => `${JSON.stringify(x)}\n`).join('')
const user = (content: unknown): unknown => ({ type: 'user', message: { content } })
/** Polls until the condition holds (a background write), false when it never does; a read that throws is not yet. */
async function until(f: () => boolean, ms = 1_500): Promise<boolean> {
  const ok = (): boolean => { try { return f() } catch { return false } }
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (ok()) return true
    await new Promise((r) => setTimeout(r, 10))
  }
  return ok()
}
const fakeIpc = { handle: vi.fn() }

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'relay-audit-')))
  clock = 5_000
  noteById.mockClear()
  fakeIpc.handle.mockClear()
})
// The fired-sessions save runs in the background: the folder goes only after it (Windows and macOS answer ENOTEMPTY otherwise).
afterEach(async () => {
  await Promise.all(made.splice(0).map((m) => m.settled()))
  rmSync(dir, { recursive: true, force: true })
})

describe('A7: a handoff note the relay dropped is removed from memory', () => {
  const SID = 'sid-w'
  const OUT = (note: string): string => JSON.stringify({ type: 'result', result: note })
  const line = (o: Record<string, unknown>): string => `${JSON.stringify(o)}\n`
  const saved = new Map<string, string>()
  let n = 0
  const idOf = (i: number): string => `mem-1764790000000-${i}-abcdef`
  const writeNote = vi.fn(async (content: string, _project: string) => { n += 1; saved.set(idOf(n), content); return idOf(n) })
  const fromSaved = async (id: string): Promise<{ content: string; ts: number } | null> => (saved.has(id) ? { content: saved.get(id)!, ts: 2_000 } : null)
  let deleted: string[]
  const deleteNote = vi.fn(async (id: string) => { deleted.push(id) })
  function pane(m: ReturnType<typeof mk>): void {
    const f = join(dir, `${SID}.jsonl`)
    writeFileSync(f, line({ type: 'user', sessionId: SID, entrypoint: 'cli', cwd: 'C:\\proj', message: { content: 'go' } })
      + line({ type: 'assistant', sessionId: SID, entrypoint: 'cli', cwd: 'C:\\proj', message: { id: 'm1', model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { input_tokens: 130_000, output_tokens: 1 } } }))
    m.noteTranscript('term-1', SID, f)
  }
  const relay = (extra: Partial<Parameters<typeof createRelayMain>[0]> = {}) => mk({ fork: async () => OUT('Goal: ship. Next: tag.'), writeNote, noteById: fromSaved, deleteNote, ...extra })

  beforeEach(() => { saved.clear(); n = 0; deleted = []; writeNote.mockClear(); deleteNote.mockClear() })

  it.each(['not-now', 'expired', 'stale', 'not-clean', 'cancelled-while-preparing', 'moving', 'busy', 'agent-stopped'])('the pending note dropped as %s is deleted once, and nothing else', async (reason) => {
    const m = relay()
    pane(m)
    expect(await m.write('term-1', SID, 1_000)).toMatchObject({ ok: true, memoryId: idOf(1) })
    await m.cancel('term-1', reason)
    await m.cancel('term-1', reason)
    expect(deleted).toEqual([idOf(1)])
  })

  it('a relay that went on to start the fresh session keeps its note for Retry: failed, refused, not-quit, typing and the receipts delete nothing', async () => {
    const m = relay()
    pane(m)
    for (const reason of ['failed', 'refused', 'not-quit', 'typing', 'receipt-claimed', 'receipt-delivered', 'go-back', 'retry', 'fresh-exited', 7, undefined]) {
      await m.write('term-1', SID, 1_000)
      await m.cancel('term-1', reason)
    }
    expect(deleted).toEqual([])
  })

  it('a Retry prepares the same note again by its id, and dropping that never deletes it', async () => {
    const m = relay()
    pane(m)
    await m.write('term-1', SID, 1_000)
    await m.cancel('term-1', 'failed')
    expect(await m.prepare('term-1', idOf(1), SID, 1_000)).toMatchObject({ ok: true })
    await m.cancel('term-1', 'not-clean')
    expect(deleted).toEqual([])
  })

  it('a note a new session has claimed is never deleted', async () => {
    const m = relay()
    pane(m)
    const r = await m.write('term-1', SID, 1_000) as { ok: true; nonce: string }
    const neu = join(dir, 'sid-new.jsonl')
    expect(await m.claim('term-1', r.nonce, 'sid-new', neu)).toContain('Goal: ship')
    await m.cancel('term-1', 'stale')
    await m.cancel('term-1', 'not-now')
    expect(deleted).toEqual([])
  })

  it('a note that memory gave back under the id of a claimed one is not taken for its own', async () => {
    const m = relay({ writeNote: async (c: string) => { saved.set(idOf(1), c); return idOf(1) } })
    pane(m)
    const r = await m.write('term-1', SID, 1_000) as { ok: true; nonce: string }
    expect(await m.claim('term-1', r.nonce, 'sid-new', join(dir, 'sid-new.jsonl'))).not.toBeNull()
    // The same words again, under the same id.
    pane(m)
    await m.write('term-1', SID, 1_000)
    await m.cancel('term-1', 'stale')
    expect(deleted).toEqual([])
  })

  it('a note that was not written by this relay (prepared by its id) is never deleted', async () => {
    const m = relay()
    saved.set(idOf(9), NOTE)
    expect(await m.prepare('term-1', idOf(9), 'sid-old', 1_000)).toMatchObject({ ok: true })
    await m.cancel('term-1', 'stale')
    expect(deleted).toEqual([])
  })

  it('a note that is written again shorter (memory scrubbing made the first too long) leaves only the second', async () => {
    const big = 'x'.repeat(7_900)
    const wn = vi.fn(async (content: string) => { n += 1; saved.set(idOf(n), content.length > 7_000 ? content + 'y'.repeat(500) : content); return idOf(n) })
    const m = relay({ fork: async () => OUT(big), writeNote: wn })
    pane(m)
    expect(await m.write('term-1', SID, 1_000)).toMatchObject({ ok: true, memoryId: idOf(2) })
    expect(deleted).toEqual([idOf(1)])
  })

  it('a cancel that lands while the note is being saved deletes the note it saved, and reports cancelled', async () => {
    const m = relay({ writeNote: async (c: string) => { await m.cancel('term-1', 'not-now'); n += 1; saved.set(idOf(n), c); return idOf(n) } })
    pane(m)
    expect(await m.write('term-1', SID, 1_000)).toEqual({ ok: false, reason: 'cancelled' })
    expect(deleted).toEqual([idOf(1)])
  })

  it('a cancel that lands while the pending note is being made deletes the note too', async () => {
    const m = relay({ noteById: async (id: string) => { await m.cancel('term-1', 'not-now'); return fromSaved(id) } })
    pane(m)
    expect(await m.write('term-1', SID, 1_000)).toEqual({ ok: false, reason: 'cancelled' })
    expect(deleted).toEqual([idOf(1)])
  })

  it('a note whose relay was refused is deleted, not left behind', async () => {
    const m = relay({ noteById: async () => null })
    pane(m)
    expect(await m.write('term-1', SID, 1_000)).toEqual({ ok: false, reason: 'no-note' })
    expect(deleted).toEqual([idOf(1)])
  })

  it('memory that fails while the user pressed Not now reports cancelled, not memory-unavailable', async () => {
    const m = relay({ writeNote: async () => { await m.cancel('term-1', 'not-now'); throw new Error('locked') } })
    pane(m)
    expect(await m.write('term-1', SID, 1_000)).toEqual({ ok: false, reason: 'cancelled' })
  })

  it('memory that fails with no cancel is still memory-unavailable', async () => {
    const m = relay({ writeNote: async () => { throw new Error('locked') } })
    pane(m)
    expect(await m.write('term-1', SID, 1_000)).toEqual({ ok: false, reason: 'memory-unavailable' })
  })

  it('a delete that fails never fails the cancel, and the failure is logged', async () => {
    const m = relay({ deleteNote: async () => { throw new Error('memory locked') } })
    pane(m)
    await m.write('term-1', SID, 1_000)
    await expect(m.cancel('term-1', 'stale')).resolves.toBeUndefined()
    expect(readFileSync(join(dir, 'relay-log.jsonl'), 'utf8')).toContain('note-remove-failed')
  })

  it('a new relay of the pane replaces the note of an earlier one nothing claimed', async () => {
    const m = relay()
    pane(m)
    await m.write('term-1', SID, 1_000)
    await m.write('term-1', SID, 1_000)
    expect(deleted).toEqual([idOf(1)])
  })

  it('the app deletes with keepContentHash, so the same handoff written again later is not refused as deleted', () => {
    const src = readFileSync(join(__dirname, '..', '..', 'src', 'main', 'index.ts'), 'utf8')
    expect(src).toContain('deleteNote: (id) => memoryDelete(id, { keepContentHash: true })')
  })
})

describe('A8: a compaction starts one relay per session', () => {
  const turn = (id: string, context: number): unknown => ({ type: 'assistant', message: { id, model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { input_tokens: 1, cache_read_input_tokens: context - 1, cache_creation_input_tokens: 0, output_tokens: 5 } } })
  const boundary = (at: number, postTokens = 9_000): unknown => ({ type: 'system', subtype: 'compact_boundary', timestamp: new Date(at).toISOString(), compactMetadata: { trigger: 'manual', preTokens: 140_000, postTokens } })
  const summary = (): unknown => ({ type: 'user', isCompactSummary: true, message: { content: 'This session is being continued from a previous conversation.' } })
  let sent: Array<[string, unknown]>
  const send = (channel: string, payload: unknown): void => { sent.push([channel, payload]) }
  beforeEach(() => { sent = [] })

  it('two panes on one session\'s transcript start it once per compaction, and the next compaction starts it once more', async () => {
    const f = join(dir, 'sid-1.jsonl')
    writeFileSync(f, jl(user('go'), turn('m1', 60_000)))
    const m = mk({ send })
    m.noteTranscript('term-1', 'sid-1', f)
    m.noteTranscript('term-2', 'sid-1', f)
    appendFileSync(f, jl(boundary(6_000), summary()))
    const first = await m.contextTick()
    expect(first).toHaveLength(1)
    expect(first[0]).toMatchObject({ sessionId: 'sid-1', compacted: true })
    expect(await m.contextTick()).toEqual([])
    appendFileSync(f, jl(user('more'), turn('m2', 40_000), boundary(7_000, 8_000), summary()))
    const second = await m.contextTick()
    expect(second).toHaveLength(1)
    expect(second[0]).toMatchObject({ sessionId: 'sid-1', context: 8_000, compacted: true })
    expect(sent).toHaveLength(2)
  })

  it('the pane named again for the same session does not start the compaction it already started', async () => {
    const a = join(dir, 'sid-1.jsonl')
    const b = join(dir, 'sid-2.jsonl')
    writeFileSync(a, jl(user('go'), turn('m1', 60_000)))
    writeFileSync(b, jl(user('other'), turn('n1', 10_000)))
    const m = mk({ send })
    m.noteTranscript('term-1', 'sid-1', a)
    appendFileSync(a, jl(boundary(6_000), summary()))
    expect(await m.contextTick()).toHaveLength(1)
    // The user goes to another session in the pane and back.
    m.noteTranscript('term-1', 'sid-2', b)
    m.noteTranscript('term-1', 'sid-1', a)
    expect(await m.contextTick()).toEqual([])
    expect(sent).toHaveLength(1)
  })
})

describe('A10: the sessions that started a relay are remembered across a restart', () => {
  const AT = { input_tokens: 1, cache_read_input_tokens: 100_000, cache_creation_input_tokens: 19_999, output_tokens: 50 }
  const long = (id: string): unknown => ({ type: 'assistant', message: { id, model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: AT } })
  const firedFile = (): string => join(dir, 'relay-fired.json')
  const sessions = (): string[] => JSON.parse(readFileSync(firedFile(), 'utf8')).fired
  function session(m: ReturnType<typeof mk>, id: string): void {
    const f = join(dir, `${id}.jsonl`)
    if (!existsSync(f)) writeFileSync(f, jl(user('go'), long(`m-${id}`)))
    m.noteTranscript('term-1', id, f)
  }

  it('a session that started a relay does not start another after the app restarts', async () => {
    const first = mk()
    session(first, 'sid-1')
    expect(await first.contextTick()).toHaveLength(1)
    expect(await until(() => existsSync(firedFile()))).toBe(true)
    const second = mk()
    session(second, 'sid-1')
    expect(await second.contextTick()).toEqual([])
    // Another session still starts its own.
    session(second, 'sid-2')
    expect(await second.contextTick()).toHaveLength(1)
    // Written whole: no temp file is left beside it.
    expect(await until(() => sessions().includes('sid-2'))).toBe(true)
    expect(readdirSync(dir).filter((n) => n.includes('.tmp-'))).toEqual([])
  })

  it('keeps the newest ones on disk, a bounded number', async () => {
    const m = mk()
    const total = CONTEXT_FIRED_SAVED + 5
    for (let i = 0; i < total; i++) {
      session(m, `sid-${i}`)
      expect(await m.contextTick()).toHaveLength(1)
    }
    expect(await until(() => existsSync(firedFile()) && sessions().includes(`sid-${total - 1}`))).toBe(true)
    const kept = sessions()
    expect(kept).toHaveLength(CONTEXT_FIRED_SAVED)
    expect(kept).not.toContain('sid-0')
  })

  it('a missing, corrupt or oversized file starts empty, and entries that are not session ids are ignored', async () => {
    // One file each, so one main's background write never lands on the next one's file.
    const fa = join(dir, 'fired-a.json')
    const fb = join(dir, 'fired-b.json')
    const fc = join(dir, 'fired-c.json')
    const none = mk({ firedFile: join(dir, 'missing', 'fired.json') })
    session(none, 'sid-0')
    expect(await none.contextTick()).toHaveLength(1)
    writeFileSync(fa, '{ not json')
    const a = mk({ firedFile: fa })
    session(a, 'sid-1')
    expect(await a.contextTick()).toHaveLength(1)
    writeFileSync(fb, JSON.stringify({ fired: ['sid-5', 7, '../x', null, 'a b'] }))
    const b = mk({ firedFile: fb })
    session(b, 'sid-5')
    expect(await b.contextTick()).toEqual([])
    session(b, 'sid-6')
    expect(await b.contextTick()).toHaveLength(1)
    writeFileSync(fc, JSON.stringify({ fired: ['sid-7'], pad: 'x'.repeat(300_000) }))
    const c = mk({ firedFile: fc })
    session(c, 'sid-7')
    expect(await c.contextTick()).toHaveLength(1)
    // What b wrote back holds only real session ids.
    expect(await until(() => JSON.parse(readFileSync(fb, 'utf8')).fired.includes('sid-6'))).toBe(true)
    expect(JSON.parse(readFileSync(fb, 'utf8')).fired).toEqual(['sid-5', 'sid-6'])
  })

  it('without a log file nothing is written', async () => {
    const m = mk({ logFile: undefined })
    session(m, 'sid-1')
    expect(await m.contextTick()).toHaveLength(1)
    await new Promise((r) => setTimeout(r, 50))
    expect(existsSync(firedFile())).toBe(false)
  })
})

describe('A12: notes a crash left behind are swept at start', () => {
  const HEX = 'a'.repeat(32)
  const HEX2 = 'b'.repeat(32)
  const HEX3 = 'c'.repeat(32)
  const pend = (): string => join(dir, 'pending')
  const age = (file: string, ms: number): void => { const t = new Date(Date.now() - ms); utimesSync(file, t, t) }
  const names = (): string[] => readdirSync(pend()).sort()
  const TEN_MIN = 10 * 60_000

  it('removes pending notes, claims and half-written notes older than a note\'s life, and only those', async () => {
    mkdirSync(pend(), { recursive: true })
    const oldNote = `term-1.${HEX}.json`
    const oldClaim = `term-1.${HEX}.json.claim`
    const oldTmp = `term-2.${HEX2}.json.tmp-1a2b3c4d`
    const freshNote = `term-3.${HEX3}.json`
    const freshClaim = `term-3.${HEX3}.json.claim`
    const strangers = ['fork-settings.json', 'term-1.notahexnonce.json', 'notes.txt', `term-1.${HEX}.json.bak`]
    for (const f of [oldNote, oldClaim, oldTmp, freshNote, freshClaim, ...strangers]) writeFileSync(join(pend(), f), '{}')
    for (const f of [oldNote, oldClaim, oldTmp, ...strangers]) age(join(pend(), f), TEN_MIN)
    const m = mk({ now: () => Date.now() })
    m.register(fakeIpc)
    expect(await until(() => !names().includes(oldNote))).toBe(true)
    expect(names()).toEqual([freshClaim, freshNote, ...strangers].sort())
  })

  it('a note just under its life stays, one a little over it goes', async () => {
    mkdirSync(pend(), { recursive: true })
    const young = `term-1.${HEX}.json`
    const older = `term-1.${HEX2}.json`
    writeFileSync(join(pend(), young), '{}')
    writeFileSync(join(pend(), older), '{}')
    age(join(pend(), young), 4 * 60_000)
    age(join(pend(), older), 6 * 60_000)
    const m = mk({ now: () => Date.now() })
    expect(await m.sweepStale()).toBe(1)
    expect(names()).toEqual([young])
  })

  it('a missing folder is nothing to sweep, and a sweep never fails the start', async () => {
    const m = mk({ now: () => Date.now() })
    expect(() => m.register(fakeIpc)).not.toThrow()
    expect(await m.sweepStale()).toBe(0)
  })

  it('never follows a link, and leaves a folder named like a note', async () => {
    mkdirSync(pend(), { recursive: true })
    const outside = join(dir, 'outside')
    mkdirSync(outside)
    const victim = join(outside, 'victim.json')
    writeFileSync(victim, 'keep me')
    age(victim, TEN_MIN)
    const link = `term-1.${HEX}.json`
    try { symlinkSync(victim, join(pend(), link), 'file') } catch { /* no right to make links here: only the folder is checked */ }
    const folder = `term-2.${HEX2}.json`
    mkdirSync(join(pend(), folder))
    writeFileSync(join(pend(), folder, `term-9.${HEX3}.json`), '{}')
    age(join(pend(), folder), TEN_MIN)
    const m = mk({ now: () => Date.now() })
    expect(await m.sweepStale()).toBe(0)
    expect(readFileSync(victim, 'utf8')).toBe('keep me')
    expect(existsSync(join(pend(), folder, `term-9.${HEX3}.json`))).toBe(true)
    expect(names()).toContain(folder)
  })
})

describe('RELAYFIX coverage: the bounded lists, the second note, the late note and the save that fails', () => {
  const SID = 'sid-w'
  const OUT = (note: string): string => JSON.stringify({ type: 'result', result: note })
  const line = (o: Record<string, unknown>): string => `${JSON.stringify(o)}\n`
  const idOf = (i: number): string => `mem-1764790000000-${i}-abcdef`
  const AT = { input_tokens: 1, cache_read_input_tokens: 100_000, cache_creation_input_tokens: 19_999, output_tokens: 50 }
  const long = (id: string): unknown => ({ type: 'assistant', message: { id, model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: AT } })
  let deleted: string[]
  const deleteNote = vi.fn(async (id: string) => { deleted.push(id) })
  beforeEach(() => { deleted = []; deleteNote.mockClear() })

  /** The transcript a pane writes from: 130k tokens, so a handoff is worth writing. */
  function writable(): string {
    const f = join(dir, `${SID}.jsonl`)
    if (!existsSync(f)) {
      writeFileSync(f, line({ type: 'user', sessionId: SID, entrypoint: 'cli', cwd: 'C:\\proj', message: { content: 'go' } })
        + line({ type: 'assistant', sessionId: SID, entrypoint: 'cli', cwd: 'C:\\proj', message: { id: 'm1', model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { input_tokens: 130_000, output_tokens: 1 } } }))
    }
    return f
  }
  /** A session whose last turn left 120k tokens of context: a context trigger. */
  function longSession(m: ReturnType<typeof mk>, id: string): void {
    const f = join(dir, `${id}.jsonl`)
    if (!existsSync(f)) writeFileSync(f, jl(user('go'), long(`m-${id}`)))
    m.noteTranscript('term-1', id, f)
  }

  it('past PANES_KEPT panes the oldest one is forgotten: its note is no longer this relay\'s to remove, the newest one still is', async () => {
    let n = 0
    const m = mk({ fork: async () => OUT('Goal: ship. Next: tag.'), writeNote: async () => idOf(++n), deleteNote })
    const f = writable()
    for (let i = 0; i <= PANES_KEPT; i++) {
      m.noteTranscript(`term-${i}`, SID, f)
      expect(await m.write(`term-${i}`, SID, 1_000)).toMatchObject({ ok: true })
    }
    await m.cancel('term-0', 'not-now')
    expect(deleted).toEqual([])
    await m.cancel(`term-${PANES_KEPT}`, 'not-now')
    expect(deleted).toEqual([idOf(PANES_KEPT + 1)])
  }, 120_000)

  it('past PANES_KEPT claims the oldest claimed id is forgotten: it can be taken for a note this relay wrote, the newest cannot', async () => {
    let next = 0
    const ids: string[] = []
    const m = mk({ fork: async () => OUT('Goal: ship. Next: tag.'), writeNote: async () => ids.shift() as string, deleteNote })
    for (let i = 1; i <= PANES_KEPT + 1; i++) {
      const p = await m.prepare(`claim-${i}`, idOf(i), null, 1_000)
      if (!p.ok) throw new Error('prepare')
      expect(await m.claim(`claim-${i}`, p.nonce, 'sid-new', null)).toContain(NOTE)
      next = i
    }
    const f = writable()
    // The newest claimed id, written again by a relay: still never taken for a note this one may remove.
    ids.push(idOf(next))
    m.noteTranscript('writer-a', SID, f)
    expect(await m.write('writer-a', SID, 1_000)).toMatchObject({ ok: true })
    await m.cancel('writer-a', 'not-now')
    expect(deleted).toEqual([])
    // The oldest was dropped from the list: the same id is this relay's again.
    ids.push(idOf(1))
    m.noteTranscript('writer-b', SID, f)
    expect(await m.write('writer-b', SID, 1_000)).toMatchObject({ ok: true })
    await m.cancel('writer-b', 'not-now')
    expect(deleted).toEqual([idOf(1)])
  }, 120_000)

  it('the shorter note that memory then fails to save: unavailable, or cancelled when the user pressed Not now meanwhile', async () => {
    const big = 'x'.repeat(7_900)
    const stored = new Map<string, string>()
    let k = 0
    const grows = (c: string): string => { stored.set(idOf(++k), c.length > 7_000 ? c + 'y'.repeat(500) : c); return idOf(k) }
    const noteById2 = async (id: string): Promise<{ content: string; ts: number } | null> => (stored.has(id) ? { content: stored.get(id)!, ts: 2_000 } : null)
    let calls = 0
    const m = mk({ fork: async () => OUT(big), noteById: noteById2, deleteNote, writeNote: async (c: string) => { calls += 1; if (calls === 2) throw new Error('locked'); return grows(c) } })
    m.noteTranscript('term-1', SID, writable())
    expect(await m.write('term-1', SID, 1_000)).toEqual({ ok: false, reason: 'memory-unavailable' })
    calls = 0
    const c = mk({ fork: async () => OUT(big), noteById: noteById2, deleteNote, writeNote: async (t: string) => { calls += 1; if (calls === 2) { await c.cancel('term-1', 'not-now'); throw new Error('locked') } return grows(t) } })
    c.noteTranscript('term-1', SID, writable())
    expect(await c.write('term-1', SID, 1_000)).toEqual({ ok: false, reason: 'cancelled' })
  })

  it('a cancel that lands while the shorter note is being saved removes it, and reports cancelled', async () => {
    const big = 'x'.repeat(7_900)
    const stored = new Map<string, string>()
    let k = 0
    let calls = 0
    const m = mk({
      fork: async () => OUT(big),
      noteById: async (id: string) => (stored.has(id) ? { content: stored.get(id)!, ts: 2_000 } : null),
      deleteNote,
      writeNote: async (c: string) => {
        calls += 1
        if (calls === 2) await m.cancel('term-1', 'not-now')
        stored.set(idOf(++k), c.length > 7_000 ? c + 'y'.repeat(500) : c)
        return idOf(k)
      },
    })
    m.noteTranscript('term-1', SID, writable())
    expect(await m.write('term-1', SID, 1_000)).toEqual({ ok: false, reason: 'cancelled' })
    expect(deleted).toContain(idOf(2))
  })

  it('a cancel that lands while the pane\'s note is being logged as prepared leaves nothing pending, and reports cancelled', async () => {
    const m: ReturnType<typeof mk> = mk({
      fork: async () => OUT('Goal: ship. Next: tag.'),
      writeNote: async () => idOf(1),
      deleteNote,
      appendLog: async (file: string, text: string) => {
        if (text.includes('"prepared"')) await m.cancel('term-1', 'busy')
        appendFileSync(file, text)
      },
    })
    m.noteTranscript('term-1', SID, writable())
    expect(await m.write('term-1', SID, 1_000)).toEqual({ ok: false, reason: 'cancelled' })
  })

  it('the first prompt\'s second chance: the claimed note again, once logged per delivery; nothing for another nonce or a terminal that is not a name', async () => {
    const m = mk()
    const p = await m.prepare('term-1', idOf(1), null, 1_000)
    if (!p.ok) throw new Error('prepare')
    const text = await m.claim('term-1', p.nonce, 'sid-new', null)
    expect(text).toContain(NOTE)
    expect(await m.late('term-1', 'd'.repeat(32), 'sid-new')).toBeNull()
    expect(await m.late(123 as unknown as string, p.nonce, 'sid-new')).toBeNull()
    expect(await m.late('term-1', p.nonce, 'sid-new')).toBe(text)
    const logFile = join(dir, 'relay-log.jsonl')
    expect(await until(() => readFileSync(logFile, 'utf8').includes('late-delivery'))).toBe(true)
    expect(readFileSync(logFile, 'utf8').match(/late-delivery/g)).toHaveLength(1)
  })

  it('a fired file longer than CONTEXT_FIRED_KEPT keeps the newest ids: the older ones may start a relay again', async () => {
    const ff = join(dir, 'fired-big.json')
    writeFileSync(ff, JSON.stringify({ fired: Array.from({ length: CONTEXT_FIRED_KEPT + 100 }, (_, i) => `sid-${i}`) }))
    const m = mk({ firedFile: ff })
    longSession(m, 'sid-100')
    expect(await m.contextTick()).toEqual([])
    longSession(m, `sid-${CONTEXT_FIRED_KEPT + 99}`)
    expect(await m.contextTick()).toEqual([])
    longSession(m, 'sid-99')
    expect(await m.contextTick()).toHaveLength(1)
  })

  it('a save of the fired sessions that cannot be written leaves no file, is swallowed, and the next check still runs', async () => {
    const ff = join(dir, 'fired-blocked.json')
    // The folder where the temp file goes is occupied by a full one: writing it fails, and so does removing it.
    mkdirSync(join(`${ff}.tmp-${process.pid}`, 'x'), { recursive: true })
    const m = mk({ firedFile: ff })
    longSession(m, 'sid-1')
    expect(await m.contextTick()).toHaveLength(1)
    await m.settled()
    expect(existsSync(ff)).toBe(false)
    longSession(m, 'sid-2')
    expect(await m.contextTick()).toHaveLength(1)
    await m.settled()
  })

  it('past CONTEXT_FIRED_KEPT sessions the oldest compaction is forgotten and counts again; a newer one does not', async () => {
    const turn = (id: string): unknown => ({ type: 'assistant', message: { id, model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { input_tokens: 1, cache_read_input_tokens: 59_999, cache_creation_input_tokens: 0, output_tokens: 5 } } })
    const boundary = { type: 'system', subtype: 'compact_boundary', timestamp: new Date(6_000).toISOString(), compactMetadata: { trigger: 'manual', preTokens: 140_000, postTokens: 9_000 } }
    const summary = { type: 'user', isCompactSummary: true, message: { content: 'This session is being continued from a previous conversation.' } }
    const m = mk()
    const compacted = (id: string): void => {
      const f = join(dir, `${id}.jsonl`)
      if (!existsSync(f)) writeFileSync(f, jl(user('go'), turn(`m-${id}`), boundary, summary))
      m.noteTranscript('term-1', id, f)
    }
    for (let i = 0; i <= CONTEXT_FIRED_KEPT; i++) {
      compacted(`sid-${i}`)
      expect(await m.contextTick()).toHaveLength(1)
    }
    compacted('sid-0')
    expect(await m.contextTick()).toHaveLength(1)
    compacted(`sid-${CONTEXT_FIRED_KEPT}`)
    expect(await m.contextTick()).toEqual([])
  }, 120_000)
})

describe('RELAYFIX coverage: a fired file that is not a list, and a start-up sweep that fails', () => {
  it('a fired file whose "fired" is not a list starts empty', async () => {
    const ff = join(dir, 'fired-odd.json')
    writeFileSync(ff, JSON.stringify({ fired: 'sid-1' }))
    const m = mk({ firedFile: ff })
    const f = join(dir, 'sid-1.jsonl')
    writeFileSync(f, jl(user('go'), { type: 'assistant', message: { id: 'm-odd', model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { input_tokens: 1, cache_read_input_tokens: 100_000, cache_creation_input_tokens: 19_999, output_tokens: 50 } } }))
    m.noteTranscript('term-1', 'sid-1', f)
    expect(await m.contextTick()).toHaveLength(1)
  })

  it('register swallows a sweep that rejects', async () => {
    const m = mk()
    const sweep = vi.spyOn(m, 'sweepStale').mockRejectedValueOnce(new Error('folder gone'))
    expect(() => m.register(fakeIpc)).not.toThrow()
    await new Promise((r) => setTimeout(r, 0))
    expect(sweep).toHaveBeenCalledTimes(1)
  })
})
