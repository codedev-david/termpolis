# Flaky e2e on main: report (2026-11-25)

Worktree `C:/Users/DavidEngelhart/repos/termpolis-flake`, branch `t33/flakes`, pushed to `refs/heads/batch/flakes`.
Final sha: **0998f06d (0998f06decc113f642c8dd84b78c60c37bcebe31)** on batch/flakes2, the round-2 follow-up (N-1, N-2; section 10) on top of main at bf88db4c, which holds the earlier fixes through 60aafe29 (section 9). Base: main at 73b76e54. `export-page` was not touched.

## Evidence: failing tests over the last ~40 Tests runs on main

Collected with `gh run list` / `gh run view --log-failed` and the uploaded test-results (export-page excluded).
"Both tries" means the test failed its retry too; "flaky" means it passed on retry.

| Test | Times | OS (job) | Error | Status |
|---|---|---|---|---|
| lumopolis-sources.spec.ts:250 / :275 | 1 (both tries) | Windows (e2e-windows 2) at 73b76e54 | waited on a new world's parts and read the previous world's | **Fixed here** (47eb26c5) |
| world-platform 8 (:414) | 1 | macOS (lumopolis-macos) at 015b7247 | the `lumopolis` sequence check matched `7377` inside the runner's host name | **Fixed here** (47eb26c5) |
| world-platform 9 (:489/:491) | 2 | macOS at 0fce00f8, 23977fb8 | second Design-world open took ~6 s on SwiftShader; waited 5 s | **Fixed here** (47eb26c5) |
| launch-intro :332, :376, :389, :440, :450 (+ soak-only: Windows stale frame time, macOS first launch of a runner) | 2 runs (2 failed + 3 flaky at 8089f7ec; 1 at 33167cc5) | macOS (e2e-smoke-macos) | "toBeVisible" finds no intro; the intro left without ever reaching the screen | **Fixed here** (191922e1; soak cases 06d0a981, 0cb2564c) |
| world-scenarios :536 (no page errors) | 1 flaky | macOS at 0fce00f8 | `pageerror: Cannot read properties of null (reading 'trim')` | Fixed on main by 3e60d024 (in HEAD) |
| world-responsive :1151 (+ :1078 flaky; earlier :994, :1002, :857) | 5 | Linux (e2e-full 5) at 0fce00f8, 63f55ba7, 93bff27d; Windows (5) at 2740c6a7, 63f55ba7; macOS at b44d7718, cfb86bc1 | WebGL context losses at 5K drop the map to its 2D fallback mid-test | Fixed on main by the software-render commits (bb661341, 7c70a5e7, 0d586cc9, 97b76b52); diag soaks: 0 losses, 0 retries |
| world-visual 3 (:798/:805), "label every line" :1147, world-engine :61, world-view 8 :681 | consistent across OSes in the same runs | all three | real regressions, not flakes (failed on every OS at those shas) | Fixed on main before 73b76e54 |
| world-ask 6b :336, world-ask 2 :260, git-dot :134, world-responsive :841, windows-4 38-min timeouts | 1 each (older) | Windows | Ask agent start starved by software-composited blur (6b), others older | 6b fixed on main by bb661341; none recur since |
| unit (macOS) case-sensitive path failures | deterministic | macOS | path case | not flakes; not recurring |

Main runs after 73b76e54 fail only in `export-page` (owned by another agent).

## Root causes and fixes

### 1. Stale world probe (lumopolis-sources, Windows) — 47eb26c5
The e2e world probe (`window.__lumopolisProbe`, set by WorldView) kept describing the previous world while the
next one loaded, so a test waiting for the new world's parts could read the old world's and move on early, then
fail on the next step (both tries failed at 73b76e54 on Windows, where the next world loads slowest). Fix (product): WorldView sets the probe only for the world it actually shows (deps
`[viewer, doc]`), with a unit test in WorldView.test.tsx.

### 2. `7377` in a macOS host name (world-platform 8) — 47eb26c5
The check for the `lumopolis` OSC sequence looked for a bare `7377`, which the macOS runner's host name in the
prompt can contain. Fix: look for `7377;` (the sequence's own form), in world-platform.spec.ts and
lumopolis-openers.spec.ts. The assertion is as strict as before; it no longer matches unrelated text.

### 3. Second Design-world open on SwiftShader (world-platform 9) — 47eb26c5
The second open needs a fresh WebGL context, which SwiftShader on macOS holds up for ~6 s (measured in the failing
traces); the test waited 5 s where test 8's opens of the same pane wait 20 s. Fix: the second open waits on the
same real condition (the pane showing the design world's three parts) as long as test 8 does.

### 4. Launch intro skipped on a busy cold launch (launch-intro, macOS smoke) — 191922e1
The intro's not-painted limit (`NOT_PAINTED_MS`, 1 s) counted from **mount**. On a cold macOS runner the app's own
startup held the page before its first frame. Diag soak 45574525226 (macOS, 3 copies, timing logs, never merged)
measured: first rAF at +125 to +516 ms after mount, stage animation start at +791 to +1093 ms after mount. One run
ended "not painted" at +1022 ms before `ready` had resolved; another ended "late start" with the start at +1093 ms
and its timer firing 800 ms late on a blocked main thread. So the intro removed itself before it ever reached the
screen, and every test after it saw no intro. Measured from the first computed frame, the slowest start was 823 ms,
inside the limit, which is exactly what launch-intro.spec.ts already asserts (`shownAt - firstAt < NOT_PAINTED_MS`).
Fix (product, LaunchIntro.tsx): the limits count from the first frame the page computes with the overlay. Until
that frame only a mount guard runs (added in section 9, for a window that draws no frame at all); the overlay must still start within `NOT_PAINTED_MS` of it, and the hard cap counts
from the same frame. When the limit's timer fires, the decision is made on the next frame (which knows a start the
compositor already made while the page was busy), and a start reported before the frame callback counts as that
frame. Constants and e2e assertions are unchanged; comments in launchIntro.ts and launch-intro.spec.ts updated.
Unit tests (LaunchIntro.test.tsx, rAF held by the test) cover the busy launch (RED before the fix: 6 failed), the
late-learned start, the never-started case, a start past the limit, and the hard cap from the first frame.
LaunchIntro.tsx stays at 100% coverage.

### 5. world-scenarios null `.trim()` (macOS) — already fixed on main
three.js reads `gl.getProgramInfoLog(program).trim()` on first use; on a lost context that log is `null`. A frame
could run after the GPU took the context but before `webglcontextlost` arrived. 3e60d024 (on main, in HEAD) skips a
frame whose context is lost. No further change.

### 6. world-responsive at 5K — already fixed on main
Context losses at 5K dropped the map to 2D mid-assertion. Diag soaks with loss logging on the current code
(45570939449 ubuntu, 45570943273 windows) saw 0 context losses and 0 retries; no failures on main since those fixes.

### 7. Launch intro timed by a stale frame time (launch-intro, Windows soak) — 06d0a981
After 191922e1, the Windows soaks (45577070905, 45578486744, 45580999743, 45581981366) failed "first computed
frame to on screen" at 1094 ms and 2156 ms, for an intro the product had started 22 ms after it computed the frame.
The test timed the first computed frame by the rAF callback's argument, the frame's *begin* time. On the Windows
runners the app's first render held the page 0.45 to 1 s (once 2 s) before that first frame, so the begin time was
left behind by as long as the page was held, and the test failed on its own clock. Fix (test, measure only): the
first computed frame is timed with `performance.now()` inside the callback, as the product times it. The begin time
is still kept, and the stage animation's start (a frame time on the same timeline) is held to be no earlier than it
(`shownAt >= firstFrameTime`), a check the test did not have before. No limit changed.

### 8. The runner's first Electron launch cannot draw on time (launch-intro, macOS soak) — 0cb2564c
The soak runs launch-intro first on a fresh macOS VM (the Tests workflow runs it after 5 other specs). There, only
the spec's **first** launch failed: 45577067241 (failed), 45578633870 (2 of 6 copies retried), 45583299909 (4 of 6),
45586468380 (1 of 5), 45591853353 (1 of 4 traced). Each time it was test 1 and its retry passed. Every later test
in the same job also launches the intro in a fresh userData folder, and none failed. So the cost is the first
launch's on a machine without a GPU, not a profile's or a test's. It is not only the CI runner's: a user on a
GPU-less machine (a Windows VM or an RDP session, a macOS guest) pays it on the first launch after an install or
a reboot. The product handles that launch. Once the first frame is computed, the intro plays (choppy if frames
stay starved), or ends 1 s after that frame if it has not reached the screen. The hard cap always ends it at
first frame + 4984 ms. It is never stuck and never blocks input (the overlay has `pointer-events: none`, and its
key and pointer listeners are passive and end it). What such a launch cannot meet is the measured tests'
frame-exact checks.

Diag builds (never merged: batch/flakes-diag4a/4b/4c) ruled out the following causes:
- The main process blocked: its lag probe was quiet.
- The renderer's main thread blocked: LoAF blocking time was about 0.
- The terminal's WebGL: the test opens no terminal, and a no-WebGL build stalled too.
- Image decode: the art is 7 to 320 KB.
- The GPU: the runner composites in software (`gpu_compositing: disabled_software`, `skiaBackendType: None`).

Chromium traces of the first launch (45591853353, cc/viz/gpu/scheduler categories) show the mechanism:
- CrGpuMain runs a raster flush (`RasterDecoderImpl::DoEndRasterCHROMIUM::Flush`) of 1.1 to 1.5 s for the
  first task, then 0.3 to 0.8 s for each one after it. This holds in all four traced copies.
- Meanwhile the display compositor logs `Swap throttled {pending_swaps: 2}`.
- The renderer's compositor gets no BeginFrame from 1554 to 4365 ms (copy 3), even though CVDisplayLink ticks
  throughout.

With no frames, the stage animation cannot start. The intro then starts late or reaches its hard cap, exactly as
the product is designed to behave.

The fix is in the test only. Before the spec measures anything, `beforeAll` makes one launch in a folder no test
uses, plays the intro to its end and takes a screenshot of the app. Waiting on each step is a real condition. No
assertion, limit or timeout of the measured tests changed. Since the review (section 9, M-4) that cold launch is
also checked: init scripts record the intro from the document's first byte, and the intro must leave the page
within `INTRO_HARD_CAP_MS` + 3 s of being put in it.

A product fix was considered and rejected:
- Starting the animations on the page's own clock would lose the not-painted detection.
- A provisional removal from the first frame would cut the intro short on a machine that is drawing.
- Real Macs composite on the GPU and do not pay this cold software-raster cost.

### 9. Review fixes (flakes-review.md: I-1, M-1 to M-4) — 60aafe29
- **I-1, a window minimised or covered before its first frame (product).** Since 191922e1 every limit was armed
  in the first frame, and Chromium runs no frame for a minimised or covered window. Such a window kept the intro,
  then played all 4 s when it was restored, possibly an hour later, over a loaded app. The plan rules that out
  ("a window restored minutes later shows no stale intro"). Fix: a guard armed at mount. When its
  `NOT_PAINTED_MS` timer runs on time (within `ON_TIME_SLACK_MS`, 50 ms) and the page has computed no frame, the
  intro ends. The window has `backgroundThrottling: false`, so the timer runs while it is hidden, and a free main
  thread with no frame means a window that is not drawing. A timer that runs later than that means a busy
  launch, which holds the first frame back too, so the guard waits again. The busy-launch fix of 191922e1 is
  kept. A page with `visibilityState === 'hidden'` at mount renders no intro. Electron reports `visible` while
  background throttling is off, so in this app the timer guard is the check that does the work.
  The 10 s waiting unit test is replaced by tests for a hidden window that ends the intro, a busy thread that
  keeps it (late twice, then the whole intro from its first frame), a late guard followed by one on time, the
  slack's edge, and a page hidden at mount.
- **M-2, the hard cap from the true start.** On the `ready` path the cap is armed for `INTRO_HARD_CAP_MS` minus
  the time since that start, and never for more than `INTRO_HARD_CAP_MS` when the clock reads behind the
  timeline. The frame tests' freeze script now holds every delay from `INTRO_TOTAL_MS - NOT_PAINTED_MS` to
  `INTRO_HARD_CAP_MS`, because a cap from a late start is no longer exactly 4984.
- **M-3.** A test reports a start before any frame and never runs a frame, with a clock behind the timeline. The
  overlay must be gone at exactly `INTRO_HARD_CAP_MS`. The tests now catch mutant C (the `ready` path does not arm
  the cap): 2 fail. They also catch the cap with no clamp (1 fails), the cap armed from now (1 fails) and a guard
  that ends without the on-time check (4 fail). LaunchIntro.tsx and launchIntro.ts are at 100/100/100/100.
- **M-1.** world-platform test 9's design-world poll reads the probe through `probeOnceLoaded`, which returns
  undefined until the world has a doc. So a poll while the world loads retries instead of throwing.
- **M-4.** The warm-up records `__introSeen` and the overlay's time in the page through init scripts, which
  closes the race of an intro that ends before the attached wait starts. It checks that the intro was seen, that it
  left within `INTRO_HARD_CAP_MS` + 3 s of being put in the page, and that the app then draws. The root cause 8
  text above is reworded: the cold first launch is not only the runner's.
- **Local build.** `npm run build` fails in this worktree, as it did in the reviewer's, at the renderer's PostCSS
  step: "Cannot find module '@tailwindcss/postcss'". Main's shared node_modules has `tailwindcss` 3.4.19 and no
  `@tailwindcss/postcss`, while package.json pins Tailwind 4.3.3. CI runs a fresh `npm ci` and is unaffected.
  Nothing was installed.

## Soak proof (e2e-soak.yml, copies [1, 2, 3]; 0 failures and 0 retries required)

Retries checked by downloading every artifact and counting `*-retry*` folders and `error-context.md` files.

| Run | OS | Specs | sha | Result |
|---|---|---|---|---|
| 45570643894 | windows-latest | lumopolis-sources, world-platform, lumopolis-openers | 47eb26c5 | success, 0 retries, 0 errors |
| 45570651135 | ubuntu-24.04 | same | 47eb26c5 | success, 0 retries, 0 errors |
| 45570647465 | macos-latest | same | 47eb26c5 | success, 0 retries, 0 errors |
| 45570939449 | ubuntu-24.04 | world-responsive (diag build) | diag 279112d6 | success, 0 retries, 0 context losses |
| 45570943273 | windows-latest | world-responsive (diag build) | diag 279112d6 | success, 0 retries, 0 context losses |
| 45574525226 | macos-latest | launch-intro (diag timing build) | diag 2997ab8b | measurement run (root cause 4) |
| 45577067241 | macos-latest | launch-intro | 191922e1 | failed: runner's first launch (root cause 8) |
| 45577070905, 45578486744, 45580999743, 45581981366 | windows-latest | launch-intro (incl. diag builds) | 191922e1 / diag | failures on the stale frame time (root cause 7) |
| 45577074855 | ubuntu-24.04 | launch-intro | 191922e1 | success |
| 45578633870 | macos-latest | launch-intro, 6 copies | 191922e1 | 2 of 6 retried, test 1 only (root cause 8) |
| 45583299909, 45586468380 | macos-latest | launch-intro (diag 4a/4b, 6 copies) | diag | 4 of 6 and 1 of 5 retried, test 1 only; GPU status, LoAF, lag probe |
| 45591853353 | macos-latest | launch-intro (diag 4c, Chromium trace) | diag 2d0eb3bc | 1 retry; the traces behind root cause 8 |
| 45591887666 | windows-latest | launch-intro | 06d0a981 | success, 0 failures, 0 retries |
| 45591894803 | ubuntu-24.04 | launch-intro | 06d0a981 | success, 0 failures, 0 retries |
| 45595198003 | macos-latest | launch-intro, copies [1..8] | 0cb2564c | success: 8 of 8 shard-1 jobs "10 passed", 0 flaky, 0 failed |
| 45595204659 | windows-latest | launch-intro, copies [1, 2, 3] | 0cb2564c | success: 3 of 3 "10 passed", 0 flaky, 0 failed |
| 45595211512 | ubuntu-24.04 | launch-intro, copies [1, 2, 3] | 0cb2564c | success: 3 of 3 "10 passed", 0 flaky, 0 failed |
| **45603849244** | **macos-latest** | **launch-intro + world-platform, copies [1..8]** | **60aafe29** | **success: launch-intro 8 of 8 "10 passed", world-platform 8 of 8 "10 passed", 0 flaky, 0 failed, 0 retry lines** |
| **45603854238** | **windows-latest** | **launch-intro + world-platform, copies [1, 2, 3]** | **60aafe29** | **success: launch-intro 3 of 3 "10 passed", world-platform 3 of 3 "9 passed, 1 skipped" (the existing win32 skip at :424), 0 flaky, 0 failed, 0 retry lines** |
| **45603859650** | **ubuntu-24.04** | **launch-intro + world-platform, copies [1, 2, 3]** | **60aafe29** | **success: launch-intro 3 of 3 "10 passed", world-platform 3 of 3 "10 passed", 0 flaky, 0 failed, 0 retry lines** |

At 60aafe29 the specs are sharded by file: launch-intro runs in shard 1, world-platform in shard 3, and shards 2
and 4 run nothing. The warm-up's logged time in the page (attach to detach) was 4267 to 4895 ms on macOS, 4567 to
4680 ms on Windows, and 4415 ms, 1000.6 ms and 1000.8 ms on Ubuntu, all inside `INTRO_HARD_CAP_MS` + 3 s. The two
Ubuntu values of 1000.6 and 1000.8 ms are the new mount guard at work. On those cold first launches the page
computed no frame in the 1 s after mount, while its main thread was free to run the guard's timer on time. So the
intro never showed and the app was drawn instead. That is the plan's rule ("if it has not painted within 1 s of
mount, it never appears"), and it is how the intro behaved before 191922e1. In the measured launches after the
warm-up, the intro played every time.

The final launch-intro soaks uploaded no artifacts (the workflow uploads none for these runs), so retries were checked
in every job's log. Each shard-1 job reports "10 passed" with no "flaky" or "failed" line, and no retry line
appears in any job (the other shards hold no launch-intro tests).

Diag commits (279112d6 on batch/flakes-diag, 131e1804/2997ab8b on batch/flakes-diag2, 38a975fd/ab496193/2d0eb3bc on batch/flakes-diag4a/4b/4c) are measurement-only and
must never be merged.

## 10. Round-2 follow-up: N-1 and N-2 (0998f06d on batch/flakes2, from main at bf88db4c)

Done test-first: 7 new or changed unit tests failed before the change and pass after it.

- **N-1.** If a guard runs on time and finds no frame, it now checks once more `NOT_DRAWING_RECHECK_MS` (100 ms)
  later before it drops the intro.
  - The recheck follows the same on-time rule. If it runs late, the thread was busy, and the guard waits again.
  - A drawing machine whose startup work ends right at the 1 s mark gets its first frame within a vsync, so it
    still plays the intro. The unit test has that frame come 11 ms after the guard.
  - A window that is not drawing now drops the intro at about 1.1 s instead of 1.0 s.
  - The comments on the guard and on `ON_TIME_SLACK_MS` now name both windows that are not drawing: one
    minimised or covered before its first frame, and a visible one whose compositor is not drawing yet (the
    Ubuntu cold launch). Both say this is by design.
- **N-2.** If no frame has come `NO_FRAME_LIMIT_MS` (10 s) after mount, the intro ends, however late every guard
  runs.
  - The limit's timer does nothing if a frame has come. An intro whose first frame comes at 9.5 s still plays its
    whole timeline (tested).
- **e2e.** `freezeScript`'s comment now says why neither new timer is held. The recheck is armed only by the guard,
  which is held, and the limit does nothing once a frame has come. No assertion, limit or timeout changed.
- **Checks.**
  - LaunchIntro: 41 tests. The LaunchIntro component and `launchIntro.ts` stay at 100% statements, branches,
    functions and lines.
  - The whole renderer project passes: 10776 of 10776.
  - typecheck:web, typecheck:test and typecheck:node pass, and eslint is clean.
- **Mutants.** Each change below was put into the product code, and the tests caught every one:

  | Mutant | Tests that failed |
  |---|---|
  | No recheck (end at once) | 4 |
  | Recheck never ends | 3 |
  | Late recheck does not re-arm | 1 |
  | Recheck ignores lateness | 1 |
  | No 10 s limit | 2 |
  | Limit ends even after a frame | 1 |

| Run | OS | Specs | sha | Result |
|---|---|---|---|---|
| **45610881695** | **macos-latest** | **launch-intro, copies [1, 2, 3, 4]** | **0998f06d** | **success: 4 of 4 shard-1 jobs "10 passed", 0 flaky, 0 failed, 0 retry lines** |
| **45610887755** | **windows-latest** | **launch-intro, copies [1, 2, 3]** | **0998f06d** | **success: 3 of 3 "10 passed", 0 flaky, 0 failed, 0 retry lines** |
| **45610892949** | **ubuntu-24.04** | **launch-intro, copies [1, 2, 3]** | **0998f06d** | **success: 3 of 3 "10 passed", 0 flaky, 0 failed, 0 retry lines** |

The warm-up's logged time in the page was:
- macOS: 4197 to 4637 ms.
- Windows: 4594 to 5547 ms.
- Ubuntu: 4957 ms, 1101.0 ms and 1101.1 ms.

All are inside `INTRO_HARD_CAP_MS` + 3 s. On Ubuntu, two cold launches moved from 1000.6 and 1000.8 ms at 60aafe29
to about 1101 ms: the guard at 1 s, then the recheck at 100 ms, both on time with no frame. So the compositor's
stall there lasts longer than the recheck window. Those windows were not drawing, and none of them was the near
miss that N-1 is about.

Diagnostic branches: batch/flakes-diag, batch/flakes-diag2, batch/flakes-diag3, batch/flakes-diag4a,
batch/flakes-diag4b and batch/flakes-diag4c each hold only measurement commits that are not on main, and all of
them can be deleted. batch/flakes (60aafe29) is also superseded: its 5 commits are on main as cherry-picks.

## 11. Round 3: TYPEFLAKE and BUILDFLAKE (2026-11-28, batch/flakes at 98cb0a4c, from main at 5b30f0ff)

This round reused the names batch/flakes, batch/flakes-diag and batch/flakes-diag2 (each overwritten), and added
batch/flakes-diag5, batch/flakes-diag6 and batch/flakes-diag7. No user-facing string changed.

### BUILDFLAKE: lumopolis-sources 4, "Build it" dialog `toHaveCount(0)` timing out (macOS) — abf282f4

- **Cause.** Each terminal pane asked WebGL whether the hardware is usable by making a context on the page's main
  thread. That call waits on the GPU process, which on the runner is SwiftShader and was busy drawing the map.
  - Traces of soak 46164542946 show the page frozen for 2.5 to 4.6 s as Build it opened its agent's terminal. One
    RunTask took 3959 ms of wall time against 77 ms of CPU, of which GetRequestableExtensionsCHROMIUM alone took
    1822 ms.
  - The dialog's close was seen too late.
- **Earlier attempts, superseded.**
  - 6e1fa7dd kept the probe's answer for the page. It still froze once in 32 tries (46167386931): the page's first
    pane is Build it's own terminal.
  - 9362973c moved the probe to the page's start, which froze the launch instead (the palette missed its 5 s twice
    in 32 tries, 46174111555).
