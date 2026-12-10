// @vitest-environment node
// AUTORELAY (1.63.6): is a pane's Claude at a clean point? Read from Claude Code's own transcript only.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { promises as fsp, mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  ClaudeBusyTracker, TranscriptProbe, readFrom, PROBE_READ_BYTES, PARSE_SLICE_BYTES,
  MONITOR_DEFAULT_MS, MONITOR_MAX_MS, MONITOR_MIN_MS, MONITOR_GRACE_MS,
} from '../../src/main/claudeBusy'

const T0 = Date.parse('2026-12-03T10:00:00.000Z')
const iso = (ms: number): string => new Date(ms).toISOString()

/** The assistant line that calls a tool. */
function call(id: string, name: string, input: Record<string, unknown> = {}): Record<string, unknown> {
  return { type: 'assistant', timestamp: iso(T0), message: { content: [{ type: 'tool_use', id, name, input }] } }
}
/** The user line with that tool's result. */
function result(id: string, toolUseResult: unknown, at = T0): Record<string, unknown> {
  return { type: 'user', timestamp: iso(at), message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] }, toolUseResult }
}
function note(id: string, status: string): string {
  return `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<summary>done</summary>\n</task-notification>`
}
function feed(t: ClaudeBusyTracker, ...lines: unknown[]): ClaudeBusyTracker {
  for (const l of lines) t.feed(l)
  return t
}
const ids = (t: ClaudeBusyTracker, now = T0): string[] => t.live(now).map((w) => w.id)

describe('background work is open from its launch', () => {
  it('a Bash or PowerShell command run in the background', () => {
    const t = feed(new ClaudeBusyTracker(), call('tu1', 'Bash', { run_in_background: true }), result('tu1', { backgroundTaskId: 'b1' }))
    expect(t.live(T0)).toEqual([{ id: 'b1', kind: 'bash' }])
    expect(t.busy(T0)).toBe(true)
  })

  it('an agent launched in the background', () => {
    const t = feed(new ClaudeBusyTracker(), call('tu1', 'Agent'), result('tu1', { status: 'async_launched', agentId: 'a1' }))
    expect(t.live(T0)).toEqual([{ id: 'a1', kind: 'agent' }])
    feed(t, result('tu1', { status: 'completed', agentId: 'a2' }), result('tu1', { status: 'async_launched', agentId: '' }), result('tu1', { status: 'async_launched' }))
    expect(ids(t)).toEqual(['a1'])
  })

  it('a Monitor or a Workflow by its taskId', () => {
    const t = feed(new ClaudeBusyTracker(), call('m', 'Monitor'), result('m', { taskId: 'mon1' }), call('w', 'Workflow'), result('w', { taskId: 'wf1' }))
    expect(t.live(T0)).toEqual([{ id: 'mon1', kind: 'monitor' }, { id: 'wf1', kind: 'workflow' }])
  })

  it('bug 1: TaskUpdate todo ids are not background work (nor TaskCreate, nor a taskId from an unknown tool)', () => {
    const t = feed(new ClaudeBusyTracker(),
      call('u1', 'TaskUpdate', { taskId: '3', status: 'completed' }), result('u1', { taskId: '3', success: true }),
      call('c1', 'TaskCreate', { subject: 'x' }), result('c1', { taskId: '4' }),
      result('nobody', { taskId: '5' }))
    expect(t.busy(T0)).toBe(false)
    expect(t.open.size).toBe(0)
  })

  it('a result naming both a background shell and a taskId opens only the shell', () => {
    const t = feed(new ClaudeBusyTracker(), call('m', 'Monitor'), result('m', { backgroundTaskId: 'b1', taskId: 'x' }))
    expect(t.live(T0)).toEqual([{ id: 'b1', kind: 'bash' }])
  })

  it('ignores results without an id, and lines that are not results', () => {
    const t = feed(new ClaudeBusyTracker(), call('m', 'Monitor'),
      result('m', { backgroundTaskId: '', taskId: '' }), result('m', { backgroundTaskId: null }), result('m', 'text'), result('m', null),
      { type: 'user', message: { content: 'hi' }, toolUseResult: { backgroundTaskId: 'b9' } },
      { type: 'user', message: { content: [5, { type: 'text', text: 'x' }] }, toolUseResult: { taskId: 't9' } })
    expect(ids(t)).toEqual(['b9'])
  })
})

