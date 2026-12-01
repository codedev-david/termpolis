# WP-LOOK A2 review (Tasks 3-5): adversarial

Reviewed: `origin/batch/look-a2` at `0df37765` on `origin/main` `e204bb97` (`git diff origin/main...0df37765`, 42 files, +2252/-200). Worktree `termpolis-looka2`, read only.

## Verdict: APPROVE

No blocking items. The app fix (stretch the buffer during a resize, fit it after 150 ms) is correct in every edge case I checked. Both PENDING SIGN-OFF test changes are **sound, not weakenings**: each still fails on the mutations it is meant to catch, and I confirmed that on the CI mutant runs. Below are non-blocking items: two blind spots in the drag check worth tightening, one test gap on main that A2's own comment exposes, and a few small things.

## What I verified (evidence, not claims)

- **Soaks are on the right code.** Each soak's `headSha` is `e204bb97`, because the soaks are dispatched from main's workflow, so I read the checkout ref from each log.
  - Final soaks 45871465763, 45871470046 and 45871473936 checked out `58595e49`. All three are `success`, with 0 failed, 0 retries and 0 flaky on every copy (the macOS copies show 13 passed and 3 skipped by design).
  - The earlier soaks 45867562940, 45867568556 and 45867574914 checked out `57119f20`, also clean.
  - `0df37765` is past `58595e49` by docs and review files only.
- **The mutants ran on mutant shas and went red.**

  | Run | Mutant sha (parent) | Mutation | Result |
  |---|---|---|---|
  | 45867580163 | `a672dc64` (`57119f20`) | `easeInOut` returns k (a linear ease), plus 250 ms of busy work in `drawFrame` within 150 ms of a resize | Red: "flight 0 not eased in at t=…", and the drag test went red (4 and 3 frames over 200 ms) |
  | 45871478214 | `4b4d873a` (`58595e49`) | The same mutations on the final code | Red: the drag test, with frames of 282, 341, 273, 293 and 283 ms |
  | 45871514251 | `12ddf2bd` (`58595e49`) | 250 ms of busy work in the ResizeObserver callback | Red: about 36 frames attributed over 200 ms per copy, against 33-36 long tasks over 200 ms. Attribution catches per-move work almost one for one. |

- **The 200 ms bound is unchanged** (`e2e/world-responsive.spec.ts`, the `f.ms > 200` filter). A new `resizeWorstMs < 16` bound was added. The worst final value was 14.1 ms, on Windows.
- **Coverage, run locally with targeted vitest:**
  - `tests/renderer/world/` (56 files, 1434 tests) gives `src/renderer/src/world/**` **100% / 100% / 100% / 100%** (4491 statements, 2344 branches, 734 functions, 3568 lines). That matches the report.
  - `worldSettings.ts`, `WorldToolbar.tsx` and `WorldView.tsx` are at 100% from their tests.
  - `ipc.ts` as a whole is at 47% from `worldIpc.test.ts` alone, because its other channels are tested elsewhere. The changed line (`ipc.ts:117`, the `isWorldQuality` patch) and its branches are covered.
- **Typecheck:** `tsc` on `tsconfig.node.json` and on `tsconfig.web.json` gives no output.
- **Lint:** eslint on the changed files gives 0 errors and 5 warnings. One of them is new: `WorldToolbar.tsx:109` (react-refresh/only-export-components, for the exported `QUALITY_CHOICES`). The other four are already on main.

## 1. The app fix 2b9f368f (stretch, then fit after `BUFFER_SETTLE_MS`)

`threeRenderer.ts` ~2488-2570 (`resize`, `fitBufferFor`, `resizeNow`, `onRatio`) and `dispose` ~3523.

