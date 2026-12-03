// The last write anything but an account switch made to each terminal's PTY (1.63.4). Every such write passes one of two places, and
// both record it here: terminalManager.writeToTerminal, which carries every write main makes (the renderer's keys when they come
// through main, pastes, palette and snippet text, voice, agent submits, MCP's write_to_terminal and run_command, so the swarm
// conductor's and the phone's, the workflow engine's steps, the strict-mode ^C), and, on Windows, the pty host's direct typing, whose
// every write main is handed a copy of (index.ts handleTerminalWrite, `written`). A switch's own keys go through writeToTerminal
// marked as its own and are not recorded.
//
// What it is for: a switch types its line at the shell's prompt only where the line there is proven empty (accountSwitch.ts
// lineHeld). The record says where the output stood when the last write went in, and whether that write ended in an Enter; the
// shell's prompt report after it is the proof. An Enter alone is none: an open quote, an open block or a trailing backslash leaves
// the line held, and a shell that reports prints no report for its continuation prompt.
import { isTerminalAnswer } from '../shared/terminalAnswers'

export interface LastWrite {
  /** Where the terminal's output ended when the write went in. */
  at: number
  /** Whether the write ended in an Enter or a Ctrl+C (a CR, an LF or an ETX as its last character): a key that ends what is on
   *  the line, where the shell then draws a new prompt. */
  enter: boolean
}

/** A write made of focus reports and nothing else (ESC [ I, ESC [ O, any number of them): xterm sends one each time the pane gains
 *  or loses focus, to whatever turned focus reporting on (DECSET 1004). Ignored on every OS, because none edits the shell's line:
 *  on Windows ConPTY turns 1004 on in every terminal and takes the reports itself (so clicking the account menu sends one each
 *  time); on macOS and Linux they go only to a program that turned 1004 on, which reads them as focus news, never as text for the
 *  line. A write with anything else in it (a character before or after a report, or an ESC [ cut off from its letter by the next
 *  write) is input like any other, and recorded. */
const FOCUS_ONLY = /^(?:\x1b\[[IO])+$/

const last = new Map<string, LastWrite>()
let outputEnd: (id: string) => number = () => 0

/** Where each terminal's output ends now (index.ts wires the output buffers). */
export function setLineOutputEnd(fn: (id: string) => number): void {
  outputEnd = fn
}

/** A write a launch's wait for its prompt does not count as typed (terminalManager.ts noteTerminalWritten, OF-6): nothing, or focus
 *  reports and nothing else. Reports reach no shell's line (FOCUS_ONLY above) and draw no prompt, so counted, one sent as the user
 *  clicks away while an agent starts left the prompt stale for good, and the launch timed out at its stall card.
 *  Answers to queries are counted on purpose, unlike writeEnds: since TERMQUERY none passes the two places that count (the pane
 *  answers no query, TerminalPane.tsx swallowQueries, and the models write theirs straight to the pty: ptyHost.ts, and
 *  answerHostClient.ts deliver through terminalManager.ts's sink), so a write shaped like one there is the user's, a key that makes
 *  that shape (Shift+F3 is ESC [ 1 ; 2 R) or a paste, and needs a new prompt like any other. Anything not a string is counted too. */
export function focusOnly(data: unknown): boolean {
  return typeof data === 'string' && (data.length === 0 || FOCUS_ONLY.test(data))
}

/** What a write does to the shell's line: null where it is no input to it (nothing, the terminal's own answer to a query: the
 *  cursor's position, device attributes; a focus report), else whether it ends in an Enter or a Ctrl+C. */
export function writeEnds(data: unknown): boolean | null {
  if (typeof data !== 'string' || data.length === 0 || isTerminalAnswer(data) || FOCUS_ONLY.test(data)) return null
  return /[\r\n\u0003]$/.test(data)
}

/** A write that went to terminal `id`'s PTY from anything but a switch. */
export function noteForeignWrite(id: string, data: string): void {
  const enter = writeEnds(data)
  if (enter === null) return
  let at = 0
  try { at = outputEnd(id) } catch { /* 0: any output after it is after the write */ }
  last.set(id, { at, enter })
}

/** The last such write to terminal `id`; null where nothing has written to it since it started. */
export function lastForeignWrite(id: string): LastWrite | null {
  return last.get(id) ?? null
}

/** The terminal is gone. */
export function forgetForeignWrites(id: string): void {
  last.delete(id)
}
