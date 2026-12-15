// The one gate every byte the account switch types into a user's terminal goes through (HOLD-C R4 H4-1, R5 H5-1W/U, R6 H6, R7 H7): the
// agent's keys (Esc, its exit command and the Enter that enters it, the clear of its box) and the shell's (the line clear, the sacrificial
// Enter, the account line and its Enter, the Backspaces that take a line back). The OS authorizes a key; the prompt marks and the screen
// only veto it or add conditions to it. Whether a line was entered is never read from line feeds (H6): ConPTY passes marks through ahead
// of the text it paints, and readline wraps a long line with one. It comes from marks the shell prints (an accepted mark as it takes a
// line, a continuation mark as it asks for more of one: H7-2) or from the drawn screen:
//
//   agent  two answers from the OS, asked one after the other (inputHolder), both naming the same single pid proven to be the agent as
//          the holder of the terminal's input (H8-1, H8-7: agentProof.ts provenHolder): on macOS and Linux, its group the foreground one
//          and nothing else in it but its own ancestors and descendants; on Windows, nothing on the console but the shell's baseline and
//          what the agent's announce found there. A pid is proven by the Termpolis MCP server the agent started (agentProof.ts (i)) or,
//          on macOS and Linux, by this switch's own launch (proveLaunch, (ii)); a program's name proves nothing. And: a line was entered at the shell's latest verified prompt (lineEntered), the agent's own
//          UI is at the screen's foot, and the shell has reported no prompt and printed no mark since the step began (`since`).
//   shell  the OS, asked now with no output while it was asked, saying the shell holds the input (Windows: only the shell's own
//          processes on the console; macOS and Linux: the foreground group is the shell's), the output quiet for QUIET_MS, and one rule
//          for every shell (promptRule, H7-1): the latest verified prompt mark, on the visible screen, with no accepted and no
//          continuation mark after it, and the whole logical input line exactly what this gate has typed there since it last saw the line
//          empty, the cursor at its end. cmd gets no key at all (H7-3): it has no verified marks.
//
// Where the OS can't answer, nothing is typed. Every check is made synchronously in the turn the last answer resolves in, and the key is
// written in that same turn (H5-3): the lease on the terminal still held (accountSwitch.ts Lease, H5-4), the switch's deadline not
// passed, then the write. Nothing awaits between the last check and the write. Each refusal has a reason (Refusal), kept as the gate's
// lastRefusal and written to the IO's log (H6-5), and the switch's card says it (H7-6).
//
// The raw writer is held by this file alone (H5-5): SwitchIO has no write member, and the one wiring that has a writer arms the IO with
// armSwitchIO, which hides it under a symbol only this file holds. A module given a SwitchIO can't type into a terminal.
//
// What is left (H5-3): bytes the terminal has printed and main has not read yet can't void an answer; a program can start in the moment
// between the OS's snapshot and the write (milliseconds on macOS and Linux, under a second on Windows).
import { BUFFER_CHORD_KEYS, CONT_MARK_HEAD, PROMPT_MARK_HEAD, acceptedAfter, continuationAfter, lastBufferMark, lastPromptMark, hasPromptMark } from './shellIntegration'
import type { ShellKind } from './shellIntegration'
import { promptsIn } from './mcpServer'
import { provenHolder } from './agentProof'
import { TerminalScreen, screenSizeOf } from '../shared/terminalScreen'
import type { SwitchRefusal } from '../shared/accountSwitch'
import type { AgentStartRecord, OsMemo, SwitchIO } from './accountSwitch'

/** What a key is: one for the agent, or one for the shell. */
export type KeyKind = 'agent' | 'shell'

/** Why the gate wrote nothing (H6-5, H7-6): shared with the renderer, whose card says each. */
export type Refusal = SwitchRefusal

/** What writes a terminal's bytes: index.ts's writeToTerminal. */
export type RawWrite = (terminalId: string, data: string) => void

const WRITER = Symbol('switch writer')

/** An IO that the gate can write with: what armSwitchIO returns. */
export type ArmedIO<T> = Omit<T, 'write'>

/** Takes the writer off `io` and keeps it under a symbol this file alone holds: the IO a switch is given has no write member, and only
 *  the gate can write with it (H5-5). A copy made by spread keeps the symbol. */