| Case | Behaviour | OK? |
|---|---|---|
| Before the first frame (`presented === 0`) | `fitBufferFor(false)` fits at once | Yes |
| The pane hidden (size 0, so `size()` clamps it to 1) or shown again | `min(width, height, shown.width, shown.height) <= 1`, so it fits at once | Yes |
| A DPR change | `onRatio` calls `settleBuffer()`, then `fitBuffer()` and `wake()` | Yes |
| Unmount with the timer pending | `dispose` calls `settleBuffer()` after `ro.disconnect()` | Yes |
| The context lost mid-drag | The timer still runs `fitBuffer` (`fitShrunk` returns early on a lost context) and `wake()` is a no-op. `onContextRestored` fits again and redraws. | Yes |
| Paused or covered when the timer fires | The fit runs and `wake()` is a no-op. The next wake draws at the fitted size. | Yes |
| Picking while stretched | `pick()` takes its NDC from `getBoundingClientRect()`, which is the new CSS size. `lens()` and `applyView()` use the new `width` and `height`, so the ray and the projection agree. Only the buffer resolution is stale. | Yes |
| A frame stuck stretched for good | It can't happen. Every stretch arms a timer that only `settleBuffer()` clears, and every caller of that fits right after, except `dispose`. | Yes |
| A single resize (a maximise) | Soft for 150 ms, then fitted, with a frame drawn | Acceptable, and documented in spec §6.1 |
| The labels | `labelRenderer.setSize` runs at once, at the CSS size, which agrees with the camera | Yes |

Non-blocking:

- **N1. `setTier` does not clear a pending settle** (`threeRenderer.ts:3478-3485`). A tier change during the 150 ms window fits now (`fitBuffer`), and then the timer fits again: two reallocations, each 250 ms or more in software. Fix: call `settleBuffer()` at the top of `setTier`, before `fitBuffer()`.
- **N2. No unit test picks while stretched.** The consistency above holds by construction, but nothing pins it. A future change to `pick()` that reads `renderer.getSize()` or `domElement.width` would break it silently. Fix: in `threeRenderer.demand.test.ts` (`drawnView()`), resize a drawn view, pick at a known building's screen point before `BUFFER_SETTLE_MS`, and expect the same id as after the fit.
- **N3. A resize back to the buffer's current size still refits** after 150 ms (`fitBufferFor` doesn't compare with `shown`). Cheap to skip: if `width === shown.width && height === shown.height`, clear the CSS stretch and do no fit.
- **N4. In software, a fit can still run mid-drag** whenever the hand pauses for 150 ms or more. That is a real 250 ms or longer stall for a software user. It is documented in the spec and is by design. Mention it in the sign-off so it is chosen knowingly.

## 2. PENDING SIGN-OFF: the drag e2e moves to long-animation-frame own work, attributed by move proximity

**Verdict: SOUND, not a weakening.**

- It measures the right thing. The long tasks it replaced were measured as the same 200-330 ms with the hand held still (soaks 45862505941 and 45862510698), and their frames named no script. They were the page waiting on the GPU process to finish SwiftShader's previous frame, which a long task can't tell from the drag's own work.
- A frame's own work is its scripts before `renderStart` plus its rendering piece. The rendering piece holds the rAF callbacks with the frame's drawing, the ResizeObserver, style, layout and paint. That is exactly where any per-move app cost lands.
- **Would 250 ms of work per move still fail it? Yes.** Three mutants prove it: 250 ms in the ResizeObserver callback (45871514251, about 36 frames attributed per copy) and 250 ms in drawing (45867580163 and 45871478214).
- The bound is unchanged at 200 ms. A new 16 ms bound on the resize's own cost makes it stricter than before.
- Every long task is still logged, so a regression's evidence stays visible.

Non-blocking blind spots (worth tightening; not caught today):

- **N5. The fit is excluded by timing, not by identity** (`world-responsive.spec.ts:1437`; `during` counts a piece only when a move fell inside it or within `settleMs` before it). So any app work deferred more than 150 ms after the last move (a debounce, a timer, an idle callback) is never attributed, whatever it costs. The deliberate exclusion is only the buffer fit. Fix:
  1. Have the renderer mark the fit (`performance.mark('world-buffer-fit')`, or a probe counter of fit start and end times).
  2. Exclude only the piece that holds that mark.
  3. Count every other piece from the first move to the mouse-up plus a margin.
