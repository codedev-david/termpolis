// A scripted terminal for the account switch's tests (accountSwitch.ts, agySwitch.ts): a shell and
// the agent running in it, each drawn as it draws itself. The agent's screen is a ConPTY-style
// frame (the screen cleared, each row at its place); the shell's output is lines added to it, with
// the prompt report each Termpolis shell writes (OSC 7 from bash, OSC 9;9 from PowerShell and cmd),
// or none, as David's Git Bash. It answers what the switch types the way each program would, and
// keeps what reached whom: what the shell ran, what went to the agent as a prompt, and whether a
// Ctrl+D closed the shell.
import { existsSync } from 'fs'
import { typeAtPrompt } from '../../src/main/accountSwitch'
import type { SwitchIO, SwitchWiring, Typed } from '../../src/main/accountSwitch'
import { armSwitchIO, nextDraft } from '../../src/main/switchGate'
import type { SwitchGate } from '../../src/main/switchGate'
import type { InputHolder, PsRow } from '../../src/main/shellAlone'
import type { AgentClaim, ProofView } from '../../src/main/agentProof'
import type { PromptState } from '../../src/main/shellIntegration'
import type { ShellFamily } from '../../src/shared/agentAccounts'
import { MAX_TERMINAL_BUFFER_CHARS } from '../../src/main/terminalOutputBuffer'
import { ACCEPT_MARK, HOOKED_MARK, PROMPT_MARK, PROMPT_MARK_HEAD, acceptedAfter, continuationAfter, lastPromptMark } from '../../src/main/shellIntegration'
import { screenOf } from '../../src/shared/terminalScreen'

// main's record of the last write to a terminal (src/main/shellLine.ts, the 1.63.4 port), loaded where the tree has it, as _realPty.ts
// loads it: the same fake also loads before the port's source half, for the red runs, where no switch asks for the last write and
// the fake records the user's keys as it did before the port (an Enter, a line feed or a Ctrl+C at the end). A tree that has the
// file but where it did not load is a FIXTURE FAULT, never a fake without the record.
const shellLine = Object.values(import.meta.glob<{ writeEnds: (data: string) => boolean | null }>('../../src/main/shellLine.ts', { eager: true }))[0]
if (!shellLine && existsSync(new URL('../../src/main/shellLine.ts', import.meta.url))) {
  throw new Error('FIXTURE FAULT: src/main/shellLine.ts is in the tree, but _switchTerminal.ts did not load it')
}
const writeEnds = (data: string): boolean | null => (shellLine ? shellLine.writeEnds(data) : /[\r\n\u0003]$/.test(data))

const E = '\x1b'
export const RULE = '─'.repeat(80)
export const ID = '3f2a9c1e-5b7d-4e8f-a012-3456789abcde'
export const ID2 = '01a1664b-6312-7121-97f6-88c7f6793c64'

export type Family = 'posix' | 'powershell' | 'cmd'
export type Agent = 'claude' | 'codex' | 'agy'

/** How the agent stands on screen when the switch starts. */
export type Start = 'idle' | 'busy' | 'menu' | 'waiting' | 'typed' | 'question' | 'gone-hint' | 'gone-quiet' | 'blank'

/** What the shell's run of the relaunch line shows. */
export type Relaunch = 'box' | 'not-found' | 'sign-in' | 'asks' | 'nothing' | 'loading-then-not-found' | 'box-then-not-found' | 'flicker-then-not-found' | 'sandbox-menu' | 'resume-size'

