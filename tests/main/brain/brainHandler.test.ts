import { createRequire } from 'module'
import { describe, expect, it, vi } from 'vitest'
import { createBrainHandler, prebuiltGpu, TEMPERATURE, type NodeLlamaLike, type SessionLike } from '../../../src/main/brain/brainHandler'
import type { BrainHostOut } from '../../../src/shared/brain/protocol'

interface Probe {
  lib: NodeLlamaLike
  out: BrainHostOut[]
  created: { systemPrompt?: string }[]
  opts: Record<string, unknown>[]
  disposed: { sessions: number; sequences: number }
  release(text?: string): void
  prompts: string[]
}

/** A stand-in for node-llama-cpp: each prompt waits for `release`, or for its abort signal. */
function probe(over: { loadModel?: () => Promise<never>; prompt?: (text: string) => Promise<string>; hold?: boolean; contextFails?: boolean } = {}): Probe {
  const out: BrainHostOut[] = []
  const created: { systemPrompt?: string }[] = []
  const opts: Record<string, unknown>[] = []
  const prompts: string[] = []
  const disposed = { sessions: 0, sequences: 0 }
  let waiting: ((t: string) => void) | null = null
  class Session implements SessionLike {
    constructor(o: { systemPrompt?: string }) { created.push(o) }
    prompt(text: string, o: { signal: AbortSignal } & Record<string, unknown>): Promise<string> {
      prompts.push(text)
      opts.push(o)
      if (over.prompt) return over.prompt(text)
      if (!over.hold) return Promise.resolve('{"answer":"x","cites":["E1"]}')
      return new Promise<string>((resolve) => {
        waiting = resolve
        o.signal.addEventListener('abort', () => resolve('partial'), { once: true })
      })
    }
    dispose(): void { disposed.sessions++ }
  }
  const lib: NodeLlamaLike = {
    getLlama: async (o) => {
      opts.push({ llama: o })
      return {
        loadModel: over.loadModel ?? (async (m) => { opts.push({ model: m }); return {
          createContext: async (c) => {
            if (over.contextFails) throw new Error('context failed')
            opts.push({ context: c })
            return { getSequence: () => ({ dispose: () => { disposed.sequences++ } }), dispose: async () => {} }
          },
          dispose: async () => {},
        } }),
        createGrammarForJsonSchema: async (s) => ({ schema: s }),
      }
    },
    LlamaChatSession: Session as never,
  }
  return { lib, out, created, opts, disposed, prompts, release: (t = '{"answer":"x","cites":["E1"]}') => waiting?.(t) }
}
const make = (p: Probe, load: () => Promise<NodeLlamaLike> = async () => p.lib) => createBrainHandler({ loadLlama: load, post: (m) => p.out.push(m) })
const INIT = { type: 'init', modelPath: 'm.gguf', threads: 4, contextSize: 1024 } as const
const PHRASE = (id: number) => ({ type: 'phrase', id, system: 'sys', user: `q${id}`, schema: { type: 'object' }, maxTokens: 90 }) as const
const tick = async (): Promise<void> => { for (let i = 0; i < 12; i++) await Promise.resolve() }

