# FLAKES round 8 brief (lead ruling, 2026-11-29)

These are the reviews of 61a0d9c4..a07a73f2. The Codex R7 review is in flakes-codex-review.md and the Opus R7 review is in flakes-review.md. Both say LAND AFTER
FIXES. Everything below is fixed this round; write a red test first for each behaviour and give the run ids.

## Must fix
- **F8-1, the pane stuck on "Opening Lumopolis…" (Opus B1 BLOCKING, Codex HIGH 1).** The ordering that breaks:
  1. The pane is mapping a1 and showing run 2's first map.
  2. Run 2 fails, and its adopt worldGet is still in flight.
  3. a1 fails.
  4. The fetch returns null and clears the map, leaving no error and mapping off.

  Fix: when the fetch resolves, recheck whether the pane is still waiting. If it waits on nothing, show the error, set
  mapping off, and show Try again. Red-test exactly this ordering, plus the variant where the fetch errors.
  Invariant (add a test helper and assert it in every FR6/F8 test): **the pane is never left showing no world, no
  error and no progress at once.**
- **F8-2, the user's own failure is always visible and retryable (Codex HIGH 2, Opus I1).**
  - **Ruling:** when the pane's own compile fails while it shows a borrowed first map, keep the map and also show
    the own error with Try again at once, without waiting for run 2.
  - **Ruling:** the pane keeps following the taken run, so run 2's progress bar and its end (full world or failure)
    still reach the pane.
  - Pressing Try again starts a new own run as usual.
  - Restore the test at WorldView.test.tsx:3752 so it checks for "Try again" right after the own failure, before
    any run-2 event. Add a test where run 2 hangs: Try again must still be there.
- **F8-3, only the owner's failure clears the borrowed map (Codex MED :711).** A non-owner run's failure, including one
  whose follow-up worldGet errors (the `:702` error-to-null path), never clears the map. Fix `takenMapGone` to match
  the owner-only rule, or say exactly which behaviour it pins and why it is consistent.
- **F8-4, FR6-2 covers the opening fetch too (Codex MED :574).** A delayed opening worldGet never installs a first map
  over a full world that is already on screen. Red-test that ordering.
- **F8-5, an attach reply for a run that already finished (Codex MED :565).** If that run's done event arrived before
  worldAttach resolved, don't register a waiter that never settles. Track recently finished run ids, or settle at
  once. Red-test it.
- **F8-6, tests that prove the fix (Codex LOW, Opus I2).** ownAnswer and takenMapGone pass at 61a0d9c4. Either make each
  one pin new bookkeeping, so it fails at base, or label it as a regression pin in its name. Add mutants for the B1
  recheck, the owner-only clear, the opening-fetch guard and the attach settle.

## Also fix
- N1: the comment at :712 ("the pane's own run goes on") must be true after F8-1.
- N2: `whenComplete` and `askLink.setDoc` (455-475) clear `mapRunRef` when they show a full world.
- Any remaining accepted limit goes in WorldView.tsx's own header, not only in the report.

## Then
- Mutants (an equivalence argument for any survivor).
- Changed-line coverage at the final head: run it on the final sha, not an intermediate one.
- Static.
- The 3-OS soaks (120 each).
- The suite on all three OSes.
- A CI-1 draft PR "CI: FLAKES (do not merge)", closed after its run.
- flakes-report.md gets a §17.
- Report in under 300 words.
