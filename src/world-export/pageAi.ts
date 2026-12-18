// The exported page's on-page AI ("Include on-page AI"): loads the weights from the page's own blocks, in the
// background, and phrases a short answer from the parts the search found. It never replaces the search: retrieval is
// the box's own, the model only words an answer from the parts it is handed, and every answer passes validateAnswer
// before it is shown. Anything else (not ready yet, stopped, a refusal, the time limit, the runtime failing) is a
// null, and the box keeps the extractive answer it already shows. No request of any kind is made: the weights and the
// runtime's wasm are blocks of this page, and wllama is given them as bytes (world-export/brain/createBrain.ts).
import type { AskEntry, AskHit, AskKind } from '../shared/world/askIndex'
import type { PartFacts } from '../shared/brain/facts'
import { answerSchema, promptFacts } from '../shared/brain/prompt'
import { validateAnswer, type RejectReason } from '../shared/brain/validate'
import { answerGrammar, chatPrompt } from '../shared/world/ask/pagePrompt'
import { BRAIN_META_ID, BRAIN_WASM_ID, brainBlockId, isBrainMeta } from '../shared/world/ask/pageAiBlocks'
import { PAGE_AI_MODEL, type PageAiModel } from '../shared/world/ask/pageAiModel'
import type { Brain, BrainSession } from './brain/createBrain'

export type AiState = 'loading' | 'ready' | 'failed' | 'stopped'
/** How one question went: phrased, or why the extractive answer stood instead. */
export type PhraseOutcome = 'phrased' | RejectReason | 'timeout' | 'error'

export interface AiCite { id: string; kind: AskKind; name: string }
export interface AiAnswer { answer: string; cites: AiCite[] }
export interface AiAskStat { question: string; outcome: PhraseOutcome; firstTokenMs: number | null; totalMs: number }
/** What the page measured about itself (window.__worldExportAi.stats(): the real-weights check reads it). */
export interface AiStats { state: AiState; readyMs: number | null; answers: AiAskStat[] }

export interface PageAi {
  state(): AiState
  stats(): AiStats
  /** Called each time the state changes. */
  onState(listener: (state: AiState) => void): void
  /** Settles when the model is ready, failed or stopped. Never rejects. */
  ready: Promise<AiState>
  /** Stops the AI for good: the model is freed and nothing more is phrased. */
  stop(): void
  /** The phrased, validated answer for `question` from the top of `hits`, or null: show the extractive one. */
  phrase(question: string, hits: AskHit[], entries: AskEntry[]): Promise<AiAnswer | null>
}

export interface PageAiDeps {
  /** The bytes of block `id` (blocks.readBlockSliced), or null when the page has none. */
  load(id: string): Promise<Uint8Array | null>
  brain: Brain
  /** Loading waits for this (the first paint, smart Ask) so the city is never held up by the weights. */
  after?: Promise<void>
  model?: PageAiModel
  now?: () => number
}

/** A part's text as a fact: the entry text starts with the part's name, which the prompt line already says. */
const factText = (name: string, text: string): string => {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.startsWith(name) && t.length > name.length ? t.slice(name.length).replace(/^[\s:.,;-]+/, '') : t
}