describe('background work is closed by Claude\'s own record of its end', () => {
  const open = (): ClaudeBusyTracker => feed(new ClaudeBusyTracker(), result('tu1', { backgroundTaskId: 'b1' }), result('tu2', { backgroundTaskId: 'b2' }))

  it('a task-notification in a user message, finished statuses only', () => {
    for (const status of ['completed', 'failed', 'killed', 'stopped', 'error', 'cancelled']) {
      const t = feed(open(), { type: 'user', message: { content: note('b1', status) } })
      expect(ids(t)).toEqual(['b2'])
    }
    const t = feed(open(), { type: 'user', message: { content: [{ type: 'text', text: note('b1', 'running') }] } },
      { type: 'user', message: { content: '<task-notification><status>completed</status></task-notification>' } },
      { type: 'user', message: { content: '<task-notification><task-id>b2</task-id></task-notification>' } })
    expect(ids(t)).toEqual(['b1', 'b2'])
  })

  it('a user line with no content, or content of another shape, closes nothing', () => {
    const t = feed(open(), { type: 'user' }, { type: 'user', message: {} }, { type: 'user', message: { content: { text: note('b1', 'completed') } } })
    expect(ids(t)).toEqual(['b1', 'b2'])
  })

  it('several task-notifications in one message; quoted in a tool_result\'s text they close nothing (RELAYFIX A5)', () => {
    const quoted = feed(open(), { type: 'user', message: { content: [{ type: 'tool_result', content: `${note('b1', 'completed')} ${note('b2', 'killed')}` }] } })
    expect(ids(quoted)).toEqual(['b1', 'b2'])
    const t = feed(open(), { type: 'user', message: { content: `${note('b1', 'completed')} ${note('b2', 'killed')}` } })
    expect(t.busy(T0)).toBe(false)
  })

  it('bug 2: a task-notification in a queue-operation\'s content closes the task', () => {
    const t = feed(open(), { type: 'queue-operation', operation: 'enqueue', content: note('b1', 'completed') })
    expect(ids(t)).toEqual(['b2'])
    feed(t, { type: 'queue-operation', operation: 'dequeue', content: 5 })
    expect(t.queued).toBe(0)
  })

  it('bug 2: a task-notification in a queued_command attachment\'s prompt closes the task', () => {
    const t = feed(open(), { type: 'attachment', attachment: { type: 'queued_command', prompt: note('b2', 'failed') } },
      { type: 'attachment', attachment: { type: 'queued_command', prompt: ['not text'] } })
    expect(ids(t)).toEqual(['b1'])
  })

  it('a task_status attachment with a finished status', () => {
    const t = feed(open(),
      { type: 'attachment', attachment: { type: 'task_status', taskId: 'b1', status: 'running' } },
      { type: 'attachment', attachment: { type: 'task_status', taskId: '', status: 'completed' } },
      { type: 'attachment', attachment: { type: 'task_status', status: 'completed' } })
    expect(ids(t)).toEqual(['b1', 'b2'])
    feed(t, { type: 'attachment', attachment: { type: 'task_status', taskId: 'b1', status: 'completed' } })
    expect(ids(t)).toEqual(['b2'])
  })

  it('TaskStop, KillShell or KillBash naming the id under any of its keys', () => {
    for (const [name, key] of [['TaskStop', 'task_id'], ['KillShell', 'shell_id'], ['KillBash', 'id'], ['TaskStop', 'taskId']] as const) {
      const t = feed(open(), call('k', name, { [key]: 'b1' }))
      expect(ids(t)).toEqual(['b2'])
    }
    const t = feed(open(), call('k', 'TaskStop', { task_id: '' }), call('k2', 'TaskOutput', { task_id: 'b1' }), call('k3', 'KillShell', { shell_id: null }))
    expect(ids(t)).toEqual(['b1', 'b2'])
  })

  it('Claude starting again (SessionStart startup) ends the old process\'s work and queue; resume, clear and compaction do not', () => {
    const t0 = feed(open(), { type: 'queue-operation', operation: 'enqueue' }, { type: 'attachment', attachment: { type: 'hook_success', hookName: 'SessionStart:startup' } })
    expect(t0.busy(T0)).toBe(false)
    expect(t0.queued).toBe(0)
    // RELAYFIX A9: a resume or a /clear can run inside the process that still runs the work; doubt counts as busy.
    for (const hookName of ['SessionStart:resume', 'SessionStart:clear']) {
      const t = feed(open(), { type: 'attachment', attachment: { type: 'hook_success', hookName } })
      expect(ids(t)).toEqual(['b1', 'b2'])
      expect(t.busy(T0)).toBe(true)
    }
    const t = feed(open(), { type: 'attachment', attachment: { type: 'hook_success', hookName: 'SessionStart:compact' } }, { type: 'attachment', attachment: 'x' })
    expect(ids(t)).toEqual(['b1', 'b2'])
  })
})

