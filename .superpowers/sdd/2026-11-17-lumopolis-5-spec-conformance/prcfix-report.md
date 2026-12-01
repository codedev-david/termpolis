# PRC fix: a stopped tree run ends its whole tree

Worktree `C:\Users\DavidEngelhart\repos\termpolis-prc`, branch `t16/prc`, base `a212d491`. Nothing was pushed to a branch. `refs/batch/prcfix` was used for the Linux runs and then deleted.

## Commits

| Commit | Fix |
|---|---|
| `f3dafc02` | Fix 1: the tree child is spawned detached through `spawn`, and its output is collected the way execFile collects it |
| `33b4608c` | Fix 2: an ESRCH from the group while the run's own child still runs falls back to the child through its handle, and SIGKILL still follows |
| `d748698b` | Fix 3: the backstop is counted from the kill being delivered (the timeout flake); a cap answers a kill that never comes back; procClient gives a tree request that much more time |
| `1a97d81a` | Follow-up to Fix 1: the negative-status unit test takes ENOENT's number from `util.getSystemErrorMap()`. libuv numbers it -4058 on Windows and -2 on Linux and macOS, so the hard-coded -4058 failed on Linux |

## Fix 1: the tree child leads its own group

**Root cause.** `execFile` does not pass `detached` to its spawn. The tree child therefore stayed in the host's process group. `kill(-pid)` then answered ESRCH, which read as "already gone". Nothing was signalled and no SIGKILL followed. This caused the 6 POSIX failures.

**Change.** `src/main/procHost.ts`:
- A new `spawnTree(bin, args, base, detached, done)` calls `spawn(bin, args, { cwd, env, shell: false, windowsHide, windowsVerbatimArguments: false, detached })`, with `detached = !isWin`. Windows is not detached, because detaching would give the child its own console.
- `spawnTree` reproduces execFile's output handling line for line. Runs without `tree` still go through `execFile`, unchanged.
- `tests/electron/main-thread-allowlist.json` lists the new spawn site (sorted, tag `fallback`).

**execFile behaviours preserved, and the tests that pin them.** "Unit" means `procHost.tree.test.ts` with a fake child; "real" means `procHost.process.test.ts` "a tree run answers as execFile does, on real processes". The real tests run each command both ways, through execFile and through spawnTree, and compare every field callers read: output, error class, name, message, code, killed, signal, cmd, errno, syscall, path and spawnargs.

| Behaviour | Unit test | Real test |
|---|---|---|
| utf8 decoding on both pipes, including a character split across two writes (`setEncoding`) | "reads both pipes as utf8…" | "a clean exit… utf8 decoded across a character split" |
| Failed exit: `Command failed: <cmd>\n<stderr>`, with `code`, `killed`, `signal` and `cmd` | "answers a failed exit with execFile's error…" | "a failed exit: Command failed…" |
| A negative status is named with `getSystemErrorName`; a signal exit has `code: null` | "names a negative status…" | n/a |
| Spawn error (ENOENT, with errno, syscall, path and spawnargs): pipes destroyed, answered once, `cmd` added | "answers a spawn error…" | "a missing binary: the spawn error, ENOENT and all" |
| `maxBuffer` counted in bytes; the overrunning chunk sliced as execFile slices it; RangeError `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`; `killed`; SIGTERM to the child | "cuts stdout at maxBuffer bytes, mid-chunk…" and "cuts stderr at maxBuffer on its own count" | "output past maxBuffer: cut at the limit, the RangeError, the child ended" |
| `maxBuffer: Infinity` counts nothing | "counts nothing with an infinite maxBuffer" | n/a |
| A `kill()` that throws becomes the error, and the later close is ignored | "answers with the kill's own error when SIGTERM throws…" | n/a |
| Exact spawn options: cwd, env, `shell: false`, `windowsHide`, `windowsVerbatimArguments: false`, detached only off Windows | "on POSIX spawns the child detached…" and "on Windows does not detach" | n/a |
| stdin input, cwd and added environment variables | n/a | "stdin input, cwd and added variables reach the child" |
| Timeout semantics: the tree run's timeout is runExec's own timer, as before, with no execFile timer underneath. A timeout ends the tree, keeps the output and reads `timed out after Nms`, killed, SIGTERM | "the timeout ends the tree too, keeps what it printed…" and "with a timeout of 0 arms no timer" | "the timeout ends the whole tree too" |
| Abort signal: runExec's own cancel, as before. An already-aborted signal starts nothing | "starts nothing when the signal is already aborted" and "a cancel ends the tree while the child lives…" | "a cancel ends the stand-in and its grandchild" |
| Runs without `tree` stay on execFile and ignore the signal | "without tree keeps execFile as it was…" | n/a |

