// Moving a running agent to another account in place (§7.2), main's side: it runs beside the
// terminals' buffers and types through the PTY itself. The design's rules, in the order they act:
//
//   R2  Exit keys go only to an agent live on screen, and none at all: the agent is exited with its
//       own command (EXIT_COMMAND), typed into its own box and entered only once the box shows it,
//       so no key is ever left over for the shell, where Ctrl+D closes a bash terminal.
//   R3  "Exited" is what the screen proves: the agent's exit hint as the last thing on it, with no
//       input box under it, or its shell's prompt report after the exit, with no box drawn since.
//       The account line is then typed WITHOUT Enter, and entered only once it shows on the shell's
//       last rows, outside every agent box: in a box, the agent never exited, and it is taken back
//       out; nowhere, nothing is entered.
//   R7  While it runs, the terminal's relaunch lock is held: main drops the renderer's keys for it,
//       and MCP's write_to_terminal and run_command (the phone's too) are refused, so nothing sits
//       on the shell's line for the Enter to run. All the same, nothing is typed at the prompt unless
//       its line is proven empty (lineHeld, 1.63.4): no line clear is ever typed. The lock is let go
//       on every outcome, and after LOCK_MS whatever happens.
//   R8  The session is resumed by its exact id: the one in the exit hint, or the one Termpolis
//       started a Claude Code session with. Never --continue or resume --last.
//   R25 A Claude Code transcript the target can't see is carried there first (accountCarry.ts).
//   OS  Where the OS can say whether only the shell is left in the terminal (shellAlone.ts), it has
//       the last word on the agent being gone, as it has in the model switch (modelRelaunch.ts), whose
//       live runs found Claude Code takes 4 to 11 s to hand the terminal back and that what is typed
//       meanwhile is lost. Both wait with the same clock (shared/agentExit.ts). Where it cannot say
//       (WSL, a shell it doesn't know), the screen's word stands, as it always did.
//
// Anything it can't confirm ends the switch with nothing more typed, and its outcome says so; the
// dialog asks the user, and runs it again with their answer (assumeExited, stopBusy, fresh).
//
// Every key goes out through one gate (switchGate.ts, HOLD-C R4): what the screen shows picks the step, and only a fresh word of the
// key's kind lets the key go, the OS's or the shell's own verified prompt mark, asked right before each write.
import { randomUUID } from 'crypto'
import { isBusyOnScreen, inputBoxRow, inputBoxRows, emptyInputBox, detectAgentStatus, stopKind, boxAtFoot, agentUiAtFoot } from '../shared/agentStatusDetector'
import type { ScreenSize } from '../shared/terminalScreen'
import {
  ASKS_USER, CLEAR_BOX_KEYS, CODEX_STARTING, EXIT_COMMAND, RELAUNCH_HELD, RESUME_NOT_FOUND, SIGN_IN_SCREEN, carryForSwitch, exitHintOf,
  NO_HOOK_WHY, PROMPT_REPORT, nestedShellReported, ownReport, relaunchCommand,
} from '../shared/accountSwitch'
import type { ExitHint, RelaunchHold, RelaunchSpec, SwitchOutcome, SwitchProgress, SwitchRequest } from '../shared/accountSwitch'
import { PROMPT_SETTLE_MS, aloneNow, waitForExit } from '../shared/agentExit'
import type { ExitWatch } from '../shared/agentExit'
import { ACCOUNT_AGENT_LABEL, accountEnv, accountLine, familyOf } from '../shared/agentAccounts'
import type { AccountAgent, AgentAccount, ShellFamily } from '../shared/agentAccounts'
import { drawn, promptLatest, promptsIn, sinceStarted } from './mcpServer'
import { afterMark, markFloor, markLatest, shellUnhooked, switchGate } from './switchGate'
import type { BoxGate, GateLease, RawWrite, Refusal, SwitchGate } from './switchGate'
import type { InputHolder } from './shellAlone'
import type { ProofView } from './agentProof'
import type { PromptState, ShellKind } from './shellIntegration'

/** A switch holds its terminal at most this long, whatever happens. A slow teardown of the agent
 *  (up to EXIT_CEILING_MS), the exit, the line and the 30 s the relaunch gets to come up add up to
 *  more than a minute in the worst case. */
export const LOCK_MS = 120_000
/** The model picker's hold, at most. Its relaunch (modelRelaunch.ts) waits for the agent to hand the
 *  terminal back for up to 30 s (Claude Code took 4 to 11 s to), settles, and may give a resume of "the
 *  latest" 8 s to fail before it starts a new session: about 45 s at the very most. A renderer that
 *  stops halfway leaves the terminal held no longer than this; one that finishes lets it go itself. */
export const MODEL_HOLD_MS = 60_000
/** How often the screen is looked at while waiting. */
export const POLL_MS = 250
/** How long an exit gets to show (§7.2 step 4). */
export const EXIT_CONFIRM_MS = 8000
/** How long a menu or a dialog gets to close after Esc (step 2). */
export const ESC_WAIT_MS = 2000
/** How long a turn gets to stop after Esc, when the user asked for that. */
export const STOP_WAIT_MS = 5000
/** How long a typed command or line gets to show (steps 3 and 8). */
export const ECHO_MS = 2000
/** A line typed at a shell goes in two parts: its first ECHO_PROBE_CHARS characters, then the rest
 *  once those showed. Git Bash on a ConPTY reads typed text one character at a time, 40 ms each on
 *  an idle laptop and 100 ms and more on a busy one, and draws a line only once it has read all of
 *  it (measured with a real one on node-pty: 140 characters took 5.5 s idle and over 12 s busy;
 *  PowerShell took 5 ms a character, cmd none). A flat 2 s typed an account line, took it back out
 *  and said it never started. How long the first part took says how long the rest will, and
 *  nothing is entered before all of the line shows. */
export const ECHO_PROBE_CHARS = 16
/** What each character of the first part may take before the shell is taken to be not reading at
 *  all, on top of ECHO_MS: a shell that echoes nothing costs this much once. */
export const ECHO_SLOW_CHAR_MS = 150
/** How long the shell gets to answer the sacrificial Enter: its prompt report, or quiet. */
export const PROMPT_WAIT_MS = 1500
/** The same where the terminal's own shell reports its prompts: its report says when the prompt is drawn, and silence
 *  does not (Git Bash with a git-aware PROMPT_COMMAND was silent for seconds while it built one, and read nothing typed
 *  meanwhile), so the report is waited for this long, and the keys typed anyway at the end of it (SW2-5). */
export const PROMPT_REPORT_WAIT_MS = 12_000
/** The most the first part of the account line gets to show in all, while the shell keeps printing (SW2-5). */
export const ECHO_MAX_MS = 30_000
/** How long after the Enter the relaunch gets to show what it did (step 10). */
export const OUTCOME_MS = 30_000
/** How long Codex's composer must stand on screen, with no "Resuming session…" row over it, before the
 *  relaunch counts as up: the real 0.164 draws its composer while it still looks for the session, and
 *  prints "No saved session found" and exits about 0.3 s later (SWITCH-R1 C2). */
export const CODEX_DWELL_MS = 2500

const ESC = '\u001b'

/** What the switch reads and writes a terminal with: main's buffers and PTYs (index.ts). */
export interface SwitchIO {
  /** The terminal's output main holds (its tail), and where its output ends now, counting what
   *  the buffer let go; null for a terminal with none. */
  output(terminalId: string): { raw: string; end: number } | null
  /** Its output from the absolute offset `from` on. */
  outputFrom(terminalId: string, from: number): string
  /** Where its output ends now (0 for a terminal with none). */
  end(terminalId: string): number
  size(terminalId: string): ScreenSize | null
  /** The screen main keeps for a terminal an agent runs in (terminalOutputBuffer.ts watchScreen), as its
   *  output has drawn it: the window above holds only the last 32 KB, and Claude Code paints its input box
   *  once, so a replay of the window has no box after a minute of work (F-R2-2). Null or absent where none
   *  is kept (an unwatched terminal, a test): the window is replayed then. */
  screen?(terminalId: string): { lines: string[]; title: string } | null
  /** Starts keeping that screen: the terminal's agent was just started (accountsIpc.ts records it). */
  watch?(terminalId: string): void
  /** Stops keeping it: the agent is seen gone, so nothing reads the screen and every chunk drawn on it is the main thread's time; the
   *  next recorded start keeps one again (SAFETY-R3-8). */
  unwatch?(terminalId: string): void
  // No write member: a switch types only through its gate, which alone holds the writer (switchGate.ts armSwitchIO, HOLD-C R5 H5-5).
  /** The last write anything but the switch made to the terminal's PTY, and where its output ended then (shellLine.ts); null where
   *  nothing has. Absent: nothing says what is on the shell's line, and the switch types nothing at its prompt (1.63.4). */
  lastWrite?(terminalId: string): { at: number; enter: boolean } | null
  sleep(ms: number): Promise<void>
  now(): number
  progress?(p: SwitchProgress): void
  /** macOS and Linux: whether the terminal's own shell is its PTY's foreground process again
   *  (terminalManager.ts); null, or absent, where that can't be told (Windows). The cheap read the
   *  usage-limit look polls (limitLook.ts); the OS's full answer below is asked only at the moments
   *  that need it, never on a timer (endpoint security reads a process query on a loop as discovery). */
  atShell?(terminalId: string): boolean | null
  /** Whether nothing runs in the terminal but its shell, as the OS tells (shellAlone.ts): true once
   *  the agent's process is gone, false while it runs, null where main can't tell. Absent: the
   *  screen alone decides. */
  shellAlone?(terminalId: string, fresh?: boolean): Promise<boolean | null>
  /** The OS's last answer above, if it was asked at `since` (epoch ms) or later; null otherwise (terminalManager.ts shellAloneSince).
   *  Never asks: what the usage-limit look reads on its timer (HOLD-C R1). Absent: no answer is kept. */
  aloneSince?(terminalId: string, since: number): boolean | null
  /** Which shells have printed a prompt report in this terminal, ever (terminalOutputBuffer.ts reportedFamilies), which
   *  the 32 KB window the reads above replay does not keep. Absent: the window is all there is to go on. */
  reported?(terminalId: string): { posix: boolean; windows: boolean }
  /** Whether the terminal printed the line of David's own wrapper (~/.claude/claude-run.sh) that says it starts Claude Code again on
   *  another profile, since this was last asked (terminalOutputBuffer.ts takeRestarted): the one sign that something moved the terminal's
   *  agent to another account without a line Termpolis typed (SW3-3). The answer is given up once. Absent: no such sign is read. */
  restarted?(terminalId: string): boolean
  /** Who holds the terminal's input, as the OS tells, asked now (terminalManager.ts terminalInputHolder, HOLD-C R5 H5-1W/U): what the
   *  gate authorizes each key on. Absent, or null: the OS can't tell, and nothing is typed. */
  inputHolder?(terminalId: string): Promise<InputHolder | null>
  /** The state of the terminal's verified prompt marks (terminalManager.ts terminalPromptState); null for a shell given no nonce. */
  promptState?(terminalId: string): PromptState | null
  /** Whether the terminal is a ConPTY one (Windows), whose output can bring a prompt's text after the prompt's mark, so no line feed
   *  after a mark says a line was entered: only an accepted mark, or cmd's settled screen, does (switchGate.ts promptRule, HOLD-C R6).
   *  Absent: no. */
  conpty?: boolean
  /** Where the gate writes why it refused a key (switchGate.ts Refusal, HOLD-C R6 H6-5): main's log. Absent: nowhere. */
  log?(line: string): void
  /** The kind of the terminal's own shell (terminalManager.ts terminalShellKind): cmd gets no key at all (HOLD-C R7 H7-3). Absent or
   *  null: not known. */
  shell?(terminalId: string): ShellKind | null
  /** The claims of who the agent in the terminal is, and the console's baseline (agentProof.ts proofView, HOLD-C R8 H8-1, H8-7): what
   *  an agent key needs both of its answers from the OS to name the same pid by (provenHolder). Absent: none, and no agent key goes out. */
  agentProof?(terminalId: string): ProofView
  /** The OS's answer that the switch's own launch brought (switchGate.ts proveLaunch, H8-2): its foreground group's leader is noted as
   *  the agent's on macOS and Linux (agentProof.ts launchClaim). Absent: nothing is noted. */
  noteLaunch?(terminalId: string, holder: InputHolder): void
}

