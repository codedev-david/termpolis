// Every child process main used to spawn, spawned somewhere else instead.
//
// `execFile` is only half asynchronous. The OUTPUT arrives on a callback, but the spawn itself —
// libuv's uv_spawn, which is CreateProcess on Windows — runs SYNCHRONOUSLY on the calling thread.
// Main is the thread that pumps every PTY, so every git poll froze the terminal for the whole
// process-creation tax. Measured on a Windows box with Defender and no exclusions, spawning
// `git status --porcelain -b -z`:
//
//     spawn() synchronous block:  p50 47.9 ms   p90 70.2 ms   max 623.3 ms   mean 94 ms
//
// With the Changes rail, the git dot and the status bar all polling, that read as 1-10 SECOND
// stalls on main's event loop (p99 887 ms, max 10,411 ms over 4,670 samples) and as ten seconds
// of typing lag in a terminal. Moving to `execFile` from `execFileSync` fixed the waiting and
// left the spawning, which was the expensive half all along.
//
// So: main never calls child_process. This host does, in a utilityProcess, where a blocked thread
// blocks nothing anyone is typing into.
//
// Two of them, forked from this one file (SHELLFLAKE OF-6, the lead's ruling P5, "the split"):
//  - the BACKGROUND host runs everything but the console-list helper: git polls, `where`/`which` probes, the login
//    shell's PATH dump, tree runs, a terminal's tree kill. It lowers its own priority once, at boot, and never raises
//    it, so the git it starts inherits below normal and never competes with a typing echo.
//  - the ASK host (Windows) runs the console-list helper alone: the requests marked `consoleList` (procRouteOf). It
//    raises its OWN priority to above normal once, at boot, like the pty host, and never changes it again: a person is
//    waiting on each answer, and at normal its read of the helper's answer woke hundreds of ms late on a saturated
//    machine (P5 diag x16: the whole hd->answer tail in the pipe read, host CPU 0). It runs nothing else (a request
//    for the background host is refused there), and Windows does not hand above normal down to the helper it starts.
// One lowered host used to do both. An ask then queued behind a synchronous CreateProcess run at below normal, and
// the interactive lane that raised it for each ask starved the answer's own post when it lowered the host again (OF6F
// diag x16: arrival p95 1031 ms, answer to lane-off p95 2699 ms, max 5995 ms). With one host per role, nothing on an
// ask's path is below normal and no priority changes after boot.
//
// Constraints, same shape as memoryHost:
//  1. NOTHING heavy at import. This child exists to be cheap; pulling in the memory store or the
//     Electron app module would defeat the point and slow every fork.
//  2. Errors cross the wire as plain data. `code` carries BOTH shapes node uses — the string
//     'ENOENT' when the binary is missing and the numeric exit status when it ran and failed —
//     because gitCommand's install-location fallback keys on exactly that distinction.

import { execFile, exec, spawn, type ChildProcess } from 'child_process'
import { getSystemErrorName } from 'util'
import { withoutEnv } from './gitSafety'
import { lowerHostPriority, raiseHostPriority } from './hostPriority'
import { createConsoleListServer, type ConsoleListServer } from './consoleListServer'
import { endProcessTree, signalProcessGroup, TASKKILL_TIMEOUT_MS, TREE_KILL_GRACE_MS, type KillTreeDeps, type LeaderKill } from './processTree'

export interface ProcExecMsg {
  kind: 'exec'
  id: number
  bin: string
  args: string[]
  opts: ProcOptions
}

export interface ProcShellMsg {
  kind: 'shell'
  id: number
  cmd: string
  opts: ProcOptions
}

export interface ProcOptions {
  cwd?: string
  timeout?: number
  maxBuffer?: number
  env?: Record<string, string | undefined>
  /** Variables added to the child's environment (`env`, or else the runner's own), not a replacement for it: a git
   *  read adds GIT_NO_LAZY_FETCH and keeps everything else, the host's GIT_OPTIONAL_LOCKS=0 included. */
  addEnv?: Record<string, string>
  /** Variables left out of the child's environment (`env`, or else the runner's own), by name in any case; a name
   *  ending in `*` leaves out every variable it starts. A git read drops what would move it away from the repository
   *  its filter scan read (gitSafety.ts guardGitDropEnv). Applied before `addEnv`. */
  dropEnv?: readonly string[]
  /** argv form only: written to the child's stdin, which is then ended. For text that must not sit
   *  on a command line (process command lines are visible to every endpoint scanner), such as a
   *  prompt carrying repository source. Without it stdin is left as before. */
  input?: string
  /** argv form only: the command may start processes of its own (an agent CLI), so a cancel and the timeout
   *  end its whole tree, not only the direct child. On macOS and Linux it is spawned detached, to lead its
   *  own process group, which is signalled even after its leader exits (its members are what is being
   *  ended; see runExec's stop); on Windows taskkill /T runs while the child is still alive and ours. A
   *  cancelled request answers with no output and a `cancelled` error (code ABORT_ERR). */
  tree?: boolean
  /** argv form only, Windows: a request of shellAlone's console-list helper (args [script, pid, node-pty lib]), which
   *  routes it to the ask host (procRouteOf). There 'ask' is served by the kept helper (consoleListServer.ts), 'prime'
   *  starts that helper ahead of the first ask, answering at once with no output, and 'once' runs the helper once (the
   *  kept helper's kill switch). Elsewhere (procClient's in-process fallback) 'ask' and 'once' run the helper once and
   *  'prime' runs nothing. */
  consoleList?: 'ask' | 'prime' | 'once'
}

