// "Nothing starts within 500 ms of a keystroke." noteTyping() is the only thing on the typing path (one
// store of a number); the waiting is done by background work, under a cap so a busy line never starves it.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { QUIET_MAX_WAIT_MS, QUIET_MS, PULSE_MIN_GAP_MS, msSinceTyping, noteTyping, resetTypingQuiet, setTypingPulse, typingGateStats, whenTypingQuiet } from '../../src/main/typingQuiet'

beforeEach(() => { resetTypingQuiet(); setTypingPulse(null) })

/** A virtual clock whose sleep advances it, so a wait costs no real time. */
function clock(start = 1_000_000) {
  const k = {
    t: start,
    sleeps: [] as number[],
    now: () => k.t,
    sleep: async (ms: number) => { k.sleeps.push(ms); k.t += ms },
  }
  return k
}

describe('noteTyping', () => {
  it('is one number stored: no timer, no promise, no allocation worth the name', () => {
    vi.useFakeTimers()
    try {
      for (let i = 0; i < 10_000; i++) noteTyping(i)
      expect(vi.getTimerCount()).toBe(0)
      expect(msSinceTyping(10_100)).toBe(10_100 - 9_999)
    } finally {
      vi.useRealTimers()
    }
  })

  it('says "never typed" before the first key', () => {
    expect(msSinceTyping(5)).toBe(Number.POSITIVE_INFINITY)
  })
})

describe('whenTypingQuiet', () => {
  it('returns at once, without a timer, when nobody has typed for the quiet period', async () => {
    const k = clock()
    expect(await whenTypingQuiet({ now: k.now, sleep: k.sleep })).toEqual({ waitedMs: 0, capped: false })
    noteTyping(k.t - QUIET_MS - 1)
    expect(await whenTypingQuiet({ now: k.now, sleep: k.sleep })).toEqual({ waitedMs: 0, capped: false })
    expect(k.sleeps).toEqual([])
  })

  it('waits exactly until 500 ms after the last key', async () => {
    const k = clock()
    noteTyping(k.t - 100)
    const r = await whenTypingQuiet({ now: k.now, sleep: k.sleep })
    expect(k.sleeps).toEqual([QUIET_MS - 100])
    expect(r).toEqual({ waitedMs: QUIET_MS - 100, capped: false })
  })

  it('a key typed while it waits starts the quiet period again', async () => {
    const k = clock()
    noteTyping(k.t)
    let typed = 0
    const sleep = async (ms: number): Promise<void> => {
      await k.sleep(ms)
      if (typed++ < 2) noteTyping(k.t - 10) // someone is still typing
    }
    const r = await whenTypingQuiet({ now: k.now, sleep })
    expect(k.sleeps.length).toBe(3)
    expect(r.capped).toBe(false)
    expect(msSinceTyping(k.t)).toBeGreaterThanOrEqual(QUIET_MS)
  })

  it('gives up waiting after the cap (default 2 s) and says so: a line that never goes quiet must not starve the work', async () => {
    const k = clock()
    noteTyping(k.t)
    const sleep = async (ms: number): Promise<void> => { await k.sleep(ms); noteTyping(k.t) } // a key after every sleep
    const r = await whenTypingQuiet({ now: k.now, sleep })
    expect(r.capped).toBe(true)
    expect(r.waitedMs).toBeGreaterThanOrEqual(QUIET_MAX_WAIT_MS)
    expect(r.waitedMs).toBeLessThan(QUIET_MAX_WAIT_MS + QUIET_MS + 1)
  })

  // NEGATIVE CONTROL: with a larger cap the same endless typing is waited out longer; the cap is what stops it.
  it('control: the cap is a parameter, not a coincidence', async () => {
    const k = clock()
    noteTyping(k.t)
    const sleep = async (ms: number): Promise<void> => { await k.sleep(ms); noteTyping(k.t) }
    const r = await whenTypingQuiet({ now: k.now, sleep, maxWaitMs: 5_000 })
    expect(r.waitedMs).toBeGreaterThanOrEqual(5_000)
  })

  it('counts how often it waited, for how long, and how often it gave up', async () => {
    const k = clock()
    noteTyping(k.t - 200)
    await whenTypingQuiet({ now: k.now, sleep: k.sleep })
    await whenTypingQuiet({ now: k.now, sleep: k.sleep }) // quiet now: not a wait
    noteTyping(k.t)
    await whenTypingQuiet({ now: k.now, sleep: async (ms) => { await k.sleep(ms); noteTyping(k.t) }, maxWaitMs: 600 })
    expect(typingGateStats()).toEqual({ waits: 2, waitedMs: expect.any(Number), capped: 1 })
    expect(typingGateStats().waitedMs).toBeGreaterThanOrEqual(300 + 600)
  })

  it('the real clock and real timers work too (a short quiet period)', async () => {
    noteTyping(Date.now())
    const t0 = Date.now()
    const r = await whenTypingQuiet({ quietMs: 40, maxWaitMs: 1_000 })
    expect(Date.now() - t0).toBeGreaterThanOrEqual(30)
    expect(r.capped).toBe(false)
  })

  it('a clock that jumps backwards does not make it wait forever', async () => {
    const k = clock()
    noteTyping(k.t + 10_000_000) // a key "from the future"
    const r = await whenTypingQuiet({ now: k.now, sleep: k.sleep })
    expect(r.capped).toBe(true)
    expect(r.waitedMs).toBeLessThan(QUIET_MAX_WAIT_MS + QUIET_MS + 1)
  })
})

describe('the typing pulse (OF-25: tells the memory host someone is typing, at most 4 times a second)', () => {
  it('fires on the first key, then only on a key at least 250 ms after the last pulse: 4 a second at most', () => {
    const pulses: number[] = []
    setTypingPulse((at) => { pulses.push(at) })
    expect(PULSE_MIN_GAP_MS).toBe(250)
    // 10 seconds of typing, one key every 10 ms (100 keys a second).
    for (let t = 0; t <= 10_000; t += 10) noteTyping(1_000_000 + t)
    expect(pulses[0]).toBe(1_000_000)
    expect(pulses.length).toBe(41) // 0, 250, 500, ... 10000
    for (let i = 1; i < pulses.length; i++) expect(pulses[i] - pulses[i - 1]).toBeGreaterThanOrEqual(250)
    // Never more than 4 in any 1-second window after the first.
    for (const p of pulses) expect(pulses.filter((q) => q >= p && q < p + 1000).length).toBeLessThanOrEqual(4)
  })

  it('a key after a pause pulses at once; keys between pulses still move the quiet clock', () => {
    const pulses: number[] = []
    setTypingPulse((at) => { pulses.push(at) })
    noteTyping(5_000)
    noteTyping(5_100)
    expect(pulses).toEqual([5_000])
    expect(msSinceTyping(5_100)).toBe(0) // the key that did not pulse still counts as typing
    noteTyping(9_000)
    expect(pulses).toEqual([5_000, 9_000])
  })

  it('with no sink set, or a sink that throws, noteTyping still records the key and never throws', () => {
    noteTyping(1_000)
    expect(msSinceTyping(1_000)).toBe(0)
    setTypingPulse(() => { throw new Error('host gone') })
    expect(() => noteTyping(2_000)).not.toThrow()
    expect(msSinceTyping(2_000)).toBe(0)
  })

  it('resetTypingQuiet forgets the last pulse, so the next key pulses', () => {
    const pulses: number[] = []
    setTypingPulse((at) => { pulses.push(at) })
    noteTyping(1_000)
    resetTypingQuiet()
    noteTyping(1_010)
    expect(pulses).toEqual([1_000, 1_010])
  })
})
