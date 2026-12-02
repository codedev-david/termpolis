// Main's fallback for the answer host (TERMQUERY): while no host is ready (starting, between restarts, or given up on
// for good), main runs the host's own model handler itself, so its terminals are still answered (answerHostClient.ts).
//
// Loaded only when first needed: xterm and the models come in by a dynamic import, so a main whose host never dies never
// loads them. Its models write through answerPace.ts with every piece waiting for a round (setPaceYieldAlways), so a
// flood in one terminal holds main's thread for at most one 16K piece at a time, and the user's keys come between.
import { createAnswerHostHandler, type AnswerHostReply } from './answerHost'
import type { AnswerFallbackHandler } from './answerHostClient'
import { setPaceYieldAlways } from './answerPace'

/** The fallback answerHostClient.ts runs in main: the host's handler over in-process models. */
export async function inProcessAnswers(post: (reply: AnswerHostReply) => void): Promise<AnswerFallbackHandler> {
  const { createTerminalAnswerer } = await import('./terminalAnswerer')
  setPaceYieldAlways(true)
  return createAnswerHostHandler(createTerminalAnswerer, post)
}
