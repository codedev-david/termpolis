# SHOT review: line close-up re-checked after a panel change

- Package: origin/batch/shot at 5cd6be9e (on main 68345c52); GROUPCAP cherry-pick 3bcf174e (on batch/groupcap d3d1ea28)
- Worktree: C:\Users\DavidEngelhart\repos\termpolis-shot (t80/shot). The node_modules junction was used for tests and has been removed. Nothing committed or pushed.
- Diff: threeRenderer.ts (+59/-18), lineShotCache.ts (+5), pickFocus test (+74), lineShotCache test (+1)

## Verdict: LAND AFTER FIXES

The root cause is right and the fix closes the CI case. The new tests catch a revert. Coverage on the changed files is 100%. Two things block landing:

1. **F1 (MAJOR):** the re-check is narrower than the search's own acceptance test. A panel change can still put the eye inside a building, with no search, because endsHidden alone does not see it. Repro below.
2. **F2 (MAJOR, evidence):** the GROUPCAP soak cited as proof ran the failing test only twice. That is not enough to show the flake is gone.

F3 to F6 are follow-ups and do not block.

## 1. Root cause against the CI log: plausible, confirmed

- **Where it failed:** runs 46029097555 (e2e (4,2)) and 46032103134 (e2e (1,3)), on GROUPCAP 143567b9, ubuntu-24.04, `world-visual.spec.ts:834` test 3, at line 714. The error: `termpolis/neon: headroomAdaptiveSteering.test, an end of "reads 1 setting", is not in view`. Both attempts failed in each job.
- **What the screenshots show:** the building card for mcpAdapterDataDir.test (about 258 px) is replaced by the taller "reads 1 setting" line card (about 295 px). The camera has backed out along the same look, and a tower stands in front of an end. That matches the account exactly: the cached shot is re-aimed by `reaim()` to a new distance for the new free area, and nothing checks it.
- **Why it was intermittent:** of 6 pre-fix runs of test 3, 3 failed on the first attempt (2 hard failures, plus 1 flaky in 46032103134 e2e (1,1)). The same ref on the same OS sometimes passed. That fits a race: the bug only shows when the card swap lands after the close-up's search has run.
- **Main never showed it.** The failure needs the GROUPCAP layout of this repository's world.

## 2. Is the fix correct and complete?

The re-check is in threeRenderer.ts:2081, called from reframe (threeRenderer.ts:1777-1782):

```ts
if (!panelMoved || !kept.clear || endsHidden(keptEnds.get(kept) as LineEnd[], shot.pos, shot.target, 1) === 0) return shot
```

**Correct for the CI case.** endsHidden projects with `areaFor(true)`, the goal area for the new card, not the eased one. It ray-picks against the current pickables, so it judges the moved shot in the free area the camera is heading for. A hidden end drops the cache and runs the search again.

**Other paths:**

| Path | What happens | OK? |
|---|---|---|
| Card swap / card resize (setCardReserve, WorldView.tsx:679) | reframe, then the re-check | yes |
| Ask bar toggle or height change (setBottomReserve, WorldView.tsx:646) | reframe, then the re-check | yes |
| Legend (setRightReserve) | reframe, then the re-check | yes |
| Divider drag / window resize (resizeNow, threeRenderer.ts:2544-2557, then rig.resized) | re-aimed only, never checked | **no: F3** |
| DPR change (onRatio) | settleBuffer/fitBuffer/wake only; the camera does not move | n/a |
| Tour steps, focus, a new close-up | frame() clears lineShots (threeRenderer.ts:1762), so a fresh search runs | yes |
| Layout change (draw, explode) | newLayout() bumps layoutVersion and clears lineShots | yes |
| Stale pick snapshot | pickables change only in draw/clearWorld, and both call newLayout(), which clears the cache, so the snapshot is valid while the cache entry is | yes |
| keptEnds missing for a kept entry | lineShots.put has one call site (threeRenderer.ts:2091), with keptEnds.set right after it | yes |

**Loops and thrash.** There is no loop: the search never changes a reserve, and each refit calls lineShot once. Thrash is bounded at one endsHidden per reserve change (at most 2 ends, a few rays each, `most = 1`), plus one search only when an end is hidden. The ask bar is measured by a ResizeObserver while an answer streams (WorldView.tsx:636-645), so a streaming answer can trigger several re-searches in a row if each step hides an end. After a re-search the new entry is usually clear, so this settles quickly. It is acceptable.

### F1 (MAJOR): the re-check covers only part of what the search rejects. A panel change can leave the eye inside a tower

