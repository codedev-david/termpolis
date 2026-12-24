// The brain host's logic: loads the model once, then phrases one answer at a time under a JSON grammar, so the model
// can write nothing but `{answer, cites}`. Tested here with a stand-in for node-llama-cpp; llamaHost.ts connects it to
// the real module and the parent port.
//
// The model runs on the CPU with the threads main asked for, and a small context: the question and the few facts
// main chose are all it ever reads.

import type { BrainHostIn, BrainHostOut } from '../../shared/brain/protocol'

export interface SequenceLike { dispose(): void }
export interface ContextLike { getSequence(): SequenceLike; dispose(): Promise<void> }
export interface ModelLike { createContext(o: { contextSize: number; threads: number }): Promise<ContextLike>; dispose(): Promise<void> }
export interface SessionLike {
  prompt(text: string, o: { grammar: unknown; maxTokens: number; temperature: number; signal: AbortSignal; stopOnAbortSignal: boolean }): Promise<string>
  dispose?(): void
}
export interface LlamaLike {
  loadModel(o: { modelPath: string; gpuLayers: number }): Promise<ModelLike>
  createGrammarForJsonSchema(schema: unknown): Promise<unknown>
}
export interface NodeLlamaLike {
  getLlama(o: { gpu: 'metal' | false }): Promise<LlamaLike>
  LlamaChatSession: new (o: { contextSequence: SequenceLike; systemPrompt?: string }) => SessionLike
}

export interface BrainHandlerDeps {
  loadLlama(): Promise<NodeLlamaLike>
  post(msg: BrainHostOut): void
}

/** Low, so the same facts give the same phrasing as nearly as the model allows. */
export const TEMPERATURE = 0.2

/**
 * The gpu setting of the runtime build this app ships (scripts/nativePrebuilds.cjs). node-llama-cpp only takes a prebuild
 * made for the setting asked for, and the one for Apple silicon is the Metal build; `gpuLayers: 0` keeps the model on
 * the CPU there too.
 */
export const prebuiltGpu = (platform: string, arch: string): 'metal' | false => (platform === 'darwin' && arch === 'arm64' ? 'metal' : false)

export interface BrainHandler { handle(msg: BrainHostIn | undefined): Promise<void> }

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export function createBrainHandler(deps: BrainHandlerDeps): BrainHandler {
  let lib: NodeLlamaLike | null = null
  let llama: LlamaLike | null = null
  let context: ContextLike | null = null
  let model: ModelLike | null = null
  /** The phrasing running now, and how to stop it; a new request waits for it to end. */
  let running: { id: number; ctl: AbortController; done: Promise<void> } | null = null
  const stopped = new Set<number>()

  const init = async (msg: Extract<BrainHostIn, { type: 'init' }>): Promise<void> => {
    try {
      lib = await deps.loadLlama()
      llama = await lib.getLlama({ gpu: prebuiltGpu(process.platform, process.arch) })
      model = await llama.loadModel({ modelPath: msg.modelPath, gpuLayers: 0 })
      context = await model.createContext({ contextSize: msg.contextSize, threads: msg.threads })
      deps.post({ type: 'ready' })
    } catch (e) {
      deps.post({ type: 'error', message: messageOf(e) })
    }
  }

  const run = async (msg: Extract<BrainHostIn, { type: 'phrase' }>, ctl: AbortController): Promise<void> => {
    if (!lib || !llama || !context) { deps.post({ type: 'error', id: msg.id, message: 'The model is not loaded.' }); return }
    let sequence: SequenceLike | null = null
    let session: SessionLike | null = null
    try {
      const grammar = await llama.createGrammarForJsonSchema(msg.schema)
      sequence = context.getSequence()
      session = new lib.LlamaChatSession({ contextSequence: sequence, systemPrompt: msg.system })
      const text = await session.prompt(msg.user, { grammar, maxTokens: msg.maxTokens, temperature: TEMPERATURE, signal: ctl.signal, stopOnAbortSignal: true })
      if (!ctl.signal.aborted) deps.post({ type: 'result', id: msg.id, text })
    } catch (e) {
      if (!ctl.signal.aborted) deps.post({ type: 'error', id: msg.id, message: messageOf(e) })
    } finally {
      try { session?.dispose?.() } catch { /* already gone */ }
      try { sequence?.dispose() } catch { /* already gone */ }
    }
  }

  const phrase = async (msg: Extract<BrainHostIn, { type: 'phrase' }>): Promise<void> => {
    // The window waits on the latest question only: an earlier one still running is stopped first.
    const before = running
    if (before) { stopped.add(before.id); before.ctl.abort(); await before.done }
    if (stopped.delete(msg.id)) return
    const ctl = new AbortController()
    const done = run(msg, ctl)
    running = { id: msg.id, ctl, done }
    await done
    if (running?.id === msg.id) running = null
  }

  return {
    async handle(msg: BrainHostIn | undefined): Promise<void> {
      if (!msg) return
      if (msg.type === 'init') await init(msg)
      else if (msg.type === 'phrase') await phrase(msg)
      else if (msg.type === 'cancel') {
        if (running && (msg.id === undefined || msg.id === running.id)) running.ctl.abort()
        else if (msg.id !== undefined) {
          if (stopped.size >= 16) stopped.clear()
          stopped.add(msg.id)
        }
      }
    },
  }
}
