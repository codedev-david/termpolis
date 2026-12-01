# RESP fix round 1 review: 72bf3554..7dec09d3

Scope: the three commits 351cca45 (I-1, M-2), 312aeae4 (M-1) and 7dec09d3 (I-2, M-6), six files. I read the full diff, the head versions of `localEmbedder.ts`, `embedWorker.ts`, `memoryHost.ts` (call routing and bootstrap), `swarmMemory.ts` (`embed`, `warmProbeEmbeddings`), `routerModel.ts` (`loadSeeds`, `routerWarm`), `memoryClient.ts` (respawn), `index.ts` (warm-up timers, worker wiring), `createWorldViewer.ts` and `WorldView.tsx`. Line numbers are at head `7dec09d3`.

Ran in `termpolis-agt` at 7dec09d3: `tests/electron/localEmbedder.test.ts`, `tests/electron/memoryHostCancel.test.ts` and `tests/renderer/world/createWorldViewer.test.ts`. Result: 3 files, 185 passed, 1 skipped. I also checked in plain Node 24 that `postMessage` to a `worker_threads.Worker` that has exited neither throws nor answers. The Important finding below depends on that.

Counts: **0 Critical, 1 Important, 3 Minor.**

## Verdict

**Changes needed.** One small fix: I-1, I-2, M-2 and M-6 are closed, and M-1 is closed for the case it was written for. However, the new rest-and-respawn logic does not bound a worker that crashes. It is a narrow case, but it brings back a periodic stall that the old code paid only once per session, and the fix is about five lines. The Minors can ride along or wait.

---

## Important

### F-1. A worker that crashes is never retired, and each respawn costs the next embed its full timeout
`src/main/localEmbedder.ts:353` (`workerTimeouts = 0`), `:358` (a null answer returns `ok: false` without dispose or rest), `src/main/embedWorker.ts:43-52` (`failAll`; `embed` posts to whatever worker it holds)

**What breaks:**
- When the worker thread exits or errors mid-embed, `failAll` resolves the pending embed with `null`.
- `tryWorkerEmbed` treats that as an answer. Line 353 resets `workerTimeouts` to 0, and line 358 returns `ok: false`. The worker is not disposed, `workerTransport` stays set to the dead transport, and no rest begins.
- The next embed posts to that dead `Worker`. `postMessage` on an exited worker is silently dropped (verified in Node 24), so the embed hangs until its timer fires. That is 60 s for a background embed. In main's plain-worker mode it is 10 s for an interactive one, such as an Ask's query embed while memory runs in process.
- Because of the new serialization (`workerTurn`), every background embed queued behind the hung one waits out those 60 s too.
- The timeout then counts as 1 and starts a 5-minute rest. After the rest a new worker is spawned. If it crashes the same way (a native abort or out-of-memory while ORT loads), its `null` resets the count to 0 again.

**Scenario:** a machine where the embedding worker dies while loading the model. The cycle is: spawn, crash (`null`, count reset to 0), a 60 s stall of the whole background queue, timeout (count 1), 5 minutes of embedding on the host thread, then respawn. It repeats every 6 minutes or so for the whole session. `WORKER_MAX_TIMEOUTS` never fires, and the "given up" warning is never logged.

The code before this round paid the dead-transport stall once and then stayed in process. The new respawn turns that one-off cost into a recurring one. No test covers a `null` answer between timeouts.

**Fix:**
- Treat a `null` answer as a failure of the worker. In the null branch, dispose the transport, set `workerTransport = null` and apply the same rest/count logic as the catch. At the least, do not reset `workerTimeouts` on a `null` (move line 353 after a `vec !== null` check).
- Optionally, have `createWorkerTransport` mark itself dead on `exit`/`error`, so a later `embed` resolves `null` at once rather than hanging.
- Add a test: worker 1 answers `null` (crash), and every later worker answers `null`. Assert that the worker retires after `WORKER_MAX_TIMEOUTS` failures, and that no embed waits a full `BACKGROUND_WORKER_TIMEOUT_MS` on a transport that has already answered `null`.

---

## Minor

### F-2. The warm probe can still be skipped, and a respawned host is never warmed
`src/main/swarmMemory.ts:3326`, `src/main/swarmMemory.ts:4220` (`embeddingsAvailable = true` on any embed), `src/main/memoryClient.ts:608-616` (respawn), `src/main/index.ts:5250`, `:5279`

