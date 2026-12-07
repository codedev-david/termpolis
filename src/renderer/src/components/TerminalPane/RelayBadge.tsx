// AUTORELAY (1.63.6): the fresh-session badge. Status only: the relay starts by itself (lib/autoRelay.ts), and the
// badge says where it is, with Not now while it waits or counts down, Go back once the old session was quit, and
// Retry after a failure. With Settings ▸ Token Savings ▸ Automatic fresh session off, it only says why one was due.
import React from 'react'
import type { RelayResume, RelayView } from '../../lib/autoRelay'
import { RELAY_CONTEXT_TOKENS } from '../../../../shared/relayLaunch'

export interface RelayBadgeProps {
  view: RelayView | null
  /** The tokens of context that started it, from main's context trigger; undefined for the offer after a compaction. */
  context: number | undefined
  /** An offer arrived while Automatic fresh session was off. */
  offeredOff: boolean
  onNotNow: () => void
  onRetry: (resume: RelayResume | null) => void
  onGoBack: (resume: RelayResume) => void
  onDismiss: () => void
}

/** What the session is now, in one line, before the badge's state. */
function lead(context: number | undefined): string {
  return context === undefined ? 'Compacted.' : `Long session: ${kTokens(context)} tokens of context.`
}

/** 154,999 → "154k": whole thousands, never rounded up past what the session holds. */
function kTokens(n: number): string {
  return `${Math.floor(n / 1000)}k`
}

/** The badge's text for a relay state. */
export function relayBadgeText(view: RelayView, context: number | undefined): string {
  switch (view.phase) {
    case 'not-ready': return `No automatic fresh session. ${view.reason}`
    case 'waiting': return `${lead(context)} Fresh session ${view.why}.`
    case 'countdown': return `${lead(context)} Fresh session in ${view.secondsLeft} s.`
    case 'writing': return 'Writing the handoff note in the background…'
    case 'switching': return `Starting the fresh session from ${view.id}…`
    case 'verifying': return view.question
      ? 'Claude Code is asking something in the new session. Answer it and the handoff continues.'
      : `Checking the fresh session picked up ${view.id}…`
    case 'done': return `Fresh session started from handoff ${view.resume.id}.`
    case 'failed': return view.reason
    case 'going-back': return view.waiting ? 'Waiting for the old session to start…' : 'Going back to the old session…'
    case 'back': return 'Back on the old session.'
  }
}

const BUTTON = 'px-1 rounded bg-[#0e639c] hover:bg-[#1177bb] text-white'

export function RelayBadge({ view, context, offeredOff, onNotNow, onRetry, onGoBack, onDismiss }: RelayBadgeProps): React.ReactElement | null {
  if (!view && !offeredOff) return null
  const text = view
    ? relayBadgeText(view, context)
    : `${lead(context)} Automatic fresh session is off (Settings ▸ Token Savings).`
  const phase = view?.phase
  const failed = view?.phase === 'failed' ? view : null
  const resume = view?.phase === 'done' ? view.resume : failed?.resume ?? null
  const notNow = phase === 'waiting' || phase === 'countdown' || phase === 'writing'
  const closable = !view || phase === 'not-ready' || phase === 'done' || phase === 'failed' || phase === 'back'
  const tone = failed || phase === 'not-ready' ? 'border-[#c0392b]' : 'border-[#1177bb]'
  return (
    <span
      data-testid="model-relay-chip"
      data-phase={phase ?? 'off'}
      role="status"
      className={`flex items-center gap-1 text-[10px] font-medium text-[#e0e0e0] bg-[#2d2d2d]/90 border ${tone} rounded px-1.5 py-0.5 max-w-[42rem]`}
      title={`Termpolis starts a fresh Claude session from a handoff note once this one holds ${kTokens(RELAY_CONTEXT_TOKENS)} tokens of context or has just compacted, at a moment when nothing is running and you aren't typing. Typing never stops your work: it waits until you step away. Not now stops it.`}
    >
      <span data-testid="model-relay-text" className="truncate">{text}</span>
      {notNow && (
        <button type="button" data-testid="model-relay-notnow" className={BUTTON} onClick={(e) => { e.stopPropagation(); onNotNow() }}>
          Not now
        </button>
      )}
      {failed && failed.from === 'relay' && (
        <button type="button" data-testid="model-relay-retry" className={BUTTON} onClick={(e) => { e.stopPropagation(); onRetry(failed.resume) }}>
          Retry
        </button>
      )}
      {resume && (
        <button type="button" data-testid="model-relay-goback" className={BUTTON} title={`Quit the fresh session and resume the old one (${resume.oldSessionId}).`} onClick={(e) => { e.stopPropagation(); onGoBack(resume) }}>
          Go back
        </button>
      )}
      {closable && (
        <button type="button" data-testid="model-relay-dismiss" aria-label="Close" className="px-1 rounded hover:bg-[#3c3c3c] text-[#9ca3af]" onClick={(e) => { e.stopPropagation(); onDismiss() }}>
          <i className="fa-solid fa-xmark text-[9px]"></i>
        </button>
      )}
    </span>
  )
}
