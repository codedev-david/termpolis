# WP3 re-review 2: fix round 2 (e8dd9207..142925fc)

**Verdict: NEEDS FIXES.** 1 Important and 7 Minor findings are in scope. The Important one is an acceptance rule that fails, not a defect in the product code. All of round 2's fixes are correct, and I found no regression.

## Method

- **Inputs read:** `wp3-rereview-1.md`, the "Fix round 2" section of `wp3-report-r2.md`, `wp3-fix2-pkg.txt` and `global-constraints.md`.
- **Worktree code read** (`termpolis-wp3`, branch t6/wp3, not edited): `worldStore.ts`, `annotations.ts`, `storeFiles.ts`, `worldHost.ts`, `worldClient.ts`, `ipc.ts` 250-312, `WorldView.tsx` 665-680, `codeGraph.ts` graphSnapshot, and the `index.ts` adoption hook at 2877.
- **Tests:** run as the constraints require, after `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER` and with Git's cmd folder first on PATH.
  - 11 covering files passed, 355 tests in all: worldStore, worldStoreFiles, worldAnnotations, worldKeyStability, worldDesigner, worldHost, worldClient, worldHostTransport, worldFirstMap, worldAcceptance and worldHostImports.
  - Scoped coverage of worldStore.ts, annotations.ts, worldHost.ts and storeFiles.ts is **100 / 100 / 100 / 100**: 1140 statements, 687 branches, 225 functions and 922 lines.
  - worldKeyStability and worldAnnotations were then run 3 more times on their own. All three runs passed, with 53 of 53 tests each time.
- **Not run:** the full suite and e2e.

## Round 2 fixes checked

| Item | What changed | Result |
|---|---|---|
| Concern 2: a refusal must not leave a stale "safe to save" entry | `refuse()` deletes the `newerOnDisk` entry and then throws `WorldReadError`. `save` runs `load(key, true)` whenever the name has no entry. | Correct. Every refusal path (a read error other than ENOENT, a failed copyAside, a failed moveAside) goes through `refuse`, so the next save checks the disk again. The I1 test now covers the save as well. |
| Concern 3: a file that cannot be moved aside is never written over | moveAside returns false, then `refuse`. Both load and save try again. | Correct. Tested with a rename that fails and with a file turned into a folder. The bytes are kept. |
| Concern 4: no path or raw error text reaches the renderer | `outwardError`: an Error with a string `syscall` is sent as the fixed `WORLD_SAVE_FAILED` and logged raw. Everything else goes through `serializeError`. | Correct for both of the host's outward routes, init-error and call results. Those two are the host's only error posts, and `fail()` sends fixed strings. Every handler's error passes through `outwardError`, `snapshotFromFiles` included. See M6 for the wording, and the out-of-scope list for the main-side calls that run before the host. |
| N1: an add drops notes this version can't read | `readForWrite` and `readOwn` compare the cleaned file with the parsed file (`loses`), and run `copyAside` before writing. A backup that fails means no write. | Correct. The 3 N1 cases, the clean file and the crowded refusal all pass. See M4 for what is still lost from the live file. |
| Adoption: an alias held by another program | Its key goes into `.adopt-pending` and is tried again on later opens. The merge order is found claims, then the new key's own claims, then `capClaims`. | The merge is correct: the new key's own notes are newest, so `capClaims` keeps them. Merging again is idempotent through the JSON dedupe, and a new key's file that can't be read keeps the record. See M2 and M3 for the gaps. |
| Flaky timing test | The rename and retry tests now count attempts instead of measuring wall time. | The two reworked tests are deterministic. Only lower bounds remain in them. See I1 for the other assertions. |

## Findings in scope

### Important

**I1. Wall-clock ceilings are still in the files this round touched.**
- The rule was that no elapsed-time ceiling stays in a touched file. These remain, on lines the diff did not change:
  - `tests/electron/worldKeyStability.test.ts:325`, `:346` and `:395`: `expect(Date.now() - t0).toBeLessThan(ANNOTATION_LOCK_DEADLINE_MS)`.
  - `tests/electron/worldKeyStability.test.ts:361`: `toBeLessThan(ANNOTATION_LOCK_DEADLINE_MS + ANNOTATION_LOCK_RETRY_MAX_MS + 1_000)`.
  - `tests/electron/worldHost.test.ts:953`: `expect(Date.now() - sent).toBeLessThan(1000)`. This one repeats the `waitFor` timeout on the line above it.
- They passed in all 4 runs, but on a loaded Windows runner (Defender, the indexer) they are the same kind of assertion as the 90 ms test that failed earlier.
- **Fix:** `adoptAnnotationAliases` already takes `deps.sleep` and `deps.now`.
  - Lines 325, 346 and 395 want to show that the work ran without waiting for the lock. They can do that by counting injected sleeps, or by asserting the lock deadline was never reached on an injected clock.
  - Line 361 can drop its upper bound and keep the lower one.
  - worldHost.test.ts:953 can be deleted, because the `waitFor` timeout already bounds it.

### Minor

