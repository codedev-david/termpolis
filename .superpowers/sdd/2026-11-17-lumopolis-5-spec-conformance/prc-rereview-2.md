Verdict: APPROVE (C0 / I0 / M3)

# PRC re-review 2 (fix round 2, 674815a3..799925d1, worktree termpolis-prc, branch t16/prc)

Scope: the fix diff only, checked against the open findings in `prc-rereview-1.md`. PRC2 (`job-object-design.md`) is out of scope.

## Open findings

| Finding | Verdict | Evidence |
|---|---|---|
| R1-I1 (Important): a host crash or app quit leaves a POSIX tree group running | ADDRESSED | Two layers. Host side: `installHostExitHandlers` at procHost.ts:298-313 (SIGTERM, SIGINT and disconnect run a guarded `leave()`, the `exit` handler SIGKILLs every group still unanswered), installed at procHost.ts:351. Main side: the host reports each group in a `tree` message (procHost.ts:220-226, 264-265), and procClient tracks it (validated at :208-209, forgotten on its result at :214). `onHostExit` ends the dead host's groups at :182-185 (wired at :225). `shutdownProcHost` ends them at :171. `endProcHostGroupsNow` (:115) SIGKILLs everything left at will-quit (index.ts:6034). A crashed host can never answer, so main's SIGTERM is always followed by the armed SIGKILL (:94-102). |
| R1-M1: cancel routing not proved | ADDRESSED | procHost.tree.test.ts asserts `not.toHaveBeenCalled` after `cancel 99`, that the run is not answered after the backstop, and that a late `cancel 7` leaves the call count at 1. Mutation (cancel aborts every run) fails 1 test. |
| R1-M2: wall-clock bound in the real-process cancel test | ADDRESSED | The bound is gone. The stand-in writes `labeller up` to stderr and the test asserts it. The grandchild inherits the pipes, so the callback can only fire once the whole tree has let go of them, which the old backstop could not produce. |
| R1-M3: timeout test too tight and too weak | ADDRESSED | 10 s, with the message `timed out after 10000ms`, the stdout `half an answer` and the stderr asserted. |
| R1-M4: undocumented stop()/tree contract | ADDRESSED | Comments above `stop` (procHost.ts about 200-207) and on the `tree` option. |
| R1-M5: a sign-in being ended at quit escapes the sync kill | ADDRESSED | `endSignIns` (signInSession.ts about 557-567) now runs `killTreeNow(s.pty.pid)` for each session in `ending` that has not exited, then `killPty(s)`. Two new tests and one changed. Mutation (drop that kill) fails 1 test. |

## Focus areas

### (a) Pid reuse
- Main only signals groups the host reported and has not yet answered, plus main's own fallback groups (`treeGroupsInFlight()`). The `tree` message is posted synchronously at spawn, on the same ordered port and before the result, so a result always forgets its group before it can be signalled.
- Accepted narrow window: the host crashes right after posting a result, and its `exit` event reaches main before the result. Any member still alive keeps the pgid reserved. If every member is gone, reusing that pid within milliseconds needs a pid wraparound. That is acceptable.
- See M-new-1 for the reverse ordering, a `tree` message delivered after `exit`.

### (b) Host signal handlers
- `leave()` is guarded by `leaving`, so nothing exits twice. With no groups it exits at once, the same as the default. Otherwise it sends SIGTERM to each group and exits on a ref'd timer at `TREE_KILL_GRACE_MS` (2000 ms, processTree.ts:30), so it cannot hang past the grace. The `exit` handler sends SIGKILL to whatever is left and clears the set.
- Windows tracks no groups, so SIGINT and SIGTERM exit at once, as before.
- Electron's utilityProcess kill on POSIX sends SIGTERM and then, through Chromium's EnsureProcessTerminated, SIGKILL after about 2 s. That is about the same as the host's grace, so at quit the host's own `exit` handler may never run. Main's will-quit SIGKILL covers that case, so it is not a defect.
- Not verified: whether Electron hands SIGTERM to the Node handler inside a utilityProcess. Main's layer covers it either way.
- `disconnect` is very likely dead in production (M-new-2).

### (c) EDR
- The only new production signal is `process.kill(-pid)` (`signalProcessGroup`, processTree.ts:156). The added src/main lines contain no spawn, exec, execFile or *Sync call, and they list nothing.
- `git diff --stat` over the mainThreadScan, endpointActivityGuard and allowlist files is empty.
- I ran each guard suite alone. mainThreadScan passed 23/23 and endpointActivityGuard passed 8/8.
- The `killTreeNow` added in `endSignIns` is the existing, allowlisted sync taskkill path, bounded by SYNC_TASKKILL_TIMEOUT_MS. It runs only for sessions in `ending`, usually 0 or 1.
- Test-only: an esbuild bundle, plus spawnSync taskkill on the test's own stand-ins (Windows afterEach, only for pids not yet seen dead). That is the same pattern existing tests use.

