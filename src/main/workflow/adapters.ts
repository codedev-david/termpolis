import type { TerminalRunner, AgentRunner, ToolInvoker, Timer, CommandRunSpec, CommandRunResult } from './contracts'
import type { McpToolHandlers } from '../mcpServer'
import type { SpawnPrep } from '../terminalSpawnPrep'

type SpawnDeps = {
  spawnTerminal: (id: string, exe: string, cwd: string, onData: (s: string) => void, extraPaths?: string[], extraEnv?: Record<string, string>, onExit?: (code: number) => void, prep?: SpawnPrep) => void | Promise<void>
  // What opening a terminal looks up (does the folder exist, is the shell integration script written, which tools are
  // bundled) asked on the thread pool BEFORE the spawn, and handed to it. Optional: without it the spawn does the
  // lookups itself, synchronously (a caller with no preparation, and the unit tests).
  prepare?: (exe: string, cwd: string) => Promise<SpawnPrep>
  writeToTerminal: (id: string, data: string) => void
  killTerminal: (id: string) => void
  /** Why nothing may be typed into the terminal now (accountSwitch.ts relaunchLockReason), or null: checked right before each of a step's
   *  writes, in the turn it is written (HOLD-C R5 H5-4). A step's terminal is its own, so this is a backstop. */
  relaunchLock?: (id: string) => string | null
  // OS default shell TYPE (e.g. 'zsh' on macOS, 'bash' on Linux). A Command
  // step whose chosen shell can't be spawned in this environment falls back to
  // it — a step should run on *some* working shell rather than hard-fail
  // because the requested one can't be posix_spawn'd here. Optional: without a
  // default, a spawn failure stays terminal (exit 127), preserving behavior for
  // callers (and unit tests) that don't supply one.
  defaultShell?: string
}

const CAP = 32_768

/** Writes `data` unless the terminal is held (SpawnDeps.relaunchLock): why it was not written, or null. */
function writeStep(sp: SpawnDeps, id: string, data: string): string | null {
  const why = sp.relaunchLock?.(id) ?? null
  if (why === null) sp.writeToTerminal(id, data)
  return why
}

export function makeTerminalRunner(sp: SpawnDeps): TerminalRunner {
  const live = new Map<string, () => void>()
  return {
    run(spec: CommandRunSpec, onChunk?): Promise<CommandRunResult> {
      return new Promise((resolve) => {
        let buf = ''
        let done = false
        const finish = (r: CommandRunResult) => { if (done) return; done = true; clearTimeout(timer); live.delete(spec.stepId); resolve(r) }
        const timer = setTimeout(() => { try { sp.killTerminal(spec.stepId) } catch {} finish({ exitCode: 124, output: buf, timedOut: true }) }, spec.timeoutMs)
        live.set(spec.stepId, () => { try { sp.killTerminal(spec.stepId) } catch {} finish({ exitCode: 130, output: buf }) })
        const onData = (d: string) => { buf = (buf + d).slice(-CAP); onChunk?.(d) }
        // Spawn the command on a real PTY. node-pty throws synchronously when it
        // can't open the shell — a bad/absent executable, or an environment that
        // can't posix_spawn the requested shell. When that happens and a working
        // OS default shell is known, retry once on it: a Command step should run
        // on *some* shell rather than hard-fail because the chosen one can't be
        // spawned here. Only a spawn *throw* falls back — a shell that spawns and
        // exits non-zero is a real command failure and is reported as-is.
        const attempt = async (shell: string, isFallback: boolean): Promise<void> => {
          let prep: SpawnPrep | undefined
          if (sp.prepare) {
            try { prep = await sp.prepare(shell, spec.cwd) } catch { /* the spawn looks things up itself */ }
            if (done) return // cancelled or timed out while the lookups ran: there is nothing to start
          }
          try {
            const started = sp.spawnTerminal(spec.stepId, shell, spec.cwd, onData,
              undefined, undefined,
              (code) => finish({ exitCode: code, output: buf }), prep)
            // Non-interactive: write the command + newline, then signal EOF via `exit`.
            const held = writeStep(sp, spec.stepId, `${spec.command}\n`) ?? (spec.visible ? null : writeStep(sp, spec.stepId, `exit $?\n`))
            if (held !== null) {
              try { sp.killTerminal(spec.stepId) } catch {}
              finish({ exitCode: 126, output: (buf + `\n${held}`).slice(-CAP) })
              return
            }
            // A shell the pty host could not start says so here, not as a throw (the writes above went nowhere).
            await started
          } catch (e: any) {
            if (done) return // cancelled or timed out while the host was starting it: no retry, nothing to report
            const note = `\n[spawn error] ${e?.message ?? e}`
            if (!isFallback && sp.defaultShell && sp.defaultShell !== shell) {
              buf = (buf + note + `\n[retry] falling back to default shell "${sp.defaultShell}"`).slice(-CAP)
              void attempt(sp.defaultShell, true)
              return
            }
            // Terminal: turn the spawn failure into a failed step (exit 127 =
            // command not found) so the engine reports it — a leaked throw would
            // hang the run with the step stuck "running" forever.
            finish({ exitCode: 127, output: (buf + note).slice(-CAP) })
          }
        }
        void attempt(spec.shell, false)
      })
    },
    cancel(stepId) { live.get(stepId)?.() },
  }
}