describe('queued input counts as busy', () => {
  it('enqueue, dequeue, remove (never below zero), popAll and clear', () => {
    const t = new ClaudeBusyTracker()
    const q = (operation: string): number => { t.feed({ type: 'queue-operation', operation }); return t.queued }
    expect(q('enqueue')).toBe(1)
    expect(t.busy(T0)).toBe(true)
    expect(q('enqueue')).toBe(2)
    expect(q('dequeue')).toBe(1)
    expect(q('remove')).toBe(0)
    expect(q('remove')).toBe(0)
    expect(t.busy(T0)).toBe(false)
    q('enqueue'); q('enqueue')
    expect(q('popAll')).toBe(0)
    q('enqueue')
    expect(q('clear')).toBe(0)
    q('enqueue')
    expect(q('peek')).toBe(1)
  })
})

describe('a Monitor ends at its own deadline', () => {
  const launch = (input: Record<string, unknown>, at = T0): ClaudeBusyTracker => feed(new ClaudeBusyTracker(), call('m', 'Monitor', input), result('m', { taskId: 'mon' }, at))

  it('the default 300 s timeout plus 60 s grace', () => {
    const t = launch({ command: 'tail -f x' })
    const end = T0 + MONITOR_DEFAULT_MS + MONITOR_GRACE_MS
    expect(ids(t, end)).toEqual(['mon'])
    expect(t.busy(end + 1)).toBe(false)
    // Still recorded as open: only the live view leaves it out.
    expect(t.open.has('mon')).toBe(true)
  })

  it('its own timeout_ms, held to 1 s .. 30 min; a non-number is the default', () => {
    expect(ids(launch({ timeout_ms: 5_000 }), T0 + 5_000 + MONITOR_GRACE_MS + 1)).toEqual([])
    expect(ids(launch({ timeout_ms: 5_000 }), T0 + 5_000 + MONITOR_GRACE_MS)).toEqual(['mon'])
    expect(ids(launch({ timeout_ms: 1 }), T0 + MONITOR_MIN_MS + MONITOR_GRACE_MS + 1)).toEqual([])
    expect(ids(launch({ timeout_ms: 99_000_000 }), T0 + MONITOR_MAX_MS + MONITOR_GRACE_MS)).toEqual(['mon'])
    expect(ids(launch({ timeout_ms: 99_000_000 }), T0 + MONITOR_MAX_MS + MONITOR_GRACE_MS + 1)).toEqual([])
    expect(ids(launch({ timeout_ms: '5000' }), T0 + MONITOR_DEFAULT_MS + MONITOR_GRACE_MS)).toEqual(['mon'])
    expect(ids(launch({ timeout_ms: Number.POSITIVE_INFINITY }), T0 + MONITOR_DEFAULT_MS + MONITOR_GRACE_MS + 1)).toEqual([])
  })

  it('a persistent monitor has no deadline', () => {
    expect(ids(launch({ persistent: true, timeout_ms: 1_000 }), T0 + 10 * MONITOR_MAX_MS)).toEqual(['mon'])
  })

  it('the deadline runs from the line\'s time, or the time given with it; no time means no deadline', () => {
    const t = new ClaudeBusyTracker()
    t.feed(call('m', 'Monitor', { timeout_ms: 1_000 }))
    t.feed({ ...result('m', { taskId: 'mon' }), timestamp: undefined }, T0 + 50_000)
    expect(ids(t, T0 + 50_000 + 1_000 + MONITOR_GRACE_MS)).toEqual(['mon'])
    expect(ids(t, T0 + 50_000 + 1_000 + MONITOR_GRACE_MS + 1)).toEqual([])
    const u = new ClaudeBusyTracker()
    u.feed(call('m', 'Monitor', { timeout_ms: 1_000 }))
    u.feed({ ...result('m', { taskId: 'mon' }), timestamp: 'not a time' })
    expect(ids(u, T0 + 10 * MONITOR_MAX_MS)).toEqual(['mon'])
  })

  it('a Workflow has no inferred deadline, and a closed monitor forgets its deadline', () => {
    const t = feed(new ClaudeBusyTracker(), call('w', 'Workflow'), result('w', { taskId: 'wf' }))
    expect(ids(t, T0 + 10 * MONITOR_MAX_MS)).toEqual(['wf'])
    const m = launch({})
    m.feed({ type: 'user', message: { content: note('mon', 'stopped') } })
    expect(m.open.size).toBe(0)
  })
})

