// TYPEFLAKE: while someone types, the world host's reads go in short slices with rests between, so a compile on a
// busy machine leaves the keyboard's processes the CPU; nobody typing costs nothing (no timer, no wait).
// FLAKES R1 (FR-2): one gate, first in, first out, that a stopped run's items drain from.

import { describe, it, expect, vi } from 'vitest'
import { createGiveWay, GiveWayCancelled, GIVE_WAY_QUIET_MS, GIVE_WAY_REST_MS, GIVE_WAY_SLICE_MS } from '../../src/main/world/typingGiveWay'

/** A clock moved by hand, a sleep that waits until the test lets it go, and yields the test runs one at a time. */
function clock(start = 1_000_000) {
  const k = {
    t: start,
    sleeps: [] as number[],
    wake: [] as (() => void)[],
    yields: [] as (() => void)[],
    now: () => k.t,
    sleep: (ms: number) => new Promise<void>((resolve) => { k.sleeps.push(ms); k.wake.push(resolve) }),
    yieldTurn: (next: () => void) => void k.yields.push(next),
    /** Runs the oldest yield still owed. */
    step: () => (k.yields.shift() as () => void)(),
  }
  return k
}

const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve() }

/** True once `p` has settled (a plain value: at once). */
const settled = async (p: unknown): Promise<boolean> => {
  if (!(p instanceof Promise)) return true
  let done = false
  void p.then(() => (done = true), () => (done = true))
  await flush()
  return done
}

const owner = (stopped = false) => ({ stopped: () => stopped, stop() { stopped = true } })

