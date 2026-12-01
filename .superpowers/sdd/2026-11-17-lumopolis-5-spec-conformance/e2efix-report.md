# e2efix report: world-platform test 9, world-responsive tests 2-4, world-platform test 10

Worktree `C:\Users\DavidEngelhart\repos\termpolis-e2efix` (branch t20/e2efix), based on main 0abe6cab. Runs were on david-linux through linked_machines (gemini), one job at a time, `xvfb-run -a npx playwright test ... --retries=0`, from a clone of `refs/batch/e2efix` in /tmp/e2efix-cgRo.

## Commits (on 0abe6cab, in order)

| Commit | What |
|---|---|
| 3ad304b0 | e2e: Esc closes the New Terminal dialog (AddTerminalModal); world-platform test 8 checks the dialog is gone after Esc |
| 047b0a02 | e2e: global setup stops only an app this checkout left behind (`pkill -f <checkout>/out/main/index.js`), not every Electron on the machine; stress-test and memory-leak drop their `taskkill /IM electron.exe` |
| 7e5213c7 | e2e: layoutAudit's steady wait counts a sample only after two drawn frames (waits up to 5 s for them; a frameless sample never matches) |

The temporary DIAG commits (faa69ff3, bc006493, 8f7ead64) were dropped. They were only ever pushed to the hidden ref, which now points at 7e5213c7.

**Status: done. 3/3 clean on david-linux** (h1, h2, h3: 14/14 each, `--retries=0`, at 7e5213c7, no other Playwright run on the box during any of them). `refs/batch/e2efix` has been deleted.

## 1. world-platform test 9 "Design something new": a modal overlay took the click

