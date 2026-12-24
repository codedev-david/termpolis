import { describe, expect, it, vi } from 'vitest'
import { CHECK_EVERY_MS, startKeepingInMemory, type KeepInMemoryDeps } from '../../src/main/keepInMemory'

const GB = 1024 ** 3

/** A 16 GB computer with most of it free, running main (1), the graphics process (2) and the window (3). */
function setup(over: Partial<KeepInMemoryDeps> = {}) {
  const inUse: Record<number, number> = { 1: 160, 2: 200, 3: 480, 4: 90 }
  const free = { bytes: 12 * GB }
  const keep = vi.fn((_pid: number, _mb: number) => true)
  const log = vi.fn()
  let tick = (): void => { throw new Error('no timer was started') }
  const every = vi.fn((fn: () => void, _ms: number) => { tick = fn })
  startKeepingInMemory({
    keep: () => keep,
    metrics: () => [
      { pid: 1, type: 'Browser' }, { pid: 2, type: 'GPU' }, { pid: 3, type: 'Tab' }, { pid: 4, type: 'Utility' }, { pid: 5, type: 'Tab' },
    ].map((p) => ({ ...p, memory: { workingSetSize: (inUse[p.pid] ?? 50) * 1024 } })),
    windowPid: () => 3,
    totalMemory: () => 16 * GB,
    freeMemory: () => free.bytes,
    every,
    log,
    ...over,
  })
  return { inUse, free, keep, log, every, tick: () => tick() }
}

describe('startKeepingInMemory', () => {
  it('asks for what main, the graphics and the window use and a quarter more, and for no other process', () => {
    const s = setup()
    expect(s.every).toHaveBeenCalledWith(expect.any(Function), CHECK_EVERY_MS)
    s.tick()
    expect(s.keep.mock.calls).toEqual([[1, 200], [2, 250], [3, 600]])
    expect(s.log).toHaveBeenCalledTimes(1)
    expect(s.log.mock.calls[0][0]).toMatch(/keeps 1050 MB/)
  })

  it('asks again only when a process has changed by more than a tenth', () => {
    const s = setup()
    s.tick()
    s.keep.mockClear()
    s.inUse[3] = 500
    s.tick()
    expect(s.keep).not.toHaveBeenCalled()
    s.inUse[3] = 800
    s.tick()
    expect(s.keep.mock.calls).toEqual([[3, 1000]])
  })

  it('gives memory back when the app needs less, but not while the computer is short of it', () => {
    const s = setup()
    s.tick()
    s.keep.mockClear()
    s.inUse[3] = 240
    s.free.bytes = 3 * GB
    s.tick()
    expect(s.keep).not.toHaveBeenCalled()
    s.free.bytes = 12 * GB
    s.tick()
    expect(s.keep.mock.calls).toEqual([[3, 300]])
  })

  it('never asks for more than an eighth of the computer for one process', () => {
    const s = setup({ totalMemory: () => 4 * GB })
    s.inUse[3] = 900
    s.tick()
    expect(s.keep).toHaveBeenCalledWith(3, 512)
  })

  it('starts afresh with a window that has a new process', () => {
    let pid = 3
    const s = setup({ windowPid: () => pid })
    s.tick()
    s.keep.mockClear()
    pid = 5
    s.tick()
    expect(s.keep.mock.calls).toEqual([[5, 63]])
  })

  it('does without the window while there is none', () => {
    const s = setup({ windowPid: () => undefined })
    s.tick()
    expect(s.keep.mock.calls.map((c) => c[0])).toEqual([1, 2])
  })

  it('says once when Windows refuses, and tries again', () => {
    const s = setup()
    s.keep.mockReturnValue(false)
    s.tick()
    s.tick()
    expect(s.keep).toHaveBeenCalledTimes(6)
    expect(s.log).toHaveBeenCalledTimes(1)
    expect(s.log.mock.calls[0][0]).toMatch(/would not/)
  })

  it('leaves the app alone when something throws', () => {
    const s = setup({ metrics: () => { throw new Error('gone') } })
    expect(() => s.tick()).not.toThrow()
  })

  it('starts nothing where the module cannot do it', () => {
    expect(setup({ keep: () => undefined }).every).not.toHaveBeenCalled()
  })
})