export interface TermScript {
  agent: Agent
  family: Family
  /** The shell reports its prompts. Default true. */
  reports?: boolean
  /** The shell's integration prints its verified prompt mark after its report (shellIntegration.ts PROMPT_MARK, HOLD-C R4), as bash and
   *  PowerShell do; cmd has none. Default true wherever it reports, but cmd. */
  marks?: boolean
  /** The shell's integration has its accepted-line hook (HOLD-C R6 H6-1, H6-3): bash and PowerShell print `;H` in their prompt mark and an
   *  accepted mark as they take each line; cmd with Termpolis's own PROMPT prints its folder in the mark (`;P;C:\repo`). False: a shell
   *  without it (PowerShell with no PSReadLine, bash 3.2, cmd with a PROMPT of its own), whose mark is plain. Default true. */
  hooked?: boolean
  start: Start
  /** What the agent does with its exit command: exits with its hint, exits with none, ignores it,
   *  or never shows what is typed into its box. */
  exit?: 'hint' | 'no-hint' | 'ignore' | 'no-echo'
  /** Codex's hint as two rows ("…run:" then the command) or one. */
  codexHint?: 'two-rows' | 'one-row' | 'session-only'
  /** The session its hint names. */
  id?: string
  /** Claude Code's hint in a worktree. */
  worktree?: string
  /** The flags Claude Code 2.1.317 prints between `claude` and `--resume` in its hint: the ones the session was started with
   *  (`--effort max` from David's wrapper, `--model sonnet`, `--dangerously-skip-permissions`; SW3-1). */
  hintFlags?: string
  /** What each relaunch shows, in turn; the last one repeats. */
  relaunch?: Relaunch[]
  /** Codex 0.164 draws a status line between its composer's blank row and its hint row, as the real one
   *  does once it has settled (SWITCH-R1 C1); 0.153 and the default draw the hint row alone. */
  codexStatus?: boolean
  /** With the relaunch 'loading-then-not-found' (Codex draws its composer under "Resuming session…") or
   *  'box-then-not-found' (its composer alone): the CLI prints that the session isn't there only this
   *  long after the Enter (the real 0.164 took 2.3 s, 0.3 s after its composer showed). Default 2300. */
  resumeErrorMs?: number
  /** Claude Code draws its "No conversation found" line with a cursor-forward for every space, as the real
   *  2.1.316 does (SWITCH-R1 N1), and so no space is in the bytes; 'absolute': each word at its column
   *  (a cursor-horizontal-absolute), which only the rendered screen reads as words. */
  cursorForward?: boolean | 'absolute'
  /** Rows of the resumed conversation, drawn above the agent's box after a relaunch: the history a real
   *  CLI shows, which can hold the CLI's own error words (SWITCH-R1 H). */
  history?: string[]
  /** The row under Claude Code's or agy's box, instead of its usual footer (Claude Code 2.1.316 draws
   *  "Not logged in · Run /login" there in a profile that is signed out). */
  footer?: string
  /** A prompt entered in the agent's box starts a turn (its spinner shows), as it does for the real CLIs. */
  busyAfterPrompt?: boolean
  /** The shell starts reading keys only this long after the agent's process is gone (a prompt that is drawn late). */
  shellLateMs?: number
  /** The pane's size. Default 80 x 24. */
  cols?: number
  rows?: number
  /** A busy turn stops on Esc. */
  escStops?: boolean
  /** A menu or a wait closes on Esc. Default true. */
  escCloses?: boolean
  /** The box's text stays after Ctrl+U (a hint the agent keeps). */
  clearFails?: boolean
  /** The shell never echoes what is typed at it (the process is gone). */
  shellDead?: boolean
  /** A shell of another family reports at the exit (one started inside it). */
  nestedReport?: Family
  /** The shell's prompt writes only this family's report and never its own (oh-my-posh's pwd=osc99 in
   *  Git Bash writes only OSC 9;9): no shell of another kind is nested. */
  reportsOnly?: Family
  /** The shell's own prompt also writes the other family's report (oh-my-posh's pwd=osc99 in Git Bash, a
   *  PowerShell prompt that writes OSC 7), beside its own: no shell of another kind is nested. */
  alsoReports?: Family
  /** The shell stops echoing after this many relaunches. */
  deadAfterRelaunches?: number
  /** The agent's last answer quotes its own exit hint, above its box. */
  quoteHint?: boolean
  /** agy: what /logout shows: its sign-in screen (the default), or its box again. */
  logout?: 'screen' | 'box'
  /** agy: the Google account its header shows. */
  email?: string
  /** agy, started bare: draws neither its box nor its sign-in (it hangs). */
  agyHangs?: boolean
  /** The agent's Termpolis MCP server reported its pid (agentProof.ts, HOLD-C R7 H7-5). Default true; false: no proof but a launch's. */
  proof?: boolean
  /** macOS and Linux: the PTY's foreground process can be read (isShellInForeground), and is the
   *  shell once the agent exited. Otherwise the switch has no such read, as on Windows. */
  foreground?: boolean
  /** What the agent printed as it exited reaches the output this long after it is gone. */
  exitOutputLateMs?: number
  /** The shell reports its directory (OSC 7) as the agent exits, and draws its prompt and prints its verified mark only this long after
   *  (Git Bash building a git-aware prompt on a loaded machine: OF-46). Posix family, with no teardown and no late output. */
  promptMarkLateMs?: number
  /** The agent's exit hint is shown at once, and the shell answers its Enter (the directory report, the prompt, its mark) only this long
   *  after (a loaded machine: OF-46). Posix family, with no teardown and no late output. */
  shellAnswerLateMs?: number
  /** The line that started the agent, when not the one a launch types: a swarm worker's, as
   *  run_command typed it. */
  launch?: string
  /** The agent's process outlives its goodbye by this long (Claude Code took 4 to 11 s to hand the
   *  terminal back on a machine with SessionEnd hooks): its exit hint shows at once, its shell's
   *  prompt only when the process is gone, and keys typed to the terminal meanwhile are lost, the
   *  shell not reading yet. An agent gone at the start (gone-*) is still going this long. */
  teardownMs?: number
  /** With `teardownMs`, the hint is printed only when the process is gone (after the hooks). */
  hintAfterTeardown?: boolean
  /** What the OS says about the terminal (shellAlone.ts): `tells` (true once only the shell is
   *  left), `blind` (it cannot tell), `flaky` (cannot tell at every third ask), `none` (the switch has
   *  no such read). Absent: `tells`, as main wires it on every platform; the switch types /exit into a
   *  live agent only on the OS's word that it runs (HOLD-C R3, H3-1). */
  os?: 'tells' | 'blind' | 'flaky' | 'none'
  /** The shell reads what is typed this slowly, a character at a time, and draws what it has read
   *  only once its input is empty: Git Bash on a ConPTY took 39 ms a character on David's laptop
   *  when it was idle and over 100 ms when it was busy (measured with a real one), so a
   *  140-character account line shows after 5.5 s and more. PowerShell took 5 ms a character, cmd
   *  none. */
  shellCharMs?: number
  /** With `shellCharMs`: the shell stops reading after this many characters, and draws nothing of
   *  what it read since. */
  shellStallsAfter?: number
  /** How the switch reads the terminal. Default: the whole output, as a test's. 'window': only the last 32 KB
   *  main retains per terminal (terminalOutputBuffer.ts); 'kept': that window and the screen main keeps live
   *  for a terminal an agent runs in, which is what index.ts hands the switch (F-R2-2). */
  main?: 'window' | 'kept'
  /** What main hands the switch of the last write anything but the switch made to the terminal (shellLine.ts, 1.63.4). Default: the
   *  record, with the launch line's Enter as that write until userTypes() makes another. 'none': no such read (lastWrite absent);
   *  'never': the read says nothing has written to the terminal. */
  lastWrite?: 'none' | 'never'
  /** The agent has worked this many characters before the switch starts. Claude Code 2.1.316 paints its
   *  box once, on its first frame, and every redraw after it changes only the rows that differ, so a replay
   *  of the last 32 KB holds no box after a minute of work. */
  worked?: number
}

