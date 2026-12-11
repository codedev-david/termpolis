// OF32-DIAG (never lands): the main thread's stalls from launch, for e2e/launch-typing.spec.ts. A 5 ms timer; each gap
// longer than GAP_KEEP_MS is kept as [end epoch ms, gap ms]. Runs for the first PROBE_MS of the process, then stops.
const GAP_KEEP_MS = 16
const PROBE_MS = 90_000
const TICK_MS = 5

type Of32Probe = { gaps: [number, number][]; ticks: number; stop: () => void }
const now = (): number => performance.timeOrigin + performance.now()
const probe: Of32Probe = { gaps: [], ticks: 0, stop: () => {} }
;(globalThis as unknown as { __of32probe?: Of32Probe }).__of32probe = probe
const born = now()
let last = born
const timer = setInterval(() => {
  const t = now()
  probe.ticks++
  if (t - last > GAP_KEEP_MS && probe.gaps.length < 5000) probe.gaps.push([t, t - last])
  last = t
  if (t - born > PROBE_MS) clearInterval(timer)
}, TICK_MS)
// Never holds the process open.
;(timer as unknown as { unref?: () => void }).unref?.()
probe.stop = () => clearInterval(timer)
