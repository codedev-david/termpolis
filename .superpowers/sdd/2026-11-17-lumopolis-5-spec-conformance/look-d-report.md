# WP-LOOK package D (Tasks 6–9): data faults, report

Plan: `docs/superpowers/plans/2026-11-24-wp-look-holotable.md`. Design: `docs/superpowers/specs/2026-11-24-lumopolis-holotable-look-design.md` §9 items 1–4.
Worktree: `C:/Users/DavidEngelhart/repos/termpolis-lookd`, branch `t31/look-d` from origin/main `33167cc5`.
Pushed to `refs/heads/batch/look-d`; `refs/batch/look-d` updated. **Final sha: `0ef378b767222ee268b658ecf35b4f68c9d65714`.**

| Task | Commit |
|---|---|
| 6 tooling dot-folders are not districts | `bb9c4051` |
| 7 test-only and reserved hosts are not orbs | `cbd9e3a3` |
| 8 no 32-file "other" floor | `ebf2920b` |
| 9 ptyHost says "Message port", not "TCP" | `0ef378b7` |

No renderer files were touched (A1 is in termpolis-env). 12 files changed, +780 / −44.

## Task 6: tooling dot-folders are not districts (`bb9c4051`)

- `src/main/world/group.ts:141` `isToolingPath(rel)`: the path's first segment is a dot-folder (`.superpowers/`, `.claude/`, `.github/`, ...).
- `src/main/world/group.ts:147` `isIgnored(path) = isIgnoredPath(path) || isToolingPath(path)`.
- `src/main/world/fileSnapshot.ts:20,132,215` reads `isIgnored`, so tooling files are neither listed nor read and take nothing from the map cap.
- `src/main/world/compile.ts:414` `linkTests` skips tooling tests, so a test in `.superpowers/` can't mark a part verified. Lines 864 and 966 already used `isIgnored`.
- Tests:
  - `tests/electron/worldCompile.test.ts:1750` has 4 tests: no district or part for `.superpowers`/`.claude`/`.github`; `src/.generated` and `.env` stay; no tooling test links; `isToolingPath` cases.
  - `tests/electron/worldReadCap.test.ts:139` checks that tooling files are not listed and not read.
- Red→green: these tests failed on base (the `.superpowers` district existed, and the snapshot read the files). They pass now.

## Task 7: hosts that only tests call, and reserved hosts, are not orbs (`cbd9e3a3`)

- `src/main/world/compile.ts:570-574` adds `RESERVED_TLDS` (test, example, invalid, localhost), `RESERVED_DOMAINS` (example.com/.net/.org) and `TEST_DIRS` (tests, test, e2e, `__tests__`, fixtures).
- `compile.ts:581` `isReservedHost` handles case and a trailing dot, plus subdomains. A look-alike such as `example.com.au`, `myexample.com` or `test.com` is still a host.
- `compile.ts:588` `isTestSource`.
- `compile.ts:612,615` in `externalsOf`: a test source gives no orb and no conduit, and a reserved host never makes an orb.
- Tests: `tests/electron/worldCompile.test.ts:1816` has 5 tests:
  - test files and test folders;
  - a host that source also calls, where only the source conduit is kept;
  - reserved hosts and look-alikes;
  - mixed source and test conduits;
  - remaining orb ids unchanged, so no idRenames.
- Fixture change: `api.example.com` is now reserved, so the compile fixture (`worldCompile.test.ts:46,154,172`) and `e2e/world-visual.spec.ts:119` call `api.shopco.dev` instead.
- Red→green: these tests failed on base (`relay.test`, `t.example.com` and fixture hosts were orbs). They pass now, and the world suites passed (83 files, 2493 tests at that point).

## Task 8: no 32-file "other" floor (`ebf2920b`)

- `src/main/world/label.ts:217` `MIN_STEM_PREFIX = 4`.
- `label.ts:231` `stemPrefixes`: a word break is `-`, `_`, `.`, or a lower-case letter or digit followed by a capital.
- `label.ts:246` `floorTree`, `label.ts:282` `floorName`, `label.ts:294` `splitFloor`.
- `label.ts:309` `fallbackFloors`:
  - 12 files or fewer: one floor per file, as before.
  - More than 12: group by sub-folder, then by name stem. Split any group above `ceil(n/12)*2`.
  - `label.ts:327` `mergeFloors` then merges the smallest neighbouring pair, using a heap with versioning, until 12 floors remain. A merged floor is named `first – last`.