export function armSwitchIO<T extends { write: RawWrite }>(io: T): ArmedIO<T> {
  const { write, ...rest } = io
  return Object.assign(rest, { [WRITER]: write }) as ArmedIO<T>
}

export interface GateWriteOptions {
  /** An agent key: the shell must have reported no prompt since this offset (the step's start, or the exit command's). */
  since?: number
  /** The launch line's Enter: what the gate records once it is written (H4-6), the record's payload. */
  launch?: object
}

export interface SwitchGate {
  /** Writes `data` if the OS authorizes a key of `kind` now and nothing vetoes it; false, and nothing written, otherwise. */
  write(kind: KeyKind, data: string, opts?: GateWriteOptions): Promise<boolean>
  /** After the launch Enter (proof (ii), H7-5, H8-2): asks the OS, until the shell's first verified prompt after it and never past
   *  `until`, which program came to hold the input, and hands that answer to SwitchIO.noteLaunch (macOS and Linux). Nothing where no
   *  launch went out, or no program came in that window. */
  proveLaunch(until: number): Promise<void>
  /** How many writes went out. */
  readonly wrote: number
  /** Where the output ended when the last write went out (the launch Enter's, for what the relaunch did after it). */
  readonly lastAt: number
  /** Why the last write that went out refused, or null when the last write went out (H6-5). */
  readonly lastRefusal: Refusal | null
  /** What this gate's shell keys have left at the shell's prompt, not entered; '' for nothing (a new prompt since empties it). */
  readonly typed: string
  /** True while the shell has taken a line since its latest verified prompt mark and has printed no newer one: its next prompt is still
   *  being drawn (Git Bash reports its directory, then builds a git-aware prompt, which a loaded machine takes seconds over). A shell key
   *  waits MARK_WAIT_MS for the mark and is then refused ('accepted-after-prompt', or 'mark-stale' where the shell's marks count from its
   *  first one since the agent's start and that is not printed yet), so a caller that can see this waits for the mark itself,
   *  the event, before it asks for a key. Absent: a gate that never says. */
  readonly awaitingPrompt?: boolean
  /** What this gate's keys have left typed and not entered (H7-6): at the shell's prompt, else in the agent's box; '' for nothing. */
  readonly left: string
}

/** What typing into an agent's box needs of a gate (accountSwitch.ts typeIntoBox): its writes, and what they left there. */
export type BoxGate = Pick<SwitchGate, 'write' | 'left'>

/** What a switch's lease says to the gate (accountSwitch.ts Lease): whether it is still held, the deadline past which nothing is typed,
 *  and the count of keys written under it, which the gate adds to. */
export interface GateLease {
  held(): boolean
  readonly deadline: number
  wrote: number
}

export interface GateOptions<P> {
  /** The agent's recorded start: verified marks count from it (markFloor). */
  start?: AgentStartRecord
  /** The switch's memo of the OS's word: the gate notes each answer that saw a program. */
  os: OsMemo
  /** What an authorized launch Enter records (H4-6). */
  record?: (payload: P) => void
  /** The switch's hold on the terminal (H5-4): a key goes out only while it is held, and before its deadline. */
  lease: GateLease
  /** Whether the agent's own UI is at the screen's foot (accountSwitch.ts agentAtFoot): an agent key's condition (c). */
  atFoot: () => boolean
}

/** How many times an ask is repeated when output arrived while it was asked, the two answers disagreed, or it could not tell. */
export const FRESH_TRIES = 3

/** How long a shell key waits for the shell's verified prompt to be current: its report and its mark can reach main in two reads, and
 *  the echo of what was typed comes after. */
export const MARK_WAIT_MS = 1000

/** The quiet spell every shell key needs (H7-1 (e)): no output for this long before the screen is read. */
export const QUIET_MS = 200

/** How long a shell key waits for that spell at most. */
export const SETTLE_MAX_MS = 2000

/** How often proveLaunch looks for the launched program: until the shell's first verified prompt after the launch, or the deadline
 *  (H8-2). */
export const PROVE_POLL_MS = 200
/** The longest proveLaunch looks: its deadline is `until` or this long after it began, whichever is sooner. A launch that brings no
 *  prompt (a CLI that printed its error and left the shell drawing nothing yet) leaves the rest of the switch its time. */
