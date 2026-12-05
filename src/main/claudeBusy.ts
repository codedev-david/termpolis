// AUTORELAY (1.63.6): is Claude Code in this terminal at a clean point, where an automatic fresh session can quit it
// without losing anything? Read from Claude Code's own transcript only (never an OS process listing).
//
// Background work is open from its launch until Claude's own data says it ended:
//   opened by  Bash/PowerShell run_in_background  toolUseResult.backgroundTaskId
//              Agent run in the background         toolUseResult.status 'async_launched' + agentId
//              Monitor / Workflow                  toolUseResult.taskId, ONLY when the tool_use was Monitor or Workflow.
//                                                  (Bug 1 of the first count: TaskUpdate also returns a taskId, a todo
//                                                  list id, which is not background work.)
//   closed by  a <task-notification> block with a finished <status>, wherever Claude records it: a user message, a
//              queue-operation's content, or a queued_command attachment's prompt. (Bug 2 of the first count: the last
//              two were missed, so notifications that arrived while Claude was busy never closed their task.)
//              a task_status attachment with a finished status
//              TaskStop / KillShell / KillBash naming the id
//              the CLI starting again (SessionStart startup or resume), which ended the old process and its tasks
//              a Monitor that is not persistent, past its own deadline: Claude Code stops every monitor at its
//              timeout_ms (default 300000, capped at 1800000) and we allow 60 s more. A persistent one has none.
//              The deadline is an inference: if a monitor is in fact still alive, Claude shows its "Background work
//              is running" dialog at the quit, relay.ts answers Esc (Stay) and nothing is lost.
// Queued input: queue-operation enqueue not yet dequeued or removed (popAll and clear empty it).
// A turn has ended when the last main-chain assistant message stopped with end_turn and no user message followed.
// A compaction is a main-chain system compact_boundary line (T4 run 6: on a profile connected before v1.55 the memory
// hook's PostCompact event is not installed, so the transcript is the only sign of one). Its compactMetadata.postTokens
// is the context left. A manual /compact adds no assistant line: after its boundary, the summary and the /compact
// command's own lines (caveat, command, stdout or stderr) keep the turn ended, until any other user line or a reply.

import { promises as fsp } from 'fs'

export const FINISHED = new Set(['completed', 'failed', 'killed', 'stopped', 'error', 'cancelled'])
export const MONITOR_DEFAULT_MS = 300_000
export const MONITOR_MIN_MS = 1_000
export const MONITOR_MAX_MS = 1_800_000
export const MONITOR_GRACE_MS = 60_000

const BLOCK = /<task-notification>([\s\S]*?)<\/task-notification>/g
const TASK_ID = /<task-id>([^<]+)<\/task-id>/
const STATUS = /<status>([^<]+)<\/status>/
const STOP_TOOLS = new Set(['TaskStop', 'KillShell', 'KillBash'])
const STOP_KEYS = ['task_id', 'shell_id', 'id', 'taskId'] as const

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

function textOf(c: unknown): string {
  if (typeof c === 'string') return c
  if (!Array.isArray(c)) return ''
  return c.map((p) => (!isObj(p) ? '' : p.type === 'text' ? str(p.text) : str(p.content))).join(' ')
}

/** The user lines a manual /compact writes after its boundary, none of them a new turn. */
function compactCommandLine(o: Obj, text: string): boolean {
  if (o.isCompactSummary === true) return true
  const t = text.trimStart()
  if (o.isMeta === true && t.startsWith('<local-command-caveat>')) return true
  return t.includes('<command-name>/compact</command-name>') || t.startsWith('<local-command-stdout>') || t.startsWith('<local-command-stderr>')
}

export type WorkKind = 'bash' | 'agent' | 'monitor' | 'workflow'

/** One model request of the main chain, by its message id: what it cost, for the relay's local log. */
export interface CallUsage {
  id: string
  at: number
  /** input + cache read + cache write: the context the request carried. */
  context: number
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
}

/** How many requests the log keeps from the start and the end of a session. */
export const CALLS_KEPT = 5