- `label.ts:392` `isLegacyOtherFloors` recognises the exact old code-made shape. `compile.ts:524`: an untouched building with that shape gets the new floors on the next compile, and floors a model wrote are kept.
- Tests:
  - `tests/electron/worldLabel.test.ts:406`: the old test is renamed "capped at 12 with no "other" floor".
  - `worldLabel.test.ts:2262` has 5 tests on the brainIpc shape (11 single files plus 32 files in sub-folders). Expected floors: `archive, brainIpc*, crypto, embed/, index – keys, memory/, paths, rerank*, store, sync/pull/, sync/push/, types`.
  - `tests/electron/worldCompile.test.ts:1897` checks that a saved "other" floor is replaced on recompile.
  - `tests/electron/worldCardText.test.ts:213` (G05 rewritten): no "other" floor, and a legacy one is still counted.
  - `tests/electron/worldStore.test.ts:66` checks that a saved "other" floor still loads.
- Red→green: with the base `label.ts` swapped back in, the new tests gave 5 failures. They pass with the new one.

## Task 9: ptyHost says "Message port", not "TCP" (`0ef378b7`)

- New `src/main/world/kindWords.ts`:
  - `:11` `MESSAGE_PORT`, `:12` `MESSAGE_PORT_MEANS`, `:14` `KIND_WORD`, with port mapped to Message port.
  - `:35` `upgradeLabel`: renames TCP only when every word in the label is a kind word.
  - `:42` `upgradeTech`: renames TCP on an edge only when its code label has a `port` item (`edgeItems`).
  - `:55` `upgradeSavedWords`:
    - adds the Message port glossary entry;
    - drops the old builtin TCP entry only when its text is the old builtin one and nothing still uses TCP;
    - returns the same object when nothing changes.
- `src/main/world/label.ts:14` imports `KIND_WORD`, and the local copy is removed.
- `src/main/world/compile.ts:28,81`: `BUILTIN_GLOSSARY` has Message port instead of TCP.
- `src/main/world/worldStore.ts:17,249`: the normal load path returns `upgradeSavedWords(view.doc)`.
- Tests:
  - `tests/electron/worldLabel.test.ts:396` now expects `IPC · Message port · Process`.
  - `tests/electron/worldCompile.test.ts:1920` has 4 tests, built on a ptyHost fixture (`parentPort.postMessage`, with the channel in `src/host/channel.ts`): the Message port tech chip on the building and its lines; the glossary entry; a saved port-only world upgraded; and a mixed world, where a model's `TCP server`, `Redis · TCP` and `['TCP']` edge are kept along with TCP's definition.
  - `tests/electron/worldStore.test.ts:78` checks that a saved TCP world loads as Message port.
- Red→green: tests failed on base (`kindWords` module missing; `IPC · TCP · Process`). The store test failed until `worldStore` applied the upgrade. All pass now.

## Checks (final sha)

- **Vitest**, with `PROMPT_COMMAND` and `TERMPOLIS_LIMIT_CHOOSER` unset and Git on PATH:
  - `tests/electron/world` + `tests/shared/world`: 83 files, 2505 passed, 7 skipped.
  - `tests/renderer`: 182 files, 5355 passed.
- **Coverage**, on that world run for `kindWords.ts`, `label.ts`, `compile.ts` and `worldStore.ts`: 100% statements (1824/1824), branches (1029/1029), functions (417/417) and lines (1385/1385).
  - Earlier per-task runs had `group.ts`, `fileSnapshot.ts`, `compile.ts` and `label.ts` at 100%.
  - Two unreachable branches in `label.ts` were removed to get there.
- **Typecheck and lint:** `npm run -s typecheck:web`, `typecheck:test` and `typecheck:node` are clean. `npx eslint` on the touched files is clean.
- **Flake:** `tests/electron/worldGitSource.test.ts` ("AbortSignal") failed once, under coverage load during Task 8. Run alone, it passed 86/86. It is a timing test this package doesn't touch.
- **Code rules:** no `*Sync` names were added in main, and nothing new is renderer code (ES2020 is not affected).
- **Line endings:** all new and changed files are LF, except `tests/electron/worldReadCap.test.ts`. That file was CRLF in the base blob, and the added test keeps the file's own CRLF so the file isn't mixed.

