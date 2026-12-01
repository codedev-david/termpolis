# world-ask 6b flake: root cause report

Branch t22/askflake in termpolis-shell. Fix commit **b14ae802** (on 23977fb8).

## Status

Root-caused and fixed in product code, with unit tests that pin the fix. The timeout is unchanged and no retry was added.
The confirmation soak of b14ae802 passed on Windows (see "Confirmation soak" below).

## Cause

The Lumopolis card is drawn with `backdrop-filter: blur(10px)`. On Windows CI the whole page is composited in software:
the e2e flags are `--use-angle=swiftshader --enable-unsafe-swiftshader`, and WebGL reports "ANGLE (Google, Vulkan 1.3.0
(SwiftShader Device (Subzero)...), SwiftShader driver)". In that mode Chromium draws the blur again on every frame in
which anything on the page changes. During 6b, the Ask's "Thinking…" status was such a change on every frame: it
carries an endless `animate-pulse`, and reduced motion does not stop it (6b runs with reduced motion on).

While it pulsed, the 4-core runner sat at 100% system CPU, with the GPU process at about 95%. The cold
`powershell -NoProfile -NonInteractive -Command` -> `claude.ps1` -> `node mock-claude.cjs` chain then started about 10
times slower. Its slow tail went past 6b's 30 s wait, so the mock never wrote its `.pid` file in time.

Real users get the same thing wherever Chromium draws in software: a blocklisted GPU, a VM, a remote desktop, or a
missing driver. The machine is pinned for as long as anything on the page animates under the card, and every program
started in that time starts late, including the agent behind an Ask.

## Evidence

### Phase probe (decisive): soak run 45387536497, Windows, 3 copies, all three agree

An instrumented probe spec ran timed phases on one open world. In each phase it sampled system CPU (os.cpus deltas) and
the GPU process (app.getAppMetrics), and timed bare powershell starts. Window: 1024x720 at scale 1, with the card open.

| Phase | Setup | System CPU % | GPU process % | powershell start |
|---|---|---|---|---|
| A | Quiet | 4 | 3 | 220-280 ms |
| B | One 120x24 `animate-pulse` div, card blur on | **100** | **95** | **2.1-2.8 s** |
| C | Same pulse, card `backdrop-filter: none` | 2-4 | 49-53 | 400-520 ms |
| D | 3D loop running (reduced motion off), blur on | 98 | 94 | 1.5-2.1 s |
| E | 3D loop, blur off | 45-60 | 70-77 | 0.6-1.0 s |
| F | Loop + pulse + blur | 100 | 95 | 1.4-1.9 s, one at **16.7 s** |
| G | Quiet again | 4 | 3 | 220-260 ms |

Phase probe 1 (run 45386559234) had no animation at all. Every phase there was GPU about 3% and powershell 160-280 ms,
so an open world alone costs nothing. The load comes from the blur being redrawn under a changing page.

### What ruled out the other leads

- **Batch 2 (PRC proc host, cancel path):** baseline 0abe6cab behaves like HEAD under the same instrumentation. Its
  earlier 2.7 s pass was the fast side of the same distribution. The spawn itself and the proc host were not slow:
  the time went into powershell's own start under a saturated CPU.
- **The 3D render loop:**
  - In 6b, with reduced motion on, the renderer's frame counter did not move (delta 0) while the GPU process sat at
    85-89%. The map was not drawing; the compositor was.
  - A throttle of the loop alone left the GPU median at 80.
- **The original failure (run 45371037343, e2e-windows (4)):** the world-ask spec took 71.9 s, against 28.5 s on the
  baseline, which fits a CPU-bound runner.

## Fix (b14ae802)

1. **The cause:**
   - `threeRenderer` reads whether the context is drawn in software, from the WEBGL_debug_renderer_info name, or
     RENDERER where that is not given. The test is `softwareRenderer` in viewMath (SwiftShader, llvmpipe, softpipe,
     lavapipe, Basic Render Driver/WARP, Apple software).
   - It reads this when the renderer is made and again when a lost context comes back, and reports it as
     `drawnCounts().software`, which the viewer exposes as `drawn().software` (false in 2D).
   - `WorldView` passes it as `solid` to `WorldCard` and `WorldLegend`. Both then draw with an opaque `SOLID_PANEL`
     (`rgba(8,12,22,.94)`) and `backdrop-filter: none`. Glass stays wherever a GPU draws the map.
2. **Secondary:**
   - The Thinking status is `motion-safe:animate-pulse`, so reduced motion stops it.
   - Drawn in software, a frame where only the looping motions move (rings, packets, fog, pulses, dust, the opening
     turn) is followed by the next one `SOFTWARE_LOOP_MS` (100 ms) later. Phase E shows the loop alone still held
     45-60%.
   - A change, and every motion that ends (flight, ease, glide, held key), is still drawn on the next frame, and the
     looping motions keep their wall-clock speed.

### Tests that pin it

- `viewMath.test.ts`: covers the `softwareRenderer` names and `SOFTWARE_LOOP_MS`.
- `threeRenderer.demand.test.ts` ("threeRenderer drawn in software"):
  - Pace: the loop's pace in software and every frame on a GPU, a change drawn at once, a flight drawn every frame,
    and the opening turn.
  - Name and restore: RENDERER used where the unmasked name is missing, and `drawnCounts().software` true on
    SwiftShader, then false after a restore onto a GPU.
