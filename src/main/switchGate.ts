// The one gate every byte the account switch types into a user's terminal goes through (HOLD-C R4 H4-1, R5 H5-1W/U, R6 H6): the agent's
// keys (Esc, its exit command and the Enter that enters it, the clear of its box) and the shell's (the line clear, the sacrificial Enter,
// the account line and its Enter, the Backspaces that take a line back). The OS authorizes a key; the prompt marks and the screen only veto
// it or add conditions to it. Whether a line was entered is never read from line feeds (H6): ConPTY passes marks through ahead of the text
// it paints, and readline wraps a long line with one. It comes from marks the shell prints (an accepted mark as it takes a line: PowerShell's
// line reader, bash 4.4's PS0, zsh's preexec, fish's fish_preexec) or from the drawn screen:
//
//   agent  two answers from the OS, asked one after the other (inputHolder), both naming the same program holding the terminal's input,
//          and that program the agent: on Windows, a process on the console beside the shell's own; on macOS and Linux, the foreground
//          group's leader, started by the shell, named as the agent or a script interpreter (node, bun). And: a line was entered at the
//          shell's latest verified prompt (lineEntered), the agent's own UI is at the screen's foot, and the shell has reported no prompt
//          and printed no mark since the step began (`since`). No verified mark at all: no agent key.
//   shell  the OS, asked now with no output while it was asked, saying the shell holds the input (Windows: only the shell's own
//          processes on the console; macOS and Linux: the foreground group is the shell's), and the shell's verified prompt mark since
//          the agent's start (markFloor), or this gate's launch, still current under promptRule: on Windows a hooked prompt mark with no
//          accepted mark after it (PowerShell, Git Bash), or cmd's own prompt read whole off the settled screen; elsewhere no accepted mark
//          after it, and the screen one logical line from the mark to the cursor ending with what this gate has typed.
//
// Where the OS can't answer, nothing is typed. Every check is made synchronously in the turn the last answer resolves in, and the key is
// written in that same turn (H5-3): the lease on the terminal still held (accountSwitch.ts Lease, H5-4), the switch's deadline not
// passed, then the write. Nothing awaits between the last check and the write. Each refusal has a reason (Refusal), kept as the gate's
// lastRefusal and written to the IO's log (H6-5).
//
// The raw writer is held by this file alone (H5-5): SwitchIO has no write member, and the one wiring that has a writer arms the IO with
// armSwitchIO, which hides it under a symbol only this file holds. A module given a SwitchIO can't type into a terminal.
//
// What is left (H5-3): bytes the terminal has printed and main has not read yet can't void an answer; a program can start in the moment
// between the OS's snapshot and the write (milliseconds on macOS and Linux, under a second on Windows).
import { PROMPT_MARK_HEAD, acceptedAfter, lastPromptMark, hasPromptMark } from './shellIntegration'
import { promptsIn } from './mcpServer'
import { namesAgent, sameProgram } from './shellAlone'
import { TerminalScreen, screenSizeOf } from '../shared/terminalScreen'
import type { AgentStartRecord, OsMemo, SwitchIO } from './accountSwitch'

/** What a key is: one for the agent, or one for the shell. */
export type KeyKind = 'agent' | 'shell'

/** Why the gate wrote nothing (H6-5). */
export type Refusal =
  /** The OS could not tell who holds the input. */
  | 'no-os'
  /** The OS sees a program holding it where a shell key needs the shell (or two answers named different programs, or not the agent). */
  | 'os-program'
  /** The OS says the shell holds it, where an agent key needs the agent. */
  | 'os-shell'
  /** No verified prompt mark since the agent's start (or this gate's launch), or none at all. */
  | 'mark-stale'
  /** The shell took a line after its latest prompt mark (an accepted mark after it). */
  | 'accepted-after-prompt'
  /** The screen is not the prompt with only this gate's typing at it. */
  | 'screen-mismatch'
  /** A shell that prints no accepted mark under ConPTY (PowerShell without PSReadLine, bash before 4.4), or cmd with its own PROMPT. */
  | 'no-hook'
  /** cmd's screen never stayed quiet long enough to be read. */
  | 'unsettled'
  /** Output arrived each time the OS was asked. */
  | 'output-during-ask'
  /** No line was entered at the shell's latest prompt: the agent key would go to the shell. */
  | 'not-entered'
  /** The shell reported a prompt, or printed a mark, since the step began. */
  | 'prompt-since'
  /** The agent's own UI is not at the screen's foot. */
  | 'not-at-foot'
  /** The switch's hold on the terminal is gone. */
  | 'lease'
  /** The switch's deadline has passed. */
  | 'deadline'
  /** No terminal state to judge by: a shell given no nonce, or an IO with no writer. */
  | 'no-marks'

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
  /** How many writes went out. */
  readonly wrote: number
  /** Where the output ended when the last write went out (the launch Enter's, for what the relaunch did after it). */
  readonly lastAt: number
  /** Why the last write that went out refused, or null when the last write went out (H6-5). */
  readonly lastRefusal: Refusal | null
}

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
  /** The names the agent's program runs under, besides a script interpreter (shellAlone.ts namesAgent). */
  programs: readonly string[]
  /** Whether the agent's own UI is at the screen's foot (accountSwitch.ts agentAtFoot): an agent key's condition (c). */
  atFoot: () => boolean
}

