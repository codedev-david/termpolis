// AUTORELAY (1.63.6): main's side of an automatic fresh session, between the renderer that runs it and the memory
// hook that delivers the note (relayHandoff.ts has the file format and the claim).
//
// prepare: the old session printed the id of its handoff note; the note is read by that id (never by a search),
//          must be newer than the request for it, and becomes the terminal's pending handoff under a fresh nonce.
// claim:   the memory hook of the new session forwards the nonce at SessionStart; the note is handed out once, and
//          the session id and transcript path it came with are kept for the receipt.
// receipt: what the new session's own transcript shows: nothing yet, the note delivered (nonce and end marker in
//          its SessionStart context), or the first assistant turn begun after it.
// late:    RELAYFIX (1.65.2): the claimed text is kept until the receipt sees it in the new session. When the
//          SessionStart hook gave up before main answered (the note claimed, then lost: three relays on 2026-12-09),
//          the session's prompt hook asks with the same nonce and gets it then, while the transcript still lacks it,
//          at most LATE_DELIVERIES times (RELAYFIX A6: a fresh session already working gets it on its next message).
// cancel:  a cancelled or failed relay drops the pending note, so nothing can claim it later.

import { basename, isAbsolute } from 'path'
import { readFrom } from './claudeBusy'
import { createPending, consumePending, dropPending, injectedText, receiptFrom, PENDING_TTL_MS, type CreateResult } from './relayHandoff'

export type PrepareResult = CreateResult | { ok: false; reason: 'no-note' | 'old-note' | 'memory-unavailable' }

export type RelayReceiptState =
  /** No relay of this nonce for the terminal in this run of Termpolis. */
  | { state: 'unknown' }
  /** Prepared; no session has claimed the note yet. */
  | { state: 'waiting' }
  /** Handed to a session; its transcript does not show the note yet (or can't be read). */
  | { state: 'claimed'; sessionId: string | null }
  /** The note and its end marker are in the new session's SessionStart context. */
  | { state: 'delivered'; sessionId: string }
  /** ... and its first assistant turn has begun. */
  | { state: 'begun'; sessionId: string }

export interface RelayServiceDeps {
  /** Where pending notes are kept (under userData). */
  dir: string
  /** The stored note of that id, or null. Throws while memory is unavailable. */
  noteById: (id: string) => Promise<{ content: string; ts: number } | null>
  /** Up to `max` bytes from the start of a file as text, or null when it can't be read. */
  readHead?: (file: string, max: number) => Promise<string | null>
  now?: () => number
}

/** How much of the new transcript the receipt reads: its first lines are all it needs. */
export const RECEIPT_READ_BYTES = 4 * 1024 * 1024
const MEMORY_ID = /^mem-\d{10,}-\d+-[0-9a-f]{6}$/
const SESSION_ID = /^[\w-]{1,128}$/

async function readHeadOf(file: string, max: number): Promise<string | null> {
  const buf = await readFrom(file, 0, max)
  return buf && buf.toString('utf8')
}

interface Relay {
  nonce: string
  marker: string
  claimed: { sessionId: string | null; transcript: string | null } | null
  /** The text handed out at the claim, until the receipt sees it delivered or the first prompt has taken it. */
  held?: string | null
  /** How many more times `late` may hand the held text out. */
  lateLeft?: number
  /** When the note was made pending, and when the relay last kept it alive (keep). Memory only. */
  since: number
  keptAt?: number
}

/** How many times a claimed note may be handed out again on a prompt while the transcript lacks it. */
export const LATE_DELIVERIES = 3

