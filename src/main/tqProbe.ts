// DIAGNOSTIC ONLY (never lands): pdiag2, the TERMQUERY outage soak's echo latency split end to end on main. Off until
// the spec sets globalThis.__tqProbe.on; then main records the echo terminal's stamps, its busy intervals by category,
// every hooked macrotask (async_hooks, by resource type) and event-loop-utilization marks.
import { performance, PerformanceObserver } from 'perf_hooks'
import { createHook } from 'async_hooks'

type Probe = {
  echo: string
  on: boolean
  ev: Array<[string, number, string]>
  iv: Record<string, number[]>
  elu: Array<[string, number, number, number]>
  promiseInits: number
  mark: (label: string) => void
}
const g = globalThis as unknown as { __tqProbe?: Probe }
const st: Probe = g.__tqProbe || (g.__tqProbe = { echo: '', on: false, ev: [], iv: {}, elu: [], promiseInits: 0, mark: () => {} })
if (!st.elu) st.elu = []
if (!st.promiseInits) st.promiseInits = 0

export const tqAbs = (): number => performance.timeOrigin + performance.now()

const clip = (s: string): string => (s.length <= 256 ? s : s.slice(0, 128) + s.slice(-128))

/** A stamp on the echo terminal's path (only the echo terminal's). */
export function tqEv(name: string, id: string, data: string): void {
  if (st.on && id === st.echo && typeof data === 'string') st.ev.push([name, tqAbs(), clip(data)])
}

/** A busy interval of main's, from t0 to now. */
export function tqIv(cat: string, t0: number): void {
  if (!st.on) return
  ;(st.iv[cat] || (st.iv[cat] = [])).push(t0, tqAbs())
}

/** Event-loop utilization raw counters at a labelled moment (the spec calls it at each round's start and end). */
st.mark = (label: string): void => {
  try {
    const e = performance.eventLoopUtilization()
    st.elu.push([label, tqAbs(), e.idle, e.active])
  } catch { st.elu.push([label, tqAbs(), 0, 0]) }
}

try {
  const obs = new PerformanceObserver((list) => {
    if (!st.on) return
    const a = st.iv.gc || (st.iv.gc = [])
    for (const e of list.getEntries()) a.push(performance.timeOrigin + e.startTime, performance.timeOrigin + e.startTime + e.duration)
  })
  obs.observe({ entryTypes: ['gc'] })
} catch { /* diag */ }

// Every top-level macrotask node's async_hooks sees (timers, immediates, pipe/socket reads...), as a busy interval
// 'T:<type>'. Promises, ticks and microtasks are not tasks; Electron's own IPC dispatch is not hooked (its handlers are
// stamped by category instead).
try {
  const SKIP = new Set(['PROMISE', 'TickObject', 'Microtask'])
  const kinds = new Map<number, string>()
  let depth = 0
  let t0 = 0
  let kind = ''
  const hook = createHook({
    init(id: number, type: string) {
      if (SKIP.has(type)) { if (type === 'PROMISE') st.promiseInits++; return }
      kinds.set(id, type)
    },
    before(id: number) {
      if (depth++ !== 0) return
      const k = kinds.get(id)
      if (k && st.on) { t0 = tqAbs(); kind = k } else kind = ''
    },
    after() {
      if (--depth !== 0) { if (depth < 0) depth = 0; return }
      if (kind) { tqIv('T:' + kind, t0); kind = '' }
    },
    destroy(id: number) { kinds.delete(id) },
    trackPromises: false,
  } as Parameters<typeof createHook>[0])
  hook.enable()
} catch { /* diag */ }
