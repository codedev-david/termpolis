// loopDelayBridge: the watch that covers what Node's event-loop-delay histogram cannot see around a reset
// (OF-15 in typingTrace.ts, OF-40 in loopGovernor.ts). Every edge is run on a hand-driven timer queue and clock;
// one test runs the real histogram on the real loop. Control: a watch on a histogram whose count never moves must
// NOT end early, so "ended when the count moved" cannot pass by ending on every poll.
import { describe, it, expect, vi } from 'vitest'
import { monitorEventLoopDelay } from 'perf_hooks'
import { watchUntilRecorded, WATCH_MIN_POLLS, WATCH_CAP_MS } from '../../src/main/loopDelayBridge'

function rig(count: number | undefined = 0) {
  const h: { count?: number } = { count }
  let t = 0
  const queue: Array<() => void> = []
  const cleared: unknown[] = []
  const unrefs = { n: 0 }
  const timing = {
    now: () => t,
    setTimeout: (fn: () => void, ms: number) => { expect(ms).toBe(1); queue.push(fn); return { id: queue.length, unref: () => { unrefs.n++ } } },
    clearTimeout: (handle: unknown) => { cleared.push(handle) },
  }
  const gaps: number[] = []
  const done = vi.fn()
  return {
    h, queue, cleared, unrefs, timing, gaps, done,
    advance: (ms: number) => { t += ms },
    run: () => { const fn = queue.shift(); fn?.() },
  }
}