export class ClaudeBusyTracker {
  /** Open background work: id -> kind. */
  readonly open = new Map<string, WorkKind>()
  queued = 0
  /** The context the conversation has reached, from the last main-chain assistant usage (tokens). */
  context = 0
  turnEnded = false
  sessionId: string | null = null
  /** How many compactions the session's transcript holds, and when the last one was written (ms; null when its line had no readable time). */
  compactions = 0
  lastCompactAt: number | null = null
  /** After a manual compaction's boundary, until a reply or a user line that is not the /compact command's own. */
  private afterManualCompact = false
  /** The session's first and (so far) last CALLS_KEPT requests. */
  readonly firstCalls: CallUsage[] = []
  readonly lastCalls: CallUsage[] = []
  private readonly toolNames = new Map<string, string>()
  private readonly toolBudget = new Map<string, number | null>()
  private readonly deadlines = new Map<string, number>()

  private closeBlocks(text: string): void {
    for (const m of text.matchAll(BLOCK)) {
      const id = TASK_ID.exec(m[1])?.[1].trim()
      const status = STATUS.exec(m[1])?.[1].trim()
      if (id && status && FINISHED.has(status)) this.close(id)
    }
  }

  /** Claude writes one line per content block of a response, each with the response's usage: the last one counts. */
  private noteCall(c: CallUsage): void {
    const last = this.lastCalls.length - 1
    if (last >= 0 && this.lastCalls[last].id === c.id) {
      this.lastCalls[last] = c
      const f = this.firstCalls.findIndex((x) => x.id === c.id)
      if (f !== -1) this.firstCalls[f] = c
      return
    }
    if (this.firstCalls.length < CALLS_KEPT) this.firstCalls.push(c)
    this.lastCalls.push(c)
    if (this.lastCalls.length > CALLS_KEPT) this.lastCalls.shift()
  }

  private close(id: string): void {
    this.open.delete(id)
    this.deadlines.delete(id)
  }