export type ProcRequest = ProcExecMsg | ProcShellMsg

/** Start a child and stream it (ProcChildMsg) instead of answering once: a one-shot agent run, whose caller keeps
 *  its own deadline, what it printed so far, and its pid (secondOpinionDeliver.ts). Never answered by a ProcResult. */
export interface ProcSpawnMsg {
  kind: 'spawn'
  id: number
  bin: string
  args: string[]
  opts: ProcChildOptions
}

export interface ProcChildOptions {
  cwd?: string
  /** The child's whole environment. Without it the child inherits the runner's. */
  env?: Record<string, string | undefined>
}

/** What a streamed child does, in order. 'close' and 'error' are the last word on it: one of them, once. */
export type ProcChildEvent =
  | { event: 'spawned'; pid: number }
  | { event: 'stdout' | 'stderr'; data: string }
  | { event: 'exit' }
  | { event: 'close'; code: number | null }
  | { event: 'error'; message: string }

export type ProcChildMsg = ProcChildEvent & { kind: 'child'; id: number }

/** Stop an exec or spawn request still in flight, by its id. A request already answered, a shell request, or an
 *  exec started without `tree` is left as it is. */
export interface ProcCancelMsg {
  kind: 'cancel'
  id: number
}

/** Everything main posts to the host. */
export type ProcHostMessage = ProcRequest | ProcSpawnMsg | ProcCancelMsg

/** Which of the two hosts a process is (see the top of this file). */
export type ProcHostRole = 'ask' | 'background'

/** The argument the ask host is forked with (procHostTransport); a host forked without it is the background host. */
export const PROC_HOST_ASK_ARG = '--termpolis-proc-role=ask'

/** The role a forked host reads from its own argv: 'ask' only with PROC_HOST_ASK_ARG. */
export function procHostRoleFromArgv(argv: readonly string[]): ProcHostRole {
  return argv.includes(PROC_HOST_ASK_ARG) ? 'ask' : 'background'
}

/** The route table, the one place it is decided: the console-list helper's requests (ask, prime, once) go to the ask
 *  host, and every other request to the background host. Nothing else may go to the ask host
 *  (tests/electron/procHostSplit.test.ts pins it), since whatever runs there runs at normal priority, ahead of no one. */
export function procRouteOf(req: { kind: (ProcRequest | ProcSpawnMsg)['kind']; opts?: ProcOptions }): ProcHostRole {
  if (req.kind !== 'exec') return 'background'
  const c = req.opts?.consoleList
  return c === 'ask' || c === 'prime' || c === 'once' ? 'ask' : 'background'
}

/** What bootProcHostPriority uses; a test passes its own. */
export interface ProcHostPriorityBoot {
  lower?: () => string
  raise?: () => string
  platform?: NodeJS.Platform
  warn?: (msg: string) => void
}

/** A forked host's priority, set once at boot, each host on ITSELF only (pid 0; never another process, never main):
 *  the background host lowers itself; the ask host raises itself to above normal on Windows (the only OS it is forked
 *  on; anywhere else it leaves itself alone). Neither changes it again. A raise that fails is logged and the host goes
 *  on at normal. Kill switch TERMPOLIS_NO_HOST_PRIORITY=1 (or a list naming `proc`) leaves both at normal. Returns
 *  what happened, for the boot log and the tests. */
export function bootProcHostPriority(role: ProcHostRole, deps: ProcHostPriorityBoot = {}): string {
  if (role === 'background') return (deps.lower ?? (() => lowerHostPriority({ host: 'proc' })))()
  if ((deps.platform ?? process.platform) !== 'win32') return 'none'
  let r: string
  try { r = (deps.raise ?? (() => raiseHostPriority({ host: 'proc' })))() } catch { r = 'failed' }
  if (r === 'failed') {
    try { (deps.warn ?? ((m: string) => console.warn(m)))('[proc host] the ask host could not raise its own priority; it goes on at normal') } catch { /* never fatal */ }
  }
  return r
}

