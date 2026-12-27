import * as pty from 'node-pty'
import { homedir } from 'os'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'fs'
import { basename, dirname, isAbsolute, join } from 'path'
import { execSync } from 'child_process'
import { randomBytes } from 'crypto'
import { app } from 'electron'
import { execShellCaptureOffThread } from './procClient'
import type { ShellType } from './types'
import { createOutputCoalescer, type OutputCoalescer } from './ptyCoalescer'
import { flushBeforeResize } from './ptyResizeFlush'
import { focusOnly, forgetForeignWrites, noteForeignWrite } from './shellLine'
import { sudoAskpassEnv } from './sudoAskpass'
import {
  byteLength, integrationFileBusy, integrationScriptState, isRenameRefused, keptVerdict, logRenameRefusal, notWhole, RENAME_RETRIES, RENAME_RETRY_MS,
  wholeAgain, wholeFileTempName, type SpawnPrep, type WholeFileResult,
} from './terminalSpawnPrep'

/** WholeFileIo (terminalSpawnPrep.ts) for the synchronous fallback: the same calls, none returning a promise. */
export interface SyncWholeFileIo {
  writeFile: (path: string, content: string) => void
  rename: (from: string, to: string) => void
  rm: (path: string, opts: { force: true }) => void
  exists: (path: string) => boolean
  sleep: (ms: number) => void
  /** The file's bytes, read only on the path that would keep it (keptVerdict, terminalSpawnPrep.ts). */
  read: (path: string) => Buffer
}
import { lumopolisNonce } from './world/lumopolisOpen'
import { LUMOPOLIS_NONCE_ENV } from '../shared/world/lumopolisCommand'
import { hasJobControl, inputHolder, shellAlone, readConsoleProcessList, ownConsoleProcesses, type InputHolder } from './shellAlone'
import { consoleListInProc } from './consoleListInProc'
import { gateHostPty, isHostPty, ptyHostPending, ptyHostReady, setHostPtyPalette, setPtyHostAppMouse, spawnInPtyHost, whenPtyHostReady, type HostPty } from './ptyHostClient'
import { JOURNAL_MAX_CHARS, openAnswers, setAnswersAppMouse, type AnswerSink } from './answerHostClient'
import { holdBriefly } from './floodHold'
import { terminalDataRouting } from './terminalDataRouting'
import type { AnswerPalette } from '../shared/terminalQueries'
import type { DirectSpawn } from './ptyHost'
import { terminalTreeKiller, withoutEnded, type TerminalTreeKiller } from './terminalTreeKill'
import {
  acceptedSeen,
  announceClaim,
  clearAgentProof,
  launchClaim,
  baselineReady,
  observeHolder,
  promptSeen,
  proofToken,
  registerSpawn,
  spawnMatches,
  TERMINAL_SPAWN_ENV,
} from './agentProof'
import {
  detectShellKind,
  integrationLaunch,
  integrationEnv,
  integrationDisabled,
  integrationFile,
  integrationFileSet,
  lumopolisWay,
  BASH_LOGIN_ENV,
  createPromptMarkFilter,
  nonceShell,
  PROMPT_NONCE_ENV,
  type IntegrationFile,
  type LumopolisWay,
  type PromptMarkFilter,
  type PromptState,
  type ShellKind,
} from './shellIntegration'

/** What a terminal's pty is to this module: node-pty's own (in this process), or one in the pty host (ptyHostClient.ts). */
type TerminalPty = pty.IPty | HostPty

/** How a terminal's shell has `lumopolis`, and when it was started (#29, terminalLumopolis). */
interface LumopolisFacts {
  lumopolis: LumopolisWay
  startedAt: number
}

interface PtyProcess extends LumopolisFacts {
  pty: TerminalPty
  /** Batches this terminal's output before it crosses to the renderer. Disposed on
   *  exit and on kill so trailing output is delivered, never dropped. */
  coalescer: OutputCoalescer
  /** The geometry the child believes it is drawing for.
   *
   *  node-pty exposes `cols`/`rows` on the process, but only as the values it was
   *  constructed with -- a later `resize` does not update them. Anything that has
   *  to reproduce this terminal's grid elsewhere (the phone bridge does) needs the
   *  CURRENT size, so it is recorded on the way through instead. */
  cols: number
  rows: number
  /** What was started in the PTY: the shell, or the agent itself for a workflow's agent step. */
  executable: string
  /** TERMQUERY: the line to the model that answers this terminal's queries, for a pty in this process (a pty in the
   *  pty host has its model there). */
  answers?: AnswerSink
}

/** Each terminal's colours as its pane's theme gives them (the renderer sends them, open pane or not): what its model
 *  answers a colour query with. Kept by id, so a terminal that opens after its theme arrived starts with it. */
const palettes = new Map<string, AnswerPalette>()

/** A terminal's colours for its model; null: the terminal is gone from the renderer. */
export function setTerminalPalette(id: string, palette: AnswerPalette | null): void {
  if (!palette) { palettes.delete(id); return }
  palettes.set(id, palette)
  const proc = processes.get(id)
  if (!proc) return
  if (isHostPty(proc.pty)) setHostPtyPalette(proc.pty, palette)
  else proc.answers?.setPalette(palette)
}

/** The app's "programs may use the mouse" setting, which a mouse-mode query is answered by: every model, wherever. */
export function setAppMouseControl(allow: boolean): void {
  setPtyHostAppMouse(allow)
  setAnswersAppMouse(allow)
}

/** A terminal's current geometry, or null when there is no such terminal.
 *
 *  Exists for the remote bridge: it replays these bytes into its own emulator,
 *  and a TUI addresses cells by number. Replaying a 150-column redraw into a
 *  120-column grid puts the cursor on the wrong cell, which is not a cosmetic
 *  difference -- it drops characters out of the middle of words and leaves
 *  frames behind that the real terminal has already painted over. */
export function getTerminalSize(id: string): { cols: number; rows: number } | null {
  const proc = processes.get(id)
  return proc === undefined ? null : { cols: proc.cols, rows: proc.rows }
}

const processes = new Map<string, PtyProcess>()
/** Each terminal's prompt mark filter (shellIntegration.ts), and whether its shell was given a nonce: what the account switch's gate
 *  reads the latest verified prompt's state from (HOLD-C R5 H5-1W/U (b)), which the output window may no longer hold. `typed` counts
 *  the writes main made to it and `promptTyped` is that count at its latest verified prompt: a prompt printed before the last write
 *  may not be where that write lands (terminalBaselineReady). `missed` (OF-6b): when this spawn's last baseline reading came back
 *  "cannot tell" (null), else null. It is cleared as each ask starts and each spawn has its own, so it never stands beside an ask in
 *  flight and never outlives its prompt (every verified prompt starts an ask, askBaseline). */
const promptFilters = new Map<string, Marking>()
interface Marking {
  filter: PromptMarkFilter; marked: boolean; typed: number; promptTyped: number; missed: number | null
  /** What typeAnyway weighs, each a time (ms) unless said: the shell's start and its first verified prompt; since when it has been at a
   *  verified prompt with nothing written since; its last output or the last write to it; whether it printed anything to read; whether
   *  the last write ended its line; the last reading that told, and whether that said the shell holds the input. */
  startedAt: number; firstPromptAt: number | null; promptAt: number; stirredAt: number; shown: boolean; lineEnded: boolean
  told: { at: number; shell: boolean; extra: number } | null
  /** The end of what it last printed, escape sequences and all (promptShown). */
  tail: string
}
/** Escape sequences (OSC and CSI), which are nothing to read. */
const ESCAPES = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~])/g
/** How much of the end of a shell's output is kept to read its prompt from. */
const TAIL_CHARS = 2_000
/** Whether the last line shown ends as a shell's own prompt does ($, #, % or >), and not as a question from a start-up file does
 *  ("Load the agent? ", "name: ") or a program's progress ("45%"). */
