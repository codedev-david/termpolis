// keepInMemory.ts
//
// Windows only: asks Windows to leave the memory of the window, the graphics process and main where it is when the computer
// runs out. Otherwise Windows puts it on the disk, and the window stands still until it has been read back: up to 9.4 s in
// five of eight runs of e2e/world-everything-freeze.spec.ts, and 1.2 s at most in six with this (2026-12-24).
//
// The three are asked for what they use and a quarter more, looked at every few seconds because the window grows as it is
// used. That is a promise, not an allocation: nothing is taken from other programs until the computer is short, and no
// process is promised more than an eighth of it. The window and the graphics process cannot ask for themselves (they are
// Chromium's, in its sandbox), so main asks for them: only ever for these children of its own. The call is
// native/launchsplash/launchsplash.c keep().

export const CHECK_EVERY_MS = 5_000
/** Below this share of the memory free, nothing is given back: what a process uses then is what Windows has left it. */
const PLENTY = 1 / 4
const MB = 1024 * 1024

export interface KeepInMemoryDeps {
  /** The module's keep(pid, megabytes), or undefined where there is none. */
  keep: () => ((pid: number, mb: number) => boolean) | undefined
  /** app.getAppMetrics(): sizes in KB. */
  metrics: () => Array<{ pid: number; type: string; memory: { workingSetSize: number } }>
  /** The main window's process; undefined while there is none. */
  windowPid: () => number | undefined
  totalMemory: () => number
  freeMemory: () => number
  every: (fn: () => void, ms: number) => unknown
  log: (line: string) => void
}

export function startKeepingInMemory(deps: KeepInMemoryDeps): void {
  const keep = deps.keep()
  if (!keep) return
  let kept = new Map<number, number>()
  let said = false
  const check = (): void => {
    const window = deps.windowPid()
    const most = Math.floor(deps.totalMemory() / 8 / MB)
    const plenty = deps.freeMemory() > deps.totalMemory() * PLENTY
    const now = new Map<number, number>()
    let refused = false
    for (const p of deps.metrics()) {
      if (p.type !== 'Browser' && p.type !== 'GPU' && p.pid !== window) continue
      const has = kept.get(p.pid) ?? 0
      const wants = Math.min(most, Math.ceil(p.memory.workingSetSize / 1024 * 1.25))
      if (Math.abs(wants - has) <= has / 10 || (wants < has && !plenty)) now.set(p.pid, has)
      else if (keep(p.pid, wants)) now.set(p.pid, wants)
      else refused = true
    }
    kept = now
    if (said) return
    said = true
    const total = [...kept.values()].reduce((a, b) => a + b, 0)
    deps.log(refused
      ? '[memory] Windows would not keep all of the app in memory: it may stand still when the computer runs out'
      : `[memory] Windows keeps ${total} MB of the app in memory`)
  }
  deps.every(() => { try { check() } catch { /* a process that went meanwhile: the next look sees it */ } }, CHECK_EVERY_MS)
}
