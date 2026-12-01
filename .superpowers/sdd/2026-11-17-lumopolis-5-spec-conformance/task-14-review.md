# Task 14 review (5a6fc9d5..195f0bc8)

Line references marked "diff N" point into `review-5a6fc9d5..195f0bc8.diff`. I read the diff in several passes because of its size (4107 lines).

## Spec Compliance

✅ **Spec compliant.** Every file the brief lists has its hunk. The rulings are met:

- **P9.** `compileWorldStaged` returns `{doc, cache}` and sits beside `compileWorld`, which is now a thin wrapper with its return type unchanged. `tests/electron/main-thread-allowlist.json` loses its two worldSettings entries and gains nothing; only the reason text of the gitSource spawn entry changed.
- **P6.**
  - The host op `snapshotFromFiles` confines reads for clone roots.
  - A junction pointing outside a clone is not followed, while a plain folder follows it (worldHost.test, diff 3544-3565).
  - The empty-folder rule stays in main's hook (mainIpcMemory test).
- **P13/R35.**
  - `stripUrlUserinfo` is applied in the registry, both in `upsert` and on read in `decorate` (worldGitSource.test diff 3378-3387; worldSources.test diff 4028-4055).
  - The map-project allow-list returns `NOT_A_PROJECT` (worldIpcSources.test diff 3761-3781).
  - `forbiddenFolderReal` resolves junctions and 8.3 short names, and handles the home and userData links (worldFolderSafety.test diff 3286-3313). It is applied to map-project, open-folder, pick-folder and build-it (worldIpcSources.test diff 3783-3800).
- **graphSnapshot.** It stays on main. An AST purity test, with an `initCodeGraph` control, pins that its call path is a pure in-memory read.
- **worldSettings.**
  - No Sync calls remain (source-regex test, diff 3856-3860).
  - `get()` returns the defaults until `ready()`, and `ready()` loads the file once.
  - Three quick sets produce one write (diff 3863-3886).
  - A set made before the load keeps its field (diff 3888-3896).
- **All 8 brief tests** are present: worldSettings x2, worldHost snapshot, mainIpcMemory unindexed root, worldCompile changed, new import edge, and no-cache, plus the graphSnapshot purity test.

⚠️ **Cannot verify from the diff alone:**

- **"Status and labelling run for the affected buildings only."** `labelAll` still keys off `input.changed`. Whether the status pass is scoped to changed buildings is not visible in the hunks. The controller should check the status call in `compileWorldStaged`.
- **The move of `sensitivePaths.ts` out of `sensitiveFileWatcher.ts`** (diff ~937) is not byte-verified as verbatim. The report says sensitiveFileWatcher coverage and tests match HEAD.
- **Snapshot source.** The brief says the host op "runs `discoverRepoFiles`". The host uses its own `gitListFiles` (`fileSnapshot.ts`) with the same `ls-files` semantics: it returns [] for a non-repo, as main does. That is an acceptable equivalent, because importing codeIngest into the host was deliberately avoided.

## Strengths

- `compileWorld` became a clean one-line wrapper over `compileWorldStaged`. Callers and return types are untouched.
- `buildGraphFor(root)` is shared between `code-graph:build` and the new `indexInBackground`, so there is no duplicated build logic. The background build is single-flight per key, never awaited, and logs its failures. Tests cover all three.
- The allowlist really got shorter. `nodeExecFile` gained `stdoutMax` instead of a second spawn site, so the host still has one audited spawn (worldGitSource.test diff 3410-3419).
- `isStageCache` is a careful shape check with a rejection table. A wrong-shape or torn stages file loads as null, which means a full compile (worldStore.test diff 4088-4099).
- The worldCompile tests are strong:
  - they check full equivalence (an incremental `out.doc` equals a full compile);
  - lines shift by +2 under a reused grouping;
  - they cover deleted, huge and new files, a tampered-grouping dedup, and the hash-keep path.
