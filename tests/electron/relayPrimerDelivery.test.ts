// AUTORELAY (1.63.6): the handoff note reaches the new Claude session through the one memory hook. The hook
// forwards the relay nonce at session start; the memory_primer tool claims the pending note once and puts it
// first in the context the hook injects.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { executeTool } from '../../src/main/mcpServer'
import { armOf, resetPrimerGuard } from '../../src/main/primerSessionGuard'
import { setMemoryUnavailableState, unavailableMessage } from '../../src/main/memoryFallbackGuard'
import { injectedText, endMarker, receiptFrom } from '../../src/main/relayHandoff'
import { fitPrimer, joinWithin } from '../../src/main/hookContext'
import { RELAY_NOTE_MAX_CHARS } from '../../src/shared/relayLaunch'
import { buildContextPrimer, type PrimerHit, type PrimerSearch } from '../../src/main/contextPrimer'

vi.mock('electron', () => ({ app: { getPath: () => '/fake' } }))

const require = createRequire(import.meta.url)
const hook = require(join(process.cwd(), 'src', 'mcp-adapter', 'memory-primer-hook.cjs')) as {
  sessionStartArgs: (cwd: string, source: unknown, env: Record<string, string | undefined>, sessionId?: unknown, transcriptPath?: unknown) => Record<string, unknown>
  promptArgs: (cwd: string, query: string, sessionId: unknown, env: Record<string, string | undefined>, transcriptPath?: unknown) => Record<string, unknown>
}
const N = 'c'.repeat(32)

