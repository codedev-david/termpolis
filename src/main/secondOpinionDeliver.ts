// secondOpinionDeliver.ts
//
// The process half of a one-shot agent run, shared by Second Opinion and `termpolis exec`.
// It does four things:
//   - writes the untrusted prompt out of band;
//   - has the plan secondOpinionSpawnPlan resolved started, in the run's folder and environment, by the
//     background proc host (procClient.spawnOffThread). Never from main: a start blocks the thread that asks for it,
//     and one held by a security product froze every terminal and the window for over 10 s;
//   - captures stdout and stderr;
//   - STOPS the run when its time is up, its caller cancels it, or Termpolis quits.
//
// Stopping ends the whole process tree (see processTree.ts). On Windows every agent runs under a
// PowerShell wrapper, so ending only the process we spawned used to leave the agent itself running,
// still holding the output pipes, until it finished on its own.
//
// It lives outside index.ts so every path can be tested with an injected spawn and kill. index.ts
// supplies only the temp dir and the environment.

import { unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { spawnOffThread } from './procClient'
import type { ProcChildOptions } from './procHost'
import { killProcessTree, type KillTreeOptions } from './processTree'
// Import ONLY secondOpinionSpawnPlan (and types) from here. The index.ts test harness mocks
// ./secondOpinion with just runSecondOpinion and secondOpinionSpawnPlan.
import { secondOpinionSpawnPlan, type DeliverFn } from './secondOpinion'

/** How long a stopped run waits for its output pipes to close before it settles anyway. Longer
 *  than processTree's SIGTERM grace, so SIGKILL gets its turn first. Shorter than
 *  DELIVER_GRACE_MS, so the caller gets this result instead of deliverWithDeadline's bare timeout.
 *  What can still hold a pipe by then is a process that left the tree: on Windows, one whose
 *  wrapper had already exited. */
export const STOP_SETTLE_MS = 3_000

// setTimeout fires at once for a delay past 2^31-1 ms (the same bound deliverWithDeadline uses).
const MAX_TIMER_MS = 2_147_483_647

/** The note a run stopped by its caller's AbortSignal reports. */
const CANCELLED = 'cancelled'

type DataListener = (chunk: Buffer | string) => void

/** The part of an OffThreadChild used here. Listeners are added one call at a time, never chained. */
export interface AgentChild {
  pid?: number
  stdout?: { on(event: 'data', listener: DataListener): unknown } | null
  stderr?: { on(event: 'data', listener: DataListener): unknown } | null
  on(event: 'error', listener: (err: Error) => void): unknown
  on(event: 'exit', listener: () => void): unknown
  on(event: 'close', listener: (code: number | null) => void): unknown
  /** Ends the whole tree without waiting for it, in the process that started it. */
  stopTree(): void
}

export interface SecondOpinionDeliverDeps {
  /** Where the Windows prompt file goes. The app passes app.getPath('temp'). */
  tempDir: () => string
  /** The agent's environment. It is read for each run and never mutated. */
  env: () => NodeJS.ProcessEnv
  /** Test seams. Production uses the real platform, spawnOffThread, fs and killProcessTree. */
  platform?: NodeJS.Platform
  spawn?: (cmd: string, args: string[], opts: ProcChildOptions) => AgentChild
  /** The quit's kill, the one stop main carries out itself. */
  killTree?: (pid: number | undefined, opts: KillTreeOptions) => unknown
  writeFile?: (file: string, data: string) => void
  unlink?: (file: string) => void
  settleMs?: number
}

export interface SecondOpinionDeliver {
  deliver: DeliverFn
  /** Stop every run still going, and finish before returning. This is for app quit, where the
   *  app exits right after its quit handlers return and work left to a timer can't be counted on. */
  stopAll(): void
}

interface Run {
  bin: string
  stop(reason: string, sync: boolean): void
}

export function createSecondOpinionDeliver(deps: SecondOpinionDeliverDeps): SecondOpinionDeliver {
  // Each default is a wrapper, so a module import is only touched when a run needs it. A test that
  // mocks fs without these names still loads this file.
  const spawnAgent = deps.spawn ?? ((cmd: string, args: string[], opts: ProcChildOptions): AgentChild => spawnOffThread(cmd, args, opts))
  const killTree = deps.killTree ?? killProcessTree
  const writeFile = deps.writeFile ?? ((file: string, data: string): void => writeFileSync(file, data, 'utf8'))
  const unlink = deps.unlink ?? ((file: string): void => unlinkSync(file))
  const settleMs = deps.settleMs ?? STOP_SETTLE_MS
  const running = new Set<Run>()

  const deliver: DeliverFn = (bin, args, prompt, promptToken, opts) => new Promise((resolve) => {
    const { timeoutMs, cwd, signal } = opts
    // A run cancelled before it starts is never spawned, and leaves no prompt file behind.
    if (signal?.aborted) { resolve({ stdout: '', stderr: CANCELLED, code: 1 }); return }
    const platform = deps.platform ?? process.platform
    const isWin = platform === 'win32'
    // The caller's variables go over the base environment. Neither object is written to.
    const env: NodeJS.ProcessEnv = { ...deps.env(), ...opts.env }
    for (const [k, v] of Object.entries(opts.env ?? {})) if (v === undefined) delete env[k]
    let tmp: string | null = null
    if (isWin) {
      // PowerShell reads the prompt from this file into $p, so it never touches a command line (see
      // secondOpinionSpawnPlan). If the file can't be written, the run is refused. It is not sent
      // some other way. Set after the caller's variables, so none of them can point it elsewhere.
      tmp = join(deps.tempDir(), `termpolis-so-${Date.now()}-${Math.floor(Math.random() * 1e6)}.txt`)
      try { writeFile(tmp, prompt) } catch { resolve({ stdout: '', code: 1 }); return }
      env.TP_SO_FILE = tmp
    }
    let stdout = ''
    let stderr = ''
    let settled = false
    let exited = false
    let child: AgentChild | undefined
    let stopReason: string | null = null
    let deadline: ReturnType<typeof setTimeout> | undefined
    let giveUp: ReturnType<typeof setTimeout> | undefined
    const finish = (r: { stdout: string; stderr?: string; code: number }): void => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      clearTimeout(giveUp)
      signal?.removeEventListener('abort', onAbort)
      running.delete(run)
      if (tmp) { try { unlink(tmp) } catch { /* best effort */ } }
      resolve(r)
    }
    // A stopped run fails whatever its exit code. It keeps the output it produced, and the reason
    // comes before any stderr.
    const stopped = (note: string): { stdout: string; stderr: string; code: number } =>
      ({ stdout, stderr: stderr ? `${note}\n${stderr}` : note, code: 1 })
    const run: Run = {
      bin,
      stop(reason, sync) {
        if (settled) return
        // A second stop (a cancel after the deadline, or the other way round) joins the one under
        // way: no second kill chain, and the backstop keeps its time. Only the quit goes on, since
        // it must still kill synchronously before the app exits.
        if (stopReason !== null && !sync) return
        const note = (stopReason ??= reason)
        clearTimeout(deadline)
        clearTimeout(giveUp)
        // A stop is the proc host's to carry out: it holds the child's handle, and taskkill is a
        // process start like any other (procHost.runChild). Only the quit kills from here, since it
        // must be done before the app exits.
        // Windows: after the wrapper exits its pid can be reused, and `taskkill /T` can no longer
        // find the tree under it anyway, so nothing is left that is safe to kill. The host lets go of
        // the pid at the exit it reports, so what is left is the moment that report takes to arrive.
        try {
          if (!sync) child?.stopTree()
          else if (!(isWin && exited)) killTree(child?.pid, { platform, sync })
        } catch { /* the run still settles below */ }
        // The run stays in `running`, so a quit still reaches its tree, until it is stopped for
        // sure: the wrapper exited and its pipes closed ('close' below), or the backstop fired.
        // A confirmed taskkill alone is not enough, since a process outside the tree can still
        // hold a pipe.
        if (sync) finish(stopped(note))
        else giveUp = setTimeout(() => finish(stopped(note)), settleMs)
      },
    }
    // A cancel stops the run the way the deadline does: the whole tree, and the same settling.
    const onAbort = (): void => run.stop(CANCELLED, false)
    running.add(run)
    try {
      const { cmd, cmdArgs } = secondOpinionSpawnPlan(isWin, bin, args, promptToken, prompt)
      // `cwd` only when the run has one. Windows searches it before PATH, which is why the plan
      // names PowerShell by absolute path.
      child = spawnAgent(cmd, cmdArgs, { env, ...(cwd ? { cwd } : {}) })
      child.stdout?.on('data', (d) => { stdout += d.toString() })
      child.stderr?.on('data', (d) => { stderr += d.toString() })
      child.on('error', (e) => finish({ stdout: '', stderr: e.message, code: 1 }))
      child.on('exit', () => { exited = true })
      child.on('close', (code) => finish(stopReason === null ? { stdout, stderr, code: code ?? 1 } : stopped(stopReason)))
    } catch (e) {
      finish({ stdout: '', stderr: (e as Error)?.message, code: 1 })
      return
    }
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      deadline = setTimeout(
        () => run.stop(`${bin} did not finish within ${Math.round(timeoutMs / 1000)}s and was stopped`, false),
        Math.min(timeoutMs, MAX_TIMER_MS),
      )
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })

  return {
    deliver,
    stopAll(): void {
      // A copy, because each stop removes its run from the set.
      for (const run of [...running]) run.stop(`${run.bin} was stopped because Termpolis is quitting`, true)
    },
  }
}
