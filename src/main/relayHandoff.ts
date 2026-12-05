// AUTORELAY (1.63.6): the handoff note travels from the old Claude session to the new one through Termpolis,
// never through a search and never by typing it.
//
// 1. The old session writes its note with memory_write; main keeps it as a PENDING handoff for that terminal,
//    under a fresh random nonce, in a file of its own (createPending).
// 2. The new session is launched with TERMPOLIS_RELAY_NONCE=<nonce> in its environment. Termpolis's one memory
//    hook (memory-primer-hook.cjs, SessionStart) forwards the nonce in its memory_primer call, and main hands the
//    note back exactly once (consumePending): the file is claimed by an atomic rename, so a second session, a
//    session started by hand in that terminal (no nonce) or one in another terminal never gets it. A pending
//    handoff not claimed within PENDING_TTL_MS is dropped.
// 3. The injected text ends with a marker made from a hash of the note. The receipt (receiptFrom) reads the new
//    session's own transcript: the nonce and the marker in its SessionStart additional context, and a first
//    assistant turn begun. A note cut off on the way has no marker, so it counts as a miss.
// Nothing here truncates a note: one over RELAY_NOTE_MAX_CHARS is refused, and the caller asks once for a
// shorter one.

import { createHash, randomBytes } from 'crypto'
import { promises as fsp } from 'fs'
import { join } from 'path'
import { RELAY_NOTE_MAX_CHARS } from '../shared/relayLaunch'

export { RELAY_NOTE_MAX_CHARS, RELAY_FIRST_PROMPT } from '../shared/relayLaunch'

/** How long a pending handoff waits for its session. */
export const PENDING_TTL_MS = 5 * 60_000

export interface PendingHandoff {
  terminalId: string
  nonce: string
  note: string
  marker: string
  createdAt: number
  /** The old session, for Go back (claude --resume <id>). */
  oldSessionId: string | null
}

export type CreateResult = { ok: true; nonce: string; marker: string } | { ok: false; reason: 'empty' | 'too-long' | 'bad-terminal' | 'unwritable' }

const TERMINAL_ID = /^[\w-]{1,128}$/
const NONCE = /^[0-9a-f]{32}$/

/** The end marker for a note: a hash of exactly that text. */
export function endMarker(note: string): string {
  return `[termpolis-handoff-end ${createHash('sha256').update(note, 'utf8').digest('hex').slice(0, 16)}]`
}

function fileFor(dir: string, terminalId: string, nonce: string): string {
  return join(dir, `${terminalId}.${nonce}.json`)
}

/** Keep the note as this terminal's pending handoff. Any older pending handoff for the terminal is dropped. */
export async function createPending(
  dir: string,
  input: { terminalId: string; note: string; oldSessionId: string | null },
  now: number = Date.now(),
  nonce: string = randomBytes(16).toString('hex'),
): Promise<CreateResult> {
  const note = input.note.trim()
  if (!TERMINAL_ID.test(input.terminalId)) return { ok: false, reason: 'bad-terminal' }
  if (!note) return { ok: false, reason: 'empty' }
  if (note.length > RELAY_NOTE_MAX_CHARS) return { ok: false, reason: 'too-long' }
  const marker = endMarker(note)
  const pending: PendingHandoff = { terminalId: input.terminalId, nonce, note, marker, createdAt: now, oldSessionId: input.oldSessionId }
  try {
    await fsp.mkdir(dir, { recursive: true })
    await dropPending(dir, input.terminalId)
    const target = fileFor(dir, input.terminalId, nonce)
    const tmp = `${target}.tmp-${randomBytes(4).toString('hex')}`
    await fsp.writeFile(tmp, JSON.stringify(pending), 'utf8')
    await fsp.rename(tmp, target)
    return { ok: true, nonce, marker }
  } catch {
    return { ok: false, reason: 'unwritable' }
  }
}

/** Drop every pending handoff of one terminal (a cancel, a new handoff, the pane closing). */
export async function dropPending(dir: string, terminalId: string): Promise<void> {
  let names: string[] = []
  try { names = await fsp.readdir(dir) } catch { return }
  await Promise.all(names.filter((n) => n.startsWith(`${terminalId}.`) && n.endsWith('.json')).map((n) => fsp.rm(join(dir, n), { force: true }).catch(() => {})))
}

