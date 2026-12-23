// HOLD-C R8 (the lead's ruling of 2026-11-30): a Windows launch types into its terminal only once main says the console was read
// with the shell alone at the prompt the write lands at (terminalBaselineReady, H8-7 (e)), or that the reading is not to be had and
// typing is safe without it (typeAnyway there). Main's wait has a cap (10 s). Reaching it is neither, so nothing is typed: typing then
// would be the typing-ahead bug again, on a slow machine. The terminal's pane shows a card instead ("{Agent} didn't start",
// LaunchStallCard), whose Try again asks main again and types only on its 'ready'.
//
// 2.0 rc.10: main's cap alone stranded every launch on a managed laptop whose endpoint security holds each Termpolis.exe start 10 to 74 s
// (the console helper main reads with is one; David's 2.0.0 run of 2026-12-19). A cap from main is now asked again by itself for
// LAUNCH_PATIENCE_MS, the card saying meanwhile that the agent is starting; only then does it say the agent didn't start. Still only
// 'ready' types.
import { create } from 'zustand'
import { useTerminalStore } from '../store/terminalStore'

/** Main's word on a terminal's baseline: read at a prompt with the shell alone, or safe to type without it ('ready'); neither within
 *  its cap ('timeout'); or the terminal ended or was replaced ('gone'). */
export type BaselineAnswer = 'ready' | 'timeout' | 'gone'

/** Main's cap on one wait (terminalManager.ts BASELINE_WAIT_MS), in the card's words. */
export const BASELINE_CAP_SECONDS = 10

/** How long a launch keeps asking main again, by itself, after main's cap: covers a shell and a console helper that a managed laptop's
 *  endpoint security holds at their start (measured 10 to 74 s each, one after another). Counted from the launch's first ask, and
 *  again from each Try again. */
export const LAUNCH_PATIENCE_MS = 120_000
/** The gap between main's cap and the next ask in that time. */
export const LAUNCH_REASK_MS = 1_000

/** A launch in a terminal that is held at the card: the agent it was starting, whether Try again is waiting on main now, and
 *  `starting` while it is still within its first LAUNCH_PATIENCE_MS (the card says the agent is starting, not that it didn't). */
export interface LaunchStall { agent: string; waiting: boolean; starting?: true }

/** The terminals whose launch is held at the card. Kept apart from the terminal list, which is saved with the workspace: a card
 *  has nothing to act on after a restart. */
export const useLaunchStalls = create<{ stalls: Record<string, LaunchStall> }>(() => ({ stalls: {} }))

interface Held { retry: () => void; dismiss: () => void; supersede: () => void }
const held = new Map<string, Held>()

function show(id: string, stall: LaunchStall | null): void {
  useLaunchStalls.setState((s) => {
    const stalls = { ...s.stalls }
    if (stall) stalls[id] = stall
    else delete stalls[id]
    return { stalls }
  })
}

/** Whether main's IPC response is its cap, well-formed: the one answer a launch asks again for by itself. An error, a missing bridge
 *  or any other shape is no cap, and goes to the card at once. */
function isCap(response: unknown): boolean {
  const r = response as { success?: unknown; data?: unknown } | null | undefined
  return !!r && typeof r === 'object' && r.success === true && r.data === 'timeout'
}

/** Main's answer out of its IPC response. Anything but a well-formed 'ready' or 'gone' (the cap, an error, a missing bridge) is
 *  'timeout': no reading came, so nothing may be typed. */
export function baselineAnswer(response: unknown): BaselineAnswer {
  const r = response as { success?: unknown; data?: unknown } | null | undefined
  const data = r && typeof r === 'object' && r.success === true ? r.data : undefined
  return data === 'ready' || data === 'gone' ? data : 'timeout'
}

