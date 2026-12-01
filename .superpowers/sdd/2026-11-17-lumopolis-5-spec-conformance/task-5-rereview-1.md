# Task 5 re-review, fix round 1 (3b913c73..c4b9244b)

## Finding Verdicts
- I1 (design refine saves outside lock, no merge) — ADDRESSED. `withAnnotations` (annotations.ts, new fn) merges on load and save for `design:` keys; wired for the designer store (main/index.ts worldDesignStore) and the host store (worldHost.ts init). designer.ts:204 save and :216 load go through it, so draft, refine and get/read (worldHost.ts:436, 458) all carry confirms. Test: worldDesigner "confirm landing while a refine runs".
- M1 (JSON.parse of data-evidence unguarded) — ADDRESSED. WorldCard.tsx `readEvidence`: try/catch plus kind-in-list and string-ref check; bad value ignored. Test in WorldParts.test.tsx.

## Checks
- Idempotent: mergeAnnotations drops person claims then re-adds the store's, so no duplicates (test asserts exactly 1 after save+reload).
- Draft and refine covered, as are reads of `design:` docs.
- Non-design keys pass through unchanged (test saves C:/proj, no claims added; labelCache passed through).

## New Breakage in the Fix Diff
None. Minor residual: a confirm landing between `annotations.list` and `store.save` can lose the file copy; the next read re-merges it, so no data loss (the report says so).

## Out-of-Scope Observations
None.

## Verdict
**Fix round:** All findings addressed, no new Critical/Important breakage.
