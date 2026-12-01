# WP6 round 7: the lead's rulings on the Opus R6 delta review (493a03fd..e731b99e)

The review is the section "Opus R6 delta review" in `wp6-review.md`. Verdict: LAND AFTER FIXES, with 0 BLOCKING, 1 IMPORTANT and 6 NIT.

David's rule is "fix things right the first time", and none of these gets parked because of the schedule. Each one is real and cheap, so every item is fixed in this round.

## Items

**W7-1 (I1).** A watcher's full re-sweep must never change the active project.
- **Fix:** `reindexRepoGraph` (`codeGraph.ts:734-738`) builds with `background: true`.
- **Red:** P is active. A re-sweep of another watched repo C, triggered by more than 2048 changed files or by a clone into C's `.cache/`, leaves `code_search` with no project named answering from P.
- **Audit:** check every other build call site for the same flag, and list them in your report.

**W7-2 (N1).** An edit that is still being read when a build ends must not be lost.
- **Where:** `codeGraph.ts:948-949`.
- **What to do:** re-queue it into the new graph, or replay it after the swap.
- **Red:** a deterministic test that holds the read open across the build's end.

**W7-3 (N2).** Roots are compared as strings, so `C:\App` and `c:\app` are treated as different roots.
- **Fix:** compare roots through the same case and path normalisation the rest of WP6 uses for case-variant paths. Don't add a new normaliser.
- **Result:** one folder gets one build.
- **Pin:** on Linux, `/a/App` and `/a/app` stay two roots.

**W7-4 (N3).** An unmounted or unreachable drive must not count as gone.
- **Rule:** delete a saved graph only when the drive or share root is present and the project folder is absent. When the root itself is missing, keep the graph.
- **Red:** the drive root is missing, and the graph survives.

**W7-5 (N4).** A legacy graph whose folder is gone is never deleted.
- **Fix:** apply the same rule as W7-4 to legacy graphs: delete them only when the root is present and the folder is absent.

**W7-6 (N5).** An Import Memory mid-build must not leave a case-variant sibling as the active project, not even briefly.
- **Red:** the race, made deterministic.

**W7-7 (N6).** Correct the line numbers in the record. The single-instance lock is at `index.ts:4495`, and `initCodeGraph` is at `:5446`.
- This item needs no code. Put the corrected numbers in your report.

## Gates

The same gates as R6:
- red, then green on 3 OSes;
- mutants for each item, with 0 survived and 0 invalid;
- coverage, plus `node .github/scripts/changedcov.cjs <json> e731b99e <head>`;
- static, the wide suite, the world soaks, and CI-1 as a draft PR into main, closed after its run.

The review couldn't find the changedcov exit codes in the CI logs. So quote your changedcov output verbatim in the report, including the exit code.

Fast-forward batch/wp6 when everything is green. Keep the wip refs.