- **Fix (abf282f4).**
  - The question is asked once at start, in a worker on an OffscreenCanvas, so the page's main thread never makes a
    context.
  - A pane mounted before the answer arrives stays on the DOM renderer and takes its WebGL lease when a hardware
    answer comes.

### Build it, second race (Windows final soak, same test) — 98cb0a4c

- **Cause.** Once the agent's `index.test.ts` was written, the test waited a fixed 8 s and then read the outlined
  part's id. When the test file joins the Payments building, the building takes a new id. A recompile does not come
  at a fixed time after a write, for three reasons:
  - the code watcher waits out a 500 ms debounce, with at least 2000 ms between re-indexes;
  - the world recompile has its own debounce;
  - a recompile still running from the first file holds the next one back.

  In soak 46187461833 the 8 s ran out before the recompile. The test kept the old id `b-src-payments-index`, the
  world later faded `b-src-payments`, and the final check failed.
- **Fix.** The test now polls for that recompile. It waits until exactly one part is outlined and its id is no
  longer the id it had before the test file arrived. The poll's limit is 60 s, like the test's other waits, and no
  assertion changed.

### TYPEFLAKE: world-view 5, p95 keystroke echo < 50 ms while a project compiles (macOS) — efe2c646, e5b83ca8, 93defafa, 2c933b4e

- **Evidence.**
  - Baseline at efe2c646: 1 failure in about 17 tries (p95 63.9 ms, soak 46174122816).
  - Test 5 closes the world pane before it types, so map and shader work play no part.
  - The diag5 top capture (46183379324) did not predict slow tries from machine load: a slow try came at 220% of
    300% and a fast one at 260%. Electron took about 34% and the world host utility (nice 10) about 20% in slow and
    fast tries alike. During compiles the machine was 32 to 54% idle, and no outside process stood out at 1 s
    granularity.
  - Content traces (diag6 46185491883, diag7 46187475418) show the same thing in every slow window: every app
    thread at once logged wall time far above CPU time.
    - Diag6, failing try, slow windows: GPU busy 64% at 1% CPU, utility busy 62% at 25% CPU, browser 23% at 9%,
      renderer 21% at 7%.
    - Diag6, longest slow window: a utility RunTask of 88.6 ms wall and 12.3 ms CPU, nearly all microtasks, and a
      GPU raster task of 88.9 ms wall and 2.5 ms CPU.
    - Fast keys in the same try: utility 46% busy at 36% CPU.
  - Inside that, one piece of app work was bursty. When a give-way rest ended, every waiting source read restarted
    at once, and their scans then ran back to back in one long burst of microtasks.
- **Fixes.**
  - efe2c646: a compile's progress goes to the page at most ten times a second per project. It had been about
    1,400 IPCs and renders of the pane a second.
  - e5b83ca8: main forwards typing to the world host (`noteTyping`, at most every 200 ms). For 500 ms after a
    keystroke, the host lets source reads run 10 ms at a time with 30 ms rests between. With nobody typing, this
    costs one clock read and no timer.
  - 93defafa: with no rest due, a read is called straight through, so a reader that throws still throws in the
    same turn. This fixed the worldFirstMap regression that e5b83ca8 caused.
  - 2c933b4e: a read's text is handed over only when the slice allows, so the scan done with it waits for the rest
    as well. This ends the back-to-back burst.
- **Result.**
  - Builds that carry 2c933b4e, without diagnostics: 16 of 16 macOS tries clean (46187454058 and 46189595786),
    with p95 from 17.6 to 38.5 ms.
  - Diag7, which also records a content trace with a 200 MB buffer and runs `top`: 1 flaky try in about 24
    (p95 52.9 ms; it passed on retry).
  - Diag7's slow windows are still all threads waiting without CPU: GPU busy 82 to 98% at 3% CPU, and the renderer
    main thread busy 224 ms at 4.7 ms CPU, while the machine had idle CPU.
- **Residual: not zero, and it needs a ruling.**
  - Over 40 tries at 2c933b4e, 1 failed, and that one was in the diag build carrying the tracing load. The
    pre-fix rate was 1 in 17.
  - What remains is stalls during which no app thread runs, although the guest has idle cores. The likely causes
    are the host taking CPU time from the 3-vCPU VM, or paging. The `top` capture recorded no memory figures, so
    paging is not ruled out.
  - No app-side change can remove that. The budget was not touched.

### Other findings (not edited: another package's files)

- threeRenderer's first-render shader checks (GetProgramiv/GetShaderiv) block the page's main thread for about 3 s
  on SwiftShader. This belongs to the dragTrace/threeRenderer package.
- tests/components/AppAccountSwitch.test.tsx (accountSwitch package) failed under full-suite load: 2 tests could not
  find the palette's "Type a command..." field within about 1.7 s. Run alone it passes, 13 of 13. It is not on the
  accepted load-only list yet.

### Checks (at 2c933b4e; 98cb0a4c changes only the e2e spec)

- World tests: 247 pass. Changed lines: 100% covered.
- typecheck and eslint: 0 errors.
- Full suite under the lock: 9 tests failed in 5 files, all load-only, and each file passes alone:
  - codeIngest, gitSafetyHarness, mainThreadHotPaths and worldScenarios are on the accepted list;
  - AppAccountSwitch is new, see above.
- Coverage: 99.35 / 98.71 / 99.05 / 99.67. The lock was released.

| Run | OS | Specs | sha | Result |
|---|---|---|---|---|
| 46164542946 | macos-latest | sources ×8 (diag trace) | 70a927b9 | 0 flaky, 0 retries; traces show the 2.5 to 4.6 s probe freeze |
| 46164887805 | macos-latest | sources (diag2) | a24502b1 | 0 flaky, 0 retries |
| 46167386931 | macos-latest | sources ×8, copies [1,2,3,4] | 6e1fa7dd | 1 flaky (6 retry lines) |
| 46174111555 | macos-latest | sources ×8, copies [1,2,3,4] | efe2c646 | 2 flaky (12 retry lines) |
| 46174122816 | macos-latest | world-view ×4, copies [1,2,3,4] | efe2c646 | 1 flaky, test 5 p95 63.9 (baseline) |
| 46178877288 | macos-latest | sources ×8, copies [1,2,3,4] | abf282f4 | 16 of 16 "12 passed", 0 retries |
| 46180689088 | macos-latest | world-view ×4, copies [1,2,3,4] | e5b83ca8 | 16 of 16 clean |
| 46181796227 | macos-latest | both ×2, copies [1,2,3,4] | e5b83ca8 | 1 flaky, test 5 p95 53.8 |
| 46181814466 | windows-latest | both ×2, copies [1,2,3,4] | e5b83ca8 | clean |
| 46181826869 | ubuntu-24.04 | both ×2, copies [1,2,3,4] | e5b83ca8 | clean |
| 46183379324 | macos-latest | world-view ×6 (diag5, top) | dd159895 | 1 flaky, p95 55.0 |
| 46185176487 | macos-latest | (diag6, launched with repeated paths) | b88451ed | cancelled |
| 46185491883 | macos-latest | world-view ×6 (diag6, trace) | b88451ed | 1 flaky, p95 62.0 |
| 46187454058 | macos-latest | both ×2, copies [1,2,3,4] | 2c933b4e | clean; test 5 p95 18.7 to 38.5 |
| 46187461833 | windows-latest | both ×2, copies [1,2,3,4] | 2c933b4e | 1 flaky: Build it id race (fixed in 98cb0a4c) |
| 46187468511 | ubuntu-24.04 | both ×2, copies [1,2,3,4] | 2c933b4e | clean |
| 46187475418 | macos-latest | world-view ×6 (diag7, trace) | 9e0b135b | 1 flaky, p95 52.9 |
| **46189595786** | **macos-latest** | **both ×2, copies [1,2,3,4]** | **98cb0a4c** | **clean: 0 flaky, 0 failed, 0 retry lines; p95 17.6 to 21.0** |
| **46189603545** | **windows-latest** | **both ×2, copies [1,2,3,4]** | **98cb0a4c** | **clean: 0 flaky, 0 failed, 0 retry lines; p95 18.8 to 22.8** |
| **46189610635** | **ubuntu-24.04** | **both ×2, copies [1,2,3,4]** | **98cb0a4c** | **clean: 0 flaky, 0 failed, 0 retry lines; p95 18.5 to 21.4** |
| **46189617578** | **windows-latest** | **sources ×6, copies [1,2,3,4]** | **98cb0a4c** | **clean: 16 jobs, 0 flaky, 0 failed, 0 retry lines** |

For main: the 8 commits 5b30f0ff..98cb0a4c on batch/flakes, in order (6e1fa7dd, 9362973c, efe2c646, abf282f4,
e5b83ca8, 93defafa, 2c933b4e, 98cb0a4c). The approach of 6e1fa7dd and 9362973c is replaced by abf282f4, which builds
on their code, so take the range whole. Diagnostic branches batch/flakes-diag,
-diag2, -diag5, -diag6 and -diag7 hold only measurement commits and can be deleted.

## 12. TF (canary) — pasted by lead from agent reply (hook blocked agent write)
TF at e3e565f3: soaks mac 46194555782 + 46194582343 clean, ubuntu 46194573250 clean, Windows 46194564599 FAILED "runner stalled for 9 of 76 keys" (canary median step 6.5 ms, 28 gaps ≥15 ms, max 58.8: Windows 15.6 ms timer ticks). TF-4 negative control failed as required on all OSes (p95 73-79 ms: 46194636807 / 46194647008 / 46194656111). TF-4b mac trace 46194821753 10/10: of 7 keys over 40 ms only 3 under a gap. TF-5: swap 0, page-outs 0-16.
## 13. R1 (FR-1..5), rebased on 4ce12a1e, tip 3d270295
FR commits: TF 3dceade0, FR-1 e92fd484, FR-2 5a46e889, FR-3 b1ff9aff (generation counter dropped as redundant: any context loss ends the ask, stops the worker, stale replies ignored), FR-4 8dcbe0e6, FR-5 3d270295. Soaks copies [1,2,3,4]: Windows 46205034050 clean, Ubuntu 46205036929 clean, macOS 46205031618 2 flaky (TF-3b p99-of-all 191/195 ms under whole-machine stalls; kept p95 20/18 ms). Mutants: FR-1 L1 killed; FR-2 11/12 (cancel-drain equivalent at host level, killed in gate unit test); FR-3 17/17. Coverage 99.67/99.05/98.71/99.35, src/main/world 100%. Full suite 32942 pass, 10 fail in 5 known load-only files, each passes alone. Typecheck 0, lint 0 errors.

## 14. R3 (FR3-1..5), tip 9494de1a on batch/flakes

One commit on c927465c, 9494de1a, for the Round 3 ruling (signoff-decisions.md, FR3). Each change was written red
first: its tests failed on c927465c and pass on 9494de1a. The tests added after the first mutant pass (listed under
FR3-5) are proven by the mutants they kill.

### FR3-1: progress identity end to end

- **Pacer** (progressPace.ts): the high-water mark is per run id, and the untagged lane keeps its own. A run carries
  the page's `ask` (its own number for the call), and the pacer stamps it on every event of that run. Untagged
  progress for a project with a run open is dropped, not queued behind the run, so a run's end leaves nothing of the
  project lane to go after it (Opus L4).
- **IPC** (ipc.ts): `world:compile` and `world:relayout` take `{ root, ask }`. `askOf` keeps only a positive safe
  integer; anything else (0, negative, 1.5, a string, MAX_SAFE_INTEGER + 1) is no ask. The preload sends `ask` only
  when the page gave one.
- **Host** (worldHost.ts): progress is per lane, `r<run>` for a person's run and `k<key>` for a run with no id.
  `runPct` and `snapAt` are per lane, a `compiling` set holds the lanes whose compile runs, and a first map carries
  the lane that drew it. A run that ends (swept, or its snapshot failed) drops the first map only if its own lane drew
  it, and never while a compile of the project runs. A clone keeps a `watchers` list: every event, 100% included,
  goes to every attached run id.
- **Page** (WorldView.tsx): each compile or relayout the pane starts gets a number (`askFor`). An event with an `ask`
  shows only while the pane waits on that ask, and only if it is not older than the ask the bar shows. An event with
  a `run` and no `ask` is someone else's and is ignored. When an ask settles, the bar clears only if it showed that
  ask (`settleAsk`); otherwise the newer run keeps it.
- **Red first:** pacer 2 tests, then 6 of 177 after the rewrite; host 1; IPC 2; page 10 of 244.

### FR3-2: WebGL activation is all or nothing

- TerminalPane's WebGL lease is a three-state machine: `watching`, `leased`, `closed`.
- If `new WebglAddon()` or `loadAddon` (activate) throws, the addon is disposed (a dispose that throws is caught),
  the lease is handed back once (`queueMicrotask(() => handBack(false))`, after the budget's pass), and the pane stays
  on the DOM renderer watching for a new hardware answer. A same-pass re-ask from the budget is refused (`broken`),
  and nothing retries until a new answer arrives.
- webglBudget: the retained set is computed before any acquire, an acquire that throws leaves the pane not held, and
  unregister releases only a held pane.
- **Restore (Opus L2):** a `webglcontextrestored` capture listener on the pane's host checks the page's answer as it
  stands. An answer of none drops the context to the DOM at once; no answer yet asks, and a none then drops it;
  hardware keeps WebGL.
- **Red first:** the activation describe, 5 of 8 red on c927465c.

### FR3-3: typing is classified by origin

- New `src/renderer/src/lib/inputOrigin.ts`. The pane's xterm data is a person's only while the event being handled
  (`window.event`) is a trusted keydown, keypress, beforeinput, input, paste, compositionend or drop inside that
  pane's host, or while the pane replays a clipboard paste itself (`during`).
- xterm commits IME text in a 0 ms timer of its own, started by compositionend or by a keydown with keyCode 229.
  Those two events keep the origin a person's for a double `setTimeout` hop, so the committed text is tagged and
  nothing after that timer is. This window is the one timing rule left; it is bounded to two timer turns.
- echoTrace `forward()` sends a `user === true` write through `typeToTerminal` and everything else through
  `writeToTerminal`. Focus reports, xterm-native mouse reports, DA/CPR and other answers come untagged; Shift+F3
  (`CSI 1;2R`, the bytes of a cursor reply) comes tagged.
- Main counts a tagged unkeyed write with no byte filter: `noteTyping(Date.now(), user && key === undefined)`.
  `isTerminalAnswer` is no longer consulted.
- One test per form: key, paste (event and replay), composition (compositionend and keyCode 229), drop, focus
  report, xterm mouse report, DA reply, CPR reply, Shift+F3, a script-made event, an event in another pane.
- **Red first:** 8 tests red under the c927465c design.
- **Test note:** jsdom does not implement `window.event`. The tests emulate Chromium's accessor through
  `globalThis.jsdom.window.event`, so the origin is read the same way the app reads it.

### FR3-4: every user-initiated input path is tagged

- **Tagged** (`typeToTerminal`): the person's keys, the global custom macro (App.tsx, the ruling's line 615), the
  in-pane macro, paste, drop, voice dictation, the person's own templates (palette and PromptTemplates), a completion
  they took (click or Tab), an accepted command fix, and a command they typed into the palette's run.
- **Untagged** (`writeToTerminal`): agent launches and resumes, primers, handoff and diff prompts, the model switcher
  and its keyed relaunch, second opinions, swarm prompt dismissals, the pane's own click and wheel reports, the
  conductor, interventions, MCP and the phone (main-side).
- New static test `tests/renderer/terminalWriteEntryPoints.test.ts` lists every renderer reference to either call,
  with its tag and the reason, and fails when one is added, removed or moved. It also checks that only the preload's
  `typeToTerminal` sets `origin: 'user'` and that main reads it at its one write handler.
- **Red first:** 7 tests red with the tags reverted, plus the global macro test (AppCustomMacro.test.tsx).

### FR3-5: surviving mutants and their equivalence arguments

Every group was run against the new code. The script applies each mutant to the source on its own, runs the group's
test files, and restores the source. The first pass found survivors. Each one was then either killed by a new named
test (re-run with `MUT_ONLY`) or kept, with the argument below for why it is equivalent.

| Group (tests) | Mutants | Killed | Survive |
|---|---|---|---|
| pace: progressPace.ts, ipc.ts (worldProgressPace, worldIpc) | 7 | 6 | 1 |
| host: worldHost.ts lanes (worldHost, worldFirstMap) | 12 | 12 (5 after 3 new tests) | 0 |
| view: WorldView.tsx asks (WorldView, WorldViewSources) | 12 | 12 (6 after 4 new tests) | 0 |
| webgl: TerminalPane.tsx lease (TerminalPaneCoverage) | 23 | 17 (5 after 4 new tests) | 6 |
| origin: inputOrigin.ts and the pane's tagging (inputOrigin, TerminalPaneEchoTrace, terminalWriteEntryPoints) | 24 | 24 (2 after a new test; #23 is killed by the static test) | 0 |
| echo: echoTrace.ts forward | 6 | 6 | 0 |
| main: index.ts noteTyping | 2 | 2 | 0 |
| fx2 (R2): worldHost.ts give-way owner and drain | 3 | 2 | 1 |
| fx3 (R2): preload directLine tag | 3 | 2 | 1 |

New tests that killed first-pass survivors:
- TerminalPaneCoverage: "a budget pass that asks again before the failed lease is handed back is refused, with no
  second addon" (webgl #8 and #9); "a context restored before the answer keeps WebGL when the answer comes back
  hardware" (#19); "a closed pane takes its restore listener off its host" (#21); "a restore while the pane holds no
  context asks nothing, even with no answer to check" (#22).
- TerminalPaneEchoTrace: "the pane's other pastes, Ctrl+Shift+V and the menu's Paste, are typing after the clipboard
  answers" (origin #20 and #22).
- WorldViewSources: "a recompile that ends while the bar shows the newer re-layout leaves the bar to the re-layout",
  "a run that ends after the shown one ended clears the bar, and a run that ended is never shown again", "a first
  mapping that ends while the bar shows the update's newer recompile leaves the bar to the recompile"; WorldView: "a
  first mapping that throws lets go of its run: after Try again, the new mapping ending clears the bar" (view #0, #1,
  #6, #7, #9, #10).