/** How many times an ask is repeated when output arrived while it was asked, the two answers disagreed, or it could not tell. */
export const FRESH_TRIES = 3

/** How long a shell key waits for the shell's verified prompt to be current: its report and its mark can reach main in two reads, and
 *  the echo of what was typed comes after. */
export const MARK_WAIT_MS = 1000

/** cmd's quiet spell (H6-2): no output for this long before its screen is read. */
export const QUIET_MS = 200

/** How long a shell key waits for that spell at most. */
export const SETTLE_MAX_MS = 2000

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
 * Whether this terminal's own shell's verified prompt (its latest mark, since `floor`) is still current, with `draft` typed at it; null
 * when it is, else why not (H6-1..H6-3). `draft` null: anything typed at it.
 *
 *   Windows (ConPTY: marks keep their order among themselves, not with the text):
 *     cmd's own prompt (its mark carries the folder): the screen's cursor line, joined across wraps, reads exactly the folder, '>' and
 *       the draft, with nothing after the cursor. cmd prints no accepted mark; the caller lets the screen settle first.
 *     any other: a hooked prompt mark with no accepted mark after it.
 *   macOS and Linux (in-order bytes): no accepted mark after it, and from the mark's cell to the cursor one logical line (every row
 *     break a wrap) ending with the draft.
 */
export function promptRule(io: SwitchIO, id: string, floor: number | null, draft: string | null): Refusal | null {
  const out = io.output(id)
  const m = out ? lastPromptMark(out.raw) : null
  if (floor === null || !out || !m || out.end - (out.raw.length - m.at) < floor) return 'mark-stale'
  const accepted = acceptedAfter(out.raw, m.at + m.len)
  if (io.conpty === true) {
    if (m.path !== null) {
      const line = screenAt(io, id, out.raw).cursorLine()
      const head = m.path + '>'
      const ok = line !== null && line.after === '' && (draft === null ? line.before.startsWith(head) : line.before === head + draft)
      return ok ? null : 'screen-mismatch'
    }
    if (!m.hooked) return 'no-hook'
    return accepted ? 'accepted-after-prompt' : null
  }
  if (accepted) return 'accepted-after-prompt'
  const line = screenAt(io, id, out.raw).promptLine()
  return line !== null && line.oneLine && (draft === null || line.text.endsWith(draft)) ? null : 'screen-mismatch'
}

/** Whether this terminal's own shell's verified prompt (its mark since `floor`) is current, anything typed at it (promptRule). */
export function markLatest(io: SwitchIO, id: string, floor: number | null): boolean {
  return promptRule(io, id, floor, null) === null
}

/** Whether a line was entered at the shell's latest verified prompt (H6-1 agent key (b), H6-3): an accepted mark after it, in main's
 *  filter and in the output both; else, for cmd, its screen no longer on that prompt; on macOS and Linux, the screen from the mark to
 *  the cursor no longer one logical line. Null where the shell has printed no verified mark; true where its latest has left the window
 *  (a great deal was drawn after it). A shell under ConPTY with no accepted mark (PowerShell without PSReadLine) never shows one entered.
 *  The marks and the screen veto; the OS authorizes (H5-1). */
export function lineEntered(io: SwitchIO, id: string): boolean | null {
  const st = io.promptState?.(id) ?? null
  if (!st || st.marks === 0) return null
  const out = io.output(id)
  const m = out ? lastPromptMark(out.raw) : null
  if (!out || !m) return true
  if (st.entered && acceptedAfter(out.raw, m.at + m.len)) return true
  if (io.conpty === true && m.path === null) return false
  const screen = screenAt(io, id, out.raw)
  if (io.conpty === true) {
    const line = screen.cursorLine()
    return line === null || !line.before.startsWith(m.path + '>')
  }
  const line = screen.promptLine()
  return line === null || !line.oneLine
}

