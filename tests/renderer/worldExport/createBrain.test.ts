// The on-page AI runtime wrapper, with a fake wllama: the wasm bytes are handed over only while the model loads, the
// weights go in as a Blob, one thread, a grammar on every completion, the text comes back whole and piece by piece,
// and a failed load or an abort leaves nothing running.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBrain, type WllamaClass, type WllamaLike } from '../../../src/world-export/brain/createBrain'

interface Seen { paths: Record<string, string>; config: unknown; loaded: Blob[][]; loadConfig: unknown[]; bytesDuringLoad: unknown[]; completions: Array<Record<string, unknown>>; exits: number }

function fakeWllama(opts: { pieces?: Array<string | undefined>; loadError?: Error; exitError?: Error; streamError?: Error } = {}): { Wllama: WllamaClass; seen: Seen } {
  const seen: Seen = { paths: {}, config: null, loaded: [], loadConfig: [], bytesDuringLoad: [], completions: [], exits: 0 }
  class Fake implements WllamaLike {
    constructor(paths: Record<string, string>, config: { suppressNativeLog: boolean }) { seen.paths = paths; seen.config = config }
    async loadModel(blobs: Blob[], config: { n_ctx: number; n_threads: number; n_batch: number }): Promise<void> {
      seen.loaded.push(blobs); seen.loadConfig.push(config)
      seen.bytesDuringLoad.push((globalThis as { __tpWasmBytes?: unknown }).__tpWasmBytes)
      if (opts.loadError) throw opts.loadError
    }
    async createCompletion(o: Record<string, unknown>): Promise<AsyncIterable<{ choices: Array<{ text: string }> }>> {
      seen.completions.push(o)
      const pieces = opts.pieces ?? ['{"answer": "x"', ', "cites": ["P1"]}']
      const err = opts.streamError
      return (async function* () {
        for (const p of pieces) yield { choices: p === undefined ? [] : [{ text: p }] }
        if (err) throw err
      })()
    }
    async exit(): Promise<void> { seen.exits++; if (opts.exitError) throw opts.exitError }
  }
  return { Wllama: Fake as unknown as WllamaClass, seen }
}

const WASM = new Uint8Array([0, 97, 115, 109])
const MODEL = new Blob([new Uint8Array([1, 2, 3])])
const REQ = { prompt: 'p', grammar: 'root ::= "x"', maxTokens: 50 }
afterEach(() => { delete (globalThis as { __tpWasmBytes?: unknown }).__tpWasmBytes })

describe('createBrain', () => {
  it('loads the model on one thread, with the wasm bytes available only while it loads', async () => {
    const { Wllama, seen } = fakeWllama()
    await createBrain({ Wllama }).start({ wasm: WASM, model: MODEL, contextTokens: 1024 })
    expect(seen.paths).toEqual({ default: 'wllama.wasm' })
    expect(seen.config).toEqual({ suppressNativeLog: true })
    expect(seen.loaded).toEqual([[MODEL]])
    expect(seen.loadConfig).toEqual([{ n_ctx: 1024, n_threads: 1, n_batch: 256 }])
    expect(seen.bytesDuringLoad).toEqual([WASM])
    expect((globalThis as { __tpWasmBytes?: unknown }).__tpWasmBytes).toBeUndefined()
  })

  it('stops the worker and removes the bytes when the load fails, and passes the error on', async () => {
    const { Wllama, seen } = fakeWllama({ loadError: new Error('bad model') })
    await expect(createBrain({ Wllama }).start({ wasm: WASM, model: MODEL, contextTokens: 512 })).rejects.toThrow('bad model')
    expect(seen.exits).toBe(1)
    expect((globalThis as { __tpWasmBytes?: unknown }).__tpWasmBytes).toBeUndefined()
  })

  it('still reports the load error when the worker cannot be stopped', async () => {
    const { Wllama } = fakeWllama({ loadError: new Error('bad model'), exitError: new Error('already gone') })
    await expect(createBrain({ Wllama }).start({ wasm: WASM, model: MODEL, contextTokens: 512 })).rejects.toThrow('bad model')
  })

  it('completes under the grammar, at temperature 0, and returns the whole text, telling the page each time it grows', async () => {
    const { Wllama, seen } = fakeWllama({ pieces: ['{"answer"', undefined, '', ': "x", "cites": ["P1"]}'] })
    const session = await createBrain({ Wllama }).start({ wasm: WASM, model: MODEL, contextTokens: 512 })
    const soFar: string[] = []
    const signal = new AbortController().signal
    const text = await session.complete({ ...REQ, signal, onText: (t) => soFar.push(t) })
    expect(text).toBe('{"answer": "x", "cites": ["P1"]}')
    expect(soFar).toEqual(['{"answer"', '{"answer": "x", "cites": ["P1"]}'])
    expect(seen.completions).toEqual([{ prompt: 'p', max_tokens: 50, temperature: 0, grammar: 'root ::= "x"', stream: true, abortSignal: signal }])
  })

  it('completes without a progress callback or a signal', async () => {
    const { Wllama } = fakeWllama()
    const session = await createBrain({ Wllama }).start({ wasm: WASM, model: MODEL, contextTokens: 512 })
    await expect(session.complete(REQ)).resolves.toBe('{"answer": "x", "cites": ["P1"]}')
  })

  it('rejects when the stream fails, and disposes without throwing even when the worker is already gone', async () => {
    const { Wllama, seen } = fakeWllama({ streamError: new Error('aborted'), exitError: new Error('gone') })
    const session = await createBrain({ Wllama }).start({ wasm: WASM, model: MODEL, contextTokens: 512 })
    await expect(session.complete(REQ)).rejects.toThrow('aborted')
    await expect(session.dispose()).resolves.toBeUndefined()
    expect(seen.exits).toBe(1)
  })
})

describe('the brain entry', () => {
  afterEach(() => { delete (globalThis as { TermpolisBrain?: unknown }).TermpolisBrain; vi.resetModules(); vi.doUnmock('@wllama/wllama') })

  it('defines globalThis.TermpolisBrain over wllama', async () => {
    const { Wllama, seen } = fakeWllama()
    vi.doMock('@wllama/wllama', () => ({ Wllama }))
    await import('../../../src/world-export/brain/entry')
    const brain = (globalThis as { TermpolisBrain?: { start: (o: unknown) => Promise<unknown> } }).TermpolisBrain
    expect(typeof brain?.start).toBe('function')
    await brain!.start({ wasm: WASM, model: MODEL, contextTokens: 256 })
    expect(seen.loadConfig).toEqual([{ n_ctx: 256, n_threads: 1, n_batch: 256 }])
  })
})
