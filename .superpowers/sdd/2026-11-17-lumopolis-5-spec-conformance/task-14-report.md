# Task 14 report: no main-thread stalls, incremental world compile

Status: DONE. Commit `195f0bc8` on main (pushed; tree clean).
Message: `lumopolis: no sync fs or code-graph build on main; compile re-reads only what changed`

## Removed from the main process

| What | Where | Now |
|---|---|---|
| `existsSync` + `readFileSync` (settings load) | `src/main/world/worldSettings.ts :: createWorldSettings > load` | `ready()` loads once with `fs/promises`; `get()` stays synchronous and answers defaults until it lands |
| `mkdirSync` (+ sync write) on every set | `worldSettings.ts :: createWorldSettings > set` | `set()` updates the cache and queues ONE async atomic write (tmp + rename); three quick sets = one write |
| Awaited `buildCodeGraph` in the world snapshot hook (list + parse a whole repo on main before a first world) | `src/main/index.ts` world client `snapshot` | `graphSnapshot` (pure in-memory) first; when empty, `worldClient.snapshotFromFiles(root)` builds the snapshot in the world host utility process, and main's own index starts in the background (`indexInBackground`, not awaited, one per graph key, failures logged) through the same `buildGraphFor` the `code-graph:build` handler uses (governed `whenNotShed`, async reads, clone-confined reader) |
| Allowlist lines | `tests/electron/main-thread-allowlist.json` | the two worldSettings groups removed (GONE). Nothing added. The one existing `gitSource.ts :: nodeExecFile > new Promise {spawn:1}` off-main entry now also covers `git ls-files`; only its reason text changed |

`index.ts` calls `void worldSettings.ready()` at startup; the LLM labelling path awaits `ready()` before reading settings.

The host snapshot runs `git ls-files` through `fileSnapshot.ts captureExec`. That now delegates to gitSource's `nodeExecFile`, which gained an optional `stdoutMax` (it collects stdout, fails past the cap, and reports `missing` on ENOENT). So the world host still has exactly one spawn site and the allowlist was not widened. There is no directory walk: when git is missing or the folder is not a repo, `gitListFiles` returns [] and the snapshot is empty, as main's `discoverRepoFiles` does (corrected in fix round 1). Files are filtered by the shared `codeFileFilter.ts`, and sensitive paths are skipped by `sensitivePaths.ts`; both were extracted so the host imports neither codeIngest nor sensitiveFileWatcher.

## Incremental compile path

- `StageCache = { files: Record<path, {hash, boundaries, imports}>, structureHash, grouping? }`, stored beside the world as `<world file>.stages.json` (atomic write). A cache with the wrong shape is ignored, which means a full compile.
- `compileWorldStaged(snapshot, prev, cache, changed?)` is new. `compileWorld`'s return type is unchanged.
  - With `changed`: only those files, plus any the cache lacks, are re-read. Every other file reuses its hash, boundaries and imports.
  - `structureHash` covers the file set and import edges. When it is equal, the stored grouping is reused. When an import edge changes, it regroups.
  - With no cache (a world from before this change), every file is read, the compile is full, and a cache is stored.
- The host: the first RPC compile reads every file and still reuses entries whose hashes are equal. Scheduler compiles pass the changed list. A follow-up compile with nothing changed reads nothing (`reread: []`).
- `worldStore.loadStages/saveStages` hold the cache. `annotations.ts` passes it through.

## Carry-ins (P13/R35), each tested

- https clone URLs have userinfo stripped (`stripUrlUserinfo`) before they are stored in the source registry or shown. Legacy entries are cleaned on every read.
- `world:map-project` checks for an absolute path, then the forbidden-folder rule, then an allow-list: a known folder or a project marker (`isProjectFolder`, at most 2000 entries read). Anything else is refused with `NOT_A_PROJECT`.
- The forbidden check resolves realpath first (`forbiddenFolderReal`) for root, home and userData, so junctions and 8.3 names are caught. It applies in map-project, open-folder, pick-folder and build-it.
- `snapshotFromFiles` keeps clone confinement. The empty-folder rule stays in main's hook: an empty snapshot is allowed only for a design-linked Build it folder; otherwise it throws `no source files found`. There is a junction test.
- `graphSnapshot` stays on main. An AST test pins that its call path reaches no fs, sqlite or db import and no `*Sync`. A control check confirms the same test catches `initCodeGraph`'s fs reads.

## Verification

- The 8 brief tests are present verbatim and pass (worldSettings, worldHost, mainIpcMemory x2, worldCompile x3).
- World suites: 60 files, 1364 passed, 1 skipped. `src/main/world/**` is at 100% for lines, functions and statements. Branches are 99.91%; the only gap is `labelContext.ts` 85-86, and it already existed at HEAD.
- Main suites: 1162 passed across mainThreadScan, mainThreadHotPaths, mainIpcMemory, cov-main-index, mainIndexBranchesA/B, mainTailCoverage, sensitiveFileWatcher, codeIngest, v1256Fixes, mainIpcSecurity, governorWiring, preload and worldHostImports. mainProcess: 245 passed.
- Coverage for sensitiveFileWatcher, codeIngest and sensitivePaths matches HEAD.
- TSC is clean on node, web and test. eslint: 0 errors, warnings only, which the repo already had.

