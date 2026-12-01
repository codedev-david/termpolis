# Batch 2 landing report (2026-11-24)

Verdict: READY pending Linux. The re-land of the UI lint fix and the PRC fix rounds passes every laptop check; the Linux leg is PENDING (box unreachable), not failed.
- Failure 2 (askLimits lint) is FIXED: eslint with `--report-unused-disable-directives` gives 0 errors.
- Failure 1 (PRC POSIX detach) is fixed in code (spawnTree with spawn, f3dafc02), but the proof it needs, the POSIX real-process files on david-linux, has not come back. See "Re-land" below.

Head: 23977fb857622467c78f41c51805605dc0099c17 (branch batch2 in termpolis-ci), 83 commits on origin/main 0abe6cab (re-fetched twice during the re-land: unchanged, no rebase).
Hidden ref: refs/batch/b2 moved by fast-forward, no force: d16ee44e, then 3e8079c0 (WP2), then 4d6cdcf2 (fixes through 9c4f2488), then 23977fb8 (the 3 extra PRC commits). `git ls-remote` shows 23977fb8. Delete it after landing. (A second ref, refs/batch/prc, was pushed and deleted again during the first round.)
Not pushed to main. No commits of my own: every conflict was resolved inside its cherry-pick.

## Re-land (on 3e8079c0)
| Source | Batch sha | What |
|---|---|---|
| 1430f714 | 278d9aa9 | UI: drop the unused eslint-disable in askLimits.ts |
| f3dafc02 | 37158577 | PRC: tree runs use spawn, so `detached` is honoured (conflict 8) |
| 33b4608c | cee61e5d | PRC: leader-handle fallback when the group signal answers ESRCH |
| d748698b | 04df749c | PRC: backstop counted from endTree settling, capped at 23 s |
| 1a97d81a | 75ca5409 | PRC test: ENOENT's exit number from util's error map (-4058 Windows, -2 POSIX) |
| 246f3cf8 | 055d3190 | PRC: listeners attached before the pipes are touched |
| 9c4f2488 | 4d6cdcf2 | PRC: output past maxBuffer ends the whole tree |
| 1e79fac5 | 0a9a1a9f | PRC: the maxBuffer cut ends the tree at most once, never after a stop or answer |
| 762b0fa9 | d79164aa | PRC test: flood only once the grandchild is ready; POSIX checks the SIGKILL leg |
| 5c1db3ca | 23977fb8 | PRC test: the maxBuffer run gets a 30 s timeout, half the test's 60 s |
Conflict 8: f3dafc02, src/main/procHost.ts imports. HEAD (origin/main 52ce40e2) had `withoutEnv` from ./gitSafety; the fix added `spawn, type ChildProcess` and `getSystemErrorName` from util. Kept all three imports. spawnTree takes `env: base.env` from baseOptions, which applies withoutEnv, so both sides' behaviour holds. The other nine applied cleanly.

Laptop (Windows), at 4d6cdcf2 and again at 23977fb8:
- tsc node / web / test: exit 0, 0 errors (web at 4d6cdcf2; the extra range touches only procHost.ts and two tests, node and test re-run at 23977fb8).
- eslint `--ext ts,tsx --report-unused-disable-directives` on the 111 files the batch touches: 0 errors, 177 warnings (both heads). askLimits.ts alone and procHost.ts alone: exit 0.
- Alone at 23977fb8, all exit 0: procClient 52, procHost.tree 56, processTree 56, procHost.process 8 + 2 skipped, procHost.exit.process 2 + 3 skipped (POSIX-only tests), secondOpinionDeliver 50, secondOpinionDeliver.process 4, mainSecondOpinionStop 12.
- Alone at 4d6cdcf2, also exit 0: the same files plus signInSession 68, signInSessionPty 4, accountsChooserE2eMock 35, accountsUiE2eMock 1, mainThreadScan 23, endpointActivityGuard 8.
- Coverage, procHost.ts and processTree.ts, 100% statements/branches/functions/lines (thresholds.100, exit 0; 551 passed, 5 skipped). It needs the real-process files in the run: with the unit files alone, processTree.ts branches are 97.22% (lines 133 and 234, the `deps.spawn ?? spawn` / `deps.spawnSync ?? spawnSync` defaults), which only the real-process tests reach. CI's coverage job runs all of them together, so this is not a gap.

