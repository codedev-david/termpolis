// The prompt the small model is given, and the shape of the answer it must give back (package BRAIN). The model only
// PHRASES: the facts come from retrieval (each already carrying its evidence label), and it names the labels it used.
// The JSON schema goes to node-llama-cpp's grammar, so the output cannot be anything else. Pure and ES2020.
import { estimateTokens } from '../world/tokens'
import { BRAIN_MAX_FACT_CHARS, BRAIN_MAX_WORDS, BRAIN_PROMPT_TOKENS } from './config'
import type { Gathered, PartFacts } from './facts'

export const SYSTEM_PROMPT =
  'You answer a question about a software project for someone who does not read code. ' +
  'Use only the FACTS. Reply with JSON: "answer" is one or two short sentences in plain spoken English, under ' +
  `${BRAIN_MAX_WORDS - 10} words, naming parts exactly as the facts name them; "cites" lists the fact labels you used. ` +
  'If the facts do not answer the question, say the map does not say.'

export interface PromptFact { label: string; part: string; text: string }

/** The facts that go in the prompt: cited ones only, in order, the longest cut to a sentence, as many as fit the token budget. */
export function promptFacts(g: Gathered, budget: number = BRAIN_PROMPT_TOKENS): { facts: PromptFact[]; parts: PartFacts[] } {
  const facts: PromptFact[] = []
  const parts: PartFacts[] = []
  let used = 0
  for (const p of g.parts) {
    const taken: PartFacts['facts'] = []
    for (const f of p.facts) {
      if (f.label === null) continue
      const text = cut(f.text)
      const cost = estimateTokens(`[${f.label}] ${p.name}: ${text}\n`)
      if (used + cost > budget) continue
      used += cost
      facts.push({ label: f.label, part: p.name, text })
      taken.push(f)
    }
    if (taken.length > 0) parts.push({ ...p, facts: taken })
  }
  return { facts, parts }
}

/** A fact cut at a sentence end (or a word) so it is at most BRAIN_MAX_FACT_CHARS long. */
export function cut(text: string, max: number = BRAIN_MAX_FACT_CHARS): string {
  if (text.length <= max) return text
  const head = text.slice(0, max)
  const stop = Math.max(head.lastIndexOf('. '), head.lastIndexOf('; '))
  if (stop > max / 2) return head.slice(0, stop + 1)
  const space = head.lastIndexOf(' ')
  const piece = head.slice(0, space > 0 ? space : max).trimEnd()
  return /[.!?]$/.test(piece) ? piece : `${piece}.`
}

/** The user message: the facts, then the question. */
export const userPrompt = (question: string, facts: PromptFact[]): string =>
  `FACTS\n${facts.map((f) => `[${f.label}] ${f.part}: ${f.text}`).join('\n')}\n\nQUESTION\n${question.replace(/\s+/g, ' ').trim()}`

export interface AnswerSchema {
  type: 'object'
  properties: {
    answer: { type: 'string'; maxLength: number }
    cites: { type: 'array'; items: { enum: string[] }; minItems: 1; maxItems: number }
  }
  required: ['answer', 'cites']
}

/** The grammar's schema: the answer's length is bounded and each cite is one of the labels in the prompt (once each: facts that share evidence share a label). */
export const answerSchema = (labels: string[]): AnswerSchema => ({
  type: 'object',
  properties: {
    answer: { type: 'string', maxLength: BRAIN_MAX_WORDS * 7 },
    cites: { type: 'array', items: { enum: labels.filter((l, i) => labels.indexOf(l) === i) }, minItems: 1, maxItems: 4 }
  },
  required: ['answer', 'cites']
})

/** What goes to the model host for one answer. */
export interface PhraseRequest { system: string; user: string; schema: AnswerSchema; maxTokens: number }
