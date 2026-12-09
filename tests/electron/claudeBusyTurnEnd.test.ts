// @vitest-environment node
// 1.64.1: when is a pane's Claude really at a clean point? The shapes below are the ones Claude Code 2.1.322-2.1.337
// writes, read from real transcripts:
// - a turn ends with the assistant's end_turn line, then system/stop_hook_summary, then system/turn_duration;
//   the Stop hooks run between the first and the last, and a Ctrl+C there interrupts the turn and kills its agents;
// - turn_duration carries pendingBackgroundAgentCount (absent = 0);
// - an interrupt that kills agents writes system/agents_killed;
// - an agent's first notification can be interim ("the result below may be interim"): the agent still runs;
// - every line carries entrypoint, 'cli' for the pane's interactive session, 'sdk-cli' for a `claude -p`.
import { describe, it, expect } from 'vitest'
import { ClaudeBusyTracker, TranscriptProbe, END_TURN_FALLBACK_MS, TURN_DURATION_SINCE } from '../../src/main/claudeBusy'

const T0 = Date.parse('2026-12-06T10:00:00.000Z')
const iso = (ms: number): string => new Date(ms).toISOString()
const V = '2.1.337'

const endTurn = (at = T0, version: string | null = V, extra: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ type: 'assistant', timestamp: iso(at), version: version ?? undefined, entrypoint: 'cli', cwd: 'C:\\r', message: { id: 'm1', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }], usage: { input_tokens: 10 } }, ...extra })
const stopHooks = (at = T0): Record<string, unknown> => ({ type: 'system', subtype: 'stop_hook_summary', timestamp: iso(at), version: V, entrypoint: 'cli' })
const duration = (pending?: number, at = T0): Record<string, unknown> =>
  ({ type: 'system', subtype: 'turn_duration', timestamp: iso(at), version: V, entrypoint: 'cli', durationMs: 1000, ...(pending === undefined ? {} : { pendingBackgroundAgentCount: pending }) })