- **Where:** threeRenderer.ts:2081, compared with the search's acceptance at threeRenderer.ts:2155 (`!insideAny(eye) && clearOf(eye, target, e, balls) && seen(eye).every(inSight) && endsHidden(...) === 0`) and the wide pass at :2178.
- **What it misses:** the re-check runs only endsHidden. When a panel grows, the camera moves further out along the kept look, onto ground the search never looked at. If that spot is inside a building, or its sight line grazes a roof, the ends' rays can still come back "visible". Rays from inside a tower do not hit its faces, so nothing is caught. The search's own comment (threeRenderer.ts:2177) says an eye grazing a roof whites the picture out.
- **Repro** (scratch test added to tests/renderer/world/threeRenderer.pickFocus.test.ts, then reverted). It uses the `longLine` world without the test's tower:
  1. With no tower, a card going from 380x100 to 380x420 moves the eye from (0, 51.2, 58.7) to (0, 87.8, 111.0).
  2. Add `bldg('t', [0, 0, 111.0], { floors: 12, height: 107.8 })` and repeat: the search finds (0, 51.2, 58.7) with both ends in view. After the card grows, the eye is at (0, 87.8, 111.0), **inside tower t** (horizontal distance 0 < FLOOR_W, y 87.8 < 107.8). The search ran **0 times**, and `screenPoint` still reports p and q as visible.
  3. Same result with the tower moved 4 units over.
  4. For contrast: with the tower's top just under the eye (height 86.8), the roof does block the rays and the search runs again correctly.
- **Fix:** have the re-check apply the same test the search accepts a shot with. The minimum is `!insideAny(pos) && clearOf(pos, target, e, balls) && endsHidden(...) === 0`. Keep `balls` (from takePickBalls) in the WeakMap beside `ends`. Both added checks are cheap (insideAny is a loop over nodes, clearOf is sphere tests). Add a unit test like the repro: a tower on the re-aimed eye forces a search.
- The wide pass's `mids.some(inSight)` (the line itself showing) is also unchecked. The e2e asserts lineInSight at world-visual.spec.ts:714-720, so either check it too or say in the comment why it is safe to skip.

### F3 (MINOR): a divider drag can still leave an end hidden; repro attached

- **Where:** threeRenderer.ts:2544-2557 (resizeNow, then rig.resized, then lineShot with panelMoved false).
- **Repro** (scratch test, reverted): the `longLine` world with its tower, card 380x100, and the host ResizeObserver driven through the describe's `observe()`. A host at 600x600 shows p and q (dist 95.3). Resizing to 400x600, as if the pane divider were dragged narrower, moves the eye to dist 142.3: **p is hidden behind tower t, and the search ran 0 times.** Going back to 600x600 shows p again, and 400x600 hides it again, with no search either time.
- **E2E:** world-responsive.spec.ts:1311-1459 drags the divider with a line card open and asserts both ends in view after the drag (line 1457). That covers one line of this repository at 1920x1080. If this ever happens there it shows up as a flake, not a silent bug, but no other line or size is covered.
- **Fix (cheap):** keep re-aiming per frame during the drag, as Task 5 intended. When the size holds (the BUFFER_SETTLE_MS timer that already runs fitBuffer, threeRenderer.ts:2537-2541), run the same one-time check as a panel change and glide to a new search if it fails. That costs one check per drag and no per-frame work.

### F4 (MINOR): no test pins the "a resize only re-aims" exemption

Mutation M2 (dropping `!panelMoved ||`, so every resize frame runs endsHidden and re-searches whenever an end is hidden) passes every test. The "thirty resizes search the line once" test never has a hidden end. If someone drops the guard, the per-frame search that Task 5 removed comes back during drags unnoticed. If F3 is fixed with the settle check, add a test where a hidden end during the drag frames triggers no search until the size settles.

## 3. Do the new tests fail without the fix?

Run on the worktree with the shared node_modules (`vitest run tests/renderer/world/threeRenderer.pickFocus.test.ts tests/renderer/world/lineShotCache.test.ts`): **41/41 pass** on the branch. Mutations, each reverted with `git checkout`:

| Mutation (threeRenderer.ts) | Result |
|---|---|
| M1: line 2081 becomes `return shot` (the fix reverted) | **fails** test "a card that grows ... searches again" |
| M2: drop `!panelMoved \|\|` | passes: survives, see F4 |
| M3: drop `\|\| !kept.clear` | **fails** test "a panel change that keeps both ends in view, or a close-up that could not show both ... no search" |
| M4: line 1777 sets `panelMoved = false` (flag never set) | **fails** the re-search test |

The new tests catch the fix's removal and the clear exemption.

## 4. Coverage: 100% held

