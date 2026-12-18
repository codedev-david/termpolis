// The conversation, mounted: builds the controller once, hands it the outside things as ports (read at each call, so they
// follow the latest render) and shows its phase and notice. Everything that decides anything is in lib/convo.
import { useEffect, useRef, useState } from 'react'
import type { WorldDoc } from '../../../shared/world/types'
import { createConvo, type Brain, type Capture, type Convo } from '../lib/convo/convoController'
import type { ConvoPhase } from '../lib/convo/convoMachine'
import { createLevelMonitor } from '../lib/convo/levelMonitor'
import { createSpeechVoice } from '../lib/convo/voiceAdapter'
import { naturalVoice } from '../lib/voice/naturalVoice'

export interface ConvoWiring {
  brain: Brain
  capture: Capture
  selection(): string[]
  doc(): WorldDoc | null | undefined
}

export interface UseConvo {
  phase: ConvoPhase
  notice: string | null
  /** Begins a voice conversation (Talk, or "Hey Lumo"). */
  start(): void
  /** The hard off switch. */
  stop(): void
  /** A question typed during a conversation. */
  typed(text: string): void
  /** What the question's capture heard (null: nothing usable). */
  heard(text: string | null, quiet?: boolean): void
  /** The phase now, for handlers that must not wait for a render. */
  now(): ConvoPhase
}

export function useConvo(wiring: ConvoWiring): UseConvo {
  const w = useRef(wiring)
  w.current = wiring
  const [phase, setPhase] = useState<ConvoPhase>('idle')
  const [notice, setNotice] = useState<string | null>(null)
  const convo = useRef<Convo | null>(null)
  if (convo.current === null) {
    convo.current = createConvo({
      voice: createSpeechVoice(undefined, naturalVoice),
      monitor: createLevelMonitor(),
      brain: { answer: (q, c) => w.current.brain.answer(q, c), cancel: () => w.current.brain.cancel() },
      capture: { start: () => w.current.capture.start(), stop: () => w.current.capture.stop(), cancel: () => w.current.capture.cancel() },
      selection: () => w.current.selection(),
      doc: () => w.current.doc(),
      now: () => performance.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      onPhase: setPhase,
      onNotice: setNotice,
    })
  }
  const c = convo.current
  // Unmount ends the conversation (the microphone and the reading both stop). A development double-mount runs this
  // cleanup once too, so it only stops: the controller itself stays usable.
  useEffect(() => () => c.stop(), [c])
  return {
    phase, notice,
    start: () => c.start(),
    stop: () => c.stop(),
    typed: (t) => c.typed(t),
    heard: (t, q) => c.heard(t, q),
    now: () => c.phase(),
  }
}