## Soaks (`e2e/world-visual.spec.ts`, ref `0ef378b7`, copies [1, 2])

| OS | Run id | Result |
|---|---|---|
| ubuntu-24.04 | 45557802003 | success: copy 1 15 passed, copy 2 15 passed |
| windows-latest | 45557805749 | success: copy 1 15 passed, copy 2 15 passed |
| macos-latest | 45557810243 | success: copy 1 15 passed, copy 2 15 passed |

**0 failures and 0 retries.** No log line reports a flaky test or a retry.

The workflow splits the run into 4 shards. All 15 tests of this one spec land in shard 1, so shards 2–4 had nothing to run and finished green.

## Deviations from the plan

1. **Task 6:** only top-level dot-folders count as tooling. A deeper dot-folder (`src/.generated`) and a top-level dot-file (`.env`, `.eslintrc.cjs`) stay in the world, so no real folder is hidden. `repoFileList.ts` `SKIP_DIRS` is unchanged, so memory ingest and the file tree still see these folders.
2. **Task 7:**
   - The filter is per boundary, not per host. A host that source code also calls stays, with only its source conduit, and keeps its id.
   - Files under test folders count as test sources as well as test-named files.
   - Fixture hosts moved from `api.example.com` to `api.shopco.dev`, including in the e2e spec. That is why the soak above was run.
3. **Task 8:**
   - A legacy "other" floor is replaced on the next compile even when the building is otherwise untouched (`isLegacyOtherFloors`).
   - Until then, the saved world loads unchanged, and the cardFacts "other" fact is kept for it.
4. **Task 9:**
   - The plan says "port-only". The rename also covers mixed code-made labels (`IPC · TCP · Process` becomes `IPC · Message port · Process`) and edges whose code label has a port item, because in those places TCP could only have come from a port.
   - A model's own TCP and its definition are kept.
   - The old builtin TCP glossary entry is dropped once unused.
   - The upgrade lives in a new `kindWords.ts` and runs on `worldStore` load.
   - `shared/world/edgeText.ts`'s "connects on port" phrasing was left as is.
   - Docs mention TCP only for Settings ▸ Processes, so no doc change was needed.

## Fix round 1 (review: 1 Important, 8 Minor), final sha `d8310534`

Rebased onto origin/main (`73b76e54`). Each fix was written test-first: the new test was watched failing for the stated reason before the code changed. Four commits:

| Commit | Items |
|---|---|
| `cd878b7a` | I-1, M-6, M-7, M-8 |
| `67be841c` | M-3 |
| `6442b069` | M-4, M-5 |
| `d8310534` | M-1, M-2 |

- **I-1, a model's TCP is renamed on load (`kindWords.ts`, rewritten).**
  - A saved world's TCP is now renamed only where the world itself shows the code made it from a port. That means a line whose label has a `port …` item and that carries the "Seen in code" claim: its chip is renamed. A building's label is renamed only when it is made of old kind words alone and it is an end of such a line.
  - Everything else is the model's own and stays, with its glossary entry.
  - A port part with no line cannot be judged on load. It is left for the next compile, which renames by the part's own boundaries (`portLabel` and `portWords` in `labelAll`) and then drops the unused old definition (`withoutUnusedOldPort`).
  - Tests cover "TCP" alone and "HTTP server · TCP" on a real `net.createServer().listen(7070)` server. Both stay TCP on load and through the next compile, both as a unit test (`worldCompile.test.ts`) and through `worldStore.load` (`worldStore.test.ts`).
- **M-6, plan proposals.** `usesWord` now covers `layers.plan` buildings and lines, so a TCP only a proposal uses keeps its definition. Proposals are upgraded by the same evidence rule, each against its own lines. A store test round-trips a TCP proposal through load, save and load unchanged.
- **M-7, model-rewritten port lines.** A port line whose label a model rewrote has no `port …` item, so it is not touched on load. The next compile renames its chip only when every word is one of the line's own crossings, and a model's "TCP, IPC" stays. Tested both ways.
- **M-8, other load paths.** The newer-version path and the shadow (own copy) path now apply `upgradeSavedWords`. A test checks both, and that the newer file on disk is byte-for-byte unchanged.
- **M-3, test detection.** `isTestSource` matches folders case-insensitively and adds `spec/`. Test names are matched case-insensitively and include `_test.go`/`_test.py`, `test_*.py` and `*Test(s).java/kt/cs`.
  - Look-alikes still count as production code (`py/latest.py`, `py/contest_net.py`, `svc/contest.go`, `java/Testing.java`).
  - `linkTests`' `TEST_FILE` is unchanged.
