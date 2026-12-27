import { describe, it, expect, vi } from 'vitest'
import { createSmartScorer, type EmbedFn } from '../../../src/main/brain/smartScores'

const embedder = (): { fn: EmbedFn; calls: Array<{ n: number; isQuery: boolean }> } => {
  const calls: Array<{ n: number; isQuery: boolean }> = []
  const fn: EmbedFn = async (texts, opts) => {
    calls.push({ n: texts.length, isQuery: opts?.isQuery === true })
    return texts.map((t) => (t === 'a' ? [1, 0] : t === 'b' ? [0, 1] : t === 'zero' ? [0, 0] : [1, 0]))
  }
  return { fn, calls }
}

describe('smart scores', () => {
  it('scores every part against the question by cosine', async () => {
    const { fn } = embedder()
    const s = createSmartScorer(fn)
    const out = await s.scores('k', ['a', 'b', 'zero'], 'q', 1000)
    expect(out).toEqual([1, 0, 0])
  })
  it('embeds a world once per key, and of a changed one only the parts whose text is new', async () => {
    const parts: string[][] = []
    const s = createSmartScorer(async (texts, opts) => {
      if (!opts?.isQuery) parts.push([...texts])
      return texts.map((t) => (t === 'b' ? [0, 1] : [1, 0]))
    })
    s.warm('k', ['a', 'b', 'a'])
    expect(await s.scores('k', ['a', 'b', 'a'], 'q1', 1000)).toEqual([1, 0, 1])
    await s.scores('k', ['a', 'b', 'a'], 'q2', 1000)
    expect(parts, 'a text two parts share is embedded once').toEqual([['a', 'b']])
    expect(await s.scores('k2', ['b', 'c'], 'q', 1000)).toEqual([0, 1])
    expect(parts).toEqual([['a', 'b'], ['c']])
    // The latest world's texts alone are kept.
    await s.scores('k3', ['a'], 'q', 1000)
    expect(parts).toEqual([['a', 'b'], ['c'], ['a']])
  })
  it('a world that changes while it is being embedded goes on from what is done, never both at once', async () => {
    const waiting: Array<() => void> = []
    const parts: string[][] = []
    const s = createSmartScorer(async (texts, opts) => {
      if (opts?.isQuery) return [[1, 0]]
      parts.push([...texts])
      await new Promise<void>((r) => waiting.push(r))
      return texts.map(() => [1, 0])
    })
    const old = Array.from({ length: 40 }, (_, i) => `part ${i}`)
    const next = [...old, 'new']
    s.warm('k', old)
    await vi.waitFor(() => expect(waiting).toHaveLength(1))
    s.warm('k2', next)
    await new Promise((r) => setTimeout(r, 10))
    expect(parts, 'the new one waits for the piece under way').toHaveLength(1)
    const done = s.scores('k2', next, 'q', 5000)
    while (parts.flat().length < next.length || waiting.length) { waiting.shift()?.(); await new Promise((r) => setTimeout(r, 0)) }
    expect(await done).toHaveLength(41)
    expect(parts.flat().sort(), 'each part once').toEqual([...next].sort())
  })
  it('tries a world again after its vectors failed', async () => {
    let up = false
    const s = createSmartScorer(async (t) => t.map(() => (up ? [1, 0] : null)))
    expect(await s.scores('k', ['a'], 'q', 100)).toBeUndefined()
    up = true
    expect(await s.scores('k', ['a'], 'q', 100)).toEqual([1])
  })
  it('gives nothing when the vectors are not ready in time', async () => {
    vi.useFakeTimers()
    const s = createSmartScorer(() => new Promise(() => undefined))
    const p = s.scores('k', ['a'], 'q', 50)
    await vi.advanceTimersByTimeAsync(60)
    expect(await p).toBeUndefined()
    vi.useRealTimers()
  })
  it('gives nothing when the question itself is not embedded in time: one limit for the parts and the question together', async () => {
    vi.useFakeTimers()
    try {
      // The parts are ready; the question waits on a worker kept busy.
      const s = createSmartScorer((t, o) => (o?.isQuery ? new Promise(() => undefined) : Promise.resolve(t.map(() => [1, 0]))))
      let out: number[] | undefined | 'waiting' = 'waiting'
      void s.scores('k', ['a'], 'q', 50).then((r) => { out = r })
      await vi.advanceTimersByTimeAsync(60)
      expect(out).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })
  it('gives nothing when the embedder fails, misses a row, or fails on the question', async () => {
    expect(await createSmartScorer(async () => { throw new Error('x') }).scores('k', ['a'], 'q', 100)).toBeUndefined()
    expect(await createSmartScorer(async (t) => t.map(() => null)).scores('k', ['a'], 'q', 100)).toBeUndefined()
    expect(await createSmartScorer(async (t) => t.slice(0, 0)).scores('k', ['a'], 'q', 100)).toBeUndefined()
    let n = 0
    const flaky = createSmartScorer(async (t) => { if (++n === 2) throw new Error('q'); return t.map(() => [1, 0]) })
    expect(await flaky.scores('k', ['a'], 'q', 100)).toBeUndefined()
    const nullQuery = createSmartScorer(async (t, o) => (o?.isQuery ? [null] : t.map(() => [1, 0])))
    expect(await nullQuery.scores('k', ['a'], 'q', 100)).toBeUndefined()
  })
})
