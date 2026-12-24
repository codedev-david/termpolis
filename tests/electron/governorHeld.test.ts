import { describe, expect, it } from 'vitest'
import { governorHeld } from '../../e2e/helpers/governorHeld'

/** A window of `ms` in frames of `gap` each. */
const win = (gap: number, ms = 2000): number[] => Array.from({ length: Math.ceil(ms / gap) }, () => gap)

describe('governorHeld (world-perf: how long the map rightly stayed at a tier)', () => {
  it('is nothing when every window is over its budget', () => {
    const { heldMs, windows } = governorHeld([...win(50), ...win(50), ...win(40), ...win(40)])
    expect(heldMs).toBe(0)
    expect(windows).toHaveLength(4)
    expect(windows[2]).toMatch(/^low p95 40 /)
  })

  it('counts the time at Low up to the last window that met its budget, the slow window before it too', () => {
    // The Windows runner of run 51522203663, copy 4: 33.2, 32.7, 32.6, then two over.
    const low = [win(33.2), win(32.7), win(32.6)]
    const { heldMs } = governorHeld([...win(53), ...win(54), ...low.flat(), ...win(46), ...win(47)])
    expect(heldMs).toBeCloseTo(low.flat().reduce((a, b) => a + b, 0), 3)
  })

  it('does not count slow windows drawn on after the drop was due: a late drop still shows', () => {
    expect(governorHeld([...win(50), ...win(50), ...win(40), ...win(40), ...win(40), ...win(30)]).heldMs).toBe(0)
  })

  it('has nothing to say with no frames', () => {
    expect(governorHeld([])).toEqual({ heldMs: 0, windows: [] })
  })
})