/** What main wires a switch with: the IO and the writer, which accountsIpc.ts arms the IO with (switchGate.ts armSwitchIO). */
export type SwitchWiring = SwitchIO & { write: RawWrite }

/** Where a terminal's agent was started, and the line that started it (accountsIpc.ts). */
export interface AgentStartRecord {
  at: number
  commands: string[]
  /** The line was edited by the shell as it was typed, so `commands` name only the agent (limitLook.ts LiveStart.unsure). */
  unsure?: boolean
  /** The terminal's shell had reported a prompt when the line was entered (accountsIpc.ts setStart), or a look has seen its first
   *  prompt since (notePrompted): the first report since `shellFrom` is the shell back, not its first prompt still on its way
   *  (promptSince). */
  prompted?: true
  /** Where the shell's first prompt after the line, seen by a look, ended (notePrompted): what the exit's report is looked for
   *  after, once the line has scrolled out of the window. Absent: from `at`. */
  shellFrom?: number
  /** Typed while the agent before was never seen gone, in a terminal that can't show its exit (limitLook.ts noteEnteredLine): the
   *  line may have gone into that agent. The switch types nothing for it, and on the user's word carries nothing and resumes no
   *  conversation (HOLD-C R1). */
  overUnended?: true
  /** When a look first saw it running (limitLook.ts LiveStart.seenUpAt): the OS's "only the shell is left" counts as its exit only
   *  after this, or after the OS said it runs (HOLD-C R4 F4). */
  seenUpAt?: number
}

export interface SwitchContext {
  io: SwitchIO
  target: AgentAccount
  /** The terminal's agent: the target's. */
  agent: AccountAgent
  /** The account the terminal runs on now, as main knows it; undefined when it doesn't. */
  source?: AgentAccount
  /** Where the agent was started (main's own launch line), when main typed it. */
  start?: AgentStartRecord
  /** Claude Code: the session Termpolis started it with, which it resumes when no hint names one. */
  sessionId?: string
  /** Claude Code: whether a transcript of that id exists where the source can see it. */
  hasTranscript?: (id: string) => boolean
  /** Claude Code: makes the session resumable on the target (accountCarry.ts). */
  carry?: (id: string) => { carried: boolean; kept?: string }
  /** Variables the account line unsets besides the profile's (the proxy's, §5.2). */
  extraUnset?: string[]
  /** What the lock says to the conductor meanwhile: a swarm worker's restart is said as one (§9). */
  lockKind?: 'account' | 'worker'
  newSessionId: () => string
  /** What main records once the line ran: the terminal's account, start and session. Called by the gate alone, as the launch line's
   *  Enter goes out (switchGate.ts, H4-6). */
  record: (r: { accountId: string; start: AgentStartRecord; sessionId: string | null }) => void
}

// ── The lock ───────────────────────────────────────────────────────────────────────────

/** A Map that says when a hold is set or lifted: a terminal in the pty host takes typing straight from the renderer,
 *  so the host must be told of a hold to send what is typed under it through main (1.61.0, directTyping.ts). */
export class LockMap extends Map<string, Hold> {
  private listeners: Array<(id: string, hold: Hold | undefined) => void> = []
  onChange(cb: (id: string, hold: Hold | undefined) => void): void {
    this.listeners.push(cb)
  }
  private tell(id: string, hold: Hold | undefined): void {
    for (const l of [...this.listeners]) {
      try { l(id, hold) } catch (e) { console.error('[relaunch lock] listener threw:', e) }
    }
  }
  override set(id: string, hold: Hold): this {
    super.set(id, hold)
    this.tell(id, hold)
    return this
  }
  override delete(id: string): boolean {
    const had = super.delete(id)
    if (had) this.tell(id, undefined)
    return had
  }
  override clear(): void {
    const ids = [...this.keys()]
    super.clear()
    for (const id of ids) this.tell(id, undefined)
  }
}

/** The terminals held, by a switch (LOCK_MS at most) or the model picker (MODEL_HOLD_MS). */
export const locks = new LockMap()

/** What holds a terminal, until when: an account switch (a swarm worker's restart among them), which
 *  main types itself, or the model picker, whose own writes carry the key it was given (§7.5). */
export interface Hold {
  until: number
  kind: RelaunchHold
  key?: string
  /** The lease this hold is (takeLease): what its writer checks it still holds, right before each write (HOLD-C R5 H5-4). */
  owner?: symbol
}

/** A hold with no expiry of its own, let go by its holder (a switch, whose deadline ends it, H5-4). A finite number: the pty host is told
 *  of each hold (directTyping.ts), and JSON has no Infinity. */
export const HELD_UNTIL_RELEASED = 8.64e15

/** One writer's hold on a terminal (HOLD-C R5 H5-4): every main-side writer takes it, and checks it still holds it synchronously right
 *  before each write. A switch holds it from its start to its outcome; a prompt sent by submit_prompt or the phone, from its text to its
 *  Enter. `deadline` is the switch's, past which nothing is typed, and `wrote` counts what its gate wrote. */
export interface Lease extends GateLease {
  readonly id: string
  readonly owner: symbol
  readonly kind: RelaunchHold
}

/** The terminal's lease, or null while anything holds it. */
export function takeLease(id: string, kind: RelaunchHold, now: number = Date.now(), until: number = HELD_UNTIL_RELEASED, deadline: number = Number.POSITIVE_INFINITY): Lease | null {
  return relaunchLockReason(id, now) ? null : grantLease(id, kind, until, deadline)
}

/** The terminal's lease, for a caller that found nothing holding it in this same turn. */
function grantLease(id: string, kind: RelaunchHold, until: number, deadline: number): Lease {
  const owner = Symbol(kind)
  locks.set(id, { until, kind, owner })
  return { id, owner, kind, deadline, wrote: 0, held: () => holdsLease(id, owner) }
}

/** Whether `owner`'s hold on the terminal is still the one there, and live. */
export function holdsLease(id: string, owner: symbol, now: number = Date.now()): boolean {
  const hold = locks.get(id)
  return hold !== undefined && hold.owner === owner && hold.until > now
}

/** Lets a lease go: its own hold, and no other. */
export function releaseLease(lease: Lease): void {
  if (locks.get(lease.id)?.owner === lease.owner) locks.delete(lease.id)
}

/** Why nothing may be typed into the terminal now, or null. A write carrying the model picker's
 *  key is the picker's own, and passes. */
export function relaunchLockReason(terminalId: string, now: number = Date.now(), key?: string): string | null {
  const hold = locks.get(terminalId)
  if (hold === undefined) return null
  if (hold.until <= now) {
    locks.delete(terminalId)
    return null
  }
  return key && key === hold.key ? null : RELAUNCH_HELD[hold.kind]
}

/** The model picker's hold on a terminal while it relaunches the agent there (§7.5): the key its
 *  writes carry, or null while anything holds the terminal. */
export function holdForModel(terminalId: string, now: number = Date.now(), kind: 'model' | 'relay' = 'model'): string | null {
  if (relaunchLockReason(terminalId, now)) return null
  const key = randomUUID()
  // PHONE1645: the automatic fresh session holds the terminal the same way, with its own refusal words.
  locks.set(terminalId, { until: now + MODEL_HOLD_MS, kind, key })
  return key
}

/** Lets the model picker's hold go: its own, and no other. */
export function releaseModelHold(terminalId: string, key: string): void {
  if (locks.get(terminalId)?.key === key) locks.delete(terminalId)
}

/** Does `key` open the model picker's live hold on this terminal? What is typed under it is the
 *  picker's own relaunch (the writes of anything else are dropped meanwhile). */
export function holdsModelKey(terminalId: string, key: string | undefined, now: number = Date.now()): boolean {
  const hold = locks.get(terminalId)
  return !!key && hold !== undefined && (hold.kind === 'model' || hold.kind === 'relay') && hold.until > now && hold.key === key
}

export function _resetSwitchLocksForTest(): void {
  locks.clear()
}

// ── Reading the screen ─────────────────────────────────────────────────────────────────

export interface Look {
  lines: string[]
  title: string
  raw: string
  end: number
  /** The agent's input box row, or -1. */
  box: number
  /** The terminal's width in columns, when it is known: a row this wide may go on in the next. */
  cols?: number
  /** Its height in rows, when known: a line longer than that has scrolled its start off the top. */
  rows?: number
}

/** What a terminal with no output shows: nothing, and no box. */
const BLANK: Look = { lines: [], title: '', raw: '', end: 0, box: -1 }

/** `rows` without the blank ones at the foot, as drawn() cuts a replay's. */
function withoutBlankFoot(rows: readonly string[]): string[] {
  let end = rows.length
  while (end > 0 && rows[end - 1].trim() === '') end--
  return rows.slice(0, end)
}

export function look(io: SwitchIO, id: string): Look {
  const out = io.output(id)
  if (!out) return BLANK
  const size = io.size(id)
  // The kept screen is what the user sees; the window's replay is the same screen only while its box is
  // still in the last 32 KB. Its rows are cut at the last one drawn, as a replay's are (drawn).
  const live = io.screen?.(id)
  const { lines, title } = live ? { lines: withoutBlankFoot(live.lines), title: live.title } : drawn(out.raw, size)
  return { lines, title, raw: out.raw, end: out.end, box: inputBoxRow(lines), ...(size?.cols ? { cols: size.cols } : {}), ...(size?.rows ? { rows: size.rows } : {}) }
}

/** Where the absolute offset `at` falls in a look's text. */
export const indexOf = (l: Look, at: number): number => Math.max(0, l.raw.length - (l.end - at))

/** Letters and digits: how a typed text is matched on a screen, which wraps and colours it. */
const bare = (s: string): string => s.replace(/[^\p{L}\p{N}]/gu, '')

/** Escape sequences out, for the CLIs' own words in raw output. A cursor-forward stands for the spaces
 *  it moves over: Claude Code draws its "No conversation found with session ID" line with one for each
 *  space, so no space is in its bytes (SWITCH-R1 N1). */