## Fix 2: an ESRCH while the leader runs is suspicious

**Change.** In `src/main/processTree.ts`:
- `KillTreeOptions.leader?: LeaderKill` is new, where `LeaderKill = (signal) => boolean`.
- When `kill(-pid)` answers ESRCH and the caller holds a leader handle, the signal goes to the child through that handle.
- A handle that reached the child counts as `sent`, is logged once by pid, and SIGKILL follows after the grace.
- A handle that answers `false` (the child was already reaped) reads as `gone`.
- A handle that throws is `failed` and is logged once.
- Windows never asks the handle.

**Why it never kills a guessed pid.** The handle is `(sig) => !exited && child.kill(sig)`, the ChildProcess's own `kill`. Node signals nobody through it once the child has been reaped, and runExec stops using it at the child's `exit`. It never names a pid read from anywhere else, and nothing enumerates processes.

**Where the handle is passed.** runExec hands it to `endProcessTree` on a cancel or a timeout, POSIX only. The host's exit path (SIGTERM on leave, SIGKILL at the exit) also gets it: `groupsInFlight` is now a `Map<pid, LeaderKill>`.

**Tests.**
- `processTree.test.ts` "a group that answers ESRCH while its leader runs", 7 tests:
  - the fallback, then SIGKILL, with one log;
  - a `false` handle reads as gone and arms no timer;
  - SIGTERM taken by the group, SIGKILL gone;
  - a handle that throws is failed and logged once;
  - the handle is not asked when the group takes the signal;
  - the quit/sync path and `signalProcessGroup` use the handle;
  - Windows never asks it.
- `procHost.tree.test.ts`: "on POSIX hands processTree the handle on its child, which signals it only until it exits" and "hands each group the handle of the run that leads it".
- Real processes (`procHost.process.test.ts`, "a group that was never made", macOS and Linux): a child spawned outside its own group.
  - Without the handle, ESRCH reads as gone and the child is left running. This is the batch 2 failure, reproduced.
  - With the handle, the child gets SIGTERM, then SIGKILL, and exits on SIGKILL, with one log line.

## Fix 3: the timeout flake ("the timeout ends the whole tree too")

**Root cause.** The 3 s backstop (`TREE_STOP_SETTLE_MS`) was armed at the stop, before the kill was delivered.
- On Windows, `taskkill /T /F` takes about 1.2 s on an idle machine and more than 3 s under load.
- Under load, the backstop therefore fired while taskkill was still ending the tree. It answered the timeout with empty output, and the assertion `expected '' to contain 'half an answer'` failed.
- The same race was seen on Linux at the base (see below), where the group was never signalled at all.

**Change.** In `src/main/procHost.ts`:
- **The backstop waits for the kill.** It is armed only when `endTree`'s promise settles, whether it fulfils or rejects. When nothing is killed (Windows with the root already exited), it is armed at once.
- **A cap answers a kill that never comes back.** `TREE_STOP_MAX_MS = 2 * TASKKILL_TIMEOUT_MS + TREE_STOP_SETTLE_MS` (23 s) covers two capped taskkills plus the settle time, and answers the request even if the kill never returns.
- **The client waits long enough.** In `src/main/procClient.ts`, a tree exec request's client timer gets `TREE_STOP_MAX_MS` added, so the host, not the client, answers a slow stop. Non-tree calls are unchanged (still 15000 ms; the existing test pins this).

