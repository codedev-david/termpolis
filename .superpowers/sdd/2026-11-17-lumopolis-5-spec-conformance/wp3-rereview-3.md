Verdict: APPROVE. Critical 0, Important 0, Minor 3 (new), 3 observations out of scope.

# WP3 re-review 3: fix round 3 (142925fc..4a2d0aa0)

All five open findings are addressed. I found no deadlock, lost save, or path leak in the new code.

## Method
- Read `wp3-rereview-2.md`, the fix diff, the "Fix round 3" report section and the constraints. Read the surrounding code in `termpolis-wp3` (worldStore.ts, annotations.ts, windowError.ts, ipc.ts, worldClient.ts, the index.ts snapshot callback, outwardError in worldHost.ts).
- Ran worldKeyStability, worldAnnotations, worldStore, worldIpc, worldClient and worldHost: 6 files, 363 tests passed.
  - annotations.ts, worldStore.ts and windowError.ts show 100% in that run (they are absent from the uncovered list).
  - ipc.ts and worldClient.ts show gaps only because I left out worldIpcSources and worldHostTransport. The report's 9-file run gives 100/100/100/100.
- Not run: full suite, e2e.

## Verdicts

| Finding | Verdict | Evidence |
|---|---|---|
| I1 wall-clock ceilings | ADDRESSED | The ceilings at worldKeyStability :325, :346, :361 and :395 are gone. The lock takes injected `sleep` and `now` (annotations.ts `AnnotationLockDeps`, `deps.lock`). The worldHost.ts test :953 lost its `Date.now` ceiling. The remaining `Date.now` uses are an injected clock (:160, :549-562), file mtimes (:498, :536, :572) and one lower bound (:455, see M-new-3). |
| M1 load/save window | ADDRESSED | worldStore.ts `loadNow`: `ours()` runs only after `copyAside` or `moveAside` has succeeded. `refuse` still deletes the entry. `load` chains behind the running load per name (`loading` map). `save` awaits `loading.get(name)` first (worldStore.ts, `save`). |
| M2 record before merged file | ADDRESSED | annotations.ts: `first = !had && unread.length > 0`. The record is written before the merged file, and a failed record write returns `[]` with nothing written. A shrinking record is written after the merged file, which is idempotent. |
| M3 race branch drops claims | ADDRESSED | The `exists(target)` branch now runs `readOwn`. A readable own file is merged (found first, own last). An unreadable one puts every found and unread key in the record (`triedNow([...found, ...unread])`). |
| M5 permanent pending key | ADDRESSED | `PendingKey {key, tries, next}`, `ADOPT_RETRY_OPENS = 8`, back-off 1, 2, 4 ... 64 minutes. `wanted.length === 0 && later.length > 0` returns before any read or lock. A given-up key keeps `next = ADOPT_GIVEN_UP` and is logged once with no path. |
| Out of scope 1 (ipc raw message) | ADDRESSED | ipc.ts:261-264: the `handler` shared by exactly world:get, world:compile and world:relayout returns `err(windowMessage(e))`. |

## Focus checks

### (a) M1 load and save wait
- **Deadlock: none.**
  - Each load waits only on the load before it. `save` waits on loads and nothing waits on `save`, so there is no cycle.
  - A rejected load is swallowed with `.catch(ignore)` where it is awaited, and `load` awaits its own run, so there is no unhandled rejection.
  - The `finally` removes only its own map entry.
- **No lost save, no wrongly refused save.**
  - A load that is refused deletes the entry. The waiting save then runs its own `load(..., true)`, which retries the move-aside. It succeeds if the file can now be moved, and is refused with the same `WorldReadError` if not.
  - After a good load the save proceeds. For a newer-version file the shadow path is unchanged.
- **Tests.**
  - "the save waits for the move-aside" fails without the wait: the save would write while the garbage file is still there.
  - "two loads at once" fails without the chain: the loser of the rename race gets ENOENT and is refused.
  - "a move-aside that fails refuses the waiting save" checks that the bytes stay.
  - The dropped-items test is weak. Its outcome depends on ordering, and the report admits that some M1 tests passed before the fix. The first three are real regression guards.