/** The conversation id a later exit of agy names: a new, empty one, never the first. */
export const THROWAWAY = '7d7d7d7d-0000-4000-8000-000000000000'

const BOX_FOOTER: Record<Agent, string> = {
  claude: '  ⏵⏵ bypass permissions on (shift+tab to cycle)',
  codex: '  gpt-5.6-sol medium · ~/repo',
  agy: '? for shortcuts                                          Gemini 4 Argon · medium',
}

export class FakeTerminal {
  out = ''
  clock = 0
  writes: string[] = []
  /** What the agent's box took as a prompt: anything entered in it but its exit command. */
  sentPrompts: string[] = []
  /** What the shell ran. */
  ran: string[] = []
  /** A Ctrl+D reached an empty bash line: the terminal would have closed. */
  closed = false
  mode: 'agent' | 'shell'
  /** The agent's screen now: 'idle' with the box, or one of the states that hold it. */
  agentState: Start | 'sign-in' | 'asks' | 'loading' | 'sandbox' | 'resume-size'
  box = ''
  line = ''
  relaunches = 0
  /** agy: signed out, by /logout, until the user signs in (completeSignIn). */
  signedOut = false
  /** How many times the agent exited. */
  exits = 0
  /** When the agent's process is gone (the clock), and how often the OS was asked. */
  goneAt = 0
  osAsked = 0
  /** The clock at each write, in step with writes. */
  writeClocks: number[] = []
  /** The last write the user (anything but the switch) made, and where the output ended then: what main records (shellLine.ts). */
  userWrite: { at: number; enter: boolean } | null = null
  /** Output on its way (exitOutputLateMs): it reaches `out` once the clock passes `at`. */
  late: { at: number; text: string; mode?: 'agent' | 'shell' } | null = null
  /** Redraws of the agent's screen on their way (the 'flicker' relaunch): at `at`, it shows `state`. */
  redraws: Array<{ at: number; state: 'idle' | 'loading' }> = []
  /** shellCharMs: what the shell has read of the typed line and not drawn yet, and when it will
   *  have read it all. */
  slowEcho: { at: number; text: string } | null = null
  shellFreeAt = 0
  /** How many characters the slow shell has been given. */
  read = 0
  /** The account agy's header shows. */
  email: string
  /** The rows last drawn once the agent paints in place ('worked'): a redraw sends the ones that changed. */
  private drawnRows: string[] | null = null
  constructor(public s: TermScript) {
    this.email = s.email ?? 'home.user@example.test'
    this.mode = s.start === 'gone-hint' || s.start === 'gone-quiet' ? 'shell' : 'agent'
    this.agentState = s.start
    this.out = this.prompt() + this.launchLine() + '\r\n' + this.accepted()
    this.launchedAt = this.prompt().length
    // The launch line was typed at the prompt and entered: its Enter is the last write main recorded, where its echo ended.
    this.userWrite = { at: this.launchedAt + this.launchLine().length, enter: true }
    if (this.mode === 'shell') this.goneAt = s.teardownMs ?? 0
    if (s.start === 'gone-hint' || s.start === 'gone-quiet') {
      this.out += this.frame()
      this.agentState = 'idle'
      this.out += s.start === 'gone-hint' ? this.hint() : '\r\n'
      this.out += this.prompt()
    } else if (s.start !== 'blank') {
      this.out += this.frame()
      if (s.worked) {
        this.drawnRows = this.rows()
        this.out += this.work(s.worked)
      }
    } else this.out += 'loading…'
  }

  /** At least `chars` characters of a turn at work, in place: a spinner row updated, and cleared at the end. */
  private work(chars: number): string {
    let out = ''
    for (let n = 1; out.length < chars; n++) out += `${E}[2;1H${E}[38;2;255;107;128m✻${E}[1CThinking…${E}[1C(${n}s${E}[1C·${E}[1Ctokens${E}[1C${n * 37})${E}[K`
    return out + `${E}[2;1H${E}[K`
  }

  /** What this terminal's own shell prints as it takes a line (HOLD-C R6): its accepted mark, where its integration has the hook (not
   *  cmd's, and not a nested shell's, which was given no nonce). */
  accepted(): string {
    const nested = this.s.nestedReport !== undefined && this.mode === 'shell' && this.exits > 0
    return this.s.marks !== false && this.s.hooked !== false && this.s.family !== 'cmd' && this.s.reports !== false && !nested ? ACCEPT_MARK : ''
  }

  /** Where the launch line was typed, and the line: what main records as the agent's start. */
  launchedAt: number

  launchLine(): string {
    return this.s.launch ?? { claude: `claude --model opus --session-id ${ID}`, codex: 'codex -m gpt-5.6-sol', agy: 'agy' }[this.s.agent]
  }

