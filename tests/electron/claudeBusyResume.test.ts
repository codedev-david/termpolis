// @vitest-environment node
// RELAYFIX B1 (1.65.2): the relay's Ctrl+C killed a background agent that was still waiting on its own background work.
// The lines below are real Claude Code 2.1.340 lines from that session (2026-12-09), with the paths, the agent's name and
// its results cut down. The agent was launched, finished, was resumed with SendMessage, and then stopped with background
// work of its own still running (an interim notification). The session's turn then ended with no
// pendingBackgroundAgentCount: Claude Code itself did not count the agent. The tracker read the session as idle, and the
// first Ctrl+C at the idle prompt stopped the agent with no dialog ("was stopped by the user", then agents_killed).
import { describe, it, expect } from 'vitest'
import { ClaudeBusyTracker } from '../../src/main/claudeBusy'

const ID = 'a0ae12dcb7938c8d1'
const OUT = `<output-file>C:\\\\t\\\\tasks\\\\${ID}.output</output-file>`
const FINISHED_NOTE = 'A task-notification fires each time this agent stops with no live background children of its own. The user can send it another message and resume it, so the same task-id may notify more than once.'
const INTERIM_NOTE = 'This agent stopped with background work of its own still running. It may resume on its own when that work completes or reports, and the same task-id notifies again if it does; the result below may be interim.'

const block = (summary: string, note: string, result: string): string =>
  `<task-notification>\\n<task-id>${ID}</task-id>\\n${OUT}\\n<status>completed</status>\\n<summary>Agent \\"rehearsal\\" ${summary}</summary>\\n<note>${note}</note>\\n<result>${result}</result>\\n</task-notification>`

const LAUNCH_CALL = `{"isSidechain":false,"type":"assistant","timestamp":"2026-12-09T05:17:16.000Z","entrypoint":"cli","version":"2.1.340","message":{"content":[{"type":"tool_use","id":"toolu_013Gx6ek6dkaX1KufsTL3v7B","name":"Agent","input":{"run_in_background":true}}]}}`
const LAUNCHED = `{"isSidechain":false,"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_013Gx6ek6dkaX1KufsTL3v7B","type":"tool_result","content":[{"type":"text","text":"Async agent launched successfully."}]}]},"timestamp":"2026-12-09T05:17:16.728Z","toolUseResult":{"isAsync":true,"status":"async_launched","agentId":"${ID}"},"entrypoint":"cli","version":"2.1.340"}`
const FINISHED_QUEUED = `{"type":"queue-operation","operation":"enqueue","timestamp":"2026-12-09T11:30:24.295Z","content":"${block('finished', FINISHED_NOTE, 'Final report.')}"}`
const FINISHED_DELIVERED = `{"isSidechain":false,"type":"user","message":{"role":"user","content":"${block('finished', FINISHED_NOTE, 'Final report.')}"},"timestamp":"2026-12-09T11:30:24.300Z","entrypoint":"cli","version":"2.1.340"}`
const RESUME_CALL = `{"isSidechain":false,"type":"assistant","timestamp":"2026-12-09T11:30:35.000Z","entrypoint":"cli","version":"2.1.340","message":{"content":[{"type":"tool_use","id":"toolu_01BdsDLf4b3fApZWQCFYhjwE","name":"SendMessage","input":{"to":"${ID}"}}]}}`
const RESUMED = `{"isSidechain":false,"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_01BdsDLf4b3fApZWQCFYhjwE","type":"tool_result","content":[{"type":"text","text":"{\\"success\\":true,\\"message\\":\\"Resuming agent a0ae12d\\",\\"resumedAgentId\\":\\"${ID}\\"}"}]}]},"timestamp":"2026-12-09T11:30:35.325Z","toolUseResult":{"success":true,"message":"Resuming agent a0ae12d","resumedAgentId":"${ID}","revivedAgentId":"${ID}","pin":{"id":"${ID}","name":"${ID}","ref":"46e29e"}},"entrypoint":"cli","version":"2.1.340"}`
const INTERIM_QUEUED = `{"type":"queue-operation","operation":"enqueue","timestamp":"2026-12-09T15:43:19.241Z","content":"${block('is waiting on its own background work', INTERIM_NOTE, 'Only CI is left.')}"}`
const INTERIM_DELIVERED = `{"isSidechain":false,"type":"user","message":{"role":"user","content":"${block('is waiting on its own background work', INTERIM_NOTE, 'Only CI is left.')}"},"timestamp":"2026-12-09T15:43:19.259Z","entrypoint":"cli","version":"2.1.340"}`
const DEQUEUED = `{"type":"queue-operation","operation":"dequeue","timestamp":"2026-12-09T15:43:19.250Z"}`
const END_TURN = `{"isSidechain":false,"type":"assistant","timestamp":"2026-12-09T15:49:10.000Z","entrypoint":"cli","version":"2.1.340","message":{"id":"msg_1","model":"claude-opus-5-5","stop_reason":"end_turn","content":[{"type":"text","text":"Waiting on CI."}],"usage":{"input_tokens":10}}}`
const TURN_DURATION = `{"isSidechain":false,"type":"system","subtype":"turn_duration","durationMs":43510188,"messageCount":1488,"timestamp":"2026-12-09T15:49:19.348Z","entrypoint":"cli","version":"2.1.340"}`
/** Claude Code writes one of these per task after a compaction: 'completed' for an agent that is only waiting. */
const STATUS_AFTER_COMPACT = (status: string): string =>
  `{"isSidechain":false,"attachment":{"type":"task_status","taskId":"${ID}","taskType":"local_agent","description":"rehearsal","status":"${status}","deltaSummary":null,"canContinueAgent":true},"type":"attachment","timestamp":"2026-12-09T13:14:37.601Z","entrypoint":"cli","version":"2.1.340"}`