export const plain = (s: string): string => s
  .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
  .replace(/\x1b\[(\d*)C/g, (_m, n: string) => ' '.repeat(Math.min(Number(n) || 1, 8)))
  .replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, '')
  .replace(/\x1b./g, '')

/** The first words of each CLI's exit hint, as it prints them when it exits. */
export const HINT_HEAD: Readonly<Record<AccountAgent, RegExp>> = {
  claude: /Resume this session with:/,
  codex: /To continue this session, run|Session ID:/,
  agy: /Resume with -c \(or command below\):/,
}

/** The exit hint at the screen's foot with no input box under it (R3): one quoted in an answer,
 *  or redrawn by ConPTY, has the agent's box under it. */
export function hintAtFoot(l: Look, agent: AccountAgent): ExitHint | null {
  // The rows as drawn; and, if they name no hint, with each full-width row joined to the one under it: a
  // pane narrower than the hint's command row wraps it, and the id (or the worktree) is cut in two.
  const drawnHint = exitHintOf(l.lines, agent)
  const joined = l.cols && (!drawnHint || drawnHint.id === null) ? exitHintOf(joinWrapped(l.lines, l.cols), agent) : null
  const hint = joined?.id ? joined : drawnHint ?? joined
  return hint && (l.box < 0 || l.box < hint.row) ? hint : null
}

/** `rows` with each row as wide as the terminal joined to the next, which it may go on in; the rows
 *  taken in stay as empty ones, so every row keeps its place. */
export function joinWrapped(rows: readonly string[], cols: number): string[] {
  const out = [...rows]
  for (let i = 0; i < rows.length - 1; i++) {
    let j = i
    while (j < rows.length - 1 && rows[j].length >= cols) {
      out[i] += rows[j + 1]
      out[j + 1] = ''
      j++
    }
    i = j
  }
  return out
}

/** The shell is back at its prompt since `at` (the agent's start, or the line typed to exit it), by its own word: a prompt it
 *  reported after `at`, something printed before that report since `at`, and no agent box drawn after it, nor the line shown at
 *  it (sinceStarted). Where the shell had reported no prompt when the line was entered (`prompted` unset, and none before `at`),
 *  its first report since is its first prompt, still on its way when the line was typed (a slow Git Bash, #106), and the agent
 *  runs after it: that one is no exit. Nor is a report with nothing printed before it since `at`: the shell's extra prompt before
 *  it echoed the line. The screen's timing (a quiet spell, a repaint, a second look) is never read (HOLD-C, 2026-11-28). */
export function promptSince(io: SwitchIO, id: string, l: Look, at: number, commands: readonly string[], prompted?: boolean): boolean {
  return reportedSince(l, at, prompted) && sinceStarted(l.raw, indexOf(l, at), false, io.size(id), commands).shell
}

/** The shell's own prompt report since `at`, with something printed before it (promptSince's word, without what is drawn after it):
 *  the shell has held the prompt since then. Whatever is drawn after that report (a prompt of the person's own drawn like a box, with
 *  a rule over and under its ❯) is no live agent's box to type /exit into (HOLD-C R2, Codex C2). */
function reportedSince(l: Look, at: number, prompted?: boolean): boolean {
  const from = indexOf(l, at)
  const since = l.raw.slice(from)
  const prompts = promptsIn(since)
  const own = prompted || l.raw.slice(0, from).search(PROMPT_REPORT) >= 0 ? prompts : prompts.slice(1)
  return own.length > 0 && plain(since.slice(0, own[own.length - 1])).trim() !== ''
}

/** The shell's prompt reported since the agent `start` records was started, after its line (reportedSince, and not the prompt the line
 *  was typed at, which shows the line after it), whatever is drawn after the report: the shell holds the prompt (HOLD-C R2, Codex C2). */
function reportedAfter(io: SwitchIO, id: string, l: Look, start: AgentStartRecord): boolean {
  const at = start.shellFrom ?? start.at
  return reportedSince(l, at, start.prompted) && sinceStarted(l.raw, indexOf(l, at), false, io.size(id), start.commands).reported
}

/** Keeps the shell's first prompt after a start as seen, the first look that sees it whole (its row entered): after a minute of the
 *  agent's output the line and that prompt scroll out of the 32 KB window, and the first report left in it is then the exit's. Where
 *  the shell had reported a prompt before the line, that is already so. A start no look saw it for stays as it is: nothing tells
 *  which report is the exit's, and none is read as one (HOLD-C R1). */
export function notePrompted(l: Look, start: AgentStartRecord): void {
  if (start.prompted || l.end - start.at > l.raw.length) return
  const from = indexOf(l, start.at)
  if (l.raw.slice(0, from).search(PROMPT_REPORT) >= 0) {
    start.prompted = true
    return
  }
  const since = l.raw.slice(from)
  const first = since.search(PROMPT_REPORT)
  const row = first < 0 ? -1 : since.indexOf('\n', first)
  if (row < 0) return
  start.prompted = true
  start.shellFrom = l.end - (since.length - row)
}

/** The shell back at its prompt since the agent `start` records was started (promptSince), its first prompt kept as seen. */
export function shellBackSince(io: SwitchIO, id: string, l: Look, start: AgentStartRecord): boolean {
  notePrompted(l, start)
  return promptSince(io, id, l, start.shellFrom ?? start.at, start.commands, start.prompted)
}

/** The shell's word that it is back: at its prompt since the agent's start (shellBackSince), and its own verified prompt mark since then
 *  the latest thing in the terminal, nothing an agent draws after it (switchGate.ts markLatest). A report without the mark (a nested
 *  shell's, an agent's) is no such word (HOLD-C R4, H4-3), and with no start recorded there is no "since": the mark may be the one the
 *  agent was started at. */
function shellSays(io: SwitchIO, id: string, l: Look, start: AgentStartRecord | undefined): boolean {
  return start !== undefined && shellBackSince(io, id, l, start) && markLatest(io, id, markFloor(io, id, start))
}

/** The agent seen running, so the OS's "only the shell is left" is its exit: a look saw it after its start, or the OS said it runs in
 *  this switch (HOLD-C R4 F4). */
const seenRunning = (start: AgentStartRecord | undefined, memo: OsMemo): boolean => start?.seenUpAt !== undefined || memo.known

/** The agent's own dialog, menu, busy line or input box at the screen's foot (agentUiAtFoot): a veto only. */
export function agentAtFoot(l: Look, agent: AccountAgent): boolean {
  return agentUiAtFoot(l.lines, ACCOUNT_AGENT_LABEL[agent], l.title, l.cols)
}

/** Claude Code waiting out its limit, the user's choice on its menu, on its status line over the
 *  box: Esc stops the wait. */
const WAITING_OUT = /continuing automatically at.*\besc to cancel\b/
/** How many of the screen's last rows hold the box, its status line and its footer. */
const STATUS_ROWS = 8

export type Liveness = { state: 'live' } | { state: 'gone'; hint: ExitHint | null } | { state: 'unknown'; os?: true }

/** Is the agent live on screen (R2)? Gone only on the shell's own word: its prompt reported since the agent was started, the latest
 *  thing in the terminal (shellSays), or (macOS and Linux) the shell in the PTY's foreground; the exit hint at the foot then names the
 *  session. The hint alone is no exit: an agent that printed one and stayed, or a quoted one, shows it too (HOLD-C). Live: its box, a
 *  menu, a dialog or a busy line at the screen's foot, with no shell row under it (agentAtFoot; Opus R3-2). Neither: unknown. Live is
 *  the screen's word only, which authorizes no key: livenessNow asks the OS (H3-1). */
export function liveness(io: SwitchIO, id: string, agent: AccountAgent, start: AgentStartRecord | undefined): Liveness {
  const l = look(io, id)
  // The last frame an agent left, box and all, stays on screen above the shell's prompt.
  const hint = hintAtFoot(l, agent)
  if (shellSays(io, id, l, start) || io.atShell?.(id) === true) return { state: 'gone', hint }
  // A hint under the agent's box is what an exit prints, but no word from the shell that the agent is gone: nothing is typed.
  if (hint) return { state: 'unknown' }
  // The shell reported its prompt since the agent's start, and what it shows since is not the shell back: the shell holds the prompt,
  // so nothing is typed, and never /exit (HOLD-C R2, Codex C2).
  if (start && reportedAfter(io, id, l, start)) return { state: 'unknown' }
  // A box with the shell's prompt under it is the last frame an exited agent left there, its menu or busy line too: no live agent's.
  if (l.box >= 0 && !boxAtFoot(l.lines, l.cols)) return { state: 'unknown' }
  return agentAtFoot(l, agent) ? { state: 'live' } : { state: 'unknown' }
}

/** What the shared exit wait (agentExit.ts) asks the OS with, for this terminal. */
function osOf(io: SwitchIO, id: string, fresh = false): ExitWatch {
  return { sleep: (ms) => io.sleep(ms), now: () => io.now(), ...(io.shellAlone ? { shellAlone: () => io.shellAlone!(id, fresh) } : {}) }
}

/** What the OS has said during one switch. Once it has said "still running" it can tell for this
 *  terminal, so a later "cannot tell" is a hiccup to ask again about, not a reason to go on while
 *  the agent may still be tearing down (agentExit.ts waitForExit). */
export interface OsMemo {
  known: boolean
  /** How many times it said "still running" (the gate counts the ones after a launch, switchGate.ts). */
  runs?: number
}

/** The OS's word now, asked afresh (never the Windows helper's cached answer, H4-2), with what it said before in this switch taken into
 *  account. */
async function askOs(io: SwitchIO, id: string, memo: OsMemo): Promise<boolean | null> {
  const alone = await aloneNow(osOf(io, id, true))
  if (alone === false) {
    memo.known = true
    memo.runs = (memo.runs ?? 0) + 1
  }
  return alone === null && memo.known ? false : alone
}

/**
 * Waits for the agent's process to go, when the OS says it is still running: `true` once it has
 * (the shell then needs a moment to draw its prompt), `false` if it is still there at the ceiling.
 * The screen's word, where there is any, is what a caller falls back on then: an exit it showed
 * stands, and the line is entered only once it shows at the shell (R3), so a program that really is
 * still running (a background job in the same terminal) costs the wait, not a wrong action.
 */
async function processGone(io: SwitchIO, id: string): Promise<boolean> {
  const gone = await waitForExit(osOf(io, id), true, 0)
  if (gone) await io.sleep(PROMPT_SETTLE_MS)
  return gone
}

/**
 * liveness (the screen's word) with the OS's (step 0). An agent the OS says is gone is gone, though
 * its last frame, input box and all, is still on the screen: on Windows nothing else shows it, and no
 * exit key is sent to a shell. An agent the screen shows gone while a program still runs in the
 * terminal (quit by hand a moment ago, its hooks still going) is waited for before anything is typed;
 * if that program is still there at the ceiling, Termpolis can't tell and types nothing: the user's
 * word that it exited is the way on (SWITCH-R1 B1).
 */
