# Caveat 4 re-review, round 1 (81393a4b..a03494f2, 7 commits)

Inputs read: caveat-4-review.md, the "Round 1" section of caveat-4-report.md, review-81393a4b..a03494f2.diff, and at HEAD: worldClient.ts, worldHost.ts (label run, dispatch), label.ts (labelBatch, labelWorld), sources.ts, ipc.ts (remove-source, touch-source), useOpenWorld.ts, llmGate.ts (timer start), and the callers of `client.read` / `notifyChanged`. I ran no tests. CI status (run 44954477988) comes from the report and was not checked independently.

## Verdict

**Approved.** Both Important findings are fixed correctly. Five of the seven in-scope Minors are fixed, one is fixed as a correction to the report, and one (M2) was dropped without comment. The concurrency and lifecycle changes hold up: no deadlock, no chain poisoning, no permanent stop, and no CLI for a removed world. The new problems below are all Minor.

## Findings

| # | Verdict | Notes |
|---|---|---|
| I1 Removal not sticky | **Fixed** | `removed` set in main (worldClient.ts:177). `answerLlm` refuses before the gate (230), so there is no slot, no `llm-started` and no CLI. It is cleared in `keyOf` (402). The host is told the whole set (`labelling-stopped`, worldHost.ts:1018). After that the label pass asks nothing (`halted`, label.ts:751, the retry, the second chance), a cut-short call is `'later'` and not `quick++`, and nothing is saved (labelOnce `removed.has`), nor does a rerun or `labelLater` start. |
| I2 Failed touch drops the update | **Fixed** | useOpenWorld.ts:123-131: success uses `res.data`, and a failure or rejection falls back to the shown entry, through one `.then` chain, so there is exactly one `updateInBackground` on either path. The token and unshown-key guards are kept. The log is ipc.ts:503-504. The report now says plainly that the CI cause is inferred, and that the run's artifacts were examined and cannot tell "never asked" from "never answered". |
| I2 (optional) Registry lock | **Fixed** (adopted) | See check 3. |
| M1 Gate limit vs CLI start | **Fixed** | `LABEL_ANSWER_LIMIT_MS` = 120 + 30 s is used by both the gate and the host's `LLM_TIMEOUT_MS`, from the same moment. |
| M2 B1 product change under a `tests:` commit | **Not fixed** | Round 1 does not mention it, and no changelog or release note records the keyMaterial.ts:618 detector change. It costs nothing to close: add one line to the next release notes. |
| M3 B1 ordering unpinned | **Fixed** | 49b42156 pins removal for 0x01..0x20 over a fixed key's real public point, in SEC1 and PKCS#8 and four layouts. It is deterministic (seeded key) and red without B1 (PKCS#8 64/50, seed 1). |
| M4 B2 tied to `indexOf` | **Fixed** (comment) | The reasoning holds: a visitor rewrite fails loudly (0 in 0 calls) instead of passing unwatched. |
| M5 B3 green ratios | **Fixed** | Recorded: 2.80-5.22 against the limit 8, and 0.78-1.48 against the limit 4. The first margin is only 1.5x, so watch it if it flakes again. |
| M6 Slot-hold figure | **Fixed** | 130 s after the null answer, 280 s from the gate's start with the 150 s limit. Correct. |
| M7 Cancel kills `claude -p` | Out of scope (parked) | |
| M8 Gate per client | **Fixed** | See check 5. |

## The checks you asked for

**1. Removal and `labelling-stopped`.**
- *Cleared on re-open/re-compile:* yes. `compile`, `relayout`, `get` and `read` all go through `keyOf`, which deletes the key and re-posts the set. The worldClient test pins compile-again → labels again.
- *Race on re-add during in-flight cancellations:*
  - No permanent stop and no leak:
    - `cancelLabelling` posts `labelling-stopped` synchronously, and the aborted calls' `llm-result null` follow in later microtasks, so the host already sees `stopped()` when the nulls land. They become `'later'` and add no no-model strike.
    - A re-add needs an IPC round trip, so its `[]` always arrives after those nulls.
    - The host replaces the set wholesale and messages on one transport stay ordered, so the final state always matches main.
    - `labelRuns` is freed in `finally`, so a re-added world's `labelLater` is never stuck behind a dead run.
  - If the old pass is still running at re-add, it simply resumes (`halted` is read live) and saves. That is wanted, since the world is back.
  - The batches it marked `'later'` while removed get no second chance in that pass. They are filled by the marked rerun, or by the next compile. That is acceptable.
- *Host not running, restarted, unknown key:*
  - With no host, `tellRemoved` does nothing, and a throwing `postMessage` is swallowed.
  - An unknown key is harmless on both sides.
  - The host accepts the message before `init` (no `state` needed) and drops entries that are not strings.
  - A restarted host is **not** told the set (see N1). Main's refusal still guarantees no CLI.
- *Saves nothing / half-written world:* the labelled save and the generation recompile are both skipped inside `serial` (`labelOnce`), and the rerun loop breaks. The world on disk stays the complete cache-only one the earlier compile saved. Only label-cache entries for replies that landed persist, which is intended.

**2. Failed touch.**
- A failed touch still asks for the update. A successful one asks exactly once: `res.success ? res.data : shown()` sits in one branch.
- The log is a fixed prefix plus `code`, and only when the code matches `^E[A-Z]+$`. Otherwise it logs `unknown`.
- No message, path or key is logged, and nothing secret. The ipc test covers a path-bearing message, a junk code and a thrown string.

