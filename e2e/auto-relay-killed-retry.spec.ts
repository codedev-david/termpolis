/**
 * RELAYE2E A4 and A6 (AUTORELAY): the relay's own Ctrl+C, and Retry, never cost the user work without saying so.
 *
 * A4: Claude Code 2.1.340 stops a running background agent on ONE Ctrl+C at an idle prompt (measured 12-09: no dialog,
 *     no hint, no exit; the transcript gets a queued "stopped" notice and system agents_killed). The agent here is one
 *     the transcript does not show, so the relay presses. Expected: the relay sees the stop on its first press, presses
 *     nothing more, quits nothing, starts nothing, and says so in a failure banner at once, not stuck behind the queued
 *     notice that never leaves the queue.
 * A6: the new session's SessionStart context is lost after main handed the note over (the hook gave up first, the 12-09
 *     relays), so the receipt never sees the note and the relay fails at its 90 s wait, offering Retry. The new session
 *     has meanwhile answered its first prompt: it is working. Expected: Retry presses nothing in it, starts nothing,
 *     and says it left the working session alone.
 * Each case has its own app and its own Claude started by hand.
 */
import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { openRelayRig, type RelayRig, type LogLine } from './helpers/relayDialogRig'
import { watchBadge } from './helpers/relayWatch'

const AGENT_STOPPED_TEXT = 'Termpolis stopped a background agent: Claude Code ended it on the Ctrl+C meant to quit this session. Nothing more was pressed, and this session keeps running; ask Claude to start the agent again.'
const WORKING_FRESH_TEXT = /^The fresh session is already working, so Retry didn't quit it\. /

test.describe.serial('A4: the relay\'s Ctrl+C stopped a background agent (real app, real hook, mock Claude)', () => {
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

  test('one press, the stop reported at once, nothing quit and nothing started', async () => {
    test.setTimeout(420_000)
    const chip = () => rig.page.getByTestId('model-relay-chip')
    const mine = (ev: string) => rig.logLines().filter((l) => l.ev === ev && l.sid === current.sid)
    await expect(chip()).toHaveCount(0)
    await watchBadge(rig.page)
    fs.writeFileSync(path.join(rig.relayDir, 'kill-on-ctrlc'), 'agent')
    await rig.typeLine('/compact-e2e')
    await expect.poll(() => mine('agents-killed').length, { timeout: 240_000 }).toBe(1)

    // Reported, not waited out behind the queued notice.
    await expect(chip()).toHaveAttribute('data-phase', 'failed', { timeout: 60_000 })
    await expect(rig.page.getByTestId('model-relay-text')).toHaveText(AGENT_STOPPED_TEXT)
    // Nothing after it: one Ctrl+C in all, the session kept, no new session; and still so a while later.
    for (let i = 0; i < 2; i++) {
      expect(mine('ctrlc'), 'the relay pressed Ctrl+C again after Claude Code stopped the agent').toHaveLength(1)
      expect(mine('exit')).toEqual([])
      expect(rig.starts().map((s) => s.sid)).toEqual([current.sid])
      if (i === 0) await rig.page.waitForTimeout(15_000)
    }
    await expect(chip()).toHaveAttribute('data-phase', 'failed')
    expect(rig.logLines().filter((l) => l.ev === 'error' || l.ev === 'stray')).toEqual([])
  })
})

test.describe.serial('A6: Retry over a fresh session that is already working (real app, real hook, mock Claude)', () => {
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

  test('the receipt fails, Retry is pressed, and the working session is left alone', async () => {
    test.setTimeout(480_000)
    const chip = () => rig.page.getByTestId('model-relay-chip')
    await expect(chip()).toHaveCount(0)
    await watchBadge(rig.page)
    fs.writeFileSync(path.join(rig.relayDir, 'start-context-lost'), 'lost')
    await rig.typeLine('/compact-e2e')
    await expect.poll(() => rig.starts().length, { timeout: 240_000 }).toBe(2)
    const fresh = rig.starts()[1]
    expect(fresh.sid).not.toBe(current.sid)
    await expect.poll(() => rig.logLines().some((l) => l.ev === 'start-context-lost' && l.sid === fresh.sid), { timeout: 30_000 }).toBe(true)

    // The receipt never sees the note: the relay fails at its wait and offers Retry.
    await expect(chip()).toHaveAttribute('data-phase', 'failed', { timeout: 180_000 })
    const retry = rig.page.getByTestId('model-relay-retry')
    await expect(retry).toBeVisible()
    // The new session is working: it answered its first prompt.
    expect(rig.transcript(fresh.sid!).some((l) => l.type === 'assistant'), 'the fresh session made no request').toBe(true)
    const freshKeys = () => rig.logLines().filter((l) => (l.ev === 'ctrlc' || l.ev === 'exit') && l.sid === fresh.sid)
    expect(freshKeys()).toEqual([])

    await retry.click()
    const until = Date.now() + 30_000
    while (Date.now() < until) {
      expect(freshKeys(), 'Retry pressed Ctrl+C in the fresh session that was already working').toEqual([])
      expect(rig.starts().map((s) => s.sid), 'Retry started another session over the working one').toEqual([current.sid, fresh.sid])
      await rig.page.waitForTimeout(1_000)
    }
    await expect(chip()).toHaveAttribute('data-phase', 'failed', { timeout: 30_000 })
    await expect(rig.page.getByTestId('model-relay-text')).toHaveText(WORKING_FRESH_TEXT)
    expect(freshKeys()).toEqual([])
    expect(rig.starts()).toHaveLength(2)
    expect(rig.logLines().filter((l) => l.ev === 'error' || l.ev === 'stray')).toEqual([])
  })
})