export async function livenessNow(io: SwitchIO, id: string, agent: AccountAgent, start: AgentStartRecord | undefined, memo: OsMemo): Promise<Liveness> {
  const alone = await askOs(io, id, memo)
  const alive = liveness(io, id, agent, start)
  // The OS's "only the shell is left" is the agent's exit only once the agent was seen running: before that, it may be the moment before
  // the agent's process starts (HOLD-C R4 F4). With no start recorded, it is also the exit where the shell's own verified prompt is the
  // latest thing in the terminal, the word the gate takes for the shell's keys then (switchGate.ts).
  if (alone === true && alive.state !== 'gone' && (seenRunning(start, memo) || (!start && markLatest(io, id, 0)))) return { state: 'gone', hint: hintAtFoot(look(io, id), agent) }
  // `os`: it is the OS that still shows a program, so the card can say that and not only that nothing was readable.
  // A screen that shows an exit (the shell's prompt, or a hint under the box) while the OS still sees a program: the agent quit a
  // moment ago and its hooks run on. Its end, as the OS tells it, is the word to go on; without it nothing is typed.
  if (alone === false && (alive.state === 'gone' || (alive.state === 'unknown' && hintAtFoot(look(io, id), agent)))) {
    if (!(await processGone(io, id))) return { state: 'unknown', os: true }
    return alive.state === 'gone' ? alive : { state: 'gone', hint: hintAtFoot(look(io, id), agent) }
  }
  // A key typed into the agent (Esc, its exit command) needs the OS's word that it runs: a live screen is only the last frame of an
  // agent that may have gone, its shell's prompt not drawn yet, or a prompt of the person's own drawn like a box (HOLD-C R3, H3-1).
  if (alive.state === 'live' && alone !== false) return { state: 'unknown' }
  return alive
}

// ── The steps ──────────────────────────────────────────────────────────────────────────

/** Polls `test` every POLL_MS for up to `ms`; its first truthy answer, or null. */
export async function waitFor<T>(io: SwitchIO, ms: number, test: () => T | null | false): Promise<T | null> {
  for (let t = 0; t < ms; t += POLL_MS) {
    await io.sleep(POLL_MS)
    const r = test()
    if (r) return r
  }
  return null
}

/** The agent at its idle box: a box at the screen's foot (never the last frame an agent left above the shell's prompt: HOLD-C R2),
 *  and no busy line. */
export function atIdleBox(io: SwitchIO, id: string): Look | null {
  const l = look(io, id)
  return l.box >= 0 && boxAtFoot(l.lines, l.cols) && !isBusyOnScreen(l.lines, l.title) ? l : null
}

/** The first row of the agent's box shows `text`, and only it: its glyph and the text. Codex lists
 *  its commands under the row, so only the first row is read. */
function boxShows(l: Look, text: string): boolean {
  const rows = inputBoxRows(l.lines)
  return !!rows && bare(rows[0].replace(/^\s*(?:│\s)?[❯>›]?\s*/, '')) === bare(text)
}

/** The agent's box holds exactly `text` and nothing else (HOLD-C R8 H8-6): its first row the glyph and `text`, every other row
 *  blank. */
function boxHoldsExactly(l: Look, text: string): boolean {
  // No box (l.box -1) is no rows: inputBoxRows reads the same row l.box was read from.
  const rows = inputBoxRows(l.lines)
  // A screen shows no blanks at either end of what is typed (the probe ends in one): only the text between is compared.
  const shown = text.trim()
  if (!rows || shown === '') return false
  const first = rows[0].replace(/^\s*(?:│\s)?[❯>›]?\s*/, '').replace(/\s*│?\s*$/, '')
  return first === shown && rows.slice(1).every((r) => r.replace(/[│\s]/g, '') === '')
}

/** Takes what this gate's keys left typed back out of the agent's box (H8-6, as H7-1 (c) for the shell): the clear (Ctrl+U) goes out
 *  only where the box holds exactly that, through the gate; anything else there (the user's own text, a draft the gate did not type)
 *  gets no key, and the card says what was left (gate.left). True where the clear went out. */
async function takeBackFromBox(io: SwitchIO, id: string, gate: BoxGate): Promise<boolean> {
  if (!boxHoldsExactly(look(io, id), gate.left)) return false
  return gate.write('agent', CLEAR_BOX_KEYS)
}

/** Types `text` into the agent's own box, at its idle box `l`, and presses Enter only once its box
 *  shows it: what an agent is exited with (step 3). A box that holds anything (a draft of the user's) is never cleared: no key
 *  goes out, and it is 'withheld' (HOLD-C R8 H8-6). Every key is the agent's, through `gate`, which asks for the OS's word that the
 *  agent runs right before each (HOLD-C R4, H4-1); the Enter also needs no prompt reported since `since` (the exit command's mark,
 *  H3-2). A key refused is 'withheld', and nothing more is typed. */
export async function typeIntoBox(io: SwitchIO, id: string, text: string, l: Look, gate: BoxGate, since?: number): Promise<'entered' | 'not-shown' | 'withheld'> {
  if (!emptyInputBox(l.lines)) return 'withheld'
  if (!(await gate.write('agent', text))) return 'withheld'
  const shown = await waitFor(io, ECHO_MS, () => {
    const now = look(io, id)
    return now.box >= 0 && boxShows(now, text)
  })
  if (!shown) {
    // Never shown in the box: taken back out only where the box holds exactly it (H8-6); else it stays, and the card says so.
    await takeBackFromBox(io, id, gate)
    return 'not-shown'
  }
  return (await gate.write('agent', '\r', since !== undefined ? { since } : {})) ? 'entered' : 'withheld'
}

/** What vetoes the user's word that the agent exited (HOLD-C R3, H3-3): 'os' when the OS sees a program in the terminal past its
 *  teardown, 'screen' when the agent's own UI is at the screen's foot, null for neither. The OS's word that the agent is gone (only the
 *  shell left, or the program it saw gone since: F2), once the agent was seen running (F4), outweighs the screen's: the agent's last
 *  frame stays drawn after it exits, on Windows (H4-5). Where this terminal's shell marked a prompt since the agent's start, the screen
 *  is judged on what was drawn after the latest mark only, never on what that prompt was drawn under (H4-4, F3). */
export async function exitVetoed(io: SwitchIO, id: string, agent: AccountAgent, os: OsMemo, start?: AgentStartRecord): Promise<'os' | 'screen' | null> {
  const alone = await askOs(io, id, os)
  if (alone === false && !(await processGone(io, id))) return 'os'
  if ((alone === true || alone === false) && seenRunning(start, os)) return null
  const after = afterMark(io, id, markFloor(io, id, start))
  return agentAtFoot(after === null ? look(io, id) : lookAt(after, io.size(id)), agent) ? 'screen' : null
}

/** A look at `raw` alone, replayed on a screen of `size`: what was drawn after a mark. */
function lookAt(raw: string, size: ScreenSize | null): Look {
  const { lines, title } = drawn(raw, size)
  return { lines, title, raw, end: raw.length, box: inputBoxRow(lines), ...(size?.cols ? { cols: size.cols } : {}), ...(size?.rows ? { rows: size.rows } : {}) }
}

/** The exit hint printed since `mark` (step 4), at the screen's foot: what names the session. It is no exit by itself
 *  (exitConfirmed), only what an exit the shell or the OS tells of carries. */
export function exitShown(io: SwitchIO, id: string, agent: AccountAgent, mark: number, osGone = false): { hint: ExitHint | null } | null {
  const l = look(io, id)
  const raw = io.outputFrom(id, mark)
  const printed = plain(raw)
  let hint = hintAtFoot(l, agent)
  // agy prints its hint at the top of a block it repaints, so a pane that holds the block has it above the foot's rows,
  // and one that doesn't has scrolled it off (or wrapped its command row): it is read from the text agy printed since
  // its exit command, which has neither problem (SW2-6). It has the row's problem the other way: an agy that ignored the
  // command and repainted its frame, its last answer quoting the hint, has its box drawn after it, which is no exit (R3), so
  // the text counts only where none is, or where the OS says the process is gone (SW3-4).
  if (!hint && agent === 'agy') {
    const text = exitHintOf(printed.split(/\r\n|\r|\n/), agent, true)
    if (text && (osGone || !boxDrawnAfter(raw, text, l, io.size(id)))) hint = text
  }
  return hint && HINT_HEAD[agent].test(printed) ? { hint } : null
}

/** Is an agent's input box drawn after the hint `hint` names in `raw`, the output since its exit command? The stream after the
 *  conversation's id is drawn alone, and a box in it is a repaint of the agent's frame under what it printed; where the hint names no
 *  id to find (or `raw` does not hold it as one piece), the screen as it is now is what there is to go on. */
function boxDrawnAfter(raw: string, hint: ExitHint, l: Look, size: ScreenSize | null): boolean {
  const at = hint.id ? raw.lastIndexOf(hint.id) : -1
  if (!hint.id || at < 0) return l.box >= 0
  return inputBoxRow(drawn(raw.slice(at + hint.id.length), size).lines) >= 0
}

/** How long the shell must be the PTY's foreground, with no hint on screen, before that counts as
 *  the exit by itself: an agent's last words reach the buffer a moment after it is gone. */
export const HINT_GRACE_MS = 1000

/**
 * Step 4: the exit, confirmed, on positive evidence only (HOLD-C): the shell's prompt reported since the exit was typed
 * (promptSince), or on macOS and Linux the shell back in the PTY's foreground once that held HINT_GRACE_MS, or the OS's word
 * that only the shell is left. The OS has the last say where it can speak. It says the agent is gone: that is an exit even where
 * the screen showed nothing (Windows shows no foreground, and a session with no turns prints no hint). It says a program still
 * runs: Claude Code's teardown took 4 to 11 s, so the wait goes on past the screen's 8 s, up to the ceiling; if it never goes the
 * exit is not confirmed. It cannot tell: the shell's word, which a hint printed early is waited out for, and nothing else.
 */
export async function exitConfirmed(io: SwitchIO, id: string, agent: AccountAgent, mark: number, memo: OsMemo): Promise<{ hint: ExitHint | null } | null> {
  let foregroundAt: number | null = null
  const shell = (): 'shell' | null => {
    const l = look(io, id)
    if (promptSince(io, id, l, mark, [], true) && promptLatest(l.raw, indexOf(l, mark), io.size(id))) return 'shell'
    if (io.atShell?.(id) !== true) {
      foregroundAt = null
      return null
    }
    if (foregroundAt === null) foregroundAt = io.now()
    return io.now() - foregroundAt >= HINT_GRACE_MS ? 'shell' : null
  }
  const started = io.now()
  let seen = await waitFor(io, EXIT_CONFIRM_MS, () => shell() ?? (exitShown(io, id, agent, mark) ? ('hint' as const) : null))
  const alone = await askOs(io, id, memo)
  // A program still runs after the ceiling: the exit is not confirmed, whatever the screen showed (a hint printed at once, or a
  // teardown that outlasts the ceiling, or a background job keeping the console busy). What would be typed next reaches whatever
  // holds the terminal; "It has exited" is the user's word for it.
  if (alone === false && !(await processGone(io, id))) return null
  if (alone === null && seen !== 'shell') {
    seen = seen === 'hint' ? await waitFor(io, EXIT_CONFIRM_MS - (io.now() - started), shell) : null
    if (!seen) return null
  }
  return { hint: exitShown(io, id, agent, mark, alone === true)?.hint ?? null }
}

