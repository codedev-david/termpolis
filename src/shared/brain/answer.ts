// One question, answered on this computer (package BRAIN): the command layer first (no model), then the Ask index
// picks the parts, then a deterministic rule decides whether it is a question the map can answer at all. When it is,
// the small model phrases a short cited answer from the parts' own claims and the validator checks it; on any
// failure the extractive answer is said instead. The output is the same text-with-markers the agent's answers
// take, so the one existing parser (parseAnswer) turns it into the one WorldAnswer shape. Pure and ES2020.
import type { Evidence, WorldDoc } from '../world/types'
import { runCommand, type CommandKind } from './commands'
import { BRAIN_MAX_NEW_TOKENS } from './config'
import { actionBlock, actionsFor, extractiveText } from './extractive'
import { gatherFacts, type Gathered } from './facts'
import { HANDOFF_WORDS, routeOf, type HandoffReason } from './handoff'
import { answerSchema, promptFacts, SYSTEM_PROMPT, userPrompt, type PhraseRequest } from './prompt'
import { retrieve, type BrainIndex } from './retrieve'
import { validateAnswer, type RejectReason } from './validate'

/** Why a model phrasing was not used. 'unavailable' is no model at all (not a failure): the extractive answer is the answer. */
export type FallbackReason = RejectReason | 'unavailable' | 'timeout' | 'stopped' | 'not-ready' | 'error' | 'empty'

/** What a phraser's rejection means, by the error's name (src/main/brain/brainClient.ts); any other is a fault. */
const REJECTED: Record<string, FallbackReason> = { BrainTimeout: 'timeout', BrainStopped: 'stopped', BrainUnavailable: 'not-ready' }

/** Asks the model to phrase one answer; resolves with its raw JSON text, rejects on a timeout or a fault. Absent: no model. */
export type Phraser = (req: PhraseRequest) => Promise<string>

export interface LocalInput {
  question: string
  doc: WorldDoc
  index: BrainIndex
  /** The meaning score of each index entry for the question (the caller's bge cosines), when it has them. */
  smart?: number[]
  /** The parts the person has picked. */
  selection?: string[]
  phraser?: Phraser | null
  /** Called once per question with how it was answered (the debug counters). */
  onCount?: (c: AnswerCount) => void
}

export type AnswerCount =
  | { kind: 'command'; command: CommandKind }
  | { kind: 'model' }
  | { kind: 'extractive'; fallback?: FallbackReason }
  | { kind: 'handoff'; reason: HandoffReason }

export type LocalResult =
  | { route: 'agent'; reason: HandoffReason; note: string }
  | { route: 'local'; via: 'command' | 'model' | 'extractive'; raw: string; labels: Record<string, Evidence>; fallback?: FallbackReason }

const handoff = (reason: HandoffReason, note?: string): LocalResult => ({ route: 'agent', reason, note: note ?? HANDOFF_WORDS[reason] })

/** The model's phrasing, checked: the raw text for parseAnswer, or the reason it was not used. */
async function phrase(input: LocalInput, g: Gathered, parts: Gathered['parts']): Promise<{ raw: string } | { fallback: FallbackReason }> {
  if (!input.phraser) return { fallback: 'unavailable' }
  const { facts, parts: said } = promptFacts({ parts, labels: g.labels })
  if (facts.length === 0) return { fallback: 'unavailable' }
  const req: PhraseRequest = { system: SYSTEM_PROMPT, user: userPrompt(input.question, facts), schema: answerSchema(facts.map((f) => f.label)), maxTokens: BRAIN_MAX_NEW_TOKENS }
  let out: string
  try { out = await input.phraser(req) } catch (e) { return { fallback: (e instanceof Error && REJECTED[e.name]) || 'error' } }
  if (typeof out !== 'string' || out.trim() === '') return { fallback: 'empty' }
  const v = validateAnswer(out, { question: input.question, facts, doc: input.doc })
  if (!v.ok) return { fallback: v.reason }
  const text = /[.!?]$/.test(v.answer) ? v.answer : `${v.answer}.`
  const spoken = said.filter((p) => p.facts.some((f) => f.label !== null && v.cites.indexOf(f.label) >= 0))
  return { raw: `${text} ${v.cites.map((c) => `[${c}]`).join(' ')}${actionBlock(actionsFor(input.doc, spoken))}` }
}

export async function answerLocally(input: LocalInput): Promise<LocalResult> {
  const count = input.onCount ?? ((): void => undefined)
  const { doc, question } = input
  const cmd = runCommand(doc, question, input.selection ?? [])
  if (cmd.type === 'answer') { count({ kind: 'command', command: cmd.command }); return { route: 'local', via: 'command', raw: cmd.raw, labels: cmd.labels } }
  if (cmd.type === 'handoff') { count({ kind: 'handoff', reason: cmd.reason }); return handoff(cmd.reason, cmd.note) }

  const r = retrieve(input.index, question, input.smart)
  const g = gatherFacts(doc, r.hits)
  const route = routeOf(question, r, g.parts.length > 0)
  if (route.route === 'agent') { count({ kind: 'handoff', reason: route.reason }); return handoff(route.reason) }

  const tried = await phrase(input, g, g.parts)
  if ('raw' in tried) { count({ kind: 'model' }); return { route: 'local', via: 'model', raw: tried.raw, labels: g.labels } }
  const ex = extractiveText(g)
  const raw = `${ex.text}${actionBlock(actionsFor(doc, ex.parts))}`
  count(tried.fallback === 'unavailable' ? { kind: 'extractive' } : { kind: 'extractive', fallback: tried.fallback })
  return { route: 'local', via: 'extractive', raw, labels: g.labels, ...(tried.fallback === 'unavailable' ? {} : { fallback: tried.fallback }) }
}