  prompt(asked?: Family): string {
    // A shell started inside the terminal's own answers every prompt after the agent's exit, not only the first.
    const family = asked ?? (this.s.nestedReport && this.mode === 'shell' ? this.s.nestedReport : this.s.family)
    const only = this.s.reportsOnly && !asked && family === this.s.family ? this.s.reportsOnly : undefined
    const reports = this.s.reports !== false && !only
    // A prompt that also writes the other family's report: Windows Terminal's cwd marker from a bash prompt, OSC 7 from PowerShell's.
    const alsoFamily = only ?? (reports && this.s.alsoReports && !asked && family === this.s.family ? this.s.alsoReports : undefined)
    const also = alsoFamily ? (alsoFamily === 'posix' ? `${E}]7;file://host/c/repo\x07` : `${E}]9;9;C:\\repo\x07`) : ''
    // The verified mark: only this terminal's own shell prints it (a nested one was never given the nonce), at the end of its prompt
    // (shellIntegration.ts, HOLD-C R5). cmd prints none that counts (R7 H7-3): it was given no nonce.
    // A theme that writes only another family's report (reportsOnly) leaves Termpolis's own hook, which prints the mark, in place.
    const own = (reports || only) && !asked && family === this.s.family && this.s.marks !== false && family !== 'cmd'
    const hooked = this.s.hooked !== false
    const mark = !own ? '' : hooked ? HOOKED_MARK : PROMPT_MARK
    if (family === 'posix') return `${reports ? `${E}]7;file://host/c/repo\x07` : ''}${also}me@host MINGW64 /c/repo\r\n$ ${mark}`
    if (family === 'powershell') return `${reports ? `${E}]9;9;C:\\repo\x07` : ''}${also}PS C:\\repo> ${mark}`
    return `${reports ? `${E}]9;9;C:\\repo\x07` : ''}${also}C:\\repo>${mark}`
  }

  private rows(): string[] {
    const a = this.s.agent
    const st = this.agentState
    if (st === 'sign-in') return a === 'codex' ? ['  Sign in with ChatGPT to use Codex', '', '› 1. Sign in with ChatGPT', '  2. Provide your own API key', '', '  Press enter to continue'] : ['  Select login method:', '', '  ❯ 1. Claude account with subscription', '    2. Anthropic Console account', '', '  Enter to confirm · Esc to cancel']
    if (st === 'sign-in' && a === 'agy') return ['Welcome back! You are currently not signed in.', '', 'Select login method:', '', '> Continue with Google', '  Other sign-in options', '', '↑/↓ Navigate · enter Confirm']
    // Claude Code 2.1.316's dialog for a resumed session that is old and large ("Resume from summary (recommended)"), as it draws it.
    if (st === 'resume-size') return ['  This session is 12 days old and 91.2k tokens.', '', '  Resuming the full session will consume a substantial portion of your usage limits. We recommend resuming from a summary.', '', '  ❯ 1. Resume from summary (recommended)', '    2. Resume full session as-is', "    3. Don't ask me again", '', '  Enter to confirm · Esc to cancel']
    if (st === 'asks') return ['  WARNING: Claude Code running in Bypass Permissions mode', '', '  ❯ 1. No, exit', '    2. Yes, I accept', '', '  Enter to confirm · Esc to cancel']
    // Claude Code's permission dialog and its rate-limit menu, laid out as the real captures show
    // them (tests/fixtures/agentScreensInput.json rateLimitMenu): under a rule, the box gone.
    if (st === 'question') return ['● I will edit the file.', '', RULE, ' Edit file', ' app.ts', ' Do you want to make this edit to app.ts?', ' ❯ 1. Yes', '   2. Yes, allow all edits during this session (shift+tab)', '   3. No, and tell Claude what to do differently (esc)', '']
    if (st === 'menu') {
      if (a === 'codex') return ['  Approaching rate limits', '  Switch to gpt-5.6-luna for lower credit usage?', '', '› 1. Switch to gpt-5.6-luna   Uses fewer credits for upcoming turns.', '  2. Keep current model', '', '  Press enter to confirm or esc to go back']
      return ['❯ hi', '  ⎿ \u00a0You\'ve hit your session limit · resets 3pm (America/New_York)', '', '❯ /rate-limit-options', '', RULE, '  What do you want to do?', '', '  ❯ 1. Stop and wait for limit to reset', '    2. Add funds to continue with usage credits', '', '  Enter to confirm · Esc to cancel']
    }
    // Codex's Windows set-up question on a home it never ran in, as the real 0.164 drew it before its keys row.
    if (st === 'sandbox') return ['  >_ OpenAI Codex (v0.164.0)', '     ~\\repo', '  Set up the Codex agent sandbox to protect your files and control network access. Learn more', '  <https://developers.openai.com/codex/windows>', '› 1. Set up default sandbox (requires Administrator permissions)', '  2. Use non-admin sandbox (higher risk if prompt injected)', '  3. Quit', '', '  enter select · esc back']
    if (st === 'loading') return ['  >_ OpenAI Codex (v0.164.0)', '     ~\\repo', '  Resuming session…', '› Ask Codex to do anything']
    // What a resumed conversation drew above its box (its history, which can end at the CLI's own error).
    const history = this.relaunches > 0 && this.s.history ? [...this.s.history, ''] : null
    const above = st === 'busy'
      ? [...(history ?? []), ...(a === 'codex' ? ['• Working (12s • esc to interrupt)', ''] : a === 'agy' ? ['⡿ Generating... (esc to cancel)', ''] : ['✻ Thinking… (2s · esc to interrupt)', ''])]
      : st === 'waiting' ? ['✻ Usage limit reached · continuing automatically at 3pm · esc to cancel', '']
      : history ?? (this.s.quoteHint ? ['● When it exits it prints:', '', 'Resume this session with:', `claude --resume ${this.s.id ?? ID}`, ''] : ['● Done.', ''])
    if (a === 'codex') {
      const composer = `› ${this.box || 'Ask Codex to do anything'}`
      const popup = this.box.startsWith('/') ? ['  /quit   exit Codex'] : []
      // 0.164 settled: the status line, then the hint row with a warning on its right. Before: the hint row alone.
      const footer = this.s.codexStatus ? [BOX_FOOTER.codex, `  ? for shortcuts${' '.repeat(38)}⚠ 1 warning · f2 to view`] : [BOX_FOOTER.codex]
      return ['• Ready.', '', ...above, composer, ...popup, '', ...footer]
    }
    const glyph = a === 'claude' ? '❯' : '>'
    const header = a === 'agy' ? ['      ▄▀▀▄        Antigravity CLI 1.4.3', `     ▀▀▀▀▀▀       ${this.email} (Google AI Pro)`, ''] : []
    // A rule is as wide as the pane (a narrow one would wrap an 80-column rule into rows of its own).
    const rule = this.s.cols ? '─'.repeat(this.s.cols) : RULE
    return [...header, ...above, rule, `${glyph} ${this.box}`, rule, this.s.footer ?? BOX_FOOTER[a]]
  }

  /** Claude Code's "No conversation found" line, drawn as the script says. */
  private notFoundLine(id: string): string {
    const words = ['No', 'conversation', 'found', 'with', 'session', 'ID:', id]
    if (this.s.cursorForward === 'absolute') {
      let col = 1
      return words.map((w) => { const at = col; col += w.length + 1; return `${E}[${at}G${w}` }).join('')
    }
    return this.s.cursorForward ? words.join(`${E}[1C`) : words.join(' ')
  }

  /** The agent's screen, as ConPTY paints it: cleared, then each row at its place. */
  frame(): string {
    return `${E}[H${E}[2J` + this.rows().map((r, i) => `${E}[${i + 1};1H${r}`).join('')
  }

  hint(): string {
    const id = this.exits > 1 ? THROWAWAY : this.s.id ?? ID
    if (this.s.agent === 'claude') {
      const flags = this.s.hintFlags ? ` ${this.s.hintFlags}` : ''
      const cmd = this.s.worktree ? `claude --worktree "${this.s.worktree}"${flags} --resume ${id}` : `claude${flags} --resume ${id}`
      return `\r\n${E}[2m\r\nResume this session with:\r\n${cmd}\r\n${E}[22m`
    }
    if (this.s.agent === 'codex') {
      if (this.s.codexHint === 'session-only') return `\r\n› Shutting down...\r\nSession ID: ${id}\r\n`
      if (this.s.codexHint === 'one-row') return `\r\nTo continue this session, run codex resume ${id}\r\n`
      return `\r\nTo continue this session, run:\r\ncodex resume ${id}\r\n`
    }
    return `\r\nResume with -c (or command below):\r\nagy --conversation=${id}\r\n`
  }

  private redraw(): void {
    if (!this.drawnRows) {
      this.out += this.frame()
      return
    }
    // Painted in place: only the rows that differ are sent, each at its place.
    const rows = this.rows()
    for (let i = 0; i < Math.max(rows.length, this.drawnRows.length); i++) {
      if (rows[i] !== this.drawnRows[i]) this.out += `${E}[${i + 1};1H${E}[2K${rows[i] ?? ''}`
    }
    // The cursor is parked after the last row, where a whole frame leaves it: what the agent prints as it
    // exits goes under its box.
    this.out += `${E}[${rows.length};${rows[rows.length - 1].length + 1}H`
    this.drawnRows = rows
  }

  private exitAgent(): void {
    this.exits++
    this.mode = 'shell'
    // The next agent paints a whole frame of its own.
    this.drawnRows = null
    const hint = this.s.exit === 'no-hint' ? '\r\n' : this.hint()
    const prompt = this.prompt()
    if (this.s.teardownMs) {
      this.goneAt = this.clock + this.s.teardownMs
      if (this.s.hintAfterTeardown) this.late = { at: this.goneAt, text: hint + prompt }
      else {
        this.out += hint
        this.late = { at: this.goneAt, text: prompt }
      }
      return
    }
    if (this.s.shellAnswerLateMs && this.s.family === 'posix') {
      this.out += hint
      this.late = { at: this.clock + this.s.shellAnswerLateMs, text: prompt }
      return
    }
    if (this.s.promptMarkLateMs && this.s.family === 'posix') {
      const drawnAt = prompt.indexOf('me@host')
      this.out += hint + prompt.slice(0, drawnAt)
      this.late = { at: this.clock + this.s.promptMarkLateMs, text: prompt.slice(drawnAt) }
      return
    }
    const said = hint + prompt
    if (this.s.exitOutputLateMs) this.late = { at: this.clock + this.s.exitOutputLateMs, text: said }
    else this.out += said
  }

  private runLine(line: string): void {
    this.ran.push(line)
    if (!line.trim()) {
      const p = this.prompt()
      const drawnAt = p.indexOf('me@host')
      if (this.s.promptMarkLateMs && this.s.family === 'posix' && drawnAt > 0) {
        // The same late prompt after an Enter (the sacrificial one): the directory report now, the prompt and its mark later.
        this.out += p.slice(0, drawnAt)
        this.late = { at: this.clock + this.s.promptMarkLateMs, text: p.slice(drawnAt) }
      } else this.out += p
      return
    }
    if (!/\b(claude|codex|agy)\b/.test(line)) {
      this.out += `bash: ${line.split(' ')[0]}: command not found\r\n${this.prompt()}`
      return
    }
    if (line === 'agy') {
      // A new agy, as the guided switch starts one to sign out: its sign-in screen when signed out.
      if (this.s.agyHangs) return
      this.mode = 'agent'
      this.box = ''
      this.agentState = this.signedOut ? 'sign-in' : 'idle'
      this.redraw()
      return
    }
    const list = this.s.relaunch ?? ['box']
    const what = list[Math.min(this.relaunches, list.length - 1)]
    this.relaunches++
    if (this.s.deadAfterRelaunches !== undefined && this.relaunches >= this.s.deadAfterRelaunches) this.s.shellDead = true
    const id = this.s.id ?? ID
    if (what === 'nothing') return
    if (what === 'loading-then-not-found' || what === 'box-then-not-found' || what === 'flicker-then-not-found') {
      // The composer is up at once (under "Resuming session…", or alone); the CLI finds the session isn't there later.
      this.mode = 'agent'
      this.box = ''
      this.agentState = what === 'loading-then-not-found' ? 'loading' : 'idle'
      this.redraw()
      // 'flicker': the loading row comes and goes while it looks (1 s in, gone again at 3 s).
      if (what === 'flicker-then-not-found') this.redraws = [{ at: this.clock + 1000, state: 'loading' }, { at: this.clock + 3000, state: 'idle' }]
      this.late = { at: this.clock + (this.s.resumeErrorMs ?? 2300), mode: 'shell', text: `\r\nERROR: No saved session found with ID ${id}. Run \`codex resume\` without an ID to choose from existing sessions.\r\n${this.prompt()}` }
      return
    }
    if (what === 'not-found') {
      if (this.s.agent === 'claude') this.out += `${this.notFoundLine(id)}\r\n${this.prompt()}`
      else if (this.s.agent === 'codex') this.out += `ERROR: No saved session found with ID ${id}. Run \`codex resume\` without an ID to choose from existing sessions.\r\n${this.prompt()}`
      else {
        this.out += `Conversation ${id} not found, ignoring --conversation flag\r\n`
        this.mode = 'agent'
        this.agentState = 'idle'
        this.box = ''
        this.redraw()
      }
      return
    }
    this.mode = 'agent'
    this.box = ''
    this.agentState = what === 'sign-in' ? 'sign-in' : what === 'asks' ? 'asks' : what === 'resume-size' ? 'resume-size' : what === 'sandbox-menu' ? 'sandbox' : 'idle'
    this.redraw()
  }

  /** What the switch typed, as each program takes it. */
  type(data: string): void {
    this.writes.push(data)
    this.writeClocks.push(this.clock)
    for (let i = 0; i < data.length; i++) {
      const c = data[i]
      if (this.mode === 'shell') {
        // The shell isn't reading while the agent's process is still going: the keys are lost.
        if (this.s.shellDead || this.clock < this.goneAt + (this.s.shellLateMs ?? 0)) continue
        if (c === '\r') {
          this.flushSlowEcho()
          const line = this.line
          this.line = ''
          this.out += '\r\n' + this.accepted()
          this.runLine(line)
        } else if (c === '\u0015' || c === E) {
          // The slow shell reads the Ctrl+U after what came before it: nothing of that was drawn.
          this.slowEcho = null
          this.line = ''
          this.out += `\r${E}[K${this.prompt().split('\r\n').pop()}`
        } else if (c === '\u0004') {
          if (this.s.family === 'posix' && this.line === '') this.closed = true
        } else if (c === '\x7f') {
          // Backspace: the character before the cursor goes, from the line and from what a slow shell has read and not drawn.
          if (this.line !== '') {
            this.line = this.line.slice(0, -1)
            if (this.slowEcho) this.slowEcho = { ...this.slowEcho, text: this.slowEcho.text.slice(0, -1) }
            else this.out += '\b \b'
          }
        } else if (c >= ' ') {
          this.line += c
          if (this.s.shellCharMs) {
            this.read++
            // A stalled shell reads on and draws none of it.
            if (this.s.shellStallsAfter === undefined || this.read <= this.s.shellStallsAfter) {
              this.shellFreeAt = Math.max(this.shellFreeAt, this.clock) + this.s.shellCharMs
              this.slowEcho = { at: this.shellFreeAt, text: (this.slowEcho?.text ?? '') + c }
            }
          } else this.out += c
        }
        continue
      }
      // The agent's TUI.
      if (c === E) {
        if (this.agentState === 'menu' || this.agentState === 'waiting') {
          if (this.s.escCloses !== false) this.agentState = 'idle'
        } else if (this.agentState === 'busy' && this.s.escStops) this.agentState = 'idle'
        this.redraw()
      } else if (c === '\u0015') {
        if (!this.s.clearFails) this.box = ''
        this.redraw()
      } else if (c === '\r') {
        const exitCmd = this.s.agent === 'codex' ? '/quit' : '/exit'
        if (this.box === exitCmd && this.s.exit !== 'ignore') this.exitAgent()
        else if (this.s.agent === 'agy' && (this.box === '/logout' || this.box === '/login')) {
          // agy's own commands: /logout signs this computer's agy out (and shows its sign-in, or its
          // box again); /login shows its sign-in.
          const cmd = this.box
          this.box = ''
          if (cmd === '/logout') this.signedOut = true
          this.agentState = cmd === '/logout' && this.s.logout === 'box' ? 'idle' : 'sign-in'
          this.redraw()
        } else {
          if (this.box) this.sentPrompts.push(this.box)
          if (this.box && this.s.busyAfterPrompt) this.agentState = 'busy'
          this.box = ''
          this.redraw()
        }
      } else if (c === '\u0003' || c === '\u0004') {
        // Recorded in writes; the switch never sends either.
      } else if (c === '\x7f') {
        // Backspace in the agent's box takes the character before the cursor, and does nothing to a turn at work or a dialog.
        if (this.s.exit !== 'no-echo' && this.agentState !== 'menu' && this.agentState !== 'question' && this.box !== '') {
          this.box = this.box.slice(0, -1)
          this.redraw()
        }
      } else if (c >= ' ' && this.s.exit !== 'no-echo' && this.agentState !== 'menu' && this.agentState !== 'question') {
        this.box += c
        this.redraw()
      }
    }
  }

  /** Keys the user types (not the switch): they go where the switch's would, and main records them as the last write (shellLine.ts). */
  userTypes(data: string): void {
    const enter = writeEnds(data)
    if (enter !== null) this.userWrite = { at: this.out.length, enter }
    const n = this.writes.length
    this.type(data.replace(/\x1b\[[IO]/g, ''))
    this.writes.length = n
    this.writeClocks.length = n
  }

  /** The slow shell has read the typed line: it draws it. */
  private flushSlowEcho(): void {
    if (this.slowEcho) this.out += this.slowEcho.text
    this.slowEcho = null
  }

  /** The user signs in, in agy's sign-in screen: agy says so and shows its box, under the account. */
  completeSignIn(email = this.email): void {
    this.signedOut = false
    this.email = email
    this.out += '\r\nAuthentication successful!\r\n'
    this.agentState = 'idle'
    this.redraw()
  }

  /** What the OS says: only the shell is left in the terminal, once the agent's process is gone. */
  private alone(): boolean | null {
    this.osAsked++
    if (this.s.os === 'blind') return null
    if (this.s.os === 'flaky' && this.osAsked % 3 === 0) return null
    return this.mode === 'shell' && this.clock >= this.goneAt
  }

  /** Who holds the terminal's input, as the OS tells it (shellAlone.ts inputHolder): the shell once the agent's process is gone; else,
   *  on macOS and Linux (`foreground`), the agent as the foreground group's leader, the shell's child; on Windows, a process on the
   *  console beside the shell's own. Each ask counts in osAsked with shellAlone's. The agent's pid is AGENT_PID. */
  holder(): InputHolder | null {
    if (this.alone() === null) return null
    if (this.mode === 'shell' && this.clock >= this.goneAt) return { shell: true, ...(this.s.foreground ? {} : { pids: [100] }) }
    return this.s.foreground
      ? agentInForeground(this.s.agent)
      : { shell: false, pids: [SHELL_PID, AGENT_PID], own: 1 }
  }

  /** The claims proven to be the agent's here (agentProof.ts, HOLD-C R7 H7-5, R8 H8-3): its MCP server's announce, unless the script
   *  says it has none (`proof: false`), and whatever a launch proved since. */
  proofs: AgentClaim[] = []

  /** The state of the shell's verified marks, as the filter keeps it (shellIntegration.ts PromptState). */
  promptState(): PromptState {
    return promptStateOf(this.out)
  }

  io(): SwitchWiring {
    const retained = (): string => (this.s.main ? this.out.slice(-MAX_TERMINAL_BUFFER_CHARS) : this.out)
    const size = (): { cols: number; rows: number } => ({ cols: this.s.cols ?? 80, rows: this.s.rows ?? 24 })
    return {
      output: () => (this.out ? { raw: retained(), end: this.out.length } : null),
      outputFrom: (_id, from) => (this.s.main ? this.out.slice(Math.max(from, this.out.length - MAX_TERMINAL_BUFFER_CHARS)) : this.out.slice(from)),
      end: () => this.out.length,
      size,
      ...(this.s.main === 'kept' ? { screen: () => { const screen = screenOf(this.out, size()); return { lines: screen.lines(), title: screen.title } } } : {}),
      write: (_id, data) => this.type(data),
      ...(this.s.lastWrite === 'none' ? {} : { lastWrite: () => (this.s.lastWrite === 'never' ? null : this.userWrite) }),
      sleep: async (ms) => {
        this.clock += ms
        for (const r of this.redraws.filter((x) => x.at <= this.clock)) {
          this.agentState = r.state
          this.redraw()
        }
        this.redraws = this.redraws.filter((x) => x.at > this.clock)
        if (this.late && this.late.at <= this.clock) {
          this.out += this.late.text
          if (this.late.mode) this.mode = this.late.mode
          this.late = null
        }
        if (this.slowEcho && this.slowEcho.at <= this.clock) this.flushSlowEcho()
      },
      now: () => this.clock,
      ...(this.s.foreground ? { atShell: () => this.mode === 'shell' } : {}),
      ...(this.s.os !== 'none' ? { shellAlone: async () => this.alone(), inputHolder: async () => this.holder() } : {}),
      ...(this.s.marks !== false ? { promptState: () => this.promptState() } : {}),
      shell: () => (this.s.family === 'cmd' ? 'cmd' : this.s.family === 'powershell' ? 'powershell' : 'bash'),
      agentProof: () => proofViewOf(this.s.proof === false ? this.proofs : [AGENT_CLAIM, ...this.proofs]),
      noteLaunch: (_id, h) => {
        const row = h.shell ? undefined : h.rows?.find((r) => r.pid === h.leader)
        if (row) this.proofs.push({ pid: row.pid, start: row.start })
      },
    }
  }
}