describe('the conversation around the work', () => {
  it('follows the session id, the context size and whether the turn ended, from the main chain only', () => {
    const t = new ClaudeBusyTracker()
    feed(t, { type: 'user', sessionId: 'sid-1', message: { content: 'go' } })
    expect([t.sessionId, t.turnEnded]).toEqual(['sid-1', false])
    feed(t, { type: 'assistant', sessionId: '', message: { stop_reason: 'end_turn', usage: { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 5, output_tokens: 7 } } })
    expect([t.sessionId, t.context, t.turnEnded]).toEqual(['sid-1', 115, true])
    feed(t, { type: 'assistant', isSidechain: true, message: { stop_reason: 'tool_use', usage: { input_tokens: 9_999 } } },
      { type: 'user', isSidechain: true, message: { content: 'sub' } },
      { type: 'assistant', message: { model: '<synthetic>', stop_reason: 'stop_sequence', usage: { input_tokens: 1 } } })
    expect([t.context, t.turnEnded]).toEqual([115, true])
    feed(t, { type: 'assistant', message: { stop_reason: 'tool_use', usage: { input_tokens: 0, cache_read_input_tokens: '7' } } })
    expect([t.context, t.turnEnded]).toEqual([115, false])
    feed(t, { type: 'assistant', message: { stop_reason: 'end_turn', usage: 'x' } }, { type: 'assistant' })
    expect([t.context, t.turnEnded]).toEqual([115, false])
  })

  it('keeps the first and last five requests by message id, the last line of each response counting', () => {
    const t = new ClaudeBusyTracker()
    const req = (id: string, input: number, output: number, at = T0): unknown => ({
      type: 'assistant', timestamp: iso(at),
      message: { id, stop_reason: null, usage: { input_tokens: input, cache_read_input_tokens: 1_000, cache_creation_input_tokens: 10, output_tokens: output } },
    })
    feed(t, req('m1', 1, 1), req('m1', 1, 50), req('', 9, 9), { type: 'assistant', message: { id: 'nousage' } })
    expect(t.firstCalls).toEqual([{ id: 'm1', at: T0, context: 1_011, input: 1, cacheRead: 1_000, cacheWrite: 10, output: 50 }])
    expect(t.lastCalls).toEqual(t.firstCalls)
    for (let i = 2; i <= 8; i++) feed(t, req(`m${i}`, i, i, T0 + i))
    expect(t.firstCalls.map((c) => c.id)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5'])
    expect(t.lastCalls.map((c) => c.id)).toEqual(['m4', 'm5', 'm6', 'm7', 'm8'])
    feed(t, req('m8', 8, 99, T0 + 8))
    expect(t.lastCalls[4].output).toBe(99)
    expect(t.firstCalls[4].output).toBe(5)
    feed(t, req('m5', 5, 77))
    expect(t.lastCalls.map((c) => c.id)).toEqual(['m5', 'm6', 'm7', 'm8', 'm5'])
    // A line of a response already counted in the first five updates it there too while it is still the latest.
    const u = new ClaudeBusyTracker()
    feed(u, req('a', 1, 1), req('b', 1, 1), req('b', 1, 40))
    expect(u.firstCalls.map((c) => c.output)).toEqual([1, 40])
  })

  it('skips what is not a line object', () => {
    const t = new ClaudeBusyTracker()
    for (const l of [null, 5, 'x', [1]]) t.feed(l)
    t.feedLine('')
    t.feedLine('   ')
    t.feedLine('{not json')
    t.feedLine(JSON.stringify({ type: 'assistant', message: { content: [null, { type: 'tool_use', id: 'k', name: 'KillBash', input: 'x' }] } }))
    t.feedLine(JSON.stringify(result('k', { backgroundTaskId: 'b1' })))
    expect(ids(t)).toEqual(['b1'])
  })
})

describe('TranscriptProbe', () => {
  let dir = ''
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ''; vi.restoreAllMocks() })
  const jl = (...o: unknown[]): string => o.map((x) => `${JSON.stringify(x)}\n`).join('')

  it('reads only what was added, and a line still being written waits for the next probe', async () => {
    dir = mkdtempSync(join(tmpdir(), 'busy-'))
    const f = join(dir, 'sid-1.jsonl')
    writeFileSync(f, jl({ type: 'user', sessionId: 'sid-1', message: { content: 'go' } }, result('tu', { backgroundTaskId: 'b1' })))
    const read = vi.fn(readFrom)
    const p = new TranscriptProbe(read)
    expect(await p.probe(f, T0)).toEqual({ known: true, sessionId: 'sid-1', context: 0, turnEnded: false, queued: 0, live: [{ id: 'b1', kind: 'bash' }], busy: true, pendingAgents: 0, agentsKilled: 0, foreign: false, cwd: null, model: null, firstCalls: [], lastCalls: [] })
    const done = JSON.stringify({ type: 'user', message: { content: note('b1', 'completed') } })
    appendFileSync(f, done.slice(0, 20))
    expect((await p.probe(f, T0)).busy).toBe(true)
    appendFileSync(f, `${done.slice(20)}\n${JSON.stringify({ type: 'assistant', message: { stop_reason: 'end_turn', usage: { input_tokens: 42 } } })}\n`)
    expect(await p.probe(f, T0)).toMatchObject({ known: true, context: 42, turnEnded: true, live: [], busy: false })
    expect(read.mock.calls.map((c) => c[1])).toEqual([0, expect.any(Number), expect.any(Number)])
    expect(read.mock.calls[1][1]).toBe(read.mock.calls[2][1])
    expect(read.mock.calls[1][1]).toBeGreaterThan(0)
  })

  it('probes asked for at once run one after the other, so no line is counted twice', async () => {
    dir = mkdtempSync(join(tmpdir(), 'busy-'))
    const f = join(dir, 'sid-1.jsonl')
    writeFileSync(f, jl({ type: 'queue-operation', operation: 'enqueue' }))
    const p = new TranscriptProbe()
    const [a, b] = await Promise.all([p.probe(f, T0), p.probe(f, T0)])
    expect([a.queued, b.queued]).toEqual([1, 1])
    let fail = true
    const q = new TranscriptProbe(async () => { if (fail) { fail = false; throw new Error('read') } return Buffer.from(jl({ type: 'queue-operation', operation: 'enqueue' })) })
    await expect(q.probe(f, T0)).rejects.toThrow('read')
    expect((await q.probe(f, T0)).queued).toBe(1)
  })

  it('a new transcript (a new session in the pane) starts over', async () => {
    dir = mkdtempSync(join(tmpdir(), 'busy-'))
    const a = join(dir, 'a.jsonl')
    const b = join(dir, 'b.jsonl')
    writeFileSync(a, jl(result('tu', { backgroundTaskId: 'b1' })))
    writeFileSync(b, jl({ type: 'user', sessionId: 'b', message: { content: 'hi' } }))
    const p = new TranscriptProbe()
    expect((await p.probe(a, T0)).busy).toBe(true)
    expect(await p.probe(b, T0)).toMatchObject({ sessionId: 'b', busy: false, live: [] })
  })

  it('a transcript it cannot read is unknown, and unknown is busy', async () => {
    const p = new TranscriptProbe(async () => null)
    expect(await p.probe('/nowhere/x.jsonl', T0)).toEqual({ known: false, sessionId: null, context: 0, turnEnded: false, queued: 0, live: [], busy: true, pendingAgents: 0, agentsKilled: 0, foreign: false, cwd: null, model: null, firstCalls: [], lastCalls: [] })
    expect(await new TranscriptProbe().probe(join(tmpdir(), 'no-such-dir-busy', 'x.jsonl'), T0)).toMatchObject({ known: false, busy: true })
  })

  it('more than one read can take is busy until it has caught up, and a line longer than a read is skipped whole', async () => {
    const chunks: Buffer[] = [
      Buffer.from(`${JSON.stringify(result('tu', { backgroundTaskId: 'b1' }))}\n`.padEnd(PROBE_READ_BYTES, ' ')),
      Buffer.alloc(PROBE_READ_BYTES, 0x61),
      Buffer.from(`aaaa\n${JSON.stringify({ type: 'user', message: { content: note('b1', 'completed') } })}\n`),
    ]
    const from: number[] = []
    const p = new TranscriptProbe(async (_f, at) => { from.push(at); return chunks.shift() ?? Buffer.alloc(0) })
    expect(await p.probe('/t/x.jsonl', T0)).toMatchObject({ known: false, busy: true, live: [{ id: 'b1', kind: 'bash' }] })
    expect(await p.probe('/t/x.jsonl', T0)).toMatchObject({ known: false, busy: true, turnEnded: false })
    expect(await p.probe('/t/x.jsonl', T0)).toMatchObject({ known: true, busy: false, live: [] })
    const first = `${JSON.stringify(result('tu', { backgroundTaskId: 'b1' }))}\n`.length
    expect(from).toEqual([0, first, first + PROBE_READ_BYTES])
    expect(await p.probe('/t/x.jsonl', T0)).toMatchObject({ known: true, busy: false })
  })
})

