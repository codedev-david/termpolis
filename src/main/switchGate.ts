// The one gate every byte the account switch types into a user's terminal goes through (HOLD-C R4 H4-1, R5 H5-1W/U): the agent's keys
// (Esc, its exit command and the Enter that enters it, the clear of its box) and the shell's (the line clear, the sacrificial Enter, the
// account line and its Enter, the Backspaces that take a line back). The OS authorizes a key; the screen and the prompt marks only veto
// it or add conditions to it:
//
//   agent  two answers from the OS, asked one after the other (inputHolder), both naming the same program holding the terminal's input,
//          and that program the agent: on Windows, a process on the console beside the shell's own; on macOS and Linux, the foreground
//          group's leader, started by the shell, named as the agent or a script interpreter (node, bun). And: the shell's latest verified
//          prompt mark (shellIntegration.ts) is followed by an entered line (a line feed or a 133;C after it), the agent's own UI is at
//          the screen's foot, and the shell has reported no prompt and printed no mark since the step began (`since`), its mark not the
//          latest thing in the terminal. No verified mark at all: no agent key.
//   shell  the OS, asked now with no output while it was asked, saying the shell holds the input (Windows: only the shell's own
//          processes on the console; macOS and Linux: the foreground group is the shell's), and the shell's verified prompt mark since
//          the agent's start (markFloor), or this gate's launch, the latest thing in the terminal under the strict grammar (markLatest):
//          after it only a line being typed, with no line feed, on the main screen, unwiped.
//
// Where the OS can't answer, nothing is typed. Every check is made synchronously in the turn the last answer resolves in, and the key is
// written in that same turn (H5-3): the lease on the terminal still held (accountSwitch.ts Lease, H5-4), the switch's deadline not
// passed, then the write. Nothing awaits between the last check and the write.
//
// The raw writer is held by this file alone (H5-5): SwitchIO has no write member, and the one wiring that has a writer arms the IO with
// armSwitchIO, which hides it under a symbol only this file holds. A module given a SwitchIO can't type into a terminal.
//
// What is left (H5-3): bytes the terminal has printed and main has not read yet can't void an answer; a program can start in the moment
// between the OS's snapshot and the write (milliseconds on macOS and Linux, under a second on Windows).
import { PROMPT_MARK_HEAD, lastPromptMark, hasPromptMark } from './shellIntegration'
import { promptsIn } from './mcpServer'
import { namesAgent, sameProgram } from './shellAlone'
import type { AgentStartRecord, OsMemo, SwitchIO } from './accountSwitch'

/** What a key is: one for the agent, or one for the shell. */
export type KeyKind = 'agent' | 'shell'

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

/** How long a shell key waits for the shell's verified prompt to be the latest thing: its report and its mark can reach main in two
 *  reads. */
export const MARK_WAIT_MS = 1000

/** How often that wait looks. */
const MARK_POLL_MS = 50

/** A screen wiped after the mark: whatever drew after the wipe is not the prompt the mark ended. */
const WIPE = /\x1b\[[23]J|\x1bc/

/** The alternate screen entered or left. */
const ALT_SCREEN = /\x1b\[\?(?:1049|1047|47)([hl])/g

/** Escape sequences: OSC (to BEL or ST), CSI, and the two-character ones. */
const ESCAPES = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-_]/g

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

/** The strict grammar (HOLD-C R5 H5-1W/U): what follows a verified prompt mark is that prompt still waiting, the line being typed at it
 *  and nothing more. Every mark ends its prompt (shellIntegration.ts), so a line feed after it is a line entered, or a program's output;
 *  the alternate screen is a program's, and a wipe is no prompt's. `conpty` (Windows): ConPTY passes the mark through ahead of the line
 *  break it paints before the prompt, so a line feed counts only once text has followed the mark (shellIntegration.ts PromptMarkOptions);
 *  a line is entered by typing it, so its text comes first. */
export function onlyDraftAfter(after: string, conpty = false): boolean {
  const switches = [...after.matchAll(ALT_SCREEN)]
  if (switches.length > 0 && switches[switches.length - 1][1] === 'h') return false
  if (WIPE.test(after)) return false
  const text = after.replace(ESCAPES, '')
  if (!conpty) return !text.includes('\n')
  const first = text.search(/[^\x00-\x1f\x7f]/)
  return first < 0 || !text.includes('\n', first)
}

/** Whether this terminal's own shell's verified prompt (its mark since `floor`) is the latest thing in it, under the strict grammar. */
export function markLatest(io: SwitchIO, id: string, floor: number | null): boolean {
  const after = afterMark(io, id, floor)
  return after !== null && onlyDraftAfter(after, io.conpty === true)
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
  // After a launch: the new agent's marks, from its Enter on.
  let launchedAt: number | null = null

  const floor = (): number | null => (launchedAt !== null ? launchedAt : markFloor(io, id, start))
  const latest = (): boolean => markLatest(io, id, floor())
  const ran = (): void => {
    os.known = true
    os.runs = (os.runs ?? 0) + 1
  }
  // What every key needs in the turn it is written: the lease held, the deadline not passed, a writer.
  const mayWrite = (): boolean => writer !== undefined && lease.held() && io.now() <= lease.deadline
  const ask = async () => (io.inputHolder ? io.inputHolder(id).catch(() => null) : null)

  // A shell key: the verified mark waited for a moment, then the OS asked with no output while it was asked. `put` writes the key, called
  // in the turn the last check passed: an awaited return would let other turns run between them (H5-3).
  const shellKey = async (put: () => true): Promise<boolean> => {
    for (let t = 0; t < MARK_WAIT_MS && !latest(); t += MARK_POLL_MS) await io.sleep(MARK_POLL_MS)
    if (!latest()) return false
    for (let i = 0; i < FRESH_TRIES; i++) {
      const before = io.end(id)
      const h = await ask()
      if (h && !h.shell) {
        ran()
        return false
      }
      // Synchronous from here to the write (H5-3).
      if (h === null || io.end(id) !== before) continue
      return latest() && mayWrite() && put()
    }
    return false
  }

  // An agent key: a bracketed pair of answers naming the same program, the agent; output while they were asked is the agent's own (a
  // spinner) and voids nothing.
  const agentKey = async (since: number, put: () => true): Promise<boolean> => {
    if (!io.promptState) return false
    for (let i = 0; i < FRESH_TRIES; i++) {
      const a = await ask()
      if (a?.shell) return false
      const b = a ? await ask() : null
      if (b?.shell) return false
      if (!a || !b) continue
      ran()
      if (!namesAgent(a, programs) || !namesAgent(b, programs) || !sameProgram(a, b)) continue
      // Synchronous from here to the write (H5-3).
      const marks = io.promptState(id)
      if (!marks || marks.marks === 0 || !marks.entered) return false
      const out = io.outputFrom(id, since)
      if (promptsIn(out).length > 0 || hasPromptMark(out) || markLatest(io, id, 0)) return false
      return atFoot() && mayWrite() && put()
    }
    return false
  }

  return {
    write(kind, data, o = {}) {
      const put = (): true => {
        lastAt = io.end(id)
        writer!(id, data)
        wrote++
        lease.wrote++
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
  }
}
