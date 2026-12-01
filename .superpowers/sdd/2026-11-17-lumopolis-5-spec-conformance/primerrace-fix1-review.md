# PRIMERRACE fix round 1 review (719a2155..5408d483)

Scope: I-1, M-1, M-6 only. Read the diff and the code in the worktree. Ran the two touched unit test files, no e2e: 318 passed;
agentLaunch.ts and promptReport.ts 100/100/100/100.

## Per-item verdict

**I-1: Fixed.** `agentGone` remembers `osSaidAlone` and returns gone on a later OS null, without asking the screen. This restores the
documented rule exactly (before the fix, a null after a true meant gone). The screen is still asked only when no OS "true" came before
it, so it can only add "at its prompt". An OS false after a true still returns not gone. The new `it.each` (two-line prompt, submitted
line) fails on the old line: the screen reads false, so the old code pastes. It also asserts the OS was asked exactly twice.

**M-1: Fixed.** `watchTerminal` subscribes to the store from the start of the launch (only for waiting targets). `shellCameUp` checks
`gone()` before and after each read. The flush and the command are skipped when gone, and the command is checked once more after
COMMAND_DELAY_MS. A same-id replacement stays gone, and a terminal added after the launch counts as not gone. `stop` is called on
every path. Of the 8 tests, 6 fail on the old code. The two that pass either way (added-after-launch, and stops watching) guard
against over-correction, which is right. Reading the diff, the old code writes to the closed id at the cap.

**M-6: Fixed.** The result is now asserted `toBe(true)` with a clear message. The annotation wording changed only in the note the
implementer says changed, and no other assertion changed.

## Implementer's concern (30 s prompt report required on every OS)

Acceptable. The e2e default shell is powershell, and its integration writes OSC 9;9 on every OS (shellIntegration.ts:104). The
integration is on unless TERMPOLIS_DISABLE_SHELL_INTEGRATION is set, which the spec's env does not set. On macOS and Linux the product
already waits for this same report up to 15 s, so 30 s is a looser bar there. Residual risk: a Windows machine whose profile takes more
than 30 s to show the first prompt now fails instead of passing. That is the stated intent, and the failure message names the cause.

## New issues in the touched lines

None blocking.
- Nit: a terminal removed and re-added with the same id inside one store update (one `set`) is not seen as gone, because the subscriber
  sees it present both times. Today's callers close and re-add in separate updates, so this is theoretical.
- Constraints: ES2020 holds (`some`, `map`, `filter` only). Coverage is 100% on the touched renderer files. No wording changes beyond
  comments and the one e2e note.

## Out of scope (noted)

- M-2 to M-5 stay parked as agreed. A launch that is `gone` is not marked 'failed' or cleared from the launch gate. That is intended
  (the id may belong to a new shell). A closed terminal's pending mark is the store's cleanup, not this launch's.

## Verdict: Approved
