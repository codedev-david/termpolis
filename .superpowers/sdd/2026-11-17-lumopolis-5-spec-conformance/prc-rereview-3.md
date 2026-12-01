Verdict: APPROVE (C0 / I0 / M2)

# PRC re-review 3 (fix round 3, 799925d1..98951f57, worktree termpolis-prc, branch t16/prc)

Scope: the fix diff only (`prc-fix3-pkg.txt`: procClient.ts, procHost.ts and three test files), checked against M-new-1, M-new-2 and M-new-3 in `prc-rereview-2.md`. Line numbers are at HEAD 98951f57.

## Open findings

| Finding | Verdict | Evidence |
|---|---|---|
| M-new-1: a `tree` message that arrives after its host's `exit` sits under a dead host until quit | ADDRESSED | `exitedHosts` WeakSet (procClient.ts:85-89) is filled in `onHostExit` (:189) before `endGroupsOf(host)` (:191). A `tree` message from a transport in that set is tracked and passed straight to `endGroup` (:215-219), which sends SIGTERM now and arms the SIGKILL (:99-108). It signals only `msg.pid`, which was validated as an integer > 1. Test: procClient.test.ts:693. Mutation (drop the check) fails 1 test. |
| M-new-2: the `disconnect` handler is dead and the docs overclaim parent loss | ADDRESSED | The handler is gone (procHost.ts:320-321 install SIGTERM and SIGINT only), and so is the event in `HostProcessLike` (:277). The comment at :295-300 now says a crash of main leaves a POSIX group running. The fork-harness header (procHost.exit.process.test.ts:6-8) says the IPC channel only stands in for parentPort. The parametrised case is now SIGINT (:167), and the host's `process.connected` guard went with it. procHost.tree.test.ts:255 dropped `disconnect`. The implementer's claim is sound (see below). |
| M-new-3: an answered group is never escalated to SIGKILL | ADDRESSED | Host: `leave()` records every group whose SIGTERM was not `'gone'` in `termed` (procHost.ts:310, 315-317). `exit` SIGKILLs the union of `termed` and `groupsInFlight` (:323) and then clears both (:324-325). Main: a result no longer forgets a group that main is already ending (`host === null`, procClient.ts:226), so its armed SIGKILL still fires and will-quit's `endProcHostGroupsNow` still reaches it. Tests: procHost.tree.test.ts:275, procClient.test.ts:635 (rewritten) and :658, and the new POSIX real-process test at procHost.exit.process.test.ts:183. Mutations fail (table below). |

### M-new-2: is the ChildThreadImpl claim sound?

Yes. I read the sources myself; I did not take the report's word for them.

- Chromium `content/child/child_thread_impl.cc` (current main) sets the disconnect handler under `#if BUILDFLAG(IS_POSIX)`, and only when `--process-type` is present: `child_process_host_.set_disconnect_handler(base::BindOnce(&TerminateSelfOnDisconnect, GetIOTaskRunner()), GetIOTaskRunner())`.
  - A utilityProcess always runs with `--type=utility`, so the handler is installed there.
  - `TerminateSelfOnDisconnect` calls `base::Process::TerminateCurrentProcessImmediately(0)`.
  - The only exceptions are sanitizer builds and Android's `kKeepChildProcessAfterIPCReset`, and neither applies to a shipped desktop Electron.
  - The handler runs on the IO thread, so it does not wait for the JS thread. No Node `exit` handler and no JS timer gets a reliable chance to run.
- Electron v43.7.9 `shell/services/node/parent_port.cc` emits only `"message"` (line 115). The connection-error handler binds `ParentPort::Close` (line 53), which emits nothing. So there is no 'close' or 'disconnect' event to hook.
- One small inaccuracy in the report, which does not affect the verdict: "On Windows the job object does the same". The kill-on-close job ends the host's own children when the host ends. It does not end the host when main dies. On Windows, ChildThreadImpl installs no such handler, and `OnChannelError` only quits the message loop. The code comment does not repeat this claim (procHost.ts:302-305 only talks about the host's children), so I am not raising it as a finding.

### Are all overclaiming comments and docs corrected?

For parent loss and disconnect, yes:
- `git grep` over src/main, the touched tests, docs/, CHANGELOG and README finds no remaining `disconnect`, "loss of its parent" or "parent gone" claim about the proc host. The DOCUMENTATION.md hits are about the Processes panel and are unrelated.
- The branch (5838418f..HEAD) changes no doc files.
- prc-report.md still carries the round-2 wording at lines 186, 206 and 223, but line 288 adds an erratum naming all three. That is acceptable; striking the text in place would be cleaner.
- The 799925d1 commit message still says "disconnect handlers". fe5139ea's message corrects it, and the commits are unpushed.

