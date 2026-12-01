# typeflake: world-view test 5 (typing echo during a compile) on macOS

Branch `batch/typeflake` (worktree `C:\Users\DavidEngelhart\repos\termpolis-typeflake`, local branch `t50/typeflake`), from origin/main 3d2c6cd1. Final sha **307485ac33a5476e92096ff7123f4a1e738a91d0**.

## Summary

There are two separate items. The coordinator asked for them to be kept apart.

1. **A product improvement, proven deterministically.** Main's background code-graph sweep (the index a world's first compile starts) parsed every file on main's thread while the user typed. It ignored the typing gate that the ingest and the indexer already keep. It now waits for that gate (`src/main/sweepPause.ts`). Unit tests guard this, and two mutants turn them red (below).
2. **The flake: NOT fixed. The sweep is a contributing load, not the cause.**
   - The final macOS soak at 307485ac had test 5 fail once: job 45900256648 (3,1), p95 56.6 ms, passing on retry at 23.4. On that attempt main was at 9% normalized, the sweep standing aside as designed.
   - With the fix, 1 of 17 attempts went over budget, against 15 of 26 in the pre-fix, alone and diag runs and 4 of 14 for the mutant (19 of 40 without the fix). That is a real improvement, but the test is still flaky.
   - The slow leg is main to the page's screen. The renderer is not busy in it: no long tasks, and long frames with blocking 0. Something between main's send and the renderer seeing the data waits.
   - Even with the sweep held, the slow keys still fall only in the recompiles (the first compile's keys reach at most 23 ms). So the first-compile-against-recompiles split, which I had taken as the sweep's signature, is NOT explained by the sweep. Something else differs in the recompiles, and I have not found it yet.

## 1. What is the compile, and why does it run during the typing window?

- **It is the test's own deliberate load.** Test 5 types into a terminal. Meanwhile it runs `worldCompile` and then repeated `worldRelayout` on `loadProject`: 12 areas of 170 files, 2,040 TypeScript files.
- **No other compiler or tool runs.** A `ps` sampler on the runner (diag soak 45891324875, sha 7fddd244) found only the app, the Playwright runner and the macOS daemons (WindowServer, trustd, mds, dasd, provjobd). Spotlight indexing is already off in the soak and in Tests (`mdutil -a -i off`).
- **What that load sets off in the app:**
  - **The world compile** runs in the Lumopolis utility process at nice 10, at about 0.7-0.9 of a core (ps).
  - **Main's background code-graph sweep.**
    - In `snapshot` (index.ts), an unindexed project compiles from a listing the world process makes. `void worldClient.whenCompiled(root).then(() => indexInBackground(root))` then starts main's own sweep once that first compile ends.
    - The sweep parses every file with tree-sitter on main's thread and yields every 16 files.
    - While it runs, `graphSweeping(key)` is true, so each recompile lists and reads the files in the world process again. That costs 500-1,600 ms on the runner, not the "about 350 ms" an old test comment said.
- **So yes, the app was doing heavy background work during typing.** The sweep was gated only on the loop governor. The governor measures main's event loop, which the sweep never starves, because it yields.

## 2. Is the cost on the echo path, or starvation?

Starvation, not a slow code path. In every failing run:

- **Legs:** page to main has p95 2-9 ms, and main to the shell and back has p95 1-6 ms. **Main to the page's screen has p95 51-61 ms**, against 15-22 ms with no compile running.
- **Page:**
  - There are no long tasks.
  - The long animation frames (4-30 per run, up to 2.6 s in all) have blocking 0 ms, rendering 1-36 ms, and no scripts.
  - The page's own 10 ms timer is at most 57-171 ms late.
  - The renderer's main thread has no work of its own to do. It and the threads that feed it (IPC delivery, the compositor) wait for a core.
- **Main:** its 10 ms timer has p95 2-8 ms. Main answers the key and sends the echo on time.
- **Machine:** os.cpus() shows 267-299% of 300% during compiles.
  - ps over the typing window (diag 45891324875) puts it in the app:
    - the world host at 71-91% of a core;
    - main at 60-80%;
    - the renderer at 16-18%;
    - the GPU process at 10%;
    - WindowServer at 9-11%;
    - the Playwright runner at 10-14%;
    - trustd at 8-32%.
  - (Electron's `getAppMetrics` divides by the core count on macOS, so its "Browser 23%" is about 0.7 of a core.)

### Does the failure data show the sweep running during the typing window?

**Yes, in every original failing run. It runs just as much in the passing runs.**

- **Main's normalized CPU during the compiles.** It is 17-24% in the four original failing runs, that is 0.5-0.7 of a core, almost all of it the sweep: once the sweep stands aside, main drops to 8-13%. The four runs:
  - 45770208233: 57.1 ms, 24%;
  - 45852082659: 60.9 ms with 23%, and 66.1 ms with 18%;
  - 45883300618: 56.0 ms with 24%, and 54.1 ms with 23%;
  - 45886260732: 68.8 ms with 17%, and 53.8 ms with 23%.

  With no compile running, main stays at 25-36% (the sweep is still going), against 2-9% with the fix.
- **Passing pre-fix runs** in the same soaks (p95 18-36 ms) have main at 21-27% too.
- **Timing within a run.** The sweep starts only when the first compile ends.
  - In 13 of the 16 pre-fix attempts, the keys typed during the first compile, before the sweep, stay at a maximum of 18-30 ms.
  - Those typed during the recompiles, with the sweep running, reach a maximum of 47-81 ms in 13 of 16.
  - All 9 pre-fix attempts over budget have recompile keys over 50 ms. Two of them also had a slow key in the first compile, at 165 and 55 ms.
  - With the fix, the recompile keys still sometimes reach a 52-69 ms maximum (3 of 12), but too rarely to move the p95, which tops out at 34.9 ms.

Per attempt, all 3-core macOS runs (p95 is the asserted number; "main" is main's normalized CPU during compiles):

| group (sha) | attempts | p95 > 50 ms | main during compiles | world host | machine |
|---|---|---|---|---|---|
| pre-fix soaks and CI (3d2c6cd1 and earlier) | 16 | 9 | 17-27% | 22-35% | 267-303% |
| world-view alone, 45891113750 (main) | 6 | 3 | 23-27% | 28-34% | 268-299% |
| diag, 45891324875 (7fddd244) | 4 | 3 | 22-26% | 27-33% | 277-293% |
| **mutant**, 45898508214 (d58d9db6: the fix with the wiring reverted) | 14 | 4 (2 of 12 jobs failed) | 20-27% | 25-34% | 270-332% |
| **fix**, 45898498002 (2d74062c) | 12 | **0** (max p95 34.9) | **8-13%** | 30-38% | 194-283% |

- **The control.** Fix and mutant differ only in the sweep's `pause`.
  - The world host does the same recompile work in both: `graphSweeping` stays true at least as long with the fix, because the sweep is held. In fact the world host gets more CPU with the fix, 30-38% against 25-34%.
  - Only main's share changes.
  - Pooled before the fix, 19 of 40 attempts were over budget. With the fix, 0 of 12 were. At a 29% rate (the mutant's own), 0 of 12 has odds of 0.71^12, about 1.6%. At the pooled 47.5% rate the odds are about 0.04%.
- **What does not separate fail from pass before the fix:**
  - main's CPU (both 17-27%);
  - the machine's load (both 267-303%);
  - the GPU process (3-4% in both).
- **What does go with failures:**
  - more long animation frames: 4-30 per run, 635-2,620 ms in all, against 0-5 and at most 434 ms in passing runs;
  - somewhat less CPU for each Electron process, with the world host at 22-31% against 30-35%.

  Both are signs that the app's threads got less of the machine. This is the VM's scheduling, not anything the app does differently from run to run.

## 3. Is it a real product problem?

- **Yes, for the sweep.**
  - A user on a 3-core Mac who opens Lumopolis on a large project, or opens a terminal in one (which starts the same sweep), and types while the index runs, has main's thread spending about 0.7 of a core on parsing that could wait.
  - The project already had the rule the sweep broke. typingQuiet.ts says: "Nothing starts within 500 ms of a keystroke." The ingest and the indexer kept it. The code-graph sweep only asked the governor.
- **Fix (app), `src/main/sweepPause.ts`.** `sweepPause()` waits for `whenNotShed()`, then for `whenTypingQuiet()`. Both full-sweep call sites in index.ts hand it to `buildCodeGraph` as `pause`:
  - `memory:ingest-code`;
  - `buildGraphFor`, which serves `code-graph:build` and the world's background index.
- **While keys arrive,** the sweep runs at most one 16-file slice every 2 s (the cap): delayed, never starved. After 500 ms of quiet it runs at full speed. Nothing on the typing path changed: `noteTyping()` was already called on every terminal write.
- **The rest of the contention is the test's own deliberate load and the runner,** not a defect: a world compile at nice 10, the renderer, the GPU process and macOS daemons on 3 cores. The test measures typing during exactly that load, and it should.
- **Considered and rejected:**
  - Nice 19 for the world host on macOS (diag B). The world process alone was not the problem, as the first-compile keys show.
  - Waiting for the index before typing, or measuring only while the machine is idle. Either would hide this very regression.
- **The test is unchanged:** the same 50 ms budget, sample counts and assertions. Only two comments changed, both of which had described the recompile cost wrongly.

## 4. The shard question

Settled: the shard is not the cause. A soak of world-view.spec.ts alone at main, 45891113750, still failed 2 of 4 shard-1 copies.

## Guard (deterministic) and mutants

The guards:

- `tests/electron/sweepPause.test.ts` covers the real gates:
  - no wait when idle;
  - a key holds the sweep for QUIET_MS and no longer;
  - the wait is capped at QUIET_MAX_WAIT_MS;
  - SHED holds it until it ends;
  - the order is governor first, then typing.

  It also has a `buildCodeGraph` integration test: 40 files with typing in progress. The sweep holds at its first boundary, below 40 parsed, and then finishes once the line is quiet. sweepPause.ts has 100% coverage.
- `tests/electron/codeGraphSweepGate.test.ts` (static) requires `pause: () => sweepPause()` on every `buildCodeGraph` call in index.ts, and the import.
- `tests/electron/mainIpcMemory.test.ts`: both handlers' `pause` resolves `undefined`, which sweepPause does and whenNotShed does not (it resolves `false`).

The mutants:

- **Wiring mutant** (index.ts back to `pause: () => whenNotShed()`). 4 tests are red:
  - two in codeGraphSweepGate;
  - "wires the ingest deps and the graph builder…" and "an unindexed root compiles from the host snapshot…" in mainIpcMemory.

  The result: 4 failed and 384 passed. Restored.
- **Module mutant** (sweepPause.ts drops `await whenTypingQuiet()`). 4 of the 6 sweepPause tests are red:
  - quiet period;
  - cap;
  - order;
  - the buildCodeGraph hold.

  Restored.
- **Soak mutant**, 45898508214 at d58d9db6 (the fix with the wiring reverted): 2 of 12 macOS jobs failed test 5 on both attempts, at p95 53.8/52.4 and 56.7/59.2. The fix soak, 45898498002 at 2d74062c: 12 of 12 passed, with 0 retries.

## Commits

- **2d74062c:** the fix, its unit tests and the corrected test comments.
- **307485ac:** the handler tests assert the new wiring.
- **Files:**
  - `src/main/sweepPause.ts` (new);
  - `src/main/index.ts` (two `pause:` sites and one import);
  - `tests/electron/sweepPause.test.ts` (new);
  - `tests/electron/codeGraphSweepGate.test.ts`;
  - `tests/electron/mainIpcMemory.test.ts`;
  - `e2e/world-view.spec.ts` (comments only).
- **Checks:**
  - Typecheck is clean.
  - Lint has 0 errors; its warnings were already there.
  - Targeted vitest passes: sweepPause, codeGraphSweepGate, typingQuiet, loopGovernor, mainIpcMemory and memoryPlannerProxy.

## Final soaks (sha 307485ac, all 9 Lumopolis specs, copies [1, 2], 4 shards)

Each job's checked-out sha (from its log) is 307485ac33a5476e92096ff7123f4a1e738a91d0, and each job's runner image matches its OS. **Not clean:**

| run | OS | jobs | failed | flaky (passed on retry) |
|---|---|---|---|---|
| 45900243294 | macos-latest (macos-26-arm64) | 8/8 green | 0 | 1: (4,2) `world-visual.spec.ts:834` test 3, "this repository keeps its labels apart" (2.2 min attempt) |
| 45900256648 | macos-latest | 8/8 green | 0 | 1: (3,1) **world-view test 5, p95 56.6 ms** (retry 23.4) |
| 45900270802 | windows-latest (windows-2025-vs2026) | 8/8 green | 0 | 1: (2,2) `world-responsive.spec.ts:1311`, "dragging the pane divider with a line card open stays smooth" |
| 45900285688 | ubuntu-24.04 | 6/8 green | **2: (2,1) and (2,2)**, the same divider-drag test on both attempts: "no frame of the page spends over 200 ms on its own work during the drag" | 0 |

Test-5 attempts in the macOS final soaks: p95 17.2, 17.9, 56.6 (fail), 23.4 (retry), 31.9. Main was at 6-9% in all of them.

The divider-drag and world-visual failures are in checks this branch does not touch. The divider-drag check's timing is the PENDING SIGN-OFF work in 57119f20, 58595e49 and 0df37765 on main. I have not shown whether they also fail at 3d2c6cd1, so I am not claiming they are independent of this change: the sweep now runs later when keys arrive, and could overlap other tests differently.

## Open: the remaining test-5 cause (next step)

- **Known:**
  - Main sends each echo on time (main's timer p95 3 ms).
  - The page's thread has no long tasks.
  - The delay is between main's `terminal:data` send and the poll seeing the text.
  - It happens only in recompiles (`world:relayout`), with the sweep held or not.
  - The machine is at 265-300% of 300% throughout.
- **Candidates I have not tested:**
  - The IPC replies of each compile carry the whole WorldDoc back to the page (`world:relayout` returns ok(WorldDoc)), and `world:progress` and `world:updated` go to the same page. A large reply or update queued ahead of the echo on the same channel would hold it.
  - Recompile-only work in the world host or main after the first world exists, such as the repo watch that `indexInBackground` starts.
- **The next diag:** a Chromium trace of the renderer (CDP `Tracing.start` with the `ipc`, `toplevel`, `sequence_manager` and `devtools.timeline` categories) over test 5 on macOS. It would show, for each slow echo, which IPC or task sat ahead of it. Alongside it, a main-side log of each `world:*` send's size and time.

## Split into two items (2026-11-26, after the coordinator's plan)

- **Item 1, for review:** `batch/sweeppause` at f294a4586bc357665ce6780eef34c82a1fd75c0c, one commit on origin/main 3d2c6cd1.
  - It holds `src/main/sweepPause.ts`, the two `index.ts` call sites and the three test files.
  - The e2e/world-view.spec.ts comment edit is left out: it explained the recompile time by the sweep standing aside, which item 2 no longer supports.
  - The comments in sweepPause.ts and its test no longer claim the change fixes test 5. They give only the measured CPU cut and say it did not make the p95 steady.
  - The integration test now waits with a time bound (`vi.waitFor`, 15 s) instead of 200 setImmediate turns. That tick count ran out once under a parallel typecheck and lint, because the parser's first load is asynchronous.
  - Checks: typecheck clean, lint 0 errors (the 144 warnings are not new), targeted vitest 388 of 388, sweepPause.ts at 100% of lines, branches and functions.
  - Both mutants were re-proven red on the final test: dropping the typing wait fails 4 of 6, and wiring the governor back fails 4 of 382.
- **Item 2:** `batch/typeflake` now points at item 1 (f294a458); the two old commits (2d74062c and 307485ac) are superseded by it. The trace diag is on `diag/typeflake-trace`, 96b1613a, which is not for main. It adds:
  - a Chromium `contentTracing` recording over test 5, with `tf-key`, `tf-recv` and `tf-echo` user-timing marks;
  - each `world:*` invoke as main answers it, with its reply's size;
  - every other `webContents.send`, by channel, with the size of each world:* payload;
  - the slow leg split at the page's own `onTerminalData` listener (send to receive, then receive to seen in the buffer).
- **Soaks:**
  - the diag: macOS, world-view only, copies 1 to 6 (45905810782);
  - baselines of the 9 specs at 3d2c6cd1, to tell this work apart from the divider-drag and world-visual flakes: 45905813636, 45905816983 and 45905819754 (macOS, Windows, Ubuntu).
