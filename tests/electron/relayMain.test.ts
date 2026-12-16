// @vitest-environment node
// AUTORELAY (1.63.6): main's relay as the renderer and the memory hook see it — panes, the clean-point check,
// readiness, and the local log of ids, states and token counts.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, realpathSync, rmSync, writeFileSync, appendFileSync, readFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join, basename } from 'path'
import { readFrom } from '../../src/main/claudeBusy'
import { createRelayMain, relayPaths, profileReady, UNKNOWN_PANE, PANES_KEPT, LOG_MAX_BYTES, CONTEXT_POLL_MS, CONTEXT_FIRED_KEPT, CONTEXT_TICK_BYTES } from '../../src/main/relayMain'
import { RELAY_CONTEXT_TOKENS } from '../../src/shared/relayLaunch'

const ID = 'mem-1764790000000-3-abcdef'
const NOTE = 'Goal: ship. Next step: run the tests.'
let dir: string
let clock: number
const noteById = vi.fn(async (_id: string) => ({ content: NOTE, ts: 2_000 }))
const ready = vi.fn(async (_a: string | undefined) => ({ ok: true as const }))

const made: Array<ReturnType<typeof createRelayMain>> = []
function mk(extra: Partial<Parameters<typeof createRelayMain>[0]> = {}) {
  const m = createRelayMain({ dir: join(dir, 'pending'), noteById, ready, now: () => clock, logFile: join(dir, 'relay-log.jsonl'), ...extra })
  made.push(m)
  return m
}
const jl = (...o: unknown[]): string => o.map((x) => `${JSON.stringify(x)}\n`).join('')
const req = (id: string, input: number, output = 1): unknown => ({ type: 'assistant', message: { id, stop_reason: 'end_turn', usage: { input_tokens: input, output_tokens: output } } })
const logLines = (): Array<Record<string, unknown>> => readFileSync(join(dir, 'relay-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 20))
/** GOBACKRACE: what busy answers for a pane main does not follow: unknown, never seen starting, at main's clock now. */
const UNKNOWN_SEEN = { ...UNKNOWN_PANE, notedAt: null, at: expect.any(Number) }

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'relay-main-')))
  clock = 5_000
  noteById.mockClear()
  ready.mockClear()
})
// The fired-sessions save runs in the background (a new relay-fired.json): the folder goes only after it, or macOS answers ENOTEMPTY.
afterEach(async () => {
  await Promise.all(made.splice(0).map((m) => m.settled()))
  rmSync(dir, { recursive: true, force: true })
})

