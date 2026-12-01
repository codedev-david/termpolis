# Batch 4 landing report (2026-11-24)

Verdict: READY (see the LINK and Linux sections at the end; supersedes the pending-Linux text below). Laptop checks are green (one coverage note, below). The Linux leg did NOT run: david-linux was offline ("Termpolis must be running there" / "did not answer in time") on every attempt over about 25 minutes, so the unit shards and e2e specs of the brief are unrun. No VISFLAKE addendum arrived before the Linux leg would have started, so none is included.

Head: bbaf2f788a329bc39e7d2a7bd0d24a042bc9df39 (branch batch4 in termpolis-ci), 23 commits on origin/main 63f55ba7 (unchanged at fetch, as the brief expected).
Hidden ref: refs/batch/b4 pushed once at bbaf2f78 (new ref, no force). Delete it after landing. Not pushed to main. No commits of my own: both resolutions are inside their cherry-picks.

## Commits (23, oldest first)
| Range | Source | Count | Batch shas |
|---|---|---|---|
| 1 ASKFLAKE | 23977fb8..3e7fdaa6 | 2 | bb661341, 3df7006f |
| 2 WP7 | 9dc50530..533e5c7a | 21 | ccc0f493..bbaf2f78 |
package.json and package-lock.json unchanged (no npm ci needed for the lock).
STAGE_CACHE_VERSION: main 8, WP7 sets 9 (the brief expected 10; WP7's tip holds 9). Main is below 10, so no collision; kept 9, no extra bump.

## Conflicts and resolutions
1. ASKFLAKE b14ae802 -> bb661341, WorldView.tsx (legend line). Main: `{legendShown && doc && <WorldLegend ... />}` (main moved the condition into `legendShown`). ASKFLAKE: the old inline condition plus `solid={solid}`. Resolved: main's `legendShown` condition with ASKFLAKE's `solid={solid}` prop. `solid` state and the card's `solid` prop auto-merged.
2. WP7 9c8eb565 -> ccc0f493, e2e/world-scenarios.spec.ts. Main: `Sample` interface with `error: boolean`. WP7: new `linesOf()` helper and the old `Sample`. Resolved: kept WP7's `linesOf` and main's `Sample` (with `error`).
All other WP7 commits applied cleanly (incl. compile.ts, stageCache.ts, codeGraphExtract.ts). Nothing else conflicted.

## Laptop (Windows, head bbaf2f78)
- tsc node / web / test (`--composite false`): 0 errors each.
- eslint (`--ext ts,tsx --report-unused-disable-directives`) on the 28 touched .ts/.tsx files: 0 errors, 19 warnings.
- vitest, the 13 touched/added test files plus the world-ask units: renderer group (9 files) 640/640; electron files each alone: worldLangImports 54, worldLangLines 14, worldDetectors 45, codeGraphExtract 220, worldCompile 147, worldAskContext 23, worldAskLimits 3, worldAskQuality 2 (1 skipped), worldAskRunner 48, worldAskRunnerCancel 14, worldAskRunnerCited 2, mainThreadScan 23, endpointActivityGuard 8: all passed. The WP7 timing suites (TIMED, codeGraphExtract, worldCompile, worldDetectors, worldLangImports) passed once each, alone.
- Coverage on the 15 touched src files with 115 world test files (3324 passed, 7 skipped): lines 100%, functions 100%, statements 99.96%, branches 99.88%. Only src/main/codeGraphExtract.ts is under: statements 99.38%, branches 97.93%, lines 597, 637, 669, 677 (`startIdx` guard, `paren > 0`, `if (!name) continue`, the sort comparator's localeCompare arm). The same figure comes from codeGraphExtract + codeGraphTreeSitter alone, and the file is byte-identical to the WP7 tip, so WP7 brings it, not the merge. See finding 1.
- Export page (`vite build` x3 plus both check scripts): exit 0. dist-world: world-export.js 747,106 bytes (batch 3: 746,483; +623), world-validate.js 13,312, world-viewer.js 813,475.

## Linux (david-linux)
Not run. `list` answered "did not answer in time", then `run` answered "did not answer in time", then "offline - Termpolis must be running there", repeated over ~25 minutes. Nothing was started on the box. Still to run, from `refs/batch/b4` in a new checkout /home/david/repos/termpolis-b4: build, unit suite in 6 shards, world-ask (6b must pass), world-visual, world-engine, world-view, world-platform, world-responsive t1-t3 and t5 (t4 once, known 5K limit), world-scenarios, world-export, voice-capture, terminal-focus, git-dot.

## Failures and classes
Laptop: 0 failures. Linux: not run.

## Findings
1. codeGraphExtract.ts branch coverage is 97.93% (4 uncovered branches), against the 100% rule for Lumopolis files. Not caused by the merge (identical file at the WP7 tip). Either WP7's own 100% claim holds only under another v8/Node, or those branches need tests.
2. WP7 ships STAGE_CACHE_VERSION 9, not 10 as the brief said; harmless unless another range also lands at 9.

## What never ran
- Every Linux step (above).
- The full unit suite on the laptop (by the brief).

## Addendum: LINK cherry-picked, final head, Linux leg
- Cherry-picked LINK 63f55ba7..511fd36a (429c5b2d, 511fd36a) cleanly after WP7. Final head 2740c6a7421437971508c0b51d2f5283add0f7c5 (25 commits on origin/main 63f55ba7). refs/batch/b4 re-pushed to it (forced, it is a hidden ref).
- Laptop re-run on the new head: tsc node/web/test 0 errors each; 115 world/codeGraph test files 3328 passed, 7 skipped; compile.ts coverage 100% on statements, branches, functions and lines (785/785, 432/432, 204/204, 590/590).
- Linux (david-linux, Gemini agent, detached b4-run.sh, checkout /home/david/repos/termpolis-b4, build ok, npm ci ok). The box dropped offline to the link for about 30 minutes while the detached job kept running; results read from its log afterwards.
  - Unit shards 1-6: all exit 0 (5056, 6134, 5168, 4843, 4831, 5668 passed).
  - world-ask 8 passed (6b included); world-platform 10 passed, test 10 alone passed; world-view 9; world-engine 8; world-visual 15.
  - world-responsive t1,t2,t3,t5: 4 passed. t4 (a folder past the map's cap): 1 failed, `page.screenshot: Protocol error (Page.captureScreenshot): Unable to capture screenshot` at the 4K/5K software-frame capture. This is the known 5K limit the brief names for t4, a capture failure, not an assertion failure; run once, as briefed.
  - world-scenarios 14 passed, 2 skipped; world-export 4 passed, 1 skipped; voice-capture 2; terminal-focus 4; git-dot 7.
- Failures by class: 0 real; 1 known environment limit (t4 5K screenshot capture on Linux software rendering).
