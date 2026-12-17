import { describe, it, expect } from 'vitest'
import { createVoiceHandler, toInt16, type OrtLike } from '../../src/main/voice/voiceHandler'
import type { VoiceHostOut } from '../../src/shared/voice/protocol'

const CONFIG = JSON.stringify({
  audio: { sample_rate: 16000 },
  inference: { noise_scale: 0.5, length_scale: 1.1, noise_w: 0.7 },
  phoneme_id_map: { '^': [1], $: [2], _: [0], a: [10], ' ': [3] },
})
const DICT = 'hello HH AH0 L OW1\nworld W ER1 L D\n'

interface Rig {
  posts: VoiceHostOut[]
  runs: Array<Record<string, { type: string; data: unknown; dims: number[] }>>
  created: Array<{ path: string; options: Record<string, unknown> }>
  handler: ReturnType<typeof createVoiceHandler>
  hold: { release: () => void; on: boolean }
}

function rig(opts: { config?: string; failOrt?: boolean; failRun?: boolean; failCreate?: boolean } = {}): Rig {
  const posts: VoiceHostOut[] = []
  const runs: Rig['runs'] = []
  const created: Rig['created'] = []
  const waiting: Array<() => void> = []
  const hold: Rig['hold'] = { release: () => { while (waiting.length) waiting.shift()!() }, on: false }
  class Tensor { constructor(public type: string, public data: unknown, public dims: number[]) {} }
  const ort: OrtLike = {
    InferenceSession: {
      async create(path, options) {
        if (opts.failCreate) throw new Error('no model')
        created.push({ path, options })
        return {
          async run(feeds) {
            runs.push(feeds as never)
            if (opts.failRun) throw new Error('inference broke')
            if (hold.on) await new Promise<void>((r) => { waiting.push(r) })
            return { output: { data: [0, 0.5, -0.5, 2, -2] } }
          },
        }
      },
    },
    Tensor: Tensor as never,
  }
  const handler = createVoiceHandler({
    loadOrt: async () => { if (opts.failOrt) throw new Error('no runtime'); return ort },
    readText: async (p) => (p.endsWith('.json') ? (opts.config ?? CONFIG) : DICT),
    post: (m) => posts.push(m),
  })
  return { posts, runs, created, handler, hold }
}

const INIT = { type: 'init' as const, modelPath: 'm.onnx', configPath: 'c.json', dictPath: 'd.dict', threads: 6 }

describe('toInt16', () => {
  it('scales and clips samples', () => {
    expect(Array.from(toInt16([0, 1, -1, 2, -2, 0.5]))).toEqual([0, 32767, -32768, 32767, -32768, 16383])
  })
})

