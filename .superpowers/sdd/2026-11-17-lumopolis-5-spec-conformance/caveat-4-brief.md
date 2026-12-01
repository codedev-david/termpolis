# Caveat 4: one host-wide limit on Lumopolis labelling calls, plus the two flaky tests

## Part A: a host-wide limit on labelling calls
**Today:**
- `label.ts` runs `LABEL_CONCURRENCY` (4) batches at once per labelling run.
- Two or three projects compiling at once (the home, recent worlds, several terminals) each run their own pool. So 8 to 12 hosted CLI processes can start at once.
- The calls go through worldHost.ts `askMain` (about line 443) to main. Main calls `makeWorldLlm` (index.ts about 2731, label.ts).

**Requirements:**
1. Add one semaphore in the main process, shared by every world's labelling. Allow at most `WORLD_LLM_HOST_LIMIT = 4` model calls in flight across all projects. Calls beyond that queue in FIFO order.
2. A queued call still honours its own timeout and cancellation. If its compile is cancelled, or its project's world is closed or removed while it waits, it leaves the queue without ever starting a CLI.
3. Time spent waiting in the queue does not count toward `LABEL_CALL_TIMEOUT_MS` or `LABEL_SLOW_FAIL_MS`. Only the real call is timed; use a monotonic clock as label.ts does now.
4. Progress shown in the pane is unchanged: a queued batch is still "labelling".
5. Keep it a small pure module (for example src/main/world/llmGate.ts) with injected clock/timers, fully unit-tested.

**Tests:**
- two projects × 4 batches never exceed 4 calls in flight
- FIFO order
- a cancel while queued means the CLI never starts
- a timeout counts only the call
- a rejected call frees its slot
- a thrown call frees its slot

## Part B: fix the flaky tests (root cause, never retries or looser assertions)
1. **tests/electron/keyMaterial.test.ts.** The test is "F-IRREGULAR: a short EC key with a line indented or re-wrapped goes whole with its END line". On macOS CI (run 44425096031) it failed after 2 retries with `pkcs8_ec re-wrapped at 64 and 50: expected 134 to be +0`.
   - The keys come from tests/electron/fixtures/freshKeys.ts, probably randomly generated. Some keys must therefore produce a body length or line layout the detector handles differently.
   - Find which property of the key makes it fail. Reproduce it deterministically: loop key generation until it fails, then capture that key's shape.
   - Decide whether the detector (src/main/... keyMaterial) has a real bug for that shape (a real leak, so fix the detector) or the test's expectation is wrong for that shape.
   - Then make the test deterministic: a fixed seed or fixed keys covering the failing shape, plus a property loop over many shapes.
   - Do NOT print or commit real private keys from the machine; generated test keys only.
2. **The headroom speed / timing test that flakes in CI.**
   - Find it in tests/electron/headroom* or tests/**: a test asserting elapsed ms or throughput. Check `gh run list` failures on main over the last 2 weeks with `gh run view <id> --log-failed`.
   - Make it deterministic: assert work done, not wall-clock, or use fake timers or an injected clock.
   - Keep the guard it was meant to provide, for example an algorithmic bound expressed as a step count.

3. **tests/electron/worldTechStack.test.ts:99**, "reads a huge file of type aliases, open braces and braced imports in linear time (round 2 N3)".
   - It asserts the best of several runs is under 200 ms (line 109). It failed locally while an e2e build ran alongside, and passed alone.
   - Keep the guard against a quadratic regression without a wall-clock bound. Options: count the scanner's steps or regex calls through an injected or instrumented hook and assert a linear bound. Or compare the time for N against 2N in the same run and assert a ratio well under 4, which is load-independent.
   - Show it still catches the bug: temporarily reintroduce a quadratic scan (do not commit it) and see the test fail.

4. **e2e/lumopolis-private-repos.spec.ts:235**, "a remembered repository whose login is gone shows Sign in needed". It failed on Windows CI attempt 1 for c3da4906 and 7a6b2c73: no background update reply arrived within 60 s.
   - Find the root cause, whether it is in the product or the test harness.
   - If the product can fail to answer, that is a real bug: someone whose login lapsed would see nothing. Fix the product.
5. **tests/**/outputThrottle.test.ts on macOS.** Every test passed, but an uncaught `cancelAnimationFrame is not defined`, thrown by a timer firing after its environment was torn down, failed the job (run 44919875247, attempt 1).
   - Fix the leak: clean up in afterEach, use fake timers, or have the product guard against a missing rAF if the product is what leaks.

## Done means
- Repo coverage gates hold: lines 97, functions 96, branches 95, statements 96. Lumopolis files stay at 100%.
- tsc and eslint are clean.
- Commits to main named `lumopolis: <sentence>` for Part A and `tests: <sentence>` for Part B, staged by explicit path, with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- `git pull --rebase` if the push is rejected; never force.
- CI is green on all three OSes.

## Update (controller, 2026-11-21)
- Item 4 history: it failed 4 of 4 tries on e2e-windows (2) for c243af16 (run 44930445183, both attempts), then passed on 2649c094 (run 44936447202). It is intermittent, but frequent on the Windows runner. Treat it as the top priority. Get the root cause from the CI logs and artifacts of run 44930445183 (`gh run view 44930445183 --log-failed`, `gh run download`); do not just raise the timeout.
- A related app-side question: can the product end up never answering a background update? If so, that is a product bug: fix the product and pin it with a unit test.