export function startPageAi(deps: PageAiDeps): PageAi {
  const model = deps.model ?? PAGE_AI_MODEL
  const now = deps.now ?? ((): number => performance.now())
  const began = now()
  let state: AiState = 'loading'
  let readyMs: number | null = null
  let session: BrainSession | null = null
  const listeners: Array<(s: AiState) => void> = []
  const answers: AiAskStat[] = []
  let current: AbortController | null = null
  let turn = 0
  let chain: Promise<unknown> = Promise.resolve()

  const set = (next: AiState): void => {
    state = next
    for (const l of listeners) l(next)
  }
  const release = (): void => {
    const s = session
    session = null
    if (s) void s.dispose()
  }

  const load = async (): Promise<void> => {
    await deps.after
    if (state !== 'loading') return
    const metaBytes = await deps.load(BRAIN_META_ID)
    const meta: unknown = metaBytes === null ? null : JSON.parse(new TextDecoder().decode(metaBytes))
    if (!isBrainMeta(meta)) throw new Error('brain block')
    const wasm = await deps.load(BRAIN_WASM_ID)
    if (wasm === null) throw new Error('brainwasm block')
    const pieces: Uint8Array[] = []
    for (let i = 0; i < meta.chunks; i++) {
      const piece = await deps.load(brainBlockId(i))
      if (piece === null) throw new Error(`${brainBlockId(i)} block`)
      pieces.push(piece)
      if (state !== 'loading') return
    }
    const blob = new Blob(pieces as BlobPart[])
    if (blob.size !== meta.bytes) throw new Error('model size')
    const started = await deps.brain.start({ wasm, model: blob, contextTokens: model.contextTokens })
    // Stopped while the model loaded: it cannot be interrupted, so it is freed as soon as it is there.
    if (state !== 'loading') {
      void started.dispose()
      return
    }
    session = started
    readyMs = now() - began
    set('ready')
  }
  const ready: Promise<AiState> = load().then(
    () => state,
    () => {
      if (state === 'loading') set('failed')
      return state
    },
  )

  const stop = (): void => {
    if (state !== 'loading' && state !== 'ready') return
    turn++
    current?.abort()
    release()
    set('stopped')
  }

  const run = async (mine: number, question: string, hits: AskHit[], entries: AskEntry[]): Promise<AiAnswer | null> => {
    // A newer question, a stop or a failure since this one was asked: nothing to phrase.
    if (mine !== turn || state !== 'ready' || session === null) return null
    // BRAIN's own facts, built from the entries the page has (it holds no world): one fact per part, labelled E1, E2 ...
    // in the order the search ranked the parts, and cut to the same prompt budget the app's answers keep.
    const top = hits.slice(0, model.maxParts)
    const gathered: PartFacts[] = top.map((h, i) => ({
      id: h.id,
      kind: h.kind,
      name: h.name,
      facts: [{ label: `E${i + 1}`, kind: 'about', text: factText(h.name, entries.find((e) => e.id === h.id && e.kind === h.kind)?.text ?? h.first) }],
    }))
    const { facts } = promptFacts({ parts: gathered.filter((p) => p.facts[0].text !== ''), labels: {} })
    if (facts.length === 0) return null
    const ctl = new AbortController()
    current = ctl
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; ctl.abort() }, model.timeoutMs)
    const started = now()
    let first: number | null = null
    const note = (outcome: PhraseOutcome): void => {
      answers.push({ question, outcome, firstTokenMs: first === null ? null : first - started, totalMs: now() - started })
    }
    try {
      const raw = await session.complete({
        prompt: chatPrompt(question, facts, model.format),
        grammar: answerGrammar(answerSchema(facts.map((f) => f.label))),
        maxTokens: model.maxTokens,
        signal: ctl.signal,
        onText: () => { if (first === null) first = now() },
      })
      const names = (kinds: AskKind[]): Array<{ name: string }> => entries.filter((e) => kinds.indexOf(e.kind) >= 0).map((e) => ({ name: e.name }))
      const checked = validateAnswer(raw, { question, facts, doc: { buildings: names(['building']), externals: names(['external']), districts: [] } })
      if (!checked.ok) {
        note(checked.reason)
        return null
      }
      if (mine !== turn) return null
      note('phrased')
      const byLabel = new Map(top.map((h, i) => [`E${i + 1}`, h]))
      return { answer: checked.answer, cites: checked.cites.map((c) => { const h = byLabel.get(c) as AskHit; return { id: h.id, kind: h.kind, name: h.name } }) }
    } catch {
      // Superseded or stopped (aborted from outside): not a fault. The time limit: the question took too long. Anything
      // else is the runtime failing, which ends the AI for this page.
      if (mine !== turn) return null
      if (timedOut) {
        note('timeout')
        return null
      }
      note('error')
      turn++
      release()
      set('failed')
      return null
    } finally {
      clearTimeout(timer)
      current = null
    }
  }

  return {
    state: () => state,
    stats: () => ({ state, readyMs, answers: answers.slice() }),
    onState: (listener) => { listeners.push(listener) },
    ready,
    stop,
    phrase(question, hits, entries) {
      const mine = ++turn
      current?.abort()
      const out = chain.then(() => run(mine, question, hits, entries))
      chain = out
      return out
    },
  }
}