**Which dialog.** The New Terminal dialog (`AddTerminalModal`, the sidebar's `fixed inset-0` overlay). Test 8 walks the shells the dialog offers. On a box without zsh (david-linux has none; CI installs it) the zsh branch presses Escape to leave the dialog and `continue`s. The dialog had no Escape handling at all, so it stayed open and its overlay intercepted test 9's click on Design something new.

**Product or test.** Both. The product bug: every other dialog in the app closes on Esc; this one did not. The test gap: test 8 assumed Esc worked and never checked, so the failure surfaced one test later.

**Fix (3ad304b0).**
- `src/renderer/src/components/Sidebar/AddTerminalModal.tsx`: a window keydown listener calls `onCancel` on Escape (on the window, so it works before anything in the dialog has focus) and is removed on unmount. No wording changed.
- `tests/components/AddTerminalModal.test.tsx`: new test "calls onCancel on Escape, before anything in it has focus, and stops listening once closed". 27/27 pass, AddTerminalModal.tsx at 100% coverage (run with `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER`, Git cmd on PATH).
- `e2e/world-platform.spec.ts` test 8: after Escape, `await expect(dialog).toHaveCount(0)`.

## 2. world-responsive test 2: "Target page, context or browser has been closed"

**Root cause.** `e2e/global-setup.ts` ran `pkill -f electron` (Linux/macOS) and `taskkill /f /im electron.exe` (Windows) at the start of every Playwright run. Any second Playwright run started on the same machine, from any checkout or worktree, killed the first run's app mid-test. world-responsive test 2 is the longest test (about 7 minutes), so on the shared Linux box, where other agents start runs, it was the one that died. CI runs one Playwright process per runner, so the message never appears in CI logs.

**Evidence.**
- Batch 1 timestamps: b1-e2e-C failed at 00:53:38, as b1-wp1 started (about 00:54:09 including its build); the baseline run failed at 01:04:11, four seconds after b1-ffrun started at 01:04:07.
- Deliberate repro before the fix (faa69ff3): world-responsive started 01:45:26; a second run (e2e/app.spec.ts, other worktree /tmp/e2efix-second) started 01:47:56; test 2 failed 1.4 min in with `page.evaluate: Target page, context or browser has been closed`. The app's own log at that moment: `[shutdown] terminals exiting… quit (exit code 0)` at 120.3 s, a clean quit on the signal, not a crash. The second run passed.
- Same repro after the fix (047b0a02): first run 01:50:40, second run 01:53:10 (passed 01:54:17); world-responsive test 1 passed (35.6 s) and test 2 passed (6.7 m).

**Fix (047b0a02).** Global setup now runs `execFileSync('pkill', ['-f', <regex-escaped absolute path of this checkout's out/main/index.js>])` on Linux/macOS (no shell, so the pkill pattern is not in a shell's own command line), which matches only an app this checkout left behind. On Windows nothing is killed: matching by arguments would need enumerating every process command line, which this suite does not do. Leftovers are harmless: each spec launches with its own `--user-data-dir` (its own single-instance lock) and the app's ports fall back to free ones. `e2e/stress-test.spec.ts` and `e2e/memory-leak.spec.ts` dropped their own `taskkill /IM electron.exe` + 2 s sleep for the same reason. No timeout was raised.

## 3. world-responsive tests 3-4 and world-platform test 10 (never ran before)

- **world-responsive test 4** (Build it dialog at every size): passed every time it ran.
- **world-platform test 10**: see the 3/3 results.
- **world-responsive test 3** (answer with the locked / empty memory note at 768x1024 and 5120x2880): flaky. It passed in the isolated faa69ff3 run and in DIAG run d1, and failed once (the 047b0a02 repro run) with the soft audit error "answer with the empty note at 5120x2880 pane default (1952px)": 98 problems, every `.lw-district` label at the pane's top-left corner (3168,178) with no transform, overlapping each other and under the card, the world card (3190,199 to 3784,2662) over the answer (y 2483 and down), and a link label under the ask slot.

**Root cause (test helper).** `layoutAudit.ts`'s `layoutSignature`, which `steady()` samples, waited for two `requestAnimationFrame`s but gave up after 1 s and sampled anyway. An answer reveal applies `fog []`, which calls `redraw()`: every map label is rebuilt and sits at the label layer's origin until the next animate frame runs `labelRenderer.render`. The answer's actions then open a card, whose height cap against the answer comes from ResizeObserver measurements, which are also delivered only in a rendering step. In the 5120x2880 window drawn by SwiftShader, two frames can be more than a second apart, so `steady()` could take its four matching samples with no frame drawn between them, call the pane settled, and the audit then saw the pre-frame state. Both symptoms (labels never positioned, card never re-capped) are exactly what a page with no rendering step since the change looks like. They are not a product defect: one frame later the labels are placed and the card is capped.

**Fix (7e5213c7).** `layoutSignature` waits up to 5 s for the two frames, and a sample whose frames did not come returns `no frame <time>`, which never equals another sample, so `steady()` keeps waiting until the page really draws (the steady log records `no frame`). `steady()` is still bounded by its own timeout and `settleBudget`, so a page that never draws fails its settle softly instead of passing.

**How firm this is.** The mechanism comes from reading the code and from the failure's own audit dump. It is not yet confirmed by measurement. DIAG run d1 (bc006493, re-audits 2/5/10 s after a failing audit) and run d2 (`-g "memory is locked" --repeat-each=5`) passed every time they reported, so no failure was caught under instrumentation. A DIAG commit that logs the longest frame gap during each steady wait (8f7ead64, now dropped) was pushed but never ran, because david-linux went offline at about 02:40 and stayed offline for more than an hour. 7e5213c7 is type-checked (tsc exit 0) but has not run on Linux yet.

## 3/3 results on Linux (world-platform all 10 + world-responsive all 4, fixes only, no DIAG)

**3/3 clean (h1-h3), at 7e5213c7 (fixes only, no DIAG), `--retries=0`, one after another.** Before each run the guard script waited until it had seen no batch 2 process for 60 s (any process under `/home/david/repos/termpolis/node_modules`, or a `/tmp/b2-*.sh` script). During each run it checked every 2 s and logged anything it saw to `/tmp/e2efix-cgRo/others-hN.log`. All three logs hold only their start and end lines.

| Run | Window (box time) | Overlap log | world-platform 1-10 | world-responsive 1 | 2 | 3 | 4 | Total |
|---|---|---|---|---|---|---|---|---|
| h1 | 03:39:42 to 03:52:03 | empty | 10/10 pass | pass (35.4 s) | pass (6.6 m) | pass (1.8 m) | pass (48.8 s) | 14 passed (11.7 m) |
| h2 | 03:53:03 to 04:05:22 | empty | 10/10 pass | pass (35.7 s) | pass (6.5 m) | pass (1.9 m) | pass (47.6 s) | 14 passed (11.7 m) |
| h3 | 04:06:23 to 04:19:03 | empty | 10/10 pass | pass (35.5 s) | pass (6.8 m) | pass (1.8 m) | pass (51.3 s) | 14 passed (12.1 m) |

In every run world-platform test 9 (Design something new) and test 10 (no console errors over the whole run) passed.

### Runs that do not count: they overlapped the batch 2 checkout

The batch 2 landing agent's checkout `/home/david/repos/termpolis` (3e8079c0, `refs/batch/b2`) is on main from before 047b0a02. Its `e2e/global-setup.ts` line 23 still runs `pkill -f electron`, so every Playwright run it starts kills every Electron on the box, ours included. It ran its specs back to back from 02:49 to 03:37 (`/tmp/b2-*.log`, then `/tmp/b2-grep.sh` started 03:13:15 and logged `GREP DONE 03:37:20`). Six of our runs overlapped it, and each one died with `Target page, context or browser has been closed` within seconds of a b2 spec starting:

| Run | Window | Result | b2 spec that started at that moment |
|---|---|---|---|
| r1 | 02:45:39 to 02:59:54 | world-responsive 3 Target closed, 4 not run (12 passed) | b2 proc runs (b2-proc.log ends 02:59:52) |
| r2 | 03:00:35 to 03:04:07 | world-responsive 2 Target closed in openWorld at 3.8 s (11 passed) | b2 world-platform (log ends 03:04:05) / world-view |
| r3 | 03:04:48 to about 03:15 | world-responsive 2 Target closed (11 passed) | b2 world-visual (out/ built 03:05:41, electron 03:06:09) |
| g1 | about 03:15:59 to 03:29:30 | world-responsive 3 Target closed (12 passed) | b2 world-ask, right after b2-e2e-world-responsive.log ended 03:29:28 |
| g2 | about 03:29:40 to 03:32:09 | world-platform 1 and world-responsive 1 failed, 12 not run | b2 voice-capture 03:30:40 / noise-gate 03:31:23 / terminal-focus 03:32:08 |
| g3 | 03:32:49 to 03:38:40 (stopped) | stopped by hand: b2-grep's world-platform 10 run started 03:33:35 | |

The g1-g3 overlap watcher (`ps ... | grep "playwright test"` with a `grep -v grep` filter) missed batch 2: its runs use `-g`/`--grep`, so the filter hid them, and its main process does not show the pattern. The h1-h3 guard instead matches any process under that checkout's node_modules (Playwright workers, Electron) with `pgrep -af`. A b2 Playwright worker (pid 134962, 03:33:37) and electron (pid 136187, 03:34:47) were seen with it before h1 started, so it does detect them.

Main still needs 047b0a02 before shared-box runs are safe. Until every checkout on the box has it, one run on old main kills every other agent's runs.

### Earlier runs (before the box went offline at about 02:40)

| Run | Code | world-responsive 1 | 2 | 3 | 4 |
|---|---|---|---|---|---|
| repro before fix (faa69ff3 + second run) | 0abe6cab + Esc fix | pass | **Target closed** at 1.4 min | not run | not run |
| repro after fix (047b0a02 + second run) | + global-setup fix | pass (35.6 s) | pass (6.7 m) | **fail** (5K empty-note audit) | not run |
| d1 (DIAG bc006493) | + global-setup fix | pass (41.4 s) | pass (7.2 m) | pass | pass (51.5 s) |
| d2 (test 3 x5, DIAG) | + global-setup fix | | | pass, pass (2 of 5 reported before the box dropped) | |

On world-responsive test 3: it passed in all three clean runs (1.8-1.9 m, including the 5120x2880 empty-note audit), with the frame wait from 7e5213c7. Before that it failed only once, in the 047b0a02 repro run. So 3/3 is consistent with the fix but does not prove the mechanism. The frame-gap measurement (8f7ead64) was never run.

## CI history (`gh run list --workflow=test.yml --branch main -L 5`)

| Run | Commit | Result | Relevant failures |
|---|---|---|---|
| 45339016482 | 0abe6cab | failure | e2e-lumopolis-macos and e2e-full (6) failed only on world-visual.spec.ts:805 test 3 ("this repository (Termpolis) keeps its labels apart"), both attempts; export-page windows. All four world-responsive tests passed on macOS. |
| 45324921246 | cfb86bc1 | failure | macOS world-responsive test 3 failed once ("answer with the empty note at 768x1024 pane default (528px): the pane settled") and passed on retry; world-view test 5 (p95 keystroke 61.5 ms). |
| 45323857321 | 93bff27d | failure | Linux e2e-full (5) world-responsive test 2 failed both attempts on an unlit-map soft failure (litShare), a different failure from the box's "Target closed". |
| 45320513595 | ff6f2ed7 | failure | other jobs only. |
| 45316689545 | 85d95ec2 | failure | unit macOS only. |

"Target page, context or browser has been closed" never appears in these CI logs (one Playwright process per runner), and world-platform test 9 never failed in CI (CI installs zsh, so test 8 never took the Esc branch). Still open on main and outside this task: world-visual test 3, the world-responsive unlit-map failure on Linux CI, world-view's p95 keystroke budget on macOS, and the export-page Windows job.

## Fix round 1

Review: `e2efix-review.md` (0 Critical, 1 Important, 5 Minor).

### Commits (branch t20/e2efix, on 7e5213c7)

- **cfa53647** (Minors 1-3). `e2e/global-setup.ts`: the pkill pattern is anchored to the whole argument, `(^| )<checkout>/out/main/index.js( |$)`. Two comment lines name what is still left as is: a second run in the same checkout stops the first one's app; on Windows nothing is stopped, and a leftover app can hold node-pty's files open (EBUSY on a rebuild). Checked on david-linux with three dummy processes. The anchored pattern matched only `.../out/main/index.js`. The old unanchored one also matched `index.js.map` and `/home/david/x/tmp/e2efix-cgRo/out/main/index.js --flag`.
- **f394abf6** (Minor 5). `AddTerminalModal.test.tsx`: after a re-render with a new `onCancel`, Esc calls the latest one and not the first. 28/28 pass, and AddTerminalModal.tsx stays at 100% coverage.
- Minor 4 skipped, as the controller allowed: it matches the sibling dialogs.
- DIAG only, not for main: **159ac709** (frame-gap log on the fix, `refs/batch/e2efix`) and **4c6007c6** (`refs/batch/e2efix-base`: 0abe6cab plus the same log, plus f394abf6's global-setup.ts so its run can't kill anyone else's). With `E2E_FRAME_GAP=<file>` set, every audited state appends these fields: each steady sample's two-frame wait in ms (`!` = gave up), the settled verdict, the sample sequence and the audit's problem count. Without the variable the code path is unchanged, apart from one `performance.now()` and an undefined check per sample.

### Important 1: world-responsive test 3 alone at 5K, `--repeat-each=10 --retries=0`

Order: f10 (at the fix) first, then b10 (baseline). Overlap: batch 2's own reported start and end times, plus the load average every 5 s in `run-TAG/mem.log`. The process-matching guard (guard5) was replaced by guard6 at about 04:45, when the controller said no process inspection on the box.


| Run | Ref | Result | Audited states | Audit problems | Unsettled | Frame waits that gave up | States that settled on a frameless sample | Waits > 1000 ms at 5K | Longest wait | Load max |
|---|---|---|---|---|---|---|---|---|---|---|
| f10 (fix) | 159ac709 | 10 passed, 0 failed (27.2 m) | 40 | 0 | 0 | 7 (at 5 s) | 0 | 65/105 | 7148 ms | 9.99 |
| b10 (baseline 0abe6cab + same instrumentation) | 4c6007c6 | 10 passed, 0 failed (24.2 m, 05:03:26 to 05:28:19 box time) | 40 | 0 | 0 | 39 (at 1 s) | 16 of 40 | 32/234 | 11016 ms | 9.04 |

What the log shows:
- At 5K under SwiftShader, gaps between frames longer than 1 s are routine in both runs, and the baseline's longest wait (11 s) means the renderer's main thread was blocked, not only drawing slowly.
- At baseline, 16 of the 40 audited states reached their "settled" verdict with at least one of the last four samples taken without a frame (a 1 s timeout). That is the mechanism the fix removes: f10 had none, because the 5 s wait got a frame each time but 7 times, and a frameless sample no longer counts toward "settled".
- Even so, none of the 16 verdicts was wrong: the baseline found 0 audit problems and the test passed 10/10. The layout had already reached its final state when those samples were taken.
- Overlap: neither run had a failure, so no repeat needed a rerun against batch 2's window. Load stayed under 10 throughout both runs (`mem.log`).

Conclusion: the baseline did not fail in 10 either. The fix is a defensible hardening whose cause is unproven. The instrumentation confirms that the baseline can reach "settled" on samples that saw no frame (16 of 40 states), but that never produced a wrong verdict in these 20 repeats.

Clean-up: refs/batch/e2efix and refs/batch/e2efix-base deleted; the DIAG commit is dropped from t20/e2efix, which ends at f394abf6.
