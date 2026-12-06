/**
 * RELAYDIALOG (AUTORELAY, 1.63.6), the bound: a question in the new session that nobody answers.
 *
 * B: Claude Code's dialog is drawn before SessionStart and left unanswered. The relay waits on it for its bound (10 min;
 * TERMPOLIS_TEST_TIMING runs it at a tenth, 60 s; the 90 s receipt wait is not shortened), then fails with a reason that
 * names the question, keeping Go back and Retry. The note is kept for the session: the late answer runs the
 * SessionStart hook, which still gets the note, the first prompt runs after it, and the badge shows the handoff done.
 */
import { test, expect } from '@playwright/test'
import { openRelayRig, expectNoteBeforeFirstPrompt, dialogOrder, QUESTION_TEXT, DONE_TEXT, type RelayRig, type LogLine } from './helpers/relayDialogRig'

const BOUND_MS = 60_000 // DIALOG_BOUND_MS (10 min) under TERMPOLIS_TEST_TIMING
const BOUND_TEXT = /^A Claude Code question in the new session wasn't answered\. Go back resumes the old session; Retry starts a fresh one from the same note \((mem-\d{10,}-\d+-[0-9a-f]{6})\)\.$/

let rig: RelayRig
let current: LogLine

test.beforeAll(async () => {
  rig = await openRelayRig({ TERMPOLIS_TEST_TIMING: '1' })
})

test.afterAll(async () => {
  await rig.close()
})

const chip = () => rig.page.getByTestId('model-relay-chip')
const text = () => rig.page.getByTestId('model-relay-text')

test.describe.serial('An unanswered question from Claude Code in the new session (real app, real hook, mock Claude)', () => {
  test('Claude is running by hand in a connected terminal', async () => {
    test.setTimeout(120_000)
    current = await rig.ready()
  })

  test('B: unanswered, the relay fails at the bound naming the question; a late answer still gets the note: done', async () => {
    test.setTimeout(420_000)
    rig.dialog('before')
    await rig.typeLine('/compact-e2e')
    await expect(chip()).toHaveAttribute('data-phase', 'countdown', { timeout: 45_000 })
    await expect.poll(() => rig.starts().length, { timeout: 180_000 }).toBe(2)
    const fresh = rig.starts()[1]
    await expect.poll(() => rig.logLines().some((l) => l.ev === 'dialog' && l.sid === fresh.sid), { timeout: 30_000 }).toBe(true)
    await expect(text()).toHaveText(QUESTION_TEXT, { timeout: 15_000 })
    const shownAt = Date.now()

    // The bound, not the 90 s wait and not the hook: the reason names the question; Go back and Retry stay.
    await expect(chip()).toHaveAttribute('data-phase', 'failed', { timeout: BOUND_MS + 60_000 })
    expect(Date.now() - shownAt).toBeGreaterThanOrEqual(BOUND_MS - 2_000)
    const reason = (await text().textContent()) || ''
    const failed = reason.match(BOUND_TEXT)
    expect(failed, reason).not.toBeNull()
    await expect(rig.page.getByTestId('model-relay-goback')).toBeVisible()
    await expect(rig.page.getByTestId('model-relay-retry')).toBeVisible()
    // Nothing was typed into the dialog, and the session still waits on it.
    expect(rig.logLines().filter((l) => l.ev === 'answer' || (l.ev === 'exit' && l.sid === fresh.sid))).toEqual([])
    expect(rig.starts()).toHaveLength(2)

    // The late answer: the hook runs only now, the note is still there for it, and the handoff is done.
    await rig.page.waitForTimeout(5_000)
    await rig.pressEnter()
    await expect(chip()).toHaveAttribute('data-phase', 'done', { timeout: 60_000 })
    const shown = ((await text().textContent()) || '').match(DONE_TEXT)
    expect(shown).not.toBeNull()
    expect(shown![1]).toBe(failed![1])
    expect(dialogOrder(rig, fresh.sid!)).toEqual(['dialog', 'answer', 'SessionStart'])
    expect(rig.forks().map((f) => f.sid)).toEqual([current.sid])
    expect(await rig.typedAsks()).toBe(0)
    expect(await rig.note(shown![1])).toContain(`Handoff from session ${current.sid}. Goal: the e2e relay.`)
    expectNoteBeforeFirstPrompt(rig, fresh, current.sid!)
    expect(rig.starts()).toHaveLength(2)
    expect(rig.logLines().filter((l) => l.ev === 'error')).toEqual([])
  })
})
