# Caveat 4 re-review, round 2 (a03494f2..2e4448f9, 2 commits)

Inputs read: caveat-4-rereview-1.md (N1–N5), the "Round 2" section of caveat-4-report.md, review-a03494f2..2e4448f9.diff, and at HEAD: worldClient.ts (start, keyOf, get/read, cancelLabelling, notifyChanged, refreshIfStale), worldHost.ts (askMain, labelOnce, labelLater, depsFor, the compile handler, handle, the child bootstrap), label.ts (labelBatch, labelWorld), compile.ts (labelAll), ipc.ts (world:get, remove-source), askRunner.ts, worldGatewayTransport.ts, WorldView.tsx, useOpenWorld.ts, worldOpen.ts, and the worldHost test harness. I ran no tests. CI run 44958329809 is taken from the report and was not checked.

## Verdict

**Approved.** N1–N5 are all fixed, and the fixes are correct. There are two new problems, both Minor. The first (A) is a narrow side effect of the N5 change.

| # | Verdict | Notes |
|---|---|---|
| N1 Restarted host not told | **Fixed** | worldClient.ts:370. The set is posted synchronously in the `start()` executor, right after `init`. |
| N2 `read()` takes a removed world back | **Fixed** | worldClient.ts:402-407. Only `compileWith` (`keyOf(root, true)`, line 111 in the diff) and `get` with refresh on (line 479) clear the set. `read` (489) and Ask's `get(…, {refresh:false})` leave it. |
| N3 Test claims more than it asserts | **Fixed** | The test now sends real `llm` requests while the world is removed, both with no host and while the host cannot be told. It is red without main's `!removed.has` check. |
| N4 Timed negative waits | **Fixed** | Both `setTimeout(r, 30)` calls are gone. The test waits on `onLabelRunEnd` and on the compile's own answer (see check 5). |
| N5 A stopped pass builds its batches | **Fixed** | label.ts:681 returns before any excerpt or cache work. Cache-only passes no longer carry `stopped` (worldHost.ts:738). The related comment is now asserted. Side effect: see A. |
| M2 (round 1, carried) | Drafted | The release-note line is in the report for the coordinator. I did not check whether it reached any notes. |

## The checks you asked for

**1. The N2 rule.**

Every `get(...)` caller in src:

| Caller | Refresh | Takes K back? |
|---|---|---|
| ipc.ts:255 `world:get` → `client.get(root)` | default (on) | yes |
| ↳ WorldView.tsx:295, the world effect (open, switch, retry `attempt`) | on | yes |
| ↳ WorldView.tsx:337, the re-fetch on an `updated` push for the shown world | on | yes (see below) |
| askRunner.ts:84, Ask | `refresh: false` | no |
| worldClient.ts:459 `refreshIfStale` → `compileWith` | n/a (compile) | yes. It runs only after a refresh-on get, so K is already back. |

`read` callers: askRunner.ts:92 and worldGatewayTransport.ts:271. Neither takes K back. `notifyChanged`, `annotate` and `hasWorld` do not use `keyOf` at all.

- **Does the pane's normal open path use refresh on, every time?** Yes.
  - Every way to show a folder world goes through `open`/`setWorld` (useOpenWorld.ts). Those ways are: the home list, the switcher, the folder dialog, a `lumopolis`/globe/file-tree request, and a followed terminal's `cd`.
  - Each changes `worldRoot`, so the effect at WorldView.tsx:272-317 runs and calls `worldGet(at)` → `client.get(root)` with no options, which means refresh on.
  - The key matches: the registry key is `graphKeyForRoot(source.root)` (sources.ts:38), and that is the same function `keyOf` uses.
- **Can a person re-open a removed world and find it never labels again?** No.
  - *World list / re-render:* removal only exists in WorldHome, which renders only when `world.kind === 'home'`, so `worldRoot` is null at that moment. Re-opening K always moves `worldRoot` from null to K, so the effect runs. The list's `refresh` is a stable `useCallback([])`, and at home a re-render returns early at line 293.
  - *Palette / switcher:* K is gone from the registry, so it is not listed. Reaching it by dialog, request or terminal still goes through the same effect.
  - *App restart:* `removed` is in-memory in main, so after a restart it is empty and K labels on its next trigger. Nothing persists the stop, so "never again" cannot happen.
  - *Host restarts in between:* if K is opened while no host runs, `keyOf` deletes K first. The new host's `start()` then posts nothing for K, or the remaining set without K.
  - *The `updated` re-fetch* (337) is automatic, not a person. It only fires for the world the pane already shows. Showing K needed a refresh-on get, so K was already taken back. It cannot revive a world that is still removed.
  - *Note (not a finding):* a `lumopolis <folder>` typed in the active terminal opens the pane directly (worldOpen.ts), so an agent typing it would count as "opening". That is visible in the pane and acceptable.

**2. N5's change.**
- *Correct?* Yes.
  - Only `labelOnce`'s main compile passes `stoppable = true` (worldHost.ts:670).
  - These keep `stopped` absent: the compile handler (826), the watcher recompile (785) and `labelOnce`'s from-cache recompile (681). They still take cache hits.
  - Without the `stoppable` split, the early return at label.ts:681 would have stripped cached labels from every compile of a removed world. The report found that, and the host test pins it: `[false, true, false, false, false, true]`.
