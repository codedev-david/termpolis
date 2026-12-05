// @vitest-environment node
// AUTORELAY (1.63.6): main's relay service — the note by id, the one claim, the receipt from the new transcript.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, realpathSync, rmSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createRelayService, RECEIPT_READ_BYTES } from '../../src/main/relayService'
import { endMarker, PENDING_TTL_MS } from '../../src/main/relayHandoff'

const ID = 'mem-1764790000000-3-abcdef'
const NOTE = 'Goal: ship. Next step: run the tests.'
let dir: string
let clock: number
const noteById = vi.fn(async (_id: string): Promise<{ content: string; ts: number } | null> => ({ content: NOTE, ts: 2_000 }))

function svc(extra: Partial<Parameters<typeof createRelayService>[0]> = {}) {
  return createRelayService({ dir: join(dir, 'pending'), noteById, now: () => clock, ...extra })
}

function line(o: unknown): string { return JSON.stringify(o) }
function transcript(sessionId: string, context: string, assistant: boolean): string {
  return [
    line({ type: 'attachment', sessionId, attachment: { type: 'hook_additional_context', hookEvent: 'SessionStart', content: [context] } }),
    line({ type: 'user', sessionId, message: { content: 'Carry on' } }),
    ...(assistant ? [line({ type: 'assistant', sessionId, message: { model: 'claude-opus-5-5', content: [] } })] : []),
  ].join('\n')
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'relay-svc-')))
  clock = 5_000
  noteById.mockClear()
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('prepare', () => {
  it('reads the note by its exact id and keeps it pending under a fresh nonce', async () => {
    const s = svc()
    const r = await s.prepare('term-1', ID, 'old-sid', 1_000)
    expect(r).toEqual({ ok: true, nonce: expect.stringMatching(/^[0-9a-f]{32}$/), marker: endMarker(NOTE) })
    expect(noteById.mock.calls).toEqual([[ID]])
    expect(readdirSync(join(dir, 'pending'))).toEqual([`term-1.${(r as { nonce: string }).nonce}.json`])
    expect(await s.receipt('term-1', (r as { nonce: string }).nonce)).toEqual({ state: 'waiting' })
  })

  it('refuses a malformed id without asking memory', async () => {
    for (const bad of [undefined, 7, '', 'mem-1-1-abcdef', `${ID}x`, ` ${ID}`, 'mem-1764790000000-3-ABCDEF']) {
      expect(await svc().prepare('term-1', bad, null, 0)).toEqual({ ok: false, reason: 'no-note' })
    }
    expect(noteById).not.toHaveBeenCalled()
  })

  it('refuses an unknown note, a note older than the request, and says when memory is unavailable', async () => {
    noteById.mockResolvedValueOnce(null)
    expect(await svc().prepare('term-1', ID, null, 0)).toEqual({ ok: false, reason: 'no-note' })
    noteById.mockResolvedValueOnce({ content: 5 as unknown as string, ts: 9 })
    expect(await svc().prepare('term-1', ID, null, 0)).toEqual({ ok: false, reason: 'no-note' })
    expect(await svc().prepare('term-1', ID, null, 2_001)).toEqual({ ok: false, reason: 'old-note' })
    expect(await svc().prepare('term-1', ID, null, 2_000)).toMatchObject({ ok: true })
    noteById.mockResolvedValueOnce({ content: NOTE, ts: Number.NaN })
    expect(await svc().prepare('term-1', ID, null, 0)).toEqual({ ok: false, reason: 'old-note' })
    noteById.mockRejectedValueOnce(new Error('unavailable'))
    expect(await svc().prepare('term-1', ID, null, 0)).toEqual({ ok: false, reason: 'memory-unavailable' })
  })

  it('passes on the size and terminal refusals, and a refused prepare forgets the earlier relay', async () => {
    const s = svc()
    const first = await s.prepare('term-1', ID, null, 0) as { nonce: string }
    noteById.mockResolvedValueOnce({ content: 'x'.repeat(12_001), ts: 9_000 })
    expect(await s.prepare('term-1', ID, null, 0)).toEqual({ ok: false, reason: 'too-long' })
    expect(await s.receipt('term-1', first.nonce)).toEqual({ state: 'unknown' })
    expect(await s.prepare('bad id', ID, null, 0)).toEqual({ ok: false, reason: 'bad-terminal' })
  })

  it('keeps a well-formed old session id for Go back and drops a malformed one', async () => {
    const s = svc()
    const a = await s.prepare('term-1', ID, 'sid-old', 0) as { nonce: string }
    const file = JSON.parse(readFileSync(join(dir, 'pending', `term-1.${a.nonce}.json`), 'utf8'))
    expect(file.oldSessionId).toBe('sid-old')
    const b = await s.prepare('term-1', ID, '../x', 0) as { nonce: string }
    expect(JSON.parse(readFileSync(join(dir, 'pending', `term-1.${b.nonce}.json`), 'utf8')).oldSessionId).toBeNull()
  })
})