describe('the memory hook at session start', () => {
  it('asks for the primer as before outside a pane; in a pane with no relay, it names the pane', () => {
    expect(hook.sessionStartArgs('/r', 'startup', {})).toEqual({ cwd: '/r', limit: 12, source: 'session-start' })
    expect(hook.sessionStartArgs('/r', 'startup', { TERMPOLIS_TERMINAL_ID: 'term-1' })).toEqual({ cwd: '/r', limit: 12, source: 'session-start', terminalId: 'term-1' })
  })

  // T4 run 6: on a profile connected the legacy way (promptHook unset) only SessionStart runs the hook, so it is the
  // only time main learns which transcript a pane writes. Every source names it.
  it('names the pane, session and transcript on every source, with no relay nonce', () => {
    for (const source of ['startup', 'resume', 'clear', 'compact', undefined]) {
      expect(hook.sessionStartArgs('/r', source, { TERMPOLIS_TERMINAL_ID: 'term-1' }, 'sid-1', '/h/p/sid-1.jsonl')).toEqual({ cwd: '/r', limit: 12, source: 'session-start', terminalId: 'term-1', sessionId: 'sid-1', transcriptPath: '/h/p/sid-1.jsonl' })
    }
    // A linked job or a read-only run is not a pane the user works in: nothing named.
    for (const quiet of [{ TERMPOLIS_LINKED_JOB: 'j1' }, { TERMPOLIS_READ_ONLY_RUN: '1' }]) {
      expect(hook.sessionStartArgs('/r', 'startup', { TERMPOLIS_TERMINAL_ID: 'term-1', ...quiet }, 'sid-1', '/h/p/sid-1.jsonl')).toEqual({ cwd: '/r', limit: 12, source: 'session-start' })
    }
  })

  it('a nested claude -p run inside the pane (entrypoint sdk-cli) never names the pane, its transcript or a nonce (1.64.1)', () => {
    const env = { TERMPOLIS_TERMINAL_ID: 'term-1', TERMPOLIS_RELAY_NONCE: N, CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }
    expect(hook.sessionStartArgs('/r', 'startup', env, 'sid-9', '/h/p/sid-9.jsonl')).toEqual({ cwd: '/r', limit: 12, source: 'session-start' })
    expect(hook.promptArgs('/r', 'q', 'sid-9', env, '/h/p/sid-9.jsonl')).toEqual({ cwd: '/r', query: 'q', limit: expect.any(Number), source: 'prompt', sessionId: 'sid-9' })
    for (const e of ['sdk-ts', 'sdk-py', 'mcp', 'claude-vscode']) {
      expect(hook.sessionStartArgs('/r', 'startup', { TERMPOLIS_TERMINAL_ID: 'term-1', CLAUDE_CODE_ENTRYPOINT: e }, 'sid-9')).not.toHaveProperty('terminalId')
    }
  })

  it('the interactive session (entrypoint cli, or none from an older Claude Code) still names the pane', () => {
    for (const e of ['cli', undefined]) {
      const env = { TERMPOLIS_TERMINAL_ID: 'term-1', CLAUDE_CODE_ENTRYPOINT: e }
      expect(hook.sessionStartArgs('/r', 'startup', env, 'sid-1', '/h/p/sid-1.jsonl')).toMatchObject({ terminalId: 'term-1', sessionId: 'sid-1', transcriptPath: '/h/p/sid-1.jsonl' })
      expect(hook.promptArgs('/r', 'q', 'sid-1', env, '/h/p/sid-1.jsonl')).toMatchObject({ terminalId: 'term-1', transcriptPath: '/h/p/sid-1.jsonl' })
    }
  })

  it('forwards the relay nonce with the pane id for a new session', () => {
    const env = { TERMPOLIS_TERMINAL_ID: 'term-1', TERMPOLIS_RELAY_NONCE: N }
    expect(hook.sessionStartArgs('/r', 'startup', env)).toEqual({ cwd: '/r', limit: 12, source: 'session-start', terminalId: 'term-1', relayNonce: N })
    expect(hook.sessionStartArgs('/r', undefined, env)).toMatchObject({ terminalId: 'term-1', relayNonce: N })
  })

  it('names the new session with the relay, and only a well-formed id', () => {
    const env = { TERMPOLIS_TERMINAL_ID: 'term-1', TERMPOLIS_RELAY_NONCE: N }
    expect(hook.sessionStartArgs('/r', 'startup', env, 'sid-1')).toEqual({ cwd: '/r', limit: 12, source: 'session-start', terminalId: 'term-1', relayNonce: N, sessionId: 'sid-1' })
    for (const bad of [undefined, 5, '', 'a/b', 'x'.repeat(129)]) expect(hook.sessionStartArgs('/r', 'startup', env, bad)).not.toHaveProperty('sessionId')
    expect(hook.sessionStartArgs('/r', 'startup', {}, 'sid-1')).not.toHaveProperty('sessionId')
  })

  it('adds the transcript path only with a session id, and never an oversized one', () => {
    const env = { TERMPOLIS_TERMINAL_ID: 'term-1', TERMPOLIS_RELAY_NONCE: N }
    expect(hook.sessionStartArgs('/r', 'startup', env, 'sid-1', '/h/p/sid-1.jsonl')).toMatchObject({ sessionId: 'sid-1', transcriptPath: '/h/p/sid-1.jsonl' })
    expect(hook.sessionStartArgs('/r', 'startup', env, undefined, '/h/p/sid-1.jsonl')).not.toHaveProperty('transcriptPath')
    expect(hook.sessionStartArgs('/r', 'startup', env, 'sid-1', 5)).not.toHaveProperty('transcriptPath')
    expect(hook.sessionStartArgs('/r', 'startup', env, 'sid-1', 'x'.repeat(4097))).not.toHaveProperty('transcriptPath')
    expect(hook.sessionStartArgs('/r', 'startup', env, 'sid-1', 'x'.repeat(4096))).toHaveProperty('transcriptPath')
    expect(hook.sessionStartArgs('/r', 'resume', env, 'sid-1', '/h/p/sid-1.jsonl')).toEqual({ cwd: '/r', limit: 12, source: 'session-start', terminalId: 'term-1', sessionId: 'sid-1', transcriptPath: '/h/p/sid-1.jsonl' })
  })

  it('never forwards it on resume, clear or compaction, or without a well-formed pane id and nonce', () => {
    for (const source of ['resume', 'clear', 'compact']) {
      expect(hook.sessionStartArgs('/r', source, { TERMPOLIS_TERMINAL_ID: 'term-1', TERMPOLIS_RELAY_NONCE: N })).not.toHaveProperty('relayNonce')
    }
    for (const env of [
      { TERMPOLIS_RELAY_NONCE: N },
      { TERMPOLIS_TERMINAL_ID: 'a b', TERMPOLIS_RELAY_NONCE: N },
      { TERMPOLIS_TERMINAL_ID: 'x'.repeat(129), TERMPOLIS_RELAY_NONCE: N },
    ]) {
      const args = hook.sessionStartArgs('/r', 'startup', env, 'sid-1', '/h/p/sid-1.jsonl')
      expect(args).toEqual({ cwd: '/r', limit: 12, source: 'session-start' })
    }
    // A malformed nonce: the pane is still named, the nonce never.
    for (const nonce of ['short', `${N}$`, 'd'.repeat(65)]) {
      const args = hook.sessionStartArgs('/r', 'startup', { TERMPOLIS_TERMINAL_ID: 'term-1', TERMPOLIS_RELAY_NONCE: nonce })
      expect(args).toEqual({ cwd: '/r', limit: 12, source: 'session-start', terminalId: 'term-1' })
    }
  })
})