Linux (david-linux): PENDING, box unreachable.
- /tmp/b2r-run.sh (fetch refs/batch/b2, `nice -n 19 npm run build`, then with `nice -n 19` and `--maxWorkers=2`: the 4 PRC process files, the PRC unit files, and the unit shards holding procClient, procHost.tree/process, processTree, worldAskLimits or mainThreadScan; no e2e) started detached at 2026-11-24 04:41:57 EST and checked out 4d6cdcf2 at 04:41:58.
- From about 04:50 every status poll timed out ("did not answer in time"); the box was then listed online with no reachable agents, and at the last check offline ("Termpolis must be running there"). No end time and no results were collected.
- The run, if it finished, covers 4d6cdcf2, not the 3 extra commits. To close the leg: rerun the same script against refs/batch/b2 (now 23977fb8) and read /tmp/b2r-status.log, /tmp/b2r-proc.log, /tmp/b2r-unit-prc.log and /tmp/b2r-shard-*.log. Failure 1 counts as FIXED only when procHost.exit.process and procHost.process pass there.

# First round (3e8079c0, kept for the record)

## Commits (73, oldest first; positions in `git log --reverse origin/main..batch2`)
| Range | Source | Count | Batch shas |
|---|---|---|---|
| 1 AGT | 9dc50530..22e31f1b | 3 | 0e68ae3d..230b91f0 |
| 2 UI | 9dc50530..40413626 | 20 | 1d77d05c..7f3df64b |
| 3 SHELL | 85d95ec2..75f79eab | 2 | aa29bed0, 8cc95c0d |
| 4 WP3 | 9dc50530..4a2d0aa0 | 13 | 93209aec..ada0ecda |
| 5 PRC | 5838418f..a212d491 | 14 | d33cdd4e..d16ee44e |
| 6 WP2 | 9dc50530..28379e7e | 21 | 97b76b52..3e8079c0 |
package.json and package-lock.json are unchanged by the batch, so no npm ci anywhere.

## Conflicts (7) and resolutions
1. UI 04596c66, useVoiceInput.ts + its test. Batch 1 (base) has captureGenRef/transcribeGenRef; UI had a single genRef for the same dispose guard. Kept batch 1's two-ref implementation (a superset), appended UI's 3 "after it is disposed (U1, U2)" tests; file 55/55.
2. WP3 24a49979, src/shared/world/types.ts. WP5 (base) `aliasKeys?: string[]` vs WP3 `savedByNewer?: boolean` on the same type: kept both.
3. WP3 e8dd9207, src/main/world/annotations.ts imports + worldAnnotations.test.ts. Kept both describes: WP5's `copyRenamed` and WP3's `withAnnotations` (M7).
4. WP3 bf307641, annotations.ts imports again. Final: `copyClaims` from ./idMigration; `copyAside, moveAside, retryLocked, type Sleep` from ./storeFiles; `WorldReadError, type WorldStore` from ./worldStore.
5. WP3 4a2d0aa0, src/main/world/ipc.ts imports: kept UI's askLimits import and WP3's `windowMessage` from ./windowError.
6. WP2 1a738742, WorldView.tsx onTour. UI: the 2D switch shows the tour as a card; WP2: the 3D viewer plays the tour. Merged: `if (viewer && !shows2d) { void viewer.play([{ type: 'tour', steps: tour.steps }]); return }`, otherwise `fallbackIdRef.current = null; setCard(tourCard(tour))`.
7. WP2 557c8e0f, useWorldAsk.ts. WP2 added its own viewerRef/playingOn ref and effect; UI's U6 lastViewer effect (HEAD) already tracks the same viewer. Kept HEAD's chain, dropped WP2's duplicate refs, and kept WP2's behaviour: the answer is revealed on the viewer only if it is still the one that asked (`viewerRef.current === v ? reveal(v, r.answer) : setRevealed(r.answer.sentences.length)`). WorldView.test.tsx: one `v.cancelActions.mockClear()` before `onGraphics('lost')` in "with the 2D switch on, a loss and restore keep the 2D card", because the merged view now also cancels on the earlier step (count assertion, not behaviour).
Auto-merged with no conflict, but touched by several ranges: src/main/index.ts (AGT, PRC, WP3, WP2), procHost.ts, WorldView.tsx, annotations.ts. Reviewed; both sides present.