/** macOS and Linux: the host tells main the process group a `tree` exec leads, as soon as it is spawned.
 *  Main ends the group itself if the host goes away first, a host that crashed included: SIGTERM, then
 *  SIGKILL after the grace, kept until that SIGKILL even if the result arrives in between, and at once
 *  for a group reported after the host's exit. While the host lives, the result (its word that the run is
 *  over) is when main forgets it. The host, told to go, does the same on its own way out: SIGTERM, and
 *  SIGKILL at its exit (installHostExitHandlers). Windows sends none: there the child is in the host's
 *  kill-on-close job, which ends it with the host however the host ends. The child only: what it started is not in
 *  that job (installHostExitHandlers), so a streamed child reports its pid too ('spawned'), for main's quit. */
export interface ProcTreeMsg {
  kind: 'tree'
  id: number
  pid: number
}

export interface SerializedProcError {
  message: string
  /** 'ENOENT' when the binary could not be found; the exit status when it ran and failed. Callers
   *  branch on exactly that distinction — gitCommand's install-location fallback only fires for the
   *  string form, never for "git ran and said no". */
  code?: string | number
  /** Populated on timeout kills — the caller distinguishes "slow" from "broken". */
  signal?: string
  killed?: boolean
}

/** Output is carried whether the command succeeded or not. A failing test runner says everything
 *  useful on stdout, and rejecting with only a message would throw that away. */
export interface ProcResult {
  kind: 'result'
  id: number
  ok: boolean
  stdout: string
  stderr: string
  error?: SerializedProcError
}

/** Structured-clone-safe: an Error does not survive postMessage. */
export function serializeProcError(err: unknown): SerializedProcError {
  const e = err as NodeJS.ErrnoException & { signal?: string; killed?: boolean }
  const out: SerializedProcError = { message: e?.message ? String(e.message) : String(err) }
  if (e?.code !== undefined) out.code = e.code as string | number
  if (e?.signal) out.signal = String(e.signal)
  if (e?.killed) out.killed = true
  return out
}

const DEFAULT_TIMEOUT = 10_000
const DEFAULT_MAX_BUFFER = 1024 * 1024

function baseOptions(opts: ProcOptions): {
  cwd?: string
  timeout: number
  maxBuffer: number
  windowsHide: true
  env?: Record<string, string | undefined>
} {
  return {
    ...(opts.cwd ? { cwd: opts.cwd } : {}),
    timeout: opts.timeout ?? DEFAULT_TIMEOUT,
    maxBuffer: opts.maxBuffer ?? DEFAULT_MAX_BUFFER,
    windowsHide: true,
    ...(opts.env || opts.addEnv || opts.dropEnv?.length ? { env: { ...withoutEnv(opts.env ?? process.env, opts.dropEnv ?? []), ...opts.addEnv } } : {}),
  }
}

/** What both runners settle with. They never REJECT: node hands `exec` the output even when the
 *  command failed, and a rejection would throw it away — which matters, because the one caller that
 *  runs arbitrary commands (runSafeCommand) reports that output to the user as the result. */
export interface RunOutcome {
  stdout: string
  stderr: string
  error?: ExecError
}

/** A failed run's error: always an Error. execFile's and exec's own, spawnTree's (made as execFile makes it), a
 *  maxBuffer RangeError, a timeout (killed, SIGTERM) or cancelledError(). */
export type ExecError = Error & { killed?: boolean; signal?: string; code?: string | number | null }

/** How long a stopped tree has to close its pipes before its request is answered anyway: a process
 *  outside the tree (one that broke away) can hold them open for good. Counted from the kill being
 *  delivered (endTree settling), not from the stop: taskkill alone takes 1.2 s on an idle Windows 11
 *  machine and over 3 s under load, and a backstop counted from the stop then answered a timeout with
 *  none of the output the tree printed, before taskkill had ended it (batch 2, the timeout flake). */
export const TREE_STOP_SETTLE_MS = 3_000

/** The longest a stopped tree run waits to be answered, from the stop: two taskkills that each hit their
 *  cap (the first try and the one retry) and the settle time after them. A kill that takes longer still is
 *  answered then. procClient gives a tree request this much more time, so the host answers first. */
export const TREE_STOP_MAX_MS = 2 * TASKKILL_TIMEOUT_MS + TREE_STOP_SETTLE_MS

export interface RunExecDeps {
  platform?: NodeJS.Platform
  endTree?: typeof endProcessTree
  /** macOS and Linux, `tree` only: told the pid of the process group just spawned. */
  onGroup?: (pid: number) => void
}

/** macOS and Linux: the process groups `tree` runs lead, while their request is unanswered. They are
 *  detached (their own session), so nothing else ends them when this process goes: its own exit does. */
const groupsInFlight = new Map<number, LeaderKill>()

/** The groups a `tree` run in this process leads now: main sweeps its own (fallback runs) at quit. */
export function treeGroupsInFlight(): number[] {
  return [...groupsInFlight.keys()]
}

/** What execFile hands its callback, and what spawnTree hands its own. */
type ExecDone = (err: Error | null, stdout: string, stderr: string) => void