const userText = (text: string, at = T0): Record<string, unknown> => ({ type: 'user', timestamp: iso(at), version: V, entrypoint: 'cli', message: { content: text } })
const launch = (agentId: string): Record<string, unknown>[] => [
  { type: 'assistant', timestamp: iso(T0), version: V, entrypoint: 'cli', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tu1', name: 'Agent', input: {} }] } },
  { type: 'user', timestamp: iso(T0), version: V, entrypoint: 'cli', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok' }] }, toolUseResult: { status: 'async_launched', agentId } },
]
const interim = (id: string): string =>
  `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n<summary>Agent "x" is waiting on its own background work</summary>\n<note>It will resume on its own when that work completes or reports, and the same task-id notifies again if it does; the result below may be interim.</note>\n<result>partial</result>\n</task-notification>`
const final = (id: string): string =>
  `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n<summary>Agent "x" completed</summary>\n<result>all done</result>\n</task-notification>`
const queued = (content: string): Record<string, unknown> => ({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(T0), content })
const dequeued = (): Record<string, unknown> => ({ type: 'queue-operation', operation: 'dequeue', timestamp: iso(T0) })

function feed(t: ClaudeBusyTracker, ...lines: unknown[]): ClaudeBusyTracker {
  for (const l of lines) t.feed(l)
  return t
}

describe('B: the turn ends at turn_duration, after the Stop hooks, not at the end_turn line', () => {
  it('end_turn alone, from a Claude Code that writes turn_duration, is not yet a clean point', () => {
    const t = feed(new ClaudeBusyTracker(), endTurn())
    expect(t.ended(T0)).toBe(false)
    feed(t, stopHooks())
    expect(t.ended(T0)).toBe(false)
    feed(t, duration())
    expect(t.ended(T0)).toBe(true)
  })

  it('every version from TURN_DURATION_SINCE on waits; an older one (or none) still ends at end_turn', () => {
    expect(TURN_DURATION_SINCE).toBe('2.1.322')
    for (const v of ['2.1.322', '2.1.330', '2.1.337', '2.2.0', '3.0.0', '2.1.1000']) expect(feed(new ClaudeBusyTracker(), endTurn(T0, v)).ended(T0)).toBe(false)
    for (const v of ['2.1.321', '2.0.99', '1.9.9', null, 'garbage', '']) expect(feed(new ClaudeBusyTracker(), endTurn(T0, v)).ended(T0)).toBe(true)
  })

  it('once one turn_duration has been read, an unversioned end_turn waits for its own', () => {
    const t = feed(new ClaudeBusyTracker(), endTurn(T0, null), duration(), userText('next'), endTurn(T0, null))
    expect(t.ended(T0)).toBe(false)
    feed(t, duration())
    expect(t.ended(T0)).toBe(true)
  })

  it('a turn_duration that follows no end_turn (a tool_use, an interrupt) ends nothing', () => {
    const t = feed(new ClaudeBusyTracker(), userText('go'), duration())
    expect(t.ended(T0)).toBe(false)
  })

  it('a new user line after the turn starts the next turn', () => {
    const t = feed(new ClaudeBusyTracker(), endTurn(), duration(), userText('more'))
    expect(t.ended(T0)).toBe(false)
  })

  it('a turn_duration from a side chain counts for nothing', () => {
    const t = feed(new ClaudeBusyTracker(), endTurn(), { ...duration(), isSidechain: true })
    expect(t.ended(T0)).toBe(false)
  })

  it(`with the Stop hooks silent for END_TURN_FALLBACK_MS after end_turn, the turn counts as ended (a Claude Code that stopped writing turn_duration never blocks the relay forever)`, () => {
    expect(END_TURN_FALLBACK_MS).toBe(5 * 60_000)
    const t = feed(new ClaudeBusyTracker(), endTurn(T0))
    expect(t.ended(T0 + END_TURN_FALLBACK_MS - 1)).toBe(false)
    expect(t.ended(T0 + END_TURN_FALLBACK_MS)).toBe(true)
    // Any later main-chain line restarts the wait from that line.
    feed(t, stopHooks(T0 + 60_000))
    expect(t.ended(T0 + END_TURN_FALLBACK_MS)).toBe(false)
    expect(t.ended(T0 + 60_000 + END_TURN_FALLBACK_MS)).toBe(true)
  })

  it('an end_turn line with no readable time never ends by the fallback', () => {
    const t = new ClaudeBusyTracker()
    t.feed({ ...endTurn(), timestamp: 'nope' })
    expect(t.ended(T0 + 10 * END_TURN_FALLBACK_MS)).toBe(false)
  })

  it('the manual /compact path still ends the turn at its boundary', () => {
    const t = feed(new ClaudeBusyTracker(), endTurn(), duration(), { type: 'system', subtype: 'compact_boundary', version: V, compactMetadata: { trigger: 'manual', postTokens: 5 } })
    expect(t.ended(T0)).toBe(true)
  })

  it('turnEnded mirrors ended() without the fallback', () => {
    const t = feed(new ClaudeBusyTracker(), endTurn())
    expect(t.turnEnded).toBe(false)
    feed(t, duration())
    expect(t.turnEnded).toBe(true)
  })
})

describe('pendingBackgroundAgentCount keeps the session busy', () => {
  it('a turn that ends with agents still running is busy until a later turn_duration says none', () => {
    const t = feed(new ClaudeBusyTracker(), endTurn(), duration(2))
    expect(t.ended(T0)).toBe(true)
    expect(t.pendingAgents).toBe(2)
    expect(t.busy(T0)).toBe(true)
    feed(t, userText('notification'), endTurn(), duration(1))
    expect(t.busy(T0)).toBe(true)
    feed(t, userText('notification'), endTurn(), duration())
    expect(t.pendingAgents).toBe(0)
    expect(t.busy(T0)).toBe(false)
  })

  it('a count that is not a non-negative whole number reads as 0... unless it is a positive number', () => {
    for (const [v, want] of [[-1, 0], ['2', 0], [null, 0], [Number.NaN, 0], [1.5, 2], [3, 3]] as const) {
      const t = feed(new ClaudeBusyTracker(), endTurn(), { ...duration(), pendingBackgroundAgentCount: v })
      expect(t.pendingAgents).toBe(want)
    }
  })

  it('agents_killed clears it and every open agent', () => {
    const t = feed(new ClaudeBusyTracker(), ...launch('a1'), endTurn(), duration(1))
    expect(t.busy(T0)).toBe(true)
    feed(t, { type: 'system', subtype: 'agents_killed', version: V, timestamp: iso(T0) })
    expect(t.pendingAgents).toBe(0)
    expect(t.live(T0)).toEqual([])
  })

  it('agents_killed leaves a background shell or a monitor open', () => {
    const t = feed(new ClaudeBusyTracker(),
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'b', name: 'Bash', input: {} }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'b', content: 'ok' }] }, toolUseResult: { backgroundTaskId: 'sh1' } },
      ...launch('a1'),
      { type: 'system', subtype: 'agents_killed' })
    expect(t.live(T0)).toEqual([{ id: 'sh1', kind: 'bash' }])
  })

  it('a new session starts with none pending; a resumed one keeps the count (RELAYFIX A9)', () => {
    const t = feed(new ClaudeBusyTracker(), endTurn(), duration(3), { type: 'attachment', attachment: { type: 'hook_success', hookName: 'SessionStart:startup' } })
    expect(t.pendingAgents).toBe(0)
    const r = feed(new ClaudeBusyTracker(), endTurn(), duration(3), { type: 'attachment', attachment: { type: 'hook_success', hookName: 'SessionStart:resume' } })
    expect(r.pendingAgents).toBe(3)
  })
})

