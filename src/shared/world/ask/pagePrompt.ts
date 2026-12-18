// What the exported page adds to BRAIN's answer pieces (src/shared/brain). BRAIN's SYSTEM_PROMPT, userPrompt, promptFacts,
// answerSchema and validateAnswer are used as they are: the page has the Ask entries (not the whole world), so it builds
// the same labelled facts from them, one fact per part, labelled E1, E2 ... in the order the search ranked them. Only two
// things are the page's own: the model's chat format (the app's host applies the template itself; wllama is given text)
// and the GBNF grammar (node-llama-cpp takes BRAIN's JSON schema; wllama takes llama.cpp's grammar text), written from
// that same schema so the two stay one source of truth. Pure and ES2020: no Node, no Electron.
import { SYSTEM_PROMPT, userPrompt, type AnswerSchema, type PromptFact } from '../../brain/prompt'
import type { PageAiModel } from './pageAiModel'

/** The whole prompt in the model's own chat format, ending where the model's answer begins. */
export function chatPrompt(question: string, facts: PromptFact[], format: PageAiModel['format']): string {
  const user = userPrompt(question, facts)
  if (format === 'chatml') return `<|im_start|>system\n${SYSTEM_PROMPT}<|im_end|>\n<|im_start|>user\n${user}<|im_end|>\n<|im_start|>assistant\n`
  return `<start_of_turn>user\n${SYSTEM_PROMPT}\n\n${user}<end_of_turn>\n<start_of_turn>model\n`
}

/** A label the grammar can name: letters, digits and underscores only, so nothing in it is grammar syntax. */
const LABEL = /^[A-Za-z0-9_]+$/

/**
 * The GBNF grammar (llama.cpp's) for BRAIN's answer schema: exactly the keys answer then cites, an answer of 1 to
 * `maxLength` characters with no raw quote, backslash or line break (only \" \\ \n \t escapes), and one to `maxItems`
 * cites, each one of the schema's labels. Nothing else can be generated, so the JSON always parses; whether it is TRUE
 * is the validator's job.
 */
export function answerGrammar(schema: AnswerSchema): string {
  const { answer, cites } = schema.properties
  const labels = cites.items.enum
  if (labels.length === 0 || labels.some((l) => !LABEL.test(l))) throw new Error('answerGrammar: the labels must be one or more words of letters and digits')
  const more = cites.maxItems > 1 ? ` (ws "," ws cite){0,${cites.maxItems - 1}}` : ''
  return [
    `root ::= "{" ws "\\"answer\\"" ws ":" ws text ws "," ws "\\"cites\\"" ws ":" ws "[" ws cite${more} ws "]" ws "}"`,
    `text ::= "\\"" char{1,${answer.maxLength}} "\\""`,
    'char ::= [^"\\\\\\x00-\\x1f] | "\\\\" ["\\\\nt]',
    `cite ::= ${labels.map((l) => `"\\"${l}\\""`).join(' | ')}`,
    'ws ::= [ ]?',
    '',
  ].join('\n')
}
