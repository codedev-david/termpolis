// Main's fallback for the answer host (TERMQUERY): while no host is ready (starting, between restarts, or given up on
// for good), main runs the host's own model handler itself, so its terminals are still answered (answerHostClient.ts).
//
// Its code is loaded with main, at start-up, not when first needed: the first need is often a terminal being opened
// (on Windows the host starts with the first terminal that has no pty host, and that terminal's open reaches the
// fallback before the host says ready), and loading a module reads files with sync calls on main's thread, which no
// terminal open may do (mainThreadHotPaths.test.ts (f)). Nothing is made until it is needed: no model and no xterm
// Terminal until the fallback has a terminal to answer. Its models write through answerPace.ts with every piece
// waiting for a round (setPaceYieldAlways), so a flood in one terminal holds main's thread for at most one 16K piece
// at a time, and the user's keys come between.
import { createAnswerHostHandler, type AnswerHostReply } from './answerHost'
import type { AnswerFallbackHandler } from './answerHostClient'
import { setPaceYieldAlways } from './answerPace'
import { createTerminalAnswerer } from './terminalAnswerer'

/** The fallback answerHostClient.ts runs in main: the host's handler over in-process models. */
export function inProcessAnswers(post: (reply: AnswerHostReply) => void): AnswerFallbackHandler {
  setPaceYieldAlways(true)
  return createAnswerHostHandler(createTerminalAnswerer, post)
}