describe('A: an interim agent notification leaves the agent open', () => {
  it('the interim one keeps it; the final one closes it', () => {
    const t = feed(new ClaudeBusyTracker(), ...launch('a1'), queued(interim('a1')))
    expect(t.live(T0)).toEqual([{ id: 'a1', kind: 'agent' }])
    feed(t, dequeued(), userText(interim('a1')))
    expect(t.live(T0)).toEqual([{ id: 'a1', kind: 'agent' }])
    feed(t, { type: 'attachment', attachment: { type: 'queued_command', prompt: interim('a1') } })
    expect(t.live(T0)).toEqual([{ id: 'a1', kind: 'agent' }])
    feed(t, queued(final('a1')))
    expect(t.live(T0)).toEqual([])
  })

  it('either interim sign alone is enough', () => {
    const onlySummary = `<task-notification><task-id>a1</task-id><status>completed</status><summary>Agent "x" is waiting on its own background work</summary></task-notification>`
    const onlyNote = `<task-notification><task-id>a1</task-id><status>completed</status><note>the result below may be interim.</note></task-notification>`
    for (const n of [onlySummary, onlyNote]) {
      const t = feed(new ClaudeBusyTracker(), ...launch('a1'), userText(n))
      expect(t.live(T0)).toEqual([{ id: 'a1', kind: 'agent' }])
    }
  })

  it('an interim block does not keep a different, final block in the same text from closing', () => {
    const t = feed(new ClaudeBusyTracker(), ...launch('a1'), ...launch('a2'), userText(interim('a1') + final('a2')))
    expect(t.live(T0)).toEqual([{ id: 'a1', kind: 'agent' }])
  })

  it('a task_status attachment that says completed still closes (it carries no interim note)', () => {
    const t = feed(new ClaudeBusyTracker(), ...launch('a1'), { type: 'attachment', attachment: { type: 'task_status', taskId: 'a1', status: 'completed' } })
    expect(t.live(T0)).toEqual([])
  })
})

describe('E: a line from another entrypoint (a nested claude -p) is never a clean point', () => {
  it('records the entrypoint and treats a non-cli one as busy and not ended', () => {
    const t = feed(new ClaudeBusyTracker(), endTurn(T0, V, { entrypoint: 'sdk-cli' }), { ...duration(), entrypoint: 'sdk-cli' })
    expect(t.entrypoint).toBe('sdk-cli')
    expect(t.foreign).toBe(true)
    expect(t.busy(T0)).toBe(true)
  })

  it('cli, or no entrypoint at all (older Claude Code), is the pane own session', () => {
    expect(feed(new ClaudeBusyTracker(), endTurn(), duration()).foreign).toBe(false)
    expect(feed(new ClaudeBusyTracker(), endTurn(T0, undefined, { entrypoint: undefined })).foreign).toBe(false)
  })

  it('keeps the main chain cwd and model for the background handoff', () => {
    const t = feed(new ClaudeBusyTracker(), endTurn(), { ...endTurn(), isSidechain: true, cwd: 'C:\\other', message: { model: 'claude-haiku-5-5', stop_reason: 'end_turn' } })
    expect(t.cwd).toBe('C:\\r')
    expect(t.model).toBe('claude-opus-5-5')
    feed(t, { type: 'assistant', message: { model: '<synthetic>', stop_reason: 'end_turn' } })
    expect(t.model).toBe('claude-opus-5-5')
  })
})

describe('the probe reports the new signals', () => {
  const probeOf = async (lines: unknown[], now = T0): Promise<Awaited<ReturnType<TranscriptProbe['probe']>>> => {
    const buf = Buffer.from(lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
    const p = new TranscriptProbe(async (_f, from, max) => buf.subarray(from, from + max), async () => {})
    return p.probe('f', now)
  }

  it('end_turn alone is not ended; with turn_duration it is; the fallback applies at probe time', async () => {
    expect((await probeOf([endTurn()])).turnEnded).toBe(false)
    expect((await probeOf([endTurn(), stopHooks(), duration()])).turnEnded).toBe(true)
    expect((await probeOf([endTurn()], T0 + END_TURN_FALLBACK_MS)).turnEnded).toBe(true)
  })

  it('pending agents and a foreign entrypoint are busy; cwd and model are reported', async () => {
    const p = await probeOf([endTurn(), duration(1)])
    expect(p.busy).toBe(true)
    expect(p.pendingAgents).toBe(1)
    expect(p.cwd).toBe('C:\\r')
    expect(p.model).toBe('claude-opus-5-5')
    const f = await probeOf([endTurn(T0, V, { entrypoint: 'sdk-cli' }), { ...duration(), entrypoint: 'sdk-cli' }])
    expect(f.busy).toBe(true)
    expect(f.foreign).toBe(true)
    const ok = await probeOf([endTurn(), duration()])
    expect(ok.busy).toBe(false)
    expect(ok.foreign).toBe(false)
  })
})
