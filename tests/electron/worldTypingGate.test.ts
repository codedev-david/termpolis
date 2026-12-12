// OF-24 (typing priority): the world host's typing gate. Main sends the host a pulse while keys arrive (at most one per
// TYPING_PULSE_MS); the host's work calls turn() at its yield points (each file it reads, each stage, each post-pass
// slice). With no pulse in the last TYPING_ACTIVE_MS a turn costs nothing: no timer, no wait. While keys arrive, the
// work runs a DUTY CYCLE (LEAD ruling, OF-24): slices of at most TYPING_SLICE_MS (16 ms), and the host keeps at least
// TYPING_HOST_SHARE (1/3) of wall time while typing gets the rest, so work never takes more than TYPING_MAX_STRETCH (3x)
// as long as with no typing. The rests are paid against the work done in the whole typing spell, so a sleep that runs
// late is taken off the next rest instead of eating the host's share.
import { describe, expect, it, vi } from 'vitest'
import {
  createTypingGate,
  TYPING_ACTIVE_MS,
  TYPING_HOST_SHARE,
  TYPING_IDLE_GAP_MS,
  TYPING_MAX_STRETCH,
  TYPING_MAX_REST_MS,
  TYPING_PAUSE_MS,
  TYPING_PULSE_MS,
  TYPING_SLICE_MS,
} from '../../src/main/world/typingGate'

/** A virtual clock whose sleep advances it, so a wait costs no real time. */
function clock(start = 1_000_000) {
  const k = {
    t: start,
    sleeps: [] as number[],
    now: () => k.t,
    sleep: async (ms: number) => {
      k.sleeps.push(ms)
      k.t += ms
    },
  }
  return k
}

describe('typing gate constants', () => {
  it('pulses no faster than 4 a second, and counts a key as live for longer than one pulse gap', () => {
    expect(TYPING_PULSE_MS).toBe(250)
    expect(TYPING_ACTIVE_MS).toBeGreaterThan(TYPING_PULSE_MS)
  })
  it('the duty cycle: slices of at most 16 ms, the host keeps at least 1/3 of wall time, so 3x at most', () => {
    expect(TYPING_SLICE_MS).toBeLessThanOrEqual(16)
    expect(TYPING_HOST_SHARE).toBeGreaterThanOrEqual(1 / 3)
    expect(TYPING_MAX_STRETCH).toBe(3)
    expect(TYPING_HOST_SHARE * TYPING_MAX_STRETCH).toBe(1)
    // a full slice is followed by the rest that leaves the host exactly its share
    expect(TYPING_SLICE_MS / (TYPING_SLICE_MS + TYPING_PAUSE_MS)).toBeCloseTo(TYPING_HOST_SHARE, 10)
    expect(TYPING_MAX_REST_MS).toBeGreaterThanOrEqual(TYPING_PAUSE_MS)
  })
})