`vitest run tests/renderer/world --coverage` (v8, scoped to the two changed source files): 63 files, 1585 tests passed.

- threeRenderer.ts: statements 2502/2502, branches 1053/1053, functions 291/291.
- lineShotCache.ts: statements 10/10, functions 6/6.
- No uncovered statement or branch on any of the 46 changed lines.
- `tsc -p tsconfig.web.json --composite false` is clean, there are no tsconfig.test.json errors in the changed files, and eslint is clean on the three changed files.

## 5. The four failures outside the known list: plausibly load-only

debUpdateRunner, mainThreadHotPaths, memoryPrimerHook and secureFile.integration are all under tests/electron/. None imports world/engine, threeRenderer or lineShotCache, and the diff touches only renderer world files, so the change cannot reach them. Rerun alone on this branch: **4 files, 79 passed, 4 skipped.** These files do real child-process, file-system and timing work, which fits failing under full-suite load.

## F2 (MAJOR, evidence): the GROUPCAP soak barely tested the failing case

Checked with `gh run view`:

- Main-ref soaks (5cd6be9e): ubuntu 46105982875, windows 46105988778 and macos 46105993087 each had 8 e2e jobs pass. These are regression checks only, because main never showed the failure.
- GROUPCAP soak 46105997195 (3bcf174e): 8/8 jobs pass. But the soak ran `e2e/world-visual.spec.ts --shard=N/4` across 2 copies, and test 3 sits in shard 1, so **test 3 ran in only 2 jobs** ((1,1) and (1,2)). Both passed on the first attempt.
- Before the fix, the first-attempt failure rate on GROUPCAP Ubuntu was 3/6. A null result of 2 clean runs then has a chance of about 0.25, so this does not show the flake is gone.
- **Required:** an Ubuntu soak of the cherry-pick (or GROUPCAP plus SHOT) with specs `e2e/world-visual.spec.ts` and at least 8 copies, so test 3 runs at least 8 times. With 0 failures that puts the null at about 0.004. Run it after the F1 fix.

## NITs

- **N1, cameraRig.ts:181-183:** the comment "no search runs in these" is now wrong for refit, which can search once after a panel change. Reword it to say refit may search once when the moved look fails the check, and resized never does.
- **N2, pickFocus test `longLine`:** the docstring describes a "400x600 view", but the fixture never fires the host ResizeObserver. In the harness, the first observer callback at the same 400x600 size moves that close-up from dist 71.7 to 142.3, the framing a 400x300 view gives. So the "searched" pose is the pre-observer one. The mutations show the test still proves the mechanism. Calling `observe()` and `resized(400, 600)` before the search would make the stated geometry true.
- **N3:** a shot that came from the fallback or overhead view (`clear: false`) is never searched again, even when a later, smaller panel would allow a clean look. This is by design and pinned by the walled-in test; just noting it.

## Summary of required changes before landing

1. F1: the re-check runs insideAny and clearOf (with the kept balls) as well as endsHidden, plus a unit test with a tower on the re-aimed eye.
2. F2: an Ubuntu world-visual soak of GROUPCAP plus SHOT with at least 8 runs of test 3 and 0 failures.
3. Recommended in the same package: F3 (a settle-time check after a resize) with the F4 test, and N1.

## Round 2 (Opus re-review of 71305428)

Scope: `git diff d32b4a3c 71305428` (cameraRig.ts, threeRenderer.ts, threeRenderer.pickFocus.test.ts), worktree at 71305428.

### Verdict: LAND (one MINOR follow-up, not blocking)

### Round 1 findings
| Finding | Status | Evidence |
|---|---|---|
| F1 inside/clear not re-checked | **closed** | keptLookHolds (threeRenderer.ts:2110-2115) runs insideAny, clearOf with the search's kept balls, and endsHidden on re-taken pick balls. The two new "inside a tower / just over a roof" tests cover it. The skipped `mids` check is explained in the doc comment (2102-2109), as F1 asked. |
| F2 soak evidence | **closed** | 46115596063 checked out dfe75c82 (shot-on-groupcap, SHOT diff identical to 71305428 line for line). 32 e2e jobs = world-visual 4 shards x 8, shard 1 (test 3) ran 8/8, "15 passed" each. 46115620411 / 46115646798 / 46115678314 checked out 71305428, 8 jobs each, all success. No "flaky", no test retries in any log. The only "failed/Retrying" lines are a cache-restore network timeout in one job (infra, not tests). |
| F3 divider drag can leave an end hidden | **closed for a drag** (see R2-1 for hide/show) | settleCheck runs on the BUFFER_SETTLE_MS timer (2559-2563). Two drag tests (600->400 late, 800->440) show 0 searches during the drag, then a search on settle, and no search on the next settle. |
| F4 resize-only-re-aims untested | **closed** | My mutant M4 (`!recheck ||` dropped) fails 3 tests: thirty-resizes plus both drag tests. |
| N1 stale rig comment | **closed** | cameraRig.ts:181-184 reworded. |
| Codex MEDIUM: stale pick bounds | **closed** | My mutant M2 (drop `scene.updateMatrixWorld(); takePickBalls()` in keptLookHolds) fails "a tower opened before its floors rose...". |
| Codex LOW: divider | **closed** | Same as F3. |

