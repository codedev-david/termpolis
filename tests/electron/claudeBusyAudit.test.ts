// RELAYFIX (1.65.2), the RELAYAUDIT findings on the busy tracker:
// A4: Claude Code's own record of stopped agents (system agents_killed) is counted, so the relay can tell its own press
//     ended one. A5: only a real carrier closes work: a notification quoted in a tool's result (a session reading its own
//     transcript or task output) is not one. (A11 is relayMain's: relayMain.test.ts.)
import { describe, it, expect } from 'vitest'
import { ClaudeBusyTracker, TranscriptProbe, SEEN_BLOCKS_KEPT } from '../../src/main/claudeBusy'

const ID = 'a0ae12dcb7938c8d1'
const T0 = Date.parse('2026-12-09T15:49:30.000Z')
const FINISHED = `<task-notification>\n<task-id>${ID}</task-id>\n<status>completed</status>\n<summary>Agent "rehearsal" finished</summary>\n<note>A task-notification fires each time this agent stops with no live background children of its own.</note>\n<result>Final report.</result>\n</task-notification>`

const launch = (): object[] => [
  { isSidechain: false, type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Agent', input: { run_in_background: true } }] } },
  { isSidechain: false, type: 'user', message: { role: 'user', content: [{ tool_use_id: 'toolu_1', type: 'tool_result', content: [{ type: 'text', text: 'Async agent launched successfully.' }] }] }, toolUseResult: { isAsync: true, status: 'async_launched', agentId: ID } },
]

function feed(...lines: object[]): ClaudeBusyTracker {
  const t = new ClaudeBusyTracker()
  for (const l of lines) t.feedLine(JSON.stringify(l))
  return t
}

describe('RELAYFIX A5: a notification quoted in a tool result closes nothing', () => {
  it('the session reads a transcript holding the final notification: the agent stays open', () => {
    const readCall = { isSidechain: false, type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_2', name: 'Read', input: { file_path: 'x.jsonl' } }] } }
    const asText = { isSidechain: false, type: 'user', message: { role: 'user', content: [{ tool_use_id: 'toolu_2', type: 'tool_result', content: [{ type: 'text', text: `1\t${FINISHED}` }] }] } }
    const asString = { isSidechain: false, type: 'user', message: { role: 'user', content: [{ tool_use_id: 'toolu_2', type: 'tool_result', content: FINISHED }] } }
    expect(feed(...launch(), readCall, asText).live(T0)).toEqual([{ id: ID, kind: 'agent' }])
    expect(feed(...launch(), readCall, asString).live(T0)).toEqual([{ id: ID, kind: 'agent' }])
  })

  it('the real carriers still close it: the user message itself, as a string or a text part, and the queue', () => {
    expect(feed(...launch(), { isSidechain: false, type: 'user', message: { role: 'user', content: FINISHED } }).live(T0)).toEqual([])
    expect(feed(...launch(), { isSidechain: false, type: 'user', message: { role: 'user', content: [{ type: 'text', text: FINISHED }] } }).live(T0)).toEqual([])
    expect(feed(...launch(), { type: 'queue-operation', operation: 'enqueue', content: FINISHED }).live(T0)).toEqual([])
    expect(feed(...launch(), { type: 'attachment', attachment: { type: 'queued_command', prompt: FINISHED } }).live(T0)).toEqual([])
  })
})

describe('RELAYFIX A4: the agents Claude Code stopped are counted', () => {
  it('each agents_killed line counts once; a side chain line does not', () => {
    const t = feed(...launch(), { isSidechain: false, type: 'system', subtype: 'agents_killed' })
    expect(t.agentsKilled).toBe(1)
    t.feedLine(JSON.stringify({ isSidechain: true, type: 'system', subtype: 'agents_killed' }))
    expect(t.agentsKilled).toBe(1)
    t.feedLine(JSON.stringify({ isSidechain: false, type: 'system', subtype: 'agents_killed' }))
    expect(t.agentsKilled).toBe(2)
  })

  it('the probe carries the count', async () => {
    const file = [...launch(), { isSidechain: false, type: 'system', subtype: 'agents_killed' }].map((l) => JSON.stringify(l)).join('\n') + '\n'
    const p = new TranscriptProbe(async (_f, from, max) => Buffer.from(file).subarray(from, from + max), async () => undefined)
    expect((await p.probe('x.jsonl', T0)).agentsKilled).toBe(1)
  })
})

describe('RELAYFIX A5: the notifications remembered are bounded', () => {
  const asUser = (text: string): object => ({ isSidechain: false, type: 'user', message: { role: 'user', content: text } })

  it('past SEEN_BLOCKS_KEPT the oldest one is forgotten: read again when it comes again, never before', () => {
    const t = feed(...launch(), asUser(FINISHED))
    expect(t.live(T0)).toEqual([])
    // The same notification again while it is remembered changes nothing.
    for (const l of launch()) t.feedLine(JSON.stringify(l))
    t.feedLine(JSON.stringify(asUser(FINISHED)))
    expect(t.live(T0)).toEqual([{ id: ID, kind: 'agent' }])
    // SEEN_BLOCKS_KEPT others come after it: it is the oldest, so it goes.
    for (let i = 0; i < SEEN_BLOCKS_KEPT; i++) t.feedLine(JSON.stringify(asUser(FINISHED.replace(ID, `b${i}`))))
    t.feedLine(JSON.stringify(asUser(FINISHED)))
    expect(t.live(T0)).toEqual([])
  })
})