const promptShown = (tail: string): boolean => /(?:[$#>❯]|(?<!\d)%)\s*$/.test(tail.replace(ESCAPES, ''))

/** A terminal waiting for the pty host to come up (1.65.0): what was asked of it meanwhile, done once its shell starts. */
interface WaitingSpawn {
  writes: Array<{ data: string; own: boolean }>
  size: { cols: number; rows: number } | null
  killed: boolean
}
const waitingSpawns = new Map<string, WaitingSpawn>()

/** Geometry a terminal is born with, before the renderer's fit reports the real
 *  one. Only ever visible for the first instant of a terminal's life. */
const SPAWN_COLS = 80
const SPAWN_ROWS = 24

// Trust prompt detection is handled by timed Enter sends in the renderer
// (AIProfiles.tsx, App.tsx, StartSwarmModal.tsx) since Claude Code's TUI
// doesn't reliably respond to output-based detection.

// Cache tool availability check — run once, reuse for all terminal spawns
let bundledToolsNeeded: boolean | null = null

/** `where`/`which` for one tool. Shared so the sync and primed paths can never ask different
 *  questions and cache different answers. */
function toolProbe(cmd: string): string {
  return process.platform === 'win32' ? `where ${cmd}` : `which ${cmd}`
}

/**
 * Fill the bundled-tools cache without spawning on the main thread.
 *
 * The sync version below runs up to three `where`/`which` probes, and it runs them from inside
 * spawnTerminal — so they land on the main thread at the exact moment the user is waiting for a
 * terminal to appear, and on Windows each one costs tens of milliseconds of CreateProcess on the
 * thread that pumps every PTY (see procHost.ts). Priming at startup makes the cache warm before the
 * first terminal is ever opened, and the sync function then returns it without spawning anything.
 *
 * The three probes run in parallel here, in the host, rather than short-circuiting: off the main
 * thread the cost of asking all three is wall-clock free, and the answer is identical.
 */
export function primeBundledToolsCheck(): Promise<boolean> {
  if (bundledToolsNeeded !== null) return Promise.resolve(bundledToolsNeeded)
  // Single-flight (HP2-02): the start-up prime and every terminal created while it runs (a session restore, a
  // swarm opening N terminals) share ONE set of three probes instead of launching three each.
  if (bundledToolsPrime) return bundledToolsPrime
  const has = async (cmd: string): Promise<boolean> => {
    try {
      const r = await execShellCaptureOffThread(toolProbe(cmd), { timeout: 2000 })
      return !r.error
    } catch {
      // No host and no in-process fallback either — treat as "missing", exactly as the sync
      // version's catch does.
      return false
    }
  }
  bundledCounters.primes++
  bundledToolsPrime = Promise.all([has('jq'), has('yq'), has('nano')]).then((found) => {
    bundledToolsNeeded = found.some((ok) => !ok)
    bundledToolsPrime = null
    return bundledToolsNeeded
  })
  return bundledToolsPrime
}

/** The prime in flight, so concurrent callers share it (singleFlight.ts pattern, one key). */
let bundledToolsPrime: Promise<boolean> | null = null
const bundledCounters = { primes: 0, unprimedPreparedSpawns: 0 }

/** Counters for the bundled-tools probe: `primes` = probe sets started on the proc host (3 probes each);
 *  `unprimedPreparedSpawns` = prepared spawns that came before any answer and took the bundled tools. */
export function bundledToolsCounters(): { primes: number; unprimedPreparedSpawns: number } {
  return { ...bundledCounters }
}

/**
 * The answer for a PREPARED spawn (HP2-01). Every app path prepares (a click, create_terminal, a workflow command
 * or agent step, the trigger supervisor, run_and_wait), and the click and create_terminal paths also await the
 * prime; the workflow paths do not. Before the prime has answered, the sync probe would run `where` three times on
 * the main thread, up to 2 s each. Instead: take the bundled tools (the answer that can only add tools, never take
 * one away; the bundled dir goes first on PATH for this terminal) and let the shared prime finish for the next one.
 * TERMPOLIS_BUNDLED_TOOLS_SYNC_PROBE=1 puts back the 1.54.4 sync probe.
 */
function bundledToolsForPreparedSpawn(env: NodeJS.ProcessEnv = process.env): boolean {
  if (bundledToolsNeeded !== null) return bundledToolsNeeded
  if (env.TERMPOLIS_BUNDLED_TOOLS_SYNC_PROBE === '1') return checkBundledToolsNeeded()
  bundledCounters.unprimedPreparedSpawns++
  void primeBundledToolsCheck()
  return true
}

function checkBundledToolsNeeded(): boolean {
  if (bundledToolsNeeded !== null) return bundledToolsNeeded
  const check = (cmd: string) => {
    try {
      execSync(toolProbe(cmd), { stdio: 'ignore', timeout: 2000, windowsHide: true })
      return true
    } catch { return false }
  }
  bundledToolsNeeded = !check('jq') || !check('yq') || !check('nano')
  return bundledToolsNeeded
}

export function spawnTerminal(
  id: string,
  executable: string,
  cwd: string,
  onData: (data: string) => void,
  extraPaths?: string[],
  extraEnv?: Record<string, string>,
  onExit?: (exitCode: number) => void,
  /** What a caller on a hot path looked up on the thread pool (terminalSpawnPrep.ts); without it, the lookups are synchronous. */
  prep?: SpawnPrep,
  /** The direct typing line (1.61.0): set by a caller whose onData buffers the output under `id` and sends it with its
   *  end offset, `base` being what that buffer holds now. Only a terminal in the pty host uses it. */
  direct?: { base: number; until?: number },
): Promise<void> {
  const resolvedCwd = prep ? prep.cwd : (() => {
    try { return existsSync(cwd) ? cwd : homedir() }
    catch { return homedir() }
  })()

  const toolsDir = join(
    app.isPackaged ? process.resourcesPath : join(__dirname, '../../resources'),
    'tools',
    process.platform
  )
  const sep = process.platform === 'win32' ? ';' : ':'
  const existingPath = process.env.PATH || process.env.Path || ''
  const needsBundled = prep ? bundledToolsForPreparedSpawn() : checkBundledToolsNeeded()
  const extraPathStr = extraPaths?.length ? extraPaths.join(sep) + sep : ''
  // On Windows, ensure System32 + PowerShell 1.0 are on PATH so nested
  // `powershell` / `cmd` invocations resolve even when the parent Electron
  // process was launched with a stripped-down PATH (e.g., from Git Bash /
  // CI shells that don't include the Windows system directories).
  // Use exact-entry comparison, not substring-includes — otherwise
  // `C:\Windows\System32` is falsely considered present when the PATH
  // only contains the longer `C:\Windows\System32\WindowsPowerShell\v1.0`,
  // which leaves `cmd.exe` and `powershell.exe` unresolvable.
  const winSystemPath = process.platform === 'win32'
    ? (() => {
        const existingEntries = new Set(
          existingPath
            .split(sep)
            .map((e) => e.replace(/[\\/]+$/, '').trim().toLowerCase())
            .filter(Boolean)
        )
        return [
          'C:\\Windows\\System32',
          'C:\\Windows',
          'C:\\Windows\\System32\\Wbem',
          'C:\\Windows\\System32\\WindowsPowerShell\\v1.0',
        ]
          .filter((p) => !existingEntries.has(p.toLowerCase()))
          .join(sep)
      })()
    : ''
  const winSystemPrefix = winSystemPath ? winSystemPath + sep : ''
  // Windows's own default User PATH entry (Store Python's python.exe, winget), put back at the END
  // when the User PATH lost it: Claude Code's hooks run `python` (1.54.6, "python: command not
  // found"). Never ahead: without Store Python its python.exe is only the "install from the Store"
  // alias, which must not shadow a python.org / conda / pyenv-win Python. Same rule as
  // agentPaths.windowsPathTail, kept inline so this module needs nothing from agentPaths.
  const winAppsSuffix: string = (() => {
    if (process.platform !== 'win32') return ''
    const dir = join(homedir(), 'AppData', 'Local', 'Microsoft', 'WindowsApps')
    const norm = (p: string): string => p.replace(/[\\/]+$/, '').trim().toLowerCase()
    return existingPath.split(sep).some((e) => norm(e) === norm(dir)) ? '' : sep + dir
  })()
  // Git Bash hardening: if the user is launching `C:\Program Files\Git\bin\bash.exe`,
  // make sure Git's sibling `/usr/bin` is on PATH so POSIX helpers (sed, dirname,
  // uname) are always resolvable. Default Git Bash pulls these in via /etc/profile,
  // but users whose ~/.bash_profile doesn't chain to ~/.bashrc (or whose .bashrc
  // does `PATH=...` without `:$PATH`) can end up in a login shell where /usr/bin
  // is missing — which silently breaks every shell-wrapped CLI (Claude Code's
  // `claude`, gh's completion, node's npm-exec wrappers, etc.).
  const gitBashUsrBin: string = (() => {
    if (process.platform !== 'win32') return ''
    if (!/[\\/]git[\\/]+bin[\\/]+bash\.exe$/i.test(executable)) return ''
    // Derive the sibling usr\bin from the executable. Git for Windows always
    // ships <install>\bin\bash.exe alongside <install>\usr\bin, so if we got
    // here the derived path is guaranteed to exist.
    const derived = executable.replace(/[\\/]+bin[\\/]+bash\.exe$/i, '\\usr\\bin')
    const existingEntries = new Set(
      existingPath.split(sep).map((e) => e.replace(/[\\/]+$/, '').trim().toLowerCase()).filter(Boolean),
    )
    return existingEntries.has(derived.toLowerCase()) ? '' : derived
  })()
  const gitBashPrefix = gitBashUsrBin ? gitBashUsrBin + sep : ''
  const basePath = needsBundled
    ? `${toolsDir}${sep}${winSystemPrefix}${gitBashPrefix}${existingPath}`
    : `${winSystemPrefix}${gitBashPrefix}${existingPath}`
  // Test hook: e2e tests can prepend a shim directory that intercepts agent
  // binaries (claude, codex, gemini) and routes them to mocks. Keeps
  // tests from accidentally invoking real agents on developer machines.
  const testShimPath = process.env.TERMPOLIS_TEST_SHIM_DIR
    ? `${process.env.TERMPOLIS_TEST_SHIM_DIR}${sep}`
    : ''
  const spawnValue = randomBytes(16).toString('hex')
  const baseEnv = {
    ...process.env,
    PATH: `${testShimPath}${extraPathStr}${basePath}${winAppsSuffix}`,
    OLLAMA_API_BASE: process.env.OLLAMA_API_BASE || 'http://localhost:11434',
    BASH_SILENCE_DEPRECATION_WARNING: '1',
    // Where `sudo -A` finds Termpolis's password dialog (sudoAskpass.ts), on Linux and macOS.
    ...sudoAskpassEnv(),
    ...(extraEnv || {}),
    // Names this pane to the memory hook's first-prompt call (v1.55.0 early re-route), so the
    // header can offer a better-fitting model even in a session started by hand.
    TERMPOLIS_TERMINAL_ID: id,
    // This spawn's own value (HOLD-C R8 H8-3 (a)): the agent's MCP adapter repeats it when it says which pid is the agent, which a
    // terminal id alone, no secret, could not prove.
    [TERMINAL_SPAWN_ENV]: spawnValue,
  } as Record<string, string>
  // A Claude Code started in this pane is the pane's own interactive session. Were Termpolis itself started from a Claude
  // Code session or an IDE terminal, these two would make its transcript say another entrypoint, and the automatic fresh
  // session would take the pane for a nested run and never start.
  delete baseEnv.CLAUDECODE
  delete baseEnv.CLAUDE_CODE_ENTRYPOINT

  // Shell integration: teach the shell to announce its working directory every time it
  // draws a prompt, so the git mark follows `cd` instead of freezing at the directory
  // the terminal was launched in.
  //
  // Computed against baseEnv rather than process.env so a caller-supplied
  // PROMPT_COMMAND/PROMPT is chained onto rather than clobbered, and applied last so
  // the chained value wins (nothing is lost — the prior value is inside it).
  //
  // Every failure path here degrades to the pre-integration spawn: a git mark that
  // does not update is a small loss, a terminal that does not open is a broken app.
  const shellKind = detectShellKind(executable)
  const integrate = !integrationDisabled()
  // bash started as sh reads no rcfile (it reads $ENV, in POSIX mode), so it gets none, and no nonce with it.
  const bashAsSh = shellKind === 'bash' && /(?:^|[\\/])sh(?:\.exe)?$/i.test(executable)
  const file = integrate && !bashAsSh ? integrationFile(shellKind) : null
  const scriptPath = file ? (prep ? prep.integrationScript : ensureIntegrationScript(file)) : null
  // The run's nonce, which the `lumopolis` command repeats back (src/main/world/lumopolisOpen.ts).
  // The prompt mark's nonce (shellIntegration.ts PROMPT_MARK, HOLD-C R4 H4-3), for a shell whose integration prints it: one per shell.
  // It travels in PROMPT_NONCE_ENV, which each integration's file takes out before any startup file of the person's runs (R8 H8-5),
  // so only a shell whose file is on disk gets one. cmd gets none (R7 H7-3): its PROMPT is every program's to read. Nor does fish with
  // a Windows path (MSYS2, Cygwin), which XDG_DATA_DIRS cannot lead to the file that takes it early.
  const promptNonce = integrate && nonceShell(shellKind) && scriptPath !== null && !(shellKind === 'fish' && /^[A-Za-z]:[\\/]/.test(scriptPath))
    ? randomBytes(16).toString('hex') : null
  // bash reads an rcfile only when it is no login shell: where it would have been one, the rcfile reads the login files instead
  // (integrationLaunch, which the real-shell tests' harness builds its shells with too). No integration: no file, nothing added.
  const launch = integrationLaunch(shellKind, getShellArgs(executable), scriptPath)
  const rcLogin = launch.login
  const env = {
    ...baseEnv,
    ...(integrate ? { ...integrationEnv(shellKind, baseEnv, scriptPath, promptNonce), [LUMOPOLIS_NONCE_ENV]: lumopolisNonce() } : {}),
    ...(promptNonce !== null ? { [PROMPT_NONCE_ENV]: promptNonce } : {}),
    ...(rcLogin ? { [BASH_LOGIN_ENV]: '1' } : {}),
  } as Record<string, string>
  // Every terminal's output is checked: a shell given no nonce prints no mark that counts, whatever it prints. Its verified prompts
  // and accepted lines move the agent proof on (agentProof.ts), this spawn's only: a late mark from a shell gone since is no one's.
  const filter = createPromptMarkFilter(promptNonce, (kind) => {
    if (!spawnMatches(id, spawnValue)) return
    if (kind === 'prompt') {
      promptSeen(id)
      const now = Date.now()
      // A prompt drawn again with nothing written since (a resize) is still the same wait.
      if (marking.firstPromptAt === null || marking.promptTyped !== marking.typed) marking.promptAt = now
      marking.firstPromptAt ??= now
      marking.told = null
      marking.promptTyped = marking.typed
      if (process.platform === 'win32') askBaseline(id)
    } else if (kind === 'accepted') acceptedSeen(id)
  })
  const marks: PromptMarkFilter = {
    ...filter,
    push: (chunk) => {
      marking.stirredAt = Date.now()
      if (!marking.shown) marking.shown = chunk.replace(ESCAPES, '').trim() !== ''
      if (marking.firstPromptAt === null) marking.tail = (marking.tail + chunk).slice(-TAIL_CHARS)
      return filter.push(chunk)
    },
  }
  const marking: Marking = {
    filter: marks, marked: promptNonce !== null, typed: 0, promptTyped: 0, missed: null,
    startedAt: Date.now(), firstPromptAt: null, promptAt: 0, stirredAt: Date.now(), shown: false, lineEnded: true, told: null, tail: '',
  }
  // This spawn's proof and marks take the id only with its entry (HOLD-C R8, the blind review of mutant proof-13): a spawn that fails to
  // start, under an id a live terminal still holds (a workflow agent step run again), must not leave that terminal's prompts counting
  // for no one and its agent's announce refused.
  const own = (): void => {
    registerSpawn(id, spawnValue)
    promptFilters.set(id, marking)
    // A new shell: nothing has written to its line yet (shellLine.ts).
    forgetForeignWrites(id)
  }
  const args = launch.args

  const spawnOpts = { name: 'xterm-256color', cols: SPAWN_COLS, rows: SPAWN_ROWS, cwd: resolvedCwd, env }
  const facts: LumopolisFacts = { lumopolis: integrate ? lumopolisWay(shellKind, scriptPath) : 'none', startedAt: Date.now() }
  // Windows, once the pty host is up (perf155 P14): the shell starts there, and ConPTY's CreateProcess blocks that
  // process instead of this thread. 1.65.0: while the host is still coming up (it starts after the window paints), the
  // terminal waits for it rather than opening here. With TERMPOLIS_NO_PTY_HOST=1, after the host died, or when it is
  // not up in time, here as always.
  if (process.platform === 'win32' && ptyHostReady()) return spawnHosted(id, executable, resolvedCwd, args, spawnOpts, onData, onExit, direct, facts, marks, own)
  if (process.platform === 'win32' && ptyHostPending()) return spawnWhenHostReady(id, executable, resolvedCwd, args, spawnOpts, onData, onExit, direct, facts, marks, own)
  return spawnLocal(id, executable, resolvedCwd, args, spawnOpts, onData, onExit, facts, marks, own)
}

type SpawnOpts = { name: string; cols: number; rows: number; cwd: string; env: Record<string, string> }

/**
 * A terminal asked for while the pty host is still starting: waits for it (whenPtyHostReady), then opens there, or here
 * when it did not come up in time or went down. Writes and resizes made meanwhile are kept and made once the shell is
 * asked for, in order; a close made meanwhile means the shell is never started (and onExit is not called, as for a
 * close of a terminal that does not exist).
 */
async function spawnWhenHostReady(
  id: string,
  executable: string,
  resolvedCwd: string,
  args: string[],
  opts: SpawnOpts,
  onData: (data: string) => void,
  onExit: ((exitCode: number) => void) | undefined,
  direct: { base: number; until?: number } | undefined,
  facts: LumopolisFacts,
  marks: PromptMarkFilter,
  own: () => void,
): Promise<void> {
  const w: WaitingSpawn = { writes: [], size: null, killed: false }
  waitingSpawns.set(id, w)
  let hosted: boolean
  try {
    hosted = await whenPtyHostReady()
  } finally {
    if (waitingSpawns.get(id) === w) waitingSpawns.delete(id)
  }
  if (w.killed) return
  const started = hosted && ptyHostReady()
    ? spawnHosted(id, executable, resolvedCwd, args, opts, onData, onExit, direct, facts, marks, own)
    : spawnLocal(id, executable, resolvedCwd, args, opts, onData, onExit, facts, marks, own)
  for (const { data, own } of w.writes) writeToTerminal(id, data, own)
  if (w.size) resizeTerminal(id, w.size.cols, w.size.rows)
  return started
}

/** Output a terminal's model may be behind by before the terminal is read a little later (floodHold.ts): half of what its
 *  journal holds, so a flood does not overflow it either. */
const ANSWERS_BEHIND_MAX = JOURNAL_MAX_CHARS / 2

/** The terminal's pty in this process (node-pty). Throws "Failed to open terminal" when the spawn does. */
function spawnLocal(
  id: string,
  executable: string,
  resolvedCwd: string,
  args: string[],
  spawnOpts: SpawnOpts,
  onData: (data: string) => void,
  onExit: ((exitCode: number) => void) | undefined,
  facts: LumopolisFacts,
  marks: PromptMarkFilter,
  own: () => void,
): Promise<void> {
  let proc: pty.IPty
  try {
    proc = pty.spawn(executable, args, spawnOpts)
  } catch (e: any) {
    const msg = e?.message || String(e)
    console.error(`[node-pty] Failed to spawn "${executable}" in "${resolvedCwd}": ${msg}`)
    throw new Error(`Failed to open terminal: ${msg}`)
  }

  // TERMPOLIS_CONSOLE_LIST_INPROC=1 leaves node-pty's own console listing in place (the 1.54.4 close).
  if (process.platform === 'win32' && !consoleListInProc()) endConsoleOffThread(proc)
  const coalescer = createOutputCoalescer(onData)
  // TERMQUERY: the model sees each chunk as it is read, before any batching or mark check, and answers straight back to this pty.
  const palette = palettes.get(id)
  const answers = openAnswers({
    cols: SPAWN_COLS,
    rows: SPAWN_ROWS,
    ...(palette ? { palette } : {}),
    write: (answer) => { try { proc.write(answer) } catch { /* closed */ } },
  })
  proc.onData((chunk) => {
    answers.feed(chunk)
    coalescer.push(marks.push(chunk))
    if (answers.behind() > ANSWERS_BEHIND_MAX || terminalDataRouting.behind(id)) holdBriefly(proc)
  })
  const pid = proc.pid
  const shell: RunningShell = { pid }
  if (pid) running.add(shell)
  const entry: PtyProcess = { pty: proc, coalescer, cols: SPAWN_COLS, rows: SPAWN_ROWS, executable, answers, ...facts }
  proc.onExit((e: { exitCode: number }) => {
    shellExited(shell)
    answers.close()
    // Flush BEFORE the exit callback: a shell's last line (a prompt, an error, an exit
    // banner) is usually still inside the window when the process ends, and delivering
    // it after the terminal is torn down is the same as losing it.
    try { coalescer.push(marks.flush()); coalescer.dispose() } catch {}
    // Only this terminal's own entry: a close can end the shell a moment after it was asked (the tree goes first),
    // and by then a new terminal may hold the id (a workflow step that starts again under it).
    try { onExit?.(e.exitCode) } finally { if (processes.get(id) === entry) { processes.delete(id); promptFilters.delete(id); clearAgentProof(id) } }
  })
  own()
  processes.set(id, entry)
  return Promise.resolve()
}

/**
 * The same terminal, its pty in the pty host. Everything but the pty stays here: the coalescer, the exit bookkeeping,
 * the size. Writes and resizes made before the host says the shell started are sent behind the spawn and land in order.
 * A spawn the host could not make rejects the returned promise with the same "Failed to open terminal" a spawn here
 * throws, and the terminal is gone as if it had never been made: its onExit is not called, as for a throw here.
 */
function spawnHosted(
  id: string,
  executable: string,
  resolvedCwd: string,
  args: string[],
  opts: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string> },
  onData: (data: string) => void,
  onExit: ((exitCode: number) => void) | undefined,
  direct: { base: number; until?: number } | undefined,
  facts: LumopolisFacts,
  marks: PromptMarkFilter,
  own: () => void,
): Promise<void> {
  const spec: DirectSpawn | undefined = direct
    ? (direct.until !== undefined ? { id, base: direct.base, until: direct.until } : { id, base: direct.base })
    : undefined
  const palette = palettes.get(id)
  const proc = spawnInPtyHost(executable, args, opts, { ...(spec ? { direct: spec } : {}), ...(palette ? { answers: { palette } } : {}) })
  const coalescer = createOutputCoalescer(onData)
  proc.onData((chunk) => {
    coalescer.push(marks.push(chunk))
    if (terminalDataRouting.behind(id)) proc.hold()
  })
  // Counted from now, not from the pid: a quit while the host is still starting the shell waits for it too.
  const shell: RunningShell = { pid: 0 }
  running.add(shell)
  const entry: PtyProcess = { pty: proc, coalescer, cols: SPAWN_COLS, rows: SPAWN_ROWS, executable, ...facts }
  proc.onExit((e) => {
    shellExited(shell)
    try { coalescer.push(marks.flush()); coalescer.dispose() } catch {}
    try { onExit?.(e.exitCode) } finally { if (processes.get(id) === entry) { processes.delete(id); promptFilters.delete(id); clearAgentProof(id) } }
  })
  own()
  processes.set(id, entry)
  const started = proc.spawned.then(
    (pid) => { shell.pid = pid },
    (e: Error) => {
      shellExited(shell)
      try { coalescer.dispose() } catch {}
      if (processes.get(id) === entry) { processes.delete(id); promptFilters.delete(id); clearAgentProof(id) }
      console.error(`[pty host] Failed to spawn "${executable}" in "${resolvedCwd}": ${e.message}`)
      throw new Error(`Failed to open terminal: ${e.message}`)
    },
  )
  // A caller that does not await it must not raise an unhandled rejection; one that does still sees it.
  started.catch(() => {})
  return started
}

/**
 * Closing a terminal on Windows, without a process created on this thread.
 *
 * node-pty's kill() lists the programs on the shell's console, to end them with it, by FORKING its helper script
 * (WindowsPtyAgent._getConsoleProcessList) from the process it runs in: this one. That is a process creation on the
 * thread that echoes every keystroke, on every close (0.1-0.3 s on a busy laptop with Defender; a swarm closes many
 * terminals). This answers the same question, for this terminal's agent only, through the proc host: the same list, the
 * same ending of every program in it, and the shell alone when the host cannot say (node-pty does the same when its
 * helper times out). Nothing happens for a pty that is not node-pty's Windows terminal.
 */
function endConsoleOffThread(proc: pty.IPty): void {
  const agent = (proc as unknown as { _agent?: { innerPid?: number; _getConsoleProcessList?: () => Promise<number[]> } })._agent
  if (!agent || typeof agent._getConsoleProcessList !== 'function') return
  agent._getConsoleProcessList = async () => {
    const pid = agent.innerPid ?? proc.pid
    return (await readConsoleProcessList(pid)) ?? [pid]
  }
}

/** Whether the terminal's own shell is its PTY's foreground process (macOS and Linux): an agent
 *  started in it has exited. node-pty reads the name through the PTY's own master fd, the same
 *  kind of read as the live cwd below, never a process listing. The cheap, synchronous read the
 *  screen-polling parts use (limitLook.ts, accountSwitch.ts); shellAlone.ts is the OS's full answer,
 *  asked once at the moments that need it. null where that can't be told: on Windows, where
 *  node-pty only ever names the program it started, for a shell that gives what it runs no
 *  foreground group of its own (shellAlone.ts: PowerShell on Unix), or for no such terminal. */
export function isShellInForeground(id: string): boolean | null {
  const proc = processes.get(id)
  if (process.platform === 'win32' || !proc || isHostPty(proc.pty) || !hasJobControl(proc.executable)) return null
  // A login shell's name can carry a leading '-'.
  const name = (s: string): string => basename(s).replace(/^-/, '')
  try {
    return name(proc.pty.process) === name(proc.executable)
  } catch {
    return null
  }
}

/** Closes a terminal: its shell, what runs on its console, and (once the app has turned it on, terminalTreeKill.ts)
 *  the whole process tree under the shell, so nothing it started outlives its pane. */
export function killTerminal(id: string): void {
  endTerminal(id, terminalTreeKiller())
}

function endTerminal(id: string, endTree: TerminalTreeKiller | null): void {
  const waiting = waitingSpawns.get(id)
  if (waiting && !processes.has(id)) { waiting.killed = true; return }
  const proc = processes.get(id)
  if (proc) {
    try { proc.coalescer.dispose() } catch {}
    proc.answers?.close()
    if (isHostPty(proc.pty)) killHosted(proc.pty, endTree)
    else killLocal(proc.pty, endTree)
    processes.delete(id)
    promptFilters.delete(id)
  }
  clearAgentProof(id)
}

/** Ends a terminal whose pty lives in this process. Windows: the tree goes first, while the shell is still alive to lead
 *  taskkill to it; what runs on the console is read before that, since a program whose parent has exited is on the
 *  console but no longer in the tree. What taskkill ended leaves that list, so a pid Windows has since given to another
 *  process is never ended in its place. POSIX: the shell's process group, then the shell. */
function killLocal(p: pty.IPty, endTree: TerminalTreeKiller | null): void {
  const end = (): void => {
    try { p.kill() } catch {}
    try { p.pid && process.kill(p.pid) } catch {}
  }
  const pid = p.pid
  if (!endTree || !pid) { end(); return }
  if (process.platform !== 'win32') {
    void endTree(pid)
    end()
    return
  }
  void (async () => {
    // With the EDR2-3 switch on, node-pty lists the console itself at kill time; there is nothing to pin.
    const list = consoleListInProc() ? undefined : await readConsoleProcessList(pid).catch(() => null)
    const ended = await endTree(pid).catch(() => new Set<number>())
    if (list !== undefined) pinConsoleList(p, withoutEnded(list, ended))
    end()
  })()
}

/** node-pty's kill() asks `_getConsoleProcessList` what to end; this makes it the list read before the tree went. */
function pinConsoleList(proc: pty.IPty, list: number[] | null): void {
  const agent = (proc as unknown as { _agent?: { innerPid?: number; _getConsoleProcessList?: () => Promise<number[]> } })._agent
  if (!agent || typeof agent._getConsoleProcessList !== 'function') return
  const fallback = agent.innerPid ?? proc.pid
  agent._getConsoleProcessList = () => Promise.resolve(list && list.length > 0 ? list : [fallback])
}

/** Ends a terminal in the pty host with what runs on its console, read through the proc host as for a terminal here
 *  (endConsoleOffThread); the shell alone when that can't be told, or when the host has not yet said the shell's pid.
 *  With a tree killer, the tree under the shell goes between the two, while the shell still leads to it. */
function killHosted(p: HostPty, endTree: TerminalTreeKiller | null): void {
  const pid = p.pid
  if (!pid) { p.kill(null); return }
  const finish = (list: number[] | null): void => {
    if (!endTree) { p.kill(list); return }
    void endTree(pid).catch(() => new Set<number>()).then((ended) => p.kill(withoutEnded(list, ended)))
  }
  void readConsoleProcessList(pid).then(finish, () => finish(null))
}

/** Every write main makes to a terminal's PTY. All but a switch's own (`own`) are recorded as the last write to the shell's line
 *  (shellLine.ts): a switch types at the prompt only where that line is proven empty (1.63.4). */
export function writeToTerminal(id: string, data: string, own = false): void {
  const waiting = processes.has(id) ? undefined : waitingSpawns.get(id)
  if (waiting) { waiting.writes.push({ data, own }); return }
  noteTerminalWritten(id, data)
  if (!own) noteForeignWrite(id, data)
  try { processes.get(id)?.pty.write(data) } catch {}
}

/** A write to terminal `id` made by main or by the pty host itself (the direct typing line on Windows, directTyping.ts, which main hears
 *  of only after the host wrote it): counted, so a prompt printed before it is not taken for the prompt a launch's line lands at
 *  (terminalBaselineReady). The launch's own Enter goes that way on Windows, and was not counted (HOLD-C R8, Windows soak 46326630435).
 *  `data` is what was written: focus reports alone are not counted (shellLine.ts focusOnly, OF-6), as they draw no prompt. */
export function noteTerminalWritten(id: string, data: unknown): void {
  if (focusOnly(data)) return
  const marking = processes.has(id) ? promptFilters.get(id) : undefined
  if (!marking) return
  marking.typed++
  marking.stirredAt = Date.now()
  marking.lineEnded = /[\r\n]$/.test(String(data))
}

/** A relaunch holds terminal `id` until `until` (0: no longer): what the renderer types straight to the pty host must go
 *  through main meanwhile (1.61.0). Nothing to do for a terminal in this process: its writes all come through main. */
export function gateTerminal(id: string, until: number): void {
  gateHostPty(processes.get(id)?.pty, until)
}

export function resizeTerminal(id: string, cols: number, rows: number): void {
  const proc = processes.get(id)
  if (proc === undefined) {
    const waiting = waitingSpawns.get(id)
    if (waiting) waiting.size = { cols, rows }
    return
  }
  // Bytes already read from the pty were drawn for the size it still has, and everything that reads them
  // later asks for the size then (the phone pump does, as it sends). So they leave first: the coalescer's
  // held bytes, then the remote pump's, both at the old size (ptyResizeFlush.ts). A resize to the size
  // the terminal already has changes nothing for any reader and flushes nothing; the pty still gets it.
  if (proc.cols !== cols || proc.rows !== rows) flushBeforeResize(id, () => proc.coalescer.flush())
  // Recorded even if the resize throws. A failed resize leaves the child drawing
  // for whatever size it last accepted, and that is still `cols`/`rows` as far as
  // every reader is concerned -- node-pty throws here for a closed pty, not for a
  // rejected geometry.
  proc.cols = cols
  proc.rows = rows
  // The model takes the size behind the output already read, and before any read after: the pty only redraws at the
  // new size once it has it. (A pty in the pty host: the host does the same for its model.)
  proc.answers?.resize(cols, rows)
  try { proc.pty.resize(cols, rows) } catch {}
}

/** Quit: every shell ends now, without the tree step. Its taskkill runs on the proc host, which the quit shuts down
 *  right after this, and the app's exit closes every console (ending what is attached to it) on its way out. */
export function killAll(): void {
  for (const w of waitingSpawns.values()) w.killed = true
  for (const [id] of processes) endTerminal(id, null)
}

/** Shells started and not yet reported exited. Unlike `processes`, a kill leaves an
 *  entry here until node-pty sees the exit: that is what the app's own exit is waiting on.
 *  pid 0: a shell the pty host is still starting. */
interface RunningShell { pid: number }
const running = new Set<RunningShell>()
const exitWaiters: Array<() => void> = []

function shellExited(shell: RunningShell): void {
  if (!running.delete(shell)) return
  if (running.size === 0) for (const done of exitWaiters.splice(0)) done()
}

/**
 * Resolves once every shell has exited, or after `timeoutMs` whatever is left.
 *
 * At exit, node-pty joins a thread per terminal that waits for its shell, so a shell that
 * survives killAll's SIGHUP/SIGTERM holds the whole app open after its last line of JS, and
 * holds open the output pipes it inherited from main too. Half way through the wait anything
 * still running gets SIGKILL, so the wait ends one way or the other.
 */
export function whenTerminalsExit(timeoutMs = 2000): Promise<void> {
  if (running.size === 0) return Promise.resolve()
  return new Promise((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      clearTimeout(force)
      clearTimeout(giveUp)
      resolve()
    }
    exitWaiters.push(finish)
    const force = setTimeout(() => {
      for (const { pid } of running) { if (pid) { try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ } } }
    }, timeoutMs / 2)
    const giveUp = setTimeout(finish, timeoutMs)
  })
}

