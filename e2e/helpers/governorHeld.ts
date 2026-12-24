/**
 * How long the quality governor kept a map at a tier because its frames met that tier's budget (world-perf's governor
 * test): a fast runner draws Low in software at a p95 of 32.6 ms, inside its 33, so the map rightly stays there and the
 * drop to Flat comes later by that much. The frames are cut into the governor's own windows and judged by the governor.
 */
import { frameStats } from '../../src/renderer/src/world/engine/frameSampler'
import { createGovernor, DROP_P95_MS, WINDOW_FRAMES, WINDOW_MS } from '../../src/renderer/src/world/engine/qualityGovernor'

/** From every counted frame's time, drawn from High down: the ms held, and each window's p95, frames and time. */
export function governorHeld(gaps: readonly number[]): { heldMs: number; windows: string[] } {
  const gov = createGovernor({ start: 'high', mode: 'auto' })
  const windows: string[] = []
  let win: number[] = []
  let ms = 0
  let heldMs = 0
  /** The time at this tier since the last window that met its budget: the drop's own time so far. */
  let sinceMs = 0
  for (const g of gaps) {
    win.push(g)
    ms += g
    if (win.length < WINDOW_FRAMES && ms < WINDOW_MS) continue
    const st = frameStats(win)
    const tier = gov.tier()
    windows.push(`${tier} p95 ${st.p95} (${st.frames} in ${Math.round(ms)} ms)`)
    sinceMs += ms
    if (gov.onWindow(st, ms)) sinceMs = 0
    else if (tier !== 'flat' && st.p95 <= DROP_P95_MS[tier]) {
      heldMs += sinceMs
      sinceMs = 0
    }
    win = []
    ms = 0
  }
  return { heldMs, windows }
}
