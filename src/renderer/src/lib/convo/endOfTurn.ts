// End-of-turn: decides, from the mic's levels alone, that the person has finished a question, so nothing has to be pressed.
// Pure: it is told the time with each level, so tests run it on a made-up clock.
import { createSpeechGate, type GateOptions } from './speechGate'

export type TurnSignal = 'none' | 'end' | 'no-speech' | 'too-long'

export interface EndOfTurnOptions {
  /** Quiet this long after speech ends the turn. */
  silenceMs: number
  /** Speech must add up to this long before it counts (a click or a cough is not a question). */
  minSpeechMs: number
  /** Nothing said for this long after the mic opened: give up. */
  noSpeechMs: number
  /** A turn never runs longer than this. */
  maxMs: number
  gate?: Partial<GateOptions>
}

export const DEFAULT_END_OF_TURN: Readonly<Omit<EndOfTurnOptions, 'gate'>> = { silenceMs: 900, minSpeechMs: 250, noSpeechMs: 8000, maxMs: 60000 }

export interface EndOfTurn {
  /** One level at time `now` (ms). A terminal signal comes once; after it every call answers 'none'. */
  push(level: number, now: number): TurnSignal
  /** Whether enough speech was heard to count. */
  heardSpeech(): boolean
}

export function createEndOfTurn(opts: Partial<EndOfTurnOptions> = {}): EndOfTurn {
  const o = { ...DEFAULT_END_OF_TURN, ...opts }
  const gate = createSpeechGate(o.gate)
  let startedAt = -1
  let last = -1
  let speechMs = 0
  let lastSpeechAt = -1
  let done = false
  return {
    push(level, now) {
      if (done) return 'none'
      if (startedAt < 0) { startedAt = now; last = now }
      const dt = Math.max(0, now - last)
      last = now
      if (gate.push(level)) {
        speechMs += dt
        lastSpeechAt = now
      }
      const spoke = speechMs >= o.minSpeechMs
      let sig: TurnSignal = 'none'
      if (now - startedAt >= o.maxMs) sig = spoke ? 'too-long' : 'no-speech'
      else if (spoke && now - lastSpeechAt >= o.silenceMs) sig = 'end'
      else if (!spoke && now - startedAt >= o.noSpeechMs) sig = 'no-speech'
      if (sig !== 'none') done = true
      return sig
    },
    heardSpeech: () => speechMs >= o.minSpeechMs
  }
}
