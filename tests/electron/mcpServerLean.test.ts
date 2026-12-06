// LEANMODE (1.64.0): the lean rule reaches a Claude Code session through the memory hook it already has. memory_primer
// puts it in the session-start context only: after the relay note, before the digest; also when memory is down or
// the digest fails; never on a prompt, post-compact or sourceless call. With lean off nothing changes (C2, in
// relayPrimerDelivery.test.ts).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { executeTool } from '../../src/main/mcpServer'
import { armOf, resetPrimerGuard } from '../../src/main/primerSessionGuard'
import { setMemoryUnavailableState, unavailableMessage } from '../../src/main/memoryFallbackGuard'
import { fitPrimer } from '../../src/main/hookContext'

vi.mock('electron', () => ({ app: { getPath: () => '/fake' } }))

const N = 'c'.repeat(32)
const RULE = 'Lean mode (on in Termpolis): read the code first; write little.'

describe('memory_primer with lean mode on', () => {
  const relayHandoff = vi.fn(async (): Promise<string | null> => 'HANDOFF')
  const memoryPrimer = vi.fn(async (_o: unknown): Promise<{ project: string | null; primer: string | null } | null> => ({ project: 'p', primer: 'DIGEST' }))
  const leanRule = vi.fn((): string | null => RULE)
  const handlers = { memoryPrimer, relayHandoff, leanRule } as unknown as Parameters<typeof executeTool>[2]
  const start = { cwd: '/repo', limit: 12, source: 'session-start', terminalId: 'term-1', relayNonce: N }
  const plain = { cwd: '/repo', limit: 12, source: 'session-start' }
  const down = (): void => setMemoryUnavailableState({ attempt: 1, nextRetryAt: Date.now() + 10_000, retrying: false, storeBytes: 1, limitBytes: 1, reason: 'x', since: Date.now() } as never)
  let focusedSid = ''
  for (let i = 0; !focusedSid; i++) if (armOf(`lean-on-${i}`) === 'focused') focusedSid = `lean-on-${i}`

  beforeEach(() => {
    resetPrimerGuard()
    relayHandoff.mockClear()
    memoryPrimer.mockClear()
    leanRule.mockClear()
    leanRule.mockImplementation(() => RULE)
  })
  afterEach(() => setMemoryUnavailableState(null))

  it('session start with no note: the rule, then the digest', async () => {
    expect(await executeTool('memory_primer', plain, handlers)).toEqual({ project: 'p', primer: `${RULE}\n\nDIGEST` })
    expect(leanRule).toHaveBeenCalledTimes(1)
  })

  it('session start with a claimed note: the note, the rule, then the digest', async () => {
    expect(await executeTool('memory_primer', start, handlers)).toEqual({ project: 'p', primer: `HANDOFF\n\n${RULE}\n\nDIGEST` })
  })

  it('memory down: the rule still goes, with the note when there is one, and nothing throws', async () => {
    down()
    expect(await executeTool('memory_primer', plain, handlers)).toEqual({ project: null, primer: RULE })
    expect(await executeTool('memory_primer', start, handlers)).toEqual({ project: null, primer: `HANDOFF\n\n${RULE}` })
    expect(memoryPrimer).not.toHaveBeenCalled()
  })

  it('a failing digest: the rule still goes, with the note when there is one', async () => {
    memoryPrimer.mockRejectedValueOnce(new Error('search failed'))
    expect(await executeTool('memory_primer', plain, handlers)).toEqual({ project: null, primer: RULE })
    memoryPrimer.mockRejectedValueOnce(new Error('search failed'))
    expect(await executeTool('memory_primer', start, handlers)).toEqual({ project: null, primer: `HANDOFF\n\n${RULE}` })
  })

  it('no digest: the rule alone, with the project when the digest named one', async () => {
    memoryPrimer.mockResolvedValueOnce(null)
    expect(await executeTool('memory_primer', plain, handlers)).toEqual({ project: null, primer: RULE })
    memoryPrimer.mockResolvedValueOnce({ project: 'p', primer: null })
    expect(await executeTool('memory_primer', plain, handlers)).toEqual({ project: 'p', primer: RULE })
    memoryPrimer.mockResolvedValueOnce({ project: 'p', primer: '' })
    expect(await executeTool('memory_primer', plain, handlers)).toEqual({ project: 'p', primer: RULE })
  })

  it('a digest over the budget is cut after the rule, the rule kept whole', async () => {
    const big = ['Head:', ...Array.from({ length: 400 }, (_, i) => `- snippet ${i} ${'x'.repeat(40)}`)].join('\n')
    memoryPrimer.mockResolvedValueOnce({ project: 'p', primer: big })
    const res = (await executeTool('memory_primer', plain, handlers)) as { primer: string }
    expect(Buffer.byteLength(res.primer, 'utf8')).toBeLessThanOrEqual(9000)
    expect(res.primer).toBe(`${RULE}\n\n${fitPrimer(big, 9000 - Buffer.byteLength(RULE, 'utf8') - 2)}`)
  })

  it('never on another source: prompt, post-compact and a sourceless call are as with lean off, and the rule is not asked for', async () => {
    const run = async (args: Record<string, unknown>): Promise<unknown> => { resetPrimerGuard(); return executeTool('memory_primer', args, handlers) }
    expect(await run({ cwd: '/repo', limit: 12 })).toEqual({ project: 'p', primer: 'DIGEST' })
    expect(await run({ cwd: '/repo', source: 'prompt', query: 'fix the parser', sessionId: focusedSid })).toEqual({ project: 'p', primer: 'DIGEST' })
    expect(await run({ cwd: '/repo', source: 'prompt', query: 'fix the parser', sessionId: focusedSid, prime: false })).toEqual({ project: null, primer: null })
    expect(await run({ cwd: '/repo', source: 'post-compact', query: 'fix the parser', sessionId: focusedSid })).toEqual({ project: null, primer: null })
    expect(await run({ cwd: '/repo', limit: 12, source: 'startup' })).toEqual({ project: 'p', primer: 'DIGEST' })
    expect(leanRule).not.toHaveBeenCalled()
    // Memory down: those sources still throw as before; the rule never turns an error into an answer there.
    down()
    await expect(run({ cwd: '/repo', limit: 12 })).rejects.toThrow(unavailableMessage())
    await expect(run({ cwd: '/repo', source: 'prompt', query: 'q', sessionId: focusedSid })).rejects.toThrow(unavailableMessage())
    expect(leanRule).not.toHaveBeenCalled()
  })

  it.each<[string, () => string | null]>([
    ['throws', () => { throw new Error('ledger unreadable') }],
    ['answers an empty text', () => ''],
    ['answers null', () => null],
  ])('a lean handler that %s counts as off', async (_label, impl) => {
    leanRule.mockImplementation(impl)
    expect(await executeTool('memory_primer', plain, handlers)).toEqual({ project: 'p', primer: 'DIGEST' })
    expect(await executeTool('memory_primer', start, handlers)).toEqual({ project: 'p', primer: 'HANDOFF\n\nDIGEST' })
    down()
    await expect(executeTool('memory_primer', plain, handlers)).rejects.toThrow(unavailableMessage())
  })
})
