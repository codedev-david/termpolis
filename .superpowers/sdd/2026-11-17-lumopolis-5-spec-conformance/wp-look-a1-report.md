# WP-LOOK package A1 (Tasks 0, 1, 2): report

Branch `t30/look-a1` in `C:\Users\DavidEngelhart\repos\termpolis-env`, from origin/main 33167cc5, pushed to `batch/look-a1`, with `refs/batch/look-a1` updated after each push.

**Final sha: fcbd124cb842003f47979e0923cc425884c773ef**. The branch was rebased onto origin/main 4fc14744 (WP4b) at d380d99e; before the rebase it was fab4c37d. Two e2e-only commits follow. 08d9cd19 makes world-visual's flight ease robust after the macOS re-soak flaked once. fcbd124c raises the first-frame ratio bound to 2.7, after the 08d9cd19 Linux soak set a new worst ratio of 2.04.

The file:line references in Tasks 0 and 1 are from before the rebase. Main's WP4b changes moved lines in WorldView.tsx, LumopolisSettings.tsx and createWorldViewer.ts, so search by symbol name. Task 2's e2e/world-perf.spec.ts references are current.

| Commit (rebased, was) | What |
|---|---|
| 5d2666e3 (702e9d17) | Task 0: the 4K blank canvas (pixel budget per tier, theme background, first-frame watchdog) |
| 11921759 (7ff5ca75) | Task 1: the frame-time sampler, the "Show frame rate" readout, the `__worldPerf` hook |
| ea4e24bf (17cea296) | Task 2: `e2e/world-perf.spec.ts`, `triangles` in `drawnCounts`, shard 7, perf uploads |
| 1aced841 (7c9a4cfd) | Task 2: the measured floor (1.5 x median, Linux only; superseded) |
| 287cd40f (42a57997) | Task 2: bounds = the worst soak copy x 1.3 per system and world; gated on the median of 3 orbits (superseded in part) |
| 8bdb815b, 6a4b4120 (c81e0a7f, a52b5f93) | Task 2: bounds re-raised for slower runners (superseded: chasing the runner) |
| e176e220 (a287b581) | Task 2: a warm-up open of a small world before the timed worlds (kept as the ratio's reference) |
| 9581b9d6 (aa2d95fa) | Task 2: first frame held to 2.5 x the warm-up's and under the 15 s watchdog; a warm-up orbit before 3 counted orbits; macOS floor reported, not asserted |
| d380d99e (fab4c37d) | Task 2: the notes count all 20 first frames of the a287b581 soaks (comments and spec only) |
| 08d9cd19 (new) | e2e only: world-visual's `camera flights ease` flies again, at most 4 times, until it has 4 distinct points, and checks the points of every flight together |
| fcbd124c (new) | e2e and docs only: `FIRST_FRAME_RATIO` 2.5 -> 2.7 (worst 2.04 of 52 first frames x 1.3 = 2.65) |

## Rebase onto origin/main 4fc14744 (WP4b): conflicts and how each was resolved

1. `src/renderer/src/world/engine/createWorldViewer.ts` `load()`, right after `if (disposed) return`: both kept, with my watchdog arm (`if (r3 && !watchArmed) {...}`) first and WP4b's status-only early return (`statusOnly && sameParts`) after it. They do not interact: the status-only path needs an earlier load, and that load armed the watchdog already.
2. `tests/renderer/world/WorldView.test.tsx` imports (in both Task 0 and Task 1): both kept. My `GRAPHICS_WATCHDOG` joins main's `GRAPHICS_FLAT, GRAPHICS_LOST` line, main's `worldTargets`/`worldNotes`/`types` imports stay, and `FRAME_RATE_EVENT` is added.
3. `src/renderer/src/components/SettingsPane/LumopolisSettings.tsx` (Task 1): main (M4) added `loadFailed`/`reads`/`failedRow` and a shared `change(row, ...)` that shows "couldn't change that setting" beside the row that failed. Kept, with my `rate` state next to it. The read handler is main's, and it also sets `setRateState(showFrameRate === true)`. `toggleRate` now goes through `change('rate', ...)`: `Row` gains `'rate'`, the `took` data type gains `showFrameRate`, and the frame-rate row gets its own `<ChangeFailed shown={failedRow === 'rate'} />`. The readout event still fires on each set and revert.
4. `tests/components/LumopolisSettings.test.tsx`: both kept (main's `failures` describe, then my `show frame rate` describe). My "puts the old value back" test now also asserts the failure line beside the frame-rate row.
5. `src/renderer/src/components/World/WorldView.tsx`: the imports are main's (`worldTargets` constants, `savedByNewerNotice`) plus `FRAME_RATE_EVENT`. Main's `messageOf` (fixed `UI_FAILED` words, #65) and `annotateFailed` are kept, and my old `messageOf` is dropped. My `WorldPerfProbe`, `FRAME_RATE_EVERY_MS` and `frameRateLine` are kept. Main moved the `__termpolis_world` probe into an effect on `[viewer, doc]`, after the load. That effect is kept as main wrote it, and `__worldPerf` is now its own effect on `[viewer]` under the same `exposesWorldProbe()` guard. The readout effect is unchanged.
6. `.github/workflows/e2e-soak.yml` (Task 2): both kept. My "Upload Lumopolis frame times" step closes the `e2e` job, and main's new `export-page` job follows it. The YAML parses (jobs model, e2e, export-page).

## Task 0: the 4K blank canvas

- `src/renderer/src/world/engine/tierBudget.ts`: the most pixels each tier draws `TIER_MAX_PIXELS` :14; `targetsPixels` :47; `tierPixelRatio` :57 (software uses the software budget, :60); `shrunk` :71 (the GL buffer came back smaller than the canvas asked for).
- `src/renderer/src/world/engine/createWorldViewer.ts`: `FIRST_FRAME_MS_HW = 4000` :127, `FIRST_FRAME_MS_SW = 15_000` :128; `onBufferShrunk` drops to Flat with `'watchdog'` after two failed fits :340; `dropToFlat` :740; the watchdog (context lost twice, or no frame presented in time) :769-772.
- `src/renderer/src/components/World/WorldView.tsx`: `GRAPHICS_WATCHDOG` copy :155, shown at :644; the canvas host's background is `var(--world-bg, #03050a)` :1076, so the theme shows before the first frame.
- `src/world-export/boot.ts`, `controls.ts`: export uses the same budget.
- `e2e/worldPixels.ts`: the pixel metrics moved out of world-visual; `e2e/world-responsive.spec.ts` paints 3840x2160 and 5120x2880.
- Red→green: 1 failed of 4 (tierBudget), and 4 failed of 43 (createWorldViewer), then 6 failed of 164 and 5 failed of 123, then 164/164 and 123/123; world suite 1352, renderer suite 5370.
- Soaks (world-responsive and world-visual): ubuntu 45556968659, windows 45556975282, macos 45556985696, all green, 0 retries.

## Task 1: the frame-time sampler, readout, perf hook

- `src/renderer/src/world/engine/frameSampler.ts`: `frameStats` (nearest rank) :33, `createFrameSampler(600)` :42.
- `src/renderer/src/world/engine/threeRenderer.ts`: `DROPPED_FRAME_MS = 25` :369; the counted-gap window :841; `breakChain` (a gap after an idle wake or a resize is not counted); triangles :858, :3063; `drawnCounts` :3188; `perfBegin` :3273.
- `WorldView.tsx`: `__worldPerf` :670-675 (test-only, under the existing probe guard); the readout `world-frame-rate` :1083.
- "Show frame rate" switch in `LumopolisSettings.tsx`; `showFrameRate` in `src/main/world/worldSettings.ts` :32/:35/:55/:126, `ipc.ts`, preload, types; `FRAME_RATE_EVENT` in `worldOpen.ts` :15.
- Red→green: frameSampler red then 5/5; demand tests 2 failed of 87 then green; LumopolisSettings 3 failed then 143; WorldView/createWorldViewer 4, 3 and 1 failed of 48 then 48 and 1391; full suite 8952/8952 on 318 files.

## Task 2: the perf soak and the software floor

- `e2e/world-perf.spec.ts` (at fab4c37d): floors `SOFTWARE_FLOOR_P95_MS` :40; `WARM_UP_FILES` :62, `FIRST_FRAME_RATIO` :63 (2.7 since fcbd124c), `FIRST_FRAME_WATCHDOG_MS = 15_000` :64 (= `FIRST_FRAME_MS_SW`, createWorldViewer.ts :128), `FIRST_FRAME_HARDWARE_MS = 1000` :65, `ORBITS = 3` :70; the warm-up open in beforeAll :117-124; tests `the first frame is fast` :227 (ratio assert :244), `3 scripted orbits of 10 s after a warm-up orbit report frame times` :247 (warm-up orbit :250-254), `in software the median orbit stays within the floor` :291 (macOS skip :295), the governor `test.fixme` :302. The JSON carries `coldFirstFrameMs`, `warmUpOrbit` and the three counted `orbits`.
- `drawnCounts().triangles` (threeRenderer :858, :3063; the 2D default `triangles: 0` at createWorldViewer :1042). Red→green: 1 failed of 49, then 1368.
- `bigFiles` moved to `e2e/helpers/world.ts`; `playwright.config.ts` HEAVY_SPECS gains world-perf.
- `.github/workflows/test.yml`: shard 7 on Linux :548 (xvfb) and Windows :660, macOS in its `e2e/world` run; uploads `lumopolis-perf-linux` :592, `-windows` :678, `-macos`. `e2e-soak.yml`: perf upload (the soak runs main's YAML, so the soak uploads test-results/ anyway).
- Look spec §6.2 (first-frame and floor bullets, baseline table, Bounds table and notes); plan Task 2: the deviation note.

### Spec targets vs CI guards (kept apart)

The spec's targets are unchanged and are **not** what CI asserts: High p95 ≤ 16.7 ms (60 fps) at 1080p on integrated graphics; Low at 60 fps on a weak GPU; first frame ≤ 400 ms on the reference iGPU and ≤ 3 s in software (§5.2, §6 release bar). They are measured on real machines by Task 20 (`scripts/perfWorld.cjs`, `npm run perf:world`, world-perf.spec.ts with `TERMPOLIS_PERF_HW=1`, GPU on, writing `docs/perf/lumopolis/<machine>-<date>.json` for the Arc laptop, david-linux and the D3 device). The real-hardware first frame is `drawn().perf.firstFrameMs`, timed there; the in-app readout (`world-frame-rate`, WorldView `frameRateLine` :131) shows fps (from p50), p95 ms and the tier, not the first frame.

CI's guards are regression guards for GPU-less hosted runners (all SwiftShader, forced by `--use-angle=swiftshader`; Linux and Windows on Subzero, macOS on LLVM):

| Guard | What it asserts | Derived from |
|---|---|---|
| Software floor, Linux | median of 3 counted orbit p95s ≤ termpolis 810 / big 440 ms | worst counted orbit 618.4 (45646550636) / 332.5 (45567026241) x 1.3, up to 10 ms; 8 copies with 3 orbits plus 9 single-orbit copies |
| Software floor, Windows | ≤ termpolis 510 / big 300 ms | worst 389.7 (single orbit, baseline 45562415525) / 225.3 (45568353314) x 1.3; worst counted 328.8 / 225.3 |
| Software floor, macOS | reported in the JSON and upload, not asserted | the runner swings 2-5x between runners on one commit (Termpolis orbit 183-1788 ms, big median 100-504 ms; a287b581 copy 1 failed its 360 ms floor at a 504 ms median); Macs draw in software only in a VM or with the GPU blocklisted |
| First frame, software | ≤ 2.7 x the warm-up world's first frame in the same launch, and < 15 s | worst ratio 2.04 (Linux Termpolis, 45731354296, a copy whose warm-up drew in 779 ms against 1.0-1.3 s) of 52 first frames: 20 in the a287b581 soaks and 32 in the 2-copy soaks 45651837832, 45652182123, 45716423172, 45728023782, 45728044383, 45728064997, 45731354296, 45731375685. x 1.3 = 2.65, set at 2.7. Worst per system: Linux 2.04, Windows 1.53, macOS 1.25. (Before fcbd124c: 2.5, from 1.53 over the first 20.) 15 s is the product's own software watchdog |
| First frame, GPU | ≤ 1000 ms | wider than the 400 ms target; CI has no GPU, so not exercised there |

Every floor is at least 1.31 x the worst counted-orbit **median** seen (Linux 618.4 / 331.5, Windows 328.8 / 212.3).

### Why the first frame is a ratio, and the macOS spread

On one commit (c81e0a7f) the macOS Termpolis first frame was 539 ms on one runner and 5707 ms on another, then 4841 ms on that runner's retry. The driver is the runner's cold software path, the same cause FLAKES found for launch-intro (0cb2564c, soak 45591853353): the GPU process takes 1.1-1.5 s for its first raster task while the display compositor holds swaps, plus SwiftShader-LLVM compiling shaders on first use. A per-runner ms bound had to be re-raised for each slower runner (2000 → ... → 7500 ms on macOS).

I weighed the two options. First I chose to time each world after a warm-up open in the same launch (a287b581). Its data soak showed that does not remove the spread: after the warm-up, worlds took 1.1-2.4 s on Linux (0.4-1.6 s without it: the ubuntu soak 45646550636 failed at 2412 ms against 2000) and 2.2-4.6 s on macOS. But on one runner the warm-up's own first frame and the worlds' move together (macOS 3.6-4.0 s and 2.2-4.6 s, Linux 1.1-1.9 and 1.1-2.4, Windows 0.25-0.65 and 0.25-0.39), so the ratio to it holds still where the time does not: the worst ratio is 1.53. The guard is therefore the ratio to the warm-up open in the same launch (a second launch was rejected: in c81e0a7f the retry, a fresh launch on the same runner, was slow again). It catches a world's first frame growing relative to a small one's; a cost every first frame pays alike is left to Task 20.

### Orbit robustness

Each world's first orbit draws its parts for the first time and was the slowest of three in 7 of 8 Termpolis copies on Linux and in every macOS copy, so it is now an uncounted warm-up orbit (logged, `warmUpOrbit` in the JSON), and the gate takes the median of the next three.

### Soaks

- Baseline at 17cea296: ubuntu 45562373003, 45562384134, 45562403486; windows 45562415525; macos 45562426781.
- 7c9a4cfd proof: 45564108979, 45564119886, 45564129694 (green), world-visual 45564154927.
- 42a57997: 45567026241, 45567049201, 45567067499 (green, 0 retries).
- c81e0a7f: ubuntu 45568337544 and windows 45568353314 green; macos 45568367623 failed (first frame 5707, retry 4841, bound 4100).
- a52b5f93: 45645879095, 45645901859, 45645931887 (green).
- a287b581 data soak, copies [1, 2, 3]: ubuntu 45646550636 failed (first frame 2412 then 2042 against 2000), windows 45646568734 green, macos 45646589568 green with 2 flaky (copies 1 and 3: the macOS big floor, 360 ms).
- **Proof at aa2d95fa, copies [1, 2]:** ubuntu 45651837832 green (2 copies, 6 passed each, 0 retries; first frame 1.16-1.58 x the warm-up, median orbits termpolis 378-410 / big 245-254 ms against 810 / 440); windows 45652182123 green (6 passed each, 0 retries; ratios 0.44-0.56); macos 45652066196: both world-perf copies passed with 0 retries (4 passed, the 2 floors skipped as reported-only, ratios 0.63-1.12). The run is marked failed only because GitHub cancelled an empty shard (3, 1) twice with "not acquired by Runner of type hosted" (macOS capacity). A fresh macOS soak at fab4c37d, 45716423172, is green (4 passed in each copy, 0 retries, ratios 0.56-1.03).
- **After the rebase, at d380d99e, copies [1, 2], specs world-perf, world-responsive and world-visual:** ubuntu 45728023782 green (world-perf 6 passed and 1 skipped per copy, responsive and visual 21 passed per copy, 0 retries); windows 45728044383 green (world-perf 6 passed and 1 skipped per copy, responsive and visual 21 passed per copy, 0 retries); macos 45728064997 green, but **1 flaky**: world-visual `camera flights ease` in shard (2, 2) failed once and passed on its retry. The flight drew t=0.002 and t=0.012 and then t=1: one software frame on the cold macOS compositor took longer than the whole flight, so the test saw 3 distinct points against its 4. This branch does not change the software pixel budget at the runners' 1280x800 window (the 1080p budget and the High ratio are as before), and the sampler adds only a subtraction and a push per frame. 08d9cd19 fixes the test, not the bound: it flies again, at most 4 times, until it has seen 4 distinct points. Since the ease is a function of t alone, the points of every flight are checked together, and every ease check is unchanged. The worst ratio was then 1.58 (the ubuntu proof).
- **At 08d9cd19, copies [1, 2], same specs:** ubuntu 45731354296 green (world-perf 6 passed and 1 skipped per copy, responsive and visual 21 passed per copy, 0 retries). But copy 1's Termpolis first frame was 2.04 x the warm-up, which left the 2.5 bound only 1.23 x the worst, so fcbd124c raises it to 2.7. macos 45731375685 green (world-perf 4 passed per copy, the floors reported only, responsive and visual 21 passed per copy, 0 retries, 0 flaky; ratios 0.39-1.23). windows 45731365171 green (world-perf 6 passed and 1 skipped per copy, responsive and visual 21 passed per copy, 0 retries, 0 flaky; ratios 0.44-0.64).
- **At fcbd124c (final), copies [1, 2], same specs; each run's checkout log shows fcbd124c:** ubuntu 45733783131 green (world-perf 6 passed and 1 skipped per copy, responsive and visual 21 passed per copy; ratios 0.82-1.60); windows 45733794878 green (world-perf 6 passed and 1 skipped per copy, responsive and visual 21 passed per copy; ratios 0.44-0.60); macos 45733807004 green (world-perf 4 passed and 3 skipped per copy, responsive and visual 21 passed per copy; ratios 0.95-1.73). All three ran with 0 retries, 0 flaky and no capacity cancels. macOS's 1.73 is a new worst for macOS (1.25 before) but under the 2.7 bound by 1.56 x. The worst overall is still Linux's 2.04, and the spec's numbers stay with the 52 first frames they name.

## Checks

After the rebase (at d380d99e; 08d9cd19 changes only e2e/world-visual.spec.ts, so the unit and coverage results stand. On that file, eslint reports 0 and an ad-hoc strict `tsc` shows nothing on the changed lines. Its one error, at line 231, was already on main):
- `npm run -s typecheck:node`, `typecheck:web`, `typecheck:test`: 0. `npm run lint` (eslint): 0.
- Unit files that reference the changed symbols (grep of tests/ for showFrameRate, FRAME_RATE_EVENT, frameSampler, tierBudget, perfBegin/perfEnd, FIRST_FRAME_MS_*, GRAPHICS_WATCHDOG, createWorldViewer, threeRenderer, LumopolisSettings, WorldView, worldSettings, worldOpen, drawnCounts, world-export boot/controls): 38 files together, 1430 passed and 1 skipped. The one main* file, `tests/electron/mainIpcMemory.test.ts`, ran alone: 374 passed. There are no cov-* files among them. The 38 files: tests/components/LumopolisSettings.test.tsx; tests/electron/{preload,verifyPackagedResources,worldIpc,worldIpcSources,worldSettings}.test.ts; tests/renderer/lumopolisOsc.test.ts; tests/renderer/world/{AppWorld,ExportDialog,LumopolisNotice,LumopolisSidebarEntry,WorldAsk,WorldHome,WorldLegend,WorldView,WorldViewAsk,WorldViewSources,worldOpen}.test.tsx; tests/renderer/world/{createWorldViewer,createWorldViewer.tour3d,frameSampler,index,threeRenderer.demand,threeRenderer.dispose,threeRenderer.input,threeRenderer.labels,threeRenderer.motion,threeRenderer.pickFocus,threeRenderer.scene,threeRenderer.themesLod,tierBudget,useWorldAsk,worldAgentModel}.test.ts; tests/renderer/worldExport/{boot,controls,controlsEngine}.test.ts; tests/scripts/{checkWorldStandalone,worldExportOrtPlugin}.test.ts.
- Coverage over those 38 files: 100% statements, functions and branches (nothing uncovered) on every changed source file: main/world/ipc.ts, main/world/worldSettings.ts, LumopolisSettings.tsx, WorldView.tsx, worldOpen.ts, createWorldViewer.ts, frameSampler.ts, threeRenderer.ts, tierBudget.ts, world-export/boot.ts, world-export/controls.ts. preload/index.ts and types are covered by preload.test.ts, which is in the set.

Before the rebase:

- `npm run -s typecheck:web`, `typecheck:test`, `typecheck:node`: 0. `npm run lint`: 0. Ad-hoc strict `tsc` on `e2e/world-perf.spec.ts`: 0.
- World and export suites: 57 files, 1376 tests passed. Coverage on every changed file is 100% statements, functions and branches: frameSampler, tierBudget, threeRenderer, createWorldViewer, WorldView, worldOpen, LumopolisSettings (24 tests), worldSettings (132 tests across worldIpc, worldIpcSources and worldSettings), boot, controls.
- Full vitest: two files failed under load, `tests/electron/codeIngest.test.ts` and `tests/electron/accountsChooserE2eMock.test.ts`. Neither is touched by this branch, and each passed when re-run alone (26 and 35 tests).

## Deviations, with reasons

1. **The CI floors are the worst counted orbit x 1.3, per system and per world, not 1.5 x the Linux median**, gated on the median of 3 counted orbits after an uncounted warm-up orbit. The plan's median floor left an 11-12% margin on the worst copies, which would flake under 2.0's zero-flake bar.
2. **The CI first-frame guard is not the product promise and not a time.** It is 2.7 x a small warm-up world's first frame in the same launch, and under the 15 s software watchdog; 1000 ms on a GPU. The spec's 3 s in software and 400 ms on the iGPU stay the real-hardware targets, timed by Task 20.
2a. **The software floor is not asserted on macOS** (reported only), for the reasons in the guards table. If you want it asserted, the honest bound from current data is about 1.3 x 504 ms for the big world's median, and it would still be chasing runners.
3. **The floor is measured at High, not Flat.** Software has no Flat tier until Task 3, so the floor bounds Flat from above. "Software starts at Flat" and the governor test stay `fixme` until Task 3.
4. **Every runner is SwiftShader, so Windows is not WARP.** The e2e launch forces `--use-angle=swiftshader`. macOS uses the LLVM backend; Linux and Windows use Subzero.
5. **Test titles changed** to `3 scripted orbits of 10 s after a warm-up orbit report frame times` and `in software the median orbit stays within the floor`.
6. The watchdog copy lives in WorldView, not the engine. The CSS2D label layer is left transparent. showMessage's `<p>` keeps its card colour. export.ts PAGE_CSS is untouched. The existing ratio tests were updated to the pixel budget. `onBufferShrunk` calls `dropToFlat('watchdog')`. The corner check reads the tone-mapped colour.
7. `drops` counts since the view opened, not per window. `auto` is placeholder logic until the governor (Task 3). `__worldPerf` lives in WorldView. The readout shows fps from p50 and ms from p95. There are no per-tier counts yet. The settings flip reaches the view by a window event (`FRAME_RATE_EVENT`).
8. `triangles` was added to `drawnCounts` for the JSON. The resize and idle-wake gaps break the frame chain, so they are not counted as dropped frames.
9. `bigFiles` and `BIG_AREAS` moved to `e2e/helpers/world.ts` (it already existed) instead of a new fixtures file.
10. Local e2e could not run on this laptop, because `@tailwindcss/postcss` is missing and `npm install` is off limits. All e2e evidence comes from CI soaks.

## Fix round 1 (26a382a5)

Branch `t30/look-a1`, pushed to `batch/look-a1` (and `refs/batch/look-a1`) at `26a382a539ae921729b838ce01bcda46283ae1d0`, on origin/main edcdffb0. The scratch data commit (5c97a9c1, "world-perf logs the runner speed") was dropped; its helper lands in f40104fb with the bounds.

| Finding | Commit | What changed |
|---|---|---|
| I1, I2 | f40104fb | world-perf: a time per system and two runner-speed bounds on the first frame in software |
| I1 (docs) | 6fbcb27b | spec §6.2 bounds and the Linux deviation; plan Task 2 note corrected; Task 20 gets a software run |
| I2 (proof hook) | 4f15dd1b | test-only `firstFrameSlowdown`, under the worldProbe flag |
| Minor 1 | 558de717 | flight ease checked per flight, both windows required |
| Minors 2, 7 | dad81531 | readout gated on shown and uncovered, reads `viewer.perf()`; timer-stop tests |
| Minor 3 | 5bdbcc6d | the sampler's window is a ring |
| Minors 4, 5 | 4406b6e4 | `presented` documented; a shrunk buffer's pixels kept as a budget, sharpness restored on resize |
| Minor 6 | 201c6f63 | `onTierRequest('down')` seam, stubbed to the 2D map |
| Minors 4, 5, 8, 9 (docs, marks) | 26a382a5 | spec §5.3 known limit and macOS 5K deviation; §6.2 macOS deviation; PENDING SIGN-OFF marks |

### I1. The first frame in software is held to a time again

Once both worlds are drawn, a new test (`in software the first frames hold to this system's time and to the runner's speed`) holds each world's first frame to `FIRST_FRAME_SW_MS`, per system: the worst seen x 1.3, rounded up to 10 ms, and capped at 3 s.
- Windows **1320 ms**: worst 1010 ms (Termpolis world, 45740654778) x 1.3 = 1313.
- Linux **3140 ms**: worst 2411 ms (Termpolis world, 45646550636) x 1.3 = 3134. That is over the 3 s target, so it is recorded as a **CI-runner deviation** in spec §6.2, with the soaks that set it (45646550636, 45651837832, 45728023782, 45731354296, 45733783131, 45740645423, 45743471773).
- macOS: reported only (worst 4994 ms, 45733807004).

Plan line 232 no longer says Task 20 times the 3 s target. Task 20's GPU runs time the 400 ms. Task 20 now has a fourth run, David's laptop drawing in SwiftShader as CI does (no `TERMPOLIS_PERF_HW`, so the launch forces `--use-angle=swiftshader`), and "first frame ≤ 3 s in software" is on its release bar.

### I2. A uniform 2x fails on Linux and Windows

The time alone cannot catch a uniform 2x: Linux worlds ran 1.0-2.4 s across runners, more than 2x apart. So the same test also holds the first frames against the runner's own speed.

Before the warm-up, `runnerSpeed()` times fixed jobs that run no app code:
- `glMs`: compile, link and draw 6 never-seen shader programs in a fresh 256x256 WebGL context, then read a pixel back (median of 3);
- `jsMs`: an allocate, sort and hash job (logged only).

There are two measures (`FIRST_FRAME_PER_GL`), each the worst of 16 launches per system x 1.3:

| System (data soaks, commit 5c97a9c1) | warm-up FF / glMs | median of 3 FF / glMs | Catches 2x via |
|---|---|---|---|
| Linux (45740645423, 45743471773) | 13.1-22.1 → **28.8** | 15.2-20.2 → **26.3** | median (2 x 15.2 = 30.4) |
| Windows (45740654778, 45743478746) | 8.9-11.8 → **15.4** | 5.0-9.6 → **12.6** | warm-up (2 x 8.9 = 17.8) |
| macOS (45740663763, 3 launches) | 8.4-12.4 | 5.2-12.4 | reported only |

Other normalisers looked at. Each value is the spread across launches, Linux / Windows; a 2x is caught only when the spread is under about 1.54:

| Normaliser | Linux | Windows |
|---|---|---|
| median / (glMs + jsMs) | 1.39 | 1.94 |
| median / jsMs | 1.44 | 2.03 |
| median / median of glMs | 1.47 | 1.97 |
| warm-up / glMs | 1.69 | 1.33 |

One Windows launch drew the Termpolis world at 1010 ms and spread every median-based measure about 1.9x. Warm-up / glMs alone spreads 1.69 on Linux. Neither measure catches a 2x on both systems, so each system checks both. Every check in the test is `expect.soft`, so a failing run names each bound it broke.

**Proof.** The scratch branch `scratch/look-a1-proof2x` (a777855a) is this code plus `window.__worldFirstFrameSlowdown = 2`, set before the warm-up. One soak per OS, copies [1], world-perf only:
- Linux **45746247487: failed**.
  - Copy 1: warm 35.13 (over 28.8), median 35.67 (over 26.3), Termpolis 3335 ms (over 3140).
  - Retry: 33.87, 36.71, 3479 ms.
  - The ratios stayed 1.02-1.28, under 2.7: the blind spot I2 named.
- Windows **45746253634: failed**.
  - Warm 22.98 and 19.41 (over 15.4).
  - Median 10.61 and 11.38 stayed under 12.6, as the data predicted: on Windows the warm-up is the catch.
  - Ratios 0.37-0.59.
- macOS 45746259380: passed (reported only: warm 15.64, median 16.10).

All four scratch branches are deleted, local and remote: `scratch/look-a1-proof2x`, `scratch/look-a1-speed`, `scratch/look-a1-mut-ease` and `scratch/look-a1-mut-pose`.

**The hook.** `RendererOptions.firstFrameSlowdown` (threeRenderer) busy-waits the first frame until it takes `by` x its own time, before `firstFrameMs` is set.
- WorldView passes it only when `exposesWorldProbe()` is true. That is the `TERMPOLIS_TEST_WORLD_PROBE` test flag, the same gate as `__termpolis_world` and `__worldPerf`, so nothing in use can reach it.
- Unit tests cover:
  - the factor is read when the frame is drawn;
  - only the first frame is held;
  - 1, or no number, changes nothing;
  - the viewer passes it on only when given;
  - WorldView gives it only under the flag.

### Minors

1. **Fixed** (558de717).
   - Each flight is checked on its own:
     - t rises;
     - before t 0.95, the ease is under 1 and the drawn camera is short of the landing point (by more than span x 1e-4);
     - inside (0.05, 0.45) eased < t, and inside (0.55, 0.95) eased > t.
   - The pool flies up to 10 times, until it has 4 distinct points with at least one in each window. It then requires one in each, so neither window check can pass on no points.
   - Mutation soaks (ubuntu, world-visual): both **failed** in `camera flights ease`, on the first try and the retry:
     - 45744205107: `easeInOut` returns 1 for k > 0. Failed with "flight 0 snapped to its end at t=0.167".
     - 45744220068: only the pose snaps, and the reported ease stays right. Failed with "flight 0's camera was already at the end at t=0.183".
   - Not added: the hardware-only "4 distinct points in one flight". CI has no hardware runner, so that check would never run. The per-flight snap checks give the same protection on every runner.
2. **Fixed** (dad81531). `rateShown = frameRate && viewer && !shows2d && shown && !covered`. The readout reads `viewer.perf()` (tier, sampler stats, drops, first frame, resize), never `drawn()`.
3. **Fixed** (5bdbcc6d). The window is a ring buffer, so nothing is shifted on the hot path.
4. **Documented** (comment in 4406b6e4; spec §5.3 "Known limit" in 26a382a5).
   - A frame counts as presented when it is handed to WebGL.
   - Not added: a 1-pixel `readPixels` of the first frame. It stalls the pipeline on that frame, and in software at 4K that costs the whole first frame again.
   - A lit, non-clear pixel is already what the e2e painted check reads on every OS. The lost-context handler stays.
5. **Fixed** (4406b6e4).
   - A shrunk buffer's `drawingBufferWidth x Height` is kept as its pixel budget.
   - Every later fit asks at once for `min(1, sqrt(budget / (fullRatio² x w x h)))` of the full ratio. A smaller view is back at the full ratio, and a large one goes straight to the sharpest buffer the browser gives.
   - A context restore clears the budget.
   - Unit test: shrink, then a smaller resize asks for the full ratio.
6. **Fixed** (201c6f63). Three things call `onTierRequest('down')`: the watchdog miss, the lost-context ticks, and a buffer that fails the shrink check twice. It is stubbed to `dropToFlat('watchdog')` and quotes the plan's words, so Task 3 replaces one function.
7. **Fixed** (dad81531). Tests assert `perf` is not read after the setting goes off, after unmount, while the window is hidden, or while the map is loading.
8. **Recorded as deviations** (26a382a5).
   - Spec §6.2: the macOS floor, and the macOS first-frame time and runner bounds, are reported, not asserted.
   - Spec §5.3(4): the macOS CI runs check the painted canvas at 3840x2160 only (`RESPONSIVE_REDUCED=1`, in the soak's macOS copies and in Tests' macOS job), because a software 5120x2880 frame starves the macOS runner.
   - Linux and Windows check both sizes. On a Mac in use, 5K is drawn on the GPU, which Task 20's hardware run covers.
9. **Marked and listed** (26a382a5). The spec's own words (`GRAPHICS_WATCHDOG`, "Show frame rate") need no sign-off. The new words below are marked `PENDING SIGN-OFF (look A1)` where they are written:

| Where | Words |
|---|---|
| LumopolisSettings.tsx (the frame-rate row's description) | "Shows how smoothly the 3D map draws in a corner of the pane: frames per second, the slow-frame time and the graphics level. Off by default." |
| LumopolisSettings.tsx (the switch's aria-label) | "Toggle the Lumopolis frame rate readout" |
| WorldView.tsx `frameRateLine` | `<fps> fps · <p95> ms · <tier>`, and `-- fps · -- ms · <tier>` before a frame is counted |

**Old deviation 6, updated:** `onBufferShrunk` no longer calls `dropToFlat('watchdog')` directly. It calls `onTierRequest('down')`, which still goes to the 2D map until Task 3.

### Checks

- **Unit, whole suite:** Tests 8 failed, 32423 passed, 72 skipped. No "Errors" line.
  - 5 files were red, and each is green alone: accountsChooserE2eMock (35/35), codeIngest (27/27), gitSafetyHarness (32 + 1 skipped), worldGitHttps (6 + 3 skipped) and **mainDisconnectAgentsExit** (6/6).
  - mainDisconnectAgentsExit is a load timeout that is not on the known list. This branch does not touch it.
- **Typecheck** (node, web, test): clean.
- **eslint** on every changed file: 0 errors. 3 warnings, all already on main: `ShellType` in preload, and two escapes in worldIpc.test.ts.
- **Coverage:** 0 uncovered changed lines in the four source files (against origin/main).
- **Mutations:** removing the readout gate and removing the budget recompute each turn the tests red.
- **Final soaks** at 26a382a5 (world-perf, world-responsive and world-visual, copies [1, 2]): all three **passed**, 0 failed, 0 flaky, 0 retries. Each log shows `HEAD is now at 26a382a`.
  - Linux **45747049554**: 21 + 21 (responsive, visual) and 7 passed + 1 skipped x 2 (world-perf). Against the runner: warm 20.56 / 18.79 (bound 28.8), median 9.33 / 18.79 (bound 26.3). Worst world 1403 ms (bound 3140).
  - Windows **45747055496**: 21 + 21, and 7 passed + 1 skipped x 2. Warm 9.56 / 10.07 (bound 15.4), median 5.64 / 6.17 (bound 12.6). Worst world 1061 ms (bound 1320).
  - macOS **45747058825**: 21 + 21, and 4 passed + 4 skipped x 2 (reported only). Warm 6.00 / 22.60, median 6.87 / 8.66, warm-up world 2466 / 5584 ms. The macOS warm measure spread almost 4x across two launches, which is the reason it stays reported only.