export const PROVE_MS = 5000

/** How often those waits look. */
const MARK_POLL_MS = 50

/** The OSC body a verified prompt mark starts with, as the screen looks for it. */
const MARK_BODY = PROMPT_MARK_HEAD.slice(2)

/** The terminal's window replayed on a screen of its size, recording where the latest verified prompt mark was drawn. */
function screenAt(io: SwitchIO, id: string, raw: string): TerminalScreen {
  const screen = new TerminalScreen(io.size(id) ?? screenSizeOf(raw), { mark: MARK_BODY })
  screen.write(raw)
  return screen
}

/** Where this terminal's own shell's verified prompt marks count from for the agent `start` records: after its line; and where the shell
 *  had shown no prompt when the line was entered (`prompted` unset, and no mark before the line), after the first mark since, the shell's
 *  first prompt, still on its way then, with the agent running after it (accountSwitch.ts reportedSince). Null where that can't be told
 *  (the first mark since has left the window, or there is none). No start: from the output's beginning. */
export function markFloor(io: SwitchIO, id: string, start?: AgentStartRecord): number | null {
  if (!start) return 0
  const from = start.shellFrom ?? start.at
  if (start.prompted) return from
  const out = io.output(id)
  if (!out || out.end - from > out.raw.length) return null
  const cut = out.raw.length - (out.end - from)
  const before = lastPromptMark(out.raw.slice(0, Math.max(0, cut)))
  if (before) return from
  const first = out.raw.indexOf(PROMPT_MARK_HEAD, cut)
  return first < 0 ? null : out.end - (out.raw.length - first) + 1
}

/** The latest verified prompt mark at or after the absolute offset `floor`: what follows it. Null for none (or `floor` null). */
export function afterMark(io: SwitchIO, id: string, floor: number | null): string | null {
  if (floor === null) return null
  const out = io.output(id)
  if (!out) return null
  const m = lastPromptMark(out.raw)
  if (!m) return null
  const abs = out.end - (out.raw.length - m.at)
  return abs < floor ? null : out.raw.slice(m.at + m.len)
}

/**
 * Whether this terminal's own shell's verified prompt (its latest mark, since `floor`) is still current, with exactly `draft` typed at
 * it; null when it is, else why not (H7-1). `draft` null: anything typed at it. One rule for every shell:
 *
 *   (a) the latest verified prompt mark, at or after `floor`, on the visible screen;
 *   (b) no accepted mark and no continuation mark after it (H7-2: at a continuation prompt, nothing);
 *   (c) the whole logical input line, from the end of the prompt to its last non-blank cell (text right of the cursor included), is
 *       exactly `draft`, the cursor at its end; (d) its rows joined through real autowraps alone (TerminalScreen.wraps), or, with a
 *       draft (HOLD-C R8 ruling 3), soft wraps too: a row break after a row filled to its last column (zsh's margin redraw clears
 *       xterm's wrap flag), taken as a wrap only where the joined text is exactly the draft and the cursor sits at its end, nothing but
 *       blanks after it on the line so joined (promptLine's `soft`; one logical line with text after the cursor on a soft-wrapped row is
 *       refused too).
 *
 * The line is read from the mark's own cell (H8-4). macOS and Linux (in-order bytes): the shell prints it at the prompt's end. Windows
 * (ConPTY passes the mark through ahead of the text it paints): the prompt is painted at that cell or at the start of a row after it, and
 * the hooked mark carries its last line (`;H;<tail>`, PowerShell and Git Bash), which the line must start with there (TerminalScreen
 * promptLine's head: the first such place is the line, so a prompt drawn twice is not one line). A stale or repainted mark refuses until
 * the shell prints a new one. A mark with no `;H` is a shell that prints no accepted mark (PowerShell without PSReadLine, bash before 4.4,
 * which since HOLD-C R8 HC-8 prints it from PROMPT_COMMAND, ahead of its prompt): 'no-hook', on every OS. (e), the quiet spell, is the
 * caller's.
 *
 * Text after the cursor (HOLD-C R8, the lead's option (b): zsh-autosuggestions draws the rest of a line from the history there, dim, the
 * cursor put back). It passes only on zsh's word that the line ends at the cursor: the latest verified buffer mark (shellIntegration.ts),
 * at or after `typedAt` (where the output ended as the gate's last key went out) and after the latest prompt mark, or, where the shell
 * is zsh (HOLD-C R8 P1, the lead's ruling), with no accepted or continuation mark after it wherever the prompt mark is (a theme draws
 * the prompt again over the same line, powerlevel10k's reset-prompt, and no buffer mark follows; zsh's precmd prints `;B;0;0` before
 * each new prompt, so a mark from an older line is always followed by a newer one, or by the mark that took it), saying CURSOR ==
 * #BUFFER == the draft's length in characters; the text up to the cursor still exactly the prompt's head and the draft, its rows joined by
 * the soft rule as before (`joined`; what is after the cursor is no part of the line). With no draft, or no such mark (a shell that
 * prints none: bash, fish, PowerShell, zsh before 5.3, a zsh over ssh, a terminal whose integration did not load), text after the cursor
 * refuses as before; where it is all that differs, as 'after-cursor', whose card says clearing the line won't bring the switch through. A
 * buffer mark that says the cursor is short of the line's end (text of the line after it) refuses as 'screen-mismatch'. A key's time
 * (`typedAt`) comes only with a draft, the gate's own (HOLD-C R8, the blind review of mutant b-2): markLatest asks with neither, the
 * switch's rule with both (typedNow is never null), and the overloads let no caller pass the one without the other.
 */
