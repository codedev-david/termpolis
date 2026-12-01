# PRC minor sweep check (1a97d81a..9c4f2488)

Verdict: APPROVED. N1 and N2 ADDRESSED. Critical 0 / Important 0 / Minor 3.

## N1 (no pipes on EMFILE/ENFILE): ADDRESSED
- Every use of child.stdout/stderr is optional-chained (setEncoding, on, destroy). The 'close' and 'error' listeners go on before any pipe use.
- The next-tick 'error' sets ex, destroys what pipes exist, and calls exitHandler, which has an `exited` guard. A later 'close' returns at once. One answer.
- With pid undefined, runExec registers no group, and child.stdin is guarded. Nothing is signalled.

## N2 (maxBuffer ends the tree): ADDRESSED
- collect() on overflow sets ex, then kill(): destroy pipes, then endTree(), then child.kill('SIGTERM') on both resolve and reject.
- endTree runs the same endProcessTree path as a Cancel: SIGTERM to the group, SIGKILL after the 2 s grace, leader fallback. On Windows it is gated on `exited`.
- Order is tree first, child second, as the commit says.

## Exactly-once
- spawnTree answers once (the `exited` guard). runExec.finish has a `settled` guard.
- The paths checked: overflow then timeout, overflow then Cancel, Cancel then overflow, the cap and backstop timers against 'close', term() throwing, and 'error' then 'close'. Each answers once.
- Which outcome wins follows whoever reaches finish first. A stop after overflow gives cancelled or timed out, as before. That is reasonable.

## Handle-less signalling
- term() uses the child handle, which node no-ops after reap. The Windows tree kill is gated on `exited`.
- POSIX signals -pid after the leader exits: deliberate, documented, and unchanged.

## Test flake review (procHost.process.test.ts, 'output past maxBuffer ...')
- No pid-file wait is needed. The file is renamed into place before the 1.5 s flood, and the run is awaited, so the read is safe.
- The only wait is waitDead: condition-based, polls every 100 ms, bounded at 10 s. The SIGKILL is due about 2 s after the answer, so the margin is about 5x.
- readPids elsewhere is bounded at 30 s and condition-based.
- Minor M1: the 1500 ms delay before the flood is a fixed sleep, not a condition. On a very loaded runner the grandchild may not have installed its SIGTERM handler by then. It would die on SIGTERM and the test would still pass without proving the SIGKILL leg. That is a false green, never a flake.
- Minor M2: the test timeout (60 s) equals the exec timeout (60 s). A hang fails by vitest timeout, not by the exec's own tree stop. Still bounded, and afterEach cleans up. A shorter exec timeout (about 30 s) would fail more clearly.

## Other Minor
- M3: collect() can call kill() more than once. It happens when stdout and stderr both overflow, or when overflow comes after a timeout or Cancel stop. A late overflow after the run has been answered (cap or backstop, with a survivor still writing to a pipe that stop() did not destroy) calls endTree on child.pid again, with no live handle. The group is by then already SIGKILLed, and the window is narrow, the same one accepted for the later SIGKILL. A `killed` guard in collect() would remove it. No effect on correctness of the answer.

## Constraints
- Async only (no sync calls added), no process enumeration, the processTree.ts change is comment-only.
- I ran procHost.test, procHost.tree.test, processTree.test and procHost.process.test: 145 passed, 2 skipped. procHost.ts is 100%. processTree.ts shows 205/206 branches in this subset, at the quit-time spawnSync path (line 234), which the other unit files cover. Your report's 100% for all 8 files is plausible. I did not run the other 4.
