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
  it('embeds a world once per key, and again for a changed one', async () => {
    const { fn, calls } = embedder()
    const s = createSmartScorer(fn)
    s.warm('k', ['a', 'b'])
    await s.scores('k', ['a', 'b'], 'q1', 1000)
    await s.scores('k', ['a', 'b'], 'q2', 1000)
    expect(calls.filter((c) => !c.isQuery)).toHaveLength(1)
    await s.scores('k2', ['a'], 'q', 1000)
    expect(calls.filter((c) => !c.isQuery)).toHaveLength(2)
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
