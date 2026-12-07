// 1.64.1: the automatic fresh session's handoff note, written in the background. A hidden fork of the pane's session
// (claude -p --resume <id> --fork-session --no-session-persistence) reads the whole conversation and replies with the
// note as plain text; main saves it to memory and makes it the pane's pending handoff. Nothing is typed into the pane,
// so the user never sees a handoff prompt or a memory id, and the session itself is untouched: the fork writes no
// transcript, runs no hooks (a settings file with disableAllHooks), has no tools and no MCP servers, and runs in plan
// mode. A failed or empty fork is retried once; a note over RELAY_NOTE_MAX_CHARS UTF-8 bytes is asked for once more,
// shorter, and if that fails too the first note is cut to the limit with a line saying so, so the relay still runs.
import { win32, posix } from 'path'
import { PROMPT_TOKEN, cleanReviewText } from './secondOpinion'
import { RELAY_NOTE_MAX_CHARS } from '../shared/relayLaunch'

/** The fork's whole job, as its prompt (the conversation is its only source). */
export const HANDOFF_NOTE_PROMPT =
  'Termpolis is starting a fresh session to carry on this work, and this conversation is its only source. Write the ' +
  'handoff note the fresh session will start from: the goal, what is done, the exact next step, the files and ' +
  'commands involved, decisions made and why, and open questions. Write it for a reader who has seen none of this ' +
  'conversation. Plain text, under 6000 characters. Reply with the note only: no preamble, and no tool calls.'
/** Asked once when the note was over the limit. */
export const HANDOFF_SHORTEN_PROMPT =
  'Termpolis is starting a fresh session to carry on this work, and this conversation is its only source. Write a ' +
  'short handoff note for it: the goal, the exact next step, the files involved and anything still open. Plain text, ' +
  'under 3500 characters. Reply with the note only: no preamble, and no tool calls.'
/** How long one fork may run. A 120k-token session forked in about 11 s when measured; this is the ceiling. */
export const FORK_TIMEOUT_MS = 180_000
/** Runs of the fork before the write fails (a failed or empty run is retried). */
export const FORK_TRIES = 2
/** The fork's --settings file: no hooks at all, so no SessionStart, Stop or user hook runs for it. */
export const FORK_SETTINGS = JSON.stringify({ disableAllHooks: true })
const CUT_LINE = '\n\n[Termpolis cut this note at the size limit.]'

/** A model id safe on a command line, or null. */
export function safeModel(m: unknown): string | null {
  return typeof m === 'string' && /^[A-Za-z0-9][\w.:[\]-]{0,99}$/.test(m) ? m : null
}

/** The fork's argv, with PROMPT_TOKEN where the prompt goes (secondOpinionSpawnPlan never puts it on a command line). */
export function forkArgs(sessionId: string, model: string | null, settingsFile: string): string[] {
  const m = safeModel(model)
  return [
    '--resume', sessionId, '--fork-session', '--no-session-persistence',
    '--permission-mode', 'plan', '--tools', '', '--strict-mcp-config',
    '--settings', settingsFile, '--output-format', 'json',
    ...(m ? ['--model', m] : []),
    '-p', PROMPT_TOKEN,
  ]
}

/** The note in the fork's JSON output (its last top-level object's string `result`), cleaned; null when there is none. */
export function noteFromForkOutput(stdout: string): string | null {
  const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{'))
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    let o: unknown
    try { o = JSON.parse(lines[i]) } catch { continue }
    if (!o || typeof o !== 'object' || Array.isArray(o)) continue
    const r = o as Record<string, unknown>
    if (r.is_error === true || typeof r.result !== 'string') return null
    const note = cleanReviewText(r.result).trim()
    return note || null
  }
  return null
}

/**
 * 1.64.2: the session id the fork ran as (its JSON output's `session_id`), when it is a plain id. With
 * --no-session-persistence the fork saves no transcript; a Claude Code release that stopped honouring the flag would
 * leave <project>/<id>.jsonl beside the pane's own, and the caller checks for exactly that file.
 */
export function forkSessionId(stdout: string): string | null {
  const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{'))
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const o = JSON.parse(lines[i]) as Record<string, unknown>
      if (o && typeof o === 'object' && !Array.isArray(o)) return typeof o.session_id === 'string' && /^[\w-]{1,128}$/.test(o.session_id) ? o.session_id : null
    } catch { /* not this line */ }
  }
  return null
}

