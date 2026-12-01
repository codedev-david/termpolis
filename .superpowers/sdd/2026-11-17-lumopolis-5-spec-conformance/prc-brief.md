# PRC: agent process cleanup on Cancel and timeout (Ask finding A2)

**Worktree:** `C:\Users\DavidEngelhart\repos\termpolis-prc`
**Branch:** `t16/prc`, base `5838418f`. node_modules is a junction: never delete it.

Read `parallel-common.md` in this folder first. Its rules bind you: shared e2e lock, EDR rules, vitest env, commit rules, and no subagents.

## Problem

These are verified findings; the evidence is in `codex-review-ask-verified.md`, row A2 and the "A2" answer.

`stop()` in `src/main/secondOpinionDeliver.ts` (around :127-153) and `src/main/processTree.ts` kills the agent tree:
- On Windows it runs `taskkill /PID <wrapper> /T /F`.
- On POSIX it runs `kill(-pid)`, SIGTERM and then SIGKILL after 2 s.

The gaps to fix in 2.0:

1. **(b) Silent taskkill failure.** Taskkill errors are ignored (unref, try/catch). A failed taskkill leaves the tree running and nothing is logged.
   - Await taskkill's exit.
   - On failure, retry once.
   - Log the failure with a short, non-sensitive line (pid and exit code only).
   - The stop result must not report the tree as stopped while the kill is unconfirmed. "Stopped" means the wrapper exited AND its stdout/stderr pipes closed, or the settle backstop fired.
   - The giveUp/STOP_SETTLE_MS backstop must still bound the time, so the UI never hangs.
2. **Ownership until confirmed.** The run keeps cleanup ownership (it stays in `secondOpinionRuns`/stopAll's reach) until termination is confirmed or the backstop fires. A quit during a pending stop must still reach it.
3. **POSIX.** Keep the group kill. If SIGTERM fails with ESRCH on the group, that is fine. Any other error gets the same log-once rule.

## Ruling (controller): out of scope for 2.0

The Job Object with KILL_ON_JOB_CLOSE (gap a/d: a detached grandchild that outlives the wrapper) is out of scope for 2.0. So is a Linux cgroup for setsid escapes (gap c).

- **Why:** both need a new signed native helper exe or an FFI dependency, which is a release-signing and EDR risk this close to 2.0.
- **Cost if wrong:** a rare orphaned agent process after Cancel when a CLI detaches a grandchild. The answer is still dropped, so no late answer shows.

Leave a one-line code comment naming the gap. Do NOT use PowerShell Add-Type or P/Invoke (AMSI/EDR signal).

## Hard limits

- **Never run taskkill on a PID whose process has already exited.** Windows reuses PIDs, so that could kill an unrelated process. Keep the existing `if (!(isWin && exited))` guard, or make it stronger.
- **No process enumeration of any kind,** in code or in your shell: no tasklist, wmic, Get-Process, Get-CimInstance, ps or pgrep. `endpointActivityGuard.test.ts` must stay green.
- **Main-process work stays async.** No *Sync calls.
- **100% coverage** on the changed lines, using the existing `processTree.test.ts`, `secondOpinionDeliver*.test.ts` and `askCancel.process.test.ts`. Add a real-process test where it is practical.

## Output

1. Commit on `t16/prc`, with messages starting "lumopolis:" and LF line endings.
2. Run the affected suites and the full `tests/electron` suite. Use the global gates, and run main* suites alone.
3. Write the report to `prc-report.md` in this folder: commits, a one-line test summary, and concerns.
4. Return only the status, the commits, the one-line test summary, and any concerns.
