# PRC report: agent process cleanup on Cancel and timeout (Ask finding A2)

Worktree `C:\Users\DavidEngelhart\repos\termpolis-prc`, branch `t16/prc`, base `5838418f`. Not pushed.

## Commits

- `55d824b2` lumopolis: a Cancel or timeout now waits for taskkill to exit, retries a failed one once while the wrapper is still alive and ours, and logs a kill that stays unconfirmed (pid and code); POSIX logs a failed group signal unless it is ESRCH; the run stays in the quit's reach until its pipes close or the settle backstop fires

## Changes by file

- **`src/main/processTree.ts`** (rewritten, same public `killProcessTree` signature)
  - New `endProcessTree(pid, opts, deps): Promise<boolean>`, the async stop.
    - **Windows:** runs taskkill `/pid N /T /F`, waits for its `exit` or `error`, and resolves `true` only on exit code 0.
      - On any other outcome (a non-zero exit, a spawn error, a throw, or a timeout signal), it runs taskkill once more, but only if `opts.canRetry?.()` returns true. A throwing `canRetry` counts as no.
      - If the last attempt fails, it logs one line: `[processTree] taskkill did not end pid <n> (exit <code>)`.
    - **POSIX:** sends SIGTERM to the group, then SIGKILL after `TREE_KILL_GRACE_MS` on an unref'd timer. ESRCH counts as success and is not logged. Any other errno is logged once per kill: `[processTree] <signal> did not reach process group <n> (<code>)`.
  - `killProcessTree` keeps its boolean signature for all callers.
    - The async path starts `endProcessTree` in the background (`void`).
    - The quit (`sync: true`) path still runs one `spawnSync` taskkill, or a group SIGKILL on POSIX. It now logs a failure (status, error code or signal) instead of swallowing it, and does not retry (see Rulings).
  - Async taskkill now has `timeout: TASKKILL_TIMEOUT_MS` (10 s, same as the sync one), so a taskkill that hangs ends, settles and is logged.
  - New exports: `endProcessTree`, `TASKKILL_TIMEOUT_MS`, `TaskkillChild`, `KillTreeOptions.canRetry`, `KillTreeDeps.log`.
  - One-line gap comment: no Job Object (KILL_ON_JOB_CLOSE) or Linux cgroup, so a grandchild that detaches or calls setsid outlives a stop.