/** How many shells have started and not yet been seen to exit. */
export function runningShellCount(): number {
  return running.size
}

/** @internal test-only */
export function _resetTerminalExitsForTests(): void {
  waitingSpawns.clear()
  running.clear()
  exitWaiters.splice(0)
}

/** Whether a terminal with this id is open (started by this app, and not yet exited). */
export function hasTerminal(id: string): boolean {
  return processes.has(id)
}

/** How an open terminal's shell has `lumopolis`, and when it started; null for no open terminal (#29, lumopolisTypable). */
export function terminalLumopolis(id: string): { way: LumopolisWay; startedAt: number } | null {
  const proc = processes.get(id)
  return proc === undefined ? null : { way: proc.lumopolis, startedAt: proc.startedAt }
}

export function getTerminalPid(id: string): number | null {
  const proc = processes.get(id)
  // 0 is a shell the pty host is still starting: no pid yet.
  return proc?.pty.pid || null
}

/** The OS's last answer for each terminal's shell (true: only the shell runs; false: something else does), and when it was asked,
 *  kept with that shell's own entry: a terminal closed and opened again under the same id has none. */
const lastAlone = new WeakMap<PtyProcess, { alone: boolean; askedAt: number }>()

/** Whether nothing runs in terminal `id` but its shell (shellAlone.ts); null for no such terminal,
 *  or where that can't be told. An answer is kept for shellAloneSince. */