M-new-3, though, left two comments stating the old rule (see M-r3-1).

## Focus areas

### (a) Late tree messages

- The late path uses only the reported group: `g = { pid: msg.pid, host: t }`, `groups.set(msg.id, g)`, then `endGroup(msg.id, g)` (procClient.ts:216-218). It never touches another id or pid.
- **Can it signal a group that has already ended?**
  - `tree` and `result` travel on one ordered port, and `tree` is posted synchronously at spawn (procHost.ts:264, runExec :221-224), so a `tree` never trails its own `result`.
  - A `tree` can only trail the host's `exit` when it was posted in the host's last moments. The run it names therefore started milliseconds earlier.
  - If that run has already ended and every member is gone, the SIGTERM gets ESRCH. `endGroup` then deletes the entry and arms nothing (:102).
  - Hitting a reused pid would need a pid wraparound inside those milliseconds. This is the same window round 2 accepted for an `exit` that overtakes a `result`.
- A `result` that also trails: the group has `host === null`, so it is kept (:226) and its SIGKILL fires at the grace. At the SIGTERM a member was alive, which reserves the pgid. So the SIGKILL's exposure is endProcessTree's (last member dies in the grace and the pid is reused), no wider.
- A `tree` after `shutdownProcHost` but before `exit` is still tracked under its host and ended by `onHostExit` (unchanged test at :682).
- `exitedHosts` is a WeakSet, so it neither grows nor pins dead transports.

### (b) Escalation after a run answers

- **Timers.** Main's escalation timer is `unref()`'d (procClient.ts:107), so it cannot keep a quitting process alive. The host's grace timer (procHost.ts:318) is ref'd on purpose and bounded by the grace, the same as before.
- **Map growth.**
  - `host === null` is only ever set inside `endGroup`, which either deletes the entry (`'gone'`) or arms the escalation. So every entry kept past its result has a timer that deletes it (:104).
  - `endProcHostGroupsNow` (:120-126) and the test reset also delete entries.
  - Nothing only grows. The host's `termed` set is cleared at exit (procHost.ts:324).
- **Double kills.**
  - At will-quit, `forgetGroup` clears the timer before the SIGKILL, so main does not SIGKILL twice.
  - The host's union (`new Set([...termed, ...groupsInFlight])`) dedupes.
  - Host and main can both SIGKILL the same group, but `signalProcessGroup` never throws: `groupSignaller` catches everything and maps ESRCH to `'gone'` (processTree.ts:131-147). index.ts also wraps `endProcHostGroupsNow` in try/catch.
- **Pid-reuse window.**
  - Main keeps a group past its result only after main itself sent it SIGTERM and got `'sent'` or `'failed'`. On `'sent'` a member was alive and the pgid was reserved.
  - The host adds to `termed` only on a SIGTERM that was not `'gone'`.
  - In both, the SIGKILL follows at the grace (or sooner, at will-quit), which is exactly endProcessTree's rule (processTree.ts:181-186: SIGKILL unless the SIGTERM found ESRCH).
  - So the window is no wider than endProcessTree's. Treating `'failed'` (EPERM) as worth a SIGKILL matches endProcessTree too.
  - At quit, will-quit's SIGKILL follows before-quit's SIGTERM within moments, so the window there is narrower than the grace.

### (c) EDR and the main-thread rules

- The fix diff adds no spawn, exec or execFile call, no listing and no `*Sync` call under src/main. The only signal is still `signalProcessGroup`, which is `process.kill(-pid)`.
- None of the guard files or the allowlist changed (the diff stat is the five files above).
- I ran each of these alone:
  - mainThreadScan: 23/23 passed.
  - endpointActivityGuard: 8/8 passed.
  - mainSecondOpinionStop: 12/12 passed.
- `tsc -p tsconfig.node.json` is clean.
- The test-only `spawn` of the stubborn member runs inside the test's own stand-in.

### (d) The rewritten quit test

procClient.test.ts:635 still proves the quit-time kill. It now covers more than before:
- `shutdownProcHost` sends SIGTERM to A and B.
- B is answered, and the host exits with nothing more signalled.
- Both A and B are still tracked.
- `endProcHostGroupsNow`, with no timer advanced, SIGKILLs A and B and empties the map.
- Advancing past the grace adds no signal, which proves the timers were cleared.

The will-quit wiring proof (mainSecondOpinionStop, killSpy on `-PID_B`) is unchanged and passes.

