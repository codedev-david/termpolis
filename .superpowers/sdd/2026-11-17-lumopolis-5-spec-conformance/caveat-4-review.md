# Caveat 4 review (2649c094..81393a4b, 7 commits)

Inputs read: caveat-4-brief.md (with the controller's 2026-11-21 update), caveat-4-report.md, the full review diff, and these sources: llmGate.ts, worldClient.ts, worldHost.ts, label.ts, ipc.ts, index.ts (around lines 2660-2770), procClient.ts, sources.ts, gitSource.ts, keyMaterial.ts and useOpenWorld.ts.

I ran no tests. CI status comes from the report (run 44946531950) and was not independently checked.

## Verdicts

- **Spec compliance: ❌.** Two requirements are not met:
  - A.2: a removed world's labelling is stopped only for the calls in flight at that moment.
  - B.4 with the controller update: the product can still never answer a background update, and the root cause was not taken from the CI logs.
- **Task quality: Changes needed.** The gate is well built, and the B1, B2, B3, B5 and B6 test fixes are good. The two gaps above are real and small to close.

## Spec compliance, item by item

### Part A

| # | Requirement | Verdict | Notes |
|---|---|---|---|
| A.1 | One semaphore in main, limit 4, FIFO | ✅ | One `createLlmGate` per `WorldClient` (worldClient.ts ~622), and index.ts:2739 creates the only client. FIFO queue. `WORLD_LLM_HOST_LIMIT = 4`. |
| A.2 | A queued call honours its timeout and cancel; it leaves the queue without a CLI if its compile is cancelled or its world closed or removed | ❌ partial | The timeout is honoured: the host's 30-min queue backstop, then `llm-cancel`. Host cancel, host exit and labelling off all work. **Removal is not sticky** (Important 1). "Compile cancelled" and "world closed" are not concepts in the product: the host has no compile cancel, and closing the view does not stop background labelling. Treat those as not applicable, but say so in the docs or brief. |
| A.3 | Queue wait not counted toward LABEL_CALL_TIMEOUT_MS or LABEL_SLOW_FAIL_MS; monotonic clock | ✅ (Minor 1) | The gate's limit starts at `onStart`, the host's limit at `llm-started`, and `labelBatch` resets `started`. The clock is `performance.now()`. |
| A.4 | Pane progress unchanged | ✅ | No change to progress. |
| A.5 | Small pure module, injected timers, fully unit-tested | ✅ | llmGate.ts has 132 lines, uses `GateTimers` and has 13 tests. The report claims 100% coverage. |
| Tests | 2×4 ≤ 4; FIFO; cancel while queued, no CLI; timeout counts only the call; rejected frees; thrown frees | ✅ | All six are in worldLlmGate.test.ts. worldClient.test.ts repeats the 2×4 and cancel cases end to end. |

### Part B

| # | Item | Verdict | Notes |
|---|---|---|---|
| B.1 | keyMaterial short EC key: find the shape, decide detector or test, deterministic seeds plus a property loop, no real keys | ✅ (Minor 2, 3) | A real leak, fixed in the detector (keyMaterial.ts:618). Keys are generated from seeds at run time. The test asserts that the rare seeds still have the failing shape. |
| B.2 | Headroom speed guard: deterministic, keeps the algorithmic bound | ✅ (Minor 4) | It counts the work native `indexOf` does (`covered === text.length`, 6001 calls). Red-proven with two planted bugs. |
| B.3 | worldTechStack: no wall clock, still catches a quadratic scan | ✅ (Minor 5) | A same-run ratio, best of 7. Red values 19.8 and 130.7. |
| B.4 | private-repos:235: root cause from the CI logs of run 44930445183; fix the product if it can fail to answer, and pin it with a unit test | ❌ | The rename retry is reasonable and bounded. But the evidence is a local synthetic repro, not the CI logs or artifacts. The renderer still drops the background update on any failed touch, and no unit test pins an answer (Important 2). |
| B.5 | outputThrottle leaked timer | ✅ | Both blocks now use fake timers, with `useRealTimers` and `unstubAllGlobals` in afterEach. Red/green shown. |
| Done | Gates, tsc, eslint, commit names, CI green on three OSes | ✅ per the report | One caveat: 2cd9cdf0 is named `tests:` but changes product code (Minor 2). |

## Findings

### Critical

None.

### Important

**1. Removing a world cancels only the labelling calls in flight at that moment. Its label run keeps starting CLIs afterwards.**

Code involved:
- ipc.ts:479
- worldClient.ts:209-224 and 574-576
- label.ts:758, 809 and 870
- worldHost.ts labelLater/labelOnce

How it happens:
- `cancelLabelling(key)` aborts only the entries in `llmCalls` at that instant. Nothing remembers that the key was removed.
- `roots` is never cleared: worldClient.ts has `roots.set` but no `roots.delete`. So `answerLlm` keeps accepting `llm` requests for the key (`root !== undefined` at worldClient.ts:211-213).
- In the host, the world's labelling pass goes on:
  - `labelWorld`'s pool keeps issuing its remaining batches.
  - Each cancelled call comes back null with `took ≈ 0`, because `begin()` runs at finish (worldHost.ts ~536-544). That counts as a quick failure (`pass.quick++`, label.ts:758) and as `'retry'`.
  - `pass.reached` is normally already true, so `noModel` stays false. `secondChance` (label.ts:809, 870) then asks for each cancelled batch again.

Scenario:
- A user removes a 40-batch world while it labels.
- The ≤4 queued or running calls are dropped.
- The next tick, the pool posts batches 5-8 plus second-chance re-asks for the dropped ones. Each gets a slot and starts a real `claude -p` for a world that is gone, taking slots from the worlds the user still has.

The new worldClient test (diff ~1462-1518) checks only calls that already exist when `cancelLabelling` runs. No test sends an `llm` for the key after the cancel.

Fix (small):
- In worldClient, keep a `removed` set filled by `cancelLabelling(key)`. `answerLlm` answers null for a key in it.
- Clear the key from the set on the next `compile`/`get` for it (a re-added world).
- Optionally post a host message that ends that key's label run, so the host stops batching.

Pin it with a test: `cancelLabelling(K)`, then a fresh `llm` for K → `llm-result null`, no `llm-started`, `llm` never called. Then compile K again → the next `llm` for K runs.

**2. B4: the product can still never answer a background update. The root cause was not taken from the CI run the controller named.**

Code involved:
- useOpenWorld.ts:117-121
- ipc.ts:495-502
- sources.ts:116-134 and 150-204

The renderer still drops the update:
- `open()` calls `updateInBackground(e.key)` only when `worldTouchSource` succeeded and returned a git, non-token entry.
- When the touch fails, `res.success === false`, so `e` is null and no background update is ever requested.
- Ways a touch can fail: 5 EPERMs in a row (for example an AV scan holding the file longer than about 1 s), EACCES from a permission problem, ENOSPC, or a `.bad`-rename race.
- The user whose login lapsed then sees nothing, which is exactly the failure the brief calls a product bug.

The controller's update ("fix the product and pin it with a unit test") is therefore not met. The retry makes the trigger rarer but does not close the gap.

Fix:
- Decouple the update from the touch result. When touch fails, fall back to the entry the pane already holds in `entries` (or `worldGetSource(key)`), and still call `updateInBackground` for a git entry whose login is not `'token'`.
- Add a renderer unit test in which `worldTouchSource` resolves `{ success: false }` for a remembered git entry: `worldUpdateSource` is still called, and `needsLogin` still shows "Sign in needed".

The evidence gap:
- The brief's update asked for the root cause from `gh run view 44930445183 --log-failed` and the run's artifacts.
- The report gives only a local race repro (531/2000) and does not say whether the CI logs or artifacts were examined.
- The touch handler swallows its error with no log (ipc.ts:500), so the CI log could not have shown an EPERM.
- The repro is plausible but unconfirmed for the failing runs.
- Add a log line, for example `console.warn('[world] touch-source failed', code)` through the app log, so the next occurrence is attributable. The report should then say plainly that the CI root cause is inferred, not observed.

The in-process race is not removed:
- The race the report describes is the registry against itself. `list()` and `get()` call `load()` (a `readFile`) outside the `serial` chain, while `touch()` renames onto the same file.
- A reader-writer lock in `createSourceRegistry` would remove that race deterministically (writes exclusive, reads shared).
- The rename retry would then remain only as the guard against external readers (AV, indexer).
- Recommended, not required, if the renderer fallback above lands.

What is fine:
- `renameWithRetry` is bounded: 5 attempts, 100+200+300+400 ms = 1 s of sleep (gitSource.ts:271-289).
- It is async (setTimeout) and never blocks main.
- Only EPERM, EACCES and EBUSY are retried.
- Unit tests cover retry success, EBUSY and the EACCES give-up with exact waits.

### Minor

**1. The gate starts its limit before the env build, but the CLI's own 120 s limit starts after it** (index.ts:2757-2768, worldClient.ts ~218-222).
- `onStart` fires and the gate's `LABEL_CALL_TIMEOUT_MS` timer starts before `worldSettings.ready()` and the `worldClaudeExec` env build. The `claude -p` exec timeout (`LABEL_CALL_TIMEOUT_MS`, label.ts:163) starts only when the process spawns.
- So a reply that arrives at about 119 s of CLI time is discarded as a gate timeout whenever the env build took more than about 1 s.
- This slightly contradicts "only the real call is timed". It is harmless for cost, because the slot is still held until the CLI exits.
- Either give the gate a few seconds of slack over the CLI limit, or report "started" from inside `llm` once spawned.

**2. B1 changes product behaviour under a `tests:` commit** (2cd9cdf0, keyMaterial.ts:618).
- A detector change in the redaction path is a product change.
- The brief's naming rule for Part B led here, but the commit subject hides it from anyone scanning the log for behaviour changes.
- Note it in the release notes or changelog.

**3. B1's new rule runs before the test-key guard and applies to non-fixed structures too** (keyMaterial.ts:618 vs 620-624).
- The rule is correct for every key length I checked:
  - the slice from `ceil(priv[0]·4/3)` gives 66 characters for the failing P-256 PKCS#8 block;
  - it gives about 42 characters for Ed25519 and X25519 PKCS#8;
  - when the decoded head does not reach `priv`, the slice is short or empty, `looksRandom` fails, and the old logic decides, so nothing regresses;
  - all-A, all-FF and `priv = 1` test keys still fail `looksRandom` on the run cap.
- Because the rule sits ahead of the "shown text is not random-looking" guard, a documentation key whose private bytes are varied but not random (for example 0x01..0x20) may now be removed instead of flagged.
- That is the fail-safe direction, but it is a behaviour change.
- Add one test with such a key, so the chosen behaviour is pinned rather than accidental.

**4. B2's guard is tied to `String.prototype.indexOf`** (tests/electron/headroomReminders.test.ts, diff ~1115-1177).
- A refactor to a regex or `includes` scan breaks the test without any regression.
- Acceptable. A one-line comment saying so would save the next person time.

**5. B3's report gives the red ratios but not the green ones** (tests/electron/worldTechStack.test.ts, diff ~2517-2572).
- Without the passing values (for example 4N/N ≈ 4.x), the margin under 8 and 4 cannot be judged.
- Record them in the test comment.

**6. The report's concern understates how long a stopped `claude -p` holds its slot** (caveat-4-report.md, last concern).
- It says "up to `LABEL_CALL_TIMEOUT_MS + GATE_SETTLE_GRACE_MS` (10 s)". The grace is 120 s + 10 s = 130 s after the null answer, and up to 250 s from the start.
- Example: removing a world with 4 CLIs running can stall every other world's labelling for about 2 minutes.

**7. Cancel does not kill `claude -p`.** Deferring this is defensible; open a follow-up.
- procClient's protocol has no cancel or kill-by-id. Killing would need a new proc-host message plus a tree kill (on Windows the npm cmd shim leaves a grandchild node). That is not small.
- Holding the slot until exit keeps the limit honest, and it is bounded by the exec timeout and the grace.
- Codex and Gemini already stop through `runHeadless`'s signal and killTree.

**8. `createLlmGate` is per client** (worldClient.ts ~622).
- The single production client makes it host-wide today.
- A second `createWorldClient` (a test harness or a future window) would silently double the limit.
- A module-level default gate, or a comment that pins the invariant, would make it explicit.

## Gate analysis (Part A focus questions)

- **One limiter.** Yes in production: one gate per client, and there is one client.
- **Slot leaks.** None found:
  - `free()` is idempotent;
  - a reject, a sync throw or a non-text reply gives null and then `free`;
  - a throwing `onStart` is swallowed;
  - a timeout or abort means answer null, abort the call, and free after the grace;
  - a late settle frees nothing twice (tested);
  - a waiting call's `leave` runs only while its `start` is still queued, so `indexOf` cannot return -1 there.
- **Deadlock.** None. Gate calls never wait on the host or on other gate calls.
- **Fairness and starvation.** The queue is global FIFO, and each world's pool keeps at most 4 calls outstanding, so worlds interleave and none starves.
- **Unbounded queue.** No. The queue is bounded by worlds × 4, and the host gives up after 30 minutes.
- **Cancel killing `claude -p`.** Not small; see Minor 7.

## B6 (mainIpcMemory)

- The 50 ms sleep was replaced by `vi.waitFor(applySettings called, 5 s)`. That waits for a condition rather than raising a timeout.
- A host that is never told the settings still fails with 0. Red-proven by forcing the sleep to 0.
- The new signal test covers three cases: an aborted signal builds no model call, an abort after the env build means no `claude -p`, and `runHeadless` receives the signal.
- Acceptable.

## Required before approval

1. Make removal sticky in worldClient and test that a later `llm` for the removed key starts no CLI (Important 1).
2. The renderer requests the background update even when touch fails, with a unit test, and touch-source failures are logged. The report should state that the CI root cause is inferred, or confirm it from run 44930445183's artifacts (Important 2).

Minor 1-8 can go into a follow-up.
