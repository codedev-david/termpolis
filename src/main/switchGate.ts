// The one gate every byte the account switch types into a user's terminal goes through (HOLD-C R4, H4-1): the agent's keys (Esc, its
// exit command and the Enter that enters it, the clear of its box) and the shell's (the line clear, the sacrificial Enter, the account
// line and its Enter, the Backspaces that take a line back). Each write asks, right before it, for a fresh word of the kind the key needs:
//
//   agent  the OS, asked now, sees a program in the terminal, with no output while it was asked (H4-2), and the shell has reported no
//          prompt since the step began (`since`) and holds no verified prompt as the latest thing in the terminal.
//   shell  the terminal's own shell's verified prompt mark (shellIntegration.ts PROMPT_MARK, H4-3) since the agent's recorded start is
//          the latest thing in the terminal: nothing drawn after it but the prompt and what this gate typed at it; with no start
//          recorded, the mark (which may be the one the agent was started at) and the OS, asked now as above, saying only the shell is
//          left; or, with no such mark, the OS's "only the shell" after the agent was seen running (F4).
//
// Nothing else authorizes a key: a prompt report without the mark (a nested shell's, an agent's, a captured log's) can only veto, and
// a screen's word can only veto. A key refused is not written, and the caller types nothing more (`wrote` says whether anything went
// out before). The one write in this file is the only write the switch makes to a user's terminal; the static test in
// tests/electron/switchGate.test.ts fails on any other.
//
// What is left between the word and the key (H4-2): the OS's snapshot is taken inside the ask, and the key is written synchronously as
// the ask's promise resolves; output that arrives during the ask voids the answer. A program can still change in the moment between
// the snapshot and the write: milliseconds on macOS and Linux, under a second on Windows (the helper's teardown and the IPC back). A
// verified mark is read synchronously right before the write; what can change between is a program started at that prompt in the same
// moment, by the user typing at it while the switch holds the terminal (the relaunch lock drops what is typed then).
import { PROMPT_MARK } from './shellIntegration'
import { promptDrawnLast, promptsIn } from './mcpServer'
import type { AgentStartRecord, OsMemo, SwitchIO } from './accountSwitch'

/** What a key is: one for the agent, or one for the shell. */
export type KeyKind = 'agent' | 'shell'

export interface GateWriteOptions {
  /** An agent key: the shell must have reported no prompt since this offset (the step's start, or the exit command's). */
  since?: number
  /** The launch line's Enter: what the gate records once it is written (H4-6), the record's payload. */
  launch?: object
}

export interface SwitchGate {
  /** Writes `data` if a fresh word of `kind` authorizes it now; false, and nothing written, if none does. */
  write(kind: KeyKind, data: string, opts?: GateWriteOptions): Promise<boolean>
  /** How many writes went out. */
  readonly wrote: number
  /** Where the output ended when the last write went out (the launch Enter's, for what the relaunch did after it). */
  readonly lastAt: number
  /** The program the launch started was seen (its own output since the Enter): the OS's "only the shell" since is its end (F4). */
  sawLaunched?(): void
}

/** How many times an ask is repeated when output arrived while it was asked (H4-2), or it could not tell (a hiccup). */
export const FRESH_TRIES = 3

/** How long a shell key waits for the shell's next verified prompt where this terminal's shell marks its prompts: its report and its
 *  mark can reach main in two reads. */
export const MARK_WAIT_MS = 1000

/** How often that wait looks. */
const MARK_POLL_MS = 50

/** A screen wiped after the mark: whatever drew after the wipe is not the prompt the mark began. */
const WIPE = /\x1b\[[23]J|\x1bc/

/** Characters that draw (control keys move or clear, and take no room). */
const printable = (data: string): number => data.replace(/[\x00-\x1f\x7f]/g, '').length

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
  if (out.raw.lastIndexOf(PROMPT_MARK, cut - PROMPT_MARK.length) >= 0) return from
  const first = out.raw.indexOf(PROMPT_MARK, cut)
  return first < 0 ? null : out.end - (out.raw.length - first) + 1
}

/** The latest verified prompt mark at or after the absolute offset `floor`: the output held, where in it the mark is, and its absolute
 *  offset. Null for none (or `floor` null). */
function lastMark(io: SwitchIO, id: string, floor: number | null): { raw: string; at: number; abs: number } | null {
  if (floor === null) return null
  const out = io.output(id)
  if (!out) return null
  const at = out.raw.lastIndexOf(PROMPT_MARK)
  if (at < 0) return null
  const abs = out.end - (out.raw.length - at)
  return abs < floor ? null : { raw: out.raw, at, abs }
}

