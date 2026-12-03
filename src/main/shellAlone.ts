import { createRequire } from 'module'
import { basename, dirname } from 'path'
import { execCaptureOffThread } from './procClient'
import { ensureConsoleListHelper } from './consoleListHelper'
import { createSingleFlight } from './singleFlight'
import { consoleListInProc, forkConsoleList } from './consoleListInProc'

/**
 * Whether nothing runs in a terminal but its shell: whatever was typed at its prompt, an agent
 * among them, has exited. write_to_terminal's submit (mcpServer.ts), the model switcher and the
 * auto-recall pointer (useAutoPrimer.ts, which asks by itself, twice per prime, up to four times
 * when only the shell seems to run) ask it before typing into an agent, since the screen can't
 * always tell an agent that exited from one at its input:
 *
 * - a shell started with integration turned off reports no prompts, nor does a bash whose own PROMPT_COMMAND
 *   replaced Termpolis's;
 * - an agent a person started leaves no run_command mark;
 * - Claude Code and Antigravity leave their last frame, input box and all, on the screen when they
 *   exit, with the shell's prompt under it.
 *
 * Read as the agent at its input, that frame got the task typed at the prompt. bash and zsh ran
 * each line of it as soon as its line feed came; PowerShell held the lines and ran all of them at
 * the next Enter, which the run_command that starts the agent again presses.
 *
 * Answers true only where the OS says so, from the terminal's own processes: no process listing,
 * no names or command lines of other programs. It answers null where it can't tell: a shell not
 * known here, WSL, or a query that failed. The screen's answer then stands.
 *
 * Never on the main thread: every question here is a process creation (Windows: Termpolis run as Node, to read the
 * console; Unix: ps and pgrep), and a process creation on the thread that echoes keystrokes has been measured at
 * 0.1-0.3 s on a busy Windows laptop. They go to the proc host (procClient.ts), and the caller waits for the answer.
 */
export async function shellAlone(pid: number, executable: string, platform: NodeJS.Platform = process.platform, fresh = false): Promise<boolean | null> {
  return platform === 'win32' ? aloneOnConsole(pid, executable, fresh) : aloneInForeground(pid, executable)
}

/** How long the console helper gets to list a console: it is Termpolis started again as Node, which
 *  took 0.7 to 1.1 s on a live run. */
export const CONSOLE_LIST_TIMEOUT_MS = 5000

/** Two asks for the same terminal this close together (a submit and an auto-primer, say) share one run of the helper.
 *  Shorter than the 2 s between the auto-primer's own asks, so each of those is a fresh look. */
export const CONSOLE_LIST_SHARE_MS = 1500

/** How many processes a Windows shell keeps on its console at its prompt: one, or two for Git for
 *  Windows' bin\bash.exe, which starts usr\bin\bash.exe and waits for it. A program run from an
 *  MSYS bash adds two (the bash it forks waits for it). null for a shell whose programs the console
 *  doesn't show (WSL's, in System32: they are Linux processes) and for any shell not known here. */
