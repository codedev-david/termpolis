# DSN report (Designer review D1–D10, WP3)

Branch `t90/dsn`, pushed as `origin/batch/dsn`. Rebased onto origin/main 572f6c2c (clean). Head **0853eedc03a04698df1fb142553b00122ff4245f** (30 commits, in test/fix pairs): f5852698 plus the world_propose ruling of 2026-11-28 (8da3ae30 tests, 0853eedc fix). The short shas in the table are from before the rebase.

## Status per item

| # | Status | Where |
|---|---|---|
| D1 | Real, fixed here. Main's designer is now the only writer of a design, its annotations included, under its one lock (`designLock`). `world:annotate`, `world_annotate` and the world host send a design's note to the designer, so a note save can no longer roll back a design edit. | b2d06c98/24ff6a0f (designer.ts), 0ffe2b45/62b526a9 (ipc.ts, worldHost.ts, worldGatewayTransport.ts) |
| D2 | Real, fixed here. A refine keeps the design its agent was shown and, under the lock before applying, checks every part the reply's ops name against the design as it is now. If one changed meanwhile, the refine applies nothing and answers DESIGN_CHANGED. | b2d06c98/24ff6a0f |
| D3 | Real, fixed here. A refine whose patch removes a district that still holds buildings is held in main (it is not saved) and returned with `confirm.removals`. The ask box asks in the pane: "Remove {name} and its {n} buildings? This can't be undone." with Cancel (focused first) and Remove. Remove calls `world:design-confirm`, which saves the held change. Cancel, Esc, a newer question, another world or closing the pane answer no and call `world:design-cancel`, and the box says "Lumopolis left the design as it was." An empty district is removed without asking. The dialog is an `alertdialog` whose accessible name is its visible text, it uses `usePaneDialog` (focus trap), and it is modal under the pane's scrim like RelayoutConfirm. | 0ce6120d/3754ba61 (designPatch.ts), b2d06c98/24ff6a0f (designer held/confirm/cancel), 9b18b2c3/103d0100 (preload), 657351ff/1b2987b5 (useWorldAsk), 6bfaf4e0/3d5464ef (RemoveDistrictConfirm.tsx), 506a9ec7/a2bad903 (WorldView), 05fb2035 (e2e) |
| D4 | Not covered by HOLD-B (see below). Not touched here: ruled its own package (NOTESRENAME) after DSN lands. | — |
| D5 | Fixed already, on main: 68a8cd14 (a late annotate reply is gated on the active world key). | — |
| D6 | Real, fixed here. A `setRuntimeNames` op whose list has entries but none usable (such as `[null]`) is now skipped as not a change. Only an explicit empty list clears the names. | ecda4aba/633f1ea1 (designPatch.ts) |
| D7 | Real, fixed here. The bounded Designer prompt finds how many parts fit by halving, instead of dropping one part per pass and joining everything again. | 8359e545/cd8a4592 (designer.ts) |
| D8 | Fixed already, on main: 7ba4fd75, c029026f (a recompile during a tour updates the caption). | — |
| D9 | Fixed already, on main: 39c5eed4, 369c00fc (the tour picker works in 2D). | — |
| D10 | Fixed already, on main: `messageOf`/UI_FAILED, `annotateFailed` and fixed IPC strings replace raw `Error.message` in WorldView. | — |
| WP3 | Done. A design (or world) a newer Termpolis saved opens read-only with the B7 note. Main refuses every write to it (`writable()` in designer.ts, SAVED_BY_NEWER / WORLD_SAVED_BY_NEWER carry the B7 text). Cards show no Confirm or Edit. The Change the design box is off. A Confirm or service-names save that main refuses because a newer version saved the world after the pane opened it now marks the shown world the same way: the note stays and the cards lose Confirm and Edit (before, the note vanished at once). A recompile once per restart stays, as accepted. | 48ed0e02/cc4bcd35 (B7 text), 241cd0c6/2b4a3c3d (cards), 8c111556/d909dbba (ask box), 8bf5f934/33ad189f (refusal marks the world), 5235dc97 (e2e) |

World_propose (ruling 2026-11-28, done): an agent's `world_propose` that removes a district which still has buildings is refused with "Removing a district that has buildings needs the person's OK, so Lumopolis didn't make this change. Ask them to make it in the Change the design box." (`DESIGN_NEEDS_PERSON`). It fails closed under the design lock, before any save, and waits on no pane. None of that change is applied, its other edits included. On the new-design path (cwd with no linked design) no design is made, saved or linked. An empty district is still removed. Tests: worldDesigner.test.ts (main side) and worldGatewayTransport.test.ts (MCP tool, through the transport), both red before the fix.

## D4 and HOLD-B

`origin/batch/holdb` is fully contained in `origin/main` (checked after `git fetch` on 2026-11-28). HOLD-B changed `annotations.ts` (adopting older annotation keys, rename copies only shown claims) and `idMigration.ts` (`copyClaims` takes a `from` map). It did not change how renames are found. `idRenames` (src/main/world/idMigration.ts) pairs an old building with a new one only when both hold exactly the same files (`filesKey(b.members)`, `shapedPair`). Renaming a single-file building's file changes its one member, so no pair is found, the building gets a new id and its claims stay under the old id. D4 is still real.

Fix to make next (now that HOLD-B is on main), in idMigration.ts only:
1. After the exact-files pass, take the buildings of `previous` left unpaired that have exactly one member, and the new buildings left unpaired that have exactly one member.
2. Pair them through the file renames git reports between the two compiles (`git diff -M --name-status` / porcelain `R` entries for the commit range or working tree the compile read), or, when no git rename is available, through an equal content hash of the single member.
3. Pair one to one only (skip a name that two candidates claim), add the pair to the `out` map, and let the existing `copyClaims` / `annotations.copyRenamed` path carry the claims forward. The edge pass below already re-ids lines between renamed ends.
4. Tests: a single-file building whose file is renamed keeps its claims under the new id. Two renamed files whose contents match each other are not paired by guess. A multi-file building is unchanged.

## Round 1 fixes (dsn-review.md), at 80641073

Each probe was ported as a named test first, committed red at 3429f0f3, and each fix then turned it green.