describe('createTypingGate', () => {
  it('adds no wait and no timer when nobody types', async () => {
    const k = clock()
    const gate = createTypingGate({ now: k.now, sleep: k.sleep })
    vi.useFakeTimers()
    try {
      for (let i = 0; i < 1_000; i++) {
        await gate.turn()
        k.t += 5
      }
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
    expect(k.sleeps).toEqual([])
    expect(gate.stats()).toMatchObject({ waits: 0, waitedMs: 0 })
  })

  it('lets work run up to one slice after a pulse, then rests one pause', async () => {
    const k = clock()
    const gate = createTypingGate({ now: k.now, sleep: k.sleep })
    gate.pulse()
    await gate.turn() // the slice starts here
    k.t += TYPING_SLICE_MS - 1
    await gate.turn()
    expect(k.sleeps).toEqual([])
    k.t += 1
    await gate.turn()
    expect(k.sleeps).toEqual([TYPING_PAUSE_MS])
    expect(gate.stats()).toMatchObject({ waits: 1, waitedMs: TYPING_PAUSE_MS })
  })

  it('stops resting once the last pulse is older than TYPING_ACTIVE_MS', async () => {
    const k = clock()
    const gate = createTypingGate({ now: k.now, sleep: k.sleep })
    gate.pulse()
    await gate.turn()
    k.t += TYPING_ACTIVE_MS
    await gate.turn()
    k.t += TYPING_SLICE_MS * 3
    await gate.turn()
    expect(k.sleeps).toEqual([])
  })

  it('a slice that runs into the end of typing is not rested after', async () => {
    const k = clock()
    const gate = createTypingGate({ now: k.now, sleep: k.sleep })
    gate.pulse()
    await gate.turn()
    k.t += TYPING_ACTIVE_MS + TYPING_SLICE_MS
    await gate.turn()
    expect(k.sleeps).toEqual([])
  })

  /** W ms of work in steps of `step` ms between turns, keys pressed all the while; `late` ms added to every sleep. */
  async function typedRun(workMs: number, step: number, late = 0) {
    const k = clock()
    const rests: number[] = []
    const gate = createTypingGate({
      now: k.now,
      sleep: async (ms: number) => {
        rests.push(ms)
        k.t += ms + late
      },
    })
    let lastPulse = k.t
    gate.pulse()
    const start = k.t
    // the host's share over every window of 10 slices, wall time
    const marks: { t: number; done: number }[] = []
    for (let done = 0; done < workMs; done += step) {
      if (k.t - lastPulse >= TYPING_PULSE_MS) {
        lastPulse = k.t
        gate.pulse()
      }
      await gate.turn()
      marks.push({ t: k.t, done })
      k.t += step
    }
    return { wall: k.t - start, rests, marks, stats: gate.stats() }
  }

  it('duty cycle under continuous typing: slices of TYPING_SLICE_MS, the host keeps 1/3 and typing gets the rest', async () => {
    const WORK_MS = 1_400 // test 5's relayout, measured locally (2026-12-11, SMALLS OF-24 SPLIT)
    const r = await typedRun(WORK_MS, 1)
    // typing gets the rest: the host really rests, its share is not above 1/3 (one rest of slack)
    expect(r.wall).toBeGreaterThanOrEqual(TYPING_MAX_STRETCH * WORK_MS - TYPING_PAUSE_MS)
    // no starvation: 3x at most (one rest of slack on the way out)
    expect(r.wall).toBeLessThanOrEqual(TYPING_MAX_STRETCH * WORK_MS + TYPING_PAUSE_MS)
    // each rest follows one slice of TYPING_SLICE_MS and is TYPING_PAUSE_MS long
    expect(new Set(r.rests)).toEqual(new Set([TYPING_PAUSE_MS]))
    expect(r.rests.length).toBe(Math.floor(WORK_MS / TYPING_SLICE_MS))
    // and the share holds over any 200 ms of wall time, not just on average
    for (let i = 0; i < r.marks.length; i++) {
      const j = r.marks.findIndex((m) => m.t >= r.marks[i].t + 200)
      if (j < 0) break
      expect((r.marks[j].done - r.marks[i].done) / (r.marks[j].t - r.marks[i].t)).toBeGreaterThanOrEqual(TYPING_HOST_SHARE - 0.1)
    }
  })

  it('a sleep that runs late is taken off the next rest: the host keeps its 1/3 and 3x still holds', async () => {
    const WORK_MS = 1_400
    const r = await typedRun(WORK_MS, 1, 20) // every sleep 20 ms late (a busy runner's timers)
    expect(r.wall).toBeLessThanOrEqual(TYPING_MAX_STRETCH * WORK_MS + TYPING_PAUSE_MS + 20)
    expect(r.stats.workedMs / (r.stats.workedMs + r.stats.waitedMs)).toBeGreaterThanOrEqual(TYPING_HOST_SHARE - 0.01)
    // some rests were shortened to pay the lateness back
    expect(Math.min(...r.rests)).toBeLessThan(TYPING_PAUSE_MS)
  })

  it('work that reaches a turn only every 50 ms rests twice as long, never more than TYPING_MAX_REST_MS at once, and 3x still holds', async () => {
    const WORK_MS = 1_500
    const r = await typedRun(WORK_MS, 50)
    for (const ms of r.rests) expect(ms).toBeLessThanOrEqual(TYPING_MAX_REST_MS)
    expect(r.wall).toBeLessThanOrEqual(TYPING_MAX_STRETCH * WORK_MS + TYPING_MAX_REST_MS)
    expect(r.wall).toBeGreaterThanOrEqual(TYPING_MAX_STRETCH * WORK_MS - TYPING_MAX_REST_MS)
  })

  it('a typing spell starts its account afresh: no rest owed from an earlier spell', async () => {
    const k = clock()
    const gate = createTypingGate({ now: k.now, sleep: k.sleep })
    gate.pulse()
    await gate.turn()
    k.t += 140 // one long stretch of work while keys arrive: owes 280 ms, pays at most TYPING_MAX_REST_MS of it
    await gate.turn()
    expect(k.sleeps).toEqual([TYPING_MAX_REST_MS])
    k.t += TYPING_ACTIVE_MS // nobody types any more
    await gate.turn()
    gate.pulse() // a new spell
    await gate.turn()
    k.t += TYPING_SLICE_MS
    await gate.turn()
    expect(k.sleeps).toEqual([TYPING_MAX_REST_MS, TYPING_PAUSE_MS])
  })

  it('an idle gap between two turns books nothing: TYPING_IDLE_GAP_MS or more is time the host did not work', async () => {
    expect(TYPING_IDLE_GAP_MS).toBe(150)
    expect(TYPING_IDLE_GAP_MS).toBeGreaterThan(TYPING_MAX_REST_MS)
    expect(TYPING_IDLE_GAP_MS).toBeLessThan(TYPING_PULSE_MS)
    for (const gap of [TYPING_IDLE_GAP_MS, 400, 800]) {
      const k = clock()
      const gate = createTypingGate({ now: k.now, sleep: k.sleep })
      gate.pulse()
      await gate.turn() // a compile ends with its last turn
      k.t += gap // typing goes on, nothing runs
      gate.pulse()
      await gate.turn() // the next compile's first turn: the gap is not work, so no rest is owed for it
      expect(k.sleeps).toEqual([])
      expect(gate.stats().workedMs).toBe(0)
      // the new slice then runs the ordinary duty cycle
      k.t += TYPING_SLICE_MS
      await gate.turn()
      expect(k.sleeps).toEqual([TYPING_PAUSE_MS])
      expect(gate.stats().workedMs).toBe(TYPING_SLICE_MS)
    }
  })

  it('a gap just under TYPING_IDLE_GAP_MS is still work: it is booked and rested (capped at TYPING_MAX_REST_MS)', async () => {
    const k = clock()
    const gate = createTypingGate({ now: k.now, sleep: k.sleep })
    gate.pulse()
    await gate.turn()
    k.t += TYPING_IDLE_GAP_MS - 1
    await gate.turn()
    expect(k.sleeps).toEqual([TYPING_MAX_REST_MS])
    expect(gate.stats().workedMs).toBe(TYPING_IDLE_GAP_MS - 1)
  })

  it('idle gaps between compiles do not stretch the next compile: 3x holds with 400 ms and 800 ms gaps', async () => {
    for (const gap of [0, 150, 400, 800]) {
      const k = clock()
      const gate = createTypingGate({ now: k.now, sleep: k.sleep })
      const WORK_MS = 600
      const walls: number[] = []
      for (let compile = 0; compile < 4; compile++) {
        gate.pulse()
        const start = k.t
        for (let done = 0; done < WORK_MS; done += 2) {
          k.t += 2 // 2 ms of work between turns
          if (done % 100 === 0) gate.pulse() // a key at least every 250 ms
          await gate.turn()
        }
        walls.push(k.t - start)
        k.t += gap // the keys go on, the compile has ended
        gate.pulse()
      }
      for (const w of walls) expect(w).toBeLessThanOrEqual(TYPING_MAX_STRETCH * WORK_MS + TYPING_MAX_REST_MS)
    }
  })

  it('fails open: a throwing sleep or clock lets the work go on', async () => {
    const gate = createTypingGate({
      now: () => {
        throw new Error('no clock')
      },
      sleep: async () => undefined,
    })
    gate.pulse()
    await expect(gate.turn()).resolves.toBeUndefined()
    const k = clock()
    const g2 = createTypingGate({
      now: k.now,
      sleep: async () => {
        throw new Error('no sleep')
      },
    })
    g2.pulse()
    await g2.turn()
    k.t += TYPING_SLICE_MS
    await expect(g2.turn()).resolves.toBeUndefined()
  })

  it('a clock that answers NaN is a clock lost: the work goes on and nothing rests', async () => {
    let t: number = 1_000_000
    const slept: number[] = []
    const gate = createTypingGate({ now: () => t, sleep: async (ms) => void slept.push(ms) })
    gate.pulse()
    t = Number.NaN
    await expect(gate.turn()).resolves.toBeUndefined()
    gate.pulse() // a lost reading is no pulse either
    await gate.turn()
    expect(slept).toEqual([])
    expect(gate.stats().waits).toBe(0)
  })

  it('a rest that ran far over is credited: the next slice owes nothing and does not rest', async () => {
    const k = clock()
    const sleeps: number[] = []
    const gate = createTypingGate({
      now: k.now,
      sleep: async (ms) => {
        sleeps.push(ms)
        k.t += ms + 100 // the machine was busy: 100 ms late
      },
    })
    gate.pulse()
    await gate.turn()
    k.t += TYPING_SLICE_MS
    await gate.turn() // rests TYPING_PAUSE_MS, takes TYPING_PAUSE_MS + 100
    gate.pulse()
    k.t += TYPING_SLICE_MS
    await gate.turn() // owes 2 x 32 - 132 < 0: no rest
    expect(sleeps).toEqual([TYPING_PAUSE_MS])
    expect(gate.stats()).toMatchObject({ waits: 1, waitedMs: TYPING_PAUSE_MS + 100, workedMs: 2 * TYPING_SLICE_MS })
  })

  it('fails open on a sleep that throws at once, and on a clock lost during the rest', async () => {
    const k = clock()
    const g = createTypingGate({
      now: k.now,
      sleep: () => {
        throw new Error('no timers')
      },
    })
    g.pulse()
    await g.turn()
    k.t += TYPING_SLICE_MS
    await expect(g.turn()).resolves.toBeUndefined()
    let lost = false
    const g2 = createTypingGate({
      now: () => {
        if (lost) throw new Error('clock gone')
        return k.t
      },
      sleep: async (ms) => {
        k.t += ms
        lost = true
      },
    })
    g2.pulse()
    await g2.turn()
    k.t += TYPING_SLICE_MS
    await g2.turn()
    expect(g2.stats()).toMatchObject({ waits: 1, waitedMs: TYPING_PAUSE_MS })
  })

  it('rests on a real, unref\'d timer by default', async () => {
    vi.useFakeTimers()
    try {
      const gate = createTypingGate()
      gate.pulse()
      await gate.turn()
      vi.advanceTimersByTime(TYPING_SLICE_MS)
      let done = false
      const p = gate.turn().then(() => {
        done = true
      })
      expect(vi.getTimerCount()).toBe(1)
      await vi.advanceTimersByTimeAsync(TYPING_PAUSE_MS)
      await p
      expect(done).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('concurrent turns during one pause rest together, not one after another', async () => {
    const k = clock()
    let release: () => void = () => undefined
    const sleeps: number[] = []
    const gate = createTypingGate({
      now: k.now,
      sleep: (ms) => {
        sleeps.push(ms)
        return new Promise<void>((r) => {
          release = () => {
            k.t += ms
            r()
          }
        })
      },
    })
    gate.pulse()
    await gate.turn()
    k.t += TYPING_SLICE_MS
    const all = Promise.all([gate.turn(), gate.turn(), gate.turn()])
    await Promise.resolve()
    expect(sleeps).toEqual([TYPING_PAUSE_MS])
    release()
    await all
  })
})