export function promptRule(io: SwitchIO, id: string, floor: number | null, draft: string | null): Refusal | null
export function promptRule(io: SwitchIO, id: string, floor: number | null, draft: string, typedAt: number | null): Refusal | null
export function promptRule(io: SwitchIO, id: string, floor: number | null, draft: string | null, typedAt: number | null = null): Refusal | null {
  const out = io.output(id)
  const m = out ? lastPromptMark(out.raw) : null
  if (floor === null || !out || !m || out.end - (out.raw.length - m.at) < floor) return 'mark-stale'
  if (continuationAfter(out.raw, m.at + m.len)) return 'continuation'
  if (!m.hooked) return 'no-hook'
  if (acceptedAfter(out.raw, m.at + m.len)) return 'accepted-after-prompt'
  // ConPTY: the prompt's last line, as the mark carries it, is where the line starts (TerminalScreen.promptLine's head); a mark with
  // none, or an empty one, can't be placed and refuses until the next prompt.
  const head = io.conpty === true ? m.tail : ''
  if (head === null || (io.conpty === true && head === '')) return 'screen-mismatch'
  const line = screenAt(io, id, out.raw).promptLine(head)
  // zsh's word on the line, read only for a draft this gate typed: its latest buffer mark, printed since that key, and since that prompt
  // (bash, fish, PowerShell) or, for zsh (HOLD-C R8 P1), with no accepted or continuation mark after it, wherever the prompt mark is.
  const b = typedAt === null ? null : lastBufferMark(out.raw)
  const fresh = b !== null && out.end - (out.raw.length - b.at) >= typedAt!
  const buf = fresh && (io.shell?.(id) === 'zsh' ? !takenAfter(out.raw, b!.at) : b!.at > m.at) ? b : null
  const n = draft === null ? -1 : [...draft].length
  const bufEnds = buf !== null && buf.cursor === n && buf.length === n
  const ok = line !== null && (line.after === '' || bufEnds) &&
    (draft === null ? line.oneLine && line.text.startsWith(head) : line.text === head + draft && (bufEnds ? line.joined : line.soft))
  if (ok) return null
  // All that differs is text after the cursor, and nothing says whether it is the line's: its own words (a suggestion comes back).
  const afterOnly = line !== null && draft !== null && buf === null && line.text === head + draft && line.joined
  return afterOnly ? afterCursorFor(io.shell?.(id)) : 'screen-mismatch'
}

/** Whether the line a buffer mark at `from` describes was taken after it: an accepted or a continuation mark since (HOLD-C R8 P1). */
const takenAfter = (raw: string, from: number): boolean => acceptedAfter(raw, from) || raw.includes(CONT_MARK_HEAD, from)

