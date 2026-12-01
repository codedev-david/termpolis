# Batch 3 landing report (2026-11-24)

Verdict: READY TO LAND. Laptop and Linux are green apart from one PRE-EXISTING e2e failure: world-responsive t4, WP4a's own test, which fails on david-linux at 5120x2880 at the WP4a tip as well. Finding 1 (linkTests rule) needs a controller decision; it does not block landing.

Head: 63f55ba7a656ede94e5db54e4e8f63578f21c437 (branch batch3 in termpolis-ci), 60 commits on origin/main 23977fb8 (unchanged at fetch, as the brief expected).
Hidden ref: refs/batch/b3 pushed once at 63f55ba7 (new ref, no force). Delete it after landing.
Not pushed to main. One commit of my own (63f55ba7, a test-expectation resolution); every other resolution is inside its cherry-pick.

## Commits (60, oldest first; positions in `git log --reverse origin/main..batch3`)
| Range | Source | Count | Batch shas |
|---|---|---|---|
| 1 E2EFIX | 0abe6cab..f394abf6 | 5 | de0fe19c..92760c40 |
| 2 WP4a | 8d54d233..b0ba1a40 | 18 of 19 (ae524f6f skipped, empty) | 581e82d6..f7ee3db5 |
| 3 EXP | 9dc50530..d7f0cd02 | 35 | a12e752e..12924298 |
| 4 VIEWER | 23977fb8..7a5ca486 | 1 | ac26159d |
| resolution | (mine) | 1 | 63f55ba7 |
package.json changes only in its scripts (VIEWER's build:world-viewer); package-lock.json is unchanged, so no npm ci was needed for the lock (david-linux ran one because its new checkout had no node_modules).
STAGE_CACHE_VERSION: neither WP4a nor EXP bumps it (both branches hold 7); main holds 8. Kept 8, no collision, no bump.

## Conflicts and resolutions
1. WP4a 075fac2c -> 581e82d6, 7 files.
   - e2e/world-responsive.spec.ts: main's imports (REDUCED_SPLIT_AT, VIEWPORTS); both tests kept, main's "an answer made while memory is locked..." then WP4a's "a folder past the map's cap...".
   - askRunner.ts: main's `bounded((signal) => deps.client.get(root, { refresh: false, signal }), ...)` plus WP4a's `whenCompiled` wait.
   - compile.ts imports: `BUILDINGS_PER_BATCH, codeLabels, labelWorld, ...` from ./label.
   - ipc.ts world:get: main's asker warm/prepare and aliasKeys, with WP4a's `client.get(root, { provisional: true })`.
   - worldClient.ts: both `signal?` and `provisional?` options; `call('get', provisional ? [key, { provisional: true }] : [key], undefined, opts.signal)`.
   - WorldView.tsx: react type imports merged; WP4a's legend line with main's `!shows2d` (main renamed map2d); notice shown for `repoUpdate || busy || notice || saved || recompileShown` with `...noticeAt`.
   - worldNotes.ts: header comment merged; only the savedByNewer part kept in the list, since WP4a moved provisional to an early return.
2. WP4a 6ddb0c39 -> d55a6940, 5 files.
   - askRunner.ts: `const waited = await bounded(whenCompiled)`, then main's signal-passing get, then WP4a's `if (!doc && waited === true) throw`.
   - compile.ts: WP4a's beat comment, push-form `add`, SEARCH_TIME_MS window, logSlow and compileWithin; main's `let { previous }`, `stemOf`/byStem/byTarget, and the manifests awaited with the runs so linkTests gets them; the test hash keeps main's testsByMember plus runs.
   - WorldAsk.tsx: main's `stop` and `noMemory` with WP4a's `link?.whenComplete`.
   - WorldView.tsx: main's cancelActions block, then WP4a's `runGenRef.current++`.
   - useWorldAsk.ts: both header comments; the reveal awaits whenComplete, rechecks the generation, then main's viewer check (`viewerRef.current === v ? reveal : setRevealed(all)`); main's stopTour. My addition: `answerGen.current++` at the top of the merged `dismiss`, so a tour waiting on whenComplete never plays after the answer is closed.
3. WP4a 08ac9c79 -> a421503a, compile.ts status block: `[listed, found]` from Promise.all, `found.complete` for ranOut, `tests` hash only when complete, `statusScoped` requires `found.complete` (main's comment kept).
4. WP4a ae524f6f: SKIPPED (empty after resolution). Semantic conflict, see Finding 1.
5. WP4a e16afd80 -> 879c2fc5, compile.ts: linkTests hunks keep main's version (consistent with 4); WP4a's shared lazy file set for seenInCode (`files: () => ReadonlySet<string>`, fix round 4 M7) applied as is.
6. WP4a c2062a4f -> 2c0e2fde, group.ts frontDoor. Main (3b974058) caps the walks with one FRONT_DOOR_BUDGET, members fewest in-building importers first, and returns an index; WP4a swaps the sets and key maps for typed arrays (mark/plain/reach/outside, `fin[g] === b`). Merged: WP4a's typed arrays plus an `inner` Int32Array (in-building importers), main's ordering and shared budget, `outside = importers[i].length - inner[i]`, `stack.length = 0` after a walk the budget cut short (the stack is now shared), return type number.
7. WP4a 6dace7f0 -> 587a3b81, compile.ts. Textual: `compileWithin(..., signal, ended)` with main's `let { previous }`. Semantic (broken since 7cb55cf2 applied cleanly: readManifests now returns `{ found, complete }`, which main's `linkTests(snap, g, manifests: string[])` cannot take): compileWithin wraps deps.glob for readManifests to keep the listing (`manifestPaths`); the status stage waits for that listing only while the search window is open (`listingSeen`, a race with the window's abort), so the manifests' 32 s clock never holds the status bar still (worldReadCap "never sat still" test); a listing later than the window sets ranOut and links by folder alone. worldCompile "refreshes cached status when a new package boundary removes a test link" (main): `'status', 56` became "some status beat above 55", since WP4a's beat step is fractional (8/11 a beat).
8. EXP 4ea62a1c -> 0227beb4, tests/renderer/worldExport/controls.test.ts imports: main's `WorldGraphics, WorldViewer` plus EXP's `tourCard` from engine/cards.
9. Resolution commit 63f55ba7, worldAskRunner.test.ts:542 (WP4a's "the ask waits for the compile and answers from the world it saved"): `{ refresh: false }` -> `{ refresh: false, signal: expect.any(AbortSignal) }`, as main's other ask-runner tests expect.
VIEWER 7a5ca486 applied cleanly: vite.world.config.ts keeps EXP's export pass (ortNoDynamicImport, IIFE) and adds the separate viewer and validate passes; build:world-viewer runs all three, then checkWorldExportBundle and checkWorldStandalone.
Auto-merged, touched by several ranges: compile.ts, askRunner.ts, WorldView.tsx, useWorldAsk.ts, e2e/world-scenarios.spec.ts. src/main/index.ts is not touched by this batch.

## Laptop (Windows, head 63f55ba7)
- tsc node / web / test (`--composite false`): exit 0, 0 errors.
- eslint `--ext ts,tsx --report-unused-disable-directives` on the batch's touched .ts/.tsx files: 0 errors, 17 warnings.
- vitest, the 24 touched/added non-main test files: 24 passed, 1371 tests (after 63f55ba7; before it, 1 failed, item 9).
- Alone: mainIpcMemory 372/372, mainThreadScan 23/23, endpointActivityGuard 8/8, worldAskRunner 48/48, checkWorldStandalone 10/10.
- Coverage, the 24 touched Lumopolis sources (src/main/world, components/World, shared/world, world-export; types.ts has no runtime code), with every world test file (123 files, 3521 passed, 7 skipped): 100% lines 5596/5596, statements 7220/7220, functions 1492/1492, branches 4449/4449. repoFileList.ts with its 9 test files: 100% on all four.
- Export page: `npm run build:world-viewer` steps (via node node_modules/vite): exit 0, both check scripts pass. dist-world holds only world-export.js 746,483 bytes (EXP branch: 736,871; +9,612), world-validate.js 13,312, world-viewer.js 812,708.

## Linux (david-linux)
Checkout /home/david/repos/termpolis-b3 (new clone; the batch2 and e2efix checkouts were not used), detached at refs/batch/b3 = 63f55ba7. npm ci ran (new checkout, no node_modules; the lock is unchanged). Run 1: 10:58:42 to 12:49:56 UTC. Run 2 (t5 alone, then the WP4a tip): 13:18:51 to 13:23:40 UTC. Run 3 (t1+t5): 15:02:53 to 15:04:01 UTC. Run 4 (t3+t5): 15:04:47 to 15:08:06 UTC. Nothing is still running.
| Step | Result |
|---|---|
| npm ci / npm run build (includes build:world-viewer) | exit 0 / exit 0 |
| dist-world | only world-export.js 746,483, world-validate.js 13,312, world-viewer.js 812,708 (same bytes as the laptop) |
| unit shard 1 / 2 / 3 | 5023 passed, 17 skipped / 5906 passed, 6 skipped / 5168 passed, 5 skipped (all exit 0) |
| unit shard 4 / 5 / 6 | 4820 passed, 15 skipped / 4831 passed, 18 skipped / 5651 passed, 39 skipped (all exit 0) |
| world-platform | 10 passed (zsh row skipped inside its test, not installed). Test 9 PASSED this run; test 10 alone (--grep): 1 passed |
| world-view | 9 passed |
| world-visual | 15 passed (8.0 min) |
| world-responsive (whole spec, retries on) | t1 t2 t3 passed; t4 failed twice (try and retry); t5 did not run (serial) |
| world-responsive t2 x5, --retries=0 | 5/5 passed (35.4 min) |
| world-responsive t3 x5, --retries=0 | 5/5 passed (13.2 min) |
| world-responsive t5 alone | not a valid run: fails in 30 ms in paneState (no pane open; t5 needs the pane an earlier test leaves open) |
| world-responsive t1 + t5 (--grep) | t1 passed; t5 failed in 5 ms, the same paneState null (t1 closes the pane; t5 needs the pane an earlier test leaves open). Not a valid run |
| world-responsive t3 + t5 (--grep), --retries=0 | 2/2 passed (3.3 min): t5 PASSES (34.9 s) |
| world-responsive t4 alone at WP4a tip b0ba1a40 (/home/david/repos/termpolis-wp4a, refs/batch/wp4a-tip, npm ci + build exit 0) | 1 failed (2.7 min) |
| world-ask | 8 passed (no 6b flake) |
| world-scenarios (no WORLD_SCENARIO_HUGE) | 12 passed, 2 skipped |
| world-export | 4 passed, 1 skipped |
| world-engine | 8 passed: test 1 "world-viewer.js must be standalone" PASSES with VIEWER in |
| voice-capture / terminal-focus / git-dot | 2 / 4 / 7 passed |
No video or ffmpeg errors, so PLAYWRIGHT_HOST_PLATFORM_OVERRIDE was not needed. Nothing listed processes on the box; the only process action is E2EFIX's anchored pkill in global-setup.

## Failures and classes
Count: unit 0. E2e: 1 PRE-EXISTING (world-responsive t4), 0 caused by the batch, 0 flaky, 0 environment. The t5 runs alone and with t1 are invalid runs (test order), not failures: t5 passes with t3.
- world-responsive t4, "a folder past the map's cap: its files note keeps clear of the legend, open or shut, and of a card" (a WP4a test, 581e82d6/e49ffd84). PRE-EXISTING: WP4a's own test fails on Linux at its tip.
  - Batch (63f55ba7), both tries (5.3 and 5.5 min): the step is the card at 5120x2880 with the default pane (1952 px), opened after stepping into a district (cardOpen -> glideDone("district at 5120x2880 pane default (1952px)") -> still, spec 1214/1217/784/240). Soft expect "the pane settled": false. The settle wait sampled for about 110 s (settleBudget) and never saw two equal frames in a row. Try 1 samples: 6295 ms same, 11556 no frame, 15618 moved, 19180 same, 24444 no frame, 29705 no frame, 32223 moved, ... 104657 no frame, 109921 no frame; "still moving: nothing in four pairs of looks". Try 2: the same pattern, ending 111852 ms no frame. Most samples are "no frame": the software-rendered 5K window does not draw a frame within a sample, and nothing in the scene is moving. Before this step the test passed: the first map's "Still reading" note, the complete world's "Showing the first 20,000 files" note, and the legend overlap checks. So the data path (compile, notes, provisional) worked.
  - WP4a tip (b0ba1a40), alone, --retries=0: failed after 2.7 min at the same 5120x2880 layout, one step earlier: page.screenshot "Protocol error (Page.captureScreenshot): Unable to capture screenshot" (shoot, spec 197, called at 1086), on the second notice pass at 5K. app-notice-5120x2880-default-0.png was taken; -1 was not.
  - Both failures are the 5K software-rendered frame limit on this box (no frame or no capture), at the same layout. Neither points at the compile.ts resolution (item 7) or at the linkTests choice (Finding 1): the test passes every data-dependent check before 5K at both heads. The batch's run gets further than the tip's (past both 5K notice shots), so the merge does not make it worse.
- world-platform 9: expected PRE-EXISTING, but it passed this run.
- world-ask 6b (Windows flake): did not show on Linux.

## Findings (not blocking unless marked)
1. DECISION NEEDED, linkTests rule. Main's linkTests (c29dba5a, 287041db; Codex review K7/K12, review 1 I3/M4) links a same-stem test only when no resolved import has that stem, and only in the same folder or the same nearest package.json. WP4a fix round 3 (ae524f6f) replaces it with "the nearest member of that stem by folder depth, always". The two contradict: main's "ambiguous package" and "a resolved helper, ambiguous package" cases want gap where WP4a's rule gives verified, and WP4a's new test (packages/b/test/index.test.ts -> built; tests/foo.test.ts <-> src/foo.ts with no package.json) fails under main's rule. Kept main's algorithm and tests; WP4a's rewrite and its worldCompile test are not in the batch. Someone has to pick one rule (or a union) and land it on its own.
2. The status stage now waits on the manifest listing (up to the 16 s window) as well as the runs (up to 22 s). A listing slower than the window links tests by folder only for that compile and logs that it ran out.
3. world-export.js grew 9,612 bytes from the EXP branch to the batch (main's code and the shared tourCard).
4. world-responsive t4 (a WP4a test) cannot pass on david-linux at 5120x2880, at the WP4a tip or in the batch: a 5K frame drawn in software is not produced or captured in time. It needs a 5K exception like the one e49ffd84 added for the card (or the box needs GPU rendering) before it can gate a Linux run. Until then, t5 runs only after it in the serial chain, so on Linux t5 is checked only through a --grep with t3. t5 relies on an earlier test leaving the pane open, so it cannot run alone.

## What never ran
- world-responsive t5 inside the full serial chain (t4's failure skips it); covered by the t3+t5 --grep run above (passed).
- The full unit suite on the laptop (by the brief: touched tests only, plus coverage).
- WORLD_SCENARIO_HUGE rows (excluded by the brief).