### (b) M5 back-off record
- **Format.** The file is a JSON array of `{key, tries, next}`, and the given-up value `MAX_SAFE_INTEGER` survives a JSON round trip.
- **Old records.** A round-2 record (an array of strings) reads as `{tries: 1, next: 0}`, so it is due at once. Entries of any other shape are dropped, because `Number.isFinite` rejects NaN, Infinity, missing fields and strings. A new-format record read by older code filters to an empty list: nothing breaks, retries just stop.
- **Crash safety.** Records go through `writeAtomic` (a temp file, then rename with retries), so a half-written record cannot exist.
  - Crash after the record and before the merged file: `had` is false and the record exists. `wanted` is every alias key that is not waiting, so keys already read are tried again and the unread ones wait out their back-off. Nothing is lost.
  - Crash after the merged file and before the shrunk record: the next open merges the same claims again, which changes nothing.
  - Record write fails on a first adoption: nothing is written, and the next open starts over.
- **Counts.** A key is tried on at most 8 opens (the 8th try is the give-up). The 240-opens test pins this with an injected clock.

### (c) windowError.ts / shownError
- **Path or raw text still reaching the renderer on the three channels: none found.**
  - A WeakSet marks the errors the window may show. The marked ones are `toError` (host failures, already mapped by `outwardError`), the client's fixed messages, and main's "no source files found".
  - Every other error is logged raw with `console.warn` and goes out as `WORLD_CALL_FAILED`.
  - I grepped worldClient.ts for the unmarked `new Error`s that remain. They sit on `annotate` (:567, :572) and in `hiddenFrom` (:133, clone and update only). None is on the three channels, and `annotate` has its own fixed-text mapping in ipc.ts.
- **`postMessage` failures.** The real transport wraps them in `shownError`. Other transports (tests only) would show as `WORLD_CALL_FAILED`.
- **Fixed message wrongly replaced.** The `index.ts` snapshot callback calls `worldSources.get`, which can throw the fixed `WorldReadError('SOURCES_READ_FAILED')` (sources.ts:133, :149) on these channels. That error is not marked, so the window gets `WORLD_CALL_FAILED` instead. The text is equally path-free and the replacement reads fine, so this is minor, not breakage (M-new-1). "no source files found" is correctly kept.
- **Tests.** The per-channel worldIpc tests and the worldClient `windowMessage` test fail without the fix: the old handler returned the raw message. The "host failure passes through" tests describe behaviour that already existed, as the report says.

## Minor findings (new)

**M-new-1. `SOURCES_READ_FAILED` shows as the generic text on world:get, world:compile and world:relayout.**
- Its own fixed, path-free message is lost.
- **Fix:** mark it with `shownAsIs` where `WorldReadError` is built, or accept the generic text.

**M-new-2. A readable alias can be given up on because the new key's own file will not read.**
- When `readOwn` fails, `triedNow([...found, ...unread])` counts a try against found keys too, so 8 such opens give up on a key whose file was fine.
- This needs the new key's annotation file to stay unreadable for about 2 hours, which is a broken world anyway.
- **Fix:** do not count a try against `found` keys on that branch.

**M-new-3. One real-timer lower bound remains.**
- worldKeyStability.test.ts:455 reads `Date.now() - t0 >= ANNOTATION_RENAME_RETRY_TOTAL_MS - 20`, with real pauses.
- It cannot fail from load, because timers never fire early. A coarse clock could trip the 20 ms margin.
- It is not a ceiling and was left deliberately in round 2.

## Rules
- **No sync fs:** the report's `Sync(` grep over the diff gives 0, and I saw none in the diff.
- **Coverage:** 100% on the files touched, as run above.
- **ES2020:** no renderer file is touched.
- **Tests:** none of the new tests asserts elapsed time.

## Out of scope
1. A second load can start between `save`'s `newerOnDisk` check and its rename. If that load meets a corrupt file, its move-aside could move the just-saved world into a `.bad` file. This needs the stale-entry case (round 2, out-of-scope 2) and is very narrow.
2. Two overlapping adoptions each read the record before taking the lock, so the second one can write older `tries` counts. This is the same style as before, and it only delays a give-up.
3. The `WORLD_CALL_FAILED` and `WORLD_SAVE_FAILED` wording still needs sign-off. M7 is held for David, as the report says.