- **`src/main/secondOpinionDeliver.ts`**
  - `stop()` passes `canRetry: () => !exited && !killedAtQuit` to the kill. `killedAtQuit` is set before a sync (quit) kill, so a retry never races or follows the quit's own taskkill.
  - The `if (!(isWin && exited))` guard is unchanged. It and `canRetry` together mean taskkill never targets an exited wrapper's pid: libuv holds the process handle until Node's 'exit' event, so the pid can't be reused while `exited` is false.
  - Ownership is unchanged and now documented. The run leaves `running` (and so quit's `stopAll` reach) only on 'close' (wrapper exited and its stdio pipes closed) or the `STOP_SETTLE_MS` backstop. A confirmed taskkill alone does not release it.
- **`tests/electron/main-thread-allowlist.json`**: the async spawn moved from `killProcessTree` into `taskkillOnce > new Promise` (tag `user-action`). `killProcessTree` keeps only the quit-time `spawnSync` (tag `shutdown`). No new *Sync calls.
- **Tests:**
  - `tests/electron/processTree.test.ts` (rewritten).
  - `tests/electron/secondOpinionDeliver.test.ts`: `canRetry` in the kill expectations, plus a new describe "a kill that is not confirmed".
  - `tests/electron/secondOpinionDeliver.process.test.ts`: a real-tree end, and a real failing taskkill on Windows.
  - `tests/electron/mainSecondOpinionStop.test.ts`: the async taskkill opts now carry the timeout.

Other agents' files: none touched. `accountsIpc.ts` calls `killProcessTree(pid)` unchanged. It now gets the awaited, logged background kill, with no retry because it passes no `canRetry`.

## Scenario rows

| Row | Before | Now |
|---|---|---|
| A2 (b) silent taskkill failure | PARTLY: errors ignored (unref + try/catch), nothing logged | **Fixed.** Taskkill's exit is awaited. A failure is retried once while the wrapper is alive and ours, then logged once (pid and code). A hung taskkill ends after 10 s and is logged. The stop result is still only "stopped" on 'close' or the backstop. |
| A2 ownership until confirmed | Run left `running` on 'close' or the backstop (no explicit test) | **Fixed and tested.** A stopping run stays in quit's reach until the backstop, and `stopAll` during a pending stop reaches it. |
| A2 (c) POSIX | Group kill, errors swallowed | **Fixed.** Group kill kept. ESRCH is fine. Any other errno is logged once per kill. The setsid escape is out of scope. |
| A2 (a)/(d) detached grandchild, dead parent (Job Object) | Gap | **Out of scope for 2.0** (controller ruling). A one-line comment in `processTree.ts` names it. |

## Rulings

- Ruling: the quit-time (sync) kill is logged but not retried — the wrapper's 'exit' event can't arrive while the main thread blocks in `spawnSync`, so there's no proof the pid is still ours, and quit can't afford a second 10 s wait — cost if wrong: a failed taskkill at quit leaves the tree running, now logged instead of silent.
- Ruling: a retry is allowed only while `!exited && !killedAtQuit` — before 'exit', libuv holds the process handle and Windows can't reuse the pid. After a quit kill, the quit owns the tree — cost if wrong: a failure right as the wrapper exits isn't retried. It is still logged.
- Ruling: I did not follow the review's "always run taskkill on stop, even after the wrapper exits" — the brief's hard limit (never taskkill an exited pid) wins, because of pid reuse — cost if wrong: a detached grandchild that outlives the wrapper is still missed, the same as the Job Object gap.
- Ruling: "stopped" stays 'close' (exit plus pipes closed) or the `STOP_SETTLE_MS` backstop, never "taskkill said 0" — a process outside the tree can still hold a pipe, and the backstop keeps the UI bounded — cost if wrong: none for the UI. At most a 3 s wait that was already there.
- Ruling: the async taskkill gets a 10 s timeout, the same value as the existing sync one — a taskkill that hangs would otherwise never settle or log — cost if wrong: a taskkill slower than 10 s on a loaded box is logged as `exit SIGTERM` and retried once.
- Ruling: the log line fires whenever the final attempt fails, even if the wrapper exited in between — a failed kill is exactly what the brief wants visible — cost if wrong: an occasional log line for a tree that then died anyway.
- Ruling: no Job Object, no cgroup, no Add-Type or P/Invoke — controller ruling (signing and EDR risk) — cost if wrong: a rare orphaned agent process after Cancel when a CLI detaches a grandchild. The answer is still dropped.

## Tests

Env: `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER; export PATH="/c/Program Files/Git/cmd:$PATH"`.

- `npx vitest run tests/electron/processTree.test.ts tests/electron/secondOpinionDeliver.test.ts`: 93 passed.
- `npx vitest run tests/electron/secondOpinionDeliver.process.test.ts tests/electron/askCancel.process.test.ts`: 6 passed (real processes; includes the real failing taskkill on Windows).
- `npx vitest run tests/electron/mainSecondOpinionStop.test.ts` (alone): 11 passed.
- `npx vitest run tests/electron/mainThreadScan.test.ts tests/electron/endpointActivityGuard.test.ts`: 31 passed.
- `npx vitest run tests/electron/accountsUiE2eMock.test.ts tests/electron/terminalTreeKill.test.ts tests/electron/signInSessionPty.test.ts`: 23 passed.
- `npx tsc --noEmit -p tsconfig.node.json` and the test config: clean. `npx eslint` on the changed files: 0 errors.
- Full suite: `npx vitest run --coverage --maxWorkers=4`: 1113 files, 30665 tests: 30588 passed, 64 skipped, 13 failed in 4 files (4590 s). Global coverage is 99.28 statements, 98.57 branches, 98.96 functions and 99.64 lines, all over the 96/95/96/97 gates. All 13 failures are load timeouts in real-process suites:
  - `endpointActivityGuard` 4 and 4a (34 s and 51 s): alone, 8/8 pass.
  - `codeIngest` submodule case: alone, 26/26 pass.
  - `worldGitHttps` (2): alone, 5 pass and 3 skipped.
  - `accountsChooserE2eMock` (8 cases, real PTY): fails on the base too, see Concerns.
- Coverage of the changed files: `src/main/processTree.ts` is 56/56 lines, 59/59 branches and 18/18 functions. `src/main/secondOpinionDeliver.ts` is 65/65 lines, 44/44 branches and 19/19 functions (lcov from the full run).

## Wording list

None. The two new lines are internal `console.warn` diagnostics (pid and exit code only, nothing sensitive), never shown in the UI:
- `[processTree] taskkill did not end pid <n> (exit <code>)`
- `[processTree] <signal> did not reach process group <n> (<code>)`

## Concerns

- `tests/electron/accountsChooserE2eMock.test.ts` (real PTY, gitbash) has 4 tests that fail under load, each after 2 retries:
  - the Claude Code rate-limit menu
  - the swarm worker restart
  - an agent that ignores its exit command
  - the Codex `/quit` resume
  
  They fail the same way on the base with my changes stashed, so they are not caused by this WP. In the loaded full run, 8 of its cases failed the same way, the 4 above included. None touch `secondOpinionDeliver`, and `processTree` is reached only through `accountsIpc`'s unchanged background kill. The "identity checks" case timed out once and passes alone.
- In the full run, `accountsChooserE2eMock` printed `[processTree] taskkill did not end pid <n> (exit 255)` 6 times. These come from `accountsIpc.ts`'s `killTree` (the sign-in and agent PTY sessions), whose failed taskkills used to be silent. Its behavior is unchanged (no `canRetry`, so no retry). The new line just makes those failures visible. Whether exit 255 there means "already gone" or a real leftover is outside this WP.
- Process note: for the base comparison I used `git stash` / `git stash pop` once, before the coordinator's no-stash rule arrived. Afterwards the stash list was empty and the worktree diff was exactly my 7 files, so I popped only my own entry. I have not used stash since.
- The Job Object and cgroup gap stays open by ruling. A CLI that detaches a grandchild can still leave an orphan after Cancel.

## Fix round 1

Status: **DONE_WITH_CONCERNS**. The concerns below are pre-existing or deferred by ruling. Two commits on `t16/prc`, not pushed:
- `43f67f84` lumopolis: a hidden sign-in ends its CLI's tree before it closes the PTY, and the tree kill is tightened (PRC fix round 1)
- `674815a3` lumopolis: cancelling a world's labelling run ends claude's whole tree in the proc host, and the run settles as cancelled with nothing labelled (R2)

### Review items (43f67f84)

- **I1, fixed.** `signInSession` now waits for the tree kill to finish before it closes the PTY.
  - `SessionDeps.killTree(pid, canRetry)` returns `endProcessTree(pid, { canRetry })`, so a retry happens only while the session's CLI has not exited.
  - `endTree` calls `killPty` only after that settles. processTree's own 10 s taskkill timeout bounds the wait.
  - At quit (`endSignIns`), the new `killTreeNow` runs the synchronous kill first, then closes the PTY. PTYs whose background kill is still pending are closed too.
  - A PTY is never killed twice (`ptyKilled`).
  - Tests: a fake-timer ordering test (no `pty.kill` before the tree kill settles), the quit order `['tree','pty']` in `mainSecondOpinionStop`, and the agy "/exit box gone" case.
  - **Effect:** `accountsChooserE2eMock` now passes 35 of 35 with **0** `taskkill did not end` lines (round 0 had 6, all `exit 255`). The other source of such lines in the accounts suites was the test helper `tests/electron/_realPty.ts` `RealTerminal.kill()`, not product code.
- **M1, fixed.** A taskkill that exits 128 ("not found") is never retried (`TASKKILL_NOT_FOUND`). There is a new test for it. The `canRetry: false` test now uses exit 1, so it still proves the gate.
- **M2, fixed.** `groupSignaller` returns `'sent' | 'gone' | 'failed'`. When SIGTERM gets ESRCH, no SIGKILL is armed. The comment now says a pgid is safe only while a member is alive. The ESRCH test asserts one call, `[[-700,'SIGTERM']]`, and no pending timer.
- **M3, fixed.** A second stop that is not the quit, arriving during a pending stop, joins the first (`if (stopReason !== null && !sync) return`). There is one kill chain, the backstop keeps its time, and the first reason is kept. The quit still runs its synchronous kill. New test: a cancel during the deadline stop makes one `killTree` call and settles with the deadline note.
- **M4, reworded.** The timer behind Node's `spawn({ timeout })` is internal and can't be unref'd, and dropping it would lose the bound on a hung taskkill. The test is now titled "listens for a taskkill that fails to start, and unrefs its child handle". A comment at the spawn says the timer can hold the event loop for up to 10 s, which is harmless in Electron main.
- **M5.** The callers of `killProcessTree` / `endProcessTree` are:
  - `secondOpinionDeliver.ts:80`: Second Opinion and `termpolis exec`.
  - `accountsIpc.ts` → `signInSession.ts`: now `endProcessTree` with `canRetry`, plus `killProcessTree({ sync: true })` at quit.
  - `terminalTreeKill.ts:70`: POSIX terminal close. It now logs group failures other than ESRCH, and gets no retry.
  - `procHost.ts` `runExec` in tree mode, from 674815a3.
- **Test quality.** The real-process test "a taskkill that cannot run is tried once more" now counts its spawns (two `taskkillPath(nowhere)` attempts), so it fails without the retry.

### R2 labelling gap (674815a3, finding 3 of the design study)

- **`worldClaudeExec`** (`src/main/index.ts`): it passes its signal and `tree: true` to `execCaptureOffThread`, and answers `{ stdout: '', code: 1 }` once its signal is aborted.
- **`procClient`:**
  - `execCaptureOffThread(bin, args, opts, signal?)` forwards the signal only with `opts.tree`. A signal that is already aborted answers cancelled and starts nothing.
  - On abort, the client posts `{ kind: 'cancel', id }`. The listener is added only after the request was posted, and removed when the call settles.
  - A post that throws (the host is gone) is swallowed, because the host's exit already rejects the call.
  - The in-process fallback passes the signal to `runExec`.
- **`procHost`:** there is a new `ProcCancelMsg`. `handleProcMessage` keeps one `AbortController` per exec in flight, by id, and ignores an unknown or already answered id. `runExec` in tree mode:
  - On POSIX it spawns the CLI detached, so the CLI leads its own group. On Windows it does not detach.
  - It keeps the timeout itself (it passes `timeout: 0` to execFile), so the timeout also ends the tree.
  - A cancel or the timeout calls `endProcessTree(child.pid, { canRetry: () => !exited })`. On Windows the call is skipped once the child's `exit` has run, because the pid may be reused. On POSIX the group is still signalled after its leader exits.
  - The request is answered when the pipes close, or after `TREE_STOP_SETTLE_MS` (3 s). The gate already answers null on abort and holds its slot for up to 10 s.
  - A cancel answers `{ stdout: '', error: cancelled (ABORT_ERR) }`, so nothing from a cancelled run is labelled. A timeout keeps its stdout and reads `timed out after Nms` (`killed`, `SIGTERM`), as before.
  - Requests without `tree` are unchanged, apart from the spread order of `shell:false`.
- **Tests:**
  - New `procHost.tree.test.ts` (12 tests, with a fake child and an injected `endTree`).
  - New `procHost.process.test.ts` (2 tests, real processes).
  - 6 new cases in `procClient.test.ts`.
  - The real-process tests use a node stand-in plus a grandchild that inherits its pipes. A cancel ends both and settles as cancelled with empty stdout, even though half an answer was printed. The timeout ends both too.
- **Stand-in fidelity (found while checking that the test fails without the fix).**
  - On Windows, libuv puts a node process's plain children in a kill-on-close job. So the grandchild died with the stand-in alone, and the first version of the test passed with `child.kill()` in place of the tree kill.
  - The grandchild is now started detached on Windows only. That keeps it out of the job, and it is still the stand-in's child for `taskkill /T`. An agent's deeper descendants are in no such job.
  - With this change both tests **fail** when the tree kill is swapped for `child.kill()`, and pass with the tree kill.
  - The same fix went into the round-0 stand-in in `secondOpinionDeliver.process.test.ts`. Its direct `endProcessTree` test had the same blind spot on Windows. Its deliver tests run the agent under PowerShell and were not affected.

### Verification (this worktree; env unset, Git on PATH)

- **Round-1 suites:** processTree, secondOpinionDeliver, secondOpinionDeliver.process, askCancel.process, signInSession and signInSessionPty. 6 files, **171 passed**. Coverage is 100% on statements, branches and functions for `processTree.ts` (76/76, 63/63, 18/18), `secondOpinionDeliver.ts` (92/92, 48/48, 19/19) and `signInSession.ts` (322/322, 238/238, 48/48).
- **R2 suites:** procHost, procHost.tree, procHost.process and procClient. **79 passed**.
  - `procHost.ts` is 100/100/100/100.
  - `procClient.ts` is 100% on branches, functions and lines. One statement is uncovered: the pre-existing `restartTimes.shift()` (line 112, the restart window). These suites never reach it, and this round did not touch it.
- **Run alone:**
  - `mainSecondOpinionStop`: 11 passed.
  - `accountsChooserE2eMock`: 35 passed, 0 taskkill lines.
  - `mainThreadScan`: 23 passed, with no allowlist change needed.
  - `endpointActivityGuard`: 8 passed.
- **Static checks:** `tsc` with the node and test configs is clean. eslint on the changed files shows 0 errors and 0 warnings. `index.ts` keeps its existing warnings.
- **Commits:** both are LF only and staged by explicit path, with the required message and trailer. No stash was used in this round.

### Concerns

- The lint warning at `signInSession.ts:408` (unused `name`) predates this WP. I left it alone.
- POSIX keeps a narrow window. A group that dies on its own during the 2 s SIGTERM grace still gets the armed SIGKILL. The ESRCH case is closed, but this one is not. Closing it fully needs a cancel handle from `endProcessTree` that deliver can clear on `close`.
- Job Object (Windows) and cgroup (Linux) containment stay deferred to PRC2 by ruling. A CLI that detaches or breaks away a descendant can still leave it running after Cancel. That applies to Second Opinion and now to labelling too.
- Labelling: when the proc host is down, the in-process fallback runs the same tree-mode `runExec` on main. It is async, and it is the allowlisted fallback site.

## Fix round 2

Fixes for prc-rereview-1.md, one commit each on t16/prc (not pushed). The out-of-scope synchronous throw in `runExec` is left alone.

### Commits

| Commit | Finding | What changed |
|---|---|---|
| 851c0820 | R1-M5 | At quit, `endSignIns` runs `killTreeNow` for each session already in `ending` whose CLI has not exited, then closes its PTY. A sync kill that throws still closes the PTY. |
| e3465ebc | R1-M1 | The routing test asserts that `cancel 99` leaves run 7 alone: no `endProcessTree` and no answer after the backstop. `cancel 7` stops it once, and a late `cancel 7` does not stop it again. |
| 5236adb6 | R1-M2, R1-M3 | The wall-clock bound is gone. The stand-in writes `labeller up` to stderr, and both real-process tests assert it came back, so the tree's pipes closed. The backstop answers with no stderr. The timeout test uses 10 s and asserts the message and the partial stdout. |
| 6418a6fb | R1-M4 | Comments only, in `stop()` and on the `tree` option. They explain why the POSIX group is signalled after its leader exits, and say not to gate it on `exited`. |
| 799925d1 | R1-I1 | See below. |

### R1-I1: a detached labelling group no longer outlives the host or the app

Both of the review's options are in, with no spawn, no enumeration and no `*Sync` on main. Every signal is `process.kill(-pid)`.

- **Shared helper.** `processTree.signalProcessGroup(pid, signal)` sends one group signal and returns `'sent'`, `'gone'` (ESRCH) or `'failed'`. It uses the existing `groupSignaller`, logs as before and refuses unusable pids.
- **(a) The host ends its own groups.**
  - `runExec` keeps each POSIX tree run's group in `groupsInFlight` from spawn to finish.
  - `installHostExitHandlers(process)` runs in the host's parentPort block:
    - SIGTERM, SIGINT and `disconnect` send SIGTERM to every group, then exit after `TREE_KILL_GRACE_MS`, or at once when there are none.
    - `exit` sends SIGKILL to whatever is still unanswered.
- **(b) Main ends what a killed host could not.**
  - The host posts `{kind:'tree', id, pid}` when a POSIX tree run spawns.
  - `procClient` keys tracked groups by request id, with the transport that owns each. Ids are global, so a restarted host's groups stay separate from the old host's.
  - When the host answers that id, main forgets the pid. That result is the pid-reuse guard: main signals only pids the host reported and has not answered.
  - `onHostExit(host)`, for a crash or a restart, ends that host's groups: SIGTERM, then SIGKILL after the grace (an unref'd timer), skipped when the SIGTERM found the group gone. The entry stays until the SIGKILL, so a quit inside the grace still ends the group.
  - `shutdownProcHost` (before-quit) sends SIGTERM to every tracked group before it kills the host.
  - will-quit calls `endProcHostGroupsNow()`. It sends SIGKILL to every tracked group, and to the groups of fallback runs on main (`treeGroupsInFlight()`), and clears their timers.
  - A malformed report is ignored: an id that is not a number, or a pid that is not an integer above 1.
