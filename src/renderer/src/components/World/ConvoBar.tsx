// What the conversation looks like: one pill that says which state it is in (Listening, Thinking it over, Speaking), a
// Stop button that is always there while it runs, the light that says the microphone is open for "Hey Lumo", and a short
// sentence when something did not work. The words are the plain ones in lib/convo/convoMachine.
import { CONVO_LABELS, micOpenIn, type ConvoPhase } from '../../lib/convo/convoMachine'

export interface ConvoBarProps {
  phase: ConvoPhase
  /** A sentence for the person (null: none). */
  notice: string | null
  /** The microphone is open for "Hey Lumo" and nothing else is going on. */
  wakeListening: boolean
  onStop: () => void
}

export const WAKE_LIGHT_LABEL = 'Listening for Hey Lumo'

export function ConvoBar({ phase, notice, wakeListening, onStop }: ConvoBarProps): JSX.Element | null {
  const running = phase !== 'idle'
  if (!running && !wakeListening && !notice) return null
  return (
    <div className="flex flex-col items-center gap-1 max-w-full" data-testid="convo-bar">
      {running && (
        <div className="flex items-center gap-2 rounded-full border border-[#3c3c3c] bg-[#252526] px-3 py-1 text-xs text-[#d4d4d4]" data-testid="convo-state" data-phase={phase}>
          <span
            aria-hidden="true"
            className={`inline-block h-2 w-2 rounded-full ${micOpenIn(phase) ? 'bg-[#f14c4c]' : 'bg-[#9ca3af]'} ${phase === 'listening' ? 'motion-safe:animate-pulse' : ''}`}
          />
          <span>{CONVO_LABELS[phase]}</span>
          <button
            type="button"
            aria-label="Stop the conversation"
            onClick={onStop}
            className="ml-1 rounded border border-[#3c3c3c] px-1.5 py-0.5 hover:bg-[#2a2d2e]"
          >
            Stop
          </button>
        </div>
      )}
      {!running && wakeListening && (
        <div className="flex items-center gap-2 rounded-full border border-[#3c3c3c] bg-[#252526] px-3 py-1 text-xs text-[#9ca3af]" data-testid="wake-light">
          <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full bg-[#f14c4c]" />
          <span>{WAKE_LIGHT_LABEL}</span>
        </div>
      )}
      <p role="status" aria-live="polite" className="sr-only" data-testid="convo-status">
        {running ? CONVO_LABELS[phase] : wakeListening ? WAKE_LIGHT_LABEL : ''}
      </p>
      {notice && <p className="max-w-full text-center text-xs text-[#9ca3af]" data-testid="convo-notice">{notice}</p>}
    </div>
  )
}
