// hostPriority.ts: a background host lowers ITS OWN scheduling priority (1.54.5 hotfix).
//
// DECIDED (David, 2026-11-03): nothing in Termpolis ever sets ANOTHER process's priority, and main never
// changes its own (main is the thread that echoes keystrokes, and children inherit it). Instead each background
// host lowers itself as the first thing it does when it starts as a forked utility process: the memory host and
// the proc host. On Windows a child process inherits a below-normal parent's priority class, so the git commands
// the proc host starts run below normal as well, which is the point: they are background reads that must never
// compete with a typing echo.
//
// NOT the Headroom proxy or the remote bridge (EDR-2, fixer round 1): the proxy carries every model reply an agent
// streams and the bridge carries what is typed on the phone, so both are what someone is waiting on. Nor the proc
// host that serves console asks (procHost.ts, the split): shellAlone's console-list helper, the one interactive program
// the proc hosts run, runs there, at normal, and puts itself at normal too (src/mcp-adapter/termpolis-console-list.cjs),
// so a submit to an agent never waits on a below-normal process.
//
// Always the calling process (pid 0), never a number that came from somewhere else. One exception, Linux only
// (lowerHostThreads, OF-25 D1, LEAD ruling): a nice value there belongs to a thread, so pid 0 lowers only the calling
// thread, and the memory host also lowers its OWN other threads, each a tid listed under /proc/self/task and checked to
// belong to this process (Tgid == our pid) right before; still never another process. Best effort: a refusal is
// swallowed. Kill switch: TERMPOLIS_NO_HOST_PRIORITY=1 (or true) restores today's behaviour for every host; a
// comma list of host names (memory, proc) restores it for those alone.
//
// The os module is a parameter because vi.mock cannot replace a Node builtin (it is a silent no-op), so the
// tests count calls through a fake. The default is the real module.
import * as nodeOs from 'os'
import * as nodeFs from 'fs'

export interface HostPriorityOs {
  setPriority(pid: number, priority: number): void
  constants: { priority?: { PRIORITY_BELOW_NORMAL?: number; PRIORITY_NORMAL?: number; PRIORITY_ABOVE_NORMAL?: number } }
}

/** lowerHostThreads' view of /proc/self (a parameter for the same reason as `os`). */
export interface HostThreadsFs {
  /** The entries of /proc/self/task: one per thread of this process, named by its tid. */
  tasks(): string[]
  /** /proc/self/task/<tid>/status. */
  status(tid: string): string
  /** The calling thread's tid, or null when it cannot be read. */
  selfTid(): string | null
}

export interface HostPriorityDeps {
  os?: HostPriorityOs
  /** lowerHostThreads only: the platform (default process.platform), our pid (default process.pid) and /proc. */
  platform?: NodeJS.Platform
  pid?: number
  threadsFs?: HostThreadsFs
  env?: NodeJS.ProcessEnv
  /** The calling host's name ('memory', 'proc'), which TERMPOLIS_NO_HOST_PRIORITY can list to leave it alone. */
  host?: string
}

export type HostPriorityResult = 'lowered' | 'disabled' | 'failed' | 'unsupported'

let testDeps: HostPriorityDeps | null = null

/** Test seam: what lowerHostPriority() uses when a host calls it with no arguments, which is how every host does. */
export function __setHostPriorityDepsForTests(deps: HostPriorityDeps | null): void {
  testDeps = deps
}

/** The kill switch: TERMPOLIS_NO_HOST_PRIORITY=1 (or true), or a comma list that names this host. */
function switchedOff(d: HostPriorityDeps): boolean {
  const off = (d.env ?? process.env).TERMPOLIS_NO_HOST_PRIORITY
  if (off === '1' || off === 'true') return true
  return Boolean(off && d.host && off.split(',').map((s) => s.trim()).includes(d.host))
}

/** The pid-0 setPriority call in src/main: this process (pid 0), at the named level. */
function setOwnPriority(
  deps: HostPriorityDeps | undefined,
  level: 'PRIORITY_BELOW_NORMAL' | 'PRIORITY_NORMAL' | 'PRIORITY_ABOVE_NORMAL',
): 'set' | 'disabled' | 'failed' | 'unsupported' {
  const d: HostPriorityDeps = { ...testDeps, ...deps }
  if (switchedOff(d)) return 'disabled'
  try {
    const os = d.os ?? nodeOs
    const value = os.constants?.priority?.[level]
    if (typeof value !== 'number') return 'unsupported'
    os.setPriority(0, value)
    return 'set'
  } catch {
    return 'failed'
  }
}

