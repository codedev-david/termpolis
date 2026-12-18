// The on-page AI's runtime: loading the weights from the page's blocks, phrasing a validated answer, and every way it
// falls back (not ready, a refusal, a timeout, a failing runtime, a newer question, a stop). A fake brain, no weights.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AskEntry, AskHit } from '../../../src/shared/world/askIndex'
import { BRAIN_MAX_NEW_TOKENS } from '../../../src/shared/brain/config'
import { PAGE_AI_MODEL } from '../../../src/shared/world/ask/pageAiModel'
import type { Brain, BrainRequest, BrainSession } from '../../../src/world-export/brain/createBrain'
import { startPageAi, type PageAiDeps } from '../../../src/world-export/pageAi'

const entry = (id: string, kind: AskEntry['kind'], name: string, text: string): AskEntry => ({ id, kind, name, first: `${name} first`, text, test: false })
const ENTRIES: AskEntry[] = [
  entry('b1', 'building', 'Memory store', 'The memory store keeps notes in sqlite for 30 days'),
  entry('b2', 'building', 'Billing', 'Billing sends invoices'),
  entry('t1', 'term', 'sqlite', 'sqlite small database'),
]
const HITS: AskHit[] = [
  { id: 'b1', kind: 'building', name: 'Memory store', first: 'Memory store first' },
  { id: 't1', kind: 'term', name: 'sqlite', first: 'sqlite first' },
]
const GOOD = JSON.stringify({ answer: 'The memory store keeps notes in sqlite for 30 days.', cites: ['E1', 'E2'] })

const enc = (v: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(v))
const META = { v: 1, id: PAGE_AI_MODEL.id, chunks: 2, bytes: 6 }
function blocks(over: Record<string, Uint8Array | null> = {}): PageAiDeps['load'] {
  const all: Record<string, Uint8Array | null> = {
    brain: enc(META), brainwasm: new Uint8Array([0, 97, 115, 109]), brain0: new Uint8Array([1, 2, 3]), brain1: new Uint8Array([4, 5, 6]), ...over,
  }
  return vi.fn(async (id: string) => all[id] ?? null)
}

interface Fake { brain: Brain; start: ReturnType<typeof vi.fn>; session: BrainSession; complete: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> }
function fake(complete: (req: BrainRequest) => Promise<string> = async () => GOOD): Fake {
  const completeFn = vi.fn(complete)
  const dispose = vi.fn(async () => undefined)
  const session: BrainSession = { complete: completeFn, dispose }
  const start = vi.fn(async () => session)
  return { brain: { start }, start, session, complete: completeFn, dispose }
}

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

let clock = 0
const now = (): number => clock

beforeEach(() => { clock = 1000 })
afterEach(() => { vi.useRealTimers() })

describe('startPageAi loading', () => {
  it('reads the meta, the wasm and every weights block, starts the brain with them, and becomes ready', async () => {
    const f = fake()
    const load = blocks()
    const states: string[] = []
    const ai = startPageAi({ load, brain: f.brain, now })
    ai.onState((s) => states.push(s))
    expect(ai.state()).toBe('loading')
    clock = 4500
    expect(await ai.ready).toBe('ready')
    expect(states).toEqual(['ready'])
    expect(load).toHaveBeenCalledTimes(4)
    const arg = f.start.mock.calls[0][0] as { wasm: Uint8Array; model: Blob; contextTokens: number }
    expect(Array.from(arg.wasm)).toEqual([0, 97, 115, 109])
    expect(arg.model.size).toBe(6)
    expect(arg.contextTokens).toBe(PAGE_AI_MODEL.contextTokens)
    expect(ai.stats()).toEqual({ state: 'ready', readyMs: 3500, answers: [] })
  })

  it('waits for `after` (the first paint) before it reads anything', async () => {
    const f = fake()
    const load = blocks()
    const gate = deferred<void>()
    const ai = startPageAi({ load, brain: f.brain, after: gate.promise })
    await new Promise((r) => setTimeout(r, 5))
    expect(load).not.toHaveBeenCalled()
    gate.resolve()
    expect(await ai.ready).toBe('ready')
  })

  it.each([
    ['no brain block', { brain: null }],
    ['a meta that is not a brain meta', { brain: enc({ v: 2 }) }],
    ['a meta that is not JSON', { brain: new Uint8Array([123]) }],
    ['no wasm block', { brainwasm: null }],
    ['a missing weights block', { brain1: null }],
    ['weights of the wrong size', { brain1: new Uint8Array([4, 5]) }],
  ])('fails, never throws, on %s', async (_, over) => {
    const f = fake()
    const ai = startPageAi({ load: blocks(over), brain: f.brain })
    expect(await ai.ready).toBe('failed')
    expect(ai.state()).toBe('failed')
    expect(f.start).not.toHaveBeenCalled()
    expect(await ai.phrase('q', HITS, ENTRIES)).toBeNull()
  })

  it('fails when the runtime cannot load the model, and when `after` rejects', async () => {
    const bad: Brain = { start: vi.fn(async () => { throw new Error('wasm') }) }
    expect(await startPageAi({ load: blocks(), brain: bad }).ready).toBe('failed')
    const ai = startPageAi({ load: blocks(), brain: fake().brain, after: Promise.reject(new Error('x')) })
    expect(await ai.ready).toBe('failed')
  })

  it('stops reading when stopped part-way, and frees a model that finished loading after the stop', async () => {
    const gate = deferred<void>()
    const f = fake()
    const stopMid = startPageAi({ load: blocks(), brain: f.brain, after: gate.promise })
    stopMid.stop()
    gate.resolve()
    expect(await stopMid.ready).toBe('stopped')
    expect(f.start).not.toHaveBeenCalled()

    const slow = deferred<BrainSession>()
    const f2 = fake()
    f2.start.mockReturnValue(slow.promise)
    const loadAt = blocks()
    const ai = startPageAi({ load: loadAt, brain: f2.brain })
    await vi.waitFor(() => expect(f2.start).toHaveBeenCalled())
    ai.stop()
    slow.resolve(f2.session)
    expect(await ai.ready).toBe('stopped')
    expect(f2.dispose).toHaveBeenCalledTimes(1)

    // A load that fails after the stop is not a failure: the AI was stopped.
    const late = deferred<BrainSession>()
    const f4 = fake()
    f4.start.mockReturnValue(late.promise)
    const ai4 = startPageAi({ load: blocks(), brain: f4.brain })
    await vi.waitFor(() => expect(f4.start).toHaveBeenCalled())
    ai4.stop()
    late.reject(new Error('wasm'))
    expect(await ai4.ready).toBe('stopped')

    let at = 0
    const load3: PageAiDeps['load'] = async (id) => {
      at++
      if (id === 'brain1') ai3.stop()
      return blocks()(id)
    }
    const f3 = fake()
    const ai3 = startPageAi({ load: load3, brain: f3.brain })
    expect(await ai3.ready).toBe('stopped')
    expect(f3.start).not.toHaveBeenCalled()
    expect(at).toBe(4)
  })
})

