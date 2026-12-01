# PRC review: agent process cleanup on Cancel and timeout (Ask finding A2)

Package `5838418f..55d824b2`, branch `t16/prc`, worktree `C:\Users\DavidEngelhart\repos\termpolis-prc`. One commit, 7 files.

Read: the brief, the report, the review package, `global-constraints.md`, `parallel-common.md`, the whole of the new `processTree.ts` and `secondOpinionDeliver.ts`, and every caller of `killProcessTree` (`secondOpinionDeliver.ts`, `accountsIpc.ts` → `signInSession.ts`, `terminalTreeKill.ts`). I also read node-pty 1.1.0's `windowsPtyAgent.kill` for concern 2.

What I ran myself (env unset, Git on PATH, in the PRC worktree):
- `processTree.test`, `secondOpinionDeliver.test`, `secondOpinionDeliver.process.test` and `askCancel.process.test`, with scoped coverage on the two changed source files: 4 files and 99 tests passed. Coverage is **100 / 100 / 100 / 100** (164/164 statements, 103/103 branches, 37/37 functions, 121/121 lines).
- `mainSecondOpinionStop.test`, alone: 11 passed.
- `mainThreadScan.test` and `endpointActivityGuard.test`: 31 passed.
- `tsc -p tsconfig.node.json`: clean.
- Commit hygiene: the message starts "lumopolis:" and has the Co-Authored-By trailer. The commit and the diff contain no CR characters.

## Spec compliance (per brief item)

| Brief item | State | Evidence |
|---|---|---|
| 1a. Await taskkill's exit | **Met** | `taskkillOnce` settles on `exit` or `error`, or on a spawn that throws. It never rejects. `endProcessTree` awaits it. |
| 1b. Retry a failure once | **Met, gated** | One retry, only when `canRetry()` is true. A throwing `canRetry` counts as no. `secondOpinionDeliver` passes `() => !exited && !killedAtQuit`. Callers that pass no `canRetry` (accountsIpc, terminalTreeKill POSIX) get no retry, which is consistent with the pid-reuse ruling. |
| 1c. Log a failure (pid and code only) | **Met** | `[processTree] taskkill did not end pid N (exit X)` and `[processTree] SIG did not reach process group N (code)`, through `console.warn`. The quit (`spawnSync`) path now logs too. |
| 1d. "Stopped" only on exit plus pipes closed, or the backstop | **Met** | The deliver result never depends on the kill result. It settles only on `close` or the `giveUp` backstop. The comment says so, and the "fails twice" test shows the run still pending after a failed kill. |
| 1e. The backstop still bounds the time | **Met** | `STOP_SETTLE_MS` is unchanged, and the async taskkill now has a 10 s timeout, so a hung taskkill also settles and is logged. |
| 2. Ownership until confirmed; a quit during a pending stop reaches the run | **Met** | The run leaves `running` only in `finish()`, which only `close`, `error` or the backstop reach. A new test calls `stopAll` during a pending cancel and sees the synchronous kill. |
| 3. POSIX: keep the group kill; ESRCH is fine; log anything else once | **Met** | `groupSignaller` keeps one logged flag per kill, across SIGTERM and SIGKILL. See Minor M2 for the SIGKILL that is still armed after an ESRCH. |
| Ruling: no Job Object or cgroup, with the gap named in a comment | **Met** | `processTree.ts:19` is a one-line "Known gap (out of scope for 2.0)" comment. There is no Add-Type, P/Invoke or FFI. |
| Hard limit: never taskkill an exited pid | **Met, with a residual window** | The `if (!(isWin && exited))` guard is unchanged, and the retry is gated on the same `exited`. The libuv claim holds: Node closes the process handle in `onexit` and libuv runs `CloseHandle` in the endgame, after 'exit'. So while `exited` is false the pid can't be reused. The residual window is the same one the first attempt has always had (M1). The report rightly declined the "always taskkill after exit" suggestion. |
| Hard limit: no process enumeration | **Met** | No enumeration was added, and `endpointActivityGuard` is green. taskkill by pid is the existing, allowed kill. |
| Hard limit: main stays async | **Met** | No new *Sync calls. The existing quit `spawnSync` is re-tagged `shutdown`, and the async spawn moved to `taskkillOnce > new Promise` (`user-action`). `mainThreadScan` is green. |
| 100% coverage on the changed lines | **Met** | Verified above. |
| No new user-facing strings | **Met** | The two new lines are `console.warn` diagnostics only. The stop notes are unchanged. |
| installer-update gate | **Unaffected** | No installer, build or update file is touched. |