/** The line the shell has been typed at by this gate: what its keys leave there (Enter, the line clear, Esc and Ctrl+C empty it, a
 *  Backspace takes one character back). */
function nextDraft(draft: string, data: string): string {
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
  const { start, os, record, lease, programs, atFoot } = opts
  const writer = (io as unknown as Record<symbol, RawWrite | undefined>)[WRITER]
  const began = io.end(id)
  let wrote = 0
  let lastAt = began
  let lastRefusal: Refusal | null = null
  // What this gate's shell keys have left on the shell's line.
  let draft = ''
  // After a launch: the new agent's marks, from its Enter on.
  let launchedAt: number | null = null

  const floor = (): number | null => (launchedAt !== null ? launchedAt : markFloor(io, id, start))
  const rule = (): Refusal | null => promptRule(io, id, floor(), draft)
  const ran = (): void => {
    os.known = true
    os.runs = (os.runs ?? 0) + 1
  }
  const refuse = (kind: KeyKind, why: Refusal): false => {
    lastRefusal = why
    io.log?.(`[switch gate] ${id}: ${kind} key refused: ${why}`)
    return false
  }
  // What every key needs in the turn it is written: the lease held, the deadline not passed, a writer.
  const mayWrite = (): Refusal | null => (writer === undefined ? 'no-marks' : !lease.held() ? 'lease' : io.now() > lease.deadline ? 'deadline' : null)
  const ask = async () => (io.inputHolder ? io.inputHolder(id).catch(() => null) : null)
  // cmd's prompt is read off a settled screen (H6-2): no output for QUIET_MS. True once it is; false past SETTLE_MAX_MS.
  const settled = async (): Promise<boolean> => {
    const out = io.output(id)
    const m = out ? lastPromptMark(out.raw) : null
    if (io.conpty !== true || !m || m.path === null) return true
    const stop = io.now() + SETTLE_MAX_MS
    let end = io.end(id)
    let quietFrom = io.now()
    while (io.now() - quietFrom < QUIET_MS) {
      if (io.now() >= stop) return false
      await io.sleep(MARK_POLL_MS)
      const e = io.end(id)
      if (e !== end) {
        end = e
        quietFrom = io.now()
      }
    }
    return true
  }

  // A shell key: the verified prompt waited for a moment, then the OS asked with no output while it was asked. `put` writes the key,
  // called in the turn the last check passed: an awaited return would let other turns run between them (H5-3).
  const shellKey = async (put: () => true): Promise<boolean> => {
    let why = rule()
    for (let t = 0; why !== null && t < MARK_WAIT_MS; t += MARK_POLL_MS) {
      await io.sleep(MARK_POLL_MS)
      why = rule()
    }
    if (why !== null) return refuse('shell', why)
    let last: Refusal = 'no-os'
    for (let i = 0; i < FRESH_TRIES; i++) {
      if (!(await settled())) return refuse('shell', 'unsettled')
      const before = io.end(id)
      const h = await ask()
      if (h && !h.shell) {
        ran()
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
      return veto === null ? put() : refuse('shell', veto)
    }
    return refuse('shell', last)
  }

  // An agent key: a bracketed pair of answers naming the same program, the agent; output while they were asked is the agent's own (a
  // spinner) and voids nothing.
  const agentKey = async (since: number, put: () => true): Promise<boolean> => {
    if (!io.promptState) return refuse('agent', 'no-marks')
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
      if (!namesAgent(a, programs) || !namesAgent(b, programs) || !sameProgram(a, b)) {
        last = 'os-program'
        continue
      }
      // Synchronous from here to the write (H5-3).
      const entered = lineEntered(io, id)
      if (entered === null) return refuse('agent', 'mark-stale')
      if (!entered) return refuse('agent', 'not-entered')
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
        writer!(id, data)
        wrote++
        lease.wrote++
        lastRefusal = null
        if (kind === 'shell') draft = nextDraft(draft, data)
        if (o.launch && record) {
          record(o.launch as P)
          launchedAt = lastAt
        }
        return true
      }
      return kind === 'shell' ? shellKey(put) : agentKey(o.since ?? began, put)
    },
    get wrote() { return wrote },
    get lastAt() { return lastAt },
    get lastRefusal() { return lastRefusal },
  }
}
