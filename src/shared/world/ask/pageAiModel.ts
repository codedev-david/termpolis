// The model an exported page can carry ("Include on-page AI"): ONE constant, so the model can be swapped by changing
// this file and the weights script (scripts/download-embedding-model.sh) and nothing else. Pure and ES2020: no Node, no
// Electron. The prompt, schema and validator are BRAIN's own (src/shared/brain); only the chat format and the grammar text are the page's (pagePrompt.ts).
//
// Why this one (BRAIN spike, 2026-12-17): SmolLM2-135M-Instruct runs single-threaded in WebAssembly, under file://
// (no SharedArrayBuffer), at 16 to 20 tokens a second with a first word after about 10 seconds. The 360M model would
// need about 300 MB of page for 8 to 9 tokens a second and a 27 second wait, and the spike's real-weights eval found
// the 360M unusable as an answerer. Models of US or EU origin only; SmolLM2 is Hugging Face's (Apache-2.0).
import { BRAIN_MAX_NEW_TOKENS } from '../../brain/config'

export interface PageAiModel {
  /** Short stable name; written in the page's `brain` block. */
  id: string
  /** The name the page shows in its credits. */
  name: string
  /** The Hugging Face repository the weights come from at package time, never at run time. */
  repo: string
  /** The weights file: resources/models/<dir>/<file>. The download script saves it under exactly this name. */
  dir: string
  file: string
  licence: string
  /** The credit lines on the page and in NOTICE. */
  credits: string[]
  /** The prompt format the model was tuned on. */
  format: 'chatml' | 'gemma'
  /** Tokens of context the page loads the model with (the prompt is about 300 tokens, the answer BRAIN_MAX_NEW_TOKENS at most). */
  contextTokens: number
  /** The most tokens one answer may take; the grammar closes the JSON well before this on a normal answer. */
  maxTokens: number
  /** How many retrieved parts one prompt carries (at most 9: the grammar names a part by one digit). */
  maxParts: number
  /** The page stops waiting for one answer after this long and shows the extractive one. */
  timeoutMs: number
  /** The answer time the export dialog states, in seconds (a slow or busy computer, the first word included). */
  answerSeconds: [number, number]
  /** What the weights gzip to: weights barely compress (the spike measured 5 percent). */
  gzipShare: number
}

export const PAGE_AI_MODEL: PageAiModel = {
  id: 'smollm2-135m',
  name: 'SmolLM2-135M-Instruct',
  repo: 'bartowski/SmolLM2-135M-Instruct-GGUF',
  dir: 'page-ai',
  file: 'smollm2-135m-instruct-q8_0.gguf',
  licence: 'Apache-2.0',
  credits: [
    'On-page AI: SmolLM2-135M-Instruct by Hugging Face, Apache-2.0 licence (https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct).',
    'Runs in this page with wllama by Xuan Son Nguyen (MIT licence) on llama.cpp by Georgi Gerganov and contributors (MIT licence).',
  ],
  format: 'chatml',
  contextTokens: 1024,
  maxTokens: BRAIN_MAX_NEW_TOKENS,
  maxParts: 4,
  timeoutMs: 90_000,
  answerSeconds: [10, 30],
  gzipShare: 0.97,
}
