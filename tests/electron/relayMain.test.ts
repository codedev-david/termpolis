// @vitest-environment node
// AUTORELAY (1.63.6): main's relay as the renderer and the memory hook see it — panes, the clean-point check,
// readiness, and the local log of ids, states and token counts.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, realpathSync, rmSync, writeFileSync, appendFileSync, readFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { readFrom } from '../../src/main/claudeBusy'
import { createRelayMain, relayPaths, profileReady, UNKNOWN_PANE, PANES_KEPT, LOG_MAX_BYTES } from '../../src/main/relayMain'

const ID = 'mem-1764790000000-3-abcdef'
const NOTE = 'Goal: ship. Next step: run the tests.'
let dir: string
let clock: number
const noteById = vi.fn(async (_id: string) => ({ content: NOTE, ts: 2_000 }))
const ready = vi.fn(async (_a: string | undefined) => ({ ok: true as const }))

function mk(extra: Partial<Parameters<typeof createRelayMain>[0]> = {}) {
  return createRelayMain({ dir: join(dir, 'pending'), noteById, ready, now: () => clock, logFile: join(dir, 'relay-log.jsonl'), ...extra })
}
const jl = (...o: unknown[]): string => o.map((x) => `${JSON.stringify(x)}\n`).join('')
const req = (id: string, input: number, output = 1): unknown => ({ type: 'assistant', message: { id, stop_reason: 'end_turn', usage: { input_tokens: input, output_tokens: output } } })
const logLines = (): Array<Record<string, unknown>> => readFileSync(join(dir, 'relay-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 20))

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'relay-main-')))
  clock = 5_000
  noteById.mockClear()
  ready.mockClear()
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('panes and the clean-point check', () => {
  it('a pane with no transcript named is unknown, and unknown is busy', async () => {
    expect(await mk().busy('term-1')).toEqual(UNKNOWN_PANE)
    expect(UNKNOWN_PANE.busy).toBe(true)
  })

  it('reads the transcript the hook named, only when it is absolute and named by the session id', async () => {
    const f = join(dir, 'sid-1.jsonl')
    writeFileSync(f, jl({ type: 'user', sessionId: 'sid-1', message: { content: 'go' } }, req('m1', 100)))
    const m = mk()
    for (const [t, s, p] of [
      ['bad pane', 'sid-1', f], [5, 'sid-1', f], ['term-1', 'a/b', f], ['term-1', 7, f],
      ['term-1', 'sid-1', 'sid-1.jsonl'], ['term-1', 'sid-1', join(dir, 'other.jsonl')], ['term-1', 'sid-1', 9],
    ] as const) m.noteTranscript(t, s, p)
    expect(await m.busy('term-1')).toEqual(UNKNOWN_PANE)
    m.noteTranscript('term-1', 'sid-1', f)
    expect(await m.busy('term-1')).toMatchObject({ known: true, sessionId: 'sid-1', context: 100, turnEnded: true, busy: false })
  })

  it('keeps following the same file, starts over on a new one, and forgets the oldest pane past the cap', async () => {
    const a = join(dir, 'sid-a.jsonl')
    const b = join(dir, 'sid-b.jsonl')
    writeFileSync(a, jl(req('m1', 100)))
    writeFileSync(b, jl(req('n1', 7)))
    const read = vi.fn(readFrom)
    const m = mk({ probeRead: read })
    m.noteTranscript('term-1', 'sid-a', a)
    await m.busy('term-1')
    m.noteTranscript('term-1', 'sid-a', a)
    await m.busy('term-1')
    expect(read.mock.calls.map((c) => c[1])).toEqual([0, readFileSync(a).length])
    m.noteTranscript('term-1', 'sid-b', b)
    expect(await m.busy('term-1')).toMatchObject({ context: 7 })
    for (let i = 0; i < PANES_KEPT; i++) m.noteTranscript(`p${i}`, 'sid-b', b)
    expect(await m.busy('term-1')).toEqual(UNKNOWN_PANE)
    expect((await m.busy(`p${PANES_KEPT - 1}`)).known).toBe(true)
    expect((await m.busy('p0')).known).toBe(true)
  })

  it('readiness comes from the profile check, with only a string account id passed on', async () => {
    const m = mk()
    ready.mockResolvedValueOnce({ ok: false, reason: 'no-hook' } as never)
    expect(await m.ready('acc-1')).toEqual({ ok: false, reason: 'no-hook' })
    await m.ready(5)
    expect(ready.mock.calls).toEqual([['acc-1'], [undefined]])
  })
})