- **Windows.** No change is needed, and a comment says why. A tree run's child is not detached there, so libuv puts it in the host's kill-on-close job, and it ends with the host on any exit, a crash included. Its plain children are in its own job in turn. The host reports no groups on Windows.
  - Confirmed on real processes: `procHost.exit.process.test.ts` kills the forked host with SIGKILL, and the stand-in and its plain child both die.
  - A descendant that detaches itself is still the deferred Job Object gap.

### Tests

- **`processTree.test.ts`** (+4): `signalProcessGroup` returns sent, gone and failed, writes the failure log, and never signals an unusable pid.
- **`procHost.tree.test.ts`** (+10, fake child):
  - the group is tracked, reported before the result and forgotten at finish;
  - no group on win32, without tree, or with no pid;
  - SIGTERM, SIGINT and disconnect each end the groups and exit after the grace;
  - the host exits at once when it has no groups;
  - `exit` sends SIGKILL only to unanswered groups.
- **`procClient.test.ts`** (+11, group signals mocked):
  - a group is tracked until its result;
  - a host crash mid-run: SIGTERM, then SIGKILL at exactly the grace;
  - a group gone at the SIGTERM gets no SIGKILL;
  - the escalation timer is unref'd;
  - a host restart: the old host's group is signalled once, and the new host's only when the new host exits;
  - malformed reports are ignored;
  - quit: shutdown sends SIGTERM, a run the host answers is forgotten, and will-quit sends SIGKILL to the rest and clears the timer;
  - a shutdown after a crash does not signal twice;
  - a group reported after shutdown is still ended;
  - fallback groups get SIGKILL at quit;
  - a reset signals nothing.
