// procLane.ts: the proc host's interactive lane for console asks (SHELLFLAKE OF-6). The lane itself, with a fake
// setLane: the platform gate, the count, the cap and the drop. The asks' exit paths through the host are in
// procHost.lane.test.ts.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createProcLane, PROC_LANE_CAP_GRACE_MS } from '../../src/main/procLane'

let calls: boolean[]
let log: ReturnType<typeof vi.fn>
const lane = (platform: NodeJS.Platform = 'win32') => createProcLane({ setLane: (on) => { calls.push(on) }, platform, log: log as any })

beforeEach(() => {
  vi.useFakeTimers()
  calls = []
  log = vi.fn()
})
afterEach(() => { vi.useRealTimers() })

describe('Windows: raised for the first hold, lowered when the last one ends', () => {
  it('one hold: normal on the hold, below normal on the release', () => {
    const l = lane()
    const release = l.hold(5_000)
    expect(calls).toEqual([true])
    expect(l.held()).toBe(1)
    release()
    expect(calls).toEqual([true, false])
    expect(l.held()).toBe(0)
  })

  it('overlapping holds raise once and lower once, after the last', () => {
    const l = lane()
    const a = l.hold(5_000)
    const b = l.hold(5_000)
    const c = l.hold(5_000)
    expect(calls).toEqual([true])
    expect(l.held()).toBe(3)
    b()
    a()
    expect(calls).toEqual([true])
    expect(l.held()).toBe(1)
    c()
    expect(calls).toEqual([true, false])
    expect(l.held()).toBe(0)
  })

  it('a release called twice counts once: the count never goes below zero and never lets go of another hold', () => {
    const l = lane()
    const a = l.hold(5_000)
    a()
    a()
    expect(l.held()).toBe(0)
    expect(calls).toEqual([true, false])
    const b = l.hold(5_000)
    a() // a's late repeat while b holds: b keeps the lane
    expect(l.held()).toBe(1)
    expect(calls).toEqual([true, false, true])
    b()
    expect(calls).toEqual([true, false, true, false])
  })

  it('a setLane that throws is swallowed (best effort) and the count still moves', () => {
    const l = createProcLane({ setLane: () => { throw new Error('EACCES') }, platform: 'win32', log: log as any })
    const r = l.hold(5_000)
    expect(l.held()).toBe(1)
    expect(() => r()).not.toThrow()
    expect(l.held()).toBe(0)
  })
})

describe('the cap: a hold nothing released goes at its deadline plus the grace', () => {
  it('drops the hold and the lane, and says so once', () => {
    const l = lane()
    l.hold(5_000)
    vi.advanceTimersByTime(5_000 + PROC_LANE_CAP_GRACE_MS - 1)
    expect(l.held()).toBe(1)
    expect(log).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(l.held()).toBe(0)
    expect(calls).toEqual([true, false])
    expect(log).toHaveBeenCalledTimes(1)
    expect(String(log.mock.calls[0][0])).toMatch(/held the lane past its 5000 ms deadline/)
  })

  it('a hold released in time never trips the cap afterwards', () => {
    const l = lane()
    l.hold(5_000)()
    vi.advanceTimersByTime(60_000)
    expect(log).not.toHaveBeenCalled()
    expect(calls).toEqual([true, false])
  })

  it('each hold has its own cap: an early one capped leaves a later one holding the lane', () => {
    const l = lane()
    l.hold(1_000)
    const late = l.hold(5_000)
    vi.advanceTimersByTime(1_000 + PROC_LANE_CAP_GRACE_MS)
    expect(l.held()).toBe(1)
    expect(calls).toEqual([true])
    late()
    expect(calls).toEqual([true, false])
  })

  it('with no log given it warns on the console', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      createProcLane({ setLane: (on) => { calls.push(on) }, platform: 'win32' }).hold(100)
      vi.advanceTimersByTime(100 + PROC_LANE_CAP_GRACE_MS)
      expect(warn).toHaveBeenCalledWith('[proc lane] a console ask held the lane past its 100 ms deadline; dropped')
    } finally {
      warn.mockRestore()
    }
  })

  it('the grace is a quarter second', () => {
    expect(PROC_LANE_CAP_GRACE_MS).toBe(250)
  })
})

describe('dropAll (the host is going)', () => {
  it('drops every hold and lowers once; the holds released later count nothing', () => {
    const l = lane()
    const a = l.hold(5_000)
    l.hold(5_000)
    l.dropAll()
    expect(l.held()).toBe(0)
    expect(calls).toEqual([true, false])
    a()
    expect(calls).toEqual([true, false])
    vi.advanceTimersByTime(60_000)
    expect(log).not.toHaveBeenCalled()
  })

  it('with nothing held it does nothing', () => {
    const l = lane()
    l.dropAll()
    expect(calls).toEqual([])
  })
})

describe('Linux and macOS: never called (going back down would be refused there)', () => {
  it.each(['linux', 'darwin'] as const)('%s: a hold and its release call nothing and count nothing', (platform) => {
    const l = lane(platform)
    const r = l.hold(5_000)
    expect(l.held()).toBe(0)
    r()
    l.dropAll()
    vi.advanceTimersByTime(60_000)
    expect(calls).toEqual([])
    expect(log).not.toHaveBeenCalled()
  })

  it('reads process.platform when none is given', () => {
    const l = createProcLane({ setLane: (on) => { calls.push(on) }, log: log as any })
    l.hold(5_000)()
    expect(calls).toEqual(process.platform === 'win32' ? [true, false] : [])
  })
})
