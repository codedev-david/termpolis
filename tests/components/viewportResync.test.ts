import { describe, it, expect } from 'vitest'
import { resyncViewportScroll } from '../../src/renderer/src/components/TerminalPane/viewportResync'

// A buffer position and the lines scrolled through the public API, as xterm would move them.
function fakeTerm(baseY: number, viewportY: number) {
  const calls: number[] = []
  const active = { baseY, viewportY }
  const term = {
    buffer: { active },
    scrollLines: (n: number) => {
      calls.push(n)
      active.viewportY = Math.max(0, Math.min(active.baseY, active.viewportY + n))
    },
  }
  return { term: term as unknown as Parameters<typeof resyncViewportScroll>[0], calls, active }
}

describe('resyncViewportScroll: xterm writes its scroll offset again and the view stays where it was', () => {
  it('at the bottom: one line up and back down', () => {
    const f = fakeTerm(270, 270)
    resyncViewportScroll(f.term)
    expect(f.calls).toEqual([-1, 1])
    expect(f.active.viewportY).toBe(270)
  })

  it('scrolled up by the user: one line up and back, still scrolled up', () => {
    const f = fakeTerm(270, 120)
    resyncViewportScroll(f.term)
    expect(f.calls).toEqual([-1, 1])
    expect(f.active.viewportY).toBe(120)
  })

  it('at the top of a scrollback: one line down and back up', () => {
    const f = fakeTerm(270, 0)
    resyncViewportScroll(f.term)
    expect(f.calls).toEqual([1, -1])
    expect(f.active.viewportY).toBe(0)
  })

  it('no scrollback (or the alternate screen): nothing to put back', () => {
    const f = fakeTerm(0, 0)
    resyncViewportScroll(f.term)
    expect(f.calls).toEqual([])
  })
})
