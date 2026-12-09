// v1.55.0 relay: hand a long Claude session on to a fresh one at a cold-cache boundary (after a
// compaction the prompt cache is cold anyway, so a new session costs no extra cache write).
//
// The running agent writes a handoff note into Termpolis memory and replies with its id. Then the
// agent is quit the same way the model picker quits it (Ctrl+C x3, then the OS says only the shell
// is left), and a new session starts on the chosen model. Nothing is timed by a fixed sleep: the id
// is polled for until a deadline, and the quit waits on shellAlone. If no id appears, nothing is
// quit: the agent keeps running and the caller says why.
//
// AUTORELAY (1.63.6): the new session is never told an id to search for. Main keeps the note pending under a
// nonce; the launch line puts that nonce in the new process's environment (shared/relayLaunch.ts), Termpolis's
// memory hook claims the note at SessionStart, and the first prompt is a fixed sentence (RELAY_FIRST_PROMPT).

import { aloneNow, EXIT_CEILING_MS, EXIT_POLL_MS, PROMPT_SETTLE_MS } from '../../../shared/agentExit'
import { agentCommandIn, agentOfLaunch, carriedLaunchArgs } from '../../../shared/launchCarry'
import type { ClaudeModelWord } from '../../../shared/taskRouter'
import { relaunchCommandFor, type ModelCatalog } from './modelCatalog'
import { QUIT_PRESSES, type RelaunchIO } from './modelRelaunch'
import { stripAnsi } from './exportTerminal'
import { relayNonceLine, RELAY_FIRST_PROMPT, RELAY_NOTE_MAX_CHARS } from '../../../shared/relayLaunch'
import type { ShellFamily } from '../../../shared/agentAccounts'
import { BACKGROUND_DIALOG, EXIT_BANNER, QUIT_HINT } from '../../../shared/claudeScreenMarkers'

export const HANDOFF_PROMPT =
  'Write a handoff for a fresh session with memory_write: goal, done, next step, files, open questions. Reply only with its id.'
/** Asked once when the note was over the limit (UTF-8 bytes, HOOKCAP): main never cuts a note short. */
export const SHORTEN_PROMPT =
  `That handoff is longer than the ${RELAY_NOTE_MAX_CHARS} bytes (UTF-8) a fresh session can load whole. Write a shorter one with memory_write, keeping the next step and the files, and reply only with its id.`
/** How long the agent gets to write the note and print its id. */
export const HANDOFF_WAIT_MS = 120_000
export const HANDOFF_POLL_MS = 1_000
/** Between the pasted prompt and its Enter, so the TUI reads the Enter as a keystroke (useAutoPrimer). */
export const RELAY_SUBMIT_SETTLE_MS = 150

const BP_START = '\x1b[200~'
const BP_END = '\x1b[201~'
// swarmMemory.ts writes ids as mem-<ms>-<seq>-<6 hex>. The end is "no further hex digit", not \b: Claude
// draws its spinner word straight after the id ("…abcdefBloviating"), and \b missed 2 of 6 real captures.
const MEMORY_ID = /\bmem-\d{10,}-\d+-[0-9a-f]{6}(?![0-9a-f])/g
/** Claude Code's exit dialog when background work (a shell, an agent) is still running (2.1.33x). */
const ESC = '\x1b'

/** The last memory id in `text`, or null. The last one: the agent's reply comes after anything it echoed. */
export function handoffIdFrom(text: string | null): string | null {
  if (!text) return null
  const all = stripAnsi(text).match(MEMORY_ID)
  return all ? all[all.length - 1] : null
}

/** Which relay a launch belongs to: main's nonce, and the shell family its line is typed for. `marked` is handed where
 *  the terminal's output stands just before the line is typed, after the quit (null when that can't be read), so the
 *  new session's screen is read apart from the old one's. `quit: false`: Claude has already exited, so nothing is
 *  pressed. */
export interface RelayTicket { nonce: string; family: ShellFamily; marked?: (mark: number | null) => void; quit?: false }

/** The new session's line: the nonce in its environment, the agent's carried flags, the model when one is known, and
 *  the fixed first prompt. '' when it can't be typed here. */