export function ownConsoleProcesses(executable: string): number | null {
  const exe = executable.replace(/\//g, '\\').toLowerCase()
  const name = exe.slice(exe.lastIndexOf('\\') + 1).replace(/\.exe$/, '')
  if (name === 'powershell' || name === 'pwsh' || name === 'cmd') return 1
  if (!['bash', 'sh', 'zsh', 'fish'].includes(name) || !exe.includes('\\') || exe.includes('\\system32\\')) return null
  return exe.endsWith('\\git\\bin\\bash.exe') ? 2 : 1
}

/** Windows has no foreground process. What runs in a terminal is on its console: the shell, and
 *  every console program started in it. Read with node-pty's own call for it, the one it makes to close
 *  a terminal, through a helper script that ships with the app (resources/mcp-adapter/termpolis-console-list.cjs,
 *  see consoleListHelper.ts; never written at run time) and that the proc host runs. It attaches to the
 *  console to read it, so it is in the list itself. */
/** `fresh`: a read of the console made for this question, never one shared from the last CONSOLE_LIST_SHARE_MS. A key the switch
 *  types is authorized only by an answer taken after the terminal's last output (switchGate.ts, HOLD-C R4 H4-2). */
async function aloneOnConsole(pid: number, executable: string, fresh: boolean): Promise<boolean | null> {
  const own = ownConsoleProcesses(executable)
  if (own === null) return null
  // TERMPOLIS_CONSOLE_LIST_INPROC=1 (consoleListInProc.ts): the 1.54.4 read, node-pty's helper forked from main.
  const attached = consoleListInProc() ? await forkConsoleList(pid, CONSOLE_LIST_TIMEOUT_MS) : await (fresh ? readConsole(pid) : consoleProcesses(pid, own))
  return attached === null || !attached.includes(pid) ? null : attached.length <= own
}

/** node-pty's lib folder, from where the package keeps it on disk (package.json asarUnpack): a script outside
 *  app.asar loads node-pty's native module the same way in or out of a packaged build. Found ONCE: resolving a module
 *  walks the file system with synchronous calls (realpathSync, stat), and this is asked on every submit to an agent. */
let libDir: string | null = null
function nodePtyLibDir(): string {
  libDir ??= dirname(createRequire(import.meta.url).resolve('node-pty')).replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2')
  return libDir
}

/** Kill switch for the kept helper (consoleListServer.ts): TERMPOLIS_CONSOLE_LIST_KEPT=0 runs the helper once per ask,
 *  as before 2.0, and starts nothing at start-up. Read on each ask. */
export const CONSOLE_LIST_KEPT_ENV = 'TERMPOLIS_CONSOLE_LIST_KEPT'
const keptHelper = (): boolean => process.env[CONSOLE_LIST_KEPT_ENV] !== '0'

/**
 * Start-up, Windows: find node-pty's folder and the helper script now, so the first submit to an agent (and the
 * first close of a terminal) makes no file call on the main thread: finding a module's folder walks the file system with
 * synchronous calls. Starts no process (P5: the ask host is started once the window has loaded, and primeShellAlone
 * starts the kept helper then), so it runs at boot, before any terminal can ask. Resolves to the helper's path: null
 * without one, or off Windows.
 */
export async function prepareShellAlone(): Promise<string | null> {
  if (process.platform !== 'win32') return null
  try { nodePtyLibDir() } catch { /* the first ask finds out */ }
  return ensureConsoleListHelper()
}

/**
 * Once the window has loaded, Windows: prepareShellAlone's work (done at boot already, so nothing again), then the proc
 * host starts its kept helper (SHELLFLAKE OF-6), so the first ask finds it loaded instead of paying Termpolis's start as
 * Node and node-pty's load. Not counted as a run: it reads no console.
 */
export async function primeShellAlone(): Promise<void> {
  const helper = await prepareShellAlone()
  if (!helper || !keptHelper()) return
  try { await runHelper(helper, 0, 'prime') } catch { /* the first ask starts it */ }
}

/** The one place the helper is run (endpointActivityGuard pins it), always in the proc host that serves console asks
 *  (procHost.procRouteOf): an ask for the console of `pid`, served by that host's kept helper, 'once' (the kept helper's
 *  kill switch: the helper run once), or 'prime' (starts the kept helper and reads nothing). Outside the proc hosts
 *  (procClient's in-process fallback) an ask runs the helper once, and 'prime' runs nothing. */
function runHelper(helper: string, pid: number, consoleList: 'ask' | 'prime' | 'once'): ReturnType<typeof execCaptureOffThread> {
  return execCaptureOffThread(process.execPath, [helper, String(pid), nodePtyLibDir()], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    timeout: CONSOLE_LIST_TIMEOUT_MS,
    consoleList,
  })
}

