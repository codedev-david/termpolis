### Finding Verdicts
- **Wide search in lineShot drops the clearOf roof-clearance check** — ADDRESSED. threeRenderer.ts ~1205-1223: the wide-search loop now skips any eye where `insideAny(eye) || !clearOf(eye, target, e)`, the same check as the near search. The overhead fallback (line 1231) still backs off with clearOf.

### New Breakage in the Fix Diff
None. `e` is in scope, and clearOf uses no ray budget, so the loop still terminates. `break wide` on budget exhaustion falls to `if (best && best.score < ends.length) return best.shot`, and every candidate in `best` is now roof-clear. Minor: when every wide candidate fails clearOf, the code goes to the overhead fallback, which returns its capped position even if clearOf never passes. That is the pre-existing behaviour and was not changed by this diff.

### Out-of-Scope Observations
None.

### Verdict
Fix round: all findings addressed, no new Critical/Important breakage. Tests: the report names eslint, tsc, viewMath coverage and the e2e world-visual run (3 passed on rerun, whiteout 0.000-0.003%). Not re-run here.