**What breaks:**
- The startup case of I-1 is fixed: `ON_THREAD_CALLS` keeps both warm calls out of `runAsBackgroundEmbeds` on every lane, and with the model not loaded yet `embedBatch` reaches `getBackend()` on the host thread.
- Two gaps remain:
  1. `warmProbeEmbeddings` returns early when `embeddingsAvailable !== null`. `swarmMemory.embed` sets that flag after any successful embed, including one a background call ran on the worker. If a background embed finishes before the probe starts, the probe does nothing, and the host thread's model stays cold. At startup this is unlikely: the worker's own cold load usually takes longer than the 2.5 s probe delay plus a 1 s lane wait. Whether the host thread is warm should still not depend on that timing.
  2. When the memory host is respawned after a crash (`memoryClient.ts:608`), neither `warmProbeEmbeddings` nor `routerWarm` is sent again. Before RESP, the first background embed in the new child warmed the host thread. Now background embeds warm only the worker. The first Ask, agent search or `routerClassify` (5 s deadline) after a respawn therefore pays the cold load, which is the failure I-1 describes.

**Fix:**
- In `warmProbeEmbeddings`, decide whether to embed from `isEmbedderReady()`, the backend of the thread it runs on, as well as from `embeddingsAvailable`.
- Send both warm calls again when a respawned host reports ready (for example from the `'store restarted'` boundary).

### F-3. An interactive embed on main's plain worker can now take twice its old bound
`src/main/localEmbedder.ts:339-352`

**What breaks:**
- Before this round, the 10 s bound covered both the queue time and the embed.
- Now an interactive embed waits up to 10 s for its turn, then gets another 10 s for the embed itself, so the worst case per text is 20 s.
- The chain is per text, so another caller's embed can slip in between the texts of an interactive batch, and each text then waits again.