- **`mainSecondOpinionStop.test.ts`** (+1): will-quit on the booted index.ts sends `kill(-pid, 'SIGKILL')` to a group a fake host reported and never answered.
- **New `procHost.exit.process.test.ts`** (real processes): it bundles `procHost.ts` with esbuild and forks it as a node child, using the real exit handlers and the real messages.
  - POSIX: a SIGTERM to the host, and the loss of its parent, each end the stand-in and its grandchild.
  - POSIX: SIGKILL the host while main tracks the group, and main's `onHostExit` ends both.
  - Windows: SIGKILL the host, and both die through the job.
- **Proof that the tests fail without the fix** (copy-aside, no stash): with `endGroupsOf(host)` removed from `onHostExit`, 5 procClient tests fail. With `endProcHostGroupsNow()` removed from will-quit, the new mainSecondOpinionStop test fails.

### Verification (this worktree; env unset, Git on PATH)

- **The 10 PRC suites together** (procHost, procHost.tree, procHost.process, procHost.exit.process, procClient, processTree, secondOpinionDeliver, secondOpinionDeliver.process, signInSession, signInSessionPty): **276 passed, 2 skipped**. The 2 skipped are the POSIX-only real-process tests, skipped on this Windows box.
- **Coverage:**

  | File | Statements | Branches | Functions |
  |---|---|---|---|
  | `procHost.ts` | 109/109 | 97/97 | 27/27 |
  | `processTree.ts` | 79/79 | 66/66 | 19/19 |
  | `signInSession.ts` | 325/325 | 240/240 | 48/48 |
  | `secondOpinionDeliver.ts` | 92/92 | 48/48 | 19/19 |
  | `procClient.ts` | 139/140 | 72/72 | 27/27 |

  The one statement missed in `procClient.ts` is the pre-existing `restartTimes.shift()` (now line 178, blamed to 26c7a557).