/**
 * Every file operation a claim makes. The app always uses the real ones; relayHandoff.test.ts passes its own to
 * model a filesystem that picks no winner (OF-2).
 */
export interface ClaimFs {
  rename: (from: string, to: string) => Promise<void>
  readFile: (file: string) => Promise<string>
  rm: (file: string) => Promise<void>
}

const realClaimFs: ClaimFs = {
  rename: (from, to) => fsp.rename(from, to),
  readFile: (file) => fsp.readFile(file, 'utf8'),
  rm: (file) => fsp.rm(file, { force: true }),
}

/**
 * Hand the pending note to the session that carries its nonce, once. The rename is the claim: of two callers
 * only one renames the file, and the other finds nothing. Null for a missing, used, expired or unreadable one.
 * `keptAt`: when the relay last kept the note alive (it waits on a question in the new session), from main's memory
 * only; the note's life then runs from there. A restart loses it, and the note has its plain life again.
 */
export async function consumePending(
  dir: string,
  terminalId: unknown,
  nonce: unknown,
  now: number = Date.now(),
  keptAt?: number,
  claimFs: ClaimFs = realClaimFs,
): Promise<PendingHandoff | null> {
  if (typeof terminalId !== 'string' || !TERMINAL_ID.test(terminalId)) return null
  if (typeof nonce !== 'string' || !NONCE.test(nonce)) return null
  const file = fileFor(dir, terminalId, nonce)
  const claimed = `${file}.claimed-${randomBytes(4).toString('hex')}`
  try { await claimFs.rename(file, claimed) } catch { return null }
  try {
    const p = JSON.parse(await claimFs.readFile(claimed)) as PendingHandoff
    if (p.terminalId !== terminalId || p.nonce !== nonce) return null
    if (typeof p.note !== 'string' || p.marker !== endMarker(p.note)) return null
    const from = typeof keptAt === 'number' && keptAt > p.createdAt ? keptAt : p.createdAt
    if (!(now - p.createdAt >= 0 && now - from <= PENDING_TTL_MS)) return null
    return p
  } catch {
    return null
  } finally {
    await claimFs.rm(claimed).catch(() => {})
  }
}

/** The SessionStart context the new session is given: the note whole, then its marker and the nonce. */
export function injectedText(p: Pick<PendingHandoff, 'note' | 'marker' | 'nonce'>): string {
  return [
    'Handoff from the previous session in this terminal (Termpolis fresh session). Continue the work it describes.',
    '',
    p.note,
    '',
    `${p.marker} relay ${p.nonce}`,
  ].join('\n')
}

export interface Receipt {
  /** The nonce and the end marker both reached the session's SessionStart context. */
  delivered: boolean
  /** A first assistant turn has begun after it. */
  turnBegun: boolean
  /** The new session's id, from its transcript. */
  sessionId: string | null
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((c) => (typeof c === 'string' ? c : c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : '')).join('\n')
  return ''
}

/** What the new session's transcript (JSONL text) shows of the handoff. */
export function receiptFrom(jsonl: string, nonce: string, marker: string): Receipt {
  const r: Receipt = { delivered: false, turnBegun: false, sessionId: null }
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue
    let o: { type?: string; sessionId?: unknown; isSidechain?: boolean; attachment?: { type?: string; hookEvent?: string; content?: unknown }; message?: { model?: string } }
    try { o = JSON.parse(line) } catch { continue }
    if (!r.sessionId && typeof o.sessionId === 'string') r.sessionId = o.sessionId
    const a = o.attachment
    if (!r.delivered && o.type === 'attachment' && a?.type === 'hook_additional_context' && a.hookEvent === 'SessionStart') {
      const text = textOf(a.content)
      if (text.includes(marker) && text.includes(`relay ${nonce}`)) r.delivered = true
    }
    if (r.delivered && o.type === 'assistant' && !o.isSidechain && o.message?.model !== '<synthetic>') r.turnBegun = true
  }
  return r
}
