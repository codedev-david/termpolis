// Scratch (wip/ls11-timing, never merged): how long the first stage of the building-cap repair takes on this runner,
// over draws 8/1..200 of the repository tree. Prints the runner's CPU, the worst draws and the totals.
import { cpus } from 'node:os'
import { describe, expect, it } from 'vitest'
import { BUILDING_FILES_MAX, groupProject } from '../../src/main/world/group'
import { firstRepair } from '../../src/main/world/refine'
import { drawOf } from './ls11Draws'

describe('ls11 first-stage timing (scratch)', () => {
  it('times firstRepair and groupProject on 8/1..200', () => {
    const rows: { d: number; first: number; group: number; steps: number; files: number }[] = []
    for (let d = 1; d <= 200; d++) {
      const { snap, bounds } = drawOf(8, d)
      const g0 = performance.now()
      const g = groupProject(snap, bounds)
      const group = performance.now() - g0
      const cap = g.cap
      if (!cap) continue
      const n = cap.input.files.length
      const times: number[] = []
      let steps = 0
      for (let r = 0; r < 3; r++) {
        const t0 = performance.now()
        const res = firstRepair(cap.input, { cap: BUILDING_FILES_MAX, rmin: Math.ceil(n / 180) })
        times.push(performance.now() - t0)
        steps = res.firstSteps ?? res.lsSteps ?? 0
      }
      times.sort((a, b) => a - b)
      rows.push({ d, first: times[1], group, steps, files: n })
    }
    rows.sort((a, b) => b.first - a.first)
    const sum = rows.reduce((s, r) => s + r.first, 0)
    const out = [
      `LS11TIMING cpu=${cpus()[0]?.model} n=${cpus().length} node=${process.version} platform=${process.platform}`,
      `LS11TIMING draws=${rows.length} meanFirst=${(sum / rows.length).toFixed(1)}ms maxGroup=${Math.max(...rows.map((r) => r.group)).toFixed(1)}ms`,
      ...rows.slice(0, 8).map((r) => `LS11TIMING draw=8/${r.d} first=${r.first.toFixed(1)}ms group=${r.group.toFixed(1)}ms steps=${r.steps} files=${r.files}`),
    ]
    console.log(out.join('\n'))
    expect(rows.length).toBeGreaterThan(0)
  }, 1_500_000)
})
