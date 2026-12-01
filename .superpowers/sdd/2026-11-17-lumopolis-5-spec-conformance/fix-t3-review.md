# Review: fix T3 (3f1d29ff..36a623e8), a long line's close-up keeps both ends in view

### Spec Compliance
- ✅ Spec compliant. The product framing now requires each end to be pickable inside the free area (threeRenderer.ts endsHidden and the wider search in lineShot). The test was not weakened: the both-ends assertion is unchanged and no long lines are skipped. The line-card screenshot is taken before that assertion (e2e/world-visual.spec.ts diff, around the new `page.screenshot`). Short lines keep the near search.
- ⚠️ Cannot verify from the diff: the original failure was on Linux CI and the evidence is Windows-only. Software GL and font metrics change the card's measured size. `areaFor(true)` must hold the real card size at the moment `lineShot` runs; the card should be open and measured by then. The controller should wait for the next Linux e2e-full (4) run. Also, the spec file contains no "both ends" text (grep found none), so the ruling in the brief is the only source for the requirement.

### Strengths
- Product and probe share `probePoints`, `lens` and `rayHit`, so the product tests exactly the points the e2e tests. The product is stricter than the e2e: it uses a plain ray with no `toleratedPick` tolerance, and a 12 px inset.
- Cheap projection runs before the rays. The `rayPick`, `screenPoint` and `project` refactors are behaviour-preserving (same call order and same math).
- viewMath helpers are small and fully unit-tested. The `backOffs` test covers a realistic cut-off end.

### Issues

#### Critical
None.

#### Important
- threeRenderer.ts, wide search (about lines 1205-1223): it only requires `!insideAny(eye)`. The near search also required `clearOf(eye, target, e)` (LINE_CLEAR, "well clear of every roof"), and the old fallback used it too. The wide search can accept an eye just above a roof or beside a tower, at lift 0.45 or at the largest back-off. That is the pose the brief says must not white out, and the e2e white-fraction check covers only the lines it happens to hit. Fix: require `clearOf` for the `hidden === 0` and midSeen candidates. If that rejects everything, relax it only for the `best` fallback.

#### Minor
- Cost bound is partial. `rays.left` is `Infinity` during the near search, so rays there are bounded only by the loop count: sides x 4 lifts x 3 backs x up to 2 ends x ~10-20 probe points. The 150 budget covers only the wide search. It can also overshoot by one `endsHidden` call, and `rays.left` is checked only after scoring. The work is synchronous on the renderer main thread, so the worst case is a single 0.3-0.5 s stall on one click. That is acceptable for a click, but the report's 1.5 s figure was at budget 400 and the near phase is not capped. Suggest one shared budget, or logging the ray count in a line sweep.
- Termination is guaranteed (all loops are finite; `backOffs` ends at `controls.maxDistance`). Fallback is sane when nothing shows an end (overhead shot). One inconsistency: when the budget runs out, `return best.shot` ignores the `best.score < ends.length` guard. The near-exhaustion path can therefore return a view that hides both ends, instead of the overhead fallback. Apply the same guard.
- Decision logic (scoring, order, budget, fallback) sits in the coverage-excluded renderer, and only the e2e covers it. The three pure helpers are right. Scoring and candidate-ordering could move to viewMath as a pure `chooseShot(candidates)`. Not blocking.
- `scout` copies `camera.near/far` once at construction; if the camera's far changes later, its `|z|<=1` test is stale. Copy them in `endsHidden`.

### cardLine (question 1)
- Correct for real routes. cards.ts:98 renders `from → to` with an optional ` (both ways)`, and the suffix strip, split on `→` and trim handle that. Externals have no `w.names` entry and are skipped (`!w.names[x]`), as before.
- Stricter than before: the exact match removes the false match of "main" against "mainAgentIntegrationIpc.test". It cannot weaken the test.
- Residual: a building name that itself contains `→` makes the split yield more than two parts and the line is not found. That fails loudly ("names no line"), not silently. Two buildings with the same name still match either one, as before.

### Short lines (question 4)
- Unchanged unless the old first-accepted eye did not actually show both ends pickable. In that case the new `endsHidden === 0` condition moves the shot. That is the intended fix, and the near loop order and constants are unchanged.

### Assessment
**Task quality:** Needs fixes (one Important: restore the `clearOf` requirement in the wide search).
**Reasoning:** The approach is correct, bounded and in line with the spec. The risk is a close-up that sits too near a roof, which the brief explicitly forbids, plus a Linux-CI result that is still unconfirmed.
