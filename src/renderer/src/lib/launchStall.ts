// HOLD-C R8 (the lead's ruling of 2026-11-30): a Windows launch types into its terminal only once main says the console was read
// with the shell alone at the prompt the write lands at (terminalBaselineReady, H8-7 (e)). Main's wait has a cap (10 s). Reaching it
// is no reading, so nothing is typed: typing then would be the typing-ahead bug again, on a slow machine. The terminal's pane shows a
// card instead ("{Agent} didn't start", LaunchStallCard), whose Try again asks main again and types only on its 'ready'. The cap is a
// backstop and never leads to typing.
import { create } from 'zustand'
import { useTerminalStore } from '../store/terminalStore'

/** Main's word on a terminal's baseline: read at a prompt with the shell alone ('ready'), not within its cap ('timeout'), or the
 *  terminal ended or was replaced ('gone'). */
export type BaselineAnswer = 'ready' | 'timeout' | 'gone'

/** Main's cap on one wait (terminalManager.ts BASELINE_WAIT_MS), in the card's words. */
export const BASELINE_CAP_SECONDS = 10

/** A launch in a terminal that is held at the card: the agent it was starting, and whether Try again is waiting on main now. */
export interface LaunchStall { agent: string; waiting: boolean }

/** The terminals whose launch is held at the card. Kept apart from the terminal list, which is saved with the workspace: a card
 *  has nothing to act on after a restart. */
export const useLaunchStalls = create<{ stalls: Record<string, LaunchStall> }>(() => ({ stalls: {} }))

interface Held { retry: () => void; dismiss: () => void }
const held = new Map<string, Held>()

function show(id: string, stall: LaunchStall | null): void {
  useLaunchStalls.setState((s) => {
    const stalls = { ...s.stalls }
    if (stall) stalls[id] = stall
    else delete stalls[id]
    return { stalls }
  })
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
 * the user dismisses the card. A 'timeout' (or any answer that is not one of those) types nothing and shows the card; its Try again
 * asks main again, and a second 'timeout' shows the card again, never a loop. `onStall` runs each time the card is shown.
 */
export function untilBaseline(id: string, agent: string, ask: (id: string) => unknown, onStall?: () => void): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false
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
    const stall = (): void => {
      watch()
      held.set(id, mine)
      show(id, { agent, waiting: false })
      onStall?.()
    }
    const attempt = (): void => {
      void Promise.resolve()
        .then(() => ask(id))
        .then(baselineAnswer, () => 'timeout' as const)
        .then((answer) => {
          if (settled) return
          if (answer === 'ready') finish(true)
          else if (answer === 'gone') finish(false)
          else stall()
        })
    }
    // The card's handle, built once attempt exists: Try again asks main again, Dismiss ends the launch. The buttons reach it only
    // through `held`, which finish takes it out of, so Try again never comes after the launch ended.
    const mine: Held = {
      retry: () => {
        if (useLaunchStalls.getState().stalls[id]?.waiting) return
        show(id, { agent, waiting: true })
        attempt()
      },
      dismiss: () => finish(false),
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