/** What the helper prints: {"self": its own pid, "list": [pid, ...]}; null for anything else. */
export function parseConsoleList(stdout: string): number[] | null {
  let parsed: unknown
  try { parsed = JSON.parse(stdout) } catch { return null }
  const { self, list } = (parsed ?? {}) as { self?: unknown; list?: unknown }
  if (!Array.isArray(list) || !list.every((p) => Number.isInteger(p))) return null
  return (list as number[]).filter((p) => p !== self)
}

const consoleLists = createSingleFlight()

/** What the console helper did since start-up (EDR-2): the runs, the runs that came back "cannot tell", and those of them
 *  that ran out of time (the helper killed at CONSOLE_LIST_TIMEOUT_MS, or the proc host never answering). The helper is run
 *  by the below-normal proc host; these say whether that ever costs a submit its answer. missingHelper (EDR2-2): asks that
 *  ran nothing because the helper script could not be found or written, each one "cannot tell" too. In diagnostics:collect
 *  as typing.extra.consoleList (index.ts). */
export interface ConsoleListCounters { runs: number; failures: number; timeouts: number; missingHelper: number }
const counters: ConsoleListCounters = { runs: 0, failures: 0, timeouts: 0, missingHelper: 0 }

export function consoleListCounters(): ConsoleListCounters {
  return { ...counters }
}

/** The programs on the console of the shell `pid`, read now (never shared with another ask); null where the helper
 *  failed. For closing a terminal, which must see what runs in it at that moment. */
export function readConsoleProcessList(pid: number): Promise<number[] | null> {
  return readConsole(pid)
}

/** @internal test-only */
export function _resetShellAloneForTests(): void {
  consoleLists.clear()
  counters.runs = counters.failures = counters.timeouts = counters.missingHelper = 0
}

/** The processes on the console of the shell `pid`, the helper left out; null where the helper
 *  failed. node-pty's own use of it (WindowsPtyAgent._getConsoleProcessList) answers the shell
 *  alone when it fails, which would read here as the shell being alone.
 *
 *  Asks made while one run is going share it. After it settles only a "not alone" list is kept for
 *  CONSOLE_LIST_SHARE_MS (HP-6): a kept "alone" would outlive an agent started again inside the window
 *  (the model switcher's relaunch), and a submit would be refused as "agent exited". A kept "not alone"
 *  only delays seeing an exit, which the quit loop asks again for. */
function consoleProcesses(pid: number, own: number): Promise<number[] | null> {
  const busy = (list: number[] | null): boolean => list !== null && list.includes(pid) && list.length > own
  return consoleLists.run(`shellAlone:${pid}`, CONSOLE_LIST_SHARE_MS, () => readConsole(pid), busy)
}

/** OF6-DIAG (never for main): each shell pid's last console read: its cause and times. */
export const of6Console = new Map<number, Record<string, unknown>>()

async function readConsole(pid: number): Promise<number[] | null> {
  const rec: Record<string, unknown> = { ask: Date.now() }
  of6Console.set(pid, rec)
  // A helper that cannot be found or written runs nothing: "cannot tell", counted (EDR2-2).
  const helper = await ensureConsoleListHelper().catch(() => null)
  rec.helperAt = Date.now()
  if (!helper) {
    counters.missingHelper++
    rec.cause = 'missing-helper'
    return null
  }
  // Termpolis run as Node (ELECTRON_RUN_AS_NODE) on the shipped script, by the proc host. A failure of any kind (the host is down, the
  // helper could not load node-pty, the time ran out and it was killed) is "cannot tell", never "alone".
  counters.runs++
  let r: Awaited<ReturnType<typeof execCaptureOffThread>>
  try {
    r = await runHelper(helper, pid, keptHelper() ? 'ask' : 'once')
  } catch (err) {
    counters.failures++
    if (/timed out/.test(String(err))) counters.timeouts++
    rec.cause = /timed out/.test(String(err)) ? 'client-timeout' : 'client-error'
    rec.msg = String(err).slice(0, 120)
    rec.resume = Date.now()
    return null
  }
  Object.assign(rec, r.diag ?? {}, { resume: Date.now(), outLen: r.stdout.length, errText: r.stderr.slice(0, 160) })
  if (r.error) {
    counters.failures++
    if (r.error.killed || r.error.signal) counters.timeouts++
    rec.cause = r.error.killed || r.error.signal ? 'helper-timeout' : 'helper-error'
    rec.msg = String(r.error.message ?? '').slice(0, 120)
    rec.code = (r.error as { code?: unknown }).code
    return null
  }
  const list = parseConsoleList(r.stdout)
  rec.cause = list === null ? 'bad-output' : list.length === 0 ? 'empty-list' : list.includes(pid) ? 'listed' : 'pid-absent'
  rec.listLen = list?.length ?? -1
  return list
}