// setTimeout's ceiling: a longer delay overflows and fires at once, failing a step that was given
// all the time in the world.
const MAX_TIMER_MS = 2_147_483_647

const TIMED_OUT = Symbol('timed out')

// A failure the tool answered as data. Tools answer `{ error }` rather than throw so an agent can
// read why (mcpServer.ts), but a step has no agent to read it: the step failed.
function errorOf(res: unknown): string | null {
  const error = typeof res === 'object' && res !== null ? (res as { error?: unknown }).error : undefined
  return typeof error === 'string' && error.length > 0 ? error : null
}

export function makeToolInvoker(handlers: McpToolHandlers, exec: (name: string, args: any, h: McpToolHandlers) => Promise<any>): ToolInvoker {
  return {
    async invoke(tool, args, timeoutMs) {
      // A step with no timeout of its own waits for its tool, which has a budget of its own.
      const ms = timeoutMs === undefined || timeoutMs === null ? null : Math.min(Math.max(Number(timeoutMs) || 0, 0), MAX_TIMER_MS)
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const call = exec(tool, args, handlers)
        // A call can't be cancelled: past the step's timeout it finishes on its own, and what it
        // answers then goes nowhere.
        const res = ms === null
          ? await call
          : await Promise.race([call, new Promise<typeof TIMED_OUT>((resolve) => { timer = setTimeout(() => resolve(TIMED_OUT), ms) })])
        if (res === TIMED_OUT) return { output: '', ok: false, error: `${tool} timed out after ${ms}ms` }
        const output = typeof res === 'string' ? res : (JSON.stringify(res) ?? '')
        const error = errorOf(res)
        return error === null ? { output, ok: true } : { output, ok: false, error }
      } catch (e) {
        return { output: '', ok: false, error: e instanceof Error ? e.message : String(e) }
      } finally {
        clearTimeout(timer)
      }
    },
  }
}

export const realTimer: Timer = { sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }

// Agent adapter: drive a pane, poll detectAgentStatus for `idle` held >= idleMs (or doneMarker), cap at timeoutMs.
export function makeAgentRunner(
  sp: SpawnDeps,
  detect: (output: string, agentName?: string, prev?: string) => { status: string; summary: string },
  launch: (agent: 'claude' | 'codex' | 'gemini') => string,
): AgentRunner {
  const live = new Map<string, () => void>()
  return {
    run(spec, onChunk): Promise<{ output: string; ok: boolean; error?: string }> {
      return new Promise((resolve, reject) => {
        let buf = ''; let done = false; let idleSince = 0
        let poll: ReturnType<typeof setInterval> | undefined // made once the agent has started: finish() may run before that
        const finish = (r: { output: string; ok: boolean; error?: string }) => { if (done) return; done = true; if (poll) clearInterval(poll); clearTimeout(hard); live.delete(spec.stepId); resolve(r) }
        const hard = setTimeout(() => { try { sp.killTerminal(spec.stepId) } catch {}; finish({ output: buf, ok: false, error: `agent timed out after ${spec.timeoutMs}ms` }) }, spec.timeoutMs)
        live.set(spec.stepId, () => finish({ output: buf, ok: false, error: 'cancelled' }))
        const start = async (): Promise<void> => {
          let prep: SpawnPrep | undefined
          if (sp.prepare) {
            try { prep = await sp.prepare(launch(spec.agent), spec.cwd) } catch { /* the spawn looks things up itself */ }
            if (done) return // cancelled or timed out while the lookups ran: there is nothing to start
          }
          const started = sp.spawnTerminal(spec.stepId, launch(spec.agent), spec.cwd,
            (d) => {
              buf = (buf + d).slice(-CAP); onChunk?.(d)
              if (spec.doneMarker && buf.includes(spec.doneMarker)) return finish({ output: buf, ok: true })
            }, undefined, undefined, undefined, prep)
          const held = writeStep(sp, spec.stepId, `${spec.prompt}\n`)
          if (held !== null) {
            try { sp.killTerminal(spec.stepId) } catch {}
            return finish({ output: buf, ok: false, error: held })
          }
          // A spawn the pty host could not make rejects the run, as one that throws does.
          await started
          if (done) return // finished (marker, cancel, timeout) while the host was starting it: no poll to leak
          poll = setInterval(() => {
            const st = detect(buf, spec.agent).status
            if (st === 'errored' || st === 'blocked') return finish({ output: buf, ok: false, error: `agent ${st}` })
            const now = Date.now()
            if (st === 'idle' || st === 'completed' || st === 'waiting_for_input') {
              if (!idleSince) idleSince = now
              else if (now - idleSince >= spec.idleMs) return finish({ output: buf, ok: true })
            } else { idleSince = 0 }
          }, 500)
        }
        // A spawn that throws rejects the run, as it did when the spawn was made inside this executor.
        void start().catch(reject)
      })
    },
    cancel(stepId) { live.get(stepId)?.() },
  }
}