export function terminalShellAlone(id: string, fresh = false): Promise<boolean | null> {
  const proc = processes.get(id)
  if (!proc?.pty.pid) return Promise.resolve(null)
  const askedAt = Date.now()
  return shellAlone(proc.pty.pid, proc.executable, process.platform, fresh).then((alone) => {
    if (alone !== null && processes.get(id) === proc) lastAlone.set(proc, { alone, askedAt })
    return alone
  })
}

/** E2E only (consoleListTestIpc.ts, SHELLFLAKE :425): the console list of terminal `id`'s shell, read fresh through the same call
 *  shellAlone uses (pids only), and how many of those pids are the shell's own; null for no such terminal. */
export async function terminalConsoleList(id: string): Promise<{ list: number[] | null; own: number | null } | null> {
  const proc = processes.get(id)
  if (!proc?.pty.pid) return null
  return { list: await readConsoleProcessList(proc.pty.pid), own: ownConsoleProcesses(proc.executable) }
}

/** The state of terminal `id`'s verified prompt marks (shellIntegration.ts PromptState); null for no such terminal, or a shell given no
 *  nonce, which prints no mark that counts. */
export function terminalPromptState(id: string): PromptState | null {
  const f = processes.has(id) ? promptFilters.get(id) : undefined
  return f && f.marked ? f.filter.state() : null
}

