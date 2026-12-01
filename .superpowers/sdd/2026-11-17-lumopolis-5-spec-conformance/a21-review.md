# A2.1 adversarial review

Branch `origin/batch/look-a2-1` at a03b9e05e87df3d0b8e4723ec69bdf2a693c2ee6, on main 68345c52. Reviewed 2026-11-26 in a throwaway worktree (`../termpolis-reva21`, removed afterwards). Line numbers are the branch's.

**Verdict: land after fixes.** The renderer change is clean: no use-after-dispose, no double dispose and no leak, and every mutant I tried is killed by the unit tests. The drag check is honest in how it aligns the clocks and falls back, and it is fail-closed. It has two real holes, and both are in the direction the change loosened. (1) A resize no longer has any wall bound short of 500 ms, and only waits in the `gpu` and `ipc` categories are charged. (2) The fit's task, the largest per-move cost in software, is not bounded at all. Both have cheap fixes (I-1, I-2). The copy is accurate and marked. None of the 8 load-only failures is in a file the branch touches.

## Findings

### Important

**I-1. A resize, or a task, blocked on a wait the trace does not name is charged almost nothing, and a resize now has no wall bound below 500 ms.**
`e2e/world-responsive.spec.ts:808-813` (`waits` counts only events whose category is `gpu` or `ipc`), `:821-828` (resize own = min(wall, thread time within + waits)), `:830-837` (task own = RunTask tdur + waits), `:1545` (resize own < 16), `:1547-1548` (task own ≤ 200, non-fit wall ≤ 500). Main's `resizeWorstMs < 16` on the app's wall clock (main :1449) is gone, so the only wall bound left on a resize is the 500 ms wall rule on the long task that holds it.

- Proven with a scratch copy of `ownTimes` and a synthetic trace (vitest, test S1). A 121 ms resize inside a 121.5 ms task, blocked 120 ms on a `mojom`-category sync call with 0.01 ms of thread time, comes out as resize own 0.6 ms and task own 0.9 ms. It passes "each resize under 16 ms of its own" and "no task over 200 ms of its own", and 121 < 500 passes the wall rule. The same wait in the `gpu` category is charged (S2), so the hole is exactly the category allowlist.
- Concrete scenarios that land in it:
  - (a) A future change puts a synchronous preload call (`ipcRenderer.sendSync`, as at `src/preload/index.ts:408,413`) on the resize or label path. I could not show that Electron's sync IPC emits an `ipc`-category event with a wall-minus-thread gap. The check must not depend on that.
  - (b) The main thread blocking in the compositor commit (the `cc` category, not traced). An example is the label layer growing composited layers during the drag.
  - (c) A join on a helper thread or a `base::WaitableEvent` wait, which is in neither category.
- Any of these adds 16-499 ms of wall to a resize, or up to 499 ms to a task, and the check stays green. Main's check failed it at 16 ms.
- It also leaves the report's finding open: "on the windows-latest runner SwiftShader's frame presentation takes the CPU from the page". The 210-219 ms Windows tasks ran 13-39 ms on the thread's clock, and other Windows tasks ran 75 ms on the wall with 12.9 ms own, a 17% share. m2 shows a 28-71% share under contention. Without a trace of the remainder, part of the gap could be an untraced wait rather than a runner that took the CPU. The check as written cannot tell the two apart.
- Fix (either or both):
  - Put back a wall backstop on resizes well above the measured worst and well below 500. The report's worst was 26.2 ms on the wall across 24 Windows drags, so for example each resize under 100 ms on the wall.
  - Add `base` (and `cc`, `mojom`) to `DRAG_TRACE` and count `WaitableEvent::Wait`, the sync-call events and the commit waits as waits.
  - Mark the new bound PENDING SIGN-OFF with the other numbers.

**I-2. The fit's task is left out of every bound, and in software it is most of the drag's main-thread cost.**
`e2e/world-responsive.spec.ts:1530` (a long task holding a `BUFFER_FIT_MEASURE` span is `fit`), `:1535` (`others` drops them), `:1536` (only `others` go to `ownTimes`), `:1546` (the only check on fits is `fitCount > 0`).