This applies only in main (memory in process). Callers with their own deadlines (the Ask budget, `routerClassify`'s 5 s) cut it off sooner, so the effect is bounded.

**Fix:** Give the interactive path one deadline for the whole call: compute `deadline = start + timeoutMs` once, and use `deadline - Date.now()` for both the turn wait and the embed race. Alternatively, document the 2x worst case in the `WORKER_TIMEOUT_MS` comment.

### F-4. `workerTurn` is not reset with the rest of the worker state
`src/main/localEmbedder.ts:284`, `:288-295` (`setWorkerSpawner`), `:310-318` (`resetWorker`)

**What breaks:**
- `setWorkerSpawner` and `resetWorker` reset the transport, `workerTried`, `workerTimeouts` and `workerRetryAt`, but not the turn chain.
- In production this is harmless, because every slot settles within its own bound.
- In the suite it is a trap. Suppose a test leaves a worker embed hanging under fake timers and then calls `vi.useRealTimers()`: the pending fake timer is discarded, that slot never settles, and every later background embed in the file waits forever. Such an embed has no bound (line 338), so the symptom is a 5 s test timeout in an unrelated test.
- Today's tests all advance past their hangs, so nothing fails now.

**Fix:** Reset `workerTurn = Promise.resolve()` in `setWorkerSpawner` and `resetWorker`. A straggler from the old worker already falls out through the `workerTransport !== w` check.

---

## Verified OK

**I-1: warm calls stay on the host thread**
- `embedsOffThread` checks `ON_THREAD_CALLS` first, so both calls are on-thread for no lane, background and interactive.
- `handleCall` then runs them outside `runAsBackgroundEmbeds`.
- The ALS store is not inherited, because each parentPort message is a fresh macrotask.
- `routerWarm`'s `loadSeeds` promise starts in that same empty context, and `routerClassify` shares it.
- With the model not loaded yet, `embedBatch` sees `background = false`, gets no worker under `backgroundOnly`, and loads the backend on this thread.

**I-1 test**
- Reverting `ON_THREAD_CALLS` fails both halves: the `embedsOffThread` assertions, and `[true, true]` for `seen`.
- It uses the embed override, so it proves the ALS context rather than the `embedBatch` route. That is enough, because the route is a pure function of that context.

**I-2: every loss clears the cache**
- `forgetWebGL()` runs on every `onContextLost`. `dropToFlat` has one caller (`createWorldViewer.ts:302`), so the second loss, which drops to the 2D map, clears the cache too.
- At most two forgets happen per viewer: after `dropToFlat`, `r3` is null and no third loss comes.
- The next mount probes once, in WorldView's lazy `useState`, which runs once per mount. The viewer's own `hasWebGL()` then hits the cache.
- The recheck effect is unaffected (it is armed only while `!webglFound`).

**I-2 test**
- It fails if the change is reverted: "expected 1 to be greater than 1".
- Because the probe after the first loss caches `true` again, the `false` after the second loss also pins the forget on that second loss.
- The `afterEach` hook resets the cache.

**I-2: skipped catch-path fix**
- `graphics('flat')` was not added to the creation catch. The report's reasons hold: the gap predates the branch, the notice text would mislead there, and it was not in the fix list.

**M-1: the queue drains, and nothing is answered twice**
- `workerTurn` promises only ever resolve. Each slot resolves in `finally`, through `before.then(done)`, even when its caller gave up waiting. Every slot that runs on the worker is bounded by its own timer. By induction the chain always drains, and there is no deadlock: `w.embed` depends only on the worker thread.
- Each call returns exactly once.
- A worker's late answer after a timeout lands on a `Promise.race` that has already settled, and `dispose()` terminates that worker. The in-process fallback cannot race it.

**M-1: timers, starvation, respawn**
- The `waitTimer` is cleared after its race, and the embed timer in `finally`. The rest period is a `Date.now()` comparison, not a timer, so no new timer is left running at shutdown.
- A background embed is FIFO behind bounded slots, and an interactive one never waits on the host's `backgroundOnly` worker, so nothing is starved.
- `ensureWorker` respawns once: the check and the spawn are synchronous.
- A straggler from a given-up worker falls through `workerTransport !== w`.

**M-1 tests**
- Each new test fails if its fix is reverted, and none passes vacuously under fake timers:
  - Queue time: the third 25 s passage loses the worker at 60 s.
  - Respawn: `embeds` would be `[1, 1]`, and no spawn 2 would happen.
  - Count reset: `warn` would fire on the fourth `once()`.
  - Interactive bound: without serialization `ask` gets `[[1]]` from the worker, and without the bound it hangs.
- Each test advances to the exact boundary and awaits the promises it started.
- The `expect(75_000).toBeGreaterThan(...)` assertion is a constant guard only.

**M-2, M-6**
- The `handleCall` JSDoc is back above `handleCall`.
- The `webglFound` comment says "each mount". No "each render" wording is left in the world engine or WorldView, apart from unrelated uses.

**Deferred**
- M-3, M-4, M-5 and M-7 were left with reasons I accept.

---

## Round 2

Scope: `git diff f9fdf5db 07e0442d` (9b464839 F-1, F-3, F-4; 07e0442d F-2), on main f5c626fd. I judged the code, not the "Fix round 2" notes in resp-report.md. Line numbers are at 07e0442d.

Tests run in termpolis-agt at 07e0442d (after `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER` and Git on PATH): localEmbedder, memoryEmbeddingsProbe, memoryHost, memoryClientFallback and memoryHostCancel. 5 files, 219 passed, 1 skipped.

**Counts: 0 Critical, 0 Important, 2 Minor.**

**Verdict: approved.** F-1, F-2, F-3 and F-4 are closed, and I found no regression against round 1. The two Minors are optional and narrow.

### Findings

**Minor R2-1: an interactive text is still posted after the call's deadline has passed** (`localEmbedder.ts:356-364`)
- Scenario:
  - A two-text interactive batch on main's plain worker. The first text answers at 9.99 s.
  - For the second text, `within(myTurn, deadline - Date.now(), false)` gets a 0 ms timer. `myTurn` is `before.then(() => true)` on a turn that is already free, so it resolves in a microtask and beats the timer.
  - The text is posted, and the caller gets `WORKER_MISS` from the second `within` almost at once. The worker then spends up to its own 10 s bound on an answer nobody reads, and the next Ask waits behind it.
- The window is small: a text has to finish just before the deadline. The answer is still correct and given once.
- Fix: in `tryWorkerEmbed`, before taking the turn, add `if (deadline !== null && Date.now() >= deadline) return WORKER_MISS`. Check it again after the turn wait, before `runOnWorker`.

**Minor R2-2: one blank text sends the whole batch to the calling thread** (`localEmbedder.ts:456-457`)
- Scenario:
  - Only two callers send batches: the export's 16-entry chunks (`world/export.ts:443`, on main) and the router seeds (`routerModel.ts:90`). Per-text embeds go through `embedText`, which drops a blank before it reaches `embedBatch`.
  - The seeds are never blank. An Ask entry is blank only in an edge case, such as a tour with an empty title and no steps (`askIndex.ts:66-70`).
  - When that happens, all 16 entries in the chunk are embedded on main's thread instead of the worker.
- Not a regression: in round 1, the blank's null was a miss, so the batch re-ran in process after doing wasted work on the worker. Round 2 skips that waste.
- Fix (optional): send only the non-blank texts to the worker and leave each blank's slot null, which is what `embedText` and the worker give a blank anyway. Otherwise, keep the rule and leave as is.

### Check by check

**1. F-1 is closed.**
- `runOnWorker` (`:371-390`) sends a null, a throw and a timeout all to `failWorker`. `failWorker` (`:394-403`) disposes the worker, nulls the transport and rests it for `WORKER_RETRY_MS`. Each call adds a strike, the worker is retired at 3, and only a vector resets the count (`:385`).
- An embed queued behind the failed one fails `workerTransport !== w` (`:372`) and runs in process as soon as its turn comes. The failed run releases the turn in `.finally(done)`.
- `runOnWorker` cannot reject, since every path is caught, so `done` always runs and the chain drains.
- `embedWorker.ts:46-55` marks the transport `dead` in `failAll` and answers any later `embed` with null at once. `error` followed by `exit` is idempotent.
- A worker that a new spawner has already replaced is only disposed, and its failure is not counted (`:396`).
- The F-1 test is not vacuous. With null treated as success, as in round 1, `behind` is posted to the fake's dead thread and never settles, so `settledNow(behind)` is false. The `sent` and `dispose` counts pin the one-embed-per-worker rule and the retirement.
- Accepted: a null from a live worker, such as an ORT error on a single text, now costs that worker and a 5-minute rest. That is the conservative choice, and the in-process path answers in the meantime.

**2. The blank rule is correct.**
- The client predicate `typeof p !== 'string' || !p.trim()` matches the worker's own null rule (`embedText:250`, `!text || !text.trim()`). A text the worker would answer null for as blank is never sent, and every text that is sent can only come back null from a real failure.
- Query texts carry `BGE_QUERY_PREFIX`, so they are never blank and never wrongly kept in process.
- A batch with no blanks goes to the worker, and a crash in it is counted.
- The only cost is R2-2.

**3. F-3 answers once, and a slow answer in time keeps the worker.**
- Each `within` settles once and clears its timer in `finally`. `tryWorkerEmbed` returns one promise, and the batch loop breaks on the first miss.
- A run the caller gave up on keeps the turn until the worker answers or its own 10 s bound passes. Its answer then lands on nothing: no second answer, and no race with the in-process result the caller already has.
- Worker faults are still judged by the run's own bound. A vector that arrives after the caller's deadline but inside that bound resets the strikes and disposes nothing; the F-3 test pins this (`dispose` is not called, and `next` gets the worker's `[3]`).
- Background embeds are unchanged: there is no deadline, so no added timer.

**4. F-2 does not double-warm, loop, or warm a host that is going down.**
- `warmLateHost` (`memoryClient.ts:624-627`) runs only from the respawn's resolved `spawnAndInit` (`:614`) and from `retryStart`'s success, after its `stopped`/`gen` guard (`:535-539`). The first start has neither, so index.ts's own warm-up is the only one for it.
- In the retry case, index.ts's 2.5 s probe and its `routerWarm` met an unavailable client and were refused, so they do not overlap. Even if they did, `loadSeeds` dedups through `seedsLoading` and a second probe is one cheap embed.
- No loop: the warm calls are fire-and-forget, and a host that crashed on them would go through `onChildExit`'s `MAX_RESTARTS` guard, as a crash on index.ts's first warm-up already would.
- A child that reports ready after `stopMemoryHost`, or after a reset, is rejected in `spawnAndInit` (`:665-673`), so `warmLateHost` never runs for it. The new stale-child test pins that.
- If the stop lands after ready, `callRaw` awaits `readyPromise` (the chain, which resolves once the synchronous `warmLateHost` returns), then sees `mode === 'unstarted'` and throws, which is swallowed. Nothing falls through to `inprocCall`.
- `.then(warmLateHost, ...)` keeps `readyPromise` a `Promise<void>`. The rejection arm is the old `.catch` unchanged.
- The `initParams` cast is sound: both callers run only after a start this client made with `initParams`.
- `warmProbeEmbeddings` (`swarmMemory.ts:3325`) now embeds unless this thread's backend is loaded. Its only callers are index.ts's one-shot 2.5 s timer and `warmLateHost`, so the probe is not repeated.
- In the host it is in `ON_THREAD_CALLS` and runs outside `runAsBackgroundEmbeds`, so it loads the host thread's model, as I-1 needs.
- The probe and respawn tests fail with the fix reverted, as the red evidence in the report shows and the assertions confirm.

**5. No regressions against round 1.**
- Round 2 touches only `embedWorker.ts`, `localEmbedder.ts`, `memoryClient.ts` and `swarmMemory.ts`. The I-2 renderer code and the I-1 `ON_THREAD_CALLS` routing are unchanged.
- The M-1 queue invariants hold:
  - Turns only resolve, and each is released once.
  - Every run is bounded.
  - FIFO for background embeds.
  - No timer survives a call.
- F-4: `setWorkerSpawner` and `resetWorker` reset `workerTurn`. Its test fails on round 1, where the new worker's embed waits behind the old one's hung slot.
- The round 1 orchestration tests still pass in the same file.

**Out of scope, noted:** when a respawn fails, or a crash loop falls back to in-process (`memoryClient.ts:606`, `:614`), the in-process store is not warmed. That was the same in round 1, and interactive embeds on main go to main's plain worker anyway.
