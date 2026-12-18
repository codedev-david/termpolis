// The conversation's state machine (Lumopolis, "Hey Lumo"): idle -> listening -> thinking -> speaking -> listening
// again. Pure: a state and an event give the next state, nothing else, so every move can be listed in a test.
//
// idle       nothing is open: the mic is closed.
// listening  the mic is open and a question is being heard (or waited for).
// thinking   the question is being turned into words and answered.
// speaking   the answer is being read aloud; the mic is open for an interruption (barge-in).
//
// After an answer that was read aloud a conversation that began by voice listens again (hands-free); it goes back to idle
// when nobody speaks for a while, on the off switch, or on any failure. An answer that is only shown (nothing read) ends it,
// and so does a typed question's answer: typing never opens the mic.

export type ConvoPhase = 'idle' | 'listening' | 'thinking' | 'speaking'

export type ConvoEvent =
  /** The person began a conversation: a tap on Talk or the wake word. */
  | { type: 'START' }
  /** A question was typed and sent. */
  | { type: 'TYPED' }
  /** The end-of-turn detector heard the person stop: the question goes to be transcribed and answered. */
  | { type: 'SPEECH_END' }
  /** The answer arrived. `spoken`: it is being read aloud (false: shown only, or no voice here). */
  | { type: 'ANSWER'; spoken: boolean }
  /** The question or its answer failed. */
  | { type: 'ANSWER_FAILED' }
  /** The reading ended by itself. `handsFree`: the mic is open (the conversation began by voice), so it listens on. */
  | { type: 'SPOKEN_DONE'; handsFree: boolean }
  /** The person began to talk over the reading (or while it was thinking). */
  | { type: 'BARGE_IN' }
  /** A wait ran out: nothing was said, or an answer took too long. */
  | { type: 'TIMEOUT' }
  /** The hard off switch, Esc, the world closing, the app hidden or locked. */
  | { type: 'STOP' }

export const CONVO_PHASES: readonly ConvoPhase[] = ['idle', 'listening', 'thinking', 'speaking']
export const CONVO_EVENT_TYPES: readonly ConvoEvent['type'][] = ['START', 'TYPED', 'SPEECH_END', 'ANSWER', 'ANSWER_FAILED', 'SPOKEN_DONE', 'BARGE_IN', 'TIMEOUT', 'STOP']

/** The next phase, or the same one when the event means nothing in it. */
export function convoNext(phase: ConvoPhase, ev: ConvoEvent): ConvoPhase {
  if (ev.type === 'STOP') return 'idle'
  switch (phase) {
    case 'idle':
      if (ev.type === 'START') return 'listening'
      if (ev.type === 'TYPED') return 'thinking'
      return phase
    case 'listening':
      if (ev.type === 'SPEECH_END' || ev.type === 'TYPED') return 'thinking'
      if (ev.type === 'TIMEOUT') return 'idle'
      return phase
    case 'thinking':
      if (ev.type === 'ANSWER') return ev.spoken ? 'speaking' : 'idle'
      if (ev.type === 'ANSWER_FAILED' || ev.type === 'TIMEOUT') return 'idle'
      // Talking over the wait: the old question is dropped and the new one is heard.
      if (ev.type === 'BARGE_IN') return 'listening'
      if (ev.type === 'TYPED') return 'thinking'
      return phase
    case 'speaking':
      if (ev.type === 'SPOKEN_DONE') return ev.handsFree ? 'listening' : 'idle'
      if (ev.type === 'BARGE_IN') return 'listening'
      if (ev.type === 'TYPED') return 'thinking'
      if (ev.type === 'TIMEOUT' || ev.type === 'ANSWER_FAILED') return 'idle'
      return phase
  }
}

/** How long each wait may last (ms) before the conversation closes by itself; idle waits for nothing. */
export const CONVO_TIMEOUTS: Readonly<Record<ConvoPhase, number>> = {
  idle: 0,
  /** Nothing said after the mic opened, or after an answer: the conversation is over. */
  listening: 8000,
  /** Transcribing and answering: the longest an answer is waited for. */
  thinking: 120000,
  /** A reading never runs past this (the voice adapter has its own per-piece watchdog). */
  speaking: 300000
}

/** What the person sees and a screen reader hears for each phase, in the product's plain voice. */
export const CONVO_LABELS: Readonly<Record<ConvoPhase, string>> = {
  idle: '',
  listening: 'Listening',
  thinking: 'Thinking it over',
  speaking: 'Speaking. Talk to interrupt.'
}

/** Whether the microphone is open in this phase (the visible indicator follows it). */
export const micOpenIn = (phase: ConvoPhase): boolean => phase === 'listening' || phase === 'speaking'
