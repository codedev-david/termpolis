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
  // DIAG pdiag3 (never lands): INERT, the fallback's models get nothing and parse nothing; a constant stub writes the
  // outage spec's 7-byte CPR reply (ESC[2;<col>R after ESC[2;<col>H ESC[6n) when the data that asks reaches it.
  if (process.env.TERMPOLIS_TQ_INERT === '1') {
    const g = globalThis as unknown as { __tqInert?: { answers: number; items: number; chars: number; snaps: number } }
    const st = g.__tqInert || (g.__tqInert = { answers: 0, items: 0, chars: 0, snaps: 0 })
    const carry = new Map<number, string>()
    return {
      handle(m) {
        if (m.kind === 'data') {
          for (const [key, d] of m.items) {
            st.items++
            st.chars += d.length
            const t = (carry.get(key) || '') + d
            const re = /\[2;(\d+)H\[6n/g
            let x: RegExpExecArray | null
            while ((x = re.exec(t))) {
              if (x.index + x[0].length <= (carry.get(key) || '').length) continue
              st.answers++
              post({ kind: 'answer', key, data: `[2;${x[1]}R` })
            }
            carry.set(key, t.slice(-24))
          }
        } else if (m.kind === 'snapshot') {
          st.snaps++
          post({ kind: 'snapshot', key: m.key, mark: m.mark, snap: null })
        } else if (m.kind === 'close') carry.delete(m.key)
      },
      flushed: () => Promise.resolve(),
    }
  }
  setPaceYieldAlways(true)
  return createAnswerHostHandler(createTerminalAnswerer, post)
}
