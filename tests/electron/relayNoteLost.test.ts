// RELAYFIX B2 (1.65.2): the handoff note was claimed and then lost. On 2026-12-09 three relays (sessions e149274e,
// 545eef46 and 6512a690) logged 'claimed', and the new session's SessionStart context held no Termpolis output at all:
// the memory hook gave up after its 5 s while main was still building the digest, and the note, handed out once at the
// claim, went nowhere. The fix: (a) main answers a claimed note within HANDOFF_DIGEST_WAIT_MS of its digest, (b) the
// hook waits RELAY_TIMEOUT_MS for a call with a relay nonce, and (c) the session's first prompt asks again and gets the
// same text while its transcript doesn't show the note (at most LATE_DELIVERIES times).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { executeTool, HANDOFF_DIGEST_WAIT_MS } from '../../src/main/mcpServer'
import { resetPrimerGuard } from '../../src/main/primerSessionGuard'
import { createRelayService, LATE_DELIVERIES } from '../../src/main/relayService'
import { receiptFrom } from '../../src/main/relayHandoff'

vi.mock('electron', () => ({ app: { getPath: () => '/fake' } }))

const require = createRequire(import.meta.url)
const hook = require(join(process.cwd(), 'src', 'mcp-adapter', 'memory-primer-hook.cjs')) as {
  RELAY_TIMEOUT_MS: number
  TIMEOUT_MS: number
  PROMPT_TIMEOUT_MS: number
  timeoutFor: (args: Record<string, unknown>, onPromptOrCompact: boolean) => number
  relayNonceToAsk: (env: Record<string, string | undefined>, transcriptPath: unknown) => Promise<string>
}
const N = 'c'.repeat(32)
type Handlers = Parameters<typeof executeTool>[2]

describe('B2(a): a claimed note does not wait on a slow digest', () => {
  const start = { cwd: '/repo', limit: 12, source: 'session-start', terminalId: 'term-1', relayNonce: N }
  beforeEach(() => { resetPrimerGuard(); vi.useFakeTimers() })
  afterEach(() => vi.useRealTimers())

  it('a digest that never comes: the note alone, within HANDOFF_DIGEST_WAIT_MS', async () => {
    expect(HANDOFF_DIGEST_WAIT_MS).toBeLessThanOrEqual(2_500)
    const handlers = { relayHandoff: async () => 'HANDOFF', memoryPrimer: () => new Promise(() => {}) } as unknown as Handlers
    let out: unknown = 'pending'
    void executeTool('memory_primer', start, handlers).then((r) => { out = r })
    await vi.advanceTimersByTimeAsync(HANDOFF_DIGEST_WAIT_MS - 1)
    expect(out).toBe('pending')
    await vi.advanceTimersByTimeAsync(1)
    expect(out).toEqual({ project: null, primer: 'HANDOFF' })
  })

  it('with lean mode on, the note and the rule', async () => {
    const handlers = { relayHandoff: async () => 'HANDOFF', leanRule: () => 'RULE', memoryPrimer: () => new Promise(() => {}) } as unknown as Handlers
    const p = executeTool('memory_primer', start, handlers)
    await vi.advanceTimersByTimeAsync(HANDOFF_DIGEST_WAIT_MS)
    expect(await p).toEqual({ project: null, primer: 'HANDOFF\n\nRULE' })
  })

  it('a digest that fails after the wait is not an unhandled rejection; one in time still goes after the note', async () => {
    let fail: (e: Error) => void = () => {}
    const handlers = { relayHandoff: async () => 'HANDOFF', memoryPrimer: () => new Promise((_r, j) => { fail = j }) } as unknown as Handlers
    const p = executeTool('memory_primer', start, handlers)
    await vi.advanceTimersByTimeAsync(HANDOFF_DIGEST_WAIT_MS)
    expect(await p).toEqual({ project: null, primer: 'HANDOFF' })
    fail(new Error('late'))
    await vi.advanceTimersByTimeAsync(0)
    const quick = { relayHandoff: async () => 'HANDOFF', memoryPrimer: async () => ({ project: 'p', primer: 'DIGEST' }) } as unknown as Handlers
    expect(await executeTool('memory_primer', start, quick)).toEqual({ project: 'p', primer: 'HANDOFF\n\nDIGEST' })
  })

  it('with no note, the digest is waited for as before', async () => {
    const handlers = { relayHandoff: async () => null, memoryPrimer: () => new Promise((r) => setTimeout(() => r({ project: 'p', primer: 'DIGEST' }), 10_000)) } as unknown as Handlers
    let out: unknown = 'pending'
    void executeTool('memory_primer', start, handlers).then((r) => { out = r })
    await vi.advanceTimersByTimeAsync(HANDOFF_DIGEST_WAIT_MS * 2)
    expect(out).toBe('pending')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(out).toEqual({ project: 'p', primer: 'DIGEST' })
  })
})