- **Run alone:**
  - `mainSecondOpinionStop`: 12 passed.
  - `mainThreadScan`: 23 passed.
  - `endpointActivityGuard`: 8 passed.
  - `accountsChooserE2eMock`: 35 passed, with 0 taskkill lines.
- **Unchanged:** the allowlists, mainThreadScan and endpointActivityGuard. No added `src/main` line has `Sync(`.
- **Static checks:** tsc with the node and test configs is clean. eslint shows 0 errors, and 0 warnings on every changed file except `index.ts`, which keeps its existing warnings.
- **Commits:** LF only, staged by explicit path, with the required message and trailer. No stash was used.

### Concerns

- **The POSIX real-process tests have not been run.** All three skip on this Windows box, so their first run is on the macOS and Linux CI runners.
  - Not verified either: whether Electron delivers SIGTERM to a utilityProcess's node handler on POSIX when `child.kill()` runs. Layer (b) covers that case either way, since main sends SIGTERM in `shutdownProcHost` and SIGKILL at will-quit.
- **Pid reuse.** After a crash, main may signal a group whose members all died before the host could send its result, and whose pgid was then reused. The window is the same narrow one round 0 accepted for M2: a pgid stays reserved while any member lives.
- **A host told to go waits the full grace.** After SIGTERM it waits the full 2 s before it exits, even when its groups died sooner. Quit does not wait on it, because main's own will-quit SIGKILL covers what is left.
- **Fallback runs.** Runs made by the in-process fallback on main are swept only at will-quit. Between their start and the quit, their own timeout and cancel end them, as before.