- `createWorldViewer.test.ts`: `drawn().software` passes through, and is false in 2D.
- `WorldParts.test.tsx` (card): the glass rule holds `blur(10px)`, the solid rule is present, and `data-solid` is set
  only when solid.
- `WorldLegend.test.tsx`: blur on a GPU; `backdrop-filter: none` and the solid fill in software.
- `WorldView.test.tsx`: a viewer reporting software gets a solid card and legend, and a restore onto a GPU turns them
  back to glass.
- `WorldAsk.test.tsx`: the Thinking status is `motion-safe:animate-pulse`, never a bare `animate-pulse`.

Verified locally:
- The world suites: 54 files, 1287 tests, all pass, at 100% statements, branches, functions and lines over
  `src/renderer/src/world/**` and `src/renderer/src/components/World/**`.
- The typechecks for web, node and test: clean.
- eslint: no errors, only the existing react-refresh warnings.

## Confirmation soak

Soak run 45389944399 ran the uninstrumented fix commit b14ae802 on windows-latest: world-ask.spec.ts in 6 copies,
25 jobs in all.
- Every job passed.
- In the six shard-1 copies that run the spec, 6b passed on the first try every time, in 1.4, 1.5, 1.7, 2.7, 2.7 and
  3.2 s, with no flaky retries.
- The whole spec took 31-51 s ("7 passed"), against 71.9 s in the failing run 45371037343.

## Unrelated finding

`world-engine.spec.ts:42` ("world-viewer.js must be standalone (no import statements)") fails on Windows with
`["import {"]`. It fails the same way 4 times in the original run's e2e-windows (4) log, and in soak 45384585159, so it
was already failing and is not touched here.

## Housekeeping

- The temporary instrumentation (askflakeProbe.ts and the probe hooks in index.ts, secondOpinion*.ts, askRunner.ts,
  the e2e spec and the mock) was reverted and never committed.
- The local tailwind/postcss build files were left uncommitted.
- The probes ran from throwaway commits on the hidden ref `refs/batch/askflake`, which now points at b14ae802 for the
  confirmation soak. Nothing was pushed to main.

## Fix round 1

Commit **3e7fdaa6** (on b14ae802). It fixes the review's I1, I2, M1 and M2:
- **I1:** `solid = software || !webgl`. With no WebGL at all, the card over the 2D map is opaque too. A GPU user who
  picks the 2D map keeps the glass.
- **I2:** an open building's flow dots count as a looping motion, so a map drawn in software keeps its 100 ms pace
  while a building is open.
- **M1:** the opening turn calls `controls.update(dt)`, so it keeps its wall-clock speed at the software pace and at
  any screen rate. At 60 fps it is unchanged.
- **M2:** the mic pulses (Ask, design start), "Drafting your design…" and the clone bar are `motion-safe:animate-pulse`.

### Tests

- New, in threeRenderer.demand.test.ts:
  - "the opening turn keeps its speed at the loop's pace": checks the camera azimuth after 1.6 s on SwiftShader and on
    a GPU.
  - "an open building's flow dots loop at the loop's pace in software...": checks that the dots run at most
    1600/SOFTWARE_LOOP_MS+1 frames over 1600 ms in software and 100 on a GPU. A held key (40 of 40 frames), each step
    of a drag, a hover and a flight are still drawn every frame, and the pace returns once the flight lands.
  - Both fail on b14ae802's renderer: angle 0.0073 against 0.0503, and 100 frames against at most 17.
- New, in WorldView.test.tsx: with no WebGL the card is solid, and a GPU user on the 2D map keeps glass.
- WorldAsk and WorldHome tests: each of the four pulses is pinned to `motion-safe:animate-pulse`.

### Local checks

- tests/renderer/world: 54 files, **1290 tests**, all pass.
- Coverage over `src/renderer/src/world/**` and `src/renderer/src/components/World/**`, which includes every touched
  World and engine file: **100%** statements (6511/6511), branches (3724/3724), functions (1270/1270) and lines
  (5055/5055).
- tests/renderer/worldExport: 7 files, 139 tests, all pass.
- The typechecks for web, node and test are clean. eslint reports no errors.

### Windows soak

Soak run **45392764696** ran 3e7fdaa6 on windows-latest: world-ask.spec.ts and world-visual.spec.ts, 6 copies.
- **Job counts:** the run passed, 24 of 24 e2e jobs plus the model job.
- **world-ask:** passed in all six copies with no retries. 6b passed on the first try each time, in **1.6, 1.8, 1.8,
  2.7, 2.7 and 2.7 s**, and the spec took 34-50 s.
- **world-visual:** 3 of 6 copies passed only on retry. In each, test 3, "this repository (Termpolis) keeps its labels
  apart and its clicks true" (`world-visual.spec.ts:805`), timed out on its first try, at a different step each time
  (:650, :750, :270), and passed on retry.
  - This was already happening before this branch. The same first-try failure at `:805`, at :386, :270 and :741,
    appears in main CI runs 45316689545 (85d95ec2), 45323857321 (93bff27d) and 45371037343 (23977fb8, the branch's
    base).
  - Those runs were on the Linux runners, without this change.
  - I made no code change for it in this round.