describe('B2(b): the hook waits longer for a call with a relay nonce', () => {
  it('20 s with a nonce; 5 s at session start and 3 s on a prompt without one', () => {
    expect(hook.RELAY_TIMEOUT_MS).toBe(20_000)
    expect(hook.timeoutFor({ source: 'session-start', relayNonce: N }, false)).toBe(20_000)
    expect(hook.timeoutFor({ source: 'prompt', relayNonce: N }, true)).toBe(20_000)
    expect(hook.timeoutFor({ source: 'session-start' }, false)).toBe(hook.TIMEOUT_MS)
    expect(hook.timeoutFor({ source: 'prompt' }, true)).toBe(hook.PROMPT_TIMEOUT_MS)
  })
})

describe('B2(c): the first prompt asks again for a note its session never showed', () => {
  let dir = ''
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'relaylost-')) })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  it('the hook asks with the nonce only while the transcript lacks the note', async () => {
    const t = join(dir, 's.jsonl')
    await writeFile(t, '{"type":"attachment","attachment":{"type":"hook_additional_context","hookEvent":"SessionStart","content":["other"]}}\n')
    expect(await hook.relayNonceToAsk({ TERMPOLIS_RELAY_NONCE: N }, t)).toBe(N)
    await writeFile(t, `{"type":"attachment","attachment":{"type":"hook_additional_context","hookEvent":"SessionStart","content":["note\\n[termpolis-handoff-end x] relay ${N}"]}}\n`)
    expect(await hook.relayNonceToAsk({ TERMPOLIS_RELAY_NONCE: N }, t)).toBe('')
    expect(await hook.relayNonceToAsk({}, t)).toBe('')
    expect(await hook.relayNonceToAsk({ TERMPOLIS_RELAY_NONCE: 'bad nonce' }, t)).toBe('')
    expect(await hook.relayNonceToAsk({ TERMPOLIS_RELAY_NONCE: N }, join(dir, 'missing.jsonl'))).toBe(N)
  })

  it('memory_primer on a prompt: the late note alone, before anything else; nothing without a nonce or a note', async () => {
    resetPrimerGuard()
    const relayLate = vi.fn(async () => 'HANDOFF')
    const memoryPrimer = vi.fn(async () => ({ project: 'p', primer: 'FOCUSED' }))
    const handlers = { memoryPrimer, relayLate } as unknown as Handlers
    const prompt = { cwd: '/repo', source: 'prompt', query: 'Carry on from the handoff note', sessionId: 'sid-1', terminalId: 'term-1', relayNonce: N }
    expect(await executeTool('memory_primer', prompt, handlers)).toEqual({ project: null, primer: 'HANDOFF' })
    expect(relayLate.mock.calls).toEqual([['term-1', N, 'sid-1']])
    expect(memoryPrimer).not.toHaveBeenCalled()
    relayLate.mockResolvedValueOnce(null as never)
    expect(await executeTool('memory_primer', prompt, handlers)).toEqual({ project: 'p', primer: 'FOCUSED' })
    await executeTool('memory_primer', { ...prompt, relayNonce: undefined }, handlers)
    await executeTool('memory_primer', { ...prompt, source: 'session-start' }, handlers)
    expect(relayLate).toHaveBeenCalledTimes(2)
  })

  const note = { content: 'Next step: finish B3.', ts: 2_000 }
  const service = (transcript: () => string | null) => createRelayService({ dir, noteById: async () => note, readHead: async () => transcript(), now: () => 3_000 })

  it('relayService.late: the claimed text again, at most LATE_DELIVERIES times, for the session that claimed it, while its transcript lacks it', async () => {
    let text: string | null = '{"type":"user"}\n'
    const s = service(() => text)
    const p = await s.prepare('term-1', 'mem-1796000000000-1-abcdef', 'old-1', 1_000)
    if (!p.ok) throw new Error('prepare')
    const claimed = await s.claim('term-1', p.nonce, 'sid-1', join(dir, 'sid-1.jsonl'))
    expect(claimed).toContain(note.content)
    expect(await s.late('term-1', p.nonce, 'sid-2')).toBeNull()
    expect(await s.late('term-1', 'd'.repeat(32), 'sid-1')).toBeNull()
    // RELAYFIX A6: a fresh session already working gets it on its next messages too, a bounded number of times.
    for (let i = 0; i < LATE_DELIVERIES; i++) expect(await s.late('term-1', p.nonce, 'sid-1')).toBe(claimed)
    expect(await s.late('term-1', p.nonce, 'sid-1')).toBeNull()
    // The prompt's context carries it: the receipt now sees it delivered.
    text = `{"sessionId":"sid-1","type":"attachment","attachment":{"type":"hook_additional_context","hookEvent":"UserPromptSubmit","content":[${JSON.stringify(claimed)}]}}\n`
    expect(await s.receipt('term-1', p.nonce)).toEqual({ state: 'delivered', sessionId: 'sid-1' })
  })

  it('relayService.late: nothing when the SessionStart context already showed it, or nothing was claimed', async () => {
    let text: string | null = null
    const s = service(() => text)
    const p = await s.prepare('term-1', 'mem-1796000000000-1-abcdef', 'old-1', 1_000)
    if (!p.ok) throw new Error('prepare')
    expect(await s.late('term-1', p.nonce, 'sid-1')).toBeNull()
    const claimed = await s.claim('term-1', p.nonce, 'sid-1', join(dir, 'sid-1.jsonl'))
    text = `{"sessionId":"sid-1","type":"attachment","attachment":{"type":"hook_additional_context","hookEvent":"SessionStart","content":[${JSON.stringify(claimed)}]}}\n`
    expect(await s.late('term-1', p.nonce, 'sid-1')).toBeNull()
  })

  it('the receipt reads a note delivered in the first prompt\'s context, never in a tool result', () => {
    const marker = '[termpolis-handoff-end 0123456789abcdef]'
    const line = (event: string) => `{"type":"attachment","attachment":{"type":"hook_additional_context","hookEvent":"${event}","content":["${marker} relay ${N}"]}}`
    expect(receiptFrom(line('UserPromptSubmit'), N, marker).delivered).toBe(true)
    expect(receiptFrom(line('PostToolUse'), N, marker).delivered).toBe(false)
  })
})

describe('RELAYFIX B3: a late note main cannot hand over changes nothing', () => {
  beforeEach(() => resetPrimerGuard())

  it('a relayLate that throws falls through to the focused digest', async () => {
    const relayLate = vi.fn(async () => { throw new Error('main is busy') })
    const memoryPrimer = vi.fn(async () => ({ project: 'p', primer: 'FOCUSED' }))
    const handlers = { memoryPrimer, relayLate } as unknown as Handlers
    const prompt = { cwd: '/repo', source: 'prompt', query: 'Carry on from the handoff note', sessionId: 'sid-1', terminalId: 'term-1', relayNonce: N }
    expect(await executeTool('memory_primer', prompt, handlers)).toEqual({ project: 'p', primer: 'FOCUSED' })
    expect(relayLate).toHaveBeenCalledTimes(1)
  })
})
