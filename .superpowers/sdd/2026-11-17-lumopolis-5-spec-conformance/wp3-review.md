# WP3 review: store and registry resilience (9dc50530..821d563e, t6/wp3)

Reviewer: task reviewer, read-only on `C:\Users\DavidEngelhart\repos\termpolis-wp3`. Inputs: edge-matrix rows M06, C12, C13, C14, F18, F21 and F22; E5 (codex-review-export.md); F-R11's worldStore part (codex-review-firstrun-verified.md); wp3-report.md; wp3-review-pkg.txt.

## What I ran

All runs used `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER` with Git's cmd folder at the front of PATH.

- `npx vitest run` on worldStore, worldStoreFiles, worldSources, worldValidate, worldNotes and cards, with coverage scoped to the 7 changed source files: **6 files, 161 tests passed. Statements 862/862, branches 636/636, functions 185/185, lines 642/642, all 100%.**
- `npx vitest run` on worldHostImports, worldHost, worldDesigner and worldAnnotations: **4 files, 162 tests passed.** The import guard does a BFS over worldHost's graph, and that graph includes storeFiles.
- Constraint greps on the changed files:
  - no `*Sync` names in main;
  - no `electron` import in storeFiles or worldStore;
  - no `.at(`, `findLast` or `replaceAll` in validate, safeColor, worldNotes or cards;
  - `Object.fromEntries` is ES2019, which is fine.
- I found no process enumeration and no credential-store or token-file reads.

## Spec compliance

| Row | Spec (expected) | Verdict | Evidence / caveat |
|---|---|---|---|
| M06 | One malformed `sources.json` entry: that entry dropped, the rest kept | **Met** | `sources.ts` load checks entries one at a time. A bad entry is left out of the list but kept verbatim in `unread`, and every save writes it back until its key is upserted or removed. Every `save` follows a `load` inside the same `serial` op, so `unread` is never stale. Only a file that isn't a JSON list moves aside. |
| C12 | Older schema: migrated, keeping positions and notes | **Met (n/a today)** | `migrateWorld` and `WORLD_MIGRATIONS` (empty) are in place. With no migration path the doc is rejected as before. The migration test proves that positions carry through a step. |
| C13 | Newer world: kept untouched, and an older copy compiled | **Met** | Load never moves the file and save never writes it. The compile is kept in an in-memory shadow, and the stage cache is skipped. I checked save, recompile, relayout, the labelling follow-up, annotate, saveStages and the label cache: none writes the newer world file. Known costs: the compile is lost at restart (accepted), and the notice is a placeholder (ruling). See Minor 1 and Minor 6. |
| C14 | Valid JSON with one bad claim: that item dropped, the rest kept | **Met in the loaded view, with a data-loss gap** | Lenient validation drops one claim, tour step or tour and leaves the file as it is. The spec says "dropped" but not that the stored copy may be destroyed. No backup is made, though, so the next save erases the item for good. Before WP3 it survived in `.bad`. See Important 1. |
| F18 | Locked world file on load: a retry, or a plain message | **Met** | `retryLocked` retries EPERM, EACCES and EBUSY 5 times (100 to 400 ms, about 1 s), then throws `WorldReadError`. Any other code is thrown at once. The "plain message" half works only as far as the UI can recognise it. See Important 2. |
| F21 | A second corruption must not overwrite the first `.bad`; earlier backups kept | **Met (bounded)** | Backups get a timestamp and a `-n` suffix, and the 5 newest are kept. Caveats: Minor 2, Minor 3, Minor 4. |
| F22 | Label cache bounded or pruned | **Met** | Entries unused for 90 days go, then the least recently used beyond 20,000, then `.tmp` files older than a day. Pruning runs once per store, in the background, never rejects and holds no lock. A live entry can only be lost in a narrow window, and that costs one model call. Two prunes at once (for example, after a host re-`init`) are harmless because they use `rm({force:true})`. |
| E5 | A cargo swatch must not accept extra CSS | **Met** | `validate.ts` turns any colour that isn't hex grey, without changing the caller's map. `cards.ts:66` writes only `safeColor(c.color)` at the sink. Other colour sinks are React style objects or `controls.ts`, which already uses its own `safeColor`. Moving `controls.ts` onto the shared module is deferred by ruling. |
| F-R11 (worldStore) | Wrap read errors; fixed string to the user, raw error to the log | **Met** | `WorldReadError` carries the fixed message and no path. Its `name` and `code` are fixed. The raw error and the file name go only to `log`. The test asserts no dir, no file name and no `E…` code. Write errors are still raw, which is outside the brief (report concern 12). |

## Findings

### Critical

None in WP3's diff.

### Important