- Confinement and forbidden-folder bypass checks:
  - **Relative paths** are rejected by `absolute()`.
  - **UNC and `\\?\` paths** pass the lexical check but are caught after realpath.
  - **Trailing separators** are normalised by `resolve`.
  - **Case** is handled by `folderKey`, which lowercases on Windows.
  - **An unresolvable path** falls back to the lexical check, so there is no open failure.
- The worldSettings rewrite is solid. It coalesces writes, lets early sets win over the file, writes atomically with no leftover temp file, and offers `flush()` for tests. `llm` awaits `ready()` before reading consent.
- Test fixtures build userinfo from parts (`'u' + ':' + 'p'`), which keeps secret scanners quiet.

## Issues

### Critical (Must Fix)

None.

### Important (Should Fix)

**1. A stage cache goes stale across restarts and failed runs.** The cause sits in `src/main/world/compile.ts` (diff ~1374-1378, the `again` / `kept` logic) and the worldHost.ts scheduler (diff ~2364).

- **What is wrong.** A scheduler compile now re-reads only `changed`, and every other file keeps its cached hash, boundaries and imports without a hash check. Three gaps follow:
  - `notifyChanged` is dropped when no host is running ("the next compile catches up").
  - `WorldView.tsx:262-276` opens a stored world with `worldGet` only and does not compile it. I checked this because it decides whether a full compile ever runs again.
  - When a scheduler run fails (for example, `store.save` rejects), the scheduler swallows the error, the stages are not saved, and the changed list is lost.
- **Effect.** Files edited while the app was closed or the host was down (a `git pull` outside Termpolis, a branch switch), or files from a failed run, keep stale boundaries and imports indefinitely. The next watcher event re-reads only its own files, and a rename (an add plus a delete) is fine only if both paths arrive in `changed`. Before this change every compile re-read every file, so this is a regression, and the world shows wiring that no longer exists.
- **Fix.**
  - On the first scheduler run for a key in each host lifetime, and on the run after a failed one, compile with no `reread` and no `changed`. That path reads every file and keeps entries whose hash matches, so it is cheap and correct.
  - Alternatively, merge a failed run's `changed` list into the next run.
  - Add tests: (a) stages saved, a file edited behind the host, then a notifyChanged for a different file still picks up the edit; (b) a failed save followed by the next run re-reads the files from the failed run.

**2. `StageCache` carries no compiler or detector version.** The type is in `src/main/world/stageCache.ts` and the check in `isStageCache` (diff, new file, 73 lines).

- **What is wrong.** A cache entry is reused whenever the content hash is equal, and the grouping is reused whenever `structureHash` is equal. Nothing records which detector or `groupProject` version produced them.
- **Effect.** When a release changes a detector, adds a boundary kind, or changes the grouping rules, existing worlds keep the old scan and grouping for every unchanged file, even through an explicit RPC (full) compile. Fixes to detectors never reach users' existing worlds, and the failure is silent.
- **Fix.**
  - Add `version: number`, or a stamp derived from detector and grouping constants, to `StageCache`.
  - Make `isStageCache` (or `compileWorldStaged`) treat a mismatch as no cache.
  - Add a test that a cache with an old version compiles in full.

### Minor (Nice to Have)

**3. Clone `.git/config` keeps the userinfo** (implementer concern 4; gitSource clone path).

- **What is wrong.** The registry and the display are stripped, but a repo cloned from `https://user:secret@host/...` keeps that URL in the `origin` remote under userData. Ruling P13 covers "stored or shown", which the registry now meets, but the secret still lives on disk in a Termpolis-owned folder.
- **Fix.** After a successful clone, run `git remote set-url origin <stripped>` with the same `safetyFlags`, or pass the userinfo through `http.extraHeader` instead of in the URL. Add a test that reads the clone's config.

**4. Settings report the defaults until `ready()`** (implementer concern 3; `src/main/index.ts`, the `labelling: () => worldSettings.get().worldLabelling` callback).

- **What is wrong.** The callback is synchronous and feeds host `init`. In the first milliseconds after start it can report the default `true` while the user has turned labelling off.
- **Effect.** Low. Every labelling call goes through `llm`, which awaits `ready()`, and `worldClaudeExec` re-checks consent after that. The host can still briefly believe labelling is on (for progress stages and the follow-up compile).
- **Fix.** Make the init path `await worldSettings.ready()`, or send a `settings` message once `ready()` resolves.

**5. `regroupLines` can mismatch two boundaries with the same signature on one line** (`src/main/world/compile.ts`, `regroupLines`).

- **What is wrong.** `findIndex` returns the first match for both boundaries, and the dedup can then drop one.
- **Fix.** Consume each match: track the used indices.

**6. The first world is grouped by a simpler import reader** (implementer concern 5).

- **What is wrong.** The host snapshot uses the heuristic import extractor, not main's tree-sitter graph, so a first world can be grouped slightly differently.
- **Effect.** Low. `structureHash` includes `snap.fileImports`, so the world regroups once main's index lands, and positions carry over through `previous`.
- **Fix.** None needed beyond noting it.

**7. The report is inaccurate about a fallback** (`task-14-report.md:17`).

- **What is wrong.** The report says the snapshot "falls back to an async directory walk when git is missing or the folder is not a repo". `fileSnapshot.ts` has no walk: `gitListFiles` returns [] and the snapshot is empty, which matches main's `discoverRepoFiles`. Behaviour is fine, but the claim is false.
- **Fix.** Correct the report.

**8. The brief names the wrong allowlist path** (`task-14-brief.md:9`).

- **What is wrong.** The brief says `scripts/main-thread-allowlist.json`; the real file is `tests/electron/main-thread-allowlist.json`. Ruling P9 already settles this.
- **Fix.** Fix the plan text so later tasks don't chase the wrong path.

**9. A behaviour change is untested** (`src/main/world/ipc.ts`, map-project).

- **What is wrong.** Under `forbiddenFolderReal`, map-project now refuses roots under userData, including clone roots (diff 3785 shows `C:/ud/world/repos/abc` refused). This is probably intended, but no test or note says a clone can no longer be re-registered as a project.
- **Fix.** Confirm the intent, and add a one-line comment.

## Assessment

**Task quality:** Needs fixes

**Reasoning:** The main-thread work, confinement and P13 carry-ins are well built and well tested. However, the incremental cache trusts unchanged files with no hash check across restarts, missed watcher events and failed runs, and it has no version stamp to invalidate it when detectors change. Either gap can show a silently wrong world indefinitely. Both fixes are small: a full hash-checked read on a key's first scheduler run, and a version field in `StageCache`.
