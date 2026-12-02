// DIAGNOSTIC ONLY (never lands): splits the TERMQUERY outage soak's echo latency (pdiag). Off until the spec sets
// globalThis.__tqProbe.on; then main records its stamps for the echo terminal and its busy intervals, by category.
import { performance, PerformanceObserver } from 'perf_hooks'

type Probe = { echo: string; on: boolean; ev: Array<[string, number, string]>; iv: Record<string, number[]> }
const g = globalThis as unknown as { __tqProbe?: Probe }
const st: Probe = g.__tqProbe || (g.__tqProbe = { echo: '', on: false, ev: [], iv: {} })

export const tqAbs = (): number => performance.timeOrigin + performance.now()

const clip = (s: string): string => (s.length <= 256 ? s : s.slice(0, 128) + s.slice(-128))

/** A stamp on the echo terminal's path: 'in' (its write reached main), 'data' (its pty output), 'send' (to the renderer). */
export function tqEv(name: string, id: string, data: string): void {
  if (st.on && id === st.echo && typeof data === 'string') st.ev.push([name, tqAbs(), clip(data)])
}

/** A busy interval of main's, from t0 to now. */
export function tqIv(cat: string, t0: number): void {
  if (!st.on) return
  ;(st.iv[cat] || (st.iv[cat] = [])).push(t0, tqAbs())
}

try {
  const obs = new PerformanceObserver((list) => {
    if (!st.on) return
    const a = st.iv.gc || (st.iv.gc = [])
    for (const e of list.getEntries()) a.push(performance.timeOrigin + e.startTime, performance.timeOrigin + e.startTime + e.duration)
  })
  obs.observe({ entryTypes: ['gc'] })
} catch { /* diag */ }
