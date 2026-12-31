// secondOpinion.ts
//
// "Second Opinion": run a DIFFERENT installed agent (or a different Claude model) over the
// most recent output of a terminal and get concise review feedback back. A review is
// READ-ONLY — it reads the provided text and responds — and every provider is launched in a
// mode its own CLI enforces as read-only, never with a permission-bypass flag. That matters
// because the reviewed text is scraped from a terminal: it is untrusted input to an agent,
// and a reviewer that could run tools would hand whatever that text says to the user's machine.
//
// The prompt-building and per-agent argv are PURE (the actual process spawn is an injected
// `deliver` seam), so they're fully unit-tested with zero child_process/electron. The argv
// carries a PROMPT_TOKEN placeholder rather than the prompt itself, so `deliver` can pass
// the untrusted (terminal-scraped) prompt out-of-band — via a temp file / env var, never on
// a shell command line — and a scraped prompt can't inject a command.

import path from 'path'
import { isSafeModelId } from './modelCatalog'
import { REVIEW_POLICY } from '../shared/reviewPolicy'
import { psQuote } from '../shared/shellQuote'
// Types only: readOnlyIsolation imports this module, and a value import back would be a cycle.
import type { IsolatedLaunch, McpListRun } from './readOnlyIsolation'

export type SecondOpinionAgent = 'claude' | 'codex' | 'gemini'

// Claude model aliases valid for `--model` (mirrors agentCommandSanitizer.AGENT_MODEL_ALIASES).
export const CLAUDE_MODEL_ALIASES = ['fable', 'opus', 'sonnet', 'haiku'] as const

/** Placeholder that stands in for the prompt inside the argv. `deliver` substitutes the
 *  real prompt out-of-band (temp file / env) so it never touches a shell command line. */
export const PROMPT_TOKEN = '\u0000TP_SECOND_OPINION_PROMPT\u0000'

/** Default review budget. `deliver` stops the agent when it runs out. agy's own print limit
 *  and the deadline backstop are derived from the same number, so the three can't drift
 *  apart. */
export const SECOND_OPINION_TIMEOUT_MS = 90_000

/** Claude's mutating built-ins. Denied by name as well as left out of `--tools`: a deny rule
 *  outranks every allow rule and permission mode, so the lock holds even for a CLI version
 *  that ignored the allowlist. MultiEdit is left out because current CLIs no longer have it
 *  and warn on stderr about a rule that matches nothing, and that warning would open every
 *  error message the user sees. `--tools` still keeps it out of any CLI that has it.
 *  PowerShell is Bash's Windows twin, and the CLI always knows it by name, so it can't warn. */
export const CLAUDE_MUTATING_TOOLS = ['Bash', 'PowerShell', 'Edit', 'Write', 'NotebookEdit'] as const

/** Termpolis's MCP server, off for one codex run. The first override is the switch, verified
 *  against codex-cli 0.153.4 (`mcp list` then reports the server `disabled`; `-c 'mcp_servers={}'`
 *  does not do it). The second is needed because an override that names a server the config
 *  doesn't have creates a table with no transport, and codex then refuses to start ("invalid
 *  transport"). That is every machine where Termpolis isn't connected to Codex. A placeholder
 *  command makes the table a valid server, still disabled, either way. The value is left
 *  unquoted: codex takes a value that isn't TOML as a literal string, and an entry with no quote
 *  in it reaches codex through PowerShell 5.1 unchanged. A hand-written `url` entry for
 *  termpolis (Termpolis never writes one) can't hold a command, so there codex refuses to start
 *  and the run fails closed. */
export const CODEX_ISOLATE_MCP_ARGS: readonly string[] = [
  '-c', 'mcp_servers.termpolis.enabled=false',
  '-c', 'mcp_servers.termpolis.command=termpolis-mcp-disabled',
]