describe('brainHandler', () => {
  it('loads on the CPU with the threads and context asked for, then says ready', async () => {
    const p = probe()
    const h = make(p)
    await h.handle(INIT)
    expect(p.out).toEqual([{ type: 'ready' }])
    expect(p.opts).toEqual([{ llama: { gpu: prebuiltGpu(process.platform, process.arch) } }, { model: { modelPath: 'm.gguf', gpuLayers: 0 } }, { context: { contextSize: 1024, threads: 4 } }])
  })

  it.each([
    ['the module is missing', async () => { throw new Error('Cannot find module') }],
  ])('reports an error when %s', async (_n, load) => {
    const p = probe()
    await make(p, load as never).handle(INIT)
    expect(p.out).toEqual([{ type: 'error', message: 'Cannot find module' }])
  })
  it('reports an error when the model or context will not load', async () => {
    const a = probe({ loadModel: async () => { throw 'bad file' } })
    await make(a).handle(INIT)
    expect(a.out).toEqual([{ type: 'error', message: 'bad file' }])
    const b = probe({ contextFails: true })
    await make(b).handle(INIT)
    expect(b.out).toEqual([{ type: 'error', message: 'context failed' }])
  })

  it('phrases under the grammar with a low temperature, and frees the sequence', async () => {
    const p = probe()
    const h = make(p)
    await h.handle(INIT)
    await h.handle(PHRASE(1))
    expect(p.out[1]).toEqual({ type: 'result', id: 1, text: '{"answer":"x","cites":["E1"]}' })
    expect(p.created[0]).toMatchObject({ systemPrompt: 'sys' })
    expect(p.prompts).toEqual(['q1'])
    expect(p.opts[p.opts.length - 1]).toMatchObject({ grammar: { schema: { type: 'object' } }, maxTokens: 90, temperature: TEMPERATURE, stopOnAbortSignal: true })
    expect(p.disposed).toEqual({ sessions: 1, sequences: 1 })
  })

  it('says so when asked before the model is loaded', async () => {
    const p = probe()
    await make(p).handle(PHRASE(1))
    expect(p.out).toEqual([{ type: 'error', id: 1, message: 'The model is not loaded.' }])
    await make(p).handle(undefined)
  })

  it('reports a fault in phrasing, and frees what it held', async () => {
    const p = probe({ prompt: async () => { throw new Error('decode failed') } })
    const h = make(p)
    await h.handle(INIT)
    await h.handle(PHRASE(3))
    expect(p.out[1]).toEqual({ type: 'error', id: 3, message: 'decode failed' })
    expect(p.disposed).toEqual({ sessions: 1, sequences: 1 })
  })

  it('a stop ends the phrasing and posts nothing for it', async () => {
    const p = probe({ hold: true })
    const h = make(p)
    await h.handle(INIT)
    const run = h.handle(PHRASE(1))
    await tick()
    await h.handle({ type: 'cancel', id: 1 })
    await run
    expect(p.out).toEqual([{ type: 'ready' }])
    expect(p.disposed.sequences).toBe(1)
  })

  it('a stop with no id ends whatever runs; one for another id leaves it alone', async () => {
    const p = probe({ hold: true })
    const h = make(p)
    await h.handle(INIT)
    const run = h.handle(PHRASE(1))
    await tick()
    await h.handle({ type: 'cancel', id: 7 })
    expect(p.out).toEqual([{ type: 'ready' }])
    p.release()
    await run
    expect(p.out[1]).toMatchObject({ type: 'result', id: 1 })
    const run2 = h.handle(PHRASE(2))
    await tick()
    await h.handle({ type: 'cancel' })
    await run2
    expect(p.out).toHaveLength(2)
    for (let i = 0; i < 20; i++) await h.handle({ type: 'cancel', id: 100 + i })
  })

  it('a newer question stops the one running and is then answered', async () => {
    const p = probe({ hold: true })
    const h = make(p)
    await h.handle(INIT)
    const first = h.handle(PHRASE(1))
    await tick()
    const second = h.handle(PHRASE(2))
    await tick()
    p.release('{"answer":"two","cites":["E1"]}')
    await Promise.all([first, second])
    expect(p.out.filter((m) => m.type === 'result')).toEqual([{ type: 'result', id: 2, text: '{"answer":"two","cites":["E1"]}' }])
  })

  it('a question stopped before it began is never run', async () => {
    const p = probe()
    const h = make(p)
    await h.handle(INIT)
    await h.handle({ type: 'cancel', id: 5 })
    await h.handle(PHRASE(5))
    expect(p.prompts).toEqual([])
    await h.handle(PHRASE(6))
    expect(p.prompts).toEqual(['q6'])
  })

  it('does not fail when disposing throws', async () => {
    const p = probe()
    const lib = p.lib
    const h = createBrainHandler({
      loadLlama: async () => ({
        ...lib,
        getLlama: async (o) => {
          const l = await lib.getLlama(o)
          return { ...l, loadModel: async (m) => { const model = await l.loadModel(m); return { ...model, createContext: async (c) => { const ctx = await model.createContext(c); return { ...ctx, getSequence: () => ({ dispose: () => { throw new Error('x') } }) } } } } }
        },
        LlamaChatSession: class { prompt = async (): Promise<string> => 'ok'; dispose = (): void => { throw new Error('y') } } as never,
      }),
      post: (m) => p.out.push(m),
    })
    await h.handle(INIT)
    await h.handle(PHRASE(1))
    expect(p.out[1]).toEqual({ type: 'result', id: 1, text: 'ok' })
  })
})

describe('brainFiles', () => {
  it('finds the installed model, then the checkout one, else none', async () => {
    const { resolveBrainFiles, brainThreads } = await import('../../../src/main/brain/brainFiles')
    const path = await import('node:path')
    const { MODEL } = await import('../../../src/shared/brain/config')
    const installed = path.join('R', 'models', 'brain', MODEL.dir, MODEL.file)
    const checkout = path.join('C', 'resources', 'models', 'brain', MODEL.dir, MODEL.file)
    expect(await resolveBrainFiles({ resourcesPath: 'R', cwd: 'C' }, async (f) => f === installed || f === checkout)).toEqual({ modelPath: installed })
    expect(await resolveBrainFiles({ resourcesPath: 'R', cwd: 'C' }, async (f) => f === checkout)).toEqual({ modelPath: checkout })
    expect(await resolveBrainFiles({ cwd: 'C' }, async (f) => f === checkout)).toEqual({ modelPath: checkout })
    expect(await resolveBrainFiles({ cwd: 'C' }, async () => false)).toBeNull()
    expect([brainThreads(1), brainThreads(2), brainThreads(22), brainThreads(NaN), brainThreads(0)]).toEqual([1, 2, 4, 4, 1])
  })
})

describe('the build of the runtime it asks for', () => {
  // node-llama-cpp refuses a prebuild made for another gpu setting than the one asked for, and Apple silicon has only
  // the Metal one: asking for `false` there meant the model never started on those Macs.
  it('is the one each app ships', () => {
    const { TARGETS } = createRequire(import.meta.url)('../../../scripts/nativePrebuilds.cjs') as { TARGETS: Record<string, { llama: string }> }
    expect(Object.keys(TARGETS)).toContain('darwin/arm64')
    for (const [target, { llama }] of Object.entries(TARGETS)) {
      const [platform, arch] = target.split('/')
      expect(prebuiltGpu(platform, arch), target).toBe(llama.endsWith('-metal') ? 'metal' : false)
    }
  })
})