## Concerns

1. The `labelContext.ts` 85-86 branch gap already existed and was left alone.
2. `src/main/codeIngest.ts` was CRLF at HEAD and is LF now, as the constraint requires. That makes the diff look larger than the change.
3. Until `worldSettings.ready()` resolves (milliseconds after start), `get()` answers the defaults. The LLM labelling path awaits `ready()`, so it is not affected.
4. Userinfo is stripped from the registry and the display only. A clone made from such a URL still has it in its own `.git/config` remote.
5. The host snapshot uses the heuristic import extractor, not main's tree-sitter graph. A first world can group slightly differently from later compiles once main's background index lands.

## Fix round 1

**I1, stale stage cache.** `HostState` gained `checked` (keys whose stages were read in full, with hashes checked, in this host's lifetime) and `carried` (the changed list of a failed run, per key).
- The first scheduler run for a key in a host's lifetime passes `reread = every snapshot file`. A file keeps its cached scan only when its hash matches, so an edit made while the app was closed is found even when the notify names another file.
- A run removes its key from `checked` before compiling and adds it back only after the save and the stage keep succeed. A failed run therefore leaves the next one doing a full, hash-checked read. Its changed list is also carried into the next run's list, so labels and status cover it.
- The RPC compile does the same around its first pass.
- `compileWorldStaged` also folds every file whose entry differs from the prior cache into `changed`. An edit found only by the full read is re-labelled and re-statused, not just re-scanned.
- Tests: worldHost "after a restart the first watcher recompile reads every file, so an edit made behind the host is found", and "after a failed watcher run the next one reads every file again, the failed run edits included". worldCompile "an unnamed edit found by a full read is re-labelled".

**I2, version stamp.** `STAGE_CACHE_VERSION = 1` in stageCache.ts, with a comment to bump it whenever detectors, grouping or the cache shape change.
- `isStageCache` rejects any other version (or none), so the cache reads as no cache and the compile runs in full.
- Tests: isStageCache rejection cases (no version, an older version), and compileWorldStaged "an old version means a full read and regroup".

**Status pass scope.** Before this round it was NOT scoped: `compileWorldStaged` ran status for every building. It is now scoped to the touched buildings (the same `touchedBuildings` helper labels use). That holds only when all four are true:
- the grouping was reused;
- there is a previous doc;
- `changed` is set;
- the stored hash of the test results equals the new one (the cache gained `tests`).

Otherwise every building gets status. An untouched building keeps its previous status and its claims, minus person-evidence claims. Tests cover kept, new test results, no changed list, and regrouped.

**Minor 3.** After a fresh clone whose url carries userinfo, `git remote set-url origin <url without userinfo>` runs with the same safety flags and env. The test builds the userinfo from parts and checks both the argument list and a real local repo's `.git/config`, which holds no userinfo.
- Note: the update path still fetches from origin. A clone made before this change keeps its origin until it is cloned fresh. A private repo cloned with userinfo can no longer update through origin. Such an update fails and the earlier clone stays in place.

**Minor 4.** index.ts: `void worldSettings.ready().then(tellWorldHostSettings)` tells a running host the loaded settings. It is a named function so the main-thread scan does not rename the existing `then` sites. Test: mainIpcMemory "once the world settings have loaded at startup, a running world host is told them".

**Minor 5.** `regroupLines` consumes each match. It tracks used (file, signature, index) entries, drops a grouping copy the old scan no longer explains, and keeps once any boundary the old scan never had. Tests: two same-signature boundaries on one line (they move together and match a full compile), and an old scan that held more copies than the new one.

**Minor 7.** The walk claim is corrected above. No walk exists, and an empty listing gives an empty snapshot, which matches `discoverRepoFiles`.

**Minor 9.** As intended, `world:map-project` refuses a clone root under userData. A one-line comment says so, and worldIpcSources has a test that refuses the root and its `src/` even when the home lists it as a git source.

**Also fixed.**
- mainIpcMemory used the shared temp folder as userData and never waited for its last queued settings write. A run could leave `worldAgent: codex` behind and fail 4 world tests in the next run (about half of the concurrent runs). Its `beforeAll` now removes that file first.
- worldLabelContext gained a test with the default readers, closing the 2 lines it left uncovered.

**Verification.**
- TSC passes on node, web and test.
- ESLint: 0 errors.
- World suites: 60 files, 1377 passing and 1 skipped. src/main/world is at 100% on every measure.
- main suites (mainIpcMemory, cov-main-index, mainIndexBranchesA/B, mainThreadHotPaths, mainThreadScan, mainThreadTimers, noMainThreadInstruments, worldHostImports, worldClient): 707/707, with a stale settings file deliberately seeded first.
- The allowlist was not widened.
- Mutation checks: removing the `checked` gate, the carry, the version check, or the consumed-index tracking each fails its test.