/** The kind of shell terminal `id` runs (shellIntegration.ts detectShellKind): the switch gives cmd no shell keys (HOLD-C R7 H7-3).
 *  Null for no such terminal. */
export function terminalShellKind(id: string): ShellKind | null {
  const proc = processes.get(id)
  return proc ? detectShellKind(proc.executable) : null
}

/** Who holds terminal `id`'s input, as the OS tells (shellAlone.ts inputHolder): its own shell, or a program; null for no such terminal,
 *  or where that can't be told. Asked fresh each time. The answer is stamped with the proof epoch the ask began at, and the agent proof
 *  weighs it (agentProof.ts observeHolder: claims it shows gone end; on Windows it can be the prompt's baseline). */
export function terminalInputHolder(id: string): Promise<InputHolder | null> {
  const proc = processes.get(id)
  if (!proc?.pty.pid) return Promise.resolve(null)
  const shellPid = proc.pty.pid
  const token = proofToken(id)
  let tty: string | null = null
  try { tty = (proc.pty as unknown as { ptsName?: string }).ptsName ?? null } catch { tty = null }
  return inputHolder(shellPid, proc.executable, tty, process.platform).then((h) => {
    if (!h) return h
    if (processes.get(id) === proc) observeHolder(id, token, h, shellPid)
    return { ...h, epoch: token.epoch }
  })
}

