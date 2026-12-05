// AUTORELAY (1.63.6): the handoff note reaches the new Claude session through the one memory hook. The hook
// forwards the relay nonce at session start; the memory_primer tool claims the pending note once and puts it
// first in the context the hook injects.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { executeTool } from '../../src/main/mcpServer'
import { resetPrimerGuard } from '../../src/main/primerSessionGuard'
import { setMemoryUnavailableState, unavailableMessage } from '../../src/main/memoryFallbackGuard'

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
    expect(noteTranscript.mock.calls).toEqual([['term-1', 's1', '/p/s1.jsonl'], ['term-2', 's2', '/p/s2.jsonl']])
    for (const drop of ['terminalId', 'sessionId', 'transcriptPath']) {
      await executeTool('memory_primer', { ...prompt, [drop]: 5 }, handlers)
    }
    expect(noteTranscript).toHaveBeenCalledTimes(2)
    noteTranscript.mockImplementationOnce(() => { throw new Error('x') })
    await executeTool('memory_primer', prompt, handlers)
    expect(noteTranscript).toHaveBeenCalledTimes(3)
    await executeTool('memory_primer', prompt, { memoryPrimer } as unknown as Parameters<typeof executeTool>[2])
  })
})
