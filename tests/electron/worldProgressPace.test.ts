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

  // FLAKES R1 (FR-1) and R2 (FX-1): a run's progress carries the run's id from its source (the host's compile, the
  // snapshot's reads, the clone), and goes to that run's lane only, while the run is open. A run's lane goes when it
  // settles, the project is removed or updated, or the pacer stops: what it held is dropped, never sent after. Progress
  // of a run that settled, or of one never begun here, is dropped. Progress no run claims (a watcher's recompile, a
  // background refresh) has a lane of its project, which a new run of the project drops.
  describe('runs (FR-1, FX-1)', () => {
    const of = (run: number, pct: number, stage = 'structure', projectKey = 'k'): WorldProgressEvent => ({ ...ev(pct, stage, projectKey), run })

    it('a run that settles drops what its lane held: nothing for it is sent after', () => {
      const send = vi.fn()
      const p = paceProgress(send)
      const run = p.begin({ root: 'C:/repo', key: 'k' })
      p.push(of(run, 5))
      p.push(of(run, 6))
      p.end(run)
      p.push(of(run, 7)) // late: the run has settled
      vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
      expect(send.mock.calls).toEqual([[of(run, 5)]])
    })

    // Opus R2-1: begin B, push 10, begin C, push 20 then 21, end B, advance 200 ms: no extra send.
    it("a run's held progress never goes after it settles while a later run of the project is open (Opus R2-1)", () => {
      const send = vi.fn()
      const p = paceProgress(send)
      const b = p.begin({ root: 'C:/repo', key: 'k' })
      p.push(of(b, 10))
      const c = p.begin({ root: 'C:/repo', key: 'k' })
      p.push(of(b, 20))
      p.push(of(b, 21))
      p.end(b)
      vi.advanceTimersByTime(200)
      expect(send.mock.calls).toEqual([[of(b, 10)]])
      p.push(of(c, 0)) // the later run's own lane: its first event at once
      expect(send.mock.calls).toEqual([[of(b, 10)], [of(c, 0)]])
    })

    // Codex R2 High progressPace.ts:71: compile A still emitting when relayout B of the project begins.
    it("an earlier run's progress while a later one is open stays the earlier run's, and is dropped once it settles (Codex R2)", () => {
      const send = vi.fn()
      const p = paceProgress(send)
      const a = p.begin({ root: 'C:/repo', key: 'k' })
      p.push(of(a, 5))
      const b = p.begin({ root: 'C:/repo', key: 'k' })
      p.push(of(a, 6)) // a's lane, inside its interval: held, never shown as b's
      p.push(of(b, 0)) // b's lane: at once
      p.end(a) // a's held 6 goes with it
      p.push(of(a, 7)) // a late event of a settled run opens no lane
      vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
      expect(send.mock.calls).toEqual([[of(a, 5)], [of(b, 0)]])
      p.end(b)
      p.push(of(b, 1))
      vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
      expect(send).toHaveBeenCalledTimes(2)
    })

    it('progress naming a run never begun here is dropped', () => {
      const send = vi.fn()
      const p = paceProgress(send)
      p.begin({ root: 'C:/repo', key: 'k' })
      p.push(of(42, 5))
      vi.advanceTimersByTime(PROGRESS_PACE_MS)
      expect(send).not.toHaveBeenCalled()
    })

    it("a new run drops what the project's lane with no run held, never another open run's lane", () => {
      const send = vi.fn()
      const p = paceProgress(send)
      p.push(ev(50, 'boundaries')) // no run open: the project's lane, at once
      p.push(ev(51, 'boundaries')) // held there
      const other = (pct: number): WorldProgressEvent => ({ root: 'C:/other', projectKey: 'other', stage: 'structure', pct })
      p.push(other(5)) // another project's lane with no run
      p.push(other(6))
      const a = p.begin({ root: 'C:/repo', key: 'k' }) // drops the project's lane with no run (51), keeps other's
      p.push(of(a, 5))
      p.push(of(a, 6)) // held in a's lane
      p.begin({ root: 'C:/repo', key: 'k' }) // a second run keeps a's lane
      vi.advanceTimersByTime(PROGRESS_PACE_MS)
      expect(send.mock.calls).toEqual([[ev(50, 'boundaries')], [other(5)], [of(a, 5)], [other(6)], [of(a, 6)]])
    })

    // FLAKES R3 (FR3-1, Opus L4): progress no run claims is not an open run's. While a run of its project is open it is
    // dropped, so nothing of it is queued to go after the run settles; once no run is open it goes as before.
    it('progress no run claims is dropped while a run of its project is open, and nothing of it goes after the run settles (Opus L4)', () => {
      const send = vi.fn()
      const p = paceProgress(send)
      const run = p.begin({ root: 'C:/repo', key: 'k' })
      p.push(ev(30)) // no run, its project's run open: dropped
      p.push(ev(31))
      p.push({ root: 'C:/elsewhere', projectKey: 'k', stage: 'structure', pct: 32 }) // the project by its key
      p.push({ root: 'C:/repo', projectKey: 'renamed', stage: 'structure', pct: 33 }) // the project by its folder
      const other = (pct: number): WorldProgressEvent => ({ root: 'C:/other', projectKey: 'other', stage: 'structure', pct })
      p.push(other(5)) // another project's: sent
      p.end(run)
      vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
      expect(send.mock.calls).toEqual([[other(5)]])
      p.push(ev(34)) // no run open now: at once
      expect(send).toHaveBeenLastCalledWith(ev(34))
    })

    // FR3-1: the page's own number for the call it waits on rides on each of that run's events, and on no other run's.
    it("a run begun with the page's ask carries it on every event it sends, and a run with none carries none", () => {
      const send = vi.fn()
      const p = paceProgress(send)
      const asked = p.begin({ root: 'C:/repo', key: 'k', ask: 7 })
      const plain = p.begin({ root: 'C:/repo', key: 'k' })
      p.push(of(asked, 5))
      p.push(of(plain, 1))
      p.push(of(asked, 6)) // held, then sent with the ask
      vi.advanceTimersByTime(PROGRESS_PACE_MS)
      expect(send.mock.calls).toEqual([[{ ...of(asked, 5), ask: 7 }], [of(plain, 1)], [{ ...of(asked, 6), ask: 7 }]])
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

    it("drop (an updated message, a removed project) ends the project's lanes, its open runs' too: held dropped, the next at once", () => {
      const send = vi.fn()
      const p = paceProgress(send)
      p.push(ev(7)) // no run open: the project's lane
      p.push(ev(8))
      const run = p.begin({ root: 'C:/repo', key: 'k' }) // drops the lane with no run (8)
      p.push(ev(7)) // no run claims it while one is open: the project's lane gets nothing
      p.push(of(run, 5))
      p.push(of(run, 6))
      p.drop('none') // another project's: kept
      p.drop('k')
      vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
      expect(send.mock.calls).toEqual([[ev(7)], [of(run, 5)]])
      p.push(of(run, 9)) // the run is still open: a new lane, at once
      expect(send).toHaveBeenLastCalledWith(of(run, 9))
      p.end(run)
      p.push(ev(10)) // no run open: its lane again, at once
      expect(send.mock.calls).toEqual([[ev(7)], [of(run, 5)], [of(run, 9)], [ev(10)]])
    })

    it("drop finds a run's lanes by its folder too, and a clone's (no folder) by its key only", () => {
      const send = vi.fn()
      const p = paceProgress(send)
      const byRoot = p.begin({ root: 'C:/repo', key: 'x' })
      p.push(of(byRoot, 5, 'structure', 'x'))
      p.push(of(byRoot, 6, 'structure', 'x'))
      const clone = p.begin({ root: '', key: 'clone:a' })
      const c = (pct: number): WorldProgressEvent => ({ root: '', projectKey: 'clone:a', stage: 'cloning', pct, run: clone })
      p.push(c(0))
      p.push(c(1))
      p.drop('k', 'C:/repo') // the folder's: byRoot's lane goes
      p.drop('clone:b') // another clone's empty folder names nothing: clone:a's lane stays
      vi.advanceTimersByTime(PROGRESS_PACE_MS)
      expect(send.mock.calls).toEqual([[of(byRoot, 5, 'structure', 'x')], [c(0)], [c(1)]])
    })

    it('stop ends every run and lane', () => {
      const send = vi.fn()
      const p = paceProgress(send)
      const run = p.begin({ root: 'C:/repo', key: 'k' })
      p.push(of(run, 5))
      p.push(of(run, 6))
      p.stop()
      vi.advanceTimersByTime(PROGRESS_PACE_MS * 2)
      p.push(of(run, 7)) // the stopped run is no longer open: dropped
      p.push(ev(8)) // no run: a fresh lane of the project
      vi.advanceTimersByTime(PROGRESS_PACE_MS)
      expect(send.mock.calls).toEqual([[of(run, 5)], [ev(8)]])
    })

    // FLAKES R4 (FR4-1, Opus L3): a pane that opens while a run of its project is open asks for that run and shows it.
    it("openRun gives the project's newest open run, by its folder or its key, and null when none is open", () => {
      const p = paceProgress(vi.fn())
      expect(p.openRun({ root: 'C:/repo', key: 'k' })).toBeNull()
      const a = p.begin({ root: 'C:/repo', key: 'k' })
      const b = p.begin({ root: 'C:/repo', key: 'k' })
      const other = p.begin({ root: 'C:/other', key: 'o' })
      expect(p.openRun({ root: 'C:/repo', key: '' })).toBe(b)
      expect(p.openRun({ root: '', key: 'k' })).toBe(b)
      expect(p.openRun({ root: 'C:/other', key: 'o' })).toBe(other)
      expect(p.openRun({ root: 'C:/none', key: 'none' })).toBeNull()
      p.end(b)
      expect(p.openRun({ root: 'C:/repo', key: 'k' })).toBe(a)
      p.end(a)
      expect(p.openRun({ root: 'C:/repo', key: 'k' })).toBeNull()
    })

    it('a run a pane opened on says it is over when it ends, carrying its ask; a run no pane opened on ends saying nothing', () => {
      const send = vi.fn()
      const p = paceProgress(send)
      const asked = p.begin({ root: 'C:/repo', key: 'k', ask: 4 })
      const plain = p.begin({ root: 'C:/other', key: 'o' })
      const quiet = p.begin({ root: 'C:/third', key: 't' })
      expect(p.openRun({ root: 'C:/repo', key: 'k' })).toBe(asked)
      expect(p.openRun({ root: 'C:/other', key: 'o' })).toBe(plain)
      p.end(asked)
      p.end(plain)
      p.end(quiet)
      p.end(asked) // ended already: nothing more
      expect(send.mock.calls).toEqual([
        [{ root: 'C:/repo', projectKey: 'k', stage: '', pct: 100, run: asked, ask: 4, done: true }],
        [{ root: 'C:/other', projectKey: 'o', stage: '', pct: 100, run: plain, done: true }]
      ])
    })

    // FLAKES R9 (F9-4, Opus R8): done is the run's, not a page's. Once any page opened on a run its end is sent, and every
    // page of the project hears it, so a page whose attach answer is still on its way can hear any number of ends first.
    it('every run of a project any page opened on says it is over, one after another, whichever page opened on it (regression pin: passed on R9 as written; F9-4, FLAKES R10 N-6)', () => {
      const send = vi.fn()
      const p = paceProgress(send)
      const owner = { root: 'C:/repo', key: 'k' }
      const runs: number[] = []
      for (let i = 0; i < 20; i++) {
        runs.push(p.begin(owner))
        expect(p.openRun(i % 2 === 0 ? owner : { root: '', key: 'k' })).toBe(runs[i]) // two pages, by folder and by key
      }
      for (const run of runs) p.end(run)
      expect(send.mock.calls.map(([e]) => e.run)).toEqual(runs)
      expect(send.mock.calls.every(([e]) => e.done === true && e.projectKey === 'k' && e.root === 'C:/repo')).toBe(true)
    })

    // FLAKES R10 (lead pin): the pane's done handler ends the run the event names, with no check that it names one, so every
    // done this sends names its run: only a run's end says it is over, and progress pushed saying so is dropped, whichever
    // way it would have gone (a lane's first event, a new stage, the end, within the interval, of no run).
    it('every done sent names its run: only a run ends with done, and progress pushed saying done is dropped on every path (FLAKES R10, lead pin)', () => {
      const send = vi.fn()
      const p = paceProgress(send)
      const owner = { root: 'C:/repo', key: 'k' }
      const run = p.begin({ ...owner, ask: 2 })
      expect(p.openRun(owner)).toBe(run)
      p.push({ ...ev(5), run, done: true }) // its lane's first event
      p.push({ ...ev(10), run })
      p.push({ ...ev(20), run, done: true }) // within the interval
      p.push({ ...ev(20, 'layout'), run, done: true }) // a new stage
      p.push({ ...ev(100, 'layout'), run, done: true }) // the end
      p.push({ ...ev(10, 'structure', 'o'), root: 'C:/other', done: true }) // of no run
      p.push({ ...ev(30), run })
      vi.advanceTimersByTime(PROGRESS_PACE_MS)
      p.end(run)
      const other = { root: 'C:/b', key: 'b' }
      const second = p.begin(other)
      expect(p.openRun(other)).toBe(second)
      p.drop('b', 'C:/b')
      p.end(second)
      p.stop()
      const sent = send.mock.calls.map(([e]) => e as WorldProgressEvent)
      expect(sent.every((e) => e.done === undefined || typeof e.run === 'number')).toBe(true)
      expect(sent).toEqual([
        { ...ev(10), run, ask: 2 },
        { ...ev(30), run, ask: 2 },
        { root: 'C:/repo', projectKey: 'k', stage: '', pct: 100, run, ask: 2, done: true },
        { root: 'C:/b', projectKey: 'b', stage: '', pct: 100, run: second, done: true }
      ])
    })

    it("askOf gives an open run's ask: none for a run begun without one, an ended run or one never begun", () => {
      const p = paceProgress(vi.fn())
      const asked = p.begin({ root: 'C:/repo', key: 'k', ask: 9 })
      const plain = p.begin({ root: 'C:/repo', key: 'k' })
      expect(p.askOf(asked)).toBe(9)
      expect(p.askOf(plain)).toBeUndefined()
      expect(p.askOf(999)).toBeUndefined()
      p.end(asked)
      expect(p.askOf(asked)).toBeUndefined()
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
