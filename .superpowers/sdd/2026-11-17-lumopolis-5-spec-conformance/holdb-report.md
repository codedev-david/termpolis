# HOLD-B report (second integration holder)

Branch `batch/holdb` at **3d4550ec** after fix round 2 (see "Round 2" below). Before the review rounds it was at **f0ad15ac** (full sha f0ad15ac576fb00b3fbb9fccd2b322309cd21781), rebased on origin/main 68345c52 (green; A2,
A2's world-scenarios:447 hotfix, and the code-graph sweep fix f294a458 plus its test fix 68345c52 landed; 36 commits on top, clean
rebase). Two files are changed by both main's sweep fix and HOLD-B, src/main/index.ts and tests/electron/mainIpcMemory.test.ts;
git merged both with no conflict (different hunks). Worktree
`C:\Users\DavidEngelhart\repos\termpolis-holdb` (kept for fix rounds). Nothing pushed to main.

## Review-fix round on f0ad15ac (holdb-review.md, holdb-codex-review.md)

Now at **989f66af** (full sha 989f66afda88d5a867018fd3defa56af6aff4019) on origin/main 68345c52 (main has not moved; no rebase).
15 commits on f0ad15ac, each code fix led by a test commit that is red on f0ad15ac.

| Finding | Verdict | Commits (test / fix) | What |
|---|---|---|---|
| I1 outdated flaps | FIXED | 9b3f2fb2 / a7158db0 | 'outdated' only when the shield no longer scans: the node its hook names is gone or can't run, the scanner it names is gone, or Termpolis's block differs in what it does. A packaged build names a scanner copy in userData (shieldScanner.ts), refreshed at start-up, so an AppImage mount, snap revision or translocated app no longer makes it outdated. 989f66af lists the new main-thread file calls in the allowlist (Protect/status and the start-up refresh). |
| M6 tooltip | FIXED | a7158db0 | "...Protect again rewrites Termpolis's part of them." The PENDING SIGN-OFF comment now names the tooltip too. |
| Codex MAJOR copyRenamed | FIXED | ac203232 / d3e7bf15 | A rename copies only the claims the old id shows, never ones its `.moved` record hides there. |
| M4 adoption | FIXED | ac203232 / d3e7bf15 | Adoption carries the `.moved` record (merged from each older key's) before the claims. |
| M5 write order | DOCUMENTED | d3e7bf15 | Record first is kept: if the file write then fails, what shows again is the note just added, which loses nothing and can be retried. The comment where it is written says so. |
| Codex codeWatch.ts:233 | FIXED | d1fca9a0 / 499027c4 | A re-sweep whose listing failed (unavailable root) does not count toward the 3 idle re-sweeps (`WatchDeps.listed`). |
| Codex terminalOutputBuffer.ts:104 + M8 + M3 | FIXED | 3838da26 / bc60cb20 | The zsh ready mark is noted when cut anywhere between chunks (scanned over the kept 256-char tail). The latch is given up after 3 prompt reports with no mark (`exec bash`), taken again on the next mark. The renderer gets a live 'termpolis:lumopolisReady' event, and the sidebar asks again for a terminal it was told no for, so a slow .zshrc gets the full hint once its first mark comes (M3, previously LEFT). |
| Codex limitLook.test.ts:462 | FIXED (test) | 85572d4b | All of the launch line but its last character is read as not the line. |
| M1 ranAtFirstPrompt | FIXED | cb4d4168 / 24921511 | RULING: the missing repaint exclusion was real for a prompt drawn like a box (a powerlevel10k ruler over its ❯): with the launch line lost, it read as an agent box and the switch would type into the shell. The box now counts only with something drawn under its row (an agent box has a closing rule and footer; a prompt's ❯ is the last row). `reports.length === 0` now answers no instead of throwing. |
| M2 report | CORRECTED | (report) | See "accountsChooserE2eMock: root cause and fix" below. |
| M7 shared clone | ACCEPTED | - | As the review rated it. |
| M9 video | DOCUMENTED | 738b825f | world-platform's header says a local or Windows proof run sets TERMPOLIS_E2E_RECORD_VIDEO=1 (Playwright's ffmpeg installed). |
| M10 fixture quoting | FIXED (test fixture) | e18525fe / 488fe08b | The helper path is quoted for sh (`'` written as `'\''`), then for git config (`\` and `"` escaped). The test runs the config's helper line through git from a folder named with a `'`. |
| Codex worldGitHttps.test.ts:159 slow-auth bound | KEPT REMOVED, PENDING SIGN-OFF | 738b825f | Justification in the test: an AUTH_MESSAGE however late is git's own answer, never a prompt's, because cloneRepo returns TIMEOUT_MESSAGE whenever its deadline ended the run (gitSource.ts:578, `if (timedOut)` before the failure is read). A prompt that hung would fail the assertion, so a wall clock adds only load flakes (#106). |
| accountsChooserE2eMock 55 s | PENDING SIGN-OFF | 738b825f | Marked in the test: 3 * CHECK_TIMEOUT_MS (15 s) + 10 s, in place of 30 s. |
| I2 codeIngest submodule budget | RULED: no change | - | Numbers below. |
| Node pinning | NOT FEASIBLE | - | Termpolis ships no standalone node, and Electron run as node (ELECTRON_RUN_AS_NODE) lives in the same install folder that moves (AppImage mount, snap revision, translocation, an update), so pinning it would recreate the flap I1 fixes. The hook names the node found at Protect, and 'outdated' asks only whether that node is there and can run. |

### I2: CI durations of the two submodule tests (budget 30 s; one third is 10 s)
From the unit job logs of the last 20 Tests runs (19 on Linux and Windows, 18 on macOS; one macOS job ended before the file ran).
Nearest-rank p95:

| OS | recurses into submodules: median / p95 / max | finds a submodule from the top: median / p95 / max |
|---|---|---|
| ubuntu-latest | 0.09 / 0.24 / 0.24 s | 0.08 / 0.18 / 0.18 s |
| macos-latest | 0.38 / 0.88 / 0.88 s | 0.40 / 0.67 / 0.67 s |
| windows-latest | 1.28 / 2.27 / 2.27 s | 1.24 / 2.06 / 2.06 s |

The worst p95 (2.27 s, Windows) is 7.6% of the 30 s budget, well under a third, so neither gets a new budget. The 13.1 s and 10.2 s
the review saw, and the 30-52 s timeouts in this laptop's whole runs, come only from a 21-worker run on this laptop (process creation
under the corporate endpoint agent); alone the file passes 27/27.

### Local gates at 989f66af
- typecheck:node, typecheck:web and typecheck:test: 0 errors. lint: 0 errors, 444 warnings (unchanged).
- Targeted: limitLook + the accountSwitch files 435/435, accountSwitch.ts 100% lines and functions (one statement and one branch
  at line 843 uncovered, outside this change); worldGitHttps + fixture 11 passed, 3 skipped by design; mainThreadScan 23/23.
- **Whole suite with coverage at 24921511-plus-tests (488fe08b)** (under suite.lock), 963 s: 32755 passed, 8 failed, 0 errors,
  73 skipped. 7 are the load-only real-git family (codeIngest 4, gitSafetyHarness 1, mainThreadHotPaths 1 (its real fs.watch),
  worldScenarios 1 (submodule discovery, 60 s)). The 8th was real: mainThreadScan listed the main-thread file calls a7158db0 added
  for I1 (canRun, and the scanner copy's read, write and rename); 989f66af adds them to the allowlist (user-action: Protect,
  status, uninstall, and the copy's refresh once at start-up) and the file passes 23/23. Coverage: all files 99.35 / 98.7 /
  99.05 / 99.67, above every gate.
- Rerun alone: codeIngest 27/27, gitSafetyHarness 32/32 (1 skipped), mainThreadHotPaths 18/18, worldScenarios 14/14.

### Soaks at 989f66af (copies [1, 2], no retry)
Specs: world-platform (touched), world-view, world-ask, lumopolis-openers, lumopolis-sources (annotations, the sidebar hint and
ready mark), account-chooser and accounts-ui (ranAtFirstPrompt), git-dot.

| OS | Run | Result |
|---|---|---|
| ubuntu-24.04 | 45941507751 | passed: 8 jobs, 69 per copy, 0 failed, 0 flaky, 0 retries |
| windows-latest | 45941510547 | passed: 8 jobs, 67 per copy (2 skipped by design), 0 failed, 0 flaky, 0 retries |
| macos-latest | 45941513177 | passed: 8 jobs, 69 per copy, 0 failed, 0 flaky, 0 retries |

## Round 2 (fix round 2 of 5, on 989f66af)

Now at **3d4550ec** (full sha 3d4550ec5853cc58b86aea19f99f18e58274b5a5) on origin/main 68345c52 (main has not moved; no rebase).
11 commits on 989f66af. Each code fix is led by a test commit that is red on the commit before it.

| Item | Verdict | Commits (test / fix) | What |
|---|---|---|---|
| R2-2 half-drawn first frame | FIXED | febe7053 / 9744a2a1 | `ranAtFirstPrompt` is now `firstPromptRead`, which answers 'ran', 'shell', 'quiet' or null. 'quiet' is an agent's first frame caught before it is all drawn, or a box-like prompt of the user's own with the launch line lost. One look can't tell those apart. A 'quiet' read is gone only on a second look at least `FIRST_PROMPT_SETTLE_MS` (1000 ms) later with the output end unchanged (`settledQuiet`; the first look is kept on the start record). Both the switch's `livenessNow` and the limit look do this. `livenessNow` sleeps and looks again once. Outside the first-prompt case nothing changes, and the change only turns some one-look "gone" verdicts into "not yet". |
| R2-1 ruled shell prompt | FIXED | febe7053 / 9744a2a1 | A box counts as an agent's only when it is drawn to its end (`boxClosed`: Claude Code's or agy's closing rule, or Codex's footer under its composer). With no box, a first prompt reads as the shell only when nothing on it is drawn like an agent's screen (`agentShaped`: a rule, a box corner, a leading ❯/›, an agent banner). Anything else is 'quiet' and is settled by the second look. |
| Annotations two-alias adoption | FIXED | f8a71e70 / ac335a57 | `carryMoved` also exempts a claim from the added `.moved` keys when any merged file (the own key's or another found alias's) shows it under that id. Alias a renaming foo to foo--a no longer hides alias b's foo, in either adoption order. |
| Sidebar ready-event race | FIXED | 1c46059d / 86446423 | Each terminal's asks get a sequence number, and only the answer to the latest ask is kept. A ready mark asks again when a no was given or an ask is still on its way, so a stale no can't overwrite the ready answer. |
| R2-3 allowlist key names | FIXED | 09d14bd4 / 2dffc097 | `hookNodeRuns`, `readScannerCopy`, `writeScannerCopy` and `renameScannerCopy` are named in index.ts, and the allowlist keys name them (site lines re-sorted). mainThreadScan passes 23/23. |
| Rulings (a)/(b) | DONE | 2853eefc | The PENDING SIGN-OFF markers in worldGitHttps.test.ts (the removed 10 s bound) and accountsChooserE2eMock.test.ts (55 s) now read "approved 2026-11-27". |
| macOS account-chooser R7 flaky (found by the soak at 2853eefc) | FIXED | f38f3107 / 3d4550ec | See below. |

### The macOS R7 flaky at 2853eefc
Soak 46102899853 (macOS, 2853eefc) had 1 flaky test: account-chooser.spec.ts:303, test 6 "R7: while a switch runs its terminal takes
no keys...". `switch-keys-held` was not seen within 15 s. The page snapshot shows the switch finished ("Claude Code is on main now.
Conversation resumed."), and the retry passed in 6.2 s.

Root cause, in the product and not in round 2: `noteHeldKey` sets `heldAt` on the store's run. `startSwitch`'s progress listener then
puts its own copy of the run again on every step (`put({ ...run, steps })`), and that copy has no `heldAt`. A step that came while the
keys were typed therefore wiped the hint at once, often before the check polled. On the slow macOS runner, the exit and relaunch steps
land within the typing window.

Fix: `putSwitchRun` keeps the previous `heldAt` while both the old and the new run are checking or running. A run that ended (done or
failed), and a switch started after it, carry none. Changed lines are 100% covered (every branch).

This is unrelated to the round 2 liveness change, which can only make a switch slower (one extra look 1 s later), never faster.

### Local gates at 3d4550ec
- typecheck:node, typecheck:web and typecheck:test: 0 errors. lint: 0 errors, 444 warnings (unchanged).
- Targeted:
  - the account set: 1565 passed;
  - annotations: 87;
  - the combined coverage run: 1202;
  - store, overlay, account menu, limit card, switch run and TerminalPane: 483 passed.
- Changed lines 100% covered: accountSwitch, limitLook, agentStatusDetector, annotations, LumopolisSidebarEntry and terminalStore.
- Whole suite with coverage at 2853eefc (under suite.lock): 32758 passed, 10 failed, 73 skipped, in 6 files. Coverage 99.35 / 98.7 /
  99.04 / 99.67.
  - The load-only real-git family: codeIngest 4, gitSafetyHarness 2, mainThreadHotPaths 1, worldScenarios 1.
  - Two more, each also timing-bound: keyMaterial 1 and memoryPrimerHook 1 ("hook exits 0 in under 2 s when the server is down").
  - Rerun alone, keyMaterial, memoryPrimerHook, codeIngest, mainThreadHotPaths and worldScenarios all passed.
  - gitSafetyHarness hit 6 timeouts of 100-310 s each in that rerun, because another holder's suite was running on the laptop at the
    same time (it passed 32/32 alone at 989f66af). No round 2 commit touches git or that harness.
- **Whole suite with coverage at 3d4550ec** (under suite.lock), 951 s: 32760 passed, 8 failed, 73 skipped, in 3 files. Coverage
  99.35 / 98.7 / 99.05 / 99.67, above every gate.
  - All 8 are the load-only real-git family: codeIngest 4, gitSafetyHarness 3 and worldScenarios 1.
  - keyMaterial and memoryPrimerHook passed this time.
  - Rerun alone under the lock: codeIngest 27/27, worldScenarios 14/14 and gitSafetyHarness 32/32 (1 skipped).
  - gitSafetyHarness's first alone rerun (2 failed) ran right after another holder's suite released the lock. Its second, on a quiet
    laptop, was clean.

### Soaks at 3d4550ec (copies [1, 2], no retry)
The same 8 specs as at 989f66af, plus one extra macOS run of account-chooser and accounts-ui with 4 copies.

| OS | Run | Result |
|---|---|---|
| ubuntu-24.04 | 46105284040 | passed: 69 per copy, 0 failed, 0 flaky, 0 retries |
| windows-latest | 46105295076 | passed: 67 per copy (2 skipped by design), 0 failed, 0 flaky, 0 retries |
| macos-latest | 46105302200 | passed: 69 per copy, 0 failed, 0 flaky, 0 retries |
| macos-latest, account-chooser + accounts-ui, copies [1, 2, 3, 4] | 46105310195 | passed: 18 + 6 per copy, 0 failed, 0 flaky, 0 retries |

At 2853eefc, before the R7 fix: Linux 46102878063 and Windows 46102888365 passed clean. macOS 46102899853 had the one R7 flaky
described above.

## Items

| # | Verdict | What |
|---|---|---|
| 17 | FIXED | A Linux world whose first open could not copy its notes from the lowercased key tries again on a later open. |
| 27 | FIXED | The code graph banner is put away while the Lumopolis pane is open. |
| 29 | FIXED | The sidebar hint says "or type lumopolis" only where the command works (zsh ready mark). |
| 31 | RULED: fixed on main by A2 (97b76b52); HOLD-B adds the record that proves it | See "#31" below. |
| 37 | FIXED | Claims copied away by an id rename are hidden under the old id (`.moved` record). |
| 50 | FIXED | exec and linked-job primers read on the memory host's interactive lane, with the run's signal. |
| 87 | FIXED | At most 3 idle nested-repo re-sweeps per watch; `**` in .gitignore matches names with line breaks. |
| 92 | FIXED | WASD/QE cancels a bookmark flight; agent notes keep no test-report excerpt; binPath.ts header corrected. |
| 106 mainDisconnectAgentsExit | FIXED | Root cause: the first test paid index.ts's cold transform (10.6 s of 10.7 s) and timed out; its launch outlived it and left `--disconnect-agents` on argv plus its app.exit call in the next test's mocks. Fix: one control launch pays the transform before the first test, and each test waits for the previous launch to end. |
| 106 worldGitHttps | FIXED | Root cause: the fixture started 3 processes per git op and the tests re-cloned; under 16 copies, 32/96 tests ran out of 60 s. Fix: one process per op (helper in git's shell, http-backend run directly, one fast-import per push), a shared saved clone, and the "never waits on a prompt" check asserts git's sign-in answer rather than a 10 s clock. |
| 106 accountsChooserE2eMock | FIXED (three product bugs, one test budget) | Root causes: see below. |
| 106 m1 | FIXED | The world-view e2e closes the glossary card where it opened and checks none is left open. |
| 106 m2 | FIXED | WorldCard measures again on `document.fonts` `loadingdone`. |
| 106 maxWorkers | RULED: no cap | See below. |
| 106 other load reds | RULED: load only, out of scope | codeIngest (2-3), gitSafetyHarness (1-2), endpointActivityGuard (2, timeouts of its synchronous source scan), mainThreadHotPaths (1), scopedWatchRealFs (1) and worldScenarios (1) fail only inside a 21-worker full run on this laptop. Alone they are green (codeIngest 27/27, gitSafetyHarness 32 + 1 skipped, endpointActivityGuard, mainThreadHotPaths 18/18, scopedWatchRealFs, worldScenarios 14/14), and so is CI. They were not part of the named scope and were not changed. |
| 107 world-platform record | FIXED | Video is recorded on macOS and Linux CI, or when `TERMPOLIS_E2E_RECORD_VIDEO=1`. A failed launch is closed within 10 s, so the launch's own error is the one reported. |
| 107 git-dot.spec:252 | FIXED | Waits for a title that says only "1 to push". A poll mid-commit ("1 modified") no longer fails it (CI run 45003775391). |
| 107 macOS intro 4643 ms | RULED: runner starvation, already fixed on main | See below. |
| 29-adjacent N5 | FIXED | The "asked again" notice reads "Open brings it to the front." |
| Outdated hook status | FIXED | A Commit Shield block that differs from what Protect writes now is 'outdated'. Its settings row says so and offers Protect again. |

### accountsChooserE2eMock: root cause and fix
- **Probe.** I added a probe in `agentGone` and ran 12 loaded copies. Every `live: false` look came from the prompt-report branch. Each look was 3.2 to 10.2 s after the start, past FOREGROUND_GRACE_MS (3 s), and `quietUpToPrompt` was true.
- **Why the line goes in early.** Under load, openShell's "quiet for 700 ms" readiness check returns before Git Bash prints its first prompt, so the launch line is typed early.
- **What the output looks like.** The output after `start.at` reads in this order:
  1. the shell's FIRST prompt report (OSC 7);
  2. ConPTY's first paint, which wipes the screen (`ESC[2J`);
  3. the prompt with the whole launch line echoed at it;
  4. the agent box.
- **Why it read as gone.** `sinceStarted` stops reading at the wipe, so it never sees the echo. Once the grace was over, that first prompt counted as "the shell is back", and an agent that took more than 3 s to draw its box was marked gone for good.
- **Product impact.** A real loaded machine takes the same path when a terminal opens and an agent launches straight away.
- **Fix** (`src/main/limitLook.ts`). CORRECTED (holdb-review M2): `quietUpToPrompt` was not replaced. limitLook.ts:80 keeps
  `!(fresh && quietUpToPrompt(since))` for the grace and adds `!ranAtFirstPrompt(since, start.commands, size)`, the check
  shared with the switch's liveness (accountSwitch.ts). A prompt counts as "before the line", and is not an exit, when nothing
  comes before it and either the grace has not run out (quietUpToPrompt) or ranAtFirstPrompt finds the whole launch line echoed
  after it, or an agent's input box drawn after it. A prompt reported after the echo is still an exit.
- **Evidence:**
  - Red test: 9518d18a. The new first case is red. The other two cases pin the exit and "shell back" behaviour that must stay.
  - Fix: 4de72276, rebased as 996c3d4f.
  - Mutations, all killed:
    - no echo check: 1 red
    - echo always counted: 3 red
    - first report used instead of last: 1 red
    - grace treated as always fresh: 3 red
  - Loaded runs:
    - Before the fix, 12 copies: 357 passed, 63 failed. 61 of the failures were MSYS `bash.exe: *** fatal error - console device allocation failure`, a limit of Git Bash's console pool with about 70 PTYs at once. 1 or 2 were `live: false`. The baseline full suite with 1 copy also had 2 `live: false` reds.
    - After the fix, 6 copies with the file's own retry: 210/210.
    - After the fix, 6 copies with **retry 0**: 208 passed and 2 failed. Both failures were the MSYS console crash at bash start; there was no `live: false`.
  - The MSYS crash is RULED environment-only: it is not reachable at 1 copy, and the file's `retry: 2` covers it.

### accountsChooserE2eMock: the second and third paths (found by the full runs after the rebase)
- **The switch's first look.** A second whole suite at 66addc60 had 3 accountsChooser reds. Two were the same early-typed line read by the switch's own first look (`liveness` -> `shellSince` -> `sinceStarted`). It took the first prompt as the shell back. It then used sacrifice mode: the shell's line clear and an Enter typed into the live agent's box. In the test that Enter confirmed the option a rate-limit menu had picked; on a user's machine it would do the same.
- **Fix 1** (9809823b red / a42b6a94 fix). The check moves to `accountSwitch.ts`, and both `liveness` and `limitLook.agentGone` use it. The check: the last prompt report is the first thing the shell printed, and the whole line is echoed after it. A one-word line is no echo (a prompt can show the agent's name), and neither is a repaint after a later prompt.
- **agy, started by its name alone** (f3098a56 red / c6e31383 fix). A loaded run with 6 copies and retry 0 after fix 1 gave 1 red: "agy: a quota stop ... exit step names the conversation". The cause: agy's launch line is just `agy`, so the echo rule cannot apply. The exit step took agy as gone already, typed no `/exit` and named no conversation. The check (now `ranAtFirstPrompt`) also counts an input box drawn after that first prompt. Nothing was drawn before that prompt for a repaint to draw again, so a box after it is the agent's.
- **The identity-check test** (39cc1d8f, test only). It ran 6 real checks one after another, each allowed CHECK_TIMEOUT_MS (15 s) per CLI run, inside a 30 s test. In a loaded full run the test's own clock ran out and named no check. It now runs them side by side in two rounds, with a budget of 3 x CHECK_TIMEOUT_MS + 10 s. That budget follows the product's own limit and is not a padded timeout. A check slower than the product allows fails in the product's words. Alone, 50 loops: 50/50 in 63 s.
- **Mutations of the shared check, all killed:**
  - no guard in `shellSince`: 2 red
  - no guard in `agentGone`: 2 red
  - no "first thing printed" test: 1 red
  - no one-word rule: 2 red
  - first report instead of last: 3 red
  - no box rule: 1 red
  - box AND echo instead of OR: 2 red
- **Loaded runs, 6 copies, retry 0:**
  - after fix 1 only: 1 agy red, the one fixed above;
  - a 4x-repeated agy probe at 6 copies: 11 reds, all MSYS `console device allocation failure` (too many consoles, max 128) at bash start;
  - after both fixes: **210/210**.
- **Related unit files** (limitLook, accountSwitch*, accountsLongSession, agySwitch*): 469/469.

### #31 world-responsive:850 settle (RULED: fixed by A2, proven)
- **The failure** (run 45259249414 on 8089f7ec, 2026-11-23 15:25 -0500, Windows shard 4; ci-8089-diagnosis.md): `settled()` polls
  `__termpolis_world.drawn().changing` for 0, and it read 165 for 30 s, at the biggest size, drawn in software (SwiftShader).
  It was not the pane's DOM still moving (`still()`), but the world's own count of building changes (rise, pulse, fade) held open.
- **Root cause.** A change runs on the wall clock (RISE_MS, PULSE_MS, FADE_MS: 1.2 s at most), but it was counted done only by the
  frame loop. A 5K view drawn in software starves frames for many seconds, so a change whose time was up stayed "changing" until the
  next frame came. For a person the risen buildings were already where they end; the count, and anything waiting on it, was not.
- **The fix is on main**, from A2: 97b76b52 (2026-11-23 18:00 -0500, after that run) counts a change whose time is up as done when
  the count is read, without waiting for a frame (`drawnCounts()` calls `tickChanges()`), and makes the world draw only on a change,
  with software frames paced by fences. Its commit names this case ("which is what held the 5K settle check open").
- **Guard, proven by mutation.** tests/renderer/world/threeRenderer.demand.test.ts:302 "counts the changes as of now, so a change
  whose time is up is done even when no frame has come". With `tickChanges()` removed from `drawnCounts()` it fails
  ("expected 2 to be +0"); restored, it passes.
- **HOLD-B's part (commit b63750f4, test only).** `settled()` now records, pass or fail, how long the changes took to end, with the
  count and the frames drawn and shown at each look (a `[world changes]` log line and a test annotation). A failure would now say
  whether frames stopped or newer worlds kept starting changes; a pass says how long a slow runner takes. No timeout was raised.
- **Evidence at b63750f4** (soaks below; every record drawn in software, so the starved case itself):
  - Linux 45879274055: 44 records, none stuck; slowest 944 ms (710 changing after the folder past the map's cap), with
    frames=0 throughout, so the count ended on the wall clock, not on a frame.
  - Windows 45879277961 (the OS that failed): 44 records, none stuck, slowest 576 ms.
  - macOS 45879281885: 32 records, none stuck, slowest 374 ms.
  - All three runs passed with 0 failed and 0 retries.

### macOS world-view:249 at 8ecebf7b (RULED: runner, not HOLD-B)
- Soak 45852082659 at 8ecebf7b failed one test in one shard: world-view.spec.ts:249 "5. typing stays quick while a project
  compiles (p95 keystroke echo < 50 ms)". Both tries were over budget (the retry: p50 18.8 ms, p95 66.1 ms, max 165 ms); that
  shard's runner also had to retry its npm install. The other 7 shards passed.
- No HOLD-B change is on the keystroke path. The main-process changes on terminal output are a substring check per chunk for the
  zsh ready mark (#29) and the switch's liveness reads (accountSwitch/limitLook), which run only on a launch or a limit screen. The
  renderer changes near it are a regex on the world pane's keydown (#92) and an OSC payload compare (#29).
- The same test passed on macOS in each of main's last 6 Tests runs and in both copies of A2's macOS soaks at 58595e49 and 57119f20,
  and it passed in both copies at b63750f4 (45879281885), with the same HOLD-B product code as 8ecebf7b. So: a slow runner, once.

### maxWorkers (RULED: no cap)
- **Laptop.** 22 cores and 63.5 GB. The whole suite at the default 21 workers took 753 s, with at least 13.7 GB always free and no out-of-memory error, while other worktrees were also running.
- **The earlier out-of-memory error** came from two suites running at once, which the process now forbids.
- **CI.** CI's 4-vCPU Windows runner already gets about 3 workers. A cap of 3 or more changes nothing there, and a lower cap slows CI.
- **Locally**, a cap would only slow the run and hide load flakes, which #106 roots out instead. A developer short on RAM can pass `--maxWorkers=N`.

### macOS launch intro 4643 ms (RULED)
- **The 4643 ms is not the failure.** It is the log line of the control test ("a late removal fails the 4.0 s ceiling"): `LATE_REMOVAL_MS` pushes the removal past 4050 on purpose, and that test passes when it is over.
- **The real reds** (startTime null, intro count 0, not visible within 15 s) came from the runner's first Electron launch starving the compositor. ci-8089-diagnosis.md shows every step running about 2x slow, including Build and npm install.
- **Main has fixed this since.** 6de10926 (warm launch in beforeAll), 8e062644, 34ba6fb9, bf88db4c and 0998f06d are all in the base.
- **The 4.0 s product ceiling is kept.** launch-intro was added to the macOS soak as evidence.

## Commits (oldest first; red then fix; shas from before the rebase onto e204bb97, same order and content)
98afefe8 / 7a036112 #17; 9844bff3 / ff9c4761 #27; 6b1c13bf / 1acebae8 #37; 2ba0994a / 324df8c5 #50;
95224e31 / 0a69addc #87; a49553d0 / 567af6e3 #92; 6c84ff21 / d71f5b25 m2; 9a5dad3c m1;
11bcb9d1 / d98dac2f mainDisconnectAgentsExit; eeee3ee8 worldGitHttps; a90a3e19 git-dot; 7abaf147 world-platform record;
fcba7155 / 91e9707b N5; c0f4af03 / 224ea0bf outdated hook; b77ecd95 / 439bacc5 #29; 86c92871 / 996c3d4f accountsChooserE2eMock;
66addc60 lint (two unused eslint-disable lines from #29); 9809823b / a42b6a94 switch liveness; f3098a56 / c6e31383 agy (box after the first prompt);
39cc1d8f identity-check test rounds. After the rebase onto 0df37765: b63750f4 #31 settle record (test only); 10234838 lint of two HOLD-B unit tests (test only).

## Mutations (each guard proven red)

| Item | Mutations and result |
|---|---|
| #17 | no `recorded.includes`; no catch keepPending: each red |
| #27 | no render guard: 1 red; no clearing effect: 2 red |
| #37 | M1 list without hide: 7 red; M2 no show-back: 1 red; M3 no un-hide on add: 1 red; M4 no record write: 6 red |
| #50 | no lane; old recent; no signal: each 1 red |
| #87 | no cap; mapped counted as idle; failure counted; no `s` flag: each 1 red |
| #92 | no key cancel; any key; case-sensitive; test excerpt kept: each 1 red |
| m2 | no stop on RO path: 1 red; no stop on no-RO path: 1 red; wrong event: 2 red |
| mainDisconnect | no wait in beforeEach: isolation test red |
| worldGitHttps | 1 ms deadline on the update: red |
| outdated hook | 5 mutations, all red: no nodePath guard; no isChainable; index.ts `includes('installed')`; armed without `!outdated`; Protect again without repo |
| #29 | 12 mutations, 11 killed. The surviving "unmounted answer" guard was dead code (a setState after unmount is a no-op in React 18), so the guard was removed and its test kept. |
| accountsChooser | limit look: 4 mutations, all killed; shared first-prompt check: 7 mutations, all killed (above) |

## Loops
- worldGitHttps and mainDisconnectAgentsExit, alone: 50 runs each, 100/100 passed.
- worldGitHttps loaded at 16 copies: 32/96 failed before, 96/96 after (slowest test 27 s).
- accountsChooserE2eMock loaded: see above.

## Local gates at b63750f4 / 10234838 (after the rebase onto 0df37765), ee161e6e and f0ad15ac
- At f0ad15ac (on 68345c52): typecheck:node, typecheck:web and typecheck:test 0 errors; lint 0 errors, 444 warnings. Main's four sweep
  test files (codeGraphSweepGate, governorWiring, mainIpcMemory, sweepPause) pass 397/397. The whole suite was rerun here, as both sides changed src/main/index.ts.
- **Whole suite with coverage at f0ad15ac** (under suite.lock), 1024 s: 32732 passed, 9 failed, 0 errors, 73 skipped (1141 files passed,
  4 failed). Every failure is a real-git test that ran out its 60 s under load: codeIngest 4, gitSafetyHarness 3, gitHookE2E 1,
  worldScenarios 1 (its submodule discovery). Alone the four files pass 27/27, 32/32 (1 skipped), 19/19 and 14/14. The same family
  as at b63750f4. Coverage: all files 99.35 / 98.7 / 99.05 / 99.67, above every gate.
- At ee161e6e (the same 36 commits on 3d2c6cd1, whose only change is e2e/world-scenarios.spec.ts): typecheck:node, typecheck:web
  and typecheck:test 0 errors; lint 0 errors, 444 warnings. The unit suite was not rerun: no source or unit test changed.
- typecheck:node, typecheck:web and typecheck:test: 0 errors. lint at b63750f4: 0 errors, 448 warnings, 4 of them in two HOLD-B unit
  tests (limitLook.test.ts: a Git Bash title in a template literal lost its backslashes; lumopolisOpen.test.ts: two `let`s). 10234838
  fixes them: 444 warnings, none from a HOLD-B change (per-file count against 0df37765). The two files pass 62/62; typecheck:test 0.
- The whole suite below ran at b63750f4; 10234838 changes only those two test files.
- **Whole suite with coverage** (under suite.lock), 21 workers, 964 s: 32728 passed, 7 failed, 0 errors, 73 skipped. No accountsChooserE2eMock red.
  - The 7 failures: codeIngest 3, gitSafetyHarness 3 and memoryPrimerHook 1 (its "under 2 s when the server is down" timing). All load only: alone the three files pass 27/27, 32/32 (1 skipped) and 37/37.
- Coverage: all files 99.35 / 98.7 / 99.03 / 99.67. No file under the world dirs is below 100% for lines, branches or functions. Changed-line coverage on gated files against 0df37765: 0 uncovered.

## Local gates at 8ecebf7b (after the rebase onto e204bb97)
- typecheck:node, typecheck:web and typecheck:test: 0 errors. lint: 0 errors, the same 447 warnings.
- **Whole suite with coverage** (under suite.lock), 21 workers, 980 s: 32678 passed, 4 failed, 0 errors, 73 skipped. No accountsChooserE2eMock red.
  - The 4 failures: codeIngest 2, mainThreadHotPaths 1 and scopedWatchRealFs 1. All are load only: alone the three files pass 51/51.
- Coverage: all files 99.35 / 98.7 / 99.03 / 99.67. All 124 files under the world dirs are at 100% for lines, branches and functions. Changed-line coverage on gated files: 0 uncovered.

## Local gates at 39cc1d8f (before that rebase)
- typecheck:node, typecheck:web and typecheck:test: 0 errors.
- lint: 0 errors. The 447 warnings were there before; the files changed since add none of their own.
- **Whole suite with coverage**, 21 workers, 1005 s: 32617 passed, 6 failed, 0 errors, 73 skipped. No accountsChooserE2eMock red.
  - The 6 failures are the load-only set above: codeIngest 3, endpointActivityGuard 2 (30 s timeouts) and gitSafetyHarness 1. All three files are green alone.
  - Earlier full runs: at 66addc60 with coverage, 5 failed (codeIngest 3, gitSafetyHarness 2) and 1 Vitest worker EPIPE; without coverage, 8 failed in 4 files and 1 error: accountsChooserE2eMock 3 (fixed above), codeIngest 3, mainThreadHotPaths 1, worldScenarios 1.
- Coverage: all files 99.34 / 98.7 / 99.03 / 99.67. src/main/world, src/shared/world, src/renderer/src/world and components/World are at 100% for lines, branches and functions.
- Changed-line coverage on gated files: 0 uncovered. App.tsx and hooks/useAutoCodeIndex.ts (#27) are outside the coverage include list; component tests cover them.

## Soaks (copies [1, 2], no retry) at f0ad15ac (the final sha), every world spec
The same specs as at ee161e6e (below). f0ad15ac is ee161e6e plus main's sweep fix, which is not world code but touches src/main/index.ts.

| OS | Suite | Run | Result |
|---|---|---|---|
| ubuntu-24.04 | e2e | 45920380872 | 1 failed: world-responsive:1332 "dragging the pane divider with a line card open stays smooth" (main's 1311), shard 3 copy 2 and its retry, "no frame of the page spends over 200 ms on its own work during the drag" (one frame each, rendering 207 and 239 ms). Main's own flake (below). Every other test passed. |
| windows-latest | e2e | 45920387839 | 1 flaky: the same divider-drag check, shard 3 copy 1, passed on retry. Main's own flake (below). Every other test passed first time. |
| macos-latest | e2e (+ launch-intro) | 45920400736 | passed: 8 jobs, 116 per copy (6 skipped by design), 0 failed, 0 flaky, 0 retries; world-view test 5 passed |

### The divider-drag check is main's own flake (not HOLD-B)
The check is A2's (57119f20, 58595e49): it fails when one frame does over 200 ms of its own work during the drag, and in software
(the CI runners draw in software) one frame's rendering alone reaches 200 to 400 ms. HOLD-B changes nothing on the drag's path: in
the spec only the settled() helper (lines 81 and 324; its poll ended after 12 to 67 ms, before the drag), and in the renderer only a
fonts `loadingdone` listener in WorldCard and a WASD/QE keydown in WorldView, neither of which fires during a drag. Side by side,
world-responsive.spec.ts alone, copies [1, 2, 3, 4], no change but the sha:

| OS | Ref | Run | Divider drag |
|---|---|---|---|
| ubuntu-24.04 | main 68345c52 | 45922582589 | 1 failed (copy 2, frames of 240 and 211 ms rendering), 1 flaky (copy 3, 235 ms) |
| ubuntu-24.04 | HOLD-B f0ad15ac | 45922587555 | 1 failed (copy 2, frames of 395 and 299 ms rendering) |
| windows-latest | main 68345c52 | 45923237925 | 2 failed (copies 1 and 3, both tries; frames of 231, 240, 264 and 212 ms rendering) |
| windows-latest | HOLD-B f0ad15ac | 45923240965 | passed, 4 of 4 (worst frame 161 ms) |

Main fails it at least as often as HOLD-B, so it was left for A2, whose agent is rebuilding the drag check on long tasks. Another
agent's branch (db8de068, soak 45913471058, ubuntu-24.04) failed it too. At ee161e6e (below) it passed on all three OSes, 2 copies each.

## Soaks (copies [1, 2], no retry) at ee161e6e (on 3d2c6cd1), every world spec
Main suite specs: every e2e/world-*.spec.ts (ask, engine, export, perf, platform, responsive, scenarios, view, visual), every
e2e/lumopolis-*.spec.ts (openers, private-repos, sources), git-dot and git-dot-tilde, plus launch-intro on macOS. And the
export-page suite (playwright.export.config.ts, the exported world page). The export-page suite ran at 10234838 (below); ee161e6e changes no file it loads.
A macOS failure of world-view test 5 alone (typing-echo p95 against 50 ms) is a known pre-existing flake another agent is fixing.

| OS | Suite | Run | Result |
|---|---|---|---|
| ubuntu-24.04 | e2e | 45891021615 | passed: 8 jobs (4 shards x 2 copies), 109 per copy, 0 failed, 0 flaky, 0 retries |
| windows-latest | e2e | 45891025899 | passed: 8 jobs, 108 per copy, 0 failed, 0 flaky, 0 retries |
| macos-latest | e2e (+ launch-intro) | 45891030326 | passed: 8 jobs, 116 per copy (6 skipped by design), 0 failed, 0 flaky, 0 retries; world-view test 5 passed |

## Soaks (copies [1, 2], no retry) at 10234838, every world spec (on 0df37765)
Same specs. 10234838 is ee161e6e's tree on the earlier base: main's hotfix changed only world-scenarios.spec.ts.

| OS | Suite | Run | Result |
|---|---|---|---|
| ubuntu-24.04 | e2e | 45884108163 | failed only world-scenarios:447 ("frames drawn over 5 s with motion allowed"), both copies of shard 3: the known A2 regression on 0df37765. Every other test passed. |
| windows-latest | e2e | 45884112013 | the same, only world-scenarios:447, both copies |
| macos-latest | e2e (+ launch-intro) | 45884115566 | the same, only world-scenarios:447, both copies; world-view test 5 passed |
| ubuntu-24.04 | export-page | 45884119188 | passed |
| windows-latest | export-page | 45884123474 | passed |
| macos-latest | export-page | 45884128484 | passed |

## Soaks (copies [1, 2], no retry) at b63750f4, the first set (the final sha's parent; 10234838 changes only two unit-test files)
Specs: git-dot, world-platform, world-view, lumopolis-openers and world-responsive, plus launch-intro on macOS.

| OS | Run | Result |
|---|---|---|
| ubuntu-24.04 | 45879274055 | passed: 0 failed, 0 retries |
| windows-latest | 45879277961 | passed: 0 failed, 0 retries |
| macos-latest | 45879281885 | passed: 0 failed, 0 retries (world-view:249 included) |

At 8ecebf7b (on e204bb97): Linux 45852060374 and Windows 45852073217 passed; macOS 45852082659 failed world-view:249 only (see
"macOS world-view:249" above).

At 39cc1d8f, on the old base 5c163b46, all three passed: Linux 45829161797, Windows 45829172628 and macOS 45829190773 (macOS with launch-intro).

At 66addc60, before the last two fixes, all three passed with 0 failed and 0 flaky: Linux 45815187957, Windows 45815192529 and macOS 45815198235.

## Copy table (PENDING SIGN-OFF)

| Where | Key | Text |
|---|---|---|
| Sidebar hint, terminal where typing does not work (#29) | LUMOPOLIS_HINT_UNTYPED | "Lumopolis: see any project as a 3D city. Open it here, or click the globe on a terminal." |
| Notice, same folder asked again (N5) | askedAgain | "lumopolis: {folder} was asked for a moment ago. Open brings it to the front." |
| Settings, Commit Shield row state | (status word) | "outdated" |
| Settings, Commit Shield row button | (button) | "Protect again" |
| Settings, Protect again tooltip | (title) | "This repository's hooks were written by an older Termpolis, or name a node or scanner that has moved. Protect again replaces them." |

## LEFT, with reasons
- **#29 edges:**
  - WSL `bash.exe` is classed as bash ('defined'), but Termpolis's environment may not reach WSL.
  - A `.zshrc` slower than 10 s gets the short hint, and the sidebar caches that answer per terminal id.
- **Load-only reds** outside the named scope: codeIngest, gitSafetyHarness, endpointActivityGuard, mainThreadHotPaths, scopedWatchRealFs and worldScenarios.
- **The divider-drag check** (world-responsive, A2's): flaky on main 68345c52 itself on Linux and Windows (side-by-side runs above); A2 owns it. Not touched.
- **gitHookE2E** joins the load-only reds at f0ad15ac (19/19 alone).
- **MSYS console limit.** With about 70 PTYs at once, Git Bash dies at start (max 128 consoles). This is the environment only; the file's `retry: 2` covers it.
- **EDR.** No fix needed any credential-store, process or network enumeration.