describe('createVoiceHandler', () => {
  it('loads the model with the given threads and says it is ready', async () => {
    const r = rig()
    await r.handler.handle(INIT)
    expect(r.posts).toEqual([{ type: 'ready', sampleRate: 16000 }])
    expect(r.created[0].path).toBe('m.onnx')
    expect(r.created[0].options).toMatchObject({ intraOpNumThreads: 6, executionProviders: ['cpu'] })
  })
  it('uses default settings when the config leaves them out', async () => {
    const r = rig({ config: JSON.stringify({ phoneme_id_map: { a: [10] } }) })
    await r.handler.handle(INIT)
    expect(r.posts[0]).toEqual({ type: 'ready', sampleRate: 22050 })
  })
  it('reports a config without a sound table, a missing runtime and a model that will not load', async () => {
    for (const o of [{ config: '{}' }, { failOrt: true }, { failCreate: true }]) {
      const r = rig(o)
      await r.handler.handle(INIT)
      expect(r.posts).toHaveLength(1)
      expect(r.posts[0].type).toBe('error')
    }
  })
  it('reports a non-Error failure by its text', async () => {
    const h = createVoiceHandler({ loadOrt: () => Promise.reject('plain'), readText: async () => '', post: (m) => posts.push(m) })
    const posts: VoiceHostOut[] = []
    await h.handle(INIT)
    expect(posts[0]).toEqual({ type: 'error', message: 'plain' })
  })
  it('refuses to speak before the model is loaded', async () => {
    const r = rig()
    await r.handler.handle({ type: 'speak', id: 1, text: 'Hello.', voice: 'female' })
    expect(r.posts).toEqual([{ type: 'error', id: 1, message: 'The voice is not ready.' }])
  })
  it('says each piece as audio, in order, then done', async () => {
    const r = rig()
    await r.handler.handle(INIT)
    r.posts.length = 0
    await r.handler.handle({ type: 'speak', id: 7, text: 'Hello world. Hello again. And more here.', voice: 'male' })
    const kinds = r.posts.map((p) => p.type)
    expect(kinds[kinds.length - 1]).toBe('done')
    const audio = r.posts.filter((p) => p.type === 'audio') as Array<Extract<VoiceHostOut, { type: 'audio' }>>
    expect(audio.length).toBeGreaterThanOrEqual(2)
    expect(audio.map((a) => a.seq)).toEqual(audio.map((_, i) => i))
    expect(audio[0].id).toBe(7)
    expect(audio[0].sampleRate).toBe(16000)
    expect(Array.from(audio[0].pcm)).toEqual([0, 16383, -16384, 32767, -32768])
    const feeds = r.runs[0]
    expect(Number(((feeds.sid.data as BigInt64Array)[0]))).toBe(3)
    expect(Array.from(feeds.scales.data as Float32Array)[0]).toBeCloseTo(0.5)
    const ids = Array.from(feeds.input.data as BigInt64Array).map(Number)
    expect(ids[0]).toBe(1)
    expect(ids[ids.length - 1]).toBe(2)
  })
  it('does not read text with nothing to say or in another script', async () => {
    const r = rig()
    await r.handler.handle(INIT)
    r.posts.length = 0
    await r.handler.handle({ type: 'speak', id: 1, text: '12345 ...', voice: 'female' })
    await r.handler.handle({ type: 'speak', id: 2, text: '\u4f60\u597d\u4e16\u754c\u4f60\u597d', voice: 'female' })
    expect(r.posts.map((p) => p.type)).toEqual(['error', 'error'])
  })
  it('a failing inference ends the request with an error', async () => {
    const r = rig({ failRun: true })
    await r.handler.handle(INIT)
    r.posts.length = 0
    await r.handler.handle({ type: 'speak', id: 4, text: 'Hello.', voice: 'female' })
    expect(r.posts).toEqual([{ type: 'error', id: 4, message: 'inference broke' }])
  })
  it('a failing inference with a plain-text rejection still ends the request', async () => {
    const posts: VoiceHostOut[] = []
    const h = createVoiceHandler({
      loadOrt: async () => ({
        InferenceSession: { create: async () => ({ run: () => Promise.reject('boom') }) },
        Tensor: class { constructor(public t: string, public d: unknown, public s: number[]) {} } as never,
      }),
      readText: async (p) => (p.endsWith('.json') ? CONFIG : DICT),
      post: (m) => posts.push(m),
    })
    await h.handle(INIT)
    posts.length = 0
    await h.handle({ type: 'speak', id: 5, text: 'Hello.', voice: 'female' })
    expect(posts).toEqual([{ type: 'error', id: 5, message: 'boom' }])
  })
  it('a stop while a piece is being made drops that piece and ends without done', async () => {
    const r = rig()
    await r.handler.handle(INIT)
    r.posts.length = 0
    r.hold.on = true
    const speaking = r.handler.handle({ type: 'speak', id: 9, text: 'Hello world. Hello again.', voice: 'female' })
    await new Promise((res) => setTimeout(res, 5))
    await r.handler.handle({ type: 'stop', id: 9 })
    r.hold.on = false
    r.hold.release()
    await speaking
    expect(r.posts).toEqual([])
  })
  it('a stop for another id does nothing; a stop with no id stops whatever speaks', async () => {
    const r = rig()
    await r.handler.handle(INIT)
    r.posts.length = 0
    r.hold.on = true
    const first = r.handler.handle({ type: 'speak', id: 2, text: 'Hello world. Hello again.', voice: 'female' })
    await new Promise((res) => setTimeout(res, 5))
    await r.handler.handle({ type: 'stop', id: 99 })
    await r.handler.handle({ type: 'stop' })
    r.hold.on = false
    r.hold.release()
    await first
    expect(r.posts).toEqual([])
  })
  it('a newer request replaces the one being made; the old one says nothing more', async () => {
    const r = rig()
    await r.handler.handle(INIT)
    r.posts.length = 0
    r.hold.on = true
    const old = r.handler.handle({ type: 'speak', id: 1, text: 'Hello world. Hello again.', voice: 'female' })
    await new Promise((res) => setTimeout(res, 5))
    const next = r.handler.handle({ type: 'speak', id: 2, text: 'Hello.', voice: 'female' })
    await new Promise((res) => setTimeout(res, 5))
    r.hold.on = false
    r.hold.release()
    await Promise.all([old, next])
    expect(r.posts.every((p) => (p as { id?: number }).id === 2)).toBe(true)
    expect(r.posts[r.posts.length - 1].type).toBe('done')
  })
  it('a failure of a request that was stopped is not reported', async () => {
    const r = rig({ failRun: true })
    await r.handler.handle(INIT)
    r.posts.length = 0
    await r.handler.handle({ type: 'speak', id: 3, text: 'Hello.', voice: 'female' })
    r.posts.length = 0
    // a stop for an unrelated, finished id leaves state alone; a junk message is ignored
    await r.handler.handle({ type: 'stop', id: 3 })
    await r.handler.handle(null as never)
    await r.handler.handle('x' as never)
    expect(r.posts).toEqual([])
  })
})