/** The agent's pid, as the OS shows it holding the input and its MCP server reports it (H7-5). */
export const AGENT_PID = 4242
/** The terminal's shell's pid, as the OS shows it (on Windows, the shell alone on its console: the baseline, H8-7). */
export const SHELL_PID = 100
/** When the agent started, as ps lstart shows it (H8-3 (b)). */
export const AGENT_START = 'Sun Nov 29 10:04:05 2026'

/** The OS's rows for a shell and the agent it started, the agent leading the foreground group (macOS and Linux, H8-1). */
export function agentRows(comm = 'node', pid = AGENT_PID, start = AGENT_START): PsRow[] {
  return [
    { pid: SHELL_PID, ppid: 1, pgid: SHELL_PID, tpgid: pid, start: 'Sun Nov 29 09:00:00 2026', comm: 'bash' },
    { pid, ppid: SHELL_PID, pgid: pid, tpgid: pid, start, comm },
  ]
}

/** The OS's answer with the agent in the foreground (macOS and Linux): the group's leader, the shell's child, with its rows. */
export function agentInForeground(comm = 'node'): InputHolder {
  return { shell: false, leader: AGENT_PID, comm, child: true, group: [AGENT_PID], fg: AGENT_PID, rows: agentRows(comm) }
}

/** The agent's announce, as main keeps it (agentProof.ts AgentClaim): its start time for macOS and Linux, the console as it found it
 *  for Windows. */
