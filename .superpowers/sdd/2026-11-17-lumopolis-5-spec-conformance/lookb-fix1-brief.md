# WP-LOOK-B fix round 1 (lead ruling, 2026-11-29)

Reviews of 69c2b456..5fa7ec4f: lookb-codex-review.md (Codex R1) and lookb-review.md (Opus R1). Both: LAND AFTER FIXES.
The LB-1 move is confirmed faithful by both. Correct over fast: every item below is fixed in this round, none deferred.

## Must fix (BLOCKING for landing)
- **F1, the plate shader output is pinned** (Opus I-1, Codex MED-2). Deleting `col *= mix(1.0, uFade, fading)` or zeroing
  `fog * 0.4` (themes.ts ~727/733) must turn a test red. Pin it through a JS twin of the plate colour math (preferred)
  or PLATE_FRAG string pins. The unit test also asserts `CustomBlending` and both blend factors, not just MaxEquation.
  Add mutants for those two lines and the blend mode/factors; rerun the whole flatlook mutant set.
- **F2, the e2e Flat check proves the ruling's case** (Opus I-2, Codex MED-1):
  - lock the camera;
  - assert the active path is MAX (not the additive fallback);
  - compare pixels inside the district's projected mask (slab, outline and plate), and check that pixels outside the
    mask stay stable;
  - add a fixture where the plate outshines the dimmed slab, which is the case the ruling is about;
  - record the measured margins in the report. Thresholds come from measurements with a stated margin, not a borrowed 1%;
  - the sabotage controls are re-run: removing plate and outline must now fail the outshine case.
- **F3, the plan's stale file names** (Opus I-3). Plan :578, :620, :754 (Tasks 13, 14, 18) and any other `holo*.ts`
  reference point at the themes.ts section instead. Grep the plan and the look spec for `holo` file names.
- **F4, fallback white-out** (Codex MED-3). Add a dense-overlap fixture forced onto the no-MAX additive fallback (force it
  in the harness, since SwiftShader has MAX). Measure the white fraction. If it is over the 0.197% budget, bound the
  fallback (for example, the gain scales with the overlap count), and add a red-then-green test.

## Also fix (small)
- the frame wait uses `presented` (captured before the final request, waited until it advances), not `frames`. Drop the
  fixed 300 ms sleep for a render assertion, and assert that `__errors`/`shaderErrors` did not rise;
- derive the fog tint in the test from the themes export, not a hard-coded copy;
- the Flat check doesn't run a second Electron instance next to the full app: close one, or run harness-only;
- rename the five test files still named after deleted holo* modules (git mv, so history follows);
- the box refill reuses one scratch record instead of a new SlabInstance per floor (threeRenderer.ts ~3095).

## Then
Red-then-green with run ids for F1, F2 and F4; mutants (equivalence argument for each survivor); the full Step 5 proof
at the NEW head, coverage run with the json, json-summary and text reporters; CI-1 PR #48 re-run (or a new draft PR).
The lead has cancelled the 5fa7ec4f suite, soak and coverage runs to free runners. Report under 300 words.
