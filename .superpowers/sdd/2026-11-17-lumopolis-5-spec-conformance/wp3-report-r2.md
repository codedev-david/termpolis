# WP3: store and registry resilience — report

Branch `t6/wp3` (worktree `C:\Users\DavidEngelhart\repos\termpolis-wp3`), cut from main at 9dc50530. Not pushed.

## Commits (on `t6/wp3`)

| Hash | What |
|---|---|
| `24a49979` | WP3 store and registry resilience (M06, C12, C13, C14, F18, F21, F22): 11 files |
| `da2c06ee` | E5: cargo/process colours limited to hex, at validation and at the swatch: 5 files |
| `821d563e` | F-R11: a stored world that cannot be read throws a fixed, path-free `WorldReadError`; the raw error is logged: 2 files |

The first two were split from one working tree: commit 1 was staged with the E5 hunks taken out of `validate.ts` and `worldValidate.test.ts`, and that staged tree was checked on its own (tsc node and web clean, 6 files / 155 tests passed) before committing.

## Changes, by file

| File | Change |
|---|---|
| `src/main/world/storeFiles.ts` (new) | Helpers shared by the world store and the registry. `retryLocked(op, sleep)` runs a read or rename again while it fails with EPERM, EACCES or EBUSY: 5 attempts, waits of 100/200/300/400 ms (about a second), the same schedule as `renameWithRetry` from 8089f7ec; any other error is thrown at once. `moveAside(file, {now, rename})` renames a broken file to `<file>.<ISO stamp>.bad` (`-1`, `-2` … when one already exists in the same millisecond), then keeps only the 5 newest backups of that file (`BAD_KEEP`); the old fixed `<file>.bad` counts as the oldest. Best effort: a failed rename leaves the file where it was. No Electron imports (world host process). |
| `src/main/world/worldStore.ts` | Load reads through `retryLocked` (F18) and validates with `dropBadItems` (C14), logging only kind and index. An older version goes through `migrateWorld` first (C12). A newer version (C13) is never moved aside or written: load shows what v1 can read of it, marked `savedByNewer`; save keeps the compiled doc in an in-memory shadow (marked `savedByNewer`, also on the caller's doc so the compile reply carries it) and the stage cache is not written for that key. A file that still fails goes to `moveAside` (F21). The atomic write's rename now retries too. `savedByNewer` is stripped before any write. Label cache (F22): a hit older than a day refreshes the entry's mtime; the first `set` of a store starts one background `pruneLabelCache` that removes `.txt` entries unused for 90 days, then the least recently used past 20,000, and `.tmp` files older than a day. New optional deps: `sleep`, `now`, `readFile`, `rename`, `log`. |
| `src/main/world/sources.ts` | Entries are checked one by one (M06): a bad entry is left out of the list, logged by its place only (`#1, #2`, once per distinct set), and kept verbatim in the file through every save until its key is upserted or removed. Only a file that is not a JSON list moves aside, now to a timestamped `.bad` (F21). The read retries like the world file (F18). The local `sleepMs` moved to storeFiles. |
| `src/shared/world/validate.ts` | `WORLD_VERSION`, `WORLD_MIGRATIONS` (empty), `migrateWorld`, `isNewerWorld`. `validateWorld(doc, { dropBadItems })`: in lenient mode a claim, tour step or tour with an error is removed and listed in `dropped` (`{kind, index}`); a tour emptied by drops goes too, a dropped tour releases its id. Strict mode (every other caller) is unchanged, and the result has no `dropped` field when nothing was dropped. `savedByNewer` is kept only as `true`. |
| `src/shared/world/safeColor.ts` (new) | E5: `isSafeColor`, `safeColor`, `FALLBACK_COLOR` (`#94a3b8`). The allowlist is the exported legend's (`src/world-export/controls.ts` `safeColor`): `#` plus 3 to 8 hex digits, nothing else. |
| `src/shared/world/validate.ts` (E5) | A cargo or process colour that is a string but not on the allowlist is replaced with the grey in the returned doc rather than failing the world; the caller's doc is never changed (only the map with a bad colour is copied, its good entries kept by reference). A non-string colour still fails as before. Applies to every caller (strict and lenient). |
| `src/renderer/src/world/engine/cards.ts` | E5 sink: the cargo swatch writes `safeColor(c.color)` into its style attribute instead of `esc(c.color)`, so a doc that skipped validation still cannot add CSS. |
| `src/shared/world/types.ts` | `WorldDoc.savedByNewer?: boolean` (never stored). |
| `src/renderer/src/components/World/worldNotes.ts` | `savedByNewerNotice()`; `filesNotice` puts it first when `doc.savedByNewer`; `isFilesNotice` recognises it. Uses a placeholder string (see Wording). |
| `src/main/world/worldStore.ts` (F-R11) | `WORLD_READ_FAILED` and `WorldReadError` (`name` `WorldReadError`, `code` `WORLD_READ_FAILED`). When `load` fails to read an existing world (anything but ENOENT, including a lock that outlasts the retries), it logs `[world store] the stored world <file name> could not be read: <raw error>` and throws `WorldReadError`, whose message has no path and no error code. The file stays where it is. |
| Tests | `tests/renderer/world/cards.test.ts` (E5 swatch test; the old "…and an external tag" test split in two); `tests/electron/worldStoreFiles.test.ts` (new); `tests/electron/worldStore.test.ts`, `tests/electron/worldSources.test.ts`, `tests/shared/worldValidate.test.ts`, `tests/renderer/world/worldNotes.test.ts` extended; the two tests that pinned the old lossy behaviour (fixed `.bad`, whole registry wiped) were rewritten. |

## Scenario rows

| Row | Before | Now | Proof |
|---|---|---|---|
| M06 one malformed entry in sources.json | whole registry renamed to `.bad`, every recent world gone | that entry left out, the rest listed; the entry stays in the file untouched; place-only log | worldSources: "one malformed entry is left out…", "logs the places…", "an entry this version cannot read stays in the file…" |
| C12 older schema version | n/a (only v1 exists) | hook in place: `migrateWorld` walks `WORLD_MIGRATIONS` one step at a time; with no path the doc is rejected as before | worldValidate: "migrateWorld walks an older doc up…keeps its positions"; worldStore: "an older version with no migration still fails as before" |
| C13 world written by a newer app | renamed to `.bad` | read-only: never moved, never written; shown marked savedByNewer; a compile is kept in memory | worldStore: describe "a world written by a newer Termpolis (C13)" (7 tests) |
| C14 one bad claim | whole world rejected, full recompile | that claim / tour step / tour dropped, the rest exactly as stored, file left in place | worldStore: "a stored world with one bad claim…(C14)"; worldValidate: describe "dropBadItems" |
| F18 world file locked on load | non-ENOENT errors rethrown raw | EBUSY/EACCES/EPERM retried 4 times (100–400 ms); after that the plain F-R11 error (raw error in the log) | worldStore, worldSources, worldStoreFiles retry tests |
| F21 second corruption overwrites first `.bad` | fixed name | timestamped names, 5 newest kept, legacy `.bad` kept until it is the oldest of six | worldStore "corrupt file…(F21)", "keeps only the five newest…"; worldSources F21 test; worldStoreFiles |
| F22 label cache grows for months | no eviction | 90-day age limit + 20,000-entry LRU cap + stale temp cleanup, once per run in the background; hits refresh recency | worldStore "pruneLabelCache" describe, "first write…prunes…(F22)", "a hit older than a day…" |
| F-R11 raw fs error reaches the pane | `load` rethrew the fs error with its code and full path (e.g. `EBUSY: … C:\…\world\x.json`) | `WorldReadError` with the fixed message; raw error plus world file name to the log only | worldStore "a read error other than a missing file is not swallowed: … (F-R11)" (instance, name, code, message, no dir / file name / `E…` code in it, one log line with the raw `Error: E…`, file left in place); "a file locked on every try…" now expects the fixed message |
| E5 cargo swatch accepts extra CSS (`"red;display:none"`) | **verified real**: `checkStr` accepted any string and `cards.ts` put it into `style="background:…"` through HTML escaping only, which leaves `;` alone, so the swatch took extra declarations (in the app card and in the exported page's card) | non-hex colour becomes `#94a3b8` in validation (whole world still loads) and again at the swatch | worldValidate describe "cargo and process colours (E5…)" (4 tests); cards "a cargo colour that is not a plain hex colour never reaches the swatch style (E5)" |

Old data: current-format fixtures load unchanged — a full v1 world with every optional field (no log, no move), a v1 world saved before claims/name states, a registry with project/folder+linkedDesign/git+ref+login/design+linkedRoot entries (byte-identical after a no-op remove), and label cache files named as today.

## Rulings

- Ruling: lenient validation is opt-in (`dropBadItems`), used only by the world store's load — why: designer, IPC and agent paths must keep rejecting bad input loudly; only data already on disk deserves rescue — cost if wrong: a stored world from another path that should be rescued is still rejected (no worse than today).
- Ruling: the unit dropped is a whole claim (even when only one evidence item is bad), a tour step, or a tour; a tour emptied by drops goes too, a tour stored with zero steps stays — why: evidence-less claims are invalid, and a tour with no steps left is useless while one stored empty is what the author saved — cost if wrong: a claim with one bad evidence item loses its good evidence too.
- Ruling: anything else invalid (buildings, edges, districts, layout, top-level fields) still fails the whole doc and moves it aside — why: those are structural; dropping a building leaves dangling edges and positions — cost if wrong: a world with one bad building still needs a full recompile (as today).
- Ruling: a newer world is shown as what v1 can read of it (version forced to 1, then lenient validation); if that fails it reads as absent but stays on disk — why: controller ruling "read-only, never moved or overwritten" — cost if wrong: the person sees a partial view of a newer world, labelled by the note.
- Ruling: what this version compiles over a newer world lives in memory only (lost at restart) — why: writing it anywhere on disk would either overwrite the newer file or invent a second file format the newer app does not know — cost if wrong: each restart recompiles that project once.
- Ruling: `save` marks the caller's doc `savedByNewer = true` — why: the compile reply must carry the mark so the pane shows the note, and worldHost/compile belong to WP4a — cost if wrong: a caller that reuses the doc object after save sees the extra flag (it is stripped before any write).
- Ruling: retry codes are EPERM, EACCES and EBUSY, 5 attempts — why: matches `renameWithRetry` and the annotation store's retry (8089f7ec) — cost if wrong: a genuinely permission-denied file costs about a second before the same error as today.
- Ruling: the retry also covers the world store's atomic-write rename and the stage cache read — why: same Windows lock, same helper; the old world-store write had no retry — cost if wrong: a refused save takes about a second longer to fail.
- Ruling: keep 5 backups per file; the legacy fixed `.bad` is the oldest and is pruned once 5 newer exist — why: bounded disk, keeps recent history — cost if wrong: a sixth-oldest corrupt copy is lost.
- Ruling: label cache limits 90 days / 20,000 entries / temp files after 1 day, pruned once per store lifetime after the first `set`, recency kept by mtime refreshed on a hit older than a day — why: bounded without a write per hit or a sweep per call — cost if wrong: an evicted entry costs one repeat model call.
- Ruling (E5): a non-hex cargo/process colour is replaced with the legend's grey `#94a3b8`, not dropped and not an error; non-string colours still fail — why: coordinator asked to drop or replace rather than fail the world, and replacing keeps every cargo/process entry the scene, legend and cards look up; every colour the compiler and designPatch write is a palette hex, so no real world changes — cost if wrong: a hand-edited world with a named colour (`red`) shows grey instead.
- Ruling (E5): the allowlist lives in a new shared `safeColor.ts`, and `controls.ts` keeps its own copy for now — why: `src/world-export/controls.ts` is in the export agent's area (E4/E6/E7 on t11/exp); a one-line switch to the shared helper can follow after both merge — cost if wrong: two copies of one regex could drift.
- Ruling (E5): the swatch sink in `cards.ts` is guarded too, not only the validator — why: `planOverlay`, `designPatch` and `worldHost.planArg` check `validateWorld(x).ok` but keep their own object, so the copy with grey colours does not reach every path; the sink check closes them all — cost if wrong: none beyond one regex test per swatch.
- Ruling (F-R11): only `load`'s read is wrapped; the stage-cache read, label-cache reads and `isNewerOnDisk` already swallow errors, and a failed write still rethrows its own error — why: the brief names read errors, and write errors would need a different message nobody has signed off — cost if wrong: a refused save can still show a raw `EPERM … path` (see concerns).
- Ruling (F-R11): the log line names the world's file name (the project key's file, not the folder) before the raw error — why: some read errors carry no path (EISDIR says only "illegal operation on a directory, read"), so the raw error alone does not say which world failed; the log is not user-facing — cost if wrong: the app log holds one world file name per failed read.
- Ruling: registry entries this version cannot read are kept in the file and dropped only when their key is upserted or removed — why: a newer build's entry kinds must survive a round trip through an older build — cost if wrong: junk entries without a key stay in the file indefinitely (they are small and invisible).

## Tests

Environment: `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER; export PATH="/c/Program Files/Git/cmd:$PATH"`.

- E5: `npx vitest run tests/shared/worldValidate.test.ts tests/renderer/world/cards.test.ts tests/renderer/worldExport/controls.test.ts tests/electron/worldStore.test.ts` — 4 files, 173 tests passed; scoped coverage of validate.ts, safeColor.ts and cards.ts 100% statements (484/484), branches (421/421), functions (89/89), lines (348/348).
- Focused: `npx vitest run tests/electron/worldStore.test.ts tests/electron/worldStoreFiles.test.ts tests/electron/worldSources.test.ts tests/shared/worldValidate.test.ts tests/renderer/world/worldNotes.test.ts` — 5 files, 127 tests passed.
- Scoped coverage: the same command with `--coverage --coverage.include=` each of worldStore.ts, storeFiles.ts, sources.ts, validate.ts, worldNotes.ts — 100% statements (752/752), branches (534/534), functions (148/148), lines (561/561).
- `npx tsc --noEmit -p tsconfig.node.json --composite false && npx tsc --noEmit -p tsconfig.web.json --composite false` — clean.
- `npx eslint` on every changed source and test file — 0 errors, 0 warnings.
- F-R11: `npx vitest run tests/electron/worldStore.test.ts tests/electron/worldStoreFiles.test.ts` with coverage scoped to worldStore.ts and storeFiles.ts — 2 files, 38 tests passed; 100% statements (208/208), branches (79/79), functions (42/42), lines (165/165). Load callers: `npx vitest run tests/electron/worldHost.test.ts tests/electron/worldHostImports.test.ts tests/electron/worldHostTransport.test.ts tests/electron/worldDesigner.test.ts tests/electron/worldAnnotations.test.ts` — 5 files, 166 tests passed. tsc (node, test) and eslint on both files clean.
- Full suite, run 1 (all of WP3 + E5, before F-R11): `npx vitest run --coverage --maxWorkers=4 --reporter=dot` — exit 1. Test Files 4 failed / 1103 passed / 7 skipped (1114); Tests 12 failed / 30608 passed / 64 skipped (30684). Coverage: statements 99.28% (73525/74052), branches 98.57% (50212/50936), functions 98.96% (14535/14687), lines 99.64% (58201/58408): every gate passes. The 12 failures, all outside WP3: `accountsChooserE2eMock.test.ts` (7, real PTY, gitbash), `endpointActivityGuard.test.ts` (tests 4 and 4a, "Test timed out in 30000ms"), `gitHookE2E.test.ts` (1, foreign hook), `worldGitHttps.test.ts` (2, background machine update; pushed commit). Other WPs' suites were running on the box at the same time.
- Full suite, run 2 (each failing file ALONE, `--maxWorkers=1`): `endpointActivityGuard` 8/8 passed; `gitHookE2E` 7/7 passed; `worldGitHttps` still 2 failed / 3 passed / 3 skipped ("Test timed out in 60000ms" on the same two, against the local signed-in git server fixture); `accountsChooserE2eMock` still fails on gitbash ("AttachConsole failed", and the mock Claude Code banner where the switch was expected). Neither file imports anything WP3 changed. They import accounts*/signIn*/processTree/shellAlone and gitSource/gitLogin/repoAccess/binPath/the gitHttps fixture, and none of those import worldStore, sources, storeFiles, validate, safeColor, cards or worldNotes; `types.ts` gained only an optional field. Two timing failures cleared alone; the two that remain are environment (real PTY console attach; local git server under load), not WP3.
- Not re-run as a full suite after F-R11: that commit changes only `worldStore.ts` and its test, covered by the scoped run and the caller files above.
- No e2e run: the work is store/validation logic with no renderer layout change.

## Wording (old → new)

| Where | Old | New | Why |
|---|---|---|---|
| Pane files note, world saved by a newer Termpolis (`worldNotes.ts` `SAVED_BY_NEWER`) | (none: the world was moved to `.bad` and recompiled silently) | **Placeholder:** "Lumopolis couldn't read that world. Try again." (existing `READ_FAILED`, `src/main/world/exportIpc.ts:75`) | Controller ruling: closest existing string until sign-off. **Proposed:** "This world was saved by a newer Termpolis, so this version shows a copy and leaves the saved one as it is." |
| Pane / "Re-layout failed: …" when a stored world cannot be read (`worldStore.ts` `WORLD_READ_FAILED`) | the raw fs error, e.g. `EBUSY: resource busy or locked, open 'C:\…\world\x.json'` | "Lumopolis couldn't read this world's saved map. Try again in a moment." **PENDING SIGN-OFF by David** | F-R11, wording given by the coordinator |
| App log (not user-facing) | — | `[world store] the stored world <file> could not be read: <raw error>` | F-R11; raw error kept for diagnosis |
| App log (not user-facing) | — | `[world store] a stored world loaded without its bad items: claim #0, tour step #1` | kind and index only |
| App log (not user-facing) | — | `[world sources] entries this version cannot read were left out of the list: #1, #2` | place only |

## Concerns

1. The placeholder note is misleading: it says "couldn't read … Try again" while the world is in fact shown. It should not ship; David needs to sign off the proposed line (or another).
2. Because `isFilesNotice` recognises the placeholder by its text, an export `READ_FAILED` error shown in the same pane slot would now count as a files note and could be cleared by WorldView's note effect. Rare; it disappears once the real wording lands.
3. Over a newer world, what this version compiles is in memory only: lost at restart, so each restart recompiles that project once. Design worlds (index.ts makes a second `createWorldStore` for designs) behave the same, so design edits made by the older app over a newer design file are not persisted. That is the price of "never written over"; flag for David.
4. Tour-step indexes in the log are relative to their own tour, so `tour step #0, tour step #0` across two tours is ambiguous. Acceptable for a kind-and-index-only log.
5. A world loaded with dropped items is not rewritten on load; the file keeps the bad item until the next compile saves over it (by design: load never writes).
6. After the last retry, a locked-file error now reaches the caller as the F-R11 message (F18's "or a plain message" half). How the pane shows it is UI's / WP4's.
7. Extra scope: the world store's atomic-write rename now retries (it did not before), using the same helper.
8. E5: `controls.ts` still has its own `safeColor` (same regex); switching it to `src/shared/world/safeColor.ts` belongs with the export agent's branch. Process colours were not an injection path (they reach the DOM only through `el.style.color =` and React style props, which cannot add declarations), but they are cleaned the same way for consistency.
9. `validate.ts` is stored with CRLF line endings at HEAD; the edit keeps CRLF so the diff stays small.
10. Coordinator rulings on the concerns: #1 the placeholder stays while the proposed line goes to David; #2 accepted as a known placeholder side effect; #3 accepted and flagged to David; #8 `controls.ts` switches to the shared `safeColor` after both branches merge.
11. F-R11, the parts not done here: the ipc.ts mapping and WorldEmptyState / "Re-layout failed: …" in WorldView are UI / WP-SRC; they can match on `WorldReadError` (`code` `WORLD_READ_FAILED`) or just show the message. `worldHost.ts` (WP4a) passes the error through unchanged; its tests use mock errors only and pass. The F-R12 "re-point in the registry → WP3" row in the same review was not asked for and was not done.
12. F-R11: a failed **write** (`save`, `writeAtomic`) still rethrows the raw fs error with its path. That is outside the brief, which covers read errors, and it would need its own signed-off wording.
13. Stash incident (now fixed): to check commit 1 on its own I used `git stash --keep-index`. The stash list is shared by every worktree, so `git stash pop` took t7/wp2's newer stash and stopped on a conflict in `createWorldViewer.ts`, in this worktree only. Git kept that stash entry. I put `createWorldViewer.ts` back to HEAD here (this branch never changed it), took the E5 files from my own stash commit (`901d8f25`, 0 lines different from what I had), committed them as `da2c06ee`, and dropped only my own entry, matched by hash. By the time I dropped mine, t7/wp2's entry was no longer in the list; t19/shell's entry is still there. Nothing of WP3/E5 is missing. From now on: no `git stash` at all, as the coordinator ruled.

## Fix round 1

Commit `e8dd9207` (15 files, on top of `821d563e`). Review: `wp3-review.md` (I1, I2, X1, M1–M10).

### What changed, by finding

| Finding | Change |
|---|---|
| I1 | `storeFiles.copyAside(file, deps)`: before a lenient load hands back a world with items left out, the file is copied untouched to a numbered `.bad`. The copy is skipped when the legacy `.bad` or any numbered backup already holds the same bytes, so a world loaded often is backed up once per distinct content. If the copy cannot be made, the load fails closed with `WorldReadError` (log: `[world store] the stored world <name> left items out and could not be backed up first`). A newer-version world gets no copy: that file is never written. |
| I2 | `worldHost.serializeError` adds `code` only when it is a string matching `/^[A-Z][A-Z0-9_]{0,63}$/` (so never a path or a message); `worldClient.toError` sets it back on the Error. Two small hunks in WP4a's files. |
| X1 | `annotations.add` reads through `readForWrite`: a held file is read again (`retryLocked`); a missing file starts empty; any other read error logs the raw error and throws `WorldReadError('ANNOTATIONS_READ_FAILED')`; a file that does not parse is moved aside first, and if that fails the add is refused. `list` (display) stays lenient and writes nothing. New deps `readFile`, `sleep`, `now`. |
| M6 | **Refuse.** `annotate` on a doc marked `savedByNewer` throws `WorldSavedByNewerError` (code `WORLD_SAVED_BY_NEWER`, message = the M8 line) before `annotations.add`; nothing is added or saved. |
| M1 | `isNewerOnDisk`: a read error other than ENOENT logs and throws `WorldReadError`; nothing is written, and the result is not remembered. |
| M2 | `moveAside` renames through `retryLocked`. |
| M3 | The legacy `<file>.bad` is never pruned. |
| M4 / M5 | Backups are `<file>.<stamp>-<n>.bad`, n = highest existing + 1, ordered by n (not by the clock). The name is claimed with `open(…,'wx')` (up to `CLAIM_TRIES` = 20 on EEXIST); the claimed backup is never pruned, only the others past `BAD_KEEP - 1`. |
| M7 | `withAnnotations.save` copies `savedByNewer` back onto the caller's doc. |
| M8 | `worldNotes` `SAVED_BY_NEWER` = "This world was saved by a newer Termpolis, so this version shows a copy and leaves the saved one as it is." **PENDING SIGN-OFF by David.** Main's `WORLD_SAVED_BY_NEWER` (worldStore.ts) is the same line, also PENDING SIGN-OFF. |
| M9 | `sources.load`: a read error other than ENOENT logs `[world sources] the list of worlds could not be read: <raw>` and throws `WorldReadError('SOURCES_READ_FAILED')`. A list that does not parse and cannot be moved aside is refused (not read as empty, so no save writes over it). |
| M10 | The validate.ts comment now says the caller's doc is changed in place (claims and name states filled in; in lenient mode bad items spliced out), and that a shallow copy is returned only when a top-level field had to be fixed. CRLF kept. |

### Commands and output

Environment: `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER; export PATH="/c/Program Files/Git/cmd:$PATH"`. No full suite was run (coordinator rule: covering tests only).

- `npx vitest run tests/electron/worldStore.test.ts tests/electron/worldStoreFiles.test.ts tests/electron/worldSources.test.ts tests/shared/worldValidate.test.ts tests/renderer/world/worldNotes.test.ts tests/renderer/world/cards.test.ts tests/electron/worldAnnotations.test.ts tests/electron/worldHost.test.ts tests/electron/worldClient.test.ts tests/electron/worldDesigner.test.ts tests/electron/worldKeyStability.test.ts tests/electron/worldGatewayTransport.test.ts --coverage.enabled --coverage.include=<storeFiles, worldStore, sources, annotations, worldNotes, worldClient, worldHost, validate> …thresholds 0… --coverage.reporter=text` → `Test Files 12 passed (12)`, `Tests 478 passed (478)`. Every included file at 100% except worldClient.ts (97.92% lines, 719-733) and worldHost.ts (96.92% lines). Those lines are covered by other suites; see the next command.
- `npx vitest run tests/electron/worldHost.test.ts tests/electron/worldClient.test.ts tests/electron/worldHostTransport.test.ts tests/electron/worldFirstMap.test.ts tests/electron/worldAcceptance.test.ts tests/electron/worldHostImports.test.ts tests/electron/gitSafetyGuard.test.ts tests/electron/worldAnnotations.test.ts --coverage.enabled --coverage.include=src/main/world/worldClient.ts --coverage.include=src/main/world/worldHost.ts …` → exit 0, `Test Files 8 passed (8)`, `Tests 249 passed (249)`, Statements 100% (1015/1015), Branches 100% (670/670), Functions 100% (211/211), Lines 100% (858/858).
- Alone: `npx vitest run tests/electron/worldIpcSources.test.ts` → 45 passed; `npx vitest run tests/electron/mainIpcMemory.test.ts` → 369 passed.
- `npx tsc --noEmit -p tsconfig.node.json --composite false`, the same for `tsconfig.web.json` and `tsconfig.test.json` → node=0, web=0, test=0.
- `npx eslint` on the 15 changed files → 0 errors, 1 warning (`prefer-const` at worldClient.test.ts:1482, which is the existing line 1473 at HEAD, moved down by the new test).

### New user-facing strings

- `WORLD_SAVED_BY_NEWER` (main) and `SAVED_BY_NEWER` (pane note): "This world was saved by a newer Termpolis, so this version shows a copy and leaves the saved one as it is." **PENDING SIGN-OFF.**
- Log only: `[world store] the stored world <name> could not be read before a save: <raw>`, `[world store] the stored world <name> left items out and could not be backed up first`, `[world annotations] a world's annotations could not be read, so nothing was added: <raw>`, `[world annotations] a world's annotations do not parse and could not be moved aside, so nothing was added`, `[world sources] the list of worlds could not be read: <raw>`, `[world sources] the list of worlds does not parse and could not be moved aside`.

### Concerns

1. `ANNOTATIONS_READ_FAILED` and `SOURCES_READ_FAILED` reuse the `WORLD_READ_FAILED` message ("…this world's saved map…"), which is not exactly right for annotations or the list of worlds. The codes tell them apart; wording is for David.
2. A corrupt world file whose `moveAside` fails still loads as `null`, so a recompile can save over it. Unchanged here; failing closed would block the recompile that fixes the world.
3. `adoptAnnotationAliases` (pre-existing) skips an old annotations file it cannot read (EBUSY), and later never adopts it because the target exists.
4. Write errors (`writeAtomic`) still rethrow the raw fs error with its path (as concern 12 above).
5. The M8 line is duplicated in main (`worldStore.ts`) and the renderer (`worldNotes.ts`); the renderer cannot import main. Both must change together at sign-off.
6. The earlier concern 2 (export's READ_FAILED counting as a files note) is gone: the note now has its own text, and a test checks READ_FAILED is not a files note.

## Fix round 2

Commit: `2dadbee7` (on top of e8dd9207, which was not amended). Files: src/main/world/{worldStore,annotations,worldHost}.ts, tests/electron/{worldStore,worldKeyStability,worldHost}.test.ts.

### Concern 2: a corrupt world that cannot be moved aside
- `load` is now a named function in `createWorldStore`. When `moveAside` returns false, it logs `the stored world <name> does not read and could not be moved aside, so nothing is saved over it` and throws `WorldReadError` (WORLD_READ_FAILED). It no longer returns null.
- Every refusal path (a read error, a dropped-items backup failure, a failed move-aside) runs through `refuse()`, which also deletes the name's `newerOnDisk` entry.
- `save` no longer uses `isNewerOnDisk` (removed). When the name is not in `newerOnDisk`, it runs the store's own `load` first. So a save refuses wherever that load would, including a save with no load before it, and every later load or save tries the move again.
- Tests:
  - worldStore: the move fails, then the load is refused, the save is refused, a fresh store's save is refused, and the bytes and folder are unchanged. Once rename works, the save moves the file to a `.bad` and writes the world.
  - worldStore: a file turned into a folder after a good load is refused by both load and save.
  - worldStore: the I1 fail-closed test now also checks that the save is refused.
  - worldHost: a real store whose rename always fails, plus a compile. The result is `{ok:false, error:{code:'WORLD_READ_FAILED', ...}}`, the file's bytes are unchanged, and no `updated` is sent.

### Concern 3: a locked legacy annotations file
- `adoptAnnotationAliases` now reads each older file through `retryLocked`. A file that exists but can't be read even after the retries is now 'unread', where before it counted as nothing to take.
- Its key is recorded in `<new key file>.adopt-pending` (`ADOPT_PENDING_SUFFIX`).
- Each later open with a new-key file looks for the record and tries only those keys. This is one extra failed read in the common case, still with no lock.
- Order: the older claims merge in first and the new key's own (newer) claims go last, de-duplicated and capped, so nothing of the new key's file is lost.
- If the new key's file doesn't read, nothing is written and the record stays. The record is removed once nothing is left to try. A record that can't be written is swallowed.
- An optional `deps.sleep` was added. The main caller (index.ts:2877) is unchanged.
- Tests (worldKeyStability, with a new `busy` readFile fault):
  - locked once, then adopted on the next open, and the record goes;
  - an add made in between is kept, a second locked open keeps the record, then the merge lands;
  - an unreadable new-key file is left untouched and the record is kept;
  - a record that isn't a list is dropped;
  - a record that can't be written never throws;
  - the real pause is used when no sleep is given.

### Concern 4: raw file-system errors with paths. They DID reach the UI, now fixed
The trace:
- `worldStore.save` → `writeAtomic` rethrows the raw error, for example `EPERM: operation not permitted, rename '<userData>\world\k.json.<n>.tmp' -> ...`.
- worldHost.ts call catch (was `serializeError(err)`, worldHost.ts:157 keeps `err.message`).
- worldClient.ts:103-108 `toError` (message kept).
- ipc.ts:259-263 `handler` → `err(e instanceof Error ? e.message : String(e))` for world:get, world:compile and world:relayout.
- Renderer WorldView.tsx:344/352 `setError(res.error)`, rendered at :874, and :679 `Re-layout failed: ${res.error}`.

world:annotate (ipc.ts:283-286, ANNOTATE_FAILED) and the designer (`designErr`, DESIGN_FAILED) were already mapped.

The fix, a minimal hunk in worldHost.ts:
- New `outwardError(err)`, used for both the call result and init-error.
- An Error that carries a `syscall` (a Node file-system error) is logged raw (`console.warn('[world host] a file operation failed:', err)`). It goes out as `{message: WORLD_SAVE_FAILED, name: 'WorldSaveError', code: 'WORLD_SAVE_FAILED'}`.
- Anything else goes through `serializeError` unchanged.
- `WORLD_SAVE_FAILED = "Lumopolis couldn't save this world's map. Try again in a moment."` is in worldStore.ts, **PENDING SIGN-OFF**.
- Tests:
  - a compile whose store save throws an EPERM rename error gets the fixed error, no output contains the path, and the raw error is logged;
  - an init whose createStore throws a file-system error gets the fixed init-error;
  - an error that isn't from the file system passes through as before.

### Concern 1: wording
Left as it is, per the ruling (it's on David's sign-off list).

### Commands and output
```
npx vitest run tests/electron/{worldStore,worldStoreFiles,worldAnnotations,worldKeyStability,worldDesigner,worldHost,worldClient,worldHostTransport,worldFirstMap,worldAcceptance,worldHostImports,gitSafetyGuard,worldGatewayTransport}.test.ts \
  --coverage.enabled --coverage.include=src/main/world/worldStore.ts --coverage.include=src/main/world/annotations.ts --coverage.include=src/main/world/worldHost.ts (thresholds 0, reporter text)
  Test Files 13 passed (13); Tests 407 passed (407); exit=0
  Statements 100% (1053/1053)  Branches 100% (643/643)  Functions 100% (208/208)  Lines 100% (856/856)
npx tsc --noEmit -p tsconfig.{node,web,test}.json --composite false   -> exit 0 x3
npx eslint <the 6 changed files>                                         -> exit 0, no output
```
The full `vitest run` was not run (coordinator rule). No e2e spec was touched.

### Concerns
1. WORLD_SAVE_FAILED is new user-facing wording (PENDING SIGN-OFF). It covers any file-system error that leaves the host, not only saves. Today a host read error is already WorldReadError, so in practice only writes and mkdir reach it.
2. A failed move-aside now makes the map pane show "couldn't read the saved map" until the file can be moved. That is by design, but a file held permanently (for example, read-only ACLs) keeps that project's map blocked until a person removes the file. The log line names the file.
3. Still open (not changed): a `newerOnDisk` entry stays after a good load, so a file that becomes corrupt from outside later in the session can still be saved over by that store instance. This predates FR2.
4. The `.adopt-pending` record is written only when an old file was unreadable. A permanently unreadable older "file" (for example, a folder with that name) keeps the record, and every open costs one small read. No lock is taken unless the record names a key.
5. The M8 duplicate (main plus renderer copy) remains, as noted in FR1.

### Round 2 additions (from wp3-rereview-1.md)

**N1 (IMPORTANT), commit `bf307641`: an add could drop person-made notes with no backup.**
- `readForWrite` (annotations.ts) now compares `cleanFile(parsed)` with what was parsed (helper `loses`, a JSON comparison).
- When they differ, the file goes through `copyAside` to a numbered `.bad` (once per distinct content) before the add writes. If the copy fails, the add is refused with `WorldReadError('ANNOTATIONS_READ_FAILED')` and logs `...hold notes this version cannot read and could not be backed up, so nothing was added`.
- A file this version wrote reads back identically, so it makes no backup. Runtime-text rebuilding is idempotent.
- The same guard also went into my round 2 adoption merge (`readOwn`), which had the same pattern: merging into an existing new-key file wrote the cleaned copy over it. When that backup fails, the merge is held back and the retry record kept. `adoptAnnotationAliases` gained an optional `deps.now`.
- Tests in worldAnnotations ("N1" describe):
  - three cases: an unknown evidence kind, an unknown claim state, another top-level shape (`{version:2, items:{...}}`). Each leaves a `.bad` with the exact original bytes, the add lands, and a second add makes no second backup. **All three plus the refusal test failed before the fix** (4 failed, 1 passed: `npx vitest run tests/electron/worldAnnotations.test.ts -t N1`);
  - a clean file makes no backup;
  - when backup names are crowded, the add is refused and the bytes are unchanged.
- Test in worldKeyStability: the adoption merge with a new-key file holding an unknown kind is held back when crowded (file and record unchanged), and once a backup can be made it is backed up, then merged.
- Covering: worldAnnotations, worldKeyStability, worldDesigner, worldHost, worldClient, worldAcceptance and worldFirstMap gave 7 files and 299 tests passed. annotations.ts is at 100% (276/276 statements, 142/142 branches, 58/58 functions, 208/208 lines). tsc node and test exit 0; eslint exit 0.

**Flaky test, commit `142925fc` (test only).**
- worldKeyStability, "any other rename error is not tried again": the 90 ms wall-clock limit is replaced by a rename counter in the fs mock (`faults.renames`), and the test asserts exactly 1 attempt.
- Its sibling, "a rename that keeps being refused…", had an upper wall-clock bound (`TOTAL + 1500 ms`) that can also fail under load. It now asserts 5 attempts and keeps only the lower bound, since real timers never fire early.
- Ran 3× in a row: 29/29 passed each time. tsc test exit 0; eslint exit 0.

Concern: `loses` is a JSON comparison, so a hand-edited file with a different key order inside a claim also counts as different and gets one backup. That's harmless: it errs toward backing up, and it happens once per content.