/** Wrap captured terminal output in a concise "give a second opinion" instruction. Pure.
 *  The content is tail-trimmed to `maxChars` so a huge scrollback can't blow the arg. */
export function buildReviewPrompt(content: string, opts: { maxChars?: number } = {}): string {
  const max = Math.max(200, opts.maxChars ?? 6000)
  const clean = (content || '').trim()
  const trimmed = clean.length > max ? clean.slice(-max) : clean
  return [
    "You are giving a SECOND OPINION on another AI agent's recent work in a terminal.",
    'Below is the recent terminal output. Focus on the MOST RECENT solution, answer, or task.',
    'Give concise, constructive feedback: what looks correct, what is risky or wrong, and what you',
    'would do differently. A few specific bullet points — do NOT restate the whole content, and do',
    'not run tools or make changes; just review.',
    '',
    '--- RECENT TERMINAL OUTPUT ---',
    trimmed || '(the terminal output was empty)',
    '--- END ---',
  ].join('\n')
}

/**
 * The model flag for `agent`, or nothing — an invalid/absent model is dropped and the agent
 * runs its own default. Validation differs by provider because their namespaces do. Claude's
 * four aliases are a closed enum, so they are matched exactly. Codex and Gemini ids are
 * DISCOVERED at runtime (see modelCatalog.ts) and version fast, so an exact enum here would go
 * stale within weeks; they are gated on isSafeModelId instead — alphanumeric-leading,
 * [A-Za-z0-9._-] only, so nothing flag-shaped or shell-significant can become an argv token.
 * The caller additionally checks the id against the fetched catalog (isAllowedModel), making
 * this the second gate, not the only one. Pure.
 */
export function modelArgs(agent: SecondOpinionAgent, model?: string): string[] {
  if (agent === 'claude') return model && (CLAUDE_MODEL_ALIASES as readonly string[]).includes(model) ? ['--model', model] : []
  if (!isSafeModelId(model)) return []
  // Codex's `-p` is `--profile`, so its model flag is `-m`.
  return agent === 'codex' ? ['-m', model] : ['--model', model]
}

/**
 * Claude in a read-only headless shape (flags verified against `claude --help`, 2.1.x):
 *  - `--permission-mode plan` — an explicit mode, so a `defaultMode` from the user's settings
 *    (which may well be bypassPermissions) is never inherited;
 *  - `--tools <list>` — the only built-ins that exist for the run (`''` = none at all);
 *  - `--disallowedTools` — the mutating built-ins, denied by name as a second lock;
 *  - `--strict-mcp-config` with no `--mcp-config` — no MCP servers, so none of the user's (or
 *    Termpolis's own auto-approved terminal) tools are reachable either.
 * `--tools` and `--disallowedTools` are variadic, so each is followed by another flag and never
 * by the positional prompt, which they would otherwise swallow as one more tool name. Pure.
 */
export function claudeReadOnlyArgs(model: string | undefined, tools: string): string[] {
  return [
    '--permission-mode', 'plan',
    '--tools', tools,
    '--disallowedTools', CLAUDE_MUTATING_TOOLS.join(','),
    '--strict-mcp-config',
    ...modelArgs('claude', model),
    '-p', PROMPT_TOKEN,
  ]
}

/**
 * The Antigravity CLI (`agy`) in its non-editing mode (flags verified against `agy --help`,
 * 1.2.x): `--mode` takes accept-edits or plan, and plan is the one that doesn't edit.
 * `--print-timeout` makes agy end its own turn at the same budget `deliver` enforces. That
 * covers a run Termpolis can't stop, such as one orphaned by a crash, where an agy stuck on an
 * approval it can never get would otherwise run on. `0s` is agy's own "no limit", used when
 * the caller set none. Every flag precedes `-p <prompt>`. Never `--disable-slash-commands`:
 * with it agy ignores `--mode plan` ("--mode plan has no effect while slash command expansion
 * is disabled") and runs in its default mode. Pure.
 */
