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
// Always the calling process (pid 0), never a number that came from somewhere else. Best effort: a refusal is
// swallowed. Kill switch: TERMPOLIS_NO_HOST_PRIORITY=1 (or true) restores today's behaviour for every host; a
// comma list of host names (memory, proc) restores it for those alone.
//
// The os module is a parameter because vi.mock cannot replace a Node builtin (it is a silent no-op), so the
// tests count calls through a fake. The default is the real module.
import * as nodeOs from 'os'
import * as nodeV8 from 'v8'

export interface HostPriorityOs {
  setPriority(pid: number, priority: number): void
  constants: { priority?: { PRIORITY_BELOW_NORMAL?: number; PRIORITY_NORMAL?: number; PRIORITY_ABOVE_NORMAL?: number } }
}

export interface HostPriorityV8 {
  setFlagsFromString(flags: string): void
}

export interface HostPriorityDeps {
  os?: HostPriorityOs
  /** capWasmCompileThreads' V8 (a parameter for the same reason as `os`). */
  v8?: HostPriorityV8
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

/** The one setPriority call in src/main: this process (pid 0), at the named level. */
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

/** The flag capWasmCompileThreads sets: V8 compiles (and tiers up) a wasm module on one background thread, not one per core. */
export const WASM_COMPILE_CAP_FLAG = '--wasm-num-compilation-tasks=1'

/** OF-25 D1b: the memory host caps V8's wasm compile threads for ITSELF, once, as it starts and before any worker exists.
 *  Its embedder already runs ORT on one thread, so a steady embed is about one core; a cold start was measured (Node 24,
 *  locally) at 2.7 to 5 cores, the extra being V8 compiling the model's wasm on a thread per core. Capped, the burst stays
 *  near two cores and a steady embed costs the same; the first two or three embeds take about 1.5 to 2.5 s longer in all.
 *  Priority alone does not give a busy 4-core machine a core back; this does. V8 flags are process-wide, so the rerank
 *  worker and the host thread's own embeds compile under the same cap. Same rules as the priority calls: this process
 *  only, best effort (never throws) and the same kill switch (TERMPOLIS_NO_HOST_PRIORITY=1, or a list naming the host). */
export function capWasmCompileThreads(deps?: HostPriorityDeps): 'capped' | 'disabled' | 'failed' {
  const d: HostPriorityDeps = { ...testDeps, ...deps }
  if (switchedOff(d)) return 'disabled'
  try {
    ;(d.v8 ?? nodeV8).setFlagsFromString(WASM_COMPILE_CAP_FLAG)
    return 'capped'
  } catch {
    return 'failed'
  }
}