**3. Registry lock.**
- *Deadlock:* none. No function on the chain calls `list` or `get`, `serial` is private, and `decorate` and `exists` never touch the chain.
- *Poisoning:* none. `chain = run.catch(() => undefined)`, so a rejected write (for example `renameWithRetry` giving up) rejects only its own caller, and the next read runs.
- *Main-thread sync work:* none. Everything is promise fs. A read can now wait behind a write's retry sleeps (at most about 1 s), which is acceptable.

**4. The 150 s gate limit.**
- *Bounded:* yes. The limit timer starts at admission (llmGate.ts:100-103), then comes at most 130 s of grace, so the worst case is 280 s.
- *A.2 still holds:* yes.
  - Queue wait is still governed only by the host's 30-min `LLM_QUEUE_TIMEOUT_MS` → `llm-cancel` → leave the queue without a CLI.
  - Main's 150 s starts at `onStart`, and the host's 150 s starts on receiving `llm-started`, slightly later. So main answers first.
  - If the two race, the host's `llm-cancel` finds nothing to drop. That is harmless.

**5. Process-level gate.**
- *Construction:* `createLlmGate` is called only from `processLlmGate()` and from tests. index.ts:2739 passes no gate, so it uses the shared one.
- *Leaks between tests:* vitest isolates modules per file, and the worldClient `setup()` gives each test its own gate. The only test that uses the shared gate drains it: no aborts, so no grace timers, and every call resolves. The gateless clients in other tests have no `llm`.
- *Reset seam:* none exists. That is acceptable today. One caveat: if the shared-gate test fails part-way, its held slots stay held for the rest of that file, but nothing else there uses the shared gate.

**6. Tests: red without the fix, not timing-based.**
- Red without the fix, all deterministic:
  - worldClient removal: 6 CLIs.
  - worldClient 150 s limit: fake timers, null at 120 s, and the missing import.
  - worldClient two clients: 5 CLIs.
  - worldLabel: more than 4 calls.
  - worldHost: `stopped` is undefined, so `waitFor` times out. Each of the three host guards is separately observable.
  - worldSources: `readFile` is called twice, with a held promise and no clock.
  - ipc log: no warn.
  - renderer: 2 of the 4 tests.
- Not regression tests: see N3 and N4.

## New problems

### Critical
None.

### Important
None.

### Minor

**N1. A restarted host is never told which worlds are removed** (worldClient.ts:339-367 posts only `init`; worldHost.ts:514 starts empty).
- Scenario:
  1. A world K is removed, then the host exits (a crash or an init timeout).
  2. A watcher `notifyChanged` for K reaches the new host. `notifyChanged` does not go through `keyOf`, and `known` still holds K.
  3. The new host's label run asks, and main answers every call null at once. No CLI starts.
  4. The pass counts these as quick failures, logs "no model reachable" and saves a labelled world.
- The same gap applies to a host first started after the removal by a call that does not name K, such as `clone` or `updateSource`.
- Cost: wasted work and a misleading log line, but no spend. In practice it is mostly unreachable, because remove-source also unwatches K.
- Fix: post `labelling-stopped` after `init` when `removed.size > 0`.

**N2. `read()` re-enables labelling for a removed world** (worldClient.ts:484 → `keyOf` 402).
- Callers: askRunner.ts:92 (Ask) and worldGatewayTransport.ts:271 (an agent's world tool).
- Scenario:
  1. The user removes K while its label run is in flight.
  2. An agent in a terminal in K reads the world through the gateway, and the stored file still exists.
  3. `removed` is cleared and the host is told `[]`, so the old pass resumes, starts CLIs and saves.
- "Asked for again" was meant to be a re-add or re-open, and a query is neither.
- Fix: clear `removed` only in `compileWith` and `get`, not in `read`. Alternatively, accept this explicitly in the report, which currently lists "read" as intended.

**N3. The second new worldClient test claims more than it asserts** (tests/electron/worldClient.test.ts:495).
- The name says the world "is still kept from labelling" when no host runs or the host cannot be told.
- The body only shows that a compile re-enables labelling and that a throwing `postMessage` does not throw. It never sends an `llm` for K while it is still removed.
- It is green without the fix.
- Fix: rename it, or add an `llm` for K after the failing `cancelLabelling` and expect `llm` not to be called.

**N4. Negative waits in the worldHost test are timed** (tests/electron/worldHost.test.ts:807, 814).
- "No second ask" and "no save" are checked after `setTimeout(r, 30)`.
- This can only false-green: on a slow runner, the rerun the guard prevents might not have happened yet. It can never false-red.
- Today it works, because the mocked compile resolves in microtasks.
- A deterministic alternative: await the run's settle point, for example flush until `labelRuns` is empty through a counter on the compile mock, then assert.

**N5 (nit). A stopped pass still builds its remaining batches** (label.ts:682 before 751).
- `labelBatch` collects excerpts and does the cache lookup before the `halted` check.
- So the batches left after a removal still read their files in the world utility process: about 36 batches × 3 buildings for a 40-batch world.
- That costs I/O only: no CLI and no main-thread work.
- Moving the `halted` check to the top of `labelBatch`, with a cache-only path when halted, would skip it.
- Related: the comment at tests/electron/worldLabel.test.ts:1887 says "a reply that still lands is kept", but no assertion covers it.