## Do the new tests fail without their fixes?

I copied each file aside to the scratchpad, applied the mutation with sed, ran the suite, and restored the file with cp (no stash). `git status` and `git diff` were empty afterwards.

| Mutation | Suite | Result |
|---|---|---|
| Drop `if (exitedHosts.has(t)) endGroup(...)` | procClient.test.ts | 1 failed (:693) |
| A result always forgets its group | procClient.test.ts | 2 failed (:635, :658) |
| Host `exit` SIGKILLs only `groupsInFlight` | procHost.tree.test.ts | 1 failed (:275) |
| `termed` also takes groups that were `'gone'` at the SIGTERM | procHost.tree.test.ts | 1 failed (:275) |
| `endGroup` never lets its SIGKILL fire | procClient.test.ts | 4 failed |

## The new POSIX real-process test, judged by reading (procHost.exit.process.test.ts:183)

The test is sound.
- **The member is set up correctly.**
  - In `stubborn` mode, the labeller spawns the member without `detached`, so the member stays in the labeller's group.
  - The member gets `stdio: 'ignore'`, so it holds none of the run's pipes.
  - It installs `process.on('SIGTERM', () => {})` before it writes the pid file. Since `readPids` waits for that file, the host is never told to go before the handler is in.
  - `node -e SCRIPT file lab` gives `process.argv.slice(1) === [file, lab]`, so the pid file holds the right pids.
- **The labeller itself dies on the default SIGTERM.** Its pipes then close, execFile calls back, and the host answers. The host has already reaped the labeller by then, so `waitDead(lab)` passes on its first check, even on macOS.
- **The check order is right.** The test checks the member alive after the answer, then awaits the host's exit, then checks the member dead.
  - The host's `exit` handler runs synchronously before the process ends, so the SIGKILL has been sent by the time `exited` resolves.
  - `waitDead` allows 10 s, and Linux zombies count as dead through `/proc/<pid>/stat`.
- **A failure cleans up.** Both pids are in `unverified` until they are seen dead, so a failed test still SIGKILLs them in afterEach.

The one timing assumption is M-r3-2.

## Coverage

I ran procHost, procHost.tree, procHost.process, procHost.exit.process, procClient and processTree together, with coverage on procHost.ts and procClient.ts.
- **Tests:** 152 passed, 3 skipped. The skipped 3 are the POSIX-only tests on this Windows box.
- **procHost.ts:** 100% on every metric.
- **procClient.ts:** 145/146 statements, 100% branches, functions and lines.
  - The one statement missed is the pre-existing `restartTimes.shift()` (now :183), accepted in rounds 1 and 2.
  - Neither file is under a world folder, so the repo gate applies, and it holds.

## New findings (Minor only; no Critical or Important)

- **M-r3-1. Two comments still state the rule M-new-3 replaced.**
  - **procClient.ts:67-76.** It says groups are tracked "from the host's ProcTreeMsg until that request's result". It also says "Only a pid the host reported, and whose result it has not sent, is ever signalled: the result is the host's word that the run is over, after which the pid may be someone else's".
  - **procHost.ts:77-80 (ProcTreeMsg).** It says "Main keeps it until that request's result arrives".
  - Main now deliberately SIGKILLs a group after its result when main already sent it SIGTERM (:223-226). The comment beside that line explains it, but the header invariants now contradict the code.
  - Suggested wording: a result forgets the group unless main has already signalled it, in which case the SIGKILL armed at that SIGTERM still fires (endProcessTree's window).
- **M-r3-2. The new real-process test needs the whole chain to finish inside the 2 s default grace.**
  - The chain is: host SIGTERM, labeller death, reap, IPC result, a 20 ms `waitFor` poll, then `expect(isAlive(grandchild)).toBe(true)` (:196).
  - The runner installs the handlers with no `deps` (`host.installHostExitHandlers(process)`), so the host exits and SIGKILLs the member `TREE_KILL_GRACE_MS` (2000 ms) after the SIGTERM.
  - Normally the chain takes tens of ms. A stall of about 2 s on a loaded macOS runner, though, would make the "still alive" assertion fail although the code is right.
  - The test has never run, since it skips on Windows. Under the zero-flaky bar it is worth hardening before merge, and it is cheap:
    - Let the runner take a grace, for example `host.installHostExitHandlers(process, { graceMs: Number(process.env.TP_GRACE_MS) || undefined })`.
    - Fork this test's host with about 10 s. That stays well inside the 60 s test timeout. The default grace is already proven by the fake-timer test "waits the default grace".