describe('claim and receipt', () => {
  it('hands the note out once, then follows the new transcript to delivered and begun', async () => {
    const s = svc()
    const { nonce, marker } = await s.prepare('term-1', ID, null, 0) as { nonce: string; marker: string }
    const tpath = join(dir, 'sid-new.jsonl')
    const text = await s.claim('term-1', nonce, 'sid-new', tpath)
    expect(text).toContain(NOTE)
    expect(text).toContain(`${marker} relay ${nonce}`)
    expect(await s.claim('term-1', nonce, 'sid-other', tpath)).toBeNull()
    expect(await s.receipt('term-1', nonce)).toEqual({ state: 'claimed', sessionId: 'sid-new' })
    writeFileSync(tpath, transcript('sid-new', 'no note here', false))
    expect(await s.receipt('term-1', nonce)).toEqual({ state: 'claimed', sessionId: 'sid-new' })
    writeFileSync(tpath, transcript('sid-new', text!, false))
    expect(await s.receipt('term-1', nonce)).toEqual({ state: 'delivered', sessionId: 'sid-new' })
    writeFileSync(tpath, transcript('sid-new', text!, true))
    expect(await s.receipt('term-1', nonce)).toEqual({ state: 'begun', sessionId: 'sid-new' })
  })

  it('a note cut short (no end marker) never counts as delivered', async () => {
    const s = svc()
    const { nonce } = await s.prepare('term-1', ID, null, 0) as { nonce: string }
    const tpath = join(dir, 'sid-new.jsonl')
    const text = (await s.claim('term-1', nonce, 'sid-new', tpath))!
    writeFileSync(tpath, transcript('sid-new', text.slice(0, NOTE.length + 20), true))
    expect(await s.receipt('term-1', nonce)).toEqual({ state: 'claimed', sessionId: 'sid-new' })
  })

  it('reads only the session\'s own transcript: absolute, named by its id', async () => {
    for (const [sid, p] of [
      ['sid-new', 'sid-new.jsonl'],
      ['sid-new', join(dir, 'other.jsonl')],
      ['sid-new', 5],
      [null, join(dir, 'sid-new.jsonl')],
      ['a/b', join(dir, 'a', 'b.jsonl')],
    ] as const) {
      const readHead = vi.fn(async () => '')
      const s = svc({ readHead })
      const { nonce } = await s.prepare('term-1', ID, null, 0) as { nonce: string }
      expect(await s.claim('term-1', nonce, sid, p)).not.toBeNull()
      const got = await s.receipt('term-1', nonce)
      expect(got.state).toBe('claimed')
      expect(readHead).not.toHaveBeenCalled()
    }
  })

  it('an unreadable transcript is still waiting, and only the head of it is read', async () => {
    const readHead = vi.fn(async (_f: string, _m: number): Promise<string | null> => null)
    const s = svc({ readHead })
    const { nonce } = await s.prepare('term-1', ID, null, 0) as { nonce: string }
    await s.claim('term-1', nonce, 'sid-new', join(dir, 'sid-new.jsonl'))
    expect(await s.receipt('term-1', nonce)).toEqual({ state: 'claimed', sessionId: 'sid-new' })
    expect(readHead.mock.calls[0]).toEqual([join(dir, 'sid-new.jsonl'), RECEIPT_READ_BYTES])
    expect(await svc().receipt('term-1', nonce)).toEqual({ state: 'unknown' })
  })

  it('the default reader treats a transcript not written yet as nothing to read', async () => {
    const s = svc()
    const { nonce } = await s.prepare('term-1', ID, null, 0) as { nonce: string }
    const tpath = join(dir, 'sid-new.jsonl')
    await s.claim('term-1', nonce, 'sid-new', tpath)
    expect(await s.receipt('term-1', nonce)).toEqual({ state: 'claimed', sessionId: 'sid-new' })
  })

  it('a claim with no session id is claimed with no receipt to read', async () => {
    const s = svc()
    const { nonce } = await s.prepare('term-1', ID, null, 0) as { nonce: string }
    expect(await s.claim('term-1', nonce, undefined, undefined)).not.toBeNull()
    expect(await s.receipt('term-1', nonce)).toEqual({ state: 'claimed', sessionId: null })
  })

  it('a wrong nonce, another terminal, an expired note or a cancelled relay claims nothing', async () => {
    const s = svc()
    const { nonce } = await s.prepare('term-1', ID, null, 0) as { nonce: string }
    expect(await s.claim('term-1', 'f'.repeat(32), 'sid', null)).toBeNull()
    expect(await s.claim('term-2', nonce, 'sid', null)).toBeNull()
    expect(await s.receipt('term-1', 'f'.repeat(32))).toEqual({ state: 'unknown' })
    clock += PENDING_TTL_MS + 1
    expect(await s.claim('term-1', nonce, 'sid', null)).toBeNull()
    clock = 5_000
    const again = await s.prepare('term-1', ID, null, 0) as { nonce: string }
    await s.cancel('term-1')
    expect(await s.claim('term-1', again.nonce, 'sid', null)).toBeNull()
    expect(await s.receipt('term-1', again.nonce)).toEqual({ state: 'unknown' })
    expect(readdirSync(join(dir, 'pending'))).toEqual([])
  })

  it('a claim whose terminal id is not a string gets nothing and leaves the note for its own terminal', async () => {
    const s = svc()
    const { nonce } = await s.prepare('term-1', ID, null, 0) as { nonce: string }
    for (const bad of [undefined, null, 7, { id: 'term-1' }]) expect(await s.claim(bad, nonce, 'sid', null)).toBeNull()
    expect(await s.receipt('term-1', nonce)).toEqual({ state: 'waiting' })
    expect(await s.claim('term-1', nonce, 'sid', null)).toContain(NOTE)
  })

  it('a claim that outlived a newer prepare for the terminal still hands its note out but records nothing', async () => {
    // Two pending files cannot coexist (createPending drops older ones); this pins the record check itself.
    const s = svc()
    const a = await s.prepare('term-1', ID, null, 0) as { nonce: string }
    const pendingFile = join(dir, 'pending', `term-1.${a.nonce}.json`)
    const saved = readFileSync(pendingFile, 'utf8')
    const b = await s.prepare('term-1', ID, null, 0) as { nonce: string }
    writeFileSync(pendingFile, saved)
    expect(await s.claim('term-1', a.nonce, 'sid-a', join(dir, 'sid-a.jsonl'))).not.toBeNull()
    expect(await s.receipt('term-1', b.nonce)).toEqual({ state: 'waiting' })
  })
})