/** execFile's error for output past `maxBuffer`: a RangeError with node's code, on the stream that overran. */
function maxBufferError(stream: 'stdout' | 'stderr'): Error {
  return Object.assign(new RangeError(`${stream} maxBuffer length exceeded`), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })
}

/**
 * `tree` only: execFile, rebuilt on spawn, because execFile cannot detach. It forwards only cwd, env,
 * gid, uid, shell, signal, windowsHide and windowsVerbatimArguments to spawn and drops the rest, so a
 * tree child started through it never called setsid on macOS and Linux. It stayed in the host's own
 * process group, `kill(-pid)` found no group (ESRCH), which reads as "already gone", and a cancel, the
 * timeout and the host's exit ended nothing (6 real-process tests on Linux, batch 2).
 *
 * Everything else is execFile's, line for line (node 22 and 24, lib/child_process.js): the same spawn
 * options (`detached` the only addition, false on Windows as execFile left it), utf8 output, `maxBuffer`
 * counted in bytes with the overrunning chunk cut at the limit, both pipes destroyed and the child sent
 * SIGTERM, and the answer on 'close', once every holder of the pipes has let go. The error is execFile's
 * too: the spawn's own (ENOENT, with errno, syscall, path and spawnargs), or the maxBuffer RangeError, or
 * `Command failed: <cmd>\n<stderr>` with `code` (the exit status, null for a signal), `killed` and
 * `signal`; each gets `cmd`. No timer: runExec's own timeout ends the tree. procHost.process.test.ts
 * runs the same commands through execFile and through this and compares what comes back.
 *
 * Two departures, both safer than execFile:
 * - Output past `maxBuffer` ends the whole tree (`endTree`, as a cancel does: SIGTERM, then SIGKILL after
 *   the grace on macOS and Linux, taskkill /T on Windows) before the child is sent SIGTERM. execFile ends
 *   the child only, and a grandchild holding the pipes lived on with nothing left to end it: the run is
 *   answered at once, which drops its group from the host's and from main's lists.
 * - The 'close' and 'error' listeners go on before anything else, and every use of a pipe allows for
 *   none, as execFile's does: a spawn that hits EMFILE or ENFILE returns a child without stdout and stderr
 *   and emits the error on the next tick, which must find its listener.
 */
function spawnTree(bin: string, args: string[], base: ReturnType<typeof baseOptions>, detached: boolean, done: ExecDone, endTree: () => unknown): ChildProcess {
  const child = spawn(bin, args, {
    cwd: base.cwd,
    env: base.env,
    shell: false,
    windowsHide: base.windowsHide,
    windowsVerbatimArguments: false,
    detached,
  })
  const out: string[] = []
  const err: string[] = []
  let outLen = 0
  let errLen = 0
  let killed = false
  let exited = false
  let ex: Error | null = null
  const exitHandler = (code?: number | null, signal?: NodeJS.Signals | null): void => {
    if (exited) return
    exited = true
    const stdout = out.join('')
    const stderr = err.join('')
    if (!ex && code === 0 && signal === null) return done(null, stdout, stderr)
    const cmd = args.length ? `${bin} ${args.join(' ')}` : bin
    ex ||= Object.assign(new Error(`Command failed: ${cmd}\n${stderr}`), {
      code: typeof code === 'number' && code < 0 ? getSystemErrorName(code) : code,
      killed: child.killed || killed,
      signal,
    })
    done(Object.assign(ex, { cmd }), stdout, stderr)
  }
  const destroyPipes = (): void => {
    child.stdout?.destroy()
    child.stderr?.destroy()
  }
  const term = (): void => {
    try {
      child.kill('SIGTERM')
    } catch (e) {
      ex = e as Error
      exitHandler()
    }
  }
  const kill = (): void => {
    destroyPipes()
    killed = true
    // The tree first, while its root lives (taskkill /T walks down from a live root only), then the
    // child itself, as execFile does, so it ends even when the tree kill could not end it. endProcessTree
    // never rejects; an injected one is held to the same order either way.
    void Promise.resolve(endTree()).then(term, term)
  }
  const collect = (stream: 'stdout' | 'stderr', chunks: string[], chunk: string): void => {
    if (base.maxBuffer === Infinity) { chunks.push(chunk); return }
    const length = Buffer.byteLength(chunk, 'utf8')
    const total = (stream === 'stdout' ? (outLen += length) : (errLen += length))
    if (total > base.maxBuffer) {
      chunks.push(chunk.slice(0, base.maxBuffer - (total - length)))
      // Once only: the first stream to overrun names the error and ends the tree, and a second one
      // (both pipes overrunning) ends nothing again.
      if (killed) return
      ex = maxBufferError(stream)
      kill()
    } else {
      chunks.push(chunk)
    }
  }
  child.addListener('close', exitHandler)
  child.addListener('error', (e: Error) => {
    ex = e
    destroyPipes()
    exitHandler()
  })
  child.stdout?.setEncoding('utf8')
  child.stdout?.on('data', (chunk: string) => collect('stdout', out, chunk))
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (chunk: string) => collect('stderr', err, chunk))
  return child
}

