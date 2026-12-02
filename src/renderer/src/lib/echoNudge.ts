/**
 * MACTYPE red commit: the echo nudge's interface with no behaviour yet, so the red test in
 * tests/renderer/echoNudge.test.ts fails on what it asserts (the second key's echo waits for a timer), not on
 * a missing import. The next commit fills it in.
 */

export interface EchoNudgeOptions {
  /** Clock in ms. Default: performance.now. */
  now?: () => number
  /** Is this keydown a real key? Default: e.isTrusted (jsdom events are never trusted, so tests pass their own). */
  isTrusted?: (e: KeyboardEvent) => boolean
  /** Is the nudge on? Read at each use. Default: the termpolis.echoNudge switch. */
  enabled?: () => boolean
}

export interface EchoNudge {
  /** A keydown that TerminalPane's key handler hands to xterm as typing. */
  keyDown: (e: KeyboardEvent) => void
  /** What xterm sent to the pty (term.onData). */
  data: (data: string) => void
  /** A live-output chunk is about to be handed to term.write. */
  beforeWrite: (chunk: string) => void
  /** How many times the nudge has re-armed xterm (the gate's counter). */
  readonly fired: number
}

export function createEchoNudge(_term: unknown, _opts: EchoNudgeOptions = {}): EchoNudge {
  return { keyDown: () => undefined, data: () => undefined, beforeWrite: () => undefined, fired: 0 }
}
