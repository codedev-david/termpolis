// procLane.ts: the proc host's interactive lane for console asks (SHELLFLAKE OF-6, Windows only).
//
// The proc host runs below normal (hostPriority.lowerHostPriority) so its git polls never compete with a typing echo. A
// console ask (shellAlone, before an agent's submit) is the one thing it serves that a person waits on, and on a Windows
// runner with every CPU busy the below-normal host was not scheduled to read the kept helper's answer: the line sat in
// the pipe for up to 1.15 s after the helper wrote it (OF6E arm A, measured; the helper itself runs at normal). So while
// a console ask is in the host, from its arrival until it is answered however it ends, the host puts ITSELF back to
// normal, through the memory host's lane call (hostPriority.setLanePriority, the same kill switch and the same rule:
// this process alone, best effort); when the last ask in flight ends it goes back below normal.
//
// Windows only: on Linux and macOS an unprivileged process may not lower its nice value again, so raising it would stick
// for good, and the slow answers were never seen there. Each ask holds the lane once; its release is idempotent and the
// count is the set of holds, so it cannot go below zero. A hold not released by its ask's own deadline is dropped
// PROC_LANE_CAP_GRACE_MS after it (logged), so the lane never stays up with no ask holding it. The grace is there because
// the console-list server answers an ask that ran out of time AT its deadline, on a timer of its own armed a moment
// later: the cap is for a hold nothing released, not the usual way a timed-out ask lets go.

/** How long past its ask's deadline a hold may last before the cap drops it. */
export const PROC_LANE_CAP_GRACE_MS = 250

export interface ProcLaneDeps {
  /** hostPriority.setLanePriority for this host. Called only on Windows, on the first hold and when the last one ends. */
  setLane: (interactive: boolean) => unknown
  platform?: NodeJS.Platform
  log?: (msg: string) => void
}

export interface ProcLane {
  /** Hold the lane for one ask until the release is called, or `deadlineMs` (the ask's timeout) and the grace run out. */
  hold(deadlineMs: number): () => void
  /** Holds in the lane now. */
  held(): number
  /** Drop every hold and the lane with them (the host is going). */
  dropAll(): void
}

export function createProcLane(deps: ProcLaneDeps): ProcLane {
  const win = (deps.platform ?? process.platform) === 'win32'
  const log = deps.log ?? ((m: string) => console.warn(m))
  const holds = new Set<() => void>()
  const set = (on: boolean): void => {
    try { deps.setLane(on) } catch { /* best effort, as every priority call is */ }
  }

  return {
    hold(deadlineMs) {
      if (!win) return () => {}
      let done = false
      const release = (): void => {
        if (done) return
        done = true
        clearTimeout(cap)
        holds.delete(release)
        if (holds.size === 0) set(false)
      }
      const cap = setTimeout(() => {
        log(`[proc lane] a console ask held the lane past its ${deadlineMs} ms deadline; dropped`)
        release()
      }, deadlineMs + PROC_LANE_CAP_GRACE_MS)
      cap.unref?.()
      holds.add(release)
      if (holds.size === 1) set(true)
      return release
    },
    held: () => holds.size,
    dropAll() {
      for (const release of [...holds]) release()
    },
  }
}