**I1. C14: an item dropped at load is erased from disk by the next save, and no backup is ever made.**
- Where: `src/main/world/worldStore.ts:172-177` (`checked`) and `:204-205` (load returns the lenient doc), together with `src/main/world/designer.ts:228-233` (`mutate`: `open` → patch → `save`).
- Trigger:
  1. A stored world has one invalid claim, tour step or tour. Load drops it and leaves the file alone, which is correct.
  2. Any later save writes the lenient doc over the file. That save can be a designer patch, an annotate, or a recompile.
- Effect:
  - **Design worlds:** the item is gone for good. A design's claims and tours are written by the designer agent, and no compile regenerates them.
  - **Project worlds:** tours are rebuilt by `buildTours`, but an untouched building keeps its previous (dropped) claims until its files change (`compile.ts:639`).
  - Before WP3 the whole file went to `.bad`, so the bad item could still be recovered. Now nothing on disk holds it. The spec says "that item dropped" but not "destroyed"; dropping is sanctioned only in what this version shows.
  - The bad item is often not junk: it may be a newer build's claim kind written without a version bump.
- Fix: when `checked` reports `dropped`, copy (not move) the file into the same rotation, for example a `copyAside` beside `moveAside`, before returning. Do it once per file per store instance (a `Set` of names), so repeated loads don't rotate out older backups. Add a test that loads with a drop, saves, and finds the bad item in a `.bad`.

**I2. F-R11: `WorldReadError.code` never reaches the main process, so a UI mapping that matches on `code` cannot fire for project worlds.**
- Where:
  - `src/main/world/worldHost.ts:150-152`: `serializeError` keeps only `message` and `name`;
  - `src/main/world/worldClient.ts:103-107`: `toError` rebuilds a plain `Error`.
  - Report concern 11 says the UI "can match on `WorldReadError` (`code` `WORLD_READ_FAILED`)".
