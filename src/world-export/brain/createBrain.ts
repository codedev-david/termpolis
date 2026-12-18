// The exported page's on-page AI runtime: a thin wrapper over wllama (llama.cpp compiled to WebAssembly, MIT licence),
// built as its own classic script (dist-world/world-brain.js, vite.world.config.ts --mode brain) that defines
// globalThis.TermpolisBrain. It takes the wllama class by injection so tests never load a real model.
//
// What it guarantees, and how:
// - NO network. wllama fetches its wasm by URL; the build patches that one step to take the bytes this wrapper hands it
//   in globalThis.__tpWasmBytes (brainWasmPatch in vite.world.config.ts), so the page's CSP keeps connect-src 'none'.
//   The weights go in as Blobs, never by URL. The bytes are set only while a model loads, then removed.
// - ONE thread. A page opened from a file has no SharedArrayBuffer, so n_threads is 1.
// - Constrained output. Every completion carries a GBNF grammar, so what comes back always has the shape the validator
//   expects; the validator, not the grammar, decides whether it is true.

/** What wllama's Wllama class must do (a subset of its real API). */
export interface WllamaLike {
  loadModel(blobs: Blob[], config: { n_ctx: number; n_threads: number; n_batch: number }): Promise<void>
  createCompletion(options: {
    prompt: string
    max_tokens: number
    temperature: number
    grammar: string
    stream: true
    abortSignal?: AbortSignal
  }): Promise<AsyncIterable<{ choices: Array<{ text: string }> }>>
  exit(): Promise<void>
}
export type WllamaClass = new (paths: Record<string, string>, config: { suppressNativeLog: boolean }) => WllamaLike

export interface BrainStart {
  /** The wllama.wasm bytes, from the page's `brainwasm` block. */
  wasm: Uint8Array
  /** The model weights (GGUF), from the page's brain blocks. */
  model: Blob
  /** The context size in tokens. */
  contextTokens: number
}

export interface BrainRequest {
  prompt: string
  grammar: string
  maxTokens: number
  signal?: AbortSignal
  /** Called with the text so far each time a piece arrives (the first call is the first word: the page times it). */
  onText?: (soFar: string) => void
}

export interface BrainSession {
  /** The model's whole answer. Rejects when the signal aborts or the runtime fails. */
  complete(req: BrainRequest): Promise<string>
  /** Frees the model and stops the worker. Never throws. */
  dispose(): Promise<void>
}

export interface Brain {
  start(opts: BrainStart): Promise<BrainSession>
}

/** The wllama.wasm path the constructor is given. It is never fetched: the patched loader uses the bytes. */
const WASM_NAME = 'wllama.wasm'
const BATCH = 256

export function createBrain(deps: { Wllama: WllamaClass }): Brain {
  return {
    async start({ wasm, model, contextTokens }) {
      const g = globalThis as { __tpWasmBytes?: Uint8Array }
      g.__tpWasmBytes = wasm
      const w = new deps.Wllama({ default: WASM_NAME }, { suppressNativeLog: true })
      const dispose = async (): Promise<void> => {
        try {
          await w.exit()
        } catch {
          // already stopped
        }
      }
      try {
        await w.loadModel([model], { n_ctx: contextTokens, n_threads: 1, n_batch: BATCH })
      } catch (e) {
        await dispose()
        throw e
      } finally {
        delete g.__tpWasmBytes
      }
      return {
        async complete({ prompt, grammar, maxTokens, signal, onText }) {
          const stream = await w.createCompletion({ prompt, max_tokens: maxTokens, temperature: 0, grammar, stream: true, abortSignal: signal })
          let text = ''
          for await (const chunk of stream) {
            const piece = chunk.choices[0]?.text ?? ''
            if (piece === '') continue
            text += piece
            if (onText) onText(text)
          }
          return text
        },
        dispose,
      }
    },
  }
}