/** Lower this process to below-normal priority, once per call. Never throws. What the caller passes is laid over
 *  the test seam's deps, so a host that names itself still gets the seam's fake os in a test. */
export function lowerHostPriority(deps?: HostPriorityDeps): HostPriorityResult {
  const r = setOwnPriority(deps, 'PRIORITY_BELOW_NORMAL')
  return r === 'set' ? 'lowered' : r
}

/** The pty host's opposite (1.61.0): it IS the typing path, so it raises ITSELF to above-normal, the one level
 *  above normal that Windows does not hand down to the processes it starts (a child of an above-normal process
 *  starts at normal; only idle and below-normal are inherited), so the shells and agents it spawns are not raised
 *  with it. Same rules as lowering: the calling process alone (pid 0), best effort, and the same kill switch
 *  (TERMPOLIS_NO_HOST_PRIORITY=1, or a list naming `pty`). Never called from main. */
export function raiseHostPriority(deps?: HostPriorityDeps): HostPriorityRaise {
  const r = setOwnPriority(deps, 'PRIORITY_ABOVE_NORMAL')
  return r === 'set' ? 'raised' : r
}

export type HostPriorityRaise = 'raised' | 'disabled' | 'failed' | 'unsupported'

/** WPA (Lumopolis 2.0): the memory host's interactive lane. While a call a person is waiting on (the Ask primer, an agent's
 *  memory_search) is queued or running, the host puts ITSELF back to normal, so a busy machine cannot starve it at
 *  below-normal; when the lane empties it goes back below normal, since its background work is why it was lowered.
 *  Same rules as the others: the calling process alone (pid 0), best effort, the same kill switch. On Linux and macOS an
 *  unprivileged process may not lower its nice value again, so going back to normal is refused there ('failed', swallowed)
 *  and the host stays below normal, as before. */
export function setLanePriority(interactive: boolean, deps?: HostPriorityDeps): 'set' | 'disabled' | 'failed' | 'unsupported' {
  return setOwnPriority(deps, interactive ? 'PRIORITY_NORMAL' : 'PRIORITY_BELOW_NORMAL')
}

/** The real reader: /proc/self (Linux). Elsewhere each read throws, and selfTid answers null. */
export const procThreadsFs: HostThreadsFs = {
  tasks: () => nodeFs.readdirSync('/proc/self/task'),
  status: (tid) => nodeFs.readFileSync(`/proc/self/task/${tid}/status`, 'utf8'),
  selfTid: () => {
    try { return nodeFs.readlinkSync('/proc/thread-self').split('/').pop() ?? null } catch { return null }
  },
}

export type HostThreadsResult = { lowered: number; skipped: number; failed: number } | 'disabled' | 'unsupported' | 'failed'

/** OF-25 D1 (Linux only): lower this process's OTHER threads to below-normal, once, right after lowerHostPriority.
 *  On Linux a nice value is a thread's, so setPriority(0) lowered only the calling thread and what it starts later;
 *  V8's platform threads, started with the process, stayed at nice 0 and were measured (D0, 48709257592, 8 of 8 copies)
 *  carrying 39-59 % of the memory host's CPU while its embedder cold-loaded. Each tid comes from /proc/self/task and is
 *  lowered only if its own status says Tgid == our pid, read right before; the calling thread is skipped. Windows and
 *  macOS lower the whole process with pid 0, so there it does nothing. Best effort (never throws), same kill switch. */
export function lowerHostThreads(deps?: HostPriorityDeps): HostThreadsResult {
  const d: HostPriorityDeps = { ...testDeps, ...deps }
  if (switchedOff(d)) return 'disabled'
  if ((d.platform ?? process.platform) !== 'linux') return 'unsupported'
  const os = d.os ?? nodeOs
  const value = os.constants?.priority?.PRIORITY_BELOW_NORMAL
  if (typeof value !== 'number') return 'unsupported'
  const fs = d.threadsFs ?? procThreadsFs
  const pid = d.pid ?? process.pid
  let tids: string[]
  let self: string | null
  try {
    self = fs.selfTid()
    tids = fs.tasks()
  } catch {
    return 'failed'
  }
  const out = { lowered: 0, skipped: 0, failed: 0 }
  for (const tid of tids) {
    if (!/^\d+$/.test(tid)) continue
    if (tid === self) { out.skipped++; continue }
    try {
      const tgid = /^Tgid:\s*(\d+)\s*$/m.exec(fs.status(tid))
      if (!tgid || Number(tgid[1]) !== pid) { out.skipped++; continue }
    } catch {
      out.skipped++
      continue
    }
    try {
      os.setPriority(Number(tid), value)
      out.lowered++
    } catch {
      out.failed++
    }
  }
  return out
}