export const AGENT_CLAIM: AgentClaim = { pid: AGENT_PID, start: AGENT_START, snapshot: [SHELL_PID, AGENT_PID] }

/** What the gate weighs answers against (agentProof.ts ProofView): `claims`, and the shell alone on its console as the baseline. */
export function proofViewOf(claims: AgentClaim[], baseline: number[] | null = [SHELL_PID]): ProofView {
  return { claims, baseline }
}

/** The state of the verified marks in `raw`, as the filter keeps it (shellIntegration.ts PromptState): how many, whether an accepted
 *  mark followed the latest (HOLD-C R6: never a line feed), and what the latest says. */
/** The last write main records for a probe's terminal (shellLine.ts, 1.63.4): the user's launch line, its Enter at the end of the
 *  first agent command line in the output the probe starts with (as FakeTerminal records the launch line's); null where that output
 *  holds none (nothing has written to the terminal). The switch's own keys are never recorded, as main records none of them. */
export function launchWriteOf(initial: string): { at: number; enter: boolean } | null {
  const m = /\b(?:claude|codex|agy)\b[^\r\n\x1b]*\r/.exec(initial)
  return m ? { at: m.index + m[0].length, enter: true } : null
}

export function promptStateOf(raw: string): PromptState {
  const m = lastPromptMark(raw)
  if (!m) return { marks: 0, entered: false, hooked: false, continuation: false }
  const from = m.at + m.len
  return { marks: raw.split(PROMPT_MARK_HEAD).length - 1, entered: acceptedAfter(raw, from), hooked: m.hooked, continuation: continuationAfter(raw, from) }
}

