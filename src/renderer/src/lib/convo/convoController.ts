// The conversation, wired: the state machine plus the things it drives (the mic capture, the voice, the brain, the
// level monitor that hears an interruption). Plain TypeScript with every outside thing passed in as a port, so the
// tests run it on a made-up clock with made-up voices and the hook that mounts it stays thin.
import type { WorldDoc } from '../../../../shared/world/types'
import { createBargeIn, type BargeInDetector, type BargeInOptions } from './bargeIn'
import { CONVO_TIMEOUTS, convoNext, type ConvoEvent, type ConvoPhase } from './convoMachine'
import { createEndOfTurn, DEFAULT_END_OF_TURN, type EndOfTurn } from './endOfTurn'
import { POINT_FIRST, resolveDeictic } from './resolveDeictic'
import type { Voice } from './voiceAdapter'

/** What the brain is given with a question. */
export interface BrainContext {
  /** The selected part ids, from the viewer's selection API. */
  selection: string[]
}
/** The Brain port: BRAIN (the language model package) replaces the implementation; today it is the ask flow. */
export interface Brain {
  /** Answers `question`; resolves with the words to read aloud, rejects when it cannot. */
  answer(question: string, context: BrainContext): Promise<{ text: string }>
  /** Drops the question under way. */
  cancel(): void
}
/** The question's capture: the mic opens on start; stop turns what it heard into text (delivered to `heard`), cancel drops it. */
export interface Capture { start(): void; stop(): void; cancel(): void }
/**
 * Reads the mic's level (0..1) every few tens of milliseconds for as long as a voice conversation is open: the end-of-turn
 * detector reads it while listening and the barge-in detector while the answer is spoken. `onError`: the mic could not open.
 */
export interface LevelMonitor { start(onLevel: (level: number) => void, onError: (message: string) => void): void; stop(): void }

export interface ConvoPorts {
  voice: Voice
  brain: Brain
  capture: Capture
  monitor: LevelMonitor
  /** The viewer's selection, and the world the names come from. */
  selection(): string[]
  doc(): WorldDoc | null | undefined
  now(): number
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(handle: unknown): void
  /** The phase changed. */
  onPhase(phase: ConvoPhase): void
  /** A sentence for the person, in plain words (or null to clear it). */
  onNotice(text: string | null): void
  /** Overrides, for tests. */
  bargeIn?: Partial<BargeInOptions>
}

export interface Convo {
  phase(): ConvoPhase
  /** Begins a conversation: the mic opens and the person is heard. */
  start(): void
  /** The capture's text (null or blank: it heard nothing usable; `quiet`: the reason is already on show). */
  heard(text: string | null, quiet?: boolean): void
  /** A typed question. */
  typed(text: string): void
  /** The hard off switch. */
  stop(): void
  dispose(): void
}

export const DIDNT_CATCH = "I didn't catch that. Tap Talk to try again."
export const ANSWER_FAILED = "Lumopolis couldn't answer that. Try again."
export const MIC_FAILED = "Lumopolis couldn't open the microphone. Check that it is allowed in your system's privacy settings."