/** The error a cancelled request answers with: AbortError's code, and no output. */
export function cancelledError(): Error {
  return Object.assign(new Error('cancelled'), { code: 'ABORT_ERR' })
}

/** argv form: no shell, so a file name full of metacharacters is one literal argument. With
 *  `opts.tree`, `signal` cancels it, and a cancel or the timeout ends its whole tree. */
export function runExec(bin: string, args: string[], opts: ProcOptions, signal?: AbortSignal, deps: RunExecDeps = {}): Promise<RunOutcome> {
  if (opts.consoleList === 'prime') return Promise.resolve({ stdout: '', stderr: '' })
  return new Promise((resolve) => {
    const tree = opts.tree === true
    const base = baseOptions(opts)
    if (tree && signal?.aborted) return resolve({ stdout: '', stderr: '', error: cancelledError() })
    const isWin = (deps.platform ?? process.platform) === 'win32'
    let settled = false
    let stopped: 'cancelled' | 'timeout' | null = null
    let exited = false
    let limit: ReturnType<typeof setTimeout> | undefined
    let backstop: ReturnType<typeof setTimeout> | undefined
    let cap: ReturnType<typeof setTimeout> | undefined
    let group: number | undefined
    const finish = (r: RunOutcome): void => {
      if (settled) return
      settled = true
      if (group !== undefined) groupsInFlight.delete(group)
      clearTimeout(limit)
      clearTimeout(backstop)
      clearTimeout(cap)
      signal?.removeEventListener('abort', onAbort)
      resolve(r)
    }
    const stoppedOutcome = (stdout: string, stderr: string): RunOutcome => stopped === 'cancelled'
      ? { stdout: '', stderr, error: cancelledError() }
      : { stdout, stderr, error: Object.assign(new Error(`timed out after ${base.timeout}ms`), { killed: true, signal: 'SIGTERM' }) }
    // The tree first, while its root lives: `taskkill /T` walks down from a live root only, and once the
    // child's 'exit' has run its pid may name a stranger. The request is answered when the pipes close,
    // or by the backstop, armed once the kill is delivered (TREE_STOP_SETTLE_MS), or by the cap.
    //
    // On POSIX the group is signalled even after its leader has exited, ON PURPOSE: do not gate it on
    // `exited` the way Windows is. A process group outlives its leader, and the members still in it
    // (claude's tool subprocesses) are exactly what this kill is for. The pgid stays reserved while any
    // member lives, so `-pid` can only name a stranger once the whole group is gone AND the pid has been
    // handed out again in the moments before the signal lands: the same narrow window accepted for the
    // SIGKILL that follows the SIGTERM (processTree's ESRCH check).
    const stop = (why: 'cancelled' | 'timeout'): void => {
      if (settled || stopped) return
      stopped = why
      clearTimeout(limit)
      const answerStopped = (): void => finish(stoppedOutcome('', ''))
      const settle = (): void => { if (!settled) backstop = setTimeout(answerStopped, TREE_STOP_SETTLE_MS) }
      cap = setTimeout(answerStopped, TREE_STOP_MAX_MS)
      if (isWin && exited) return settle()
      // endProcessTree never rejects; an injected one is held to the same answer either way.
      void Promise.resolve(endTree()).then(settle, settle)
    }
    // Ends the tree (a stop, or output past maxBuffer); on Windows only while its root lives, as above.
    const endTree = (): unknown => (deps.endTree ?? endProcessTree)(child.pid, { platform: deps.platform, canRetry: () => !exited, ...(isWin ? {} : { leader }) })
    // The cut's kill, and only while this run still owns its group. Not after a stop, which has ended
    // the tree already, and not once the run is answered: the answer forgets the group, and a survivor
    // still writing to a pipe a stop left open must not get a group signalled for it with no live handle.
    const endLiveTree = (): unknown => (settled || stopped || (isWin && exited) ? undefined : endTree())
    const onAbort = (): void => stop('cancelled')
    const answer: ExecDone = (err, stdout, stderr) => {
      // Only a tree run is stopped, and spawnTree always hands over strings.
      if (stopped) return finish(stoppedOutcome(stdout, stderr))
      finish({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), ...(err ? { error: err } : {}) })
    }
    // With `tree` the timeout is this module's, so it ends the tree too; execFile's own would end the child only.
    // And spawnTree, not execFile, which drops `detached` (see spawnTree).
    const child = tree ? spawnTree(bin, args, base, !isWin, answer, endLiveTree) : execFile(bin, args, { ...base, shell: false }, answer)
    // macOS and Linux: should the group answer ESRCH while this child runs, it never was made, and the
    // signal goes to the child through its own handle (processTree's `leader`). Only until it exits: the
    // handle signals nobody once node has reaped it, and a group whose leader has exited may still be
    // there (the members), so an ESRCH after the exit is the group being gone.
    const leader: LeaderKill = (sig) => !exited && child.kill(sig)
    if (tree) {
      if (!isWin && child.pid !== undefined) {
        group = child.pid
        groupsInFlight.set(group, leader)
        deps.onGroup?.(group)
      }
      child.on('exit', () => { exited = true })
      if (base.timeout > 0) limit = setTimeout(() => stop('timeout'), base.timeout)
      signal?.addEventListener('abort', onAbort, { once: true })
    }
    if (opts.input !== undefined && child.stdin) {
      // A child that exits before reading everything raises EPIPE here; its exit already reports it.
      child.stdin.on('error', () => undefined)
      child.stdin.end(opts.input)
    }
  })
}

