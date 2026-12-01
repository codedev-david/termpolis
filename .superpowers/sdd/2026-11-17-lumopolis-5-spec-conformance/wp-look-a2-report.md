# WP-LOOK package A2 (Tasks 3, 4, 5): report

Branch `t31/look-a2` in `C:\Users\DavidEngelhart\repos\termpolis-looka2`, first from origin/main 26a382a5, then rebased onto origin/main 5c163b46 and again onto **e204bb97** (A11Y; no conflicts), pushed to `batch/look-a2`. Both of main's hotfixes survive: world-visual's `jitterAim` changes (5c163b46) are untouched, and this branch's only change there is holding the Quality at High. This branch adds no new use of `jitterAim`.

**Final sha: 0df37765195fd47659ef17d06001493cb58f7e65** (on origin/main e204bb97)

| Commit | What |
|---|---|
| 6fc0000e | Task 4: orbit damping counts the time since the controls last updated (VISFLAKE Minor 2) |
| 31fd6814 | Task 5: a line close-up is searched once per line and layout, and re-aimed on resize (WP2 M-a) |
| 2170e883 | Task 3: High, Low and Flat tiers, the governor, the Quality menu, world-perf's governor test; A1 review R1, R2, R3 |
| fbe9563e | Line ends only: five files Tasks 4 and 5 had turned to CRLF go back to main's LF |
| c03e9321 | e2e and spec only: the governor's Flat bound per system; world-responsive held at High (soak findings on 8285ce65) |
| 72486338 | e2e and spec only: the line-card drag test opens the repository's own world; Linux's software floor raised to 1100 / 610 ms; `ORBIT_PER_GL` added (soak findings on 12ee8c2c) |
| 7cd30b86 | e2e only: the drag test picks a line whose two ends are drawn on the map (soak finding on 68ea69a4) |
| e154473c | Comments and spec only: `ORBIT_PER_GL`'s ranges count the 68ea69a4 soaks |
| e35f35cf | Comments and spec only: what the staged 2x showed against `ORBIT_PER_GL`, with Linux's known limit |
| 9072911f | e2e only: the drag test tries each line in its own close-up until one shows both ends (soak finding on e35f35cf) |
| 2b9f368f | Task 5 fix: a resize once the view has drawn stretches the buffer it has and fits it when the size holds for `BUFFER_SETTLE_MS` 150 ms (finding 7) |
| 5affe2d0 | e2e only: the reduced-motion check polls for the next drawn frame (finding 9) |
| 57119f20 | e2e only: the drag check times long animation frames' own work (finding 8); the camera-ease windows are the flight's two halves (finding 9) |
| 58595e49 | e2e only: the drag check counts a piece of a frame's work as the drag's by the moves around it, and logs each piece over 50 ms |
| 0df37765 | Plan only: the deviation and test notes for the above, PENDING SIGN-OFF |