/** The output after the latest verified prompt mark since `floor`, or null for none: what a veto is judged on (H4-4). */
export function afterMark(io: SwitchIO, id: string, floor: number | null): string | null {
  const m = lastMark(io, id, floor)
  return m ? m.raw.slice(m.at + PROMPT_MARK.length) : null
}

/** Whether this terminal's own shell's verified prompt (its mark since `floor`) is the latest thing in it: nothing drawn after the mark
 *  but the prompt, on the main screen, unwiped, and what was typed at it (`typed`: where each key went out and how many characters of it
 *  draw), in the rows those take (H4-3, H4-4). */
export function markLatest(io: SwitchIO, id: string, floor: number | null, typed: ReadonlyArray<{ at: number; n: number }> = []): boolean {
  const m = lastMark(io, id, floor)
  if (!m) return false
  const after = m.raw.slice(m.at + PROMPT_MARK.length)
  if (WIPE.test(after)) return false
  const n = typed.reduce((sum, w) => (w.at >= m.abs ? sum + w.n : sum), 0)
  const size = io.size(id)
  return promptDrawnLast(after, size, n > 0 ? Math.ceil(n / (size?.cols || 80)) : 0)
}

/**
 * The gate for one terminal for one switch step. `start` is the agent's recorded start: verified marks count from it (markFloor), and
 * its `seenUpAt` is the agent seen running. `os` is the switch's memo of the OS's word: an OS that has said "still running" has seen the
 * agent. `record` is what an authorized launch Enter records (H4-6).
 */
export function switchGate<P extends object>(io: SwitchIO, id: string, opts: { start?: AgentStartRecord; os: OsMemo; record?: (payload: P) => void }): SwitchGate {
  const { start, os, record } = opts
  const began = io.end(id)
  let wrote = 0
  let lastAt = began
  const typed: Array<{ at: number; n: number }> = []
  // After a launch: the new agent's, from its Enter on, and the OS's "still running" answers counted from then.
  let launchedAt: number | null = null
  let runsAtLaunch = 0
  let launchSeen = false

  const floor = (): number | null => (launchedAt !== null ? launchedAt : markFloor(io, id, start))
  const latest = (): boolean => markLatest(io, id, floor(), typed)
  // The agent seen running: its start says so, or the OS said a program runs (since the launch, after one).
  const seen = (): boolean => (launchedAt !== null ? launchSeen || (os.runs ?? 0) > runsAtLaunch : start?.seenUpAt !== undefined || os.known)
  // Marks count from a point known to be after the agent's start: its record's, or this gate's launch.
  const vouched = (): boolean => start !== undefined || launchedAt !== null

  // The OS's answer, asked now, with no output while it was asked: null where it can't tell, or output kept arriving.
  const freshOs = async (): Promise<boolean | null> => {
    if (!io.shellAlone) return null
    for (let i = 0; i < FRESH_TRIES; i++) {
      const before = io.end(id)
      const alone = await io.shellAlone(id, true).catch(() => null)
      if (io.end(id) !== before || alone === null) continue
      if (alone === false) {
        os.known = true
        os.runs = (os.runs ?? 0) + 1
      }
      return alone
    }
    return null
  }

  // The shell's verified prompt the latest thing now; where this terminal's shell marks its prompts, its next one is waited for a
  // moment (its report and its mark can come apart).
  const markedNow = async (): Promise<boolean> => {
    if (latest()) return true
    if (afterMark(io, id, 0) === null) return false
    for (let t = 0; t < MARK_WAIT_MS; t += MARK_POLL_MS) {
      await io.sleep(MARK_POLL_MS)
      if (latest()) return true
    }
    return false
  }

  const authorized = async (kind: KeyKind, since: number): Promise<boolean> => {
    if (kind === 'shell') {
      const marked = await markedNow()
      if (marked && vouched()) return true
      return (await freshOs()) === true && (marked || seen())
    }
    if ((await freshOs()) !== false) return false
    const out = io.outputFrom(id, since)
    return !latest() && promptsIn(out).length === 0 && !out.includes(PROMPT_MARK)
  }

  return {
    async write(kind, data, o = {}) {
      if (!(await authorized(kind, o.since ?? began))) return false
      lastAt = io.end(id)
      io.write(id, data)
      wrote++
      typed.push({ at: lastAt, n: printable(data) })
      if (o.launch && record) {
        record(o.launch as P)
        launchedAt = lastAt
        runsAtLaunch = os.runs ?? 0
        launchSeen = false
      }
      return true
    },
    get wrote() { return wrote },
    get lastAt() { return lastAt },
    sawLaunched() { launchSeen = true },
  }
}