## Fix round 3

Fixes for the three minors in prc-rereview-2.md, one commit each on t16/prc (not pushed).

### Commits

| Commit | Finding | What changed |
|---|---|---|
| 104a8ffc | M-new-1 | `onHostExit` marks the transport exited (a WeakSet). A `tree` message from an exited transport is tracked and ended at once: SIGTERM now, then SIGKILL after the grace. It no longer sits under a dead host until quit. |
| fe5139ea | M-new-2 | The host no longer claims to handle the loss of main. The dead `disconnect` handler is gone (`HostProcessLike` lost the event too), and the comment says what is covered and why the loss of main is not. The fork-harness test exercises SIGINT in place of `host.disconnect()`, and its header says the fork's IPC channel only stands in for parentPort. |
| 98951f57 | M-new-3 | Every group that was sent SIGTERM gets its SIGKILL, even when its run is answered in the grace. In the host, `leave()` remembers each group its SIGTERM reached, and `exit` SIGKILLs those plus whatever is still unanswered. In main, a result no longer forgets a group main is already ending (`host === null`), so its armed SIGKILL still fires and will-quit still reaches it. |

### M-new-2: what really tells a utilityProcess its parent is gone

I checked Electron's own source at the tag package.json pins (v43.7.9, through `gh api`):

- **There is no `parentPort` 'close' event.**
  - `lib/utility/parent-port.ts` forwards whatever the binding emits.
  - `shell/services/node/parent_port.cc` emits only `"message"`. On a connection error it runs `ParentPort::Close()`, which tears the connector down and emits nothing.
  - The docs and `electron.d.ts` list only 'message'.
