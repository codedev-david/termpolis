# visflake review: 2740c6a7..28d88a03 (t23/visflake)

Line numbers below are from `git show 28d88a03:<path>`.

### Spec Compliance

- ✅ **Spec compliant.** The brief asked for the root cause of world-visual 3's first-try timeout, a fix, and no raised timeout, added retry or shrunk check. That is what the diff delivers. Each product fault is fixed where it lives:
  - glide damping counted per frame;
  - the idle loop was not paced to the GPU;
  - the hover was picked one frame late;
  - every pane render woke the map.

  No test timeout or retry was touched. The one e2e change (`e2e/world-visual.spec.ts:1096`, the ring poll) replaces a single read 500 ms later with `expect.poll` for 5 s. It still asserts that the ring turned. It is needed because the product now paces looping frames up to `SOFTWARE_LOOP_MAX_MS` (500 ms) apart, so the old 500 ms read raced the pace. It waits for the same event and does not weaken the check.
- Extra, accepted: cf5f0b75 (`graphSweeping`) fixes a different flaky test (world-visual 1). That is outside test 3 but inside the brief's "zero flaky tests" bar, and it is a real product race, so I do not count it against the scope.
- Gap in the report, not the code: the brief's first question, "Where do the 420 s go on a failing first try compared with the passing retry?", gets no per-phase time breakdown (compile, checks, screenshots, waits, resizes). The report gives causes, frame counts per 20 s (probe p13) and one stuck phase ("about 330 s of frames at 5.7 a second"), but no table of failing try against retry. See Minor 1.
- ⚠️ Cannot verify from the diff:
  - the CI soaks p14w 45469349258 and p14l 45469368896, 6 of 6 first try each;
  - the 100% coverage over `src/renderer/src/world/**`;
  - the pass of `tests/electron/mainIpcMemory.test.ts`. I did not run it, since main suites must run alone.

  The controller should look at the soak run conclusions with `gh run view`, and at the coverage summary if it was kept.

### Checks I ran

All in a temporary worktree at 28d88a03, with node_modules linked by junction. The junction was removed with `cmd /c rmdir` before `git worktree remove`.

- **Baseline:** `tests/renderer/world/threeRenderer.demand.test.ts` plus `tests/renderer/world/createWorldViewer.test.ts`: 2 files, 151 tests passed, no warnings in the output.
- **Each new test with its fix reverted.** Each fix was reverted alone and restored afterwards. Every new test failed:
  - setPanels: the old body was restored. "the same panels handed over again draw a frame only when one of them moved" fails with `expected 1 to be +0`, as the report claims.
  - Damping: the line `if (dt > 0) controls.dampingFactor = …` was removed. "the glide after a drag takes the same wall time…" fails with `expected 38800 to be less than 4526.67`.
  - Fence pacing: the fence branch of `loopDue` was disabled. All three fence tests fail, for example `signalled after 60 ms: expected 28 to be less than or equal to 14.33`.
  - Hover: the old rAF-only `onPointerMove` was restored. "a move lights its hover at once…" fails with `expected [] to deeply equal ['b1']`.
  - Sweep guard (checked by reading, not run): `mainIpcMemory.test.ts:4335` makes `graphSweeping` return true while the `graphSnapshot` mock returns `['a.ts']`. With the `!graphSweeping(key)` condition reverted, `snapshotFromFiles` is never called and the test fails. The new `codeGraphSnapshot` test exercises a function that did not exist before.
- **Named risk: OrbitControls calls `update()` from its own input handlers.** I checked `node_modules/three/examples/jsm/controls/OrbitControls.js` r160:
  - `handleMouseMoveRotate` calls `scope.update()` at :691, the wheel handler at :745, and the touch handlers too;
  - these calls run with whatever `dampingFactor` the last frame set. See Minor 2.
- **Named risk: the sweep guard makes a second, overlapping full sweep more likely.** I checked `src/main/index.ts`:
  - `indexInBackground` at :2679 dedupes only against its own `worldGraphBuilds`, not against an `ingest-code` sweep already under way at :2654;
  - `buildCodeGraphImpl` calls `clearState` at the start of each sweep (`src/main/codeGraph.ts`, about :391). See Minor 3.
- **Named risk: a panel move that needs a redraw is missed.** I checked how WorldView hands its panels over (`WorldView.tsx:580-591`: after every render, and from a MutationObserver with `childList` and `subtree`), the ResizeObserver in `threeRenderer.ts:2252`, and `blocked()` at :2312:
  - Sizes still null `panelBoxes` and wake through the ResizeObserver.
  - A new set still nulls and wakes, as before. That covers world-export `controls.ts:522`, which calls `layout()` after `setPanels`.
  - The measure is relative to the label layer, so a whole-pane move draws nothing, which is correct.
  - No miss found that the old code caught.
- **Constraints, checked on the diff:**
  - ES2020: no `.at`, `findLast`, `replaceAll` or `Intl.Segmenter`. The hover test uses `c[c.length - 1]`.
  - Main stays async: `codeGraph.ts:357-376` adds a counter map, a try/finally and no `*Sync`.
  - No new user-facing strings.

### Strengths

- **Fence pacing is defensive in every direction asked about:**
  - Real GPUs never put a fence in: `putFence` runs only `if (software)` at `threeRenderer.ts:2795`, and a test asserts `made` is empty on a GeForce name.
  - WebGL 1 is handled: `typeof gl.fenceSync !== 'function'` at :476 keeps `SOFTWARE_LOOP_MS`.
  - A fence that never signals is given up on at `SOFTWARE_LOOP_MAX_MS` (:2747) and deleted.
  - Context loss forgets the fence without calling `deleteSync` into a dead context (:499), and restore resets `loopGap` (:512).
  - `dispose` deletes the live fence.
  - Only one fence is alive at a time.
  - A change (`changed`) is never paced (:2780).
  - While waiting, the loop costs one `getSyncParameter` per screen frame. That is the same rAF spin the old fixed 100 ms skip already had, and it reads no pixels and calls no `glFinish`.