## Findings

### Critical

None.

### Important

**I1. The sign-in session ends its PTY root straight after starting the background tree kill, so taskkill runs against a dead root whose pid may already be free. Pre-existing, outside PRC; this is what report concern 2 shows.**
- **Where:** `src/main/signInSession.ts:233-240` (`end()`), wired through `src/main/accountsIpc.ts:1369` (`killTree: (pid) => { killProcessTree(pid) }`).
- **Trigger:** any hidden sign-in session that ends while its CLI is still running: success, failure, timeout, its window closing, or app quit through `endAccountSignIns`. On Windows:
  1. `deps.killTree(s.pty.pid)` starts taskkill asynchronously. taskkill.exe takes 1 to 2 s to start and walk the tree.
  2. `s.pty.kill()` runs on the next line, synchronously. node-pty's Windows kill terminates the shell and, in its own words, "releases handles to the process … Process IDs can be reused as soon as all handles to them are dropped" (`node_modules/node-pty/lib/windowsPtyAgent.js:135,163-164`).
- **Effect:**
  - (a) It breaks processTree's one rule ("kill the tree while its root is alive"). taskkill finds the root dead or dying, so `/T` can't reach the CLI's own children, which can be orphaned.
  - (b) The background taskkill targets a pid whose process has just exited and whose handle was just released. That is the pid-reuse hazard the brief forbids, on a path R2 covers: an agent CLI whose tree is ended through processTree.
  - The six `taskkill did not end pid N (exit 255)` lines in `accountsChooserE2eMock` fit this race: taskkill met a tree that was being torn down under it. 128 is taskkill's "not found"; I believe 255 is its "a process in the tree could not be terminated", but I did not run taskkill to confirm the code. Before PRC the same failure was silent. PRC did not cause it, and its new log is doing its job by surfacing it.
- **Fix (accounts owner, follow-up WP):**
  - Make `SessionDeps.killTree` return `endProcessTree(pid, { canRetry: () => !s.exited })`.
  - On Windows, call `s.pty.kill()` only after that promise settles, with a bound of `TASKKILL_TIMEOUT_MS`.
  - Skip `s.pty.kill()` once `s.exited` is true.
  - Add a fake-timer test asserting that `pty.kill` is not called before the tree kill settles.
- Not blocking for PRC: `parallel-common` keeps other WPs' files out of scope, and PRC left this path unchanged.

### Minor

**M1. The retry also fires on taskkill's "not found" (128), the outcome most likely to mean the root is already gone.**
- **Where:** `processTree.ts:152-157`.
- **Trigger:** the first taskkill fails because the wrapper died on its own just before or during it, and the wrapper's 'exit' event has not been dispatched yet, so `canRetry()` still says true.
- **Effect:**
  - The retry can't help, because `/T` can't walk from a dead root.
  - Its taskkill.exe starts about 1 s later. By then the wrapper's 'exit' has run and libuv has closed the handle, so the pid may have been reused.
  - The window is narrow. Exit notifications are queued in the order the processes die, so a wrapper killed by the first taskkill normally sets `exited` before taskkill's own exit is handled. It is the same window the first attempt has always had.
- **Fix:** do not retry when the outcome is 128. Retry only when taskkill could not run (a spawn error or the timeout signal) or exited for another reason. Add one `it` for it.

**M2. On POSIX, a SIGKILL is still armed after SIGTERM got ESRCH, and it fires even if the group is gone by then.**
- **Where:** `processTree.ts:162-167`. The ESRCH test pins this: `kill` is called twice.
- **Trigger:** a stop that finds the group already gone, or a group that dies within the 2 s grace.
- **Effect:**
  - Two seconds later `kill(-pid, SIGKILL)` hits a pgid that no member holds any more.
  - If the pid wrapped around in those 2 s and a new session leader took that number (node-pty uses setsid), a stranger's group would be SIGKILLed.
  - The odds are very low, but this is the POSIX twin of the Windows pid-reuse rule. The comment's guarantee ("not reused while any member lives") does not hold once no member is alive.
  - Pre-existing.
