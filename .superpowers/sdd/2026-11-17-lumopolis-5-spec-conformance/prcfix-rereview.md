# PRC fix round: re-review (a212d491..1a97d81a)

Read-only. Worktree `termpolis-prc`, branch `t16/prc`, head `1a97d81a`. Inputs: `prc-brief.md`, `prcfix-pkg.txt`, `prcfix-report.md`, and the source at head. No tests were re-run. Two node internals were checked with `process.binding('natives')` (node v24.22.2): `internal/child_process` spawn and `child_process` execFile.

## Finding Verdicts

- **F1: `detached: !isWin` given to execFile was dropped, so the group was never made, ESRCH read as gone and no SIGKILL was sent.** ADDRESSED.
  - `src/main/procHost.ts:203-211`: `spawnTree` calls `spawn(..., { detached })`.
  - `src/main/procHost.ts:337`: `runExec` routes `tree` runs to `spawnTree(bin, args, base, !isWin, answer)`. Non-tree runs stay on execFile.
  - The secondary defence in `src/main/processTree.ts` (`groupSignaller` with `leader`, about :465-495) turns an ESRCH while the handle still reaches the child into a signal through the ChildProcess. SIGKILL still follows after the grace.
  - Evidence in the report: Linux at the base fails exactly the 6 named tests, and the head passes 3x at `d748698b` and 3x at `1a97d81a`. The real-process test "without the handle, ESRCH reads as gone" reproduces the batch 2 mechanism.
- **F2 (flake): procHost.process "the timeout ends the whole tree too" failed under loaded Windows coverage.** ADDRESSED.
  - The failure (`expected '' to contain 'half an answer'`) is the backstop answering before taskkill had ended the tree. The root cause in the report fits the code at the base: the backstop was armed at the stop.
  - `src/main/procHost.ts` `stop()`: the backstop is now armed in `settle()`, which runs once from `.then(settle, settle)` after `endTree` settles, or at once when Windows skips the kill.
  - The added `cap` (TREE_STOP_MAX_MS) keeps the wait bounded.
  - The settle time is unchanged. Only its starting point moved, to a condition (the kill delivered), so this is not a longer sleep.

## The four checks asked for

