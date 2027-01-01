// Answers a question about the world on this computer when it can, and hands it to the person's own agent when it
// cannot. It wraps the agent's runner, so everything the runner does (the map lookup, the memory primer, the run) is
// untouched and still what answers any question this passes on.
//
// What it does, in order, with the world loaded from main's own copy (no agent, no network):
//   1. a command (zoom in on X, show the path from X to Y, reset) is played from the map, no model involved;
//   2. a question with a plain answer in the map is answered from the parts retrieval picked, phrased by the small model
//      when it can and read out of the map when it cannot;
//   3. anything else (a change, a failure to diagnose, a word the map never records, nothing confident found) goes to
//      the person's agent, with the reason in plain words.
// The result has the same shape the agent's answer has, so the window shows it the same way.

import { answerLocally, type LocalResult, type Phraser } from '../../shared/brain/answer'
import { buildIndex, type BrainIndex } from '../../shared/brain/retrieve'
import { addCount, type BrainCounters } from '../../shared/brain/protocol'
import { parseAnswer } from '../../shared/world/answerProtocol'
import type { AskRequest, AskResult, WorldDoc } from '../../shared/world/types'
import type { summarize as summarizeFn } from '../world/askContext'
import type { AskRunner, citedLabels as citedLabelsFn } from '../world/askRunner'
import { onceMoreIfStopped } from '../world/hostStopped'
import type { WorldClient } from '../world/worldClient'
import type { BrainClient } from './brainClient'
import type { SmartScorer } from './smartScores'

export interface LocalAskerDeps {
  /** The agent's runner: answers whatever this does not. */
  inner: AskRunner
  client: Pick<WorldClient, 'get'>
  /** The "Answer on this computer" setting. */
  enabled(): boolean
  brain: Pick<BrainClient, 'installed' | 'phrase' | 'cancel'>
  smart?: SmartScorer
  counters: BrainCounters
  /** The runner's own helpers, handed in (this file keeps to the types of the world's code, so the map of the app keeps the
   *  local answerer apart from the world's own files). */
  summarize: typeof summarizeFn
  citedLabels: typeof citedLabelsFn
  log?(message: string): void
  /** How long the map may take to load before the question just goes to the agent. */
  getTimeoutMs?: number
  /** How long a question waits for the by-meaning vectors of a world not embedded yet. */
  smartWaitMs?: number
  /** How long after a map is opened its by-meaning vectors are started. */
  warmDelayMs?: number
}

export const DEFAULT_LOCAL_GET_TIMEOUT_MS = 8_000
export const DEFAULT_SMART_WAIT_MS = 2_500
/** Embedding takes a whole processor, so it waits until the map it is for has been drawn: on a Mac with three, the two at once
 *  stopped the window for seconds. A question asked sooner starts it at once. */
export const DEFAULT_WARM_DELAY_MS = 30_000

const keyOf = (doc: WorldDoc): string => `${doc.projectKey}|${doc.generatedAt}|${doc.sourceRevision.head}|${doc.buildings.length}|${doc.edges.length}`

export interface LocalAsker extends AskRunner {
  /** Starts the by-meaning vectors of this root's world in the background (when the setting is on). Never fails. */
  warm(root: string): void
}

