// Messages between main and the brain host (a utilityProcess that runs the small language model), and what the window
// is told about it. The host only phrases: it is given the question and the facts main chose, and answers with JSON.

import type { AnswerCount } from './answer'

/** Where the brain is: `off` not started, `starting` loading the model, `ready`, `unavailable` (no model in this copy, or it broke). */
export type BrainState = 'off' | 'starting' | 'ready' | 'unavailable'

export interface BrainInit { type: 'init'; modelPath: string; threads: number; contextSize: number }
export interface BrainPhrase {
  type: 'phrase'
  id: number
  system: string
  user: string
  /** A JSON schema the reply must fit (the host turns it into a grammar, so the model cannot write anything else). */
  schema: unknown
  maxTokens: number
}
export interface BrainCancel { type: 'cancel'; id?: number }
export type BrainHostIn = BrainInit | BrainPhrase | BrainCancel

export interface BrainReady { type: 'ready' }
export interface BrainResult { type: 'result'; id: number; text: string }
export interface BrainFault { type: 'error'; id?: number; message: string }
export type BrainHostOut = BrainReady | BrainResult | BrainFault

export interface BrainStatus {
  state: BrainState
  reason?: string
  /** Whether this copy of the app carries the model (the Settings switch is only live when it does). */
  installed: boolean
  /** How the questions asked since the app started were answered (the debug counter; nothing is stored). */
  counters?: BrainCounters
}

/** What Settings and the debug panel can read: how often each kind of answer was made since the app started. */
export interface BrainCounters {
  command: number
  model: number
  extractive: number
  handoff: number
  /** Why the model's phrasing was set aside for the extractive answer, by reason. */
  fallbacks: Record<string, number>
  /** Why a question went to the person's own agent, by reason. */
  handoffs: Record<string, number>
}

export const emptyCounters = (): BrainCounters => ({ command: 0, model: 0, extractive: 0, handoff: 0, fallbacks: {}, handoffs: {} })

export function addCount(c: BrainCounters, n: AnswerCount): void {
  if (n.kind === 'command') c.command++
  else if (n.kind === 'model') c.model++
  else if (n.kind === 'extractive') {
    c.extractive++
    if (n.fallback) c.fallbacks[n.fallback] = (c.fallbacks[n.fallback] ?? 0) + 1
  } else {
    c.handoff++
    c.handoffs[n.reason] = (c.handoffs[n.reason] ?? 0) + 1
  }
}