**1. execFile parity of spawnTree.** Checked against node 24's `lib/child_process.js` execFile.
- Matches execFile:
  - spawn options: cwd, env, `shell: false`, `windowsHide` (base is `true`, execFile passes `!!true`), `windowsVerbatimArguments: false`, plus `detached`;
  - utf8 through `setEncoding` (base sets no `encoding`, so execFile's default is utf8);
  - maxBuffer counted with `Buffer.byteLength` and the chunk sliced at `maxBuffer - (total - length)`;
  - the RangeError with `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`;
  - `kill()` destroys both pipes, sets `killed` and sends SIGTERM (execFile's default killSignal), and a throw from it becomes `ex`;
  - the answer comes on `close`, and `error` destroys the pipes and answers;
  - `Command failed: <cmd>\n<stderr>` with `code` (named by `getSystemErrorName` when negative, null on a signal), `killed: child.killed || killed` and `signal`, then `cmd` on every error;
  - the spawn error keeps errno, syscall, path and spawnargs;
  - no timer of its own: runExec's timeout, as before this round, where the tree run passed `timeout: 0`.
- Callers read the error only through `RunOutcome.error` and `serializeProcError`, with stdout and stderr carried beside it, as for execFile.
- The real-process parity tests compare ctor, name, message, code, killed, signal, cmd, errno, syscall, path and spawnargs across both paths.
- One gap: Minor N1 below.

**2. Exactly one answer on every path.**
- `finish` is guarded by `settled` and clears `limit`, `backstop` and `cap`.
- `spawnTree` calls `done` once at most: its `exited` guard covers an `error` followed by `close`, and an ENOENT `error` followed by `exit`/`close`.
- `settle` checks `!settled` and is reached once.
- `answerStopped` from the cap and from the backstop both go through `finish`.
- procClient deletes `pending` before it resolves or rejects. A host answer after the client timer, or after the host has exited, finds no entry and is dropped.
- There is no TDZ hazard: `stop` and `leader` use `child` only from timers and abort listeners added after it exists, and `spawnTree` never calls `done` synchronously.

**3. The ESRCH fallback never signals a pid it has no handle on.**
- The handle is `(sig) => !exited && child.kill(sig)` (`procHost.ts:342`).
- `ChildProcess.kill` signals through `_handle`, which node nulls in `onexit` before it emits `exit`. It answers false after that, and runExec's `exited` gate also closes at `exit`.
- The other `signalProcessGroup` callers pass no leader, so ESRCH still reads as gone there: procClient :108/:111/:129/:131 and the main-side sweeps.
- A zombie leader (concern 3) is still the child's own pid until it is reaped.
- Nothing enumerates processes.

**4. The 23 s cap and the client's extra time.**
- Host side: once `stop()` runs, `cap` always answers within TREE_STOP_MAX_MS. endProcessTree never rejects, and each taskkill is capped by spawn's `timeout: TASKKILL_TIMEOUT_MS`.
- Worst case: two capped taskkills end at about 20 s, and the cap answers at 23 s, just before or at the backstop. Both give the same stopped answer.
- Client side: `limit = timeout + 5 s + 23 s` for tree execs only. The host's stop comes at `timeout` from the host's start, and a cancel comes before it. The host therefore answers first in every case where its `timeout > 0`, and the client timer still bounds the call when the host stalls.
- There is no double answer, as shown in check 2.
- Non-tree calls are unchanged, and the existing 15 000 ms test pins that.

## New Breakage in the Fix Diff

- **Minor N1: spawnTree assumes stdout and stderr exist, and execFile does not.** `src/main/procHost.ts:236-266` (`child.stdout!.setEncoding`, `.on`, `.destroy`, and the same for stderr).
  - On an EMFILE or ENFILE spawn failure, node returns before it creates the stdio streams (internal/child_process: "There is no point in continuing when we've hit EMFILE or ENFILE"), so `child.stdout` is not set.
  - spawnTree then throws a TypeError before it adds its `error` listener.
  - runExec's executor rejects (the host's `.catch` answers that request). The `error` node queued with nextTick is then emitted with no listener, which is an uncaught exception: the proc host dies, or main does on the in-process fallback.
  - execFile guards every stream use with `if (child.stdout)` and answers with the EMFILE error instead.
  - It needs file-descriptor exhaustion, so it is rare.
  - Fix: guard the stream calls as execFile does (`child.stdout?.…`). Attaching the `close` and `error` listeners before touching the streams makes it safe either way.
- **Minor N2 (the ruling on concern 1): the report says more than the code does.** A tree run cut at maxBuffer sends SIGTERM to the leader only, as execFile does. The report says a surviving grandchild is ended "until the host's exit, which still SIGKILLs groups in flight". That is not so:
  - `finish` deletes the group from `groupsInFlight` (`procHost.ts`, finish);
  - procClient forgets the group on the result (`forgetGroup`, procClient :232);
  - so neither the host's exit handler nor main's sweep reaches it again. The grandchild lives until it ends by itself.
  - This matches execFile and is outside the brief's three stop causes. The labelling caller uses 8 MB, so the risk is low.
  - Fix: either correct the claim, or treat a maxBuffer cut on a tree run as a stop (end the group) before answering.

No Critical or Important breakage.

## Rulings on the implementer's concerns

1. maxBuffer signals only the leader. **Minor** (N2): keeping parity is fine, but the mitigation stated in the report is wrong.
2. EPERM from `ChildProcess.kill` arrives as an `error` event. **Acceptable.** spawnTree answers once through its `error` path, and the leader is the host's own non-setuid child, so EPERM is not expected.
3. A zombie leader logs the fallback once. **Acceptable.** The pid stays the child's until it is reaped, and the signal is a no-op.
4. A tree request's client timer gets up to 23 s more. **Acceptable.** It only applies to tree execs, and the host answers first in every normal case.
5. No Job Object or cgroup. **Acceptable.** The controller ruled it out of scope, and the code comment names the gap.

## Constraints

- No new `*Sync` call in `src/main`. The new spawn site is allowlisted (`main-thread-allowlist.json`, tag `fallback`), and the report shows mainThreadScan at 23/23.
- No process enumeration: only `process.kill(-pid)` and `ChildProcess.kill`. The report shows endpointActivityGuard at 8/8 and installerNsh at 6/6.
- No new MCP tools, and no new user-facing wording: the new strings are console log lines and code comments only.
- Coverage is claimed at 100% for procHost.ts and processTree.ts, and at 100% lines, branches and functions for procClient.ts, whose statements were 99.31% at the base too. That is consistent with the tests added: the cap, the refused kill, the late settle, the leader paths and the Windows no-detach. Not re-run.

## Out-of-Scope Observations

- With `timeout: 0` on a tree exec, the host arms no timer. The client gives up at 28 s (it was 5 s) and sends no cancel, so the host's run and tree keep going until they end. This predates the round, and only the number changed. The labelling caller passes `opts.timeoutMs`.
- A client-side timeout never posts `cancel` to the host for any request. This also predates the round.

## Verdict

**Fix round:** all findings addressed, no new Critical or Important breakage. Critical 0, Important 0, Minor 2 (N1, N2).