export interface ChildRun {
  /** Ends the child's whole tree, once. The run is over at its 'close', not here. */
  stop(): void
}

/**
 * Start a child and report what it does as it happens. Nothing here ends it but `stop`: the deadline, the wait for
 * its pipes and what a stopped run answers are the caller's (secondOpinionDeliver.ts).
 *
 *  - stdin 'ignore': an agent that reads stdin (`codex exec`) gets EOF instead of blocking.
 *  - `detached`, macOS and Linux only: the child leads its own process group, so a stop reaches everything it
 *    started. On Windows it would give the child its own console instead.
 *  - No spawn `timeout`: that ends only the direct child.
 *  - The listeners go on before the pipes are touched: a start that runs out of file handles returns a child with
 *    no pipes and reports the error on the next tick.
 */
export function runChild(bin: string, args: string[], opts: ProcChildOptions, emit: (e: ProcChildEvent) => void, deps: RunExecDeps = {}): ChildRun {
  const platform = deps.platform ?? process.platform
  const isWin = platform === 'win32'
  let child: ChildProcess
  try {
    child = spawn(bin, args, { ...opts, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: !isWin })
  } catch (e) {
    emit({ event: 'error', message: (e as Error)?.message })
    return { stop: () => undefined }
  }
  const pid = child.pid
  let exited = false
  let over = false
  let stopping = false
  const leader: LeaderKill = (sig) => !exited && child.kill(sig)
  const end = (e: ProcChildEvent): void => {
    if (over) return
    over = true
    if (pid !== undefined) groupsInFlight.delete(pid)
    emit(e)
  }
  child.on('error', (e: Error) => end({ event: 'error', message: e.message }))
  child.on('exit', () => { exited = true; emit({ event: 'exit' }) })
  child.on('close', (code: number | null) => end({ event: 'close', code }))
  child.stdout?.setEncoding('utf8')
  child.stdout?.on('data', (data: string) => emit({ event: 'stdout', data }))
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (data: string) => emit({ event: 'stderr', data }))
  if (pid !== undefined) {
    if (!isWin) {
      groupsInFlight.set(pid, leader)
      deps.onGroup?.(pid)
    }
    emit({ event: 'spawned', pid })
  }
  return {
    // On Windows only while the child lives, as in runExec: after its exit the pid may name a stranger, and
    // `taskkill /T` can no longer find the tree under it. This process holds the child's handle until then, which
    // keeps the pid from being reused. On macOS and Linux the group outlives its leader and is what is being ended.
    stop: () => {
      if (stopping || over || (isWin && exited)) return
      stopping = true
      void (deps.endTree ?? endProcessTree)(pid, { platform, canRetry: () => !exited, ...(isWin ? {} : { leader }) })
    },
  }
}

/** Shell form, for the callers that genuinely need one: `where`/`which` binary probes, the
 *  login-shell PATH dump, and Windows `.cmd` shims which CreateProcess cannot launch directly. */
export function runShell(cmd: string, opts: ProcOptions): Promise<RunOutcome> {
  return new Promise((resolve) => {
    exec(cmd, baseOptions(opts), (err, stdout, stderr) => {
      resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), ...(err ? { error: err } : {}) })
    })
  })
}

/** The exec and spawn requests in flight, by id, so a cancel can reach the one it names. */
const inFlight = new Map<number, AbortController>()

/** The host's kept console-list helper, made on the first request for it (only ever in the proc host: main never calls
 *  handleProcMessage). An ask it cannot serve from a kept helper runs the helper once, as runExec always did. */
let consoleLists: ConsoleListServer | null = null
function consoleListServer(): ConsoleListServer {
  consoleLists ??= createConsoleListServer({ oneShot: (bin, args, opts) => runExec(bin, args, { ...opts, consoleList: undefined }) })
  return consoleLists
}

/** This process's role once it booted as a forked host; null where it is only imported (main, the unit suite), which
 *  never serves a request from another process. */
let hostRole: ProcHostRole | null = null