describe('memory_primer with a relay nonce', () => {
  const relayHandoff = vi.fn(async (_t: string, _n: string, _s: string | null, _p: string | null): Promise<string | null> => 'HANDOFF')
  const memoryPrimer = vi.fn(async (_o: unknown): Promise<{ project: string | null; primer: string | null }> => ({ project: 'p', primer: 'DIGEST' }))
  const handlers = { memoryPrimer, relayHandoff } as unknown as Parameters<typeof executeTool>[2]
  const start = { cwd: '/repo', limit: 12, source: 'session-start', terminalId: 'term-1', relayNonce: N }

  beforeEach(() => { resetPrimerGuard(); relayHandoff.mockClear(); memoryPrimer.mockClear() })
  afterEach(() => setMemoryUnavailableState(null))

  it('claims the note once for that pane and nonce and puts it before the digest', async () => {
    expect(await executeTool('memory_primer', start, handlers)).toEqual({ project: 'p', primer: 'HANDOFF\n\nDIGEST' })
    expect(relayHandoff.mock.calls).toEqual([['term-1', N, null, null]])
    await executeTool('memory_primer', { ...start, sessionId: 'sid-9', transcriptPath: '/p/sid-9.jsonl' }, handlers)
    expect(relayHandoff.mock.calls[1]).toEqual(['term-1', N, 'sid-9', '/p/sid-9.jsonl'])
    await executeTool('memory_primer', { ...start, sessionId: 9, transcriptPath: 9 }, handlers)
    expect(relayHandoff.mock.calls[2]).toEqual(['term-1', N, null, null])
  })

  it('gives the note alone when there is no digest, and the digest alone when there is no note', async () => {
    memoryPrimer.mockResolvedValueOnce({ project: null, primer: null })
    expect(await executeTool('memory_primer', start, handlers)).toEqual({ project: null, primer: 'HANDOFF' })
    relayHandoff.mockResolvedValueOnce(null)
    expect(await executeTool('memory_primer', start, handlers)).toEqual({ project: 'p', primer: 'DIGEST' })
    // a digest handler that answers with nothing at all still lets the claimed note through
    memoryPrimer.mockResolvedValueOnce(null as never)
    expect(await executeTool('memory_primer', start, handlers)).toEqual({ project: null, primer: 'HANDOFF' })
  })

  it('still delivers the note when memory is unavailable or the digest fails, since it was claimed already', async () => {
    setMemoryUnavailableState({ attempt: 1, nextRetryAt: Date.now() + 10_000, retrying: false, storeBytes: 1, limitBytes: 1, reason: 'x', since: Date.now() } as never)
    expect(await executeTool('memory_primer', start, handlers)).toEqual({ project: null, primer: 'HANDOFF' })
    expect(memoryPrimer).not.toHaveBeenCalled()
    setMemoryUnavailableState(null)
    memoryPrimer.mockRejectedValueOnce(new Error('search failed'))
    expect(await executeTool('memory_primer', start, handlers)).toEqual({ project: null, primer: 'HANDOFF' })
  })

  it('without a claimed note, behaves exactly as before: unavailable is an error and a failing digest throws', async () => {
    relayHandoff.mockResolvedValueOnce(null)
    setMemoryUnavailableState({ attempt: 1, nextRetryAt: Date.now() + 10_000, retrying: false, storeBytes: 1, limitBytes: 1, reason: 'x', since: Date.now() } as never)
    await expect(executeTool('memory_primer', start, handlers)).rejects.toThrow(unavailableMessage())
    setMemoryUnavailableState(null)
    relayHandoff.mockResolvedValueOnce(null)
    memoryPrimer.mockRejectedValueOnce(new Error('search failed'))
    await expect(executeTool('memory_primer', start, handlers)).rejects.toThrow('search failed')
  })

  it('treats a failing claim as no note', async () => {
    relayHandoff.mockRejectedValueOnce(new Error('disk'))
    expect(await executeTool('memory_primer', start, handlers)).toEqual({ project: 'p', primer: 'DIGEST' })
  })

  it('never claims without a nonce and pane, outside session start, or with no claim handler', async () => {
    for (const args of [
      { ...start, relayNonce: undefined },
      { ...start, terminalId: undefined },
      { ...start, relayNonce: 7 },
      { ...start, source: undefined },
    ]) {
      await executeTool('memory_primer', args, handlers)
    }
    await executeTool('memory_primer', { ...start, source: 'prompt', query: 'q', sessionId: 's' }, handlers)
    expect(relayHandoff).not.toHaveBeenCalled()
    expect(await executeTool('memory_primer', start, { memoryPrimer } as unknown as Parameters<typeof executeTool>[2])).toEqual({ project: 'p', primer: 'DIGEST' })
  })
})

