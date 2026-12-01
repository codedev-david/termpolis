# FLAKES round 9 brief (lead ruling, 2026-11-30)

These are the reviews of a07a73f2..3f21bd05. The Codex R8 review is in flakes-codex-review.md and the Opus R8 review is in flakes-review.md. Both
say LAND AFTER FIXES. Opus closes R7 B1, I1 and I2, and has no BLOCKING finding. Everything below is fixed in this round: red test first for each
behaviour, with run ids.

## Must fix
- **F9-1, a stale answer never brings back a dead run's map (Codex HIGH :751).**
  - The ordering:
    1. Run 2 pushes a first map, and its provisional worldGet is in flight.
    2. Run 2 fails, and the failure fetch answers null first, so the pane clears the map and shows Try again.
    3. The earlier provisional answer installs the dead map and clears the error.
  - Fix: every worldGet answer is checked against a sequence or generation, per run and per pane. An answer for a run that has
    already ended, or one older than the last state the pane applied, is dropped.
  - Red-test that ordering, plus the variant where the provisional answer errors.
- **F9-2, the opening answer can't overwrite a newer state, or an error cover a full world (Codex MED :594 docRef race; Opus I1).**
  - Don't decide on `docRef`, which updates only at render. Use the same generation check as F9-1, or a ref written
    synchronously when an answer is applied.
  - When a full world is already shown, an opening answer of null, of a failure, or of a first map does nothing to the world.
    The pane's own later failure shows as the banner over the world, never as the error page. Name the rule in the header.
  - Red tests:
    - Codex's ordering, with both answers queued before React commits (no act() flush between them);
    - Opus's ordering: the push shows a full world, the opening answers null, the own compile fails, and the world stays with the banner;
    - the same with the opening answering a failure.
- **F9-3, ownership is cleared whenever a full world is shown (Codex MED :594; Opus N1).**
  - Every path that installs a full world clears mapRunRef, the opening answer included.
  - Test the consequence Codex gives:
    1. Run 2 owns a first map.
    2. The opening answer installs a full world.
    3. The pane attaches to run 3, and run 3 fails.
    4. Assert that mapRunRef is null, that the world stays, and that run 3's failure shows as the banner.
- **F9-4, no attach wait can outlive its run (Codex MED :681).**
  - A bounded recently-finished cache can evict a run before its delayed attach reply arrives.
  - Fix: record the done event of any run with an attach in flight, keyed by attach request, held until that reply is
    handled. Then the bound can't drop a run anyone is still waiting on.
  - Red-test it: 16 or more other runs report done between run 7's end and its attach reply, and no wait is left open.
  - Opus says main sends done only for attached runs. Pin that in a test too, or say why it doesn't remove this case.

## Also fix
- **neverBlank becomes a real invariant (Codex LOW; Opus N3).**
  - Assert that one of these is true: a world with no error page covering it; a progress bar driven by a live run; or an
    error with Try again.
  - A stale `mapping` flag with no live run fails it.
  - Assert it after every event in each FR5, FR6, F8 and F9 test, shownReset (FR6-3) and the FR5-1 "first map … mapping on" test included,
    not only at the end.
- The 740 recheck gets a comment saying which waits count and why the pane's own error keeps it safe (Opus N2).
- openingLate's "a world over a first map" passes at base: rename it as a regression pin, or make it fail at base (Opus N4).

## Then
- Mutants on the generation check, the opening guard, the mapRunRef clears, the attach-pending record and the
  strengthened helper. Give an equivalence argument for any survivor.
- Changed-line coverage at the FINAL sha.
- Static.
- The 3-OS soaks (120 each).
- The suite on all three OSes.
- Rerun CI-1 PR #54 at the new head, then close it.
- flakes-report.md gets a §18.
- Report in under 300 words.