- *Does a removed world's run still save nothing?* Yes, unchanged.
  - The guard in `labelOnce`'s serial block (673) still holds, and so do the loop break (708) and the `labelLater` guard (695).
  - The early return only makes the stopped pass cheaper.
  - An incremental run's second `labelWorld(g, {llm: null})` (compile.ts:267) returns before batching, so it is unaffected.
- One consequence is new, though: see A.

**3. `onLabelRunEnd`.**
- *Inert in production:* yes. The child bootstrap calls `startWorldHost(parentPort)` with no deps (worldHost.ts:1095 → 1086). Nothing else in src passes it.
- *Fires in a `finally` on every path:* yes, in `loop().catch(...).finally(...)` (720-725), whether the loop ends normally, breaks on a guard, or rejects.
  - It runs after `labelRuns.delete(key)`, so the project is free when it fires.
  - `labelLater` calls that start no run (labelling off, removed, or only marking `again`) fire nothing, which matches "a run's end".
- One caveat: a throwing hook would turn into an unhandled rejection. In the child that means `process.exit(1)`. It does not matter today, since only tests pass the hook, and theirs is `void ended++`.

**4. N1 ordering.**
- Yes, it is ordered before any call.
  - `postMessage(init)` and `tellRemoved()` both run synchronously inside the promise executor, with `current = tr` already set.
  - Every `call` does `await start()`, which resolves only on `ready`, so no `call` can be posted before them.
  - Any `tellRemoved` from `keyOf` or `cancelLabelling` during the init window also lands after `init` on the same transport.
- The host side:
  - The host handles `labelling-stopped` with no `state` (worldHost.ts:1025).
  - Its `init` (1004-1023) is synchronous and does not reset `removed`.
  - A fresh process starts with an empty set.
- If posting `init` throws, the executor rejects before `tellRemoved`, which is harmless. If `tellRemoved` throws, it is swallowed.

**5. The tests.** Each is deterministic. Each is red without its fix, except the one coverage assertion noted below.
- worldClient, N2 test:
  - Red without the fix: the read would post `labelling-stopped []`, so `told()` would have length 2, and `llm` would run.
  - Deterministic: `flush` only.
- worldClient, N1 test:
  - Red without the fix: `[init, call, …]`.
  - Deterministic: exact message order.
- worldClient, N3 test:
  - Red without main's check: `llm` is called once at id 1.
  - The second half covers a host that cannot be told. The patched `postMessage` throws only for `labelling-stopped`, so calls still flow.
- worldHost:
  - After removal, the test waits for `ended === 1`. That is a positive wait, so it cannot false-green. The run cannot end while a marked rerun's ask is unanswered, so taking out the loop guard is red.
  - "No run on compile 3" is exact. `labelLater` → `loop` → `labelOnce` → the mock compile → `askMain` all run synchronously up to `post({kind:'llm'})`, so a started run's ask would be in `out` before `handle` posts the result. `h.send` awaits `handle`.
  - The `stoppable` list is red without the depsFor split (all `true`).
- worldLabel:
  - The excerpt assertion is red before the fix (excerpts were read).
  - The new "a reply that lands is kept" block asserts behaviour that already existed. It is coverage for the rereview's note, not a regression test, which is fine.
  - It uses no timers, so its outcome depends only on microtask order, which is fixed.

## New problems

### Critical
None.

### Important
None.

### Minor

**A. A stopped pass that is taken back by a pane open, with no compile, saves a world whose cached labels for the stopped batches are blank.** (label.ts:681, worldHost.ts:672-674, compile.ts:254)
- Before N5, a batch handled while the world was removed still took its cache hit. Only uncached batches came back as `'later'`, and those were blank in the stored cache-only world anyway. Now every batch handled during the stop returns empty, cached or not.
- Scenario:
  1. A full label run (`changed` undefined, so `labelWorld(g, deps)` runs with no previous carry) is in flight for K.
  2. The user removes K. Main nulls the in-flight calls, and every remaining batch returns `'later'` at once, including batches whose replies are in the label cache.
  3. While the compile finishes its later stages (manifestNames, annotations), or waits on K's queue behind something that does not save, the person opens K from a terminal's globe. The pane's `get` clears K, and the host gets `[]`.
  4. `labelOnce`'s serial check now passes. The generation is unchanged, so `saveCompiled` stores the pass output, and `updated` makes the pane redraw. Buildings that were labelled in the stored world now show code names.
  5. `run.again` is false and the `'later'` batches get no second chance, so the labels stay missing until the next compile or watcher change.
- The window is narrow:
  - It needs a human open in the gap between the pass ending and the save check.
  - If anything saved in between, the generation differs, and the from-cache recompile at 678-683 restores the labels.
  - It costs no CLI calls. It is a visible label regression that heals itself.
- Fix: latch the stop in `labelOnce`, for example `let seen = false; stopped: () => (seen ||= removed.has(key))` passed through depsFor. Then, in the serial block, a pass that was ever stopped but is back now takes the from-cache recompile path, or sets `run.again`, instead of saving its own output. A pass that was never stopped is unaffected.

**B. `WorldGetOptions.refresh` now carries a second meaning, and its doc does not say so.** (worldClient.ts:78, 478-479)
- `refresh: false` now also means "a read, not a person opening: a removed world stays removed". The interface doc still only describes the background refresh.
- Scenario: a future pane path passes `refresh: false` to avoid wiping an answer, much as Ask does. A person's open through it would then silently leave the world unable to label for the rest of the session.
- Fix: add one sentence to the doc comment. Alternatively, split the flag into an explicit `opened` option that the IPC handler sets.
