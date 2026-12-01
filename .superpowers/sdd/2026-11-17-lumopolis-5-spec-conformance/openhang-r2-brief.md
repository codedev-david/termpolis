# OPENHANG fix round brief (lead ruling, 2026-11-30)

Review: Opus delta (openhang-review.md), LAND AFTER FIXES: 1 IMPORTANT (test), 6 NIT. Codex follows when david-linux is back online.

I confirmed IMPORTANT 1 at 78b41106. `rendererLog()` (e2e/helpers/rendererLog.ts:44) returns every line the worker has recorded, not only this file's. So world-hang.spec.ts:64 (`toHaveLength(1)`) and test 3 (:140) read other specs' lines.

## Must fix
- **H2-1:** `rendererLog()` returns the lines from `fileStart` on. If a caller needs the whole worker log, make that a separate function. Prove it fails first: a sabotage that runs another world spec in the same worker, before world-hang, and logs a "still opening" line there must fail at 78b41106 and pass at the fix.
- **H2-2 (NIT 4, a11y):** the status live region exists, empty, from the boundary's first render. It doesn't appear together with the slow panel. The announcement text goes into it when the panel shows. Add a unit test: the region is in the DOM before the 10 s and gets the text after.
- **H2-3 (NIT 5):** verifyWorldChunk's "entry carries the name" check must fail when the name appears only in the log string. Add a fixture for that case.
- **H2-4 (NIT 6):** the asar fixture launches with a temp `--user-data-dir` and removes it afterwards.

## Noted, no change
NIT 2 (slow stays true after a win), NIT 3 (timer in componentDidMount) and NIT 7 (the two equivalent mutants). Write an equivalence argument for each mutant into the report.

## Then
- Mutants on every new branch (0 invalid).
- Changed-line coverage at the new final sha.
- Static, the unit suite on 3 OSes, world-hang and asar on 3 OSes, and CI-1.
- The ×120 soaks already running at 78b41106 stand for the product path, unless H2-2 changes the pane's render: then rerun ×20 per OS at the new head.
- A cause report first, then a report under 300 words.