/** Terminals whose baseline ask is in flight, and those owed another once it ends (a prompt came meanwhile). */
const baselineAsks = new Set<string>()
const baselineAgain = new Set<string>()

/** Windows (HOLD-C R8 H8-7 (a)): at each verified prompt the console is read once, so an answer with the shell alone there becomes that
 *  prompt's baseline when its line is accepted. One ask per terminal at a time; prompts that come during it are owed one more. */
function askBaseline(id: string): void {
  if (baselineAsks.has(id)) {
    baselineAgain.add(id)
    return
  }
  baselineAsks.add(id)
  const marking = promptFilters.get(id)
  if (marking) marking.missed = null
  const askedAt = Date.now()
  void terminalInputHolder(id).catch(() => null).then((h) => {
    baselineAsks.delete(id)
    // OF-6b: "cannot tell" is kept for a launch's wait to ask again (terminalBaselineReady). A null a newer prompt superseded is
    // cleared at once below, as that prompt's own ask starts.
    if (marking) {
      if (h === null) marking.missed = Date.now()
      // A newer prompt's ask is owed: this answer is about the one before it.
      else if (!baselineAgain.has(id)) marking.told = { at: askedAt, shell: h.shell, extra: (h.pids?.length ?? 0) - (h.own ?? 0) }
    }
    // A terminal gone meanwhile is asked nothing: terminalInputHolder answers null for it without asking the OS.
    if (baselineAgain.delete(id)) askBaseline(id)
  })
}

