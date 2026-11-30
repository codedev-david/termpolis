/**
 * IPC for Settings ▸ Processes. Three request/response channels:
 *   processes:scan-stuck — what looks stuck right now (stuckProcesses.ts says what that means)
 *   processes:cancel-scan — let go of the scan this window is waiting on; true when it was waiting on one.
 *                          The scan stops (its PowerShell is ended) once no window waits on it.
 *   processes:kill-stuck — end the given { pid, created } targets; `stuckOnly: true` (the
 *                          "Kill all stuck" button) also skips any target no longer stuck
 *
 * The renderer never names a pid on its own authority: a kill re-scans and refuses every
 * target that is no longer on the list. Overlapping scans share one run, because a scan is a
 * PowerShell process plus netstat and a double-clicked Refresh should not start two. A run keeps
 * the windows waiting on it (event.sender.id), so a Cancel from one window never stops a scan
 * another window still waits on, and a stale Cancel never stops a scan started after its own. A window that closes
 * mid-scan lets go too (its WebContents' 'destroyed'), so the others' Cancel still stops the run, and a run nobody
 * waits on any more stops at once.
 */
import { ok, err } from './ipcResult'
import {
  scanStuckProcesses,
  killStuckProcesses,
  type StuckScan,
  type StuckKillResult,
  type StuckKillOptions,
} from './stuckProcesses'

export interface StuckProcessIpcLike {
  handle(channel: string, listener: (event: unknown, input?: unknown) => unknown): void
}

export interface StuckProcessIpcDeps {
  scan?: (opts: { signal: AbortSignal }) => Promise<StuckScan>
  kill?: (targets: unknown, opts: StuckKillOptions) => Promise<StuckKillResult>
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export function registerStuckProcessIpc(ipc: StuckProcessIpcLike, deps: StuckProcessIpcDeps = {}): void {
  const scan = deps.scan ?? ((opts: { signal: AbortSignal }) => scanStuckProcesses(opts))
  const kill = deps.kill ?? ((targets: unknown, opts: StuckKillOptions) => killStuckProcesses(targets, {}, opts))
  /** `waiters`: each window waiting on the run, with what stops listening for it closing. */
  type Run = { promise: Promise<StuckScan>; ctl: AbortController; waiters: Map<unknown, () => void> }
  type Sender = { id?: unknown; once?: unknown; removeListener?: unknown }
  let inFlight: Run | null = null
  const senderObj = (event: unknown): Sender | undefined => (event as { sender?: Sender } | null)?.sender
  /** The window asking: Electron's WebContents id, or undefined for a caller with none. */
  const senderOf = (event: unknown): unknown => senderObj(event)?.id

  /** `who` stops waiting on `run`; the run stops once nobody waits on it. False when `who` was not waiting. */
  const leave = (run: Run, who: unknown): boolean => {
    const detach = run.waiters.get(who)
    if (!detach) return false
    run.waiters.delete(who)
    detach()
    if (run.waiters.size === 0) {
      if (inFlight === run) inFlight = null
      run.ctl.abort()
    }
    return true
  }

  /** Wait on `run` for this window, and let go of it when the window closes. */
  const join = (run: Run, event: unknown): void => {
    const who = senderOf(event)
    if (run.waiters.has(who)) return
    const sender = senderObj(event)
    let detach = (): void => {}
    if (sender && typeof sender.once === 'function' && typeof sender.removeListener === 'function') {
      const gone = (): void => void leave(run, who)
      const on = sender.once as (name: string, fn: () => void) => void
      const off = sender.removeListener as (name: string, fn: () => void) => void
      on.call(sender, 'destroyed', gone)
      detach = () => off.call(sender, 'destroyed', gone)
    }
    run.waiters.set(who, detach)
  }

  ipc.handle('processes:scan-stuck', async (event) => {
    try {
      if (!inFlight) {
        const ctl = new AbortController()
        const run: Run = {
          ctl,
          waiters: new Map(),
          promise: scan({ signal: ctl.signal }).finally(() => {
            // A cancelled run settles after the next one started: it must not drop that one.
            if (inFlight === run) inFlight = null
            for (const detach of run.waiters.values()) detach()
            run.waiters.clear()
          }),
        }
        inFlight = run
      }
      const run = inFlight
      join(run, event)
      return ok(await run.promise)
    } catch (e) {
      return err(message(e))
    }
  })

  ipc.handle('processes:cancel-scan', (event) => {
    const run = inFlight
    return ok(run ? leave(run, senderOf(event)) : false)
  })

  ipc.handle('processes:kill-stuck', async (_event, input) => {
    if (!isRecord(input) || !Array.isArray(input.targets)) return err('A list of processes to end is required')
    try {
      return ok(await kill(input.targets, { stuckOnly: input.stuckOnly === true }))
    } catch (e) {
      return err(message(e))
    }
  })
}
