// A terminal whose readers are far behind is read a little later: a short pause that always ends by itself.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { HOLD_MS, holdBriefly } from '../../src/main/floodHold'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('holdBriefly', () => {
  it('pauses the pty, and resumes it HOLD_MS later with nobody asking', () => {
    const p = { pause: vi.fn(), resume: vi.fn() }
    holdBriefly(p)
    expect(p.pause).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(HOLD_MS - 1)
    expect(p.resume).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(p.resume).toHaveBeenCalledTimes(1)
  })

  it('a pty that closed meanwhile, or that cannot pause, is left alone', () => {
    const gone = (): never => { throw new Error('closed') }
    holdBriefly({ pause: gone, resume: vi.fn() })
    expect(vi.getTimerCount()).toBe(0) // not paused: nothing to resume
    holdBriefly({ pause: vi.fn(), resume: gone })
    expect(() => vi.advanceTimersByTime(HOLD_MS)).not.toThrow()
    expect(() => holdBriefly({})).not.toThrow()
    expect(vi.getTimerCount()).toBe(0)
  })
})