const KILLED_QUEUED = `{"type":"queue-operation","operation":"enqueue","timestamp":"2026-12-09T15:49:57.049Z","content":"Background agent \\"rehearsal\\" was stopped by the user."}`
const KILLED = `{"isSidechain":false,"type":"system","subtype":"agents_killed","timestamp":"2026-12-09T15:49:57.049Z","entrypoint":"cli","version":"2.1.340"}`

const NOW = Date.parse('2026-12-09T15:49:30.000Z')

function read(...lines: string[]): ClaudeBusyTracker {
  const t = new ClaudeBusyTracker()
  for (const l of lines) t.feedLine(l)
  return t
}

describe('RELAYFIX B1: an agent resumed with SendMessage is open again', () => {
  it('the session that lost its agent: resumed, then waiting on its own work, reads busy at the idle prompt', () => {
    const t = read(LAUNCH_CALL, LAUNCHED, FINISHED_QUEUED, FINISHED_DELIVERED, RESUME_CALL, RESUMED, INTERIM_QUEUED, DEQUEUED, INTERIM_DELIVERED, END_TURN, TURN_DURATION)
    expect(t.ended(NOW)).toBe(true)
    expect(t.pendingAgents).toBe(0)
    expect(t.live(NOW)).toEqual([{ id: ID, kind: 'agent' }])
    expect(t.busy(NOW)).toBe(true)
  })

  it('the resume alone opens it; its final notification closes it again', () => {
    const t = read(LAUNCH_CALL, LAUNCHED, FINISHED_QUEUED, FINISHED_DELIVERED)
    expect(t.live(NOW)).toEqual([])
    t.feedLine(RESUMED)
    expect(t.live(NOW)).toEqual([{ id: ID, kind: 'agent' }])
    t.feedLine(FINISHED_QUEUED.replace('Final report.', 'Second report.'))
    expect(t.live(NOW)).toEqual([])
  })

  it('a resume that failed opens nothing', () => {
    const failed = RESUMED.replace('"success":true,"message"', '"success":false,"message"')
    const t = read(LAUNCH_CALL, LAUNCHED, FINISHED_QUEUED, failed)
    expect(t.live(NOW)).toEqual([])
    const none = read(`{"type":"user","message":{"content":[]},"toolUseResult":{"success":true,"resumedAgentId":""}}`)
    expect(none.open.size).toBe(0)
  })

  it('revivedAgentId alone is enough', () => {
    const t = read(RESUMED.replace(`"resumedAgentId":"${ID}",`, ''))
    expect(t.live(NOW)).toEqual([{ id: ID, kind: 'agent' }])
  })

  it('an interim notification opens the agent even when the tracker had closed it', () => {
    const t = read(LAUNCH_CALL, LAUNCHED, FINISHED_QUEUED, INTERIM_QUEUED)
    expect(t.live(NOW)).toEqual([{ id: ID, kind: 'agent' }])
  })

  it('the Ctrl+C that stops it closes it, and a late copy of an interim notification queued before does not open it again', () => {
    const t = read(LAUNCH_CALL, LAUNCHED, INTERIM_QUEUED, KILLED_QUEUED, KILLED)
    expect(t.live(NOW)).toEqual([])
    t.feedLine(INTERIM_DELIVERED)
    expect(t.live(NOW)).toEqual([])
  })

  it('a late copy of a finished notification does not close an agent resumed since', () => {
    const t = read(LAUNCH_CALL, LAUNCHED, FINISHED_QUEUED, RESUMED, FINISHED_DELIVERED)
    expect(t.live(NOW)).toEqual([{ id: ID, kind: 'agent' }])
  })
})

describe('RELAYFIX B1: the task list Claude Code writes after a compaction', () => {
  it('"completed" for an agent whose last notification was interim leaves it open', () => {
    const t = read(LAUNCH_CALL, LAUNCHED, INTERIM_QUEUED, STATUS_AFTER_COMPACT('completed'))
    expect(t.live(NOW)).toEqual([{ id: ID, kind: 'agent' }])
  })

  it('"completed" for an agent with no interim notification still closes it', () => {
    const t = read(LAUNCH_CALL, LAUNCHED, STATUS_AFTER_COMPACT('completed'))
    expect(t.live(NOW)).toEqual([])
  })

  it('"running" opens the task, as an agent or a shell by its type', () => {
    const t = read(STATUS_AFTER_COMPACT('running'), STATUS_AFTER_COMPACT('running').replace(ID, 'b1').replace('local_agent', 'local_bash'), STATUS_AFTER_COMPACT('running').replace(ID, 'x1').replace('local_agent', 'remote_thing'))
    expect(t.live(NOW)).toEqual([{ id: ID, kind: 'agent' }, { id: 'b1', kind: 'bash' }])
  })

  it('review: a revived agent is not closed by a later task_status "completed" either (only its own notification, a kill or TaskStop)', () => {
    const t = read(LAUNCH_CALL, LAUNCHED, INTERIM_QUEUED, RESUMED, STATUS_AFTER_COMPACT('completed'))
    expect(t.live(NOW).map((w) => w.kind)).toEqual(['agent'])
  })
})