1. **D3 bypass.** designPatch now records, for each removed district, the buildings it held at the moment of its remove. Buildings the same change removed earlier are then attributed to their district as it was before the change. "remove api, remove db, remove core" therefore holds for a yes in the pane ("Core and its 2 buildings"), and world_propose refuses it with the D3 refusal.
2. **Stale confirmation.** Each held change gets an id (`confirm.id`). `world:design-confirm` takes `{key, id}`, and the designer's `confirm(key, id)` refuses any other id with DESIGN_REPLACED. On a mismatch nothing is applied and the held change keeps waiting. The renderer sends the id of the change its question asked about.
3. **D2 gaps.** For a removed district, the compared state now covers its buildings (each one's fields and name), their service names (runtimeNames, and whether a person set them by hand), and every line touching them. For a building under remove, it covers the building's service names and lines; under setRuntimeNames, its service names. It also covers the lines between all the parts the ops name. Members and service names are compared only for remove and setRuntimeNames. A building added beside another in a district, or service names an agent set on a building a describe names, still do not refuse the change (as the existing tests require).
4. **WP3 store race.** `save` writes the temp file, re-reads the target, and if a newer version's file is there it keeps that file. It drops the temp file and puts the copy in memory only, as a load that had found the newer file would, and marks the doc `savedByNewer`. The designer's save turns that mark into B7, for a refine, a yes and an annotate alike. **Residual race:** a newer version that writes in the gap between that read and the rename (a few microseconds on a local disk) is still overwritten. Closing the gap would need an OS file lock that both versions honour, and older versions do not take one. The gap is noted in a comment in worldStore.ts.
5. **D1 host bypass. Choice: refuse.** The host's `compile` and `notifyChanged` refuse a design key with the internal error "worldHost: a design is written by its designer". That error is never shown to a user. Only main's designer writes designs, under its lock and after its checks.
6. **WP3 late refusal.** When a change or a yes comes back with the B7 refusal, the box turns off for that design and calls the link's new `readOnly()` once. The pane then marks the design as saved by a newer Termpolis, restyled in place, so its cards lose Confirm and Edit. The box also turns off on that refusal when it has no pane.
7. **Two dialogs.** While Build it, Export or Documentation is open, a held change's question waits and shows once that dialog closes. Esc closes the other dialog and does not answer the question. The scrim and inert state follow whichever dialog is on screen.
8. **Replaced change.** A newer ask, a cancel or another world while the question is up takes the question down through the link's new `dropRemoval()`, which counts as no.
9. **Note on a failed save.** annotate validates the note, saves the design (with the note merged and a new generation), and only then stores the note. A failed save, or one that finds a newer file, stores no note. If the stored notes cannot be read back afterwards, it answers the saved design.
10. **B7 reason.** world_annotate passes B7 through rather than the generic failure text. The host's annotate on a design key answers B7 when that design was saved by a newer Termpolis, and otherwise "No world with that key." as before.
11. **Held result.** A held refine answers `applied: 0`.
12. **WP3 test.** The WorldView test opens the pane's own 2D card, and after a B7 refusal checks that this card has neither Confirm nor Edit.

**Mutants** (each reverted alone; every one turned a test red):
- the D3 pre-change attribution (2 red);
- the id compare (1);
- D2 members (2);
- D2 member service names (1);
- D2 member lines (1);
- D2 building service names (2), and the same under setRuntimeNames only (1);
- the lines between named parts (2).

**New strings:** none shown to users. The only new text is the host's internal error in item 5.

## Round 2 fixes (dsn-review.md "Round 2 (Opus, 80641073)"), at 198c2fa2

Rebased onto main d0610c66 (SHOT, threeRenderer.ts only). The tests for F1, F2 and F4 were committed red at 62adeefb (6 red on the Round 1 source); the fixes are 198c2fa2.

- **F1 (MAJOR): an agent's note duplicated on every save.** `mergeAnnotations` now drops any claim that exactly equals a stored note (`isDeepStrictEqual`: same words, state and evidence) before it adds the stored notes back. The designer's annotate gives one copy. So do a second annotate and three proposes, and the file on disk agrees. A design file that already holds 4 copies loads as one and saves as one. A claim with the same words but other evidence or another state is kept. Person and runtime notes behave as before.
- **F2 (LOW): refused copy kept in memory.** When a save is refused late because a newer version saved the file, the store drops its copy of the refused document instead of keeping it. The next load shows the newer file. The Round 1 item 9 test now loads again afterwards and sees neither the refused change nor the note.
- **F3 (LOW): the comment.** No lock file. The worldStore comment now says the gap between the look and the rename is accepted: only a later version can be the newer writer there, and nothing this version does can make it wait. The pointer to this report is gone from the source.
- **F4 (LOW, performance): a read on every save.** The store remembers each world file's size and modified time as it last read or wrote it, taking the written values from the temp copy, which the rename keeps. Before the rename, a save reads the file only when either value has changed. A file whose details cannot be looked up is always read. Tests:
  - a recompile of an unchanged project world reads nothing, after a save and after a load;
  - a changed modified time alone, a changed size alone, and a failed lookup each read the file and keep a v99 file.
- **F5 (NIT): the host's B7 check.** It now reads only the design file's version, straight from `<userData>/world/`, and never loads the design through the store. A missing file, one this version saved, a file that does not parse and an unreadable path each still answer "No world with that key." The test checks that the store's load is never called.

**Mutants** (10, each reverted alone; all killed):
- dedupe removed (4 red); dedupe by text only (1); dedupe by text and state (1);
- size ignored (1); modified time ignored (3); a failed lookup taken as unchanged (1); never read on a change (6);
- written values taken from the target instead of the temp copy (1); a load not recording what it saw (1); the refused copy kept in memory (2).

**Gates at 198c2fa2:**
- typecheck passes, and eslint reports 0 problems on the changed files;
- the focused world, preload and renderer suites: 128 files, 3912 passed, 7 skipped;
- annotations.ts, worldStore.ts and worldHost.ts are at 100% statements, branches, functions and lines;
- the full suite with coverage under suite.lock (1070 s): 32873 passed, 11 failed in 4 files, 73 skipped.
  - Coverage is 99.35 / 98.71 / 99.04 / 99.67 with no threshold error, and the three changed files are at 100% there too.
  - The 4 failed files are codeIngest, gitHookE2E, gitSafetyHarness and worldScenarios, none touched by the branch. Run alone, codeIngest (27), gitHookE2E (19) and worldScenarios (14) pass. gitSafetyHarness failed 5 tests on its first lone run, while the laptop was still loaded, and passed on the second (32 passed, 1 skipped). It is on the known load-only list.

**New strings:** none.

## Round 3 fixes (dsn-review.md "Round 3 (Opus, 198c2fa2)"), at ca5e7d69

On main 5b30f0ff. The tests for R3-1, R3-2 and R3-5 were committed red at e6c7ce20 (2 red in worldStore, 6 in worldDesigner, 1 in worldHost on the Round 2 source). The fixes are ca5e7d69.

- **R3-1: a newer file written over.** When a load finds a newer file, it now drops its `seen` entry instead of recording the file as read. The check before the rename also refuses when `newerOnDisk` is set, so a load that ran in the meantime decides the save as well. Tests:
  - Opus's interleaving: a v99 file is written and loaded during the save's look, and v99 stays on disk.
  - Fix (a) alone, with `newerOnDisk` forced to false: the later save reads the file again and keeps v99.
- **R3-2: agent notes not capped.** A design file now leaves out everything the annotation store holds: agent notes, person claims, stored service names and the hand-set list.
  - `withAnnotations` strips these on save and merges them back in on load.
  - Annotate saves the design without the new claim. `addClaim` is only used for the reply when reading the list back fails.
  - Older design files: a load moves each part's newest 20 notes that the store lacks into the store, through the new `AnnotationStore.addMissing`. It skips claims the store already holds or has copied away, applies the cap, writes only when something changed, and rejects when the store cannot be read. The next save leaves those notes out.
  - If the move fails, the note stays in the file and still shows; the next load tries again.
  - The wrapper remembers every note it has seen in the store, so a doc loaded before the store's cap dropped a note never writes it back.
  - Service names are left out of the file only while the store holds a claim for them.
  - Tests:
    - 21 agent notes show the newest 20 on the card, on load and in the store, and the file holds none;
    - when the store write fails after the design save, a reload shows neither the note nor the service names;
    - an older file with 3 agent notes, 1 of them missing from the store, moves that one into the store and then saves clean;
    - an older file with 21 notes, where the store holds the newest 20, moves nothing;
    - a note dropped by the cap while the design was open is not written back;
    - person and runtime notes are unchanged;
    - addMissing and withoutStored unit tests.
  - Updated existing tests: designer test setup now uses the wrapped store, as the app does. The Round 2 F1 file assertions now expect 0 copies in the file. A list read that fails before the save is now a friendly error that saves nothing.
- **R3-3: comment.** The worldStore comment now gives the gap between the look and the rename as up to about a second while the rename waits out a held file (`retryLocked` 100 + 200 + 300 + 400 ms).
- **R3-5: retry on the B7 read.** `designSavedByNewer` reads through `retryLocked(..., sleepMs)`, using a new `readWorldText` dep. A design file locked once (EBUSY) still gives the B7 words.
- **R3-4:** no change.

**Mutants** (11, each reverted alone):
- R3-1 (a) alone (the load keeps `seen`): killed by the (a) test. R3-1 (b) alone (no `newerOnDisk` check): survives, as expected, because (a) catches it. Both together: killed by the interleaving test.
- R3-2, all killed: stripping off (11 red); annotate saving with the claim (3); no migration (3); no seen set on save (1); no file cap on migration (1); addMissing without dedupe (2); runtime claims remembered for good (1).
- R3-5: no retry, killed (1).

**Gates at ca5e7d69:**
- Typecheck (node, web, test) passes. eslint on the 8 changed files reports 0 problems.
- Focused suites: worldStore, worldDesigner, worldHost, worldAnnotations and worldKeyStability, 352 passed.
- Full suite with coverage under suite.lock (978 s): 32909 passed, 7 failed in 4 files, 73 skipped.
  - Coverage is 99.35 / 98.71 / 99.04 / 99.67.
  - annotations.ts, designer.ts, worldHost.ts and worldStore.ts are at 100% statements, branches, functions and lines.
  - None of the 4 failed files is touched by the branch, and each passes alone: codeIngest 27, gitSafetyHarness 32 + 1 skipped, worldScenarios 14, mainThreadHotPaths 18. The mainThreadHotPaths failure was 3 `existsSync` calls from mnemeLessonRecheck.ts:190, a background timer that fired during the full parallel run.

**New strings:** none.

## Round 4 fixes (Codex R1 HOLD and Opus R4, rulings "DSN R4" D4-1 to D4-8), at f7035146

On main 5b30f0ff (unchanged, so no rebase). Each of Codex's probes is a named test. The tests were committed red at 336e587f: 40 red across worldStore, worldAnnotations, worldDesigner, worldHost and worldIpc on the Round 3 source. The fixes, plus 4 tests added for mutants and coverage, are f7035146.

- **D4-1: a newer file looked for before every try of the rename.** `writeAtomic` now runs the whole check → `ready()` → rename sequence inside `retryLocked`, so a rename that waits out a held file looks again before each try (probe :63). `ready` is the store's newer-file record, asked with no wait before the rename (probe :46, and a seam test where the record changes after the look). The R3-4 limit is documented in the code: a newer file with the same size and mtime that was never loaded gets written over. Probe :37 is a test of that documented limit.
- **D4-2: a refused save never keeps a copy.** `save(doc, { compiled: true })` (new `WorldSaveOptions`) keeps the shadow over a newer file, as sign-off #16 needs. Any other save refused there deletes it, and so does the refusal before the rename (probe :26). The host's compile passes `{ compiled: true }` and annotate passes nothing. The C13 tests now expect that option.
- **D4-3: a newer version's design moves nothing.** A `savedByNewer` doc shows its notes from the file and writes nothing: probe :100 checks that the store file and the sidecar stay byte-equal.
- **D4-4: each key moves once.** `addMissing` writes a `#migrated` mark in the same atomic write as the claims, even when nothing is missing. `add` and `copyRenamed` keep the mark, and it is never read as a part. Once a key is marked, the store is the only source of notes: the file's notes are neither shown nor saved, even while the store cannot be read. If the write fails, no mark is left and the next load tries again (probe :86: 20 moved, 1 more evicts the oldest, then a restart re-adds nothing). New `listStrict` returns `{ byItem, migrated }` and rejects with `ANNOTATIONS_READ_FAILED` on a malformed file or a file it cannot read.
- **D4-5: names the user edits are never stripped.** `withoutStored` leaves names out of the file only when they deep-equal the stored claim's. A cleared part is saved as `[]`. `mergeDesign` lets the file win where it differs, and `[]` clears. The designer writes a person's names into the file, saves, then stores the claim. If the store write fails, it restores the old names. If the store write succeeds, a best-effort save tidies the file. A legacy hand-set part (no stored claim) moves into the store as a person claim, and a hand-set part with no names moves as an empty claim. A part with a stored runtime claim is never shown as hand-set from the file: names a design op set since then show as the design's own (probe :111).
- **D4-6: an identical add is a no-op.** This applies to `add`, `addClaim` and `withClaim`, so a repeated note takes no second slot under the cap (probe :125).
- **D4-7: strict list, capped fallback.** The designer reads the list before the save strictly: a failed read is DESIGN_SAVE_FAILED and nothing is saved. If reading the list back after the store write fails, the reply is `withClaim(before, …)`, deduped and capped at 20 (probe :132: 20 seeded plus 1 gives notes 2 to 21).
- **D4-8: unreadable is not missing.** The host's B7 check returns `WorldReadError` for a read or parse error other than ENOENT. ipc maps `WORLD_READ_FAILED` to the store's existing "couldn't read" words and `ANNOTATIONS_READ_FAILED` to ANNOTATE_FAILED. A locked file that stays locked through every retry gives the same words. No new string.
- **Opus NIT 3:** the `Map.prototype.get` spy is replaced by the `deps.newerOnDisk` seam.
- **Changed existing tests:** the C13 compile tests (`{ compiled: true }`); the B7 host tests (WORLD_READ_FAILED); the withoutStored and handSet expectations (edited names stay); the R3 "three saves" test, restructured for the mark. The host EBUSY test has a real sleep of about 1 s (LOCKED_ATTEMPTS).

**Mutants** (24, each applied alone, all killed): D4-1 check run once outside the retry, and `ready` not asked (the second survived at first, then a new seam test killed it); D4-2 refused save keeps the shadow, and compile not passed as compiled; D4-3 savedByNewer migrates; D4-4 marked key shows file notes, addMissing writes no mark, add drops the mark, marked save keeps file notes, listStrict swallows errors; D4-5 edited names stripped, claim always wins, legacy hand-set not moved, legacy hand-set dropped, designer leaves names out of the file, no restore on a failed add; D4-6 duplicate in add, withClaim and addClaim; D4-7 uncapped fallback, lenient read before the save; D4-8 host says "No world", ipc does not map WORLD_READ_FAILED; NIT 3 seam ignored.

**Gates at f7035146:**
- Typecheck (node, web, test) passes. eslint on the 10 changed files: 0 errors. The 2 warnings at worldIpc.test.ts:600 (no-useless-escape) date from 3b913c73, before this branch.
- The 5 world files: 434 passed.
- Full suite with coverage under suite.lock (1056 s, run before the last 3 coverage tests were added): 32943 passed, 6 failed in 4 files, 73 skipped.
  - Coverage is 99.35 / 98.71 / 99.03 / 99.67.
  - The `src/main/world/**` 100% threshold flagged 2 branches in annotations.ts (the `?? {}` and `?? []` fallbacks) and the restore save's `.catch` in designer.ts. Tests were added for each: a hand-set part with no names, a design with no runtimeNames, and a failed add whose restore save also fails. With them, designer.ts is at 100/100/100/100 and both annotations branches are covered. worldStore, worldHost and world/ipc were already at 100.
  - None of the 4 failed files is touched by the branch, and each passes alone: codeIngest 27 (1 failed on the first rerun alone while the laptop was loaded, then 27 passed), gitHookE2E 19, gitSafetyHarness 32 + 1 skipped, worldScenarios 14.

**New strings:** none.

## Round 5 fixes (Codex R2 HOLD and Opus R5, rulings "DSN R5" T1 to T6 and NIT R5-4), at 1aeba7e8

Rebased onto main 4ce12a1e. The tests were committed red first, at bb6c35d9 on the Round 4 source. Every Codex R2 probe and Opus R5 case is a named test. There is also a two-process interleaving property test over 200 seeds (worldAnnotationsInterleave.test.ts). 1aeba7e8 holds the fixes and the tests added for mutants and coverage.

- **One transaction primitive.** `store.transact(key, work)` in annotations.ts is now the only way to change a design's notes, claims or names.
  - It takes the annotation file's lock (`withAnnotationFileLock`, with a nonce per holder).
  - It runs the work inside an AsyncLocalStorage transaction.
  - It records the text of every file the work read: the store's file and the design's file.
  - `add`, `addClaim`, `copyRenamed`, migration, and the designer's annotate and name edits all run inside it.
  - The designer's `inTx` passes `AnnotationFenceLost` through untouched, so the transaction starts again. Every other failure keeps its existing words.
- **T1: never a write without the lock.**
  - EPERM on the lock file fails with the save-failed words (AnnotationLockError), and so does a lock still held past its deadline. Nothing is written unlocked.
  - A stale lock is still broken, but every rename after that is fenced. This covers the store's file, the design's file (through the store's `ready` seam) and an adopted key's file.
  - Before **each try** of a rename, `fenceTx` checks, in this order:
    1. the transaction is not already lost;
    2. the store's file still reads as it did;
    3. the design's file still reads as it did;
    4. **last**, the lock file still holds this holder's nonce.
  - The lock is checked last because its answer can change while the file reads run. The mutant that checks it first is killed by the interleaving test (seed 199).
  - A failed check throws `AnnotationFenceLost`. `transact` then takes back what the try already did and starts again from a fresh read. It does this at most ANNOTATION_TX_TRIES (3) times, or twice that while undos are pending, then fails with the save-failed words.
- **Found by the interleaving test (seed 20, under load).**
  - The bug: when the store's file was held (EPERM/EBUSY), its rename retried after a single fence. A rename that waited out a held file could therefore land after another process had taken the lock over. An acknowledged note in a cold key was lost.
  - The fix: `renameRetrying` now fences before every try, as the design save already did.
  - A test pins it in worldKeyStability.test.ts: the lock is taken over while a refused rename waits, the next try is fenced, and the adopted copy writes nothing.
- **T2: read inside the lock, then apply the intent.**
  - Each change reads the store and the design again inside the lock and applies its intent to what it finds there.
  - A design's file notes move into the store inside that same transaction. Once the key is marked `#migrated`, they never move.
  - An undo is compensating. It takes back only what its own add did: a claim the add put in, or names it replaced. It runs once (`entry.done`) and leaves alone anything another writer added since.
  - Annotate stores the claim first and saves the design second. When the save fails, the claim is taken back.
  - If the take-back also fails, the reply is still the save-failed words. The take-back is best effort and never thrown over the save's failure.
- **T3: a read writes nothing.**
  - `load` and `loadForWrite` merge the design's notes with the store's in memory and write nothing.
  - Migration happens only in a write's transaction.
  - A design that cannot be read gives the existing WORLD_READ_FAILED words: "Lumopolis couldn't read this world's saved map. Try again in a moment."
- **T4: an unreadable store fails closed.**
  - On a read, a store file that cannot be read gives the read-failure words.
  - On a save, it writes nothing: `listStrict` rejects, and a write's transaction stops before any rename.
  - A design that cannot be read when the transaction begins, or when the work reads it, is handled the same way.
- **T5: malformed versus not a world.**
  - A malformed store file reads as empty. The next write moves it aside (to a `.moved` sidecar) before writing. The reason logged is "does not read; a save moves it aside".
  - A design file that is valid JSON but not a world is a read failure (WORLD_READ_FAILED), never "no world".
  - Project worlds keep the existing move-aside on load, unchanged, because the ruling covers designs.
- **T6: a refused save never deletes the compile's copy.** A save refused over a newer file keeps the compiled shadow, whoever the caller is.
- **NIT R5-4:** once a key is marked, the design file's legacy hand-set flag is ignored, and only the store says what is hand-set. An id that names no part is never hand-set.
- **Changed existing tests:**
  - The R4 migration tests now expect the move on a save, not a load.
  - A move that fails now fails the save.
  - A store held past every retry fails both the load and the save.
  - A save whose read after the move fails is refused and writes no design.
  - The host tests write a real empty design, since a design that is not a world is now a read failure.
  - The ipc design-get test adds a case where an unreadable design answers WORLD_READ_FAILED.

**Mutants:** 40, each applied alone, all killed.
- T1:
  - EPERM on the lock runs the work unlocked.
  - Past the deadline, the work runs unlocked.
  - The fence skips the lock check.
  - The fence checks the lock first (seed 199).
  - The fence skips the store file check.
  - The fence skips the design file check.
  - The fence ignores a lost transaction.
  - The store rename is not fenced.
  - The design save is not fenced (with the look unchanged, and with the look changed).
  - The adopt rename is not fenced.
  - Track ignores an unreadable design.
  - Save does not track its write.
  - A lost try is not redone.
  - Retries are unbounded with nothing pending.
- T2:
  - A lost try is not taken back before the redo.
  - Failed work is not taken back.
  - addMissing runs on a marked key.
  - Migrate runs on a marked key.
  - Migrate moves a newer design.
  - The undo does not put back the replaced names.
  - The undo runs twice.
  - The undo of a moved note drops it.
  - The designer keeps the claim on a failed save.
  - The designer turns the fence loss of a load into the failed words.
  - The designer turns the fence loss of the store read into the failed words.
  - addInto adds a second names claim.
- T3:
  - Load migrates.
  - Load does not show the file notes in memory.
  - The design load moves a bad file aside.
  - The wrapper's loadForWrite is unmerged.
- T4:
  - listStrict swallows a read error.
  - A design unreadable at begin is ignored.
  - ipc says "not found" for an unreadable design.
- T5:
  - A malformed file refuses.
  - A malformed file is not moved aside.
- T6: a refused save deletes the shadow.
- R5-4:
  - A marked key keeps the file's hand-set mark.
  - The file's names win over the store.
  - A ghost id is hand-set.
- Six mutants survived the first pass. Each was killed by a new test before the fixes were committed:
  - EPERM on the lock runs the work unlocked;
  - track ignores an unreadable design;
  - save does not track its write;
  - the undo runs twice;
  - the undo of a moved note drops it;
  - the designer keeps the claim on a failed save.

**Gates at 1aeba7e8:**
- Typecheck (node, web, test) passes. Lint: 0 errors.
- World and MCP suites (tests/electron/world*, tests/electron/mcp): 2875 passed, 7 skipped. The 200-seed interleaving test passed in repeated runs, both alone and under load.
- Changed lines are 100% covered in every changed source file, with 0 gaps: annotations.ts 458 changed lines, designer.ts 73, ipc.ts 5, worldHost.ts 8, worldStore.ts 40.
- Full vitest with coverage under suite.lock (1080 s): 33026 passed, 12 failed in 6 files, 79 skipped.
  - Coverage is 99.35 / 98.71 / 99.05 / 99.67.
  - The `src/main/world/**` 100% threshold flagged one branch, designer.ts:487: a failed save after an add that hands back no undo. A test was added, and designer.ts now covers that branch.
  - The branch touches none of the 6 failed files, and each passes alone: codeIngest 27, debUpdateRunner 13 + 4 skipped, gitHookE2E 19, memoryPrimerHook 37, worldScenarios 14, gitSafetyHarness 32 + 1 skipped (its first rerun alone had 1 other test fail under load, diff.external, an empty git status; the second run passed).

**New user-facing strings:** none. WORLD_READ_FAILED ("Lumopolis couldn't read this world's saved map. Try again in a moment.") and the save-failed words already exist. These are the new log lines (the developer log, not shown in the app):
- "[world annotations] a design could not be read, so nothing was changed: …"
- "[world annotations] a world's annotations could not be read, so nothing was added: …" (this line existed in Round 4 and is now also logged where a write's transaction reads the store)
- "[world host] a design's world is not a world"
- the refuse reason "does not read; a save moves it aside"

**Soaks at 1aeba7e8** (same 4 specs, copies [1, 2]; started after the push, results pending):
- ubuntu-24.04: 46184850881
- windows-latest: 46184853844
- macos-latest: 46184856763
- (Three runs started with a mistyped ref, 46184824712, 46184827527 and 46184831266, were cancelled at once. They are not gate runs.)
- Superseded by Round 6. All three had already finished when Round 6 began, so none was cancelled.

## Round 6 (Codex R3 HOLD and Opus R6, rulings "DSN R6" D6-0 to D6-6)

### D6-0: every writer of the annotation store (reported before any code)

| Writer | Process | What it writes | Can it reach main? |
|---|---|---|---|
| The designer (`createDesigner`, index.ts:2853-2854: `createAnnotationStore(worldUserData)` wrapped by `withAnnotations`) | Electron main | Design keys: notes, claims, service names, the migration of a design's notes, and the design file itself | It is main |
| `adoptAnnotationAliases` (index.ts:3029, in the world IPC prepare) | Electron main | Copies an older key's file to the new key | It is main |
| The world host (`createAnnotations(msg.userDataPath)`, worldHost.ts:1495) | A `utilityProcess` child of main (worldClient.ts:799) | Project keys only (it refuses design keys): `annotations.add` from annotate, `annotations.copyRenamed` after a compile renames ids | Yes. It already does request/answer with main by id (llm, context, runs), and it dies with main |
| The MCP gateway (`world_annotate` and the others) | Electron main | Through the designer or the client, as above | It is main |
| The renderer | Renderer | Nothing directly; `world:annotate` IPC to main | Yes (IPC) |
| A CLI or other tool | none found | none | n/a |

Termpolis also holds `app.requestSingleInstanceLock` (index.ts:4476), so a second Termpolis exits and never opens the store.

**Path: D6-1a, single writer.** Every writer is in main or can reach main, so main owns every write:
- One in-process queue per annotations folder serializes every transaction, adoption included.
- The cross-process lock file, its stale-break, the nonce and the fence are deleted.
- The world host keeps reading its own copy of the files, but each add and copy is sent to main as an intent and waits for main's answer. If main does not answer (it is gone), the host fails closed with the existing words and writes nothing. Since the host is main's child, it cannot outlive main.
- The world host's project world files (the derived world, not the annotation store) stay written by the host (D6-5).

### Round 6 implementation (commit f0b6b349, on the red probes 1c352893, on main 4ce12a1e)

- **D6-1a, single writer.**
  - `serialized(folder, work)` in annotations.ts is one queue per annotations folder. Every transaction and every adoption runs in it.
  - A write that a running write makes in the same async context (an add inside a transaction, an adoption it runs) joins that write. A write the transaction left running after it ended queues like any other.
  - A failed write does not block the queue.
  - The lock file, its stale-break, the nonce and the fence are deleted.
  - The world host's store is `annotationClient(local, askAnnotations)`:
    - reads come from its own files;
    - `add` and `copyRenamed` go to main as `annotations` intents, and main answers with `annotations-result`;
    - main's worldClient answers each intent through `answerAnnotationIntent` with main's store;
    - design keys are refused (`intentOf`);
    - with no store, a failed post, or an answer that is not a yes, the host answers WORLD_SAVE_FAILED and writes nothing;
    - read codes come back as WorldReadError;
    - a disk error goes out as the save words, with no path, and is logged in main.
  - index.ts passes `annotations: worldDesignAnnotations` to the world client and runs `recover()` at start-up.
- **D6-2, op ids.**
  - Every add gets an op id, stored with the claim.
  - An undo removes only that op's claim and puts back what the add pushed out under the cap (`evicted`).
  - It also re-hides a note that the add brought back to a part it had been copied away from (`moved`).
- **D6-3, pending.**
  - A design add made inside a transaction is written with a pending entry `{op, key, itemId, evicted, moved?}`.
  - The design save writes its transaction's op ids as `annotationOps` (never the caller's). `tx.recorded` is set unless a newer Termpolis refused the save. A design load drops `annotationOps`, and validate drops a malformed list.
  - Readers hide a pending note unless the design records its op. With pending entries, the notes file is read again after the design.
  - `begin` settles leftover pending entries against the design on disk. `end` settles the transaction's own entries against `tx.recorded` plus the ops of that transaction that the design on disk records, whether the work resolved or rejected.
  - A settle writes the moved record before the notes file. A settle failure is logged and never changes the answer.
  - `recover()` settles every notes file at start-up and never throws.
- **D6-4.**
  - `loadNow` loads a design read-only unless it is the save's own load (`readOnly = design && !beforeSave`), and `migrate` loads read-only.
  - Only a save that replaces a file it proved unreadable moves it aside.
  - annotate, apply and propose on an unreadable design answer WORLD_READ_FAILED.
- **D6-5.** loadNow documents a project world's move-aside on load.
- **D6-6.** R6-2, R6-3 and R6-6 are gone with the lock.

### Round 6 tests

- The red probes (worldAnnotationsR6, Codex R3 :28, :50, :62 and the Opus R6 items) were committed first and fail on R5. They pass now.
- New files:
  - worldAnnotationsIntent (intents, client, recover, annotationOps);
  - worldAnnotationsSettle (14 tests: the order of settle writes, the reader's second read, a save whose read-back fails, a save that lands and then reports failure, failed work, a stale op list, and pending entries the file or design does not explain);
  - annotationsKill.process with its child.
- Changed files: worldAnnotationsTx (the queue: a nested write, a write left running, a cross-key write and an adoption inside a transaction), worldAnnotations, worldDesigner, worldHost, worldClient and worldKeyStability.
- **Multi-process SIGKILL test** (tests/electron/annotationsKill.process.test.ts):
  - Setup: 200 seeds, 3 lives each. Each life forks a writer (main: recover, intents through `answerAnnotationIntent`, and a design change loop of names, a note and a title in one transaction) and 2 hosts (annotationClient, up to 3 adds in flight).
  - Kills: SIGKILL to the writer, sometimes during recover and otherwise after 0 to 11 answers, plus 30% of hosts.
  - Checks after the lives and a restart: acked writes survive; nothing unacked shows except at most the one write in flight; no acked hot note is pushed out; the design's names and title match one change; nothing stays pending.
  - Stats in the full suite (loaded laptop): lives 600, killed before ready 56, acked intents 3184, design changes 33379, in flight at the kill 454, guard kills 95. Alone: 200 seeds in 146 s with 0 guard kills.
  - It catches the rollback and evicted-restore mutants.
- **Mutants:** 48 on the R6 code (annotations.ts, worldStore, worldHost, worldClient, validate), each applied alone. All 48 are killed:
  - 39 by the first run;
  - 9 survivors (the nested-write join, a write left running, the order of settle writes, the reader's second read, `tx.recorded` ignored, the design on disk ignored, end skipped on rejection, a stale op list kept, the save landing not told) are killed by the tests added in worldAnnotationsTx and worldAnnotationsSettle;
  - mutant 39 was rewritten after its first form did not parse.

### Round 6 gates (at f0b6b349)

- `npm run typecheck` passes. eslint gives 0 errors; the warnings predate this work.
- Full vitest with coverage under suite.lock (1181 s): 33071 passed, 14 failed in 6 files. Coverage is 99.35 / 98.72 / 99.05 / 99.67, and no threshold failed (src/main/world/** at 100%).
- The 6 failed files are untouched by the branch: codeIngest, debUpdateRunner, gitSafetyHarness, memoryPrimerHook, shellIntegrationSpawn.win and worldScenarios. They are real-git, shell and timing tests. Rerun alone, they give 127 passed and 5 skipped. The earlier run's 7 failed files (the same kind) also passed alone: 143 passed and 5 skipped.
- Changed lines against R5 1aeba7e8 (chgcov): 100% in index.ts, annotations.ts (428 lines), designer.ts, worldClient.ts, worldHost.ts, worldStore.ts and validate.ts. types.ts has type-only changes.
- Rebase: main is still 4ce12a1e, and the branch contains it.

### Round 6 soaks (f0b6b349, the 4 DSN specs, copies [1, 2])

- ubuntu-24.04: 46201686306, success: 4 shards, 66 passed, 0 failed, 0 flaky, 0 retries
- windows-latest: 46201688538, success: 4 shards, 64 passed, 2 skipped (world-ask.spec.ts:401, the evidence-chip test, skipped on win32 by design, line 384), 0 failed, 0 flaky, 0 retries
- macos-latest: 46201691230, success: 4 shards, 66 passed, 0 failed, 0 flaky, 0 retries

## Round 7 (Codex R4 probes and Opus R7, rulings "DSN R7" D7-1 to D7-8), at 47b7b411

Commits on main 4ce12a1e:
- 86922c74: red tests only.
- 57bd4ad6: the fixes.
- 4927f35d: mutation tests.
- 47b7b411: coverage tests.

### Round 7 fixes

- **D7-1, arming.** The store refuses every write until main arms it (annotationWrites.ts):
  - refused writes: transact, recover, adoption, add;
  - main calls `startAnnotationWrites` only after `app.requestSingleInstanceLock()` succeeds;
  - an unarmed recover returns without reading or warning.
- **D7-2, explicit nesting.** No async context remains.
  - `transact(key, work, handle?)` joins the running transaction only when it is handed that transaction's handle. A handle on another file of the folder runs that work as a transaction of its own, at once.
  - Every other write queues.
  - The production call sites pass the handle: the designer's annotate, worldStore and the copy.
  - A transaction ends only after the work it was handed has finished, including work started while it waits (`joined`, `settled`).
- **D7-3, the rename copy.** The copy is a queued op that reads its claims inside its transaction.
  - Its steps, in order:
    1. it writes its copies with a pending `{copy: true}` entry under its op id;
    2. it writes the `.moved` record listing that op, which is the commit point;
    3. it settles its own entry.
  - If the record write fails, the copy is taken back and the error is rethrown. If the take-back also fails, a warning is logged and the copy stays hidden until the next write settles it.
  - begin and recover settle copies by the record's op list.
  - A copy onto a full destination copies nothing. The notes stay on the old id, hidden by the record, and no destination note is evicted.
- **D7-4, visibility.** A pending entry shows only when its design (adds) or record (copies) lists its op. Readers wait in the queue.
- **D7-5, idempotent intents.**
  - Main's worldClient generates the op id and passes it to the host.
  - The store keeps `#applied` and `#refused` with the claims, so a replay is answered from them and never applied twice.
  - Answers go only to the transport generation that asked.
  - On a port close, the host fails everything waiting with WORLD_SAVE_FAILED.
  - On HOST_STOPPED, main asks `settleOp`. It reports failure only for an op that was not applied, which settleOp then stores as refused.
  - An op taken back leaves `#applied`.
- **D7-6, adoption.** The retry record and the older files are read and written in the queue. M3: whether the new key had a file is taken when adoption is asked (`hadWhenAsked`), so a write queued ahead of it does not count as adopted.
- **D7-7, the kill test.** annotationsKill.process drives the production writer, with no wrapping transaction, over 200 seeds:
  - it covers add, design add, rename copy, adoption, and a second launch during a live transaction;
  - each child logs its commit point durably;
  - stdio EPIPE is handled.
- **D7-8.** The accepted limits are documented in code comments:
  - an older build drops `#pending`, `#applied`, `#refused` and the record's op list;
  - the order after a rollback;
  - Opus NIT 6, in designer.ts.

### Round 7 tests

- All 6 Codex R4 probes and Opus R7 findings 1 to 4 were committed red in 86922c74 and pass now.
- Added since then:
  - worldAnnotationsR7: the copy and replay edges;
  - worldAnnotationsTx: the explicit handle, joined work and chained joins;
  - worldClient: settleOp after HOST_STOPPED, including a failed read;
  - worldKeyStability: M3.
- worldDesigner's "reader between the two steps" poll now uses `vi.waitFor`. The old 1 s budget timed out under coverage.

### Round 7 gates

- **Mutants:** 54 on the R7 code (D7-1 to D7-6 plus the R6 carry-overs), each applied alone, all killed.
  - The first run left 5 survivors:
    - 1, an unarmed recover;
    - 9, joined work waited for only once;
    - 11, a design add with a foreign handle pending;
    - 23, a dropped op still marked applied;
    - 30, the record-only shortcut for an intent.
  - The tests in 4927f35d kill all 5.
  - Mutants 18 (begin settles nothing) and 25 (a copy with no pending entry) are also killed by the 200-seed kill test.
- **Typecheck and lint:** `npm run typecheck` passes. eslint gives 0 errors.
- **Full vitest with coverage under suite.lock (at 4927f35d, 1144 s):**
  - 33110 passed, 10 failed in 5 files;
  - coverage 99.35 / 98.72 / 99.05 / 99.67;
  - src/main/world/** missed its 100% threshold on 2 lines, annotations.ts:788 (settle's nothing-decided guard) and :1045 (settleOp asked again about a refused op). 47b7b411 adds tests for both, and with them annotations.ts reports no uncovered line.
- **The 5 failed files** are codeIngest, gitHookE2E, gitSafetyHarness, worldGitTree.process and worldScenarios. The branch does not touch them; they are real-git and process tests under load. Rerun alone at 47b7b411, all 5 pass: 94 passed, 1 skipped.
- **Changed lines against R6 f0b6b349 (chgcov):** 100% in index.ts, annotationWrites.ts, annotations.ts, designer.ts, worldClient.ts, worldHost.ts and worldStore.ts.
- **Rebase:** main is still 4ce12a1e, and the branch contains it.

### Round 7 soaks (the 4 DSN specs, copies [1, 2])

All runs are at 4927f35d. 47b7b411 adds only unit tests, and src is identical.
- ubuntu-24.04: 46213003378, success. 66 passed, 0 failed, 0 flaky, 0 retries.
- windows-latest: 46213012176, success. 64 passed, 2 skipped (world-ask.spec.ts:401, skipped on win32 by design), 0 failed, 0 flaky, 0 retries.
- macos-latest, first run, 46213025250: failure. Job e2e (3, 2) failed world-view.spec.ts:249, "5. typing stays quick while a project compiles", on both tries:
  - p95 was 54.4 ms and 61.3 ms against the 50 ms budget;
  - main's timer lateness was p95 4 to 5 ms;
  - the long frames had no scripts in them;
  - the machine was at 283 to 288% of 300% CPU.
  This is the known TYPEFLAKE (R4 ruling: it does not block DSN, and one fresh macOS soak is the gate).
- **macos-latest gate soak: 46213665948**, success. 66 passed, 0 failed, 0 flaky, 0 retries.

## Round 8 (Codex R5 HOLD and Opus R8, rulings "DSN R8" D8-1 to D8-3), at f99b3589

Commits on 47b7b411:
- 1c3e26e2: the red tests;
- 1e6149f2: the fixes;
- 018531b7: tests that kill the last five mutants;
- eb0ee67c: a test for annotations.ts:493 (readMovedOps' rethrow), which R8's visible() no longer reaches, so the full suite's 100% threshold on src/main/world held again;
- 52ea459d: adoption reads an older key quietly (below);
- f99b3589: a test for the fence's keep branch (annotations.ts:882), and the late-handle test waits on the landing write instead of a fixed 10 ms.

src is the same at 52ea459d and f99b3589.

### What changed

- **D8-1, one sequential owner.**
  - Calls through one handle run one at a time on the handle's own chain, and each reads what the one before it left (onChain).
  - The "ends after all handed work finishes" tracking is deleted. A transaction ends when its function settles, after only a write that is already landing (`tx.writes`).
  - A handle used after that rejects with TX_ENDED, writes nothing and logs a warning. This covers:
    - add, reading and listStrict, for any key of the folder;
    - a call still queued on the chain when the function settled;
    - a nested transaction on another file whose root ended (guarded).
  - A handle from another folder's store stands for nothing there: the call runs as if it had no handle.
  - Awaiting a same-folder write that has no handle inside a transaction is documented as a programming error, in annotations.ts `serialized` and `transact`.
  - The dev assertion: in test and development builds, `queued` reports a call that has waited SELF_WAIT_MS (1 s) behind the transaction it was started in, while that transaction still runs. It never fires in production, or once that transaction has ended.
- **D8-2, durable status only.**
  - Host: once the note is committed, a failed list after the add uses the doc with the stored note merged in, and a failed world save is logged. Both answer success.
  - Main, on HOST_STOPPED:
    - `settleOp` first fences the op through the queue, so it is refused unless already applied, and only then answers.
    - If the op is applied, a failed get or list is logged and the answer is success: no world when none can be read back (the pane keeps what it shows), or the doc with the note merged in.
    - If the op is refused, or settleOp fails, main reports save-failed.
    - An op still fenced when settleOp's own write failed is written refused by the next transaction's begin on that file, so a late intent never lands after a failure was reported.
  - The op id is one per user action and is reused when main asks for its status again.
  - The fence is held in memory, keyed by notes file. It does not outlive main, which the host dies with.
- **D8-3, only visible notes count.**
  - Caps and copy room count only the notes shown under an id (capShown). A note the rename record hides takes no room, and an add, a rollback or a copy never evicts a hidden note to make room for a shown one.
  - The file keeps up to twice the cap (capStored).
  - Adoption opens the older key's file as a transaction in the queue, settling its pending entries first. It copies only the settled, shown claims, capped by what shows under the new key.
  - Adoption reads the older key quietly (52ea459d). A key another program holds through every try logs one line, when it is given up on (M5). Reading it through `begin` had logged every refused read, 9 lines over the back-off.
  - visible() reads `.moved` once per read.
- **Opus R7-7, accepted carry:** notes stay hidden until the next compile when a host dies mid-copy. This is documented at worldClient's annotate.

### Round 8 tests

- **Committed red in 1c3e26e2, all passing now:**
  - Codex R5's 4 probes, R5-1 to R5-4;
  - Opus R8 findings 1 to 6, named.
- **worldAnnotationsTx:** the four joined-semantics tests are rewritten for D8-1:
  - TX_ENDED after the end;
  - no wait on handed work;
  - a write already landing is waited for;
  - a nested transaction after its root ended;
  - a chained call when its turn comes.
- **worldClient:** an applied op with no world to read back, either none stored or a failed get, answers `{doc: null}` and logs once for each case.
- **worldAnnotationsR8 edges:**
  - the dev assertion in development and production;
  - no report once the transaction ended;
  - settleOp refused before the store is armed;
  - an unreadable older key kept for retry;
  - the five mutant-killing tests (018531b7);
  - a pending copy whose record cannot be read: the write rejects, the entry stays pending, and the next write that can read it takes the copy back (eb0ee67c);
  - an op settleOp fences while a nested transaction that outlived its root is still fencing the same file stays fenced and is written down (f99b3589). The mutant that drops the file's whole fence set fails it (`['op1']` instead of `['op1', 'op2']`).

### Round 8 gates

- **Mutants:** 91 on the R8 code (D8-1 to D8-3 plus the R6 and R7 carry-overs), each applied alone.
  - All 91 are killed.
  - Three patterns had drifted and were remade: 0 (the transaction arm check), 28 (settleOp's applied answer) and 29 (now "settleOp needs no lock").
  - 24 kills in the bailed first run came only from worldKeyStability's adoption back-off test. I took it for a timing flake, so I reran those 24 without bail, ignoring that test, and other tests killed 19 of them.
    - It was not a flake. It failed on every run at 1e6149f2, because of the extra logging fixed in 52ea459d (it expects one warning and got 9). Discounting it only made the count stricter.
  - The other 5 survived:
    - 46, the early ended check in onChain;
    - 50, ownerIn's folder check;
    - 53, listStrict's ended check for another key;
    - 54, listStrict on the chain;
    - 89, the rollback's capShown.
  - 018531b7 kills all 5.
- **Kill test** (annotationsKill.process, 200 seeds, 600 s limit):
  - Alone it passes: 171 s at eb0ee67c, against 264 s with R7's source (47b7b411) on the same laptop.
  - In both R8 full-suite runs it hit its 600 s limit, under heavier load than R7's run (1824 s for the suite, against 1144 s). At R7 it passed inside the full suite.
  - At f99b3589, alone under suite.lock: 1 passed in 211 s.
  - Of the 17 kill mutants (`mutants_r8.py --kill`: 10 to 13, 47, 55 to 61, 66 to 70), it kills 2: 10 and 11, begin's settling of what a crash left. The other 15 are owner, guard, end and fence mutants. The kill child writes with no handle and never calls settleOp, so it cannot reach them. The unit tests kill all 15 among the 91.
- **Typecheck and lint:** `npm run typecheck` passes. eslint on the changed files gives 0 errors and 1 warning, a pre-existing prefer-const at worldClient.test.ts:1670 from 3ddbe97d.
- **Changed lines against R7 47b7b411 (chgcov):** 100% in annotations.ts, worldClient.ts, worldHost.ts and WorldView.tsx. types/index.ts is a type-only change with no coverage data.
- **Full vitest with coverage under suite.lock:**
  - At 018531b7: src/main/world/** missed 100% on annotations.ts:493, readMovedOps' rethrow. That line predates R7, so chgcov does not count it, and R8's visible() no longer reaches it. eb0ee67c adds a test for it.
  - At 52ea459d (1824 s): 32739 passed, 37 failed in 18 files, 448 skipped. Coverage 98.81 / 98.23 / 98.14 / 99.17.
    - src/main/world/** missed 100% branches on annotations.ts:882, the fence's keep branch, which the suite had reached only by timing. f99b3589 adds a test for it.
    - worldAnnotationsR8 failed one test: the late-handle test's fixed 10 ms wait, which the loaded run outlasted. f99b3589 waits on the landing write instead.
    - worldKeyStability's back-off test passes there (it was red at 1e6149f2; see 52ea459d).
    - chgcov on this run's coverage: 0 gaps (annotations.ts 277, worldClient.ts 35, worldHost.ts 16 and WorldView.tsx 2 changed lines).
  - Each failed file rerun alone at f99b3589, one at a time with a 600 s limit:
    - Pass: worldAnnotationsR8 26, worldKeyStability 34, worldScenarios 14, worldGitLogin 27, codeIngest 27, gitHookE2E 19, debUpdateRunner 13 (4 skipped), endpointActivityGuard 8, headroomClaimsGuard 24, mainIpcMemory 375, memoryPrimerHook 37, stdioAdapterDegraded 5, consoleListHelper 14, conductorLaunch.win 18.
    - Still fail alone: gitSafetyHarness, 1 test (on the known load-only list).
    - Environment, not code: accountsChooserE2eMock (10 gitbash tests), accountsRealCli (1) and realPtyLoad (1). FLAKES found these Git Bash failures are "too many consoles in use, max 128" on this laptop.
    - The branch changes no account, git, PTY or memory code: its src diff is world files, plus index.ts and preload wiring for them.

### Round 8 soaks (the 4 DSN specs, copies [1, 2])

At 52ea459d (the last src change; f99b3589 adds only a unit test), all success:
- ubuntu-24.04: 46235140165;
- windows-latest: 46235142839;
- macos-latest: 46235146358.

Earlier, at 1e6149f2:
- ubuntu-24.04: 46219822344, success. 66 passed, 0 failed, 0 flaky, 0 retries.
- windows-latest: 46219824689, success. 64 passed, 2 skipped (world-ask.spec.ts:401, skipped on win32 by design), 0 failed, 0 flaky, 0 retries.
- macos-latest: 46219826871, success. 66 passed, 0 failed, 0 flaky, 0 retries.

## Gates

- Typecheck node, web and test: pass.
- `npm run lint`: 0 errors (445 warnings, as on main).
- Targeted vitest with coverage on the changed renderer files (WorldView.tsx, RemoveDistrictConfirm.tsx, useWorldAsk.ts, WorldAsk.tsx, cards.ts) over tests/renderer/world: 1452 passed, 100% lines and 100% branches. The main and shared changes (designer.ts, designPatch.ts, ipc.ts, worldHost.ts and the others) were each brought to 100% in their own pairs.
- Full vitest with coverage under suite.lock (at 5235dc97): 32694 passed, 39 failed in 12 files; coverage 99.34 statements / 98.7 branches / 99.02 functions / 99.67 lines, above the 97/96/95/96 gate. Every failed file rerun alone: worldHost, worldGitLogin, worldGitTree.process, headroomClaimsGuard, memoryPrimerHook, gitHookE2E, codeIngest pass. worldGitHttps (2), gitSafetyHarness (2), accountsChooserE2eMock (1) still fail alone while the laptop is loaded; they are on the brief's known load-only list. debUpdateRunner and worldScenarios (timeouts, not on the list) each failed alone once; at base 68345c52 they pass, and on the rebased head they pass alone (debUpdateRunner 13 passed, worldScenarios 14 passed), as on origin/main. The branch touches neither the .deb runner nor source discovery, so these are load timeouts.
- After the rebase (f5852698): typecheck passes, the 15 changed test files pass (1066 tests).
- At 0853eedc (world_propose ruling): designer.ts and worldGatewayTransport.ts at 100% statements, branches, functions and lines (441/441, 281/281, 72/72, 354/354) from worldDesigner and worldGatewayTransport tests (106 passed). `npm run typecheck` passes. `npm run lint`: 0 errors (445 warnings, pre-existing). The focused world suites (tests/electron/world*, tests/renderer/world, 126 files): 3590 passed, 6 failed in worldGitLogin, worldGitTree.process, worldHost and worldScenarios, all git-process timeouts under load (13 to 60 s); each passes alone (27, 2, 123, 14), as does worldGitHttps (6 passed, 3 skipped).
- **Round 1, at 80641073:**
  - `npm run typecheck` passes.
  - eslint on every changed file: 0 errors. The 3 warnings are in preload/index.ts and worldIpc.test.ts and are the same on the base.
  - Focused world suites (tests/electron/world*, preload, tests/renderer/world; 128 files): 3892 passed, 0 failed.
  - Full vitest with coverage under suite.lock (991 s): 32858 passed, 10 failed in 6 files. Coverage is 99.35 / 98.71 / 99.04 / 99.67. Every file the branch changed is at 100% statements, branches, functions and lines: annotations, designer, ipc, worldGatewayTransport, worldHost, worldStore, designPatch, WorldView, WorldAsk and useWorldAsk. preload/index.ts keeps its existing gaps at lines 26–48, 172–173 and 269; the changed line is covered.
  - None of the 6 failed files is touched by the branch. Rerun alone: codeIngest 27 passed, gitHookE2E 19 passed, gitSafetyHarness 32 passed and 1 skipped, secureFile.integration 11 passed, worldGitLogin 27 passed, worldScenarios 14 passed. These were failures under load (git subprocess and timing tests in the full parallel run).
- Local e2e could not run on this laptop. The main checkout's node_modules (junctioned here) has no `@tailwindcss/postcss`, so `electron-vite build` fails, and npm install is not allowed here. The soaks below are the e2e check.

## Soaks

Specs: e2e/lumopolis-sources.spec.ts (with the new 4b D3 and 4c WP3 steps), e2e/world-ask.spec.ts, e2e/world-view.spec.ts, e2e/world-export.spec.ts. Copies [1, 2].

At **f7035146** (Round 4 fixes, on main 5b30f0ff). **macOS is NOT a pass yet: there is a flaky test in both runs, and the rerun does not count as the gate. Awaiting the coordinator's ruling.**

- ubuntu-24.04: 46160085699, success, 0 failed, 0 retries, 0 flaky.
- windows-latest: 46160090050, success, 0 failed, 0 retries, 0 flaky (1 platform skip per copy).
- macos-latest, first run, **46160092990**: success with **1 flaky**.
  - Job e2e (3, 2). The failing test is e2e/world-view.spec.ts:249, "5. typing stays quick while a project compiles (p95 keystroke echo < 50 ms)". It fails at the `toBeLessThan(P95_BUDGET_MS)` check, line 641.
  - Error: "p95 keystroke echo over budget: samples=63 (of 78 keys, 10 warm-up) over 4 compiles [2495 ms/21 keys, 1459 ms/19 keys, 972 ms/10 keys, 1175 ms/13 keys], p50=17.9 ms p95=50.9 ms max=62.3 ms; no compile running: n=15 p50=10.3 ms max=29.2 ms".
  - Stage breakdown: page to main p95 8 ms, main to shell p95 6 ms, main to the page's screen p50 15 / p95 45 ms. There were 9 long frames (longest 431 ms) with no scripts in them. Main's timer lateness was p95 8 ms. The whole machine was at 298% of 300% CPU.
  - The retry passed at p95 22.7 ms.
  - Cause: the existing TYPEFLAKE flake on main (typeflake-report.md; progress.md:847/855/857). It was also seen on A2.1's soak 45966909209 and on this branch's own 5235dc97 soak 46115542358 (p95 52.7). DSN changes nothing on the echo path (pty, main to renderer, xterm). The follow-up is the open TYPEFLAKE hunt.
- macos-latest rerun **46160915278**: success, but also **1 flaky**, and it is a different test.
  - Job e2e (1, 2), artifact soak-macos-latest-shard1-copy2. The failing test is e2e/lumopolis-sources.spec.ts:286, "4. Build it opens the agent in the folder and the folder world matches the plan as code arrives".
  - Error at line 298, `await expect(dialog).toHaveCount(0)`, right after the Build it click: `Locator: getByRole('dialog', { name: 'Build it' }) Expected: 0 Received: 1 Timeout: 5000ms`. The test failed at 6.3 s (normal runs take 17–19 s).
  - The failure snapshot shows the dialog gone, Claude Code in the termpolis-world-build-* folder and the pane on that world. Build it finished, but after more than 5 s.
  - The retry closed the dialog 177 ms after the click (trace of retry #1). Playwright keeps a trace only from the first retry, so there is no trace of the failing attempt.
  - What the click waits for: BuildItDialog calls `worldBuildIt`, and the dialog closes in `openWorld` (`setBuilding(false)`) once main answers. Main's `world:build-it` runs forbiddenFolderReal (realpath), knownFolder (registry.list), registry.get, isFolderEmpty, registry.upsert (sources.ts, its own serial chain) and `watch(root)`.
  - None of that path is touched by DSN: there is no diff in sources.ts, storeFiles.ts, the build-it handler or BuildItDialog. The WorldView diff (the D3 question, read-only marking) is not on the click-to-close path. Tests 1–4 of the spec and their mock replies are unchanged; the branch adds steps only after line 349, and the mock changes only for "remove Shop".
  - Seen before? No. It does not appear in the 47 earlier soak logs scanned (including this branch's soaks at 80641073, 198c2fa2, ca5e7d69 and the first f7035146 runs, 3 OSes each) or in the 8 latest main Tests runs (46137216108 to 45878682866).
  - Ruling ("DSN R4 macOS soak", signoff-decisions.md): neither flake blocks DSN; each gets its own package, and one fresh macOS soak is the gate.
  - **Gate soak: macos-latest 46162424758** at f7035146 (checkout ref confirmed): success, 66 passed (shard 1: 17 + 17, shard 3: 16 + 16; shards 2 and 4 hold none of the 4 specs), **0 failed, 0 flaky, 0 retries**.
  - Classification: a new, first-seen test flake (a stall of over 5 s on the macOS runner on a path DSN does not change). Not infrastructure, since all setup steps passed and tests ran. It is not proven to be outside the branch, because the failing attempt left no trace. Proposed follow-up: a BUILDFLAKE hunt (time the build-it IPC in main and keep a trace of the first attempt).

At **ca5e7d69** (current head, Round 3 fixes, on main 5b30f0ff):

- ubuntu-24.04: 46145670641, success, 0 failed, 0 retries, 0 flaky.
- windows-latest: 46145674311, success, 0 failed, 0 retries, 0 flaky (1 platform skip per copy, as before).
- macos-latest: 46145677561, success, 0 failed, 0 retries, 0 flaky.

At 198c2fa2 (Round 2 fixes, on main d0610c66):

- ubuntu-24.04: 46136738530, success, 0 failed, 0 retries, 0 flaky.
- windows-latest: 46136743192, success, 0 failed, 0 retries, 0 flaky (1 platform skip per copy, as at 80641073).
- macos-latest: 46136746692, success, 0 failed, 0 retries, 0 flaky.

At 80641073 (Round 1 fixes):

- ubuntu-24.04: 46132822417, success, 0 failed, 0 retries, 0 flaky.
- windows-latest: 46132828619, success, 0 failed, 0 retries, 0 flaky.
- macos-latest: 46132837041, success, 0 failed, 0 retries, 0 flaky.

At 0853eedc (world_propose ruling):

- ubuntu-24.04: 46125160543, success, 0 failed, 0 retries, 0 flaky.
- windows-latest: 46125180391, success, 0 failed, 0 retries, 0 flaky.
- macos-latest: 46125190480, success, 0 failed, 0 retries, 0 flaky.

Earlier, at 5235dc97 (before the rebase and the world_propose fix):

- ubuntu-24.04: 46115514744, success, 0 failed, 0 flaky, 4b and 4c passed in both copies.
- windows-latest: 46115525334, success, 0 failed, 0 flaky, 4b and 4c ok in both copies.
- macos-latest: 46115542358 had 1 flaky: world-view step 5, the typing-latency budget (p95 52.7 ms against 50 ms), not a DSN change. Rerun 46116485867: success, 0 failed, 0 retries, 0 flaky.
- The soaks ran on 5235dc97. The rebase onto 572f6c2c only adds main's own commits, so nothing in the DSN diff changed.

## New user-facing strings (all approved as written, 2026-11-28)

- D3 question: "Remove {name} and its {n} buildings? This can't be undone." Singular "its 1 building". Two districts: "Remove A and its 3 buildings, and B and its 1 building? This can't be undone." Three: "Remove A and its 3 buildings, B and its 2 buildings, and C and its 1 building? This can't be undone."
- D3 buttons: "Cancel", "Remove".
- D3 after a no: "Lumopolis left the design as it was."
- D2: "The design changed after your agent read it, so Lumopolis didn't make this change. Try again."
- world_propose refusal (text from the ruling): "Removing a district that has buildings needs the person's OK, so Lumopolis didn't make this change. Ask them to make it in the Change the design box."
- DESIGN_CHANGED's "PENDING SIGN-OFF" note in designer.ts is now marked approved. The D3 strings carried no pending note.
- B7 (signed off, now wired to main's refusals): "This world was saved by a newer Termpolis, so this version shows a copy and leaves the saved one as it is. Update Termpolis to save changes to it."
