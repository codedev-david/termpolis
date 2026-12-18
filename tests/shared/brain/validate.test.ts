import { describe, expect, it } from 'vitest'
import { validateAnswer, type ValidateContext } from '../../../src/shared/brain/validate'
import { BRAIN_MAX_WORDS } from '../../../src/shared/brain/config'
import { chainWorld } from '../../fixtures/brain/commandWorlds'

const ctx = (): ValidateContext => ({
  question: 'how does the orders service save an order',
  doc: chainWorld(),
  facts: [
    { label: 'E1', part: 'Orders service', text: 'It saves each order through the Order repository, in 3 steps.' },
    { label: 'E2', part: 'Order repository', text: 'It writes rows to the store in src/repo.ts.' }
  ]
})
const out = (answer: string, cites: unknown = ['E1']): string => JSON.stringify({ answer, cites })
const GOOD = 'The Orders service saves each order through the Order repository.'

describe('validateAnswer', () => {
  it('accepts a faithful, cited, short answer', () => {
    expect(validateAnswer(out(GOOD, ['E1', 'E2', 'E1']), ctx())).toEqual({ ok: true, answer: GOOD, cites: ['E1', 'E2'] })
  })
  it('reads a fenced answer and bracketed cites', () => {
    expect(validateAnswer('```json\n' + out(GOOD, ['[E1]']) + '\n```', ctx())).toMatchObject({ ok: true, cites: ['E1'] })
  })

  it.each([
    ['not JSON', 'sure, here you go'],
    ['an array', '[1]'],
    ['no answer', '{"cites":["E1"]}'],
    ['cites not a list', '{"answer":"The Orders service saves orders.","cites":"E1"}'],
    ['a cite that is not text', out(GOOD, [1])],
    ['null', 'null']
  ])('rejects malformed output: %s', (_n, raw) => expect(validateAnswer(raw, ctx())).toEqual({ ok: false, reason: 'malformed' }))

  it('rejects an invented cite', () => {
    expect(validateAnswer(out(GOOD, ['E1', 'E9']), ctx())).toEqual({ ok: false, reason: 'bad-cite' })
    expect(validateAnswer(out(GOOD, ['F1']), ctx())).toEqual({ ok: false, reason: 'bad-cite' })
  })
  it('rejects an answer that cites nothing', () => expect(validateAnswer(out(GOOD, []), ctx())).toEqual({ ok: false, reason: 'no-cite' }))
  it('rejects an overlong answer, and one too short', () => {
    const long = Array.from({ length: BRAIN_MAX_WORDS + 1 }, () => 'service').join(' ')
    expect(validateAnswer(out(long), ctx())).toEqual({ ok: false, reason: 'too-long' })
    expect(validateAnswer(out(Array.from({ length: BRAIN_MAX_WORDS }, () => 'service').join(' ')), ctx()).ok).toBe(true)
    expect(validateAnswer(out('Saves orders.'), ctx())).toEqual({ ok: false, reason: 'too-short' })
  })
  it.each(['The Orders service saves `orders` through the repository.', 'See https://example.com for the Orders service.', 'The **Orders service** saves orders.', '1. The Orders service saves orders.', 'The Orders service saves orders [E1] there.', 'The Orders service saves { orders } there.'])(
    'rejects markup: %s', (a) => expect(validateAnswer(out(a), ctx())).toEqual({ ok: false, reason: 'markup' }))

  it('rejects a part of the world the facts do not mention', () => {
    expect(validateAnswer(out('The Orders service saves each order and then asks the Report builder to count it.'), ctx())).toEqual({ ok: false, reason: 'invented-part' })
    // a district too
    expect(validateAnswer(out('The Orders service saves each order into the Core of the app.'), ctx())).toEqual({ ok: false, reason: 'invented-part' })
  })
  it('allows a part name the question or the facts say', () => {
    expect(validateAnswer(out('The Order repository writes the rows for the Orders service.', ['E2']), ctx()).ok).toBe(true)
  })
  it('rejects a file or identifier the facts do not contain, and allows one they do', () => {
    expect(validateAnswer(out('The Orders service saves orders using orders.ts today.'), ctx())).toEqual({ ok: false, reason: 'invented-name' })
    expect(validateAnswer(out('The Orders service saves orders with saveOrder inside.'), ctx())).toEqual({ ok: false, reason: 'invented-name' })
    expect(validateAnswer(out('The Order repository writes rows to the store in src/repo.ts.', ['E2']), ctx()).ok).toBe(true)
  })
  it('rejects a number the facts do not contain, and allows one they do', () => {
    expect(validateAnswer(out('The Orders service saves each order in 7 steps.'), ctx())).toEqual({ ok: false, reason: 'invented-number' })
    expect(validateAnswer(out('The Orders service saves each order in 3 steps.'), ctx()).ok).toBe(true)
    expect(validateAnswer(out('The Orders service saves each order in 3. steps.'), ctx()).ok).toBe(true)
  })
  it('rejects a fluent answer made of other words', () => {
    expect(validateAnswer(out('Banana pancakes taste wonderful with maple syrup every morning.'), ctx())).toEqual({ ok: false, reason: 'unfaithful' })
  })
})
