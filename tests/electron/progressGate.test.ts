// progressGate: what the window is sent of a compile's progress. At most one report a project every PROGRESS_MIN_MS,
// always the latest, a new stage at once, and nothing after the project's `updated`. Counted on a fake clock, never
// timed.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { progressGate, PROGRESS_MIN_MS } from '../../src/main/world/progressGate'
import type { WorldProgressEvent } from '../../src/shared/world/types'

const ev = (pct: number, stage = 'boundaries', projectKey = 'k'): WorldProgressEvent => ({ root: 'C:/repo', projectKey, stage, pct })
const pcts = (send: ReturnType<typeof vi.fn>): number[] => send.mock.calls.map((c) => (c[0] as WorldProgressEvent).pct)

describe('progressGate', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('a compile that reports every millisecond for a second is sent about one report per interval, the last one included', () => {
    const send = vi.fn()
    const gate = progressGate(send)
    for (let i = 0; i < 1000; i++) {
      gate.push(ev(5 + i * 0.035))
      vi.advanceTimersByTime(1)
    }
    vi.advanceTimersByTime(PROGRESS_MIN_MS)
    // 1000 reports over 1000 ms: the first at once, then one an interval.
    expect(send.mock.calls.length).toBeGreaterThanOrEqual(1000 / PROGRESS_MIN_MS)
    expect(send.mock.calls.length).toBeLessThanOrEqual(1000 / PROGRESS_MIN_MS + 2)
    expect(pcts(send).at(-1)).toBeCloseTo(5 + 999 * 0.035)
    // Only ever rising: skipped, never reordered.
    const seen = pcts(send)
    expect([...seen].sort((a, b) => a - b)).toEqual(seen)
  })

  it('sends the first report at once, holds the next and sends the latest held when the interval is up', () => {
    const send = vi.fn()
    const gate = progressGate(send)
    gate.push(ev(5))
    expect(pcts(send)).toEqual([5])
    vi.advanceTimersByTime(10)
    gate.push(ev(6))
    gate.push(ev(7))
    expect(pcts(send)).toEqual([5])
    vi.advanceTimersByTime(PROGRESS_MIN_MS - 11)
    expect(pcts(send)).toEqual([5])
    vi.advanceTimersByTime(1)
    expect(pcts(send)).toEqual([5, 7])
    // Nothing more is held: the timer sends nothing again.
    vi.advanceTimersByTime(PROGRESS_MIN_MS * 3)
    expect(pcts(send)).toEqual([5, 7])
  })

  it('a report that comes after the interval is sent at once', () => {
    const send = vi.fn()
    const gate = progressGate(send)
    gate.push(ev(5))
    vi.advanceTimersByTime(PROGRESS_MIN_MS)
    gate.push(ev(9))
    expect(pcts(send)).toEqual([5, 9])
  })

  it('a new stage is sent at once, and replaces what was held for the old one', () => {
    const send = vi.fn()
    const gate = progressGate(send)
    gate.push(ev(30))
    vi.advanceTimersByTime(5)
    gate.push(ev(39))
    gate.push(ev(45, 'grouping'))
    expect(send.mock.calls.map((c) => [(c[0] as WorldProgressEvent).stage, (c[0] as WorldProgressEvent).pct])).toEqual([['boundaries', 30], ['grouping', 45]])
    vi.advanceTimersByTime(PROGRESS_MIN_MS * 2)
    expect(pcts(send)).toEqual([30, 45])
  })

  it("end(): what is held for the project is never sent after its updated, and its next run's first report goes at once", () => {
    const send = vi.fn()
    const gate = progressGate(send)
    gate.push(ev(5))
    vi.advanceTimersByTime(1)
    gate.push(ev(99))
    gate.end('k')
    vi.advanceTimersByTime(PROGRESS_MIN_MS * 2)
    expect(pcts(send)).toEqual([5])
    gate.push(ev(0, 'structure'))
    expect(pcts(send)).toEqual([5, 0])
    gate.end('unknown') // a project with nothing held: nothing happens
    expect(pcts(send)).toEqual([5, 0])
  })

  it('projects are gated apart: one compile never holds back another', () => {
    const send = vi.fn()
    const gate = progressGate(send)
    gate.push(ev(5, 'boundaries', 'a'))
    gate.push(ev(5, 'boundaries', 'b'))
    vi.advanceTimersByTime(1)
    gate.push(ev(6, 'boundaries', 'a'))
    gate.end('b')
    vi.advanceTimersByTime(PROGRESS_MIN_MS)
    expect(send.mock.calls.map((c) => [(c[0] as WorldProgressEvent).projectKey, (c[0] as WorldProgressEvent).pct])).toEqual([['a', 5], ['b', 5], ['a', 6]])
  })

  it('dispose(): nothing held is sent afterwards', () => {
    const send = vi.fn()
    const gate = progressGate(send)
    gate.push(ev(5))
    gate.push(ev(6))
    gate.dispose()
    vi.advanceTimersByTime(PROGRESS_MIN_MS * 2)
    expect(pcts(send)).toEqual([5])
  })

  it('takes its clock and timers from deps when given', () => {
    let t = 1000
    const timers: Array<() => void> = []
    const cleared: unknown[] = []
    const send = vi.fn()
    const gate = progressGate(send, { now: () => t, setTimer: (fn) => (timers.push(fn), timers.length), clearTimer: (h) => cleared.push(h) })
    gate.push(ev(5))
    t += 1
    gate.push(ev(6))
    expect(timers).toHaveLength(1)
    timers[0]()
    expect(pcts(send)).toEqual([5, 6])
    t += 1
    gate.push(ev(7))
    gate.end('k')
    expect(cleared).toEqual([2])
  })
})