/** The shells that give each program they run the terminal, in a process group of its own (job
 *  control), so that at the prompt the terminal's foreground group is the shell's. Not PowerShell
 *  or Nushell on Unix, which keep what they run in their own group. */
const JOB_CONTROL_SHELLS = new Set(['bash', 'sh', 'dash', 'zsh', 'fish', 'ksh'])

/** Whether `executable` is a shell that gives what it runs the terminal (see JOB_CONTROL_SHELLS):
 *  the only kind whose terminal-foreground group tells an agent running from one that exited. The
 *  cheap foreground read (terminalManager.ts isShellInForeground) asks the same question. */
export function hasJobControl(executable: string): boolean {
  return JOB_CONTROL_SHELLS.has(basename(executable))
}

/** Unix: the shell is alone when its terminal's foreground process group is its own, and nothing
 *  else is in that group (a program a shell with job control turned off runs is). Not while the
 *  terminal's process is no longer its shell: `exec claude` made the agent the terminal's process,
 *  its group's leader. */
async function aloneInForeground(pid: number, executable: string): Promise<boolean | null> {
  const name = basename(executable)
  if (!hasJobControl(executable)) return null
  try {
    // Two -o: macOS's ps reads the header text after "=" up to the end of the argument, commas too.
    const ps = await execCaptureOffThread('ps', ['-o', 'tpgid=', '-o', 'comm=', '-p', String(pid)], { timeout: 3000 })
    const m = /^\s*(-?\d+)\s+(.+?)\s*$/m.exec(ps.stdout)
    // macOS shows the path the shell was started by, "-zsh" for a login shell's.
    if (!m || basename(m[2]).replace(/^-/, '') !== name) return null
    const foreground = Number(m[1])
    if (foreground <= 0) return null
    if (foreground !== pid) return false
    const group = await execCaptureOffThread('pgrep', ['-g', String(pid)], { timeout: 3000 })
    const pids = group.stdout.split('\n').map((s) => s.trim()).filter((s) => s !== '').map(Number)
    return pids.includes(pid) ? pids.length === 1 : null
  } catch {
    return null
  }
}

/** Who holds a terminal's input, as the OS tells (HOLD-C R5 H5-1W/U): its own shell, or a program. Unix: the foreground process
 *  group's leader, `leader` its pid, `comm` the base name of its program, `child` whether the shell started it (missing all three
 *  where the group's leader has gone), `group` every pid in that group, `fg` the foreground group's id, and `rows` the whole answer for
 *  the terminal's tty, each process's start time with it (HOLD-C R8 H8-1, H8-3: agentProof.ts proves a pid by its row). Windows has no
 *  foreground: `pids` are every process on the console, the shell's among them, and `own` how many processes the shell keeps there
 *  itself (ownConsoleProcesses). */