- **M-4, repeated floor names.** `distinctNames` deepens a repeated single-file floor name by its folders until it is unique (`m03/index`, `m04/index`, or the whole path as the last resort). There are no duplicates in either floor path.
- **M-5, two-unit merges.** A merged run of two is named "a, b"; three or more keep "first – last". The old dash-form expectations for two-unit merges in `worldLabel.test.ts` were updated.
- **M-2, the nested budget.** `listRepo` takes `skipNested(rel)`, and the world passes `isIgnored` (which includes `isToolingPath`). A nested repo under `.superpowers/…` or another top-level dot-folder is therefore never listed. It runs no git, spends none of the shared `MAP_FILE_CAP` budget and cannot set `nestedCapped`. Tested in `repoFileList.test.ts` and in the `gitListFiles` test in `worldHost.test.ts`.
- **M-1, the count of left-out dot-folders (spec §9.1 kept).**
  - The new `toolingFolders` field counts the distinct top-level dot-folders whose source files the world leaves out. Dot-files, dot-folders deeper down, folders ignored anyway (node_modules) and folders with no source don't count.
  - The count is made in `snapshotFromFiles` for a folder map, and in compile `filesNotes` from `snap.files` for a world drawn from the code index. Both use the shared `toolingFolderCount` in `group.ts`.
  - It is carried on `GraphSnapshot` and `WorldDoc`. `validate.ts` drops a value that isn't a whole count without touching the other counts, and `exportSanitize.ts` keeps it.
  - `worldNotes.filesNotice` adds "N top-level dot-folders are left out as tooling." only after a left-out or capped note: capped, nested capped, unreadable or read cap. With no such note, it stays data and the pane shows nothing. A provisional world shows only its own note, and so does one saved by a newer version.
  - `worldNotes.ts` is in the renderer, but A1's diff in termpolis-env doesn't touch it, so there is no overlap.

**Checks on `d8310534`**, with `PROMPT_COMMAND` and `TERMPOLIS_LIMIT_CHOOSER` unset and Git on PATH:
- **Vitest:**
  - World suites plus the focused files: 141 files, 3924 passed, 7 skipped. The focused files are `tests/electron/world`, `tests/shared/world`, `tests/renderer/world`, `worldCompile`, `worldHost`, `worldStore`, `worldLabel`, `repoFileList`, `worldValidate`, `codeGraphSnapshotNotes`, `codeIngestListing` and `codeIngest`.
  - `tests/renderer`: 182 files, 5364 passed.
- **Coverage: 100% lines, functions, branches and statements** on every touched world file and the other touched files: `compile.ts`, `fileSnapshot.ts`, `group.ts`, `kindWords.ts`, `label.ts`, `worldStore.ts`, `repoFileList.ts`, `validate.ts`, `exportSanitize.ts` and `worldNotes.ts`.
  - `codeGraph.ts` changed by one optional type field only, so it has no new executable code.
- **Typechecks and lint:** `typecheck:web`, `typecheck:test` and `typecheck:node` are clean, and eslint is clean on every touched file.
- **Soak:** floor names (M-5) can be seen in e2e, so `e2e/world-visual.spec.ts` was soaked again on ref `d8310534` with copies [1, 2]. **0 failures and 0 retries**; every job is green and each copy shows "15 passed" with no flaky or retry lines.

| OS | Run | Copy 1 | Copy 2 |
|---|---|---|---|
| ubuntu-24.04 | 45568445110 | 15 passed | 15 passed |
| windows-latest | 45568450175 | 15 passed | 15 passed |
| macos-latest | 45568453655 | 15 passed | 15 passed |

**Refs:** `batch/look-d` is force-pushed to `d8310534` and `refs/batch/look-d` is updated to match. main was not pushed.


## Fix round 2 (review round 2: 3 Minor), final sha `3917dee5`