describe("the pane's transcript, for the clean-point check", () => {
  it('the prompt hook names it with the pane, and only a string of sane length', () => {
    const env = { TERMPOLIS_TERMINAL_ID: 'term-1' }
    expect(hook.promptArgs('/r', 'q', 's1', env, '/p/s1.jsonl')).toMatchObject({ terminalId: 'term-1', sessionId: 's1', transcriptPath: '/p/s1.jsonl' })
    expect(hook.promptArgs('/r', 'q', 's1', {}, '/p/s1.jsonl')).not.toHaveProperty('transcriptPath')
    expect(hook.promptArgs('/r', 'q', 's1', env)).not.toHaveProperty('transcriptPath')
    expect(hook.promptArgs('/r', 'q', 's1', env, 5)).not.toHaveProperty('transcriptPath')
    expect(hook.promptArgs('/r', 'q', 's1', env, 'x'.repeat(4097))).not.toHaveProperty('transcriptPath')
    expect(hook.promptArgs('/r', 'q', 's1', env, 'x'.repeat(4096))).toHaveProperty('transcriptPath')
  })

  it('memory_primer passes it on whenever pane, session and path all came, and a failing note changes nothing', async () => {
    resetPrimerGuard()
    const noteTranscript = vi.fn()
    const memoryPrimer = vi.fn(async () => ({ project: 'p', primer: 'DIGEST' }))
    const handlers = { memoryPrimer, noteTranscript } as unknown as Parameters<typeof executeTool>[2]
    const prompt = { cwd: '/r', query: 'q', limit: 5, source: 'prompt', prime: false, terminalId: 'term-1', sessionId: 's1', transcriptPath: '/p/s1.jsonl' }
    await executeTool('memory_primer', prompt, handlers)
    await executeTool('memory_primer', { cwd: '/r', limit: 12, source: 'session-start', terminalId: 'term-2', relayNonce: N, sessionId: 's2', transcriptPath: '/p/s2.jsonl' }, handlers)
    // GOBACKRACE: the fourth argument says whether this delivery is a session's start.
    expect(noteTranscript.mock.calls).toEqual([['term-1', 's1', '/p/s1.jsonl', false], ['term-2', 's2', '/p/s2.jsonl', true]])
    for (const drop of ['terminalId', 'sessionId', 'transcriptPath']) {
      await executeTool('memory_primer', { ...prompt, [drop]: 5 }, handlers)
    }
    expect(noteTranscript).toHaveBeenCalledTimes(2)
    noteTranscript.mockImplementationOnce(() => { throw new Error('x') })
    await executeTool('memory_primer', prompt, handlers)
    expect(noteTranscript).toHaveBeenCalledTimes(3)
    await executeTool('memory_primer', prompt, { memoryPrimer } as unknown as Parameters<typeof executeTool>[2])
  })

  it("GOBACKRACE: only a session-start delivery says a session started, whatever Claude's own source was", async () => {
    resetPrimerGuard()
    const noteTranscript = vi.fn()
    const memoryPrimer = vi.fn(async () => ({ project: 'p', primer: 'DIGEST' }))
    const handlers = { memoryPrimer, noteTranscript } as unknown as Parameters<typeof executeTool>[2]
    const named = { cwd: '/r', limit: 12, terminalId: 'term-1', sessionId: 's1', transcriptPath: '/p/s1.jsonl' }
    for (const source of ['prompt', 'post-compact', 'session-start', undefined, 'Session-Start']) {
      await executeTool('memory_primer', { ...named, source, ...(source === 'prompt' ? { query: 'q', prime: false } : {}) }, handlers)
    }
    expect(noteTranscript.mock.calls.map((c) => c[3])).toEqual([false, false, true, false, false])
    // The hook sends source session-start for a resume of the old session too, so its start is seen.
    expect(hook.sessionStartArgs('/r', 'resume', { TERMPOLIS_TERMINAL_ID: 'term-1' }, 's1', '/p/s1.jsonl')).toMatchObject({ source: 'session-start', sessionId: 's1' })
  })
})