/** `post` carries the host's other messages to main: the process group of a `tree` run or a streamed child, once
 *  spawned, and everything a streamed child does. */
export async function handleProcMessage(msg: ProcHostMessage, post?: (m: ProcTreeMsg | ProcChildMsg) => void): Promise<ProcResult | null> {
  if (msg?.kind === 'cancel') {
    inFlight.get(msg.id)?.abort()
    return null
  }
  if (!msg || (msg.kind !== 'exec' && msg.kind !== 'shell' && msg.kind !== 'spawn')) return null
  // A request routed to the wrong host runs nothing there: background work must never run in the ask host, at normal
  // priority ahead of the asks, and an ask must never wait in the lowered host. procClient routes by procRouteOf too.
  if (hostRole !== null && procRouteOf(msg) !== hostRole) {
    return { kind: 'result', id: msg.id, ok: false, stdout: '', stderr: '', error: { message: `proc host: a request for the ${procRouteOf(msg)} host reached the ${hostRole} host` } }
  }
  if (msg.kind === 'spawn') {
    const { id } = msg
    const ctl = new AbortController()
    inFlight.set(id, ctl)
    const child = runChild(msg.bin, msg.args, msg.opts, (e) => {
      if (e.event === 'close' || e.event === 'error') inFlight.delete(id)
      post?.({ kind: 'child', id, ...e })
    }, { onGroup: (pid) => post?.({ kind: 'tree', id, pid }) })
    ctl.signal.addEventListener('abort', child.stop, { once: true })
    return null
  }
  let run: Promise<RunOutcome>
  if (msg.kind === 'exec' && msg.opts?.consoleList === 'prime') {
    void consoleListServer().prime(msg.bin, msg.args, msg.opts)
    run = Promise.resolve({ stdout: '', stderr: '' })
  } else if (msg.kind === 'exec' && msg.opts?.consoleList === 'ask') {
    run = consoleListServer().ask(msg.bin, msg.args, msg.opts)
  } else if (msg.kind === 'exec') {
    // Every other exec, and 'once': the helper run once, as runExec runs anything.
    const ctl = new AbortController()
    inFlight.set(msg.id, ctl)
    const id = msg.id
    const onGroup = post ? (pid: number): void => post({ kind: 'tree', id, pid }) : undefined
    run = runExec(msg.bin, msg.args, msg.opts, ctl.signal, onGroup ? { onGroup } : {}).finally(() => { inFlight.delete(id) })
  } else {
    run = runShell(msg.cmd, msg.opts)
  }
  const { stdout, stderr, error } = await run
  return error
    ? { kind: 'result', id: msg.id, ok: false, stdout, stderr, error: serializeProcError(error) }
    : { kind: 'result', id: msg.id, ok: true, stdout, stderr }
}

/** The part of `process` the host's exit handling needs. */
export interface HostProcessLike {
  on(event: 'SIGTERM' | 'SIGINT' | 'exit', listener: () => void): unknown
  exit(code?: number): void
}

export interface HostExitDeps extends KillTreeDeps {
  graceMs?: number
}

/**
 * Tests only: the real-process suite sets this in a forked host's environment to lengthen its exit grace,
 * so a stalled runner cannot outlast it. It is honoured only under NODE_ENV=test (as agentPaths gates
 * TERMPOLIS_TEST_SHIM_DIR), so the app keeps TREE_KILL_GRACE_MS even if someone sets it.
 */
export const HOST_GRACE_ENV = 'TERMPOLIS_TEST_PROC_HOST_GRACE_MS'

/** The host's exit grace: under NODE_ENV=test, HOST_GRACE_ENV when it is a whole number of ms from 1 to
 *  60 000; else the 2 s default. */
export function hostGraceMs(env: NodeJS.ProcessEnv = process.env): number {
  const ms = env.NODE_ENV === 'test' ? Number(env[HOST_GRACE_ENV]) : NaN
  return Number.isInteger(ms) && ms >= 1 && ms <= 60_000 ? ms : TREE_KILL_GRACE_MS
}

