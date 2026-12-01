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

/** Focus reports (ESC [ I, ESC [ O): xterm sends one each time the pane gains or loses focus, for an app that asked (ConPTY asks
 *  in every Windows terminal, so clicking the account menu sends one), and ConPTY takes them itself. No key of the user's. */
const FOCUS_ONLY = /^(?:\x1b\[[IO])+$/

const last = new Map<string, LastWrite>()
let outputEnd: (id: string) => number = () => 0

/** Where each terminal's output ends now (index.ts wires the output buffers). */
export function setLineOutputEnd(fn: (id: string) => number): void {
  outputEnd = fn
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