/** The name a card gives the agent a command starts, for a launch that has no profile name to hand. */
export function agentLabel(command: string | undefined): string {
  // split gives at least one part, '' for a blank command.
  const word = (command ?? '').trim().split(/\s+/)[0]
  if (word === 'claude') return 'Claude Code'
  if (word === 'codex') return 'OpenAI Codex'
  if (word === 'agy' || word === 'gemini') return 'Gemini / Antigravity CLI'
  return word || 'The agent'
}

/**
 * Resolves true once main answers 'ready' for terminal `id`, and false once it answers 'gone', the terminal leaves the store, or
 * the user dismisses the card. Main's cap within `patienceMs` of the first ask (or of a Try again) asks again LAUNCH_REASK_MS later,
 * the card showing the agent starting (`starting`) or, after a Try again, waiting. A cap after that, or any answer that is not one of
 * main's, types nothing and shows the card; its Try again asks main again. `onStall` runs each time the card is first shown, and
 * each time it shows the agent didn't start. A second launch held in the same terminal takes the card: the first asks nothing more.
 */
export function untilBaseline(id: string, agent: string, ask: (id: string) => unknown, onStall?: () => void,
  patienceMs = LAUNCH_PATIENCE_MS): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false
    let superseded = false
    let shown = false
    let since = Date.now()
    let unwatch: (() => void) | null = null
    // Runs once: after it the handle is out of `held` (stall sets it only before), the watch is off, and an answer is ignored.
    const finish = (ok: boolean): void => {
      settled = true
      unwatch?.()
      if (held.get(id) === mine) {
        held.delete(id)
        show(id, null)
      }
      resolve(ok)
    }
    const watch = (): void => {
      if (unwatch) return
      const here = (): boolean => useTerminalStore.getState().terminals.some((t) => t.id === id)
      let seen = here()
      unwatch = useTerminalStore.subscribe(() => {
        const now = here()
        if (seen && !now) finish(false)
        seen = seen || now
      })
    }
    const hold = (): void => {
      watch()
      const before = held.get(id)
      if (before && before !== mine) before.supersede()
      held.set(id, mine)
    }
    const stall = (): void => {
      hold()
      shown = true
      show(id, { agent, waiting: false })
      onStall?.()
    }
    // Main's cap within the patience: the card says the agent is starting (or, after a Try again, still shows it waiting), and main
    // is asked again shortly. Nothing is typed meanwhile.
    const keepWaiting = (): void => {
      hold()
      if (!shown) {
        shown = true
        show(id, { agent, waiting: true, starting: true })
        onStall?.()
      }
      setTimeout(() => { if (!settled && !superseded) attempt() }, LAUNCH_REASK_MS)
    }
    const attempt = (): void => {
      void Promise.resolve()
        .then(() => ask(id))
        .then((r) => ({ answer: baselineAnswer(r), cap: isCap(r) }), () => ({ answer: 'timeout' as const, cap: false }))
        .then(({ answer, cap }) => {
          if (settled || superseded) return
          if (answer === 'ready') finish(true)
          else if (answer === 'gone') finish(false)
          else if (cap && Date.now() - since < patienceMs) keepWaiting()
          else stall()
        })
    }
    // The card's handle, built once attempt exists: Try again asks main again, Dismiss ends the launch. The buttons reach it only
    // through `held`, which finish takes it out of, so Try again never comes after the launch ended.
    const mine: Held = {
      retry: () => {
        if (useLaunchStalls.getState().stalls[id]?.waiting) return
        since = Date.now()
        show(id, { agent, waiting: true })
        attempt()
      },
      dismiss: () => finish(false),
      supersede: () => { superseded = true },
    }
    attempt()
  })
}

/** The card's Try again: asks main again for the launch held in terminal `id`. */
export function retryLaunch(id: string): void {
  held.get(id)?.retry()
}

/** The card's Dismiss: ends the launch held in terminal `id`, leaving its shell as it is. */
export function dismissLaunch(id: string): void {
  held.get(id)?.dismiss()
}