- worldFirstMap: "a run's snapshot that fails while that run's compile goes leaves the run's progress and first map to
  the compile", "a run's snapshot that ends while that run's compile goes is never swept from under it", "a project's
  untagged run, once its compile ends, is swept again: the next one starts from 0" (host #4 to #8).
- worldIpc: "a call for a folder with no project key (a bare name) still carries the page's ask on its run's progress"
  (covers ipc.ts's `?? ''`).

Survivors, each with its equivalence argument:

1. **webgl #0, R2 FX-4 #0**: `if (ok && webglState === 'watching')` becomes `if (ok)` in the watcher. A watcher exists
   only while the state is `watching`. `leaseWebgl` calls `stopWatching()` before it sets `leased`, cleanup stops
   the watcher before it sets `closed`, and `watchWebgl` is called only from `offerWebgl` and `handBack`, both in the
   `watching` state. So the state guard is always true when the callback runs. It is kept as a guard against a future
   caller.
2. **webgl #2, R2 FX-4 #4**: `offerWebgl` leases with `report` becomes `leaseWebgl(true)`. **webgl #3, R2 FX-4 #16**:
   `if (report) setWebglPaneVisible(...)` becomes an unconditional report. Both only add a report at mount time
   (`offerWebgl(false)`, the one call with `report` false). The visibility effect (TerminalPane.tsx:2245) is declared
   after the setup effect, and React runs one fiber's mount effects back to back, so that effect reports the same
   value right after it. The extra report re-stamps the pane's `seq` with no other pane's stamp in between, so the
   recency order across panes does not change. It also runs one more `rebalance()`, which is idempotent: it computes
   the retained set from the same state.
3. **webgl #4, R2 FX-4 #13**: in `acquire`, `throw` after `queueMicrotask(toDom)` becomes `return`. The only
   difference is that the budget marks the lease held until the microtask runs. Then `toDom` hands back: `unregister`
   deletes the entry, calls `release` with `addon` still null (a no-op), and rebalances. The end state and the next
   pass are the same either way. The throw keeps the budget's view right within its own pass, so it stays.
4. **webgl #5**: the microtask becomes a synchronous `toDom()`. Inside `acquire`, `unregister` deletes the entry and
   runs a nested rebalance. The outer pass then skips the deleted entry, and any entry the nested pass acquired
   (it re-checks `held`). The slot the pane gives up goes to the same next warm pane, only one turn sooner, so the end
   state is the same. The microtask stays so that the budget's loop never mutates its own map while iterating.
5. **webgl #16**: `restoreCheck = null` in `handBack` is dropped. Every path into `handBack` has already set `addon`
   to null (drop, a loss, an activation that threw, or an acquire with no answer that never set it). So a restore
   event before the next lease runs the old check, which returns at `if (!a)`, and the next lease replaces
   `restoreCheck`. Cleanup nulls it at close. It stays so that a lease handed back holds no closure.
6. **pace #6**: in `askOf`, `typeof ask === 'number' && Number.isSafeInteger(ask)` becomes `Number.isSafeInteger(ask)`.
   `Number.isSafeInteger` returns false for every non-number, so the two are the same function. The `typeof` check is
   there for TypeScript: it narrows `unknown` to `number` for the `ask > 0` after it.
7. **fx2 #0 (R2)**: `giveWay.drain()` dropped from the compile's `finally`. The run's owner reports `stopped` from then
   on. The gate's `pump` cancels any waiting item whose owner stopped before starting it, and `run` and `pass` reject a
   stopped owner at once. So no read of the ended run ever starts, with or without the drain. What the drain changes is
   when the cancelled items settle: at once, rather than when the queue next reaches them. That is a memory and
   promptness choice that no test can observe through the host, so it stays. Its unit test in typingGiveWay.test.ts
   ("an owner already stopped is refused at once; a stopped owner's waiting items are drained and never started")
   checks the drain on the gate itself.
8. **fx3 #2, R2 FX-3 #24**: in preload directLine, `user === true` becomes `user`. The parameter is typed
   `user?: boolean`, and the preload calls it with the literal `true` (typeToTerminal) or with nothing
   (writeToTerminal). So `user` is only ever `true` or `undefined`, and both forms agree. The strict form stays so
   that a truthy non-boolean can never tag a write.

### Wording corrections

- **FX-1 (42e77d12)** said "a clone joined by a later call carries the joiner's id from then on". That was wrong:
  the join kept the first caller's id (worldHost `if (progress && !running.progress)`). R3 fixes it: the clone keeps
  a list of watchers and sends every event to every attached run id.
- **FX-3 (c927465c)** said "a pane's mouse reports" never count. That held only for the click and wheel sequences
  TerminalPane builds itself; xterm-native mouse and focus reports went out tagged. R3 fixes it by classifying the
  pane's data by origin (FR3-3).

### Checks

- **Affected suites alone, under the lock** (with coverage): 21 test files, 1773 passed, 0 failed. The run exits 1 only
  because a partial run cannot meet the global and per-glob thresholds.
- **Changed lines:** 492 statements and branch arms on changed lines of gated files, 0 uncovered (src/main/world 100%;
  inputOrigin.ts all 81 lines). App.tsx, useCompletionDropdown.ts and useVoiceInput.ts are outside the coverage
  gate's include; their changes have their own tests (AppCustomMacro, useCompletionDropdownTyping, useVoiceInput).
  types.ts files are types only.
- **Typecheck:** node 0, web 0, test 0. **Lint:** 0 errors, and no warning on a changed line.
- No `*Sync` added in main, no `.at(` in the renderer, LF endings, no user-facing string changed.
- **Soaks** at 9494de1a (world-view + lumopolis-sources, `--repeat-each=2`, copies [1, 2, 3, 4]): macOS 46259868684, Windows 46259870903 and Ubuntu 24.04 46259873453 all succeeded. Each ran 120
  tests (30 per copy, in shards 1 to 3; shard 4 gets none): 0 failed, 0 flaky, 0 retries (`grep -ci '(retry #'` = 0 on
  each log).
- Green CI on main after landing is the lead's step (FR3-5).

## 15. R4 (FR4-1..6), tip 728c2946 on batch/flakes

Two commits on 9494de1a for the Round 4 ruling: 3ed22fc5 (the fixes and tests) and 728c2946 (a test that the full suite showed relied on the old first map, below) (signoff-decisions.md, FR4). The work was taken over at the
predecessor's usage limit; its uncommitted tree is kept at `refs/wip/termpolis-flakes-2026-11-29` (41cc5df2) and src
in the commit matches it. Every Codex R4 probe (/tmp/fl4/tests/probe/ on david-linux) is a named test. "Red at base"
below means the test was run with src put back to 9494de1a (new files removed) and restored after.

### FR4-1: everything a pane shows for a run belongs to that run

- Progress, first-map pushes, errors and results carry the run that made them, and main stamps the page's ask. A pane
  acts only on the runs it waits on; untagged progress never shows while it waits on any run. The page's asks start
  from a per-load random base below 2^48 (askNumber.ts). A pane that opens while a run of its project is open asks
  main for it (`world:attach`), shows that run's bar and lets go on the run's last event.
- **Probes** (WorldView.test.tsx, "Codex R4 probe worldProgressView"): "retains progress across a provisional world
  push during the active snapshot", "ignores an untagged event during a locally pending request", "keeps the active
  provisional map when a different compile fails": red at base. "does not show compile A progress as relayout B
  progress for the same project" **passes at base**: no red evidence, kept as a regression guard.

### FR4-2: one RunState per run

- The host keeps one RunState per run, keyed by main's run id (`r<run>`; a call with no id has its own `a<n>`):
  prescan, high-water mark, first map, lane and clone attachments. `closeRun` is the only deleter; main's run is
  closed by `endRun` from the client's one finally over the run, a call alone in its own finally. A background refresh
  gets a negative id of its own.
- **Probes:** worldHost "preserves the snapshot high-water mark if a concurrent compile consumes its prescan
  (worldProgressPercent)": red at base (expected 1 to be 40). worldFirstMap "cleans up a stopped tagged run between
  snapshot completion and compile dispatch (worldSnapshotAbandon)": red at base (expected the first map to be null).

### FR4-3: a WebGL activation that throws leaves no canvas

- keepChildren.ts records the children of xterm's screen element before activation and, if the activation throws,
  removes every child added since.
- **Probe:** keepChildren "webglPartialConstruction: no canvas is left behind once the screen is put back" (a real
  xterm and WebGL addon). At base it fails only on the missing module, so the red evidence is the pane-level test
  TerminalPaneCoverage "an activation that attached two canvases and threw leaves no canvas behind and the screen as
  it was": red at base on its assertion (a `<canvas>` left behind).

### FR4-4: an IME's commit is matched by its text

- inputOrigin keeps the text compositionend committed, once; the next data equal to it is a person's and uses it up,
  and a key that ends composing drops it. No time window is left.
- **Probes** (inputOrigin.test.ts, "watchInputOrigin with xterm (Codex R4 probes)"): "imeProgramReply: a CPR and DA
  reply parsed right after a composition ends are untagged", the two "a <ime> IME's commit is tagged and a CPR reply
  that lands between its end and its text is not", and "a composition cancelled with nothing sent leaves the next
  program reply, even one of the same text, untagged". All 4 fail at base, but on the API (`origin.tag is not a
  function`), not on behaviour: the probes call the new by-content entry point.

### FR4-5: the static write-entry test checks each call site

- terminalWriteEntryPoints parses the sources with the TypeScript compiler API (writeSites.ts) and lists every
  (file, enclosing function, call, tagged?) for writeToTerminal, typeToTerminal and xterm's paste.
- **Red:** by mutant. Swapping TerminalPane's write at 1221 with the type at 1642 fails "lists every call site"; moving
  the paste at 1678 out of `origin.during` fails it and "every paste ... origin.during". Source restored, cmp-checked.

### FR4-6: no fixed sleeps before an assertion

- A check over all 14 changed test files finds 0 fixed sleeps followed by an assertion. 12 zero-length yields
  (`setTimeout(r, 0)`) remain and are listed by the check; they are turns, not waits of a length.

### Mutants

Each mutant is applied on its own, the group's test files run, and the source restored on every exit path. First-pass
survivors were killed by new named tests (re-run with `MUT_ONLY`) or argued equivalent.

| Group (tests) | Mutants | Killed | Survive |
|---|---|---|---|
| keep: keepChildren.ts (keepChildren, TerminalPaneCoverage) | 6 | 6 | 0 |
| origin: inputOrigin.ts (inputOrigin, TerminalPaneEchoTrace) | 14 | 14 (1 after a new test) | 0 |
| ask: askNumber.ts (askNumber) | 5 | 5 | 0 |
| pace: progressPace.ts (worldProgressPace, worldIpc) | 8 | 8 | 0 |
| ipc: ipc.ts (worldIpc) | 4 | 4 | 0 |
| client: worldClient.ts (worldClient, worldFirstMap) | 7 | 7 (3 after 2 new tests) | 0 |
| host: worldHost.ts RunState (worldHost, worldFirstMap) | 19 | 17 (3 after 3 new tests) | 2 |
| page: WorldView.tsx (WorldView, WorldViewSources, WorldViewAsk) | 18 | 18 (2 after 2 new tests) | 0 |
| **Total** | **81** | **79** | **2** |

New tests that killed first-pass survivors:
- inputOrigin: "a dispose takes off every listener it put on the pane" (origin #12).
- worldClient: "a failed run's push and the host's pushes carry main's run id; a quiet run's and junk carry none
  (FR4-1)" (client #4, #5); "a snapshot with no run while a compile of the folder is in flight asks for the snapshot
  alone (FR4-2)" (client #6).
- WorldViewSources: "a run's end that a pane did not wait on leaves its bar as it is (FR4-1)" (page #8); "the end of a
  pane's own re-layout, told to the panes attached to it, leaves the bar to the pane's own answer (FR4-1)" (page #10).
- worldHost: "a run's scans serve its one compile: a second compile of the run takes none" (host #2).
- worldFirstMap: "a stop while a run's compile saves its world leaves the first map to that compile: no pane is told
  it stopped" (host #10); "a snapshot with a project but no run draws no first map, while a run beside it draws one
  (FR4-2)" (host #17).

Tests added for changed-line coverage: worldHost "a run's scans kept after a compile of the run ended go to its next
compile, which starts its bar from 0" (worldHost.ts:1235 `?? 0`) and "an end for a junk run ends nothing and leaves an
open run open" (:1323 `?? ''`); worldIpc "world:attach finds the open run of a folder with no project key (a bare
name)" (ipc.ts:353).

Survivors, each with its equivalence argument:

1. **host #3**: in compile, `state.pct = scans ? state.pct ?? 0 : 0` becomes `state.pct = state.pct ?? 0`. They differ
   only for a compile with no scans whose run already has a percent. Every compile's finally deletes `pct`, so a
   percent without a prescan exists only while the run's snapshot is in flight, has failed or was stopped. The client
   never compiles a run then: compileRun awaits snapshotOf and throws on its failure, and main's run ids are unique per
   call, so a run has one compile. The reset to 0 stays so that a compile with no scans never starts above where its
   own work stands (FR3-1: a bar never shows progress its run did not make).
2. **host #13**: `if (own && run !== undefined) own.state.prescan = scans` loses its `run !== undefined`, so a call
   alone also keeps its scans. A call alone runs in lane `a<n>`, unique (`++alone`), and its own finally closes that
   lane synchronously in the same call. A compile with no run makes a fresh `a<n>` of its own, so no compile can reach
   that lane, and nothing else reads `prescan`. The guard stays so that a call alone holds no scans it cannot use.

### Checks

- **Affected suites alone, under the lock:** inputOrigin, worldClient, WorldViewSources, worldHost and worldFirstMap
  342/342; with coverage over 16 files 1059/1059 (exit 1 only because a partial run cannot meet the global
  thresholds). **Repeated:** the 11 touched suites run 5 times with `--retry=0`: 799/799 each time.
- **Changed lines:** 594 statements and branch arms on changed lines of gated files, 0 uncovered. askNumber.ts is a
  `.ts` file under components/, outside the gate's include (`components/**/*.tsx`); measured on its own with
  askNumber.test.ts: 100% (4/4 statements, 2/2 functions). types files are types only.
- **Typecheck:** node 0, web 0, test 0. **Lint:** 0 errors, no warning on a changed line. No `*Sync` added in main, no
  `.at(` in the renderer, LF endings, no user-facing string changed.
- **Full unit suite (FR3-5), under the lock, at 3ed22fc5:** 33046 passed, 20 failed in 8 files, 1197 s. One was this
  round's: worldCompileCancel "a stop while the snapshot reads answers at once ..." called snapshotFromFiles with no run
  and waited on a first map, which FR4-2 gives only to main's run. 728c2946 gives it a run (`run: 1`), as a person's
  mapping always has; then 5/5 alone, and all 128 world suites 3717/3717. codeIngest, gitHookE2E, gitSafetyHarness and
  worldScenarios pass alone (6 files, 105/105 bar the two below). accountsChooserE2eMock (7), accountsRealCli (2) and
  realPtyLoad (1) fail on `bash.exe: *** fatal error - console device allocation failure - too many consoles in use,
  max consoles is 128`, 26 times in the run. That is Git Bash's MSYS console count, shared by every MSYS process on
  the laptop. **It is the laptop, not a leak:** realPtyLoad alone fails the same way at origin/main 4ce12a1e (main
  checkout) and at 728c2946, one after the other. **Still owed:** a clean full pass. The laptop's consoles must be
  freed first (a restart), and david-linux could not run it (its Claude is signed out; Codex's sandbox there has no
  network to fetch the commit). The Windows Tests run on main after landing is the next clean full run.
- **Soaks** (world-view + lumopolis-sources, `--repeat-each=2`, copies [1, 2, 3, 4]), each 120 passed, 0 failed,
  0 flaky, 0 retries:
  - at 728c2946: macos-latest 46306433152, windows-latest 46306452882, ubuntu-24.04 46306472940, all success;
  - at 3ed22fc5 (before the test-only change): 46301622959, 46301645158, 46301664525, all success.
- Pushing batch/flakes starts no Tests run; green CI on main after landing is the lead's step.

## 16. Round 6/7 (FR5-1..3, FR6-1..4), tip a07a73f2 on batch/flakes

R6 is one commit on 728c2946: 61a0d9c4 (FR5-1..3). R7 is three commits on 61a0d9c4: 84b79038 (FR6-1..3, the
deviations, the pin test), 22532326 (the recorded run's expression drops a clause the rest implies, and two tests
pin each part of the FR6-1 guards) and a07a73f2 (one R6 test reaches its reload the FR6-1 way). From R7 on, every test run is a hand-dispatched "Unit run" (unit-run.yml) or
"E2E soak" on GitHub's runners: none runs on the laptop.

### R6 (61a0d9c4)

- **FR5-1** (a reopened pane gets the first map that exists, whichever run drew it): a pane that waits on a run of its
  own shows the first map or world another run of the project pushes while it shows none (or that run's first map),
  never that run's progress, and only that run's failure takes the map off. Red at 728c2946 (local, under the lock,
  before CI-2), then green (WorldView.test.tsx, "WorldView shows only the runs it waits on (FR4-1)"):
  - "reopenFirstMap: a pane reopened while the earlier pane's run lists the files shows that run's first map before
    its own compile ends, and none of that run's progress (FR5-1)";
  - "another run's first map the pane shows goes with that run's failure, the pane mapping on without its error; a
    first map main still shows then stays (FR5-1)";
  - "another run's saved world the pane fetched while it mapped shows, and once the pane's own run ended first, its
    answer stays (FR5-1)";
  - "the run's own first map loads and keeps its bar; another run's first map shows only while the pane is on none or
    on another run's (FR5-1), no other run's failure touches it, and its own failure does".
- **FR5-2** (a stale ask never hides the next project's progress): the load's cleanup forgets every run the pane
  waited on. Red then green (WorldViewSources.test.tsx): "staleAskSwitch: with a first mapping / with a re-layout of
  project A still going, the pane switched to saved project B shows B's progress; A's late answer changes nothing
  (FR5-2)" (2 tests).
- **FR5-3** (an IME key xterm reads in its timer is typing): a keyCode 229 key outside a composition is kept with the
  textarea's value, and the text xterm sends from its timer is matched to it. Red then green (inputOrigin.test.ts):
  "imeTimerKey: a key the IME sends as keyCode 229 outside a composition, which xterm's CompositionHelper reads off
  the textarea in its timer, is tagged; a program reply beside it is not".
- **Mutants:** 36 (16 WorldView.tsx, 20 inputOrigin.ts), Unit run 46337324517 (ref wip/flakes-r6 68073b66 = 61a0d9c4
  plus the mutant list and main's run-mutants.cjs): 36 killed, 0 survived, 0 invalid.
- **Changed-line coverage:** Unit run 46337330920 (windows-latest, the 3 suites, json reporter): 3 files, 275 tests passed; every changed line covered: WorldView.tsx 30/30 statements, 32/32 branches, 8/8 functions; inputOrigin.ts 38/38, 21/21, 8/8 (the run's red mark is the repo's 100% World/** whole-file threshold, which a 3-file subset cannot meet, not a test).
- **Soaks** at 61a0d9c4 (world-view + lumopolis-sources, `--repeat-each=2`, copies [1, 2, 3, 4]), each 120 passed,
  0 failed, 0 flaky, 0 retries: macos-latest 46329618592, windows-latest 46329621634, ubuntu 46329626289.
- **Static** at 61a0d9c4: 46329833341, success.
- **FR3-5, the full unit suite, closed:** Unit run 46329841394 (head 61a0d9c4) and 46329847922 (main a6015785), os=all,
  both success, 0 failed and none passed only on a retry:

  | OS | head files / tests / passed / skipped | main files / tests / passed / skipped |
  |---|---|---|
  | macOS | 1163 / 33133 / 33032 / 101 | 1154 / 32856 / 32755 / 101 |
  | Ubuntu | 1163 / 33133 / 33033 / 100 | 1154 / 32856 / 32756 / 100 |
  | Windows | 1163 / 33176 / 33104 / 72 | 1154 / 32899 / 32827 / 72 |

  Head has 9 more files and 277 more tests than main; the skip counts match on every OS. The R4 console-count
  failures were the laptop's, as §15 said.
- **Follow-up:** worldCompileCancel.test.ts:118's fixed 30 ms window is in post-2.0-followups.md (FLAKES R5 review).

### R7 FR6-1: a first map the pane took goes only with the run that drew it

- The pane records the run whose first map it shows whenever another run drew it, including a map pushed before the
  pane asked for its own compile (Opus N1). The pane's own failure, pushed or answered (or thrown), leaves that map and
  says nothing; the pane, waiting on no run then, takes that run's world as any. Another run's failure leaves it while
  main still shows a first map, and clears it only once main shows none. That run's own failure takes it off.
- Red at 61a0d9c4 (Unit run 46339132968, ubuntu, the 3 suites with only the R7 tests added, ref 05b7fced): 6 of 282
  failed, exactly the six FR6 tests below; imeCprPin passed there, as a pin of accepted behaviour should. Then green
  (WorldView.test.tsx):
  - "takenMapOwnFail: a first map the pane took from another run stays through the pane's own failure, pushed and
    answered, and through any other run's, and goes only with that run's failure (FR6-1)" (Codex's probe);
  - "takenMapWorld: when the pane's own compile answers / throws a failure while another run's first map shows, the
    map stays, and that run's world, fetched as the compile ended, replaces it (FR6-1)" (2 tests);
  - "earlyTakenMap: a first map another run pushed before the pane asked for its compile is that run's: its world
    replaces it while the pane maps, and its failure takes it off (FR6-1, Opus N1)".
- Guard tests added with the mutants (22532326), green, not red at base (they pin parts of the new guards):
  "takenMapGone: a taken first map main no longer shows goes with any run's failure, which the pane then says
  (FR6-1)" and "ownAnswer: the pane's own world, answered while the taken run's world is fetched, stays; its own
  first map is no other run's, and its answered failure takes it off; a failure answered over another run's world is
  said (FR6-1)".
- One R6 test changed with the behaviour (a07a73f2): "a run's first map the pane took is forgotten when the pane loads
  again ... (FR5-1)" reached its reload through the Try again the pane's own failure showed. That failure now leaves
  the taken map and shows nothing (FR6-1), which the coverage run at 22532326 (46339575044) caught as the one failure
  of 284; the test now reaches the reload through run 2's own failure, and asserts the same thing after it.

### R7 FR6-2: a late first map never replaces a full world

- Once a full world shows, a first map fetched for a push of another run is dropped. Red then green
  (WorldViewSources.test.tsx): "lateForeignFetch: another run's first map fetched late never replaces the full world
  the pane's compile showed meanwhile, with its second compile still going (FR6-2)".

### R7 FR6-3: the cleanup forgets the run the bar showed

- The load's cleanup sets `shownRef` to null beside `waitsRef`. Red then green (WorldViewSources.test.tsx):
  "shownReset: the run the bar showed for project A is forgotten on the switch, so the end of B's re-layout clears B's
  bar (FR6-3)".

### R7 accepted deviations (inputOrigin.ts header, no code)

- **Byte collision (Codex MED inputOrigin.ts:118).** The match is on bytes: a program reply equal to exactly what the
  IME just added to the textarea would count as typing. An IME puts no ESC in the textarea and every terminal reply
  starts with one, so only a script writing the textarea can make it happen, and the cost is one false typing signal,
  which only defers the world compile. Pin (inputOrigin.test.ts): "imeCprPin: a 229 key that adds plain text, then a
  CPR before xterm's timer: the CPR is untagged and leaves the key for its text".
- **Two fast-typing races (Codex MED inputOrigin.ts:101, Opus N4).** An ordinary key that comes before xterm's 0 ms
  timer drops the IME key still kept, so the character xterm then sends is untagged; a 229 key typed inside a commit's
  timer makes xterm send the commit and the key as one string, which matches neither. Each loses one key's signal
  while the person is typing; the keys around it keep the compile backed off.
- **compositionend never fires (Opus N3).** A browser bug: `composing` stays set and IME keys are not kept until a
  composition ends again. In post-2.0-followups.md.

### R7 mutants

Unit run 46343129946 (ubuntu, 4 shards; ref wip/flakes-r7-mut2 7b8ee260 = a07a73f2 plus the list and main's
run-mutants.cjs), WorldView.tsx, tests WorldView and WorldViewSources: **16 mutants, 16 killed, 0 survived, 0
invalid**. Each new guard is removed, and each clause of the compound ones dropped on its own:

| Mutant | Change |
|---|---|
| r7-compile-guard, r7-catch-guard | the answered / thrown own failure no longer leaves a taken map |
| r7-success-forget | a successful own compile keeps the recorded run |
| r7-shown-reset | the cleanup keeps `shownRef` (FR6-3) |
| r7-keep-own-fail | a pane on no run drops a push of the taken run |
| r7-taken-guard, -null, -from, -got | the other-run-failure guard removed, and each of its three clauses dropped |
| r7-full-stays, -prov, -shown | the FR6-2 guard removed, and its first-map and shown-world clauses dropped |
| r7-from-own, -prov, -null | the recorded run ignores own / ignores first map / is never set |
| r7-adopt-from | a failure no longer adopts the taken run's push |

No survivor, so no equivalence argument is needed for a mutant. One clause went before the run (22532326):
`!own && from !== null && got.provisional === true ? from : null` became `!own && got.provisional === true ? from :
null`, because when `from` is null both give null. That is an equivalent rewrite, so it was dropped rather than
mutated.

Changed-line coverage at 22532326 (Unit run 46339575044, windows-latest, the 3 suites, json reporter), read off
`git diff -U0 61a0d9c4` for src: WorldView.tsx 30/30 statements, 43/43 branches, 10/10 functions. inputOrigin.ts changes
only in its header comment (0 statements). a07a73f2 changes a test only. That run's one failure was the R6 test that
a07a73f2 updates (above).

### R7 checks

All checks at a07a73f2:

- **Green**, the 3 suites, Unit run 46343135126, os=all: 284/284 tests passed on macOS, Ubuntu and Windows.
- **Static**: 46343138325, success (46339550577 at 22532326 was also a success).
- **Soaks** (world-view + lumopolis-sources, `--repeat-each=2`, copies [1, 2, 3, 4]): each 120 passed, 0 failed,
  0 flaky, 0 retries. macos-latest 46343145550, windows-latest 46343148482, ubuntu-24.04 46343152795.
- **Full unit suite**, Unit run 46343141475, os=all: success, 0 failed, none passed only on a retry.

  | OS | files | tests | passed | skipped |
  |---|---|---|---|---|
  | macOS | 1163 | 33142 | 33041 | 101 |
  | Ubuntu | 1163 | 33142 | 33042 | 100 |
  | Windows | 1163 | 33185 | 33113 | 72 |

  That is 9 tests more than 61a0d9c4 (46329841394): the 6 FR6 tests, the 2 guard tests and the pin. The skip counts
  are the same as at 61a0d9c4 on every OS.
- The throwaway refs (wip/flakes-r6, wip/flakes-r7, wip/flakes-r7-red, wip/flakes-r7-mut, wip/flakes-r7-mut2) are
  deleted. Run 46339528407 (mutants at 22532326, made stale by a07a73f2) was cancelled before it ran.

## 17. Round 8 (F8-1..6)

R8's record is folded into §18. Round 9 came in while R8's final runs were queued, so R8 never got a final tip of its own.
Its runs count only as interim evidence, and §18 lists them.

## 18. Round 9 (F9-1..4, neverBlank, N2, N4), tip eb08a2fc on batch/flakes

Base 3f21bd05. Commits, in order:

| Commit | What |
|---|---|
| 48302a8e | The fix: F9-1, F9-2, F9-3, F9-4, neverBlank, N2 and N4 |
| addfde19 | neverBlank reads a first map from its notice (a false positive of the helper, below) |
| ad4583bb, 7b8329e6 | neverBlank refuses a world under the error page; 8 self-tests, one per check |
| ebf1341a | The pin openingFailOverMap (a branch arm that changed-line coverage found unrun) |
| f542dd8a | Seven tests that kill the mutants that survived at 7b8329e6 |
| 962a4222 | endedPerWorld: the per-world reset of the ended runs is pinned (r9-ended-reset was a leak) |
| e688d102 | Comment only: the header states that leak's known limit |
| eb08a2fc | endedPerWorld's witness is now the attached run's failure said as the banner (its first form could never pass) |

`git diff --stat ebf1341a eb08a2fc -- src e2e` is one comment in WorldView.tsx (e688d102): 3 lines added and 1 removed,
every added line a `//` comment. 962a4222 and eb08a2fc change tests only.

### The fix (48302a8e)

- **F9-1, per run and per pane.**
  - Every worldGet is numbered as it is sent (`fetchSeqRef`). The pane records the newest number whose answer it applied
    (`appliedSeqRef`), and drops any answer sent before that one.
  - A failure the pane applies counts as applied state. So does a run's failure taking its first map off.
  - The runs whose end or failure the pane heard (`endedRef`) are recorded before any filter runs. A first map fetched for
    one of them is that dead run's, and never shows, whichever push fetched it.
- **F9-2.**
  - The decision is made on the doc the pane applied: `put()` writes `docRef` at once, not at render.
  - Over a full world, the opening's null, failure or first map changes nothing.
  - The pane's own later failure, or the failure of a run it attached to, is the banner over the world with its Try
    again, never the error page.
  - The rule is in the header.
- **F9-3.** Every path that installs a doc goes through `put()`, and `put()` clears `mapRunRef` for any doc that is not a
  first map. That includes the opening answer and askLink's held release, which now uses `put(held)`.
- **F9-4.**
  - R8 kept the 16 most recent ended runs. R9 keeps every ended run of the world shown, and forgets them only when
    another world opens. An attach main answers late, after any number of other ends, still finds its run ended.
  - Opus said main sends done only for attached runs. That doesn't remove the case: done goes to every page of the
    project once any page opened on the run. worldProgressPace.test.ts pins this: "every run of a project any page opened
    on says it is over, one after another, whichever page opened on it (F9-4)".
  - attachEvicted is the red test: 20 other runs end between run 7's end and its attach reply.
  - Known limit (lead ruling, in the header since e688d102): the set has no cap, one entry per ended run, for the life
    of a world's visit. The next world starts with none (pinned by endedPerWorld, below).
- **neverBlank** (WorldView.test.tsx and WorldViewSources.test.tsx). One of these holds after every event:
  - a world with no error page over it;
  - the mapping bar while a run is going;
  - a failure with its Try again (or Choose another folder).

  It refuses:
  - "Opening Lumopolis…";
  - a stale mapping bar;
  - a world or a first map under the error page;
  - a first map with no run going and no failure said;
  - an empty pane with no bar.

  Every FR5, FR6, F8 and F9 test calls it after every event, shownReset and the FR5-1 "first map … mapping on" test
  included.
- **N2.** The recheck at line 793 now says which waits count (the pane's own mapping, through `mapAskRef`) and why the
  pane's own error keeps it safe.
- **N4.** openingLate's third case is named "(regression pin, passing at a07a73f2 too)".

### Red first

Red 46372880437 (ref wip/flakes-r9-red2 743ca0ab: the R9 tests over the base source): failure, and the failing tests
are exactly the 11 F9 tests:
- deadMap ×3, deadMapHeard, olderWorld (F9-1);
- openingQueued, openingOverWorld ×2, ownFailOverWorld (F9-2);
- openingWorldOwner (F9-3);
- attachEvicted (F9-4).

The first red, 46368385388 at c8910ba7, also failed two FR5-1 tests. That was the helper's false positive: the viewer
does not load again when the complete world shares the first map's generatedAt, so `viewer().load`'s last doc stayed
the first map. addfde19 reads "Still reading the files" from the screen instead. Every run at 48302a8e was cancelled
for it before it counted: green 46368389415, coverage 46368728572, and the mutant batches 46368707833, 46368950339,
46371151476 and 46371223615. One more dispatch, 46368885289, named a ref without its mutant file and was cancelled
before it ran.

The tests added after the first red are each red against a mutant of the fix, not against the base (below). openingFailOverMap is the
exception: it is a pin, and passes at base.

### The helper still fails when it should

The lead's ruling on addfde19 asked for self-tests that must fail. `describe('neverBlank refuses')` has 8 of them.
Mutant batch 46373658511 removes each check in turn, and the self-test whose state that check alone refuses kills the
mutant:

| Self-test | Mutant | Killed by |
|---|---|---|
| a stale mapping flag | hh-no-stale | "the bar shows with no run going" |
| a world, and a first map, under the error page | hh-no-cover | "a world under the error page" |
| no world, nothing drawn at all | hh-no-world | "no world shown" |
| a first map with no run going and no failure said | hh-no-firstmap | "a first map shows with no run going" |
| a failure with no way out | hh-no-way-out | "a failure with no way out" |
| an empty pane with no bar, while a run goes | hh-no-bar | "an empty pane with no bar" |
| "Opening Lumopolis…" | hh-no-loading | survived: equivalent, below |

The 3 source mutants of that batch are h-stale-bar (killed), h-dead-map-kept (killed) and h-no-unmap (survived:
equivalent, below).

### Mutants

Every R9 batch runs the WorldView and WorldViewSources suites. For each batch:
- Its ref holds the dispatched list and main's run-mutants.cjs.
- Its summary total equals its mutant count.
- It is not cancelled.
- Its shard count is no higher than its mutant count.

| Batch | Run (ref) | Total | Killed | Survived | Invalid |
|---|---|---|---|---|---|
| R9 mutants, at 7b8329e6 | 46373653622 (630f10cb) | 22 | 13 | 9 | 0 |
| neverBlank and source mutants, at 7b8329e6 | 46373658511 (90ed9025) | 10 | 8 | 2 | 0 |
| R8 mutants carried unchanged, at 7b8329e6 | 46373662100 (f054bef9) | 13 | 13 | 0 | 0 |
| R8 mutants ported to the new code, at 7b8329e6 | 46373666529 (c90e547f) | 2 | 2 | 0 | 0 |
| survivor rerun (mut6), at eb08a2fc | 46390837013 (019ea121) | 11 | 8 | 3 | 0 |

The lead accepted keeping the batches at 7b8329e6, because everything after it adds tests only and can only add
kills. On one condition: every mutant that survived or was invalid there is run again at the final code. mut6 runs
the 11 survivors at eb08a2fc itself. Its runner is
byte-identical to main bbe17d8d's run-mutants.cjs, which marks a mutant "survived" only when its baseline ran at least
one test.

**Final totals, the rerun folded in:**

| Batch | Total | Killed | Equivalent | Invalid |
|---|---|---|---|---|
| R9 mutants | 22 | 21 | 1 (r9-mapask-reset) | 0 |
| helper batch | 10 | 8 | 2 (hh-no-loading, h-no-unmap) | 0 |
| carried R8 | 13 | 13 | 0 | 0 |
| ported R8 | 2 | 2 | 0 | 0 |

mut6 itself: 11 total, 8 killed, 3 survived (the three equivalents below), 0 invalid. Each kill is at the line of the
test named for it; r9-ended-reset dies at WorldView.test.tsx:4722, endedPerWorld's banner assertion.

**The 11 survivors at 7b8329e6.** No F9 test drove a second fetch that answered after a newer applied state at these
sites. Seven get a killing test in f542dd8a:

| Mutant | Change | Test that kills it |
|---|---|---|
| r9-applied-banner | the banner path over a world no longer records `appliedSeqRef` | bannerKept |
| r9-put-docref | `put()` no longer writes `docRef` | openingNullQueued |
| r9-mapask-any | the recheck counts any wait, not the pane's own mapping | mapAskOnly |
| r9-open-map | the opening guard drops its first-map clause | openingDeadMap |
| r9-applied-fail | the first-map failure path no longer records `appliedSeqRef` | failureNewest |
| r9-open-clear | a stale opening success no longer clears a failure said | openingWorldClears |
| r9-open-applied | the opening sets `appliedSeqRef` even for null or a failure | openingNullNewest |

One more is a leak, pinned in 962a4222. **r9-ended-reset** drops `endedRef.current = new Set()`.
- Behaviour is the same, because main never numbers two runs alike: `paceProgress`'s `seq` is created once, in main.
- Without the reset, though, the set gains one entry for every ended run of every project the pane showed, until the
  pane unmounts, with no cap.
- endedPerWorld sees the reset the only way a test can, with a number that recurs: run 7 ends in /repo, the pane opens
  /next, and /next's attach answers 7. Run 7's failure must then show as the banner over /next's world (F9-2), which
  the pane says only for a run it waits on. Without the reset, run 7 is still ended, the attach registers no wait, and
  no banner shows.
- Its first form (962a4222) asserted run 7's progress bar over /next's world. The bar renders only in the empty state,
  so that assertion could never pass: PR #55's Tests run 46380922381 at e688d102 failed on all three OSes on that test
  alone (Windows 33156 passed, 1 failed). The mutants5 rerun (46380753272) ran the same file, so its baseline was red
  and the runner would have marked all 11 invalid; it was cancelled with green7, coverage7 and suite7. eb08a2fc fixes
  the witness. The lapse was process: the test went into a batch before it was ever seen green. From here on every new
  test is seen green on at least one OS before a batch depends on it; endedPerWorld passed in coverage8 (Windows,
  retry 0) before mut6 was dispatched, then in green8 on all three OSes.

Three are equivalent (lead ruling). Each one's note ends in a stack frame from WorldView.test.tsx:4155/4156, so the file
ran. In mut6, the zero-test rule applies as well, and all three survived there again.
- **r9-mapask-reset** drops `mapAskRef.current = ''`.
  - mapAskRef is one string, overwritten by each mapping, so the cap is one entry.
  - Its one reader (`waitsRef.current.includes(mapAskRef.current)`) cannot match a stale value:
    - waitsRef is cleared in the same effect's cleanup;
    - ask ids come from the module-wide `++lastAsk` and never recur.
- **hh-no-loading** drops the world-loading check.
  - "Opening Lumopolis…" renders only inside world-empty, without world-mapping.
  - The "an empty pane with no bar" check refuses that same state, so the self-test still throws.
- **h-no-unmap** keeps `mapping` on in the first-map failure path.
  - `mapping` is read only when the empty mode is chosen, and there `error` wins.
  - The pane's own compile answer clears it, and nothing else reads it.

**R8 to R9 mapping** (the lead accepted it):
- 13 R8 mutants whose code is unchanged are carried as they were: f81-reject, f81-adopt-forget, f83-owner-got,
  f83-owner-gone, f83-owner-from, f82-compile-error, f82-compile-attach, f82-catch-error, f82-catch-attach,
  f82-precedence, f82-banner-notice, f82-retry and f82-keep-error.
- Two are ported to the rewritten code: f82-again becomes r8-f82-again-port, and f82-banner becomes r8-f82-banner-port.
- The rest target code R9 replaced, and R9 mutants cover the new code:
  - f81-some-* by r9-mapask-any and r9-mapask-reset;
  - f84-* by r9-open-*;
  - f85-check by r9-attach-ended;
  - f85-record by r9-done-add, r9-ended-bounded and r9-ended-reset;
  - n2-setdoc and n2-complete by r9-put-clear.

**Why R8 mutants2 (46365061680) gave 0 results.** The path was right: mutants=.superpowers-ci/flakes-r8-mut2.json was
in its ref a7a4bdd2, with the runner. The run's conclusion is cancelled: I cancelled it while it was queued, when R9
superseded it, so no shard ran. The summary job runs `if: always()`, so it still ran, merged no unit-run-* artifacts,
and wrote a total of 0.

None of the R9 batches cited here can hit the same cause:
- None is cancelled.
- Each total equals its count.
- The round 4+ dispatches run main's workflow at b80f73d7 or later, whose summary job fails on a total of 0.
- mut6 also runs bbe17d8d's zero-test rule.

### Coverage at the final sha

Changed-line coverage: coverage8, 46389716496 at eb08a2fc (windows-latest, all of `tests/renderer/world/`, json reporter,
retry 0: 1538/1538 tests passed), read against `git diff -U0 3f21bd05 eb08a2fc -- src`. WorldView.tsx: 92/92 statements,
81/81 branches, 23/23 functions on the changed lines.
- coverage4 (46373646076, two suites) had missed two lines:
  - line 486 `put(held)`, whose tests are in WorldViewAsk;
  - one arm of line 624, a stale opening failure over a first map.
- ebf1341a pins the second (openingFailOverMap). The lead accepted the first as covered once WorldViewAsk is in the run.
- coverage5 (46377040115 at ebf1341a, the same folder) was already 92/92 statements, 81/81 branches and 23/23 functions
  on the changed lines, and 1135/1135, 830/830 and 241/241 on the whole file.
- The 4-suite runs go red only on vitest.config's 100% `World/**` glob, which covers the whole file, so the full
  folder is run.

### Checks

- **Green**, the 4 suites (WorldView, WorldViewSources, WorldViewAsk, worldProgressPace), os=all: green8 46389712090 at eb08a2fc, 4 files and 346/346 tests on macOS, Ubuntu and Windows, 0 skipped.
- **Static**: static7 46380923363 at e688d102 (src identical to eb08a2fc): lint 0 errors, 447 warnings; typecheck clean.
- **Full unit suite**, os=all: suite8 46389722307 at eb08a2fc, 1163 files on each OS, 0 failed: macOS 33085 passed / 101 skipped,
  Ubuntu 33086 / 100, Windows 33157 / 72.
- **Soaks** at ebf1341a, kept: src differs from eb08a2fc only in the one comment, and e2e is identical. World-view
  plus lumopolis-sources, `--repeat-each=2`, copies [1, 2, 3, 4], 120 tests each: Windows 46377056522 120 passed, Ubuntu 46377062017 120 passed, macOS
  46377052243 120 passed; 0 failed and 0 flaky on each.
- **CI-1**: PR #54 is closed. Draft PR #55 "CI: FLAKES (do not merge)" runs from wip/flakes-r9. Its Tests run at e688d102,
  46380922381, failed on endedPerWorld alone (above). Its Tests run at eb08a2fc, 46389693860, went green on attempt 2 (every job passed; e2e-lumopolis-macos
  141773860030: 83 passed, 1 flaky, 5 skipped) after attempt 1 failed on OF-3 (below). The PR is closed after it.
- **OF-3** (logged by the lead in open-flakes.md, release-blocking until explained; not in the followups): in PR #55's
  Tests run at eb08a2fc (46389693860, attempt 1), job e2e-lumopolis-macos 141750110166 failed world-platform test 1 on
  the try and the retry. The pane stayed on "Opening Lumopolis…" for 60 s and `world-view` never appeared. The same job
  passed at e688d102 with identical src and e2e. Read-only findings from that job's log and artifact 15365014301:
  1. Console: neither try left any. The spec keeps console errors in memory for test 10, which did not run; the job log
     has no renderer lines; the retry's trace is the runner's own (on-first-retry, Electron page not traced), with 4
     empty stderr entries, no console and no page error. The first try left no trace.
  2. The chunk: no network or resource entries exist (no page trace, and the chunk loads over file://). The video of the
     retry shows the "Opening Lumopolis…" frame from the click to 66 s, and never "Lumopolis couldn't open", which a
     rejected import shows; the renderer stayed live (the terminal's git mark changed colour meanwhile). So the import
     was pending, never failed. Every other world spec in the job, each a fresh launch of the same out/, loaded it.
  3. Spaces: the chunk loads from out/renderer under /Users/runner/work/termpolis/termpolis (prebuilt, no asar), and
     userData is /var/folders/…/termpolis-world-ud-5GdIFU: neither has a space. Only the project root (…/termpolis
     platform R5WeSo/My Project) has one, and it reaches only WorldView's props, after the chunk loads.
  4. WorldPaneBoundary: a rejected import is caught (getDerivedStateFromError) and shows "Lumopolis couldn't open" with
     Try again and Close. An import that never settles leaves the Suspense fallback, "Opening Lumopolis…" with Close
     only, for ever: no timeout and no Try again. That is the product gap for the lead's follow-up package.
  Attempt 2 (job 141773860030) hit the same 60 s stall on test 1's first try and passed on the retry, the pane at
  2289 ms after the click: at eb08a2fc, 3 of the 4 tries of that test stalled. It stays OF-3.
- **Cancelled**, for heads superseded before they counted:
  - round 2: 46372883638, 46372887404, 46372890940, 46372894663, 46372900187, 46372938818, 46372943768;
  - round 3: 46373401209, 46373410087, 46373414169, 46373418161, 46373422169, 46373425616, 46373429203;
  - round 5: 46377036382, 46377048172;
  - 962a4222: 46380759560, 46380765731;
  - e688d102, for endedPerWorld's red: mutants5 46380753272, green7 46380914407, coverage7 46380919013, suite7 46380927776;
  - PR runs at older heads: 46377119065, 46380430561, 46380694343.
  - green4 (46373642133) finished, with success, before its cancel could land.
- **R8 interim runs**, counted as evidence only:
  - red 46358349516, which failed, as a red should;
  - mutants2 46365061680 (above);
  - green-final 46365081906 and static-final 46365095286, cancelled.
- The wip refs are deleted after the push:
  - wip/flakes-r8, -r8-red, -r8-red2, -r8-mut and -r8-mut2;
  - wip/flakes-r9, -r9-red, -r9-red2 and -r9-mut to -r9-mut6.

## 19. Round 10 (FLAKES R10), branch t10/flakes

### 19.1 Product bug found by the ordering work: two runs' first maps share a generatedAt

The ordering run and completeAcrossRetry found this. `generatedAt` is `Date.now()` in milliseconds. It is set in three places:
- a first map: `firstMap(..., now())`, worldHost.ts:1160;
- a compiled world: `deps.now()`, compile.ts:1209;
- an annotate save: `max(now, prev + 1)`, worldHost.ts:1358.

When a run ends, dropFirst (worldHost.ts:759) hands its first map, as the same doc, to a run of the project that is still compiling. firstShown then names the new run (`mapRun`), but the doc keeps the old `generatedAt`. So two runs' maps collide by design, not only within the same millisecond.

The viewer skipped any doc with the projectKey and generatedAt of the one it held (WorldView.tsx, the load effect). It therefore kept the ended run's load under the new run's map. The picture was the same, but the load the pane held named a run that had ended. Anything reading the held load as "what is shown" saw a dead run's map.

**Fix (18943782):** the skip also requires `runOf(held) === runOf(doc)`. `runOf` is the doc's `mapRun`; a complete world has none.
- Red test: `handedMap` (9f3e296e). Run 2's map, then run 2 fails; Try again opens on run 3's handed map, which has the same generatedAt. The last load must name run 3.
- Side effect: a complete world with the generatedAt of the first map it follows now reloads. Test: `mapThenWorld` (15531149) checks one more load, the same viewer, the notice gone and Export shown, with neverBlank holding throughout.
- Mutants: `r10-viewer-runof-dropped` should be killed by handedMap. `r10-viewer-runof-world-run` (a complete world reads as the map's run) should be killed by mapThenWorld.
- `completeAcrossRetry` keeps the handed map (run 2's generatedAt), as main gives it.

### 19.2 What the round changed (brief items)

- **One gate** (0d10bc33): `replyGate.ts` `judge` decides every worldGet answer from its visit (`gen`, `root`), its request number (`seq`) and the run that owns a first map (`mapRun`). The sources are the opening fetch, a watcher fetch, a failure fetch, whenComplete, a held reply let go, and a rejected opening. WorldView keeps no guard of its own; `apply` performs the verdict on the refs, the same steps as the gate's `next`.
- **Watermark (must-fix 1):** `advance = max(applied, seq)`, so the opening never lowers it. A stale opening failure is dropped. F9-3 applies only while the map's run is live and no failure is said. openingWorldClears was rewritten: the stale reply leaves the failure.
- **Replies carry their run (must-fix 2; 0d10bc33, 788d9b32):** worldHost's `get` returns `mapRun` from `firstShown`. Only a run with main's id draws a first map (onListed, worldHost.ts:1435) or is handed one (dropFirst, :759), so there is no sentinel. The gate drops a first map of an ended run. The red test is Codex's ordering.
- **Rejected opening (3), whenComplete (4), held replies (5):** each goes through `judge` with its own gen and seq. A held reply is judged again on release (`source: 'held'`). bannerKept covers held, then a newer failure, then release. A deferred same-root retry test was added.
- **The failure's world (6):** a failure fetch that brings a newer full world puts it, then the banner. bannerKept asserts the world on screen.
- **Render-time docRef write deleted (7):** only `put` writes docRef.
- **Bounded ended runs (8):** `EndedRuns` keeps an end only while a request sent before it is out, and prunes it as each request settles. The 50-runs test holds none. The eviction test still passes.
- **neverBlank made real (9):** a Proxy over the bridge tracks compiles, live runs, ended runs and outstanding fetches. A first map passes only while its run is live, a compile is out, or a fetch sent after its end is unanswered. A retryable failure requires "Try again" exactly. It is asserted after every event and reply. Self-tests prove it refuses each case.
- **Ordering test** (WorldViewOrdering.test.tsx, replyGate.test.ts): the pure gate enumerates every interleaving. The mounted run splits run 2's failure into its push and its answer, seed 0x5eed10, 160 orders per opening variant (world, run 2 map, run 3 map, null, rejects). At 15531149 it found **0 broken orders in every variant** (run 46426871950). At R9's product it found 82 broken orders: world 28, run 2 map 30, null 20, rejects 4.
- **Rulings A and B:** takenMapWorld (the world replaces the map; the failure stays with Try again). earlyTakenMap (the stale null is dropped and worldCompile is called 0 times; the 'world' ending shows run 2's world, the 'failure' ending says the failure with Try again).

### 19.3 r10-shown-norun is equivalent

`firstShown`'s `s.run !== undefined` (worldHost.ts:739) can never be false on a run holding `provisional`. A run gets `provisional` in exactly two places, and both already require `run !== undefined`:
- `drawFirst`, called only from onListed, which returns first when `run === undefined` (worldHost.ts:1435);
- dropFirst's hand-off, which requires `s.run !== undefined` (worldHost.ts:759).

So dropping the clause cannot change what firstShown returns, and no test can kill it without building a state the host cannot reach (ruled out). The same argument covers the false branch of that clause in coverage (19.5). The combined mutant `r10-handoff-shown-norun` removes the :759 guard as well, so a run-less compile can hold a map, and that mutant must be killed.

### 19.4 The lead's follow-ups (8036203b, then 6f8e6599)

**The compile's ok handler (cause).** Since R10 the pane's own compile is answered under `.then(ok, rejected)`, with the rejection handler kept apart from the opening's (N-4). A throw inside `ok` therefore escaped as an unhandled rejection. Before R10 a `.catch` at the end showed it as an error. A bridge whose `worldMapProject` is missing showed this: the pane said nothing.

The fix (8036203b):
- The ok handler's body runs in a `try`. The catch calls `ownThrew(e)`, which logs once through `messageOf` and then takes one of two routes:
  - If a full world is on screen (the one the answer just put, or a watcher's), it returns with nothing said over the world.
  - Otherwise it calls `ownFailed`, which says the pane's own failure with its Try again.
- The compile's own rejection keeps its own handler (`if (over()) ownFailed(messageOf(e))`).
- Tests (WorldView.test.tsx):
  - A `worldMapProject` that throws: the world stays, with no alert, one log and neverBlank.
  - A compile that resolves `undefined`: the failure shows with Try again and is logged once, and Try again maps the project again.
  - A compile that rejects after the pane closed: nothing is said or logged.
- Red: mutant `r10-okthrow-unhandled` turns the catch back into `throw e`, which is R10's behaviour without the fix. It is killed only if the tests fail on the pre-fix code, so it is the red proof, and no separate red branch was pushed. `r10-okthrow-overworld` and `r10-okthrow-unsaid` check the full-world guard and the failure call. `r10-reject-late` checks the rejection's `over()`.

**Changed-line coverage gaps at 15531149, all on lines R10 changed:**
- WorldView 713 (a rejection after the pane closed): the test above.
- replyGate 110 (a complete reply at the failure's own number): reachable. The own compile fails while whenComplete's fetch is out, and `ownFailed` records `failSeq` at that fetch's number. A gate test covers it, and it kills `g-complete-clears`.
- replyGate 184 (`next` with an opening's first map): a gate test, from a real opening.
- WorldView 781 (`if (e.run !== undefined)` on done) and replyGate 137 (the opening's clears check) were dead. Both guards are gone, and the lead ruled each must be held by a pin (6f8e6599):
  - **done names its run.** Only progressPace's `end` sends done, and it always includes `run`. To make that hold on every path, `push` now drops progress pushed saying done (the host never sends it). A pacer test drives every send path and asserts that every done names its run: a lane's first event, within the interval, a new stage, the 100 end, no run, the timer flush, end with and without an ask, and drop then end. Mutants: `pace-done-pushed`, `pace-end-norun`. The renderer reads `e.run as number`.
  - **A current opening comes first.** Every number of a visit comes from one counter, and the visit resets `failSeq` to 0 and the doc to null before it sends the opening. A reply the gate applies advances the watermark past the opening, and the own compile (the only failure set outside the gate) starts only after the opening is applied. So a current opening finds `failSeq` 0 and no first map shown. `opening` now drops one that does not, when it would bring a world, a map or none, and never applies it over them. The failed branch is unchanged (N-3).
    - Pins: the 4,320-ordering harness asserts the invariant at every current opening and counts at least one per opening kind. A gate test hands the gate both impossible openings and asserts a drop with the state unchanged; the lead's pin asked for this case, so it is a deliberate exception to the rule against tests of impossible states.
    - Mutants: `g-open-pin-gone`, `-fail`, `-map`.

**Equivalent mutants:**
- `g-open-clears` (removed with the check): it changed `error: null` to depend on `r.seq > s.failSeq`. At a current opening `failSeq` is 0 and `seq` is at least 1, so it was always true. It is now unreachable as written, since the guard drops the only states where it would differ.
- `g-next-taken`: `next` keeps `s.taken` when a verdict puts a first map with `taken` undefined. Only a current opening's map verdict leaves `taken` undefined, and there `s.taken` is always null: the visit's `put(null)` resets `mapRunRef`, and no first map is shown (the guard above). So `s.taken` and `null` cannot differ there.
- The `e.run as number` cast (WorldView 781) is a type assertion with no runtime code.

### 19.5 The test-only head fe620f5d

The coverage run at 6f8e6599 (46444668294) passed all 3,688 tests, but the per-glob gate failed: components/World/** reached 99.89% of branches against a 100% threshold. One branch was never taken: replyGate.ts:193 in `next()`, the `v.taken` arm of `v.taken === undefined ? s.taken : v.taken`. Every map verdict that passed through `next` in the tests was the opening's, and the opening leaves `taken` out.

fe620f5d adds a gate test ("another run's first map a push brings is taken for that run…"). A first map another run pushes is taken for that run (3), and then the pane's own run's map is taken for no run (null).

`git diff --stat 6f8e6599 fe620f5d`: `tests/renderer/world/replyGate.test.ts | 10 ++++++++++` (1 file changed, 10 insertions). src and e2e are byte-identical, so the mutants and soaks stay at 6f8e6599, as the lead approved.

The newly covered arm gets its own kill. Mutant `g-next-vtaken-ignored` (`v.taken === undefined ? s.taken : v.taken` → `s.taken`) ran alone, on side commit 74453e70 (fe620f5d plus `.superpowers-ci/flakes-r10-vtaken.json`), in run 46448426097.

### 19.6 Mutants at 6f8e6599, the seven kills (690a712a), and the checks

**Mutant run 46444662145** at side commit a7209ac4 (6f8e6599 plus `.superpowers-ci/flakes-r10-mutants.json`) gave 84 mutants: 71 killed, 13 survived, 0 invalid. Of the 13 survivors, six are equivalent and seven are killed by the tests in the test-only head 690a712a.

**The six equivalent survivors** (line numbers are at 6f8e6599, the same at 690a712a, since src is byte-identical):
- `g-held-rehold` (replyGate.ts:180, `r.source !== 'held' && s.busy` → `s.busy`). A held reply comes back to the gate only from `askLink.setBusy(false)` (WorldView.tsx:538-546). That handler first sets `askBusyRef.current = b` (false) at 539, and returns unless `b` is false. Only then does it call `pass({ ...held, source: 'held' })` at 546. `gateState()` reads `busy: askBusyRef.current` (WorldView.tsx:487), so a 'held' reply is always judged with `s.busy` false, and the dropped clause is never what decides.
- `g-fail-banner-taken` (replyGate.ts:155, `r.banner && s.taken === null` → `r.banner`). This line runs only inside `isWorld(s.shown)` (replyGate.ts:152). While a full world is shown, `taken` is null:
  - `gateState()` reads `taken: mapRunRef.current` (WorldView.tsx:484);
  - `put()` clears `mapRunRef` for any doc that is not a first map (WorldView.tsx:475), and `next()` mirrors that (replyGate.ts:193);
  - the only write that sets it to a run is for a provisional put (WorldView.tsx:505).
- `w-complete-settle-first` (WorldView.tsx:572-573, `ended.settle(seq)` moved before `judge`). A 'complete' reply is judged only by replyGate.ts:107-110. Those lines read `stale`, `s.shown` and `r.got`, and never `s.ended`, which is the only part of the gate state that `settle` changes (it is read lazily, WorldView.tsx:491). So the order makes no difference to the verdict.
- `e-top` (replyGate.ts:216, `Math.max(this.top, seq)` → `seq`). The two differ only if a request is sent with a lower number than one sent before it. Every `send` follows `take()` directly: `++fetchSeqRef.current` (WorldView.tsx:465) is paired with send at 564/565, 666/667, 733/734 and 839/840. `fetchSeqRef` is never written anywhere else (it is declared at 462). A new visit replaces the whole `EndedRuns` (WorldView.tsx:638). So the seqs reach `send` strictly increasing, and `seq` is always the max.
- `r10-shown-norun` (worldHost.ts:739): see §19.3.
- `g-next-taken` (replyGate.ts:193, `v.taken === undefined ? s.taken : v.taken` → `v.taken ?? null`). The two differ only for a verdict that puts a first map, leaves `taken` out, and meets `s.taken` non-null.
  - The only verdict that puts a first map without `taken` is the current opening at replyGate.ts:146. The stale opening (131), complete (110), world() (184) and failure (167/168) all set it.
  - A current opening reaches 146 only past replyGate.ts:139, which drops it when a first map is shown.
  - `s.taken` is non-null only while a first map is shown (the invariant above).
  - So at line 146 `s.taken` is null, and both forms give null.

**The seven kills** (commit 690a712a, test-only, `git diff --stat fe620f5d 690a712a`: `2 files changed, 79 insertions(+)`, both test files):

| Mutant | What it changes | The test that kills it |
|---|---|---|
| `g-fail-live` | failure(): `live(s, r.got)` → `r.got` | 'the owning run': a failure fetch that brings a dead run's first map while the pane's own first compile maps puts no map (`put` null), and the failure stays unsaid |
| `g-fail-seq` | failure() leaves `failSeq` out | 'a failure said': `ownFailed` recorded failSeq 6, ahead of run 2's failure fetch (4). That failure is said at 4, so the watcher's world fetched at 5 takes it off |
| `g-hold-status` | `(!statusOnly \|\| s.held !== null)` → `!statusOnly` | 'held while an answer plays': a status-only world loads at once with none held, and waits behind one that is held |
| `g-adopted-held` | the adopted drop also applies to a 'held' reply | 'held while an answer plays': an adopted world held while the pane waited still loads when it is let go after the pane's own run ended. The same reply, not held, is dropped |
| `e-prune-le` | `at < low` → `at <= low` | 'EndedRuns': an end heard with request 1 out is kept after request 2 is answered, and goes once 1 is answered |
| `nb-progress-ended` | neverBlank: a progress event revives an ended run | 'neverBlank refuses': a late progress of an ended run, then its first map: refused |
| `nb-attach-ended` | neverBlank: an attach answer revives an ended run | 'neverBlank refuses': an attach sent before the run's end and answered after it, then its first map: refused |

The ordering harness ('every ordering keeps the invariants', replyGate.test.ts:391) is not touched by 690a712a. Its 4,320 orderings and its counts are unchanged. The new gate tests are separate `it`s in other describe blocks.

**Coverage at fe620f5d** (run 46448245431, Windows): 3,693 tests: 3,689 passed, 0 failed, 4 skipped. Every changed src line in `origin/batch/flakes..fe620f5d` is covered (statements, branches and functions):

| File | Statements | Branches | Functions |
|---|---|---|---|
| progressPace.ts | 3/3 | 2/2 | 2/2 |
| worldHost.ts | 7/7 | 12/12 | 3/3 |
| WorldView.tsx | 160/160 | 119/119 | 32/32 |
| replyGate.ts | 103/103 | 133/133 | 13/13 |

The two types files carry no runtime code.

This run measured only two World files, and both are at 100% branches:
- WorldView.tsx: 791/791 branches, 1,142/1,142 statements, 254/254 functions;
- replyGate.ts: 133/133 branches.

Src at 690a712a is byte-identical, so this is the changed-line proof. (Corrected: 46457140462 was cancelled, so it is not the gate proof. The gate proof at the final sha is PR #59's Tests run 46469257291 together with measurement run 46488562583; see §19.7. The lead then asked for changed-line coverage at the final sha as well, which is run 46509210683 in §19.7.)

**The 4 tests skipped in 46448245431.** FLAKES added or touched none of them: none of their files differs between the main merge-base 4ce12a1e and 690a712a. FLAKES changed only worldFirstMap.test.ts and worldProgressPace.test.ts under tests/electron, and both run on Windows.

| Test (file:line) | Why it skips |
|---|---|
| tests/electron/worldAskQuality.test.ts:56, "smart or fused Ask finds the right part in the top 3 for at least 12 of 15 questions" | An in-test `ctx.skip` at line 61: the bge-small model is not on the runner. This is a model guard, not an OS guard. |
| tests/electron/worldExport.test.ts:799, "the defaults match a real smart page built from the real files" | `it.skipIf(realAssets === undefined)`: the export runtime, wasm and model files are missing from the checkout. |
| tests/electron/worldExportEmbedParity.test.ts:84, "startSmartAsk and embedText(q, { isQuery: true }) agree to cosine 0.999 on five fixture questions" | An in-test `ctx.skip` at line 90: the bge-small model is not on the runner. |
| tests/electron/worldFolderSafety.test.ts:49, "keeps case where the file system does" | `it.runIf(process.platform !== 'win32')`, an OS guard. Its Windows twin, "a folder on another drive is never inside" (line 53), runs instead. |

**g-next-vtaken-ignored** (run 46448426097 at side commit 74453e70, alone): 1 total, 1 killed, 0 survived, 0 invalid. It dies on fe620f5d's gate test "another run's first map a push brings is taken for that run…", at `expect(s.taken).toBe(3)` (replyGate.test.ts:79).

**The 3-OS suite at 690a712a and the comment-only head 9a93065d.** Suite run 46457321833 at 690a712a failed one test on all three OS:
- `tests/shared/worldFacts.test.ts:39`, "the Lumopolis renderer makes no network calls". This static check greps every file under `src/renderer/src/world` and `components/World` for `/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon/`.
- R10's replyGate.ts header comment (from 0d10bc33) read "a push's fetch (a watcher's world, …)", and `fetch (` matched it.
- Every other test passed:
  - Windows: 33,221 passed, 72 skipped;
  - macOS: 33,149 passed, 101 skipped;
  - Ubuntu: 33,150 passed, 100 skipped.
- No R10 suite had completed before this run (each was cancelled when it was superseded).

The fix rewords the comment and touches no code:

```
$ git diff --stat 690a712a 9a93065d
 src/renderer/src/components/World/replyGate.ts | 8 ++++----
 1 file changed, 4 insertions(+), 4 deletions(-)

diff --git a/src/renderer/src/components/World/replyGate.ts b/src/renderer/src/components/World/replyGate.ts
index 84d4ee83..66a23c43 100644
--- a/src/renderer/src/components/World/replyGate.ts
+++ b/src/renderer/src/components/World/replyGate.ts
@@ -1,8 +1,8 @@
 // FLAKES R10: the one gate every answer of worldGet goes through before it touches what the pane shows: the opening
-// fetch, a push's fetch (a watcher's world, a run's first map, a run's failure), Ask's whenComplete, a reply held while an
-// answer plays, and a call that rejected. It is pure: it judges a reply against the pane's state and says what to apply,
-// so the orderings of those replies can be enumerated against stated invariants (replyGate.test.ts) rather than chased one
-// at a time.
+// fetch, the fetch a push starts (for a watcher's world, a run's first map or a run's failure), Ask's whenComplete, a reply
+// held while an answer plays, and a call that rejected. It is pure: it judges a reply against the pane's state and says
+// what to apply, so the orderings of those replies can be enumerated against stated invariants (replyGate.test.ts) rather
+// than chased one at a time.
 //
 // It decides from three things the reply carries:
 //   - the visit (`gen`, `root`): a reply sent for another opening of the world, or another world, is dropped;
```

One file changes, and only comment lines 2-5. No mutant find touches lines 1-5. So the lead kept these runs where they were:
- the seven-kill mutants at cd5da7c5;
- the soaks at 6f8e6599;
- coverage at fe620f5d.

The final head gets its own runs:
- static 46469330997;
- the 3-OS suite 46469279591;
- PR #59 Tests 46469257291, the per-glob gate proof at the final sha.

PR Tests 46457140462 at 690a712a was cancelled because it would have failed on the same check.

### 19.7 Results

| Run | What | Commit | Result |
|---|---|---|---|
| 46457308239 | the seven kill mutants (`.superpowers-ci/flakes-r10-kills.json`) | cd5da7c5 | 7 total, 7 killed, 0 survived, 0 invalid: g-adopted-held, g-fail-live, g-fail-seq, g-hold-status, e-prune-le, nb-attach-ended, nb-progress-ended |
| 46448426097 | g-next-vtaken-ignored | 74453e70 | 1 killed (replyGate.test.ts:79) |
| 46444662145 | the 84 round-10 mutants | a7209ac4 | 71 killed, 13 survived (6 equivalent, 7 killed by 46457308239), 0 invalid |
| 46444688512 | E2E soak, windows-latest | 6f8e6599 | 120 passed, 0 failed, 0 flaky |
| 46444696828 | E2E soak, ubuntu-24.04 | 6f8e6599 | 120 passed, 0 failed, 0 flaky |
| 46444679936 | E2E soak, macos-latest | 6f8e6599 | 120 passed, 0 failed, 0 flaky (shards 1-3 each ran 15/6/9 tests in four copies; shard 4/4 gets no tests, the same split as Windows and Ubuntu) |
| 46448245431 | coverage, the changed-line proof | fe620f5d | success; changed lines all covered |
| 46469330997 | static (lint + typecheck) | 9a93065d | success (checkout confirmed 9a93065d) |
| 46469279591 attempt 1 | 3-OS suite | 9a93065d | Windows green. Ubuntu and macOS each failed one test, both outside FLAKES (below). worldFacts passed on all three |

**The suite's two failures at 9a93065d are OF-1, not FLAKES.**

| OS | Test | Error | Counts |
|---|---|---|---|
| ubuntu-latest | tests/electron/primerSameNameStore.test.ts, "a note from the home folder reaches only a digest launched from the home folder" | `ENOTEMPTY: directory not empty, rmdir '/tmp/primer-same-name-…'` in afterEach, `fs.rmSync(tmp, { recursive: true, force: true })` at :35 | 1 failed, 33,150 passed, 100 skipped |
| macos-latest | tests/electron/claudeNotesShare.test.ts, "lends nothing to a search that names no project, which already covers every project" | `ENOTEMPTY … notes-share-store-…` in afterEach, `fs.rmSync(storeDir, …)` at :251 | 1 failed, 33,149 passed, 101 skipped |

Why neither comes from FLAKES:
- Both fail in the teardown, while the real memory store still has a write landing in the temp dir. That is OF-1 in open-flakes.md (ENOTEMPTY on rm). OF-1 lists macOS and the claudeNotesStore and mnemeReflexStore files; this run adds Ubuntu and two more files.
- FLAKES touches neither file, nor swarmMemory, claudeNotes or memoryCorrectionStore. Its one memory-named file, tests/electron/mainIpcMemory.test.ts, only gains world wiring: noteTyping and the terminal:write listener.
- 690a712a..9a93065d changes only a comment. At 690a712a (46457321833) both tests passed on all three OS.
- The pass counts match 690a712a exactly: worldFacts now passes and one OF-1 test fails in its place.

I re-ran the two failed jobs (attempt 2 of 46469279591). Attempt 1 stays on record above.

The lead accepted the cause and widened OF-1 in open-flakes.md to cover:
- primerSameNameStore:35 and claudeNotesShare:251;
- Ubuntu, alongside macOS;
- run 46469279591.

Attempt 2 is the suite proof only if both re-run jobs come back green. Any failure in it other than an OF-1 teardown goes back to the lead before this round is called done.

| 46469257291 | PR #59 Tests | 9a93065d | success on every job. Windows unit: 33,222 passed, 72 skipped, 0 failed. All files 99.36 / 98.72 / 99.05 / 99.67. components/World .tsx at 100 / 100 / 100 / 100 |

**The per-glob gate does not reach replyGate.ts.**
- In vitest.config.ts, `coverage.include` (lines 98-113) lists `src/renderer/src/components/**/*.tsx` only. So the `src/renderer/src/components/World/**` 100% threshold at :180 binds only World's .tsx files. The Windows table in 46469257291 has no replyGate.ts row.
- Ungated World .ts files added by FLAKES: replyGate.ts (0d10bc33) and askNumber.ts (3ed22fc5).
- Ungated World .ts files already on main: buildAgent, exportFormat, index, useOpenWorld, usePaneDialog, useWorldAsk, worldAgentModel, worldNotes, worldOpen and worldTargets.
- replyGate.ts is fully covered by name in 46448245431 (133/133 branches), but that run is the changed-line proof, not the gate.
- Measurement: 46488562583 at 9a93065d, Windows, whole suite, coverage include `components/World/**/*.ts` and `*.tsx`, thresholds at 0.
- Proposed fix: add `src/renderer/src/components/World/**/*.ts` to `coverage.include`. Sent to the lead for a ruling; nothing has changed yet.

Lead ruling on the gate gap:
- FLAKES's proof is replyGate.ts and askNumber.ts at 100/100/100/100 in 46488562583, with their rows quoted here, together with the changed-line run 46448245431.
- FLAKES does not change vitest.config.ts and pushes no new head.
- The gap is the lead's CI change to main. FLAKES hands over every World .ts row from 46488562583 and the other components/** .ts files outside coverage.include: Accounts/ui.ts and TitleBar/constants.ts.

| 46469279591 attempt 2 (suite proof) | 3-OS suite, failed jobs re-run | 9a93065d | success. Ubuntu 33,151 passed, 100 skipped, 0 failed. macOS 33,150 passed, 101 skipped, 0 failed. Windows (attempt 1, kept) 33,222 passed, 72 skipped, 0 failed. Every job checked out 9a93065d |

**Clean-up.**
- PR #59 is closed without merging, with a comment citing 46469257291 and 46469279591.
- Deleted remote refs: wip/flakes-r10 (9a93065d, which is still on origin/t10/flakes), wip/flakes-r10-kills (cd5da7c5), wip/flakes-r10-mut (a7209ac4) and wip/flakes-r10-vtaken (74453e70).
- Deleted the local branch wip/flakes-r10-mut (9c37f9db).
- Kept, because earlier rounds cite them as red proofs: wip/flakes-r10-nullmap-red (c2c5cc29), wip/flakes-r10-red2 (71dd0edd) and wip/flakes-r10-split-red (d36dfaa5). I will delete them if the lead says to.

**Measurement 46488562583 at 9a93065d** (Windows, whole suite: 33,222 passed, 72 skipped, 0 failed; coverage include `components/World/**/*.ts` and `*.tsx`, thresholds 0). The FLAKES rows, quoted:

```
 askNumber.ts      |     100 |      100 |     100 |     100 |
 replyGate.ts      |     100 |      100 |     100 |     100 |
```

So the FLAKES per-glob item is closed on 46488562583 plus 46448245431.

The other World .ts rows (Stmts / Branch / Funcs / Lines), handed to the lead for the CI change to main:
- buildAgent, exportFormat, useOpenWorld, usePaneDialog, useWorldAsk, worldAgentModel, worldNotes, worldOpen and worldTargets are each 100 / 100 / 100 / 100.
- index.ts reads 0 / 0 / 0 / 0. Its only lines are two re-exports (`export { WorldView }` and `export type { WorldViewProps }`), so it has no executable code, and the "All files" row still reads 100. Whether the 100% glob passes or fails on that 0/0 row has to be checked when the include line is added.
- All 25 World .tsx rows are 100 / 100 / 100 / 100.

Other components/** .ts files outside coverage.include: src/renderer/src/components/Accounts/ui.ts and src/renderer/src/components/TitleBar/constants.ts. Neither is measured, and neither is fixed.

**Changed-line coverage at the final sha (lead's request).**
- 46488562583 has no coverage-final.json: it ran with the json-summary and text reporters only.
- So I ran 46509210683 at 9a93065d instead. It copies the setup of 46448245431: Windows; FILES tests/renderer/world/ and tests/electron/world; the json reporter; retry 0; thresholds 0.
- Its coverage.include names all 6 src files changed in `git diff --name-only eb08a2fc 9a93065d -- src`: WorldView.tsx, replyGate.ts, worldHost.ts, progressPace.ts, src/renderer/src/types/index.ts and src/shared/world/types.ts.
- The two types files change only types: a type import, worldGet's return type, and the WorldFirstMap and WorldReply aliases.
- Per the lead, a changed file with no coverage entry counts as a miss.

Lead ruling: a file whose diff is type-only counts as covered by the typecheck, here static run 46469330997 at 9a93065d (green). A single runtime statement in the diff would make it a miss. The two files' whole diff, `git diff -U0 eb08a2fc 9a93065d`:

```
src/renderer/src/types/index.ts
@@ -16 +16 @@
-import type { AskRequest, AskResult, BuildItResult, DesignDraftResult, DesignRefineResult, WorldDoc, WorldEntry, WorldExportInfo, WorldExportProgressEvent, WorldFolderPick, WorldProgressEvent, WorldSaveCancelled, WorldSavedFile, WorldUpdatedEvent } from '../../../shared/world/types'
+import type { AskRequest, AskResult, BuildItResult, DesignDraftResult, DesignRefineResult, WorldDoc, WorldEntry, WorldExportInfo, WorldExportProgressEvent, WorldFolderPick, WorldProgressEvent, WorldReply, WorldSaveCancelled, WorldSavedFile, WorldUpdatedEvent } from '../../../shared/world/types'
@@ -698 +698 @@ export interface TermpolisAPI {
-  worldGet: (root: string) => Promise<IpcResponse<WorldDoc | null>>
+  worldGet: (root: string) => Promise<IpcResponse<WorldReply | null>>

src/shared/world/types.ts
@@ -112,0 +113,9 @@ export interface WorldDoc {
+
+/**
+ * A first map as the pane's get answers it (FLAKES R10): it names main's run that drew it (`mapRun`, main's id; 0 for a
+ * call with no id), so a pane drops a map whose run it heard end. Required, so no first map leaves the host without it.
+ */
+export type WorldFirstMap = WorldDoc & { provisional: true; mapRun: number }
+/** What the pane's get answers: a first map, which names its run, or a saved world, which is no run's. */
+export type WorldReply = WorldFirstMap | (WorldDoc & { provisional?: false; mapRun?: undefined })
```

Both diffs are type-only:
- types/index.ts: an `import type` line, and a member of `interface TermpolisAPI` whose return type changes.
- shared/world/types.ts: a blank line, two comments and two `export type` aliases.

Neither diff contains a runtime statement.

## 20. Round 11 (FLAKES R11), branch t10/flakes

### 20.1 F11-1: a followed run's failure stands (rule as amended by the lead's corner ruling, 2026-11-30)

- A failure of a run the pane follows (its banner: the pane attached to that run and waits on `r<n>`) is heard with its push. Once its fetch answers it is said, however late that answer comes. When it is stale, its world is dropped.
- (a) Only a reply sent after it (seq > failSeq) that supersedes it takes it off. A reply supersedes by what it carries, not by whether the display applies it: a reply of a run the pane waits on (own) that brings a full world, or that run's own failure. It supersedes even when it is stale for the display and dropped.
- Never superseding, in any order: an own fetch that found no world, an own first map (provisional), and every reply of a run the pane does not wait on (a watcher's world, an adopted run's map, Ask's complete fetch, a status-only restyle, another run's failure). These load under the banner, or are dropped, and leave its words alone.
- (b) Try again, or another visit or world, ends it. (c) The Ask answer's setDoc ends it, outside the gate.
- The lead's h, g, f order (f = run 7's failure 2, g = the pane's own run's world 3, h = a watcher's world 4) now ends as send order does: no banner, h shown. Pinned by name in replyGate.test.ts.
- Ruling ii: the pane's own failures (its own ask, no banner) do not stand. Their stale push copy is dropped; ownFailed (the first compile) and recompileError (a repo-update recompile) say them. Pinned mounted: ownFailedStale (WorldView.test.tsx) and recompileStale (WorldViewSources.test.tsx).
- Banner copy: a followed run's failure reads "A run mapping this project failed." with its error and Try again; the pane's own reads "Lumopolis could not map this project.". Pinned in bannerKept, bannerStale and bannerStaleHeld.

Two gate changes beyond the rule, flagged to the lead:
1. A banner failure that is current but already superseded (ownSeq > seq) is only the world its fetch brought. Without it, an own failure over a world (dropped by the display, so the watermark does not rise) left a later banner failure current and said. That end depended on answer order.
2. failure()'s banner arm now also covers run 7's own first map shown with a full world fetched: the world is shown and the banner said over it. Before, the world was shown with nothing said, which broke I6.

Proof of order independence: replyGate.test.ts enumerates all 720 orders of {failure, own, watcher, release, complete, retry} for each opening (W40, run 7's map) × own kind (world, none, map, fails) × send order × busy × failure fetch (world or none), and checks I1-I4 and I6 after every step. For each case, every order that ends in Try again ends in the same state as compared just before Try again: whether run 7's failure is said (error === 'Run 7 failed') and whether the error stands. It ends said and standing exactly when the own reply is none or a map, and otherwise neither. Shown and applied are not compared, because they legitimately differ by order: Ask's complete sends a request and loads W46 only while a first map is shown, and the watcher's world is stale under an own first map answered before it. I1-I3 check them after every step. Another error's text is not compared either, because the pane's own failure is said by ownFailed (ruling ii).

No existing test's expectation changes under the carry rule or under either flagged change. The only changed pre-existing line in tests is replyGate.test.ts's `state()` helper, which gains `stands: false, ownSeq: 0`. Accepted by the lead (2026-11-30): (1) a current banner failure an own reply already superseded is not said; (2) a followed failure over its own first map with a full world fetched shows the world and says the banner. WorldViewOrdering.test.tsx mounts the 48 orders of a followed failure fetched first, a watcher's world and an answer ending.

N-2 (one line): openingWorldClears can leave the error page up while full world 46 exists. That is correct under send order, because the failure was sent after the opening, and Try again recovers.

### 20.2 Red proof and the R11 head

**Red proof.** Run 46515416842 ran the R11 test files (from 97718e17) over the 9a93065d source, at wip/flakes-r11-red 681fbd7e, on ubuntu with retry 0. Result: 23 failed, 400 passed. Every failure is one I expected:
- WorldView.test.tsx, 3 tests. bannerKept fails at :4608 because it gets the old copy "Lumopolis could not map this project.". bannerStale and bannerStaleHeld fail because there is no world-failure.
- WorldViewOrdering.test.tsx, 1 test: the 48 mounted orders. The first failure is world/W42/busy, failed > watched > idle, step 1, again on the old copy.
- replyGate.test.ts, 11 F11-1 units and the 8 followed-harness tests. The harness fails with "a heard failure of a followed run not said at failure".

The five tests that pass at base passed, as expected:
- ownFailedStale;
- recompileStale;
- the stale own non-banner gate test;
- the N-1 gate pin;
- the worldFirstMap quiet-run test.

Their names start with "pin:".

**Head.** t10/flakes is at 7d8e62ec. It is 97718e17 plus those 5 renames, test names only, with no source change. bannerKept gains one copy assertion. No existing expectation changes.

**Mutants.** The side commit 0e5dbd0f on wip/flakes-r11-mut adds `.superpowers-ci/flakes-r11-mutants.json`, 121 mutants in all:
- 78 R10 mutants, carried unchanged.
- 6 R10 mutants re-pointed at the lines R11 rewrote: g-stale-drop, g-fail-banner, g-fail-banner-taken, g-fail-banner-seq, g-fail-seq, g-fail-stop.
- 26 new gate mutants (r11-*).
- 11 new WorldView mutants (w11-*).

Each was applied locally and parse-checked: 0 bad.

**Runs at 7d8e62ec:**

| Run | What |
|---|---|
| 46541581743 | mutants, 121, 6 shards (0e5dbd0f) |
| 46541586957 | coverage, Windows, the 6 src files |
| 46541591405 | static |
| 46541595949 | 3-OS suite |
| 46541602797 / 46541608877 / 46541615201 | World soak x120: macOS, Windows, ubuntu-24.04 |
| 46541641847 | CI-1: PR #69 Tests (draft, wip/flakes-r11) |

### 20.3 R11 results at 7d8e62ec

- **Static 46541591405: success.** Lint and Typecheck both ran and passed (static job 00:56:57Z to 00:59:03Z; the vitest jobs are skipped by design for task=static).
- **Coverage 46541586957: failure.** 2 failed, 3720 passed, 4 skipped (Windows, retry 0). Both were reported to the lead before any change:
  1. **An existing R10 test flips.** replyGate.test.ts:229 ("a held world older than a failure applied since stays held off…") passed in red proof 46515416842 over the R10 source.
     - Old expectation: `{drop:true}`. New result: `{drop:false, advance:4, ownSeq:3}`.
     - Cause: the F11-1 wrapper in judge(). A held own reply with a full world supersedes, and a superseding reply is never a bare drop.
     - The display is the same either way (advance = applied; nothing put, held or said).
     - §20.2's "no existing expectation changes" was wrong on this one test.
  2. **The new mounted-orders test fails at map/no world/busy, failed > watched > idle, step 1.**
     - The gate takes the dead run 7's first map off and says the failure, with stands. doc becomes null, so the error page WorldEmptyState.tsx:51 (testid world-failure) shows.
     - Its copy is hard-wired to "Lumopolis could not map this project." and ignores stands.
     - The red proof stopped at the first mount, so this case was never reached at base.

### 20.4 The lead's rulings on 20.3, and the new head c8e95437

**Correction to 20.2.** One existing expectation changes: replyGate.test.ts:229. It is the last check of "a held world older than a failure applied since stays held off…".
- The verdict's shape changes by design. Under F11-1's carry rule, a held own reply with a full world supersedes, and a superseding reply is never a bare drop. It becomes `{drop:false, advance:applied}`, with its `ownSeq`.
- What users see does not change.
- The test now asserts both:
  1. the exact verdict, `{drop:false, advance:4, ownSeq:3}`;
  2. that `next(s4, v)` deep-equals s4: applied 4, W40 shown, the same held reply, the same error, ownSeq 3. Nothing is shown, held or said that was not there before.
- The title's promise ("stays held off") is kept, with a comment citing F11-1.

**Why the R11 red proof never reached map/no world/busy.**
- The mounted test played the 48 cases in one loop: open world before map, W42 before no world, busy before idle.
- An expect throws, so the loop stopped at its first failing case, world/W42/busy, failed > watched > idle, step 1. That case failed at base on the old banner copy.
- The 24 map cases come after all 24 world cases, so none of them ran at base. No unit covered a followed run's failure over its own first map with no world fetched.
- The test now plays every case in a try/catch and lists each one that breaks, labelled with its case, then asserts the list is empty. It also logs the count, `[ordering] F11-1 mounted: N of 48 cases break`.

**Error page (ruling on copy).**
- For a followed run's failure (stands), WorldEmptyState says "A run mapping this project failed.". The pane's own failure keeps "Lumopolis could not map this project.".
- Only that line changes: a `stands` prop (default false), which WorldView passes from its `stands` state.
- The reason shown (world-error) is the `error` that `stands` was set with, so under stands it is always the followed run's own. Try again and the testids are unchanged.
- New tests:
  - WorldView.test.tsx errorPageRun: run 7's first map, run 7 followed, its failure fetched with no world, then the error page shows the run copy, the reason and Try again.
  - WorldParts.test.tsx: WorldEmptyState with and without stands.
  - The mounted 48.

**Cancelled at 7d8e62ec (ruling 3):**
- mutants 46541581743 (force-cancelled after two cancel requests left it queued);
- suite 46541595949;
- soaks 46541602797 / 46541608877 / 46541615201;
- PR #69 Tests 46541641847 (PR #69 closed).

Static 46541591405 and coverage 46541586957 are superseded.

**Commits:**
- 1545405a: the tests.
- c8e95437: the source (WorldEmptyState.tsx +4/-2, WorldView.tsx +1). t10/flakes is at c8e95437.

**Red proof (retry 0, ubuntu, the four test files):**
- 46554125436: wip/flakes-r11-red-page 1545405a, the new tests over the 7d8e62ec source.
- 46554129416: wip/flakes-r11-red-base 32f292f7, the same tests over the R11 base source 9a93065d.

**Gate set at c8e95437:**

| Run | What |
|---|---|
| 46554693744 | mutants, 128 (121 R11 + 7 error-page: es-copy-own/run/swap, es-default-run, wv-stands-off/on/not), 6 shards, wip/flakes-r11b-mut 78e3264c; finds checked against c8e95437's blobs: 0 bad |
| 46554697500 | coverage, Windows, the 7 src files (WorldEmptyState.tsx added), json + json-summary |
| 46554700818 | static |
| 46554704853 | 3-OS suite |
| 46554708947 / 46554713305 / 46554717254 | World soak x120: macOS, Windows, ubuntu-24.04 |
| 46554735154 | CI-1: PR #71 Tests (draft, wip/flakes-r11b) |

**Red results.**
- **46554125436** (new tests over the 7d8e62ec source): 3 failed, 371 passed (374). Every failure is one I expected:
  - the WorldParts stands unit;
  - errorPageRun;
  - the mounted 48, with "6 of 48 cases break". All six are map/no world, busy and idle, in the orders where the failure's fetch answers before the watcher's world. In each one the error page shows the own copy:
    - failed > watched > idle (step 1);
    - failed > idle > watched (step 1);
    - idle > failed > watched (step 2).
  - replyGate:229, rewritten, passes, as F11-1 is in that source.
- **46554129416** (the same tests over the R11 base source 9a93065d): 26 failed, 348 passed (374). That is the 23 failures of 46515416842, plus errorPageRun, the WorldParts stands unit, and replyGate:229, whose F11-1 verdict is not in the base.
  - The mounted test lists **48 of 48 cases break** at base:
    - map/W42 (12 cases): the failure is never said;
    - every other group (36 cases): "said" false or the old copy, 3 and 3 per group.
  - So the 6 map/no world cases red over 7d8e62ec are among the 48.

### 20.5 Round 11b: the lead's rulings on c8e95437, and the head 6980db55

**Commits on t10/flakes:**
- b9fc2294: tests only.
- 6980db55: the fix, replyGate.ts:201, `if (r.banner && s.taken === null && (…))` → `if (r.banner && (isWorld(s.shown) || isWorld(got)))`, with its comment. A followed run's failure is said over the world its fetch brings even when the pane shows that run's first map, taken (F8-2), so the world never silently clears it (F11-1, I6).

**Fix (g-fail-banner-taken, ruling a).**
- Red: `takenFollowedWorld`, in two places:
  - replyGate.test.ts (gate unit);
  - WorldView.test.tsx (mounted). The path: the own compile fails while run 2's first map is taken, ownFailed attaches run 2 (WorldView.tsx:702), then run 2's failure arrives and its fetch brings W45.
- No-world side (no regression): `pin: takenFollowedNone`, in the gate and mounted. The fetch finds no world, so the map goes and the error page says "A run mapping this project failed." with the run's reason and Try again.
- Red run **46570803676** (b9fc2294 = the tests over c8e95437's source, ubuntu, retry 0, the four test files): 2 failed | 451 passed (453), 0 skipped. The two failures are exactly the takenFollowedWorld pair:
  - gate: `expected { drop: false, advance: 2, …(4) } to match object { put: { generatedAt: 45 }, …(4) }`, with `- "error": "Run 2 failed", - "failSeq": 2, - "stands": true` / `+ "error": null`;
  - mounted (WorldView.test.tsx:4237): W45 is shown, then `Unable to find an element by: [data-testid="world-failure"]`. The world cleared the failure.
- Green run **46570807706** (6980db55, all three OSes, retry 0, same files): 453 passed (453) on Windows, ubuntu and macOS, 0 skipped.

**Test-only kills (ruling 3):**

| Test | File | Kills |
|---|---|---|
| pin: ownSeqBanner | replyGate.test.ts | r11-superseded-any |
| pin: ownSeqMax | replyGate.test.ts | r11-next-ownseq-max |
| pin: ownWords | replyGate.test.ts | r11-off-own-words |
| pin: ownSeqOutOfOrder | WorldView.test.tsx | w11-gate-ownseq, w11-apply-ownseq, w11-apply-ownseq-max |
| takenFollowedWorld | both | r11b-banner-taken-guard (the reverse mutant) |

- ownSeqOutOfOrder: the pane follows run 7 over W40 and re-lays out. It pushes its own run's world (seq 3), run 7's failure (4), then its own world again (5). They answer 5, 3, 4. The world at 5 supersedes the failure, and the late own answer at 3 never lowers ownSeq, so "Run 7 failed" is never said.

**Mutant set (128):**
- g-fail-banner-taken is removed. Its replacement is the reverse mutant r11b-banner-taken-guard, which restores the `s.taken === null` guard.
- g-fail-banner and r11-fail-banner-map are retargeted to the new line, with the same mutation minus the dropped guard.
- All finds were checked against 6980db55: 0 bad, 128 unique ids. The list is on wip/flakes-r11b2-mut 2186c6a6.

**Equivalents (accepted by the lead), with their arguments:**
- g-held-rehold, w-complete-settle-first, e-top and g-next-taken: as in 19.6. r10-shown-norun: as in 19.3.
- **w11-reset-ownseq** (the visit reset `ownSeqRef.current = 0`, WorldView.tsx:654, removed).
  - fetchSeqRef is written only by `take()` (WorldView.tsx:475) and never reset.
  - So every reply of the new visit has a seq above any old ownSeq. A reply of the old visit is dropped by gen/root (replyGate.ts:121) before ownSeq is read.
  - So a stale ownSeq can never exceed a live banner failure's seq.
- **w11-ownfailed-ownseq** (ownFailed's `ownSeqRef.current = fetchSeqRef.current`, WorldView.tsx:701, removed).
  - A pane follows a run only after an attach: the opening's (:757, only when there is no compile) or ownFailed's own (:702), which runs after :701.
  - Each attach `take()`s a seq, so every banner fetch is sent above that ownSeq. No banner reply can be out when ownFailed runs, so the value never decides `superseded`.
- **w11-setdoc-ownseq** (setDoc's `ownSeqRef.current = fetchSeqRef.current`, WorldView.tsx:565, removed). setDoc acts only on a design pane, and a design pane never meets the gate:
  - setDoc's only caller is useWorldAsk.ts:198, in the design branch (:188), on `isDesignKey` (:76).
  - A design's worldRoot is null (WorldView.tsx:395), so rootRef is null (:404). The push listener returns at `at === null` (:831). The opening loads worldDesignGet and returns (:663-674), with no fetch or attach.
  - Leaving the design resets ownSeqRef (:654), and a root change cancels the ask (useWorldAsk.ts:304-309).
  - The pins below rest on tests, not on reading:
    - `pin: an ask on a project folder never calls onDesign (the pane's setDoc) nor refines a design: only a design key does` (useWorldAsk.test.ts);
    - `pin: a design pane never attaches, fetches a world nor takes a push, before or after its ask's setDoc` (WorldViewSources.test.tsx).
  - Both pass in 46570807706 on all three OSes. The side note is no defect, per the ruling: no code.

**Gate set at 6980db55:**

| Run | What |
|---|---|
| 46570812044 | mutants, 128, 6 shards, wip/flakes-r11b2-mut 2186c6a6 |
| 46570815793 | coverage, Windows, whole suite, json + json-summary |
| 46570820314 | 3-OS suite |
| 46570823542 | static |
| 46570868115 | CI-1: PR #74 Tests (draft, wip/flakes-r11b2) |

Suite 46554704853 (c8e95437) was cancelled as superseded before it finished. PR #71 is closed.

**Results at 6980db55:**

| Run | Result |
|---|---|
| 46570812044 mutants | 128: killed 120, survived 8, invalid 0. The 8 survivors are exactly the ruled equivalents above. Every target is killed: r11-superseded-any, r11-next-ownseq-max, r11-off-own-words, w11-gate-ownseq, w11-apply-ownseq, w11-apply-ownseq-max, r11b-banner-taken-guard, g-fail-banner, r11-fail-banner-map. |
| 46570823542 static | green |
| 46570815793 coverage, whole suite | green: files 1157 passed / 8 skipped; tests 33261 passed / 72 skipped. But replyGate.ts has no entry: it sits outside coverage.include (R12 item 4), so changedcov failed on it, and the targeted run below is the evidence (lead's ruling). |
| 46570820314 3-OS suite | ubuntu 33190 passed / 100 skipped; macOS 33189 passed / 101 skipped; Windows 1 failed / 33260 passed / 72 skipped. The failure is compactionGate.test.ts:237, a 30 s timeout (47738 ms), which is not R11b code. It is R12 item 3. The keyMaterial and procHost flakes did not recur. |
| 46570868115 CI-1, PR #74 | 74 passed, 1 failed: e2e-lumopolis-macos world-platform.spec.ts:254 (OF-3). The lead passes it to OPENHANG as data. PR #74 is closed. |
| **46586377915** targeted coverage | Windows, retry 0, thresholds 0, json + json-summary. Files tests/renderer/world/ and tests/electron/world, with explicit includes for WorldView.tsx, WorldEmptyState.tsx, replyGate.ts, worldHost.ts, progressPace.ts and the two types files. Test Files 123 passed (123); Tests 3734 passed, 4 skipped (3738). |

`node .github/scripts/changedcov.cjs coverage-final.json eb08a2fc 6980db55 --types-only src/renderer/src/types/index.ts,src/shared/world/types.ts` on 46586377915's coverage, **exit 0**:

```
types only, no coverage entry: src/renderer/src/types/index.ts
types only, no coverage entry: src/shared/world/types.ts
files 5, checked 640, missed 0
PASS
```

The two types-only files change only declarations:
- types/index.ts imports WorldReply, and worldGet answers `IpcResponse<WorldReply | null>`;
- shared/world/types.ts adds `export type WorldFirstMap` and `export type WorldReply` with their doc comments.

`changedcov.py` (hit counts) on `git diff -U0 eb08a2fc 6980db55 -- src`, exit 0:

| File | Changed lines | Covered (stmts / branches / fns) | Min hits |
|---|---|---|---|
| progressPace.ts | 3 | 3/3, 2/2, 2/2 | 5 |
| worldHost.ts | 14 | 7/7, 12/12, 3/3 | 2 |
| WorldEmptyState.tsx | 4 | 1/1, 7/7, 1/1 | 47 |
| WorldView.tsx | 224 | 171/171, 139/139, 33/33 | 1 |
| replyGate.ts | 283 | 121/121, 169/169, 16/16 | 1 |

The two types files have no coverage data, as expected. Outside src the round changes only tests (`git diff --stat`), so no changed scripts line needs hit counts.

**R11b closes green at 6980db55.**

## 21. Round 12 (FLAKES R12)

Branches:
- t10/flakes-r12 = 2adb916b882d84792caa990b5f8d56f0afd7d15b (items 1 and 2).
- t10/flakes-r12-item3 = f1cca80ff90e66412ae2c9ba6c37ea23435bd4ee.
- Item 4 = 9594d21483894cc63c2f9a269790a088aaf58166; t10/flakes-r12-item4 now = c6a55a15d04af134fdbc78b8be2580c562d4e9c7, which adds item 4a.
- t10/flakes-r12-of1 = 92711f5e1a40091c8dfede4c1809b27478d49ea3 (items 4, OF-1 and OF-1b; merge-base with main 2350c23d).

Three heads, each gated at its own SHA (lead ruling (a)):
- items 1-2: t10/flakes-r12 = c3c7427244453b04552840adf5ef454a7834ffdb (on 2adb916b; merge-base with main 4ce12a1e). Test-only.
- item 3: t10/flakes-r12-item3 = f1cca80f (accepted).
- items 4, OF-1, OF-1b: t10/flakes-r12-of1 = 92711f5e1a40091c8dfede4c1809b27478d49ea3.

At landing each branch is rebased onto main as it is then. Its gates carry over only if `git diff --stat <gated head> <rebased head>`, over that branch's files and the files its tests import, is empty, quoted; otherwise the affected gates re-run. CI-1 runs per landing.

The pin's base pass (items 1-2): `git diff --stat 4ce12a1e c3c74272 -- src/main/keyMaterial.ts` is empty, as are the same against origin/main 5ba438f8 and 92711f5e, so the green at c3c74272 is its base pass (accepted).

Every gate below has finished; none is pending (2026-12-01).

### 21.1 Items 1 and 2: keyMaterial and procHost

| Run | What | Result |
|---|---|---|
| 46592290113 | keyMaterial red at base | 1 failed / 283 passed: "expected +0 to be 1261" |
| 46592293868 | procHost torn write (sabotage) | 5 failed / 9 passed: "expected 0 to be greater than <ms>" |
| 46592297440 | procHost atomic write | 14/14 passed |
| 46592301034 | procHost maxBuffer soak x50 at b1897e20, ubuntu, --retry=0 | 1 file, 59/59 passed |
| 46592305005 | green at 2adb916b, both files, --retry=0 | ubuntu 296 passed; macOS 296 passed; Windows 294 passed / 2 skipped (win32-gated SIGTERM) |

changedcov does not apply to 2adb916b: tests only, no src line (keyMaterial.test.ts and procHost.process.test.ts). The shared checker fails on nothing checked by design, so a run over it could only fail (accepted). An earlier draft of this section called items 1-2 mutants and changedcov pending; neither had been dispatched, and the mutants were first dispatched as 46648619870 below.
- procHost's red/green is the sabotage pair above: torn write 46592293868 red, atomic write 46592297440 green, same 5 copies (accepted).
- keyMaterial's pins are checked by mutants on detectorStart (keyMaterial.ts), on wip/flakes-r12-items12-mut = 996a6a6a8f2290624d4158d906e7e4bf17a53483, run 46648619870 (ee6f03f7 runner): kty reach 4096 to 4095, kty ignored, the BEGIN search end from + 64 to from + 63, the BEGIN start p - 64 to p - 63, and one equivalent control (`Math.max(0, k - 4096, 0)`, expect survive). The items 1-2 pins are gated on it. Result (checked out 996a6a6): {"total":15,"killed":9,"survived":6,"invalid":0,"unexpected":3}. kty-reach-short, kty-ignored and begin-start-late were killed on 3 OSes; the control survived as expected; km-begin-search-short survived on 3 OSes, which is the 3 unexpected.
- Why: the search finds a PRIVATE KEY starting in [floor, from + 64). The edge test's string is at from + 64, just outside, so it kills a search one too long, not one too short. The code tells the two apart, so it is not equivalent.
- The pin, test-only, on t10/flakes-r12 = c3c7427244453b04552840adf5ef454a7834ffdb: "pin: a PRIVATE KEY that starts at the last place the search looks, the cut + 63, ...". The edge text with one dot fewer puts the string at from + 63; being the last one found, it wins, and the start is from - 1 (lookback 1 and 0). Under the mutant the start is the BEGIN line's earlier reach.
- Landing of items 1-2 (lead ruling, R12): the 61 Lumopolis commits under t10/flakes-r12 (4ce12a1e..6980db55) never land with it. At landing the two test-file changes go on origin/main as one commit; its `git diff --stat` must match c3c74272's own, `git diff --stat 6980db55 c3c74272` = keyMaterial.test.ts 97 +++--, procHost.process.test.ts 11 +++-, 2 files, 99 insertions(+), 9 deletions(-). Static (main's 444, 0 new) and CI-1 run at the landing SHA. Unit and mutant results carry only by an empty `git diff` over the two files and their imports (src/main/keyMaterial.ts, procClient.ts, procHost.ts, processTree.ts, gitSafety.ts, hostPriority.ts, tests/electron/fixtures/costShapes.ts, freshKeys.ts). Preview at origin/main 5ba438f8: the Lumopolis commits do not touch the two files (`git diff --stat 4ce12a1e 6980db55` over them is empty), main has not moved them since 4ce12a1e, and `git diff --stat c3c74272 5ba438f8` over the imports is empty.
- At c3c74272: green 46662068492 (keyMaterial.test.ts, 3 OSes, --retry=0) clean: every job "HEAD is now at c3c7427", ARGS --retry=0, the new pin passes, and macOS, Windows, Linux each "Test Files 1 passed (1)", "Tests 287 passed (287)", 0 skipped; static 46662073881 green, both jobs "HEAD is now at c3c7427", "✖ 448 problems (0 errors, 448 warnings)"; multiset diff vs its parent 6980db55 (static 46570823542, green, "HEAD is now at 6980db5", 448 warnings): base 448, head 448, 0 new, 0 gone. The 448 vs main's 444 are the 61 Lumopolis commits t10/flakes-r12 sits on (4 in WorldView.tsx and worldClient.test.ts, both untouched by items 1-2, whose own diff 6980db55..c3c74272 is keyMaterial.test.ts and procHost.process.test.ts only); all five mutants re-run on wip/flakes-r12-items12-mut2 = 3c262c6c91d64bae0fa344c66cbc7c42442dae38 (c3c74272 + the JSON only: `.mut/flakes-r12-items12-mutants.json | 58 +++`) as 46677790986, os=all, ee6f03f7 runner: every job "HEAD is now at 3c262c6"; km-begin-search-short killed on macOS, Linux and Windows (shard 2/6 each), km-control-equivalent survived on each as expected, summary `{"total":15,"killed":12,"survived":3,"invalid":0,"unexpected":0}` (the 3 survivors are the control, expect survive); clean green at the same code: 46662068492 at c3c74272, and `git diff --stat c3c74272 3c262c6c` is the JSON only (the test file changed, so the 996a6a6 kills do not carry).

### 21.2 Item 3: the compactionGate timeout

**The original failure.** Run 46570820314, Windows (the R11b 3-OS suite):
- Test: "the gate weighs dead ADDS, not just dead lines > still declines the ordinary churn of a healthy store", compactionGate.test.ts:237.
- Error: "Test timed out in 30000ms", after 47738 ms.
- Its siblings in that run took 3554, 2358, 1259, 1630, 2639 and 5020 ms.

**The cause.** Every seed write was kind 'fact', and the product fsyncs each decision, fact and result line (F26, FSYNC_KINDS, swarmMemory.ts:1659). An instrumented run (46592308480, Windows, file alone, 12/12 passed) put fsync at 91-98% of each slow test's wall time.

| Test | Wall time (ms) | fsync calls | fsync total (ms) | Worst single fsync (ms) |
|---|---|---|---|---|
| declines mostly-live | 1847 | 250 | 1757 | 94.7 |
| estimate NO | 3545 | 250 | 3457 | 418.5 |
| reinforce YES | 992 | 101 | 900 | 86.3 |
| LOSSLESS | 1160 | 141 | 1054 | 116.6 |
| force | 2301 | 251 | 2204 | 264.4 |
| quarter dead | 3682 | 321 | 3564 | 362.7 |
| declines churn | 4025 | 290 | 3921 | 384.7 |

In the full-suite diag run 46592312448, the same seven tests took 903 to 1902 ms.

**The fix** (the lead's ruling):
- The product does not change, and no timeout changes.
- The seven tests that seed 100 or more entries write them as 'note'. The gate counts lines and add-ids, never kinds.
- Deletes are still fsync'd, as in the product.
- A new test covers the durable path: "compaction keeps every decision, fact and result byte for byte".
  - It writes 21 durable entries and asserts exactly 21 fsyncs.
  - It adds 10 notes and 250 reinforce lines, and asserts they add no fsync.
  - It asserts the gate says YES.
  - It asserts each durable shard line is byte-identical after compaction.
  - It asserts a restart reads all 21 back.

**Mutants** (.mut/flakes-r12-item3-mutants.json on wip/flakes-r12-item3-mut, 9524fcf2): 13 mutants, each tied to its killing test.
- gate ignored, killed by declines mostly-live.
- estimate inverted, killed by estimate NO.
- dead-line trigger off, killed by reinforce YES.
- estimate always NO, and compaction drops notes, killed by LOSSLESS.
- force ignored, killed by force.
- DEAD_ADD set to 0.35, killed by quarter dead.
- DEAD_ADD set to 0.05, killed by declines churn.
- The durable test kills five: estimate always NO, FSYNC_KINDS empty, FSYNC_KINDS plus note, compaction drops decisions, and compaction rewrites bytes. The last stays valid JSON, so only the byte check sees it.

Gates (item 3 is accepted):

| Run | What | Result |
|---|---|---|
| 46607342047 | 3 OSes at f1cca80f | 13/13 passed on each OS |
| 46607346289 | Windows soak x30, --retry=0 | 390/390 passed |
| 46607350864 | the mutants | 13/13 killed, 0 survived, 0 invalid |
| 46607354789 | full suite with coverage | 99.67 / 99.36 / 99.05 / 98.72 (as accepted) |

**Product note** (the lead's question, answered read-only; nothing changed). appendShardLine's fsyncSync runs in the memory host utilityProcess by default:
- index.ts:5402-5403 wires the spawner, and startMemoryHost runs with no inProcess option.
- memoryClient.ts:1291 calls utilityProcess.fork.

It runs on the Electron main thread only in the 'inproc' fallback:
- memoryClient.ts:444-458 falls back after the host fails, when the store is 256 MB or less (memoryFallbackGuard.ts:29).
- memoryClient.ts:794 inprocCall then runs the write directly.

In that state, a slow disk would stall the UI on every durable write and every delete. The lead may open this as its own item.

### 21.3 Item 4: coverage.include, dead code, and the .cjs count proof

Commits on t10/flakes-r12-item4:
- 8a606ac3 deletes the autocomplete chain: completionEngine, inputParser, specLoader, useCompletionDropdown, their tests and the store flag. The message carries the git grep proof.
- 21bade76 deletes the src/App.tsx and src/main.tsx scaffold (from PR #79).
- 9594d214 sets coverage.include to `['src/**/*.ts', 'src/**/*.tsx']`. The thresholds are unchanged.

| Run | What | Result |
|---|---|---|
| 46590708589 | PR #79 CI-1 at 30a51431 (scaffold) | 29/29 jobs green. Windows 1147 files / 32831 tests passed. PR closed |
| 46600272580 | static at 9594d214 | lint 0 errors / 444 warnings; typecheck node, web and test clean |
| 46504101242 | main Tests static at 765e384f (parent of the [skip ci] merge base 2350c23d) | lint 0 errors / 444 warnings |
| 46600286228 | PR #80 CI-1 at 9594d214 | 28/28 jobs green. ubuntu 1140 files / 32733 tests; macOS 1140 / 32732; Windows 1143 / 32804. Windows coverage, all of src: statements 98.82, branches 98.19, functions 98.26, lines 99.19. PR closed |
| 46600264659 | coverage gate, Windows, at 9594d214 | success: 32804 passed / 72 skipped; 98.82 / 98.19 / 98.27 / 99.19 (stmts / branches / funcs / lines) |
| 46600268786 | 3-OS suite at 9594d214 | failure on ubuntu only: 1 failed / 32732 passed / 100 skipped (primerOrderStore ENOTEMPTY, the race OF-1 fixes, §21.5). macOS 32732 passed / 101 skipped; Windows 32804 passed / 72 skipped |

**Lint check.** I parsed both stylish logs into (file, rule, message) entries. The multiset difference is 0 new and 0 gone, so item 4 adds no warnings.

**The .cjs known-count proof (ruling 2a).** Run 46599712988 at 05b33587 (wip, never lands), on ubuntu, macOS and Windows, --retry=0. 4 files and 4 tests passed on each OS.

Each probe file has:
- hit(n), with an `n < 0` arm that never runs;
- unused(), never called;
- 5 statements.

The counts below come from coverage-final.json (f, b and s). They are identical on all three OSes:

| Case | How it is loaded | Calls | f.hit | f.unused | branch [n<0, else] | statements |
|---|---|---|---|---|---|---|
| A | createRequire only | 7 | 7 | 0 | [0, 7] | [7, 0, 7, 0, 1], 3 of 5 hit |
| B | Vite import() only | 5 | 5 | 0 | [0, 5] | [5, 0, 5, 0, 1], 3 of 5 hit |
| C | Vite import() x4 plus createRequire x3, same file | 7 | **4** | 0 | [0, 4] | [4, 0, 4, 0, 1] |
| D | createRequire under the file:// _compile wrapper | 7 | 7 | 0 | [0, 7] | [7, 0, 7, 0, 1] |

Findings:
- A, B and D count exactly. The uncalled function and the dead branch read 0.
- So V8 already reports a createRequire'd .cjs file exactly, and the wrapper (D) gains nothing. Per the provisional ruling, mechanism (a) can be dropped.
- C is the defect HOLD-C found. The test logged "[cjs-probe] C same instance: false" on all three OSes: the Vite import and createRequire load two separate instances.
- Coverage keeps only the Vite instance's 4 hits. The 3 calls through createRequire are lost silently, so the merged count is 4, not 7.

**Consequence**, ruled by the lead: HOLD-C loads stdioAdapterInProcess through createRequire only, and adds a static guard against loading one .cjs both ways.

changedcov: item 4 is measured with OF-1 and OF-1b at the final head, over the real fork point 2350c23d (§21.7). The include catches src/renderer/src/components/World/worldNotes.ts: its entry is in the coverage JSON, 36/36 statements. The .cjs half of COVINC (binPath.cjs, dataDir.cjs, secretRules.cjs, stdio-adapter.cjs, the native-require offset) is not FLAKES's.

### 21.4 Item 4a: coverage.include anchored to the repo root src

| Run | What | Result |
|---|---|---|
| 46627317952 | red at ba19f65d | 1 test in coverageInclude failed on 3 OSes: "expected true to be false" |
| 46627322945 | green | 3/3 on each OS |
| 46627339965 | static | green |
| 46627333801 | coverage | 32807 passed / 72 skipped; 98.96 / 98.36 / 98.37 / 99.31 |
| 46627328241 | mutants, first batch | {"total":4,"killed":3,"survived":1,"invalid":0}: i4a-tsx-dropped survived |
| 46644655345 | mutants re-run on wip/flakes-r12-item4a-mut2 = f0c99d1ad32cf3e575cec8707f71377d745b22ea (checked out f0c99d1; old runner 2350c23d) | {"total":4,"killed":4,"survived":0,"invalid":0} |

i4a-tsx-dropped survived because it was aimed at the isIncluded test alone, and picomatch's `{contains: true}` lets `**/*.ts` match a `.tsx` path. The tinyglobby pin (anchored against bare glob) kills it. The re-run aims all four mutants at the whole describe, "coverage.include: the repo root src only", with no test change (accepted).

### 21.5 OF-1: a store reset waits for its thread-pool writes

**The failure.** 46600268786, ubuntu, 9594d214, primerOrderStore.test.ts:61:6 in afterEach:
```
59|   _resetForTests()
60|   resetMemoryCorrections()
61|   fs.rmSync(tmp, { recursive: true, force: true })
Error: ENOTEMPTY: directory not empty, rmdir '/tmp/primer-order-jAt2Nq'
```
The failing test makes two writes just before that teardown. At :132, `correctMemory({ ... kind: 'demote' ... })` appends memory-corrections.jsonl through offMainFiles. At :133, a durable `memoryWrite({ ... kind: 'decision' ... })` appends memory-audit.jsonl through offMainFiles. Both resets returned void without waiting for those thread-pool appends, so the rm raced them. primerSameNameStore and claudeNotesShare are the same family.

**The fix** (fe293feb; lines at 72f98392):
- src/main/offMainFiles.ts:129-140: `idleUnder(dir)` waits for every queued or in-flight chain on a path inside dir. A writeSoon there is written now, not dropped.
- src/main/memoryCorrectionStore.ts:125-129: `resetMemoryCorrections(): Promise<void>` returns `offMainFiles.idleUnder(join(was, 'memory-corrections.jsonl'))`.
- src/main/swarmMemory.ts:997: `_resetForTests()` returns `offMainFiles.idleUnder(was)`: the data folder, so the audit log.
- Tests (2b31a90b): the seven store-test teardowns that rm a temp folder now await both resets (primerOrderStore.test.ts:59-60 among them). No retries, maxRetries or sleeps.

**Red and green.** storeResetWaits.test.ts holds the same two appends: a demote correction at :72 and a decision write at :90. Each test holds its append mid-flight, resets, and requires the reset to stay pending until the write lands, then removes the folder.

| Run | What | Result |
|---|---|---|
| 46626193946 | red at 2b31a90b | failed on 3 OSes, 6 tests: storeResetWaits :75 and :93 `expect(await settled(closing)).toBe(false)` "expected true to be false" (both resets settled at once); 4 offMainFiles idleUnder tests "q.idleUnder is not a function" |
| 46626199106 | green at fe293feb, --retry=0 | 10 files, 178/178 on each OS: storeResetWaits, offMainFiles, memoryCorrection, primerOrderStore, primerSameNameStore, primerCrowdStore, primerLaneStore, claudeNotesShare, claudeNotesStore, mnemeReflexStore |
| 46626204032 | mutants | {"total":10,"killed":10,"survived":0,"invalid":0} |

Caveat: the red ran storeResetWaits and offMainFiles only. primerOrderStore's own race is intermittent (one failure in the 3-OS suite at 9594d214) and was not re-run at base. The deterministic red is storeResetWaits, which holds the same two appends; primerOrderStore is in the green set. The lead accepted this as the red/green for the exact race.

### 21.6 OF-1b: a quit waits for the memory host to drain

The host's `drain` message waits for its running calls, then offMainFiles.idle(), then answers drained. The client's drainThenKill kills on drained, on exit or after MEMORY_HOST_DRAIN_MS. will-quit holds the quit with a single preventDefault and quits again once the host is down.

**The bound** (ruled): MEMORY_HOST_DRAIN_MS = 2000. The floor is at least 2x the worst measured drain. The ceiling is at most 2.5 s, half the NSIS wait: on an update the installer waits up to 10 x 500 ms = 5 s for Termpolis.exe before its first taskkill (build/installer.nsh:96-108).

Drain of 200 held writes ('measure: 200 writes...' in memoryHostDrain.test.ts):

| Run | linux x64 | win32 x64 | darwin arm64 |
|---|---|---|---|
| 46629456667 (d5256c20) | 19.2 ms | 33.5 ms | 57.9 ms |
| 46643945320 (0e2b4a90) | 10.1 ms | **80.4 ms** | 31.6 ms |

The worst is 80.4 ms (win32), so 2x is 161 ms, under 2000. The comment beside the constant says this; 72f98392 corrected it, comment only (`git diff 0e2b4a90 72f98392`: memoryClient.ts, 2 lines out, 3 in). No mutant's find text touches that comment.

| Run | What | Result |
|---|---|---|
| 46628643623 | red at 10c3165f | 3 failed / 132 passed on each OS; memoryHostDrain.test.ts:134:34 `expect(await settled(going)).toBe(false)` "expected true to be false" |
| 46629456667 | green at d5256c20 | 572/572 on each OS |
| 46630614588 | macOS-order test at fe293feb | 1 failed / 132 skipped: mainIpcRemaining.test.ts:2106 `expect(first.preventDefault).toHaveBeenCalledTimes(1)` |
| 46630620024 | macOS-order test at d1a5201d | 1 passed / 133 skipped on 3 OSes |
| 46643977075 | mutants on wip/flakes-r12-of1b-mut2 = f69cdf701bae3a6a6ea4c6b16582dc398da395c1 (8 OF-1b mutants and 2 aimed at the macOS-order test; checked out f69cdf7, old runner 2350c23d) | {"total":30,"killed":30,"survived":0,"invalid":0}: 10 mutants x 3 OSes, all 10 ids killed. Clean green at the same code: 46643945320 (0e2b4a9; f69cdf70 = 0e2b4a90 + the JSON only), 603/603 on each OS. Does not carry to 92711f5e: `git diff --stat f69cdf70 92711f5e` over the 3 mutated src files and 2 test files shows memoryClient.ts (5 +++--, the comment) and memoryHostDrain.test.ts (2 +-) |
| 46677167698 | the same 10 mutants on wip/flakes-r12-of1b-mut3 = 7d13dfaf9746c2ca0d5d984a4a8829929b0c2c41 (92711f5e + the JSON), os=all, ee6f03f7 runner, dispatched after green 46660730964 was clean | every job "HEAD is now at 7d13dfa"; every shard on macOS, Linux and Windows "survived 0, invalid 0"; summary `{"total":30,"killed":30,"survived":0,"invalid":0,"unexpected":0}`; clean green at the same code: green9 46660730964 at 92711f5e, and 7d13dfaf is 92711f5e + `.mut/flakes-r12-of1b-mutants.json` only |

The macOS-order test, "holds the quit for the memory host when the windows closed before before-quit, whoever called app.quit", closes the windows on darwin first (no stop, no quit), then fires before-quit (one stopMemoryHost) and will-quit (one preventDefault, no app.quit until the stop resolves, then one).

### 21.7 The final head: 92711f5e

72f98392 changed only a comment over 0e2b4a90. 92711f5e changes only three test lines over 72f98392 (below). The src is identical across all three, so the src gates at 0e2b4a90 carry over.

| Run | What | Result |
|---|---|---|
| 46643945320 | green at 0e2b4a90, 9 files, 3 OSes | 603/603 on each OS |
| 46643950490 | suite, ubuntu | 1142 files passed / 11 skipped; 32752 passed / 100 skipped |
| 46643955761 | coverage, Windows | 1145 files / 8 skipped; 32823 passed / 72 skipped; 98.82 / 98.2 / 98.26 / 99.19 |
| 46643962455 | static at 0e2b4a90 | green |
| 46648178845 | static at 72f98392 (checked out 72f9839) | green, but 448 warnings against 444 at 9594d214 (46600272580) |
| 46650791874 | green at 92711f5e, the three touched files | cancelled: superseded by 46660730964 |
| 46660730964 | green at 92711f5e, the 9 files of 46643945320, 3 OSes, --retry=0 | every job "HEAD is now at 92711f5"; FILES memoryHostDrain, mainIpcRemaining, memoryHost, memoryClientBranches, memoryClientFallback, memoryPlannerProxy, mainProcess, offMainFiles, storeResetWaits; ARGS --retry=0; macOS, Windows, Linux each "Test Files 9 passed (9)", "Tests 603 passed (603)", 0 skipped |
| 46650797063 | static at 92711f5e (checked out 92711f5) | green: "✖ 444 problems (0 errors, 444 warnings)"; multiset diff against 46600272580: 0 new, 0 gone |
| 46650930556 | coverage at 92711f5e, Windows (checked out 92711f5) | Test Files 1145 passed / 8 skipped; Tests 32823 passed / 72 skipped; 98.82 / 98.2 / 98.27 / 99.19. changedcov (shared checker, identical to origin/main 5ba438f8) over 2350c23d..92711f5e: "files 6, checked 124, missed 0", "PASS", exit=0 |
| 46650802309 | OF-1 outside-the-folder mutants (parent, other-root, prefix) on wip/flakes-r12-of1-outside-mut = 3c8d5b56e97ce45d09739cb399fa0552a0cde513 (= 92711f5e + the JSON only: `git diff --stat 92711f5e 3c8d5b56` is `.mut/flakes-r12-of1-outside-mutants.json | 35 +++`), ee6f03f7 runner; every run job "HEAD is now at 3c8d5b5" | `{"total":9,"killed":7,"survived":2,"invalid":0,"unexpected":2}`, summary job red. parent and prefix killed on all 3 OSes. other-root killed on Windows, survived on Linux and macOS. On POSIX `relative(dir, p)` never returns an absolute path (posix: /elsewhere/y.log gives ../../../elsewhere/y.log, isAbsolute false), so a path outside the folder always starts `..` there and `&& !isAbsolute(rel)` cannot change `under`: the code cannot tell the mutant apart on POSIX. On win32 the other-root path gives rel `Z:\elsewhere\y.log`: its first segment is `Z:`, not `..`, and only `!isAbsolute(rel)` makes `under` false, which is the kill. The other-root gate is therefore the Windows kill; it counts once green9 46660730964 is clean on Windows at 92711f5e. Lead ruling (R12): other-root is equivalent on POSIX because posix.relative never returns an absolute path, so the clause is win32-only and the Windows kill counts; a Windows-only rerun of the 3 mutants after green9 gives the clean summary: 46677161270, os=windows-latest, every run job "HEAD is now at 3c8d5b5" (code; the second checkout, "HEAD is now at 5ba438f", is the runner from main), shards 0-2 each "killed 1, survived 0, invalid 0", summary `{"total":3,"killed":3,"survived":0,"invalid":0,"unexpected":0}`; its clean green at the same code is green9 46660730964 on Windows, which checked out 92711f5e1a40091c8dfede4c1809b27478d49ea3 in every job ("git checkout --progress --force 92711f5e1a40...", "HEAD is now at 92711f5"); `git diff --stat 92711f5e 3c8d5b56 -- src/main/offMainFiles.ts tests/electron/offMainFiles.test.ts` is empty (0 bytes of diff), and those two files import only each other and Node builtins (fs, path, os, vitest). Lead: accepted, 3/3 killed. |

changedcov, the shared .github/scripts/changedcov.cjs (byte-identical to main ee6f03f7), on 46643955761's coverage-final.json, over 2350c23d..0e2b4a90: "files 6, checked 124, missed 0", "PASS", exit 0.

**The lint fix (92711f5e).** The (file, rule, message) multiset difference between 46600272580 and 46648178845 was 4 new, 0 gone, all in this round's tests:
- memoryHostDrain.test.ts:87 and storeResetWaits.test.ts:30, prefer-const (`releases` is never reassigned).
- offMainFiles.test.ts:458, no-useless-escape x2. `'Z:\elsewhere\y.log'` read as `'Z:elsewherey.log'`, a drive-relative name, not the other-root path the test names. It is now `'Z:\\elsewhere\\y.log'` in the source, the absolute path `Z:\elsewhere\y.log`.
- The src branch each form takes in idleUnder's `under` (offMainFiles.ts:130-133), from Node's path.win32 (v24, scratchpad/flakes/winrel.js, dir `C:\Users\runner\tmp\root\store`):
  - `Z:elsewherey.log`: relative gives `Z:\elsewherey.log` (another root, so the resolved target itself); first segment is not `..` (true), isAbsolute(rel) true, under false.
  - `Z:\elsewhere\y.log`: relative gives `Z:\elsewhere\y.log`; first segment is not `..` (true), isAbsolute(rel) true, under false.
  - Same branch, both operands of the `&&` evaluated, so the old test did exercise the other-root (isAbsolute) branch it names. Coverage and changedcov are re-run at 92711f5e anyway (ruled): the code only takes that path on win32 (`process.platform === 'win32'` picks the Z: form; elsewhere it is `/elsewhere/y.log`, unchanged), so Windows only.
- The three OF-1 mutants on that test are re-run at the new head.
- Carries to 92711f5e (ruled): the suite 46643950490, because only these 3 test files changed and green9 46660730964 re-runs them on 3 OSes with --retry=0 (46650791874 was cancelled, superseded by it). Coverage and changedcov do not carry.
