// OF-24 P3: while keys arrive, main sends the page at most one world progress push per PROGRESS_TYPING_GAP_MS (the
// newest of each project's, none lost at the end); with nobody typing every push goes at once, as before.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createProgressPacer, PROGRESS_TYPING_GAP_MS, PROGRESS_TYPING_WINDOW_MS } from '../../src/main/world/progressPacer'

type P = { root: string; projectKey: string; stage: string; pct: number }
const ev = (projectKey: string, pct: number): P => ({ root: 'C:/r', projectKey, stage: 'boundaries', pct })

let typedAt = Number.NEGATIVE_INFINITY
const msSinceTyping = () => Date.now() - typedAt
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
  typedAt = Number.NEGATIVE_INFINITY
})
afterEach(() => vi.useRealTimers())

describe('createProgressPacer', () => {
  it('pins the numbers: at most 4 a second while typing, typing meaning a key in the last second', () => {
    expect(PROGRESS_TYPING_GAP_MS).toBe(250)
    expect(PROGRESS_TYPING_WINDOW_MS).toBe(1_000)
  })

  it('with nobody typing, every push goes at once and no timer is left', () => {
    const sent: P[] = []
    const p = createProgressPacer<P>((e) => void sent.push(e), { msSinceTyping })
    for (let i = 0; i < 50; i++) p.push(ev('k', i))
    expect(sent).toHaveLength(50)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('while keys arrive: at most one send per gap, the newest of each project, and the last one always arrives', () => {
    const sent: P[] = []
    const p = createProgressPacer<P>((e) => void sent.push(e), { msSinceTyping })
    // 2 s of progress every 10 ms, keys every 50 ms
    for (let t = 0; t < 2_000; t += 10) {
      if (t % 50 === 0) typedAt = Date.now()
      p.push(ev('k', t / 20))
      if (t % 30 === 0) p.push(ev('j', t / 20))
      vi.advanceTimersByTime(10)
    }
    vi.advanceTimersByTime(PROGRESS_TYPING_GAP_MS)
    // At most one batch per gap (each batch holds one event per project).
    const sendsPerGap = 2 * Math.ceil(2_000 / PROGRESS_TYPING_GAP_MS + 1)
    expect(sent.length).toBeLessThanOrEqual(sendsPerGap)
    expect(sent.filter((e) => e.projectKey === 'k').at(-1)?.pct).toBe(1_990 / 20)
    expect(sent.filter((e) => e.projectKey === 'j').at(-1)?.pct).toBe(1_980 / 20)
    // Each project's percentages still only rise.
    for (const key of ['k', 'j']) {
      const pcts = sent.filter((e) => e.projectKey === key).map((e) => e.pct)
      expect(pcts).toEqual([...pcts].sort((a, b) => a - b))
    }
    expect(vi.getTimerCount()).toBe(0)
  })

  it('flush sends what waits at once (before an updated push), and dispose drops it', () => {
    const sent: P[] = []
    const p = createProgressPacer<P>((e) => void sent.push(e), { msSinceTyping })
    typedAt = Date.now()
    p.push(ev('k', 1))
    p.push(ev('k', 2))
    expect(sent.map((e) => e.pct)).toEqual([1])
    p.flush()
    expect(sent.map((e) => e.pct)).toEqual([1, 2])
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(PROGRESS_TYPING_GAP_MS)
    p.push(ev('k', 3))
    p.push(ev('k', 4))
    p.dispose()
    vi.advanceTimersByTime(PROGRESS_TYPING_GAP_MS * 4)
    expect(sent.map((e) => e.pct)).toEqual([1, 2, 3])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a typing clock that throws is nobody typing: every push goes at once', () => {
    const sent: P[] = []
    const p = createProgressPacer<P>((e) => void sent.push(e), {
      msSinceTyping: () => {
        throw new Error('no clock')
      },
    })
    for (let i = 0; i < 5; i++) p.push(ev('k', i))
    expect(sent).toHaveLength(5)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a send that throws (a window gone) breaks nothing', () => {
    const p = createProgressPacer<P>(() => {
      throw new Error('destroyed')
    }, { msSinceTyping })
    typedAt = Date.now()
    expect(() => p.push(ev('k', 1))).not.toThrow()
    expect(() => p.push(ev('k', 2))).not.toThrow()
    expect(() => vi.advanceTimersByTime(PROGRESS_TYPING_GAP_MS)).not.toThrow()
  })
})
