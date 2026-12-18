// The answering model Termpolis ships, and every limit the brain keeps (package BRAIN). One place: swapping the
// model is a change to scripts/brain-model.json (the download script reads it) and to MODEL here (a test keeps the
// two equal). Pure and ES2020: the renderer reads the credit line from here too.

/** The model file: where it sits under resources/models, what it is, and the checks the build makes on it. */
export interface BrainModel {
  /** The folder under resources/models. */
  dir: string
  /** The GGUF file in that folder. */
  file: string
  /** The Hugging Face repository the build fetches it from (never fetched at run time). */
  repo: string
  /** The repository commit the build fetches (pinned), or '' until it is pinned. */
  revision: string
  /** The file's SHA-256 (lower-case hex), or '' until it is pinned. The build refuses a file that does not match one that is set. */
  sha256: string
  /** About how big the file is, and the range a good copy falls in. */
  bytes: number
  minBytes: number
  maxBytes: number
  license: string
  /** The credit line (also in NOTICE and Settings, Lumopolis). */
  credit: string
}

export const MODEL: BrainModel = {
  dir: 'smollm2-360m-instruct',
  file: 'smollm2-360m-instruct-q8_0.gguf',
  repo: 'HuggingFaceTB/SmolLM2-360M-Instruct-GGUF',
  revision: '593b5a2e04c8f3e4ee880263f93e0bd2901ad47f',
  sha256: '48ab3034d0dd401fbc721eb1df3217902fee7dab9078992d66431f09b7750201',
  bytes: 386_404_992,
  minBytes: 370_000_000,
  maxBytes: 400_000_000,
  license: 'Apache-2.0',
  credit: 'Answers on this computer: SmolLM2-360M-Instruct by Hugging Face (Apache licence 2.0), run with llama.cpp (MIT licence) through node-llama-cpp (MIT licence).'
}

/** The credit line shown in Settings, Lumopolis. */
export const BRAIN_CREDIT = MODEL.credit

/** The CPU threads the model uses. Fixed: node-llama-cpp's own default (16 on the test laptop) ran 0.5 to 6 tokens a second on a hybrid CPU. */
export const BRAIN_THREADS = 4
/** The model's context window in tokens: the prompt (under BRAIN_PROMPT_TOKENS) and the answer fit with room to spare. */
export const BRAIN_CONTEXT = 1024
/** The most estimated tokens the retrieved facts take in the prompt. */
export const BRAIN_PROMPT_TOKENS = 450
/** The most tokens the model writes for one answer. */
export const BRAIN_MAX_NEW_TOKENS = 110
/** The longest answer, in words, the validator accepts. */
export const BRAIN_MAX_WORDS = 60
/** The most parts whose facts go into the prompt. */
export const BRAIN_MAX_PARTS = 4
/** The longest one fact is in the prompt, in characters. */
export const BRAIN_MAX_FACT_CHARS = 220
/** How long one phrasing may take before the extractive answer is used instead. */
export const BRAIN_ANSWER_TIMEOUT_MS = 20_000
/** How long the model may take to load. */
export const BRAIN_START_TIMEOUT_MS = 60_000
/** The model is let go this long after its last use (also when the world closes, and when the app quits). */
export const BRAIN_IDLE_MS = 120_000
/** After this many failed starts in a row the model is not started again this run. */
export const BRAIN_MAX_START_FAILURES = 3