/** Where a typed line shows: inside the agent's box (it is live), on the screen's last rows outside
 *  every box (the shell has it), or nowhere. A wrapped line is matched by its first 40 characters,
 *  and the shell's copy only once its echo is in what was written since it was typed (`echo`, the
 *  output since `typedAt`, read as shellDrew reads it): a line typed before with the same start, still
 *  on the screen, is no echo of this one. */
function landed(l: Look, line: string, echo: string, typedAt: number, typedSize: ScreenSize | null): 'box' | 'shell' | null {
  const key = bare(line.slice(0, 40))
  const box = inputBoxRows(l.lines)
  if (box && bare(box.join('')).includes(key)) return 'box'
  return shellDrew(l, key, echo, typedAt, typedSize) ? 'shell' : null
}

/** Is the whole of `line` drawn at the shell: the end of it, as well as the start `landed` read? A
 *  shell that reads slowly draws it all at once, but one that draws as it reads shows the start while
 *  the rest is still on its way. The end is read as shellDrew reads it. */
function lineShown(l: Look, line: string, echo: string, typedAt: number, typedSize: ScreenSize | null): boolean {
  if (!shellDrew(l, bare(line.slice(-24)), echo, typedAt, typedSize)) return false
  // And the whole of it, not only its two ends: a character dropped in the middle (a path) would be caught
  // here and not by them. The rows it can take up on this width, and the prompt's, are the window read.
  const window = Math.ceil(line.length / (l.cols ?? 80)) + 3
  // A pane too short to hold the line has scrolled its start off the top: its two ends are all there is
  // to compare, and they showed (SWITCH-R1 G1).
  if (l.rows !== undefined && window > l.rows) return true
  return bare(l.lines.slice(-window).join('')).includes(bare(line))
}

/** Does the shell's echo (`echo`, the output since `typedAt`) draw `key` (bare), and do the screen's last rows show it? The echo is read
 *  as the terminal drew it (echoDrawn), never in its bytes: zsh redraws a row's first character at the right margin (HOLD-C R8 path c),
 *  so a character typed there is in the bytes twice and on the screen once, whether it falls in the first part `landed` reads or in the
 *  end `lineShown` reads. It is drawn at the pane's size, so only while that is the size it had when the line was typed (`typedSize`): a
 *  pane resized since may have had the echo printed at either size, or part at each, and is refused. */
function shellDrew(l: Look, key: string, echo: string, typedAt: number, typedSize: ScreenSize | null): boolean {
  if (l.cols !== (typedSize?.cols || undefined) || l.rows !== (typedSize?.rows || undefined)) return false
  return bare(echoDrawn(l, echo, typedAt)).includes(key) && bare(l.lines.slice(-6).join('')).includes(key)
}

/** What the echo (the output since `typedAt`) drew, and only that: the output before it replayed, so the echo starts at the cursor the
 *  key found and wraps where the terminal wrapped it; the screen then wiped, the cursor left where it was (ED 2); the echo replayed over
 *  it. zsh past the right margin writes `␠\r\e[K6\r697…`: two 6s in the bytes, one on the screen (HOLD-C R8 path c). */
function echoDrawn(l: Look, echo: string, typedAt: number): string {
  const size = l.cols !== undefined && l.rows !== undefined ? { cols: l.cols, rows: l.rows } : null
  return drawn(l.raw.slice(0, indexOf(l, typedAt)) + '\x1b[2J' + echo, size).lines.join('')
}

/** A line typed at the prompt: entered (`enterAt`, where the output ended before its Enter), or not; 'unauthorized' when the gate
 *  refused a key (no fresh word of its kind), and nothing more was typed: `refusal` the gate's reason, `left` what its keys left typed
 *  and not entered (HOLD-C R7 H7-6, Opus R6 L4), once the one take-back allowed was tried. */
export type Typed =
  | { outcome: 'entered'; enterAt: number }
  | { outcome: 'agent-alive' | 'didnt-start' | 'mismatch' | 'held' }
  | { outcome: 'unauthorized'; refusal?: Refusal; left?: string }

/** The terminal's output as far as main still holds it: what the shell wrote before the switch is in it. */
function heardBefore(io: SwitchIO, id: string): string {
  return io.output(id)?.raw ?? ''
}

/** Whether this terminal's own shell family has ever reported a prompt: what main kept of output the window lost, else
 *  what the window holds. */
function ownShellHeard(io: SwitchIO, id: string, family: ShellFamily): boolean {
  const kept = io.reported?.(id)
  if (kept && (family === 'posix' ? kept.posix : kept.windows)) return true
  return ownReport(heardBefore(io, id), family)
}

/** What takes back `text` that was typed at a receiver Termpolis has not proven to be the shell: a Backspace for each character. It
 *  removes what was typed and nothing else (a draft, a menu's choice), and does nothing an agent's box, a dialog or a turn at work would
 *  act on, where the line clear PowerShell and cmd use (Esc) stops a turn, closes a menu and declines a question (SW3-8). */
const takeBack = (text: string): string => '\x7f'.repeat(text.length)

/** A continuation prompt on the screen's last row: bash's and zsh's PS2 ("> ", "quote> ", "dquote> ", "cmdsubst> "), PowerShell's
 *  ">> " and cmd's "More? ". The shell is reading more of a command it holds. */
const CONTINUATION_ROW = /^(?:(?:[a-z]+ )*[a-z]*>{1,2}|More\?)$/

/** Why a switch typed nothing at a shell whose line it could not prove empty (1.63.4). */
export const LINE_HELD_WHY = 'the shell\'s line may hold text you typed, so Termpolis typed nothing over it: enter or clear it, then switch again'

/**
 * Whether the shell's line may hold text the switch did not type (1.63.4): what was typed there and not entered (a draft, typed
 * ahead or recalled), or a command left open by an Enter (an open quote, an open block, a trailing backslash), which the next line
 * typed would join and an Enter would run. A key typed over either loses it or runs it. Proven empty only where the last write to
 * the terminal (shellLine.ts) ended in an Enter or a Ctrl+C and the shell then drew a prompt that is not a continuation prompt: its
 * prompt report after it, or, for a shell that reports none, any output after it, and in both cases a last row that is no
 * continuation prompt (a shell that reports prints no report for one; typed-ahead text echoes after a report). A write the switch
 * found the agent's box taking (`agentHadUntil`: at or before the switch typed the agent's exit into it) went to the agent. Anything
 * unknown is held: a false refusal costs a click, a key over a held line costs a command.
 */
export function lineHeld(io: SwitchIO, id: string, reporting: boolean, agentHadUntil?: number): boolean {
  if (!io.lastWrite) return true
  const w = io.lastWrite(id)
  if (w === null) return false
  if (agentHadUntil !== undefined && w.at <= agentHadUntil) return false
  if (!w.enter) return true
  const after = io.outputFrom(id, w.at)
  if (reporting ? after.search(PROMPT_REPORT) < 0 : plain(after).trim() === '') return true
  const rows = look(io, id).lines.map((r) => r.trim()).filter((r) => r !== '')
  return rows.length === 0 || CONTINUATION_ROW.test(rows[rows.length - 1])
}

/**
 * Whether the Enter the switch (or the user) last pressed has not yet had its answer from a shell that reports its prompts: no prompt
 * report after it, or a report and a screen with nothing on it yet (the shell reports its directory before it draws the prompt, and a
 * loaded machine takes seconds between the two: OF-46). Such a line is not proven empty yet, and is not held either: what comes next
 * decides, and lineHeld is asked once it has. False for a line that holds text, a continuation prompt, or a shell that reports none.
 */
export function lineAnswering(io: SwitchIO, id: string, reporting: boolean, agentHadUntil?: number): boolean {
  if (!reporting || !io.lastWrite) return false
  const w = io.lastWrite(id)
  if (w === null || !w.enter) return false
  if (agentHadUntil !== undefined && w.at <= agentHadUntil) return false
  const rows = look(io, id).lines.map((r) => r.trim()).filter((r) => r !== '')
  // A continuation prompt is an answer (the shell is reading more of an open command, and prints no report for it): held at once.
  if (rows.length > 0 && CONTINUATION_ROW.test(rows[rows.length - 1])) return false
  return io.outputFrom(id, w.at).search(PROMPT_REPORT) < 0 || rows.length === 0
}

/** The refusals a take-back, itself a shell key, would meet as well: the line not what the gate typed, no verified prompt, a shell
 *  Termpolis types nothing into, or the lease or its deadline gone. Trying it would only wait out the gate again. */
const TAKE_BACK_FUTILE: ReadonlySet<Refusal> = new Set<Refusal>([
  'screen-mismatch', 'after-cursor', 'after-cursor-zsh', 'after-cursor-fish', 'after-cursor-pwsh', 'no-buffer-report', 'mark-stale', 'accepted-after-prompt', 'continuation', 'no-hook', 'cmd-unsupported', 'no-marks', 'lease', 'deadline',
])

/** Types an account line at the shell's prompt (step 8), only where its line is proven empty (lineHeld, 1.63.4): a sacrificial Enter and
 *  the shell's answer to it, then the line without its Enter, which is pressed only once the line
 *  shows outside every agent box. `enterAt` is where the output ended before that Enter. Every key goes through `gate` (HOLD-C R4):
 *  the clear of an agent's box is the agent's key, every other the shell's, and the Enter that enters the line records `launch`. */
export async function typeAtPrompt(
  io: SwitchIO, id: string, family: ShellFamily, line: string, mark: number, until: number, sacrifice: boolean, gate: SwitchGate, launch: object, agentHadUntil?: number,
): Promise<Typed> {
  const typed = await typeLine(io, id, family, line, mark, until, sacrifice, gate, launch, agentHadUntil)
  // A key refused where a shell of another family has reported since: one started inside this one holds the prompt, so this shell's
  // mark is not the latest thing there (HOLD-C R5), and the card says which (SWITCH-R1 F2). Nothing was entered either way.
  if (typed.outcome === 'unauthorized' && nestedShellReported(io.outputFrom(id, mark), family, ownShellHeard(io, id, family))) return { outcome: 'mismatch' }
  return typed
}