describe('phrase', () => {
  it('words an answer from the top parts, and returns it with the cited parts', async () => {
    const f = fake()
    const ai = startPageAi({ load: blocks(), brain: f.brain, now })
    await ai.ready
    const got = await ai.phrase('how long are notes kept', HITS, ENTRIES)
    expect(got).toEqual({
      answer: 'The memory store keeps notes in sqlite for 30 days.',
      cites: [{ id: 'b1', kind: 'building', name: 'Memory store' }, { id: 't1', kind: 'term', name: 'sqlite' }],
    })
    const req = f.complete.mock.calls[0][0] as BrainRequest
    expect(req.prompt).toContain('[E1] Memory store: The memory store keeps notes in sqlite for 30 days')
    expect(req.prompt).toContain('[E2] sqlite: small database')
    expect(req.prompt).toContain('QUESTION\nhow long are notes kept')
    expect(req.grammar).toContain('cite ::= "\\"E1\\"" | "\\"E2\\""')
    expect(req.maxTokens).toBe(BRAIN_MAX_NEW_TOKENS)
    expect(ai.stats().answers).toEqual([{ question: 'how long are notes kept', outcome: 'phrased', firstTokenMs: null, totalMs: 0 }])
  })

  it('uses the hit\'s first line when its entry is not in the index, and carries at most maxParts parts', async () => {
    const f = fake(async () => JSON.stringify({ answer: 'Memory store first.', cites: ['E1'] }))
    const ai = startPageAi({ load: blocks(), brain: f.brain })
    await ai.ready
    const many: AskHit[] = Array.from({ length: 7 }, (_, i) => ({ id: `z${i}`, kind: 'building', name: i === 0 ? 'Memory store' : `Part ${i}`, first: i === 0 ? 'Memory store first' : `first ${i}` }))
    await ai.phrase('q', many, [])
    const prompt = (f.complete.mock.calls[0][0] as BrainRequest).prompt
    expect(prompt).toContain('[E1] Memory store: first')
    expect(prompt).toContain(`[E${PAGE_AI_MODEL.maxParts}] `)
    expect(prompt).not.toContain(`[E${PAGE_AI_MODEL.maxParts + 1}] `)
  })

  it('records when the first word came and how long the answer took', async () => {
    const f = fake(async (req) => { clock += 4000; req.onText?.('{'); clock += 500; req.onText?.('{ "a'); clock += 500; return GOOD })
    const ai = startPageAi({ load: blocks(), brain: f.brain, now })
    await ai.ready
    await ai.phrase('how long are notes kept', HITS, ENTRIES)
    expect(ai.stats().answers[0]).toMatchObject({ outcome: 'phrased', firstTokenMs: 4000, totalMs: 5000 })
  })

  it('returns null with nothing to phrase from, and before the model is ready', async () => {
    const f = fake()
    const gate = deferred<void>()
    const ai = startPageAi({ load: blocks(), brain: f.brain, after: gate.promise })
    expect(await ai.phrase('q', HITS, ENTRIES)).toBeNull()
    gate.resolve()
    await ai.ready
    expect(await ai.phrase('q', [], ENTRIES)).toBeNull()
    expect(f.complete).not.toHaveBeenCalled()
    expect(ai.stats().answers).toEqual([])
  })

  it('shows the extractive answer (null) when the validator refuses, and says why in the stats', async () => {
    const f = fake(async () => JSON.stringify({ answer: 'Billing sends invoices.', cites: ['E1'] }))
    const ai = startPageAi({ load: blocks(), brain: f.brain })
    await ai.ready
    expect(await ai.phrase('how long are notes kept', HITS, ENTRIES)).toBeNull()
    expect(ai.stats().answers[0].outcome).toBe('invented-part')
    expect(ai.state()).toBe('ready')
    f.complete.mockResolvedValueOnce('not json')
    expect(await ai.phrase('again', HITS, ENTRIES)).toBeNull()
    expect(ai.stats().answers[1].outcome).toBe('malformed')
  })

  it('gives up after the time limit, shows the extractive answer, and stays ready', async () => {
    vi.useFakeTimers()
    const f = fake((req) => new Promise((_, reject) => { req.signal?.addEventListener('abort', () => reject(new Error('aborted'))) }))
    const ai = startPageAi({ load: blocks(), brain: f.brain, now })
    await vi.advanceTimersByTimeAsync(0)
    const out = ai.phrase('q', HITS, ENTRIES)
    await vi.advanceTimersByTimeAsync(PAGE_AI_MODEL.timeoutMs + 1)
    expect(await out).toBeNull()
    expect(ai.stats().answers[0].outcome).toBe('timeout')
    expect(ai.state()).toBe('ready')
  })

  it('fails the AI for good, and shows the extractive answer, when the runtime throws', async () => {
    const f = fake(async () => { throw new Error('worker died') })
    const ai = startPageAi({ load: blocks(), brain: f.brain })
    await ai.ready
    const states: string[] = []
    ai.onState((s) => states.push(s))
    expect(await ai.phrase('q', HITS, ENTRIES)).toBeNull()
    expect(ai.stats().answers[0].outcome).toBe('error')
    expect(states).toEqual(['failed'])
    expect(f.dispose).toHaveBeenCalledTimes(1)
    expect(await ai.phrase('q2', HITS, ENTRIES)).toBeNull()
    expect(f.complete).toHaveBeenCalledTimes(1)
  })

  it('drops an answer that a newer question has overtaken, and aborts its generation', async () => {
    const first = deferred<string>()
    let signal: AbortSignal | undefined
    const f = fake((req) => { if (!signal) { signal = req.signal; return first.promise } return Promise.resolve(GOOD) })
    const ai = startPageAi({ load: blocks(), brain: f.brain })
    await ai.ready
    const a = ai.phrase('first question', HITS, ENTRIES)
    await vi.waitFor(() => expect(f.complete).toHaveBeenCalledTimes(1))
    const b = ai.phrase('how long are notes kept', HITS, ENTRIES)
    expect(signal?.aborted).toBe(true)
    first.resolve(GOOD)
    expect(await a).toBeNull()
    expect((await b)?.cites).toHaveLength(2)
    // The superseded one is not even started when a third question has already come.
    const c = ai.phrase('c', HITS, ENTRIES)
    const d = ai.phrase('how long are notes kept', HITS, ENTRIES)
    expect(await c).toBeNull()
    expect(await d).not.toBeNull()
    expect(f.complete).toHaveBeenCalledTimes(3)
  })

  it('stops: the model is freed, the question in flight gets no answer, and nothing more is phrased', async () => {
    const hang = deferred<string>()
    const f = fake((req) => { req.signal?.addEventListener('abort', () => hang.reject(new Error('aborted'))); return hang.promise })
    const ai = startPageAi({ load: blocks(), brain: f.brain })
    await ai.ready
    const states: string[] = []
    ai.onState((s) => states.push(s))
    const out = ai.phrase('q', HITS, ENTRIES)
    await vi.waitFor(() => expect(f.complete).toHaveBeenCalled())
    ai.stop()
    ai.stop()
    expect(await out).toBeNull()
    expect(states).toEqual(['stopped'])
    expect(ai.state()).toBe('stopped')
    expect(f.dispose).toHaveBeenCalledTimes(1)
    expect(ai.stats().answers).toEqual([])
    expect(await ai.phrase('q', HITS, ENTRIES)).toBeNull()
  })

  it('keeps a stop after a failure a no-op', async () => {
    const ai = startPageAi({ load: blocks({ brain: null }), brain: fake().brain })
    await ai.ready
    ai.stop()
    expect(ai.state()).toBe('failed')
  })

  it('drops a finished answer when a stop came during it', async () => {
    const done = deferred<string>()
    const f = fake(() => done.promise)
    const ai = startPageAi({ load: blocks(), brain: f.brain })
    await ai.ready
    const out = ai.phrase('how long are notes kept', HITS, ENTRIES)
    await vi.waitFor(() => expect(f.complete).toHaveBeenCalled())
    ai.stop()
    done.resolve(GOOD)
    expect(await out).toBeNull()
  })
})