/** The transcript a fork that ran as `forkId` would have saved, next to the pane's own transcript. */
export function forkTranscriptPath(paneTranscript: string, forkId: string, win = process.platform === 'win32'): string {
  const path = win ? win32 : posix
  return path.join(path.dirname(paneTranscript), `${forkId}.jsonl`)
}

/** The drift warning to log when the fork left a transcript of its own (`exists` answers for a path), else null. */
export async function forkDriftWarning(stdout: string, sessionId: string, paneTranscript: string, exists: (path: string) => Promise<boolean>): Promise<string | null> {
  const forkId = forkSessionId(stdout)
  if (!forkId || forkId === sessionId) return null
  if (!(await exists(forkTranscriptPath(paneTranscript, forkId)).catch(() => false))) return null
  return `[termpolis][relay] drift: the handoff fork saved a transcript (${forkId}); Claude Code no longer honours --no-session-persistence`
}

/** `text` cut to at most `max` UTF-8 bytes, at a whole character, with a line saying it was cut. */
export function trimToBytes(text: string, max: number): string {
  if (Buffer.byteLength(text, 'utf8') <= max) return text
  const room = max - Buffer.byteLength(CUT_LINE, 'utf8')
  let out = ''
  let used = 0
  for (const ch of text) {
    const n = Buffer.byteLength(ch, 'utf8')
    if (used + n > room) break
    out += ch
    used += n
  }
  return out.trimEnd() + CUT_LINE
}

export type HandoffWrite =
  | { ok: true; note: string; forks: number; shortened: boolean; trimmed: boolean }
  | { ok: false; reason: 'fork-failed'; detail: string }

/** Runs the fork (through `run`, which resolves with its stdout) until it gives a note that fits. */
export async function writeHandoff(run: (prompt: string) => Promise<string>, max = RELAY_NOTE_MAX_CHARS): Promise<HandoffWrite> {
  let forks = 0
  let detail = 'no note in the output'
  const once = async (prompt: string): Promise<string | null> => {
    forks += 1
    try {
      const note = noteFromForkOutput(await run(prompt))
      if (note === null) detail = 'no note in the output'
      return note
    } catch (e) {
      detail = e instanceof Error ? e.message : String(e)
      return null
    }
  }
  let note: string | null = null
  for (let i = 0; i < FORK_TRIES && note === null; i += 1) note = await once(HANDOFF_NOTE_PROMPT)
  if (note === null) return { ok: false, reason: 'fork-failed', detail }
  if (Buffer.byteLength(note, 'utf8') <= max) return { ok: true, note, forks, shortened: false, trimmed: false }
  const shorter = await once(HANDOFF_SHORTEN_PROMPT)
  if (shorter !== null && Buffer.byteLength(shorter, 'utf8') <= max) return { ok: true, note: shorter, forks, shortened: true, trimmed: false }
  return { ok: true, note: trimToBytes(note, max), forks, shortened: true, trimmed: true }
}

/**
 * The fork's environment changes: Claude Code's config folder is the one the pane's session wrote its transcript under
 * (<config>/projects/<project>/<id>.jsonl), so the fork runs on the same sign-in and finds the session. The default
 * folder (<home>/.claude) means the variable is removed, never set: with it set, Claude Code would look for its
 * .claude.json inside the folder instead of the home folder. Termpolis's own pane variables are removed too.
 */
export function forkEnv(transcript: string, home: string, win = process.platform === 'win32'): Record<string, string | undefined> {
  const path = win ? win32 : posix
  const config = path.dirname(path.dirname(path.dirname(transcript)))
  const norm = (p: string): string => { const r = path.resolve(p); return win ? r.toLowerCase() : r }
  const isDefault = !!home && norm(config) === norm(path.join(home, '.claude'))
  return {
    CLAUDE_CONFIG_DIR: isDefault ? undefined : config,
    TERMPOLIS_TERMINAL_ID: undefined,
    TERMPOLIS_RELAY_NONCE: undefined,
    CLAUDECODE: undefined,
    CLAUDE_CODE_ENTRYPOINT: undefined,
  }
}