**M1. `worldStore.load` records "this file is safe to save over" before the backup or move-aside finishes.**
- `newerOnDisk.set(name, false)` at worldStore.ts:219 runs before the awaits of `copyAside` (:225) and `moveAside` (:230). With file-held retries those can take about 1.5 s.
- During that window, a `save` of the same key in the same store skips its own load and writes. It could write over the corrupt file, or over a file whose dropped items are not backed up yet. If the moveAside rename then succeeds, it moves the world just saved into a `.bad` backup.
- Host `get` and `read` call `load` outside `serial`. In practice every save in the host follows a load of its own in the same chain, and that load does its own backup, so the window is narrow.
- The doc comment, "A name is here only after a load that ended well", is not true during the window.
- A related effect: two loads of one corrupt file at the same moment race on the rename, and the loser gets ENOENT, which leads to `refuse`. That is a one-off "couldn't read" for the second caller.
- **Fix:** set the `false` entry only at the successful return points. Treat ENOENT on the move-aside rename as already moved.

**M2. `.adopt-pending` is written after the merged file, so a crash between the two loses the retry.**
- On a first adoption, `writeAtomic(target)` runs before `keepPending(pendingFile, unread)`. The same happens when keepPending fails, because it swallows the failure.
- In either case `had` is true on the next open, there is no record, and the held alias key is never tried again.
- Its notes stay in the alias file, which is never deleted, but they never appear.
- **Fix:** write the record before the target, and remove it only after the target is written.

**M3. The race branch drops what it found.**
- Inside the lock, when `!had` and the new key's file appeared during the reads, the code keeps only `unread` in the record and returns `[]`.
- The aliases that were read successfully (`found`) are neither merged nor recorded, so they are never adopted. Their files stay on disk.
- The `readOwn` merge path that round 2 added can handle this case: merge them as on the `had` path, or add them to the record.

**M4. A lossy clean is only backed up. The unknown entries are not carried through.**
- N1 now keeps a numbered backup, but the live file still loses at once the notes this version can't read. If a newer build opens it again, those notes are gone, and the backup is pruned after 5 later backups (`BAD_KEEP`).
- Carrying unknown entries through, as sources.ts does with `unread`, would make it lossless.
- This is acceptable for this round, as long as it is written down as a known limit.

**M5. A permanent pending key or a permanently held alias costs every open.**
- A key in the record that can never be read makes every later open take the lock, read again with `retryLocked` (about 1 s of waits when it is held) and rewrite the record.
- That cost sits in `prepare` (index.ts:2877) before the world opens.
- **Fix:** add a give-up count or an age to the record.

**M6. `WORLD_SAVE_FAILED` names a save for errors that are not saves.**
- Any Error with a string `syscall` is sent as "Lumopolis couldn't save this world's map". That includes an ENOENT from `spawn`, an EACCES from `readdir` during a compile or snapshot, and a read failure in `get`.
- No path leaks. The wording is still pending sign-off.
- **Fix:** use neutral text such as "couldn't reach this world's files", or pick the text by `syscall`.

**M7. The permanent stuck state has no way out for the user.**
- A world file that can never be moved aside keeps the map at "couldn't read" forever.
- That is the right call for data safety: the realistic permanent causes (an ACL, a file held for good) would also block writeAtomic's rename, so refusing loses nothing.
- But the file name is a sha256, and only the log names it. The user cannot find it or clear it.
- **Fix:** add a "Show the file" or "Set this map aside" action to the notice, for WP5 or the polish pass.

## Rules

- **No sync fs in main:** there is no `Sync(` in worldStore.ts, annotations.ts, worldHost.ts or storeFiles.ts. The `writeFileSync` import in worldKeyStability.test.ts is test-only, which is allowed.
- **Coverage:** 100% on all four main files the round touches or uses.
- **ES2020 in the renderer:** unaffected. The diff touches only `src/main/world/*` and `tests/electron/*`, and no renderer file.

## Out of scope (code this round did not touch)

1. Calls on the main side that run before the host, such as `headOf` and `snapshotOf` (graphSnapshot at codeGraph.ts:713, worldClient.ts:465-468), can throw outside the host. `ipc.ts` `handler` returns `err(e.message)` raw for world:get, world:compile and world:relayout, which `WorldView.tsx:676/678` shows ("Re-layout failed: ..."). Their bodies mostly build strings, so a path in a thrown message is unconfirmed. Still, the ipc handler is a route that `outwardError` does not cover. Mapping those three channels to fixed text would close it.
2. The `newerOnDisk` entry stays after a good load, so a file that becomes corrupt later in the session is saved over without being moved aside. This was there before round 2.
3. The annotation file lock falls back to running without a lock after its 2 s deadline. This was there before round 2.
4. N2, N3 and N4 from re-review 1 are still open: copyAside reads the file again instead of using the loaded bytes, the M6 refusal shows as ANNOTATE_FAILED, and validate's top-level fixes are not backed up.

## Counts

Critical 0, Important 1, Minor 7, and 4 items out of scope.