/** How long one wait for a terminal's baseline lasts. Its end is no reading: the launch then types nothing, asks again, and in the end
 *  its pane says so (launchStall.ts). */
export const BASELINE_WAIT_MS = 10_000
const BASELINE_POLL_MS = 50
/** OF-6b: the least time between a reading that came back "cannot tell" and the wait's next ask, so a helper that fails at once is
 *  not run again every poll. */
export const BASELINE_REASK_GAP_MS = 1_000

/** How long a shell must have been still before a launch types without its baseline (typeAnyway). */
export const STILL_MS = 5_000
/** How long after a shell's first verified prompt a reading that has not come is still waited for: endpoint security can hold the
 *  console helper at its start (10 to 74 s measured), and typing sooner costs the agent its proof. */
export const READING_PATIENCE_MS = 30_000
/** How long a shell that prints no mark is given to print its first: a slow profile is quiet too. */
export const NO_MARK_MS = 20_000

/** Whether a launch may type into terminal `id` without its baseline. The baseline is only for the agent's proof (agentProof.ts, which
 *  the in-app account switch needs), so doing without it costs that proof and nothing else, while waiting for one that never comes left
 *  the agent unstarted for good (2.0.0-rc.10). Still never on a guess about where the line lands. Two cases:
 *  - at a verified prompt with nothing written since, STILL_MS on: the console showed more than the shell (a program its start-up files
 *    left running, ssh-agent say), or no reading came within READING_PATIENCE_MS of the shell's first prompt;
 *  - no verified prompt ever (a readonly PROMPT_COMMAND, another shell exec'd from a start-up file, PowerShell in constrained language),
 *    NO_MARK_MS after the start: the shell printed something, has been still for STILL_MS with no half line written to it, and the OS,
 *    asked since, says the shell holds the input. A shell that a start-up file started in its place (`exec bash`) is one process more
 *    on the console, and so is a start-up file's own question: only at a line that ends as a prompt does is it the shell. */
function typeAnyway(id: string, m: Marking, now: number): boolean {
  if (m.firstPromptAt !== null) {
    const { entered, continuation } = m.filter.state()
    return !entered && !continuation && m.promptTyped === m.typed && now - m.promptAt >= STILL_MS &&
      (m.told !== null || now - m.firstPromptAt >= READING_PATIENCE_MS)
  }
  if (!m.shown || !m.lineEnded || now - m.startedAt < NO_MARK_MS || now - m.stirredAt < STILL_MS) return false
  if (m.told && m.told.at > m.stirredAt) return m.told.shell || (m.told.extra === 1 && promptShown(m.tail))
  if (!baselineAsks.has(id) && (m.missed === null || now - m.missed >= BASELINE_REASK_GAP_MS)) askBaseline(id)
  return false
}

/** Windows (HOLD-C R8 H8-7 (e), Windows soak 46323573837): 'ready' once terminal `id` sits at a verified prompt printed after
 *  main's last write to it (the user's own keys included), whose console reading (askBaseline) showed the shell alone, with no line
 *  accepted there yet. A launch types into it only then, so the agent's announce has the baseline it is weighed against; typed
 *  earlier, as typeahead or before that one reading came back, the reading shows the agent and every announce is refused. Asks the
 *  OS nothing itself, but for asking again where that reading came back "cannot tell" (OF-6b, below). 'ready' too where that reading
 *  is not to be had and typing is safe without it (typeAnyway, the one other place that asks the OS). 'ready' at once off Windows
 *  and for a shell given no nonce; 'gone' for no such terminal and for one ended or replaced meanwhile; 'timeout' after `capMs`, on
 *  which the launch types nothing. */
export async function terminalBaselineReady(id: string, capMs = BASELINE_WAIT_MS): Promise<'ready' | 'timeout' | 'gone'> {
  const proc = processes.get(id)
  const marking = proc ? promptFilters.get(id) : undefined
  if (!marking) return 'gone'
  if (process.platform !== 'win32' || !marking.marked) return 'ready'
  const until = Date.now() + capMs
  for (;;) {
    if (processes.get(id) !== proc) return 'gone'
    if (marking.promptTyped === marking.typed && baselineReady(id)) return 'ready'
    const now = Date.now()
    if (typeAnyway(id, marking, now)) {
      console.log(`[launch] ${id}: typing without a console reading (${marking.firstPromptAt === null ? 'its shell prints no prompt mark' : marking.told ? 'more than its shell was running' : 'none came'})`)
      return 'ready'
    }
    if (now >= until) return 'timeout'
    // OF-6b: the prompt's reading came back "cannot tell". Asked again while the shell is still at that prompt, not sooner than
    // BASELINE_REASK_GAP_MS after the null, however little of the wait is left: the cap still ends it with 'timeout' at the same
    // moment, and an answer after that is weighed by no wait and starts no ask (only a wait asks again).
    if (marking.missed !== null && marking.promptTyped === marking.typed && now - marking.missed >= BASELINE_REASK_GAP_MS) askBaseline(id)
    await new Promise<void>((r) => setTimeout(r, BASELINE_POLL_MS))
  }
}

/** An MCP adapter in terminal `id` says `pid` is its agent (HOLD-C R8 H8-3): kept only where `spawn` is the value this spawn of the
 *  terminal's shell was given and the OS shows `pid` as that terminal's (agentProof.ts announceClaim). 'no-terminal' where there is no
 *  such terminal or the value is not its own; 'unproven' where the OS does not show it so. */
export async function announceAgent(id: string, spawn: unknown, pid: unknown): Promise<'ok' | 'no-terminal' | 'unproven'> {
  const proc = processes.get(id)
  if (!proc?.pty.pid || !spawnMatches(id, spawn)) return 'no-terminal'
  if (typeof pid !== 'number') return 'unproven'
  const token = proofToken(id)
  const h = await terminalInputHolder(id).catch(() => null)
  if (processes.get(id) !== proc || !proc.pty.pid) return 'no-terminal'
  return announceClaim(id, token, h, proc.pty.pid, pid) ? 'ok' : 'unproven'
}

/** The switch's launch Enter brought `h` into terminal `id` (switchGate.ts proveLaunch, macOS and Linux): its leader is kept as the
 *  agent where no prompt came since the ask that found it began (agentProof.ts launchClaim). */
export function noteLaunch(id: string, h: InputHolder): void {
  // A terminal gone has no proof state, which launchClaim refuses on its own.
  if (h.epoch !== undefined) launchClaim(id, { epoch: h.epoch, accepted: true }, h)
}

/** The OS's last answer for terminal `id`'s shell, if it was asked at `since` or later; null otherwise. Never asks: the usage-limit
 *  look reads it on its timer, where a process query would be read as discovery by endpoint security (HOLD-C R1, v1.54.3). The
 *  asks are the ones something needed (a switch's exit, the model switch, a submit). */
export function shellAloneSince(id: string, since: number): boolean | null {
  const proc = processes.get(id)
  const last = proc ? lastAlone.get(proc) : undefined
  return last && last.askedAt >= since ? last.alone : null
}