- **N6. The drawing mutant lines up with the test's window.** Its busy work runs only when `drawFrame` runs within 150 ms of a resize, which is exactly what `during` counts. It proves the frames are attributed, but not that work later than that is caught (see N5).
- **N7. Script entries under 5 ms are not listed in a LoAF.** Many short scripts before `renderStart` (death by a thousand cuts) would add up uncounted, and so would app work that only shows up as GPU wait. Today the 16 ms `resizeWorstMs` bound and the buffer-aspect poll partly cover this. To close it, also bound the summed `scripts[].duration` against `renderStart - startTime`.
- **N8. `const BUFFER_SETTLE_MS = 150` is duplicated** in `e2e/world-responsive.spec.ts:750`. If the app constant changes, the attribution window silently drifts. Read it from the probe (`drawn().perf` or `__termpolis_world`), or import the constant.

## 3. PENDING SIGN-OFF: main's tests ("camera flights ease" in world-visual, "reduced motion" in world-engine)

**Verdict: SOUND, not a weakening.**

**The ease windows change from `[0.05, 0.45]` / `[0.55, 0.95]` to `[0, 0.5]` / `[0.5, 0.95]`** (`world-visual.spec.ts:1163-1164`, exclusive bounds, so t = 0 and 0.5 are left out).

- A cubic ease in and out lies strictly below y = t on (0, 0.5) and strictly above it on (0.5, 1). The new windows are therefore mathematically right, and they check more points than before, not fewer.
- A linear ease still fails. The checks are strict (`toBeLessThan(p.t)` and `toBeGreaterThan(p.t)`), so `eased === t` fails at any point inside a window. Run 45867580163 went red exactly this way.
- The point drawn as the flight begins (t of about 0.003) now counts for the ease in, and 4·0.003³ < 0.003 holds. A linear ease fails there too.
- The snap check (`eased < 1` and the camera short of the end before t = 0.95) and the pooled monotonic and rate checks are unchanged.

**Reduced motion polls for up to 10 s** (`world-engine.spec.ts:171`) on the **motion-on** half, waiting for the ring to turn and the fog to drift.

- A ring frozen by mistake (motion that never starts) never changes, so the poll times out and fails. That half is sound.
- The **freeze** half (`world-engine.spec.ts:165`, `expect(b).toEqual(a)` on two reads 800 ms apart) is unchanged.

**Flake root cause.**

- The failing A2 soaks 45830192658 and 45857087118 (macOS, job (3,2), at `9072911f`) both failed on "no point in the ease-in window [0.05,0.45]". Their pooled points began at t = 0.57 and t = 0.48. That is the slow-first-frame signature the note describes, and the new windows take t = 0.48 and the t of about 0.003 point.
- Slow macOS software frames also predate A2: soak 45728064997, at `d380d99e`, which is on neither main nor A2, drew t = 0.002, then 0.012, then 1. world-visual draws at High on both main (old default `quality ?? 'high'`) and A2 (held `'high'`), so the look being drawn is the same.
- **But "not on main" is thinly supported.** In main's macOS soak 45848879985 the ease test ran in one copy only, job (3,1), where it passed in 11.2 s. Job (3,2) was cancelled, which is why that run's conclusion is `failure`. One clean copy can't tell a 1-in-3 flake from none. The Linux run 45848887176 passed with one flaky test elsewhere, and the Windows run 45848893489 passed.
- So the root cause is plausible, not proven. Since the test change is right on its own merits this doesn't block, but see N10.

Non-blocking:

- **N9. The freeze half of reduced motion can pass vacuously.** It was already like this on main; A2's own comment makes it visible. A2's comment says a busy software runner may draw no frame in 800 ms (45830192658 read the same ring angle 800 ms apart with motion **on**). With no frame drawn, `b` equals `a` whether or not motion is frozen, so a broken reduced-motion setting passes on exactly those runners. Fix: between the two reads, wait until the drawn-frame count (`drawnCounts().presented`, or the frame sampler's count) has risen by 2 or more. Then compare.
- **N10.** If David wants the root cause pinned, a main-only macOS soak of `world-visual.spec.ts` with copies [1, 2, 3] gives main's base rate for "camera flights ease". The cheaper option is to log the first flight frame's duration on both branches.

## 4. Everything else

**Task 3: the governor, tiers and the Quality menu.**

- `qualityGovernor.ts` matches spec §5.1:
  - 2 windows over p95 18.5 ms (High) or 33 ms (Low) drop one tier.
  - A rise needs 10 s of counted time under 10 ms or 20 ms, and happens at most once (`MAX_RISES = 1`).
  - A tier dropped from twice is locked out.
  - A tier the user chose is never changed by the frame times.
  - A restored context and the watchdog step down in either mode.
- Windows of 120 frames or 2 s are cut in the renderer (`countWindow`). Under 30 frames a window is judged only when it covers 1 s or more. That is the documented software case: High drawn in software runs at 3-6 fps.
- The 5 frames skipped after a fit or a stretch come from `breakChain()`, a tier change calls `newWindow()`, and hidden or paused time is not counted.
- `tierBudget.targetsPixels` counts the composer's targets and the bloom chain (half size at Low), as §5 asks.
- The watchdog's tier steps (`createWorldViewer.ts` `onTierRequest`) reset `watched`, `lostTicks` and `shrinkFails` before `setTier`, so a buffer still shrunk at the new tier counts as that tier's first failure. That is correct and matches §5.3 (High, then Low, then Flat, then the 2D map).
- The plan's `createGovernor({ mode: 'auto' | TierName, now })` became `{ mode: 'auto' | 'user' }` with `onWindow(stats, spanMs)` and no clock. That is a reasonable and purer deviation, listed in the report.
- The settings follow the existing pattern: `isWorldQuality` validates the value on parse and on patch (an unknown value reads as `'auto'`), IPC, preload and types.
- **N11.** `WorldView.tsx:750` makes the viewer at Auto and then applies the saved choice when the settings arrive. On a GPU with `'flat'` saved, the first frames draw at High (the composer is built, then freed). In software with `'high'` saved, they draw at Flat first. That is harmless but wasteful. Pass the saved quality at creation once it is known, or accept it.
- **N12.** The new lint warning at `WorldToolbar.tsx:109` (an exported constant in a component file). Move `QUALITY_CHOICES` and `QUALITY_TITLE` next to `WorldQuality` in the engine or a small `quality.ts`, or accept it.

**Task 4: timed damping.** `timedDamping.ts` wraps `controls.update`, so each call takes `easeShare(rate, dt)` and a gap of 0 or less applies nothing. The 15 fps and 60 fps glide-equivalence test pins it.

**Task 5: the line-shot cache.**
- The cache key is the line, the framing and the layout.
- The cache is cleared on draw (`newLayout`), on explode and on `frame()`.
- A resize only re-aims the cached shot. That fits the plan.

## Copy table (new user-visible strings)

| Where | String | Comment |
|---|---|---|
| Toolbar label (`WorldToolbar.tsx`, `<label>` tied to the select) | Quality | Fine |
| Menu choices (`QUALITY_CHOICES`) | Auto · High · Low · Flat | Fine; matches spec §5.1 |
| Tooltip (`QUALITY_TITLE`, `title` on the wrapper) | How much the 3D map draws. Auto lowers it by itself when frames come too slowly. | Accurate but half the story: Auto can also raise it once. Optional: "How much the 3D map draws. Auto picks it from how fast frames come." |

There are no new notices. The watchdog notice is the existing text, now reached after the tier steps.

## Hygiene

- I made no commits, pushes or installs.
- I created the `node_modules` junction with `mklink /J`, used it for vitest, tsc and eslint, and removed it with `cmd /c rmdir`. Main's `node_modules` is intact.
- I left the port 47811 server and `termpolis-holdrev5` alone.

## Round 13 (Opus, aca0bb5e)

### Verdict: LAND AFTER FIXES

The verdict rests on two IMPORTANT findings, R13-1 and R13-2. Neither one corrupts state or hangs the search. Both can land the camera on a wrong look. Codex's Round 14 on the same commit reached R13-1 on its own (its High) and R13-2 (its first Medium). I read the code myself and reached the same conclusions.

### Round 12 findings: all fixed and pinned

| Round 12 finding | Fix in aca0bb5e | Test that fails without it |
|---|---|---|
| High: edit rise changes pick geometry between slices | `tickChanges` (:3831) and `changes.start/keep/stop` go through `movePose`. Floors ease under `movePose(easeFloors)` (:3978), with no EASED floor on the bump. | pickFocus "review edit rise" (:2062). r13 static writes test (:224), which checks that every pick-geometry write sits inside a `movePose` span. r13 "floors easing below EASED" |
| Medium: stopFlight leaves the search alive | `stopFlight` calls `dropLook` before `rig.stop` (:4207) | pickFocus "review cancel" (:2013) |
| Medium: held-look re-save drift | A held look lands as `{pos,target}`, unkept (:2551) | pickFocus :2160 and :2175 |
| Medium: the one-shot path has no wall cap | LOOK_SHOT_MS = 16 and the LOOK_UNITS step cap | pickFocus "review one-shot" (:2260). r13 50 ms task-CPU test (:182) |

### Surviving mutants

- **drain-no-restore: equivalent.** `rayHit` is the only caller of `drain`, and it never runs inside a stepped search, so the units it restores are never read.
- **measure-key-no-tier: equivalent.** A tier change goes through `movePose(tierWorld)` (:1766-1789), which already bumps `poseVersion`.
- **held-always-drop: NOT equivalent.** It is killable under reduced motion (see R13-3).

### Findings

- **IMPORTANT R13-1: a search resumed after a resize keeps the old size.**
  - What goes stale:
    - `lineFit`'s fit, computed once per direction (:2757, :2788, :2808) and reused for every LINE_BACKS and backOff.
    - `endsHidden`'s `a = areaFor(true)`, taken once (:2250).
    - `best.shot`.
  - All three are from before `pauseLook`. On resume, `lens` mixes the new width and height with the old `a`.
  - The landed look then goes straight to `aimAt(keepLine(...))` (:2551). It is never re-aimed and never checked again.
  - Failing scenario: a large world, a line search under way, and the divider dragged from 1200 to 600 wide. The look lands fitted to 1200, and an end falls outside the free area or behind the card.
  - pickFocus :1532 tests only 800 to 790, which is too small to show this.
  - Fix: record the search's size in `looking` and start the search over at the settle if the size changed (the measure is cached per pose). Or run `keptLookHolds` on the landed look before keeping it.
  - Test: 800 to 400 at the settle must match a fresh search at 400.
  - A held check queued before its first step has the same defect (Codex Round 14, Medium 4).
- **IMPORTANT R13-2: `castSteps` yields before the sort but does not re-aim the shared `ray` (:2330).**
  - `aim()` there re-lenses only the scout camera.
  - Hover picks every frame, and a frame always comes between slices. So after this yield, `pickOf`'s first `touches(rec)` (:2898) tests the pointer's ray, not the probe's.
  - Failing scenario: the cap leaves the sort for the next step, the conduit's tube is hit before the endpoint, and the mouse is over the canvas. The end is judged against the wrong ray.
  - Fix: re-run `cast`'s `mouse.set` and `setFromCamera` after the yield, or have `pickOf` call `aim()` on entry.
- **NIT R13-3:** run r13:728 with `setReducedMotion(true)`.
  - With motion on, the re-aim glide keeps `rig.flying()` true, so the test cannot see the held-always-drop mutant.
  - Under reduced motion, a paused host or a lost context, the flight is instant, so `rig.flying()` is false. The mutant then drops the paused check, `framingOpen()` (:1569) is false, and nothing reissues during the drag.
- **NIT R13-4: the shared `m.run` (:2204) is safe only because nothing calls `.return()` on a search generator.** A future `.return()` would leave `spheres` half-filled, and `clearOf`'s cast would then throw. Add a comment, or guard against it.
- **NIT R13-5: a single step can still run past LOOK_UNITS.**
  - The first piece of a step is admitted when `units == 0`, as designed.
  - The hit sort (`full(hits.length)`) is not bounded by the cap.
  - So the bufferFit comment's figure of "the biggest piece is 1440 units" does not hold for the sort.
  - Add a test with a crowded ray, or document the bound.

### What I checked and found sound

- Camera ownership: the wheel and the keys belong to the hand, poseSet is taken at the end of drawFrame, and `frame()` calls `dropLook` before `rig.frame`.
- dispose, explode, a new layout and stopFlight all go through `movePose` or `dropLook`.
- No search starts twice or runs forever.
- The tests check behaviour, apart from the static source scan (:224). That scan is a fair guard for a rule about where code may write.

### Hygiene

Read-only: no edits to code, builds, installs or test runs.

## Round 14 (Opus, 0fad98ce)

### Verdict: LAND AFTER FIXES

One IMPORTANT finding, R14-1, holds the landing. 0fad98ce's removal of the re-aim at a restart is not a no-op. On one path it brings back R13-1's stale-size look. The fix is the three lines 0fad98ce removed, plus a test.

### Round 13 and Codex Round 14 findings

| Finding | Fix | Test that fails without it |
|---|---|---|
| R13-1 / Codex High: a resumed search keeps the old size | `onePose` restarts on a `viewKey` change (:2614, :2625), and the world measure is kept | r14 "paused at {slices 1,4} / {rays 1,2}" checks the result against a search begun at 600. The baseline reads `viewKey` at its first step, so it is a true 600 search. |
| Codex Med 4: a held check queued before its first step | `state = { held: held !== null }` (:2686) | r14 "queued" vs "during" at 500 and 1200. Without the fix, the queued check resumes and checks the 800 look. |
| R13-2 / Codex Med: the shared ray after a yield | `again` re-aims the camera and the ray after every yield in `sortSteps` and `pickOf` (:2335) | r14 pointer-pick test |
| R13-5 / Codex Med: the sort is not capped | `sortSteps` (:2349) | r14 20000-hit test (the old code makes a step of more than 20000 units) |
| R13-3 | r13:728 now runs under reduced motion too | it is the test |
| R13-4 | a comment at :2111 | none needed |

### Merge sort (:2349)

The sort is correct and stable. Equal distances stay in one natural run, ties take the left run first, and an odd run is copied as it is. Empty and single-hit inputs return at once. All of its state lives in the generator, and `hits` is never written to. A pick during a pause works on its own `ray` and `mouse`, and `again` restores both. A resize or a pose change mid-merge forgets the generator at the next step. Nothing calls `.return()`, so `m.run` stays intact. The cost is n units for a single batch, plus n units for each merge pass.

### The 0fad98ce removals

- **`best.shot = null`: a no-op.** `best` is read only at the end of the slice that writes it (:2586, :2700), and views and poses change only between slices. A stale `best.shot` only stops :2821 from writing, and nothing reads `best` after that.
- **The re-aim in `start()`: NOT a no-op.** See R14-1.

### Findings

- **IMPORTANT R14-1: a check that failed and went on to search restarts on the stale look (:2684, :2734, :2625).**
  - When the kept look fails, `lineLook` sets `state.held = false` and searches.
  - A resize then pauses it. At the settle, `lineShot` sees `held` false and resumes the search instead of dropping it (:2652).
  - `onePose` sees the new view and calls `start()`. That sets `state.held = true` and checks `held.shot` again, which was re-aimed to the old view.
  - Scenario: at 800 wide, a card opens and the re-aimed look fails `endsHidden` because an end is behind the card. The search is under way when the divider is dragged to 1200. At the settle, the 800-fitted shot passes at 1200 and lands as `{pos,target}`, unkept and farther out than a fresh check would put it.
  - This also makes the comment at :2680-2683 wrong.
  - Fix: re-aim `kept` in `start()`, as 5577d603 did.
  - Test: make a check fail, resize mid-search, let the size hold, and compare with resizing first and then opening the card.
- **NIT R14-2: continuous drag.** The search never runs while the 150 ms settle keeps re-arming (:3283, `lookSlice`). It restarts at each settle and lands once the size holds. That is acceptable, and the starvation predates Round 14. Document and pin it as Codex R15 ruled.
- **NIT R14-3:** the `hits.find` and the edge loop in `pickOf` (:2941) skip non-edge hits without charging units (Codex R15). That makes bufferFit's claim that a step goes past the cap only by its first piece inexact. The cost is small in practice.
- **NIT R14-4:** the tie test compares final poses (Codex R15 LOW). Assert the merged order directly.

### Hygiene

Read-only: no edits to code, builds, installs or test runs.