describe('panes and the clean-point check', () => {
  it('a pane with no transcript named is unknown, and unknown is busy', async () => {
    expect(await mk().busy('term-1')).toEqual(UNKNOWN_SEEN)
    expect(UNKNOWN_PANE.busy).toBe(true)
  })

  it('reads the transcript the hook named, only when it is absolute and named by the session id', async () => {
    const f = join(dir, 'sid-1.jsonl')
    writeFileSync(f, jl({ type: 'user', sessionId: 'sid-1', message: { content: 'go' } }, req('m1', 100)))
    const m = mk()
    for (const [t, s, p] of [
      ['bad pane', 'sid-1', f], [5, 'sid-1', f], ['term-1', 'a/b', f], ['term-1', 7, f],
      ['term-1', 'sid-1', 'sid-1.jsonl'], ['term-1', 'sid-1', join(dir, 'other.jsonl')], ['term-1', 'sid-1', 9],
      // A network path would make Windows contact that host when it is read.
      ['term-1', 'sid-1', '\\\\host\\share\\sid-1.jsonl'], ['term-1', 'sid-1', '//host/share/sid-1.jsonl'],
    ] as const) m.noteTranscript(t, s, p)
    expect(await m.busy('term-1')).toEqual(UNKNOWN_SEEN)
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
    expect(await m.busy('term-1')).toEqual(UNKNOWN_SEEN)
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

  // AFTERLOG (T4 run 9): on a profile with the SessionStart hook alone (David's legacy ledger), main is told of the new
  // session once, at its start, before it made any request; nothing re-notes it. The context check reads the pane anyway,
  // so the new session's first five come from there.
  it('AFTERLOG: a new session noted once, at its start, gets its first five logged by the context check, once', async () => {
    const old = join(dir, 'sid-old.jsonl')
    writeFileSync(old, jl(...[1, 2, 3, 4, 5, 6, 7].map((i) => req(`o${i}`, i * 1_000, i))))
    const read = vi.fn(readFrom)
    const m = mk({ probeRead: read })
    m.noteTranscript('term-1', 'sid-old', old, true)
    const prep = await m.prepare('term-1', ID, 'sid-old', 1_000) as { ok: true; nonce: string }
    expect(prep.ok).toBe(true)
    const neu = join(dir, 'sid-new.jsonl')
    const text = await m.claim('term-1', prep.nonce, 'sid-new', neu)
    expect(text).toContain(NOTE)
    // The SessionStart delivery, the only one this profile makes, came before any request.
    m.noteTranscript('term-1', 'sid-new', neu, true)
    await flush()
    const after = (): Array<Record<string, unknown>> => logLines().filter((l) => l.event === 'after')
    writeFileSync(neu, jl(
      { type: 'attachment', sessionId: 'sid-new', attachment: { type: 'hook_additional_context', hookEvent: 'SessionStart', content: [text] } },
      { type: 'user', sessionId: 'sid-new', message: { content: 'Carry on' } },
    ))
    for (const [i, input] of [900, 1_000, 1_100, 1_200].entries()) {
      appendFileSync(neu, jl(req(`n${i + 1}`, input)))
      await m.contextTick()
      await flush()
      expect(after(), `after request ${i + 1}`).toEqual([])
    }
    appendFileSync(neu, jl(req('n5', 1_300)))
    const reads = read.mock.calls.length
    await m.contextTick()
    await flush()
    // The check that logs it reads the transcript once, as every check does: no read of its own.
    expect(read.mock.calls.length - reads).toBe(1)
    expect(after()).toHaveLength(1)
    expect(after()[0]).toMatchObject({ event: 'after', terminalId: 'term-1', sessionId: 'sid-new' })
    expect((after()[0].calls as Array<{ context: number }>).map((c) => c.context)).toEqual([900, 1_000, 1_100, 1_200, 1_300])
    // Later checks and later requests add nothing.
    appendFileSync(neu, jl(req('n6', 1_400)))
    await m.contextTick()
    await m.contextTick()
    await flush()
    expect(after()).toHaveLength(1)
    // Once it is logged, a later delivery for the pane reads nothing more for it.
    const logged = read.mock.calls.length
    m.noteTranscript('term-1', 'sid-new', neu)
    await flush()
    expect(read.mock.calls.length).toBe(logged)
    expect(logLines().map((l) => l.event)).toEqual(['prepared', 'claimed', 'after'])
  })

  it('AFTERLOG: the context check logs no first five for a pane that never relayed, before the claim, or after Go back', async () => {
    const m = mk()
    // term-2 never relays: a session with seven requests, checked again and again.
    const other = join(dir, 'sid-other.jsonl')
    writeFileSync(other, jl(...[1, 2, 3, 4, 5, 6, 7].map((i) => req(`x${i}`, i * 100))))
    m.noteTranscript('term-2', 'sid-other', other, true)
    // term-1 relays: between prepare and the claim its pane still runs the old session, seven requests long.
    const old = join(dir, 'sid-old.jsonl')
    writeFileSync(old, jl(...[1, 2, 3, 4, 5, 6, 7].map((i) => req(`o${i}`, i * 1_000))))
    m.noteTranscript('term-1', 'sid-old', old, true)
    const prep = await m.prepare('term-1', ID, 'sid-old', 1_000) as { ok: true; nonce: string }
    expect(prep.ok).toBe(true)
    for (let i = 0; i < 3; i++) await m.contextTick()
    await flush()
    expect(logLines().filter((l) => l.event === 'after')).toEqual([])
    // The claim, two requests in the new session, then Go back: the pane runs the old session again.
    const neu = join(dir, 'sid-new.jsonl')
    expect(await m.claim('term-1', prep.nonce, 'sid-new', neu)).toContain(NOTE)
    writeFileSync(neu, jl(req('n1', 900), req('n2', 1_000)))
    await m.contextTick()
    m.noteTranscript('term-1', 'sid-old', old, true)
    appendFileSync(old, jl(req('o8', 8_000)))
    for (let i = 0; i < 3; i++) await m.contextTick()
    await flush()
    expect(logLines().map((l) => l.event)).toEqual(['prepared', 'claimed'])
  })

  it('AFTERLOG: the prompt hook and the context check both seeing the fifth request still log it once', async () => {
    const m = mk()
    const old = join(dir, 'sid-old.jsonl')
    writeFileSync(old, jl(...[1, 2, 3, 4, 5].map((i) => req(`o${i}`, i * 1_000))))
    m.noteTranscript('term-1', 'sid-old', old, true)
    const prep = await m.prepare('term-1', ID, 'sid-old', 1_000) as { ok: true; nonce: string }
    const neu = join(dir, 'sid-new.jsonl')
    expect(await m.claim('term-1', prep.nonce, 'sid-new', neu)).toContain(NOTE)
    writeFileSync(neu, jl(...[1, 2, 3, 4].map((i) => req(`n${i}`, i * 100))))
    m.noteTranscript('term-1', 'sid-new', neu)
    await m.contextTick()
    await flush()
    appendFileSync(neu, jl(req('n5', 500)))
    // The context check reads first and logs it; the prompt hook's delivery comes while that read is under way.
    const tick = m.contextTick()
    m.noteTranscript('term-1', 'sid-new', neu)
    await tick
    await flush()
    expect(logLines().filter((l) => l.event === 'after')).toHaveLength(1)
    // Both at once, three times over: the prompt hook's delivery (started unset) and the context check.
    for (let i = 0; i < 3; i++) {
      m.noteTranscript('term-1', 'sid-new', neu)
      await Promise.all([m.contextTick(), m.contextTick()])
      m.noteTranscript('term-1', 'sid-new', neu)
    }
    await flush()
    const after = logLines().filter((l) => l.event === 'after')
    expect(after).toHaveLength(1)
    expect((after[0].calls as Array<{ context: number }>).map((c) => c.context)).toEqual([100, 200, 300, 400, 500])
  })

  it('AFTERLOG: the context check logs the first five only at a clean turn end, never mid-turn', async () => {
    const m = mk()
    const old = join(dir, 'sid-old.jsonl')
    writeFileSync(old, jl(req('o1', 1_000)))
    m.noteTranscript('term-1', 'sid-old', old, true)
    const prep = await m.prepare('term-1', ID, 'sid-old', 1_000) as { ok: true; nonce: string }
    const neu = join(dir, 'sid-new.jsonl')
    expect(await m.claim('term-1', prep.nonce, 'sid-new', neu)).toContain(NOTE)
    await flush()
    // The fifth request asks for a tool: the turn goes on.
    writeFileSync(neu, jl(...[1, 2, 3, 4].map((i) => req(`n${i}`, i * 100)),
      { type: 'assistant', message: { id: 'n5', stop_reason: 'tool_use', usage: { input_tokens: 500, output_tokens: 9 } } }))
    for (let i = 0; i < 3; i++) await m.contextTick()
    await flush()
    expect(logLines().filter((l) => l.event === 'after')).toEqual([])
    appendFileSync(neu, jl({ type: 'user', sessionId: 'sid-new', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } }, req('n6', 600)))
    await m.contextTick()
    await flush()
    const after = logLines().filter((l) => l.event === 'after')
    expect(after).toHaveLength(1)
    expect((after[0].calls as Array<{ context: number }>).map((c) => c.context)).toEqual([100, 200, 300, 400, 500])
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
    expect(await m.busy('term-1')).toEqual(UNKNOWN_SEEN)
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

// The ruling's trigger: a pane whose own transcript shows a context of 120k tokens at a clean turn end starts the
// relay. Context is the last main-chain request's input + cache read + cache write (claudeBusy.ts).
describe('the context trigger', () => {
  type Usage = { input_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number }
  /** A request of a long session: every field of the sum is non-zero, so leaving any one out falls short. */
  const AT: Usage = { input_tokens: 1, cache_read_input_tokens: 100_000, cache_creation_input_tokens: 19_999 }
  const turn = (id: string, usage: Usage, stop: string | null = 'end_turn'): unknown => ({ type: 'assistant', message: { id, model: 'claude-opus-5-5', stop_reason: stop, usage: { ...usage, output_tokens: 50 } } })
  const user = (content: unknown): unknown => ({ type: 'user', message: { content } })
  let sent: Array<[string, unknown]>
  const send = (channel: string, payload: unknown): void => { sent.push([channel, payload]) }
  beforeEach(() => { sent = [] })

  it('is one constant: 120,000 tokens', () => {
    expect(RELAY_CONTEXT_TOKENS).toBe(120_000)
  })

  it('a pane whose last request carried 120,000 tokens at the end of its turn starts the relay, once per session', async () => {
    const f = join(dir, 'sid-1.jsonl')
    writeFileSync(f, jl(user('read the release workflow'), turn('m1', AT)))
    const m = mk({ send })
    m.noteTranscript('term-1', 'sid-1', f)
    const fired = { terminalId: 'term-1', sessionId: 'sid-1', context: 120_000 }
    expect(await m.contextTick()).toEqual([fired])
    expect(sent).toEqual([['relay:context', fired]])
    // The same session's next turn, longer still: nothing more.
    appendFileSync(f, jl(user('and the next one'), turn('m2', { ...AT, cache_read_input_tokens: 150_000 })))
    expect(await m.contextTick()).toEqual([])
    expect(sent).toHaveLength(1)
    expect(logLines()).toEqual([{ at: new Date(5_000).toISOString(), event: 'context', terminalId: 'term-1', sessionId: 'sid-1', context: 120_000 }])
  })

  it('119,999 tokens start nothing', async () => {
    const f = join(dir, 'sid-1.jsonl')
    writeFileSync(f, jl(user('go'), turn('m1', { ...AT, cache_creation_input_tokens: 19_998 })))
    const m = mk({ send })
    m.noteTranscript('term-1', 'sid-1', f)
    expect(await m.contextTick()).toEqual([])
    expect(sent).toEqual([])
  })

  it('tells the window the context the turn ended at, not the line it crossed', async () => {
    const f = join(dir, 'sid-1.jsonl')
    writeFileSync(f, jl(user('go'), turn('m1', { ...AT, cache_read_input_tokens: 111_400 })))
    const m = mk({ send })
    m.noteTranscript('term-1', 'sid-1', f)
    const fired = { terminalId: 'term-1', sessionId: 'sid-1', context: 131_400 }
    expect(await m.contextTick()).toEqual([fired])
    expect(sent).toEqual([['relay:context', fired]])
  })

  it('waits for the turn to end, and background work defers it until that work is done', async () => {
    const f = join(dir, 'sid-1.jsonl')
    writeFileSync(f, jl(user('go'), turn('m1', { ...AT, cache_read_input_tokens: 110_000 }, 'tool_use')))
    const m = mk({ send })
    m.noteTranscript('term-1', 'sid-1', f)
    // Mid-turn, past the line: nothing.
    expect(await m.contextTick()).toEqual([])
    // The turn ends with a background shell still running: busy, so nothing.
    appendFileSync(f, jl(
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { run_in_background: true } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok' }] }, toolUseResult: { backgroundTaskId: 'b1' } },
      turn('m2', AT),
    ))
    expect(await m.contextTick()).toEqual([])
    expect(await m.busy('term-1')).toMatchObject({ turnEnded: true, busy: true, context: 120_000 })
    // Its notification comes in and Claude ends that turn too: a clean point.
    appendFileSync(f, jl(user('<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>'), turn('m3', AT)))
    expect(await m.contextTick()).toEqual([{ terminalId: 'term-1', sessionId: 'sid-1', context: 120_000 }])
  })

  it('a request of 120,000 tokens partway through a turn waits for the turn to end, though nothing else runs', async () => {
    const f = join(dir, 'sid-1.jsonl')
    // Claude Code writes a turn's assistant lines as they stream, before its stop reason is known.
    writeFileSync(f, jl(user('go'), turn('m1', AT, null)))
    const m = mk({ send })
    m.noteTranscript('term-1', 'sid-1', f)
    expect(await m.busy('term-1')).toMatchObject({ known: true, turnEnded: false, busy: false, context: 120_000 })
    expect(await m.contextTick()).toEqual([])
    appendFileSync(f, jl(turn('m1', AT)))
    expect(await m.contextTick()).toEqual([{ terminalId: 'term-1', sessionId: 'sid-1', context: 120_000 }])
    expect(sent).toHaveLength(1)
  })

  it('settled() resolves once the background save of the fired sessions is on disk', async () => {
    const f = join(dir, 'sid-1.jsonl')
    writeFileSync(f, jl(user('go'), turn('m1', AT)))
    const m = mk({ send })
    await m.settled() // nothing to wait for yet
    m.noteTranscript('term-1', 'sid-1', f)
    expect(await m.contextTick()).toHaveLength(1)
    await m.settled()
    expect(JSON.parse(readFileSync(join(dir, 'relay-fired.json'), 'utf8'))).toEqual({ fired: ['sid-1'] })
  })

  it('a pane with no transcript named, or one that cannot be read, starts nothing; with no sender it is only returned', async () => {
    expect(await mk({ send }).contextTick()).toEqual([])
    const f = join(dir, 'sid-1.jsonl')
    writeFileSync(f, jl(user('go'), turn('m1', AT)))
    const unread = mk({ send, probeRead: async () => null })
    unread.noteTranscript('term-1', 'sid-1', f)
    expect(await unread.contextTick()).toEqual([])
    expect(sent).toEqual([])
    const quiet = mk()
    quiet.noteTranscript('term-1', 'sid-1', f)
    expect(await quiet.contextTick()).toEqual([{ terminalId: 'term-1', sessionId: 'sid-1', context: 120_000 }])
  })

  it('a window that cannot be told does not stop the check, and the start is still logged', async () => {
    const f = join(dir, 'sid-1.jsonl')
    writeFileSync(f, jl(user('go'), turn('m1', AT)))
    const m = mk({ send: () => { throw new Error('window gone') } })
    m.noteTranscript('term-1', 'sid-1', f)
    expect(await m.contextTick()).toEqual([{ terminalId: 'term-1', sessionId: 'sid-1', context: 120_000 }])
    expect(logLines().map((l) => l.event)).toEqual(['context'])
  })

  it('a pane that moves to another session while it is read is not started from the old one', async () => {
    const a = join(dir, 'sid-a.jsonl')
    const b = join(dir, 'sid-b.jsonl')
    writeFileSync(a, jl(user('go'), turn('m1', AT)))
    writeFileSync(b, jl(user('go'), turn('n1', { ...AT, cache_read_input_tokens: 10 })))
    let moved = false
    let m: ReturnType<typeof mk> | null = null
    const read = vi.fn(async (file: string, from: number, max: number) => {
      const buf = await readFrom(file, from, max)
      if (!moved) { moved = true; m!.noteTranscript('term-1', 'sid-b', b) }
      return buf
    })
    m = mk({ send, probeRead: read })
    m.noteTranscript('term-1', 'sid-a', a)
    expect(await m.contextTick()).toEqual([])
    expect(sent).toEqual([])
  })

  it('Go back to the session that started a relay does not start another; the fresh session gets its own at 120k', async () => {
    const old = join(dir, 'sid-old.jsonl')
    writeFileSync(old, jl(user('go'), turn('o1', AT)))
    const m = mk({ send })
    m.noteTranscript('term-1', 'sid-old', old)
    expect(await m.contextTick()).toHaveLength(1)
    const prep = await m.prepare('term-1', ID, 'sid-old', 1_000) as { nonce: string }
    const neu = join(dir, 'sid-new.jsonl')
    writeFileSync(neu, jl(user('Carry on'), turn('n1', { ...AT, cache_read_input_tokens: 5_000 })))
    expect(await m.claim('term-1', prep.nonce, 'sid-new', neu)).not.toBeNull()
    expect(await m.contextTick()).toEqual([])
    // Go back: Claude resumes the old session, and the hook names its transcript again at the next prompt.
    appendFileSync(old, jl(user('back again'), turn('o2', { ...AT, cache_read_input_tokens: 105_000 })))
    m.noteTranscript('term-1', 'sid-old', old)
    expect(await m.contextTick()).toEqual([])
    // The fresh session, once it is long too, starts its own.
    appendFileSync(neu, jl(user('more'), turn('n2', AT)))
    m.noteTranscript('term-1', 'sid-new', neu)
    expect(await m.contextTick()).toEqual([{ terminalId: 'term-1', sessionId: 'sid-new', context: 120_000 }])
    expect(sent.map((s) => (s[1] as { sessionId: string }).sessionId)).toEqual(['sid-old', 'sid-new'])
  })

  it('remembers the last sessions it started, and forgets the oldest past the cap', async () => {
    const m = mk({ send })
    const file = (i: number): string => {
      const f = join(dir, `sid-${i}.jsonl`)
      writeFileSync(f, jl(user('go'), turn(`m${i}`, AT)))
      return f
    }
    for (let i = 0; i <= CONTEXT_FIRED_KEPT; i++) {
      m.noteTranscript('term-1', `sid-${i}`, file(i))
      expect(await m.contextTick()).toHaveLength(1)
    }
    // The newest still is remembered; the first has been forgotten, so it can start one again.
    m.noteTranscript('term-1', 'sid-1', join(dir, 'sid-1.jsonl'))
    expect(await m.contextTick()).toEqual([])
    m.noteTranscript('term-1', 'sid-0', join(dir, 'sid-0.jsonl'))
    expect(await m.contextTick()).toHaveLength(1)
  })

  it('one check reads at most 8 MiB across all panes; the next goes on with the following panes, and each catches up and starts its relay', async () => {
    expect(CONTEXT_TICK_BYTES).toBe(8 * 1024 * 1024)
    const filler = `${JSON.stringify({ type: 'progress', data: 'x'.repeat(1_000) })}\n`
    // More than one check's budget of new lines in each pane, then a request at the line.
    const lines = Math.ceil((8 * 1024 * 1024 + 1) / filler.length)
    const keys = ['a', 'b', 'c']
    const reads: Array<{ file: string; max: number; got: number }> = []
    const read = async (file: string, from: number, max: number): Promise<Buffer | null> => {
      const b = await readFrom(file, from, max)
      reads.push({ file: basename(file), max, got: b?.length ?? 0 })
      return b
    }
    const m = mk({ send, probeRead: read })
    for (const k of keys) {
      const f = join(dir, `sid-${k}.jsonl`)
      writeFileSync(f, filler.repeat(lines) + jl(turn(`m-${k}`, AT)))
      m.noteTranscript(`term-${k}`, `sid-${k}`, f)
    }
    const ticks: Array<Array<{ file: string; max: number; got: number }>> = []
    const fired: string[] = []
    for (let i = 0; i < 12 && fired.length < 3; i++) {
      reads.length = 0
      fired.push(...(await m.contextTick()).map((t) => t.terminalId))
      ticks.push([...reads])
      expect(reads.reduce((n, r) => n + r.got, 0)).toBeLessThanOrEqual(8 * 1024 * 1024)
    }
    // Each of the first three checks spends the whole budget on one pane, in turn; the fourth starts again at the first.
    expect(ticks.slice(0, 3).map((t) => t.map((r) => r.file))).toEqual([['sid-a.jsonl'], ['sid-b.jsonl'], ['sid-c.jsonl']])
    expect(ticks.slice(0, 3).map((t) => t[0].got)).toEqual([8 * 1024 * 1024, 8 * 1024 * 1024, 8 * 1024 * 1024])
    expect(ticks[3].map((r) => r.file)).toEqual(['sid-a.jsonl', 'sid-b.jsonl', 'sid-c.jsonl'])
    expect(ticks[3][1].max).toBe(8 * 1024 * 1024 - ticks[3][0].got)
    expect(ticks).toHaveLength(4)
    expect(fired).toEqual(['term-a', 'term-b', 'term-c'])
    expect(sent).toHaveLength(3)
  })

  it('RELAYFIX A11: a pane the rest of the budget cut short starts the next check, so a long line behind a busy pane is passed', async () => {
    const filler = `${JSON.stringify({ type: 'progress', data: 'x'.repeat(1_000) })}\n`
    // Pane a writes almost a whole budget of new lines before every check; pane b has one line longer than what is left.
    const busy = Buffer.from(filler.repeat(Math.floor((CONTEXT_TICK_BYTES - 200) / filler.length)))
    const fb = join(dir, 'sid-b.jsonl')
    writeFileSync(fb, jl({ type: 'progress', data: 'y'.repeat(2_000) }, turn('m-b', AT)))
    const reads: Array<{ file: string; max: number }> = []
    const read = async (file: string, from: number, max: number): Promise<Buffer | null> => {
      reads.push({ file: basename(file), max })
      return basename(file) === 'sid-a.jsonl' ? busy.subarray(0, max) : readFrom(file, from, max)
    }
    const m = mk({ send, probeRead: read })
    m.noteTranscript('term-a', 'sid-a', join(dir, 'sid-a.jsonl'))
    m.noteTranscript('term-b', 'sid-b', fb)
    const fired: string[] = []
    for (let i = 0; i < 4 && fired.length === 0; i++) fired.push(...(await m.contextTick()).map((t) => t.terminalId))
    expect(fired).toEqual(['term-b'])
    // b was cut short once, then read first with the whole budget.
    expect(reads.filter((r) => r.file === 'sid-b.jsonl').map((r) => r.max)).toEqual([CONTEXT_TICK_BYTES - busy.length, CONTEXT_TICK_BYTES])
  })

  it('a pane whose Claude moves to a new session goes to the end of the round, and is read from its start', async () => {
    const filler = `${JSON.stringify({ type: 'progress', data: 'x'.repeat(1_000) })}\n`
    const lines = Math.ceil((8 * 1024 * 1024 + 1) / filler.length)
    const order: string[] = []
    const read = async (file: string, from: number, max: number): Promise<Buffer | null> => { order.push(basename(file)); return readFrom(file, from, max) }
    const m = mk({ send, probeRead: read })
    for (const k of ['a', 'b']) {
      const f = join(dir, `sid-${k}.jsonl`)
      writeFileSync(f, filler.repeat(lines) + jl(turn(`m-${k}`, AT)))
      m.noteTranscript(`term-${k}`, `sid-${k}`, f)
    }
    await m.contextTick()
    expect(order).toEqual(['sid-a.jsonl'])
    // term-a's Claude moves to a new session: its pane is read again from the start, at the end of the round.
    const c = join(dir, 'sid-c.jsonl')
    writeFileSync(c, jl(user('go')))
    m.noteTranscript('term-a', 'sid-c', c)
    order.length = 0
    await m.contextTick()
    expect(order).toEqual(['sid-b.jsonl'])
    order.length = 0
    await m.contextTick()
    expect(order).toEqual(['sid-c.jsonl', 'sid-b.jsonl'])
  })

  it('main checks every few seconds, one check at a time, until it is stopped', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const m = mk({ send })
      let release: () => void = () => {}
      const tick = vi.spyOn(m, 'contextTick').mockImplementation(() => new Promise((r) => { release = () => r([]) }))
      const stop = m.watchContext()
      expect(CONTEXT_POLL_MS).toBe(3_000)
      vi.advanceTimersByTime(CONTEXT_POLL_MS - 1)
      expect(tick).toHaveBeenCalledTimes(0)
      vi.advanceTimersByTime(1)
      expect(tick).toHaveBeenCalledTimes(1)
      // A check still running is not started again.
      vi.advanceTimersByTime(CONTEXT_POLL_MS * 3)
      expect(tick).toHaveBeenCalledTimes(1)
      release()
      await flush()
      // A check that fails does not stop the next one.
      tick.mockImplementationOnce(() => Promise.reject(new Error('gone')))
      vi.advanceTimersByTime(CONTEXT_POLL_MS)
      expect(tick).toHaveBeenCalledTimes(2)
      await flush()
      vi.advanceTimersByTime(CONTEXT_POLL_MS)
      expect(tick).toHaveBeenCalledTimes(3)
      release()
      await flush()
      stop()
      vi.advanceTimersByTime(CONTEXT_POLL_MS * 5)
      expect(tick).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a compaction starts the relay, read from the transcript (T4 run 6)', () => {
  // A profile connected the legacy way has no PostCompact hook: the compact_boundary line Claude Code writes is the
  // only sign of a compaction, and main reads it with the context.
  const turn = (id: string, context: number): unknown => ({ type: 'assistant', message: { id, model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { input_tokens: 1, cache_read_input_tokens: context - 1, cache_creation_input_tokens: 0, output_tokens: 5 } } })
  const user = (content: unknown): unknown => ({ type: 'user', message: { content } })
  const boundary = (at: number, trigger = 'manual', postTokens: unknown = 9_000): unknown => ({ type: 'system', subtype: 'compact_boundary', timestamp: new Date(at).toISOString(), compactMetadata: { trigger, preTokens: 140_000, postTokens } })
  const summary = (): unknown => ({ type: 'user', isCompactSummary: true, message: { content: 'This session is being continued from a previous conversation.' } })
  let sent: Array<[string, unknown]>
  const send = (channel: string, payload: unknown): void => { sent.push([channel, payload]) }
  beforeEach(() => { sent = [] })

  it('one made after the pane was named starts it once, with the context it left, and is logged', async () => {
    const f = join(dir, 'sid-1.jsonl')
    writeFileSync(f, jl(user('go'), turn('m1', 60_000)))
    const m = mk({ send })
    m.noteTranscript('term-1', 'sid-1', f)
    expect(await m.contextTick()).toEqual([])
    appendFileSync(f, jl(boundary(6_000), summary(), user('<command-name>/compact</command-name>'), user('<local-command-stdout>Compacted </local-command-stdout>')))
    const t = { terminalId: 'term-1', sessionId: 'sid-1', context: 9_000, compacted: true }
    expect(await m.contextTick()).toEqual([t])
    expect(sent).toEqual([['relay:context', t]])
    expect(await m.contextTick()).toEqual([])
    expect(logLines()).toEqual([{ at: new Date(5_000).toISOString(), event: 'compacted', terminalId: 'term-1', sessionId: 'sid-1', context: 9_000 }])
  })

  it('one in the transcript from before the pane was named starts nothing, nor does one with no time', async () => {
    const f = join(dir, 'sid-1.jsonl')
    writeFileSync(f, jl(user('go'), turn('m1', 60_000), boundary(4_000), summary(), turn('m2', 9_500), { ...(boundary(0) as object), timestamp: 'x' }))
    const m = mk({ send })
    m.noteTranscript('term-1', 'sid-1', f)
    expect(await m.contextTick()).toEqual([])
    // Only one made later.
    appendFileSync(f, jl(user('more'), turn('m3', 30_000), boundary(7_000, 'auto', 4_000), summary()))
    expect(await m.contextTick()).toEqual([{ terminalId: 'term-1', sessionId: 'sid-1', context: 4_000, compacted: true }])
  })

  it('a session that already started a relay at 120k still starts one at its compaction; two at once start one', async () => {
    const f = join(dir, 'sid-1.jsonl')
    writeFileSync(f, jl(user('go'), turn('m1', 130_000)))
    const m = mk({ send })
    m.noteTranscript('term-1', 'sid-1', f)
    expect(await m.contextTick()).toEqual([{ terminalId: 'term-1', sessionId: 'sid-1', context: 130_000 }])
    appendFileSync(f, jl(boundary(6_000), summary(), boundary(6_500, 'manual', 8_000), summary()))
    expect(await m.contextTick()).toEqual([{ terminalId: 'term-1', sessionId: 'sid-1', context: 8_000, compacted: true }])
    expect(sent).toHaveLength(2)
  })

  it('one made the very millisecond the pane was named starts it', async () => {
    const f = join(dir, 'sid-1.jsonl')
    writeFileSync(f, jl(user('go')))
    const m = mk({ send })
    m.noteTranscript('term-1', 'sid-1', f)
    appendFileSync(f, jl(boundary(5_000), summary()))
    expect(await m.contextTick()).toEqual([{ terminalId: 'term-1', sessionId: 'sid-1', context: 9_000, compacted: true }])
  })

  it('one that leaves 120k or more starts one relay, not a second for the context', async () => {
    const f = join(dir, 'sid-1.jsonl')
    writeFileSync(f, jl(user('go')))
    const m = mk({ send })
    m.noteTranscript('term-1', 'sid-1', f)
    appendFileSync(f, jl(boundary(6_000, 'manual', 125_000), summary()))
    expect(await m.contextTick()).toEqual([{ terminalId: 'term-1', sessionId: 'sid-1', context: 125_000, compacted: true }])
    expect(sent).toHaveLength(1)
  })

  it('starts nothing until the transcript is read to its end, then starts it once', async () => {
    const filler = `${JSON.stringify({ type: 'progress', data: 'x'.repeat(1_000) })}
`
    const f = join(dir, 'sid-1.jsonl')
    writeFileSync(f, jl(user('go')))
    const m = mk({ send })
    m.noteTranscript('term-1', 'sid-1', f)
    // The boundary, then more than one check's budget of lines after it.
    appendFileSync(f, jl(boundary(6_000), summary()) + filler.repeat(Math.ceil((CONTEXT_TICK_BYTES + 1) / filler.length)))
    expect(await m.contextTick()).toEqual([])
    expect(sent).toEqual([])
    expect(await m.contextTick()).toEqual([{ terminalId: 'term-1', sessionId: 'sid-1', context: 9_000, compacted: true }])
    expect(await m.contextTick()).toEqual([])
  })

  it('a pane that moves to another session while it is read is not started from the old one\'s compaction', async () => {
    const a = join(dir, 'sid-a.jsonl')
    const b = join(dir, 'sid-b.jsonl')
    writeFileSync(a, jl(user('go'), boundary(6_000), summary()))
    writeFileSync(b, jl(user('go')))
    let m: ReturnType<typeof mk> | null = null
    m = mk({ send, probeRead: async (file, from, max) => { if (file === a) m!.noteTranscript('term-1', 'sid-b', b); return readFrom(file, from, max) } })
    m.noteTranscript('term-1', 'sid-a', a)
    expect(await m.contextTick()).toEqual([])
    expect(sent).toEqual([])
  })

  it('a log that cannot be written stops nothing in the check: the first five, the compaction and the trigger still go', async () => {
    const appendLog = vi.fn(async (_f: string, _l: string): Promise<void> => { throw new Error('ENOSPC: no space left on device') })
    const m = mk({ send, appendLog })
    // term-1 relays; its new session makes five requests, compacts, and ends a turn, all read by one check.
    const old = join(dir, 'sid-old.jsonl')
    writeFileSync(old, jl(user('go'), turn('o1', 60_000)))
    m.noteTranscript('term-1', 'sid-old', old, true)
    const prep = await m.prepare('term-1', ID, 'sid-old', 1_000) as { ok: true; nonce: string }
    expect(prep.ok).toBe(true)
    const neu = join(dir, 'sid-new.jsonl')
    expect(await m.claim('term-1', prep.nonce, 'sid-new', neu)).toContain(NOTE)
    writeFileSync(neu, jl(user('Carry on'), turn('n1', 10_000), turn('n2', 11_000), turn('n3', 12_000), turn('n4', 13_000),
      boundary(6_000), summary(), user('next'), turn('n5', 9_000)))
    // term-2 reaches the trigger in the same check.
    const big = join(dir, 'sid-big.jsonl')
    writeFileSync(big, jl(user('go'), turn('b1', RELAY_CONTEXT_TOKENS)))
    m.noteTranscript('term-2', 'sid-big', big, true)
    appendLog.mockClear()
    const out = await m.contextTick()
    expect(out).toEqual([
      { terminalId: 'term-1', sessionId: 'sid-new', context: 9_000, compacted: true },
      { terminalId: 'term-2', sessionId: 'sid-big', context: RELAY_CONTEXT_TOKENS },
    ])
    expect(sent).toEqual(out.map((t) => ['relay:context', t]))
    // Each of the three lines was tried, the first five among them, and each failed.
    expect(appendLog.mock.calls.map((c) => JSON.parse(c[1]).event)).toEqual(['after', 'compacted', 'context'])
    expect(existsSync(join(dir, 'relay-log.jsonl'))).toBe(false)
  })
})

describe('readiness of one pane', () => {
  it('is the profile\'s answer first, then whether main follows the pane\'s transcript', async () => {
    const f = join(dir, 'sid-1.jsonl')
    writeFileSync(f, jl({ type: 'user', message: { content: 'go' } }))
    const m = mk()
    expect(await m.ready('acc-1', 'term-1')).toEqual({ ok: false, reason: 'not-watching' })
    m.noteTranscript('term-1', 'sid-1', f)
    expect(await m.ready('acc-1', 'term-1')).toEqual({ ok: true })
    ready.mockResolvedValueOnce({ ok: false, reason: 'no-hook' } as never)
    expect(await m.ready('acc-1', 'term-1')).toEqual({ ok: false, reason: 'no-hook' })
    expect(ready.mock.calls).toEqual([['acc-1'], ['acc-1'], ['acc-1']])
    // A transcript that has gone (or cannot be read) is not watched.
    rmSync(f)
    expect(await m.ready('acc-1', 'term-1')).toEqual({ ok: false, reason: 'not-watching' })
    // The profile's answer still comes first for a pane not watched.
    ready.mockResolvedValueOnce({ ok: false, reason: 'not-connected' } as never)
    expect(await m.ready('acc-1', 'term-1')).toEqual({ ok: false, reason: 'not-connected' })
    // No pane named, or not a string: the account's answer alone.
    expect(await m.ready('acc-1')).toEqual({ ok: true })
    expect(await m.ready('acc-1', 7)).toEqual({ ok: true })
  })

  it('whether the named transcript can be read is what decides it', async () => {
    const m = mk({ canRead: async () => false })
    m.noteTranscript('term-1', 'sid-1', join(dir, 'sid-1.jsonl'))
    expect(await m.ready(undefined, 'term-1')).toEqual({ ok: false, reason: 'not-watching' })
    const ok = mk({ canRead: async () => true })
    ok.noteTranscript('term-1', 'sid-1', join(dir, 'sid-1.jsonl'))
    expect(await ok.ready(undefined, 'term-1')).toEqual({ ok: true })
  })
})

describe('IPC', () => {
  it('registers the seven channels and passes their arguments through', async () => {
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>()
    const m = mk()
    m.register({ handle: (ch, fn) => { handlers.set(ch, fn) } })
    expect([...handlers.keys()].sort()).toEqual(['relay:busy', 'relay:cancel', 'relay:keep', 'relay:prepare', 'relay:ready', 'relay:receipt', 'relay:write'])
    expect(await handlers.get('relay:write')!(null, 'term-1', 'sid-old', '1000')).toEqual({ ok: false, reason: 'not-watching' })
    expect(await handlers.get('relay:ready')!(null, 'acc')).toEqual({ ok: true })
    // A pane named: readiness of that pane (T4 run 6).
    expect(await handlers.get('relay:ready')!(null, 'acc', 'term-1')).toEqual({ ok: false, reason: 'not-watching' })
    expect(await handlers.get('relay:busy')!(null, 'term-1')).toEqual(UNKNOWN_SEEN)
    const prep = await handlers.get('relay:prepare')!(null, 'term-1', ID, 'sid-old', '1000') as { ok: true; nonce: string }
    expect(prep.ok).toBe(true)
    expect(await handlers.get('relay:receipt')!(null, 'term-1', prep.nonce)).toEqual({ state: 'waiting' })
    // RELAYDIALOG: the keep, for this relay's nonce only.
    expect(await handlers.get('relay:keep')!(null, 'term-1', prep.nonce)).toBe(true)
    expect(await handlers.get('relay:keep')!(null, 'term-1', 'f'.repeat(32))).toBe(false)
    await handlers.get('relay:cancel')!(null, 'term-1', 'not-now')
    expect(await handlers.get('relay:keep')!(null, 'term-1', prep.nonce)).toBe(false)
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

describe('GOBACKRACE: when a session started, on main\'s own monotonic clock', () => {
  let mono: number
  const mkm = () => mk({ mono: () => mono })
  const file = (sid: string): string => { const f = join(dir, `${sid}.jsonl`); writeFileSync(f, jl({ type: 'user', sessionId: sid, message: { content: 'go' } }, req(`${sid}-1`, 100))); return f }
  beforeEach(() => { mono = 70_000 })

  it('busy carries main\'s clock now, and no start for a pane it does not follow', async () => {
    const m = mkm()
    expect(await m.busy('term-1')).toEqual({ ...UNKNOWN_PANE, notedAt: null, at: 70_000 })
    // The wall clock is not the clock here.
    clock = 1
    mono = 70_500
    expect((await m.busy('term-1')).at).toBe(70_500)
  })

  it('only a delivery that says a session started stamps it: a prompt\'s note never does', async () => {
    const m = mkm()
    const f = file('sid-1')
    m.noteTranscript('term-1', 'sid-1', f)
    expect(await m.busy('term-1')).toMatchObject({ known: true, sessionId: 'sid-1', notedAt: null, at: 70_000 })
    for (const started of [false, 'true', 1, undefined, null, {}]) {
      mono += 100
      m.noteTranscript('term-1', 'sid-1', f, started)
      expect((await m.busy('term-1')).notedAt).toBeNull()
    }
    mono = 80_000
    m.noteTranscript('term-1', 'sid-1', f, true)
    mono = 80_250
    expect(await m.busy('term-1')).toMatchObject({ sessionId: 'sid-1', notedAt: 80_000, at: 80_250 })
  })

  it('a start of the same transcript again (a resume) restamps it and keeps reading where it was', async () => {
    const f = file('sid-1')
    const read = vi.fn(readFrom)
    const m = mk({ mono: () => mono, probeRead: read })
    m.noteTranscript('term-1', 'sid-1', f, true)
    expect((await m.busy('term-1')).notedAt).toBe(70_000)
    mono = 95_000
    m.noteTranscript('term-1', 'sid-1', f, true)
    // A prompt's note after it leaves the stamp alone.
    mono = 96_000
    m.noteTranscript('term-1', 'sid-1', f)
    expect(await m.busy('term-1')).toMatchObject({ sessionId: 'sid-1', notedAt: 95_000, at: 96_000, context: 100 })
    expect(read.mock.calls.map((c) => c[1])).toEqual([0, readFileSync(f).length])
  })

  it('a new transcript is stamped only if its session started; otherwise its stamp is cleared', async () => {
    const m = mkm()
    const a = file('sid-a')
    const b = file('sid-b')
    m.noteTranscript('term-1', 'sid-a', a, true)
    mono = 71_000
    m.noteTranscript('term-1', 'sid-b', b)
    expect(await m.busy('term-1')).toMatchObject({ sessionId: 'sid-b', notedAt: null })
    mono = 72_000
    m.noteTranscript('term-1', 'sid-a', a, true)
    expect(await m.busy('term-1')).toMatchObject({ sessionId: 'sid-a', notedAt: 72_000 })
  })

  it('a refused delivery stamps nothing', async () => {
    const m = mkm()
    const f = file('sid-1')
    m.noteTranscript('term-1', 'sid-1', f, true)
    mono = 90_000
    m.noteTranscript('term-1', 'sid-1', 'sid-1.jsonl', true)
    m.noteTranscript('term-1', 'sid-x', f, true)
    expect((await m.busy('term-1')).notedAt).toBe(70_000)
  })

  it('the new session\'s claim at its start stamps it', async () => {
    const m = mkm()
    const old = file('sid-old')
    m.noteTranscript('term-1', 'sid-old', old)
    const prep = await m.prepare('term-1', ID, 'sid-old', 1_000) as { ok: true; nonce: string }
    mono = 77_000
    expect(await m.claim('term-1', prep.nonce, 'sid-new', file('sid-new'))).not.toBeNull()
    expect(await m.busy('term-1')).toMatchObject({ sessionId: 'sid-new', notedAt: 77_000, at: 77_000 })
  })

  it('by default the clock is performance.now, never the wall clock', async () => {
    const m = mk()
    m.noteTranscript('term-1', 'sid-1', file('sid-1'), true)
    const spy = vi.spyOn(performance, 'now').mockReturnValue(123_456.5)
    try {
      expect((await m.busy('term-1')).at).toBe(123_456.5)
      m.noteTranscript('term-1', 'sid-1', join(dir, 'sid-1.jsonl'), true)
      expect((await m.busy('term-1')).notedAt).toBe(123_456.5)
    } finally { spy.mockRestore() }
  })
})

describe('the background handoff (1.64.1, fix C)', () => {
  const SID = 'sid-w'
  const OUT = (note: string): string => JSON.stringify({ type: 'result', result: note })
  const line = (o: Record<string, unknown>): string => `${JSON.stringify(o)}\n`
  function pane(m: ReturnType<typeof mk>, cwd: string | null = 'C:\\proj', model = 'claude-opus-5-5'): string {
    const f = join(dir, `${SID}.jsonl`)
    writeFileSync(f, line({ type: 'user', sessionId: SID, entrypoint: 'cli', ...(cwd ? { cwd } : {}), message: { content: 'go' } })
      + line({ type: 'assistant', sessionId: SID, entrypoint: 'cli', ...(cwd ? { cwd } : {}), message: { id: 'm1', model, stop_reason: 'end_turn', usage: { input_tokens: 130_000, output_tokens: 1 } } }))
    m.noteTranscript('term-1', SID, f)
    return f
  }
  const saved = new Map<string, string>()
  const writeNote = vi.fn(async (content: string, _project: string) => { saved.set(ID, content); return ID })
  const noteFromSaved = vi.fn(async (id: string) => (saved.has(id) ? { content: saved.get(id)!, ts: 2_000 } : null))

  beforeEach(() => { saved.clear(); writeNote.mockClear(); noteFromSaved.mockClear() })

  it('forks the session in its own folder on its model, saves the note and prepares the relay; nothing else is asked', async () => {
    const fork = vi.fn(async (_r: unknown) => OUT('Goal: ship. Next: tag.'))
    const m = mk({ fork, writeNote, noteById: noteFromSaved })
    const f = pane(m)
    const r = await m.write('term-1', SID, 1_000)
    expect(r).toMatchObject({ ok: true, memoryId: ID })
    expect(fork).toHaveBeenCalledTimes(1)
    expect(fork.mock.calls[0][0]).toMatchObject({ sessionId: SID, transcript: f, cwd: 'C:\\proj', model: 'claude-opus-5-5' })
    expect(writeNote).toHaveBeenCalledWith('Goal: ship. Next: tag.', 'C:\\proj')
    const ev = logLines().map((l) => l.event)
    expect(ev).toEqual(['writing', 'written', 'prepared'])
    // The log holds ids, sizes and counts, never the note.
    expect(readFileSync(join(dir, 'relay-log.jsonl'), 'utf8')).not.toContain('Goal: ship')
  })

  it('refuses a pane main does not follow, another session, a session with no folder read, or no writer', async () => {
    const fork = vi.fn(async () => OUT('n'))
    const m = mk({ fork, writeNote })
    expect(await m.write('term-1', SID, 1)).toEqual({ ok: false, reason: 'not-watching' })
    pane(m)
    expect(await m.write('term-1', 'sid-other', 1)).toEqual({ ok: false, reason: 'not-watching' })
    expect(await m.write('term-1', 7, 1)).toEqual({ ok: false, reason: 'not-watching' })
    const none = mk({ fork, writeNote })
    pane(none, null)
    expect(await none.write('term-1', SID, 1)).toEqual({ ok: false, reason: 'not-watching' })
    const bare = mk()
    pane(bare)
    expect(await bare.write('term-1', SID, 1)).toEqual({ ok: false, reason: 'no-writer' })
    expect(fork).not.toHaveBeenCalled()
  })

  it('a fork that fails every time fails the write, logged without the output', async () => {
    const fork = vi.fn(async () => { throw new Error('claude did not finish within 180s') })
    const m = mk({ fork, writeNote })
    pane(m)
    expect(await m.write('term-1', SID, 1)).toEqual({ ok: false, reason: 'fork-failed' })
    expect(writeNote).not.toHaveBeenCalled()
    expect(logLines().at(-1)).toMatchObject({ event: 'write-failed', detail: 'claude did not finish within 180s' })
  })

  it('memory that will not take the note is memory-unavailable', async () => {
    const m = mk({ fork: async () => OUT('n'), writeNote: async () => { throw new Error('locked') } })
    pane(m)
    expect(await m.write('term-1', SID, 1)).toEqual({ ok: false, reason: 'memory-unavailable' })
  })

  it('a cancel while the transcript is still being read stops the write before any fork (1.65.0)', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => { release = r })
    let reads = 0
    const probeRead = async (file: string, from: number, max: number): Promise<Buffer | null> => {
      if (reads++ === 0) await gate
      return readFrom(file, from, max)
    }
    const fork = vi.fn(async () => OUT('note'))
    const m = mk({ fork, writeNote, noteById: noteFromSaved, probeRead })
    pane(m)
    const w = m.write('term-1', SID, 1)
    await vi.waitFor(() => expect(reads).toBe(1))
    await m.cancel('term-1', 'key')
    release()
    expect(await w).toEqual({ ok: false, reason: 'cancelled' })
    expect(fork).not.toHaveBeenCalled()
    expect(writeNote).not.toHaveBeenCalled()
    expect(logLines().some((l) => l.event === 'write-cancelled')).toBe(true)
  })

  it('a probe that throws fails the write', async () => {
    const probeRead = vi.fn(async (): Promise<Buffer | null> => { throw new Error('disk gone') })
    const m = mk({ fork: async () => OUT('n'), writeNote, noteById: noteFromSaved, probeRead })
    pane(m)
    await expect(m.write('term-1', SID, 1)).rejects.toThrow()
  })

  it('a cancel while the fork runs aborts it, and nothing is saved or prepared', async () => {
    let signal: AbortSignal | null = null
    let finish: (s: string) => void = () => {}
    const fork = vi.fn((r: { signal: AbortSignal }) => { signal = r.signal; return new Promise<string>((res) => { finish = res }) })
    const m = mk({ fork, writeNote, noteById: noteFromSaved })
    pane(m)
    const w = m.write('term-1', SID, 1)
    // The fork has started (a fixed pause raced it on a loaded machine): this test is about a cancel DURING the fork.
    await vi.waitFor(() => expect(fork).toHaveBeenCalled())
    await m.cancel('term-1', 'key')
    expect(signal!.aborted).toBe(true)
    finish(OUT('late note'))
    expect(await w).toEqual({ ok: false, reason: 'cancelled' })
    expect(writeNote).not.toHaveBeenCalled()
  })

  it('the pane moving to another session while the fork runs cancels the write', async () => {
    let finish: (s: string) => void = () => {}
    const m = mk({ fork: () => new Promise<string>((res) => { finish = res }), writeNote })
    pane(m)
    const w = m.write('term-1', SID, 1)
    await flush()
    const g = join(dir, 'sid-new.jsonl')
    writeFileSync(g, '')
    m.noteTranscript('term-1', 'sid-new', g)
    finish(OUT('n'))
    expect(await w).toEqual({ ok: false, reason: 'cancelled' })
  })

  it('a second write for the pane stops the first', async () => {
    const signals: AbortSignal[] = []
    const fins: Array<(s: string) => void> = []
    const m = mk({ fork: (r) => { signals.push(r.signal); return new Promise<string>((res) => { fins.push(res) }) }, writeNote, noteById: noteFromSaved })
    pane(m)
    const a = m.write('term-1', SID, 1)
    await flush()
    const b = m.write('term-1', SID, 1)
    await flush()
    expect(signals[0].aborted).toBe(true)
    fins[0](OUT('first'))
    fins[1](OUT('second'))
    expect(await a).toEqual({ ok: false, reason: 'cancelled' })
    expect(await b).toMatchObject({ ok: true })
    expect(writeNote).toHaveBeenCalledTimes(1)
    expect(writeNote).toHaveBeenCalledWith('second', 'C:\\proj')
  })

  it('memory scrubbing made the saved note too long: the note is cut well inside the limit and saved again', async () => {
    const big = 'x'.repeat(7_900)
    // The stored text is longer than what was written, as when a scrubbed secret is replaced by a longer marker, until the shorter note.
    const stored = new Map<string, string>()
    const wn = vi.fn(async (content: string) => { stored.set(ID, content.length > 7_000 ? content + 'y'.repeat(500) : content); return ID })
    const m = mk({ fork: async () => OUT(big), writeNote: wn, noteById: async (id: string) => (stored.has(id) ? { content: stored.get(id)!, ts: 2_000 } : null) })
    pane(m)
    expect(await m.write('term-1', SID, 1_000)).toMatchObject({ ok: true, memoryId: ID })
    expect(wn).toHaveBeenCalledTimes(2)
    expect(Buffer.byteLength(wn.mock.calls[1][0], 'utf8')).toBeLessThanOrEqual(6_000)
  })

  it('a cancel that lands while the note is being prepared drops the pending note and reports cancelled', async () => {
    const m = mk({
      fork: async () => OUT('n'),
      writeNote,
      noteById: async (id: string) => { await m.cancel('term-1', 'key'); return saved.has(id) ? { content: saved.get(id)!, ts: 2_000 } : null },
    })
    pane(m)
    expect(await m.write('term-1', SID, 1_000)).toEqual({ ok: false, reason: 'cancelled' })
  })

  it('a refused prepare comes back as it is', async () => {
    const m = mk({ fork: async () => OUT('n'), writeNote, noteById: async () => null })
    pane(m)
    expect(await m.write('term-1', SID, 1)).toEqual({ ok: false, reason: 'no-note' })
  })
})
