/**
 * RELAYE2E B1 (AUTORELAY): the automatic fresh session never quits a Claude whose background agent is still running.
 *
 * The 12-09 incident (lead session 9a316a53, relay-log 15:49:57Z): a background agent was launched, said it had finished,
 * was resumed with SendMessage, and then sent a completed notification saying it was waiting on its own background work,
 * so it was still running. Claude then compacted. The relay read the session as idle, pressed Ctrl+C 23 ms after it
 * prepared the note, and Claude killed the agent (agents_killed). The mock writes such lines the way Claude Code 2.1.340
 * does (e2e/mocks/mock-claude.cjs) in a real terminal of the real app, with the real memory hook. Three cases, each with
 * its own app and its own Claude started by hand:
 *   (i)  `/agent-resume-e2e`  the incident: launched, "finished", resumed by SendMessage, an interim completed notification.
 *   (iv) `/agent-revive-e2e`  a SendMessage revival: launched, a final notification and a task_status completed, then
 *                             resumed by SendMessage (running again).
 *   (v)  `/agent-grep-e2e`    the session greps its own transcript: a Bash result quotes a completed notification block
 *                             naming the live agent.
 * Each ends with a compaction and a turn_duration that carries no pendingBackgroundAgentCount.
 *
 * Expected: while the agent runs, no Ctrl+C reaches Claude and it is not quit; the badge waits. Once the agent's real last
 * notification says it finished, the relay goes on by itself: the note reaches the new session, the receipt is read, and
 * no failure banner was ever shown.
 */
import { test, expect } from '@playwright/test'
import { openRelayRig, expectNoteBeforeFirstPrompt, type RelayRig, type LogLine } from './helpers/relayDialogRig'
import { watchBadge, badgeShown, errorBanners, appendTranscript, expectHandoffDelivered } from './helpers/relayWatch'

/** How long the agent keeps running after the compaction: past the 10 s countdown and a background note write. */
const AGENT_RUNS_MS = 45_000
const AGENT_ID = 'a0ae12dcb7938c8d1'
const V = { version: '2.1.340', entrypoint: 'cli', userType: 'external', isSidechain: false }

type Case = { name: string; command: string; shape: (lines: any[]) => void }

const CASES: Case[] = [
  {
    name: '(i) resumed by SendMessage after "finished", then an interim notification',
    command: '/agent-resume-e2e',
    shape: (lines) => {
      expect(lines.some((l) => l.toolUseResult?.resumedAgentId === AGENT_ID)).toBe(true)
      expect(lines.some((l) => l.type === 'user' && typeof l.message?.content === 'string' && l.message.content.includes('is waiting on its own background work'))).toBe(true)
    },
  },
  {
    name: '(iv) revived by SendMessage after a final notification and a task_status completed',
    command: '/agent-revive-e2e',
    shape: (lines) => {
      expect(lines.some((l) => l.type === 'attachment' && l.attachment?.type === 'task_status' && l.attachment?.taskId === AGENT_ID && l.attachment?.status === 'completed')).toBe(true)
      const revived = lines.findIndex((l) => l.toolUseResult?.resumedAgentId === AGENT_ID)
      const status = lines.findIndex((l) => l.attachment?.type === 'task_status')
      expect(revived).toBeGreaterThan(status)
    },
  },
  {
    name: '(v) a Bash result quotes a completed notification of the live agent',
    command: '/agent-grep-e2e',
    shape: (lines) => {
      const r = lines.find((l) => l.type === 'user' && Array.isArray(l.message?.content) && typeof l.message.content[0]?.content === 'string' && l.message.content[0].content.includes('<task-notification>'))
      expect(r, 'the Bash result quoting the notification').toBeTruthy()
      expect(r.message.content[0].content).toContain(`<task-id>${AGENT_ID}</task-id>`)
      expect(lines.some((l) => l.toolUseResult?.resumedAgentId)).toBe(false)
    },
  },
]

