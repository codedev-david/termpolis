// A real shell on a real pseudo-terminal (node-pty), read and typed into the way Termpolis's main
// process reads and types into one: the switch engine's SwitchIO over its raw output. The test
// files that use it (accountsChooserE2eMock, accountsRealCli) skip when node-pty can't load or a
// shell isn't on the machine, and give every process they start a temp home, so none can reach a
// real profile.
import { createRequire } from 'module'
import { randomBytes } from 'crypto'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { delimiter, dirname, join } from 'path'
import type { SwitchWiring } from '../../src/main/accountSwitch'
import { drawn } from '../../src/main/mcpServer'
import { TerminalScreen } from '../../src/shared/terminalScreen'
import { killProcessTree } from '../../src/main/processTree'
import { BASH_LOGIN_ENV, PROMPT_NONCE_ENV, createPromptMarkFilter, detectShellKind, integrationEnv, integrationFile, integrationFileSet, integrationLaunch } from '../../src/main/shellIntegration'
import type { PromptMarkFilter, ShellKind } from '../../src/main/shellIntegration'
import { inputHolder } from '../../src/main/shellAlone'
import type { ShellFamily } from '../../src/shared/agentAccounts'

const nodeRequire = createRequire(import.meta.url)

// main's record of the last write to a terminal (src/main/shellLine.ts, the 1.63.4 port), loaded where the tree has it, so the same
// fixture also loads before the port's source half, for the red runs: typeAtPrompt there never asks for the last write. A tree that
// has the file but where it did not load is a FIXTURE FAULT, never a silent fixture without the record.
const shellLine = Object.values(import.meta.glob<{ writeEnds: (data: string) => boolean | null }>('../../src/main/shellLine.ts', { eager: true }))[0]
if (!shellLine && existsSync(new URL('../../src/main/shellLine.ts', import.meta.url))) {
  throw new Error('FIXTURE FAULT: src/main/shellLine.ts is in the tree, but _realPty.ts did not load it')
}

interface PtyProcess {
  pid: number
  /** The pseudo-terminal's device on macOS and Linux (node-pty's UnixTerminal): what the OS is asked who holds (shellAlone.ts inputHolder). */
  readonly ptsName?: string
  onData(cb: (d: string) => void): void
  onExit(cb: (e: { exitCode: number }) => void): void
  write(d: string): void
  kill(): void
}

export interface PtyModule {
  spawn(file: string, args: string[] | string, opts: Record<string, unknown>): PtyProcess
}

/** node-pty, or null where it can't load (the stale node_modules of a laptop, an unsupported OS). */
export function loadPty(): PtyModule | null {
  try { return nodeRequire('node-pty') as PtyModule } catch { return null }
}

export interface ShellSpec {
  /** The name Termpolis gives this shell's terminal type (familyOf reads it). */
  shellType: 'gitbash' | 'bash' | 'zsh' | 'powershell' | 'cmd'
  family: ShellFamily
  file: string
  args: string[]
}

const GIT_BASH = ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files (x86)\\Git\\bin\\bash.exe']

/** PowerShell 7 (pwsh) where this machine has it: the Windows install's own folder, the Linux packages' and the macOS ones (Microsoft's
 *  .pkg and Homebrew's). A terminal of Termpolis's running pwsh has the shell type 'powershell' (familyOf has no other), so the spec
 *  gives that; detectShellKind reads the file and says 'pwsh'. Kept out of shellsHere(): the rows that run it say so. */
export const PWSH_FILES: Record<'win32' | 'linux' | 'darwin', string[]> = {
  win32: ['C:\\Program Files\\PowerShell\\7\\pwsh.exe'],
  linux: ['/usr/bin/pwsh', '/opt/microsoft/powershell/7/pwsh', '/usr/local/bin/pwsh'],
  darwin: ['/usr/local/bin/pwsh', '/opt/homebrew/bin/pwsh', '/usr/local/microsoft/powershell/7/pwsh'],
}

/** pwsh's spec on this machine, or null when it has none (a row asserting that pwsh is there names that as a FIXTURE FAULT). */
export function pwshHere(): ShellSpec | null {
  const files = PWSH_FILES[process.platform as 'win32' | 'linux' | 'darwin'] ?? []
  const file = files.find((f) => existsSync(f))
  return file ? { shellType: 'powershell', family: 'powershell', file, args: ['-NoLogo', '-NoProfile'] } : null
}