export function createConvo(p: ConvoPorts): Convo {
  let phase: ConvoPhase = 'idle'
  /** Moves on with every question, so an answer that comes late (after a stop or a newer question) is dropped. */
  let turn = 0
  let eot: EndOfTurn = createEndOfTurn()
  let gate: BargeInDetector = createBargeIn(p.bargeIn)
  let timer: unknown = null
  /** The question's capture ended and its text has not arrived. */
  let awaitingText = false
  let speaking = false
  /** The conversation began by voice: the level monitor is open and it listens on after each answer. */
  let handsFree = false
  let disposed = false
  const unsub = p.voice.onSpeakingChange((s) => {
    speaking = s
    if (!s) send({ type: 'SPOKEN_DONE', handsFree })
  })

  const clear = (): void => {
    if (timer !== null) p.clearTimer(timer)
    timer = null
  }
  const arm = (ms: number): void => {
    clear()
    if (ms > 0) timer = p.setTimer(() => send({ type: 'TIMEOUT' }), ms)
  }

  /** One level from the monitor: the end of a question while listening, the start of an interruption while speaking. */
  function onLevel(level: number): void {
    if (phase === 'listening') {
      const sig = eot.push(level, p.now())
      if (sig === 'end' || sig === 'too-long') send({ type: 'SPEECH_END' })
      else if (sig === 'no-speech') send({ type: 'TIMEOUT' })
    } else if (phase === 'speaking' && gate.push(level)) {
      send({ type: 'BARGE_IN' })
    }
  }

  /** Applies the event, then the doing that goes with leaving and entering a phase. */
  function send(ev: ConvoEvent): void {
    if (disposed) return
    const prev = phase
    const next = convoNext(prev, ev)
    // A typed question over a running one starts afresh; anything else that changes nothing is nothing.
    if (next === prev && !(prev === 'thinking' && ev.type === 'TYPED')) return
    phase = next
    // Leaving a phase.
    if (prev === 'listening' && next !== 'listening') {
      if (ev.type === 'SPEECH_END') { awaitingText = true; p.capture.stop() } else p.capture.cancel()
    }
    if (prev === 'speaking' && next !== 'speaking' && ev.type !== 'SPOKEN_DONE') p.voice.stop()
    // The question and answer under way are over, or a newer one begins: a late answer is dropped.
    if (next === 'idle' || ev.type === 'BARGE_IN' || ev.type === 'TYPED') {
      if (!(prev === 'thinking' && ev.type === 'ANSWER')) { turn++; p.brain.cancel() }
      awaitingText = false
    }
    // The mic: open for a voice conversation from its start to its end, and for nothing else.
    if (next === 'idle') {
      handsFree = false
      p.monitor.stop()
    } else if (prev === 'idle' && ev.type === 'START') {
      handsFree = true
      p.monitor.start(onLevel, () => { p.onNotice(MIC_FAILED); send({ type: 'STOP' }) })
    }
    // Entering a phase.
    if (next === 'listening') {
      eot = createEndOfTurn({ noSpeechMs: CONVO_TIMEOUTS.listening })
      p.onNotice(null)
      p.capture.start()
      arm(DEFAULT_END_OF_TURN.maxMs + 5000)
    } else {
      arm(CONVO_TIMEOUTS[next])
    }
    if (next === 'speaking') gate = createBargeIn(p.bargeIn)
    p.onPhase(next)
  }

  /** Asks the brain and finishes the turn with what comes back. */
  function ask(question: string): void {
    const r = resolveDeictic(question, p.selection(), p.doc())
    if (r.kind === 'needs-target') { finish(POINT_FIRST, turn); return }
    const mine = ++turn
    p.brain.answer(r.kind === 'resolved' ? r.question : question, { selection: p.selection() }).then(
      (a) => { if (mine === turn && phase === 'thinking') finish(a.text, mine) },
      () => {
        if (mine !== turn || phase !== 'thinking') return
        p.onNotice(ANSWER_FAILED)
        send({ type: 'ANSWER_FAILED' })
      }
    )
  }

  /** The answer is in: read it aloud, or just end the turn when there is nothing to read it with. */
  function finish(text: string, mine: number): void {
    if (mine !== turn || disposed) return
    speaking = false
    p.voice.speak(text)
    const spoken = speaking
    p.onNotice(null)
    send({ type: 'ANSWER', spoken })
  }

  return {
    phase: () => phase,
    start() {
      if (phase === 'idle') send({ type: 'START' })
    },
    heard(text, quiet) {
      if (phase !== 'thinking' || !awaitingText) return
      awaitingText = false
      const t = text?.trim() ?? ''
      if (t === '') {
        if (!quiet) p.onNotice(DIDNT_CATCH)
        send({ type: 'ANSWER_FAILED' })
        return
      }
      ask(t)
    },
    typed(text) {
      const t = text.trim()
      if (t === '') return
      send({ type: 'TYPED' })
      ask(t)
    },
    stop() {
      p.onNotice(null)
      send({ type: 'STOP' })
    },
    dispose() {
      if (disposed) return
      if (phase !== 'idle') send({ type: 'STOP' })
      disposed = true
      clear()
      unsub()
    }
  }
}