**Why this is "wait on a condition", not a longer sleep.** The 3 s settle time is unchanged. What changed is where it is counted from: the condition "the kill was delivered". The process test already polls for the pid file and for each process's death.

**Tests.**
- `procHost.tree.test.ts`:
  - "counts the backstop from the kill being delivered, so a slow taskkill still lets the output through": taskkill is held for settle time + 2 s, and the timeout still carries its output;
  - "arms the backstop when the kill is refused too, and is answered by the cap when it never comes back";
  - "arms no backstop once the request is answered while the kill was on its way": no timer is left behind.
- `procClient.test.ts`: "gives a tree call the time its host may take to end the tree after the timeout".

**Load proof (Windows).** A scratch harness ran the real `runExec` (bundled with esbuild) under 24 busy-loop CPU hogs.
- Timeout runs: all 4 settled 2.2 s to 7.7 s after the stop, and all kept both `half an answer` and `labeller up`. The 7.7 s run is one the old 3 s backstop would have answered empty.
- Cancel runs: 3 of 3 settled as cancelled with stderr intact.

## Windows proof (this laptop)

Before vitest: `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER; export PATH="/c/Program Files/Git/cmd:$PATH"`.

```
node node_modules/vitest/vitest.mjs run tests/electron/processTree.test.ts tests/electron/procHost.tree.test.ts \
  tests/electron/procHost.test.ts tests/electron/procClient.test.ts tests/electron/secondOpinionDeliver.process.test.ts \
  tests/electron/secondOpinionDeliver.test.ts tests/electron/procHost.process.test.ts tests/electron/procHost.exit.process.test.ts \
  --coverage --coverage.include=src/main/procHost.ts --coverage.include=src/main/processTree.ts --coverage.include=src/main/procClient.ts ...
 Test Files  8 passed (8)
      Tests  249 passed | 5 skipped (254)
All files       |   99.76 |      100 |     100 |     100 |
 procClient.ts  |   99.31 |      100 |     100 |     100 |
```

- `procHost.ts` and `processTree.ts` are at 100% on every measure (the text reporter lists only files below 100%).
- `procClient.ts` has 100% lines, branches and functions. Its statements were 99.31% at `a212d491` too (checked with the base file), and the changed lines are covered.
- The 5 skips are the macOS/Linux-only describes.
- After `1a97d81a`, `procHost.tree.test.ts` passes 51/51.

Gates:
- `mainThreadScan.test.ts` run alone: 23/23.
- `endpointActivityGuard.test.ts` run alone: 8/8.
- `installerNsh.test.ts` (installer-update): 6/6.

Static checks:
- `tsc --noEmit` passes, both `tsconfig.node.json` and `tsconfig.test.json` (`--composite false`).
- eslint with `--report-unused-disable-directives` is clean on every changed file.

## Linux proof (david-linux, Gemini through linked_machines)

- **Setup.** The head was pushed to `refs/batch/prcfix` and fetched into `/home/david/repos/termpolis-prcfix`. The runner script ran under `setsid nohup`, logging to `/tmp/prcfix.log`; a plain `nohup … &` was killed with the agent's shell. `npm ci` was run once (package files are identical between base and head); no build was needed.
- **Tests run.** The 3 process files were `procHost.exit.process.test.ts`, `procHost.process.test.ts` and `secondOpinionDeliver.process.test.ts`.

**At the base, `a212d491`: the 6 failures.**
```
 × a cancel ends the stand-in and its grandchild, and the exec settles as cancelled with no output   (expected '' to contain 'labeller up')
 × the timeout ends the whole tree too, not only the direct child                                     (expected '' to contain 'half an answer')
 × on a SIGTERM, the run's whole group ends with it
 × on a SIGINT, the run's whole group ends with it                                                    (expected false to be true)
 × a member that ignores SIGTERM and let go of the run's pipes still gets SIGKILL, though the run was answered
 × macOS and Linux: main ends the group the host reported
 Test Files  2 failed | 1 passed (3)
      Tests  6 failed | 4 passed | 1 skipped (11)
```