  /** One parsed transcript line. `at` is when it was written (ms); the line's own timestamp when not given. */
  feed(o: unknown, at?: number): void {
    if (!isObj(o)) return
    const when = at ?? Date.parse(str(o.timestamp))
    if (typeof o.sessionId === 'string' && o.sessionId) this.sessionId = o.sessionId
    const type = o.type
    if (type === 'queue-operation') {
      const op = o.operation
      if (op === 'enqueue') this.queued += 1
      else if (op === 'dequeue' || op === 'remove') this.queued = Math.max(this.queued - 1, 0)
      else if (op === 'popAll' || op === 'clear') this.queued = 0
      this.closeBlocks(str(o.content))
      return
    }
    const att = isObj(o.attachment) ? o.attachment : {}
    const hookName = str(att.hookName)
    if (hookName.startsWith('SessionStart:startup') || hookName.startsWith('SessionStart:resume')) {
      for (const id of [...this.open.keys()]) this.close(id)
      this.queued = 0
    }
    if (att.type === 'queued_command') this.closeBlocks(str(att.prompt))
    if (att.type === 'task_status' && att.taskId != null && att.taskId !== '' && FINISHED.has(str(att.status))) this.close(String(att.taskId))
    const msg = isObj(o.message) ? o.message : {}
    const content = msg.content
    const side = o.isSidechain === true
    if (type === 'system' && o.subtype === 'compact_boundary' && !side) {
      this.compactions += 1
      this.lastCompactAt = Number.isFinite(when) ? when : null
      const meta = isObj(o.compactMetadata) ? o.compactMetadata : {}
      const post = meta.postTokens
      this.context = typeof post === 'number' && Number.isFinite(post) && post >= 0 ? post : 0
      if (meta.trigger === 'manual') { this.turnEnded = true; this.afterManualCompact = true }
      return
    }
    if (type === 'assistant' && !side) this.afterManualCompact = false
    if (type === 'assistant' && Array.isArray(content)) {
      for (const p of content) {
        if (!isObj(p) || p.type !== 'tool_use') continue
        const id = str(p.id)
        const name = str(p.name)
        const input = isObj(p.input) ? p.input : {}
        this.toolNames.set(id, name)
        if (name === 'Monitor') {
          const t = input.timeout_ms
          const ms = typeof t === 'number' && Number.isFinite(t) ? Math.min(Math.max(t, MONITOR_MIN_MS), MONITOR_MAX_MS) : MONITOR_DEFAULT_MS
          this.toolBudget.set(id, input.persistent === true ? null : ms)
        }
        if (STOP_TOOLS.has(name)) for (const k of STOP_KEYS) if (input[k] != null && input[k] !== '') this.close(String(input[k]))
      }
    }
    if (type === 'assistant' && !side && msg.model !== '<synthetic>') {
      const u = isObj(msg.usage) ? msg.usage : null
      if (u) {
        const n = (k: string): number => (typeof u[k] === 'number' ? (u[k] as number) : 0)
        const ctx = n('input_tokens') + n('cache_read_input_tokens') + n('cache_creation_input_tokens')
        if (ctx > 0) this.context = ctx
        const id = str(msg.id)
        if (id) this.noteCall({ id, at: when, context: ctx, input: n('input_tokens'), cacheRead: n('cache_read_input_tokens'), cacheWrite: n('cache_creation_input_tokens'), output: n('output_tokens') })
      }
      this.turnEnded = msg.stop_reason === 'end_turn'
    }
    if (type === 'user') {
      const text = textOf(content)
      if (!side) {
        if (!(this.afterManualCompact && compactCommandLine(o, text))) { this.turnEnded = false; this.afterManualCompact = false }
      }
      this.closeBlocks(text)
      const r = o.toolUseResult
      if (!isObj(r)) return
      let useId = ''
      if (Array.isArray(content)) for (const p of content) if (isObj(p) && p.type === 'tool_result') useId = str(p.tool_use_id)
      const tool = this.toolNames.get(useId)
      if (r.backgroundTaskId != null && r.backgroundTaskId !== '') this.open.set(String(r.backgroundTaskId), 'bash')
      if (r.status === 'async_launched' && r.agentId != null && r.agentId !== '') this.open.set(String(r.agentId), 'agent')
      if (r.taskId != null && r.taskId !== '' && (r.backgroundTaskId == null || r.backgroundTaskId === '') && (tool === 'Monitor' || tool === 'Workflow')) {
        const id = String(r.taskId)
        this.open.set(id, tool === 'Monitor' ? 'monitor' : 'workflow')
        const budget = tool === 'Monitor' ? this.toolBudget.get(useId) : undefined
        if (typeof budget === 'number' && Number.isFinite(when)) this.deadlines.set(id, when + budget + MONITOR_GRACE_MS)
      }
    }
  }

  /** One raw JSONL line; a broken one is skipped. */
  feedLine(line: string, at?: number): void {
    if (!line.trim()) return
    let o: unknown
    try { o = JSON.parse(line) } catch { return }
    this.feed(o, at)
  }

  /** The open work still possibly running at `now`: a monitor past its deadline has been stopped by Claude. */
  live(now: number): Array<{ id: string; kind: WorkKind }> {
    const out: Array<{ id: string; kind: WorkKind }> = []
    for (const [id, kind] of this.open) {
      const d = this.deadlines.get(id)
      if (d !== undefined && now > d) continue
      out.push({ id, kind })
    }
    return out
  }

  busy(now: number): boolean {
    return this.live(now).length > 0 || this.queued > 0
  }
}

export interface SessionProbe {
  /** False when the transcript could not be read: the caller treats that as busy. */
  known: boolean
  sessionId: string | null
  context: number
  turnEnded: boolean
  queued: number
  live: Array<{ id: string; kind: WorkKind }>
  busy: boolean
  firstCalls: CallUsage[]
  lastCalls: CallUsage[]
}

/** How much of a transcript one probe reads at most; the rest waits for the next probe. */
export const PROBE_READ_BYTES = 8 * 1024 * 1024

/** The most one synchronous parse takes: a bigger read is parsed in slices, with a turn of the event loop between them. */
export const PARSE_SLICE_BYTES = 1024 * 1024

const nextTurn = (): Promise<void> => new Promise((r) => setImmediate(r))

/**
 * Follows one terminal's Claude transcript, reading only what was added since the last probe. The file is the one the
 * memory hook named for the terminal's session; a new file (a new session) starts over.
 */