## Laptop (Windows, head 3e8079c0; Electron binary 30.5.1, pin 43)
- tsc node / web / test (`--composite false` for node and web): exit 0, 0 errors.
- eslint on the batch's touched files: 1 error, 177 warnings. The error is Failure 2.
- vitest on all 56 touched/added non-main test files: 56 passed; 2512 tests passed, 3 skipped.
- Alone: mainSecondOpinionStop 12/12, mainIndexBranchesA 31/31, mainThreadScan 23/23, endpointActivityGuard 8/8.
- WP2 extra: every renderer/UI test file WP2 touches is in the 56 above; all pass.
- Coverage, touched Lumopolis files (per-glob 100% thresholds on shared/world, main/world, world/engine, components/World, world-export): 138 test files, 4238 tests passed, thresholds met (exit 0). The text table is empty because it hides full rows.
- No Electron-version-only failures seen.

## Linux (david-linux, node 22.23.5, head 3e8079c0, npm run build exit 0)
Unit, 6 shards, the full suite:
| Shard | Exit | Files | Tests |
|---|---|---|---|
| 1 | 0 | 187 passed, 1 skipped | 5005 passed, 17 skipped |
| 2 | 1 | 1 failed, 186 passed | 4 failed, 5903 passed, 6 skipped |
| 3 | 0 | 187 passed | 5137 passed, 6 skipped |
| 4 | 1 | 1 failed, 185 passed | 2 failed, 4742 passed, 14 skipped |
| 5 | 0 | 185 passed | 4820 passed, 18 skipped |
| 6 | 0 | 184 passed | 5589 passed, 39 skipped |
Shard 2's file is procHost.exit.process, shard 4's is procHost.process (Failure 1).
PRC POSIX real-process files, alone: exit 1, 6 failed / 7 passed / 1 skipped. secondOpinionDeliver.process and askCancel.process pass; procHost.exit.process 4 fail, procHost.process 2 fail, same 6 as the shards.

e2e (xvfb-run, 1 worker, PATH without ~/.local/bin, PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu24.04-x64 for ffmpeg; one detached script, specs back to back):
| Spec | Exit | Result |
|---|---|---|
| world-platform | 1 | 8 passed, 1 failed (test 9, PRE-EXISTING), 1 did not run (test 10, serial) |
| world-platform test 10 (`--grep`) | 0 | 1 passed |
| world-view | 0 | 9 passed |
| world-visual | 0 | 15 passed (9.7 m); test 3 "this repository (Termpolis) keeps its labels apart and its clicks true" passed: WP2's gate met |
| world-responsive | 0 | 4 passed (14.2 m); test 2 did NOT fail this time |
| world-responsive 3-4 (`--grep`, again) | 0 | 2 passed |
| world-ask | 0 | 8 passed |
| voice-capture | 0 | 2 passed |
| voice-noise-gate | 0 | 1 passed |
| terminal-focus | 0 | 4 passed |
| git-dot | 0 | 7 passed |
ffmpeg trap: avoided (override set, no video errors). zsh is not installed on the box, so world-platform 8 checks bash only (logged skip, as in batch 1). Overlap with the e2efix agent: my e2e ran back to back from one script, about 03:00-03:37 EST; no failure was "page closed" or a timing/budget failure, so no spec needed an overlap rerun.

