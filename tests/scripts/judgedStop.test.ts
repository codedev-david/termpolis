import { describe, expect, it } from 'vitest'
import { judgedMs, type Work } from '../../e2e/helpers/judgedStop'

/** Four samples a second from 0 to `to` ms; the process works `share` of the time between `a` and `b`, and not at all otherwise. */
const work = (to: number, a = 0, b = 0, share = 1): Work[] =>
  Array.from({ length: to / 250 + 1 }, (_, i) => {
    const sec = (Math.max(0, Math.min(i * 250, b) - a) * share) / 1000
    return { at: i * 250, main: sec, window: sec }
  })
const full = [{ from: 10_000, to: 80_000 }]

describe('how long a stop counts against Termpolis (the freeze test)', () => {
  it('counts a stop in full while there is memory, however little was worked', () => {
    expect(judgedMs({ at: 8_000, ms: 6_000 }, 'window', full, work(90_000))).toBe(6_000)
    expect(judgedMs({ at: 30_000, ms: 6_000 }, 'window', [], work(90_000))).toBe(6_000)
  })
  it('counts only the time worked while the memory is full', () => {
    expect(judgedMs({ at: 40_000, ms: 20_000 }, 'window', full, work(90_000, 20_000, 40_000, 0.05))).toBeCloseTo(1_000)
  })
  it('still counts a freeze of Termpolis itself while the memory is full', () => {
    expect(judgedMs({ at: 36_000, ms: 6_000 }, 'main', full, work(90_000, 30_000, 36_000, 0.75))).toBeCloseTo(4_500)
  })
  it('never counts more than the stop, however many threads worked', () => {
    expect(judgedMs({ at: 36_000, ms: 6_000 }, 'main', full, work(90_000, 30_000, 36_000, 3))).toBe(6_000)
  })
  it('counts the part outside the full memory in full, and adds what was worked inside it', () => {
    expect(judgedMs({ at: 12_000, ms: 5_000 }, 'window', full, work(90_000))).toBe(3_000)
    expect(judgedMs({ at: 12_000, ms: 5_000 }, 'window', full, work(90_000, 7_000, 12_000))).toBe(5_000)
  })
  it('reads the process that stood still', () => {
    const only = work(90_000, 30_000, 36_000).map((w) => ({ ...w, main: 0 }))
    expect(judgedMs({ at: 36_000, ms: 6_000 }, 'main', full, only)).toBe(0)
    expect(judgedMs({ at: 36_000, ms: 6_000 }, 'window', full, only)).toBe(6_000)
  })
  it('excuses nothing it has no reading for', () => {
    const g = { at: 36_000, ms: 6_000 }
    expect(judgedMs(g, 'window', full, [])).toBe(6_000)
    expect(judgedMs(g, 'window', full, work(33_000))).toBe(6_000)
    expect(judgedMs(g, 'window', full, work(90_000).filter((w) => w.at > 31_000))).toBe(6_000)
    expect(judgedMs(g, 'window', full, work(90_000).map((w) => ({ ...w, window: null })))).toBe(6_000)
    // Another process took its place: its count starts again.
    expect(judgedMs(g, 'window', full, work(90_000).map((w) => ({ ...w, window: w.at < 33_000 ? 50 : 1 })))).toBe(6_000)
  })
})