After the rebase onto e204bb97 the first ten are e235a743, c4d13d5f, 5a94852e, d51896ae, 39b5787a, 02eb1c01, 2f578041, deceee29, d311badb and e4ca9be4 (the table's 6fc0000e to 9072911f, in order).

Before the rebase the first five were 36adacbf, e8d7b85e, 8285ce65, 4e8cc2f6 and 12ee8c2c, and 72486338 was 68ea69a4; the soak tables below name the sha each soak ran on.

`git diff --check e204bb97 HEAD` is clean, and every changed file keeps the line ends it has on main.

## Task 4: orbit damping by time (6fc0000e)

- `src/renderer/src/world/engine/timedDamping.ts` (new): `timedUpdate(controls, now)` wraps OrbitControls' `update`, which its own pointer handlers call too. Each call sets `dampingFactor = easeShare(CONTROLS_DAMPING_RATE, seconds since the last call)`, so ten updates in 33 ms spend what one update 33 ms later would, and a call with no time since the last spends nothing.
- `threeRenderer.ts`: the per-frame damping share in drawFrame is gone. Since a move with no time since the last update now applies nothing until the next one, a held pointer that really moves takes the camera over and wakes the loop itself (as the controls' change event did before). A pointer that moves to where it already is (a plain click) still leaves the camera and its flight alone.
- Tests: the wrapper's decay, gap and pass-through (`tests/renderer/world/timedDamping.test.ts`); a 240 ms drag with a move every 4 ms leaves the same glide at 15 and 60 fps, lasting as long to within 5%; a same-instant move still hands over the camera and is drawn on the next frame.
- Mutations, all caught: the per-frame share restored (fails the 15 fps test, difference 0.263); `rig.move()` removed from onHandMove (2 input tests); `wake()` removed (the demand "a hand ... drawn every frame" test); the same-coords check replaced with false (the "stays put" test).

## Task 5: line close-up cache (31fd6814)

- `src/renderer/src/world/engine/lineShotCache.ts` (new): `CachedLineShot {dir, target, points, stretch}`, `lineShotKey(lineId, layoutVersion)`, `createLineShotCache()` (get, put, clear), and `reaim(cached, aspect, fov, fit)`, which fits the distance again over the cached points: `clamp(fitDistance(...) * stretch, minDist, maxDist)`.
- `threeRenderer.ts`: lineShot searches (up to about 400 looks) only on a cache miss; a resize or panel change re-aims. The cache is cleared by a new layout (draw), an explode and a new framing, so each searches again from the camera's side.
- `perf.resizeWorstMs` now times `resize()` itself (buffer, labels, fit, the camera's framing), not the wait for the next frame, and `perfBegin` restarts it so an e2e window reads its own resizes.
- Tests: thirty resizes with a line card open search once; both ends stay in view at aspects 0.5 to 3; a new layout, explode or framing searches again; the re-aimed shot is within 2% distance and 3 degrees of a fresh search; reaim's unit tests and clamps. e2e (world-responsive): dragging the pane divider 300 px in 40 steps over 2 s with a line card open keeps `resizeWorstMs` under 16 ms, no long task over 200 ms, and both ends in view.
- Mutations, all caught: each of the three cache-clear points removed (the "searches again" test); the whole threeRenderer change stashed (the thirty-resizes, new-layout and resize-cost tests); `stretch` dropped from reaim (2 lineShotCache unit tests; the renderer tests miss it because smallCity's stretch is about 1).

## Task 3: quality tiers and the governor (2170e883, c03e9321, 72486338)

- `tierBudget.ts`: `TIER_LOOK` per tier. High: composer, full bloom, grain, 2 shafts, 1800 dust. Low: composer, half bloom, no grain, 1 shaft, 600 dust. Flat: no composer, no bloom, no dust, a still disc, no beams. (Shafts, grain and the disc are the counts Task 11 will draw; the composer, bloom and dust switch now.)
- `qualityGovernor.ts` (new, pure, no clock): `createGovernor({start, mode})`, fed the renderer's frame windows (120 counted frames or 2 s of counted time, judged from 30 frames, or fewer when they cover 1 s).
  - Drop: two windows in a row over the budget (`DROP_P95_MS` High 18.5, Low 33).
  - Rise: one step after `RISE_HOLD_MS` 10 s of windows under 60% of the higher tier's budget (`RISE_P95_MS` Low 10, Flat 20), at most `MAX_RISES` 1 a session.
  - Lockout: a tier dropped from `LOCKOUT_DROPS` 2 times is never re-entered in Auto.
  - A user-chosen tier is never changed by frame times. Auto in software starts at Flat.
  - `stepDown()` and `restored()` for failures, in either mode, one tier at a time.
- `threeRenderer.ts`: `setTier` builds or frees the composer (`buildComposer`/`freeComposer`), bloom and dust; the frame loop cuts windows and feeds the governor; `perf.tier` and `perf.drops`.
- `createWorldViewer.ts`: the first lost context restores one tier lower and the second shows 2D; the first-frame watchdog and a buffer the GPU cannot hold step High, Low, Flat, then 2D with the `graphics('watchdog')` notice (spec §5.3). `auto` is exposed on perf.
- UI: a Quality menu in the World toolbar (Auto, High, Low, Flat), with a visible label, folded into More with the rest, shown only where WebGL is. Saved in world settings as `quality`, default `auto` (`src/main/world/worldSettings.ts`, `ipc.ts`, preload, types).
- e2e:
  - world-perf's governor test is on: under the worldProbe flag (`window.__worldStartTier`) a big world forced to start at High, kept drawing by orbits, must show the tiers High, Low, Flat in that order, reach Flat within the system's bound of its first frame, and not rise in the 20 s that follow. Its orbit at Flat is written to `<os>-big-flat.json` and held to the big world's floor.
  - world-perf's other measures, world-visual and (since 12ee8c2c) world-responsive hold the Quality at High through the profile's world settings.
- A1 review carry-forwards: R1 (spec §6.2: a regression on the big worlds alone is caught only at the time or ratio bound; Task 20's run 4 is the backstop; the staged 2x is re-run before any first-frame bound is loosened). R2 (frameSampler tests pin the window reset in both `window()` and `reset()`). R3 (the staged slowdown's test fails by an assertion, not by hanging, when a later frame is held).

### Mutations (Task 3 and R2, R3), all caught

Run against `qualityGovernor.test.ts` + `createWorldViewer.test.ts` (150 tests):

| Mutant | Result |
|---|---|
| M1 hysteresis: `DROP_WINDOWS` 2 -> 1 | RED, 9 failed (incl. "two windows over 18.5 ms p95 drop High to Low; one does not") |
| M2 two-tier step: High -> Flat | RED, 16 failed |
| M3 no 2D after Flat: the watchdog stays at Flat | RED, 5 failed |
| M4 2D at the first request (the old stub) | RED, 4 failed |
| M5 `RISE_HOLD_MS` 10 s -> 0 | RED, 3 failed |
| M6 `MAX_RISES` 1 -> 2 | RED, 2 failed |
| M7 no lockout (`LOCKOUT_DROPS` 99) | RED, 3 failed |
| M8 a chosen tier changed by frame times | RED, 2 failed |
| R2 `window()` keeps `winAt` | RED, 1 of 8 failed |
| R2 `reset()` keeps `winAt` | RED, 1 of 8 failed |
| R3 every frame held, not only the first | RED, 1 of 52 failed (by assertion, "frame 2 was held") |

Each governor mutant fails a behaviour test, not only the constants test.

## Checks

- On 58595e49: `src/renderer/src/world` at 100% (4491/4491 statements, 2344/2344 branches, 734/734 functions) by `tests/renderer/world`; on 0df37765 lint and the three typechecks return 0. Earlier: world dirs at 100% (7412/7412 statements, 4299/4299 branches); changed lines in `src/main/world/ipc.ts`, preload and `worldSettings.ts` covered. Global gates unchanged.
- The three typechecks and `npm run lint` return 0.
- After the rebase onto 5c163b46: lint and the typechecks return 0, and the world unit tests (`tests/renderer/world`, `tests/main/world`) pass, 60 files, 1529 tests.
- Full suite (before the rebase): the only reds were the known load timeouts; each re-run alone passes: mainThreadHotPaths 18/18, mainDisconnectAgentsExit 6/6, gitSafetyHarness 32 + 1 skipped, worldGitHttps 6 + 3 skipped, codeIngest 27/27, accountsChooserE2eMock 35/35 (it failed 1 under the batch of re-runs and passed alone; it is not touched by this branch).

## Soaks

Specs: world-perf, world-responsive, world-visual, world-engine, world-view; copies [1, 2].

| sha | ubuntu-24.04 | windows-latest | macos-latest |
|---|---|---|---|
| 8285ce65 | 45763264132 failed | 45763270474 failed | 45763276618 failed |
| 12ee8c2c | 45765629026 failed | 45765632881 failed | 45765636039 failed |
| 68ea69a4 | 45770181769 failed (drag test only) | 45770194385 failed (drag test only) | 45770208233 failed (drag test; world-view 5 flaky) |
| e35f35cf | 45826227601 failed (drag test only) | 45826233975 cancelled (same commit, Linux and macOS already red) | 45826243431 failed (drag test only) |
| 9072911f | 45830182037 failed (drag test; locked-note test flaky, finding 10) | 45830187285 failed (drag test only) | 45830192658 failed (drag test; reduced motion and camera ease flaky, finding 9) |
| 2b9f368f | 45853868763 failed (drag test only, finding 8) | 45853874125 cancelled (Linux already red) | 45853879244 cancelled (Linux already red) |
| 5affe2d0 | 45857074799 failed (drag test only) | 45857082034 failed (drag test only) | 45857087118 failed (drag test; camera ease 1 flaky) |
| 57119f20 | **45867562940 green** (94 passed, 0 flaky, 0 retries) | **45867568556 green** (94 passed) | **45867574914 green** (88 passed, 6 skipped by the reduced run) |
| **58595e49** (final code) | **45871465763 green** (94 passed, 0 failed, 0 flaky, 0 retries) | **45871470046 green** (94 passed, 0/0/0) | **45871473936 green** (88 passed, 6 skipped by the reduced run, 0/0/0) |

0df37765 changes only the plan (no e2e or app file), so the 58595e49 soaks stand for it.

Main at e204bb97, the same specs and copies, for comparison: Linux 45848887176 success with 1 flaky (world-perf:403, the software orbit floor, p95 934.9 > 810, which A2's raised floor and `ORBIT_PER_GL` address); Windows 45848893489 clean; macOS 45848879985 clean on every job that ran (job (3, 2) was a capacity cancel and passed on its re-run).

Findings on 8285ce65 (both fixed in 12ee8c2c, now c03e9321; deviations 5 and 7):

1. The governor test's 8 s bound. The tiers came High, Low, Flat in that order with no rise on every run, but Low came at 4.8-5.8 s and Flat at 9.5-12.0 s (Linux 10040-11177 ms, Windows 9502-10067 ms, macOS 10600-11971 ms). Linux (1, 2)'s "floor (big)" retry was flaky as a knock-on in serial mode.
2. world-responsive's painted check at 3840x2160 and 5120x2880 failed on all three systems: the harness now draws at Auto, which is Flat in software, so the corners were the background colour as it is (rgb 3,5,10), not the composer's tone-mapped 0,0,1, and the lit share was 0.80% (4K) and 0.41% (5K) against 1% without the bloom.

Findings on 12ee8c2c (fixed in 72486338):

3. The line-card drag test (Task 5's e2e) failed on all three systems at "the line card is open": the pane still showed the previous test's world, a temp folder that test had deleted. The drag test now opens the repository's own world first and waits for it to settle (and for a provisional world to finish).
4. Linux's software orbit floor (Termpolis 810, big 440 ms) failed in 45763264132 and 45765629026 on a slower runner: Termpolis median orbit p95 705-846 ms with glMs 103-111 ms, against glMs 62-79 ms on the runners the floor was set on. The floor is raised to 1100 / 610 ms, and `ORBIT_PER_GL` (deviation 9) holds the orbit to the runner's own speed so the raise does not blind it.

Finding on 68ea69a4 (fixed in 7cd30b86):

5. The drag test failed on all three systems at "both ends of the line are drawn": in the Termpolis world a district folded into parts draws no building of its own, and the first line found had an end there (`screenPoint` null). The test now picks a line whose two ends are both buildings on screen, polling until one exists. Everything else on 68ea69a4 passed on Linux and Windows; macOS also showed world-view test 5 (keystroke p95 57-66 ms against 50) flaky, as on earlier soaks; this branch does not touch it.

Finding on e35f35cf (fixed in 9072911f):

6. The drag test found no line with both ends on screen (60 s poll) on Linux and macOS: the world opens from far away, at the districts tier, where buildings stand under their districts' slabs and the probe can point at none. The test now opens each line's card in turn (at most 12) and keeps the first whose close-up shows both ends; a line with an end in a folded district is closed and the next tried, and a failure names every line tried and the ends not in view. Everything else on e35f35cf passed on Linux and macOS (Linux's orbit against the runner: Termpolis 6.15, 6.64 x; big 3.68, 3.83 x).

### `ORBIT_PER_GL`: the orbit against the runner's speed

The median orbit p95 divided by the runner's `glMs` (measured before the warm-up), over every soak since 12ee8c2c:

| System | Termpolis | big | Bound (Termpolis / big) |
|---|---|---|---|
| Linux | 4.63-8.01 (17 launches) | 2.69-4.48 (15) | 10.5 / 5.9 |
| Windows | 2.63-3.31 (10) | 1.47-1.94 (10) | 4.4 / 2.6 |
| macOS | 0.54-2.23 | same range | logged, not asserted |

Bound = worst seen x 1.3. By the recorded ratios, a 2x lands over it on every Windows launch, and on 14 of 17 Termpolis and 14 of 15 big Linux launches.

### Staged 2x against the orbit guards (every frame drawn twice)

| Mutant | Soaks | Result |
|---|---|---|
| a5c90d12: 2x | 45770321841 (Linux), 45770335059 (Windows) | RED on every copy in the Termpolis world: Linux 11.82, 13.39, 15.11, 16.64 x against 10.5 (and 1125-1298 ms over the 1100 floor); Windows 5.17, 5.33, 5.48, 6.13 x against 4.4 (595-637 ms over 510). The big test did not run (serial mode). |
| f3ac44e3: 2x, Termpolis bounds opened so the big test runs | 45798103299 (Linux), 45798109918 (Windows) | Windows RED on both copies in the big world: 3.05, 3.36, 3.58, 3.66 x against 2.6 (347-405 ms over the 300 floor). Linux RED on copy 2 (6.29, 6.77 x against 5.9) and GREEN on copy 1 (4.97 x, glMs 100.7 ms; its Termpolis world was 9.85 x, also under 10.5). Termpolis on copy 2: 9.59 and 11.20 x. |

So a staged 2x fails the guard on every Windows run in both worlds, and on Linux on 5 of 7 Termpolis and 2 of 3 big runs. **Known limit:** on Linux SwiftShader's orbit is not timed by `glMs` closely enough (it swings about 1.7x against it) for the guard to see every 2x; it sees most. Recorded in spec §6.2 and in `ORBIT_PER_GL`'s comment; Task 20 measures the orbit on real machines.

### Findings since 9072911f

7. **The divider drag (Task 5's e2e) failed on all three systems: buffer reallocation.** Diag 45834356970 (2f337fc8) timed `resize()` at 255-355 ms, nearly all in `renderer.setSize`: in software (SwiftShader) giving the canvas a new drawing buffer waits on the GPU process's pending frames. Fixed in the app (2b9f368f, threeRenderer `BUFFER_SETTLE_MS`): once the view has drawn, a resize CSS-stretches the buffer it has and fits it when the size holds for 150 ms; the fit is immediate before the first frame, from or to a 1x1 view, and on a ratio change; dispose clears a pending fit. Unit-tested and mutation-proven (`threeRenderer.demand.test.ts`, `threeRenderer.labels.test.ts`). Since then `resizeWorstMs` is 0.6-14.1 ms on every soak (bound 16).
8. **The drag still failed after that fix, on "no task over 200 ms", and that check was timing the GPU process, not the page.** The frame-phase diag (791d4765: drawFrame's JS 25-50 ms; the "2 s" of moves spread over 10-15 s) and the long-animation-frame diag (39067bff; soaks 45862505941 Linux, 45862510698 Windows) showed long tasks of 100-330 ms whose frames name no script, as long with the hand held still as during the drag (323 ms still on Windows, 204 ms on Linux): the page waiting while SwiftShader draws the frame before (the repository's world at High). The check now times each long animation frame's own work, its scripts before rendering plus its rendering, counting a piece as the drag's when a pointer move came while it ran or within `BUFFER_SETTLE_MS` before it began (57119f20, 58595e49; plan deviation, PENDING SIGN-OFF). Every long task is still logged. On the final soaks the drag's worst own work was 145 ms (Linux), 95 ms (Windows) and 49 ms (macOS), against long tasks of up to 414, 261 and 883 ms. Mutations, each RED on Linux at "no frame of the page spends over 200 ms on its own work during the drag": 250 ms of drawing work in the frames after each resize (45867580163 and 45871478214: 282, 341 and 273 ms of rendering); 250 ms of untimed work in the resize observer (45871514251: 252-342 ms of rendering in each frame of the drag).
9. **macOS flakes "reduced motion" (world-engine:160) and "camera flights ease" (world-visual:1149): not caused by A2, made robust.** Seen 1 in 3 on 9072911f's macOS jobs, 0 in 2 on e35f35cf and 0 on main's e204bb97 soak; both are rare. A2 does not change what either draws: world-visual holds High, the look main draws everywhere, and world-engine's harness runs Auto, which is Flat in software and cheaper. Both fail on a software frame of about 0.7 s. Reduced motion read the ring twice 800 ms apart with no looping frame between (it now polls up to 10 s; 5affe2d0). Every eased flight's second point came at t = 0.46-0.48, past the ease-in window [0.05, 0.45] (45830192658, and again with 5affe2d0's held-back first frames, 45857087118); the windows are now the flight's two halves, [0, 0.5] and [0.5, 0.95] (57119f20), where a cubic ease in and out lies below and then above the straight line. A linear ease fails it (45867580163: "flight 0 not eased in at t=0.196"). Both passed on every job of 57119f20 and 58595e49.
10. **Linux "locked note" flake (world-responsive:1145): not caused by A2.** Once, on 9072911f Linux copy 1 (45830182037), at 5120x2880: district labels under the answer's world-card. 0 on every other A2 soak (e35f35cf, 2b9f368f, 5affe2d0, 57119f20, 58595e49) and on main's e204bb97 soak. The same test flaked on main before this branch existed (63f55ba7, 2740c6a7 and 0fce00f8, on Linux, Windows and macOS, at "the pane settled"), and A2 does not change its look (world-responsive holds High, as main draws). Left as is.

**Watch:** the Windows drag's worst resize was 14.1 ms on 45871470046 (bound 16; every other final run 0.6-6.7 ms).

## Deviations

1. **Slow windows count.** A window of fewer than 30 frames is judged when its counted gaps cover 1 s (`SLOW_WINDOW_MS`): High drawn in software runs at 3 to 6 frames a second and would otherwise never be judged.
2. **No clock in the governor.** It is pure and fed windows; the 10 s rise hold is the counted time of the windows it is fed.
3. **Failure steps work in either mode.** A context restore and the watchdog's and shrunk buffer's steps lower the tier in Auto and in a chosen tier alike, and count toward the lockout.
4. **The watchdog's last notice is `graphics('watchdog')`** after stepping through High, Low, Flat (a map that never draws on a GPU reaches 2D after about 12 s); spec §5.3 says so.
5. **world-perf, world-visual and world-responsive hold the Quality at High**, the tier their bounds and pixels were set at. In Auto they would be drawn at Flat in software (world-responsive's painted check failed on exactly that, finding 2).
6. **The Flat floor is measured only for the big world**, by the governor test's orbit at Flat (`<os>-big-flat.json`).
7. **The governor's Flat bound is per system, not 8 s.** 8 s is the least the §5.1 rules allow (two windows of 2 s counted time per step, two steps); the wall clock runs past counted time in software (frames held to the software pace are not counted) and the poll sees a change up to 100 ms late, so no run meets it. Bound = worst seen x 1.3, rounded up to 100 ms: Linux 14.6 s (worst 11.2 s), Windows 13.1 s (worst 10.1 s), macOS logged, not asserted (worst 12.0 s). The order High, Low, Flat and no rise are still asserted everywhere. Recorded in spec §6.2 and in `GOVERNOR_FLAT_MS`'s comment.
8. **Task 5's `CachedLineShot` adds `stretch`**, and `reaim` takes `{margin, minDist, maxDist}` instead of the plan's `area` (aspect and fov already come from the area).
9. **Linux's software floor raised and `ORBIT_PER_GL` added** (72486338). The plan keeps the floors from Task 0's runs; a slower Linux runner (glMs 103-111 ms against 62-79) put the Termpolis orbit at 705-846 ms against 810, so the floor is 1100 / 610 ms, and the orbit is also held to the runner's own speed (`ORBIT_PER_GL`, table above). Recorded in spec §6.2. On Linux it catches most but not every 2x (the staged 2x table).
10. **The line-card drag test opens the repository's own world and tries its lines in their close-ups until one shows both ends**, rather than taking the first line of whatever world is open (findings 3, 5 and 6).
11. **The buffer is fitted once the size holds 150 ms** (finding 7; plan Task 5 deviation and spec §6.1, PENDING SIGN-OFF).
12. **The drag check times long animation frames' own work, not every long task** (finding 8; plan, PENDING SIGN-OFF).
13. **The camera-ease windows are the flight's two halves, and reduced motion polls for the next frame** (finding 9; both are main's tests; plan test note, PENDING SIGN-OFF).

## Copy table (PENDING SIGN-OFF)

Marked in `src/renderer/src/components/World/qualityChoices.ts` above `QUALITY_CHOICES` (moved there in A2.1).

| Where | Words |
|---|---|
| Toolbar menu label | Quality |
| Menu choices | Auto, High, Low, Flat |
| Menu tooltip (`QUALITY_TITLE`) | How much the 3D map draws. Auto lowers it when frames come too slowly, and can raise it once when they stay fast. (A2.1; was "Auto lowers it by itself when frames come too slowly.") |

## Cleanup

The node_modules junction is removed; the worktree and the branch are kept for fix rounds. The diag branches (diag/look-a2-drag4, diag/look-a2-mut5, diag/look-a2-mut6) are deleted, local and remote.

## A2.1 (2026-11-26)

Branch t31/look-a2-1, force-pushed to batch/look-a2-1, rebased onto origin/main 68345c52 (main already holds the idle-frames fix, item 4 below). Final sha **a03b9e05e87df3d0b8e4723ec69bdf2a693c2ee6**.

### Changes

1. **N1.** setTier cancels the buffer's pending settle and fits once: a tier change while a resized view waits for its fit resizes once (3d195a44). Unit mutant (no settleBuffer in setTier: 4 fits instead of 3) RED.
2. **N2.** A unit test clicks a part while the buffer is CSS-stretched (after a resize, before the fit) and picks the right one. Mutant (pick by buffer pixels, not the CSS size) RED.
3. **N9.** main's reduced-motion "frozen" check (world-engine) waits for two drawn frames between its reads. Mutants (`mdt = dt`: "nothing moves"; requestFrame as a no-op: "two frames are drawn") RED.
4. **Idle-frames test** (world-scenarios, now main 3d2c6cd1): its motion half holds Low, whose dust drifts, and Flat is asserted to sleep with motion allowed. Soaks 45883291688 (Linux) and 45883295799 (Windows) clean, 45886431051 clean; macOS 45883300618 clean, 45886260732 and 45886434888 with only world-view test 5 failing once (p95 68.8 ms; 54.1 and 53.8 ms on the other runs). Mutant soaks 45883304575 and 45883308400 RED ("frames drawn over 5 s with motion allowed, at Low").
5. **N5/N8.** The settle time is read from the app (`BUFFER_SETTLE_MS`, `engine/bufferFit.ts`) and the settled fit is named on the page's timeline (`BUFFER_FIT_MEASURE`, 9691050a). The drag check reads every **long task** from the first move to 1.5 s after the mouse-up; the task that holds the named fit is left out (06fbaa2b). See "Drag check" below; its rule is now item 12's.
6. **Quality tooltip** (`QUALITY_TITLE`, PENDING SIGN-OFF, copy table) and the **WorldToolbar lint warning** fixed; `QUALITY_CHOICES` moved to `components/World/qualityChoices.ts`.
7. **Names over a panel in a held software frame** (faa7207f): the world-responsive:1149 root cause, below.
8. **Resize cost** (cdd6f424, 6ad3f22b): the Windows "each resize under 16 ms" failure, below.
9. **The fit's fence** (27236514): drawn in software, a settled buffer fit puts in a fence and the frame after it waits for it, held as any frame is while the GPU is busy. That frame had waited inside the page for the GPU process to make the new buffer, 175 to 189 ms on Linux right after the fit's task (45900285688). Unit mutants RED.
10. **Shader programs kept** (8e20f9ed, then 0e823e87): a batch outgrown hands its material to the bigger one, and the last-dropped batch of each shader program keeps its material until another of that program is dropped (`programOf`). three.js frees a program with the last material using it; building it again was 100 to 250 ms of one divider-drag frame on ubuntu-24.04 and 155 ms to 1.4 s of the frame after a slab click on macOS (world-visual 3). After it the drag's worst other task was 87 ms on Linux (45918973172) and world-visual passed 6 x 15 on macOS (45918989735). Unit mutants through M27, all RED.
11. **A resize makes nothing** (e51d5fd4): whether a portrait overview turns is worked out once per draw (`groundTurns`), `overviewDir` answers with one of three frozen directions, and the names' points are the draw's own, filled in place. Unit mutants A to H killed. Plan note (9).
12. **The drag check on the thread's clock** (faaac5a2, 4e54da51, 6481e14d, 67ce74e7, a03b9e05; plan note (10), PENDING SIGN-OFF; it replaces note (9)'s rule, ce0fb91a). Below.

### Drag check: long tasks, not long animation frames (supersedes deviation 12)

The first N8 mutant (diag/a21-mut-late, dfb954c6: 250 ms of busy work in a timer 400 ms after the last resize) **escaped** the long-animation-frame check: soaks 45885371029 (Linux) and 45885374638 (Windows) were green. Root cause: on the app's file:// page a long animation frame names none of its scripts, so a timer's work was invisible to a check that counted only script time. The check was rebuilt on long tasks. Trace runs 45888315285 (Linux), 45888319728 (Windows) and 45888323274 (macOS), with mutant traces 45888326674 and 45888330246, gave the bounds: the task holding the named fit was 186-594 ms in software (the GPU process draws the pending frames), and every other task was at most 151 ms (a frame's BeginMainFrame). With the long-task check the same mutant (diag/a21-mut-lt, 65bd15b6) is **RED** on Linux 45892821427 and Windows 45892827236.

### world-responsive:1149 (was :1145): root cause and fix

At 5120x2880 the "locked note" test saw district names through the answer's world-card. Cause: drawn in software, animate() holds a frame back while the GPU fence is unsignaled (up to `SOFTWARE_FENCE_MAX_MS`), and at 5K the drawn frames come about 1 s apart. Labels were laid out only in a drawn frame. When the card's box landed between two drawn frames, the district names, clamped to the view's left edge, stayed under the card past `steady()`'s 750 ms window, and the audit then read them through the translucent card. Diags 45892267423 (Linux), 45892270815 (Windows) and 45892274280 (macOS) confirmed the spacing (4-7 drawn frames over a 4.5-6.4 s settle); the failure did not reproduce in them, so the fix is proven at unit level. It is the same test that flaked on main before A2 (63f55ba7, 2740c6a7, 0fce00f8): not caused by A2, but caused by the renderer.

Fix: a panel opened, moved or shut over the map (`setPanels`, the ResizeObserver) marks the names stale, and a held software frame lays them out at once (DOM only, `labelRenderer.render`, nothing drawn) in `showNames()`. Unit test (threeRenderer.labels) asserts the elements' display, not only `.visible`. Mutants M1-M4 RED.

### Windows resize time: the garbage, then the lost CPU

Windows diag 45892270815 failed "each resize under 16 ms" at 16.0 ms, then 96.0 ms on the retry. Phase diag 45898325938 put nearly all of each resize in `fitOverview`: every resize rebuilt the overview's points, some 50,000 small arrays in the repository's world, and collecting that garbage fell inside a resize. Items 8 and 11 make a resize allocate nothing. Traced on Windows (45922179018 before, 45924006574 after): before, two of 720 resizes held a minor GC (13.7 ms of one of 18.4 ms); after, none of 680 does, and the seven over 8 ms on the wall ran at most 0.8 ms on the thread's clock.

What was left was not the page's work. **Finding: on the windows-latest runner SwiftShader's frame presentation takes the CPU from the page.** The 5191825a soak failed on Windows with a 219 ms non-fit task (45928083537, copy 2 job 1) and a plain-run 210 ms one (45928089823); traced, those tasks were 13 to 39 ms of the page's thread time. A 250 ms wall-bound busy loop (diag/a21-m2) ran 71 to 178 ms on the thread's clock (45933139623): the page gets 30 to 70 percent of a core during the drag. No amount of the page's own work makes a wall-clock check of 200 ms hold there.

### Drag check on the thread's clock (plan note (10), PENDING SIGN-OFF)

A CDP trace of the drag (toplevel, devtools.timeline, blink.user_timing, gpu, ipc). The renderer names each timed resize inside a frame-time window (`RESIZE_MEASURE`, `world-resize`), which puts the page's clock on the trace's (0.00 ms apart on every OS). A resize's own time is the thread time of the innermost call around it plus its waits on the GPU or another process (a gpu/ipc event's wall beyond its thread time), at most its wall; a long task's is the same for the task around it. A resize or task the trace did not hold is timed on the wall. The rules: every resize under 16 ms of its own (stricter than note (9), which let the slowest go to 32 ms); every long task but the fit under 200 ms of its own; and every long task but the fit under 500 ms on the wall, for a wait the trace does not name.

- Before, wall only: Windows failed at 219 and 210 ms (13 to 39 ms own).
- After: Windows 24 drags at 67ce74e7, every resize at most 4.2 ms of its own (26.2 ms on the wall) and every task at most 61.5 ms (174 ms on the wall), 45936475546, 24/24 passed (45933123158 and 45934725342 at the earlier forms, 48/48); macOS 16 drags, at most 1.0 and 75.8 ms, 45934731513, 16/16; ubuntu at most 0.7 and 47.5 ms, 45934752046 and 45933127072. 67ce74e7 charges a resize inside a frame's task with the task's thread time less the work in it wholly before or after the resize (a 17.3 ms resize in a 47.1 ms task had been charged all 13.3 ms of it, 45934725342).
- The macOS trace dropped one or two of 40 resize measures in three drags of four (45933131129, at faaac5a2, which then required one for one); 6481e14d pairs the clocks by the offset most resizes agree on and times a dropped one on the wall.
- Mutants: each RED in every drag. 20 ms of calibrated CPU in each resize (diag/a21-m1c), 20.0 to 52.3 ms own: 45934761067 and 45936492212 (Windows). A resize 20 ms slower on the wall (diag/a21-m1): 45933134762 (Windows). 250 ms of calibrated CPU 400 ms after the last resize (diag/a21-m2c), 245 to 345 ms own: 45934767923 (Windows, which also fails the 500 ms wall rule), 45934785884 (ubuntu) and 45934777997 (macOS). Frames drawn and finished for 300 ms (diag/a21-m3), 684 to 863 ms own with 635 to 807 ms waited on the GPU: 45933145508 (Windows). The old check fails each too. A loop of 250 ms on the wall (diag/a21-m2, 45933139623) passes on Windows, because the runner gave it only 128 to 178 ms of CPU: the check charges the page for the CPU it ran, not for what the runner took.
- Unit mutants R1-R8 (the resize measure: always named, never named, an empty span, an early start, no try, named before drawn, a late end, the wrong name) all RED.

### Checks at a03b9e05

- tsc (web, node, test, and the e2e spec) and eslint clean; world dirs at 100% statements, branches, functions and lines (7677/4452/1471/5994); 1597 world unit tests pass.
- No test in tests/ reads threeRenderer.ts, bufferFit.ts or world-responsive.spec.ts as text (grep), and the twelve source-scanning tests pass (185 tests).
- Whole unit suite under suite.lock at 6481e14d (only the e2e spec and the plan changed after it): 32,690 passed, 73 skipped, 8 failed in 5 files: accountsChooserE2eMock (3, real PTY), codeIngest (2, real git submodules), mainDisconnectAgentsExit (2, a 30 s timeout and a call count under load), worldGitHttps (2, a local git server) and worldScenarios (1, real git submodule). Each failure is environmental, and each file passes when rerun alone under the lock: 35/35, 27/27, 6/6, 6 passed with 3 skipped, and 14/14. A first attempt crashed the vitest pool (EPIPE writing to a dead fork worker) before any result was reported.
- Soaks of all nine e2e/world*.spec.ts, copies [1, 2], at a03b9e05e87df3d0b8e4723ec69bdf2a693c2ee6: ubuntu-24.04 45937504603 (0 failed, 0 flaky); windows-latest 45937511354 (0 failed, 0 flaky); macos-latest 45937518670 (0 failed; 1 flaky, world-view test 5 'typing stays quick while a project compiles', p95 54.3 ms on its first try in job (3, 1), passing on retry; that test belongs to the other agent and is the stated exception). In the drags of these soaks every resize took at most 0.3 ms of its own and every task at most 63.1 ms of its own.

### Cleanup (A2.1)

Diag branches deleted, local and remote: diag/a21-lt2, diag/a21-lt3, diag/a21-m1, diag/a21-m1c, diag/a21-m2, diag/a21-m2c and diag/a21-m3 (the earlier A2.1 diag branches were deleted when they were used). The node_modules junction is removed; the worktree and t31/look-a2-1 are kept.


## A2.1 review fixes (2026-11-27), at e30760ce78e23fa348c45f43bb1cff99f078a716

Both reviews of a03b9e05 (a21-review.md, Opus; a21-codex-review.md, Codex) said "land after fixes". The fixes are one commit on t31/look-a2-1, pushed to batch/look-a2-1. The numbers behind every limit, and the rulings on Opus m-1 to m-8, are in plan note (10), PENDING SIGN-OFF.

### The scorer, moved out and unit-tested

- The drag check's scoring is now e2e/helpers/dragTrace.ts (`ownTimes`, `dragVerdict`, `DRAG_LIMITS`), and the spec asserts each of its rules softly.
- tests/scripts/dragTrace.test.ts holds 17 synthetic-trace tests and covers dragTrace.ts at 100% statements, branches, functions and lines. 15 of the 17 fail against a03b9e05's scorer and rules. The two that pass are a quiet drag passing and the custom-limits plumbing.
- Unrecorded waits (review item 1):
  - The trace now records mojom, base and cc as well.
  - A wait is any gpu or ipc event, or any event named Wait, Sync or Blocking.
  - In the diag runs a sync IPC showed as ElectronApiIPC::MessageSync and ScopedBlockingCallWithBaseSyncPrimitives, and was charged.
  - The larger trace (about 220k to 250k events a drag on Windows) passed on all three OSes: diag 45943499189, 45943514479 and 45944088435.
- Wall ceilings (item 1):
  - Each resize must take under 100 ms on the wall.
  - Long tasks other than fits must take under 350 ms on the wall, down from 500. The soak worst was 256 ms.
- Pointer moves (item 1): the widest gap between the pointer moves the page handled is asserted, at 7000 ms. Frames can't be the measure: SwiftShader draws as few as 0 or 1 frames in a drag on macOS.
- Fit tasks (item 2):
  - A fit's task is scored from its whole RunTask, so work after the fit's measure counts: the fence, the wake and anything else the task runs.
  - The limits are 200 ms of thread time with its GPU waits left out, and 1000 ms on the wall beyond the waits the trace names.
  - A fit the trace drops is held to 1000 ms on the wall.
- Nested slices (item 3): identical nested slices are merged once and never subtracted twice. A 20 ms resize inside an identical 20 ms FunctionCall scores 20 ms, not 0. The "never undercharges" wording is gone.
- Silent drops (item 4):
  - The page's resize measures must equal `RendererPerf.resizeCount` (named = timed). `resizeCount` replaces `resizeNextMs`.
  - The clocks' spread is logged and no longer asserted, since it could not fail (Opus m-1).

### Renderer minors (item 5)

- programOf: its comments in batching.ts and threeRenderer.ts now say it is only the material's part of three.js 0.160's program key. A wrong key costs a rebuilt program, never a wrong draw.
- Double dispose: threeRenderer.scene.test.ts counts the frees at close, and each kept material must be freed exactly once. The mutant `retiredMats.push(m, m)` fails the new test and passes the old one.
- Allocation:
  - threeRenderer.input.test.ts pins that a resize hands the fit the same points array, with the same name points filled in place. The mutants `pts.slice()` and `[...pts]` both fail it.
  - What fitDistance allocates inside itself can't be pinned by a unit test, so plan notes (6) and (9) now claim only what the tests pin.

### Mutants of the final check (each on e30760ce plus the one change; the divider test alone, repeated 2 times on 1 copy; every run RED)

| Mutant | What it does | Runs (all RED) | Rules that failed |
|---|---|---|---|
| m1c | 20 ms of work in each resize | Windows 45945758905 | both resize rules (16 ms own, 100 ms wall); worst resize 108-124 ms |
| m2c | 250 ms of work 400 ms after the last resize | Windows 45945767250, ubuntu 45945872413, macOS 45945880474 | 200 ms own, and 350 ms wall |
| m3 | frames drawn and finished for 300 ms | Windows 45945774710 | 200 ms own and 350 ms wall |
| sync (new) | a 120 ms sync IPC wait in every tenth resize | Windows 45945784357, ubuntu 45945811304, macOS 45945819605 | 16 ms own and 100 ms wall on every OS, so the wait is charged as the page's own time, not only caught by the wall ceiling |
| fit600 (new) | a 600 ms loop after the fit's wake, in the settle timer | Windows 45945795013, ubuntu 45945831667, macOS 45945839938 | the fit's 200 ms of thread time (all three), and its 1000 ms wall beyond waits (Windows, and macOS twice) |
| drop (new) | resize 7's measure is not named | Windows 45945802794, ubuntu 45945848150, macOS 45945863924 | named = timed (39 of 40) |
| nested (new, unit level) | identical nested slices | tests/scripts/dragTrace.test.ts | the old scorer scores the 20 ms resize as 0 and passes; the new one scores 20 |

### Checks at e30760ce

- tsc is clean on web, node, test and the e2e spec with its helper, and eslint is clean on the changed files.
- The world dirs are at 100% lines, branches and functions in the whole-suite coverage run: 104 files, 12122 lines, 9455 branches, 3081 functions.
- No test reads the changed files as text, apart from worldFocusRings, which reads createWorldViewer.ts for `style.outline` and passes.
- Whole unit suite under suite.lock, with coverage:
  - 32,704 passed, 73 skipped and 11 failed, in 6 files.
  - The failures are environmental and the same set as at a03b9e05: accountsChooserE2eMock (real PTY), codeIngest (real git submodules), gitSafetyHarness (a git filter process under load), mainDisconnectAgentsExit, worldGitHttps (a local git server) and worldScenarios (a real submodule).
  - Each file passes when rerun alone under the lock: 35/35, 27/27, 32 passed with 1 skipped, 6/6, 6 passed with 3 skipped, and 14/14.
- Soaks of all nine e2e/world*.spec.ts, copies [1, 2], at e30760ce, each with 0 failed, 0 flaky and 0 retries:

  | Runner | Run | Drag worst |
  |---|---|---|
  | ubuntu-24.04 | 45945720516 | resize 0.9 ms on the wall, fit task 262 ms |
  | windows-latest | 45945732849 | resize 3.6 ms, other task 112 ms, fit task 277 ms |
  | macos-latest | 45945742555 | resize 0.8 ms, other task 90 ms, fit task 927 ms on the wall; world-view test 5 passed on its first try this time |

- Use ubuntu-24.04, not ubuntu-latest: the ubuntu-latest label now gives 26.04, and Playwright does not support Chromium there.

### Cleanup (A2.1 fixes)

- The diag branches are deleted, local and remote: diag/a21-gaps2, diag/a21-sync, and diag/a21f-m1c, -m2c, -m3, -sync, -fit600 and -drop.
- The node_modules junction is removed.
- The worktree and t31/look-a2-1 are kept.

## A2.1 Round 2 fixes (2026-11-27), at 836aec0f and c0b8626a

Base e30760ce. 836aec0f holds the fixes. c0b8626a lowers the resize coverage share from 90% to 80% (item 2, below). The changes are in e2e/helpers/dragTrace.ts, e2e/world-responsive.spec.ts, tests/scripts/dragTrace.test.ts, and the plan's note (10) ("After the Round 2 reviews", PENDING SIGN-OFF). Each item has a synthetic-trace unit test in tests/scripts/dragTrace.test.ts that fails on e30760ce's scorer.

### Items

1. **Fit waits have a cap** (Opus I2-1 and F1, Codex major 1).
   - A fit's task may leave out only its waits on the GPU (category gpu, `isGpu`) from the 1000 ms wall rule. A sync IPC, a Blocking call or a compositor wait inside a fit now counts against it.
   - A new absolute ceiling holds every fit's task under 8000 ms on the wall, GPU waits included (`fitCeiling`). That is the macOS worst of 5204 ms (tc45933131129) times about 1.5.
   - Tests:
     - "bounds a fit's task on the wall beyond its waits on the GPU only": 3000 ms in ElectronApiIPC::MessageSync fails (F1), and 1400 ms on the GPU does not (pins the subtraction, D5).
     - "bounds a fit's task on the wall, its waits on the GPU too (20 s ...), and counts a compositor sync".
     - "counts a wait that runs past a fit's task, or a resize, only inside it" (D11).
2. **Unmatched fits are charged** (Codex major 2).
   - A fit's task the trace drops is charged its whole wall as thread time.
   - At least 90% (ceil) of the fits' tasks must be in the trace (`tracedFits`). Every fit's task was traced in every soak.
   - At least 80% (ceil) of the resizes the page named must be in the trace (`tracedResizes`), set at c0b8626a. 836aec0f held them to 90%, but the macOS trace dropped 4 of 39 in the drop mutant's run 45953445618 (89.7%, which failed the rule), and 3 of 40 in soak 45953332993. At 90% that leaves one resize of margin on macOS. A resize the trace drops is still timed on the wall against the 16 ms rule. The reason is in the plan's note (10).
   - A fit named that no long task holds fails (`0/N`).
   - The fit count is taken in the long tasks' window, from the first move to 1.5 s after the release (`fitsNamed`).
   - Tests:
     - "charges a fit's task the trace does not hold its wall as thread time, and wants 90% of them held";
     - "wants a long task to hold a fit named";
     - "wants 80% of the resizes the page named in the trace: 8 of 10, not 7" (9 of 10, not 8, at 836aec0f);
     - "counts the fits named in the long tasks' window".
3. **Overlapping waits are a union** (Codex major 3).
   - `waitedIn` merges the waits in a span as a union cut to the span. Each piece is taken less its thread time, pro rata.
   - Test: waits [0,10] and [5,25] in a 25 ms resize score 25 ("counts the instants of waits that overlap once each"). There are also units of `waitedIn`.
4. **Pairing and overcharges** (Codex minors).
   - A resize's begin pairs only with an end of its own pid. The page's thread is the key whose resizes most agree on an offset, so a resize on another thread does not count as traced. Test: "pairs a resize's begin with an end of its own process".
   - Equal-bounds waits: of two waits with the very same bounds, the one with more thread time is taken, so thread time is not counted as waiting. Test: "of two waits with the very bounds takes the one with more thread time".
   - Ruling, recorded in note (10): CPU of the enclosing call that lies outside the resize but in no traced slice stays charged to the resize. This is conservative. Since a resize's own time is at most its wall, it can only fail a resize that is already 16 ms on the wall.
5. **Pointer gap per OS** (Opus m2-2, Codex minor).
   - The limits are Windows 5000 ms (worst 3346), macOS 7000 (worst 4626) and ubuntu 2000 (worst 951). An OS the limits do not name gets the widest.
   - The gap from the last move to the release is included (`widestGap`).
   - Test: "wants a fit named, and the pointer moves answered no more than each OS's gap apart, the release too". There are also units of `widestGap`.
6. **Resize wall is 50 ms** (Opus m2-1), down from 100. The worst is 26.2 ms on Windows. Test: "bounds a resize at 50 ms on the wall (F4: 90.5 ms, 1.2 of its own)".
7. **The limits are pinned** (Opus m2-3). The test "pins the limits" does `expect(DRAG_LIMITS).toEqual(...)`.
8. **Correction.** The Round 1 claim "15 of its 17 tests fail on a03b9e05's scorer" counted a port that also kept a03b9e05's `OwnTime` without its `cpu` field. Two of the 15 (the clocks' pairing, and a long task's thread time and waits) failed only because that field was missing. Behaviourally 13 of the 17 fail, which is the Opus count. The plan's note (10) now says so.

### Unit evidence

- tests/scripts/dragTrace.test.ts has 30 tests. They pass at 100% of e2e/helpers/dragTrace.ts's lines, branches, functions and statements (158 statements, 126 branches, 65 functions, 104 lines at c0b8626a).
- Behavioural port of e30760ce:
  - What it is: e30760ce's scorer and rules carried to the new interface, with the `gpu` field and the `widestGap` and `fitsNamed` exports added and behaviour unchanged.
  - Result: 15 of the 30 tests fail on it, the 13 new tests and the 2 rewritten ones. The 15 that pass are the older tests.
- 21 unit mutants of the new guards each fail a test (none survives). The 21st, resizes-as-fits, was added at c0b8626a:
  - gpu-subtract (D5), gpu-to-waited (F1), no-ceiling;
  - cut-start and cut-end (D11), twin-order, no-extend (major 3);
  - pid-pairing, main-first-key, main-any-key;
  - traced-resizes-half, traced-fits-half, unmatched-skip, no-zero-fits;
  - gap-one, gap-fallback-min, gap-no-release, fits-no-until;
  - resizes-as-fits (the resizes held to the fits' share), resizeWall-100, isGpu-mojom.

### Checks at 836aec0f and again at c0b8626a

- tsc is clean on the e2e spec with its helper and on `npm run -s typecheck`. eslint is clean on the changed files.
- No test reads dragTrace.ts or world-responsive.spec.ts as text.
- No full suite was run: only e2e/helpers, tests, the spec and the plan changed.

### Mutants of the final check

Each mutant is 836aec0f plus the one change. Only the divider test ran, repeated 2 times on 1 copy (4 drags a run). Every run is RED.

They were not re-run at c0b8626a. That commit lowers only the resize coverage share, and none of the 18 runs failed on that rule alone: the one run it fails (drop on macOS) also fails named = timed in every drag.

| Mutant | What it does | Runs (Windows, ubuntu-24.04, macOS; all RED) | Rules that failed |
|---|---|---|---|
| sync | 120 ms of sync IPC calls to main (`sendSync`, each spun 2 ms in main) in every tenth resize | 45953355934, 45953366802, 45953380207 | 16 ms own and 50 ms wall, every drag on every OS (Windows resizes 120.3/119.8 ms wall/own: the wait is charged as the page's own time); one Windows drag also 200 ms own on a task |
| fit600 | 600 ms of calibrated CPU after the fit's wake, in its task | 45953388837, 45953407583, 45953416187 | the fit's 200 ms of thread time, every drag on every OS; 1000 ms on the wall beyond its GPU waits (Windows 4, macOS 3); on ubuntu 2 drags also the 2000 ms pointer gap |
| drop | the seventh resize's measure is not named | 45953426835, 45953437904, 45953445618 | named = timed, every drag on every OS (39/40); on macOS one drag also traced 35 of 39, under 90% (see below) |
| m2c | 250 ms of calibrated CPU 400 ms after the last resize | 45953454612, 45953466559, 45953476620 | 200 ms own, every drag on every OS; 350 ms wall (Windows 4, ubuntu 2, macOS 4) |
| m1c | 20 ms of calibrated CPU in each resize | 45953486333, 45953494900, 45953506855 | 16 ms own, every drag on every OS (Windows 67.6/27.4 ms and down); 50 ms wall (Windows 4, macOS 1) |
| fitblock (new) | 1500 ms in sync IPC calls to main (`sendSync`, each spun 2 ms in main) after the fit's wake, in the fit's task | 45953515629, 45953526142, 45953534516 | 1000 ms on the wall beyond its waits on the GPU, every drag on every OS (Windows 1680/160 ms wall/GPU-waited, ubuntu 1931/333, macOS 1747/246), so a sync call in a fit counts; also the fit's 200 ms of thread time every drag (an untraced fit charged its wall: ubuntu "1615/1615 (not traced)"); on ubuntu 2 drags the 2000 ms pointer gap, and on macOS one drag 350 ms wall on a task |

### Soaks at 836aec0f

These soaks ran at 836aec0f, before the coverage change.

These are all nine e2e/world*.spec.ts with copies [1, 2]. Each run had 0 failed, 0 flaky and 0 retries.

| Runner | Run | Passed / skipped | Drags (2) |
|---|---|---|---|
| ubuntu-24.04 | 45953302133 | 174 / 4 | 40/40 resizes traced; fits' tasks 8 and 9 of 8 and 10 named; widest gap 250 and 452 ms; fit task wall max 336 ms, at most 1 ms beyond its GPU waits, thread time 1-2 ms; resize wall max 0.5 ms; other task max 65 ms |
| windows-latest | 45953311658 | 170 / 8 | 40/40 resizes traced; widest gap 389 and 534 ms; fit task wall max 185 ms, 2 ms beyond its GPU waits, 2 ms thread time; resize wall max 7.6 ms; other task max 111 ms |
| macos-latest | 45953332993 | 168 / 10 | 40/40 and 37/40 resizes traced; widest gap 1224 and 508 ms; fit task wall max 678 ms, 2 ms beyond its GPU waits, 2-3 ms thread time; resize wall max 3.9 ms; other task max 66 ms; world-view test 5 passed on its first try |

The skipped counts are each OS's platform skips.

### Soaks at c0b8626a (the final sha)

These are the same nine specs with copies [1, 2]. Each run had 0 failed, 0 flaky and 0 retries.

| Runner | Run | Passed / skipped | Drags (2) |
|---|---|---|---|
| ubuntu-24.04 | 45957416972 | 174 / 4 | 40/40 resizes traced each; fits' tasks 13 and 12, all traced, of 13 and 12 named; widest gap 305 and 426 ms; fit task wall max 321 ms, at most 3 ms beyond its GPU waits, thread time 1-2 ms; resize wall max 2.2 ms; other task max 52 ms |
| windows-latest | 45957426731 | 170 / 8 | 40/40 each; fits' tasks 30 and 24, all traced, of 33 and 30 named; widest gap 557 and 621 ms; fit task wall max 260 ms, at most 8 ms beyond its GPU waits, thread time 1-2 ms; resize wall max 4.8 ms; other task max 119 ms |
| macos-latest | 45957435948 | 168 / 10 | 40/40 and 39/40; fits' tasks 28 and 20, all traced, of 28 and 22 named; widest gap 1135 and 776 ms; fit task wall max 880 ms, at most 10 ms beyond its GPU waits, thread time 2-10 ms; resize wall max 0.9 ms; other task max 84 ms; world-view test 5 passed on its first try |

Each rule keeps a wide margin at c0b8626a:

| Rule | Worst | Limit |
|---|---|---|
| Fit thread time | 10 ms | 200 ms |
| Fit wall beyond its GPU waits | 10 ms | 1000 ms |
| Fit wall | 880 ms | 8000 ms |
| Resize wall | 4.8 ms | 50 ms |
| Other task wall | 119 ms | 350 ms |
| Pointer gap, macOS | 1135 ms | 7000 ms |
| Pointer gap, Windows | 621 ms | 5000 ms |
| Pointer gap, ubuntu | 426 ms | 2000 ms |
| Resizes traced | 39 of 40 | 80% |

### Cleanup (Round 2)

- The diag branches are deleted, local and remote: diag/a21r2-sync, -fit600, -drop, -m2c, -m1c and -fitblock.
- The node_modules junction is removed.
- The worktree and t31/look-a2-1 are kept.

## Round 3 (2026-11-27): f70a6aad72a45b527ceca8e5457370b8b4bd4ac3

Pushed to batch/look-a2-1. Plan note (10) has a new "After the Round 3 reviews, PENDING SIGN-OFF" block with the rules, their evidence and the two rulings.

### The fixes

1. Fit ceiling by OS: `fitCeiling: { win32: 2000, darwin: 6000, linux: 2000 }`; an OS the limits do not name gets the widest. The worst fit walls in every soak log of a real sha: Windows 457 ms (45934725342), ubuntu 518 ms (45933127072), macOS 5204 and 4429 ms (45933131129), then 3323 ms at most (45934731513), about 1.8 s at most after that, and 880 ms at c0b8626a. macOS gets 6000, not 8000: the 5204 ms worst plus about 15%. A unit test fails a 2500 ms GPU-wait fit on linux and win32 and passes it on darwin; darwin fails at 6001 and 8000.
2. Wait-union over-credit: `waitedIn(xs, s, e, bound)`. Where the trace does not say where a wait's thread time lies, `'least'` is used for the fit's GPU credit and `'most'` for the waits charged in a resize's or task's own time, so the scorer never makes the page look kinder than the trace shows. [0,600] with tdur 0 plus [400,1000] with tdur 150 credits 850, not 900. A nested GPU slice under an outer slice with no tdur is credited its length less its own thread time: a piece holds at least the thread time of the waits inside it. Round 2's twin-wait tie-break (more thread time first) is gone, as either order now scores the same; its mutant was the one survivor.
3. Resize share: counts the resizes timed on the thread's clock, each in the work around it (`matched`), at least 80%. In 168 soak drags the matched count equalled the traced count in every drag, worst 35/39 on macOS (45953445618). The stale 90% comment at world-responsive.spec.ts:1323 now says 80% timed.
4. Surviving mutants: n = 39 (32 timed pass, 31 fail) kills R6 (floor for ceil), and a vote tie (the first-named thread wins) kills R9 (`>=`). Both tests pass on c0b8626a by design.
5. Fit count: ruled harmless, no cap. A task holding any number of fits is held as one task (200 ms thread time, 1000 ms beyond its GPU waits, the ceiling), so more fits only make it fail sooner. Drags named at most 40 fits on Windows, 30 on macOS and 36 on ubuntu.
6. Enclosing-call overcharge: ruled to stay. It only ever charges more, and own time is at most wall, so it can only fail a resize that is already at or over 16 ms on the wall.
7. Fit-coverage flake: at least 90% of the fits' tasks, or all but one (`fitsDropped: 1`). No soak ever dropped a fit's task (no "(not traced)" in any log). ubuntu drags name as few as 6 or 7 fits (45928080914; 7 and 11 in this round's ubuntu soak), where 90% allowed no drop. macOS has at least 12 and Windows at least 13.

### Unit evidence

- tests/scripts/dragTrace.test.ts: 37 tests. e2e/helpers/dragTrace.ts is 100% covered: 176/176 statements, 127/127 branches, 71/71 functions, 116/116 lines.
- On c0b8626a's scorer, 9 of the 37 fail: the fit share, the fits allowance, the 20 s ceiling, the ceiling by OS, the excused GPU, the charged task, waitedIn, pin and resizes timed.
- 36 unit mutants, every one RED. Besides Round 2's 20, there are R6, R9 and 14 for Round 3: ceiling fixed at 8000, darwin at 8000, `>=` ceiling, traced in place of timed, no drop allowance, max in place of min, allowance of 2, pro-rata hi and lo on extension, no inner hi, no inner lo, no length cap on lo, pro-rata cut hi and lo, GPU credit at `'most'`, task waits at `'least'`.
- `npm run -s typecheck`, the e2e tsc of world-responsive.spec.ts and eslint on the three files are clean. Only responsiveMatrix.test.ts and accountsChooserE2eMock.test.ts name dragTrace or world-responsive in tests/, and both pass (39 tests).

### e2e mutants at f70a6aad (world-responsive -g dragging --repeat-each 2, copies [1])

| Mutant | Windows / ubuntu / macOS | Verdict |
|---|---|---|
| fitblock | 45966920374 / 45966936247 / 45966946982 | RED on all three: the fit's 1000 ms beyond GPU waits (Windows 1550/33, ubuntu 1698/184, macOS 2136/593) and 200 ms thread time (ubuntu "1622/1622 (not traced)"); also Windows 34/38 fits and 27/40 resizes, ubuntu the 2000 ms gap |
| fit600 | 45966958684 / 45966967819 / 45966981642 | RED on all three: the fit's 200 ms thread time (838/663, 998/586, 1148/619), and the 1000 ms beyond GPU waits on Windows and macOS |
| sync | 45966990295 / 45966998787 / 45967010414 | RED on all three: resize 16 ms own and 50 ms wall (144.7, 126.0, 132.9 ms) |
| gpustall (new: about 3000 ms of instanced draws and gl.finish in every third fit's task, after wake()) | 45967019986 / 45967029660 / 45967039411 | RED on all three. Windows: the 2000 ms ceiling (3952 ms), the 1000 ms beyond GPU waits (3000/0: gl.finish on Windows is not traced as a GPU wait) and the fit's thread time. ubuntu: the 2000 ms ceiling (3349 ms), thread time (3349/1265) and the 2000 ms gap (5184 ms). macOS: the loop did not stop near 3 s, as its doubling draws overshot on the software GPU and one fit ran 30763 ms, so the 6000 ms ceiling, the 7000 ms gap and thread time (30763/1384) failed. A true 3 s GPU stall would pass macOS's 6 s ceiling by design. On every OS the stall also broke later steps of the test (the line card, element not found, a page.evaluate TypeError) |

### Soak of all nine e2e/world*.spec.ts at f70a6aad, copies [1, 2]

| Runner | Run | Result | Drags (2) |
|---|---|---|---|
| windows-latest | 45966876027 | 170 passed / 8 skipped, 0 failed, 0 flaky | 40/40 resizes each; 32 and 27 fits named; widest gap 516 and 436 ms; worst resize 4.1 ms; fit task wall max 185 ms |
| ubuntu-24.04 | 45966887155 | attempt 1 failed in job (4, 1) at "Install Playwright browsers" (apt: packages.microsoft.com noble InRelease 403 Forbidden, no test ran); attempt 2 (rerun of the failed job): 174 passed / 4 skipped, 0 failed, 0 flaky | 40/40 each; 7 and 11 fits named; widest gap 288 and 365 ms; worst resize 1.1 ms; fit task wall max 255 ms |
| macos-latest | 45966909209 | 167 passed / 10 skipped, 0 failed, **1 flaky** | 40/40 each; 25 and 25 fits named; widest gap 1412 and 906 ms; worst resize 1.9 ms; fit task wall max 752 ms |

- The macOS flake is world-view test 5, "typing stays quick while a project compiles (p95 keystroke echo < 50 ms)", in job (3, 2). Its first try had p95 55.3 ms over 70 keys, max 110.6 ms. During the compiles the page had 10 long frames (longest 324 ms) and main's timer lateness reached 428 ms, on a 3-core runner. Its retry passed at p95 23.3 ms. The test and the compile/typing path belong to the other agent; this branch does not touch them (the base already has f294a458's sweep pause). The same failure, at p95 54 to 66 ms, appears in earlier soak logs (45812575965, 45893222000, 45928086186, 45937518670). It is the exception stated in Round 2, not cleared by the retry.
- The ubuntu attempt-1 failure was in the runner's apt setup, before any test ran.
- Every drag rule held with a wide margin. The worst fit wall was 752 ms on macOS, against a 6000 ms ceiling.

### Cleanup (Round 3)

- The diag branches are deleted, local and remote: diag/a21r3-fitblock, -fit600, -sync and -gpustall.
- The node_modules junction is removed.
- The worktree and t31/look-a2-1 are kept.

## Round 4 (2026-11-27): 8947038098a93be57f64774433735cff161bf20d

Pushed to batch/look-a2-1 (force, on f70a6aad). Plan note (10) has a new "After the Round 4 reviews (2026-11-27), PENDING SIGN-OFF" block, items (a) to (f).

### The fixes

1. 'least' GPU credit as a true lower bound (Codex). `waitedIn(xs, s, e, 'least', known)` = |U| (the waits' union cut to the span) less the heaviest family of disjoint timed slices (`heaviest`, weighted interval scheduling), each slice weighing min(its thread time, its part of U). The slices are the waits plus `known` (every timed slice on the page's thread, of any category). Codex's case ([0,600] tdur 0, [50,150] tdur 100, [500,800] tdur 70) credits 630, not 700. The proof is in note (10)(a). There is no Set dedupe any more: two slices with the very same bounds overlap, so the family holds one of them (an equivalent mutant, dropped).
2. Nested known CPU slice: a FunctionCall of 150 ms of thread time inside a 1000 ms GPU wait of none credits 850 (f70a6aad: 1000), with or without the task around it.
3. Resize slack undercharge: `within(around, s, e)` takes off a resize's call only the heaviest nested family's thread time outside the resize, plus the resize outside the call. A 17 ms resize with 0.04 ms of work inside it and then 15.98 ms waiting scores 16.02 and fails (f70a6aad: 15.98). So note (10)'s "the enclosing call's overcharge only overcharges" is now true.
4. B/E waits: `paired()` turns ph B/E into complete slices per thread (LIFO, in trace order, stable on ties), with thread time from the two thread clocks. An orphan end is dropped. An unended begin runs to the trace's last instant and is never a GPU credit. A 20 ms resize with an 18 ms B/E wait scores 20 (f70a6aad: 2). Evidence: the drag check now logs the B/E pairs on the page's thread. In 138 drags on three OSes (data runs 45981436930, 45981456610, 45981476460, 45985754504, 45985767956, 45985786689) and in this round's soak, there were none. The waits are X slices on every OS, so the pairing is a fail-closed guard.
5. Drag-wide fit budget: `fitCpuTotal` 200 ms, the thread time of the tasks that hold all the drag's fits, each task once. A fit in no traced task is charged its long task's wall, or 50 ms. 40 fits of 39 ms come to 1567 and fail; in the unit drag, 7 fits pass and 8 fail (202).
   - Data run 1 (45981436930, 45981456610, 45981476460) showed the scorer could not place 5 to 9 fits a drag. The page's coarsened clock put a fit's measure up to 0.17 ms before its task and up to 0.07 ms after it (diag 45983711383, 45983723838, 45983738302), so those fits were charged their long task's wall, up to 4049 ms in a drag whose fits' tasks took about 40.
   - Fix: `FIT_SLACK` = 250 us. Of the qualifying RunTasks, the one holding most of the measure wins, then the shortest. Failing that, the long task's own RunTask.
   - Data run 2 (45985754504, 45985767956, 45985786689; 72 drags, budget off): every fit was traced in every drag. Totals: Windows 18 to 41 ms, ubuntu 14 to 31, macOS 9 to 82. 200 is about 2.5 times the worst.
6. m4-1: `fitCeiling.darwin` 8000 (5204 x 1.54), in note (10)(e).
7. m4-2: a resize twin of the task test (18.5 ms in a call of 10.3 ms of thread time, 10 waited: own 18.5; with 'least' it would be 10.3) kills Opus N13.
8. m4-3: the N10 cap test (a call [0,100] of 30 ms of thread time, a wait [90,200] of none, one [150,160] of 10: 90; the mutant gives 70).

### A data-run failure, named

- Data run 1 macOS (45981476460), job (3, 2), test "dragging the pane divider with a line card open stays smooth", first try of repeat 4.
- Error: "the world: the pane settled (samples: 6658ms same, 11519ms moved, 15548ms moved, moving then: div.lw-toast ... text 32 -> 0 chars; still moving: nothing)".
- Cause: a change toast (changeToast.ts, a world load that changed something, shown for TOAST_MS 3 s) came up and then hid inside the post-drag settle window. The settle saw two moves and ran out of budget, while nothing else was moving.
- Its retry failed only the then-400 fit total (653, 26/29 traced: the slack fault in item 5).
- This toast is a world reload landing during the drag test's settle. It is not from this branch's code. It did not recur in data run 2's 72 drags or in this round's soak.

### Unit evidence

- tests/scripts/dragTrace.test.ts: 44 tests pass. e2e/helpers/dragTrace.ts is 100% covered: 264/264 statements, 179/179 branches, 97/97 functions, 180/180 lines.
- Each of items 1 to 5 has a test that fails on f70a6aad, with the old value in its comment. m4-2 and m4-3 are mutant-killers.
- 87 unit mutants, every one RED, no survivors. 34 are still standing from Rounds 2 and 3; the other Round 3 mutants targeted code that Round 4 replaced. The 53 for Round 4:
  - the heaviest family (5): touching ends conflict, no skip, sum all, Round 3's max-one, no sort;
  - 'least' (3): no known, N10 no part cap, no thread-time cap;
  - the union (3): nested shrinks, no cut, no empty filter;
  - the GPU credits (4): resize no clip, resize no known, task no known, open counted;
  - within (5): any family, whole thread time, no outside part, no floor, Round 2's none-off;
  - the call around (2): no slack, outermost;
  - paired (11): FIFO, no thread, no or one thread clock, open dropped, orphan kept, unstable, no sort, last no dur, unpaired events, wrong thread;
  - the fit task (13): no slack, slack 50 and 300, outermost, no most-overlap, no long-task fallback, no dedupe, none 0, long 0, long start or end only, traced-all, spans-resizes;
  - the fit total (3): `>=`, off, 400;
  - single mutants (4): N13, darwin 6000, verdict without fits, fitsNamed ms end.
  - Dropped as equivalent: the wait/known dedupe.
- The checks are clean: `npm run typecheck`, the e2e tsc of world-responsive.spec.ts, and eslint on the three files. responsiveMatrix.test.ts and accountsChooserE2eMock.test.ts pass.

### e2e mutants at 8947038 (world-responsive -g dragging --repeat-each 2, copies [1])

| Mutant | Windows / ubuntu / macOS | Verdict |
|---|---|---|
| fitblock | 45990143405 / 45990154757 / 45990166474 | RED on all three: the fit's 200 ms thread time, 1000 ms beyond GPU waits, and the fit total (10589, 3979, 8713 ms); ubuntu also the 2000 ms gap |
| fit600 | 45990177305 / 45990189049 / 45990203089 | RED on all three: the fit's thread time (981/590, 840/605, 2481/698), 1000 ms beyond GPU waits, and the fit total (23242, 11992, 18982); Windows also the 2000 ms ceiling |
| sync | 45990212576 / 45990223595 / 45990239454 | RED on all three: resize 16 ms own and 50 ms wall (123.8 to 185.3 ms); fit totals 25 to 58 ms, as no fit changed |
| gpustall | 45990253148 / 45990262821 / 45990273268 | RED on all three: the OS ceiling (10402, 3241, 33992 ms), the gap, task rules and the fit total (ubuntu 1673, macOS 1057); the stall also broke later steps (line card, element not found, page.evaluate TypeError), as in Round 3 |
| manyfits (new: a named fit of 39 ms of CPU in its own task after every resize) | 45990284940 / 45990295061 / 45990313525 | RED on all three, on the fit total alone (1664 80/80, 1541 68/68, 1839 68/68): every fit is short and passes each per-fit rule, so only the new drag-wide budget catches it |

### Soak of all nine e2e/world*.spec.ts at 8947038, copies [1, 2]

| Runner | Run | Result | Drags (2) |
|---|---|---|---|
| windows-latest | 45990086117 | 170 passed / 8 skipped, 0 failed, 0 flaky | 40/40 resizes named each; fits 31/31 and 36/36 traced, fit total 25.4 and 31.1 ms; widest gap 701 and 720 ms; worst fit 253 ms |
| ubuntu-24.04 | 45990108864 | 174 passed / 4 skipped, 0 failed, 0 flaky | 40/40 each; fits 6/6 and 7/7, total 3.6 and 4.9 ms; widest gap 286 and 324 ms; worst fit 211 ms |
| macos-latest | 45990120381 | 168 passed / 10 skipped, 0 failed, 0 flaky | 40/40 each; fits 17/17 and 22/22, total 10.9 and 19.3 ms; widest gap 457 and 1064 ms; worst fit 495 ms |

- No B/E pairs appeared on the page's thread in any soak drag. This round the macOS world-view t5 exception did not appear.

### Cleanup (Round 4)

- The diag branches are deleted, local and remote: a21r4-data, a21r4-fitdiag, a21r4-data2, and the mutants fitblock, fit600, sync, gpustall, manyfits.
- The node_modules junction is removed.
- The worktree and t31/look-a2-1 are kept.

## Round 5 (2026-11-27): 156c25f53e981dc2d0e164490090b40c7dd8662e

Pushed to batch/look-a2-1 (force, on 8947038). Plan note (10) has a new "After the Round 5 reviews (2026-11-27), PENDING SIGN-OFF" block. In every case the trace leaves in doubt, the scorer now charges the most.

### The fixes

1. Fits on a task's edge (Codex, six fits: 7.6 ms charged for 241.6). A fit is charged every RunTask around its measure within FIT_SLACK, through `heldAll`: a nesting forest that charges each task once, and a nested task as the more of its own thread time and its inner tasks' total.
   - A fit whose measure is in doubt is charged more. Its measure is in doubt when the trace dropped it, when another fit claims the same measure, or when two measures lie near it. It is then charged every task around each candidate measure, every task around its projection within 0.75 ms, and its long task's own task.
   - Opus m5-1: the nested fit is charged the outer task, 8.
   - Opus m5-2: the worst skew seen is 0.17 ms, against 0.25 ms of slack.
2. Waits cut to the window scored (Codex: 375 ms of GPU wait excused before the task began, now 0). A long task's waits and GPU credit are cut to the page's task and the trace's. The part of the page's window outside the trace's task is charged whole as thread time (300 ms window, a task of 240 with 20 of thread time: 80).
3. `waitedIn` 'least' always holds the window scored as a slice, with its thread time required (`cpu`), next to every other timed slice on the thread. Codex's two overlapping waits of 100 each in a window of 200 credit 800, not 900.
4. `paired()` pairs B/E only by name, LIFO per thread. An end of another name, a lone end and an unended begin are each a wait to the trace's edge: charged as waiting, never a GPU credit, and logged as `unpaired`. Codex's end of another name scored 4 and 2; it now scores 20.
5. A seeded property test: 2000 traces, nested, overlapping, skewed, with B/E noise. The charge is never under the truth. It found the doubt fits in item 1.

### Data with fitCpuTotal off (diag 1c11e0bf)

- Windows 46006162810, ubuntu 46006172278, macOS 46006182935: 24 drags each, 72 in all. Every drag passed every other rule.
- The fits' thread time in all:

  | OS | Worst | Median |
  |---|---|---|
  | Windows | 42.3 ms | 32.2 ms |
  | ubuntu | 27.5 ms | 18.7 ms |
  | macOS | 64.7 ms | 26.1 ms |

- Every fit was in a task the trace holds, so `fitCpuTotal` stays 200 ms, about 3 times the worst.
- The fits' tasks on the wall were at most 400 ms on Windows, 734 on ubuntu and 2548 on macOS. All are under `fitCeiling` (2000, 2000, 8000).
- Unpaired begins appeared in 14 Windows drags, 3 ubuntu and 2 macOS.
  - Every one was a begin never ended: a task, its frame and its call still open when the trace stopped. They are `ThreadController active`, `RunTask`, `BeginMainFrame`, `FireAnimationFrame` and `FunctionCall`, all at one instant.
  - The trace held no end of another name and no lone end.
  - They are charged as waits to the trace's last instant and broke no rule.

### Unit evidence

- tests/scripts/dragTrace.test.ts: 54 tests pass. e2e/helpers/dragTrace.ts is 100% covered (statements, branches, functions and lines).
- 129 unit mutants, every one RED, none equivalent.
  - On the first pass, with 52 tests, nine survived:
    - resize-gpu no-known and task-gpu no-known;
    - doubt projection-narrow, doubt no-near and doubt long-only-if-none;
    - near tolerance-0.1 and near other-thread;
    - held equal-start-inner-first;
    - taskRuns timed-only.
  - Two new tests and sharper assertions in existing ones kill all nine:
    - "excuses less GPU wait for every slice on the thread that may hold thread time in it, not the window's alone";
    - "charges a fit in doubt the tasks around it to 0.75 ms and around each measure near it, and no other thread puts one in doubt".
  - The second pass has no survivors.
- The checks are clean: `npm run typecheck`, the e2e tsc and eslint on the three files.

### e2e mutants at 156c25f (world-responsive -g dragging --repeat-each 2, copies [1])

| Mutant | Windows / ubuntu / macOS | Verdict |
|---|---|---|
| fitblock | 46009005596 / 46009015295 / 46009025160 | RED on all three: the fit's 200 ms thread time, 1000 ms beyond GPU waits, and the fit total (6118 to 7804, 2575 to 3740, 7163 to 8816 ms). Windows also hit the OS ceiling; ubuntu hit the ceiling and the gap |
| fit600 | 46009037673 / 46009074032 / 46009104354 | RED on all three: the fit's thread time, 1000 ms beyond GPU waits, and the fit total (19996 to 23945, 10256 to 16452, 17776 to 21426 ms). ubuntu also hit the gap; macOS hit the 50 ms resize wall |
| sync | 46009121052 / 46009139357 / 46009158148 | RED on all three: the resize's 16 ms own and 50 ms wall. Fit totals were 21 to 38 ms, as no fit changed |
| gpustall | 46009173618 / 46009190111 / 46009202765, macOS rerun 46022084271 | RED on Windows (the OS ceiling, 1000 ms beyond GPU waits, the gap, the 50 ms resize wall) and on ubuntu (the same rules plus the fit's thread time and the fit total, 1365 and 1465). macOS: in the first run all 4 attempts died before the drag rules, with `page.evaluate: TypeError: Cannot read properties of undefined (reading 'drawn')` in the after-drag read, because the stall broke the page. In the rerun, 1 of 8 attempts reached the rules and was RED: the fit's thread time, 1000 ms beyond GPU waits, the fit total (862, 3/3 traced), the 50 ms resize wall and the 200 ms task rule. The other 7 died with the same TypeError. In Rounds 3 and 4 the stall broke later steps the same way |
| manyfits | 46009219062 / 46009229636 / 46009242875 | RED on all three, on the fit total alone (1661 to 1732 with 74 to 78 fits; 1545 to 1702 with 61 to 68; 1671 to 1775 with 64 to 71; every fit traced) |

### Soak of all nine e2e/world*.spec.ts at 156c25f, copies [1, 2]

| Runner | Run | Result | Drags (2) |
|---|---|---|---|
| windows-latest | 46008967433 | 170 passed / 8 skipped, 0 failed, 0 flaky | 40/40 resizes named and traced in each, clocks 0.00 ms apart. Fits 27/27 and 32/32 traced, fit total 17.0 and 26.2 ms. Widest gap 1137 and 678 ms. Worst fit's task 230 ms |
| ubuntu-24.04 | 46008979484 | 174 passed / 4 skipped, 0 failed, 0 flaky | 40/40 each, 0.00 ms apart. Fits 10/10 and 9/9, total 4.7 and 6.1 ms. Widest gap 287 and 272 ms. Worst fit's task 207 ms |
| macos-latest | 46008994235 | 168 passed / 10 skipped, 0 failed, 0 flaky | 40/40 named in each, 38 and 40 traced, 0.00 ms apart. Fits 23/23 and 26/26, total 18.2 and 21.0 ms. Widest gap 681 and 690 ms. Worst fit's task 450 ms |

- Unpaired events on the page's thread: one Windows drag and one ubuntu drag each had begins left open at the trace's stop instant (`ThreadController active`, plus `ThreadControllerImpl::RunTask` on Windows). The other drags had none. No B/E pairs appeared.

### Cleanup (Round 5)

- The diag branches are deleted on the remote: a21r5-data, and the mutants fitblock, fit600, sync, gpustall and manyfits. None existed locally.
- The node_modules junction stays in place for Round 6, which runs on top. It is removed at the end of Round 6.
- The worktree and t31/look-a2-1 are kept.

## Round 6 (2026-11-27): c665b301e4a5b9ed3c2eb751cd197c34a748e34b

Pushed to batch/look-a2-1 (force). The work is two commits: 566a4e30 (fixes 1-6) and c665b301 (the marker fix below). Plan note (10) has a new "After the Round 6 reviews (2026-11-27), PENDING SIGN-OFF" block, items (a) to (i). The rule: a drag trusts only a trace it can show is whole. Otherwise the drag fails closed, or the span is charged as one the trace does not hold.

### The fixes

1. Lost events. When `Tracing.tracingComplete` reports `dataLossOccurred`, the drag fails (`events lost`).
2. Only fully traced tasks count. A task counts only if it lies wholly inside the page's marker and the trace does not leave it begun or ended alone. Opus m6-2: a fit in a task the trace stopped in, with 10 ms of it inside, is now charged 50, or its long task's score of 60.
3. The aggregate is at least the per-task charge. The fits in a long task are charged at least what that long task scores, and each long task is charged once. Codex: 25 charged where the long task scored 175; it is now 175.
4. The renderer is picked by a nonce marker, not by the resize vote. The e2e names `<marker>:from` (no length) and `<marker>:to` (to the drag's end), with a name made for that drag alone. Each must appear exactly once, both on one thread, starting within 50 us of each other. Otherwise no thread is the page's and the drag fails (`the marker held`). Only work inside the marker counts as traced. Codex's second renderer, which won the vote 10 to 9 (13 charged against 241), is now a named test.
5. Skew. A spread over `FIT_SLACK` / 2 (0.125 ms) puts every fit in doubt. Opus m6-1: Codex's six fits are charged 7.6 at a spread of 0.12 and 241.6 at 0.13.
6. An end with no name closes the innermost open begin on its thread. An end with a different name still fails closed. Codex: 20 became 2.

In addition:
- The property test now runs 4000 seeded traces and adds four kinds: data loss, cuts at both edges, a second renderer, and skew. It asserts the drag is never charged less than the truth unless it fails closed.
- The 220-vs-10 boundary overcharge is documented and stays, as a ruled trade-off (note item (f)). It can fail only the fits' total (200 ms), and the worst soak total is 64.7 ms.
- F5-1 is left as it was.

### Follow-up fix: the marker's start is an async instant (c665b301)

Every CI run at 566a4e30 (18 runs: the soak and the 15 e2e mutants) failed every drag at the marker, with 0 from and 1 to.
- Cause: Chromium 148 and Electron 43 trace a zero-length `performance.measure` as one nestable async instant (`ph: 'n'`), not as a `b`/`e` pair. The scorer read only begins, ends and complete events.
- The probe: a Playwright run on Chromium 148.0.7778.96 traced a zero-length measure as `n` and a 1 us measure as `b`/`e`. Both were traced even when named straight after `Tracing.start` returned, so the trace had not started late.
- The fix: `spansOf` reads an `n` instant as a span of no length. The unit fixture now writes `:from` the way Chromium does, and a new test keeps the `b`/`e` form working too.
- The void runs at 566a4e30, none of which counts: soak 46035270600 / 46035284305 / 46035293742; fitblock 46035304063 / 46035315118 / 46035327613; fit600 46035337233 / 46035347300 / 46035357645; sync 46035369608 / 46035378609 / 46035388649; gpustall 46035398358 / 46035415617 / 46035427856; manyfits 46035437201 / 46035446510 / 46035458117.
- The void macOS soak (46035293742) also failed world-view.spec.ts:249, "5. typing stays quick while a project compiles", with a p95 of 54.4 ms. This is the exception stated since Round 2: another agent's test with the same cause. It did not recur in the c665b301 soak.

### Findings

- The spread is 0.00 ms in every drag on every OS. The e2e reads the page's numbers from the same measures the trace logs (`performance.getEntriesByName`), so the spread cannot see skew between a measure and its task. Only `FIT_SLACK` (0.25 ms; worst skew seen 0.17 ms) holds that skew. A test pins this limit: at a spread of 0.12, the fits are charged 7.6. Note item (c).
- (d) A dropped outer record cannot be detected. A trace that holds an inner slice but not the task around it looks the same as a task that is only that slice. The causes are covered:
  - A buffer overrun sets `dataLossOccurred` and fails the drag.
  - A record cut at the trace's edge crosses the marker's edge, so it falls outside the marker or stays open.
  - Not covered: a mid-trace drop with no loss flagged (none is known) around a fit task under 50 ms. For example, a fit in a 40 ms task of which only a nested 1 ms task is traced is charged 1. Note item (e).
- Generator artifacts. The property test's first runs failed on traces the e2e cannot make, not on the scorer:
  - the page named spans outside its marker (the e2e names only the drag's spans, inside it);
  - resizes under 1 ms apart paired with each other's spans when skewed (the page's resizes are frames apart).
  The generator no longer makes either.

### Unit evidence at c665b301

- 62 tests. dragTrace.ts is covered 100%: 315/315 statements, 227/227 branches, 114/114 functions, 212/212 lines.
- tsc (node, web, test), the e2e tsc and eslint are clean.
- 159 mutants, 158 RED. The one survivor is equivalent: "R6 settled nan-settles". A NaN spread means no resize paired, so no fit has a measure near it (the code says so).
- The first mutant run at 566a4e30 had three other survivors, and each is now a test:
  - a fit whose measure the trace dropped, at its long task's end, charged the task past the window too (80, not 61);
  - the marker's start alone twice;
  - the marker's span alone twice.
- The 4 new mutants for the instant (dropped, unhandled, on another thread, 0.06 ms late) each fail 46 tests or more.

### e2e mutants at c665b301 (world-responsive -g dragging --repeat-each 2, copies [1])

Mutant shas: fitblock 3dada5a4, fit600 b07dbb5e, sync acc60ca0, gpustall 88fc525a, manyfits 73f38973. In every run that reached the drag, the marker held and no events were lost.

| Mutant | Windows / ubuntu / macOS | Verdict |
|---|---|---|
| fitblock | 46099780908 / 46099786849 / 46099794300 | RED on all three: the fit's 200 ms thread time, 1000 ms beyond GPU waits, and the fit total (also the OS ceiling and the gap) |
| fit600 | 46099801268 / 46099807816 / 46099814740 | RED on all three: the fit's thread time, 1000 ms beyond GPU waits, and the fit total (also the 16 ms resize own time and the gap) |
| sync | 46099820671 / 46099826396 / 46099834464 | RED on all three: the resize's 16 ms own time and 50 ms wall |
| gpustall | 46099839778 / 46099848513 / 46099856309, Windows rerun 46106816389 | Windows: RED. In the first run, all 4 tries died on `page.evaluate: TypeError: Cannot read properties of undefined (reading 'drawn')` before the drag rules, as on macOS in Round 5. The rerun reached the rules on 2 drags, both failing: the 50 ms resize wall, the OS ceiling and the gap on both, and 1000 ms beyond GPU waits on one; the marker held and no events were lost. The stall broke later steps again (line card still open, element not found). ubuntu: RED; the drag it reached fired the 50 ms resize wall, the fit's thread time, 1000 ms beyond GPU waits, the OS ceiling, the fit total and the gap (the stall also caused the `drawn` TypeError and "Target page closed" later). macOS: RED, with the rules firing on 2 drags |
| manyfits | 46099863651 / 46099871781 / 46099877131 | RED on all three, on the fit total alone |

### Soak of all nine e2e/world*.spec.ts at c665b301, copies [1, 2]

| Runner | Run | Result | Drags (2) |
|---|---|---|---|
| windows-latest | 46099764314 | 170 passed / 8 skipped, 0 failed, 0 flaky | Marker held, no events lost, 40/40 resizes traced, spread 0.00. Fits 36/36 and 29/29 traced; fit total 32.8 and 24.1 ms. Worst resize 18.0 and 3.1 ms |
| ubuntu-24.04 | 46099769289 | 174 passed / 4 skipped, 0 failed, 0 flaky | The same. Fits 11/11 and 7/7; total 6.5 and 4.2 ms. Worst resize 0.8 and 1.4 ms |
| macos-latest | 46099775359 | 168 passed / 10 skipped, 0 failed, 0 flaky | The same. Fits 19/19 and 20/20; total 9.9 and 21.3 ms. Worst resize 0.4 and 0.5 ms |

- One Windows drag and one ubuntu drag listed begins left open at the trace's stop instant (`ThreadController active`, `ThreadControllerImpl::RunTask`, `ProxyMain::BeginMainFrame`, `FireAnimationFrame`, `FunctionCall`). This is informational: no fit was in them, and both drags passed.

### Cleanup (Round 6)

- The diag branches are deleted on the remote: a21r6-fitblock, -fit600, -sync, -gpustall and -manyfits.
- The node_modules junction is removed from the worktree.
- The worktree and t31/look-a2-1 are kept.

## Round 7 (2026-11-28): e473c6511b7b48615942c3701600e9758c37b8a2

Pushed to batch/look-a2-1 (force), one commit on c665b301.

### The fix (the blocker: a long task ending just before a fit's task was judged as the fit's)

- `holds(t, j)` in ownTimes decides whether long task t holds fit j. When the trace holds the long task (`taskRuns[t]`, the task covering more than half of its window, inside the marker), t is a fit's only if a trace measure of the fit (`near[j]`), or where the trace dropped it, the page's number put on the trace's clock, lies inside that task to `FIT_SLACK` (0.25 ms). The page's 1 ms is kept only for a long task the trace does not hold.
- dragVerdict judges by the trace's tag (`own.taskFit`), not the page's (`input.tasks[i].fit`). The e2e's own 1 ms (world-responsive.spec.ts) is unchanged.
- The e2e logs each drag's `retagged` (long tasks the trace tags otherwise than the page) and `fitSkew` (the worst a fit's measure lies outside every task the trace holds; the recommended measure-to-task distance).
- Residual, stated in note (10) (j): a fit's measure starting within 0.25 ms after the end of a long task the trace holds still tags that task (pinned: 0.2 ms after, tagged; 0.26 ms, not).

### Unit test and mutants

- The named repro: "judges a long task the trace holds by the trace, not the page's 1 ms (Codex Round 7: a 400 ms stall passed as a fit's, 4 / 9; now 400/399 and 400)". RunTask 3000 for 400 ms (4 ms thread) with a 395 ms GPU wait, then a fit measured at 3400.4: tagged [true, false], others' own about 399, failing '400/399' (taskOwn) and '400' (taskWall), retagged [{3000, 400, page: true}]. Also: 0.2 and 0.26 ms after, a dropped measure (start and end edges), and the page's 1 ms on a task the trace does not hold (both edges).
- RED before the fix: with the pre-fix rule (the page's 1 ms for every long task) the repro fails, `expected [ true, true ] to deeply equal [ true, false ]`; GREEN after.
- A second new test pins `fitSkew` (0, 0.17 late, 0.3 early, 0 with no runs).
- dragTrace.test.ts 64/64; dragTrace.ts 100% statements (330), branches (237), functions (121), lines (220). responsiveMatrix and accountsChooserE2eMock 39/39.
- 184 unit mutants (umut8: Round 7's 27 added, umut4's two mutants of the old line 380 replaced by 'R8 page start only' / 'R8 page end only'): 181 RED. Three are equivalent:
  - 'R6 settled nan-settles', as in Round 6 (a NaN spread means no resize paired, `off` is NaN, so every `near` is empty and no fit is `sure` either way).
  - 'fit no-long-run' (`found = around`) and 'R5 doubt long-only-if-none', equivalent since Round 7. When `run = taskRuns[at]` is defined, `holds(at, i)` held through the trace, so a measure x (near[i], or the projection, which exists as taskRuns needs a finite `off`) lies within FIT_SLACK of run. `around` searches each such x with a slack of at least FIT_SLACK, so it already holds run, and the charged set is a Set.
- 'R8 dropped never' first survived as `[] && [...]` (an empty array is truthy, so that mutant was the original). It was rewritten as `[] || [...]` and a test of the dropped measure's end edge added; it is RED.

### e2e mutants (world-responsive.spec.ts -g dragging, repeat 2, copies [1])

| Mutant | Runs (windows / ubuntu / macos) | Result |
|---|---|---|
| stallfit: the settle timer waits on the GPU about 400 ms (render + readPixels) in a task of its own, the fit in the next task | 46111163097 / 46111169751 / 46111179771 | RED on all three: "no task runs over 200 ms of its own" and "no task runs over 350 ms on the wall". The fit came over 1 ms after the stall, so the page did not tag the stall: retagged none |
| stallnear (on stallfit): the fit's measure named 0.4 ms past the stall's end, Round 7's repro, so the page's 1 ms tags the stall a fit's | 46113047374 / 46113052797 / 46113058296 | RED on all three, on the same two non-fit limits (plus "the tasks that hold the drag's fits"). Every drag logs the stalls as retagged (the page: a fit's), e.g. 22662.1+431 ms. Before the fix these stalls were judged by the fit's limits |

### Soak of all nine e2e/world*.spec.ts at e473c651, copies [1, 2]

| Runner | Run | Result | Drags (2) |
|---|---|---|---|
| windows-latest | 46111108327 | 170 passed / 8 skipped, 0 failed, 0 flaky | Marker held, no events lost, 40/40 resizes. Fits 34/34 and 31/31 traced, total 31.7 and 19.2 ms. Retagged none. fitSkew 0.070 and 0.043 ms |
| ubuntu-24.04 | 46111116633 | 174 passed / 4 skipped, 0 failed, 0 flaky | The same. Fits 11/11 and 12/12, total 8.6 and 12.2 ms. Retagged none. fitSkew 0.030 and 0.050 ms |
| macos-latest | 46111124399 | 168 passed / 10 skipped, 0 failed, 0 flaky | The same. Fits 21/21 and 28/28, total 17.1 and 38.4 ms. Retagged none. fitSkew 0.022 and 0.062 ms |

- No real fit task lost its tag: every drag's retagged is none, and the worst skew (0.070 ms) is well inside FIT_SLACK.
- Gates: `npm run typecheck` (node, web, test), the e2e tsc of world-responsive.spec.ts and eslint (max-warnings 0) on the three files are clean.

### Note (10)

- (a) relettered (the long-task floor and the m6-2 text moved from the second "(b)" to (a)); (e) reworded to the scoped evidence (the macOS drops at soak 45933131129 predate reading `dataLossOccurred`; since then, the c665b301 soak and the mutant runs).
- (a) to (i) approved 2026-11-28 (controller); their PENDING SIGN-OFF markers dropped (also in the spec's and the test's comments).
- New (j), the Round 7 rule and its residual: PENDING SIGN-OFF.

### Cleanup (Round 7)

- The diag branches a21r7-stallfit and a21r7-stallnear are deleted on the remote.
- The node_modules junction is removed from the worktree.
- The worktree and t31/look-a2-1 are kept.

## Round 8 (2026-11-28): aa1272a09c11e1bae407e5c9b99253bf9d989558

Rebased onto origin/main 572f6c2c (29 commits replayed cleanly) and force-pushed to batch/look-a2-1.

### The fix (Codex / Opus Round 8: on a drifting clock a dropped fit's projection tagged a stall)

- In ownTimes, `holds(t, j)` now puts the page's number for a fit whose measure the trace dropped on the trace's clock only when the clock is settled (`spread <= FIT_SLACK / 2000`, the resizes agreeing to 0.125 ms): `near[j].length ? near[j] : settled ? [projection] : []`. On a drifting clock no long task the trace holds gets a fit's tag from a projection: fail closed.
- ownTimes returns `withheld`, the long tasks a projection would have tagged a fit's but the unsettled clock kept from it. The e2e's tags line logs it with the spread: "long tasks a drifting clock (spread x ms) kept from a dropped fit n".
- Note (10)(j) gives the residual for a projected measure on a settled clock: 0.25 ms plus the spread, at most 0.375 ms (approved 2026-11-28, controller; no PENDING marker).

### Unit test and mutants

- The named test: "gives a fit the trace dropped no long task on a clock the resizes show drifting (Codex Round 8: spread 0.25, the stall passed as the fit's)". Resize 5 shifted by d, a dropped fit at 3400.15 (0.15 ms after a 400 ms stall). At d = 0.25: taskFit [true, false], withheld 1, it fails '400/399' and '400', retagged the stall. At d = 0, 0.12 and 0.125: [true, true], withheld 0, nothing broken; at d = 0.126: [true, false]. A fit at 3400.4 (withheld 0), the trace's measure present at d = 0.25 ([true, true], withheld 0), and a quiet drag (withheld 0).
- RED before the fix: 'R9 settled ignored' is the pre-fix rule, and it fails the new test.
- dragTrace.test.ts 65/65; dragTrace.ts 100% statements (333), branches (244), functions (123), lines (221) on the rebased tree.
- tsc, the e2e tsc and eslint (max-warnings 0) clean on the rebased tree.
- 192 unit mutants (umut9: umut8 plus R9 settled ignored / settled only / free ignored / settled spread-slack and R9 withheld zero / no free / untagged / tagged too; 'R8 dropped never' and 'R8 dropped always' rewritten for the new line):
- 189 RED. The three survivors are the known equivalents, unchanged from Round 7: 'fit no-long-run' and 'R5 doubt long-only-if-none' (when `taskRuns[at]` is defined, `holds(at, i)` held through a measure, or on a settled clock the projection, within FIT_SLACK of the run; on a drifting clock a dropped measure gives no hold for a task with a run, so `around` already holds the run whenever it is reached), and 'R6 settled nan-settles' (a NaN spread means no resize paired, `off` is NaN, so every `near` is empty and the projection is NaN either way).
  - Every R9 mutant is RED, as are 'R8 dropped never' (`false ? [...]`) and 'R8 dropped always'.

### Soak of the drag spec (world-responsive.spec.ts -g dragging) at aa1272a0, copies [1, 2]

| Runner | Run | Result | Drags (2) |
|---|---|---|---|
| windows-latest | 46123513776 | 2 of 2 passed, 0 failed, 0 flaky | Marker held, 40/40 resizes named. Fits 40/40 and 34/34, total 29.3 and 25.9 ms. Retagged none. Skew 0.053 and 0.036 ms. Spread 0.001 ms, withheld 0 |
| ubuntu-24.04 | 46123553693 | 2 of 2 passed, 0 failed, 0 flaky | The same. Fits 21/21 and 20/20, total 20.2 and 18.9 ms. Retagged none. Skew 0.025 and 0.049 ms. Spread 0.001 ms, withheld 0 |
| macos-latest | 46123584002 | 2 of 2 passed, 0 failed, 0 flaky | The same. Fits 19/19 and 21/21, total 13.4 and 21.1 ms. Retagged none. Skew 0.060 and 0.053 ms. Spread 0.000 ms, withheld 0 |

- Every real clock was settled (spread at most 0.001 ms), so the fail-closed rule withheld nothing.

### Cleanup (Round 8)

- No diag branches this round.
- The node_modules junction is removed from the worktree.
- The worktree and t31/look-a2-1 are kept.

## Round 9 (2026-11-28): 25f664368251af36fed710108d33e933cc3c7fa8

Rebased onto origin/main 5b30f0ff (SHOT d0610c66, GROUPCAP). Force-pushed to batch/look-a2-1.

### The ruling (A2.1 R9: no projection exempts a stall; settled fails closed)

- In ownTimes, `holds(t, j)` is false when the trace holds no measure for fit j (`near[j]` empty). A fit that is dropped or unmatched gives no long task an exemption.
- The page's 1 ms rule (`pageHolds`) is now used only in charging. There it only adds charge, never exempts.
- New return field `withheld` (start, ms, fit, reason 'dropped' | 'unmatched'): the long tasks that the page's rule ties to a fit with no measure, kept from being exempted.
- New return field `unmeasured` ({dropped, unmatched}):
  - 'unmatched' means an unclaimed measure of the same length exists outside the window;
  - otherwise the fit counts as 'dropped'.
- `settled` = `offs.length >= 2 && offs.length === page.length && spread <= FIT_SLACK / 2000`:
  - a resize missing its pair counts as drift;
  - one pair alone never settles.
- The e2e tags line logs the dropped and unmatched counts, the withheld long tasks, and the clock settled or not with its spread.
- Note (10)(j) is rewritten, marked "approved 2026-11-28 (controller, A2.1 R9)".
- New note (k), the resize budget against a runner's stall, is PENDING SIGN-OFF (see "The GROUPCAP flake" below).

### Tests and mutants

- New test: "gives a long task no fit from a fit whose measure the trace dropped or holds outside the window". Codex's cases:
  - (a), (b) and (c) each fail the drag on the stall;
  - (c) with the real measure outside the window is withheld as 'unmatched';
  - a traced, matched fit is still exempted.
- Further cases: taken, other, both, two, inside, outside and quiet.
- The m6-1 test adds four settled cases: drift, apart (0.625), one resize, and two resizes.
- dragTrace.test.ts passes 65 of 65; dragTrace.ts has 100% coverage.
- umut10: 203 mutants, 200 RED. The 3 equivalents:
  - 'fit no-long-run';
  - 'R5 doubt long-only-if-none';
  - 'R6 settled nan-settles' (the spread is finite once offs.length >= 2).

### Rebase onto 5b30f0ff

Conflicts came up at three commits.

- 60fc8034 (threeRenderer.ts and demand.test):
  - kept main's boolean `fitBufferFor`, `armSettle`, the conditional fit and `settleCheck`;
  - the fit is named only when it runs;
  - `setTier` re-arms the settle when one was pending (`owed`), as onRatio does, so the look's check is put off but never dropped. New test in pickFocus: "a tier changed during a drag ...".
  - Both sides' demand tests are kept.
- aa67d543: the software fence is put inside the conditional fit.
- ea3cace: `measureFit` folded into `nameSpan`.

### The rebased soak failed, and the fix (commit 25f66436)

- What failed:
  - The first soak at 75f93ff7 was red on every copy: Windows 46139093053 and macOS 46139135266, the fits' rule "no more than 200 ms of the thread in all".
  - Thread time in the fits' tasks: Windows 906, 741, 776 and 884 ms over 33 to 39 fits; macOS 574 and 376 ms.
- Why:
  - Main's SHOT settle runs `settleCheck` in the same timer task as the fit. That check measures the world again, which costs 10 to 19 ms of the thread (66 to 179 ms with a search).
  - So each fit's task became the check's task too. The fit alone costs under 1 ms (R8: 29.3 ms over 40 fits).
- The fix:
  - `armSettle` fits the buffer in one task, then runs the check in a 0 ms task of its own. The fit's work stays the fit's, and the check is judged by the long-task rules like any other task.
  - The settle stays pending until the check has run: a resize between the two tasks puts it off, a new pixel ratio or tier puts it off again, and a panel's change only re-aims.
- Test: "the settle fits the buffer in one task and checks the look in the next ...". The existing settle tests now advance BUFFER_SETTLE_MS + 1 (HELD_MS).
- Split mutants:
  - RED: inline (the check back in the fit's task), untracked (settleTimer null between the tasks) and nonull (the timer not cleared after the check).
  - Equivalent: nowake. The fit task's wake() leaves a frame pending, and the 0 ms check task runs before it.
- Gates on 25f66436:
  - tsc (typecheck incl. tsconfig.test) and eslint --max-warnings 0 are clean;
  - the world, dragTrace and worldGroup tests pass, 65 files and 1762 tests;
  - threeRenderer.ts has 100% statements, branches, functions and lines.
- The R9 ubuntu-latest run (46139118261) never ran the spec. ubuntu-latest is now 26.04, and Playwright 1.58.2 cannot install chromium there. This soak uses ubuntu-24.04, as R8 did.

### Soak of the drag spec (world-responsive.spec.ts -g dragging) at 25f66436, copies [1, 2]

| Runner | Run | Result | Drags (2) |
|---|---|---|---|
| windows-latest | 46142812664 | 2 of 2 passed, 0 failed, 0 flaky | Fits 34/34 and 34/34, total 30.3 and 37.1 ms. Worst resize wall 11.6 and 10.6 ms, own 1.0 and 0.5. Long tasks max own 167.4 and 166.9 ms (wall 243, 276) |
| ubuntu-24.04 | 46142824685 | 2 of 2 passed, 0 failed, 0 flaky | Fits 26/26 and 23/23, total 24.1 and 21.1 ms. Worst resize wall 1.5 and 3.1 ms. Long tasks max own 100.2 and 127.6 ms |
| macos-latest | 46142830988 | 2 of 2 passed, 0 failed, 0 flaky | Fits 26/26 and 22/22, total 33.6 and 26.8 ms. Worst resize wall 2.3 and 1.7 ms. Long tasks max own 108.0 and 135.7 ms |

- Every drag, all 6:
  - all 40 of 40 resizes were named;
  - 0 fits dropped and 0 unmatched, and no long task withheld;
  - the clock was settled (spread at most 0.001 ms);
  - no long task was retagged.
- Watch item: the settle check's searches are now their own long tasks. On Windows the largest was 167 ms own and 276 ms wall, against taskOwn 200 and taskWall 350. They pass, with 33 ms and 74 ms of room.

### R8 dropped/unmatched counts

- The R8 logs cannot separate the two:
  - "n of n fits in a task the trace holds" counted fits placed by the projection as held;
  - "retagged none" cannot tell a projected tag from a measured one.
- Round 9 logs the exact numbers. Over 8 drags (R9 run 46139093053 and this soak), every count is 0 dropped and 0 unmatched.

### The GROUPCAP flake (46132196302, world-responsive.spec.ts:1470): the machine, not the code

- What resizeWorstMs times: main's `resize()` takes `performance.now()` around `resizeNow`. That is wall time, so it counts the renderer thread being descheduled.
- In the failing run:
  - 23.3 ms in one attempt; the retry measured 8.3 ms;
  - the rerun 46135534740 was clean.
- Evidence from the soak logs: 36 drags and 1440 resizes, kept in note (k).
  - Worst wall: 27.6 ms on macOS (own 1.8) and 15.8 ms on Windows (own 0.7).
  - Median worst: 1.6 ms. Second worst: at most 11.9 ms. Own time: at most 5.6 ms.
  - Main's rule would have failed 1 of the 36 drags.
- This soak: worst wall 11.6 ms, own 1.0 ms.
- A2.1 already replaces main's `resizeWorstMs < 16` with trace own time under 16 ms and wall under 50 ms. This retires the flake, with no median or second-worst rule needed.
- Note (k) is PENDING SIGN-OFF and is included in A2.1.

### Cleanup (Round 9)

- No diag branches.
- The node_modules junction is removed from the worktree.
- The worktree and t31/look-a2-1 are kept.

## Round 10 (2026-11-28): 60b0a84305e9312c4fbf03b638d071ff3b0ba39b

On origin/main 5b30f0ff (unmoved; no rebase). Force-pushed to batch/look-a2-1.

### The rulings (signoff-decisions.md "A2.1 R10") and what carries them out

- R10-1: a fit is its task's only when one task the trace holds whole (to the page clock's grain, `FIT_SLACK` 0.25 ms) holds its measure whole; of nested tasks the outermost (of two with the very same bounds, the first the trace gives). A measure across two tasks' edge is withheld as 'straddles' and tags neither; one in no task as 'untasked'. Logged as `unplaced { straddles, untasked }`.
- R10-2: unchanged. A real fit dropped or unmatched fails the drag.
- R10-3: no page number is put on the thread's clock anywhere, `fitCpu` included. A placed fit is charged the tasks holding it (heldAll), floored by its long task's thread time; a straddling fit every task it may be in; a fit with no task a flat 50 ms.
- R10-4: only the resizes inside the marker pair, each page resize with at most one trace resize, an option claimed twice or a resize with two options being none. The offset is the vote best supported within 0.5 ms; two as well supported 1 ms or more apart give no offset. `settled` is logged only.
- R10-5: the look check's 0 ms task reads `size()`. At a size other than the fitted `shown` (a hidden host is 1 by 1, always other, as a settle is armed only above 1 by 1) it searches nothing and arms the settle again.
- R10-6: the check is a task under the ordinary limits, named `world-look-check` (`LOOK_CHECK_MEASURE`, recorded like `BUFFER_FIT_MEASURE`), its own and wall logged apart by the e2e.

### Tests and mutants

- Codex's Round 10 probes rebuilt by name in `tests/scripts/dragTrace.test.ts` ("Round 10 probes"): adjacent, zero-length instant, late and dropped, projected, markerAlias, plus the looks log and guards (past the grain, the vote's tie, same-bounds tasks, nested tasks, a straddling fit's floor). Each probe red on 25f66436 except late and dropped (green by design, R10-2) and past the grain (a guard).
- `threeRenderer.pickFocus.test.ts`: the host hidden, or resized in width or in height, between the fit's task and the check's: no search, the check owed until the size holds. Red on 25f66436 ("expected 1 to be +0"). `threeRenderer.demand.test.ts`: the check named `LOOK_CHECK_MEASURE`, red on 25f66436.
- Unit tests: tests/renderer/world + dragTrace 1702 passed (64 files). Coverage 100% lines/branches/functions/statements: dragTrace.ts 223/254/134/344, threeRenderer.ts 2128/1087/304/2596, bufferFit.ts 4/0/0/4. tsc node/web/test clean; eslint --max-warnings 0 clean on the changed files.
- Mutants (scratchpad umut11.py): 45, all RED. The first pass left 9 live; 8 were killed by new tests (vote tie window and middle leader, same-bounds order both ways, `in` cut to the outer task, a straddling fit floored by a long task with no run, the looks' FIT_SLACK, the width and height compares alone). The ninth, dropping the hidden clause, was equivalent (a hidden host is always a size other than `shown`), so the clause was removed rather than named.

### Soak at 60b0a843, copies [1, 2]

| OS | drag (world-responsive -g dragging) | world-visual |
|---|---|---|
| windows-latest | 46153250840: 2 of 2 passed, 0 failed, 0 flaky | 46153256764: 15+15 passed, 0 failed, 0 flaky |
| ubuntu-24.04 | 46153262826: 2 of 2 passed, 0 failed, 0 flaky | 46153271826: 15+15 passed, 0 failed, 0 flaky |
| macos-latest | 46153278960: 2 of 2 passed, 0 failed, 0 flaky | 46153297363: 15+15 passed, 0 failed, 0 flaky |

Counts in every drag copy (6 of 6): withheld none; unmeasured 0 dropped, 0 unmatched; unplaced 0 straddling, 0 untasked; every fit in a task the trace holds (35/35, 34/34, 27/27, 29/29, 25/25, 25/25); the clock settled (spread at most 0.001 ms); a fit's measure at most 0.136 ms outside a task.

| OS, copy | fits' thread ms | long tasks max own/wall ms (n) | look checks n, max wall/own, median own ms |
|---|---|---|---|
| windows 1 | 23.7 | 78.5/92 (8) | 19, 92.7/78.5, 9.7 |
| windows 2 | 35.4 | 152.9/217 (33) | 17, 217.8/152.9, 15.6 |
| ubuntu 1 | 28.8 | 151.0/167 (4) | 14, 167.5/150.9, 16.2 |
| ubuntu 2 | 30.1 | 160.1/206 (11) | 17, 206.2/160.0, 17.3 |
| macos 1 | 28.1 | 86.1/93 (1) | 10, 93.6/85.9, 15.1 |
| macos 2 | 23.1 | 84.0/91 (2) | 12, 90.9/84.0, 10.8 |

Every look check lies in a task the trace holds. The worst long task of each copy is a look check (its own matches the long tasks' max), so R10-6's watch item is now measured: up to 160 ms of its own and 218 on the wall, inside the ordinary limits.

### PENDING SIGN-OFF (plan note (10)(j), Round 10)

(a) "holds whole" to `FIT_SLACK`, the outermost task, the first of identical bounds; (b) 'untasked'; (c) the flat 50 ms; (d) `settled` diagnostic only, long-task windows still found on the offset; (e) the property test's skew within `FIT_SLACK`; (f) the vote rule (0.5 ms support, leaders 1 ms or more apart give none, so one page resize against many alike gives no clock); (g) the unit tests' uneven quiet() spacing; the look check named unconditionally; a hidden host re-arming the settle every 150 ms until the observer reports.

### Cleanup (Round 10)

- No diag branches.
- The node_modules junction is removed from the worktree.
- The worktree and t31/look-a2-1 are kept.

## Round 11 (2026-11-28): a03b18870137d4aa21e456d7d98321efe7819b9b

On origin/main 5b30f0ff (unmoved; no rebase). Force-pushed to batch/look-a2-1.

### The rulings (signoff-decisions.md "A2.1 R11") and what carries them out

- R11-1: each fit's and look check's measure is recorded into the trace as User Timing (`blink.user_timing` in the trace's categories), so the page's spans share the trace clock. A span is found by name (`pageMeasure(marker, kind, k)`): named once, on the page's main thread, inside the marker, and of the page's length to SLACK; otherwise 'dropped' (not named) or 'unmatched' (named otherwise, or named twice). The clock-offset vote and its tie rules are deleted. Evidence first: the R10 soaks 46153250840 (windows), 46153262826 (ubuntu) and 46153278960 (macos) carried User Timing events in the trace on all three OSes.
- R11-2: a fit exempts only its measured duration. The task holding it is charged its wall and own time less (fit wall - FIT_SLACK) for each fit it holds, and the remainder is held to note (k)'s resize bound (16 ms own, 50 ms wall). The fit's own duration goes to the fit budget (thread time per fit and `fitCpuTotal`). Logged per task as "wall/own less X of n = remainder".
- R11-3: a dropped, unmatched, straddling or untasked fit fails the drag, with its diagnostics. The flat 50 ms charge ((10)(j)(c)) is withdrawn; note (10)(j) updated.
- R11-4: the fit timer reads the host's current size and visibility when it fires. Hidden (at most 1 by 1, or visibility hidden; display none lays the host out at 0 by 0, so it is read from the size) or at a size other than the one it was armed for: no fit, the settle is armed again. The look check's task, `reframe`'s recheck and `resizeNow`'s held check use the same `hidden()`, so a visibility:hidden host (WorldView.tsx:1311) is never searched.

### Tests and mutants

- Codex's Round 11 probes (round11.test.ts, settle-updated.test.ts) rebuilt by name, red first on 60b0a843: in `tests/scripts/dragTrace.test.ts` ("Round 11 probes") a fit whose own task is missing placed in the stall before it with the stall failing on its remainder (the GPU-stall inheritance case), 16.1 ms scored 15.9, a wide straddle failing as untasked, adjacent, zero-length, late and dropped, markerAlias, and a span named twice being unmatched; in `threeRenderer.pickFocus.test.ts` the fit timer at 0 by 0, 430 by 600 and 440 by 500 re-arming, a visibility:hidden host between the fit's task and the check's, and a pane shown again or a panel change on a hidden (visibility, 1 by 1, 440 by 1, 1 by 600) host only re-aiming.
- Unit tests: tests/renderer/world + dragTrace 1714 passed (64 files). Coverage 100% lines/branches/functions/statements: dragTrace.ts 219/220/128/329, threeRenderer.ts 2133/1100/305/2602. tsc node/web/test clean; eslint --max-warnings 0 clean on the changed files.
- Mutants (scratchpad umut12.py): 47; 46 RED, 1 named equivalent. 'taskFit any held' (`fitRuns.includes(r)` to "any placed fit's held includes r"): taskRuns picks, by most overlap then the longest, a run that is always the outer one among the runs holding a placed fit (the outer holds the inner, so its overlap and length are at least as large; the same bounds tie in stable order, matching place's first-in-all), and held is set only for placed fits. The display-none clause of `hidden()` was equivalent (display none is 0 by 0 in a browser) and was removed rather than named, as in R10.

### Soak at a03b1887, copies [1, 2]

| OS | drag (world-responsive -g dragging) | world-visual |
|---|---|---|
| windows-latest | 46173600360: copy 2 passed; copy 1 FLAKY (first attempt failed, retry passed) | 46173623069: 15+15 passed, 0 failed, 0 flaky |
| ubuntu-24.04 | 46173642605: 2 of 2 passed, 0 failed, 0 flaky | 46173655428: 15+15 passed, 0 failed, 0 flaky |
| macos-latest | 46173667040: 2 of 2 passed, 0 failed, 0 flaky | 46173691198: 15+15 passed, 0 failed, 0 flaky |

Counts in every drag attempt (7 of 7, the flaky one's two included): recorded resizes, long tasks and fits all found by name (40/40 resizes; fits 38/38, 32/32, 30/30, 20/20, 14/14, 22/22, 22/22); 0 dropped, 0 unmatched, 0 straddling, 0 untasked; no trace events lost; the marker held once; a fit's measure at most 0.045 ms outside its task.

| OS, copy | recorded (resizes, long tasks, fits) | fits' thread ms (max one) | long tasks max own/wall ms (n) | remainder after fits, worst wall/own ms (tasks) | look checks n, max wall/own, median own ms |
|---|---|---|---|---|---|
| windows 1, attempt 1 (failed) | 40, 50, 32 | 31.9 (2.03) | 204.1/299 (23) | 5.4/0.6 (33) | 32, 299.7/204.1, 17.2 |
| windows 1, retry | 40, 51, 30 | 31.4 (3.34) | 144.5/223 (27) | 4.7/2.5 (31) | 30, 223.7/144.5, 17.1 |
| windows 2 | 40, 53, 38 | 33.2 (2.46) | 98.8/122 (25) | 3.7/1.9 (39) | 38, 122.1/98.7, 11.8 |
| ubuntu 1 | 40, 27, 20 | 18.3 (1.52) | 125.9/146 (7) | 0.6/0.6 (21) | 20, 146.0/125.9, 14.5 |
| ubuntu 2 | 40, 16, 14 | 10.8 (1.56) | 88.3/96 (3) | 0.5/0.5 (15) | 14, 95.9/88.3, 12.2 |
| macos 1 | 40, 26, 22 | 31.0 (4.47) | 127.5/148 (4) | 2.0/2.0 (23) | 13, 148.1/127.5, 13.6 |
| macos 2 | 40, 25, 22 | 24.8 (3.18) | 137.4/143 (3) | 0.9/0.7 (23) | 17, 143.6/137.4, 14.2 |

The remainder after the fits is at most 5.4 ms on the wall and 2.5 ms of its own anywhere, against 50 and 16: the tasks that hold a fit do nothing else of note. Fit walls run to 405 ms (windows), 417 ms (ubuntu) and 1777 ms (macos), nearly all GPU wait, inside their limits.

### The flake: the look check's search over 200 ms of its own (R9 watch item tripped)

Windows copy 1's first attempt failed one rule only: "no task runs over 200 ms of its own, the fit's left out", with one task at 299/204.1. That task is a look check (`world-look-check`, its own 204.1, the 18th of 32; the others' median 17.2 ms): the line close-up's search after the size held, not a fit and not a fit's remainder. R11 did not change the search. R10 had already measured it at up to 160 ms of its own (ubuntu 2) and 152.9 (windows 2); this round 204.1 and 144.5 on Windows, 125.9 to 137.4 elsewhere. Signoff-decisions "A2.1 R9 settle split" ruled this a watch item: "if a soak exceeds either budget, make the search cheaper (spread it over frames). Never raise the budget for it." It is now exceeded, so the drag soak is not 0 flaky. Not done in this round (it changes how the close-up is found, beyond R11's four rulings); raised to main for the go-ahead.

### PENDING SIGN-OFF (plan notes, Round 11)

(h), (i), (l) and (m) as carried from earlier rounds; (n) the look check skipped on a hidden host as the settle is, display none read from the host's size and only visibility from its style; (o) a span named twice is unmatched even when both are of the page's length. Note (10)(j) updated for R11-3 ((c) withdrawn).

### Cleanup (Round 11)

- No diag branches.
- The node_modules junction is removed from the worktree.
- The worktree and t31/look-a2-1 are kept.

## Round 11b (2026-11-28): 998e74a853f44f0e34785c1066e2b6f232e5c916

On origin/main 5b30f0ff (unmoved; no rebase). Force-pushed to batch/look-a2-1. This commit sits on the round's first cut, 95e0dd26 (pushed earlier in Round 11b), and the two together are R11b.

### B5: the bounds pre-filter, measured first

A bounds rejection before each probe ray's full occlusion test (the ray's distance to each pickable's ball against its radius) was measured on the B2 corpus: it applied to 5 of 7,922 raycasts and the searches ran slower with it (the raycaster already culls by each object's bounding sphere). It is not shipped. Slicing carries the budget by design, as ruled.

### B1 to B3: the design

- The search and the kept look's check are one generator run (`lineLook`: the check, then, if it fails, `lineSearch`). A slice (`sliceOf`) steps it until LOOK_SLICE_MS (8 ms) of the thread have passed, then waits for the next animation frame and runs the next slice in a task of its own (`nextSlice`: requestAnimationFrame, then setTimeout 0), so the frame is drawn first and the slice is not in its task. The first slice runs in the check's own task, its time counted from the check's start.
- The grain: no step holds more than one raycast. `endsHidden` yields between probe rays (its scout camera aimed again after each yield); measuring the world is two steps in the check and in the search (`scene.updateMatrixWorld`, yield, `takePickBalls`, yield); the search's balls round the lines are a step; each look's cheap tests (insideAny, clearOf, inSight) end in a yield.
- The camera keeps its look while a run is pending (lineShot returns `rig.heading()`, so a glide to it changes nothing). A resize, a panel change, a hidden host, a new framing or layout, dispose and a new check drop the run (`dropLook`: `lookGen++`, `looking = null`); each slice checks the generation it was queued for before stepping, so a dropped run is never stepped again and never moves the camera; what dropped it starts a fresh check under the existing settle rules. A host hidden with no resize (visibility hidden) drops the run and arms the settle afresh.
- An open tower's floors moving since the run began (`floorsMoved`) start the run over from its first step (`looking.start()`): the check again when a look was kept, the search otherwise, on the world as it then stands, as the one-shot search measures the world when it runs.
- A kept look that holds lands re-aimed with `held: true` and is not kept again (keepLine), so the cache keeps the look as first searched; a run that ends lands once (`landed`), through `rig.refit()`.
- A new framing or layout still searches in one go (the rig needs its shot at once); it is not a check.

### The diag: why the B4 own rule broke at 95e0dd26 (diag/look-a2-1-steps, 18887cd9)

The soaks at 95e0dd26 failed the new ~50 ms own rule twice: Windows drag copy 3 (51.8 ms own) and macOS drag copy 2 (90.1 ms own). The diag build named each step's time. The measurement was right; the search was sliced at too coarse a grain, with three parts that could not be divided:

- `endsHidden` ran all of a look's probe rays in one step: 30 to 40 ms own, up to 155 ms wall.
- `keptLookHolds` (the kept look's check) ran whole and synchronously in the settle's task: up to 68 ms on macOS.
- Measuring the world (matrices and pick balls, in the check and in the search) took up to 28 and 24 ms in one step.

The fix is the grain above: a probe ray at most a step, the check sliced as the first steps of the same run, and measuring split into its two parts.

### B2: the property test

`tests/renderer/world/threeRenderer.lookSlices.test.ts`: 240 seeded worlds and sizes (8 parts of 30). Each world is searched sliced and in one go; the test compares the exact sequence of probe rays (origin, direction, first hit) and the resulting camera to 9 digits (OrbitControls round-trips the camera offset through spherical coordinates each frame, which can change the last bit, so the camera is compared to 9 digits and the rays exactly). Per part: the most slices a search took 31 to 72, the most rays in one search 10 to 42, held looks 39 to 86, held looks spread over several slices 5 to 17.

### Tests

- `threeRenderer.pickFocus.test.ts` (76 tests): rays by task (each probe ray a task of its own when it uses the slice's time); steps by task (`stepsByTask`: M for the scene's matrices, B for the pick bounds, S for the search's balls, R for a ray): the check failing behind a tower is M, B, then the search's M, B, SR, R; a held look is M, B, R, R with nothing searched; sliced at no time, each step a slice, with the search's six rejected looks each a step; a held look lands as first kept (a card grown then shortened lands where the shorter card alone does), in the check's own task and in a slice; a kept look checked while a tower's floors rise is checked over from its first step and holds with nothing searched; a search under way restarted by floors rising lands once they stand; a new check, a resize and a hidden host while a search is under way drop it, and a single search runs after.
- B4 trace rule: `DRAG_LIMITS.lookOwn = 50` in `e2e/helpers/dragTrace.ts` (each world-look-check task at most 50 ms own); the 200/350 budgets are unchanged.
- Units: world suite and dragTrace 1594/1594; the full run 32917 passed, 6 failed, all in tests/electron codeIngest, gitSafetyHarness and worldScenarios (real git: 30 s timeouts and an EBUSY rmdir under the full run's load), none touching a changed file; those three files alone pass, 73 passed, 1 skipped. Coverage of changed lines: 100% lines and branches on every line changed since R11 (a03b1887): threeRenderer.ts 183, dragTrace.ts 14, bufferFit.ts 9, cameraRig.ts 7; the four files whole 100% statements, branches, functions and lines. tsc node/web/test clean; eslint --max-warnings 0 clean on the changed files.

### Mutants

22 mutants of threeRenderer.ts, run against pickFocus and lookSlices: 17 killed, 5 equivalent.

- Killed: ray-yield-gone, two-rays-first, no-break, check-ends-1, check-skipped, start-search-only, unclear-kept-checked, kept-never-checked, search-ray-yield-skipped-near, no-yield-ever-first-ray-yields, check-yield1-gone, check-yield2-gone, search-yield-gone, search-yield2-gone, no-restart, restart-search-only, first-slice-least1.
- Equivalent:
  - no-reaim (the scout not aimed again after a yield): the scout camera is private to endsHidden and only one run is ever live (every trigger drops the pending run), so nothing moves it between steps.
  - near-every-ray (the pickables toward an end found again for each ray): a pure recompute from the same inputs.
  - held-dropped, slice-land-keepline, first-land-keepline (a held look kept again through keepLine): keeping a held look stores the same direction, target and stretch; it would differ only where the 420 maxDistance clamp bites, which no probe reached (maxDistance grows with the overview, max(420, overview x 1.6)). A probe over three resize sequences (up to 7 resizes) gave bit-identical cameras with and without the mutant.

### Soaks at 998e74a8

All six green: 0 failed, 0 flaky, 0 retries.

| OS | drag [1,2,3,4] | world-visual [1,2] | worst look-check own (its wall) | worst look-check wall (its own) |
|---|---|---|---|---|
| windows-latest | 46224027026: 1/1/1/1 passed | 46224045388: 15/15 passed | 14.1 ms (20.2) | 114.1 ms (7.4) |
| ubuntu-24.04 | 46224058426: 1/1/1/1 passed | 46224071171: 15/15 passed | 12.0 ms (12.9) | 15.7 ms (9.7) |
| macos-latest | 46224085573: 1/1/1/1 passed | 46224101198: 15/15 passed | 16.4 ms (21.2) | 21.2 ms (16.4) |

Medians of own 7.1 to 9.3 ms; no look-check task over 25 ms own on any copy (at 95e0dd26: 51.8 on Windows, 90.1 on macOS). The 114.1 ms wall on Windows copy 4 is 7.4 ms own, the runner taking the CPU from the page (note (10)).

### PENDING SIGN-OFF (Round 11b)

- (p) A held look is not kept again: the cache keeps the look as first searched, and the next re-aim starts from it.
- (q) The property test compares the camera to 9 digits, not bit for bit (OrbitControls' spherical round trip), and the probe rays exactly.
- (r) A new framing or layout still searches in one go (not sliced): it is not a look check, and the rig needs its shot at once.
- (h), (i), (l), (m), (n) and (o) as carried from earlier rounds.

### Cleanup (Round 11b)

- The diag branch diag/look-a2-1-steps is deleted from the remote.
- The node_modules junction is removed from the worktree.
- The worktree and t31/look-a2-1 are kept.

## Round 12 (2026-11-28): f1e81a00

Fixes Codex Round 12.

- A floor rise from an edit moves the pose (`movePose`), so a search under way begins again on the world as it then stands.
- `stopFlight` drops the search (`dropLook`): the camera has one owner.
- A held look lands unkept (keepLine is not called for it), so the cache keeps the look as first searched.
- A new framing searches in its own task only up to LOOK_SHOT_MS (16 ms) and flies at once to the best look found so far; the rest of its search goes on as sliced steps of the same generator, and the flight is re-aimed to the look it lands on.
- A step's work is capped in units (the first cut of LOOK_UNITS, finished in Round 13).

## Round 13 (2026-11-28): aca0bb5e

Commits adf4293d, 74872dd5, 1d8e5fb1, aca0bb5e (Codex R13 and the lead's R13 rulings).

- adf4293d: a step spends at most LOOK_UNITS (16000) units, about 1 to 2.6 ms on the 30-floor 1002-building fixture; the world is measured once per pose (matrices, pick bounds, the lines' balls) and the measure is shared (`measured()`).
- 74872dd5: code that cannot run is gone. A slice is queued only for the search under way, so the slice's generation counter goes; a kept look's check is always paused by a settle.
- 1d8e5fb1: tests tightened where mutants showed them loose: a cap of one unit does one piece of work per step and pays for it; an open building drawn again rises from its base.
- aca0bb5e: a search waits for the size to hold and then goes on, pinned by tests: a framing asked for during a drag searches nothing until the settle and then lands; a paused search queues nothing but the settle.
- The lead cancelled the R13 gate runs (mutants, suite, coverage), to be run once at the R14 head.

## Round 14 (2026-11-29): 0fad98ce

Commits 5577d603 and 0fad98ce (Codex R14, Opus R13-1 to R13-5).

- A search is of one view as it is of one pose: `onePose` begins it again on a pose change or a view change (`viewKey`: the size and the free area), the world's measure kept, so a resize that held or a panel's change lands a look fitted to the view it lands in (Codex R14 High, Opus R13-1).
- A kept look's check is a check from the start (`state.held` set before its first step), so a check queued before its first step is dropped and checked afresh by a resize's settle (Codex R14 Medium).
- A ray's hits are sorted by `sortSteps`, a stable natural merge sort charged a unit per hit looked at or moved and spread over steps (Codex R14 Medium, Opus R13-5).
- After every yield in the sort and the pick, `again` aims the scout camera and the shared ray again, so a click picked between two steps cannot leave the probe judging a hit on its ray (Codex R14 Medium, Opus R13-2).
- R13-3: the r13 held-look test also runs under reduced motion. R13-4: a comment says why nothing calls `.return()` on a search.
- 0fad98ce removed the start closure's re-aim of the kept look; Opus R14-1 showed this was not a no-op, and Round 15 restores it.
- Red/green probe on david-linux (before the lead moved red/green to Actions): red b0660b1b 138 passed, 8 failed; green 0fad98ce 146 passed. No gate runs were dispatched at 0fad98ce: the API quota ran out at 01:29 UTC and the lead superseded the head with Round 15.

## Round 15 (2026-11-30)

### CI-1 46483029173 at 3830ba50: a test race in settled(), not the renderer

- Failure: job 142081034005, e2e-full (5), `e2e/world-responsive.spec.ts:1151` "the canvas is painted, never blank or white, at 3840x2160 and 5120x2880". It failed at 5120x2880 on the attempt ("the framing's rest from frame 540 ended at frame 550: held off by flight") and on retry #1 (533 ended at 543).
- Cause: setViewport waited only for `sizeNow`, which reads `innerWidth`/`innerHeight`. Those follow the CDP override at once. The renderer hears of the size only from its ResizeObserver, at the page's next rendering step, which a 5K frame drawn in software holds off for about 400 ms. settled() then read the rest from before the resize. The 5120 rest was frame 540, the same frame as the rests read before setViewport (at the start, and at 3840, a no-op because the test before leaves the window at 3840); on the retry it was 533 both times. The resize then landed during the still check, and `rig.resized()` re-aimed the framing with a glide, which is a flight by design, so the rest ended.
- At e26dfe1e (CI-1 46460066196, job 141996649770) the observer fired before the first read: the rest came "after 4083 ms more, frame 593", after the 150 ms settle and the glide. That pass was luck. main had no src, e2e or tests change in between (only ci commits), and the src diff from e26dfe1e to 3830ba50 is only halt's finally and the dropped enableDamping check. The race was in the Round 15 rest check of settled() (03763601).
- Fix (test only, the lead's conditions):
  - After `sizeNow`, `emulate()` waits for a real readout: the canvas's CSS size, which resizeNow sets to the host's size (`viewTaken`). The observer wakes the loop before that, which ends the old rest. A pixel ratio change at the same CSS size has no readout on the page (the buffer is cut to the tier's pixel budget), so only that case waits for two animation frame callbacks: a rendering step reports media query changes (onRatio) before them.
  - Guard: setViewport leaves a mark on the map's probe with the frames drawn before the change. settled() takes it off and fails unless the rest's frame is newer: "the rest read at <size> is from frame N, drawn before the size change ... a stale rest". The mark rides on the probe, so a map opened again since (a new renderer, counting frames from 0) carries none.
  - Sabotage: the wait removed, `-g "painted"` at 5120; it must fail with the new message.
- The R15 proof runs at 3830ba50 that do not run e2e stand, since this change is test-only. The e2e runs are repeated at the new head.