/** Which 'after-cursor' a shell's refusal is: its card's way out differs by the shell (HOLD-C R8 option (b), the lead's copy). */
export function afterCursorFor(shell: ShellKind | null | undefined): Refusal {
  if (shell === 'zsh') return 'after-cursor-zsh'
  if (shell === 'fish') return 'after-cursor-fish'
  if (shell === 'pwsh' || shell === 'powershell') return 'after-cursor-pwsh'
  return 'after-cursor'
}

/** Whether this terminal's shell prints verified prompt marks that say no `;H` (its latest one, as main's filter read it): a shell that
 *  never says when it takes a line (bash before 4.4, macOS's own /bin/bash among them; PowerShell without PSReadLine). The switch types
 *  nothing into it, and says why before it starts (HOLD-C R8 HC-8: the gate fails closed there). */
export function shellUnhooked(io: SwitchIO, id: string): boolean {
  const st = io.promptState?.(id) ?? null
  return st !== null && st.marks > 0 && !st.hooked
}

/** Whether this terminal's own shell's verified prompt (its mark since `floor`) is current, anything typed at it (promptRule). */
export function markLatest(io: SwitchIO, id: string, floor: number | null): boolean {
  return promptRule(io, id, floor, null) === null
}

/** Whether a line was entered at the shell's latest verified prompt (H6-1 agent key (b), H6-3, H7-2): an accepted mark after it, in main's
 *  filter and in the output both, and no continuation mark after that; else, on macOS and Linux, the screen from the mark to the cursor no
 *  longer one logical line, a soft wrap taken as a wrap (promptLine's `joined`: zsh's margin redraw is no line entered, the lead's HOLD-C
 *  R8 ruling, so it lifts no veto from an agent key). Null where the shell has printed no verified mark. Where its latest has left the window (a great deal was
 *  drawn after it), main's filter says, for a shell that prints accepted marks or any shell under ConPTY (Opus R6 L2); an unhooked Unix
 *  shell's mark gone that far is taken as entered. Under ConPTY only an accepted mark shows a line entered. The marks and the screen veto;
 *  the OS authorizes (H5-1). */
export function lineEntered(io: SwitchIO, id: string): boolean | null {
  const st = io.promptState?.(id) ?? null
  if (!st || st.marks === 0) return null
  const out = io.output(id)
  const m = out ? lastPromptMark(out.raw) : null
  if (!out || !m) return st.hooked || io.conpty === true ? st.entered && !st.continuation : true
  const from = m.at + m.len
  if (continuationAfter(out.raw, from)) return false
  if (st.entered && acceptedAfter(out.raw, from)) return true
  if (io.conpty === true) return false
  const line = screenAt(io, id, out.raw).promptLine()
  return line === null || !line.joined
}

/** Whether the shell is at its continuation prompt, after its latest verified prompt mark (H7-2). */
function atContinuation(io: SwitchIO, id: string): boolean {
  const out = io.output(id)
  const m = out ? lastPromptMark(out.raw) : null
  if (!out || !m) return io.promptState?.(id)?.continuation === true
  return continuationAfter(out.raw, m.at + m.len)
}

/** The line the shell has been typed at by this gate: what its keys leave there (Enter, the line clear, Esc and Ctrl+C empty it, a
 *  Backspace takes one character back). */
export function nextDraft(draft: string, data: string): string {
  let d = draft
  for (const ch of data) {
    if (ch === '\r' || ch === '\n' || ch === '\x15' || ch === '\x1b' || ch === '\x03') d = ''
    else if (ch === '\x7f' || ch === '\b') d = d.slice(0, -1)
    else if (ch >= ' ') d += ch
  }
  return d
}

/**
 * The gate for one terminal for one switch step. Every key it writes is authorized by the OS and checked against the lease, in the turn
 * it goes out (see the head of this file).
 */