describe('a relay, end to end through main, and its log', () => {
  it('logs the five requests before, the claim, the turn begun once, and the new session\'s first five', async () => {
    const old = join(dir, 'sid-old.jsonl')
    writeFileSync(old, jl(...[1, 2, 3, 4, 5, 6, 7].map((i) => req(`o${i}`, i * 1_000, i))))
    const m = mk()
    m.noteTranscript('term-1', 'sid-old', old)
    const prep = await m.prepare('term-1', ID, 'sid-old', 1_000) as { ok: true; nonce: string; marker: string }
    expect(prep.ok).toBe(true)
    const neu = join(dir, 'sid-new.jsonl')
    expect(await m.claim('term-1', 'f'.repeat(32), 'sid-new', neu)).toBeNull()
    const text = await m.claim('term-1', prep.nonce, 'sid-new', neu)
    expect(text).toContain(NOTE)
    // The pane now follows the new session's transcript.
    writeFileSync(neu, jl(
      { type: 'attachment', sessionId: 'sid-new', attachment: { type: 'hook_additional_context', hookEvent: 'SessionStart', content: [text] } },
      { type: 'user', sessionId: 'sid-new', message: { content: 'Carry on' } },
      req('n1', 900),
    ))
    expect(await m.busy('term-1')).toMatchObject({ sessionId: 'sid-new', context: 900 })
    expect(await m.receipt('term-1', prep.nonce)).toEqual({ state: 'begun', sessionId: 'sid-new' })
    expect(await m.receipt('term-1', prep.nonce)).toEqual({ state: 'begun', sessionId: 'sid-new' })
    m.noteTranscript('term-1', 'sid-new', neu)
    await flush()
    appendFileSync(neu, jl(req('n2', 1_000), req('n3', 1_100), req('n4', 1_200), req('n5', 1_300)))
    m.noteTranscript('term-1', 'sid-new', neu)
    await flush()
    m.noteTranscript('term-1', 'sid-new', neu)
    await flush()
    const lines = logLines()
    expect(lines.map((l) => l.event)).toEqual(['prepared', 'claimed', 'begun', 'after'])
    expect(lines[0]).toMatchObject({ terminalId: 'term-1', oldSessionId: 'sid-old', context: 7_000 })
    expect((lines[0].calls as Array<{ context: number }>).map((c) => c.context)).toEqual([3_000, 4_000, 5_000, 6_000, 7_000])
    expect(lines[3]).toMatchObject({ sessionId: 'sid-new' })
    expect((lines[3].calls as Array<{ context: number }>).map((c) => c.context)).toEqual([900, 1_000, 1_100, 1_200, 1_300])
    // A line with no timestamp has no time: JSON writes it as null.
    expect((lines[0].calls as unknown[])[0]).toEqual({ at: null, context: 3_000, input: 3_000, cacheRead: 0, cacheWrite: 0, output: 3 })
    // Nothing of the note or the messages is in the log.
    expect(readFileSync(join(dir, 'relay-log.jsonl'), 'utf8')).not.toContain('Goal')
    expect(readFileSync(join(dir, 'relay-log.jsonl'), 'utf8')).not.toContain('Carry on')
  })

  it('logs a refusal, and a prepare for a pane with no transcript logs no requests', async () => {
    const m = mk()
    noteById.mockResolvedValueOnce(null as never)
    expect(await m.prepare('term-1', ID, null, 0)).toEqual({ ok: false, reason: 'no-note' })
    expect((await m.prepare('term-1', ID, 5, 0)).ok).toBe(true)
    expect(logLines()).toEqual([
      { at: new Date(5_000).toISOString(), event: 'refused', terminalId: 'term-1', reason: 'no-note' },
      { at: new Date(5_000).toISOString(), event: 'prepared', terminalId: 'term-1', oldSessionId: null, context: null, calls: [] },
    ])
  })

  it('a cancel drops the note and logs its reason, short', async () => {
    const m = mk()
    const prep = await m.prepare('term-1', ID, null, 0) as { nonce: string }
    await m.cancel('term-1', `not-now${'x'.repeat(200)}`)
    await m.cancel('term-1', 5)
    expect(await m.claim('term-1', prep.nonce, 'sid-new', join(dir, 'sid-new.jsonl'))).toBeNull()
    expect(await m.receipt('term-1', prep.nonce)).toEqual({ state: 'unknown' })
    const lines = logLines()
    expect(lines[1]).toMatchObject({ event: 'cancelled', reason: `not-now${'x'.repeat(73)}` })
    expect(lines[2]).toMatchObject({ event: 'cancelled', reason: null })
  })

  it('a claim with no usable transcript leaves the pane unknown, so the next check is busy', async () => {
    const old = join(dir, 'sid-old.jsonl')
    writeFileSync(old, jl(req('o1', 10)))
    const m = mk()
    m.noteTranscript('term-1', 'sid-old', old)
    const prep = await m.prepare('term-1', ID, null, 0) as { nonce: string }
    expect(await m.claim('term-1', prep.nonce, null, null)).not.toBeNull()
    expect(await m.busy('term-1')).toEqual(UNKNOWN_PANE)
  })

  it('a stale claim after another prepare does not take over the newer relay\'s log', async () => {
    const m = mk()
    const a = await m.prepare('term-1', ID, null, 0) as { nonce: string }
    const saved = readFileSync(join(dir, 'pending', `term-1.${a.nonce}.json`), 'utf8')
    const b = await m.prepare('term-1', ID, null, 0) as { nonce: string }
    writeFileSync(join(dir, 'pending', `term-1.${a.nonce}.json`), saved)
    await m.claim('term-1', a.nonce, 'sid-a', join(dir, 'sid-a.jsonl'))
    writeFileSync(join(dir, 'sid-a.jsonl'), jl(...[1, 2, 3, 4, 5].map((i) => req(`a${i}`, i))))
    m.noteTranscript('term-1', 'sid-a', join(dir, 'sid-a.jsonl'))
    await flush()
    expect(logLines().map((l) => l.event)).toEqual(['prepared', 'prepared', 'claimed'])
    expect(await m.receipt('term-1', b.nonce)).toEqual({ state: 'waiting' })
  })

  it('without a log file nothing is written, and a failing write never fails the relay', async () => {
    const appendLog = vi.fn(async () => { throw new Error('disk full') })
    expect((await mk({ logFile: undefined, appendLog }).prepare('term-1', ID, null, 0)).ok).toBe(true)
    expect(appendLog).not.toHaveBeenCalled()
    expect((await mk({ appendLog }).prepare('term-1', ID, null, 0)).ok).toBe(true)
    expect(appendLog).toHaveBeenCalledTimes(1)
    expect(existsSync(join(dir, 'relay-log.jsonl'))).toBe(false)
  })

  it('the log is moved aside once it passes its size cap', async () => {
    const file = join(dir, 'relay-log.jsonl')
    writeFileSync(file, 'x'.repeat(LOG_MAX_BYTES + 1))
    await mk().cancel('term-1', 'x')
    expect(readFileSync(`${file}.1`, 'utf8').length).toBe(LOG_MAX_BYTES + 1)
    expect(logLines()).toHaveLength(1)
  })
})