export function relayLaunchLine(model: ClaudeModelWord | null, catalog: ModelCatalog | null | undefined, launchCommand: string | null | undefined, ticket: RelayTicket): string {
  const head = model
    ? relaunchCommandFor('claude', model, catalog, launchCommand, { kind: 'none' })
    : ['claude', ...carriedLaunchArgs('claude', launchCommand)].join(' ')
  if (!head) return ''
  // No quotes, $, ` or ! inside: the same text is safe in bash, PowerShell and cmd.
  return relayNonceLine(ticket.family, ticket.nonce, `${head} "${RELAY_FIRST_PROMPT}"`) ?? ''
}

const SESSION_ID = /^[\w-]{1,128}$/

/** Go back: the old session resumed with the flags Claude was started with, on the model the relay used when one is
 *  known. '' for an id that can't be typed, or a model that isn't offered. */
export function resumeLine(launchCommand: string | null | undefined, oldSessionId: string, model: ClaudeModelWord | null = null, catalog: ModelCatalog | null = null): string {
  if (!SESSION_ID.test(oldSessionId)) return ''
  if (model) return relaunchCommandFor('claude', model, catalog, launchCommand, { kind: 'id', id: oldSessionId })
  return ['claude', ...carriedLaunchArgs('claude', launchCommand), '--resume', oldSessionId].join(' ')
}

/**
 * What a line typed into a pane says about the Claude a fresh session should start like (v1.59.0):
 * - the claude command in it, when the line starts Claude bare or with a flag or a quoted prompt after it;
 * - null when it starts Claude in a way the relay can't retype faithfully: `CLAUDE_CONFIG_DIR=… claude` names an
 *   account for that one command, and a retyped plain `claude` would start on another;
 * - undefined when it says nothing, as with a prompt typed INTO Claude that begins with the word ("claude keeps timing
 *   out"), whose prose must not replace the flags Claude was started with.
 */