/** The shells this machine has, of the kinds Termpolis types an account line into. */
export function shellsHere(): ShellSpec[] {
  const out: ShellSpec[] = []
  if (process.platform === 'win32') {
    const bash = GIT_BASH.find((p) => existsSync(p))
    if (bash) out.push({ shellType: 'gitbash', family: 'posix', file: bash, args: ['--noprofile', '-i'] })
    const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
    if (existsSync(ps)) out.push({ shellType: 'powershell', family: 'powershell', file: ps, args: ['-NoLogo', '-NoProfile'] })
    const cmd = process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe'
    if (existsSync(cmd)) out.push({ shellType: 'cmd', family: 'cmd', file: cmd, args: [] })
    return out
  }
  // macOS's terminals of Termpolis's are zsh (HOLD-C R8 HC-8/HC-9: its built-in profiles start zsh), started as terminalManager.ts
  // starts it (--login), and its own /bin/bash is 3.2, into which the switch types nothing: the harness runs zsh there, and a bash only
  // when one that says when it takes a line (4.4 and later, Homebrew's) is installed. Linux runs its bash, and its zsh where one is
  // installed (HOLD-C R8 ruling 3: zsh's margin redraw is ZLE's on every OS).
  if (process.platform === 'darwin') {
    if (existsSync('/bin/zsh')) out.push({ shellType: 'zsh', family: 'posix', file: '/bin/zsh', args: ['--login'] })
    out.push(...bashesHere().filter((s) => bashHooked(s.file)))
    return out
  }
  out.push(...bashesHere())
  const zsh = ['/usr/bin/zsh', '/bin/zsh'].find((f) => existsSync(f))
  if (zsh) out.push({ shellType: 'zsh', family: 'posix', file: zsh, args: ['--login'] })
  return out
}

/** This machine's bash, for the tests about bash itself: one that says when it takes a line (4.4 and later) when there is one, else the
 *  first found (macOS's 3.2). Off Windows. */
export function bashesHere(): ShellSpec[] {
  const found = ['/bin/bash', '/usr/bin/bash', '/opt/homebrew/bin/bash', '/usr/local/bin/bash'].filter((f) => existsSync(f))
  const file = found.find(bashHooked) ?? found[0]
  return file ? [{ shellType: 'bash', family: 'posix', file, args: ['--noprofile', '-i'] }] : []
}

/** Whether the bash at `file` is 4.4 or later (it has PS0, so Termpolis's integration prints its accepted mark). */
export function bashHooked(file: string): boolean {
  try {
    const [major, minor] = execFileSync(file, ['-c', 'echo "${BASH_VERSINFO[0]} ${BASH_VERSINFO[1]}"'], { encoding: 'utf8' }).trim().split(' ').map(Number)
    return major > 4 || (major === 4 && minor >= 4)
  } catch { return false }
}

/** `env` without anything that would point an agent at a real profile or sign-in. */
export function cleanEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === 'string' && !/^(CLAUDE|CODEX|ANTHROPIC|OPENAI|GEMINI|AGY|TERMPOLIS_LIMIT)/i.test(k)) env[k] = v
  }
  // macOS's bash 3.2 says the default shell is zsh now, before its first prompt, unless told not to
  // (the app sets this for its own terminals too).
  return { ...env, BASH_SILENCE_DEPRECATION_WARNING: '1', ...extra }
}