- **There is no 'disconnect' event either.** A utilityProcess has no Node IPC channel.
- **A `process.ppid` timer would never get to run.** Chromium's `ChildThreadImpl` (content/child/child_thread_impl.cc) installs `TerminateSelfOnDisconnect` on POSIX. When the browser channel breaks, it calls `base::Process::TerminateCurrentProcessImmediately(0)`. That is an immediate exit with no JS and no Node exit handlers, so no timer of ours runs. On Windows the job object does the same.
  - So once main dies, the host dies at once too. The host can't see the loss of main, and nothing in its JS would get the chance to act.

**Conclusion: no reliable signal exists, so this relies on (b), as the brief allows.** The comments and this report now say what is covered:

- Every exit main lives through is covered: a cancel, the timeout, a host crash or restart, before-quit and will-quit.
- **A crash of main itself, on macOS or Linux, leaves a detached labelling group running.** Chromium ends the host before it can signal the group, and main is gone. Covering it would need a watchdog outside both (for example a group-leader shim that polls its own ppid). That is new process machinery and out of this package's scope; the review also calls a hard crash of main outside the requirement.

Round 2's text above overclaims in three places, which this round corrects: "SIGTERM, SIGINT and `disconnect`" under R1-I1 (a), the matching test line, and "the loss of its parent" in the real-process tests.

I did not run a real utilityProcess experiment. The installed Electron binary is **30.5.1** (`node_modules/electron/dist/version`), while package.json pins **43.7.9**. An experiment would have tested the wrong version, and npm install is forbidden. The finding rests on reading v43.7.9's source.

### M-new-3 tests

- **`procHost.tree.test.ts`** (+1, fake child): the host gets SIGTERM with three groups in flight. Run 4242 is answered in the grace, and still gets SIGKILL at `exit`. Run 4343 is still unanswered and gets SIGKILL. Run 4444 was already gone at the SIGTERM, then answered, and gets no SIGKILL.
- **`procClient.test.ts`**:
  - +1 new test: main ends a group with `shutdownProcHost`, the host answers the run, and the SIGKILL still fires at the grace.
  - The quit test changed: a run the host answers after shutdown now stays tracked and gets will-quit's SIGKILL. Round 2 asserted the opposite, that it was forgotten.
- **`procHost.exit.process.test.ts`** (+1, real processes, POSIX only):
  - The stand-in starts a member that installs a SIGTERM handler that does nothing, with `stdio: 'ignore'`, so it holds none of the run's pipes. The stand-in then sleeps.
  - The host gets SIGTERM. The stand-in dies, the run's pipes close, and the host answers the run.
  - The test asserts that the member is still alive after the answer. That proves the answer came before the SIGKILL and that the member ignored the SIGTERM. It then waits for the host to exit after the grace and asserts the member is dead.
- **M-new-1, `procClient.test.ts`** (+1): a host exits with a run in flight, and its `tree` message arrives after. The test asserts SIGTERM at once, SIGKILL at the grace, and nothing left tracked.
- **Proof that the tests fail without the fix** (copy-aside, no stash):
  - Without the exited-host check, the M-new-1 test fails (1 failed).
  - With the host's exit SIGKILL limited to `groupsInFlight`, 1 procHost.tree test fails.
  - With a result forgetting every group again, 2 procClient tests fail.

### Verification (this worktree; env unset, Git on PATH, no npx)

- **procHost, procHost.tree, procHost.process, procHost.exit.process, procClient and processTree together: 152 passed, 3 skipped.** The 3 skipped are the POSIX-only real-process tests.
- **Coverage:** `procHost.ts` 111/111 statements, 99/99 branches, 27/27 functions. `procClient.ts` 145/146 statements, 76/76 branches, 27/27 functions. The one statement missed is the pre-existing `restartTimes.shift()`, now line 183.
- **Run alone:** mainSecondOpinionStop 12 passed, mainThreadScan 23 passed, endpointActivityGuard 8 passed, accountsChooserE2eMock 35 passed.
- **Static checks:** tsc with both configs is clean. eslint shows 0 errors on the changed files.
- **EDR:** no new spawn, listing or `*Sync` in `src/main`. The only signal is still `process.kill(-pid)`.
- **Commits:** LF only, staged by explicit path, with the message file and trailer. No stash was used.
- **No npx.** Early in this round, before the rule was back in view, I ran a few vitest, tsc and eslint checks with `npx`. Every result reported here came from a re-run through `node node_modules/...`.

### Concerns

- **None of the 3 POSIX real-process tests has been run**, including the new one. They skip on this Windows box, so their first run is on the macOS and Linux CI runners.
  - In the new test, the member writes the pid file only after its SIGTERM handler is in, so the test can't signal it too early. The test relies on the host's answer arriving before the 2 s grace ends; in practice it arrives in a few ms.
- **A crash of main on POSIX still leaves a group running** (see M-new-2). This is documented, not fixed.
- **Pid reuse.** After a result, main and the host now keep a group for up to the grace and SIGKILL it at the end. If every member died and the pgid was reused within those 2 s, the SIGKILL would hit the new group. This is the same window `endProcessTree`'s escalation already accepts, and the review names it as acceptable.

