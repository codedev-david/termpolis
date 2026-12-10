// launchWarmup.ts (OF-25)
//
// The launch warm-up loads the local models ahead of their first use: the embedder (one probe embed), the router's
// seed examples (56 embeds on a fresh data folder) and the search re-reader's cross-encoder (on its worker, with
// half the machine's cores as WASM threads). Together that is one to two busy cores for a few seconds. Run in the
// first seconds after launch, it landed on the user's first keystrokes: on a 4-core machine the echo of the first
// keys after a pane mounts took 75-124 ms with the models present against 12-51 ms without them (OF-25 DIAG-AB).
//
// So the warm-up waits: no step starts before WARM_SETTLE_MS after launch, nor within WARM_QUIET_MS of a keystroke
// (typingQuiet.ts, which every terminal write notes, the direct typing line's included). The steps run one at a
// time, each waiting for quiet again, so typing that resumes holds back the steps not yet started. The wait is
// capped (WARM_MAX_WAIT_MS from launch): a terminal that is never quiet must not leave the models cold for good.
//
// Nothing here is needed for correctness: every model also loads on its first use (a search, a routed message), so a
// use before the warm-up only pays the load itself, as it did before 1.26. It never throws: a failed step is logged
// and the next one runs.

import { msSinceTyping } from './typingQuiet'

/** No warm-up step starts sooner than this after launch. */
export const WARM_SETTLE_MS = 10_000
/** Nor within this long of a keystroke. */
export const WARM_QUIET_MS = 2_000
/** After this long from launch the steps go ahead, typing or not. */
export const WARM_MAX_WAIT_MS = 60_000

export interface WarmStep {
  name: string
  run: () => Promise<unknown>
}

export interface WarmStepResult {
  name: string
  /** When the step started, in ms from launch. */
  startMs: number
  /** How long it ran. */
  ms: number
  ok: boolean
}

export interface WarmupResult {
  /** When the last step finished, in ms from launch. */
  doneMs: number
  /** Whether a step went ahead at the cap rather than at quiet. */
  capped: boolean
  steps: WarmStepResult[]
}

export interface LaunchWarmupDeps {
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  msSinceTyping?: () => number
  log?: (line: string) => void
  settleMs?: number
  quietMs?: number
  maxWaitMs?: number
}

const realSleep = (ms: number): Promise<void> =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms) as unknown as { unref?: () => void }
    t.unref?.() // a pending warm-up never keeps the app alive
  })

let last: WarmupResult | null = null

/** The last warm-up's timings (null until one has finished). */
export function lastLaunchWarmup(): WarmupResult | null {
  return last
}

/** Test seam. */
export function _resetLaunchWarmupForTests(): void {
  last = null
}

/** Runs the steps in order once the launch has settled and typing is quiet (see the header). `launchedAt` is the
 *  time the settle period counts from. */
export async function runLaunchWarmup(steps: WarmStep[], launchedAt: number, deps: LaunchWarmupDeps = {}): Promise<WarmupResult> {
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? realSleep
  const sinceTyping = deps.msSinceTyping ?? (() => msSinceTyping(now()))
  const settleMs = deps.settleMs ?? WARM_SETTLE_MS
  const quietMs = deps.quietMs ?? WARM_QUIET_MS
  const maxWaitMs = deps.maxWaitMs ?? WARM_MAX_WAIT_MS
  let capped = false

  const waitForQuiet = async (): Promise<void> => {
    for (;;) {
      const elapsed = now() - launchedAt
      if (elapsed >= maxWaitMs) { capped = true; return }
      const gap = sinceTyping()
      const need = Math.max(settleMs - elapsed, quietMs - (Number.isFinite(gap) ? Math.max(0, gap) : quietMs))
      if (need <= 0) return
      await sleep(Math.min(need, maxWaitMs - elapsed))
    }
  }

  const results: WarmStepResult[] = []
  for (const step of steps) {
    await waitForQuiet()
    const start = now()
    let ok = false
    try { ok = (await step.run()) !== false } catch { ok = false }
    results.push({ name: step.name, startMs: start - launchedAt, ms: now() - start, ok })
  }
  last = { doneMs: now() - launchedAt, capped, steps: results }
  try {
    deps.log?.(`[termpolis][memory] launch warm-up done ${last.doneMs} ms after launch${capped ? ' (went ahead at the cap)' : ''}: `
      + results.map((r) => `${r.name} ${r.ok ? 'ok' : 'FAILED'} at ${r.startMs} ms, ${r.ms} ms`).join('; '))
  } catch { /* logging never fails the warm-up */ }
  return last
}