export function agyReadOnlyArgs(model: string | undefined, timeoutMs: number): string[] {
  const secs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.ceil(timeoutMs / 1000) : 0
  return ['--mode', 'plan', '--print-timeout', `${secs}s`, ...modelArgs('gemini', model), '-p', PROMPT_TOKEN]
}

/** The whole lines agy prints when it runs a `--mode plan` turn in its default mode instead, as agy.exe 1.5.15 holds
 *  them (its `--mode %s` filled in): three "Print mode:" lines, three "warning:" lines, and the one for slash
 *  commands off, seven in all. Nothing before or after on the line but trailing spaces and a carriage return. */
const AGY_PLAN_DROPPED_LINE = new RegExp([
  '^(?:',
  'warning: --mode plan (?:is not supported in print mode|is not available for this account|is not available because ',
  'the terminal sandbox is not available on this host); continuing in the default mode\\.',
  '|Print mode: --mode plan is (?:unavailable \\((?:rollout flag off|terminal sandbox unavailable)\\)|not supported headless), ',
  'continuing in the default mode',
  '|warning: --mode plan has no effect while slash command expansion is disabled\\.',
  ')[ \\t]*\\r?$',
].join(''), 'm')

/** Whether agy's stderr has one of the lines it prints when it runs a `--mode plan` turn in its default mode
 *  instead (AGY_PLAN_DROPPED_LINE). Such a run is not the read-only run asked for, so its answer is dropped
 *  (HOLD-A M4, N3); the run home's deny rules still held it. Only agy's own whole line counts: an answer, or a
 *  line that merely quotes the words, is not dropped. Pure. */
export function agyDroppedPlanMode(stderr: string): boolean {
  return AGY_PLAN_DROPPED_LINE.test(stderr)
}

/**
 * Full argv (binary + args, with PROMPT_TOKEN where the prompt goes) for a one-shot headless
 * review. Per-agent because the CLIs differ; none of them gets a bypass/yolo flag:
 *  - claude:  `claude --permission-mode plan --tools "" --disallowedTools Bash,PowerShell,Edit,
 *             Write,NotebookEdit --strict-mcp-config [--model <alias>] -p <prompt>` — a review
 *             needs no tools, so it gets none (see claudeReadOnlyArgs)
 *  - codex:   `codex exec --sandbox read-only --skip-git-repo-check [-m <model>] <prompt>`  (`exec`
 *             is the non-interactive entry point; the OS sandbox means a review can't touch the
 *             repo; `-m`/`--model` must precede the positional prompt)
 *  - gemini:  `agy --mode plan --print-timeout <secs>s [--model <model>] -p <prompt>`  (Gemini's
 *             headless access is now the Antigravity CLI `agy` — the old `gemini` free-tier
 *             headless client was deprecated; see agyReadOnlyArgs. Plan mode is kept over
 *             turning slash commands off, which would undo it: the review prompt opens with
 *             Termpolis's own fixed text, so scraped text never starts it, and a review's own
 *             agy home denies every command, write, edit and MCP call in any mode.)
 * `timeoutMs` only shapes agy's own time limit. Pure.
 */