export type InputHolder = (
  | { shell: true; pids?: number[]; own?: number; fg?: number; rows?: PsRow[] }
  | { shell: false; leader?: number; comm?: string; child?: boolean; group?: number[]; pids?: number[]; own?: number; fg?: number; rows?: PsRow[] }
) & {
  /** The terminal's proof epoch as the ask began (agentProof.ts ProofToken), which terminalManager.ts stamps on its answers: a claim
   *  made from an answer asked before the shell's latest prompt is not kept. */
  epoch?: number
}

/** Asked fresh each time, never shared with another ask: Windows reads the console with the helper the shell's answer above uses (no
 *  names, no parents); Unix runs one `ps` for this terminal's own tty alone (`-t`), nothing else on the machine. Null where it can't
 *  tell: a shell not known here, WSL, a Unix shell without job control (its programs share its group), no tty, a query that failed. */
export async function inputHolder(pid: number, executable: string, tty: string | null, platform: NodeJS.Platform = process.platform): Promise<InputHolder | null> {
  return platform === 'win32' ? holderOnConsole(pid, executable) : holderInForeground(pid, executable, tty)
}

async function holderOnConsole(pid: number, executable: string): Promise<InputHolder | null> {
  const own = ownConsoleProcesses(executable)
  if (own === null) return null
  const pids = await readConsole(pid)
  if (pids === null || !pids.includes(pid)) return null
  return pids.length <= own ? { shell: true, pids, own } : { shell: false, pids, own }
}

/** One row of `ps -o pid=,ppid=,pgid=,tpgid=,lstart=,comm=`: `start` is when the process started, as the OS says (C locale), which tells a
 *  pid from a later process given the same pid (HOLD-C R8 H8-3 (b)); missing where the row has none. */
export interface PsRow { pid: number; ppid: number; pgid: number; tpgid: number; start?: string; comm: string }

/** lstart in the C locale: "Sun Nov 29 10:04:05 2026", the day padded with a space. */
const LSTART = String.raw`[A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4}`
const PS_ROW = new RegExp(String.raw`^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(?:(${LSTART})\s+)?(.+?)\s*$`)

export function parsePsRows(stdout: string): PsRow[] {
  const rows: PsRow[] = []
  for (const line of stdout.split('\n')) {
    const m = PS_ROW.exec(line)
    if (!m) continue
    const row: PsRow = { pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), tpgid: Number(m[4]), comm: m[6] }
    if (m[5] !== undefined) row.start = m[5].replace(/\s+/g, ' ')
    rows.push(row)
  }
  return rows
}

async function holderInForeground(pid: number, executable: string, tty: string | null): Promise<InputHolder | null> {
  if (!hasJobControl(executable) || !tty) return null
  const name = basename(executable)
  try {
    // Six -o: macOS's ps reads the header text after "=" up to the end of the argument, commas too. The C locale, so lstart reads one way.
    const ps = await execCaptureOffThread('ps', ['-o', 'pid=', '-o', 'ppid=', '-o', 'pgid=', '-o', 'tpgid=', '-o', 'lstart=', '-o', 'comm=', '-t', tty.replace(/^\/dev\//, '')], {
      timeout: 3000,
      env: { ...process.env, LC_ALL: 'C' },
    })
    const rows = parsePsRows(ps.stdout)
    const shell = rows.find((r) => r.pid === pid)
    // macOS shows the path the shell was started by, "-zsh" for a login shell's; `exec claude` made the agent the terminal's process.
    if (!shell || basename(shell.comm).replace(/^-/, '') !== name || shell.tpgid <= 0) return null
    const fg = shell.tpgid
    if (fg === shell.pgid) return { shell: true, fg, rows }
    const leader = rows.find((r) => r.pid === fg)
    const group = rows.filter((r) => r.pgid === fg).map((r) => r.pid)
    return leader ? { shell: false, leader: leader.pid, comm: basename(leader.comm), child: leader.ppid === pid, group, fg, rows } : { shell: false, group, fg, rows }
  } catch {
    return null
  }
}