describe('watchUntilRecorded', () => {
  it('reports every gap from the start, and ends once the count moves past its starting value', () => {
    const r = rig(3)
    const cancel = watchUntilRecorded(r.h, { onGap: (g) => r.gaps.push(g), done: r.done }, r.timing)
    expect(cancel).not.toBeNull()
    expect(r.unrefs.n).toBe(1) // never keeps the process alive
    r.advance(2); r.run()
    r.advance(300); r.run() // a block: the poll is late by it
    expect(r.done).not.toHaveBeenCalled()
    r.h.count = 4
    r.advance(1); r.run()
    expect(r.gaps).toEqual([2, 300, 1])
    expect(r.done).toHaveBeenCalledTimes(1)
    expect(r.queue).toHaveLength(0)
    cancel!() // after the end: nothing to clear
    expect(r.cleared).toHaveLength(0)
  })

  it('CONTROL: a count that never moves is given up on only after the minimum polls AND the time cap', () => {
    const r = rig(0)
    watchUntilRecorded(r.h, { onGap: () => undefined, done: r.done }, r.timing)
    r.advance(10 * WATCH_CAP_MS) // the time is spent at once, the polls are not
    for (let i = 0; i < WATCH_MIN_POLLS - 1; i++) r.run()
    expect(r.done).not.toHaveBeenCalled()
    r.run()
    expect(r.done).toHaveBeenCalledTimes(1)
    const q = rig(0)
    watchUntilRecorded(q.h, { onGap: () => undefined, done: q.done }, q.timing)
    for (let i = 0; i < 3 * WATCH_MIN_POLLS; i++) q.run() // many polls, no time
    expect(q.done).not.toHaveBeenCalled()
    q.advance(WATCH_CAP_MS); q.run()
    expect(q.done).toHaveBeenCalledTimes(1)
  })

  it('stopped() ends it on the next poll; cancel() clears the pending timer and never calls done', () => {
    const r = rig(0)
    let stop = false
    watchUntilRecorded(r.h, { onGap: () => undefined, done: r.done, stopped: () => stop }, r.timing)
    r.run()
    stop = true
    r.run()
    expect(r.done).toHaveBeenCalledTimes(1)
    const c = rig(0)
    const cancel = watchUntilRecorded(c.h, { onGap: (g) => c.gaps.push(g), done: c.done }, c.timing)!
    cancel()
    expect(c.cleared).toHaveLength(1)
    c.run() // a timer that fires anyway does nothing
    cancel() // twice is fine
    expect(c.gaps).toEqual([])
    expect(c.done).not.toHaveBeenCalled()
    expect(c.cleared).toHaveLength(1)
  })

  it('nothing to wait on: no count, a count that throws, a clock or a timer that throws all answer null', () => {
    expect(watchUntilRecorded({}, { onGap: () => undefined }, rig().timing)).toBeNull()
    const thrower = Object.defineProperty({}, 'count', { get: () => { throw new Error('gone') } })
    expect(watchUntilRecorded(thrower, { onGap: () => undefined }, rig().timing)).toBeNull()
    expect(watchUntilRecorded({ count: 0 }, { onGap: () => undefined }, { ...rig().timing, now: () => { throw new Error('x') } })).toBeNull()
    expect(watchUntilRecorded({ count: 0 }, { onGap: () => undefined }, { ...rig().timing, setTimeout: () => { throw new Error('x') } })).toBeNull()
  })

  it('a throwing onGap, done, clearTimeout or count mid-watch never escapes a timer callback', () => {
    const r = rig(0)
    const done = vi.fn(() => { throw new Error('caller') })
    watchUntilRecorded(r.h, { onGap: () => { throw new Error('fold') }, done }, r.timing)
    r.h.count = 1
    expect(() => r.run()).not.toThrow()
    expect(done).toHaveBeenCalledTimes(1)
    const b = rig(0)
    watchUntilRecorded(b.h, { onGap: () => undefined, done: b.done }, b.timing)
    Object.defineProperty(b.h, 'count', { get: () => { throw new Error('gone') } })
    expect(() => b.run()).not.toThrow()
    expect(b.done).toHaveBeenCalledTimes(1)
    const c = rig(0)
    const cancel = watchUntilRecorded(c.h, { onGap: () => undefined }, { ...c.timing, clearTimeout: () => { throw new Error('x') } })!
    expect(() => cancel()).not.toThrow()
  })

  it('a timer that cannot be re-armed ends the watch; a handle without unref, or whose unref throws, is fine', () => {
    const queue: Array<() => void> = []
    let armed = 0
    const done = vi.fn()
    watchUntilRecorded({ count: 0 }, { onGap: () => undefined, done }, {
      now: () => 0,
      setTimeout: (fn) => { if (armed++ > 0) throw new Error('no timers'); queue.push(fn); return null },
    })
    expect(() => queue.shift()!()).not.toThrow()
    expect(done).toHaveBeenCalledTimes(1)
    const cleared: unknown[] = []
    const cancelNull = watchUntilRecorded({ count: 0 }, { onGap: () => undefined }, {
      now: () => 0, setTimeout: () => null, clearTimeout: (x) => { cleared.push(x) },
    })!
    cancelNull() // a null handle is nothing to clear
    expect(cleared).toEqual([])
    const q2: Array<() => void> = []
    const h = { count: 0 }
    const done2 = vi.fn()
    watchUntilRecorded(h, { onGap: () => undefined, done: done2 }, {
      now: () => 0,
      setTimeout: (fn) => { q2.push(fn); return { unref: () => { throw new Error('x') } } },
    })
    h.count = 1
    q2.shift()!()
    expect(done2).toHaveBeenCalledTimes(1)
  })

  it('the defaults: real timers and clock with the REAL histogram end once it records, and cancel works', async () => {
    const h = monitorEventLoopDelay({ resolution: 10 })
    h.enable()
    try {
      const gaps: number[] = []
      await new Promise<void>((resolve) => { watchUntilRecorded(h, { onGap: (g) => gaps.push(g), done: resolve }) })
      expect(gaps.length).toBeGreaterThan(0)
      expect(h.count).toBeGreaterThan(0)
      h.reset()
      const cancel = watchUntilRecorded(h, { onGap: () => undefined })!
      expect(() => cancel()).not.toThrow()
    } finally { h.disable() }
  })
})