export function switchGate<P extends object>(io: SwitchIO, id: string, opts: GateOptions<P>): SwitchGate {
  const { start, os, record, lease, atFoot } = opts
  const writer = (io as unknown as Record<symbol, RawWrite | undefined>)[WRITER]
  const began = io.end(id)
  let wrote = 0
  let lastAt = began
  let lastRefusal: Refusal | null = null
  // What this gate's shell keys have left on the shell's line, and where the output ended as the last of them went out: a verified
  // prompt mark printed at or after that is a new prompt, its line empty (what the gate typed was entered, or cleared); in zsh, only its
  // buffer mark saying the line is empty is (typedNow).
  let draft = ''
  let draftAt: number | null = null
  // What its agent keys have left in the agent's box.
  let agentDraft = ''
  // After a launch: the new agent's marks, from its Enter on.
  let launchedAt: number | null = null

  const floor = (): number | null => (launchedAt !== null ? launchedAt : markFloor(io, id, start))
  // zsh (HOLD-C R8 P1): a prompt mark is no word on the line (a theme draws its prompt again over the same line, powerlevel10k's
  // reset-prompt); the line is empty only on zsh's own buffer mark saying so, since the key and with no line taken after it (precmd's
  // `;B;0;0` at a new prompt, or the redraw after a clear). With none, the draft stays and the rule refuses where the line differs.
  const typedNow = (): string => {
    if (draftAt === null || draft === '') return draft
    const out = io.output(id)
    if (!out) return draft
    const since = (at: number): boolean => out.end - (out.raw.length - at) >= draftAt!
    if (io.shell?.(id) === 'zsh') {
      const b = lastBufferMark(out.raw)
      return b && since(b.at) && !takenAfter(out.raw, b.at) && b.length === 0 ? '' : draft
    }
    const m = lastPromptMark(out.raw)
    return m && since(m.at) ? '' : draft
  }
  const rule = (): Refusal | null => promptRule(io, id, floor(), typedNow(), draftAt)
  const ran = (): void => {
    os.known = true
    os.runs = (os.runs ?? 0) + 1
  }
  // Which program the OS named when it held a key back (names and ids only, no command lines): a refusal that comes and goes
  // is otherwise a mystery (OF-46 path c: the prompt was drawn and the OS still saw a program).
  const named = (h: { comm?: string; leader?: number; child?: boolean; group?: number[]; pids?: number[]; own?: number; fg?: number; rows?: { pid: number; ppid: number; comm: string }[] }): void => {
    io.log?.(`[switch gate] ${id}: os holder ${JSON.stringify({ comm: h.comm, leader: h.leader, child: h.child, group: h.group, pids: h.pids, own: h.own, fg: h.fg, rows: h.rows?.map((r) => ({ pid: r.pid, ppid: r.ppid, comm: r.comm })) })}`)
  }
  const refuse = (kind: KeyKind, why: Refusal): false => {
    lastRefusal = why
    io.log?.(`[switch gate] ${id}: ${kind} key refused: ${why}`)
    return false
  }
  // What every key needs in the turn it is written: the lease held, the deadline not passed, a writer.
  const mayWrite = (): Refusal | null => (writer === undefined ? 'no-marks' : !lease.held() ? 'lease' : io.now() > lease.deadline ? 'deadline' : null)
  // A wait's own check: mayWrite, and no time left before the deadline (a wait that reached it never sleeps past it).
  const mayWait = (): Refusal | null => mayWrite() ?? (io.now() >= lease.deadline ? 'deadline' : null)
  const nap = (): Promise<void> => io.sleep(Math.min(MARK_POLL_MS, lease.deadline - io.now()))
  const ask = async () => (io.inputHolder ? io.inputHolder(id).catch(() => null) : null)
  const isCmd = (): boolean => io.shell?.(id) === 'cmd'
  // The quiet spell (H7-1 (e)): no output for QUIET_MS. Null once it is; 'unsettled' past SETTLE_MAX_MS, and the lease's own word
  // the moment it is let go or its deadline comes, so no spell outlasts the lease (MODELS-R3-4).
  const settled = async (): Promise<Refusal | null> => {
    const stop = io.now() + SETTLE_MAX_MS
    let end = io.end(id)
    let quietFrom = io.now()
    while (io.now() - quietFrom < QUIET_MS) {
      const held = mayWait()
      if (held !== null) return held
      if (io.now() >= stop) return 'unsettled'
      await nap()
      const e = io.end(id)
      if (e !== end) {
        end = e
        quietFrom = io.now()
      }
    }
    return mayWrite()
  }

  // Whether the shell's latest verified prompt says its line reader answers the buffer chord (`;HB`: PowerShell's, the chord still bound
  // to Termpolis's handler as it drew that prompt). Nowhere else is the chord sent (HOLD-C R8 key-handler slice).
  const chordOffered = (): boolean => {
    const out = io.output(id)
    return out ? lastPromptMark(out.raw)?.buffer === true : false
  }
  // Whether a verified buffer mark arrived at or after the absolute offset `at`, after the latest prompt mark: the chord's answer.
  const answeredSince = (at: number): boolean => {
    const out = io.output(id)
    if (!out) return false
    const b = lastBufferMark(out.raw)
    const m = lastPromptMark(out.raw)
    return b !== null && m !== null && b.at > m.at && out.end - (out.raw.length - b.at) >= at
  }
  // PSReadLine's prediction after the cursor (HOLD-C R8, the key-handler slice): where the prompt offers it, the line asked of PSReadLine
  // itself with the buffer chord, which changes nothing in the line (BUFFER_CHORD_KEYS), under the checks a shell key takes: the quiet
  // spell, the OS asked with no output while it was asked, then, in the turn it goes out, the same refusal, the chord still offered and the
  // lease held. Its answer, a buffer mark, is waited for up to MARK_WAIT_MS, the prompt report's own ceiling, and the rule then reads it.
  // Null: answered (or the refusal gone); else why not, 'no-buffer-report' for no answer in time. Nothing is ever typed on a timeout. The
  // chord is no key of the switch's: it leaves no draft and counts in no `wrote`.
  const askLine = async (): Promise<Refusal | null> => {
    let last: Refusal = 'no-os'
    for (let i = 0; i < FRESH_TRIES; i++) {
      const quiet = await settled()
      if (quiet !== null) return quiet
      const before = io.end(id)
      const h = await ask()
      if (h && !h.shell) {
        ran()
        named(h)
        return 'os-program'
      }
      if (h === null) {
        last = 'no-os'
        continue
      }
      if (io.end(id) !== before) {
        last = 'output-during-ask'
        continue
      }
      // Synchronous from here to the chord (H5-3).
      const now = rule()
      if (now !== 'after-cursor-pwsh') return now
      if (!chordOffered()) return now
      const held = mayWrite()
      if (held !== null) return held
      const at = io.end(id)
      writer!(id, BUFFER_CHORD_KEYS)
      io.log?.(`[switch gate] ${id}: asked PSReadLine for its line`)
      for (let t = 0; t < MARK_WAIT_MS; t += MARK_POLL_MS) {
        const w = mayWait()
        if (w !== null) return w === 'deadline' ? 'no-buffer-report' : w
        await nap()
        if (answeredSince(at)) return null
      }
      return 'no-buffer-report'
    }
    return last
  }

  // A shell key: the verified prompt waited for a moment, then the quiet spell, then the OS asked with no output while it was asked.
  // `put` writes the key, called in the turn the last check passed: an awaited return would let other turns run between them (H5-3).
  const shellKey = async (put: () => true): Promise<boolean> => {
    if (isCmd()) return refuse('shell', 'cmd-unsupported')
    // The wait for the mark ends at the lease's deadline too, so no key's wait outlasts the lease (MODELS-R3-4); the card then says what
    // the key was waiting on, which is why it never went. A prediction PSReadLine offers to report on ends the wait: no mark would come.
    let why = rule()
    for (let t = 0; why !== null && why !== 'continuation' && !(why === 'after-cursor-pwsh' && chordOffered()) && t < MARK_WAIT_MS; t += MARK_POLL_MS) {
      const held = mayWait()
      if (held !== null) return refuse('shell', held === 'deadline' ? why : held)
      await nap()
      why = rule()
    }
    if (why === 'after-cursor-pwsh' && chordOffered()) {
      const asked = await askLine()
      if (asked !== null) return refuse('shell', asked)
      why = rule()
    }
    if (why !== null) return refuse('shell', why)
    let last: Refusal = 'no-os'
    for (let i = 0; i < FRESH_TRIES; i++) {
      const quiet = await settled()
      if (quiet !== null) return refuse('shell', quiet)
      const before = io.end(id)
      const h = await ask()
      if (h && !h.shell) {
        ran()
        named(h)
        return refuse('shell', 'os-program')
      }
      if (h === null) {
        last = 'no-os'
        continue
      }
      if (io.end(id) !== before) {
        last = 'output-during-ask'
        continue
      }
      // Synchronous from here to the write (H5-3).
      const veto = rule() ?? mayWrite()
      if (veto !== null) return refuse('shell', veto)
      return put()
    }
    return refuse('shell', last)
  }

  // An agent key: a bracketed pair of answers, both naming the same single pid proven to be the agent's as the holder of the input
  // (H8-1, H8-7: agentProof.ts provenHolder); output while they were asked is the agent's own (a spinner) and voids nothing.
  const agentKey = async (since: number, put: () => true): Promise<boolean> => {
    if (isCmd()) return refuse('agent', 'cmd-unsupported')
    if (!io.promptState) return refuse('agent', 'no-marks')
    if (shellUnhooked(io, id)) return refuse('agent', 'no-hook')
    let last: Refusal = 'no-os'
    for (let i = 0; i < FRESH_TRIES; i++) {
      const a = await ask()
      if (a?.shell) return refuse('agent', 'os-shell')
      const b = a ? await ask() : null
      if (b?.shell) return refuse('agent', 'os-shell')
      if (!a || !b) {
        last = 'no-os'
        continue
      }
      ran()
      // Synchronous from here to the write (H5-3).
      const view = io.agentProof?.(id)
      const pa = provenHolder(a, view)
      if (pa === null || pa !== provenHolder(b, view)) {
        last = 'agent-unproven'
        continue
      }
      const entered = lineEntered(io, id)
      if (entered === null) return refuse('agent', 'mark-stale')
      if (!entered) return refuse('agent', atContinuation(io, id) ? 'continuation' : 'not-entered')
      const out = io.outputFrom(id, since)
      if (promptsIn(out).length > 0 || hasPromptMark(out)) return refuse('agent', 'prompt-since')
      if (!atFoot()) return refuse('agent', 'not-at-foot')
      const veto = mayWrite()
      return veto === null ? put() : refuse('agent', veto)
    }
    return refuse('agent', last)
  }

  return {
    write(kind, data, o = {}) {
      const put = (): true => {
        lastAt = io.end(id)
        // The line before this key: read before it goes out, so its own echo is never taken as the shell's word on the line before it.
        const was = kind === 'shell' ? typedNow() : ''
        writer!(id, data)
        wrote++
        lease.wrote++
        lastRefusal = null
        if (kind === 'shell') {
          draft = nextDraft(was, data)
          draftAt = lastAt
          agentDraft = ''
        } else agentDraft = nextDraft(agentDraft, data)
        if (o.launch && record) {
          record(o.launch as P)
          launchedAt = lastAt
        }
        return true
      }
      return kind === 'shell' ? shellKey(put) : agentKey(o.since ?? began, put)
    },
    async proveLaunch(until) {
      const from = launchedAt
      if (from === null || !io.noteLaunch) return
      // The window (H8-2): from the launch Enter to the shell's first verified prompt after it, or the deadline (`until`, PROVE_MS at
      // most). Both are checked again after each ask, so an answer that came back after the window closed is never noted. Windows
      // shows no parents (an answer with no rows): nothing is noted, the look ends at its first answer, and its agent is proven by its
      // announce alone (H8-7).
      const stop = Math.min(until, io.now() + PROVE_MS)
      const closed = (): boolean => io.now() >= stop || lastPromptMark(io.outputFrom(id, from)) !== null
      while (!closed()) {
        await io.sleep(Math.min(PROVE_POLL_MS, stop - io.now()))
        const h = await ask()
        if (closed()) return
        if (!h) continue
        if (!h.rows) return
        if (h.shell) continue
        io.noteLaunch(id, h)
        return
      }
    },
    get wrote() { return wrote },
    get lastAt() { return lastAt },
    get lastRefusal() { return lastRefusal },
    get typed() { return typedNow() },
    get awaitingPrompt() {
      const why = rule()
      return why === 'accepted-after-prompt' || (why === 'mark-stale' && (io.promptState?.(id)?.marks ?? 0) > 0)
    },
    get left() { return typedNow() || agentDraft },
  }
}