describe('RELAYDIALOG: keep (the relay waits on a question in the new session)', () => {
  it('keeps the unclaimed note alive past its plain life, for as long as the relay keeps it', async () => {
    const s = svc()
    const { nonce } = await s.prepare('term-1', ID, null, 0) as { nonce: string }
    for (let i = 0; i < 4; i++) {
      clock += PENDING_TTL_MS - 1_000
      expect(s.keep('term-1', nonce)).toBe(true)
    }
    clock += PENDING_TTL_MS - 1_000
    expect(await s.claim('term-1', nonce, 'sid-new', join(dir, 'sid-new.jsonl'))).toContain(NOTE)
  })

  it('never brings back a note past its life, and keeps nothing for another nonce, terminal, a claimed or cancelled relay', async () => {
    const s = svc()
    const { nonce } = await s.prepare('term-1', ID, null, 0) as { nonce: string }
    expect(s.keep('term-1', 'f'.repeat(32))).toBe(false)
    expect(s.keep('term-2', nonce)).toBe(false)
    clock += PENDING_TTL_MS + 1
    expect(s.keep('term-1', nonce)).toBe(false)
    expect(await s.claim('term-1', nonce, 'sid', null)).toBeNull()

    const b = await s.prepare('term-1', ID, null, 0) as { nonce: string }
    expect(s.keep('term-1', b.nonce)).toBe(true)
    expect(await s.claim('term-1', b.nonce, 'sid', null)).not.toBeNull()
    expect(s.keep('term-1', b.nonce)).toBe(false)

    const c = await s.prepare('term-1', ID, null, 0) as { nonce: string }
    await s.cancel('term-1')
    expect(s.keep('term-1', c.nonce)).toBe(false)
  })

  it('a Termpolis restart loses the keep: the note has its plain 5-minute life again, and a late claim is refused', async () => {
    const s = svc()
    const { nonce } = await s.prepare('term-1', ID, null, 0) as { nonce: string }
    clock += PENDING_TTL_MS - 1_000
    expect(s.keep('term-1', nonce)).toBe(true)
    // The restarted main: a new service over the same folder, with no memory of the keep.
    const restarted = svc()
    expect(restarted.keep('term-1', nonce)).toBe(false)
    clock += 2_000
    expect(await restarted.claim('term-1', nonce, 'sid', null)).toBeNull()
    expect(PENDING_TTL_MS).toBe(5 * 60_000)
  })

  it('a newer relay on the terminal ends the keep of the older one', async () => {
    const s = svc()
    const a = await s.prepare('term-1', ID, null, 0) as { nonce: string }
    expect(s.keep('term-1', a.nonce)).toBe(true)
    const b = await s.prepare('term-1', ID, null, 0) as { nonce: string }
    expect(s.keep('term-1', a.nonce)).toBe(false)
    expect(s.keep('term-1', b.nonce)).toBe(true)
  })
})