Three commits on `d8310534`, each written test-first: the new tests were watched failing for the right reason before the fix. origin/main had not moved, so no rebase was needed.

- **R2-2, real source named like a test class (`6974beea`).**
  - The bare class-name rule (`*Test`/`*Tests` in `.java`/`.kt`/`.cs`) is gone. These files count as tests only by their folder: `src/test/` (already a test folder), or a .NET test project folder `Foo.Tests/` or `Foo.UnitTests/` (`TEST_PROJECT_DIR`).
  - New layouts: `conftest.py`, `*_spec.rb` (anywhere), `testdata/` and `__mocks__/` (in `TEST_DIRS`). Django's `tests.py` counts only in a test folder.
  - Test: in the M-3 test, the hosts called only from `app/src/test/java/NetTest.java`, `Net.Tests/NetTests.cs`, `Net.UnitTests/Client.cs`, `py/conftest.py`, `svc/testdata/net.go`, `src/__mocks__/net.ts`, `lib/net_spec.rb` and `app/tests/tests.py` are not orbs.
  - Look-alikes keep their orbs: `app/SpeedTest.kt`, `trade/BackTest.java`, `web/ABTest.cs`, `shop/tests.py`, `py/myconftest.py`, `src/testdatabase/net.ts`, `lib/inspec.rb`, `Contests/net.cs` and `Net.Testsuite/net.cs`.
  - It was red first: SpeedTest, BackTest and ABTest lost their hosts, and the new layouts leaked orbs.
- **R2-3, floor ranges in natural order (`99a4c8b5`).**
  - `fallbackFloors` builds its floor tree from the members in natural order (`Intl.Collator('en', { numeric: true })`, with code-point order breaking ties such as y1/y01/y001), so units, and therefore merges, run y0, y1, y2 … y10.
  - `runName` names a run of 3 or more "first – last" only when every floor whose name sorts between its ends (natural order of all the floors' names) is in it. Otherwise the run is named "first + N more". "a, b" for two is unchanged.
  - Tests:
    - 30 files `src/y0.ts`…`src/y29.ts`, given in git's lexical order, make 12 floors. Each floor holds a contiguous number range and is named after it ("y0 – y3" first).
    - A run `a.ts, b/zed.ts, c.ts`, where `zed` sorts after `d12/`, is named "a + 2 more".
    - y1/y01/y001 give the same floors whatever the input order. A mutation check confirmed this test fails without the tie-break.
  - The existing M-4 and M-5 expectations are unchanged.
- **R2-1, documentation (`3917dee5`).**
  - The `portWords` doc comment (and `upgradeItems`') now says that labels do not record who wrote them, so a model's own exact old words on a part with a code-detected port are renamed too.
  - This is safe by construction: a word is replaced only where the code detected a port (`kinds` come from the code) and every word matches a detected kind, so "Message port" names what the code saw and the label stays true.

**Checks on `3917dee5`**, with `PROMPT_COMMAND` and `TERMPOLIS_LIMIT_CHOOSER` unset and Git on PATH:
- **Vitest:**
  - World suites plus the focused files (the same list as round 1): 141 files, 3927 passed, 7 skipped.
  - `tests/renderer`: 182 files, 5364 passed.
- **Coverage: 100% lines, functions, branches and statements** on `compile.ts`, `label.ts` and `kindWords.ts`. The tie-break is written without a branch (`Number(a > z) - Number(a < z)`), because equal names never reach it.
- **Typechecks and lint:** `typecheck:web`, `typecheck:test` and `typecheck:node` are clean, and eslint is clean on every touched file.
- **Soak:** floor names and member order (R2-3) can be seen in e2e, so `e2e/world-visual.spec.ts` was soaked again on ref `3917dee5` with copies [1, 2].
  **0 failures and 0 retries**; every job is green and each copy shows "15 passed" with no flaky or retry lines.

| OS | Run | Copy 1 | Copy 2 |
|---|---|---|---|
| ubuntu-24.04 | 45575252592 | 15 passed | 15 passed |
| windows-latest | 45575256898 | 15 passed | 15 passed |
| macos-latest | 45575260887 | 15 passed | 15 passed |

**Refs:** `batch/look-d` is force-pushed to `3917dee5` and `refs/batch/look-d` is updated to match. main was not pushed.
