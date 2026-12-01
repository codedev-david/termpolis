# PRC re-review, fix round 1 (55d824b2..674815a3)

Worktree `termpolis-prc`, branch t16/prc, two commits. Read only; nothing in the worktree was edited.

## Verdict: NEEDS FIXES

| Severity | Count |
|---|---|
| Critical | 0 |
| Important | 1 |
| Minor | 5 |

The round-0 findings are all fixed. The R2 path is correct for a cancel made while the app keeps running. Only one requirement fails: when the host or the app dies, nothing ends the labelling tree. On macOS and Linux that tree is now a detached process group, so it outlives the host. That is finding R1-I1.

## Round-0 findings

| Id | Status | Evidence |
|---|---|---|
| I1 (signInSession killed the PTY right after starting the async tree kill) | Fixed | `endTree` waits for `killTree(pid, () => !s.exited)` to settle before `killPty`. `onExit` sets `s.exited` before the ended check, so canRetry stays true while the CLI lives. At quit, `end(s, deps, true)` runs `killTreeNow` (sync taskkill) and then `killPty`. `endSignIns` also closes the PTYs still in `ending`. Tested in "tree first, then PTY" and in mainSecondOpinionStop (`['tree','pty']`). |
| M1 (retry on exit 128) | Fixed | The retry needs `outcome !== 0 && outcome !== TASKKILL_NOT_FOUND`. A processTree test asserts a single spawn on 128. |
| M2 (SIGKILL armed after ESRCH) | Fixed | `groupSignaller` returns `'gone'` on ESRCH, and no SIGKILL timer is armed for it. Tested. |
| M3 (a second stop started a second kill chain) | Fixed | `stop()` returns early when `stopReason !== null && !sync`. A join test shows one chain. |
| M4 (ref'd spawn-timeout timer) | Fixed | Answered in a comment: Node's spawn `timeout` timer is internal, and taskkill exits long before it fires. Acceptable. |
| M5 (report missed the terminalTreeKill caller) | Fixed | The caller is now listed in the report. |
| Test note (real-process retry test did not count spawns) | Fixed | secondOpinionDeliver.process counts spawns. The grandchild is detached on Windows only, so it really escapes the stand-in's job. |

## R2: Cancel ends claude's whole tree

| Check | Result |
|---|---|
| Signal reaches the host | Yes. `worldClaudeExec(root, signal)` → `execCaptureOffThread(..., {tree:true}, signal)` → `send()`. `onAbort` posts `{kind:'cancel', id}`. procHostTransport passes messages through unchanged. |
| Cancel keyed by request id | Yes. The host keeps `inFlight: Map<id, AbortController>`. `nextId` is module-level and monotonic, and is not reset when the host restarts. A stale cancel therefore cannot hit a new request on a restarted host. |
| Cancel before the spawn | `send()` returns cancelled at once when the signal is already aborted, so nothing is posted or spawned. Inside the host, `runExec` checks `signal.aborted` before it calls execFile. |
| Cancel after the exit | Once the request is answered its id is deleted in `.finally`, so a late cancel finds nothing. Between the child's exit and its close, the run settles as cancelled, and on Windows `canRetry` / `!exited` skips taskkill. |
| 3 s backstop always settles | Yes. `stop()` always arms `TREE_STOP_SETTLE_MS`, whatever `endTree` does. `CLIENT_TIMEOUT_SLACK_MS` (5 s) is longer than the backstop. |
| No labels after a cancel, partial stdout included | Two guards: the host answers `stdout: ''` with ABORT_ERR, and `worldClaudeExec` returns `{stdout:'', code:1}` when `signal.aborted` after the await. The gate also returns null. A timeout keeps its stdout, as before. |
| Requests without tree mode unchanged | Yes. The spawn options are `{ ...base, shell: false }` exactly as before. `execCaptureOffThread` forwards the signal only for `opts.tree`. |
| Host crash or restart mid-run: no hung promise | Yes. `onHostExit` rejects every pending call. |
| Host crash or restart mid-run: no orphan | **No on macOS and Linux.** See R1-I1. |
| Windows: taskkill /T only while the child lives, no pid reuse | Yes. Node closes the child's handle only after `exited` turns true, so the pid cannot be reused while canRetry is true. taskkill is skipped once the child has exited. |
| POSIX: detached group created and signalled | Yes. `detached: !isWin` makes claude a group leader (setsid), and `endProcessTree` signals `-pid`, TERM and then KILL after the grace period. A detached child does **not** die when Electron quits. See R1-I1. |
| Real-process tests fail without the tree kill | Yes, by reading the code. On POSIX the grandchild shares the stand-in's group, and `child.kill` hits only the stand-in. On Windows the grandchild is detached, outside the stand-in's job: `child.kill` leaves it alive, while `taskkill /T` reaches it by parent pid. Without R2 at all, the cancel test waits for the 60 s timeout and fails its 20 s bound. |
| EDR | No process enumeration was added. The diff adds no `*Sync` calls on main. The quit-time `killTreeNow` uses the existing `killProcessTree({sync:true})`, which was already allowlisted. `git diff --stat` shows the main-thread allowlist, mainThreadScan and endpointActivityGuard untouched. |
| Coverage | 100% lines, branches and functions on procHost.ts, procClient.ts, processTree.ts, secondOpinionDeliver.ts and signInSession.ts (99.85% statements). The one uncovered statement is procClient.ts:112, `restartTimes.shift()` in `withinRestartBudget`. `git blame` dates it to 26c7a557 (2026-09-17), and the diff does not touch that function, so the gap is pre-existing. |
| Elapsed-time assertions | One wall-clock bound (`< 20_000`). It is loose, and only flaky on a stalled runner. See R1-M2. |

## Findings

### R1-I1 (Important): a dead or quitting proc host leaves claude's detached group running on macOS and Linux
`src/main/procHost.ts:186` (`detached: !isWin`), and the host's `parentPort` block at 247-275.

The tree is ended only by `stop()` inside the host. When the host goes away (crash, restart budget, or the app's quit) nothing ends it:

- **Quit order:** before-quit runs `worldClient.dispose()`, which aborts the signal and posts `cancel`. `shutdownProcHost()` then calls `child.kill()` (SIGTERM) straight away. The host has no SIGTERM or `exit` handler for its `inFlight` runs, so the cancel races the SIGTERM. When SIGTERM lands first, no group signal is ever sent.
- **Crash or restart:** `onHostExit` rejects the promise, which is good, but nobody signals `-pid`. The host-side timer that would have ended the run died with the host.
- **Effect:** because the group is detached (its own session), claude also escapes the terminal's SIGHUP and SIGINT. It keeps spending tokens until it finishes on its own, and it may then die on EPIPE without ever writing. The label is discarded either way, so the damage is cost and a stray process, not wrong data.

Before R2, POSIX also leaked the grandchildren, so this is not a regression. It still fails the controller's requirement that a proc-host crash or restart mid-run leave no orphan, and it ties into "Cancel stops the AI".

Windows is mostly safe: claude itself is not detached, so libuv's KILL_ON_JOB_CLOSE job ends it with the host. A grandchild that broke away from that job is the existing Job Object item deferred in the report.

Fix, either of:
- **(a)** In the host, register `process.on('SIGTERM')` and `process.on('exit')` and synchronously `process.kill(-pid, 'SIGKILL')` every tree in flight. Keep the pids in a Set next to `inFlight`.
- **(b)** Have the host report each tree pid to main in a `{kind:'started', id, pid}` message. On host exit, and in `shutdownProcHost`, main calls `process.kill(-pid, 'SIGKILL')` for every pending tree id.

Both use `process.kill`, with no spawn and no enumeration, so they are EDR-clean. (b) also covers a hard host crash, which (a) cannot. Add a fake-child test for whichever path is chosen.

### R1-M1 (Minor): the routing test does not prove that cancels stay with their own id
`tests/electron/procHost.tree.test.ts:170`. The test sends `cancel 99` and then `cancel 7`. It only asserts `endProcessTree` was called after 7. A bug where any cancel aborts every run would pass. Assert `expect(H.endProcessTree).not.toHaveBeenCalled()` after the `cancel 99` line, and that the call count stays at 1 after the late `cancel 7`.

### R1-M2 (Minor): a wall-clock bound in the real-process cancel test
`tests/electron/procHost.process.test.ts:116`, `expect(Date.now() - t0).toBeLessThan(20_000)`. The 20 s margin over the 3 s backstop makes a flake unlikely. But the assertion only proves that something settled, and the backstop would satisfy it on its own. The pid-file liveness checks are the real proof. Consider dropping the bound, or keep it and say in a comment that it only guards against the 60 s timeout path.

### R1-M3 (Minor): a 3 s exec timeout in the real-process timeout test
`tests/electron/procHost.process.test.ts:123`, `timeout: 3_000`. On a slow CI runner, cold `node` startup plus writing the pid file can come close to 3 s. readPids then throws, and the test fails, perhaps leaving the grandchild alive. Use 8-10 s, or wait for the pid file before the timeout is armed.

### R1-M4 (Minor): a POSIX group signalled after its leader has exited
On Windows, `canRetry: () => !exited` blocks the kill, but on POSIX `endProcessTree` still signals `-pid` after the leader has exited. That is the intended behaviour, since the group's other members must still die. The window in which the pgid could be reused is narrow: the group id lives until the last member leaves, so reuse needs the whole group gone and the pid recycled within milliseconds. This is the same risk round 0 accepted for M2. Note it in the module comment so nobody "fixes" it by also gating POSIX on `exited`.

### R1-M5 (Minor): quit closes pending sign-in PTYs while an earlier async taskkill may still be running
`signInSession.ts` `endSignIns`. A session already in `ending` (async `endTree` started before quit) has its PTY closed at once by `endSignIns`. The async taskkill it started may not have reached the tree yet. The quit window is short, and the PTY close hands conpty's own kill to the tree's root. The leftover risk is a grandchild that broke away. Either run `killTreeNow` for those sessions as well, or say in a comment why it is skipped.

## Out of scope (code outside the diff)

- `runExec`: when `execFile` throws synchronously (for example EINVAL when spawning a `.cmd` without a shell on newer Node), `runExec` rejects instead of answering a ProcError. That code predates this diff.
- In-process fallback (as the report notes): when the host is unavailable, tree-mode `runExec` runs on main, and its kill path then uses async taskkill on main. That is EDR-clean and non-blocking. The earlier concern is noted, not reopened.

## Verification run

Run in the worktree after `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER`, with Git's cmd folder at the front of PATH.

- procHost.tree, procHost.process, procHost, procClient, processTree, secondOpinionDeliver, secondOpinionDeliver.process, signInSession and signInSessionPty together: 9 files, **248 passed**. Scoped coverage on the 5 touched sources: lines 100%, branches 100% (482/482), functions 100%, statements 99.85% (the single miss is procClient.ts:112, which is pre-existing).
- Each run alone: mainSecondOpinionStop **11 passed**, mainThreadScan **23 passed**, endpointActivityGuard **8 passed**, accountsChooserE2eMock **35 passed** (no output line mentions taskkill).
- `git diff 55d824b2..674815a3 --stat` on the main-thread allowlist, mainThreadScan and endpointActivityGuard: empty.
- No added line in `src/main/*.ts` contains `Sync(`, `spawnSync`, `execSync` or an enumeration command.
- The stray `AttachConsole failed` traces in the output come from node-pty's console-list agent, after a PTY test has already ended its shell. They are pre-existing noise and do not fail any test.