**At `d748698b`: the 3 process files, 3 runs, all green.**
```
=== head1   Test Files  3 passed (3)   Tests  17 passed | 1 skipped (18)
=== head2   Test Files  3 passed (3)   Tests  17 passed | 1 skipped (18)
=== head3   Test Files  3 passed (3)   Tests  17 passed | 1 skipped (18)
```
- Each run passed "the timeout ends the whole tree too" in about 10 s, "on a SIGTERM/SIGINT, the run's whole group ends with it" in about 2.1 s each, and "without the handle, ESRCH reads as gone and the child is left running (the batch 2 failure)".
- The 1 skip is a Windows-only test in `secondOpinionDeliver.process.test.ts`.

**Unit run at `d748698b`.** The unit files (processTree, procHost.tree, procHost, procClient, secondOpinionDeliver) gave 235/236 on Linux. The one failure was the hard-coded -4058 described above, fixed in `1a97d81a`.

**Final runs at `1a97d81a`, 3 times.** Each run covers the 3 process files plus the 5 unit files.
```
1a97d81a lumopolis: the tree-run unit test for a negative ex
=== final1   exit 0   Test Files  8 passed (8)   Tests  253 passed | 1 skipped (254)
=== final2   exit 0   Test Files  8 passed (8)   Tests  253 passed | 1 skipped (254)
=== final3   exit 0   Test Files  8 passed (8)   Tests  253 passed | 1 skipped (254)
```

The ref `refs/batch/prcfix` was deleted afterwards (`git push origin :refs/batch/prcfix`). No e2e was run on that box.

## macOS (no machine): why it is covered

The POSIX code path is one path, `!isWin`, and the same code runs on Linux and macOS:
- `spawn` with `detached: true` calls `setsid()` on both.
- `kill(-pid, sig)` reaches the group on both.
- A group id is not reused while any member lives on either.
- `ChildProcess.kill` behaves the same.

The places where macOS differs were already handled or don't apply:
- `isAlive` in the process tests reads `/proc` for zombies on Linux only. On macOS it uses `kill(pid, 0)`, as before.
- The cwd test uses `existsSync('labeller.cjs')` rather than comparing paths, so the macOS `/var` to `/private/var` tmpdir symlink does not matter.
- The ESRCH handling is errno-based. `getSystemErrorName` and `getSystemErrorMap` map macOS's numbers natively, which is exactly what `1a97d81a` made the unit test rely on.

The macOS CI runner executes the same describes (`skipIf(win32)`).

## Concerns

1. **Corrected in the Minor sweep below.** As of 1a97d81a, a maxBuffer overflow on a tree run sent SIGTERM only to the leader, as execFile does. The claim first written here, that the host's exit would still end a surviving grandchild, was **wrong**. The run is answered as soon as the leader closes. That drops the group from the host's `groupsInFlight` and from procClient's list, so nothing was left to end the grandchild (re-review N2). 9c4f2488 ends the whole tree at the cut.
2. **ChildProcess.kill reports some failures as an `'error'` event rather than a throw.** With the leader handle, EPERM arrives as an `'error'` event; spawnTree's error path answers it once. On POSIX the leader is the host's own child, so EPERM is not expected.
3. **A zombie leader can trigger the fallback log once.** If the group is already gone but node has not yet reaped the leader, the handle still returns true. The cost is one harmless log line and a signal to a zombie, never to another process.
4. **A stopped tree request can now take up to 23 s longer to time out on the client** (`TREE_STOP_MAX_MS`). Only `tree` exec requests are affected, and only when taskkill hangs; the host answers first in every normal case.
5. **No Job Object or cgroup (PRC2) was implemented,** as the brief instructed. A grandchild that calls `setsid` itself still escapes the stop.

## Minor sweep

The re-review (prcfix-rereview.md) found 0 Critical, 0 Important and 2 Minor. Both Minors are fixed, one commit each, on top of 1a97d81a.