/**
 * The host ends the process groups of its `tree` runs on its way out (macOS and Linux). They are
 * detached, so they would outlive it: a SIGTERM or SIGINT to the host (shutdownProcHost's kill, a Ctrl+C
 * in a dev terminal) sends them SIGTERM, and the host exits after the grace; its 'exit', however it was
 * reached (process.exit on an unhandled rejection included), sends SIGKILL to every group still
 * unanswered and to every group it sent SIGTERM, answered since or not: a run is answered when its pipes
 * close, and a member that ignores SIGTERM and has let go of them is still there (stop() escalates the
 * same way). Only process.kill(-pid): nothing is spawned or listed. A host killed outright runs none of
 * this, which is why it also reports each group to main (ProcTreeMsg).
 *
 * Nothing here can see main die, and nothing tries. A utilityProcess has no Node IPC channel, so no
 * 'disconnect'; its parentPort emits only 'message' and closes silently when the pipe breaks (Electron
 * 43, shell/services/node/parent_port.cc); and on macOS and Linux Chromium ends a child whose browser
 * channel breaks with TerminateCurrentProcessImmediately, before any JS (a timer polling process.ppid
 * included) could run. So a crash of main itself leaves a POSIX group running; every exit main lives
 * through is covered, here or in procClient.
 *
 * Windows has nothing to do here: a `tree` run's child is not detached there, so libuv puts it in this
 * host's kill-on-close job, and it ends with the host on any exit, a crash included. What that child starts
 * is NOT in the job (libuv sets JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK), so an agent under its PowerShell wrapper
 * outlives this host. Main ends those trees itself, synchronously, before it kills the host at quit
 * (secondOpinionDeliver's stopAll in before-quit). A host that crashes leaves such an agent running until it
 * finishes on its own: the wrapper is gone, and with it the way down to the agent.
 */
export function installHostExitHandlers(proc: HostProcessLike, deps: HostExitDeps = {}): void {
  // Read once, at startup.
  const graceMs = deps.graceMs ?? hostGraceMs()
  let leaving = false
  /** The groups leave() sent SIGTERM that were there to get it: each gets its SIGKILL at the exit. */
  const termed = new Map<number, LeaderKill>()
  const leave = (): void => {
    if (leaving) return
    leaving = true
    if (groupsInFlight.size === 0) return proc.exit(0)
    for (const [pid, leader] of groupsInFlight) {
      if (signalProcessGroup(pid, 'SIGTERM', deps, leader) !== 'gone') termed.set(pid, leader)
    }
    setTimeout(() => proc.exit(0), graceMs)
  }
  proc.on('SIGTERM', leave)
  proc.on('SIGINT', leave)
  proc.on('exit', () => {
    for (const [pid, leader] of new Map([...termed, ...groupsInFlight])) signalProcessGroup(pid, 'SIGKILL', deps, leader)
    termed.clear()
    groupsInFlight.clear()
  })
}

/** Resets the groups this module tracks. Tests only. */
export function _resetProcHostForTests(): void {
  groupsInFlight.clear()
  inFlight.clear()
  consoleLists?.dispose()
  consoleLists = null
  hostRole = null
}

/** Tests only: act as the host booted in this role (or, with null, as a module that is only imported). */
export function __setProcHostRoleForTests(role: ProcHostRole | null): void {
  hostRole = role
}

interface ParentPortLike {
  on(event: 'message', cb: (e: { data: ProcHostMessage }) => void): void
  postMessage(msg: ProcResult | ProcTreeMsg | ProcChildMsg): void
}

// `process.parentPort` exists ONLY when this module runs as a forked utilityProcess, so importing
// it from a test is inert. Note the asymmetry that bites every time: in the CHILD the payload is
// `e.data`; in the PARENT `child.on('message', m => …)` receives it directly.
const parentPort = (process as NodeJS.Process & { parentPort?: ParentPortLike }).parentPort

/* c8 ignore start */
if (parentPort) {
  // The first thing a forked host does: learn its role, and as the background host lower its OWN priority, once (never
  // another process's, never main's). Inside this block, so main and the unit suite never run it.
  hostRole = procHostRoleFromArgv(process.argv)
  bootProcHostPriority(hostRole)
  // Every git this host starts skips git's OPTIONAL locks. `git status` otherwise takes .git/index.lock to refresh
  // the index, and the git dot polls status every few seconds: a person's own `git commit` or `git add` landing in
  // that window failed with "Unable to create '.git/index.lock': File exists" (the git-dot e2e hit it in CI on
  // v1.55.3). Writes still take the locks they need; only the opportunistic refresh is skipped. Set in this host's
  // own environment, so it never reaches a terminal (those inherit main's).
  process.env.GIT_OPTIONAL_LOCKS = '0'
  // Electron 37 stopped ending a utility process on an unhandled rejection: it only warns now.
  // The parent restarts this child when it dies and falls back when it keeps dying, which assumes
  // a child in an unknown state goes away. So it still does. Inside this block, not at the top:
  // main imports this module too, and there it must not exit the app.
  process.on('unhandledRejection', (reason) => {
    console.error('[proc host] unhandled rejection:', reason)
    process.exit(1)
  })
  installHostExitHandlers(process)
  const post = (m: ProcTreeMsg | ProcChildMsg): void => parentPort.postMessage(m)
  parentPort.on('message', (e) => {
    const msg = e?.data
    const id = (msg as ProcRequest)?.id
    void handleProcMessage(msg, post)
      .then((res) => { if (res) parentPort.postMessage(res) })
      .catch((err) => {
        if (typeof id === 'number') {
          parentPort.postMessage({ kind: 'result', id, ok: false, error: serializeProcError(err) })
        }
      })
  })
}
/* c8 ignore stop */