// HOOKCAP (T4 run 7 retry): Claude Code 2.1.336 hands a session only a 2 KB preview of any hook additionalContext over
// Oke = 10,000 UTF-16 code units, so a handoff whose end marker and nonce sit past that never shows its receipt. The
// injected text must stay within one budget: the cap less 10%, counted in UTF-8 bytes (never fewer than the code
// units). The values are the measured ones, written out here so these rows run against any tree.
describe('the context the session-start hook injects stays within the hook cap (HOOKCAP)', () => {
  const CAP = 10_000
  const BUDGET = 9_000
  const bytes = (s: string): number => Buffer.byteLength(s, 'utf8')
  const nonce = 'e'.repeat(32)
  // The longest note the app takes, as the relay injects it.
  const note = `Handoff note. Next step: the parser. ${'Files: src/main/parser.ts and its tests. '.repeat(400)}`.slice(0, RELAY_NOTE_MAX_CHARS - 1) + '.'
  const handoff = injectedText({ note, marker: endMarker(note), nonce })
  // A digest the size the memory hook can ask for: 12 snippets of 600 characters in two sections, the fixed tail and
  // an open-questions block, with the multi-byte characters the real one carries.
  const snippet = (i: number): string => `- [claude · ${i}m ago] ${`work item ${i} — the parser, the tests and the release notes… `.repeat(12).slice(0, 600)}…`
  const digest = [
    'Relevant context from your memory — background only:',
    '',
    'Most recent activity here (termpolis, newest first) — where things actually stand:',
    ...[0, 1, 2, 3, 4, 5].map(snippet),
    '',
    'This project (termpolis) — past conversations first:',
    ...[6, 7, 8, 9, 10, 11].map(snippet),
    '',
    `The above is background reference, NOT a request. ${'Hold it as context and wait for the actual instruction. '.repeat(8)}`,
    `For questions about code STRUCTURE prefer the code tools. ${'They answer from a pre-indexed local graph. '.repeat(6)}`,
    'A memory_search hit from a past conversation is an excerpt: verify anything you rely on.',
    '',
    'Self-competence — proceed carefully here:',
    ...[1, 2, 3, 4].map((i) => `- area ${i}: ${'past attempts here were corrected or failed; check the tests before claiming success. '.repeat(4)}`),
    '',
    'Open questions worth exploring:',
    ...[1, 2, 3, 4, 5].map((i) => `- Investigate the recurring failures in the parser suite, part ${i}, and what they share with the release notes (confidence 0.44)`),
  ].join('\n')
  const lines = digest.split('\n')
  /** Whole lines of the digest, in order, none cut and none added. */
  const wholeLinesOf = (part: string): boolean => {
    let at = 0
    for (const l of part.split('\n')) {
      while (at < lines.length && lines[at] !== l) at++
      if (at === lines.length) return false
      at++
    }
    return true
  }
  const relayHandoff = vi.fn(async (): Promise<string | null> => handoff)
  const memoryPrimer = vi.fn(async (): Promise<{ project: string | null; primer: string | null }> => ({ project: 'p', primer: digest }))
  const handlers = { memoryPrimer, relayHandoff } as unknown as Parameters<typeof executeTool>[2]
  const start = { cwd: '/repo', limit: 12, source: 'session-start', terminalId: 'term-1', relayNonce: N }

  beforeEach(() => { resetPrimerGuard(); relayHandoff.mockClear(); memoryPrimer.mockClear() })

  it('the sizes this row is about: the digest alone and the longest note with it are both over the cap', () => {
    expect(digest.length).toBeGreaterThan(CAP)
    expect(handoff.length + 2 + digest.length).toBeGreaterThan(CAP)
    expect(BUDGET).toBeLessThanOrEqual(CAP * 0.9)
  })

  it('the longest note with the largest digest: the note whole and first, ending with its marker and nonce, the digest cut at whole lines or left out, all within the budget', async () => {
    const res = (await executeTool('memory_primer', start, handlers)) as { primer: string }
    const out = res.primer
    expect(bytes(handoff)).toBeLessThanOrEqual(BUDGET)
    expect(bytes(out)).toBeLessThanOrEqual(BUDGET)
    expect(out.startsWith(handoff)).toBe(true)
    expect(handoff.endsWith(`${endMarker(note)} relay ${nonce}`)).toBe(true)
    const rest = out.slice(handoff.length)
    if (rest !== '') {
      expect(rest.startsWith('\n\n')).toBe(true)
      expect(wholeLinesOf(rest.slice(2))).toBe(true)
      expect(rest.split('\n').some((l) => l.startsWith('- '))).toBe(true)
    }
  })

  it('with no note, a session-start digest over the cap is cut the same way: whole lines, within the budget', async () => {
    relayHandoff.mockResolvedValueOnce(null)
    const res = (await executeTool('memory_primer', start, handlers)) as { primer: string }
    expect(bytes(res.primer)).toBeLessThanOrEqual(BUDGET)
    expect(wholeLinesOf(res.primer)).toBe(true)
    expect(res.primer.startsWith('Relevant context from your memory — background only:')).toBe(true)
    expect(res.primer.split('\n').some((l) => l.startsWith('- '))).toBe(true)
    // A session started by hand (no pane, no nonce) gets the same bound.
    resetPrimerGuard()
    const plain = (await executeTool('memory_primer', { cwd: '/repo', limit: 12, source: 'session-start' }, handlers)) as { primer: string }
    expect(bytes(plain.primer)).toBeLessThanOrEqual(BUDGET)
    expect(wholeLinesOf(plain.primer)).toBe(true)
  })

  // LEANMODE C1 (1.64.0): lean mode on, the longest note and the largest digest. The rule rides after the note; the
  // whole context stays within the budget, the note's marker and nonce arrive whole, and the receipt check finds them.
  it('lean mode on: the note whole and first, the rule whole after it, the digest cut, all within the budget, and the receipt verified', async () => {
    const { LEAN_RULE } = await import('../../src/shared/leanText')
    const leanHandlers = { memoryPrimer, relayHandoff, leanRule: () => LEAN_RULE } as unknown as Parameters<typeof executeTool>[2]
    const res = (await executeTool('memory_primer', start, leanHandlers)) as { primer: string }
    const out = res.primer
    expect(bytes(out)).toBeLessThanOrEqual(BUDGET)
    expect(out.startsWith(`${handoff}\n\n${LEAN_RULE}`)).toBe(true)
    expect(out.split(LEAN_RULE)).toHaveLength(2)
    const rest = out.slice(handoff.length + 2 + LEAN_RULE.length)
    if (rest !== '') {
      expect(rest.startsWith('\n\n')).toBe(true)
      expect(wholeLinesOf(rest.slice(2))).toBe(true)
    }
    // What Claude Code records for the hook's context, as the relay's receipt check reads it.
    const marker = endMarker(note)
    const line = (content: unknown): string => JSON.stringify({
      type: 'attachment', sessionId: 'new-sid', attachment: { type: 'hook_additional_context', hookEvent: 'SessionStart', content },
    })
    expect(out).toContain(`${marker} relay ${nonce}`)
    expect(receiptFrom(line([out]), nonce, marker)).toEqual({ delivered: true, turnBegun: false, sessionId: 'new-sid' })
    expect(receiptFrom(line(out), nonce, marker).delivered).toBe(true)
  })

  it('the receipt check does not depend on where the note sits in the context', async () => {
    const { LEAN_RULE } = await import('../../src/shared/leanText')
    const marker = endMarker(note)
    const line = (content: unknown): string => JSON.stringify({
      type: 'attachment', sessionId: 'new-sid', attachment: { type: 'hook_additional_context', hookEvent: 'SessionStart', content },
    })
    for (const ctx of [`${LEAN_RULE}\n\n${handoff}`, `${LEAN_RULE}\n\n${handoff}\n\n- a snippet`, `${handoff}\n\n${LEAN_RULE}`]) {
      expect(receiptFrom(line([ctx]), nonce, marker).delivered).toBe(true)
    }
    // A context cut before the marker is never taken for a delivery.
    expect(receiptFrom(line([`${handoff}\n\n${LEAN_RULE}`.slice(0, handoff.length - 50)]), nonce, marker).delivered).toBe(false)
  })
})