describe('TranscriptProbe parses in slices and keeps to its budget', () => {
  afterEach(() => { vi.restoreAllMocks() })
  /** One valid JSONL line of exactly `n` bytes, newline included. */
  const line = (n: number): string => {
    const head = '{"type":"progress","pad":"'
    return `${head}${'x'.repeat(n - head.length - 3)}"}\n`
  }
  const end = `${JSON.stringify({ type: 'assistant', message: { stop_reason: 'end_turn', usage: { input_tokens: 7 } } })}\n`
  // A newline sits exactly one slice in, so the first slice stops before it; the third line is longer than a slice.
  const text = line(600_001) + line(1024 * 1024 + 1 - 600_001) + line(1024 * 1024 + 5) + line(300_000) + end

  it('a read bigger than a slice is parsed at most 1 MiB at a time, with a turn of the event loop between slices', async () => {
    expect(PARSE_SLICE_BYTES).toBe(1024 * 1024)
    const fed = vi.spyOn(ClaudeBusyTracker.prototype, 'feedLine')
    const at: number[] = []
    const yieldTurn = vi.fn(async () => { at.push(fed.mock.calls.length) })
    const p = new TranscriptProbe(async () => Buffer.from(text), yieldTurn)
    expect(await p.probe('/t/x.jsonl', T0)).toMatchObject({ known: true, context: 7, turnEnded: true, busy: false })
    // The bytes each synchronous run parsed, between one yield and the next.
    const bytes = (calls: unknown[][]): number => calls.reduce((n: number, c) => n + (c[0] ? Buffer.byteLength(c[0] as string) + 1 : 0), 0)
    const cuts = [0, ...at, fed.mock.calls.length]
    const runs = cuts.slice(1).map((c, i) => bytes(fed.mock.calls.slice(cuts[i], c)))
    // A line longer than a slice can only be parsed whole, alone.
    expect(runs).toEqual([600_001, 1024 * 1024 + 1 - 600_001, 1024 * 1024 + 5, 300_000 + end.length])
    expect(yieldTurn).toHaveBeenCalledTimes(3)
  })

  it('by default a slice yields a whole turn of the event loop (other callbacks run), and the probe still finishes', async () => {
    const order: string[] = []
    setImmediate(() => order.push('other'))
    const p = new TranscriptProbe(async () => Buffer.from(text))
    expect(await p.probe('/t/x.jsonl', T0)).toMatchObject({ known: true, context: 7, turnEnded: true })
    order.push('probe')
    expect(order).toEqual(['other', 'probe'])
  })

  it('a read under one slice does not yield', async () => {
    const yieldTurn = vi.fn(async () => {})
    const p = new TranscriptProbe(async () => Buffer.from(end), yieldTurn)
    expect(await p.probe('/t/x.jsonl', T0)).toMatchObject({ known: true, context: 7 })
    expect(yieldTurn).not.toHaveBeenCalled()
  })

  it('a read cut short by a smaller budget waits for the rest of its line instead of skipping it, and says how much it read', async () => {
    const read = vi.fn(async (_f: string, from: number, max: number): Promise<Buffer | null> => (from > 1_000 ? null : Buffer.from(end).subarray(from, from + max)))
    const p = new TranscriptProbe(read)
    expect(p.lastRead).toBe(0)
    expect(await p.probe('/t/x.jsonl', T0, 10)).toMatchObject({ known: false, busy: true, context: 0 })
    expect(p.lastRead).toBe(10)
    expect(await p.probe('/t/x.jsonl', T0)).toMatchObject({ known: true, context: 7, turnEnded: true })
    expect(p.lastRead).toBe(end.length)
    expect(read.mock.calls.map((c) => [c[1], c[2]])).toEqual([[0, 10], [0, PROBE_READ_BYTES]])
    const gone = new TranscriptProbe(async (_f, from) => (from === 0 ? Buffer.from(end) : null))
    await gone.probe('/t/x.jsonl', T0)
    expect(gone.lastRead).toBe(end.length)
    expect(await gone.probe('/t/x.jsonl', T0)).toMatchObject({ known: false })
    expect(gone.lastRead).toBe(0)
  })
})

describe('readFrom', () => {
  afterEach(() => vi.restoreAllMocks())

  it('reads a range, and a failing close does not lose the bytes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'busy-'))
    try {
      const f = join(dir, 'x.jsonl')
      writeFileSync(f, 'abcdef')
      expect((await readFrom(f, 2, 3))?.toString()).toBe('cde')
      expect((await readFrom(f, 4, 10))?.toString()).toBe('ef')
      expect((await readFrom(f, 10, 5))?.length).toBe(0)
      const real = fsp.open
      vi.spyOn(fsp, 'open').mockImplementation(async (...a: Parameters<typeof fsp.open>) => {
        const h = await real(...a)
        const close = h.close.bind(h)
        return Object.assign(Object.create(h), { stat: h.stat.bind(h), read: h.read.bind(h), close: async () => { await close(); throw new Error('close failed') } })
      })
      expect((await readFrom(f, 0, 3))?.toString()).toBe('abc')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