export class TranscriptProbe {
  private tracker = new ClaudeBusyTracker()
  private offset = 0
  /** Inside a line longer than one read, which is skipped to its end (the quit's dialog check still guards it). */
  private skipping = false
  private file: string | null = null
  /** Probes run one at a time: two at once would read the same lines and count them twice. */
  private queue: Promise<unknown> = Promise.resolve()
  /** How many bytes the last probe read. */
  lastRead = 0
  /** The compactions read so far in the file being followed (a new file starts over). */
  get compactions(): number { return this.tracker.compactions }
  get lastCompactAt(): number | null { return this.tracker.lastCompactAt }

  constructor(
    private readonly read: (file: string, from: number, max: number) => Promise<Buffer | null> = readFrom,
    private readonly yieldTurn: () => Promise<void> = nextTurn,
  ) {}

  /** Reads at most `max` bytes; a budget smaller than a full read never skips a line, it waits for the rest. */
  probe(file: string, now: number, max = PROBE_READ_BYTES): Promise<SessionProbe> {
    const run = (): Promise<SessionProbe> => this.probeNow(file, now, max)
    const next = this.queue.then(run, run)
    this.queue = next
    return next
  }

  private async probeNow(file: string, now: number, max: number): Promise<SessionProbe> {
    if (file !== this.file) {
      this.file = file
      this.tracker = new ClaudeBusyTracker()
      this.offset = 0
      this.skipping = false
    }
    const t = this.tracker
    const buf = await this.read(file, this.offset, max)
    this.lastRead = buf?.length ?? 0
    if (buf === null) return { known: false, sessionId: t.sessionId, context: t.context, turnEnded: false, queued: t.queued, live: t.live(now), busy: true, firstCalls: [...t.firstCalls], lastCalls: [...t.lastCalls] }
    const more = buf.length >= max
    // Only whole lines are fed; a line still being written (or a character cut at the read's end) waits for the next probe.
    const end = buf.lastIndexOf(0x0a)
    if (end === -1) {
      if (more && max >= PROBE_READ_BYTES) { this.offset += buf.length; this.skipping = true }
    } else {
      let from = 0
      if (this.skipping) { from = buf.indexOf(0x0a) + 1; this.skipping = false }
      await this.feedSliced(t, buf, from, end + 1)
      this.offset += end + 1
    }
    const live = t.live(now)
    return { known: !more, sessionId: t.sessionId, context: t.context, turnEnded: t.turnEnded && !more, queued: t.queued, live, busy: more || live.length > 0 || t.queued > 0, firstCalls: [...t.firstCalls], lastCalls: [...t.lastCalls] }
  }

  /** The whole lines in buf[from, to), at most PARSE_SLICE_BYTES per synchronous run; a longer line is parsed alone. */
  private async feedSliced(t: ClaudeBusyTracker, buf: Buffer, from: number, to: number): Promise<void> {
    let at = from
    while (at < to) {
      let cut = to
      if (to - at > PARSE_SLICE_BYTES) {
        const nl = buf.lastIndexOf(0x0a, at + PARSE_SLICE_BYTES - 1)
        cut = nl >= at ? nl + 1 : buf.indexOf(0x0a, at) + 1
      }
      for (const l of buf.subarray(at, cut).toString('utf8').split('\n')) t.feedLine(l)
      at = cut
      if (at < to) await this.yieldTurn()
    }
  }
}

/** Up to `max` bytes of a file from byte `from`, or null when it can't be read. */
export async function readFrom(file: string, from: number, max: number): Promise<Buffer | null> {
  let h: Awaited<ReturnType<typeof fsp.open>> | null = null
  try {
    h = await fsp.open(file, 'r')
    // Only what the file holds past `from`: a probe every few seconds must not allocate the whole budget each time.
    const n = Math.min(max, Math.max(0, (await h.stat()).size - from))
    const buf = Buffer.alloc(n)
    const { bytesRead } = await h.read(buf, 0, n, from)
    return buf.subarray(0, bytesRead)
  } catch {
    return null
  } finally {
    await h?.close().catch(() => undefined)
  }
}