- **Damping:**
  - `easeShare(CONTROLS_DAMPING_RATE, dt)` with `at60(0.05)` is exactly OrbitControls' default at 60 fps; `viewMath.test.ts` checks it to 9 digits.
  - It is stable for any `dt` (the share is in (0, 1)).
  - A zero `dt` keeps the last factor.
  - A huge `dt` is capped by `frameStep` (0.25 s, or 0.75 s in software, giving a share of at most about 0.9).
  - Time while hidden or idle is dropped by `wake()`'s `clock.getDelta()`.
  - The glide test measures wall time, frame count and total turn at 60 fps against 5 fps, and the total turn is asserted equal.
- **The hover pick is bounded:**
  - At most one pick at once, plus one late pick per page frame. The old code made one per frame, so the worst case is twice that.
  - A late pick reads where the pointer is when the frame runs.
  - `disposed` and `hoverAt === null` are checked inside `hoverPick` (`createWorldViewer.ts:579-593`), and `unwireCanvas` clears `hoverLate`.
  - The pick at once uses the camera of the frame on screen, which is what the user is looking at.
- **setPanels:** a minimal change. The same-set path measures once and wakes only on a difference. `sameRects` is exact and order-sensitive, and a hide or a show changes the box count.
- **Sweep guard:**
  - An overlap counter with try/finally.
  - The NaN after a reset in the middle of a build falls through to `delete`, which is tested.
  - No path waits on the sweep, so a user can never be stuck waiting. A hung sweep only means every world lists its folder itself.

### Issues

#### Critical (Must Fix)

None.

#### Important (Should Fix)

None.

#### Minor (Nice to Have)

1. **The report does not answer the brief's first question as asked** (`visflake-report.md`, "Cause" and "Why each frame was drawn").
   - There is no breakdown of where a failing try's 420 s went (compile, checks, screenshots, waits, resizes) against the passing retry.
   - The evidence is causal and per-phase frame counts, which is enough to support the fix, but the requested comparison is missing.
   - Fix: add a short table from one failing trace (for example p12w copy1) next to its retry.
2. **The glide is frame-rate independent only for the updates the loop makes, not for OrbitControls' own `update()` calls on each pointer and wheel event** (`threeRenderer.ts:2924`; OrbitControls r160 :691, :745).
   - Input events run with the share the last frame set.
   - At 5 fps that is about 0.46 per pointermove, so most of a drag's inertia is spent inside the move events, and there is little glide left after release.
   - At 144 fps the share is about 0.021 per event.
   - The user feel of a drag therefore still varies with frame rate. This does not reintroduce the flake, because fewer frames are drawn, not more. But the comment and commit claim "the same wall time at any frame rate" without this caveat, and the unit test only drags while the factor is at its 60 fps value.
   - Fix: set the factor only around the loop's `controls.update(dt)` and restore 0.05 afterwards, or document the limit.
3. **The sweep guard makes a redundant overlapping full sweep likely** (`src/main/index.ts:2847-2849`).
   - While an `ingest-code` sweep (:2654) is under way, `snapshot` now takes the `snapshotFromFiles` path and schedules `indexInBackground`.
   - `indexInBackground` dedupes only against `worldGraphBuilds` (:2679), so if the first sweep is still running when the compile ends, a second `buildCodeGraph` of the same key starts. Its `clearState` empties the first sweep's partial graph, and the repo is parsed twice on the main process.
   - The result is still correct (`removeFile` runs before each add, and the overlap counter holds).
   - Before this change that path was reached only while the graph was still empty.
   - Fix: `if (graphSweeping(key)) return` in `indexInBackground`, or skip the `whenCompiled` hook when a sweep is under way.
4. **`SOFTWARE_FRAME_DT` (0.75 s) raises the spike cap for every frame drawn in software, not only for loop frames the pace held back** (`threeRenderer.ts:2808`).
   - A real 0.7 s main-thread stall now advances every motion by up to 0.75 s at once (packets, flow dots, held-key travel), where the cap used to be 0.25 s.
   - This is harmless for the eases (`easeShare` never overshoots), but it widens what `MAX_FRAME_DT`'s doc calls "a spike is cut".
   - Fix (optional): use the wider cap only on the frame that follows a pace skip.
5. **The same-set path of `setPanels` now forces a synchronous layout on every hand-over** (`threeRenderer.ts:2991-2995`).
   - `blocked()` calls `getBoundingClientRect` on the label layer and every panel, from WorldView's every-render effect and from its MutationObserver callback, 10 to 19 times a second during a compile.
   - Before, the measure ran once in the next frame.
   - It costs far less than the full software draws it removes, so this is a note only. A coalescing measure in a microtask or rAF would avoid any layout thrash if more callers appear.

### Assessment

**Task quality:** Approved

**Reasoning:** Each of the four product faults is fixed at its source and defended for real GPUs, WebGL 1, context loss and fences that never signal. Every new unit test fails with its fix reverted, which I verified for the panel, damping, fence and hover tests. Nothing was gamed in the test: no timeout raised, no retry added, no check shrunk. The remaining items are a missing time breakdown in the report and three small product refinements, none of which reopens the flake.