export function claudeLaunchIn(line: string): string | null | undefined {
  const command = agentOfLaunch(line) === 'claude' ? agentCommandIn(line) : null
  if (command && /^\S+(?:\s*$|\s+["'-])/.test(command)) return command
  if (/^\s*[A-Za-z_]\w*=\S*\s/.test(line) && /\bclaude\b/i.test(line)) return null
  return undefined
}

/** `busy`: nothing was quit because work (or the user's typing) showed up first; the relay can wait and try again. */
export type RelayResult = { started: true; id: string } | { started: false; reason: string; busy?: true }

export interface RelayIO extends RelaunchIO {
  /** Set when the user cancels; checked between polls. */
  aborted?: () => boolean
  /** Whether Claude has background work open (a background shell, agent or monitor), from its own
   *  transcript: true or false, null when it can't be told. Absent or failing reads as null, and null
   *  counts as busy: quitting then would meet Claude's "Background work is running" dialog. */
  backgroundWork?: () => Promise<boolean | null>
}

const BUSY_REASON = () =>
  `Claude has background work running, so it was not quit; the handoff is saved.`

/** Phase 1: ask for the handoff and wait for its id. Nothing is quit here. */
export async function requestHandoff(io: RelayIO, prompt: string = HANDOFF_PROMPT): Promise<RelayResult> {
  const now = io.now ?? Date.now
  let mark: number | null = null
  try { mark = io.outputMark ? await io.outputMark() : null } catch { mark = null }
  // Without a mark, every id still in the buffer would count, and an older memory id could be
  // taken for the handoff and this session quit on it.
  if (mark === null) return { started: false, reason: "Termpolis couldn't mark this terminal's output, so nothing was restarted; this session keeps running." }
  io.write(`${BP_START}${prompt}${BP_END}`)
  await io.sleep(RELAY_SUBMIT_SETTLE_MS)
  io.write('\r')
  const deadline = now() + HANDOFF_WAIT_MS
  while (now() < deadline) {
    if (io.aborted?.()) return { started: false, reason: 'The fresh session was cancelled; this one keeps running.' }
    await io.sleep(HANDOFF_POLL_MS)
    let text: string | null = null
    try { text = io.outputSince ? await io.outputSince(mark) : null } catch { text = null }
    const id = handoffIdFrom(text)
    if (id) return { started: true, id }
  }
  return { started: false, reason: 'No handoff id appeared within 2 minutes, so nothing was restarted; this session keeps running.' }
}

async function read<T>(f: (() => Promise<T>) | undefined): Promise<T | null> {
  try { return f ? await f() : null } catch { return null }
}

/** How often the screen is read for that hint after a press: the next press follows the hint within this. */
export const HINT_POLL_MS = 50
/** How long a press is watched for the hint (or the exit dialog). Under Claude's ~800 ms window, so a hint seen
 *  inside it is still answered inside it. */
export const HINT_WAIT_MS = 700
/** How long the look for background work before a later press may take: the exiting press must still land inside
 *  Claude's ~800 ms hint window. Slower (or no answer) counts as busy, and nothing more is pressed. */
export const RECHECK_MS = 250

/** 1.64.2: the screen can prove the exit where the OS cannot say. Claude has printed its exit banner and nothing has
 *  been drawn since for this long when the OS answers "can't tell"... */
export const BANNER_QUIET_MS = 2500
/** ...or for this long when the OS says something besides the shell still runs on the terminal (a leftover MCP or
 *  hook process of the session keeps the console busy long after Claude itself is gone; seen live 12-06: the shell
 *  was back at its prompt, "Resume this session with" on screen, and the relay gave up after 30 s). A Claude still
 *  tearing down swallows what is typed, and the relay's own check of the new session's start then says so. */
export const BANNER_QUIET_BUSY_MS = 8000

/** Background work at this moment: true, false, or null when the answer can't be read within `ms`. */
async function workNow(io: RelayIO, ms: number): Promise<boolean | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((r) => { timer = setTimeout(() => r(null), ms) })
  try { return await Promise.race([read(io.backgroundWork), late]) } finally { clearTimeout(timer) }
}

/**
 * Quit Claude in this pane (AUTORELAY; GOBACKRACE, measured on Claude Code 2.1.336 through a real PTY). Nothing is
 * pressed while Claude has background work open. On 2.1.336 the press that would exit then opened "Background work is
 * running · 1. Exit and stop tasks 2. Stay" and Claude never exited; on 2.1.340 (RELAYE2E, measured through a real PTY)
 * no dialog guards an agent any more: one Ctrl+C at an idle prompt stops every background agent at once ("Background
 * agents stopped", system agents_killed in the transcript) and Claude does not exit. So the transcript tracker is the
 * only guard: any open agent, or any doubt, is busy and nothing is pressed, and after a press the caller checks the
 * transcript for agents_killed (RELAYFIX A4) and says so. Otherwise each Ctrl+C is answered by what the screen
 * shows, not by a clock: at its prompt Claude prints "Press Ctrl-C again to exit", and the press after that hint is
 * the one that exits; mid-turn the first press only interrupts, and the hint follows the second. Once the exiting
 * press is sent nothing more is pressed: Claude then takes seconds (4 to 11 s measured) to hand the terminal back,
 * and every key in that time lands in the shell. At most three presses. Exited means the OS said only the shell is
 * left, and said so again PROMPT_SETTLE_MS later, the time the shell takes to draw its prompt. If the dialog shows
 * (work that started after the check), or Claude has not exited within EXIT_CEILING_MS, Esc answers it with Stay
 * and the session keeps running. Enter is never pressed there: it would stop the user's tasks. Background work is
 * asked about again before every press after the first (1.64.1): an agent the turn started late, or a notification
 * that reopened one, stops the quit with 'busy' before the press that would kill it; an answer that can't be read in
 * RECHECK_MS counts as work.
 */
export async function quitClaude(io: RelayIO): Promise<'exited' | 'busy' | 'stuck'> {
  if ((await read(io.backgroundWork)) !== false) return 'busy'
  const now = io.now ?? Date.now
  const since = async (mark: number | null): Promise<string> =>
    mark === null ? '' : stripAnsi((await read(io.outputSince ? () => io.outputSince!(mark) : undefined)) ?? '')
  const first = await read(io.outputMark)
  const dialogShown = async (): Promise<boolean> => BACKGROUND_DIALOG.test(await since(first))
  /** One Ctrl+C, then what the screen answered within HINT_WAIT_MS. */
  const press = async (): Promise<'dialog' | 'hint' | 'none'> => {
    const mark = await read(io.outputMark)
    io.write('\x03')
    const until = now() + HINT_WAIT_MS
    while (now() < until) {
      await io.sleep(HINT_POLL_MS)
      if (await dialogShown()) return 'dialog'
      if (QUIT_HINT.test(await since(mark))) return 'hint'
    }
    return 'none'
  }
  let presses = 0
  let seen: 'dialog' | 'hint' | 'none' = 'none'
  const workAgain = async (): Promise<boolean> => (await workNow(io, RECHECK_MS)) !== false
  while (presses < QUIT_PRESSES) {
    if (presses > 0 && (await workAgain())) return 'busy'
    seen = await press()
    presses++
    if (seen !== 'none') break
    // Claude's exit banner is up: it is gone, whatever the OS says. Nothing more is pressed (it would reach the shell).
    if (EXIT_BANNER.test(await since(first))) break
    // No hint: the press interrupted a turn, or this Claude draws none. Ask the OS before pressing again.
    if ((await aloneNow(io)) === true) break
  }
  if (seen === 'hint' && presses < QUIT_PRESSES) {
    if (await workAgain()) return 'busy'
    io.write('\x03')
  }
  if (seen !== 'dialog') {
    const deadline = now() + EXIT_CEILING_MS
    let bannerMark: number | null | undefined
    let quietFrom = 0
    for (;;) {
      await io.sleep(EXIT_POLL_MS)
      if (await dialogShown()) break
      const alone = await aloneNow(io)
      if (alone === true) {
        await io.sleep(PROMPT_SETTLE_MS)
        if ((await aloneNow(io)) === true) return 'exited'
      } else if (EXIT_BANNER.test(await since(first))) {
        // Claude printed its exit banner. The OS cannot confirm the exit (it can't tell, or a process other than the
        // shell lingers on the console), so the screen is the proof, once it has stopped changing.
        const at = await read(io.outputMark)
        if (at === null) bannerMark = undefined
        else if (at !== bannerMark) { bannerMark = at; quietFrom = now() }
        else if (now() - quietFrom >= (alone === false ? BANNER_QUIET_BUSY_MS : BANNER_QUIET_MS) && !(await dialogShown())) return 'exited'
      }
      if (now() >= deadline) break
    }
  }
  // Stay: the one answer to Claude's exit dialog that keeps the user's work. Harmless at a plain prompt.
  io.write(ESC)
  return (await dialogShown()) ? 'busy' : 'stuck'
}

/** Phase 2: quit the agent and start the new session on the handoff, with the relay's nonce in its environment. */
export async function launchFromHandoff(io: RelayIO, id: string, model: ClaudeModelWord | null, catalog: ModelCatalog | null | undefined, launchCommand: string | null | undefined, ticket: RelayTicket): Promise<RelayResult> {
  const line = relayLaunchLine(model, catalog, launchCommand, ticket)
  if (!line) return { started: false, reason: `That model can't be started here; the handoff is saved.` }
  if (ticket.quit !== false) {
    const quit = await quitClaude(io)
    if (quit === 'busy') return { started: false, reason: BUSY_REASON(), busy: true }
    if (quit === 'stuck') return { started: false, reason: `Claude did not quit, so nothing was typed; the handoff is saved.` }
  }
  await io.sleep(PROMPT_SETTLE_MS)
  if (ticket.marked) ticket.marked(await read(io.outputMark))
  io.write(`${line}\r`)
  return { started: true, id }
}

/** Go back: quit the fresh session the same way and resume the old one. `beforeLine` runs once the fresh session has
 *  quit, just before the line is typed (Go back reads main's clock there, to know a later session start is the old one's). */
export async function resumeOld(io: RelayIO, launchCommand: string | null | undefined, oldSessionId: string, model: ClaudeModelWord | null = null, catalog: ModelCatalog | null = null, beforeLine?: () => Promise<void>): Promise<{ started: true } | { started: false; reason: string }> {
  const line = resumeLine(launchCommand, oldSessionId, model, catalog)
  if (!line) return { started: false, reason: "That session id can't be typed here, so nothing was quit." }
  const quit = await quitClaude(io)
  if (quit === 'busy') return { started: false, reason: 'The fresh session has background work running, so it was not quit. Try Go back again when it is idle.' }
  if (quit === 'stuck') return { started: false, reason: 'The fresh session did not quit, so nothing was typed.' }
  // quitClaude's exit already held through PROMPT_SETTLE_MS: the shell has drawn its prompt.
  if (beforeLine) await beforeLine()
  io.write(`${line}\r`)
  return { started: true }
}
