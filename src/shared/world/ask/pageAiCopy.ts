// The words the export dialog uses for "Include on-page AI": what it adds to the page and how long an answer takes,
// stated before the person chooses (David 2026-12-17). Plain, no blame. Pure and ES2020: the dialog and the tests use
// the same functions, so the numbers on screen are the numbers the export works from.
import { base64Length } from './pageAiBlocks'
import type { PageAiModel } from './pageAiModel'

/** The checkbox's label. */
export const AI_OPTION_LABEL = 'Include on-page AI'
/** What the option does, under the label. */
export const AI_OPTION_HINT = 'The page can word its own answers, with no internet. It works at once with search while the AI loads.'
/** Why the option can't be chosen: this copy of Termpolis doesn't carry the model. */
export const AI_UNAVAILABLE = "The on-page AI isn't installed with this copy of Termpolis, so this export can't include it."
/** The export could not make the page the size browsers open. */
export const AI_TOO_BIG = "The on-page AI would make this page too big for a browser to open, so the export didn't include it."

/** A size in megabytes as the dialog says it: to the nearest 5 from 50 up, to the nearest whole below. */
export function aiMb(bytes: number): number {
  const mb = bytes / (1024 * 1024)
  return mb >= 50 ? Math.round(mb / 5) * 5 : Math.max(1, Math.round(mb))
}

/**
 * What the AI adds to the page, in bytes: the weights (gzip leaves barely a twentieth off; base64 adds a third) and
 * the fixed part, the runtime, its wasm and the block frames, `fixedBytes`.
 */
export function aiExtraBytes(modelBytes: number, model: Pick<PageAiModel, 'gzipShare'>, fixedBytes: number): number {
  return base64Length(Math.ceil(modelBytes * model.gzipShare)) + fixedBytes
}

/** The dialog's row: "Adds about 195 MB. The page answers in 10 to 30 seconds." */
export function aiDialogLine(extraBytes: number, model: Pick<PageAiModel, 'answerSeconds'>): string {
  const [low, high] = model.answerSeconds
  return `Adds about ${aiMb(extraBytes)} MB. The page answers in ${low} to ${high} seconds.`
}
