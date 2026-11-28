import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PROGRESS_PACE_MS, paceProgress } from '../../src/main/world/progressPace'
import type { WorldProgressEvent } from '../../src/shared/world/types'

const ev = (pct: number, stage = 'structure', projectKey = 'k'): WorldProgressEvent => ({ root: 'C:/repo', projectKey, stage, pct })

// TYPEFLAKE: a compile's reads post progress in twentieths of a point, up to 700 a pass, and the load project's pass
// takes about half a second: some 1,400 events a second, each one an IPC to the page and a render of the whole world
// pane, while the person types on a machine with nothing to spare. The page shows one bar; ten moves a second is all
// it can use.
describe('paceProgress', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('sends a project\'s first event at once', () => {
    const send = vi.fn()
    paceProgress(send).push(ev(5))
    expect(send.mock.calls).toEqual([[ev(5)]])
  })

  it('sends at most one event per pace interval in a stage, and the latest one at its end', () => {
    const send = vi.fn()
    const p = paceProgress(send)
    p.push(ev(5))
    for (let i = 1; i <= 50; i++) p.push(ev(5 + i / 20))
    expect(send).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(PROGRESS_PACE_MS - 1)
    expect(send).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(send.mock.calls).toEqual([[ev(5)], [ev(7.5)]])
    vi.advanceTimersByTime(PROGRESS_PACE_MS * 3)
    expect(send).toHaveBeenCalledTimes(2) // nothing new: nothing sent
  })

  it('sends at once once the interval has passed since the last send', () => {
    const send = vi.fn()
    const p = paceProgress(send)
    p.push(ev(5))
    vi.advanceTimersByTime(PROGRESS_PACE_MS)
    p.push(ev(6))
    expect(send.mock.calls).toEqual([[ev(5)], [ev(6)]])
  })

  it('a pending event waits only the rest of the interval', () => {
    const send = vi.fn()
    const p = paceProgress(send)
    p.push(ev(5))
    vi.advanceTimersByTime(60)
    p.push(ev(6))
    vi.advanceTimersByTime(PROGRESS_PACE_MS - 60)
    expect(send.mock.calls).toEqual([[ev(5)], [ev(6)]])
  })

  it('sends a new stage, and the end (100), at once, dropping a pending event they supersede', () => {
    const send = vi.fn()
    const p = paceProgress(send)
    p.push(ev(5))
    p.push(ev(30))
    p.push(ev(41, 'layout'))
    p.push(ev(60, 'layout'))
    p.push(ev(100, 'layout'))
    vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
    expect(send.mock.calls).toEqual([[ev(5)], [ev(41, 'layout')], [ev(100, 'layout')]])
  })

  // Opus L1: a 100 held for an interval and flushed later gives the same calls once the timers run, so assert first.
  it('sends the end (100) the moment it comes, before any timer runs', () => {
    const send = vi.fn()
    const p = paceProgress(send)
    p.push(ev(41, 'layout'))
    p.push(ev(60, 'layout'))
    p.push(ev(100, 'layout'))
    expect(send.mock.calls).toEqual([[ev(41, 'layout')], [ev(100, 'layout')]])
    vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
    expect(send).toHaveBeenCalledTimes(2) // the 60 it superseded never goes
  })

  // FLAKES R1 (FR-1): progress is paced per run. A run's lane goes when the run settles, a new run starts, the
  // project is removed or the pacer stops: what it held is dropped, never sent after.
  describe('runs (FR-1)', () => {
    it('a run that settles drops what its lane held: nothing for it is sent after', () => {
      const send = vi.fn()
      const p = paceProgress(send)
      const run = p.begin({ root: 'C:/repo', key: 'k' })
      p.push(ev(5))
      p.push(ev(6))
      p.end(run)
      vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
      expect(send.mock.calls).toEqual([[ev(5)]])
    })

    it("a new run starts a new lane: its first event goes at once, the last run's held one never", () => {
      const send = vi.fn()
      const p = paceProgress(send)
      p.begin({ root: 'C:/repo', key: 'k' })
      p.push(ev(0))
      p.push(ev(1))
      p.begin({ root: 'C:/repo', key: 'k' })
      p.push(ev(0))
      expect(send.mock.calls).toEqual([[ev(0)], [ev(0)]])
      vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
      expect(send).toHaveBeenCalledTimes(2)
    })

    it('a run is found by its folder or by its project key', () => {
      const send = vi.fn()
      const p = paceProgress(send)
      const byRoot = p.begin({ root: 'C:/repo', key: 'other' })
      p.push(ev(5)) // root C:/repo, key k
      p.push(ev(6))
      p.end(byRoot)
      const byKey = p.begin({ root: 'C:/elsewhere', key: 'k' })
      p.push(ev(7))
      p.push(ev(8))
      p.end(byKey)
      vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
      expect(send.mock.calls).toEqual([[ev(5)], [ev(7)]])
    })

    it("a run with no folder (a clone) is found by its key only, never by another clone's empty root", () => {
      const send = vi.fn()
      const p = paceProgress(send)
      const a = p.begin({ root: '', key: 'clone:a' })
      const b: WorldProgressEvent = { root: '', projectKey: 'clone:b', stage: 'cloning', pct: 0 }
      p.push(b)
      p.push({ ...b, pct: 1 })
      p.end(a) // clone:b is not a's: its held event still goes
      vi.advanceTimersByTime(PROGRESS_PACE_MS)
      expect(send.mock.calls).toEqual([[b], [{ ...b, pct: 1 }]])
    })

    it('a run with neither folder nor key claims nothing', () => {
      const send = vi.fn()
      const p = paceProgress(send)
      const none = p.begin({ root: '', key: '' })
      const bare: WorldProgressEvent = { root: '', projectKey: '', stage: 'structure', pct: 5 }
      p.push(bare)
      p.push({ ...bare, pct: 6 })
      p.end(none) // the event's lane is its project's, not this run's
      vi.advanceTimersByTime(PROGRESS_PACE_MS)
      expect(send.mock.calls).toEqual([[bare], [{ ...bare, pct: 6 }]])
    })

    it('two runs of one project: the later one owns the lane, and each settling drops only its own', () => {
      const send = vi.fn()
      const p = paceProgress(send)
      const r1 = p.begin({ root: 'C:/repo', key: 'k' })
      const r2 = p.begin({ root: 'C:/repo', key: 'k' })
      p.push(ev(5))
      p.push(ev(6))
      p.end(r1) // not r2's lane: 6 is still to go
      vi.advanceTimersByTime(PROGRESS_PACE_MS)
      expect(send.mock.calls).toEqual([[ev(5)], [ev(6)]])
      p.push(ev(7)) // inside the interval: held
      p.end(r2) // and dropped with r2's lane
      p.push(ev(7.5)) // r1 has ended too: no run, a lane of its own (a watcher's recompile), at once
      p.push(ev(8))
      vi.advanceTimersByTime(PROGRESS_PACE_MS)
      expect(send.mock.calls).toEqual([[ev(5)], [ev(6)], [ev(7.5)], [ev(8)]])
    })

    it('a run still going after the later one settles takes the lane back, and its settling drops it', () => {
      const send = vi.fn()
      const p = paceProgress(send)
      const r1 = p.begin({ root: 'C:/repo', key: 'k' })
      const r2 = p.begin({ root: 'C:/repo', key: 'k' })
      p.push(ev(5))
      p.end(r2)
      p.push(ev(6)) // r1's now: a new lane, at once
      p.push(ev(7))
      p.end(r1)
      vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
      expect(send.mock.calls).toEqual([[ev(5)], [ev(6)]])
    })

    it('ending a run twice, or one never begun, does nothing', () => {
      const send = vi.fn()
      const p = paceProgress(send)
      const run = p.begin({ root: 'C:/repo', key: 'k' })
      p.end(run)
      p.end(run)
      p.end(999)
      p.push(ev(5))
      p.push(ev(6))
      vi.advanceTimersByTime(PROGRESS_PACE_MS)
      expect(send.mock.calls).toEqual([[ev(5)], [ev(6)]])
    })

    it("drop (an updated message, a removed project) ends the project's lane: held dropped, the next at once", () => {
      const send = vi.fn()
      const p = paceProgress(send)
      p.push(ev(5))
      p.push(ev(6))
      p.drop('none') // another project's: kept
      p.drop('k')
      vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
      expect(send.mock.calls).toEqual([[ev(5)]])
      p.push(ev(7))
      expect(send.mock.calls).toEqual([[ev(5)], [ev(7)]])
    })

    it('stop ends every run and lane', () => {
      const send = vi.fn()
      const p = paceProgress(send)
      const run = p.begin({ root: 'C:/repo', key: 'k' })
      p.push(ev(5))
      p.push(ev(6))
      p.stop()
      vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
      p.push(ev(6)) // after stop: no run is open, a fresh lane of the project
      p.push(ev(7))
      p.end(run) // the stopped run claims nothing: 7 is the project's, and goes
      vi.advanceTimersByTime(PROGRESS_PACE_MS)
      expect(send.mock.calls).toEqual([[ev(5)], [ev(6)], [ev(7)]])
    })
  })

  it('paces each project on its own', () => {
    const send = vi.fn()
    const p = paceProgress(send)
    p.push(ev(5, 'structure', 'a'))
    p.push(ev(5, 'structure', 'b'))
    p.push(ev(6, 'structure', 'a'))
    expect(send.mock.calls).toEqual([[ev(5, 'structure', 'a')], [ev(5, 'structure', 'b')]])
    vi.advanceTimersByTime(PROGRESS_PACE_MS)
    expect(send).toHaveBeenLastCalledWith(ev(6, 'structure', 'a'))
    expect(send).toHaveBeenCalledTimes(3)
  })

  it('stop drops what is pending and sends nothing more', () => {
    const send = vi.fn()
    const p = paceProgress(send)
    p.push(ev(5))
    p.push(ev(6))
    p.push(ev(5, 'structure', 'idle')) // a lane with nothing pending
    p.stop()
    vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('takes its interval from the caller', () => {
    const send = vi.fn()
    const p = paceProgress(send, 20)
    p.push(ev(5))
    p.push(ev(6))
    vi.advanceTimersByTime(20)
    expect(send).toHaveBeenCalledTimes(2)
  })
})