### (d) Quit path
- The order is: before-quit, where `worldClient.dispose()` (index.ts:5967), then `shutdownProcHost()` (5978), then `shutdownPtyHost()` (5980) run; then will-quit, where `secondOpinionRuns.stopAll()` (6027), then `endAccountSignIns()` (6029), then `try { endProcHostGroupsNow() } catch {}` (6034) run, all before the 5 s unref'd watchdog.
- `endProcHostGroupsNow` is a sync loop of `process.kill` and cannot block.
- On POSIX, will-quit's preventDefault while shells are still running postpones the SIGKILL to the second will-quit, which still runs it.
- The extra sync taskkills for sign-ins are each bounded.
- Nothing here can block quit indefinitely.

## New findings (Minor only, no Critical or Important)

- **M-new-1. A `tree` message that arrives after the host's `exit` is tracked under a dead host.** Neither Node nor Electron guarantees that a child's last message reaches the parent before its exit event. If a host dies right after spawning, the late `tree` message stores a group whose host has already exited. `onHostExit` has already run, so that group is never ended until will-quit. Suggested fix: mark a transport as exited in `onHostExit`, and end at once any group reported for an exited transport.
- **M-new-2. The `disconnect` handler is effectively dead in production.** A utilityProcess has no Node IPC channel, and Electron's ParentPort only emits `message`, so `process.on('disconnect')` should never fire. When the browser process dies, a Chromium child is usually torn down without running Node's exit handlers. The real-process test drives this through `child_process.fork`, which proves a path the real host does not take. `prc-report.md` overclaims when it says the host ends its groups on "the loss of its parent". A hard crash of main is outside the requirement, but the report and the comment should say what is actually covered, or the test should note that it only covers the fork harness.
- **M-new-3. An answered group is never escalated to SIGKILL.** `leave()`, `endGroup` and shutdown send SIGTERM, but the run's result forgets the group and so cancels its SIGKILL. A member that ignores SIGTERM and no longer holds the run's pipes survives whenever the answer arrives before will-quit, and closing the window can take hundreds of ms. That is weaker than `stop()`'s `endProcessTree`, which always escalates. Suggested fix: when `leave()` exits, SIGKILL every group it sent SIGTERM to (pid reuse within the grace is the same window processTree already accepts). Or keep a group signalled after its answer until its SIGKILL timer fires.

## Do the new tests fail without their fixes?

I mutated each fix and ran its suite. The worktree was restored after each mutation, and `git status` was clean afterwards.

| Mutation | Suite | Result |
|---|---|---|
| Drop `forgetGroup(msg.id)` on a result | procClient.test.ts | 2 failed |
| Drop `endGroupsOf()` in shutdown | procClient.test.ts | 2 failed |
| Cancel aborts every run | procHost.tree.test.ts | 1 failed |
| Drop `killTreeNow` for sessions in `ending` | signInSession.test.ts | 1 failed |
| Host `exit` handler sends nothing | procHost.tree.test.ts | 4 failed |

The other tests fail without their fixes by construction:
- The mainSecondOpinionStop will-quit test (killSpy on `-PID_B`) fails without the index.ts call.
- The host handler tests need `installHostExitHandlers`.

POSIX real-process tests (procHost.exit.process.test.ts, judged by reading):
- SIGTERM: without the handlers, the default SIGTERM kills the host and leaves the detached group alive, so the test fails.
- `disconnect`: without the handler, the host stays up, held by its child handle, so the test fails.
- Killed outright: without main's `endGroupsOf`, the orphaned labeller survives.
- The Linux zombie check (`/proc/<pid>/stat`) is sound.
- The grandchild is not detached and inherits stdio, so a dead grandchild and closed pipes are both checked.

**These tests are skipped on Windows and still need a Linux and macOS run before merge.**

## Test runs and coverage

- Scoped run: procHost, procHost.tree, procHost.process, procHost.exit.process, procClient, processTree, secondOpinionDeliver, secondOpinionDeliver.process, signInSession and signInSessionPty, with coverage on the 5 changed sources.
  - The suites pass.
  - Coverage: statements 99.86% (744/745), branches 100% (523/523), functions 100% (140/140), lines 100% (579/579).
  - The run printed node-pty `conpty_console_list_agent` stack traces. These are the known Windows ConPTY teardown noise, not failures.
- mainSecondOpinionStop alone: 12/12. mainThreadScan alone: 23/23. endpointActivityGuard alone: 8/8.
- The one uncovered statement is procClient.ts:178, `restartTimes.shift()` inside `withinRestartBudget`. It is pre-existing code, blamed to 26c7a557 (2026-09-17), not touched by this diff, and was accepted in round 1. It is acceptable: the repo gate is 97/96/95/96, and every line, branch and function in the changed code is covered. Optionally, one fake-timer test that ages out a restart would close it.
