# RESP report: world-responsive t3 and t4, plus the macOS first-try failures

Branch `t24/resp` (worktree `C:\Users\DavidEngelhart\repos\termpolis-agt`) is rebased on origin/main 0fce00f8 (VISFLAKE and MACSWARM in it). The head is fa74a337, pushed to `refs/batch/resp`. Nothing was pushed to main. Soak runs are in codedev-david/termpolis, workflow e2e-soak.yml, dispatched from throwaway branches `soak/resp-*`.

## Status

**Fix round 1 (review 0C/2I/7M) done: head 7dec09d3** on 72bf3554 (main 015b7247), soaks green on all three OSes with 0 retries. See "Fix round 1" below. Earlier status follows.

**Final soaks green, 0 failures and 0 retries on all three OSes** (soaked head fa74a337 on main 0fce00f8; whole `e2e/world*` set, copies [1, 2]). Rebased onto main 015b7247 as 72bf3554: tree = fa74a337 + main's 8 commits, no file changed on both sides except the soak workflow's zsh step, where main's 172ec7e0 replaces this branch's 5db190e2 (dropped in the rebase). Post-rebase checks: see the rebase section below.

## Commits (t24/resp over origin/main 0fce00f8, oldest first)

The SHAs are the ones after the rebase onto 0fce00f8. Soak runs named below on a run id from before the rebase ran the same change under its old SHA.

| sha | for | what |
|---|---|---|
| 9e355c28 | t4 | In software, the map's buffer holds at most a set number of screen pixels (`SOFTWARE_MAX_PIXELS`, `pixelBudgetRatio`). A 5K view draws at a lower ratio and is stretched to fit, as the low tier already does. |
| ff3834f0 | t3 | The memory host holds background calls through the 2 s linger after an interactive call (still capped at `BACKGROUND_MAX_WAIT_MS`). A bulk write can no longer slip in between the Ask's reads. |
| 522461a5 | t3 | Background embeds run on the embedding worker thread, so an ingest passage that takes seconds to embed no longer blocks the host thread the Ask's reads wait on. Interactive calls, single writes and searches still embed on the host thread. If the worker can't start or fails, the work falls back to the host thread. |
| a7e310ea | t4 | The canvas is never multisampled. The software budget is 1920 x 1080. |
| 7453a39e | soak only | The macOS soak turns Spotlight indexing off and runs world-responsive's reduced form, as Tests' e2e-lumopolis-macos does. |
| 618ed61b | t4 (Linux residual) | In software, one frame in flight: no frame (neither a change nor the looping motions) is drawn while the last frame's fence is unsignalled, for up to `SOFTWARE_FENCE_MAX_MS` (10 s). |
| cd8ffe4c | soak only | The soak installs Playwright's browsers (and with them ffmpeg) on macOS too, as Tests does. |
| 5eb1f74a | test only (world-visual, a regression from 618ed61b) | world-visual's `toBuildingsTier` waits, after each wheel notch, for the camera to move and then for a frame to be drawn before it reads the tier, instead of a fixed 120 ms. |
| 5db190e2 | soak only | The soak installs zsh on Linux, as Tests does. |
| 7ed73444 | test only (world-visual, a regression from 618ed61b) | world-visual's flight-ease check compares the first sampled step with the middle one only when that step ends before the middle. The per-point checks stay. |
| c756ea25 | world-scenarios console error (main 45521376035) | A frame that runs after the GPU takes the context, but before its `webglcontextlost` event arrives, draws nothing. |
| fa74a337 | t9 (macOS world-platform, fails on main too) | Opening the map in software no longer holds the page for seconds before the pane shows: `hasWebGL()` caches a context it found (`forgetWebGL()` after a failed renderer start), and the first software frame (every shader compile, 3.5 s on a macOS runner) comes one rAF late so the pane paints first. |

The product commits are covered by the unit suites. Lumopolis engine coverage stays at 100% (the `src/renderer/src/world/engine/**` threshold), and `tsc` is clean for web and node. The commits touch no user-facing wording and no batch 4 files.