- **Fix:** do not arm the SIGKILL when SIGTERM returned ESRCH, and correct the comment. Optionally return a cancel handle, so `secondOpinionDeliver` can clear the timer on 'close'.

**M3. A second stop during a pending stop starts a second kill chain and restarts the backstop.**
- **Where:** `secondOpinionDeliver.ts:128-149`.
- **Trigger:** the deadline fires, then the caller aborts before `close` (or the other way round).
- **Effect:**
  - Two concurrent taskkill chains, up to four taskkills.
  - Possibly two "did not end" lines for one stop.
  - The backstop moves to `settleMs` after the second stop. It is still bounded, at most about 2 × `STOP_SETTLE_MS` after the first stop.
  - Pre-existing.
- **Fix:** if `stopReason !== null && !sync`, return early. Keep the quit path, which must still run the synchronous kill.

**M4. The async taskkill's `timeout` adds a ref'd timer.**
- **Where:** `processTree.ts:113`.
- **Effect:** Node's `spawn({ timeout })` arms a non-unref'd `setTimeout`, which is cleared on 'exit'. `tk.unref()` does not cover it, so a pending taskkill keeps the event loop alive for up to 10 s.
  - Harmless in Electron main, where quit does not wait for the loop.
  - The test titled "does not hold the app open for it" covers only the child handle.
- **Fix:** none needed, or reword the test title or comment.

**M5. The report leaves out one caller.**
- `terminalTreeKill.ts:70` (POSIX terminal close) also calls `killProcessTree`.
- It now logs non-ESRCH group failures, which is fine.
- The report names only accountsIpc.

## Test quality

- **Strong:**
  - `scriptedTaskkill` drives real `exit` and `error` event sequences, including an error followed by an exit, a hang, and a timeout signal.
  - The retry-count, log-once, throwing-`canRetry` and no-retry-at-quit cases each fail if their branch is removed.
  - The deliver tests use the real `killProcessTree` with only the spawn faked, which proves the wiring: two spawns, one log, the run still pending, settled by the backstop.
  - `canRetry` is asserted to flip on 'exit' and after `stopAll`.
  - The real-process `endProcessTree` test ends a real two-level tree, with liveness checked by `process.kill(pid, 0)` on self-reported pids. There is no enumeration.
- **Would pass without the fix:**
  - The real-process Windows test "a taskkill that cannot run is tried once more…" asserts only that one ENOENT line is logged and the run settles. Its title claims a retry, but with the retry removed it still passes. Wrap the deps `spawn` to count calls (expect 2), or retitle it. The retry is proven elsewhere (the unit tests and the "fails twice" deliver test), so this is cosmetic.
  - "keeps a stopping run in reach of the quit…" also passes on the base. The report says so ("no explicit test" before). It is a useful pin, not a regression test.
- **Gaps:**
  - No test covers a second stop during a pending stop (M3).
  - The ESRCH test pins the M2 behaviour as correct.
  - Nothing tests the sign-in ordering (I1), but that is outside the WP.
- **Leaks:** fake timers are restored in `afterEach`. The real-timer SIGKILL test clears its own timer. The hang test leaves a never-settling promise with no timer, which is harmless.

## Verdict

**APPROVE for PRC (0 Critical, 1 Important, 5 Minor).** The brief's three items and its hard limits are met. Coverage is 100% on both changed files, the gates are green, and there are no new strings. Wait on exit, the gated retry, the log, ownership until close or the backstop, the bounded hung taskkill and the POSIX log-once rule all hold, and the pid-reuse ruling is respected, with only the pre-existing narrow window left.

I1 is real but pre-existing and in another WP's files. Open it as a follow-up before 2.0, because it is an R2 path. Report concern 2's log lines are its symptom, not a PRC regression. M1 and M2 are cheap hardening worth folding into a PRC fix round if one happens. M3 to M5 are optional.
