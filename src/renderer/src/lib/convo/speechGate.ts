// Tells speech from room noise in a stream of mic levels (0..1, the meter's own sqrt scale). Pure and tiny: the end-of-turn
// detector and the barge-in detector both sit on it. The floor follows the room, only while it is quiet, so a fan or a
// louder room raises the bar and a spoken word does not.

export interface GateOptions {
  /** The level below which nothing counts as speech, whatever the room (the meter's "reliable speech" tick is about 0.28). */
  minLevel: number
  /** Speech is this many times the floor. */
  ratio: number
  /** How fast the floor moves up and down toward a quiet frame, 0..1 per frame. */
  rise: number
  fall: number
}

export const DEFAULT_GATE: Readonly<GateOptions> = { minLevel: 0.3, ratio: 2, rise: 0.02, fall: 0.2 }

export interface SpeechGate {
  /** One level: true when it is speech. */
  push(level: number): boolean
  /** The room's level now. */
  floor(): number
}

export function createSpeechGate(opts: Partial<GateOptions> = {}): SpeechGate {
  const o = { ...DEFAULT_GATE, ...opts }
  let floor = 0.05
  return {
    push(level) {
      const v = level > 0 ? (level > 1 ? 1 : level) : 0
      const speech = v >= Math.max(o.minLevel, floor * o.ratio)
      if (!speech) floor += (v - floor) * (v > floor ? o.rise : o.fall)
      return speech
    },
    floor: () => floor
  }
}