## Failure 1: t3, the locked-memory answer said "it took too long to load"

**Cause.** The Ask's memory prep has a 10 s budget. It runs four reads one after another: the lock check with the search, the recent listing, then the lock check again. Two things pushed it past the budget on a busy runner drawing the map in software.

1. Between two reads the host lane was empty for a moment, and a background bulk write was let in then. Its embed ran on the host's single thread for seconds (3.6 s and 3.9 s were measured on Windows) while the next read waited behind it. Fixed by ff3834f0.
2. An embed that was already running when the Ask started blocked the host thread the same way, with no gap needed (25 s was measured on a busy runner). Fixed by 522461a5.

**Evidence.**
- Probe timings on a Windows runner showed the primer waiting behind two background embeds (3.6 s and 3.9 s) taking it past the 10 s budget.
- A background embed of up to 25 s was measured on a busy runner.
- Linux bisect probes: C (main + pixel budget), E (+ lane) and G (+ worker), with A/B soaks of the lane alone against lane + worker.
- With both fixes in, no soak has failed t3 on any OS, and neither has the final soak below.

**What the user sees.**
- *Before:* on a machine that is busy, for example drawing the map in software while a project is being ingested, an Ask made while the memory is locked answered "Answered without project memory (it took too long to load)." That is the wrong reason: the memory wasn't slow, it was locked. An Ask with memory available could also lose its memory context for the same reason.
- *After:* the Ask's reads are no longer interleaved with or blocked by background embedding, so it gets its answer within budget. It shows the correct note: "Answered without project memory (memory is locked)." Background ingest still runs; it just waits up to `BACKGROUND_MAX_WAIT_MS` or runs on the worker.

**Wording.** None changed. The existing sentences in `WorldAnswer.tsx` are used as they are, so there is nothing for David to sign off.

## Failure 2: t4, "Still reading the files" not shown within 300 s at 5K

**Cause.** The map is drawn in software (SwiftShader) on the runners. At 3840 x 2160 and 5120 x 2880, with MSAA on, a frame inside a district of thousands of parts took the GPU process past Chromium's GPU watchdog (exit code 512, `RESULT_CODE_HUNG`). After the second loss the map stays in 2D for good, the files note loses its place to the graphics notice, and the legend is gone. That is the t4 symptom.

The residual Linux flake had a further cause, found by probe N. In software, a change was drawn on the next screen frame whatever the GPU process was still doing, and a looping frame whose fence had not come was drawn 500 ms after the last anyway. Frames queued in the GPU process: a single draw call blocked the page for up to 18 s, and calls into the page (screenshots, clicks) waited up to 19 s. That is how the watchdog was still reached at 4K and 5K, roughly once in six Linux copies.

