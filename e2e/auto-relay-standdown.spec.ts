/**
 * RELAYE2E B3 (AUTORELAY): the relay shows no failure banner when nothing failed.
 *
 * A: a clean relay. Compacted, counted down, the note written in the background, Claude quit, the new session started
 *    with the note, the receipt read: done, and no failure banner at any moment (the badge is watched every 50 ms).
 * B: a stand-down because the session got busy. Each time the relay presses Ctrl+C, Claude Code answers with its
 *    "Background work is running" dialog (the mock's bg-dialog switch; work Claude Code knows of that its transcript does
 *    not show yet), so the relay answers Stay and nothing is quit. Standing down is the relay doing its job: the badge
 *    must not turn it into an error ("Claude has background work running, so it was not quit", relay-log not-quit).
 *    Expected: the session is never quit, no new session starts, and no failure banner is shown while it stays busy.
 * Each case has its own app and its own Claude started by hand.
 */
import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { openRelayRig, expectNoteBeforeFirstPrompt, DONE_TEXT, type RelayRig, type LogLine } from './helpers/relayDialogRig'
import { watchBadge, badgeShown, errorBanners, expectHandoffDelivered } from './helpers/relayWatch'

/** How long the session stays busy after the relay first met the dialog: past the four tries the relay makes today. */
const BUSY_FOR_MS = 120_000

test.describe.serial('B3 A: a clean relay (real app, real hook, mock Claude)', () => {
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

  test('done, the note delivered, the receipt read, and never a failure banner', async () => {
    test.setTimeout(300_000)
    const chip = () => rig.page.getByTestId('model-relay-chip')
    await expect(chip()).toHaveCount(0)
    await watchBadge(rig.page)
    await rig.typeLine('/compact-e2e')
    await expect(chip()).toHaveAttribute('data-phase', 'done', { timeout: 180_000 })
    const shown = ((await rig.page.getByTestId('model-relay-text').textContent()) || '').match(DONE_TEXT)
    expect(shown).not.toBeNull()
    expect(rig.starts().length).toBe(2)
    const fresh = rig.starts()[1]
    expectHandoffDelivered(rig, fresh, current.sid!)
    expectNoteBeforeFirstPrompt(rig, fresh, current.sid!)
    expect(await rig.note(shown![1])).toContain(`Handoff from session ${current.sid}. Goal: the e2e relay.`)
    // Nothing late turns a done relay into a failure.
    await rig.page.waitForTimeout(10_000)
    await expect(chip()).toHaveAttribute('data-phase', 'done')
    const phases = (await badgeShown(rig.page)).map((s) => s.phase)
    expect(phases).toContain('countdown')
    expect(phases).toContain('verifying')
    expect(await errorBanners(rig.page)).toEqual([])
    expect(rig.logLines().filter((l) => l.ev === 'error')).toEqual([])
  })
})

test.describe.serial('B3 B: a stand-down because the session got busy (real app, real hook, mock Claude)', () => {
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

  test('busy at the quit: Stay, nothing quit, and no failure banner', async () => {
    test.setTimeout(420_000)
    const chip = () => rig.page.getByTestId('model-relay-chip')
    await expect(chip()).toHaveCount(0)
    await watchBadge(rig.page)
    fs.writeFileSync(path.join(rig.relayDir, 'bg-dialog'), 'busy')
    await rig.typeLine('/compact-e2e')
    await expect.poll(() => rig.logLines().some((l) => l.ev === 'bg-dialog' && l.sid === current.sid), { timeout: 180_000 }).toBe(true)
    const firstAt = Date.now()
    // The relay answered Claude Code's dialog with Stay (Esc), never with the second Ctrl+C that stops the work.
    await expect.poll(() => rig.logLines().some((l) => l.ev === 'bg-stay' && l.sid === current.sid), { timeout: 15_000 }).toBe(true)

    while (Date.now() - firstAt < BUSY_FOR_MS) {
      await rig.page.waitForTimeout(2_000)
      expect(await errorBanners(rig.page), 'a stand-down because the session was busy showed a failure banner').toEqual([])
      expect(rig.logLines().filter((l) => l.ev === 'exit' && l.sid === current.sid)).toEqual([])
      expect(rig.starts().map((s) => s.sid)).toEqual([current.sid])
    }
    expect(await errorBanners(rig.page)).toEqual([])
    expect(rig.logLines().filter((l) => l.ev === 'error')).toEqual([])
  })
})