export function createRelayService(deps: RelayServiceDeps) {
  const now = deps.now ?? Date.now
  const readHead = deps.readHead ?? readHeadOf
  const relays = new Map<string, Relay>()

  return {
    /** Make the note of `memoryId` the terminal's pending handoff. `askedAt` is when the old session was asked to
     *  write it: an older note (an id it echoed from earlier) is refused. */
    async prepare(terminalId: string, memoryId: unknown, oldSessionId: unknown, askedAt: number): Promise<PrepareResult> {
      if (typeof memoryId !== 'string' || !MEMORY_ID.test(memoryId)) return { ok: false, reason: 'no-note' }
      let note: { content: string; ts: number } | null
      try { note = await deps.noteById(memoryId) } catch { return { ok: false, reason: 'memory-unavailable' } }
      if (!note || typeof note.content !== 'string') return { ok: false, reason: 'no-note' }
      if (!(note.ts >= askedAt)) return { ok: false, reason: 'old-note' }
      const old = typeof oldSessionId === 'string' && SESSION_ID.test(oldSessionId) ? oldSessionId : null
      relays.delete(terminalId)
      const since = now()
      const r = await createPending(deps.dir, { terminalId, note: note.content, oldSessionId: old }, since)
      if (r.ok) relays.set(terminalId, { nonce: r.nonce, marker: r.marker, claimed: null, since })
      return r
    },

    /** The memory hook's claim: the text to inject, once, or null. */
    async claim(terminalId: unknown, nonce: unknown, sessionId: unknown, transcriptPath: unknown): Promise<string | null> {
      const held = typeof terminalId === 'string' ? relays.get(terminalId) : undefined
      const p = await consumePending(deps.dir, terminalId, nonce, now(), held && held.nonce === nonce ? held.keptAt : undefined)
      if (!p) return null
      const sid = typeof sessionId === 'string' && SESSION_ID.test(sessionId) ? sessionId : null
      // Only the session's own transcript is read later: an absolute path whose file is named by that session id.
      const transcript = sid && typeof transcriptPath === 'string' && isAbsolute(transcriptPath) && basename(transcriptPath) === `${sid}.jsonl` ? transcriptPath : null
      const r = relays.get(p.terminalId)
      const text = injectedText(p)
      if (r && r.nonce === p.nonce) { r.claimed = { sessionId: sid, transcript }; r.held = text }
      return text
    },

    /** A prompt hook of the session that claimed the note: the same text again when its transcript doesn't show the
     *  note (the SessionStart hook gave up before the answer came), at most LATE_DELIVERIES times; otherwise null. */
    async late(terminalId: unknown, nonce: unknown, sessionId: unknown): Promise<string | null> {
      const r = typeof terminalId === 'string' ? relays.get(terminalId) : undefined
      if (!r || typeof nonce !== 'string' || r.nonce !== nonce || !r.claimed || !r.held) return null
      if (typeof sessionId !== 'string' || (r.claimed.sessionId !== null && r.claimed.sessionId !== sessionId)) return null
      const text = r.held
      r.lateLeft = (r.lateLeft ?? LATE_DELIVERIES) - 1
      if (r.lateLeft <= 0) r.held = null
      const { transcript } = r.claimed
      const head = transcript ? await readHead(transcript, RECEIPT_READ_BYTES) : null
      if (head !== null && receiptFrom(head, nonce, r.marker).delivered) { r.held = null; return null }
      return text
    },

    async receipt(terminalId: string, nonce: string): Promise<RelayReceiptState> {
      const r = relays.get(terminalId)
      if (!r || r.nonce !== nonce) return { state: 'unknown' }
      if (!r.claimed) return { state: 'waiting' }
      const { sessionId, transcript } = r.claimed
      if (!transcript || !sessionId) return { state: 'claimed', sessionId }
      const text = await readHead(transcript, RECEIPT_READ_BYTES)
      if (text === null) return { state: 'claimed', sessionId }
      const got = receiptFrom(text, nonce, r.marker)
      if (!got.delivered) return { state: 'claimed', sessionId }
      r.held = null
      return got.turnBegun ? { state: 'begun', sessionId } : { state: 'delivered', sessionId }
    },

    /** The relay waits on a question in the new session: its unclaimed note lives PENDING_TTL_MS from now. A note
     *  already past its life is never brought back. */
    keep(terminalId: string, nonce: string): boolean {
      const r = relays.get(terminalId)
      if (!r || r.nonce !== nonce || r.claimed) return false
      const t = now()
      if (!(t - (r.keptAt ?? r.since) <= PENDING_TTL_MS)) return false
      r.keptAt = t
      return true
    },

    async cancel(terminalId: string): Promise<void> {
      relays.delete(terminalId)
      await dropPending(deps.dir, terminalId)
    },
  }
}

export type RelayService = ReturnType<typeof createRelayService>
