Verdict: APPROVE

# PRC pre-landing polish check (98951f57..ae24bde4)

Scope: M-r3-1 and M-r3-2 only. Worktree C:\Users\DavidEngelhart\repos\termpolis-prc, no edits, no commits.

## M-r3-1 (comments): fixed, matches the code
- procClient.ts TrackedGroup header: the three rules match the code.
  - Host alive: `if (groups.get(msg.id)?.host !== null) forgetGroup(msg.id)` on the result.
  - Main is ending the group: `endGroup` sets `host = null` and arms the SIGKILL timer, so the result no longer forgets it. A SIGTERM that finds the group gone does `groups.delete` at once.
  - Reported after its host's exit: `if (exitedHosts.has(t)) endGroup(...)`.
- The stale "until that request's result" and "only a pid whose result was not sent" wordings are gone.
- procHost.ts ProcTreeMsg and installHostExitHandlers comments match `leave()` (SIGTERM, `termed` set) and the 'exit' handler (SIGKILL over `termed` and `groupsInFlight`).
- Both commits touch comments only.

## M-r3-2 (grace variable): conditions met
1. Read once at startup: `const graceMs = deps.graceMs ?? hostGraceMs()` runs at install, before the handlers. The unit test changes the variable after install and shows the change is ignored.
2. Bounds: `Number.isInteger(ms) && ms >= 1 && ms <= 60_000`, else `TREE_KILL_GRACE_MS` (2 s).
   - Tests cover unset, '', 'abc', '0', '-5', '1.5' and '60001' (default), and '1', '10000' and '60000' (accepted).
   - NIT: `Number()` also accepts ' 5 ', '1e3', '0x10' and '+5'. All land inside the bounds, so it is harmless. `/^\d+$/` would be stricter. Optional.
3. Production never sets it:
   - No `src` file other than procHost.ts mentions it (grep).
   - The default-grace test asserts it is unset.
   - The host inherits main's env, and nothing in main sets the variable.
4. Cannot stop signalling:
   - `graceMs` feeds only the `setTimeout(() => proc.exit(0), graceMs)` line.
   - The SIGTERM loop runs before that timer, and the SIGKILL sits in the 'exit' handler. Neither reads `graceMs`.
   - The worst case is a host that lingers up to 60 s before exiting. Main's `shutdownProcHost` also ends the groups itself, and will-quit SIGKILLs the rest.

## Flake check on the stubborn real-process test
- No upper bound and no race of its own. It has a grace of 10 s and a test timeout of 60 s.
- The only added assertion is `Date.now() - told >= 9_000`.
  - `told` is taken before `host.kill`, and the host's exit is at least 10 s after its SIGTERM handler runs. A slow runner only makes the gap longer.
  - Timer jitter is 1 ms against a 1 s margin.
  - The host cannot exit early: a group is in flight at the SIGTERM (the labeller is alive), so `leave()` takes the timer path rather than `proc.exit(0)` at once.
- Remaining time-sensitive step: the result and the `isAlive(grandchild)` check must land inside 10 s of the SIGTERM. That is a 5x margin over the old 2 s and is what the fix buys. A runner stalled for more than 10 s would still fail it, which I judge acceptable.
- NIT: `vi.unstubAllEnvs()` at the end of the env-grace test (procHost.tree.test.ts:330) runs inline. If an assertion before it failed, the stub would leak into later tests in the file. The file's `afterEach` (line 51) does not call it. Moving it into `afterEach` is optional hygiene.
- Not run here: the POSIX real-process tests skip on Windows. CI on macOS and Linux is their first run, as the implementer says.

## Policy question: recommendation
Gate it. Honour the variable only when `process.env.NODE_ENV === 'test'`.
- Precedent: agentPaths.ts:180 gates `TERMPOLIS_TEST_SHIM_DIR` the same way.
- It costs nothing for the test:
  - Vitest sets NODE_ENV=test.
  - `forkHost` passes `{ ...process.env, ... }`, so the forked host inherits it.
  - `hostGraceMs` would read `env.NODE_ENV` from its `env` parameter, so the unit tests pass `{ NODE_ENV: 'test', [HOST_GRACE_ENV]: v }`.
- Benefit: a packaged build cannot be lengthened by a stray shell variable, and the "tests only" comment becomes true in code.
- Not blocking. The cap of 60 s and the fact that it never affects signalling make the ungated version safe. Land it as is, or add the gate as a follow-up. If the gate is added, add test cases for 'production' and unset NODE_ENV to keep procHost.ts at 100%.

## Tests run
Command: `node node_modules/vitest/vitest.mjs run` on procHost, procHost.tree, procHost.process, procHost.exit.process and procClient, with PROMPT_COMMAND and TERMPOLIS_LIMIT_CHOOSER unset and Git on PATH.
- Result: 5 files passed, 114 tests passed, 3 skipped. The skipped 3 are the POSIX-only real-process tests.
- Coverage of procHost.ts: 100% statements (115/115), branches (105/105), functions (28/28) and lines (90/90).
- procClient.ts, in the same run: 99.3% statements (the known pre-existing `restartTimes.shift()` miss), 100% on branches, functions and lines.