describe('IPC', () => {
  it('registers the five channels and passes their arguments through', async () => {
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>()
    const m = mk()
    m.register({ handle: (ch, fn) => { handlers.set(ch, fn) } })
    expect([...handlers.keys()].sort()).toEqual(['relay:busy', 'relay:cancel', 'relay:prepare', 'relay:ready', 'relay:receipt'])
    expect(await handlers.get('relay:ready')!(null, 'acc')).toEqual({ ok: true })
    expect(await handlers.get('relay:busy')!(null, 'term-1')).toEqual(UNKNOWN_PANE)
    const prep = await handlers.get('relay:prepare')!(null, 'term-1', ID, 'sid-old', '1000') as { ok: true; nonce: string }
    expect(prep.ok).toBe(true)
    expect(await handlers.get('relay:receipt')!(null, 'term-1', prep.nonce)).toEqual({ state: 'waiting' })
    await handlers.get('relay:cancel')!(null, 'term-1', 'not-now')
    expect(await handlers.get('relay:receipt')!(null, 'term-1', prep.nonce)).toEqual({ state: 'unknown' })
    expect(await handlers.get('relay:prepare')!(null, 'term-1', ID, null, '3000')).toEqual({ ok: false, reason: 'old-note' })
  })

  it('a launch is ready only on a connected account whose profile settings carry the memory hook', async () => {
    const read = vi.fn(async (f: string) => {
      if (f === join('/acct', 'settings.json')) return '{"hooks":1}'
      if (f === join('/default', 'settings.json')) return '{"hooks":0}'
      if (f === join('/broken', 'settings.json')) return '{'
      throw new Error('ENOENT')
    })
    const hasHook = (s: unknown): boolean => (s as { hooks: number }).hooks === 1
    expect(await profileReady({ connected: false, target: { dir: '/acct' } }, '/default', read, hasHook)).toEqual({ ok: false, reason: 'not-connected' })
    expect(read).not.toHaveBeenCalled()
    expect(await profileReady({ connected: true, target: { dir: '/acct' } }, '/default', read, hasHook)).toEqual({ ok: true })
    expect(await profileReady({ connected: true }, '/default', read, hasHook)).toEqual({ ok: false, reason: 'no-hook' })
    expect(await profileReady({ connected: true, target: { dir: '/broken' } }, '/default', read, hasHook)).toEqual({ ok: false, reason: 'no-hook' })
    expect(await profileReady({ connected: true, target: { dir: '/gone' } }, '/default', read, hasHook)).toEqual({ ok: false, reason: 'no-hook' })
    expect(read.mock.calls.map((c) => c[0])).toEqual([join('/acct', 'settings.json'), join('/default', 'settings.json'), join('/broken', 'settings.json'), join('/gone', 'settings.json')])
  })

  it('names its files under userData', () => {
    expect(relayPaths(join('u', 'd'))).toEqual({ dir: join('u', 'd', 'relay-pending'), logFile: join('u', 'd', 'relay-log.jsonl') })
  })
})
