import { switchEnabled, SWITCH_ECHO_NUDGE } from './paneSwitches'
import { isUserInput } from './writeScheduler'
import { exposesEchoNudgeProbe } from './testAgents'

/**
 * The keystroke echo's one synchronous parse (MACTYPE).
 *
 * xterm 5.5.0 parses a write at once only when it is the first write after user input: typing sets a one-shot flag in
 * its write buffer (WriteBuffer._didUserInput, through CoreService.onUserInput), and the next write spends it. Every
 * other write waits behind setTimeout, and Blink holds that timer, with the other deferrable tasks, until the next
 * frame. On a Mac whose frames take 100-250 ms (a slow GPU raster), that is where a typed key's echo waited: when the
 * echo of key 1 arrives after key 2 went down, echo 1 spends the flag key 2 set, and echo 2 waits for the frame.
 *
 * The nudge gives each real key back its one synchronous parse: a key that went in earns one credit, and the next
 * small live-output write within 250 ms of it spends the credit by setting xterm's flag again. Nothing else changes:
 * a big chunk, a write long after the last key, or a second write for the same key goes xterm's normal way.
 *
 * Only a REAL key earns a credit. TerminalPane calls keyDown() from the last line of its key handler, the one point
 * where a keydown is handed to xterm as typing; paste chords, voice, macros and the relaunch hold return before it.
 * The next onData must then pass isUserInput() (a terminal reply never does). Paste reaches onData through
 * term.paste with no keydown in front of it; voice, agent submit and account-switch typing write to the pty over IPC
 * and never reach xterm at all; e.isTrusted rejects a synthetic event.
 *
 * The hook is xterm's private WriteBuffer.handleUserInput, read here and nowhere else. It is looked up at each use; if
 * it is missing (an xterm upgrade moved it) or throws, the nudge does nothing and the write goes the normal way. The
 * three outcomes are counted apart: calls (the hook ran), missing (no hook, so no call) and failed (the hook threw),
 * so neither a moved hook nor a changed one can pass as a call. The unit tests call it on the installed xterm, so an
 * upgrade that moves it fails CI. localStorage 'termpolis.echoNudge' = '0' turns the nudge off, read at each write.
 * Under the e2e flag TERMPOLIS_TEST_ECHO_NUDGE_PROBE the counts are readable on window (see exposeCounters).
 */

/** The biggest chunk the nudge parses at once: a key's echo, a prompt redraw, not a burst of output. */
export const NUDGE_MAX_CHARS = 256

/** How long after a key its credit lasts, and how long after a keydown its data may come. */
export const NUDGE_WINDOW_MS = 250

/** Keys that send nothing by themselves: they earn no credit. */
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock'])

export interface EchoNudgeOptions {
  /** Clock in ms. Default: performance.now. */
  now?: () => number
  /** Is this keydown a real key? Default: e.isTrusted (jsdom events are never trusted, so tests pass their own). */
  isTrusted?: (e: KeyboardEvent) => boolean
  /** Is the nudge on? Read at each write. Default: the termpolis.echoNudge switch. */
  enabled?: () => boolean
}

export interface EchoNudge {
  /** A keydown that TerminalPane's key handler hands to xterm as typing. */
  keyDown: (e: KeyboardEvent) => void
  /** What xterm sent to the pty (term.onData). */
  data: (data: string) => void
  /** A live-output chunk is about to be handed to term.write. */
  beforeWrite: (chunk: string) => void
  /** How many times this nudge has set xterm's flag (the hook ran). */
  readonly calls: number
  /** How many credits found no hook to call (an xterm without WriteBuffer.handleUserInput). */
  readonly missing: number
  /** How many times the hook threw. */
  readonly failed: number
}

/** Every nudge in this renderer, by outcome. */
export interface EchoNudgeOutcomes {
  calls: number
  missing: number
  failed: number
}

const totals: EchoNudgeOutcomes = { calls: 0, missing: 0, failed: 0 }

/**
 * E2E only (TERMPOLIS_TEST_ECHO_NUDGE_PROBE=1, ferried by the preload like the world probe): the nudges set in this
 * renderer as window.__termpolis_echo_nudge(), and all three outcomes as window.__termpolis_echo_nudge_outcomes().
 * A normal run never puts either on window.
 */
function exposeCounters(): void {
  const w = window as unknown as {
    __termpolis_echo_nudge?: () => number
    __termpolis_echo_nudge_outcomes?: () => EchoNudgeOutcomes
  }
  w.__termpolis_echo_nudge = () => totals.calls
  w.__termpolis_echo_nudge_outcomes = () => ({ calls: totals.calls, missing: totals.missing, failed: totals.failed })
}

/** xterm's "the next write is user input" hook, bound to its write buffer, or null when it is not there. */
export function readUserInputHook(term: unknown): (() => void) | null {
  try {
    const buffer = (term as { _core?: { _writeBuffer?: { handleUserInput?: unknown } } } | null | undefined)?._core?._writeBuffer
    const hook = buffer?.handleUserInput
    return typeof hook === 'function' ? () => { hook.call(buffer) } : null
  } catch {
    return null
  }
}

export function createEchoNudge(term: unknown, opts: EchoNudgeOptions = {}): EchoNudge {
  const now = opts.now ?? (() => performance.now())
  const trusted = opts.isTrusted ?? ((e: KeyboardEvent) => e.isTrusted)
  const enabled = opts.enabled ?? (() => switchEnabled(SWITCH_ECHO_NUDGE))
  let armedAt = Number.NEGATIVE_INFINITY
  let lastKeyAt = Number.NEGATIVE_INFINITY
  let credits = 0
  const mine: EchoNudgeOutcomes = { calls: 0, missing: 0, failed: 0 }
  const count = (k: keyof EchoNudgeOutcomes): void => {
    mine[k]++
    totals[k]++
  }
  if (exposesEchoNudgeProbe()) exposeCounters()
  return {
    keyDown: (e) => {
      if (e.type !== 'keydown' || MODIFIER_KEYS.has(e.key) || !trusted(e)) return
      armedAt = now()
    },
    data: (data) => {
      const t = now()
      if (t - armedAt > NUDGE_WINDOW_MS || !isUserInput(data)) return
      armedAt = Number.NEGATIVE_INFINITY // one keydown, one credit
      credits = t - lastKeyAt > NUDGE_WINDOW_MS ? 1 : credits + 1 // credits older than the window are gone
      lastKeyAt = t
    },
    beforeWrite: (chunk) => {
      if (credits === 0) return
      // A credit older than the window is spent by nobody: the next key starts the count again (data above).
      if (now() - lastKeyAt > NUDGE_WINDOW_MS) return
      if (chunk.length > NUDGE_MAX_CHARS || !enabled()) return
      credits--
      const hook = readUserInputHook(term)
      if (!hook) {
        count('missing')
        return
      }
      try {
        hook()
      } catch {
        count('failed') // the write goes xterm's normal way
        return
      }
      count('calls')
    },
    get calls() {
      return mine.calls
    },
    get missing() {
      return mine.missing
    },
    get failed() {
      return mine.failed
    },
  }
}