- Trigger: a project world's load fails in the world host utility process.
- Effect:
  - Main gets `Error{name:'WorldReadError', message: WORLD_READ_FAILED}` with no `code`. The controller's ruling routes the UI mapping as "matching on `code`", and that mapping will silently miss.
  - Design worlds load in main (`index.ts:2726`), where `code` does survive. The two paths behave differently.
  - The fixed message still has no path, so nothing leaks. But a UI that wraps it ("Re-layout failed: …", or Electron's "Error invoking remote method …") will still show internals.
- Fix: either carry an optional `code` in `SerializedError` and `toError` (worldHost/worldClient belong to WP4a, so route it), or tell the UI/WP-SRC work to match on `name === 'WorldReadError'` or on the exact message. Pick one before UI starts. WP3's report should be corrected either way.

### Minor

**M1. `isNewerOnDisk` fails open.** (`worldStore.ts:157-166`; the test at `tests/electron/worldStore.test.ts:417` pins it.)
- Trigger: a save for a name this store hasn't loaded, whose read fails for any reason other than ENOENT. One example is a lock that outlasts the 5 tries.
- Effect: the function returns `false`, so `save` writes. If the file was a newer world, it is overwritten as soon as the rename's own retries succeed. No caller reaches this today: compile, the watcher, annotate and the designer patch all load first. But the store's own contract ("never written over") relies on its callers.
- Fix: on a read error other than ENOENT, throw, or treat the file as newer, and pin that instead.

**M2. `moveAside`'s rename is not retried.** (`storeFiles.ts:56`)
- Trigger: a broken file that Defender is holding, which is likely right after it was written.
- Effect: the rename fails and the file stays where it is. Load reads it as absent, so the recompile's `save` (whose rename *is* retried) writes over it. The broken copy is lost with no backup. That copy can be the only holder of positions, for example a world with one bad building.
- Fix: `await retryLocked(() => rename(file, target), sleep)`, passing `sleep` in `BackupDeps`.

**M3. The legacy fixed `.bad` is pruned once 5 newer backups exist.** (`storeFiles.ts:39`, `:79`)
- Effect: before WP3, `sources.json.bad` could hold a person's whole recents list (the old M06 behaviour), and `<world>.json.bad` could hold a newer world (the old C13 behaviour) or a world with one bad claim. This build can now read all of those. Pruning them destroys data that the old bug had displaced, and it happens on the 5th later corruption ("repeated corruption").
- Fix: leave the legacy `<file>.bad` out of pruning. Optionally, try reading it once as a recovery source.

**M4. Pruning sorts by the name's timestamp, so the backup just made can be deleted.** (`storeFiles.ts:52`, `:72-80`)
- Trigger: the clock goes backwards, for example after an NTP correction.
- Effect: the new backup sorts oldest and is removed at once when 5 newer-stamped ones exist.
- Fix: never prune `target`.

**M5. The free-name probe races.** (`storeFiles.ts:55-56`)
- Trigger: two processes (main's design store and the host's store) move aside in the same millisecond. `stat` finds the target free in both, and Windows `rename` replaces an existing target.
- Effect: one backup is overwritten. This needs two different broken contents within one millisecond; with one broken file, the second rename gets ENOENT and nothing is lost.
- Fix: claim the name with `open(target, 'wx')`, or `link` then `unlink`.

**M6. Annotate over a newer world rewrites that world's annotation file in v1's shape.** (`annotations.ts:254-257`, through `cleanFile` at `:58`)
- Effect: the world file stays untouched, but claims in a format a newer build added (new fields, new evidence kinds) are stripped from the annotation file. This only matters if the newer build changes that format.
- Fix: route it to the annotations owner. Optionally refuse annotate when `newerOnDisk` is set, or keep unknown entries verbatim (as M06 does).

**M7. `savedByNewer` doesn't reach the designer's returned doc.** (`annotations.ts:310`)
- Cause: for `design:` keys, `withAnnotations.save` passes a merged *copy* to `store.save`, so `doc.savedByNewer = true` (`worldStore.ts:218-219`) marks the copy, not the designer's `out`.
- Effect: the pane note is missing after a designer save over a newer design, until the next load.
- Fix: propagate the mark in `withAnnotations.save`, or have the designer reload.

**M8. The placeholder note is wrong for its case.** (`worldNotes.ts:17`)
- It says "couldn't read … Try again" while the world *is* shown.
- `isFilesNotice` now also matches export's identical `READ_FAILED` text.
- Both were accepted by ruling. Listed so it can't ship.

**M9. The registry read still throws raw.** (`sources.ts:130`)
- After the retries, `list()` rejects with the raw fs error, including its code and full path. The pane gets it through ipc.
- This is outside the F-R11 worldStore brief and belongs to the F-R12 and UI work. Listed so it's tracked.

**M10. A comment in `validate.ts` is wrong.** (`validate.ts:438`)
- The comment says "The caller's doc is never changed: a copy is returned."
- In lenient mode, `eachItem` splices the claim, step and tour arrays in place, and `fillClaims` and `fillNameState` already mutated the doc.
- Harmless for the store, which passes a freshly parsed doc. Fix the comment, or document that lenient mode mutates.

### Outside the diff (pre-existing; route, not counted against WP3)

**X1 (Critical, pre-existing): a locked or corrupt annotation file makes the next annotate wipe every annotation a person made on that world.**
- Where: `src/main/world/annotations.ts:232-243`. `read` returns `{}` on *any* `readFile` error (EBUSY, EPERM, EACCES) and on a parse error. Then `add` (`:254-257`) writes `{[itemId]: [new]}` over the file.
- Effect: the brief's main risk, triggered by a lock. There is no retry and no `.bad`.
- Fix:
  - in `add`, rethrow read errors other than ENOENT, wrapped in `retryLocked`;
  - move a file that doesn't parse aside, with `moveAside`, before starting fresh.
- Owner: the annotations work (8089f7ec lineage).

## Test quality

- Real fs: temp dirs, real renames and real `utimes`. Error codes are injected only through the store's own `readFile` and `rename` seams.
- Assertions check bytes on disk, directory listings, exact wait schedules and exact log lines. They also check negatives: no private text in the logs, and no path or code in the error.
- The two tests that pinned the old lossy behaviour were rewritten, not deleted.
- The current-format fixtures (a full world with every optional field, a pre-claims world, the registry) guard against regressions on real stored data.
- No test only checks a mock.
- One test pins the fail-open behaviour in M1. Change it when M1 is fixed.

## New user-facing strings (David's sign-off needed)

1. `WORLD_READ_FAILED` (`worldStore.ts`), shown by the pane or "Re-layout failed": **"Lumopolis couldn't read this world's saved map. Try again in a moment."** This is the proposed F-R11 wording (codex-review-firstrun-verified.md, in the "Proposed user-facing strings (all need David's sign-off)" list). Not yet signed off.
2. `SAVED_BY_NEWER` (`worldNotes.ts`), the pane files note: placeholder **"Lumopolis couldn't read that world. Try again."** (reuses export's `READ_FAILED`). Proposed replacement: **"This world was saved by a newer Termpolis, so this version shows a copy and leaves the saved one as it is."**

Log-only lines (not user-facing): `[world store] the stored world <file> could not be read: <raw>`, `[world store] a stored world loaded without its bad items: …`, `[world sources] entries this version cannot read were left out of the list: …`.

## Verdict

**Spec compliance: PASS with caveats.** All 9 rows are met. C14 needs I1, so the dropped item survives in a backup.

**Task quality: APPROVE WITH FIXES.**
- WP3's own findings: 0 Critical, 2 Important (I1, I2), 10 Minor.
- Outside the diff: 1 pre-existing Critical (X1, annotations), to route.
- Before merge: fix I1, and settle I2 with the UI/WP4a owners. M1 to M4 are cheap and in WP3's files; fix them in the same round.