export function secondOpinionCommand(agent: SecondOpinionAgent, model?: string, timeoutMs: number = SECOND_OPINION_TIMEOUT_MS): { bin: string; args: string[] } {
  switch (agent) {
    case 'claude': {
      // v1.55.0 review policy: with no model picked a review runs on Sonnet; every review at medium effort.
      const picked = model && (CLAUDE_MODEL_ALIASES as readonly string[]).includes(model) ? model : REVIEW_POLICY.reviewer.model
      const args = claudeReadOnlyArgs(picked, '')
      args.splice(args.indexOf('-p'), 0, '--effort', REVIEW_POLICY.reviewer.effort)
      return { bin: 'claude', args }
    }
    case 'codex':
      return { bin: 'codex', args: ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', ...modelArgs('codex', model), PROMPT_TOKEN] }
    case 'gemini':
      // Gemini is accessed through the Antigravity CLI (`agy`) now, not `gemini`.
      return { bin: 'agy', args: agyReadOnlyArgs(model, timeoutMs) }
  }
}

/** What 5.1 counts as whitespace when it decides to wrap a native argument in quotes: .NET's
 *  char.IsWhiteSpace. JS's `\s` differs by NEL (U+0085, .NET only) and the BOM (U+FEFF, JS
 *  only). U+180E is included because .NET counted it before Unicode 6.3. Doubling where no
 *  quotes come leaves an extra separator, which names the same folder. Missing a wrap would
 *  split the arguments. */
const PS_WHITESPACE = /[\t\n\v\f\r \u0085\u00a0\u1680\u180e\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/

/** Windows PowerShell 5.1 by absolute path, as processTree's taskkillPath does for taskkill. A
 *  run's cwd may be a repo, and Windows looks in the cwd before PATH, so a bare `powershell.exe`
 *  could be one planted there. */
export function powershellPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.win32.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

/** A literal argv entry, shaped so 5.1 hands it to the agent unchanged. 5.1 wraps an entry
 *  that has whitespace in quotes and escapes nothing, so a trailing backslash (a folder such as
 *  `C:\Program Files\`) would escape the closing quote and run the entry on into the prompt.
 *  The child's parser halves a backslash run that ends at a quote, so the run is doubled, as
 *  `$p`'s is. A `"` can't be made safe without control over that wrapping, and no entry needs
 *  one (a Windows path can't hold one), so it is refused rather than passed corrupted. */
function psNativeArg(a: string): string {
  if (a.includes('"')) throw new Error('an argument contains a double quote, which Windows PowerShell 5.1 cannot pass to an agent intact')
  return PS_WHITESPACE.test(a) ? a.replace(/(\\+)$/, '$1$1') : a
}

/** Loads the two modules the script below (and an npm `.ps1` shim) takes its commands from, by their own path in
 *  Windows. Left to find Get-Content itself, 5.1 reads every module on PSModulePath unless its cache of them is there,
 *  and saves that cache only some 10 s into a session, which these runs never reach: with many modules installed every
 *  question waited for the whole search, over 20 s on a GitHub Windows machine (2026-12-31). A module that can't be
 *  loaded this way is found the slow way, as before. */
const PS_LOAD_MODULES = `Import-Module -ErrorAction SilentlyContinue -Name ${['Management', 'Utility']
  .map((m) => `($PSHOME + '\\Modules\\Microsoft.PowerShell.${m}\\Microsoft.PowerShell.${m}.psd1')`).join(',')}`

/**
 * Resolve the actual process to spawn for a review. PURE — no fs/spawn — so the argv shaping
 * (the security-sensitive part) is unit-tested. On other platforms the binary is spawned
 * directly with the token swapped for the prompt (no shell). On Windows the agent runs
 * through Windows PowerShell 5.1 (by absolute path, see powershellPath) with the untrusted
 * prompt read from a temp file into `$p` (never on the command line): the token position
 * becomes `$p` and every other argv token is a single-quoted literal, shaped by psNativeArg.
 * The caller writes `prompt` (UTF-8) to the temp file referenced by `$env:TP_SO_FILE` before
 * spawning on Windows.
 *
 * 5.1 hands a native command a string argument as `"<arg>"` when the arg has whitespace
 * outside quotes, bare otherwise, and escapes nothing — so an embedded `"` would end the
 * argument early and let the rest of the prompt become flags. The script therefore escapes
 * `$p` the way the child's argv parser unescapes it (`\"` for each quote, backslashes doubled
 * before a quote and before the closing quote), and prefixes a space when there is no
 * whitespace ahead of the first quote, which guarantees the wrapping quotes that escaping
 * assumes (review prompts start with "You are", so they are never changed). An empty token
 * becomes `'""'`, since 5.1 drops an empty argument altogether. The binary is resolved first
 * so a .cmd/.bat shim can be refused: cmd.exe re-parses its command line with rules no
 * escaping survives (quotes just toggle, `&` chains a command, a newline ends the line).
 */
export function secondOpinionSpawnPlan(isWindows: boolean, bin: string, args: string[], promptToken: string, prompt: string): { cmd: string; cmdArgs: string[] } {
  if (isWindows) {
    const psArgs = args.map((a) => (a === promptToken ? '$p' : psQuote(a === '' ? '""' : psNativeArg(a)))).join(' ')
    const script = [
      "$ErrorActionPreference='Stop'",
      PS_LOAD_MODULES,
      // [string]: an empty file gives no pipeline output at all, which would pass NO argument.
      '$p = [string](Get-Content -Raw -Encoding UTF8 -LiteralPath $env:TP_SO_FILE)',
      `if ($p -notmatch '^[^"]*\\s') { $p = ' ' + $p }`,
      `$p = ($p -replace '(\\\\*)"', '$1$1\\"') -replace '(\\\\+)\\z', '$1$1'`,
      `$c = Get-Command -Name ${psQuote(bin)} -CommandType Application,ExternalScript -ErrorAction Stop | Select-Object -First 1`,
      `if ($c.CommandType -eq 'Application' -and $c.Path -match '\\.(bat|cmd)$') { throw ($c.Path + ' is a batch-file shim; Termpolis will not pass an untrusted prompt through cmd.exe') }`,
      `& $c ${psArgs}`,
    ].join('; ')
    return { cmd: powershellPath(), cmdArgs: ['-NoProfile', '-NonInteractive', '-Command', script] }
  }
  return { cmd: bin, cmdArgs: args.map((a) => (a === promptToken ? prompt : a)) }
}

/** How one run is spawned and bounded. Everything but the timeout is optional. */
export interface DeliverOpts {
  timeoutMs: number
  /** The agent's working folder. Absent: the app's own. */
  cwd?: string
  /** Variables set on top of the deliver's own environment; one set to undefined is removed from it. */
  env?: Record<string, string | undefined>
  /** Aborting stops the run as its deadline does. */
  signal?: AbortSignal
}

/** Injected spawn seam. Runs the resolved argv (with `promptToken` swapped for the real
 *  prompt, out-of-band) with the child's STDIN closed (some agents, e.g. `codex exec`, read
 *  stdin and would otherwise block), and resolves (never rejects) with stdout/stderr/code.
 *  It stops the run itself once `opts.timeoutMs` is up or `opts.signal` aborts. The app's
 *  deliver (secondOpinionDeliver.ts) ends the agent's whole process tree when it does. */
export type DeliverFn = (bin: string, args: string[], prompt: string, promptToken: string, opts: DeliverOpts) => Promise<{ stdout: string; stderr?: string; code: number }>

/** How long `deliver` gets past its own timeout before the call is abandoned. */
export const DELIVER_GRACE_MS = 5_000

// setTimeout fires at once for a delay past 2^31-1 ms, which would fail a legitimately long run.
const MAX_TIMER_MS = 2_147_483_647

/** The prompt as the CLI must see it: a positional, never a flag or a subcommand. Each agent
 *  CLI reads an argv entry that starts with `-` as an option (claude's `--settings=<json>` can
 *  add hooks, and a bypass flag would undo the read-only argv) and a lone word as a subcommand
 *  (`claude update`, `codex exec review`). Either gets a leading space, which the model
 *  ignores. A headless task is sent bare when there is no primer, so this is reachable. Pure. */
export function positionalPrompt(prompt: string): string {
  return /^-|^\S*$/.test(prompt) ? ` ${prompt}` : prompt
}

/** `deliver`, bounded. `deliver` stops its own run at `timeoutMs`; the app's deliver ends the
 *  agent's whole process tree and settles soon after, even if `close` never fires. This is
 *  the backstop for a `deliver` that still hasn't settled. It settles the call itself at
 *  `timeoutMs + graceMs`, rejecting with a legible error, whatever the child is doing. A
 *  zero, negative or non-finite `timeoutMs` means "no timeout" to `deliver` and gets no
 *  deadline here. Every one-shot prompt passes through here, so this is also where it is
 *  made positional. `extra` (cwd, env, signal) goes to `deliver` as it is. */
export function deliverWithDeadline(
  deliver: DeliverFn,
  bin: string,
  args: string[],
  prompt: string,
  timeoutMs: number,
  graceMs: number = DELIVER_GRACE_MS,
  extra: Omit<DeliverOpts, 'timeoutMs'> = {},
): ReturnType<DeliverFn> {
  const run = deliver(bin, args, positionalPrompt(prompt), PROMPT_TOKEN, { ...extra, timeoutMs })
  if (!(Number.isFinite(timeoutMs) && timeoutMs > 0)) return run
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${bin} did not finish within ${Math.round(timeoutMs / 1000)}s`)), Math.min(timeoutMs + graceMs, MAX_TIMER_MS))
  })
  return Promise.race([run, deadline]).finally(() => clearTimeout(timer))
}

// ESC-introduced sequences: CSI (`ESC [ … final`), OSC/DCS/SOS/PM/APC strings (ended by BEL or
// ST), and the short ESC forms. Removed whole so their parameters don't survive as visible
// garbage; anything this misses still loses its ESC to CONTROL_CHARS. A string body stops at
// the next ESC/BEL, which keeps the scan linear on hostile output (the main process runs it).
const ESCAPE_SEQUENCE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|[\]PX^_][^\x07\x1b]*(?:\x07|\x1b\\)|[ -/]*[0-~])/g
// Every C0 control except TAB and LF, plus DEL and the C1 block (0x9b is a one-byte CSI).
const CONTROL_CHARS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g

/** Review text made safe to paste into a terminal. The renderer drops it into a bracketed
 *  paste, so an escape sequence in the reply — a model can echo one straight from the output
 *  it was shown — could end the paste early and have the rest typed as live input. Only
 *  printable text, tabs and newlines survive; CRLF and a lone CR become LF. Pure. */
export function cleanReviewText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(ESCAPE_SEQUENCE, '').replace(CONTROL_CHARS, '')
}

export interface SecondOpinionResult { ok: boolean; feedback?: string; error?: string }

/** True when a failed run says the agent's program could not be found. */
export const isMissingCli = (error: string | undefined): boolean => /ENOENT|is not recognized as/i.test(error ?? '')

/** Sets up a review's read-only isolation: prepareIsolatedLaunch (readOnlyIsolation.ts) in the app. */
export type ReviewIsolate = (agent: SecondOpinionAgent, cwd: string, runEnv: Readonly<Record<string, string>>, run: McpListRun) => Promise<IsolatedLaunch>

/** What Second Opinion shows when a review can't be isolated. The reason goes to the log. */
export const REVIEW_ISOLATION_FAILED = "Second Opinion couldn't set up a safe read-only review for this agent. Try again, or pick another agent."

/** A review's argv: the read-only command, with the isolation's options placed with its others:
 *  codex's ahead of the positional prompt, claude's ahead of `-p`. agy's isolation is its run's
 *  own home, which goes in the environment, so it has none. Adds nothing of its own. Pure. */
export function reviewCommand(agent: SecondOpinionAgent, model?: string, timeoutMs?: number, isolateArgs: readonly string[] = []): { bin: string; args: string[] } {
  const cmd = secondOpinionCommand(agent, model, timeoutMs)
  const args = [...cmd.args]
  args.splice(args.indexOf(agent === 'codex' ? PROMPT_TOKEN : '-p'), 0, ...isolateArgs)
  return { bin: cmd.bin, args }
}

/** Run a second-opinion review: build the prompt, isolate the reviewer, resolve the argv, spawn
 *  via the injected `deliver`, and return trimmed feedback — or a friendly error that surfaces
 *  the agent's own stderr (so e.g. an auth/eligibility failure is legible, not a bare exit
 *  code). Both are cleaned of terminal control sequences, since both are pasted into a
 *  terminal. The reviewer reads terminal output it must not act on, so it runs isolated as a
 *  Lumopolis read-only run does: no MCP server of the person's, no command, no file write
 *  (`isolate`, prepareIsolatedLaunch in the app). A review whose isolation can't be set up or
 *  proved does not start. Pure given `deliver` and `isolate`. */
export async function runSecondOpinion(
  opts: { agent: SecondOpinionAgent; model?: string; content: string; timeoutMs?: number; maxChars?: number },
  deliver: DeliverFn,
  isolate: ReviewIsolate,
  deps: { cwd?: string; log?: (msg: string) => void } = {},
): Promise<SecondOpinionResult> {
  const prompt = buildReviewPrompt(opts.content, { maxChars: opts.maxChars })
  const timeoutMs = opts.timeoutMs ?? SECOND_OPINION_TIMEOUT_MS
  // A review has no folder of its own: deliver runs it in the app's, so that is the folder isolated.
  const cwd = deps.cwd ?? process.cwd()
  // The MCP list check is spawned as the review is: same deliver, and no cwd, so the same folder.
  // A CLI that isn't installed fails here first, and says so as the review itself would.
  const check: { missing: string | null } = { missing: null }
  const run: McpListRun = async (bin, args, o) => {
    const res = await deliverWithDeadline(deliver, bin, args, '', o.timeoutMs, DELIVER_GRACE_MS, { env: o.env })
    const stderr = cleanReviewText(res.stderr ?? '').trim()
    if (res.code !== 0 && isMissingCli(stderr)) {
      check.missing = stderr
      throw new Error(stderr)
    }
    return { stdout: res.stdout, code: res.code }
  }
  let launch: IsolatedLaunch
  try {
    launch = await isolate(opts.agent, cwd, {}, run)
  } catch (err) {
    if (check.missing !== null) return { ok: false, error: check.missing.slice(0, 600) }
    // The reason is for the log: a path or a config error means nothing in a review panel.
    ;(deps.log ?? console.warn)(`[second-opinion] ${opts.agent} review not started: ${err instanceof Error ? err.message : String(err)}`)
    return { ok: false, error: REVIEW_ISOLATION_FAILED }
  }
  const { bin, args } = reviewCommand(opts.agent, opts.model, timeoutMs, launch.args)
  try {
    // The isolation's environment carries the read-only marker, which narrows Termpolis's own MCP
    // server to its read-only tools, and agy's run home.
    const { stdout, stderr, code } = await deliverWithDeadline(deliver, bin, args, prompt, timeoutMs, DELIVER_GRACE_MS, {
      env: launch.env,
    })
    const out = cleanReviewText(stdout || '').trim()
    if (opts.agent === 'gemini' && agyDroppedPlanMode(stderr ?? '')) {
      ;(deps.log ?? console.warn)(`[second-opinion] gemini review dropped: agy ran it outside plan mode`)
      return { ok: false, error: REVIEW_ISOLATION_FAILED }
    }
    if (code === 0 && out.length > 0) return { ok: true, feedback: out }
    const errText = cleanReviewText(stderr || '').trim() || out
    return { ok: false, error: errText ? errText.slice(0, 600) : `${bin} exited with code ${code} and produced no output` }
  } catch (e) {
    return { ok: false, error: (e as Error)?.message || 'second opinion failed' }
  } finally {
    await launch.dispose()
  }
}