export function prependPath(dir: string, env: Record<string, string>): Record<string, string> {
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH'
  return { ...env, [key]: `${dir}${delimiter}${env[key] ?? ''}` }
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** How many times longer than on an idle machine a wait on a real shell is given, from how late a 10 ms timer fires: on a
 *  laptop other processes keep busy, Git Bash took about a second a character to echo (MODELS-R2-6), and every wait of this
 *  harness would give up first. One for an idle machine, four at most. */
export const loadScale = (lagMs: number): number => Math.min(4, Math.max(1, 1 + lagMs / 10))

let measured: Promise<number> | null = null
/** The scale for this machine now, measured once per process: the average lateness of twenty 10 ms timers. */
export function machineScale(): Promise<number> {
  measured ??= (async () => {
    let late = 0
    for (let i = 0; i < 20; i++) {
      const at = Date.now()
      await sleep(10)
      late += Math.max(0, Date.now() - at - 10)
    }
    return loadScale(late / 20)
  })()
  return measured
}

const KEEP = 400_000

/** A terminal's query for where its cursor is (DSR 6). xterm.js, Termpolis's terminal, answers each one; .NET on Linux and macOS asks it
 *  before each key PowerShell reads and waits a second for the answer, and reads its own input wrongly when none comes. */
const CURSOR_QUERY = '\x1b[6n'
/** A cursor position report, the answer to one: ESC [ row ; column R. */
const CURSOR_ANSWER = /^\x1b\[\d+;\d+R$/

/** How many cursor queries `s` holds whole. */
function queriesIn(s: string): number {
  return s.split(CURSOR_QUERY).length - 1
}

/** The line bash runs before each prompt in Termpolis's own terminals (shellIntegration.ts), reporting the folder as OSC 7. */
export const POSIX_PROMPT_REPORT = `builtin printf '\\033]7;file://%s%s\\007' "\${HOSTNAME:-}" "$PWD"`

export class RealTerminal {
  /** The tail of what the terminal drew, and the absolute offset of its end. */
  raw = ''
  total = 0
  exitCode: number | null = null
  /** Settles with the exit code when the shell's process exits (node-pty's exit event). */
  readonly exited: Promise<number>
  private onExited: (code: number) => void = () => {}
  readonly cols: number
  readonly rows: number
  /** Every write and every chunk of output, with the time since the start: for a failed test. */
  trace: string[] = []
  private t0 = Date.now()
  private proc: PtyProcess
  private dead = false
  /** Where the shell's integration file was written, removed with the terminal. */
  private dir: string | null = null
  /** The output's prompt marks, checked against this shell's nonce as main checks them (terminalManager.ts); null for a `bare` shell. */
  private marks: PromptMarkFilter | null = null
  /** The screen fed as the output comes, for the cursor a query is answered with. */
  private model: TerminalScreen
  /** The start of a cursor query cut at the end of a chunk, held for the rest. */
  private queryHead = ''
  /** The cursor queries the shell sent, counted from its output apart from the answering, and the answers written to it, counted
   *  where the harness writes to the pty: a harness that answers none, or one twice, shows in cursorQueryFault(). */
  cursorQueries = 0
  cursorAnswers = 0
  /** The output's last few characters, so a query cut across two chunks is counted once. */
  private countTail = ''

  /** `psPrelude`: PowerShell lines run ahead of the integration file's own, before the person's profiles and the first prompt (a
   *  test's PSReadLine history file: PSReadLine takes its default from the Windows known folder, not HOME, so a row's lines there
   *  would seed every later PowerShell's predictions on the runner). Never added to the history. */
  constructor(pty: PtyModule, readonly shell: ShellSpec, opts: { cwd: string; env: Record<string, string>; cols?: number; rows?: number; bare?: boolean; psPrelude?: string }) {
    this.exited = new Promise<number>((resolve) => { this.onExited = resolve })
    this.cols = opts.cols ?? 110
    this.rows = opts.rows ?? 30
    // A bash terminal of Termpolis's own reports each prompt (shellIntegration.ts: OSC 7 from PROMPT_COMMAND), and the switch waits for
    // that report where its terminal's shell sends one, instead of reading a quiet spell as "the prompt is back". The harness's bash,
    // once started with no integration, sent none, so a loaded machine's slow shell read as a stalled one (MODELS-R3-6). The host's own
    // PROMPT_COMMAND (David's rc has one) is replaced, not chained: a test's shell is the same on every machine.
    // PowerShell and cmd get Termpolis's own integration as well (shellIntegration.ts: the dot-sourced prompt wrapper, the PROMPT
    // string), so their prompts report too: the switch types only on the shell's word that the agent is gone (HOLD-C), and a
    // terminal of Termpolis's always has it. `bare` starts the shell without, as a terminal whose integration did not load.
    // Each shell is given a prompt mark nonce as main gives one (terminalManager.ts, HOLD-C R5 H5-2), and its output is read through the
    // same mark filter, so the gate sees the verified prompt marks a terminal of Termpolis's has (H5-1W/U (b)).
    let env = opts.env
    let args = shell.args
    const nonce = opts.bare ? null : randomBytes(16).toString('hex')
    if (nonce !== null) {
      // Each shell gets its integration file and its start as terminalManager.ts gives them (integrationLaunch): bash its rcfile, which
      // takes the nonce out of the environment before any startup file runs (HOLD-C R8 H8-5) and reads ~/.bashrc of the HOME the test
      // set. No --norc: it would keep bash from reading the rcfile too, and its marks would carry no nonce.
      // zsh gets its folder of start-up files (ZDOTDIR), all of them written as terminalManager.ts writes them (integrationFileSet).
      const kind: ShellKind = shell.shellType === 'zsh' ? 'zsh' : shell.family === 'posix' ? 'bash' : shell.family === 'cmd' ? 'cmd' : 'powershell'
      const file = integrationFile(kind)!
      this.dir = mkdtempSync(join(tmpdir(), 'termpolis-realpty-'))
      const path = join(this.dir, file.name)
      for (const f of integrationFileSet(file, path)) {
        mkdirSync(dirname(f.path), { recursive: true })
        writeFileSync(f.path, f.path === path && opts.psPrelude !== undefined && kind === 'powershell' ? `${opts.psPrelude}\n${f.content}` : f.content)
      }
      const base = { ...env }
      if (kind === 'bash') delete base.PROMPT_COMMAND
      // Ubuntu's /etc/zsh/zshrc runs compinit, which stops at a y/n question when a folder in the runner's fpath is group-writable
      // (real-pty 46371806036; shellIntegrationSpawn.test.ts logs compaudit's list): the runner's, not Termpolis's. Ubuntu's own switch,
      // skip_global_compinit, which zsh reads from the environment as a parameter. macOS's /etc/zshrc runs no compinit.
      if (kind === 'zsh') base.skip_global_compinit = '1'
      const launch = integrationLaunch(kind, shell.args, path)
      env = {
        ...base, ...integrationEnv(kind, base, path, nonce),
        ...(kind === 'cmd' ? {} : { [PROMPT_NONCE_ENV]: nonce }),
        ...(launch.login ? { [BASH_LOGIN_ENV]: '1' } : {}),
      }
      args = launch.args
    }
    this.marks = nonce === null ? null : createPromptMarkFilter(nonce)
    if (opts.psPrelude !== undefined && (nonce === null || shell.family !== 'powershell')) throw new Error('FIXTURE FAULT: a PowerShell prelude needs an integrated PowerShell')
    const spawned = pty.spawn(shell.file, args, { name: 'xterm-256color', cols: this.cols, rows: this.rows, cwd: opts.cwd, env })
    // Every write to the pty passes here, where a cursor answer is counted.
    this.proc = {
      get pid() { return spawned.pid },
      get ptsName() { return spawned.ptsName },
      onData: (cb) => spawned.onData(cb),
      onExit: (cb) => spawned.onExit(cb),
      kill: () => spawned.kill(),
      write: (data) => {
        if (CURSOR_ANSWER.test(data)) this.cursorAnswers++
        spawned.write(data)
      },
    }
    this.model = new TerminalScreen({ cols: this.cols, rows: this.rows })
    this.proc.onData((chunk) => {
      const d = this.marks ? this.marks.push(chunk) : chunk
      this.trace.push(`+${Date.now() - this.t0} r ${JSON.stringify(d.slice(0, 80))}`)
      this.raw += d
      this.total += d.length
      if (this.raw.length > KEEP) this.raw = this.raw.slice(-KEEP)
      // Three characters kept: a whole query can't sit in them, so none is counted twice.
      const seen = this.countTail + d
      this.cursorQueries += queriesIn(seen)
      this.countTail = seen.slice(-(CURSOR_QUERY.length - 1))
      this.answerCursorQueries(d)
    })
    this.proc.onExit((e) => { this.exitCode = e.exitCode; this.onExited(e.exitCode) })
  }

  /** Answers each cursor query in `d` as xterm.js does, with where the cursor is once the output before the query is drawn: 1-based
   *  row and column. Without answers, PowerShell on Linux and macOS stalls a second on each key and reads garbage, never reaching the
   *  engine (a fixture fault, 1.63.4's real-PTY harness). ConPTY answers its own on Windows and sends none on, so there this changes
   *  nothing. */
  private answerCursorQueries(d: string): void {
    let s = this.queryHead + d
    this.queryHead = ''
    for (let at = s.indexOf(CURSOR_QUERY); at >= 0; at = s.indexOf(CURSOR_QUERY)) {
      this.model.write(s.slice(0, at + CURSOR_QUERY.length))
      s = s.slice(at + CURSOR_QUERY.length)
      // TerminalScreen keeps its cursor private; the harness reads it as a test reads a fake's state.
      const c = this.model as unknown as { x: number; y: number }
      const answer = `\x1b[${c.y + 1};${c.x + 1}R`
      this.trace.push(`+${Date.now() - this.t0} A ${JSON.stringify(answer)}`)
      if (!this.dead) this.proc.write(answer)
    }
    for (let k = CURSOR_QUERY.length - 1; k > 0; k--) {
      if (s.endsWith(CURSOR_QUERY.slice(0, k))) {
        this.queryHead = s.slice(-k)
        s = s.slice(0, -k)
        break
      }
    }
    this.model.write(s)
  }

  /** A FIXTURE FAULT, named with both counts, when the shell's cursor queries did not each get exactly one answer; null when they did. */
  cursorQueryFault(): string | null {
    if (this.cursorAnswers === this.cursorQueries) return null
    return `FIXTURE FAULT: the shell asked for its cursor position ${this.cursorQueries} times and the harness answered ${this.cursorAnswers}`
  }

  /** The shell's process id: what the OS is asked about (shellAlone.ts). */
  get pid(): number {
    return this.proc.pid
  }

  /** The last write the test made as the user, recorded as main records every write but a switch's (shellLine.ts). */
  lastLine: { at: number; enter: boolean } | null = null

  /** The user's keys: recorded as the last write to the shell's line. */
  write(data: string): void {
    const enter = shellLine ? shellLine.writeEnds(data) : null
    if (enter !== null) this.lastLine = { at: this.total, enter }
    this.send(data)
  }

  private send(data: string): void {
    this.trace.push(`+${Date.now() - this.t0} W ${JSON.stringify(data.slice(0, 80))}`)
    if (!this.dead) this.proc.write(data)
  }

  /** The screen as Termpolis's screen model draws it, one string. */
  screen(): string {
    return drawn(this.raw, { cols: this.cols, rows: this.rows }).lines.join('\n')
  }

  /** The switch engine's view of this terminal. `writes` collects every write, for assertions. */
  io(writes: string[] = []): SwitchWiring {
    return {
      output: () => ({ raw: this.raw, end: this.total }),
      outputFrom: (_id, from) => this.raw.slice(Math.max(0, this.raw.length - (this.total - from))),
      end: () => this.total,
      size: () => ({ cols: this.cols, rows: this.rows }),
      write: (_id, data) => { writes.push(data); this.send(data) },
      lastWrite: () => this.lastLine,
      sleep,
      now: () => Date.now(),
      promptState: () => this.marks?.state() ?? null,
      // The gate's and the engine's own words ("[switch gate] ... key refused: <why>") go in the trace, so a failed assertion's message names the refusal.
      log: (m: string) => { this.trace.push(`+${Date.now() - this.t0} L ${m.slice(0, 200)}`) },
      conpty: process.platform === 'win32',
      // The shell's kind as main gives it (index.ts: terminalManager.ts terminalShellKind, detectShellKind of the executable): Git Bash's
      // bash.exe is bash, cmd.exe cmd (HOLD-C R8, the lead's ruling: a harness that said no kind let a cmd pane reach the mark wait).
      shell: () => detectShellKind(this.shell.file),
      inputHolder: () => inputHolder(this.proc.pid, this.shell.file, this.proc.ptsName ?? null, process.platform),
    }
  }

  async until(test: () => boolean, ms: number, what: string): Promise<void> {
    // The same wait as before on an idle machine, longer on a busy one (machineScale): a wait that gave up on a slow
    // shell said nothing of the engine under test.
    ms = Math.round(ms * await machineScale())
    const end = Date.now() + ms
    while (Date.now() < end) {
      if (test()) return
      await sleep(100)
    }
    // A wait that ran out on a shell left without its cursor answers says nothing of the engine: named as the fixture's fault.
    const fault = this.cursorQueryFault()
    throw new Error(`${fault ? fault + '; ' : ''}gave up waiting for ${what} after ${ms} ms; the screen:\n${this.screen()}`)
  }

  kill(): void {
    if (this.dead) return
    this.dead = true
    // Each shell read its file once, at its start.
    if (this.dir) rmSync(this.dir, { recursive: true, force: true })
    // A shell that exited needs nothing: node-pty's own kill() asks Windows for its console's
    // process list and prints a stack trace when the console is gone.
    if (this.exitCode !== null) return
    let killed = false
    try { killed = killProcessTree(this.proc.pid) } catch { /* gone already */ }
    if (!killed) {
      try { this.proc.kill() } catch { /* gone already */ }
    }
  }
}