async function typeLine(
  io: SwitchIO, id: string, family: ShellFamily, line: string, mark: number, until: number, sacrifice: boolean, gate: SwitchGate, launch: object, agentHadUntil?: number,
): Promise<Typed> {
  // The first refusal, which the card says (a take-back that goes out after it clears the gate's own).
  let refusal: Refusal | null = null
  let lastWasTakeBack = false
  const key = async (kind: 'agent' | 'shell', data: string, opts?: { launch: object }): Promise<boolean> => {
    lastWasTakeBack = kind === 'shell' && gate.typed !== '' && data === takeBack(gate.typed)
    const ok = await gate.write(kind, data, opts)
    if (!ok) refusal ??= gate.lastRefusal
    return ok
  }
  // A key refused with this gate's own typing left at the prompt: one take-back of it (Backspaces), which the gate allows where the
  // line is still exactly what it typed (H7-6); what stays is said on the card. Not tried where the refusal is one the take-back
  // would meet too (TAKE_BACK_FUTILE), or where the key refused was itself the take-back.
  const refused = async (): Promise<Typed> => {
    const why = refusal ?? gate.lastRefusal
    const last = gate.lastRefusal
    if (gate.typed !== '' && !lastWasTakeBack && !(last !== null && TAKE_BACK_FUTILE.has(last))) await gate.write('shell', takeBack(gate.typed))
    return { outcome: 'unauthorized', ...(why ? { refusal: why } : {}), ...(gate.left ? { left: gate.left } : {}) }
  }
  // What was typed landed in the agent's box: it is taken back out where the box holds exactly what the gate typed (H8-6), and the
  // agent is alive. Anything else there gets no key: the agent may still run, and the card says what was left (exit-unconfirmed).
  const inTheBox = async (): Promise<Typed> => {
    if (!boxHoldsExactly(look(io, id), gate.left)) return { outcome: 'unauthorized', ...(gate.left ? { left: gate.left } : {}) }
    return (await key('agent', CLEAR_BOX_KEYS)) ? { outcome: 'agent-alive' } : refused()
  }
  // No wait here outlasts the lock the switch holds the terminal under: a shell that reads a long line
  // very slowly is given up on at its end, not minutes later (SWITCH-R1 G1).
  const wait = (ms: number): number => Math.min(ms, until - io.now())
  // The shell reports its directory before it draws its prompt and prints its verified mark (a Git Bash builds a git-aware prompt
  // between them, and a loaded machine takes seconds over it): the gate gives a key only MARK_WAIT_MS for that mark, then refuses it
  // ('accepted-after-prompt', OF-46). The mark is waited for here, as the event it is, up to the ceiling a report is given; a gate
  // not waiting on one, or a mark that never comes, changes nothing: the key is asked for and the gate rules as it did.
  const promptDrawn = async (): Promise<void> => {
    if (gate.awaitingPrompt !== true) return
    await waitFor(io, wait(PROMPT_REPORT_WAIT_MS), () => gate.awaitingPrompt !== true)
  }
  // The same wait after the Enter sent to see the prompt come back: the shell reports its directory, then draws the prompt and prints
  // its mark, and until that mark the gate reads the screen as the old prompt's ('screen-mismatch', OF-46). A shell that prints no
  // verified marks has none to wait for.
  const markDrawn = async (since: number): Promise<void> => {
    const st = io.promptState?.(id) ?? null
    if (st === null || st.marks === 0 || !st.hooked) return
    await waitFor(io, wait(PROMPT_REPORT_WAIT_MS), () => afterMark(io, id, since) !== null)
  }
  // Whether this terminal's own shell reports its prompts: its report is then what says the prompt is drawn.
  const reporting = ownShellHeard(io, id, family)
  const probe = line.slice(0, ECHO_PROBE_CHARS)
  // A shell that reports its prompts answers within moments of the agent's exit; one that does not (David's Git Bash, whose rc drops
  // the report) may be busy drawing a git-aware prompt for seconds, silent, and then echoes what it was sent (4.9 to 15.5 s, SW2-5).
  // It is given the same ceiling a reporting one is given for its report, whatever the output does (SW3-5).
  const silentFor = reporting ? 0 : PROMPT_REPORT_WAIT_MS
  // Nothing is typed over a line that may hold the user's text: no key at all, not even the first part (1.63.4). In cmd the gate
  // refuses every key (HOLD-C R7 H7-3), and that lasting reason is the one the card says: entering or clearing the line would not help.
  // The Enter before this line (the agent's exit, or an Enter the user pressed) may not have had its answer yet: the answer is waited
  // for, as the event it is and up to the ceiling a report is given, before the line is judged (OF-46). Where none comes, it is judged
  // as it was, and held.
  if (lineAnswering(io, id, reporting, agentHadUntil)) await waitFor(io, wait(PROMPT_REPORT_WAIT_MS), () => !lineAnswering(io, id, reporting, agentHadUntil))
  if (io.shell?.(id) !== 'cmd' && lineHeld(io, id, reporting, agentHadUntil)) return { outcome: 'held' }
  // Where the screen still draws an agent's box and shows nothing of the shell (SW2-7, MODELS-R2-1), the receiver of a key is
  // not known: a sacrificial Enter would submit a draft in a live agent's box. The first part of the line alone is typed and
  // looked at. Where it lands in an agent's box it is taken back out of it (the draft with it, never submitted). Where it lands at
  // the shell, the receiver is proven to be the shell, which an Enter is safe for on the line proven empty: the first part is
  // taken back with Backspaces and the ordinary steps run, from the start. Where it lands nowhere, it is taken back out with
  // Backspaces and nothing more (SW3-8).
  if (!sacrifice) {
    const at = io.end(id)
    const atSize = io.size(id)
    if (!(await key('shell', probe))) return refused()
    const where = await waitFor(io, wait(Math.max(ECHO_MS + probe.length * ECHO_SLOW_CHAR_MS, silentFor)), () => landed(look(io, id), probe, io.outputFrom(id, at), at, atSize))
    if (where === 'box') return inTheBox()
    if (where === 'shell') {
      // The line was proven empty before the first part was typed: Backspaces take that part back out, and nothing else
      // (PowerShell's clear, Esc, puts a Vi-mode line in command mode, where what is typed next is read as commands; 1.63.4).
      if (!(await key('shell', takeBack(probe)))) return refused()
      return typeLine(io, id, family, line, mark, until, true, gate, launch, agentHadUntil)
    }
    return (await key('shell', takeBack(probe))) ? { outcome: 'didnt-start' } : refused()
  }
  // The line is proven empty (lineHeld): the Enter that shows the shell reads keys goes on it with no clear before it. A clear is
  // no help on an empty line, and PowerShell's (Esc) puts a Vi-mode line in command mode (1.63.4).
  await promptDrawn()
  const before = io.end(id)
  if (!(await key('shell', '\r'))) return refused()
  // Timed from the write, not from the gate's quiet spell and OS ask before it (H7-1 (e)).
  const askedAt = io.now()
  // The prompt's report, or the shell gone quiet: input is being read (ConPTY can drop the first
  // byte typed before that, aiProfiles.ts). Where the shell reports, silence only means it is busy
  // drawing its prompt, so the report is waited for (SW2-5).
  let last = -1
  await waitFor(io, wait(reporting ? PROMPT_REPORT_WAIT_MS : PROMPT_WAIT_MS), () => {
    const out = io.outputFrom(id, before)
    if (out.search(PROMPT_REPORT) >= 0) return true
    if (reporting) return false
    const quiet = out.length > 0 && out.length === last
    last = out.length
    return quiet
  })
  // How long the shell took to answer the Enter: it is as slow, or slower, to read what is typed next.
  const answeredIn = io.now() - askedAt
  // A shell of another family reported since: a shell started inside this one, which the line
  // built for this terminal's shell doesn't fit (R1: only such a positive mismatch refuses).
  if (nestedShellReported(io.outputFrom(id, mark), family, reporting)) return { outcome: 'mismatch' }
  await markDrawn(before)
  const typedAt = io.end(id)
  const typedSize = io.size(id)
  if (!(await key('shell', probe))) return refused()
  const started = io.now()
  // The first part gets ECHO_MS and a slow shell's time a character, and while the shell is still PRINTING it is not stalled
  // (Git Bash right after an agent exits, building a git-aware prompt, took 5 to 15 s to read what was typed): the wait
  // goes on while the output grows, ends after a quiet spell, and ends at ECHO_MAX_MS in any case (SW2-5). The quiet spell
  // is that long, or three times the time the shell took to answer its Enter, when that is more (a loaded machine's shell),
  // or, for a shell that reports nothing, the ceiling a reporting shell's report is given (SW3-5).
  const quietMs = Math.max(ECHO_MS + probe.length * ECHO_SLOW_CHAR_MS, Math.min(ECHO_MAX_MS, answeredIn * 3), silentFor)
  let seenEnd = io.end(id)
  let movedAt = io.now()
  const first = await waitFor(io, wait(ECHO_MAX_MS), () => {
    const at = landed(look(io, id), probe, io.outputFrom(id, typedAt), typedAt, typedSize)
    if (at) return at
    const end = io.end(id)
    if (end !== seenEnd) {
      seenEnd = end
      movedAt = io.now()
    }
    return io.now() - movedAt >= quietMs ? ('stalled' as const) : null
  })
  const where: 'box' | 'shell' | null = first === 'stalled' ? null : first
  // What has been typed since the Enter, to take back out if the line does not show whole.
  let typedText = probe
  if (where === 'shell' && line.length > probe.length) {
    // The shell reads what is typed (the first part is not in an agent's box): it took this long a
    // character, and the rest is given twice as long before it is given up on.
    const perChar = Math.max(1, Math.ceil((io.now() - started) / probe.length))
    if (!(await key('shell', line.slice(probe.length)))) return refused()
    typedText = line
    const whole = await waitFor(io, wait(ECHO_MS + (line.length - probe.length) * perChar * 2), () => lineShown(look(io, id), line, io.outputFrom(id, typedAt), typedAt, typedSize))
    if (!whole) {
      // The first part showed at the shell, so it is the shell that holds the rest: a Backspace for each character typed takes it
      // back out, on a line that held nothing before it (lineHeld). The shell's own clear would put a Vi-mode PowerShell line in
      // command mode with the text still on it (1.63.4).
      return (await key('shell', takeBack(typedText))) ? { outcome: 'didnt-start' } : refused()
    }
  }
  if (where === 'box') return inTheBox()
  if (where === 'shell') {
    // The launch: recorded by the gate as the Enter goes out, and only then (H4-6).
    if (!(await key('shell', '\r', { launch }))) return refused()
    const enterAt = gate.lastAt
    // Proof (ii) of who holds the input next (H7-5): the program this Enter started, as the OS shows it.
    await gate.proveLaunch(until)
    return { outcome: 'entered', enterAt }
  }
  // Nothing showed it anywhere in time: not at the shell, and not in an agent's box. What was typed is taken back out with
  // Backspaces, and no key that does more than that goes to a receiver that may be a live agent (SW3-8).
  return (await key('shell', takeBack(typedText))) ? { outcome: 'didnt-start' } : refused()
}

export type Watched = 'switched' | 'not-found' | 'sign-in' | 'no-outcome' | { asks: string }

/** What the relaunch did, from `mark` (its Enter) on (step 10): its box back, the CLI's "no such
 *  session", its sign-in screen, or a question only the user answers. agy says it found no such
 *  conversation and starts a new one: that is noted, and its box is waited for. */
