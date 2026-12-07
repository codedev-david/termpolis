// @vitest-environment node
// AUTORELAY (1.63.6): a Monitor's end is inferred (timeout_ms, capped at 30 min, plus 60 s grace). When the guess
// is wrong and the monitor is still alive past it, the clean-point check says "clean", the quit meets Claude's
// "Background work is running" dialog, Esc answers Stay, and nothing is lost: no Enter, no launch line, the note
// still pending for a later try. This runs the real tracker into the real quit.
import { describe, it, expect } from 'vitest'
import { ClaudeBusyTracker, MONITOR_GRACE_MS } from '../../src/main/claudeBusy'
import { launchFromHandoff, type RelayIO } from '../../src/renderer/src/lib/relay'

const T0 = Date.parse('2026-12-03T10:00:00.000Z')
const ID = 'mem-1764756000000-3-a1b2c3'
const iso = (ms: number): string => new Date(ms).toISOString()

describe('a monitor alive past its inferred deadline', () => {
  it('reads as clean, the quit meets the dialog, Esc answers Stay, and nothing else is typed', async () => {
    const tracker = new ClaudeBusyTracker()
    tracker.feed({ type: 'assistant', timestamp: iso(T0), message: { content: [{ type: 'tool_use', id: 'm', name: 'Monitor', input: { timeout_ms: 60_000 } }] } })
    tracker.feed({ type: 'user', timestamp: iso(T0), message: { content: [{ type: 'tool_result', tool_use_id: 'm', content: 'ok' }] }, toolUseResult: { taskId: 'mon' } })
    const past = T0 + 60_000 + MONITOR_GRACE_MS + 1
    expect(tracker.busy(T0 + 60_000 + MONITOR_GRACE_MS)).toBe(true)
    // The wrong guess: by the transcript the monitor has ended, so the check lets the quit go ahead.
    expect(tracker.busy(past)).toBe(false)

    // Claude still has it, so the first Ctrl+C opens the exit dialog.
    const writes: string[] = []
    let screen = ''
    const io: RelayIO = {
      write: (d) => { writes.push(d); if (d === '\x03') screen = 'Background work is running · 1. Exit and stop tasks  2. Stay' },
      sleep: async () => undefined,
      now: () => past,
      outputMark: async () => 0,
      outputSince: async () => screen,
      shellAlone: async () => false,
      backgroundWork: async () => tracker.busy(past),
    }
    const res = await launchFromHandoff(io, ID, null, null, 'claude', { nonce: 'a'.repeat(32), family: 'posix' })
    expect(res).toEqual({ started: false, busy: true, reason: expect.stringMatching(/background work running.*not quit.*the handoff is saved/i) })
    expect(writes).toEqual(['\x03', '\x1b'])
    expect(writes.join('')).not.toContain('\r')
  })
})
