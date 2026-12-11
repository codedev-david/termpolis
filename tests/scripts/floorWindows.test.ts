import { describe, expect, it } from 'vitest'
import { ARRIVAL_SHOWN_MIN, floorWindowRows } from '../../e2e/helpers/floorWindows'
import type { FloorWindow } from '../../e2e/helpers/floorWindows'

// The windows of G1-WIDE windows 48696880600, job e2e (1,1) 149686513231 @3f4e18bc9, as its log recorded them: the
// arrival counted 0 frames (SAMPLER_SKIP_FRAMES after its wake took them all) while 21 frames were shown.
const row = (scenario: string, frames: number, heldEnd = false): FloorWindow => ({ scenario, frames, heldStart: false, heldEnd })
const G1_WINDOWS: FloorWindow[] = [
  row('arrival', 0, true), { ...row('settle', 572), heldStart: true }, row('orbit 1', 249), row('orbit 2', 241), row('orbit 3', 237),
  row('ask pulse', 212), row('fog', 176), row('typing', 0), row('after typing', 37),
]
const G1_ARRIVAL_SHOWN = 21

describe('floorWindowRows (floor :579, LEAD ruling 3)', () => {
  it('reads the arrival from the frames it showed: G1 48696880600 (0 counted, 21 shown) measured its arrival', () => {
    const rows = floorWindowRows(G1_WINDOWS, G1_ARRIVAL_SHOWN)
    expect(rows.map((r) => r.scenario)).toEqual(['arrival', 'settle', 'orbit 1', 'orbit 2', 'orbit 3', 'ask pulse', 'fog', 'after typing'])
    expect(rows.filter((r) => !r.ok)).toEqual([])
  })

  it('an arrival that showed fewer than ARRIVAL_SHOWN_MIN frames fails, whatever it counted', () => {
    expect(ARRIVAL_SHOWN_MIN).toBe(10)
    const shortOf = floorWindowRows(G1_WINDOWS, 9).find((r) => r.scenario === 'arrival')
    expect(shortOf?.ok).toBe(false)
    expect(shortOf?.message).toMatch(/the arrival window showed 9 frames, under 10/)
    const counted = floorWindowRows([row('arrival', 6, true)], 0)[0]
    expect(counted.ok).toBe(false)
    expect(floorWindowRows([row('arrival', 0, true)], 10)[0].ok).toBe(true)
  })

  it('every other window stays on its counted frames: none counted fails, whatever the arrival showed', () => {
    for (const name of ['settle', 'orbit 1', 'orbit 3', 'ask pulse', 'fog', 'after typing']) {
      const rows = floorWindowRows(G1_WINDOWS.map((x) => (x.scenario === name ? { ...x, frames: 0 } : x)), 500)
      const r = rows.find((x) => x.scenario === name)
      expect(r?.ok, name).toBe(false)
      expect(r?.message).toBe(`the ${name} window counted no frames (loopsHeld ${name === 'settle'} -> false)`)
      expect(rows.filter((x) => !x.ok)).toHaveLength(1)
    }
  })

  it('the typing window is not a row: it yields to the keys and has its own bar', () => {
    expect(floorWindowRows([row('typing', 0)], 0)).toEqual([])
  })
})