export function createLocalAsker(deps: LocalAskerDeps): LocalAsker {
  const log = deps.log ?? ((m: string) => console.warn(m))
  const running = new Map<string, AbortController>()
  /** The index of the world last asked about: building it reads every part, so it is kept while the world is unchanged. */
  let indexed: { key: string; index: BrainIndex } | null = null

  const indexOf = (doc: WorldDoc): { key: string; index: BrainIndex } => {
    const key = keyOf(doc)
    if (indexed?.key !== key) indexed = { key, index: buildIndex(doc) }
    return indexed
  }

  const loadOnce = async (root: string, signal: AbortSignal): Promise<WorldDoc | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const ran = new Promise<null>((resolve) => {
      const ms = deps.getTimeoutMs ?? DEFAULT_LOCAL_GET_TIMEOUT_MS
      timer = setTimeout(() => { log(`[brain] the map did not load in ${ms} ms`); resolve(null) }, ms)
      signal.addEventListener('abort', () => resolve(null), { once: true })
    })
    try {
      return await Promise.race([deps.client.get(root, { refresh: false, signal }), ran])
    } finally {
      clearTimeout(timer)
    }
  }

  const loadDoc = async (root: string, signal: AbortSignal): Promise<WorldDoc | null> => {
    try {
      return await onceMoreIfStopped(() => loadOnce(root, signal))
    } catch (e) {
      if (!signal.aborted) log(`[brain] the map did not load: ${e instanceof Error ? e.message : String(e)}`)
      return null
    }
  }

  const asAnswer = (req: AskRequest, doc: WorldDoc, local: Extract<LocalResult, { route: 'local' }>): AskResult => {
    const answer = parseAnswer(local.raw, doc, local.labels)
    return {
      askId: req.askId, ok: true, answer, summary: deps.summarize(req.summary, req.question, answer.text),
      cited: deps.citedLabels(answer.text, local.labels, doc),
      // Nothing was sent to a model service, so the answer costs nothing to count.
      tokens: 0,
      answeredBy: 'local',
    }
  }

  const ask = async (req: AskRequest): Promise<AskResult> => {
    if (!deps.enabled()) return deps.inner.ask(req)
    if (running.has(req.askId)) throw new Error('askId already running')
    // Registered before the first wait, so a cancel that comes straight after the ask is seen.
    const ctl = new AbortController()
    running.set(req.askId, ctl)
    try {
      if (!(await deps.brain.installed())) return await deps.inner.ask(req)
      const doc = await loadDoc(req.root, ctl.signal)
      if (ctl.signal.aborted) return { askId: req.askId, ok: false, error: 'cancelled', cancelled: true }
      // No map yet (or one that would not load): the runner has the words for that, and waits for a first map.
      if (!doc) return await deps.inner.ask(req)
      const phraser: Phraser = (r) => deps.brain.phrase(r)
      let local: LocalResult
      try {
        const { key, index } = indexOf(doc)
        const texts = index.entries.map((e) => e.text)
        const smart = deps.smart ? await deps.smart.scores(key, texts, req.question, deps.smartWaitMs ?? DEFAULT_SMART_WAIT_MS) : undefined
        if (ctl.signal.aborted) return { askId: req.askId, ok: false, error: 'cancelled', cancelled: true }
        local = await answerLocally({ question: req.question, doc, index, smart, selection: req.selection, phraser, onCount: (n) => addCount(deps.counters, n) })
      } catch (e) {
        // Never an error toast for the local path: the agent answers instead.
        log(`[brain] local answer failed, passing the question on: ${e instanceof Error ? e.message : String(e)}`)
        return await deps.inner.ask(req)
      }
      if (ctl.signal.aborted) return { askId: req.askId, ok: false, error: 'cancelled', cancelled: true }
      if (local.route === 'local') return asAnswer(req, doc, local)
      const res = await deps.inner.ask(req)
      return res.ok ? { ...res, answeredBy: 'agent', handoff: local.note } : res
    } finally {
      running.delete(req.askId)
    }
  }

  const cancel = (askId: string): void => {
    const ctl = running.get(askId)
    if (ctl) {
      ctl.abort()
      deps.brain.cancel()
    }
    deps.inner.cancel(askId)
  }

  /** The root to ready once the wait is over; null when none is waiting. */
  let toWarm: string | null = null
  const warm = (root: string): void => {
    if (!deps.enabled() || !deps.smart) return
    if (toWarm === null) setTimeout(warmNow, deps.warmDelayMs ?? DEFAULT_WARM_DELAY_MS, deps.smart).unref?.()
    toWarm = root
  }
  const warmNow = (smart: SmartScorer): void => {
    const root = toWarm as string
    toWarm = null
    void (async () => {
      if (!(await deps.brain.installed())) return
      const doc = await loadDoc(root, new AbortController().signal)
      if (!doc) return
      const { key, index } = indexOf(doc)
      smart.warm(key, index.entries.map((e) => e.text))
    })().catch(() => undefined)
  }

  return { ask, cancel, warm }
}