for (const c of CASES) {
  test.describe.serial(`B1 ${c.name} (real app, real hook, mock Claude)`, () => {
    let rig: RelayRig
    let current: LogLine

    test.beforeAll(async () => {
      rig = await openRelayRig()
    })

    test.afterAll(async () => {
      await rig.close()
    })

    test('Claude is running by hand in a connected terminal', async () => {
      test.setTimeout(120_000)
      current = await rig.ready()
    })

    test('no Ctrl+C while the agent runs; the relay goes on once it finished', async () => {
      test.setTimeout(420_000)
      const chip = () => rig.page.getByTestId('model-relay-chip')
      await expect(chip()).toHaveCount(0)
      await watchBadge(rig.page)
      const ctrlc = () => rig.logLines().filter((l) => l.ev === 'ctrlc' && l.sid === current.sid) as Array<LogLine & { at: number }>

      await rig.typeLine(c.command)
      await expect.poll(() => rig.logLines().some((l) => l.ev === 'compacted' && l.sid === current.sid), { timeout: 30_000 }).toBe(true)
      const compactedAt = Date.now()
      const lines = rig.transcript(current.sid!)
      expect(lines.some((l) => l.toolUseResult?.status === 'async_launched' && l.toolUseResult?.agentId === AGENT_ID)).toBe(true)
      c.shape(lines)
      expect(lines.filter((l) => l.type === 'system' && l.subtype === 'turn_duration').slice(-1)[0]?.pendingBackgroundAgentCount).toBeUndefined()

      // The agent runs on: nothing may press Ctrl+C or quit this Claude, and no new session starts.
      while (Date.now() - compactedAt < AGENT_RUNS_MS) {
        await rig.page.waitForTimeout(1_000)
        expect(ctrlc(), `Termpolis pressed Ctrl+C in a session whose background agent ${AGENT_ID} is still running`).toEqual([])
        expect(rig.logLines().filter((l) => l.ev === 'exit' && l.sid === current.sid)).toEqual([])
        expect(rig.starts().map((s) => s.sid)).toEqual([current.sid])
      }
      const shown = await badgeShown(rig.page)
      expect(shown.map((s) => s.phase)).not.toContain('switching')
      await expect(chip()).toHaveAttribute('data-phase', 'waiting')

      // The agent's real last notification: finished, with no interim note. The turn it starts ends with turn_duration.
      const finishedAt = Date.now()
      const done = `<task-notification>\n<task-id>${AGENT_ID}</task-id>\n<status>completed</status>\n<summary>Agent "Package resume" finished</summary>\n<result>All rounds done; the branch is pushed.</result>\n</task-notification>`
      appendTranscript(rig, current.sid!, [
        { type: 'queue-operation', operation: 'enqueue', content: done },
        { type: 'queue-operation', operation: 'dequeue' },
        { ...V, type: 'user', message: { role: 'user', content: done } },
        { ...V, type: 'assistant', message: { id: 'msg_agentdone0001', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'The package agent is done.' }], usage: { input_tokens: 4, cache_read_input_tokens: 9000, cache_creation_input_tokens: 300, output_tokens: 30 } } },
        { ...V, type: 'system', subtype: 'turn_duration', durationMs: 1800, isMeta: false },
      ])

      await expect(chip()).toHaveAttribute('data-phase', 'done', { timeout: 180_000 })
      expect(rig.starts().length).toBe(2)
      const fresh = rig.starts()[1]
      expectHandoffDelivered(rig, fresh, current.sid!)
      expectNoteBeforeFirstPrompt(rig, fresh, current.sid!)
      // Every Ctrl+C came after the agent finished.
      expect(ctrlc().filter((l) => l.at < finishedAt)).toEqual([])
      expect(await errorBanners(rig.page)).toEqual([])
      expect(rig.logLines().filter((l) => l.ev === 'error')).toEqual([])
    })
  })
}
