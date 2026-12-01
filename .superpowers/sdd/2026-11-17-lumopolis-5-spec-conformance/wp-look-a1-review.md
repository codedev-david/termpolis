# WP-LOOK A1 review (Tasks 0, 1, 2): independent Opus reviewer

- Branch: `origin/batch/look-a1` at fcbd124c (12 commits, 5d2666e3..fcbd124c), based on main 4fc14744.
- Diff reviewed: `git diff 4fc14744...fcbd124c`, in a worktree at fcbd124c.
- Date: 2026-11-25.

## Verdict: NEEDS FIXES

There are no Critical findings. The code is sound:
- The 4K fix (pixel budget per tier, theme background, first-frame watchdog) is correct and fully unit-tested.
- The sampler and the frame-rate setting are correct.
- The rebase kept WP4b's behaviour.
- Coverage is 100% on every changed source file, and every required mutation that changes behaviour turns a test red.

There are two Important findings, both in Task 2's CI guard:
1. The spec's 3 s software first frame is now enforced nowhere.
2. The ratio guard that replaced it cannot catch a uniform 2x first-frame regression.

The plan's deviation note says Task 20 times the 3 s target. It does not.

## Checks run

| Check | Result |
|---|---|
| Whole unit suite (fcbd124c) | Test Files 4 failed, 1131 passed, 7 skipped (1142). Tests 9 failed, 32414 passed, 72 skipped. No Errors line. |
| The 4 red files, each run alone | codeIngest 27/27; worldGitHttps 6 passed, 3 skipped; gitSafetyHarness 32 passed, 1 skipped; accountsChooserE2eMock 35/35. All 4 are real-git or PTY load timeouts in files the diff does not touch (worldGitHttps covers `src/main/world`, but only ipc.ts and worldSettings.ts changed there, to add `showFrameRate`). gitSafetyHarness is not on the brief's known list, but it is the same class: real git under a 1000 s parallel run. |
| `typecheck:node`, `typecheck:web`, `typecheck:test` | all exit 0 |
| eslint on the 33 changed .ts/.tsx files | 0 errors, 3 warnings. All 3 were already on main: `ShellType` unused in preload/index.ts:5, and two useless escapes in worldIpc.test.ts:563. |
| Coverage of the 11 changed source files (ipc, worldSettings, LumopolisSettings, WorldView, worldOpen, createWorldViewer, frameSampler, threeRenderer, tierBudget, world-export boot and controls), run with the world, worldExport, LumopolisSettings and worldSettings/worldIpc tests | 100% statements (5083), branches (2742), functions (804) and lines (3952). 1641 tests passed. |
| Soaks at fcbd124c (checkout logs confirm fcbd124c, although `headSha` shows main's workflow) | Linux 45733783131, Windows 45733794878 and macOS 45733807004: all green, 0 flaky, 0 retries. The ratios and first frames match the report. |

### Mutations (each reverted with `git checkout --`)

| # | Mutation | Result |
|---|---|---|
| M1a | tierPixelRatio: no `pixelBudgetRatio` (tier factor alone) | RED, 4 tests (tierBudget) |
| M1b | tierPixelRatio: no bloom-rounding `while` step | RED, 1 test |
| M1c | tierPixelRatio: software budget ignored | RED, 2 tests |
| M1d | High budget 3840x2160 changed to 5120x2880 | RED, 4 tests |
| M2a | viewer dispose: no `clearTimeout(watch)` | RED, 2 tests ("dispose ... leaves no timer", "nor after dispose") |
| M2b | WorldView: `__worldPerf` not deleted on cleanup | RED ("__worldPerf exists only with the probe flag") |
| M2c | WorldView: readout `clearInterval` dropped | All 152 tests pass, but 38 unhandled errors make the run red. No test asserts that the timer stops (Minor 7). |
| M3a | load(): watchdog armed after the status-only return | Survives. It is an equivalent mutant: the status-only path needs `doc !== null`, so an earlier load already armed the watchdog. |
| M3b | load(): watchdog armed before `if (disposed) return` | Survives. Also equivalent: dispose sets `r3 = null`, so the `r3 &&` guard never arms. |
| M3c | load(): re-arms on every load | RED ("A later load does not arm it again") |
| M3d | load(): never arms | RED, 3 watchdog tests |
| M4a | frame-rate row: revert is a no-op | RED ("puts the old value back ... when the write is refused or fails") |
| M4b | frame-rate row: ignores the value main stored | RED |
| M4c | frame-rate row: fails under another row's name | RED |
| M5a/b | no `--world-bg` on setTheme / no canvas background | RED |
| M5c | no `fitShrunk()` at build | RED, 2 tests |

Rebase: WP4b's status-only restyle (`load()` early return, with no pulse and no toast) and the failed-settings rollback rows (labelling, speak, CI) are intact, and their tests pass. The watchdog arm placed before the status-only return is harmless (M3a).

## Important

### I1. The spec's "first frame ≤ 3 s in software" is now enforced nowhere, and the deviation note says it is
- **Where:**
  - `e2e/world-perf.spec.ts:241-246`. In software only `ms < 15_000` (the watchdog) and `ratio <= 2.7` are asserted.
  - The plan deviation at `docs/superpowers/plans/2026-11-24-wp-look-holotable.md:232` says the 3 s target is "timed by Task 20".
  - Look spec §5.2 (spec :205).
- **Failure scenario:**
  - Task 20's release bar (plan :769-773) is High p95, Low p95, a 400 ms iGPU first frame and "the software floor from Task 2". The software floor is the frame-time p95, not the first frame.
  - Task 20 also runs "with the GPU on" (plan :763).
  - So a change that takes the software first frame from 0.4 s to 8 s on every system passes CI (it is under the 15 s watchdog, and the ratio holds if the warm-up slows too) and passes the release bar. The spec target is silently dropped.
  - The deviation's reason ("swings from 0.5 s to 5.7 s on one commit (macOS)") is true of macOS only. In these soaks Windows' worst first frame was about 0.69 s and Linux's about 2.4 s after the warm-up.
- **Fix:**
  - Assert an absolute per-system bound beside the ratio: Windows ≤ 3000 ms (the spec target, more than 4x margin); Linux at the worst seen × 1.3 (about 3.1 s, which is the 3 s target in practice). Keep macOS reported only, as for the floor.
  - Also add "first frame ≤ 3 s in software at the budget" to Task 20's release bar, timed with the GPU off (`--use-angle=swiftshader`) on the iGPU laptop, or record it plainly in the spec as unverified.
  - Correct the deviation sentence either way.

### I2. The ratio guard cannot catch a uniform 2x first-frame regression, and only sometimes catches a size-proportional one
- **Where:** `e2e/world-perf.spec.ts:65` (`FIRST_FRAME_RATIO = 2.7`), :126 (the denominator is the warm-up world's first frame in the same launch) and :246.
- **Failure scenario:**
  - The brief asks whether a 2x first-frame regression would fail a test. In most cases it would not.
  - A regression that costs the same factor for every world (shader compile twice, a second scene build, an extra full-buffer pass before the first present) also slows the warm-up world, so the ratio does not move.
  - A cost that grows with the world's size does move the ratio, but the observed ratios are 0.44-0.64 on Windows, so 2x gives at most 1.28, well under 2.7. On Linux (0.82-2.04) and macOS (0.95-1.73) it fails only on some copies.
  - The other bound, 15 s, is 8-40x above the observed first frames. On CI the first frame is effectively unguarded.
- **Fix (any one, ideally with I1's absolute bounds):**
  - Time the measured world against a second, warm open of the warm-up world (the shader and pipeline caches are then warm on both sides, so the ratio measures the world's own build and draw cost).
  - Or assert per-system absolute bounds (I1) and keep the ratio only as a size-scaling check with a per-system ratio (Windows about 0.64 × 1.3 = 0.85, not 2.7).

## Minor

1. **The flight-ease union is weaker than the test it replaced.** `e2e/world-visual.spec.ts:1100-1127`, commit 08d9cd19.
   - The test now unions the points of up to 4 flights. A flight bug that snaps to t=1 after one or two frames on every runner passes, given enough flights. The old test needed 4 distinct points in one flight.
   - The ease-in check (:1117) and the ease-out check (:1118) are vacuous when no point falls in (0.05, 0.45) or (0.55, 0.95).
   - The ease itself is pinned by `tests/renderer/world/cameraRig.test.ts`, so this is a residual e2e gap.
   - Fix: require at least one point in each window, and on a hardware runner (`!software`) require 4 distinct points in a single flight.

2. **The readout reads the full `drawn()` every 500 ms, even while the pane is hidden.** `src/renderer/src/components/World/WorldView.tsx` (the readout effect after :697; `rateShown` is not gated on `shown` or `covered`).
   - Each read runs `motionState()` (every node and floor, with DOM `textContent` reads) and sorts the 600-gap ring.
   - It runs while the window is hidden, or covered by the home or a loading screen, where the loop is paused (:687). The line then shows stale numbers.
   - Fix: gate `rateShown` on `shown && !covered`, and read a light `perf()` accessor instead of `drawn()`.

3. **The sampler's `win` fills and then shifts each frame.** `src/renderer/src/world/engine/frameSampler.ts:58-59`.
   - `window()` has no production caller (only `add`, `skip` and `stats` are used, at threeRenderer.ts:855, :2881 and :3189). After 6000 counted frames, every frame does an O(6000) `Array.shift`. That is small but needless work on the hot path.
   - Fix: keep `win` only while a window is open, or make it a ring.

4. **`presented` is counted when `render()` returns, not on a real present.** `src/renderer/src/world/engine/threeRenderer.ts:3055`.
   - A GPU that accepts the calls but never shows a frame (the original white-canvas class) counts as presented, so the 4 s/15 s watchdog never fires.
   - The 4K e2e corner/lit check is the only thing that catches that, and only on CI.
   - Fix: document it as a known limit in spec §5.3, or count a frame as presented only after a 1-pixel `readPixels` of the first frame shows it is not the clear colour (once, in the first frame only).

5. **`shrinkScale` never recovers until a context restore.** `threeRenderer.ts:514`, `fitShrunk` :2303-2311.
   - One transient allocation failure (a 5K moment during a monitor move) keeps the view at up to 0.75^4 ≈ 0.32 of its ratio for the rest of the session.
   - Fix: reset `shrinkScale` to 1 when the view becomes smaller than the size that shrank, then let `fitShrunk` step again.

6. **The watchdog jumps straight to the 2D map.** `createWorldViewer.ts` (`dropToFlat('watchdog')`).
   - Spec §5.3(3) says "drops one tier and retries", and plan Task 0 says `onTierRequest('down')` is stubbed to Flat until Task 3. No such seam exists, so Task 3 has to find and replace the direct `dropToFlat` calls (watchTick and `onBufferShrunk`).
   - Fix: add the stub now, or list both call sites in Task 3's Files.

7. **No test asserts the readout timer stops** (M2c only fails through unhandled errors). Add an assertion that `drawn` is not read after unmount or after the setting goes off.

8. **The macOS software floor is reported, not asserted, and macOS checks only 3840x2160 in the 4K/5K painted test.**
   - The first is a documented deviation and acceptable (macOS does not draw in software in use).
   - The second goes against spec §5.3(4) ("3840x2160 and 5120x2880 ... on all three OSes"), and it is not recorded as a deviation.
   - Fix: record both in the spec's bounds table.

9. **New wording is not marked PENDING SIGN-OFF, and the report does not list it.**
   - The project marks new wording that way (LumopolisSettings.tsx:8, :10; worldNotes.ts:16; worldTargets.ts:21).
   - Two strings are spec text and need no sign-off:
     - `GRAPHICS_WATCHDOG` (WorldView.tsx:163, verbatim from spec §5.3)
     - "Show frame rate" (spec §6.1)
   - These are new and need marking:
     - LumopolisSettings.tsx:250: "Shows how smoothly the 3D map draws in a corner of the pane: frames per second, the slow-frame time and the graphics level. Off by default."
     - LumopolisSettings.tsx:234: aria-label "Toggle the Lumopolis frame rate readout"
     - The readout format, `-- fps · -- ms · <tier>` (WorldView.tsx:133)

## Looked at and fine

- **Pixel budget (Task 0, focus 3).**
  - Low's ratio, `min(dpr,1) * 0.75`, matches the spec §5 table.
  - High 3840x2160, Low/Flat 1920x1080 and software 1920x1080 hold for the canvas and for the composer and bloom targets (`targetsPixels`) at 4K and 5K, at DPR 1 and 2, and at the odd shapes tested.
  - At DPR 2 and 1920 wide, High draws 3840x2160 and Low draws 1440x810.
  - A buffer Chromium shrinks steps down ×0.75 up to 4 times and then drops to 2D after two failures.
  - The canvas, the host and the export page take `--world-bg` before the first frame: `setTheme` runs synchronously right after the renderer is built (createWorldViewer.ts:351), and boot.ts sets it before anything is read.
  - Every theme is dark, so the `#03050a` fallback never flashes light.
- **Sampler and probe (focus 4).**
  - Feeding the sampler costs one ring write per frame (but see Minor 3).
  - `__worldPerf` and `__termpolis_world` are set only under `exposesWorldProbe()` (the test flag) and are deleted on cleanup (M2b).
  - The watchdog timer is cleared on dispose (M2a) and counts only while the view is shown, unpaused and not waiting on a pending loss event.
- **The frame-rate setting.**
  - main parses only a literal `true`, and the default is off.
  - The row rolls back on a refusal or a throw (M4a-c), and Settings tells an open map through `FRAME_RATE_EVENT`.
- **e2e-soak.yml (focus 6).**
  - The export-page job is intact.
  - The new upload, `soak-perf-<os>-shard<n>-copy<n>` from `test-results/world-perf/`, uses `!cancelled()` and `if-no-files-found: ignore`, and is unique per matrix cell.
  - Soaks run main's copy of the YAML, so this step first runs after merge. Its form matches the existing upload step.
- **test.yml.** Shard 7 runs on Linux and Windows, and macOS runs world-perf within `e2e/world` (the 50 min step against about 17 min seen). Note that shard 7 has never run in a real Tests run, because Tests fires only on main and on PRs.
- **The flight-ease change (focus 2).** Its rationale (one software frame can outlast the flight on macOS) is real. See Minor 1 for what it gives up.

---

# Re-review 1 (26a382a5)

- Branch: `batch/look-a1` at 26a382a539ae921729b838ce01bcda46283ae1d0, rebased on main edcdffb0. I reviewed the fix commits (5bdbcc6d..26a382a5) and `git diff fcbd124c..26a382a5` in a worktree at 26a382a5.
- Date: 2026-11-25.

## Verdict: APPROVE

Both Important findings are fixed, and a staged regression proves each fix: the proof soaks fail where they should. All nine Minors are fixed, or documented honestly. The suite, typecheck, eslint, coverage and mutations are all clean, apart from the test gaps listed below, and the final soaks are green at 26a382a with no retry used.

Three small items remain (R1-R3). None of them blocks the merge.

## Checks run

| Check | Result |
|---|---|
| Whole unit suite (26a382a5) | Test Files: 3 failed, 1132 passed, 7 skipped (1142). Tests: 6 failed, 32425 passed, 72 skipped. **There is no Errors line.** The failures are timeouts in codeIngest (2), worldGitHttps (2) and mainDisconnectAgentsExit (2). The second mainDisconnectAgentsExit failure, `disconnect` called 2 times instead of 1, is the first test's timed-out launch calling late. |
| The red files, run alone | codeIngest and worldGitHttps together: 33 passed, 3 skipped. |
| mainDisconnectAgentsExit, run alone 3 times | On this branch: 6/6, 6/6, 6/6. On main edcdffb0: 6/6, 6/6, 6/6. It fails only under load, and the branch does not touch it. |
| `typecheck:node`, `typecheck:web`, `typecheck:test` | All exit 0. |
| eslint on the 34 changed .ts/.tsx files | 0 errors and 3 warnings. All three are already on main: `ShellType` in preload/index.ts:5, and the two escapes at worldIpc.test.ts:563 (blamed to 3b913c73). |
| Coverage of the 11 changed source files | 100% of statements, branches and functions in threeRenderer (2386 statements, 1019 branches), createWorldViewer, frameSampler, WorldView, LumopolisSettings, worldOpen, tierBudget, worldSettings, and boot and controls in world-export. 1599 tests passed. Under these tests ipc.ts is partly covered, but its one changed line (116, the `showFrameRate` allowlist) is covered. The preload and types changes are type-only. |
| Final soaks at 26a382a: Linux 45747049554, Windows 45747055496, macOS 45747058825 | All three succeeded, and every job's log has `HEAD is now at 26a382a`. Counts: 21 + 21 passed (responsive and visual) on each OS. world-perf: 7 passed and 1 skipped on Linux and Windows; 4 passed and 4 skipped on macOS. 0 failed, 0 flaky, and no `retry #` line. Note: the soak runs playwright.config's `retries: 1`, so "0 retries" here means that no retry was used. |
| Proof soaks, staged 2x (a777855a, `__worldFirstFrameSlowdown = 2`) | **Linux 45746247487 failed on all three measures.** Termpolis world 3335 and 3479 ms, over 3140. median/gl 35.67 and 36.71, over 26.3. warm/gl 35.13 and 33.87, over 28.8. The ratios stayed at 1.02-1.28, under 2.7, which was the blind spot I2 named. **Windows 45746253634 failed on warm only:** 22.98 and 19.41, over 15.4. Its medians stayed under 12.6 (10.61 and 11.38), and so did its worlds (468-664 ms, under 1320). macOS 45746259380 passed (reported only). |
| Minor 1 mutation soaks | 45744205107 failed in `camera flights ease` with "flight 0 snapped to its end at t=0.149" (and t=0.167 on the retry). 45744220068 failed with "flight 0's camera was already at the end at t=0.163" (and t=0.183). Each failed exactly on the check it was built to trip. |

### Mutations (each reverted with `git checkout --`; the worktree was clean afterwards)

| # | Mutation | Result |
|---|---|---|
| A | sampler ring: the overwrite once full (`else win[winAt] = gapMs`) dropped | RED, 2 tests |
| B | sampler ring: `winAt` never advances | RED, 2 tests |
| C | sampler ring: no `winAt = 0` in `window()` | **Survives** (R2) |
| D | sampler ring: no `winAt = 0` in `reset()` | **Survives** (R2) |
| E | fitBuffer: no budget recompute | RED, 2 tests |
| F | fitShrunk: the shrunk buffer's pixels not kept as the budget | RED, 2 tests |
| G | context restore: the budget not cleared | RED, 1 test |
| H | budget scale capped at 2, not 1 | RED, 1 test |
| I | slowFirstFrame: no wait | RED, 1 test |
| J | slowdown applied to every frame, not the first | RED only because the worker died: the wait never ends under the test's frozen clock, and Node fatals. 43/51 passed. It is caught, but crudely. |
| K | WorldView: the slowdown passed without `exposesWorldProbe()` | RED ("WorldView gives it only under the flag") |
| L | createWorldViewer: the slowdown key passed even when not given | RED |
| M / N | readout gate without `!covered` / without `shown` | RED, 1 test each |
| O | `onTierRequest` body a no-op | RED, 4 tests |
| P / Q / R | each of its 3 callers (lost-context ticks, deadline, shrunk twice) removed | RED: 1, 3 and 1 tests |
| e2e bounds | `FIRST_FRAME_SW_MS` and `FIRST_FRAME_PER_GL` cannot run locally | These were judged from the proof soaks above: each bound that should trip did trip, on the measure the data predicted. |

## I1 and I2: fixed

- **The first frame in software is held to a time again.** Windows is held to 1320 ms (worst seen 1010 ms × 1.3), which is under the 3 s target. Linux is held to 3140 ms (worst seen 2411 × 1.3). That is over 3 s, but spec §6.2 records it as a **CI-runner deviation**, and it names the seven soaks the bound came from.
  - The plan no longer claims that Task 20 times the 3 s target. Task 20 gains run 4: David's laptop with the GPU off, using SwiftShader as CI does. Its release bar now includes "first frame ≤ 3 s in software (run 4)". So the target has an owner, and the spec and plan say so honestly.
- **glMs measures the runner, not the app.** `runnerSpeed()` runs inside `page.evaluate`, using only WebGL and JS. It compiles, links and draws 6 salted shader programs in a fresh 256x256 context, so no cache hit and no app state reaches it, and it times readPixels. It runs before `openOn('warm-up')`. It therefore normalises SwiftShader's compile and raster speed, and a real regression in the app's own shaders is not normalised away. It is a single sample (the median of 3, at one moment) and it shares the renderer process with the idle app. The data's 16-launch spread (Linux 1.16×, Windows 1.33× on the measure that catches a 2x) shows that this is good enough.
- **Is the warm-up alone enough to catch a 2x on Windows? Yes, for a uniform 2x, which was I2.** The guarantee rests on the 16-launch minimum: 2 × 8.9 = 17.8 against 15.4, a 1.16× margin. The proof soak tripped it on both copies (22.98 and 19.41). This is enough. It is thin, though, so a bound re-measured later must not be loosened without re-running the staged 2x (R1).
- **The slowdown hook cannot be reached in use.** `testFlag('worldProbe')` reads `window.termpolisTestFlags.worldProbe`, which preload sets only from `TERMPOLIS_TEST_WORLD_PROBE === '1'` (preload/index.ts:463). That is the same gate as `__termpolis_world` and `__worldPerf`. Mutations K and L pin both layers. The wait stretches exactly the metric being measured (from the first draw() to the end of the first render), so the proof is fair.
- **macOS can stay reported only.** Its warm/gl measure moved from 6.00 to 22.60 between two launches of one commit (3.8×), and its proof soak passed at 15.64. No bound there could tell the app from the runner. A Mac draws in software only in a VM or when its GPU is blocklisted. The deviation is recorded in §6.2, and §5.3(4) records 5K as checked on a Mac's GPU in Task 20.

## Minors: all closed

1. **Fixed.** Each flight is checked on its own (t rises; before t 0.95, the ease is under 1 and the drawn camera is short of the end), and one point is required in each ease window, so neither window check can pass empty. Both mutation soaks failed on the intended message. Dropping the hardware-only "4 points in one flight" check is reasonable: no CI runner would ever run it.
2. and 7. **Fixed.** `rateShown` is gated on `shown && !covered` (mutations M and N are red). The readout reads `viewer.perf()`. Tests now prove that `perf` is not read when the setting is off, after unmount, while the window is hidden, or while the map is loading, and that it reads at once when the map can be seen again.
3. **Fixed.** The window is now a ring, and a test spies on `Array.prototype.shift` to prove it is never called. The overwrite and the advance are pinned (A and B); the reset of `winAt` is not (R2).
4. **Documented honestly.** The comment and spec §5.3's "Known limit" say that a frame counts as presented when it is handed to WebGL, not when it is shown. They say why (WebGL has no presented signal, and `finish`/`readPixels` would stall every frame), what is missed (a GPU that takes the calls and shows nothing), and what covers it instead (the lost-context handler and the e2e painted check). The report's reason for not adding a readPixels on the first frame (it costs the whole first frame again in software at 4K) is sound.
5. **Fixed, and better than my fix.** The pixels the browser gave the shrunk buffer are kept as a budget, and each later fit asks at once for `min(1, sqrt(budget / (full² · w · h)))`. A smaller view gets the full ratio back, and a return to 4K goes straight to the sharpest buffer that fits (0.707 rather than the 0.5625 the steps reached). A restore clears the budget. Mutations E-H are all red.
6. **Fixed.** A single `onTierRequest('down')` with three callers is the seam the plan describes ("stubbed to Flat until Task 3"). Task 3 replaces one function body, and the plan's words are quoted at the seam. `void dir` keeps the parameter for the governor. Mutations O-R are red.
8. **Recorded as deviations**, in §6.2 (the macOS floor, time and runner bounds) and in §5.3(4) (macOS checks 3840x2160 only, with the reason and Task 20's cover).
9. **Marked.** The three new strings carry `PENDING SIGN-OFF (look A1)` where they are written, and the report lists them. The two strings taken from the spec are rightly left unmarked.

## Remaining (non-blocking)

- **R1. A 2x on the big worlds alone, the size-proportional half of I2, is still caught only sometimes, mostly on Windows, and the spec does not say so.**
  - On Windows:
    - The ratio bound (2.7, against Windows ratios of 0.37-0.64 in the final soaks) does not move.
    - The time bound catches it only when a world was over 660 ms.
    - The median catches it only when the doubled world becomes the median and crosses 12.6.
  - A per-system ratio is not a cheap fix either: the spec's own table has a Windows ratio of 1.53 (big world, 45646568734), so a tight bound would flake.
  - §6.2 says "a 2× first frame on every world fails". That is accurate for the uniform case.
  - Fix: add one sentence to §6.2 stating that a regression on the large worlds alone is caught only when it crosses the time or ratio bound, and that Task 20's run 4 is the backstop. When these bounds are re-measured (Task 3 re-measures at Flat), re-run the staged 2x before loosening them, because the Windows warm-up catch has only a 1.16× margin.
- **R2. The ring's `winAt` reset is untested.** Mutations C and D survive, and they are not equivalent: once a window refills past `winMax`, the overwrite starts mid-array and keeps older gaps over newer ones.
  - It has no effect today: orbit windows are about 600 frames, against a `winMax` of 6000.
  - Fix: extend the ring test to wrap, call `window()`, then wrap again and assert that the newest gaps are kept. Do the same after `reset()`.
- **R3. Mutation J (the slowdown on every frame) is caught only by a worker fatal, not by an assertion.**
  - The test restores a clock that does not advance, so a second hold spins forever.
  - Fix (optional): keep a clock that advances on reads for the "next frames are not held" part, and assert that the frames after the first take 16 ms each.