Mutants I ran myself: M2 killed (1 fail), M3 (drop `settleCheck()` from the timer) killed (2 fail), M4 killed (3 fail). M1 (drop `!insideAny(shot.pos) &&`) **survives**, but it is an equivalent mutant (see NIT R2-N1). Full `tests/renderer/world`: 63 files, 1602 passed.

Attempts to break keptLookHolds:
- **Per-frame cost:** none. It runs only under `recheck` (reframe, settle). Each run calls updateMatrixWorld + takePickBalls (O(pickables)) + at most 2 ends' rays. A streaming answer that resizes the ask bar pays this once per reframe, not per frame. That is fine.
- **Settle mid-tour or mid-flight:** refit uses glide, which only re-aims the flight under way (`flight.to = to`). A tour line step searched at frame() is checked like any other kept shot. A settle after the card closed: cardClosed puts the rig in 'free', goal() is null, nothing happens. A camera moved by hand: also 'free'. A settle after dispose: settleBuffer() at 3581 clears the timer.
- **Kept balls from an older layout:** the WeakMap is keyed by the cache entry, and every entry dies with lineShots.clear() (draw/newLayout, explode/newLayout, frame). edges only change in draw, so `keptBalls.get(kept)` always covers every edge (no undefined sphere). The kept spheres come from `e.path`, which applyTier swaps (low/tall) without a newLayout. A line card holds the buildings tier (setSelected and setFocus retier before frame), so it does not happen today (R2-N2).
- **Thrash:** a failed check searches once; the new entry re-aims to the searched pos at the same size, so the next check passes (the drag tests assert 0 searches on the following settle).

### R2-1 (MINOR, follow-up): a pane hidden and shown again at another size never gets the settle check
- **Where:** threeRenderer.ts:2552-2555. From or to a 1x1 view, fitBufferFor fits the buffer at once and returns without arming the settle timer, so settleCheck never runs. resizeNow then calls rig.resized, which only re-aims.
- **Repro** (scratch test, reverted; it uses the file's `dragged` helper): `dragged(800, 600)` (p and q in view), then `resized(1, 1)`, `resized(440, 600)`, then advance timers 4x BUFFER_SETTLE_MS. Result: `{ s: 0, p: null, q: {...} }`, so **p is hidden, no search, no check.** Real-world case: leave the World pane (tab away or collapse it), resize the window or move the divider, come back.
- **Fix:** in the immediate branch, when the new size is >1 (a view shown again, not one being hidden), call settleCheck() after fitBuffer(). Never run it at 1x1, which would search for a bogus aspect. Add the repro above as a test.

### NITs
- **R2-N1, threeRenderer.ts:2113:** `!insideAny(shot.pos)` is implied by `clearOf`. reaim clamps dist >= CLOSE_UP_MIN (31.3), so need = 0.45 * dist >= 14.1, while any eye insideAny accepts sits within about 4.9 of a building's cylinder (hypot(FLOOR_W/2 + 1.5, 3)), or about 3.4 of an orb's. So removing it changes nothing, and the claim "removing each part of the check fails a test" is not literally true. Keep it for parity with the search, but say in the comment that clearOf covers it at close-up distances.
- **R2-N2, threeRenderer.ts:2066/2113:** the kept balls stand for `e.path` at search time, but a tier change swaps every edge's path without a newLayout. That cannot happen with a line card open today. Rebuilding the balls inside keptLookHolds (O(edge points), once per check) would remove the dependence and the WeakMap.
- **R2-N3, threeRenderer.ts:2120:** lineEnds moved from `Sphere.setFromPoints` to `Box3.setFromPoints().getBoundingSphere()`. The ball is larger, so pickablesToward returns a superset and the result stays correct. The change seems to be there so the tests' search counter (a spy on Sphere.setFromPoints) does not count a check as a search. That makes the "searches" signal depend on how production code builds a sphere. A note at the spy (or a dedicated search hook) would make the dependence visible.