| Commit | Fix |
|---|---|
| `246f3cf8` | N1: a spawn with no pipes no longer throws |
| `9c4f2488` | N2: output past maxBuffer ends the whole tree |

### N1: a spawn with no pipes (EMFILE or ENFILE)

**The bug.** On EMFILE or ENFILE, node returns a child that has no stdout and no stderr, and emits the error on the next tick. spawnTree used `child.stdout!` before its 'error' listener was on, so it threw a TypeError. The spawn error then had no listener and went uncaught, which ended the proc host (or main, on the in-process fallback).

**The fix.**
- The 'close' and 'error' listeners now go on first.
- Every use of a pipe (`setEncoding`, `on('data')`, `destroy`) is written `?.`, as execFile guards its own with `if (child.stdout)`.
- The run answers once, with the spawn's own error and `cmd`.

**Unit tests (procHost.tree.test.ts).**
- A fake child with `stdout` and `stderr` both null emits EMFILE and then 'close'. The run answers once with that error and `cmd: 'claude -p'`, and nothing throws.
- A child with only stdout still cuts its output at maxBuffer. This covers the other side of each `?.`.

### N2: output past maxBuffer ends the whole tree

**The fix.**
- spawnTree takes an `endTree` hook. At a maxBuffer cut it destroys both pipes and marks the run killed.
- It then ends the tree with the same call a cancel uses: `endProcessTree(pid, { platform, canRetry, leader })`. On macOS and Linux that is SIGTERM to the group, then SIGKILL after the 2 s grace. On Windows it is `taskkill /T /F`.
- Only after that does it send SIGTERM to the child, as execFile does. Ending the tree first matters on Windows, where taskkill /T only walks down from a live root.
- On Windows, once the root has exited, only the child is ended: its pid may already belong to another process.
- An endTree that rejects still leads to the child's SIGTERM.
- The answer is unchanged: the stdout cut at the limit, with execFile's RangeError `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`.
- The SIGKILL timer for the grace does not depend on `groupsInFlight`, so it still fires after the run has been answered and its group forgotten.
- This is safer than execFile.

**Also in 9c4f2488.**
- runExec builds the stop's endTree call once (`endTree` / `endLiveTree`), and the stop and the cut share it.
- The spawnTree doc comment describes both departures from execFile.
- A long comment line in processTree.ts is re-wrapped.

**Tests.**
- **Real processes (procHost.process.test.ts), on every platform.** The new test is "output past maxBuffer ends the whole tree, a grandchild that ignores SIGTERM included". A stand-in starts a grandchild that ignores SIGTERM and shares its pipes (in the same group on POSIX, detached on Windows). It writes its pid file and then prints 5000 bytes, with maxBuffer at 1000. The test expects:
  - exactly 1000 bytes of stdout;
  - the RangeError;
  - the stand-in dead;
  - the grandchild dead. On POSIX only the SIGKILL after the grace can end it.
- **The same test against the code before N2.** I swapped procHost.ts back to 246f3cf8 and ran it on Windows. It **failed**: the grandchild was still alive after 10 s (`expected false to be true`). With 9c4f2488 it passes.
- **Unit tests (procHost.tree.test.ts).**
  - The tree is ended first, with `(4242, { platform: 'linux', canRetry, leader })`, and the child gets SIGTERM only once that kill is delivered.
  - On Windows the tree is ended while the root lives, and only the child once the root has exited.
  - When the kill throws and the injected endTree rejects, the run still answers with the kill's own error.

### Results at 9c4f2488

**Windows (this laptop).**
- tsc (node and test configs): clean.
- eslint with `--report-unused-disable-directives`: clean.
- The 3 process files plus the 5 unit files: 8 files, **253 passed, 5 skipped**.
- Coverage of procHost.ts and processTree.ts: **100%** statements (275/275), branches (206/206), functions (62/62) and lines (215/215).
- Each file run alone:

  | File | Tests |
  |---|---|
  | processTree | 56/56 |
  | procHost.tree | 54/54 |
  | procHost | 27/27 |
  | procClient | 52/52 |
  | secondOpinionDeliver | 50/50 |
  | endpointActivityGuard | 8/8 |
  | mainThreadScan | 23/23 |