## Failures and classes
1. CODE, caused by the batch (PRC). Re-land: fixed in code by f3dafc02/33b4608c; Linux proof PENDING. procHost.exit.process: "on a SIGTERM / on a SIGINT, the run's whole group ends with it", "a member that ignores SIGTERM ... still gets SIGKILL", "main ends the group the host reported" (waitDead false after 10 s, lines 198/217/256); procHost.process: cancel and timeout (stderr '' at lines 118/131, i.e. the 3 s backstop answered, the pipes never closed). Root cause: src/main/procHost.ts:225 passes `detached: !isWin` to `execFile`, but Node's execFile forwards only cwd/env/gid/uid/shell/signal/windowsHide/windowsVerbatimArguments to spawn and drops `detached`. Evidence on david-linux, with runExec from the batch's own procHost.ts bundled outside vitest: the labeller's pgrp/sid were the caller's (no setsid); `kill(-labeller, 0)` gave ESRCH; a cancel settled after 3004 ms with stdout '' and stderr ''; labeller and grandchild still alive 3 s later. groupSignaller reads ESRCH as "group already gone", so it sends nothing, logs nothing and never sends SIGKILL. A plain `spawn(..., { detached: true })` on the same box makes its own group and `kill(-pid, SIGTERM)` ends it at once, so signals work there: not environment. The line is identical at the PRC tip a212d491 (introduced in 674815a3), so not an integration effect; at baseline 0abe6cab these test files do not exist. Windows is unaffected (no detach there; laptop passes). macOS will fail the same way. Fix (a finding, not in the batch): spawn the tree child with `spawn` (collecting stdout/stderr itself) or another API that honours `detached`, and treat an ESRCH on the very first SIGTERM to a just-spawned group as suspicious rather than "gone".
2. CODE, caused by the batch (UI 772fb258). Re-land: FIXED by 1430f714 (278d9aa9), eslint 0 errors. src/shared/world/askLimits.ts:9 `// eslint-disable-next-line no-control-regex` is unused; CI runs eslint with `--report-unused-disable-directives`, which makes it an error. Fix: delete line 9. Not applied (more than conflict resolution).
3. PRE-EXISTING, not blocking. world-platform 9 "Design something new opens a design world of three planned parts": `locator.click` timeout 30 s at line 498, the click intercepted by `<div class="fixed inset-0 bg-black/60 ... z-50">` from the sidebar `<aside>`, failed on its retry too. Same failure and overlay as batch 1 (the known item under another agent's fix). Test 10 behind it passed with `--grep`.
4. FLAKE, laptop only, not blocking. Re-land: d748698b addresses the timing; every PRC file passes alone and in the coverage run. procHost.process "the timeout ends the whole tree too" failed once inside the 138-file coverage run (Windows, loaded); alone it passed 2/2, twice. Timing under load.

## Findings (not blocking, not fixed)
- WP5 `copyRenamed` reads through the display `read()`, so a claim file this version cannot read gets no WP3 N1 .bad-copy protection on the id move. It never wipes the unreadable file, so nothing is lost.
- WorldView `onGraphics('lost')` calls cancelActions but not cancelBookmark; a bookmark fly in flight on a lost context is left to the viewer.
- david-linux: e2e/test-shims/claude shows as locally modified in the box's checkout (not from this batch).

## What never ran
- No baseline (0abe6cab) e2e reruns: no e2e failure outside the two known items. No baseline proc-test run: the files do not exist there.
- The full laptop vitest suite (not allowed by the brief); only touched files plus the named main suites.
- world-platform 8 in zsh (zsh not installed on david-linux).
- macOS: nothing ran there; Failure 1 applies to it by the same code path.
- The diagnostic on Linux read /proc/<pid>/stat only for its own children, the same way the tests' isAlive does; no process listing.