/** The shell pipeline that reads a pid's cwd: fast /proc on Linux, lsof on macOS. */
function cwdProbeCommand(pid: number): string {
  return `readlink /proc/${pid}/cwd 2>/dev/null || lsof -p ${pid} -Fn 2>/dev/null | grep '^n/' | head -1 | cut -c2-`
}

/**
 * The working directory of a terminal's shell, asked of the proc host so that neither the spawn nor the wait costs the
 * main thread anything. (There was a synchronous twin once; nothing called it after v1.47.1 and it is gone: `lsof`
 * takes 50-500 ms on macOS, which is where there is no /proc, and the `terminal:status` handler asks every 5 s per
 * open terminal.)
 */
export async function getTerminalCwdAsync(id: string): Promise<string | null> {
  if (process.platform === 'win32') return null
  const pid = getTerminalPid(id)
  if (!pid) return null
  // Via the proc host, so even the CreateProcess/fork half of the spawn happens off the main
  // thread. `exec` here would still have blocked the PTY pump for the duration of uv_spawn.
  const r = await execShellCaptureOffThread(cwdProbeCommand(pid), { timeout: 2000 })
  if (r.error) return null
  return r.stdout.trim() || null
}

/** The pause between refused renames on the path that cannot await: RENAME_RETRIES of them block for at most 200 ms. */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** throughFreshTemp (terminalSpawnPrep.ts) for the fallback that cannot wait: true once renamed into place, false when
 *  every rename was refused; a failed temp write is thrown, never read as a refused rename. */
function throughFreshTempSync(path: string, content: string, retries: number, io: SyncWholeFileIo): boolean {
  const tmp = wholeFileTempName(path)
  let renamed = false
  try {
    io.writeFile(tmp, content)
    for (let attempt = 0; ; attempt++) {
      try {
        io.rename(tmp, path)
        renamed = true
        return true
      } catch (e) {
        if (!isRenameRefused(e)) throw e
        if (attempt >= retries) return false
        io.sleep(RENAME_RETRY_MS)
      }
    }
  } finally {
    if (!renamed) {
      try { io.rm(tmp, { force: true }) } catch { /* the temp file is still held: it is left, and the outcome above stands */ }
    }
  }
}

/**
 * writeWholeFile (terminalSpawnPrep.ts) for the fallback that cannot wait: same temp-and-rename, same retries, same
 * second temp file and direct write on a fresh install. Nothing else runs on the main thread meanwhile, and
 * ensureIntegrationScript calls it only when no prepare holds the file, so that direct write is never read half done.
 */
export function writeWholeFileSync(path: string, content: string, io: Partial<SyncWholeFileIo> = {}): WholeFileResult {
  const all: SyncWholeFileIo = {
    writeFile: io.writeFile ?? writeFileSync,
    rename: io.rename ?? renameSync,
    rm: io.rm ?? rmSync,
    exists: io.exists ?? existsSync,
    sleep: io.sleep ?? sleepSync,
    read: io.read ?? readFileSync,
  }
  if (throughFreshTempSync(path, content, RENAME_RETRIES, all)) return wholeAgain(path)
  if (!notWhole.has(path) && all.exists(path)) {
    let bytes: Buffer | null = null
    try { bytes = all.read(path) } catch { /* unreadable (held): kept, as before the compare */ }
    const verdict = keptVerdict(bytes, content)
    if (verdict === 'current') return wholeAgain(path)
    if (verdict === 'keep') return 'kept'
  }
  if (throughFreshTempSync(path, content, 0, all)) return wholeAgain(path)
  try {
    all.writeFile(path, content)
  } catch (e) {
    // As writeWholeFile: part of a script is removed, or, held, marked so no refused rename keeps it.
    notWhole.add(path)
    try { all.rm(path, { force: true }); notWhole.delete(path) } catch { /* still held: marked, and written again by the next spawn */ }
    throw e
  }
  return wholeAgain(path)
}

/**
 * Put a shell's integration file on disk, once per app run.
 *
 * PowerShell's integration cannot travel in the environment — it has no PROMPT_COMMAND
 * equivalent — so the wrapper needs a real file to dot-source; cmd's `lumopolis` is a
 * doskey macro, which doskey reads from a file; zsh reads start-up files from ZDOTDIR
 * and fish sources one, so each of those needs files too.
 * It goes in Termpolis's own data folder, never anywhere the user owns, and is rewritten
 * if something cleaned it up mid-session. Not the temp dir: PowerShell running a script
 * from %TEMP% is a pattern endpoint security flags (malware stages scripts there).
 *
 * Returns null on any failure, which the caller reads as "spawn exactly as before".
 */
export function ensureIntegrationScript(file: IntegrationFile, io: Partial<SyncWholeFileIo> = {}): string | null {
  // A prepareSpawn holds this file (checking it, or writing it on the thread pool). This path cannot wait for it and
  // must not read or write the file mid-write, so this terminal opens without integration, as on any other failure.
  if (integrationFileBusy(file.name)) return null
  try {
    const known = integrationScriptState[file.name]
    const data = app.getPath('userData')
    // As ensureIntegrationScriptAsync: a data folder that is not a full path would put the file in whatever folder the app
    // runs in. None is written, and the terminal opens without integration (OF-36).
    if (!isAbsolute(data)) return null
    const p = known ?? join(data, file.name)
    const set = integrationFileSet(file, p)
    let kept = false
    // As ensureIntegrationScriptAsync: a recorded file must be there and the size written, or it is written again (and,
    // not whole, never kept by a refused rename).
    const whole = (f: { path: string; content: string }): boolean => {
      if (statSync(f.path, { throwIfNoEntry: false })?.size === byteLength(f.content)) return true
      notWhole.add(f.path)
      return false
    }
    if (known === undefined || !set.map(whole).every(Boolean)) {
      for (const d of new Set(set.map((f) => dirname(f.path)))) mkdirSync(d, { recursive: true }) // fish's vendor file has its own folder
      for (const f of set) {
        if (writeWholeFileSync(f.path, f.content, io) === 'kept') { kept = true; logRenameRefusal(f.path) }
      }
    }
    // As ensureIntegrationScriptAsync: a kept old copy is used but not recorded, so the next spawn tries again.
    if (kept) delete integrationScriptState[file.name]
    else integrationScriptState[file.name] = p
    return p
  } catch {
    delete integrationScriptState[file.name] // as ensureIntegrationScriptAsync: a failure part way drops the record
    return null
  }
}

function getShellArgs(executable: string): string[] {
  const lower = executable.toLowerCase()
  if (lower.endsWith('bash') || lower.endsWith('zsh')) return ['--login']
  return []
}

/**
 * xterm.js `windowsPty` option for a renderer Terminal: tells the emulator the
 * Windows PTY backend + OS build so its line-reflow and scrollback heuristics
 * match ConPTY (which hard-wraps lines and repaints differently than a Unix
 * pty). Without this hint a heavy-redraw TUI — e.g. Claude Code's Ink UI —
 * progressively desyncs and its output overlaps the prompt box ("text gets
 * jumbled with the prompt area"). Returns null off Windows, where xterm's
 * native reflow is already correct.
 *
 * Mirrors node-pty's OWN backend decision — ConPTY when the OS build >= 18309,
 * else winpty (see node-pty windowsPtyAgent._getWindowsBuildNumber) — so the
 * hint we hand xterm matches the pty we actually spawned. Pure + injectable
 * (platform/release passed in) for unit testing.
 */
export function computeWindowsPty(
  platform: NodeJS.Platform,
  release: string,
): { backend: 'conpty' | 'winpty'; buildNumber: number } | null {
  if (platform !== 'win32') return null
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(release)
  const buildNumber = match ? parseInt(match[3], 10) : 0
  return { backend: buildNumber >= 18309 ? 'conpty' : 'winpty', buildNumber }
}
