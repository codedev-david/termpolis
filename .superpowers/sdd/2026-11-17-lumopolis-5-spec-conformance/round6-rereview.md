# Re-review: Round 6 (cbfd3ba2..HEAD)

Verdict: needs fixes (minor). Critical 0, Important 0, Minor 3. Method: read the findings file, the diff, layout.ts, planOverlay.ts, label.ts and the added tests. Tests not re-run; coverage and the one flake risk below are by reading only.

## 1. Earlier findings

| Finding | Fixed? | Reason |
|---|---|---|
| I1 ring / other-district wireframe spot | Yes | planOverlay.ts `fits` (about :51-58) applies `districtRadius(n) + MOVED_TOLERANCE`, the layout's own test, to both `at` and `held`. Tests: worldPlanOverlay.test.ts round 6 I1 (other-district wireframe, stale held spot, lost district) and the changed ring assertions. These fail on the old code (it took the ring spot). e2e now checks the built part sits within the slab and the wireframe was outside it. |
| I2 spot not reserved | Yes | `fits` also requires `clear(...)` against every other member's current position (clear exported, layout.ts:98). Tests cover a sibling on the wireframe spot and a sibling on a held spot, plus a `noStacking` check. Both fail on the old code. Later-processed siblings are compared against earlier updated positions, so two parts cannot share a spot. |
| M1 wall clock | Yes | label.ts:531 defaults to `performance.now()`. The test mocks `Date.now` to jump 30 s per call and fails on the old code (it would see a timeout and call once). worldHost no longer passes `now` into the label deps; `now` is still used elsewhere in worldHost. |
| M2 3-30 s failure costs 0 tokens | Partly | label.ts:540-543: `took > LABEL_NO_MODEL_MS (10 ms)` now counts the prompt, so the undercount is fixed and pinned (test fails on old code). The retry of a quota error is not skipped (finding said optional). The 10 ms line is fragile, see N1. |
| M3 previous link vs plan | Yes | planOverlay.ts `p.id === key`; the proposal id is `plan.projectKey` (:143). The test relabels the proposal id and the part then keeps the layout spot rather than the wireframe's (non-vacuous: the linked path gives `mailAt`). |
| M4 second half after timeout | Yes | label.ts:567-570 returns early after a timed-out first half. The test (3 buildings of 12 files, one call expected) fails on the old code (2 calls). The round 5 test still covers a timeout in the second half. |
| M5 design world edge "From the code" | Yes | cardFacts.ts:43 gates on `projectKey.startsWith('design:')`, consistent with the other `design:` checks (annotations.ts:150, designPatch.ts:295). The test uses an empty-`how` edge in a `design:p` doc and fails on the old code. |

## 2. New defects

### Minor

N1. The 10 ms "no model" line can miscount real failures (label.ts:540-543, LABEL_NO_MODEL_MS = 10).
The worker's llm call goes to main and back over IPC. If main is busy (it is typing-lag sensitive) a no-agent or consent-off refusal can take over 10 ms, so a call that reached no model has its prompt counted as spend. A failure after 10 ms with the retry also counts the second prompt. Only the "tokens" display is affected, not correctness. Better: have llm return a reason for no model, or raise the line to a few hundred ms (the slow-fail line is 30 s). The same fragility makes the new default-clock tests (M1 test, and existing tests with `llm` returning null and no `now`, e.g. worldLabel.test.ts around :331 and the new M1 test at :404) depend on real elapsed time under 10 ms for each call; a slow CI runner or a GC pause could make one flake with tokens > 0. Low probability.

N2. Likely uncovered branch in `fits` (planOverlay.ts, the filter `b.id !== bid && positions[b.id]`).
The falsy side of `positions[b.id]` needs a district member with no position. Every test building gets a position through `withBuilt`, and the "lost district" test returns earlier on `c === undefined`. Under the 100 % branch rule with no exclusions this probably fails the coverage gate (v8 and istanbul both count the `&&` operand). Fix: drop the guard (layoutWorld puts every code building of a known district in `positions`) or add a test with a member that lacks a position.

N3. A taken wireframe spot that fails `fits` falls back to the layout spot without trying `held`.
In `spot`, when the first branch is chosen (`!prevDistrict.has(bid) && at`) and `fits` fails, no held spot is tried; the layout spot stands. That is correct for a part that is new this compile (no held spot exists), so this is only a note; no scenario found that loses a valid spot.

## 3. Tests

The added tests pin their fixes: I1, I2, M1, M2, M3, M4 and M5 each fail against the old code. The existing "at once" test (M2 boundary) was changed to advance the clock by exactly 10 ms, which pins the `>` boundary rather than 0. e2e changes match the new behaviour (built part on its slab; recompile keeps `builtAt` within FOOTPRINT).