// LEANMODE C2 (1.64.0): with lean mode off, memory_primer gives exactly what it gave at 8f22d81b0 (1.63.6), on every
// source, with memory up and down, the throw included. "Off" is both no lean handler and one that answers null.
describe('memory_primer with lean mode off is unchanged (C2)', () => {
  const relayHandoff = vi.fn(async (): Promise<string | null> => 'HANDOFF')
  const memoryPrimer = vi.fn(async (_o: unknown): Promise<{ project: string | null; primer: string | null } | null> => ({ project: 'p', primer: 'DIGEST' }))
  const leanRule = vi.fn((): string | null => null)
  type H = Parameters<typeof executeTool>[2]
  const offSets: Array<[string, H]> = [
    ['no lean handler', { memoryPrimer, relayHandoff } as unknown as H],
    ['a lean handler that answers null', { memoryPrimer, relayHandoff, leanRule } as unknown as H],
  ]
  const start = { cwd: '/repo', limit: 12, source: 'session-start', terminalId: 'term-1', relayNonce: N }
  const down = (): void => setMemoryUnavailableState({ attempt: 1, nextRetryAt: Date.now() + 10_000, retrying: false, storeBytes: 1, limitBytes: 1, reason: 'x', since: Date.now() } as never)
  let focusedSid = ''
  for (let i = 0; !focusedSid; i++) if (armOf(`lean-c2-${i}`) === 'focused') focusedSid = `lean-c2-${i}`

  beforeEach(() => { resetPrimerGuard(); relayHandoff.mockClear(); memoryPrimer.mockClear(); leanRule.mockClear() })
  afterEach(() => setMemoryUnavailableState(null))

  it.each(offSets)('memory up, every source (%s)', async (_label, h) => {
    const run = async (args: Record<string, unknown>): Promise<unknown> => { resetPrimerGuard(); return executeTool('memory_primer', args, h) }
    expect(await run(start)).toEqual({ project: 'p', primer: 'HANDOFF\n\nDIGEST' })
    expect(await run({ ...start, relayNonce: undefined })).toEqual({ project: 'p', primer: 'DIGEST' })
    expect(await run({ cwd: '/repo', limit: 12, source: 'session-start' })).toEqual({ project: 'p', primer: 'DIGEST' })
    expect(await run({ cwd: '/repo', limit: 12 })).toEqual({ project: 'p', primer: 'DIGEST' })
    expect(await run({ cwd: '/repo', source: 'prompt', query: 'fix the parser', sessionId: focusedSid })).toEqual({ project: 'p', primer: 'DIGEST' })
    expect(await run({ cwd: '/repo', source: 'prompt', query: 'fix the parser', sessionId: focusedSid, prime: false })).toEqual({ project: null, primer: null })
    expect(await run({ cwd: '/repo', source: 'prompt', query: '', sessionId: focusedSid })).toEqual({ project: null, primer: null })
    expect(await run({ cwd: '/repo', source: 'post-compact', query: 'fix the parser', sessionId: focusedSid })).toEqual({ project: null, primer: null })
  })

  it.each(offSets)('memory down: the claimed note alone, or the same error as before (%s)', async (_label, h) => {
    down()
    expect(await executeTool('memory_primer', start, h)).toEqual({ project: null, primer: 'HANDOFF' })
    relayHandoff.mockResolvedValueOnce(null)
    await expect(executeTool('memory_primer', start, h)).rejects.toThrow(unavailableMessage())
    await expect(executeTool('memory_primer', { cwd: '/repo', limit: 12, source: 'session-start' }, h)).rejects.toThrow(unavailableMessage())
    await expect(executeTool('memory_primer', { cwd: '/repo', limit: 12 }, h)).rejects.toThrow(unavailableMessage())
    await expect(executeTool('memory_primer', { cwd: '/repo', source: 'prompt', query: 'q', sessionId: focusedSid }, h)).rejects.toThrow(unavailableMessage())
    expect(memoryPrimer).not.toHaveBeenCalled()
  })

  it.each(offSets)('a failing digest: the claimed note alone, or the same throw as before (%s)', async (_label, h) => {
    memoryPrimer.mockRejectedValueOnce(new Error('search failed'))
    expect(await executeTool('memory_primer', start, h)).toEqual({ project: null, primer: 'HANDOFF' })
    memoryPrimer.mockRejectedValueOnce(new Error('search failed'))
    await expect(executeTool('memory_primer', { cwd: '/repo', limit: 12, source: 'session-start' }, h)).rejects.toThrow('search failed')
    resetPrimerGuard()
    memoryPrimer.mockRejectedValueOnce(new Error('search failed'))
    await expect(executeTool('memory_primer', { cwd: '/repo', limit: 12 }, h)).rejects.toThrow('search failed')
  })

  it.each(offSets)('no digest at all: null, or the note alone (%s)', async (_label, h) => {
    memoryPrimer.mockResolvedValueOnce(null)
    expect(await executeTool('memory_primer', { cwd: '/repo', limit: 12, source: 'session-start' }, h)).toBeNull()
    memoryPrimer.mockResolvedValueOnce(null)
    expect(await executeTool('memory_primer', start, h)).toEqual({ project: null, primer: 'HANDOFF' })
    memoryPrimer.mockResolvedValueOnce({ project: 'p', primer: null })
    expect(await executeTool('memory_primer', { cwd: '/repo', limit: 12, source: 'session-start' }, h)).toEqual({ project: 'p', primer: null })
  })

  it.each(offSets)('a digest over the budget is cut exactly as before (%s)', async (_label, h) => {
    const big = ['Head:', ...Array.from({ length: 400 }, (_, i) => `- snippet ${i} ${'x'.repeat(40)}`)].join('\n')
    memoryPrimer.mockResolvedValue({ project: 'p', primer: big })
    try {
      expect(await executeTool('memory_primer', { cwd: '/repo', limit: 12, source: 'session-start' }, h)).toEqual({ project: 'p', primer: fitPrimer(big) })
      resetPrimerGuard()
      expect(await executeTool('memory_primer', start, h)).toEqual({ project: 'p', primer: joinWithin('HANDOFF', big) })
    } finally {
      memoryPrimer.mockResolvedValue({ project: 'p', primer: 'DIGEST' })
    }
  })
})

