/**
 * RELAYDIALOG (AUTORELAY, 1.63.6): Claude Code asks a question in the session the relay started.
 *
 * Claude Code 2.1.336 can open a select dialog in a fresh session (the folder trust question before its SessionStart
 * hook runs; the fullscreen renderer offer after it, as on T4 run 3). Nothing goes on until a person answers it, and
 * Termpolis must never type into it. So while one is on the new session's screen the 90 s receipt wait is paused, the
 * badge asks the person to answer it, and the note stays; when the dialog closes the 90 s wait starts again.
 *
 * A: the dialog drawn before SessionStart (the receipt still waiting), answered at +95 s: the handoff is done.
 * C: the dialog drawn after SessionStart (the note delivered, the first prompt held), answered at +95 s: done.
 * In both the new session ran its first prompt only after its note. 95 s is past the 90 s wait, so a relay that kept
 * counting through the question would have failed. The 10 min bound is not reached here: the real timing runs
 * (auto-relay-dialog-bound.spec.ts runs the bound, under TERMPOLIS_TEST_TIMING).
 * Each case has its own app and its own Claude started by hand, and checks it starts with no relay on the pane, so
 * C runs the same whether A ran before it, failed, or was left out.
 */
import { test, expect } from '@playwright/test'
import { openRelayRig, expectNoteBeforeFirstPrompt, dialogOrder, QUESTION_TEXT, DONE_TEXT, type RelayRig, type LogLine } from './helpers/relayDialogRig'

const ANSWER_AT_MS = 95_000

/**
 * Compacts the current session with a dialog due in the next one; answers it at +95 s; the handoff must be done.
 * Returns the new session.
 */
async function relayAnsweredLate(rig: RelayRig, current: LogLine, when: 'before' | 'after'): Promise<LogLine> {
  const chip = () => rig.page.getByTestId('model-relay-chip')
  const text = () => rig.page.getByTestId('model-relay-text')
  const before = rig.starts().length
  rig.dialog(when)
  await rig.typeLine('/compact-e2e')
  await expect(chip()).toHaveAttribute('data-phase', 'countdown', { timeout: 45_000 })
  await expect.poll(() => rig.starts().length, { timeout: 180_000 }).toBe(before + 1)
  const fresh = rig.starts()[before]
  await expect.poll(() => rig.logLines().some((l) => l.ev === 'dialog' && l.sid === fresh.sid), { timeout: 30_000 }).toBe(true)

  // The question is on the badge, and stays there past the 90 s wait: the clock is paused, nothing typed, nothing failed.
  await expect(text()).toHaveText(QUESTION_TEXT, { timeout: 15_000 })
  const shownAt = Date.now()
  await expect(chip()).toHaveAttribute('data-phase', 'verifying')
  while (Date.now() - shownAt < ANSWER_AT_MS) {
    await rig.page.waitForTimeout(5_000)
    await expect(chip()).toHaveAttribute('data-phase', 'verifying')
    await expect(text()).toHaveText(QUESTION_TEXT)
  }
  expect(rig.logLines().filter((l) => l.ev === 'answer' && l.sid === fresh.sid)).toEqual([])

  await rig.pressEnter()
  await expect(chip()).toHaveAttribute('data-phase', 'done', { timeout: 60_000 })
  const shown = ((await text().textContent()) || '').match(DONE_TEXT)
  expect(shown).not.toBeNull()
  expect(dialogOrder(rig, fresh.sid!)).toEqual(when === 'before' ? ['dialog', 'answer', 'SessionStart'] : ['dialog', 'SessionStart', 'answer'])
  // The note was written by a hidden fork of the old session, in the background, and is in memory under the id the chip shows.
  expect(rig.forks().map((f) => f.sid).slice(-1)).toEqual([current.sid])
  expect(await rig.typedAsks()).toBe(0)
  expect(await rig.note(shown![1])).toContain(`Handoff from session ${current.sid}. Goal: the e2e relay.`)
  expectNoteBeforeFirstPrompt(rig, fresh, current.sid!)
  expect(rig.logLines().some((l) => l.ev === 'exit' && l.sid === current.sid)).toBe(true)
  expect(rig.logLines().filter((l) => l.ev === 'error')).toEqual([])
  return fresh
}

/** One case in its own app: Claude started by hand, a known start with no relay on the pane, then the case. */
function relayCase(title: string, when: 'before' | 'after'): void {
  test.describe.serial(`${title} (real app, real hook, mock Claude)`, () => {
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

    test(`${title}: the handoff is done`, async () => {
      test.setTimeout(420_000)
      // The known start: this app has not relayed yet; one Claude, started by hand, and no badge on the pane.
      expect(rig.starts().map((s) => s.sid)).toEqual([current.sid])
      await expect(rig.page.getByTestId('model-relay-chip')).toHaveCount(0)
      await relayAnsweredLate(rig, current, when)
    })
  })
}

relayCase('A: a question from Claude Code before SessionStart, answered at +95 s', 'before')
relayCase('C: a question from Claude Code after SessionStart (the note delivered), answered at +95 s', 'after')