export async function watchOutcome(io: SwitchIO, id: string, agent: AccountAgent, mark: number, line: string, until: number): Promise<{ seen: Watched; notFound: boolean }> {
  let notFound = false
  let upSince: number | null = null
  let signInLooks = 0
  for (let t = 0; t < OUTCOME_MS && io.now() < until; t += POLL_MS * 2) {
    await io.sleep(POLL_MS * 2)
    const since = io.outputFrom(id, mark)
    const rows = drawn(since, io.size(id)).lines
    const screen = rows.join('\n')
    const l = look(io, id)
    const drewBox = sinceStarted(l.raw, indexOf(l, mark), false, io.size(id), [line]).started
    if (RESUME_NOT_FOUND[agent].test(plain(since)) || RESUME_NOT_FOUND[agent].test(screen)) {
      // Claude Code prints its line and exits: no box is drawn since the Enter, in the program that said it. A box drawn
      // since is a conversation that resumed, whose history quotes the line (SW2-4). Codex draws its composer first, so a
      // box says nothing of it, and agy only warns.
      if (!(agent === 'claude' && drewBox)) {
        if (agent !== 'agy') return { seen: 'not-found', notFound: true }
        notFound = true
      }
    }
    // The words of a sign-in screen or a question are read where the target's own screen is: below the
    // box when one is drawn. A resumed conversation redraws its history above it, and that can hold the
    // CLI's own error text ("Please run /login") on a target that is fine (SWITCH-R1 H).
    const judged = ownScreen(rows, agent)
    // A question is read before a sign-in screen: a one-time dialog replaces the box (so the whole screen is judged, the
    // resumed history above it included), and a history that ends "Please run /login" is no word on the target (SW2-3).
    const asks = ASKS_USER.exec(judged)
    if (asks) return { seen: { asks: asks[0] }, notFound }
    if (SIGN_IN_SCREEN[agent].test(judged)) {
      // With a box drawn the words are the ones under it, at once. With none, they may be the history's own, drawn a
      // moment before the dialog or the box that follows: a sign-in screen stands, and counts at the second look.
      if (inputBoxRow(rows) >= 0 || ++signInLooks >= 2) return { seen: 'sign-in', notFound }
    } else signInLooks = 0
    const up = l.box >= 0 && drewBox
    // Codex draws its composer while it still looks for the session and then exits if it is not there:
    // its composer under "Resuming session…" is not up, and one with no such row gets a moment too.
    if (up && !(agent === 'codex' && CODEX_STARTING.test(screen))) {
      if (agent !== 'codex') return { seen: 'switched', notFound }
      upSince ??= io.now()
      if (io.now() - upSince >= CODEX_DWELL_MS) return { seen: 'switched', notFound }
    } else upSince = null
  }
  return { seen: 'no-outcome', notFound }
}

/** The rows of a screen that a sign-in screen's or a question's words are judged in: from the agent's
 *  box row down (Claude Code's "Not logged in · Run /login" footer is under its box), with the three
 *  rows over a Codex menu's › row, which holds its title; the whole screen when no box is drawn. */
export function ownScreen(rows: readonly string[], agent: AccountAgent): string {
  const box = inputBoxRow(rows)
  if (box < 0) return rows.join('\n')
  return rows.slice(agent === 'codex' ? Math.max(0, box - 3) : box).join('\n')
}

/** Whether the shell is back after an agent quit by itself (Codex's "no such session"), on positive evidence only: the OS's word
 *  that only the shell is left, asked first, since a program it sees running is never typed at, whatever the screen shows (a child
 *  shell's cwd report); and where the OS can't tell, the shell's prompt reported since the Enter and a prompt drawn after that
 *  report: a bare report is no prompt. Codex that says it found no session and stays up, quiet, is not back (HOLD-C R2, Codex C1). */
async function shellBack(io: SwitchIO, id: string, mark: number, line: string, memo: OsMemo): Promise<boolean> {
  const alone = await askOs(io, id, memo)
  if (alone !== null) return alone || (await processGone(io, id))
  return (await waitFor(io, PROMPT_WAIT_MS * 2, () => {
    const l = look(io, id)
    return promptSince(io, id, l, mark, [line], true) && promptLatest(l.raw, indexOf(l, mark), io.size(id))
  })) !== null
}

// ── The switch ─────────────────────────────────────────────────────────────────────────

/**
 * Moves the agent in `req.terminalId` to `ctx.target`, in place: Claude Code and Codex (agy
 * switches through its own sign-in, agySwitch.ts). Takes the terminal's relaunch lock for its whole
 * run. Never throws: an unexpected error is a refusal, with nothing more typed after it.
 */
export async function runAccountSwitch(req: SwitchRequest, ctx: SwitchContext): Promise<SwitchOutcome> {
  const { io, target, agent } = ctx
  const id = req.terminalId
  // A prompt being sent is waited out once the line is known to fit (leaseForSwitch); anything else holding the terminal refuses now.
  if (locks.get(id)?.kind !== 'submit' && relaunchLockReason(id, io.now())) return { kind: 'refused', why: 'a switch is already running in this terminal' }
  const family = familyOf(req.shellType)
  if (!family) return { kind: 'refused', why: 'Termpolis can\'t type an account line into this terminal\'s shell' }
  const env = accountEnv(target, agent, ctx.extraUnset ?? [])
  // The line must be one Termpolis can type here before anything is done to the agent.
  const probe = accountLine(family, env, agent)
  if ('refused' in probe) return { kind: 'refused', why: probe.refused }
  // A shell that never says when it takes a line (bash before 4.4, macOS's own /bin/bash): its gate would refuse every key, so the
  // switch says why now, with nothing typed and the agent left as it is (HOLD-C R8 HC-8).
  if (shellUnhooked(io, id)) return { kind: 'refused', why: NO_HOOK_WHY }
  const lease = await leaseForSwitch(io, id, ctx.lockKind ?? 'account')
  if (typeof lease === 'string') return { kind: 'refused', why: lease }
  const os: OsMemo = { known: false }
  // Every key of this switch goes through it, and the launch is recorded by it (HOLD-C R4, H4-1, H4-6).
  const gate = switchGate(io, id, { start: ctx.start, os, record: ctx.record, lease, atFoot: () => agentAtFoot(look(io, id), agent) })
  try {
    // The deadline (H5-4): an outcome then, whatever the switch is waiting on; its gate types nothing after it.
    return await byDeadline(switchLocked(req, ctx, family, gate, os), LOCK_MS, () => ({
      kind: gate.wrote === 0 ? 'unknown-exit' as const : 'exit-unconfirmed' as const, ...(os.known ? { osSees: true as const } : {}), ...gateSays(gate),
    }))
  } catch (e) {
    return { kind: 'refused', why: e instanceof Error ? e.message : String(e) }
  } finally {
    releaseLease(lease)
  }
}

/** The switch's lease on the terminal, its deadline LOCK_MS away; or why there is none. A prompt being sent there is waited out, up to
 *  that send's own time (HOLD-C R5 H5-4); anything else holding it refuses at once. */
export async function leaseForSwitch(io: SwitchIO, id: string, kind: RelaunchHold): Promise<Lease | string> {
  for (;;) {
    const hold = locks.get(id)
    if (hold !== undefined && hold.until > io.now()) {
      if (hold.kind !== 'submit') return 'a switch is already running in this terminal'
      await io.sleep(POLL_MS)
      continue
    }
    if (hold !== undefined) {
      // A send that outlived its own time: refused, its hold left for it to let go.
      if (hold.kind === 'submit') return RELAUNCH_HELD.submit
      locks.delete(id)
    }
    // Nothing holds it now (none, or one whose time ran out and was let go above), and no await since.
    return grantLease(id, kind, HELD_UNTIL_RELEASED, io.now() + LOCK_MS)
  }
}

/** `run`'s outcome, or `late()`'s once `ms` passed first (a timer of its own, which keeps no process up). */
export async function byDeadline<T>(run: Promise<T>, ms: number, late: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(late()), ms)
    ;(timer as { unref?: () => void }).unref?.()
  })
  try {
    return await Promise.race([run, deadline])
  } finally {
    clearTimeout(timer)
  }
}

/** What a stopped switch's card is told of its gate (HOLD-C R7 H7-6): why it refused, and what its keys left typed and not entered. */
export type GateSays = { refusal?: Refusal; left?: string }

/** The gate's last refusal and what it left typed, as a stopped switch's outcome carries them; or a refused typed line's own. */
export function gateSays(from: { lastRefusal?: Refusal | null; refusal?: Refusal; left?: string }): GateSays {
  const refusal = from.refusal ?? from.lastRefusal
  return { ...(refusal ? { refusal } : {}), ...(from.left ? { left: from.left } : {}) }
}

/** A line typed and never entered (or never built), as the switch's outcome. A shell of another kind
 *  (one started inside the terminal) has no line to type: the agent has exited and nothing was entered. */
function notEntered(typed: { outcome: 'agent-alive' | 'didnt-start' | 'mismatch' | 'held'; line: string } | { outcome: 'refused'; why: string }): SwitchOutcome {
  if (typed.outcome === 'refused') return { kind: 'refused', why: typed.why }
  if (typed.outcome === 'held') return { kind: 'refused', why: LINE_HELD_WHY }
  if (typed.outcome === 'mismatch') return { kind: 'didnt-start', line: typed.line, otherShell: true }
  return typed.outcome === 'agent-alive' ? { kind: 'agent-alive' } : { kind: 'didnt-start', line: typed.line }
}

/** The account line for a relaunch: the shell's syntax around the agent's command, or why this shell
 *  or this command can't take it (cmd would expand a % or ! in a carried flag). */
function lineFor(ctx: SwitchContext, family: ShellFamily, spec: RelaunchSpec): { line: string } | { refused: string } {
  try {
    return accountLine(family, accountEnv(ctx.target, ctx.agent, ctx.extraUnset ?? []), relaunchCommand(spec))
  } catch (e) {
    // relaunchCommand throws an Error about the one token it refused.
    return { refused: (e as Error).message }
  }
}

/** A session id of the right shape, for building a line to check before the real one is known. */
const PROBE_ID = '00000000-0000-4000-8000-000000000000'