**Fix.**
- 9e355c28 and a7e310ea: in software, no MSAA on the canvas (at the high tier the city is drawn into the glow chain's unsampled render targets anyway, so those samples smoothed nothing), and a 1920 x 1080 pixel budget.
- 618ed61b: one frame in flight in software. A fence that never signals holds frames back at most 10 s, so nothing waits forever.
- A GPU draws at the screen's full ratio, every frame, as before.

**Evidence.**

| run | what | GPU exits | longest draw | longest call into the page | shard 1 (world-responsive) time |
|---|---|---|---|---|---|
| 45501611202 | 7453a39e (budget + no MSAA), Linux, 6 copies | 1 (t2 :929 "Unable to capture screenshot", passed on retry) | not measured | not measured | 17.8 m in the flaky copy |
| 45509486028 | probe N: 7453a39e + counters, Linux, 6 copies | 0 | 18 s | 19 s | 9.1 to 14.2 m (mean 11.4) |
| 45509489819 | probe N2: N + the fence gate, Linux, 6 copies | 0 | 1.5 s | 9.3 s | 6.9 to 8.7 m (mean 7.8, about 31% faster) |

- Probe N's counters showed the mechanism: forced draws at 500 ms with the fence unsignalled, and change frames drawn every rAF with no gate.
- N2 removed both and cut the worst draw from 18 s to 1.5 s.
- On real hardware (david-linux, a GPU), t4 alone passed on 7453a39e in 5.5 min with no retries. On the final head cd8ffe4c it passed in 1.9 min, also with no retries.

**Batch 3.** Not the cause. The t4 failure is a software-render GPU loss, and it goes away with the pixel budget, no MSAA and the fence gate while batch 3's changes stay in. Nothing in batch 3 was reverted or changed.

**VISFLAKE.** It is in main (28d88a03), which this branch is rebased on, and its software loop pacing (`softwareLoopGap`, the fence-read loop) is kept. 618ed61b extends VISFLAKE's fence from the looping frames to every frame and removes the 500 ms forced draw. VISFLAKE commits were tested only on throwaway branches.

## macOS first-try failures in main's Tests run 45475556087 (28d88a03)

- **t4 (the only real failure).** "Still reading the files" did not show within 300 s at 1440 x 900 @2x, so 2880 x 1800 was drawn in software with MSAA and no budget. It is the same software path as on Linux, and the same commits change it. But the GPU loss on macOS is inferred, not seen:
  - Tests' log has no probe output and no context-loss line for it. The test ran 5.1 min, with no note.
  - The probe run on main 28d88a03 (`refs/batch/resp-probe-mac0`, run 45514077554, 2 copies) did not reproduce it. t4 passed in 54 s and 48 s, and neither copy's probe log shows a context loss or a GPU exit.
  - So on macOS it is an intermittent stall that a 2-copy soak doesn't hit. The evidence that the branch fixes it is the macOS soak in the table below (0 retries), not a before-and-after probe.
- **The other four retries.** world-responsive is a serial describe, so one failure re-runs the whole block. The four others were re-runs, not failures.
- **Typing p95 miss in the soak (world-view test 5).** It failed on main 28d88a03 as on the branch (p95 52 to 76 ms, runs 45496248469 and 45496242676), while Tests passes it. The soak was missing what Tests' e2e-lumopolis-macos does: it turns Spotlight indexing off and runs world-responsive's reduced form. Fixed in the soak by 7453a39e; not a product bug.
- **world-platform beforeAll timeout in the soak.**
  - `page.waitForLoadState` timed out at 30 s in `launchWorldApp`, then beforeAll at 120 s, on try and retry. It failed on main as on the branch (A/B runs 45508025898 and 45508033022).
  - Cause: the soak installed Playwright's browsers only on Linux. On macOS the recording launch (world-platform records its video there) had no ffmpeg, and its window never loaded. That is the same hang the spec already describes for Windows CI, which installs no ffmpeg and so doesn't record there.
  - Tests installs them on both macOS jobs. Fixed in the soak by cd8ffe4c; not a product bug.

## Two more failures the final soaks found

- **world-visual test 3, "a click 2,0 px off the aim point opened another card"** (Linux x3 on cd8ffe4c: 2 of 3 copies, try and retry; Linux whole set on cd8ffe4c: 1 flaky).
  - Caused by 618ed61b. `drawn().tier` is set once per drawn frame. With one frame in flight, a software frame can be drawn some time after a wheel notch.
  - `toBuildingsTier` read the tier 120 ms after each notch, so it read a tier one notch late. It stopped one notch further in than before: the trace shows 8 notches against 7. It then aimed at a camera the test hadn't planned for, and a 2 px offset landed on a neighbouring building.
  - The product is right: the tier follows the drawn frame. 5eb1f74a makes the helper wait for the camera to move and then for a new drawn frame (the 15 s wait is the 10 s fence cap with room to spare). Linux world-visual x6 on 5eb1f74a (run 45517811109): 6 of 6 copies passed 15 of 15, with no retries.
- **world-platform test 8, "zsh is not installed (offered: bash, powershell)"** (Linux whole set on cd8ffe4c, both copies, try and retry).
  - The soak installed no zsh on Linux. Tests installs it for exactly this test, and in CI the test fails rather than skips when zsh is missing.
  - Fixed in the soak by 5db190e2, which copies Tests' step. Not a product bug.

## Final soaks (0 retries is the bar)

| OS | run | shard 1 | shard 2 | shard 3 | shard 4 | failures | retries |
|---|---|---|---|---|---|---|---|
| Linux (ubuntu-24.04) | 45530584175 | 21 / 21 passed | 29 + 2 skipped / 29 + 2 skipped | 9 / 9 | 15 / 15 | 0 | 0 |
| Windows (windows-latest) | 45530594054 | 20 + 1 skipped / same | 28 + 3 skipped / same | 9 / 9 | 15 / 15 | 0 | 0 |
| macOS (macos-latest) | 45530605464 | 21 / 21 | 29 + 2 skipped / same | 9 / 9 | 15 / 15 | 0 | 0 |

Cells are copy 1 / copy 2. Skips: the two `WORLD_SCENARIO_HUGE=1 only` scenarios everywhere; on Windows also world-platform test 8 (bash and zsh, POSIX only) and world-ask's labelling-on evidence chip (gated, as in Tests).

The targets:
- world-responsive :1078 and :1151: passed in every copy on all three OSes (Linux 1.7 m and 1.9 m for :1151).
- world-platform t9 on macOS: passed in both copies (10.3 s, 10.8 s) with the pane check at its existing 5 s. On main it failed try and retry in 2 of 3 probe copies (45527259876).
- world-scenarios :536 (console errors): passed everywhere; no page errors.
- world-visual ease: passed everywhere.

## Residual risk

- The macOS soak runs world-responsive's reduced form with Spotlight off (7453a39e), as Tests' e2e-lumopolis-macos does. The full-size macOS world-responsive isn't soaked, and Tests doesn't run it either.
- The macOS t4 GPU loss was inferred, never seen (no probe reproduced it on main). The evidence is the green soaks, not a before-and-after probe.
- t9 is green with the hasWebGL cache and the one-rAF first-frame deferral alone. Viewer creation (~1.5 s of createThreeRenderer on a macOS runner) still runs in WorldView's effect before the first paint. It fits inside 5 s, but on a slower runner deferring viewer creation until after a paint is the next lever if t9 ever flakes.
- Two soak copies per OS is the release bar the controller set. Rare flakes (under ~1 in 6 copies) can still hide below that.

## Probe branches (never to land)

- `refs/batch/resp-probe-n` (65889eeb): instrumentation only.
- `refs/batch/resp-probe-n2` (2a09c8df): N plus the candidate fence gate.
- `refs/batch/resp-probe-mac0` (8c0684d8): main 28d88a03 + the soak workflow + probe counters, for the macOS t4 mechanism.
- Throwaway soak branches: `soak/resp-final4`, `soak/resp-final5`, `soak/resp-mac0`. Delete them once this lands.

## Rebase onto main 015b7247

- Rebased t24/resp onto 015b7247 (PRIMERRACE, WSMAC, soak zsh): head **72bf3554**, pushed to `refs/batch/resp` and `soak/resp-final6`. The pre-rebase head fa74a337 is kept locally as branch `resp-pre-rebase`, and `soak/resp-final5` still points at it.
- The only conflict was `.github/workflows/e2e-soak.yml`, where both sides add the Linux zsh step and only the comment differed. Main's version was kept, and 5db190e2 was dropped as redundant (11 commits now). `git diff fa74a337 72bf3554` is exactly main's 8 commits plus that comment.
- Reran what the rebase could touch: tsc web and test clean; `tests/renderer` + Sidebar + useAutoPrimer 184 files / 5664 tests passed. E2E: world-responsive + world-platform on Linux, 1 copy, run 45534513079 (main's Sidebar layout change could shift the pane): **success, 15/15 passed, 0 retries** (world-platform 1-10 incl. t8 zsh and t9; world-responsive 899/929/1078/1151/1247). Shards 2 and 4 got no tests (2 files over 4 shards).

## Fix round 1 (resp-review.md: 0C/2I/7M), on top of 72bf3554

Commits, oldest first (head **7dec09d3**, pushed to `refs/batch/resp` and `soak/resp-final7`):
- 351cca45 memory: I-1 + M-2. `ON_THREAD_CALLS` (`warmProbeEmbeddings`, `routerWarm`) makes `embedsOffThread` false whatever the lane, so the warm probe and the router's seed embeds load the host thread's model, which every interactive embed uses. The worker is not warmed: nothing waits on a background embed, and its cold load runs on the worker thread. The handleCall JSDoc is back above handleCall.
- 312aeae4 memory: M-1. Worker embeds are serialized client-side (`workerTurn`), so the 60 s/10 s clock starts when the worker starts the embed. A background embed waits its turn unbounded (each one ahead has its own bound). An interactive one on main's plain worker waits at most 10 s, then runs in process without disposing the busy worker. A timeout rests the worker: the next embed after `WORKER_RETRY_MS` (5 min) spawns a new one. `WORKER_MAX_TIMEOUTS` (3) in a row with no answer between them retire it for the session, with one console.warn. tryWorkerEmbed now takes embedBatch's worker instead of calling ensureWorker again; a worker given up while an embed waited is caught by `workerTransport !== w`.
- 7dec09d3 lumopolis: I-2 + M-6. `onContextLost` calls `forgetWebGL()` on every loss: the first loss and the one that calls dropToFlat, which is only ever called from there. The webglFound comment now says "per mount".

Red evidence (each test written first, failing for the reason named):
- I-1 (memoryHostCancel): "expected true to be false" (embedsOffThread on the background lane), then "expected [ true, true ] to deeply equal [ false, false ]" (inBackgroundEmbeds seen by the warm probe's embed).
- I-2 (createWorldViewer): "expected 1 to be greater than 1" (no new getContext probe after a loss, because the cached yes was kept).
- M-1 (localEmbedder): queue time: "expected [ [ [ 1 ] ], [ [ 2 ] ], [ [ +0 ] ] ] to deeply equal [ [ [ 1 ] ], [ [ 2 ] ], [ [ 3 ] ] ]" (the third of three 25 s passages lost the worker); respawn: "expected [ 1, 1 ] to deeply equal [ 1 ]" (a queued embed was sent to the worker given up); count reset: "expected [ [ +0 ] ] to deeply equal [ [ 2 ] ]" (no new worker after the rest). The plain-worker interactive bound test timed out at 30 s (the Ask waited behind the passage with no bound) before the bounded turn wait was added.

Checks:
- tsc web, test and node with `--composite false`: clean.
- tests/renderer: 182 files / 5355 tests passed; createWorldViewer.ts + threeRenderer.ts 100/100/100/100.
- localEmbedder + memoryHost, by the 36 test files that import them: 1176 passed. Every new line and branch is covered. The gaps that remain were already there at 72bf3554, which had more with the same tests (localEmbedder 113/189/211-219 for the real-ORT load paths, whose test files skip on this machine, and memoryHost 229 for the weave catch). Two gaps HEAD had (316, 333) are gone.
- Full tests/electron under coverage: 21198 passed, 8 failed in 4 files that import neither module (accountsChooserE2eMock, codeIngest, gitSafetyHarness, worldGitHttps: 30-150 s real-git and PTY timeouts under load). RERUN_ALONE.

Left, with reasons:
- M-3 (two ORT sessions, tens of MB): the cost of keeping the host thread warm for interactive embeds while the worker takes the background ones. Accepted; I-1 needs the host-thread copy.
- M-4 (background throughput after interactive bursts, the linger): bounded and intended. Background work yields to an Ask; it does not starve.
- M-5 (the dt cap after long fence waits): cosmetic, one capped animation step.
- M-7 (world-visual's ease gate narrower): its per-point ease checks still prove easing.
- Not done: `graphics('flat')` in the renderer-creation catch. GRAPHICS_FLAT's text ("The graphics stopped again") would mislead there, the gap predates this branch, and it is not in the fix list.

Soaks on 7dec09d3, copies [1, 2], specs world-responsive + world-ask + world-scenarios (its "second loss shows the 2D map" test is the context-loss/flat one; world-engine has none) + world-platform (t9, the hasWebGL cache):
| OS | Run | Result | Per copy | Retries |
|---|---|---|---|---|
| Linux (ubuntu-24.04) | 45541697323 | success | 37 passed, 2 skipped (both copies) | 0 |
| Windows | 45541704550 | success | 35 passed, 4 skipped (both copies; 2 more are Windows skips in shard 1) | 0 |
| macOS | 45541709993 | success | 37 passed, 2 skipped (both copies) | 0 |

Shard 4 drew no tests (four spec files over shards 1-3). world-responsive :1078/:1151 (shard 2) passed in every copy: Linux 7.8-7.9 m, macOS 3.2-5.0 m, Windows 12.3-13.4 m.

## Resume here (checkpoint 2026-11-24, fix round 1)

- Fix round 1 committed and pushed, head **7dec09d3**. Soaks 45541697323 / 45541704550 / 45541709993 all green, 0 failures and 0 retries. **Fix round 1 DONE at 7dec09d3**, waiting on the controller's re-review and landing. Delete `soak/resp-final4..7` and `soak/resp-mac0` once it lands.

## Fix round 2 (resp-fix1-review.md: 0C/1I/3M), on top of 7dec09d3

Rebased t24/resp onto origin/main f5c626fd (PORT: accounts, primer, agentIntegrationManager). The rebase was clean, and it touched no world or memory-host file. Round-1 heads after the rebase: a38bbb3d (I-1 + M-2), 8682443b (M-1) and f9fdf5db (I-2 + M-6).

Commits, oldest first (head **07e0442d**, pushed to `refs/batch/resp` and `soak/resp-final8`):
- 9b464839 memory: F-1, F-3 and F-4.
  - **F-1.** A null answer from the worker is now a failure, just like a throw or a timeout:
    - `runOnWorker` calls `failWorker(w)`, which disposes the worker, sets the transport to null and rests it for `WORKER_RETRY_MS`.
    - Each failure counts toward `WORKER_MAX_TIMEOUTS` (3). The count resets only on a vector.
    - A worker that a new spawner has already replaced is only disposed, and its failure is not counted.
    - Embeds queued behind a failed one fall through `workerTransport !== w` and run in process at once.
    - `createWorkerTransport` sets a `dead` flag on exit or error, so a later `embed` resolves null at once instead of posting to an exited thread.
    - A batch that holds a blank (or non-string) text stays in process. The worker answers null for a blank text, and that would otherwise count as a crash.
    - The warning now says "failures in a row".
  - **F-3.** embedBatch sets one `deadline` per interactive call (now + 10 s). `tryWorkerEmbed` races both the turn wait and the run against `deadline - Date.now()`.
    - A run the caller gave up on keeps the worker's turn until it answers or its own 10 s bound passes, so the next embed's clock still starts when the worker is free. Worker fault accounting stays at the run's own bound, so a slow answer within that bound does not dispose the worker.
    - Background embeds are unchanged: there is no deadline, and each run has its own 60 s bound.
  - **F-4.** `setWorkerSpawner` and `resetWorker` reset `workerTurn = Promise.resolve()`.
- 07e0442d memory: F-2.
  - `warmProbeEmbeddings` returns early only when `embeddingsAvailable === false`, or when it is `true` and `isEmbedderReady()` (this thread's backend is loaded). Otherwise it embeds.
  - memoryClient's new `warmLateHost()` sends `warmProbeEmbeddings` and `routerWarm(userDataPath)` to a host that comes up after the app's own warm-up: after a respawn's `spawnAndInit` resolves, and after `retryStart` succeeds.
  - Neither call is awaited, and a failure is swallowed.
  - The first start is not warmed twice: index.ts still warms it.

Red evidence (each test was written first and run against the round-1 code):
- F-1 (localEmbedder): `expected false to be true`. The embed queued behind the null-answering worker had not settled; it was waiting out the 60 s timeout on the dead transport.
- Blank text (localEmbedder), run alone: `expected [ [ 3 ], [ 2 ] ] to deeply equal [ [ +0 ], [ +0 ] ]`. The blank went to the worker. In the full-file red run it timed out at 30 s instead, behind the F-1 test's hung slot, which is the F-4 trap.
- F-1 and F-4 were also re-run alone against the round-1 source, and failed with the messages above.
- F-3 (localEmbedder): timed out at 30 s. Before the fix, the Ask that waited 6 s behind a passage got a further 10 s and the worker's answer, not the in-process answer at 10 s.
- F-4 (localEmbedder): `expected false to be true`. The new worker's embed waited behind the old worker's hung slot.
- F-2 probe (memoryEmbeddingsProbe): `expected "vi.fn()" to be called 1 times, but got 0 times`. The probe was skipped because `embeddingsAvailable` was true while this thread's model was cold.
- F-2 respawn (memoryHost) and retry (memoryClientFallback): `expected [ 'memoryCount' ] to deeply equal ArrayContaining{…}`. Nothing warmed the new host.
- One more test is green on both sides. It pins that a respawn coming up after the client was torn down warms nothing, because its ready belongs to a stale child.

Checks:
- tsc web, test and node with `--composite false`: clean. ESLint on the 8 touched files: clean. The touched source files stay LF.
- The 132 electron test files that import localEmbedder, memoryHost, memoryClient, embedWorker, swarmMemory or setWorkerSpawner: 127 passed, 5 skipped (4265 tests passed, 18 skipped).
- tests/renderer: 182 files / 5355 tests passed.
- Coverage: every new line, branch and function in localEmbedder.ts, memoryClient.ts and swarmMemory.ts is covered.
  - The gaps left in localEmbedder (113, 189, 211-219) are the real-ORT load paths, and they were there at 7dec09d3.
  - memoryClient's gaps (371, 707) were also there before.
  - embedWorker.ts is excluded from coverage, as before.
  - I removed a defensive `if (!initParams) return` in `warmLateHost`. A stale child's ready is ignored, so it could not be reached. It is now a cast, which the file already uses for the same reason.

Soaks on 07e0442d, copies [1, 2], with seven specs:
- world-ask and world-responsive (memory-backed Ask and the world pane);
- the specs that drive the memory host and the embedder: memory-host-unavailable, compaction-reprime, memory-cross-agent-recall, memory-panel and conversation-ingest-watermark.

No world spec beyond those two was re-soaked, because the rebase touched no world file on main's side.

| OS | Run | Result | Per copy | Retries |
|---|---|---|---|---|
| Linux (ubuntu-24.04) | 45547435317 | success | 30 passed, 9 skipped (both copies) | 0 |
| Windows | 45547438961 | success | 38 passed, 1 skipped (both copies) | 0 |
| macOS | 45547443044 | success | 30 passed, 9 skipped (both copies) | 0 |

0 failures in every shard and copy. The skips are the specs' own platform gates; Windows runs more of them. Shard 4, the long one, took Linux 6.8-7.7 m, macOS 4.1-4.4 m and Windows 8.6-9.9 m.

## Resume here (checkpoint 2026-11-24, fix round 2)

- Fix round 2 committed and pushed, head **07e0442d**, at `refs/batch/resp` and `soak/resp-final8`. Soaks 45547435317 / 45547438961 / 45547443044 all green, 0 failures and 0 retries. **Fix round 2 DONE at 07e0442d**, waiting on the controller's re-review and landing.
- Delete `soak/resp-final4..8` and `soak/resp-mac0` once it lands.
