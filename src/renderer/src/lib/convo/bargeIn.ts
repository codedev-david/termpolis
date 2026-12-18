// Barge-in: the person starts talking while the answer is being read, so the reading stops and their words are taken.
// A few speech-like frames in a row, not one: a door slam or the voice's own echo must not stop the answer.
// The latency budget is 150 ms from the first word: `frames` x the level frame, plus the poll.
import { createSpeechGate, type GateOptions } from './speechGate'

/** The longest it may take from the person's first word to the reading being stopped. */
export const BARGE_IN_BUDGET_MS = 150
/** How often the mic's level is read while the answer is spoken. */
export const BARGE_IN_FRAME_MS = 30

export interface BargeInOptions {
  /** Speech-like frames in a row that count as the person talking. */
  frames: number
  gate?: Partial<GateOptions>
}

/**
 * While an answer is read, the speaker's own sound reaches the mic, so the bar is higher than for a question:
 * a louder floor ratio and a higher minimum. (The browser's echo cancellation is on for this capture; a real
 * microphone and speakers are what settle the numbers, which is why they are named here and tested with made-up levels.)
 */
export const DEFAULT_BARGE_IN: Readonly<BargeInOptions> = { frames: 3, gate: { minLevel: 0.45, ratio: 2.5, rise: 0.05, fall: 0.2 } }

export interface BargeInDetector {
  /** One level: true the moment the person is talking over the answer. */
  push(level: number): boolean
}

export function createBargeIn(opts: Partial<BargeInOptions> = {}): BargeInDetector {
  const o = { ...DEFAULT_BARGE_IN, ...opts }
  const gate = createSpeechGate(o.gate)
  let run = 0
  return {
    push(level) {
      run = gate.push(level) ? run + 1 : 0
      return run >= o.frames
    }
  }
}