async function switchLocked(req: SwitchRequest, ctx: SwitchContext, family: ShellFamily, gate: SwitchGate, os: OsMemo): Promise<SwitchOutcome> {
  const { io, target, agent } = ctx
  const id = req.terminalId
  const until = io.now() + LOCK_MS - 1000
  const mark = io.end(id)
  // Nothing went out: "typed nothing" (unknown-exit); once something did, "typed nothing more" (exit-unconfirmed).
  const osSees = (): { osSees?: true } => (os.known ? { osSees: true as const } : {})
  // The gate's reason and what its keys left typed go on the card (H7-6): a refused typed line's own, or the gate's last.
  const stopped = (relaunched = false, says: GateSays = gateSays(gate)): SwitchOutcome => (gate.wrote === 0
    ? { kind: 'unknown-exit', ...osSees(), ...says }
    : { kind: 'exit-unconfirmed', ...osSees(), ...(relaunched ? { relaunched: true as const } : {}), ...says })
  let hint: ExitHint | null = null
  // The user's word that it exited, with nothing on screen that shows the shell is back (see typeAtPrompt): no sacrificial key
  // goes in there, an agent's box drawn or not.
  let boxStillDrawn = false
  // Where the switch found the agent's box taking keys and typed its exit into it: the output's end then. Every write before it went
  // to the agent, not to the shell's line (lineHeld).
  let agentHadUntil: number | undefined

  // What the agent was started with is decided before anything is typed: a relaunch that could not
  // repeat it would come back without it, and some of it is a restriction (carryForSwitch).
  const carry = carryForSwitch(agent, ctx.start?.commands[0])
  // Where Termpolis saw no line start the agent (a start by a history recall or a reverse search), or one the shell edited as
  // it was typed (Tab completion, which names only the agent), the relaunch is bare, and the outcome says its model and options
  // were not carried (MODELS-R2-4).
  const unseen = !ctx.start || ctx.start.unsure === true ? { unseenStart: true as const } : {}
  if (!carry.ok) return { kind: 'refused', why: carry.why }
  // The same goes for the line itself: this shell must be able to take it with everything the relaunch
  // adds (cmd would expand a % in a carried flag), or the agent would be exited for nothing (SWITCH-R1 G2).
  const probeSpec: RelaunchSpec = { agent, id: PROBE_ID, ...(carry.model ? { model: carry.model } : {}), extra: carry.extra, ...(agent === 'codex' && req.instructions ? { instructions: req.instructions } : {}) }
  const probe = lineFor(ctx, family, probeSpec)
  if ('refused' in probe) return { kind: 'refused', why: probe.refused }

  // Typed over an agent never seen gone, where nothing can show its exit: the line may have gone into that agent, and nothing on
  // screen tells which agent is up, so nothing is typed without the user's word (HOLD-C R1).
  const over = ctx.start?.overUnended === true
  if (over && !req.assumeExited) return { kind: 'unknown-exit' }
  if (req.assumeExited) {
    // The user's word that it exited: an exit hint on screen still names the session. It replaces the exit check (the
    // OS is not waited for), not the screen: a box still drawn with no hint, no prompt since the start
    // and no foreground word for the shell is an agent that may be live (SW2-7, MODELS-R2-1).
    // The user's word is vetoed by what shows it wrong (HOLD-C R3, H3-3): the OS seeing a program in the terminal past its teardown, or,
    // where the OS does not say the shell is alone, the agent's own box, dialog, menu or busy line at the screen's foot. Nothing is
    // typed then. The OS's "alone" outweighs a frame left on screen: the agent's last frame stays drawn after it exits, on Windows.
    const veto = await exitVetoed(io, id, agent, os, ctx.start)
    if (veto) return { kind: 'exit-unconfirmed', ...(veto === 'os' ? { osSees: true as const } : {}) }
    hint = hintAtFoot(look(io, id), agent)
    // Not proven gone is not gone: a dialog the detector does not know (Claude's /theme picker, /model, a plan to approve, agy's
    // permission prompts) reads as neither live nor gone, and the same few keys that submit a draft or answer a dialog go there
    // (MODELS-R3-2). Only a screen that shows the shell is back is sent a sacrificial Enter.
    boxStillDrawn = liveness(io, id, agent, ctx.start).state !== 'gone'
  } else {
    const alive = await livenessNow(io, id, agent, ctx.start, os)
    if (alive.state === 'unknown') return { kind: 'unknown-exit', ...(alive.os ? { osSees: true as const } : {}) }
    if (alive.state === 'gone') hint = alive.hint
    else {
      // Step 2: what holds the box out of the way. Claude Code's rate-limit menu and a Codex popup
      // close on Esc, and so does Claude Code's wait for its limit to reset; a turn at work stops on
      // it only with the user's leave. Any other question is the user's to answer (an approval,
      // folder trust): Termpolis presses nothing on it.
      const l = look(io, id)
      const status = detectAgentStatus(l.lines.join('\n'), ACCOUNT_AGENT_LABEL[agent], 'idle', { screen: true, title: l.title })
      // Each Esc is the agent's key: the OS, asked right before it, sees the agent running (H4-1). A turn that keeps printing gives the
      // OS no quiet moment to answer in, and nothing is pressed then.
      if (l.lines.slice(-STATUS_ROWS).some((row) => WAITING_OUT.test(row))) {
        if (!(await gate.write('agent', ESC))) return stopped()
      } else if (isBusyOnScreen(l.lines, l.title)) {
        if (!req.stopBusy) return { kind: 'busy' }
        if (!(await gate.write('agent', ESC))) return stopped()
        if (!(await waitFor(io, STOP_WAIT_MS, () => atIdleBox(io, id)))) return { kind: 'busy' }
      } else if (l.box < 0) {
        if (stopKind(status) === null) return { kind: 'refused', why: `${ACCOUNT_AGENT_LABEL[agent]} is asking something on its screen: answer it there, then switch again` }
        if (!(await gate.write('agent', ESC))) return stopped()
      }
      const idle = await waitFor(io, ESC_WAIT_MS, () => atIdleBox(io, id))
      // A menu that does not close on its Esc: "is as you left it" only where no key went out; after an Esc, "typed nothing more"
      // (HOLD-C R5 H5-6).
      if (!idle) return stopped()
      // Step 3: its own exit command, entered only once its box shows it; each of its keys asks the OS again (H4-2).
      io.progress?.({ terminalId: id, step: 'exiting' })
      const exitMark = io.end(id)
      // Every write before this went to the agent's box, not to the shell's line (lineHeld, 1.63.4).
      agentHadUntil = exitMark
      const typed = await typeIntoBox(io, id, EXIT_COMMAND[agent], idle, gate, exitMark)
      // The clear went out, so the draft it left is "typed nothing more", never "nothing was typed" (HOLD-C R2, Codex MINOR 5). The
      // same goes for an Enter withheld: the OS no longer sees the agent, or the shell reported its prompt (H3-2). Nothing went out at
      // all: "typed nothing" (the gate refused the first key, H4-1). stopped() tells the two apart by the gate's count.
      if (typed !== 'entered') return stopped()
      // Step 4: the exit, shown.
      io.progress?.({ terminalId: id, step: 'confirming' })
      const shown = await exitConfirmed(io, id, agent, exitMark, os)
      if (!shown) return { kind: 'exit-unconfirmed', ...(os.known ? { osSees: true as const } : {}) }
      hint = shown.hint
    }
  }

  // Step 5: the session, by its exact id (R8). None after a line typed over an agent never seen gone: a hint on screen, and the
  // session Termpolis launched, may be that agent's, and the line's own is not known.
  const noSession = req.fresh === true || over
  let sessionId: string | null = noSession ? null : hint?.id ?? null
  const worktree = noSession ? undefined : hint?.worktree
  if (!sessionId && !noSession && agent === 'claude' && ctx.sessionId && ctx.hasTranscript?.(ctx.sessionId)) sessionId = ctx.sessionId
  // Step 6: the transcript, where the target can see it (Claude Code).
  let carried: { carried: boolean; kept?: string } = { carried: false }
  if (sessionId && agent === 'claude' && ctx.carry) {
    io.progress?.({ terminalId: id, step: 'carrying' })
    // A copy that fails is no reason to stop here, the agent exited: the target says if it can't
    // find the session, and a new one is offered.
    try { carried = ctx.carry(sessionId) } catch { /* resumed without it */ }
  }
  // Step 8: the line, typed at the prompt and entered once it shows there.
  const fresh = agent === 'claude' && !sessionId ? ctx.newSessionId() : undefined
  const spec: RelaunchSpec = { agent, id: sessionId, ...(carry.model ? { model: carry.model } : {}), extra: carry.extra, ...(worktree ? { worktree } : {}), ...(fresh ? { sessionId: fresh } : {}) }
  if (agent === 'codex' && req.instructions) spec.instructions = req.instructions
  const run = async (s: RelaunchSpec, sessionOf: string | null): Promise<(Typed & { line: string; at: number }) | { outcome: 'refused'; why: string }> => {
    // Refused here only for what the probe could not know: a session id that is not one (Termpolis's own
    // record), since the rest of the line was built and checked before the agent was touched.
    const built = lineFor(ctx, family, s)
    if ('refused' in built) return { outcome: 'refused', why: built.refused }
    io.progress?.({ terminalId: id, step: 'typing' })
    const at = io.end(id)
    // Step 9: the terminal runs on the target from the line's Enter, whatever the agent does next; the gate records it then.
    const launch = { accountId: target.id, start: { at, commands: [built.line] }, sessionId: sessionOf }
    return { ...(await typeAtPrompt(io, id, family, built.line, mark, until, !boxStillDrawn, gate, launch, agentHadUntil)), line: built.line, at }
  }
  let typed = await run(spec, sessionId ?? fresh ?? null)
  if (typed.outcome === 'unauthorized') return stopped(false, gateSays(typed))
  if (typed.outcome !== 'entered') return notEntered(typed)
  const enterAt = (typed as { enterAt: number }).enterAt
  // Step 10: what the relaunch did.
  io.progress?.({ terminalId: id, step: 'waiting' })
  let watched = await watchOutcome(io, id, agent, enterAt, typed.line, until)
  // The conversation the line resumed; none once Codex's path (c) starts a new session instead.
  let relaunched = sessionId
  // The resume line was typed, so a program that may still be up after it is exit-unconfirmed ("typed nothing more"), never
  // unknown-exit's "typed nothing" (HOLD-C R1 residual); and on the target, which the terminal is recorded on now (HOLD-C R2-1).
  const exitUnconfirmed = (): SwitchOutcome => ({ kind: 'exit-unconfirmed', ...(os.known ? { osSees: true as const } : {}), relaunched: true })
  if (watched.seen === 'not-found' && agent === 'codex') {
    // Codex's path (c): the target can't see the session. A new session in place, and said so, where the shell is back; where
    // nothing says so the Codex that said it may still be up, and is sent nothing more. That is exit-unconfirmed, not
    // resume-not-found: resume-not-found's card says the shell is at its prompt, and a swarm restart answers it with "it has
    // exited" on its own (HOLD-C R1 F1 and its residual).
    if (!(await shellBack(io, id, enterAt, typed.line, os))) return exitUnconfirmed()
    // The CLI's own error, printed after the line's Enter, and the shell's verified prompt since: the shell's keys count from the
    // launch (switchGate.ts).
    const freshSpec: RelaunchSpec = { ...spec, id: null }
    typed = await run(freshSpec, null)
    if (typed.outcome === 'unauthorized') return stopped(true, gateSays(typed))
    if (typed.outcome !== 'entered') return notEntered(typed)
    relaunched = null
    watched = await watchOutcome(io, id, agent, typed.enterAt, typed.line, until)
    if (watched.seen === 'switched') return { kind: 'fresh', why: 'not-found', ...unseen }
  }
  // Claude Code exits on it, and Codex's new session in place has no session to miss; the shell is still to be proven back
  // before resume-not-found says it is at its prompt (HOLD-C R1 F1).
  if (watched.seen === 'not-found') {
    const last = typed as { enterAt: number; line: string }
    return (await shellBack(io, id, last.enterAt, last.line, os)) ? { kind: 'resume-not-found' } : exitUnconfirmed()
  }
  if (watched.seen === 'sign-in') return { kind: 'sign-in', ...(relaunched ? { sessionId: relaunched } : {}) }
  if (watched.seen === 'no-outcome') return { kind: 'no-outcome' }
  if (typeof watched.seen === 'object') return { kind: 'asks-user', what: watched.seen.asks }
  if (watched.notFound) return { kind: 'fresh', why: 'not-found', ...unseen }
  // A worktree the line named and the relaunch did not go back into: the exit named none (a session with no turns prints
  // no hint) or a new session was asked for. It is not re-added on a guess (an orphan directory EBUSYs Claude Code on
  // Windows), so the outcome says so (MODELS-R2-3).
  if (!sessionId) return { kind: 'fresh', why: req.fresh ? 'asked' : 'no-session', ...(carry.worktree && !worktree ? { leftWorktree: carry.worktree } : {}), ...unseen }
  const switched: SwitchOutcome = { kind: 'switched', resumed: true, sessionId, ...unseen }
  if (carried.carried) switched.carried = true
  if (carried.kept) switched.kept = carried.kept
  return switched
}