## Pre-landing polish

Two minors from prc-rereview-3.md, one commit each on t16/prc (not pushed).

| Commit | Finding | What changed |
|---|---|---|
| 81a3fb66 | M-r3-1 | Comments only. The procClient `TrackedGroup` header and the procHost `ProcTreeMsg` header now describe the current rules. While a host lives, a group is forgotten on its result. A group main is ending is kept until its SIGKILL, even past a result, unless the SIGTERM found it gone. A group reported after its host's exit is ended at once. The host, told to go, sends SIGTERM and then SIGKILL at its own exit. The stale "kept until the result" and "only a pid whose result was not sent is ever signalled" are gone. |
| ae24bde4 | M-r3-2 | The host's exit grace can be lengthened for tests only, through `TERMPOLIS_TEST_PROC_HOST_GRACE_MS` (`HOST_GRACE_ENV`). `installHostExitHandlers` reads it once at startup through `hostGraceMs()`. Only a whole number of ms from 1 to 60 000 is honoured; anything else, and the app, which never sets it, keep `TREE_KILL_GRACE_MS` (2 s). The stubborn-member real-process test forks its host with a 10 s grace. |

### Tests

- **`procHost.tree.test.ts`:**
  - The default-grace test now also asserts that the variable is unset, as it is in the app, and the exit lands at exactly 2 s.
  - New: the variable sets the grace and is read once, at install. A value changed afterwards is ignored.
  - New: `hostGraceMs` keeps 2 s for unset, empty, `abc`, `0`, `-5`, `1.5` and `60001`, and takes `1`, `10000` and `60000`.
- **`procHost.exit.process.test.ts`:** `forkHost(graceMs?)` passes the variable in the fork's environment. Only the stubborn-member test uses it, with 10 s. The test also asserts that the host took at least 9 s from the SIGTERM to its exit, which proves the variable reached the host. That bound is a lower bound only, so a slow runner can't make it fail.
- **The other POSIX real-process tests (checked):**
  - The host SIGTERM and SIGINT tests, the host-crash test, the procHost.process cancel and timeout tests and the secondOpinionDeliver.process tests assert only deaths caused by SIGTERM, or results. They never assert something before a grace ends, so none needs the change.
  - signInSessionPty has no grace either.
- **Proof that the tests fail without the fix:** with `installHostExitHandlers` back on `TREE_KILL_GRACE_MS`, the env-grace test fails (1 failed), using the copy-aside method with no stash.

### Verification (env unset, Git on PATH, node paths, no npx)

- **procHost, procHost.tree, procHost.process, procHost.exit.process and procClient together:** 114 passed, 3 skipped. The 3 skipped are the POSIX real-process tests.
- **Coverage, `procHost.ts`:** 115/115 statements, 105/105 branches, 28/28 functions.
- **Run alone:** mainThreadScan 23 passed, endpointActivityGuard 8 passed, mainSecondOpinionStop 12 passed.
- **Static checks:** tsc with both configs is clean. eslint shows 0 errors.
- **Commits:** LF only, staged by explicit path, with the message file and trailer.

### Concerns

- **The POSIX real-process tests, the 10 s one included, have still not run here.** They skip on Windows, so CI on macOS and Linux is their first run. The at-least-9 s assertion makes that run prove the variable reaches the host.
- **The variable is honoured whenever it is set, not only under a test runner.** Nothing in the app sets it, and its range is capped at 60 s. Someone who sets it in their own shell would change only how long the host waits before exiting, never whether it signals.
- **Follow-up a212d491 (prc-polish-check.md):** `hostGraceMs` honours the variable only when `NODE_ENV==='test'`, the same gate agentPaths.ts uses for `TERMPOLIS_TEST_SHIM_DIR`, so the concern above no longer applies: the app keeps 2 s even with the variable set. New tests: set under `NODE_ENV=production`, the host exits at exactly 2 s; `hostGraceMs` ignores the variable under an unset `NODE_ENV`, `production`, `development` and `TEST`. A new real-process test, which runs on every platform, forks the bundled host with the stubborn test's environment and gets `{ grace: 10000 }` back, which proves the fork inherits `NODE_ENV=test`; with the gate broken it fails. `vi.unstubAllEnvs()` moved into procHost.tree's afterEach. procHost, procHost.tree, procHost.process, procHost.exit.process and procClient: 119 passed, 3 skipped (before the probe test), and `procHost.ts` stays at 115/115 statements, 107/107 branches, 28/28 functions. Without the gate, 5 procHost.tree tests fail. tsc (both configs) is clean, eslint shows 0 errors, and mainThreadScan (23) and endpointActivityGuard (8) pass alone.
