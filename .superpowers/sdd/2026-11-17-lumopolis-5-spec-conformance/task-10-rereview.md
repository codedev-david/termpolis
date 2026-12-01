# Task 10 fix round 1 re-review

## Finding Verdicts
- **`changed` measured against the previous reconcile (`seen`); recompile clears the outline** — ADDRESSED. `reconcile.ts` now has stateless `unmet(p, b)`. It checks planned members (including floor members), planned floor names (normalized) and planned tech (stack + floor tech, case-insensitive) against the built building. `changed` is every matched built id for which it is true. `reconcilePlan` takes no `previous` argument, `planOverlay.ts` calls `reconcilePlan(plan, doc)`, and the first-reconcile exemption is gone. `seen` and `fingerprint` are removed from `types.ts`, `validate.ts`, `reconcile.ts` and `planOverlay.ts`; a grep of `src/**/world` finds no remaining use. Tests cover the behaviour: `worldReconcile.test.ts` has a stateless-repeat case and a met-means-done case, and `worldPlanOverlay.test.ts` shows `changed` still `['b1']` on a second overlay and `[]` once the build meets the plan.

## New Breakage in the Fix Diff
None. Two things checked:
- Old stored docs that still carry `seen` are not rejected, because `checkReconcile` ignores unknown keys.
- The mock's `stack: ['Stripe']` makes the e2e outline depend on the Payments file not naming Stripe, which is the intended case.

## Out-of-Scope Observations
- A plan part whose tech the code never names (for example a planned tech detected only from a manifest the grouper does not read) stays outlined indefinitely. That follows from the spec, not a defect. A later whole-branch review could check that the tech detectors feed `stack` and floor `tech`.
- The e2e uses a fixed `waitForTimeout(8_000)` to wait for the recompile, which could be flaky. Only the report's claim of 5 passed was read; nothing was re-run.

## Verdict
**Fix round:** All findings addressed, no new Critical/Important breakage.
