// mnemeDistiller.ts
//
// Mneme — the real, headless implementation of the `LlmDistiller` seam declared
// in mnemeReflect.ts (see docs/learning-architecture.md, constraint #3: "No
// in-process LLM"). Reflection distills an episode into a lesson by shelling out
// to the cheapest model tier via the `claude` CLI:
//
//     claude -p "<prompt>" --model haiku --tools "" --strict-mcp-config
//
// Distilling is text in, text out, so the session gets no tools at all: no built-in
// ones (`--tools ""`) and no MCP servers (`--strict-mcp-config` with no `--mcp-config`
// loads none). With nothing to call, there is nothing to approve, so it never needs
// the permission bypass it used to run with.
//
// This runs only at task boundaries and is net-negative on tokens (the stored
// lesson prevents later re-derivation). It is OPTIONAL — mnemeReflect always has
// its zero-token deterministic extractor to fall back on, so a slow/absent/broken
// model must never break reflection. Hence: this distiller NEVER throws; it
// returns null on any non-zero exit, empty output, error, or timeout.
//
// Testability: the subprocess call sits behind an INJECTABLE `exec` seam so the
// distiller is fully unit-testable with a `vi.fn()` fake — no real process is
// ever spawned in tests. The real wrapper (`defaultExec`) has the background
// proc host start the child: this runs by itself after a session ends, and a start made
// from main blocks every terminal and the window until the system lets it go.

import { programStart } from './binPath'
import { execCaptureOffThread } from './procClient'
import type { LlmDistiller } from './mnemeReflect'

/** Injectable subprocess seam. Resolves with the child's stdout and exit code; never rejects.
 *  `input`, when present, is written to the child's stdin (which is then ended). */
export type ExecFn = (
  cmd: string,
  args: string[],
  opts: { timeoutMs: number; input?: string },
) => Promise<{ stdout: string; code: number }>

export interface DistillerOptions {
  /** Inject a fake in tests; defaults to the real wrapper (defaultExec). */
  exec?: ExecFn
  /** Model tier alias passed to `--model` (default: the cheap `haiku`). */
  model?: string
  /** Kill the child after this many ms (default: 60_000). */
  timeoutMs?: number
  /** CLI binary to invoke (default: `claude`). */
  bin?: string
  /** Where the prompt goes. 'argv' (the default) is `claude -p <prompt>`. 'stdin' keeps it off the
   *  command line entirely: argv is `claude -p --model … --tools "" --strict-mcp-config` and the
   *  prompt reaches exec as `input` (`claude -p` with no positional prompt reads it from stdin).
   *  Use 'stdin' for prompts that carry repository source: endpoint scanners read every process
   *  command line, and source text routinely trips their credential-signature rules. */
  promptVia?: 'argv' | 'stdin'
}

const DEFAULT_MODEL = 'haiku'
const DEFAULT_TIMEOUT_MS = 60_000
const DEFAULT_BIN = 'claude'
/** No built-in tools and no MCP servers: the distiller only ever answers in text. */
export const NO_TOOLS: readonly string[] = ['--tools', '', '--strict-mcp-config']

/**
 * The real wrapper. Killed after `timeoutMs`, and it always RESOLVES with
 * `{stdout, code}` rather than rejecting: a non-zero or killed child, or a proc
 * host that went away, is a non-zero `code`, which the distiller treats as "no
 * lesson".
 */
export const defaultExec: ExecFn = async (cmd, args, opts) => {
  try {
    const start = await programStart(cmd, process.env, process.cwd())
    if (start === null) return { stdout: '', code: 1 }
    const { stdout, error } = await execCaptureOffThread(start.bin, [...start.args, ...args], {
      timeout: opts.timeoutMs, maxBuffer: 8 * 1024 * 1024, env: process.env, ...(opts.input !== undefined ? { input: opts.input } : {}),
    })
    return { stdout, code: !error ? 0 : typeof error.code === 'number' ? error.code : 1 }
  } catch { return { stdout: '', code: 1 } }
}

/**
 * Build a headless `LlmDistiller` (the seam consumed by `distillEpisode`). The
 * returned function runs `claude -p <prompt> --model <model> --tools ""
 * --strict-mcp-config` through the (injectable) `exec`, returning the
 * trimmed stdout only when the child exited 0 AND produced non-empty output —
 * otherwise `null`. It NEVER throws: any error/timeout from `exec` is swallowed
 * and surfaced as `null` so reflection degrades to the deterministic extractor.
 */
export function makeHeadlessDistiller(opts: DistillerOptions = {}): LlmDistiller {
  const exec = opts.exec ?? defaultExec
  const bin = opts.bin ?? DEFAULT_BIN
  const model = opts.model ?? DEFAULT_MODEL
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const viaStdin = opts.promptVia === 'stdin'

  return async (prompt: string): Promise<string | null> => {
    try {
      const { stdout, code } = viaStdin
        ? await exec(bin, ['-p', '--model', model, ...NO_TOOLS], { timeoutMs, input: prompt })
        : await exec(bin, ['-p', prompt, '--model', model, ...NO_TOOLS], { timeoutMs })
      const out = stdout.trim()
      return code === 0 && out.length > 0 ? out : null
    } catch {
      // A flaky/absent model must never break reflection — fall back to null so
      // the deterministic extractor path stands alone.
      return null
    }
  }
}
