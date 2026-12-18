import { describe, expect, it } from 'vitest'
import { answerSchema, SYSTEM_PROMPT } from '../../../../src/shared/brain/prompt'
import { answerGrammar, chatPrompt } from '../../../../src/shared/world/ask/pagePrompt'

const facts = [
  { label: 'E1', part: 'Payments', text: 'Takes the card payment and tells the shop.' },
  { label: 'E2', part: 'Shop to Payments', text: 'The shop asks for a charge.' },
]

describe('the page chat prompt', () => {
  it('wraps BRAIN\'s instructions and facts in the model chat format and ends where the answer starts', () => {
    const chatml = chatPrompt('Why?', facts, 'chatml')
    expect(chatml.startsWith(`<|im_start|>system\n${SYSTEM_PROMPT}<|im_end|>\n<|im_start|>user\nFACTS\n[E1] Payments: Takes the card payment`)).toBe(true)
    expect(chatml).toContain('\n\nQUESTION\nWhy?<|im_end|>')
    expect(chatml.endsWith('<|im_end|>\n<|im_start|>assistant\n')).toBe(true)
    const gemma = chatPrompt('Why?', facts, 'gemma')
    expect(gemma.startsWith(`<start_of_turn>user\n${SYSTEM_PROMPT}\n\nFACTS\n[E1] Payments`)).toBe(true)
    expect(gemma.endsWith('<end_of_turn>\n<start_of_turn>model\n')).toBe(true)
  })
})

describe('the page answer grammar', () => {
  it('allows exactly answer then cites, with cites the schema\'s labels, and the schema\'s length', () => {
    const schema = answerSchema(['E1', 'E2', 'E2', 'E3'])
    const g = answerGrammar(schema)
    expect(g).toContain('root ::= "{" ws "\\"answer\\"" ws ":" ws text ws "," ws "\\"cites\\"" ws ":" ws "[" ws cite (ws "," ws cite){0,3} ws "]" ws "}"')
    expect(g).toContain('cite ::= "\\"E1\\"" | "\\"E2\\"" | "\\"E3\\""')
    expect(g).toContain(`char{1,${schema.properties.answer.maxLength}}`)
    expect(g).toContain('char ::= [^"\\\\\\x00-\\x1f] | "\\\\" ["\\\\nt]')
    expect(g.endsWith('\n')).toBe(true)
  })

  it('takes one cite only when the schema allows one', () => {
    const schema = answerSchema(['E1'])
    schema.properties.cites.maxItems = 1
    expect(answerGrammar(schema)).toContain('cite ws "]"')
    expect(answerGrammar(schema)).not.toContain('{0,')
  })

  it('refuses no labels, or a label that is grammar syntax', () => {
    expect(() => answerGrammar(answerSchema([]))).toThrow(/labels/)
    expect(() => answerGrammar(answerSchema(['E1" | "x']))).toThrow(/labels/)
  })
})
