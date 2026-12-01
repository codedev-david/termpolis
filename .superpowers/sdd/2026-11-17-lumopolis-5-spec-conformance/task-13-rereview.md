# Task 13 re-review, fix round 1

## Finding Verdicts
- I1 (uncapped evidence ref and excerpt): ADDRESSED. annotations.ts cleanClaim now caps ref at 512 and excerpt at 400 with an ellipsis (diff lines 32-35, 58). cleanClaim runs on add (line 82, covers gateway and pane IPC) and on read-back (cleanFile, line 53), so older stored values are capped when echoed too. Tests: exact-length values untouched, over-length cut, and cardText plus filterWorld echo only the capped values.
- I2 (plan with designKey misleading): ADDRESSED. worldGatewayTransport.ts read() throws DESIGN_PLAN_MESSAGE when designKey is given with plan:true, after checkDesignKey and before readDesign. Test asserts the rejection. plan:false or absent on a designKey still works.
- M2a (planAt): ADDRESSED. proposalPlan adds planAt from r.planAt when a reconcile exists; the type is optional; the worldHost test expects planAt: 5 and none for the sketch.
- M2b (dropped count): ADDRESSED. world_annotate returns dropped (outside-root evidence); tested with 2 dropped of 3. Description unchanged (under 300, still tested per report).

## New Breakage in the Fix Diff
None. The result shape only gains fields (dropped, planAt); existing keys are unchanged. Truncation by ref cap happens after path normalisation, so a long inside-root path is cut (acceptable at 512). Report claims coverage 100% and tests listed; I did not re-run.

## Out-of-Scope Observations
- The tool input schema still lacks maxLength on ref and excerpt (the cap is silent truncation); non-blocking.

## Verdict
**Fix round:** All findings addressed, no new Critical/Important breakage.
