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
import type { SwitchIO } from '../../src/main/accountSwitch'
import { drawn } from '../../src/main/mcpServer'
import { killProcessTree } from '../../src/main/processTree'
import { BASH_LOGIN_ENV, PROMPT_NONCE_ENV, createPromptMarkFilter, detectShellKind, integrationEnv, integrationFile, integrationFileSet, integrationLaunch } from '../../src/main/shellIntegration'
import type { PromptMarkFilter, ShellKind } from '../../src/main/shellIntegration'
import { inputHolder } from '../../src/main/shellAlone'
import type { ShellFamily } from '../../src/shared/agentAccounts'

const nodeRequire = createRequire(import.meta.url)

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

/** The line bash runs before each prompt in Termpolis's own terminals (shellIntegration.ts), reporting the folder as OSC 7. */
export const POSIX_PROMPT_REPORT = `builtin printf '\\033]7;file://%s%s\\007' "\${HOSTNAME:-}" "$PWD"`

export class RealTerminal {
  /** The tail of what the terminal drew, and the absolute offset of its end. */
  raw = ''
  total = 0
  exitCode: number | null = null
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

  constructor(pty: PtyModule, readonly shell: ShellSpec, opts: { cwd: string; env: Record<string, string>; cols?: number; rows?: number; bare?: boolean }) {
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
        writeFileSync(f.path, f.content)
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
    this.proc = pty.spawn(shell.file, args, { name: 'xterm-256color', cols: this.cols, rows: this.rows, cwd: opts.cwd, env })
    this.proc.onData((chunk) => {
      const d = this.marks ? this.marks.push(chunk) : chunk
      this.trace.push(`+${Date.now() - this.t0} r ${JSON.stringify(d.slice(0, 80))}`)
      this.raw += d
      this.total += d.length
      if (this.raw.length > KEEP) this.raw = this.raw.slice(-KEEP)
    })
    this.proc.onExit((e) => { this.exitCode = e.exitCode })
  }

  /** The shell's process id: what the OS is asked about (shellAlone.ts). */
  get pid(): number {
    return this.proc.pid
  }

  write(data: string): void {
    this.trace.push(`+${Date.now() - this.t0} W ${JSON.stringify(data.slice(0, 80))}`)
    if (!this.dead) this.proc.write(data)
  }

  /** The screen as Termpolis's screen model draws it, one string. */
  screen(): string {
    return drawn(this.raw, { cols: this.cols, rows: this.rows }).lines.join('\n')
  }

  /** The switch engine's view of this terminal. `writes` collects every write, for assertions. */
  io(writes: string[] = []): SwitchIO {
    return {
      output: () => ({ raw: this.raw, end: this.total }),
      outputFrom: (_id, from) => this.raw.slice(Math.max(0, this.raw.length - (this.total - from))),
      end: () => this.total,
      size: () => ({ cols: this.cols, rows: this.rows }),
      write: (_id, data) => { writes.push(data); this.write(data) },
      sleep,
      now: () => Date.now(),
      promptState: () => this.marks?.state() ?? null,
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
    throw new Error(`gave up waiting for ${what} after ${ms} ms; the screen:\n${this.screen()}`)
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