/** The OS's answer as inputHolder gives it (shellAlone.ts), from a shellAlone-style word: true the shell alone, false a program (the
 *  foreground group's leader, the shell's child, under the name a script's interpreter runs as, which names any agent), null none. */
export function holderOf(alone: boolean | null): InputHolder | null {
  return alone === null ? null : alone ? { shell: true } : agentInForeground()
}

/** The IO a switch is given (accountsIpc.ts arms main's the same way): its writer only the gate can reach (HOLD-C R5 H5-5). An IO
 *  without a writer is given as it is. */
export function arm<T extends object>(io: T): SwitchIO {
  return (typeof (io as { write?: unknown }).write === 'function' ? armSwitchIO(io as unknown as SwitchWiring) : io) as unknown as SwitchIO
}

/** Every key the switch sent, as one string. */
export const keys = (t: FakeTerminal): string => t.writes.join('')

/** A gate that lets every key through (switchGate.ts's shape): for the tests of how a line is typed and looked at, apart from what
 *  authorizes each key, which tests/electron/switchGate.test.ts covers. `left` is what its keys left typed, as the real gate's
 *  (H8-6: a take-back from the agent's box needs the box to hold exactly that); no prompt here empties it. */
export function openGate(io: SwitchWiring, id: string): SwitchGate {
  let wrote = 0
  let lastAt = io.end(id)
  let left = ''
  return {
    async write(_kind, data) {
      lastAt = io.end(id)
      io.write(id, data)
      wrote++
      left = nextDraft(left, data)
      return true
    },
    async proveLaunch() {},
    get wrote() { return wrote },
    get lastAt() { return lastAt },
    lastRefusal: null,
    typed: '',
    get left() { return left },
  }
}

/** typeAtPrompt through an open gate, with its old defaults (no deadline, the sacrificial Enter). `agentHadUntil`: where the switch
 *  typed the agent's exit, so the keys before it were the agent's (1.63.4's lineHeld; a tree without it takes no such argument). */
export function typeAt(io: SwitchWiring, id: string, family: ShellFamily, line: string, mark: number, until = Infinity, sacrifice = true, agentHadUntil?: number): Promise<Typed> {
  return typeAtPrompt(io, id, family, line, mark, until, sacrifice, openGate(io, id), {}, agentHadUntil)
}
