import { describe, expect, it, vi } from 'vitest'
import { answerLocally, type AnswerCount, type Phraser } from '../../../src/shared/brain/answer'
import { buildIndex } from '../../../src/shared/brain/retrieve'
import { parseAnswer } from '../../../src/shared/world/answerProtocol'
import type { WorldDoc } from '../../../src/shared/world/types'
import { chainWorld } from '../../fixtures/brain/commandWorlds'

const run = async (question: string, phraser?: Phraser | null, doc: WorldDoc = chainWorld()) => {
  const counts: AnswerCount[] = []
  const result = await answerLocally({ question, doc, index: buildIndex(doc), phraser, onCount: (c) => counts.push(c) })
  return { result, counts, doc }
}
const good = JSON.stringify({ answer: 'The Orders service saves orders through the Order repository.', cites: ['E1'] })
const Q = 'how does the orders service save orders'

describe('answerLocally', () => {
  it('runs a command with no model, and counts it', async () => {
    const phraser = vi.fn()
    const { result, counts } = await run('zoom in on the orders service', phraser)
    expect(result).toMatchObject({ route: 'local', via: 'command' })
    expect(counts).toEqual([{ kind: 'command', command: 'focus' }])
    expect(phraser).not.toHaveBeenCalled()
  })

  it('hands a command it cannot do to the agent, with its note', async () => {
    const { result, counts } = await run('how does the web screen get to the report builder')
    expect(result).toEqual({ route: 'agent', reason: 'no-route', note: 'the map shows no route from Web screen to Report builder' })
    expect(counts).toEqual([{ kind: 'handoff', reason: 'no-route' }])
  })

  it('hands off by rule before any model', async () => {
    const phraser = vi.fn()
    const { result } = await run('fix the orders service', phraser)
    expect(result).toMatchObject({ route: 'agent', reason: 'change' })
    expect(phraser).not.toHaveBeenCalled()
  })

  it('says the extractive answer when there is no model', async () => {
    const { result, counts, doc } = await run(Q, null)
    expect(result).toMatchObject({ route: 'local', via: 'extractive' })
    expect((result as { fallback?: string }).fallback).toBeUndefined()
    expect(counts).toEqual([{ kind: 'extractive' }])
    if (result.route !== 'local') throw new Error('x')
    const p = parseAnswer(result.raw, doc, result.labels)
    expect(p.text).toContain('Orders service')
    expect(p.evidence.length).toBeGreaterThan(0)
    expect(p.dropped).toBe(0)
    expect(p.actions.length).toBeGreaterThan(0)
  })

  it('uses a validated model phrasing, with actions from retrieval', async () => {
    const phraser = vi.fn(async () => good)
    const { result, counts, doc } = await run(Q, phraser)
    expect(result).toMatchObject({ route: 'local', via: 'model' })
    expect(counts).toEqual([{ kind: 'model' }])
    if (result.route !== 'local') throw new Error('x')
    const req = phraser.mock.calls[0][0] as { user: string; schema: { properties: { cites: { items: { enum: string[] } } } }; maxTokens: number }
    expect(req.user).toContain('QUESTION')
    expect(req.schema.properties.cites.items.enum.length).toBeGreaterThan(0)
    const p = parseAnswer(result.raw, doc, result.labels)
    expect(p.text).toContain('The Orders service saves orders')
    expect(p.dropped).toBe(0)
    expect(p.evidence).toHaveLength(1)
    expect(p.actions[0]).toMatchObject({ type: 'focus' })
  })

  it('adds a period the model left off', async () => {
    const { result } = await run(Q, async () => JSON.stringify({ answer: 'The Orders service saves orders through the Order repository', cites: ['E1'] }))
    expect(result).toMatchObject({ via: 'model' })
    expect((result as { raw: string }).raw).toContain('repository. [E1]')
  })

  it.each([
    ['an invented cite', async () => JSON.stringify({ answer: 'The Orders service saves orders.', cites: ['E7'] }), 'bad-cite'],
    ['an invented part', async () => JSON.stringify({ answer: 'The Orders service saves orders and tells the Report builder.', cites: ['E1'] }), 'invented-part'],
    ['malformed output', async () => 'not json at all', 'malformed'],
    ['empty output', async () => '   ', 'empty'],
    ['a non-text result', async () => 7 as unknown as string, 'empty'],
    ['a fault', async () => { throw new Error('boom') }, 'error'],
    ['a timeout', async () => { const e = new Error('slow'); e.name = 'BrainTimeout'; throw e }, 'timeout'],
    ['a question put away', async () => { const e = new Error('Stopped.'); e.name = 'BrainStopped'; throw e }, 'stopped'],
    ['a model still loading', async () => { const e = new Error('not ready'); e.name = 'BrainUnavailable'; throw e }, 'not-ready']
  ])('falls back to the extractive answer on %s', async (_n, phraser, reason) => {
    const { result, counts, doc } = await run(Q, phraser as Phraser)
    expect(result).toMatchObject({ route: 'local', via: 'extractive', fallback: reason })
    expect(counts).toEqual([{ kind: 'extractive', fallback: reason }])
    if (result.route !== 'local') throw new Error('x')
    expect(parseAnswer(result.raw, doc, result.labels).text.length).toBeGreaterThan(10)
  })

  it('treats a question with no cited facts as having nothing to phrase', async () => {
    const doc = chainWorld()
    for (const b of doc.buildings) b.how = [{ text: 'It does its own work.', state: 'observed', evidence: [] }]
    for (const e of doc.edges) e.how = [{ text: 'It passes data on.', state: 'observed', evidence: [] }]
    const phraser = vi.fn(async () => good)
    const { result } = await run('how does the orders service work', phraser, doc)
    expect(result).toMatchObject({ via: 'extractive' })
    expect(phraser).not.toHaveBeenCalled()
  })

  it('works without a counter', async () => {
    const doc = chainWorld()
    expect(await answerLocally({ question: 'reset', doc, index: buildIndex(doc) })).toMatchObject({ via: 'command' })
    expect(await answerLocally({ question: Q, doc, index: buildIndex(doc) })).toMatchObject({ via: 'extractive' })
  })
})