- In the Windows soak 45937511354 each drag named 35-36 fits. The moves are 545-678 ms apart, more than BUFFER_SETTLE_MS (150), so the settle timer fires after nearly every move. The fit tasks ran 51-205 ms on the wall, and the report gives 186-594 ms for the fit task in software.
- Scenario: a regression in `fitBuffer` (say it reallocates the composer's targets twice, or recompiles a pass) makes every fit 400 ms of CPU. A second scenario: any work that ends up in the settle timer's callback, before or after the fit, such as a geometry rebuild or a label relayout. The check stays green on all three OSes, because every task that holds a fit measure is waved through on both the 200 own rule and the 500 wall rule.
- Fix: run the fit tasks through `ownTimes` too, and bound their thread time without the GPU waits. The fence wait is legitimately long in software, but the CPU is not. Use 200 ms, or a per-OS number from the soaks. Add a generous wall ceiling as well, for example 1000 ms against the 594 measured. Mark both PENDING SIGN-OFF.

### Minor

**m-1. The "clocks agree to a millisecond" assertion cannot fail.** `:1544` with `:787-804` (pairing). A pair is taken only within 0.5 ms of the voted offset (`:799`), so `spread` (the widest less the narrowest offset, `:804`) is under 1.0 by construction. In scratch test S3, half the spans sit 0.45 ms off and the spread is 0.45; two at -0.49 and +0.49 would give 0.98 and still pass. It catches only NaN, and `traced >= ceil(n/2)` (`:1543`) already catches that. Drop it, or measure the spread before filtering.

**m-2. The task own threshold leaves a 50 ms margin over the CPU mutant.** `:1547`. m2c (250 ms of calibrated CPU) is RED at 245-345 ms own. A 150-199 ms CPU regression in a timer passes on every OS. Main's long-animation-frame check could not see a timer's work at all on file:// pages, so this is not a loosening against main. Still, the sign-off should know that the real threshold is "200 ms of CPU in one task".

**m-3. m2 (a 250 ms busy loop on the wall) escaping is acceptable as a model, with a caveat.** A real regression costs a fixed amount of CPU, and m2c is the right stand-in for one. m2 passes because the runner gave the loop only 128-178 ms of CPU. The caveat is I-1: the check charges "the page's CPU plus the waits it can name". "The page's CPU" alone would be wrong, because the 500 ms wall rule is the only backstop for everything else.

**m-4. The outgrown-material unit test covers the box batches only.** `tests/renderer/world/threeRenderer.scene.test.ts` (the test "an outgrown batch hands its material to the bigger one"). The packet batches share `dropBatch` and the `im ? dropBatch(im) : make()` line (`threeRenderer.ts:2949`), so the mutants below still cover them. A packet case would pin it if the paths ever split.

**m-5. `programOf` is not three.js's cacheKey.** `batching.ts` keys by type, transparent, blending, side, vertexColors, fog and customProgramCacheKey. three's key also includes the instancing and morph and skinning parameters and the renderer's state. A wrong key only keeps a material that is not needed, or frees one that would have been reused. That affects performance, not correctness, and the set is bounded (one per key, about 16 at most).

**m-6. After a lost context is restored, the kept materials hold no built program.** `onContextRestored` → `draw(lastModel)` reuses `instPool`. The kept materials are recompiled on first use, as any material is. That is harmless and costs performance only. It is worth a line in note (10).

**m-7. `resizeNextMs` is production state read only by a log line.** `threeRenderer.ts:954, 2536-2538, 3601`. It is cheap. Drop it, or have a check assert on it.

**m-8. If `composer.render` or `renderer.render` throws, `freeRetired()` (`:3366`) is skipped for that frame.** The retired materials then wait for the next frame or for `dispose` (`:3648-3652`). This is bounded and not a leak.

## Question by question

1. **Renderer correctness.**
   - Every material sits in exactly one place: a live batch, `keepers` (`:2978-2984`, one per `programOf` key) or `retiredMats` (`:2985-2989`).
   - `dropBatch` (`:2990`) no longer disposes; it hands back the material. The outgrown path passes it to the bigger batch (`:2949`). The regroup path keeps it (`:3037`), and the older keeper is retired.
   - The retired materials are freed after the frame's render (`:3366`). Freeing after the draw that last used them is legal GL.
   - `dispose` retires the pool's materials and the keepers, then frees them (`:3648-3652`).
   - A theme switch and a world redraw both go through the regroup path. A world close goes through `dispose`.
   - Two batches never share one material: a material handed on leaves its batch first. Nothing is disposed twice (M10 checks this).
   - Every mutant below is RED.
2. **Is the drag check honest?** The clock alignment and the fallbacks are sound, and they fail closed:
   - A resize the trace dropped is timed on the wall (S4).
   - A dropped resize next to another of equal length is not paired with it (S5).
   - A task with no matching RunTask is timed on the wall, and an offset of NaN means nothing is traced, which fails `traced`.
   - A fallback never lowers a number: own is at most wall, and a fallback is wall.

   The 500 ms wall ceiling is the right kind of backstop, but at the wrong size for resizes (I-1), and it does not apply to the fit (I-2). GC, style, layout and the label pass run on the main thread and are counted in the thread time. Work only in the compositor or the GPU process was not caught by main's check either, so that gap is not new. A wait in the main thread outside `gpu` and `ipc` is new: I-1.
3. **The loosening.**
   - Resizes went from under 16 ms on the wall to under 16 ms of thread time plus named waits.
   - Main's "no frame over 200 ms of its own work" became 200 ms own plus 500 ms wall per long task, with fits exempt.
   - Stricter now: the window runs to 1.5 s after the mouse-up, timers' work is seen (main's file:// long-animation-frame check could not see it), and a slow resize is no longer allowed 32 ms.
   - The thread-clock basis is justified for the CPU share the runner takes, which m2 and m2c show. It is not justified as written for waits the trace cannot see (I-1). The fit exemption is new and is not bounded (I-2).
   - Everything is marked PENDING SIGN-OFF: plan note (10), the spec comment at `:1402-1416` and `ownTimes`' doc at `:761`. Nothing else in the file changed its bound.
4. **Copy.**
   - `QUALITY_TITLE` (`qualityChoices.ts:15`) reads "How much the 3D map draws. Auto lowers it when frames come too slowly, and can raise it once when they stay fast." It does not say "Lumopolis". That is correct: the naming rule is about the product's name, and this is a description in line with the existing "3D map" copy.
   - It is accurate. `qualityGovernor.ts` lowers on frame times only in auto mode, rises one step after `RISE_HOLD_MS` of fast windows, `MAX_RISES = 1`, and never rises into a tier that was locked out, so "can" is right.
   - "Once" means once per governor, and a governor is made with each renderer (`createWorldViewer.ts:396`). That is once per world opened, not once per app session. Fine for a tooltip.
   - It is marked PENDING SIGN-OFF at `qualityChoices.ts:6` and pinned by `WorldParts.test.tsx`.
5. **The 8 load-only failures** are in accountsChooserE2eMock, codeIngest, mainDisconnectAgentsExit, worldGitHttps and worldScenarios. The branch touches none of these files, and none of them imports a source file the branch changed. They are not related.

## Mutants (mine, run in the worktree, targeted vitest)

| ID | Mutant (file) | Test file | Result |
|---|---|---|---|
| M1 | `dropBatch` disposes the material again (threeRenderer) | threeRenderer.scene | RED (2: outgrown, keepers) |
| M2 | the outgrown path makes a new material and leaks the old one | scene | RED (outgrown) |
| M3 | the outgrown path also retires the material it handed on (use-after-dispose) | scene | RED (outgrown) |
| M4 | `keepProgram` disposes the old keeper at once, before the frame's render | scene | RED (keepers) |
| M5 | `freeRetired()` never called in `drawFrame` | scene | RED (keepers) |
| M6 | `keepProgram` never retires the old keeper (leak) | scene | RED (keepers) |
| M7 | `keepProgram` keeps the old keeper and retires the new one | scene | RED (keepers) |
| M8 | `dispose` leaves out the keepers | scene | RED (keepers) |
| M9 | `dispose` leaves out the pool's materials | scene | RED (closing frees) |
| M10 | `dispose` retires every keeper twice (double dispose) | scene | RED (keepers) |
| M11 | the regroup path retires instead of keeping | scene | RED (keepers) |
| M12 | `dispose` never calls `freeRetired` | scene | RED (2) |
| M13 | `programOf` drops `fog` from the key (batching) | batching | RED (programOf) |
| M14 | `RESIZE_MEASURE` named outside a frame-time window | threeRenderer.demand | RED (2) |

Baseline before the mutants: scene, batching, demand and WorldParts, 162/162 pass. Each mutant was reverted with `git checkout`.

The drag-check scratch tests (a copy of `ownTimes` with synthetic traces, deleted afterwards):

| ID | Scenario | Result |
|---|---|---|
| S1 | a 120 ms wait in an untraced category inside a resize | charged 0.6 ms (resize) and 0.9 ms (task): **passes every rule** (I-1) |
| S2 | the same wait in `gpu` | charged > 100 ms: fails, as it should |
| S3 | half the spans 0.45 ms off the page's clock | spread 0.45 < 1: the assertion cannot fail (m-1) |
| S4 | a resize the trace dropped | timed on the wall (fails closed) |
| S5 | a dropped resize next to an equal one | not paired with it; 39 of 40 traced |

Implementer's mutants (from the report, not rerun here, since e2e runs only in CI):

| Mutant | Result |
|---|---|
| m1c, 20 ms of CPU per resize | RED |
| m1, 20 ms wall per resize | RED |
| m2c, 250 ms CPU timer | RED on 3 OSes |
| m3, 300 ms of GPU frames | RED |
| m2, 250 ms wall loop | **escapes** on Windows (m-3) |
| R1-R8, the resize measure | RED |
| N1, N2, N9, fence and names mutants | RED |

No mutant targets I-1 or I-2. A mutant soak should go with each fix:

- I-1: a 100 ms synchronous call to the main process inside the resize, made in a diag branch with a test-only preload call to a handler that sleeps.
- I-2: 300 ms of calibrated CPU inside the settle timer's callback.

## Round 2 (a03b9e05..e30760ce)

Reviewed at e30760ce on batch/look-a2-1 (main 68345c52), together with Codex's a21-codex-review.md, the report (wp-look-a2-report.md, the A2.1 fixes section) and plan note (10). I read the scorer, its tests, the spec's drag test and the renderer diff, and checked the CI logs of diag run 45943524157 and soaks 45943499189, 45943514479 and 45944088435. I also ran 19 mutants of dragTrace.ts (D1-D19) and four scratch tests (F1-F4) against the unit file. Both were deleted afterwards, and the worktree is clean.

**Verdict: land after one fix (I2-1).** Round 1's I-1 and I-2 are closed for CPU, and so are Codex's three majors. One hole remains: a fit's task can block for any length of time on a non-GPU wait and pass every rule. The rest is minor.

### I2-1 (Important): a fit's wall rule excuses every named wait, not only the GPU's

`dragVerdict` checks fits with `x.wall - x.waited > limits.fitWall`. `waited` sums every `isWait` event in the RunTask: gpu and ipc events, plus anything named Wait, Sync or Blocking in any category. The rule's own text, in DRAG_LIMITS and plan note (10), says only "its waits on the GPU left out".

- **F1 (scratch test, passes, so the hole is real).** A fit task is 3010 ms on the wall with 8 ms of thread time, and holds an `ElectronApiIPC::MessageSync` (mojom) and a `ScopedBlockingCallWithBaseSyncPrimitives` (base) of 3000 ms. That is how diag 45943524157 traced a sync IPC. It scores `{wall: 3010, cpu: 8, waited: 2999.8}`, and **no check fails**.
- So a settle callback that makes a sync call to the main process, or waits on a lock or event, is bounded by nothing except the 7000 ms pointer gap. That gap applies only to fits during the drag. The fit after the mouse-up, which is inside the long-task window, has no bound at all.
- This is the same class as Round 1's I-2: the fit's exemption covers more than the GPU. It is now closed for CPU but still open for blocking.
- **Fix:**
  - For the fit wall rule, subtract only the gpu-category waits: disjoint `gpu` events in the RunTask, which hold WaitForCmd, CommandBufferHelper::Finish, WaitForGetOffset and GpuChannel::WaitForGetOffsetInRange. Leave the name-matched ones out.
  - If ScopedAllowBaseSyncPrimitivesOutsideBlockingScope (base) is needed to reach the soak numbers, excuse only the part of it that a gpu event covers.
  - Re-soak macOS, which saw up to 5204 ms of raw wall in fits.
  - Add unit tests:
    - (a) F1 must fail fitWall;
    - (b) the subtraction itself, which D5 shows is unpinned: a fit of 1500 ms with 1400 ms of gpu waits passes, and one with 0 ms fails;
    - (c) a wait that runs past the RunTask's end counts only inside it, which D11 shows is unpinned. That matters only for fits, where an over-count excuses more.
- **Answer to question 2.** Outside fits, the named-wait rule only adds to own time (own = min(wall, cpu + waited)), so it cannot excuse anything.
  - **CPU is never excused anywhere, fits included.** A wait contributes dur − tdur, so CPU work inside a Sync- or Wait-named event adds 0. F3: 28 ms of CPU in a `SyncLayoutTree` inside a resize is charged 28 ms and fails.
  - **A sync IPC on the resize path is charged as own time, not only caught by the wall ceiling.** F2 (a 290 ms MessageSync in a non-fit task) fails. The implementer's `sync` mutant failed the 16 ms own rule on all three OSes. Diag 45943524157 charged a 35.8 ms resize as 35.8 own (35.2 waited) and failed it.
  - So the 100 ms wall is the backstop only for waits the trace does not name. See m2-1.

### Question 1: are the earlier findings closed?

| Finding | Status | Evidence |
|---|---|---|
| I-1 (waits in untraced categories; no resize wall bound) | Closed, with residual m2-1 | mojom, base and cc are traced. Named waits are charged. Resize wall < 100. My S1 now fails (as F2). D1, D3 and D13 are killed. |
| I-2 (fit task unbounded) | Closed for CPU. **Open for non-GPU blocking (I2-1)** | fitCpu is on the whole RunTask's tdur (D6 and D18 killed). The fit600 mutant is RED on 3 OSes. |
| Codex 1 (500 ms wall too lax; frames and gap only logged) | Closed | Task wall 350 (D4 killed). The gap is asserted (D9 killed). Frames stay logged, which is justified: SwiftShader draws 0-1 frames in a macOS drag. |
| Codex 2 (identical nested slices subtracted twice) | Closed | `disjoint` plus twin-slice tests. D2 (no disjoint) is killed by 3 tests. D10 is killed. |
| Codex 3 (fit exemption covers the whole task) | Closed for CPU. Open for blocking (I2-1) | As for I-2. |
| Codex minors (vacuous spread; named = count) | Closed | Spread is logged only. named === resizeCount is asserted (D8 killed). The `drop` mutant is RED on 3 OSes. |
| Renderer minors (programOf, double dispose, array copies) | Closed | The comments are narrowed. The free count and in-place-points tests kill the cited mutants (per the report; not rerun here). |

### Question 3: is the 7000 ms pointer gap meaningful?

It is not vacuous, but it is weak.

- It catches what the long-task rules cannot: a stall outside the renderer's main thread (input routing, the compositor, a hung GPU process) during which the page handles no move. D9 (>= instead of >) is killed, so the comparison is pinned.
- Normal worst gaps, from the soaks in note (10) and the diag runs: 3346 ms on Windows (2749 and 2143 in 45943524157), 4626 on macOS and 951 on ubuntu. One limit of 7000 therefore misses a stall that adds less than about 2.4 s on macOS, 3.6 s on Windows and 6 s on ubuntu.
- It covers only the drag, so it does nothing for the fits after the mouse-up.
- **m2-2:** use per-OS limits, about 2× each OS's soak worst (for example about 2000 on ubuntu and about 7000 on Windows and macOS), or record why one limit is enough. D16 (gap 70000) survives, so the value is not pinned either.

### Question 4: are the unit tests real?

- All 17 tests pass at e30760ce.
- **The old scorer.** I ported a03b9e05's scorer: the old categories, only the outermost slice subtracted, the old rules, the spread asserted, a 500 ms wall and fits exempt. On that port **13 of the 17 fail and 4 pass**: the `disjoint` unit, clock alignment, "charges a long task its thread time and its waits", and the quiet drag. The report says 15 fail, and that the two that pass are the quiet drag and the custom-limits plumbing. The count depends on how the old scorer is ported. The substance holds: every behavior change has at least one test that fails on the old scorer.
- **Mutants of the new scorer** (one change each, the unit file only):

| ID | Mutant | Result |
|---|---|---|
| D1 | no name rule in isWait | killed (3) |
| D2 | no disjoint | killed (3) |
| D3 | no resize wall rule | killed (1) |
| D4 | task wall 500 | killed (1) |
| **D5** | **fit wall on the raw wall (waits not subtracted)** | **survives** |
| D6 | fitCpu on own instead of cpu | killed (1) |
| D7 | fits counted in the others | killed (1) |
| D8 | no named = count rule | killed (1) |
| D9 | gap >= | killed (1) |
| D10 | `within` subtracts only the work before | killed (1) |
| **D11** | **waits not bounded at the task's end** | **survives** |
| D12 | fitCpu without `matched` | killed (1) |
| D13 | category regex unanchored | killed (1) |
| D14 | task wall 449 | survives |
| D15 | fit wall 1499 | survives |
| D16 | gap 70000 | survives |
| D17 | resize wall 120 | survives |
| D18 | task cpu halved | killed (5) |
| D19 | no fits-traced rule | killed (1) |

- D5 and D11 belong with I2-1's tests.
- **m2-3:** D14-D17 show the limit values are not pinned. The tests use values far from the limits. Since every limit is PENDING SIGN-OFF, add one `expect(DRAG_LIMITS).toEqual({...})`, so that a change of limit must touch a test and shows up in review.

### Question 5: is each loosening marked PENDING SIGN-OFF?

Yes, in four places: plan note (10) ("After the A2.1 reviews (2026-11-27), PENDING SIGN-OFF", with each limit's numbers), the dragTrace.ts header, the DRAG_LIMITS doc ("look plan A2.1 note (10), PENDING SIGN-OFF"), and the spec's drag-test comment. The loosenings it covers:

- fits judged on thread time with GPU waits left out;
- fit wall 1000 beyond waits;
- task wall 350;
- resize wall 100;
- gap 7000;
- frames and spread logged, not asserted.

When I2-1 is fixed, the DRAG_LIMITS fitWall text will match what the code does.

### Minors (Round 2)

- **m2-1:** a resize blocked 16-100 ms on a wait the trace does not name still passes (F4: a 90.5 ms resize with 1.2 ms of thread time breaks no rule). Main's rule was 16 ms on the wall. This is now narrow, because mojom, base, cc, gpu and ipc are traced and the Wait, Sync and Blocking names are charged. Accept it and note it in (10), or bring resizeWall down toward the soak worst, which is 26.2 ms on Windows (for example 50).
- **m2-2:** the gap limit (see question 3).
- **m2-3:** limit values unpinned (D14-D17; see question 4).

Scratch tests F1-F4 (a synthetic trace in the unit file's style, run once and deleted):

| ID | Scenario | Result |
|---|---|---|
| F1 | a fit task blocked 3000 ms in MessageSync and ScopedBlockingCallWithBaseSyncPrimitives | **no rule fails** (I2-1) |
| F2 | a 290 ms MessageSync in a non-fit task | fails (charged as own) |
| F3 | 28 ms of CPU in a SyncLayoutTree inside a resize | charged 28 ms, fails |
| F4 | a 90.5 ms resize with an unnamed wait | no rule fails (m2-1) |

## Round 3 (e30760ce..c0b8626a)

Reviewed in a detached worktree at c0b8626a. `tests/scripts/dragTrace.test.ts` passes 30 of 30. I ran 12 mutants of my own and 8 scratch adversarial cases (F1 to F4 from Round 2, moved to the new interface, plus G1 to G3). I read the CI logs of 22 runs on 3 OSes for the gap and fit-wall worsts.

**Verdict: land after one Important fix (I3-1: give the fit ceiling per-OS limits).** I2-1 and Codex's three majors are closed.

### Q1: Are I2-1 and Codex's majors closed?

Yes, all of them.

- **I2-1/F1 is closed.** The fit wall rule now subtracts only GPU waits (`x.wall - x.gpu`). My F1 (a 3010 ms fit blocked in `ElectronApiIPC::MessageSync`) now fails. The CI fitblock mutant is RED on all 3 OSes.
- **F4/m2-1 is closed.** A 90.5 ms resize with an unnamed wait now fails `resizeWall` 50.
- **The unmatched fit is charged.** A fit the trace dropped gets cpu = wall, and the check fails closed.
- **Waits are union-merged.** `waitedIn` takes the union, cut to the span, less the thread time of the outermost waits, pro rata. Of two waits with the same bounds, it keeps the one with more thread time.
- **The fit wall counts GPU waits only.** Its `isGpu` matches by category alone.
- **D5 and D11 are now killed** by the new tests.

### Q2: Are the limits justified?

**Fit walls (ms, top values per run):**

| OS | Worst values (run) |
|---|---|
| macOS | 5204 and 4429 (45933131129); 3323 (45934731513); 1154; 927; 880 (c0b8626a soak) |
| Windows | 457 (45934725342); 438; 385; 277; 260 (c0b8626a soak) |
| ubuntu | 518 (45933127072); 437; 417; 336; 321 (c0b8626a soak) |

**Widest pointer gaps (ms):**

| OS | Worst values | Limit |
|---|---|---|
| Windows | 3346, 3339, 2649, 1864; latest soak 621 | 5000 |
| macOS | 4626, 3654, 1431; latest soak 1135 | 7000 |
| ubuntu | 951, 772, 614; latest soak 426 | 2000 |

The worst values come from the early forms of the check (faaac5a2..67ce74e7). Between those commits the renderer is essentially unchanged; only the check and the plan changed. So the worsts are runner variance and count as legitimate flake data.

- **The gaps (5000/7000/2000) are justified.** Each is about 1.5x its OS's worst (2.1x on ubuntu). They are flake guards and a weak harness-level backstop, nothing more. The gap is the only rule that sees a stall outside the renderer main thread, such as a browser-process or GPU-process hang. Any stall on the main thread during the drag is already held to 200/350 ms (tasks) or 16/50 ms (resizes). I would keep these numbers.
- **The fit ceiling of 8000 for every OS is too loose on Windows and ubuntu. This is I3-1, Important.** The 8000 ms ceiling is the macOS worst (5204) times 1.5. On Windows and ubuntu it is 15 to 17 times the observed worst (457 and 518). The ceiling is the only bound on the GPU-wait part of a fit, so a fit that only waits on the GPU passes every rule up to 8 s. My scratch case G1 confirms this: a post-release fit with 7900 ms of `WaitForGetOffsetInRange` (cat gpu) and 4 ms of thread time passes every rule on linux, win32 and darwin, and so does a 1600 ms one on linux.
  - Real regressions of this kind would pass on Windows and ubuntu: a buffer sized 4x too large, a `gl.finish()` or `readPixels` per fit, or a fit that renders more passes. Each would take a 450 ms Windows fit into the 1.5 to 3 s range and stay green.
  - Fits during the drag are bounded by the gap. The fit after the release is not, and that is the one the user waits on.
  - **What I would set:** `fitCeiling: { win32: 2000, linux: 2000, darwin: 8000 }`, about 4x the Windows and ubuntu worsts. An unnamed OS should take the widest, as with `gap`. Record it PENDING SIGN-OFF in note (10), next to the gap numbers.
- `fitCpu` 200, `fitWall` 1000 (non-GPU part), `resizeWall` 50 and `taskWall` 350 are well inside the data and need no change.

### Q3: Is resize coverage at 80% sound?

**Yes.** A resize the trace drops is charged its wall (own = wall), which is stricter than its own time, so the share is not a safety rule. It is a sanity check that the offset and pairing found the resizes at all.

- The macOS worst was 35 of 39 traced (89.7%), and 37 of 40 in a soak. At 80%, ceil(0.8 × 40) = 32 leaves 4 more drops of margin. That is enough without being so low that a broken offset (which traces about 0) passes.
- **m3-1 (minor):** `e2e/world-responsive.spec.ts:1323` still says "at least 90% of them are in the trace" for resizes. Line 1327's 90% for fits is correct.

### Q4: Unmatched fits, pid+id pairing and union waits

All three work.

- **Unmatched fit (cpu = wall, gpu = 0):** it fails closed. A dropped fit over 200 ms fails `fitCpu` whatever the share says, and G2 shows that even a 150 ms dropped fit fails, because of the share (0/1 < ceil(0.9)).
  - **m3-2 (flake watch, not a defect):** with few fits, any single dropped fit fails the check (ceil(0.9 × n) = n for n < 10). macOS fits run 500 to 5000 ms and every one was traced in the soaks. If a macOS flake ever shows "traced/fits 7/8", the cause is the share, not the page. G3 reproduces that message.
- **pid+id pairing and main-thread voting:** correct. An end pairs only with a begin of the same pid and id, and only pairs on the voted main key count.
- **waitedIn:** correct. Mutants of its pro rata extension (R1), its cut to the span (R3) and its tie-break on thread time (R12) are all killed.

**My mutants** (in addition to the team's 21):

| Id | Mutant | Result |
|---|---|---|
| R1 | extension adds its whole thread time, not pro rata | killed (1) |
| R2 | `close` counts half the thread time | killed (7) |
| R3 | cut wait keeps its whole thread time | killed (1) |
| R4 | unmatched fit charged as all GPU wait | killed (3) |
| R5 | fit share uses floor | killed (1) |
| R6 | resize share uses floor | **survives** |
| R7 | `fitsNamed` counts only fits that start in the window | killed (1) |
| R8 | unnamed OS gets darwin's gap | survives (equivalent: darwin is the max) |
| R9 | main-key vote tie-break `>=` | **survives** |
| R10 | ceiling only on matched fits | survives (equivalent: an unmatched fit over 8000 already fails `fitCpu`) |
| R11 | `isGpu` also matches `Scoped*` by name | killed (1) |
| R12 | no thread-time tie-break on equal waits | killed (2) |

- **m3-3 (minor):** R6 survives because the only share test uses n = 10, where floor(8) and ceil(8) agree. A test at n = 39 would kill it: ceil(31.2) = 32 and floor = 31.
- R9 survives because no test has two thread keys with equal vote counts. That is low risk, but a one-line test would pin which key wins.

### Q5: Is everything loosened marked PENDING SIGN-OFF?

**Yes.** The plan's "After the Round 2 reviews (2026-11-27), PENDING SIGN-OFF" paragraph records each new number with its source run:

- fitCeiling 8000 (5204 × 1.5);
- tracedResizes 80% (35 of 39, 37 of 40);
- tracedFits 90%;
- gaps 5000/7000/2000 (from 3346/4626/951);
- resizeWall 50.

The `DRAG_LIMITS` doc comment (`dragTrace.ts:172`), the file header, the OwnTime doc and the spec comment all point to note (10) as PENDING SIGN-OFF. The Round 2 "15 of 17" claim is corrected to 13. The I3-1 per-OS ceiling should be added there too.

### Round 3 findings

- **I3-1 (Important):** fitCeiling 8000 for every OS lets a post-release fit spend up to 8 s waiting on the GPU on Windows and ubuntu, where the worst seen is under 520 ms (G1). Make it per-OS, `{ win32: 2000, linux: 2000, darwin: 8000 }`, with a test that a 2500 ms GPU-wait fit fails on linux and passes on darwin.
- **m3-1:** the stale 90% resize comment at `world-responsive.spec.ts:1323`.
- **m3-2:** with fewer than 10 fits, a single dropped fit fails the check. This is a flake watch for macOS.
- **m3-3:** mutants R6 and R9 survive. Add tests for the resize share at n = 39 and for the vote tie.

## Round 4 (c0b8626a..f70a6aad)

Reviewed in a detached worktree at f70a6aad.

- `tests/scripts/dragTrace.test.ts` passes 37 of 37.
- I re-ran the two mutants that survived Round 3 and 17 new mutants on the new code.
- I added 23 scratch probes (since removed): 13 call `waitedIn` directly in both modes; 10 call `dragVerdict` for the per-OS ceiling and `fitsDropped`.
- I did not re-read CI. The e2e mutant and soak results below are the implementer's.

**Verdict: land.** I3-1 and Codex's two Round 3 majors are closed. 'least'/'most' is sound in every probe. `fitsDropped` 1 cannot hide a slow fit. Dropping the tie-break is safe. Rulings (e) and (f) hold. What is left is minor. The one to settle before sign-off is the macOS ceiling's 15% margin (m4-1).

### Q1: Are I3-1 and the Codex majors closed?

Yes.

- **I3-1 is closed.** `fitCeiling` is `{ win32: 2000, darwin: 6000, linux: 2000 }`, and an OS not named in it gets the widest. Probes on a fit after the release that only waits on the GPU:
  - 2100 ms fails on linux and win32; 1900 ms passes on linux.
  - 5900 ms passes on darwin and 6100 ms fails.
  - 5900 ms passes on an unnamed OS (freebsd), which gets 6000.
  - Mutants that raise linux or win32 to 3000 (N15, N16) are killed.
- **Codex major A (the 8000 ms post-release fit) is closed** on Windows and ubuntu, by I3-1. On macOS a fit of up to 6 s that only waits on the GPU still passes; note (10)(a) records that as deliberate.
- **Codex major B (pro-rated thread time in an overlap) is closed.** [0,600] with tdur 0 plus [400,1000] with tdur 150 now credits 850 GPU-waited ms (P1). A GPU slice with tdur 300 nested in an outer slice with no tdur credits 700, not 1000 (P2).
- **Codex's minor on resize coverage is closed.** The share counts `matched` resizes, and the spec comment now says 80%, which closes m3-1.

### Q2: Is 'least'/'most' sound?

Yes. The bounds hold:

- **A cut wait** keeps at least `tdur - (dur - kept)` of its thread time and at most `min(tdur, kept)`.
- **An extension** adds at most `min(hi, new part)` and at least `lo - overlap`.
- **A piece** holds `max(own bound, the sum over its disjoint inner pieces)`, capped at its length. Running time cannot also be waiting, so the inner sum is a valid lower bound. Taking the max, not the sum, means a twin or a nested child never counts twice.
- **Direction:** 'least' subtracts `hi` and 'most' subtracts `lo`, so an excused wait is never credited more than the trace allows and a charged one never charged less.

Probe results, as [least, most] in ms:

| Probe | Result | Expected |
|---|---|---|
| P1 Codex overlap | [850, 1000] | yes |
| P2 nested t300 in outer with no tdur | [700, 700] | yes |
| P3 lone wait, no tdur | [1000, 1000] | see m4-4 |
| P4 [-500,500] t400 cut to [0,1000] | [100, 500] | yes |
| P5 chain of three, t100 each | [700, 900] | yes |
| P6 inner across a chain seam | [800, 800] | yes |
| P7 twins t10/t90, both orders | [910, 910] | yes |
| P8 two disjoint inner t100 | [800, 800] | yes |
| P9 overlapping inner pair | [800, 900] | yes |
| P10 inner cut by the span's end | [800, 900] | yes |
| P11 tdur > dur (clock skew) | [0, 0] | yes |
| P12 three-deep nest with a missing middle tdur | [950, 950] | yes |

**Can a charged wait still be under-counted?** Not by the arithmetic. Three paths remain:

1. **A wait the trace does not name.** This is bounded by the wall rules (resize 50 ms, task 350 ms), as before.
2. **The resize path's 'most' is not pinned (m4-2).** My mutant N13 switches the resize's charged waits to 'least', and all 37 tests pass. The task path is pinned (N14 is killed), so a regression on the resize side alone would ship green. Where waits partly overlap, it could under-charge a resize by up to the overlap's thread time. Add a resize twin of "charges a task no less wait than the trace shows".
3. **'most' errs the other way.** In P1 it charges 1000, where A's tdur 0 proves that 150 of it was running. That is an overcharge only, and on one thread partly overlapping slices are rare, so I would keep it.

### Q3: Is fitsDropped 1 too generous?

No. It cannot hide a real dropped slow fit.

- A dropped fit is charged its wall as thread time, so any dropped fit over 200 ms still fails `fitCpu`. D2 (one fit, 250 ms, dropped) fails. D3 (6 fits, the 900 ms one dropped) fails `fitCpu`.
- What `fitsDropped` excuses is exactly a dropped fit of at most 200 ms on the wall. For that fit the wall is an upper bound on its own time, so nothing is hidden (D1: one fit, 190 ms, dropped, passes).
- Two dropped of 6 still fails the share (D4).
- For 10 or more fits it changes nothing, because ceil(0.9n) ≤ n − 1.
- The share's other job, a sanity check that the offset is right, is already done by the 80% resize share.
- It does not touch the m3-2 flake path: a dropped macOS fit over 200 ms still fails `fitCpu`. No soak has dropped a fit, so that stays a watch item.

### Q4: Is removing the tie-break safe?

Yes. With the same bounds, the second twin goes to `inner`, and the piece takes the max of both twins' bounds. P7 and P7b score 910 in either order.

### Q5: Do the rulings in note (10) hold?

- **(a) Per-OS ceiling:** holds for Windows and ubuntu, about 4× their worsts (457 and 518 ms).
  - **m4-1 (should settle before sign-off):** darwin 6000 is the macOS worst (5204 ms, from a clean soak) plus only 15%. Under a zero-flake bar that is thin. It also buys little: a 3 s macOS stall passes at 6000 or at 8000. The only cases 6000 catches and 8000 misses are 6–8 s fits that only wait on the GPU. Either go back to 8000 on darwin (about 1.5× the worst, as the gaps are) or record in (a) why 15% is enough.
- **(b) least/most:** holds (Q2). The note's description matches the code.
- **(c) Matched resize share:** holds. Counting only matched resizes is stricter than "the trace holds it", and the soaks are equal on both counts.
- **(d) fitsDropped:** holds (Q3).
- **(e) The fit count per task is uncapped:** holds. A task is held whole to 200 ms of thread time, 1000 ms beyond its GPU waits and the ceiling, so more fits in it only fail it sooner.
- **(f) The enclosing call's overcharge stays:** holds. Own time is at most the resize's wall, so the overcharge can only fail a resize already over 16 ms on the wall, and no soak showed one.
- **(g) Tests:** both Round 3 survivors are now killed: R6 (floor on the resize share) and R9 (the vote tie). Of my 17 new mutants on the new code, 14 are killed and 3 survive:
  - N13: resize waits switched to 'least'. This is m4-2.
  - N10: the cut's `hi` left uncapped, `hi: t`. It is non-equivalent, but it only errs strict, crediting a GPU wait less when the span cuts off its start and another wait extends it. **m4-3:** this is a test gap only.
  - N11: the resize's `gpu` field switched to 'most'. It is equivalent, because no rule reads a resize's `gpu`.

  Killed: N1 (modes swapped), N2 and N3 (the inner max dropped), N4 and N5 (the extension pro rata), N6 (the cut's `lo` pro rata), N7 (`fitsHeld` max), N8 (the unnamed OS takes the minimum), N9 (the inner sum turned into a max), N12 (the task's gpu switched to 'most'), N14, N15, N16 and N17 (`fitsDropped` 2).

### Round 4 findings

- **m4-1:** the darwin `fitCeiling` of 6000 is 15% over the observed worst. Raise it to 8000 or justify the margin in note (10)(a).
- **m4-2:** pin 'most' on the resize path. Mutant N13 survives.
- **m4-3:** pin the cut's `hi` cap. Mutant N10 survives; it only errs strict.
- **m4-4 (note only):** a GPU wait with no tdur is credited its whole length in 'least' mode (P3). Per the doc ("a wait with no thread time given has none of its own"), that is deliberate. It is bounded: the fit's thread time comes from the RunTask's tdur, which `fitCpu` holds to 200 ms, so at most 200 ms of CPU could be counted as GPU wait in the wall-beyond-GPU rule.

## Round 5 (f70a6aad..8947038)

**Verdict: land.** No blocking findings. Two minors (m5-1, m5-2) and one tracked follow-up (F5-1, the toast settle flake). None of them needs the last fix round. If that round runs anyway, m5-1 is a small change to make in it.

Baseline: `tests/scripts/dragTrace.test.ts` passes 44/44 at 8947038. My probes ran as throwaway files under `tests/scripts/zzR5*.test.ts` and were deleted afterwards. The worktree is clean.

### Q1: is 'least' now a provable lower bound? Yes, whenever a timed slice around U is in `known`, and both call sites always pass one.

- **The proof holds.** Take the run (or the resize's `around`) alone: it is a valid family, with weight min(tdur, |U|), and that is at least the thread time that lies in U.
  - So `heaviest` takes off at least as much as the thread really spent in U.
  - Capping each weight at `inside(x, U)` can only subtract less from the family, never more than the slice can hold in U, so no slice is counted past U.
  - The weighted-interval DP is correct: entries are sorted by end, and the predecessor is the latest one with `b <= a`.
- **Codex's cases, by probe:**
  - R4 MAJOR 1 (outer GPU with no tdur, nested t100, extending t70, run t170) now credits **630**; it was 700.
  - R4 MAJOR 2 (a FunctionCall t150 inside a 1000 ms GPU wait with no tdur) credits **850**; it was 1000.
  - Partial overlaps [0,600] t150 and [400,1000] t150 under a run of t200 credit 800.
  - Three nested levels with only the innermost timed (t40) credit 960.
  - Waits that run past the run are cut to it.
  - A run with tdur 0 credits everything.
- **Feasible brute force, 20,000 traces.** CPU is a random set of cells; each slice's tdur is the CPU actually inside it, or is omitted about 35% of the time. Each trace has 1-5 nested or overlapping GPU waits and 0-2 other timed slices, and the window is clipped at random inside the run.
  - In every trace, `least <= true wait <= most`.
  - The worst slack was 300 ms for least and 900 ms for most. Both are conservative, in the right direction.
  - A first brute force with random, *infeasible* tdurs (an inner slice holding more than its outer slice) crossed least and most. That is an artifact of the impossible input, not a fault: the algebraic bound `least <= |U| - min(run.tdur, |U|)` never failed.
- **The one precondition** is that `known` holds a timed slice around U. With `known = []` (the default), a lone wait with no tdur is credited whole (probe Q5).
  - `ownTimes` always passes `timed`. For tasks, the run is in it. For resizes, `around` is in it and the window is clipped to `around`.
  - The doc comment states the precondition. No production caller can miss it.
- **Spot mutants:** dropping `known` turns 8 tests red, and dropping the `inside` cap turns 13 red.

### Q2: is FIT_SLACK placement sound? Yes for neighbours. For nested tasks it under-charges the drag total only, by design (m5-1).

- **A short neighbour cannot win.** A candidate must contain the measure to within 250 us at both ends, and the most overlap wins.
  - A neighbour that only touches the measure's edge has less overlap than the task that really holds the measure.
  - Probe P3 used a 0.3 ms sibling ending where a 40 ms task starts, with a 0.3 ms measure straddling the edge by 0.2 ms. It charged the 40 ms task.
  - The unit test with 0.2 ms and 0.35 ms tasks pins the same thing.
  - Spot mutants: removing the overlap sort turns 1 test red, removing the slack turns 2 red, and removing the once-only charge turns 1 red.
- **m5-1 (minor): the innermost of nested RunTasks is charged.** When two RunTasks both contain the measure, the tiebreak is the shortest, and the test pins that ("a fit in a task in a task is charged the inner one (4 of 8)").
  - Probe P2: two fits, each in a 400 ms long task with 150 ms of thread time, each measure inside a nested 10 ms RunTask. `fitCpuTotal` charges **20 ms instead of 300** and passes; the same drag without the nesting fails at 300.
  - The per-task rules (fitCpu 200, fitWall, fitCeiling) still score the outer task, because `taskRuns` prefers the longest. So only the drag-wide total under-charges, and it reopens Codex R4's "many separate fits" gap only for nested run loops.
  - Fits run from rAF or timer tasks, which do not nest, so this is hypothetical on today's traces.
  - Charging the outermost containing task is the conservative choice and costs nothing, since each task is charged once. The change is to sort by `(q.dur - p.dur)` and flip the "4 of 8" test to 8. I checked: that mutant breaks only that one test.
  - The note's "then the innermost" needs a reason, or the change.
- **m5-2 (minor, note only): the slack margin is thin, but it fails closed.** The worst clock skew seen is 0.17 ms, against 0.25 ms of slack (1.47×).
  - A measure beyond the slack falls back to its long task's own RunTask, or to 50 ms. That direction only overcharges.
  - The flake exposure: about 4 such short fits in one drag would reach 200. Data run 2 and this round's soak traced every fit in all 78 drags, so the exposure is not seen today.
  - Worth one line in note (10).

### Q3: are the limits justified? Yes.

- **fitCpuTotal 200:** I re-read the logs.
  - Data run 2 (72 drags): worsts 41.4 ms (Windows 45985754504), 31.3 ms (ubuntu 45985767956) and 81.6 ms (macOS 45985786689). Every drag had every fit in a traced task.
  - The soak (6 drags): at most 31.1 ms.
  - 200 is 2.45× the worst, the same ratio as the other limits.
  - Data run 1's 653 ms was the pre-slack fault: untraced fits charged their long task's wall. It is not a real total.
- **darwin fitCeiling 8000:** it is 1.54× the 5204 ms worst (tc45933131129). Data run 2's macOS fits reached at most 3750 ms (2.1×).
  - The ceiling is a backstop. The wall-beyond-GPU rule (1000 ms) and fitCpu (200 ms) do the precise work.
  - This closes m4-1.
- **m4-2 and m4-3 are closed:** the N13 resize twin and the N10 cap test are in.

### Q4: the toast in the settle wait is a follow-up, not a must-fix here (F5-1).

- **What happened (45981476460, job 3,2, first try of repeat 4):**
  - `still('the world')` in `settled()`, before the drag, timed out with "6658ms same, 11519ms moved, 15548ms moved".
  - The two moves were a `div.lw-toast` (TOAST_MS 3000) appearing and hiding.
  - Its retry failed only on the then-400 fit total (the slack fault since fixed).
- **Why it is not a must-fix here:**
  - The toast, the world reload behind it and `steady()` (e2e/helpers/layoutAudit.ts:482) are outside this branch's code.
  - It was seen once in about 144 drags (data run 1, data run 2, and the soak).
  - `steady` and `stillMoving` are shared by every world spec. Teaching them to ignore or out-wait transient overlays changes every spec's settle, so it needs its own package and its own 3-OS soak, not the last fix round of A2.1.
- **What I recommend:**
  - Track it as an open flake against the "zero flaky" bar before 2.0 ships. It does not block this land.
  - The likely trigger is something written into the repository during the run: the drag test opens the repository's own world, and Playwright's `test-results/` lands in the checkout on a retry or repeat. A reload, then a toast, follows.
  - Two fixes would remove it at the source: aim the test at a fixed fixture folder, or have the world's watcher honour `.gitignore`. Either is better than widening the settle wait.
  - If the settle wait is changed anyway, exclude `.lw-toast` (a fixed overlay that does not move the layout) from `steady`'s samples, rather than lengthening the budget.

## Round 6 (8947038..156c25f5)

**Verdict: LAND**, on two conditions: the soak and the 15 e2e mutant runs (still in flight) come back clean, and m6-1's wording goes into the note before sign-off. Nothing below makes the check flaky. The two undercharges I could build are both outside what the data shows.

Run in a detached worktree at 156c25f5:
- `tests/scripts/dragTrace.test.ts`: 54/54 pass.
- The property test passes at five more seeds (0x1111..0x5555), 6000 traces each, so 30,000 traces with no undercharge.
- Probes went in a temporary copy of the test file, deleted afterwards. The branch is untouched.

### Q1. Is the charge an upper bound on the page's own work?

Codex's four Round 5 cases are fixed:
- (a) Six edge fits (40 ms tasks, 39 of CPU, next to a 0.2 ms task): with the measure shifted +0.15 or +0.24 ms they are charged 241.6, and `fitCpuTotal` fails as it should.
- (b) to (d) have named tests that pass. In the code:
  - waits and GPU are clipped to the window ∩ run;
  - `least` always scores the slice through its required `cpu` parameter;
  - B/E pairs by name with a LIFO stack per thread, and unpaired events become uncredited waits.
- m5-1 (the innermost tiebreak) is gone: `heldAll` charges every candidate task once, nested tasks as max(own, sum of inner).

Two routes still undercharge.

- **m6-1 (MINOR, wording): the bound only holds while the skew is at most FIT_SLACK, and the property test cannot see beyond that.**
  - The same six-fit trace with the measure shifted +0.26 or +0.30 ms is charged **7.6 ms** again, against 241 true, and passes. The fit is "sure", so it is charged only `aroundOf(measure, 250 µs)`. That finds just the 0.2 ms neighbour, and the 40 ms task is never added. There is no long-task fallback either, since 40 ms is not a long task.
  - The property test draws skew from ±25 cells of 10 µs, i.e. exactly ±FIT_SLACK. "Never below the truth over 2000 traces" therefore holds only under that precondition, and the test cannot falsify it.
  - The margin is real: the worst skew seen is 0.17 ms against 0.25, over about 2,700 fits in 72 drags. But it is 0.08 ms.
  - Ask: the note's (5) should say "never below the truth while a fit's measure is within FIT_SLACK of its task (worst seen 0.17 ms)". The test should either name that bound in a comment or draw a few skews just beyond it and assert the known shortfall.
  - Optional hardening for later: if FIT_SLACK goes to 0.5 ms, the overcharge is still bounded by the neighbours of a fit, well inside the 3x headroom below.

- **m6-2 (MINOR, follow-up): a fit whose task is cut off by the trace's edge is charged only the part inside the trace.**
  - Case E2: a RunTask begins at 9000, holds a fit and is still open when the trace stops (10 ms later). The page's long-task entry says 190 ms. Charged fitCpu is **173**: 156 + 7 + 10, the open task at its traced 10 ms. No rule fails, and all 8/8 fits count as "in a task the trace holds".
  - Case E3: a lone end at the trace's first instant, so the task began before the trace. Same result: 164, no fail.
  - So an unpaired event is not credited as a wait, but an open RunTask is still accepted as a fit's holder, and its wall is clipped at the edge.
  - Excluding open events as holders fixes it. The one-line patch is `const runs = onMain.filter((x) => /RunTask/.test(x.name) && !open.has(x))`. With it:
    - E2 and E3 are charged 353 (the long task's 190 ms wall) and fail;
    - without a long-task entry, the fit falls back to 50 ms, giving 213;
    - such fits count as untraced (7/8);
    - all 54 existing tests still pass.
  - Not seen in the data:
    - every fit in all 72 drags sat in a traced task (for example 36/36, 38/38, 37/37);
    - every unclosed RunTask began at the trace's stop instant (for example `unclosed ThreadControllerImpl::RunTask at 64314.7`, with `ThreadController active` at the same instant). That is the stop's own task, after the last fit.
  - Fold the patch in, or file it. I would not hold for it. If it is folded in, check that the data run's fit counts do not change. They should not, because no fit was held by an open task.

Nesting and clipping otherwise held:
- an outer task with a tdur below the sum of its inner tasks is charged the sum (the `heldAll` test: outer 3 with inner 4 + 2 gives 6);
- a GPU wait outside the page task gets 0 (Codex b);
- the window outside the run is charged as thread time (the test at :806, 80).

### Q2. Can it overcharge real smooth drags enough to flake?

No, judged on the data run with `fitCpuTotal` off (1c11e0bf; only the budget differs from 156c25f5).

| Measure | Worst Windows | Worst ubuntu | Worst macOS | Limit |
|---|---|---|---|---|
| Fits' total | 42.3 | 27.5 | 64.7 | 200 (3.09x the worst) |
| `taskOwn` | 51.9 | 46.8 | 73.7 | 200 |
| `resizeOwn` (resizes over 4 ms) | 2.4 | 0.5 | 3.2 | 16 |

- Every fit was traced in all 72 drags.
- The doubt path's extra charge (neighbours within 0.75 ms of the projection, plus the long task's run) is already in those numbers.

One latent overcharge, conservative by design and not seen:
- A lone or mismatched end becomes a wait from the trace's first instant to the end event, so every resize before it is charged own = wall.
- Resize walls reach 26 ms on Windows, above `resizeOwn` 16, so such an event would fail the drag.
- Case E4 shows the mechanism: a lone `ThreadController active` end is logged as `lone`. The test's own resizes are only 2 ms of wall, so it fails nothing there.
- The data run had no lone and no mismatched ends in 72 drags, only unclosed begins at the stop instant, which are charged to the trace's end and fall after the drag.
- Acceptable. Because the log names it (`unpaired: lone ...`), a failure from it would be diagnosable rather than a mystery flake.

Still pending before this verdict holds: the soak and the 15 e2e mutant runs.

### Q3. Are the PENDING SIGN-OFF items stated honestly?

Yes, with m6-1's precondition missing from (5).

What I checked against the code and the three logs:
- the fit placement rules;
- the clipping;
- the `least` cpu parameter;
- B/E pairing;
- the unclosed-begin counts (14 Windows, 3 ubuntu, 2 macOS, all begins open at the stop, no lone or mismatched ends);
- the "about 3 times the worst" headroom (200 / 64.7 = 3.09);
- the skew figure (0.17 against 0.25).

Two wording points:
- The property-test sentence reads as unconditional. It should carry the skew bound (m6-1).
- The note says unpaired events are "never credited". That is true for waits, but an open RunTask can still hold a fit and be charged clipped at the edge (m6-2). Either fix it or add "an open task is charged only its traced part".

## Round 7 (156c25f5..c665b301)

**Verdict: HOLD on one item, Codex's Round 7 MAJOR, which I reproduced.** A long task right before a fit's task is judged as a fit's task, so a GPU stall in it passes. Everything else can land: my m6-1 and m6-2, Codex's Round 6 items, the `n` instant and the note items. Once the fix below is in, a narrow re-review of that change is enough.

Run in a detached worktree at c665b301:
- `tests/scripts/dragTrace.test.ts`: 62/62 pass.
- Probes went in a temporary copy of the test file, deleted afterwards. The branch is untouched.

### 1. Are the earlier findings fixed?

- **m6-2: fixed.**
  - `runs` now excludes open tasks and anything not wholly inside the marker (`dragTrace.ts:154` in the diff).
  - The named test at :942 covers both edges: a begin never ended is charged 50, not 10; an end with no begin is charged 50, not 5.
  - The marker also closes the start edge in principle. Each marker measure is named in a page task of its own while the trace runs, so any task begun before `:from` or ended after `:to` falls outside the marker.
- **m6-1: stated, not fixed, and that is acceptable (see 2).**
  - The `spread > FIT_SLACK / 2` guard exists and is tested (:892, 7.6 at a spread of 0.12, 241.6 at 0.13).
  - In the e2e it can never fire. The page's numbers are the very measures the trace logs, so the spread is 0.00 in every drag.
  - The note's (c) now says exactly that. That was the honesty fix I asked for in Round 6.
- **Codex, dropped or partial records: fixed where the trace can show it.**
  - `dataLossOccurred` fails the drag (:982).
  - The fits in a long task are charged at least that long task's score (:920, 25 is now 175).
  - Tasks cut at the edges are excluded (above).
  - The remaining case is limit (2).
- **Codex, the second renderer's vote: fixed.**
  - The page's thread is now the one naming the drag's own marker, and resize and fit spans are filtered to that thread.
  - The named test at :541 gives 241 where it was 13.
  - The marker must appear once, on one thread, from one instant. :563 checks this, including the `:from` start 0.05 ms apart holding and 0.06 ms not.
- **Codex, the boundary overcharge: kept as a ruled trade-off, note (f).** I agree; see 3.
- **Codex, the unnamed end: fixed** (`paired`: `e.name && b.name !== e.name`).
  - An end with no name closes the latest begin on its thread, as the JSON trace format specifies. A named end of another name still fails closed.
  - Tests: :963 (a 2 ms resize scored 20, now 2) and :722 / :741.
- **The `n` instant: correct.**
  - `spansOf` reads `ph: 'n'` as a span of no length (`s = e = ts`), on the thread that logged it, filtered like the rest by name and the `blink.user_timing` category.
  - The fixture now writes `:from` as `n`, as Chromium 148 does.
  - The b/e regression test exists: :595 ("its start as a begin and an end at one instant").
  - Codex's Round 7 probes found no false pass from `n`: a stray `n` with its own id is ignored, and a mismatched `:to`, a foreign `:from` or duplicate pairs fail the marker.
  - The CI evidence matches: every drag at c665b301 held the marker and lost no events.
- **The equivalent mutant ("R6 settled nan-settles"): agreed equivalent.**
  - `spread` is NaN only when `offs` is empty.
  - `off` finite means the median vote's own span pairs within 0.5 ms, so `offs` is non-empty. With `off` NaN, `near` is empty for every fit. So no fit can be sure either way.

**New, MAJOR (Codex Round 7, reproduced): a fit's ±1 ms window hands the task before it the fit's limits.**
- The cause is the page-side tag in `e2e/world-responsive.spec.ts:1460`: `fit: fits.some((f) => f.start >= x.start - 1 && f.end <= x.start + x.ms + 1)`. The scorer's `findIndex` at `dragTrace.ts:380` has the same ±1.
- My probe was Codex's case on the quiet drag:
  - a 400 ms RunTask with 4 ms of thread time and a 395 ms GPU wait;
  - then a separate 0.7 ms task whose fit measure starts 0.4 ms after the long task's end.
- Tagged as a fit's task, it breaks nothing (`[]`). Tagged otherwise, it fails "no task over 200 ms of its own" (400/399) and "no task over 350 ms on the wall" (400).
- This is the failure A2.1 exists to catch, and the timing that triggers it is the normal one:
  - while the thread is blocked, the fit's timer comes due and runs straight after the stalled task, well within 1 ms;
  - so any long GPU stall the fit's timer follows would be judged under the fit's limits (1000 ms beyond GPU waits, an OS ceiling of 2000 or 6000 ms) instead of 200 own / 350 wall.
- **Fix: decide fit membership from the trace when it holds the long task's task, not from the page's ±1 ms.**
  - Apply the same rule as the charge: a long task is a fit's only if a named fit's measure, on the thread's clock, lies within FIT_SLACK of its task (`taskRuns[at]`). Recompute `fit` in `dragVerdict` and `ownTimes` instead of trusting `input.tasks[i].fit`.
  - Keep the page's ±1 ms only for a long task the trace does not hold. There, both rule sets charge the wall as thread time (`fitCpu` 200 against `taskOwn` 200), so the tag does not loosen anything.
  - I would not just shrink the page tolerance to 0.25 ms. I have not checked whether the page's long-task `startTime`/`duration` come in whole milliseconds; if they do, a real fit's task would be judged under the non-fit limits, and those flake (real fit tasks reach 457/518/5204 ms on the wall).
  - Add Codex's probe as a named test, with the old value (passes; now 400/399 and 400) in its name.
  - In the next soak, log any long task whose tag the trace changed, so the run shows that no real fit task moved.
  - State the residual in the note, of the same kind as (f): a fit measure starting within 0.25 ms after the end of a long task the trace holds still tags it.

### 2. Are limits (1) and (2) acceptable for 2.0?

**Limit (1), skew held by FIT_SLACK alone: acceptable for 2.0, and the note says it honestly now. I recommend one cheap addition.**
- A breach costs a missed regression, not a flake: a sure fit whose measure lands more than 0.25 ms off its task is charged a neighbour's time.
- It can only hide fit tasks under 50 ms. A fit's task of 50 ms or more is a long task, and since Round 6 its fits are charged at least that long task's score.
- So the class at risk is the manyfits mutant: many short fits whose total crosses 200 ms. To hide it, most of those fits would have to be skewed past 0.25 ms, each against a short neighbouring task. That needs a systematic offset, and none was seen.
- The bound is observed, not derived:
  - Chromium coarsens `performance.now()` to 100 µs (plus jitter) for a page that is not cross-origin isolated;
  - the worst skew seen, 0.17 ms, is larger than that alone explains, so a second source exists that nobody has named;
  - the margin is 0.08 ms.
- **Recommended (not blocking): log the worst measure-to-task distance per drag.**
  - That is, how far each sure fit's measure lies outside the task it is charged.
  - The soak then tracks the margin instead of one historical number.
  - Optionally, put a fit in doubt when its measure lies wholly inside no single task. That only happens through skew, and it would have caught Codex's +0.26 case.

**Limit (2), a mid-trace drop of an outer record with no loss flagged: acceptable for 2.0, but (e)'s "none is known" overstates the evidence.**
- What triggers it: the tracer drops the outer RunTask but keeps a nested RunTask holding the fit, for a fit task under 50 ms. If both records are dropped, the fit is charged 50. Like limit (1), it costs only missed regressions.
- No scorer can tell an outer record that is missing from one that never existed. The note is right about that.
- The overstatement: the macOS runner did drop 1 or 2 of 40 resize measures in 3 of 4 drags (soak 45933131129). That was before `dataLossOccurred` was read, so whether those drops were flagged is unknown.
- Since the flag is read, the evidence is the c665b301 soak (6 drags, 40/40 resizes everywhere, no loss) and the mutant runs.
- (e) should say: "none since the flag was read; the earlier macOS resize drops came before it, flag unknown". If a later run shows a dropped resize with no loss flagged, then mid-trace drops are real and this limit needs revisiting.

### 3. Rulings on the PENDING SIGN-OFF items (a) to (i)

- **(a) A whole trace, plus the long-task floor: APPROVE.**
  - Failing on `dataLossOccurred` is fail-closed, and it never fired in the soak or the mutant runs. The floor (fits in a long task charged at least its score) closes Codex's 25-against-175 case.
  - The text is mislabelled: the floor and Opus m6-2 sit in a paragraph marked "(b)" before the real (b).
  - **Change:** fix the lettering so (a) holds the whole-trace rule and the open-task rule.
- **(b) The page's thread from the drag's marker: APPROVE.**
  - A unique name, exactly one `:from` and one `:to`, one thread, starts within 50 µs: that cannot be confused with a second renderer, and it fails closed when absent.
  - It held in every CI drag at c665b301.
- **(c) Skew: APPROVE.** The limit is stated honestly, including that the spread is always 0.00 in the e2e. I recommend adding the per-drag skew log from section 2.
- **(d) An end with no name closes the latest begin: APPROVE.** This is the trace format's own rule, and a named mismatch still fails closed.
- **(e) A dropped outer record: CHANGE the wording.** Replace "none is known" with the scoped evidence in section 2. The limit itself is acceptable.
- **(f) The boundary overcharge stays: APPROVE.**
  - It can only push the fits' total upward, and it cannot be removed without undercharging the other way.
  - The worst totals seen are 64.7 ms (72 drags, Round 5 data) and 32.8 ms (c665b301 soak), against 200.
  - The 220 ms synthetic needs six fits each at the very end of a tiny task followed by a 35 ms task.
- **(g) The property test: APPROVE.**
  - Its skew cases come with a spread above 0.125, so by construction it does not test the undetected-skew case of (c). That matches (c)'s stated precondition and is honest.
  - The generator fixes (no spans outside the marker, no resizes under 1 ms apart) match what the e2e can produce.
- **(h) Tests and mutants: APPROVE.** 62/62 confirmed here. 155 mutants + 4 for the instant = 159, consistent with (i). The equivalent survivor is verified above.
- **(i) The `n` instant: APPROVE.**
  - A correct reading of Chromium 148 / Electron 43, with a b/e regression test (:595) and four instant mutants that each fail 46 tests or more.
  - It is shown on CI by the soak at c665b301: 0 failed, 0 flaky on all three OSes, every drag holding the marker.

Before landing:
1. The fit-membership fix with its named test (required).
2. The (a) lettering and the (e) wording (required, wording only).
3. The per-drag skew log (recommended).

## Round 8 (c665b301..e473c651)

**Verdict: LAND.** The Round 7 MAJOR is closed, and so are my three Round 7 items (the fit-membership fix with its named test, the (a)/(e) wording, the skew log). One minor follow-up, m8-1, can't be reached in the e2e and does not block landing.

Run in a detached worktree at e473c651:
- `tests/scripts/dragTrace.test.ts`: 64/64 pass.
- Probes went in a temporary copy of the test file, deleted afterwards. The branch is untouched.

### The fix

- `holds(t, j)` uses the trace when the trace holds the long task (`taskRuns[t]`). A fit's measure, or its projection `(page + off)` when the trace dropped the measure, must lie inside that task to within FIT_SLACK. The page's ±1 ms applies only when `taskRuns[t]` is undefined.
- `dragVerdict` now judges by `own.taskFit`, not by the page's tag, and logs each long task the two tag differently (`retagged`). The fits' charge (`at`) uses the same `holds`.
- The ±1 ms fallback loosens nothing. A long task the trace doesn't hold is charged its wall as thread time under either rule set, and `fitCpu` and `taskOwn` are both 200, so a stall over 200 ms fails either way.
- The e2e evidence fits:
  - stallnear is RED on all three OSes, with the stalls logged as retagged (the page called them a fit's);
  - the soak retagged no long task in any drag, and its worst fitSkew was 0.070 ms against 0.25.

### 1. The two newly claimed equivalent mutants: equivalent

Both mutants only change whether the long task's own `run` is added to `found`. 'fit no-long-run' never adds it (`found = around`). I didn't have the mutant script for 'R5 doubt long-only-if-none'; going by its name, it adds `run` only when `around` is empty. Adding `run` can never change the result, because `run` is already in `around` whenever it is defined:
- `run = taskRuns[at]`, where `at` is the first long task with `holds(at, i)`, and `taskRuns` is drawn from `runs`.
- `holds` is true only through the trace. Some point x (every point in `near[i]` if there are any, else the projection) satisfies `x.s >= run.ts - FIT_SLACK` and `x.e <= end(run) + FIT_SLACK`.
- `aroundOf(x.s, x.e, slack)` keeps a task r when `r.ts <= x.s + slack` and `end(r) >= x.e - slack`. That is the same pair of inequalities.
- Every way `around` is built searches that x with a slack of at least FIT_SLACK:
  - when the fit is sure: `near[i][0]` at FIT_SLACK;
  - when it is in doubt: each `near` point at FIT_SLACK, and the projection at 500 + FIT_SLACK.
  - So `run` is in `around`.
- `held` is a Set, and `fitsTraced` only asks whether `found` is non-empty. So the charge and the count are the same either way.

The only difference left is floating point: `holds` subtracts the slack and `aroundOf` adds it. That could flip a comparison only at an exact boundary, at the scale of one rounding step, which no real trace hits.

### 2. Breaking the rule through the projected measure

The probe: the 400 ms stall from Round 7 (4 ms of thread time, 395 ms GPU wait) and a 0.05 ms fit in a short task after it. "Dropped" means the trace lost the fit's measure, so its position comes from the page's number via `off`. A positive spread came from skewing six of the ten resizes' page numbers.

| Case | Stall tagged a fit's | Drag |
|---|---|---|
| Settled (spread 0), dropped, 0.15 ms after the end | yes | passes: the approved (j) residual |
| Settled, dropped, 0.4 ms after | no | fails taskOwn 400/399 and taskWall 400 |
| Spread 0.12 (settled), dropped, 0.3 ms after | yes | passes |
| **Spread 0.3 (not settled), dropped, 0.4 ms after** | **yes** | **passes** |
| Spread 0.3, measure present, 0.4 ms after | no | fails both |
| **Spread 0.45, dropped, 0.6 ms after** | **yes** | **passes** |

Also checked:
- A 0.3 ms dropped measure starting 0.2 ms after the end is not tagged. The whole measure must fit inside the slack, so the residual is narrower than "starts within 0.25 ms".
- A page tag of false with the trace tagging the task a fit's: it still fails the non-fit rules.

**m8-1 (minor, can't be reached in the e2e):** `holds` uses the projection even when the clock is not settled.
- When the spread is over FIT_SLACK / 2, the scorer already treats the clock as unable to place a fit (Round 6, m6-1: every fit in doubt). Yet `holds` still trusts the projection to place a dropped measure within 0.25 ms of a task.
- Since `off` can be off by up to about the spread (the pairing window is 0.5 ms), the residual widens from 0.25 to about 0.25 + spread. That is how the 0.3 and 0.45 ms rows pass a 400 ms stall.
- Even settled, a dropped measure's residual is up to about 0.25 + 0.125. The 0.12 row is that.
- In the e2e the spread is 0.00 by construction: the page's numbers come from the measures the trace logs. So neither case can occur there, and this is limit (1) again.
- **Suggested fix:** in `holds`, use the projection only when `settled`, and otherwise tag no fit (`near[j].length ? near[j] : settled ? [projection] : []`).
  - The cost is that a real fit's task with a dropped measure and an unsettled clock is judged by the non-fit rules. That can't happen in the e2e either.
  - Add a named test: spread 0.3, dropped measure 0.4 ms after a stall.
  - Add a sentence to (j) saying the residual for a projected measure is 0.25 ms plus the spread.
  - Fold it in if another commit is coming; I would not hold landing for it.

### 3. Tests

- 64/64 at e473c651.
- The named Round 7 repro and the fitSkew test are present. My probes reproduce the residual edges the report pins: a whole dropped measure within 0.25 ms is tagged, and 0.4 ms after is not.