describe('createGiveWay', () => {
  it("shares typingQuiet's quiet period; a slice is a quarter of a slice and its rest", () => {
    expect(GIVE_WAY_QUIET_MS).toBe(500)
    expect(GIVE_WAY_SLICE_MS).toBe(10)
    expect(GIVE_WAY_REST_MS).toBe(30)
  })

  it('nobody has typed: work is called in the same turn, a value is passed as it is, and nothing sleeps or yields', async () => {
    const k = clock()
    const g = createGiveWay({ now: k.now, sleep: k.sleep, yieldTurn: k.yieldTurn })
    for (let i = 0; i < 50; i++) {
      k.t += 5
      const work = vi.fn(async () => i)
      void g.run(work)
      expect(work).toHaveBeenCalledTimes(1)
      expect(g.pass(i)).toBe(i)
    }
    expect(k.sleeps).toEqual([])
    expect(k.yields).toEqual([])
  })

  it('while someone types, items go for a slice, then wait in order through one rest, and are let go one a turn', async () => {
    const k = clock()
    const g = createGiveWay({ now: k.now, sleep: k.sleep, yieldTurn: k.yieldTurn })
    g.typed()
    // The slice starts at the first item and lasts GIVE_WAY_SLICE_MS.
    expect(g.pass('a')).toBe('a')
    k.t += GIVE_WAY_SLICE_MS - 1
    expect(g.pass('b')).toBe('b')
    k.t += 1
    // Used up: this item and every one after it wait, through one rest.
    const order: string[] = []
    const work = vi.fn(async () => void order.push('w'))
    const c = g.run(work)
    const d = Promise.resolve(g.pass('d')).then((v) => void order.push(v))
    const e = Promise.resolve(g.pass('e')).then((v) => void order.push(v))
    expect(work).not.toHaveBeenCalled()
    expect(k.sleeps).toEqual([GIVE_WAY_REST_MS])
    expect(await settled(c)).toBe(false)
    k.wake[0]()
    await flush()
    // The first in line goes, then the gate yields before the next.
    expect(order).toEqual(['w'])
    k.step()
    await flush()
    expect(order).toEqual(['w', 'd'])
    // The slice is checked again for each: the next one waits for another rest when it is used up.
    k.t += GIVE_WAY_SLICE_MS
    k.step()
    await flush()
    expect(order).toEqual(['w', 'd'])
    expect(k.sleeps).toEqual([GIVE_WAY_REST_MS, GIVE_WAY_REST_MS])
    // An item that comes meanwhile waits behind them, slice or not.
    const f = vi.fn(async () => 'f')
    void g.run(f)
    expect(f).not.toHaveBeenCalled()
    k.wake[1]()
    await flush()
    expect(order).toEqual(['w', 'd', 'e'])
    k.step()
    expect(f).toHaveBeenCalledTimes(1)
    k.step()
    expect(k.yields).toEqual([])
    await Promise.all([c, d, e])
    // Nothing waits and the gate is not resting: the next item goes at once again.
    expect(g.pass('g')).toBe('g')
  })

  it('once nobody has typed for the quiet period, items go at once again and the next typing starts a fresh slice', () => {
    const k = clock()
    const g = createGiveWay({ now: k.now, sleep: k.sleep, yieldTurn: k.yieldTurn })
    g.typed()
    expect(g.pass(1)).toBe(1)
    k.t += GIVE_WAY_QUIET_MS
    for (let i = 0; i < 5; i++) {
      k.t += GIVE_WAY_SLICE_MS
      expect(g.pass(i)).toBe(i)
    }
    expect(k.sleeps).toEqual([])
    // Typing again: the slice is timed from now, not from the slice before the quiet.
    g.typed()
    expect(g.pass(1)).toBe(1)
    k.t += GIVE_WAY_SLICE_MS - 1
    expect(g.pass(2)).toBe(2)
    expect(k.sleeps).toEqual([])
  })

  it('work that throws outright rejects its result, whether it went at once or after a rest', async () => {
    const k = clock()
    const g = createGiveWay({ now: k.now, sleep: k.sleep, yieldTurn: k.yieldTurn })
    const boom = (): Promise<never> => { throw new Error('outright') }
    await expect(g.run(boom)).rejects.toThrow('outright')
    g.typed()
    void g.pass(0)
    k.t += GIVE_WAY_SLICE_MS
    const later = g.run(boom)
    k.wake[0]()
    await expect(later).rejects.toThrow('outright')
  })

  it("an owner already stopped is refused at once; a stopped owner's waiting items are drained and never started", async () => {
    const k = clock()
    const g = createGiveWay({ now: k.now, sleep: k.sleep, yieldTurn: k.yieldTurn })
    const work = vi.fn(async () => 'x')
    await expect(g.run(work, owner(true))).rejects.toBeInstanceOf(GiveWayCancelled)
    await expect(g.pass('x', owner(true))).rejects.toThrow('stopped before its turn came')
    expect(work).not.toHaveBeenCalled()
    g.typed()
    void g.pass(0)
    k.t += GIVE_WAY_SLICE_MS
    const mine = owner()
    const other = owner()
    const a = g.run(work, mine)
    const b = g.pass('b', mine)
    const c = g.pass('c', other)
    const d = g.pass('d')
    // Nothing is stopped yet: draining keeps every item.
    g.drain()
    expect(await settled(a)).toBe(false)
    mine.stop()
    g.drain()
    await expect(a).rejects.toBeInstanceOf(GiveWayCancelled)
    await expect(b).rejects.toBeInstanceOf(GiveWayCancelled)
    expect(await settled(c)).toBe(false)
    k.wake[0]()
    expect(await c).toBe('c')
    k.step()
    expect(await d).toBe('d')
    expect(work).not.toHaveBeenCalled()
  })

  it('an item whose owner stopped with no drain is cancelled when its turn comes, and the next one goes in its place', async () => {
    const k = clock()
    const g = createGiveWay({ now: k.now, sleep: k.sleep, yieldTurn: k.yieldTurn })
    g.typed()
    void g.pass(0)
    k.t += GIVE_WAY_SLICE_MS
    const mine = owner()
    const work = vi.fn(async () => 'x')
    const a = g.run(work, mine)
    const b = g.pass('b')
    mine.stop()
    k.wake[0]()
    await expect(a).rejects.toBeInstanceOf(GiveWayCancelled)
    expect(await b).toBe('b')
    expect(work).not.toHaveBeenCalled()
  })

  it('fails open: a clock or sleep that throws lets the work go ahead', async () => {
    const g = createGiveWay({ now: () => { throw new Error('no clock') } })
    g.typed()
    expect(g.pass(1)).toBe(1)
    let t = 0
    const s = createGiveWay({ now: () => t, sleep: () => { throw new Error('no timer') }, yieldTurn: () => undefined })
    s.typed()
    s.pass(0)
    t += GIVE_WAY_SLICE_MS
    // A sleep that throws is no rest: the item goes in this turn.
    expect(await settled(s.pass(1))).toBe(true)
    // A rejected sleep is no rest either, and the next slice still starts.
    const r = createGiveWay({ now: () => t, sleep: async () => { throw new Error('gone') } })
    r.typed()
    r.pass(0)
    t += GIVE_WAY_SLICE_MS
    expect(await r.pass(1)).toBe(1)
  })

  it('with the real clock, an item just after a keystroke starts a slice and goes at once', () => {
    const g = createGiveWay()
    g.typed()
    expect(g.pass(1)).toBe(1)
  })

  it('the real sleep rests for the rest period, and the real yield lets the next item go', async () => {
    let t = 0
    const g = createGiveWay({ now: () => t })
    g.typed()
    g.pass(0)
    t += GIVE_WAY_SLICE_MS
    const start = Date.now()
    const a = g.pass('a')
    const b = g.pass('b')
    expect(await a).toBe('a')
    expect(Date.now() - start).toBeGreaterThanOrEqual(GIVE_WAY_REST_MS - 5)
    t = 0
    expect(await b).toBe('b')
  })
})