**Linux (david-linux, through the hidden ref refs/batch/prcfix, deleted afterwards).**
- The 3 process files plus the 5 unit files, run once, with no e2e: exit 0, 8 files, **257 passed, 1 skipped**, the new grandchild test included (finished 09:36:09 UTC). Afterwards `git ls-remote` showed the ref was gone.

## Minor sweep 2

The sweep check (prc-sweep-check.md) approved N1 and N2. This round closes three of its minors, one commit each, on top of 9c4f2488.

| Commit | Minor | What changed |
|---|---|---|
| `1e79fac5` | M3 | The overflow kill runs at most once |
| `762b0fa9` | M1 | The flood waits for the grandchild |
| `5c1db3ca` | M2 | The exec timeout is half the test's |

### M3: the overflow kill runs at most once

**The bug.** `collect()` called `kill()` for every overrun. That happened when both pipes overran, or when a survivor kept writing to a pipe that a timeout or Cancel had left open. An overrun after the backstop or the cap had answered the run then called `endProcessTree` on `child.pid` again. By then the answer had forgotten the group and nothing held a live handle to it.

**The fix.**
- **In spawnTree.** `collect()` still cuts the chunk. After the first overrun, `killed` is set, so a second overrun ends nothing and does not replace the first stream's error.
- **In runExec.** The cut's tree kill (`endLiveTree`) is skipped when the run is `stopped` (the stop has already ended the tree) or `settled` (the answer has forgotten the group). On Windows it is also skipped once the root has exited, as before.

**Unit tests (procHost.tree.test.ts).** Both fail on 9c4f2488, where endTree is called 2 and 3 times.
- Both pipes overrun: endTree runs once, the child gets one SIGTERM, and the error is stdout's.
- A cut after a timeout stop, before and after the backstop's answer, and a cut after a run answered by its pipes closing: endTree is never called again.

### M1: the flood waits for the grandchild's own readiness

**The bug.** The flood began after a fixed 1.5 s. On a loaded runner the grandchild could still be without its SIGTERM handler at the cut, die from the SIGTERM, and the test would pass without proving the SIGKILL leg.

**The fix.**
- The grandchild is its own fixture, `grandchild.cjs`. It writes `<pid file>.ready` once its SIGTERM handler is on.
- When a SIGTERM reaches it, it writes `.term` with the time, then `.beat` every 50 ms.
- The stand-in polls for `.ready` and prints the 5000 bytes only then.

**What the test checks.** On macOS and Linux it also expects a beat later than the SIGTERM, with the grandchild dead. That shows the grandchild lived past the group's SIGTERM, and only the SIGKILL after the grace could have ended it. Windows sends no SIGTERM (taskkill /T /F), so there the test checks the death only.

### M2: the run's timeout is half the test's

The exec timeout is now 30 s, under the test's 60 s. A stand-in that never floods now fails through the run's own stop, which ends the tree and reads as a timeout in the assertions, rather than through vitest's limit.

### Results at 5c1db3ca

**Windows (this laptop).**
- tsc (node and test configs): clean.
- eslint: clean.
- The 8 files: **255 passed, 5 skipped**.
- Coverage of procHost.ts and processTree.ts: **100%** statements (277/277), branches (210/210), functions (62/62) and lines (216/216).
- endpointActivityGuard alone: 8/8. mainThreadScan alone: 23/23.

**Linux (david-linux, through the hidden ref refs/batch/prcfix).**
- The 8 files, run once with `nice -n 19` and `--maxWorkers=2`, with no e2e: **pending**. The launch at 5c1db3ca went out, but david-linux stopped answering and twice went offline while the e2e measurement ran there. One check came back showing no log, so the first launch never started. A relaunch went out after that; whether it ran is not known. The ref refs/batch/prcfix stays until the run is read, then gets deleted.