// TRIMSERVED (forward-port of 1.63.6): the session-start digest is cut to fit the hook cap (HOOKCAP), and the session's
// record of what it was shown must hold only the notes that were really injected. A note cut away is not "already
// loaded": a later primer in the session (the first-prompt hook, the agent asking again) may still give it.
describe('the session records as shown only the notes the hook really injected (TRIMSERVED)', () => {
  const NOW = 1_800_000_000_000
  const ROOT = '/srv/work/termpolis'
  const KEY = createHash('sha1').update(ROOT).digest('hex').slice(0, 16)
  const rows: PrimerHit[] = Array.from({ length: 12 }, (_, i) => ({
    id: `n${i}`,
    content: `note ${i}: ${Array.from({ length: 24 }, (_, k) => createHash('sha1').update(`${i}-${k}`).digest('hex')).join(' ')}`.slice(0, 900), // distinct words: no two notes are near duplicates
    score: 0.9 - i / 100,
    kind: 'fact',
    source: 'claude',
    ts: NOW - 3_600_000,
    project: 'termpolis',
    projectKey: KEY,
  }))
  const search: PrimerSearch = async () => rows
  const memoryPrimer = vi.fn(async (o: { excludeIds?: ReadonlySet<string> }) => ({
    project: 'termpolis',
    primer: await buildContextPrimer(search, { query: 'q', limit: 12, project: 'termpolis', projectPath: ROOT, combined: true, now: NOW, fileExists: () => true, maxSnippetChars: 1000, ...(o.excludeIds ? { excludeIds: o.excludeIds } : {}) }),
  }))
  const note = 'Handoff note. Next step: the parser.'
  const relayHandoff = vi.fn(async (): Promise<string | null> => injectedText({ note, marker: endMarker(note), nonce: 'e'.repeat(32) }))
  const handlers = { memoryPrimer, relayHandoff } as unknown as Parameters<typeof executeTool>[2]
  const start = { cwd: ROOT, limit: 12, source: 'session-start', terminalId: 'term-1', relayNonce: N }
  const shownIn = (text: string): string[] => rows.filter((r) => text.split('\n').some((l) => l.startsWith('- ') && l.includes(`note ${r.id.slice(1)}: `))).map((r) => r.id)

  beforeEach(() => { resetPrimerGuard(); memoryPrimer.mockClear(); relayHandoff.mockClear() })

  for (const [name, withNote] of [['cut by fitPrimer (no note)', false], ['cut by joinWithin (after the note)', true]] as const) {
    it(`a digest ${name}: the next primer of the session leaves out only what was injected`, async () => {
      if (!withNote) relayHandoff.mockResolvedValueOnce(null)
      const first = (await executeTool('memory_primer', start, handlers)) as { primer: string }
      const injected = shownIn(first.primer)
      expect(injected.length).toBeGreaterThan(0)
      expect(injected.length).toBeLessThan(rows.length) // the cap really cut notes away
      await executeTool('memory_primer', { cwd: ROOT, limit: 12 }, handlers)
      const excluded = memoryPrimer.mock.calls[1][0].excludeIds
      expect([...(excluded ?? [])].sort()).toEqual([...injected].sort())
    })
  }
})
