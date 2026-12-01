# WP6 reviews

## Opus R3 review (ffbce543)

Verdict: LAND AFTER FIXES. Read-only review of `git diff 69c2b456 ffbce543`.

### BLOCKING
- **B1, R3-5 step 1 is triggered (codeGraph.ts:428, the codeGraphPerRepo.test.ts:245 test).** The empty-listing guard keeps a stale legacy graph indefinitely, and R3-3 confines only the source text. `code_search`, `code_callers`, `code_impact`, `resolveToken` and Explore's `symbol` still return the outside-linked file's path, symbol names, lines and edges. The R3-3 test asserts this itself (`hidden?.symbol.name === 'hidden'`). The brief says that case is BLOCKING, but it was recorded as FOLLOW-UP. Failure: a legacy graph whose project's git listing fails or comes back empty keeps serving `linked/secret.ts#hidden` on every launch. The R3-5 test uses an in-project path, so it never exercises step 1.

### IMPORTANT
- **I1, R3-6 has no evidence.** The diff has no timed test or harness, and no max-block numbers appear in the commits, progress.md or wp6-codex-review.md. The verdict can't be checked. The migration now runs the normal `fillGraph`, so only `rebuildEdges` (codeGraph.ts:444) and the synchronous `JSON.stringify` at persist (about line 584) are left to measure.
- **I2, R3-2 can still swap in mixed state (codeGraph.ts:467-481).** The fill reads a file and then awaits `extractFileTS`. A watcher edit that lands in that window is applied to `next`, and then overwritten by the fill's older content. A file deleted in that window comes back. The large-file branch (line 472) skips `removeFile`, so symbols a watcher added stay next to `[]` imports. All of this is saved as version 2, so nothing rebuilds it. The tests only edit files the fill has not yet read.
- **I3, governorWiring (test line 23, line 74) is static and can be fooled.** `callsTo` matches only a bare identifier, so an `as` alias, `const b = buildCodeGraph`, a namespace call (`cg.buildCodeGraph(...)`) or passing it as a callback are all invisible to it. A real second path already exists: `reindexWatchedChange` (index.ts:2990) falls back to `reindexRepoGraph` (codeGraph.ts:374), which runs a full sweep with no pause. That contradicts the test's claim that "no sweep in index.ts runs unpaused".

### NIT
- R3-1 is tested in two halves: the loader in codeGraphPerRepo, and the wiring in mainIpcMemory with `graphStale` mocked. No single test takes a version-3 graph on disk all the way to a world. The guard does cover every SymbolRec field (id, name, kind, file, lang, startLine, endLine, refs) and the import tuples.
- R3-4 uses a real `git worktree add` (beside the repo and nested inside it). That's sound. Its world half reads with plain fs rather than `confinedReader`.
- The R3-5 comment (test line 268) sits above an R3-1 test.
- The Codex note about `Repo`/`repo` sharing a key is not an escape: both are folders the user opened.

### Confirmed
- Every read made from a graph path goes through a confined reader: Explore (IPC and MCP use `projectSource`), builds, the watcher, `reindexRepoGraph` and ingest. `codeOutline` reads only a path the agent supplies, and only to count lines.
- `topDir`'s null branch is unreachable. It has one private caller, and `root` is either `''` or a dir the file was just checked to start with.

## Opus R4 delta review (ffbce543..38cd2c00)

Verdict: LAND AFTER FIXES. This is a read-only review of `git diff ffbce543 38cd2c00` (origin/batch/wp6). Line numbers are at 38cd2c00. Counts: 0 BLOCKING, 4 IMPORTANT (I1-I4), 7 NIT.

### BLOCKING
- None.

### IMPORTANT
- **I1, an edit to a project with no graph creates a partial graph that is not stale (codeGraph.ts:652; :279, :281, :337).**
  - **Defect.** W4-1 and W4-4 now leave a project with no graph in three cases:
    - a graph saved in another format (:279);
    - a graph of the wrong shape (:281);
    - a legacy graph that confinement empties (:337 installs nothing).
  - **What happens next.**
    - `reindexPathsImpl` calls `stateFor(key)` (:652). That registers a fresh graph that is not stale and holds only the edited file(s).
    - `persistCodeGraph` (:715) saves it as version 2.
    - The world gate (index.ts:2961) takes any graph that is not stale and has files as the whole project. So the background build (index.ts:2966) never runs, and the partial graph survives every restart.
  - **Before this delta.** At ffbce543 the first two cases were kept as stale graphs, so an edit went into a stale graph and the world listed the folder.
  - **Scenario.** A user upgrades. Their legacy graph's files all resolve through a junction that leads outside the folder, or the saved file is v3. The watcher starts (index.ts:3052, or code ingest) and they save one file. From then on Lumopolis maps that one file.
  - **Test.** The test "W4-1: gives way to a later load and to a build" pins this: its last step expects `['sea']` after `indexFileContent`, and it never checks `graphStale`.
  - **Fix, either one.**
    - A re-index of a key with no graph registers that graph as stale, so only a full build clears `stale`.
    - Or the watcher skips a key that has no graph until a build.
  - The same fix closes the older hole for a watched folder that was never built.
- **I2, Explore has no source for a graph saved before version 2 until a build or a watched edit (codeGraph.ts:818, :835-837). Needs a ruling.**
  - **Defect.**
    - A legacy graph never sets `roots` (:285-293), so `projectSource(undefined)` rejects and `code_explore` returns `source: ''`. Both callers are affected: MCP (index.ts:2802) and IPC (index.ts:5050).
    - `buildGraphFor` runs only from the world fallback and the `code-graph:build` IPC.
    - A new watch sets nothing until its first event.
  - **Before this delta.** At ffbce543 Explore read the source for these graphs. Every release on main saved graphs with no version, so every upgrading user hits this.
  - **Scenario.** An agent calls `code_explore` on a project indexed by 1.6x. It gets the symbol and its edges but no body, until the user opens that folder's world or edits a file in it.
  - **Fix.** Set `roots` when a watch starts, from the folder the user opened. Or record a ruling that an empty source until the first build is acceptable. (See I3: the root must not be repointed for a case variant.)
- **I3, W4-3 doesn't hold in production: the watcher and builds repoint `roots` (codeGraph.ts:689, :529).** This confirms Codex :689 and goes wider.
  - **Defect.** Both of these overwrite the root for the shared folded key with whichever folder acted last:
    - `reindexWatchedChange` runs `roots.set(graphKeyForRoot(root), root)` on every event;
    - `buildCodeGraphImpl` runs `roots.set(projectKey, deps.root)`.
  - **Scenario.** The case-sensitive volume of the W4-3 test: the folders `repo` and `Repo`, whose keys fold to one.
    - The user opens both.
    - A watched edit, or a build, under `Repo` makes Explore for that key read inside `Repo`. That shared key is also what `repo`'s terminal and world query.
    - So `secretFn`'s body is served, which is exactly what W4-3 exists to stop.
  - **Test gap.** The W4-3 test (codeGraphPerRepo.test.ts:427) indexes `Repo` through `reindexPaths` directly, so neither of the paths above is covered.
  - **Severity.** Both folders were opened by the user, so this isn't a disclosure outside what the user indexed. But W4-3 was a must-fix, and its stated property fails on the production path.
  - **Fix.** Let a key have one root: the first one set, or reject a second root that differs only in case. Even better, don't fold keys on a case-sensitive volume. Then add tests through `reindexWatchedChange` and a second `buildCodeGraph`.
- **I4, a file the watcher indexes while the build is still listing is lost at the swap (codeGraph.ts:534-548).** This confirms Codex :548. It is from before this delta (R3-2), but it is still in WP6 scope.
  - **Defect.** `filling` is registered only after `await deps.listFiles()` returns. A watcher re-index during the listing goes into the live graph only. If git took its listing before the file existed, the fill lacks it and the swap (:560) drops it. The result is saved as version 2.
  - **Scenario.** The listing (`--others` includes untracked files) takes a few seconds on a large repo. The user creates `src/new.ts`, and the debounced watcher indexes it inside that window. After the swap, `new.ts` is missing from search, callers and the world. It stays missing across restarts until its next edit or the next full build.
  - **Fix.** Register the fill and its revisions before `listFiles`. The swap then keeps the watcher's entry for a path that isn't listed. Then add a red test that holds the listing.

### NIT
- **The Import Memory reload clears `roots` while a build may be in flight (index.ts:3299, codeGraph.ts:258).** That build saves its graph without `root` (:714), so Explore has no source for the project until the next build or watched edit.
- **A re-index that started before an Import Memory reload discards the reloaded legacy graph (:631, :652, :337).**
  - The re-index has already passed `await loading.get(key)` when the reload starts a new confinement.
  - Its `stateFor` then registers a one-file graph, and `!graphs.has(key)` makes the confinement throw the reloaded graph away.
  - This is the same root cause as I1, and the same fix closes it.
- **`confineSaved` has no timeout and runs `realpath` one file at a time (:322-335).**
  - A legacy graph under a mount that hangs holds `loading` open, and every build (:532) and every edit (:631) of that key waits on it.
  - A rejection would surface uncaught through both of those `await`s. It can't reject today, but nothing guards against it.
- **Confinement uses where a path resolves now, not where it resolved when the legacy build read it.** If a link has since been pointed back inside, symbols read from outside are kept until the background build replaces them. The risk is low.
- **`codeGraphReady` (:345) is exported but only tests use it.** Mark it as a test seam.
- **The governor (governorWiring.test.ts) misses three forms:**
  - a quoted key (`'pause': …`) or a computed key placed after the real pause (:51, Codex LOW);
  - a computed element access with a key that isn't a literal;
  - `require('./codeGraph')` bound to a namespace.
  None of these appears in src, and each needs a deliberate dodge. The fix: resolve string-literal names, reject computed keys, and flag `require` of `./codeGraph`.
- **Three tests pass at ffbce543 but are not labelled as pins:**
  - codeGraphSwap.test.ts, "an edit made before the fill reads a file is overwritten by the fill" (the fill overwrote the edit at base too);
  - codeGraph.test.ts, "a watched change makes its folder the project root that Explore reads inside" (at base, the root came from the saved path);
  - codeGraphSwap.test.ts, the W4-1 build-wins race. It is red at base only because `codeGraphReady` doesn't exist there.
  Label them as pins.

### Confirmed
- **W4-1: a graph saved before version 2 is never served before it is confined.**
  - `readState` and `readStates` return `EMPTY` and never register a graph (:146-155).
  - `graphStale` is true while `loading` holds the key (:524-526).
  - Every query path reads through `readState`: search, callers, impact, resolveToken, Explore, `ALL_REPOS`, `fileSymbols` and `graphSnapshot`.
  - The W4-1 test covers all five query paths, using a junction that leads outside the project and the unkeyed graph.
- **The build waits for confinement correctly.**
  - It awaits only while a confinement is running. Otherwise the listing starts in the same turn.
  - A build that swaps during a load wins (`gen === loadGen && !graphs.has(key)`, :337).
  - A reload leaves the old job's `finally` alone (:339).
  - It can wait forever only on a mount that hangs (see NIT).
- **An empty discovery writes nothing.**
  - It returns before any fill or persist.
  - The guard counts symbols OR imports.
  - The counting test asserts 0 reads, 0 parses and 0 writes.
- **W4-2: the fill drops its result for any path the watcher changed after the fill read it.**
  - A path's revision moves only while a fill runs (:653-659).
  - The large-file branch calls `removeFile`.
  - Revisions are cleared only when the last overlapping fill ends.
  - The red tests cover: an edit and a delete during the parse, a large file the watcher had given symbols, and overlapping builds.
- **W4-4: what a saved graph is gets decided before any record is inserted (:279, :281).**
  - Duplicate ids are rejected.
  - A kind outside the known set is rejected. The kind lookup uses a null-prototype Record, so `toString` is rejected too.
  - A line range with start < 1 or end < start is rejected.
  - Each case is tested with a control.
  - The end-to-end test uses a real v3 graph, with `graphStale`, `graphSweeping` and `graphSnapshot` all real. It gets a listed world, then a saved v2 graph with its `root`, then a compile served from the graph.
- **W4-5: `reindexRepoGraph` passes `pause: () => sweepPause()` (:483-488).**
  - The test that 20 files give 1 pause is red at base.
  - The AST governor scans all of src.
  - Its control mutants turn the test red for each of: an alias, a bound copy, a namespace call, a lookup, a callback, a re-export, an export-all, an unpaused call and an overridden pause.
- **The R3-4 worktree test now reads through `confinedReader`.** The R3-2/W4-1 pin is labelled.

### Codex R4 claims
I checked each claim against the code at 38cd2c00 myself. The severity is mine.
- **HIGH :323 (legacy confinement uses the folded key): real, LOW.**
  - `projectFolderOf` accepts any ancestor whose folded key matches. On a case-sensitive macOS volume, a legacy graph that the old shared-key watcher filled from both `repo` and `Repo` keeps both halves.
  - What gets out is names, lines and paths of a sibling folder the user also opened and indexed. No source is read: legacy graphs have no root (I2).
  - Scenario: a case-sensitive APFS volume, both folders indexed by 1.6x, then search from `repo` lists `Repo`'s symbols.
  - Fixing I3's single-root rule and deferring legacy graphs until a build names their root closes it.
- **HIGH :285 (v2 records published without path checks): real in mechanism, LOW.**
  - A v2 graph is written only by a current build from a confined listing.
  - Changing one takes a tampered userData file, or a brain archive the user imports. Either way the only paths that come out are ones the file itself supplies.
  - A missing or mismatched root means no source read (:289, :835).
  - No realistic failure.
- **HIGH :689 (the watcher repoints `roots` for a case variant): real, IMPORTANT. See I3.** It is new in this delta, and builds (:529) repoint it the same way. The scenario is in I3.
- **HIGH :548 (the fill registers after `listFiles`): real, IMPORTANT. See I4.** It dates from R3-2, not this delta. The scenario is in I4.
- **HIGH :560 (a build or watcher from before a reload overwrites it): partly real, LOW.**
  - A build that finishes after the reload installs a fresh full build, which is harmless.
  - The harmful variant is a re-index that started before the reload. It registers a one-file graph that blocks the reloaded confinement (see NIT).
  - The `filling`/`revisions` deletion needs `_resetCodeGraphForTests`, so it is test-only.
- **HIGH :717 (one shared `.tmp` for concurrent saves): real, from before this delta. LOW on its own, MED combined with I1.**
  - A watcher persist that serialized the old live graph can rename after the build's persist. The disk then holds the older graph as v2, and the next launch serves it as current.
  - Two large writes can also interleave into invalid JSON. That file is skipped at load, and I1 then lets the next edit plant a one-file graph.
  - Fix: chain the saves per key, or give each its own temp name.
- **MED :242 (duplicate import paths pass the guard): real, NIT.** No build writes duplicates. The only effect is which import list wins, and nothing outside the project gets out.
- **MED mainIpcMemory.test.ts:4492 (no reload of the saved file): real, NIT.** The test meets the brief (a real graph, `graphStale` not mocked, a fallback world, version 2 saved, then served). Loading the written payload with `initCodeGraph` would close the gap cheaply.
- **LOW governorWiring.test.ts:51 (a quoted or computed `pause` key): real, LOW.** `getText()` keeps the quotes, so a later `'pause': async () => {}` overrides the real pause and the test still passes. It is listed under NIT.
- **On Codex's verdict.** I don't agree with DO NOT LAND. None of these claims leaks anything outside the folders the user opened, and none corrupts a graph past what the next full build repairs. I3 and I4, and I1 from my own findings, should be fixed in the delta round before landing.

## Opus R5 delta review (38cd2c00..493a03fd)

Single commit 493a03fd on origin/batch/wp6, 13 files, +1585/-139. Read with `git show` / `git diff` only; nothing run. All line numbers are at 493a03fd (`src/main/codeGraph.ts` unless named).

**Verdict: LAND AFTER FIXES: 0 BLOCKING, 1 IMPORTANT, 10 NIT.** Every W5 item and every "also fix" item is in the code with a test that goes red if the fix is reverted. The delta adds one new wrong-answer path: the startup rebuild chain moves the default project to a historical repo.

### Per-item check

| Item | Fixed at 493a03fd | Test that reds on revert, and why |
|---|---|---|
| W5-1 no one-file current graph | yes: `reindexPathsImpl` writes only to the live graph and the states being filled (887-893); `reindexWatchedChange` starts `reindexRepoGraph(root)` when there is no graph and no fill (925-927); `stateFor` is gone from the path | codeGraphW5.test.ts:160-169: expects both files, `stale:false` and a v2 save with its root; base made a one-file graph of the edited file |
| W5-2 legacy load: rebuild, Explore says indexing | yes: `confineSaved` schedules the rebuild (392); `indexingNow` (534-536); `codeExplore` returns `indexing:true` with an empty source (1061-1063); `exploreOrWaiting` (553-557) is wired into IPC and MCP (index.ts:2804, 5058) | codeGraphW5.test.ts:173-192: indexing, then the source once the build lands; base had no `rebuild` option and no flag |
| W5-3 only the owner sets roots | yes: `claimRoot`/`claimFrom` (464-481), checked in the build (765) and the watcher (921), re-claimed after a reload (791-794); `openedInPane` outranks (494-507), called by the world snapshot (index.ts:2958-2961) | codeGraphW5.test.ts:249-305 (Linux) and 452-605 (every OS) go through `reindexWatchedChange` and `buildCodeGraph`; codeGraphPerRepo.test.ts W4-3 now also drives both production paths and expects `codeExplore('secretFn')` null. At base the sibling's watcher edit repointed the root |
| W5-4 fill registered before the listing | yes: 757-760, before the claim and `listFiles` | codeGraphW5.test.ts:308-321: a file made and indexed during a held listing is in the swapped graph and the saved one; base registered the fill after the listing |
| W5-5 legacy graph with a case-variant sibling | yes, with a deviation (N1): grouping by real path (379-385), `alone` (386), unplaced (387-390), `hasSibling` (428-441) | codeGraphW5.test.ts:325-380 and 820-857; base installed it confined |
| :717 own temp name | yes: `${target}.${pid}.${++persistSeq}.tmp` (958) | codeGraphW5.test.ts cheap items: two unique names, no leftover `.tmp`; base used one shared name |
| :285 v2 paths confined at load | yes: `confineSaved` for v2 (319); root taken only if its key matches (316) | :285 junction test plus pin C285-root-any-key; base installed v2 graphs unchecked |
| :560 finally clears only its own fill | yes: 782-786 (`fill.states.delete(next)`, `filling.get(projectKey) === fill`) | :560 test, a reset during the fill; base deleted the key's fill outright |
| :242 duplicate import keys | yes: `savedRecords` `files` Set (262-266) | :242 test; base accepted the second entry |
| mainIpcMemory malformed v3 | yes: the saved text is reloaded with the real `initCodeGraph`, then `codeGraphReady`, and asserted `stale:false`, files and names, and the world serves it without listing | mainIpcMemory.test.ts:4517-4528 |
| governorWiring pause check | yes: `propertyName` reads quoted, computed-literal and numeric keys, and a non-literal computed key fails closed; a second `pause` fails; `require('./codeGraph')` and `import('../codeGraph')` are faults | governorWiring.test.ts: `quotedPause`, `computedPause`, `computedKey`, `secondPause`, `required`, `imported`, each must fault, plus a control with other quoted/computed keys that must not |
| W4-3 Linux-only comment | yes: codeGraphPerRepo.test.ts:442-444 | n/a |
| R4 NIT pins labelled | yes: codeGraphSwap.test.ts ("A regression pin (R4 NIT)") twice; the eight `pin:` tests at codeGraphW5.test.ts:607-735 | n/a |

### IMPORTANT
- **I1 (new): the startup rebuild chain moves `activeKey`, so every code tool that names no project answers about a historical repo.**
  - Where: `scheduleRebuild` (445-459), called from `confineSaved` (371, 392) for every legacy graph and every v2 graph that confinement empties. It runs `indexInBackground` → `buildGraphFor` → `buildCodeGraphImpl`, which sets `activeKey = projectKey` at 752, before the claim check (765) too, so a refused build also moves it.
  - Who reads it: the MCP `code_search`, `code_callers`, `code_callees`, `code_impact` and `code_explore` (via `exploreOrWaiting` → `graphWaiting(activeKey)`, 545), and the panel's IPC search, callers, impact and explore (index.ts:2804-2807, 5058-5062), all pass no key.
  - Scenario: David upgrades with saved legacy graphs of repos A, B and C. He opens project P; its world build sets `activeKey = P`. The paused chain then rebuilds A, B and C one after another and each sets `activeKey`. An agent in P calls `code_search('parse')` or `code_callers('foo')` and silently gets C's symbols and callers, or Explore says C is "Still being indexed." This can happen mid-session, after P was built, because the chain waits on `sweepPause`.
  - Before the delta: `activeKey` was `''` at startup and changed only on builds the user started (a world open, Rebuild, ingest), so the default was the last project the user touched, or empty.
  - Recovery: Rebuild or open P's world again (sets `activeKey = P`) until the chain's next build. That makes it IMPORTANT, not BLOCKING.
  - Fix: a background rebuild should not set `activeKey` (pass a flag, or set it in the user-started callers), and set it only after the claim passes.

### NIT
- **N1 (new, ruling needed): W5-5 does not always go to W5-2's rebuild, as the brief says.**
  - A legacy graph naming two folders (`named.length > 1`) is unplaced and never rebuilt (392 runs only for one named folder); the test at codeGraphW5.test.ts:839-857 pins that. Explore says "Not indexed yet. Open it in a terminal, then click Rebuild." (CodeGraphPanel.tsx), which is the recovery.
  - A graph naming one folder with a sibling beside it is unplaced and also rebuilt from `named[0]` (387-392). Reasonable, since the graph's own paths name the folder, but the brief's ruling covered neither case explicitly.
- **N2 (new): `indexInBackground` dedupes by key (index.ts:2783-2794), so a set-aside never starts the pane folder's build while a sibling's build is in flight.**
  - Scenario (case-sensitive volume): sibling `Repo`'s world build is running; the pane opens `repo`, `openedInPane` moves the aside epoch, and the world's `indexInBackground(repo)` gets the running `Repo` promise back. That build then installs nothing (788). No graph for the key until the next watcher event or world open. Recovery: Rebuild.
- **N3 (new): the fill is registered before the claim and the listing (757-760), so a build that is refused or lists nothing swallows a watcher edit.**
  - `reindexWatchedChange` sees `filling.has(key)` and skips the full build (925-927); the edit goes into a state that is thrown away (784-785). The project stays unindexed until the next file event. Transient.
- **N4 (part new, part from before): persist temp files.**
  - New: a crash between write and rename now leaves an orphaned `code-graph-<key>.json.<pid>.<n>.tmp` in userData per crash; the old single `.tmp` was overwritten next time. Nothing sweeps them.
  - From before: an older snapshot's rename can still land last (958 onward): unique names fix the interleaving, not the order.
- **N5 (new): a v2 graph with no root, or a root whose key does not match, is confined by `projectFolderOf` (327-334) and installed current with no claim.** Explore then returns an empty source with no `indexing` flag until a watcher event or build claims the key. Only dev builds wrote such files.
- **N6 (new): one hung listing holds the whole rebuild chain.** `rebuildChain` runs builds one after another (449); a `discoverRepoFiles` on a hung mount never settles, so every later key stays in `rebuilding` and reads "Still being indexed." until the user builds it (a user build claims the root, and `indexingNow` needs no root). Also a one-time full sweep of every historical repo after upgrade (paused, but real disk and CPU).
- **N7 (new): a v2 graph whose folder was deleted is rebuilt at every launch.** `confineSaved` empties it, `scheduleRebuild(savedRoot)` runs, the listing fails or is empty, and the build returns early (775-780) without removing the saved file, so the same failed build repeats on the next launch. Cheap, but never ends.
- **N8 (new, accepted in a comment): `openedInPane` on a slow share.** If the stat to compare the old owner with the pane's folder takes longer than `ms` (3000), the same folder is treated as another one: its graph is set aside and rebuilt.
- **N9 (new): `hasSibling` (428-441) counts an entry with the same key whose stat is denied as a sibling,** so a legacy graph beside such an entry is unplaced (not installed) instead of being installed stale. It is still rebuilt (392), so the window is only until the build lands.
- **N10 (tests): a few tests pass at base without a `pin:` title.**
  - codeGraph.test.ts "a watched change makes its folder the project root that Explore reads inside" passes at base (base made a one-file graph with the root). It is called a regression pin in a comment, not in its title.
  - Most codeGraphW5.test.ts tests are red at base partly because `openedInPane`, `graphWaiting`, `graphLoaded` and `exploreOrWaiting` do not exist there; the behavioural ones listed above are red on their assertions too.

### Confirmed
- **No exposure outside an opened folder:**
  - Confinement compares canonical real paths exactly (`insideReal`, folderSafety.ts:132-138), for v2 and legacy graphs alike.
  - In-repo symlinks are kept, since both real paths are inside, as a build reads them. A link out of the folder is dropped (:285 test).
  - `refusedBy` (747-749) returns the owner's base name, never its path.
- **No regression on default volumes:** on case-folding NTFS and APFS, `sameFolder` (417-424, dev and ino) makes every spelling one folder. So a claim, a sibling check or a pane open with another spelling never refuses or sets aside the user's own project.
- **"Indexing" always clears:**
  - `rebuilding` is removed in the gen-guarded finally (456), and by `initCodeGraph` and `openedInPane`. Separately from that, `indexingNow` is false once a root is claimed (534).
  - The only state that never clears is a build that never settles (N6).
- **No watcher/build race lost:** the W5-4 fill and the R3-2/W4-2 revisions cover an edit made during the listing, the fill and the swap. The re-claim at 791-794 handles a reload during the build (codeGraphW5.test.ts:477-507).
- **Persist:** `persistCodeGraph` writes nothing with no graph (944; pin W51-persist-makes). A stale graph is saved with no version, so it is rebuilt next launch.
- **R4 NITs:**
  - The reload forgetting the claim: re-claimed at 791-794, tested.
  - A re-index before the reload: `stateFor` is gone from the path.
  - `confineSaved` with no timeout: readers are bounded by `graphLoaded(…, GRAPH_LOAD_WAIT_MS)` (1049, index.ts:2958-2961), tested with fake timers in codeGraphW5.test.ts:870-907 and mainIpcMemory.test.ts.
  - `codeGraphReady` is marked as a test seam.
  - Both swap pins are labelled.
- **Renderer:**
  - CodeGraphPanel handles `waiting` and `caseVariantOf` and shows the `code-graph-indexing` note.
  - The types add `caseVariantOf?`, `indexing?` and `CodeExploreWaiting`.
  - `mcpServer.ts:1622` passes the waiting object through unchanged.

## Opus R6 delta review (493a03fd..e731b99e)

Single commit e731b99e on origin/batch/wp6 (= origin/wip/wp6-ci), 5 files, +486/-20. Read with `git show` / `git diff`; CI read with `gh run view`. Nothing run locally. Line numbers are at e731b99e (`src/main/codeGraph.ts` unless named). The green and coverage runs are at 0659ece1, whose tree is identical to e731b99e (`git diff --stat e731b99e 0659ece1` is empty).

**Verdict: LAND AFTER FIXES: 0 BLOCKING, 1 IMPORTANT, 6 NIT.** Every R6 must-fix item is closed as the brief worded it, and each has a test that went red at 138bce00 or is killed by a mutant. The one IMPORTANT finding predates R6. It is the I1 symptom (another repo's answers mid-session) through a path the brief did not list: the watcher's full re-sweep. The fix is one flag. If the lead records it as a follow-up instead, the verdict is LAND.

### Per-item check

| Item | Closed? | Evidence, and the failing input I tried |
|---|---|---|
| W6-1 background rebuild never moves `activeKey`; a user build sets it only after its claim | yes | `activate` is called at 826, after the claim at 822-823 and only if `background !== true`. Both load sites pass `rebuildInBackground` (index.ts:3316, 5446), which goes `indexInBackground(root, true)` → `buildGraphFor(root, true)` → `background` in deps (2780). A refused build returns at 823, before 826. A user world that joins a load's build of the same folder activates through `activateAfter` (2790, 1323-1332), which re-checks the claim and gives way to later user work (`userSeq`). Tried: P built, then Q's queued legacy rebuild lands (test 1); P's build held while Q lands (test 2); refused build (test 3); join, then a later user build (activateAfter test 2). All hold. Residual: see I1 and N5. |
| W6-2 the pane folder gets its own build, never the sibling's promise | yes | `running?.root === root` is the only join (2790). A sibling's entry chains `start` after `running.run` (2794), which never rejects (2796 catch). The `finally` deletes only its own entry (2797). Tried: a third call for the sibling while the pane's build is queued. It chains again and is then refused by the claim, which is harmless. Residual: N2. |
| W6-3 a build that installs nothing keeps a watcher edit | yes for every edit applied before the build ends | `fill.edits++` at 953. `replayEdits` runs in the outer `finally` (797-799) when `next` was not installed, and starts `reindexWatchedChange(root, [], …)` (814). Claim (`cur === root`, sync) → `files.length === 0` → `reindexRepoGraph(root)` at 987-988, with `pause: sweepPause` (734-738). **The claim that the replay at 814 reaches 987-988 and starts the paused full build of the claimed root is confirmed.** Termination: a replay build that lists nothing replays only if a new edit arrived (test "re-runs it once … no third"). Residual: N1 (an edit in flight when the build ends). |
| W6-4 a gone folder's saved graph is removed | yes, for v2 | 482-484: `pending()` is checked before and after `isGone(at)`, which is true only on ENOENT (516-518), so EACCES and EPERM keep the file (pin tests). Tried: a user build installing between the checks (pending goes false, nothing is removed), a reload (gen check), and a pane set-aside (asides check). All safe. Residual: N3 (an unmounted volume reads as ENOENT) and N4 (legacy). |
| W6-5 orphaned temp files removed, live ones kept | yes | `removeIfOrphan` (342-349) runs only for names that fail `GRAPH_FILE_RE` and match `GRAPH_TMP_RE`, which matches persist's `${target}.${pid}.${seq}.tmp` (1020). Its own pid returns early. **The 10-minute guard is confirmed:** `Date.now() - st.mtimeMs > ORPHAN_TMP_AGE_MS`, with the constant 10 * 60_000 (155). **The `.catch` at 348 is confirmed:** a denied stat or a lost unlink race is swallowed, and the load goes on (tested in 0659ece1, mutants W65-no-catch, catch-rethrows and catch-unlinks killed). Tried: a crash and relaunch within 10 minutes (the orphan stays until a later load), and pid reuse after a reboot (an orphan with the current pid is skipped this launch and removed at the next). Both only delay removal. Nothing live is ever removed. |
| W6-5 single-instance lock claim | true, with wrong line numbers | The lock is at **index.ts:4495**, not 4486. The `else` opens at 4500, not 4488-4490. The startup `initCodeGraph` is at **5446**, inside `app.whenReady().then(` (4532), so it is inside the else. The brief's numbers are the 493a03fd ones (+9 lines since). The other call, `brain:import` (3316), is an IPC handler registered at module level. Only the lock holder's window can invoke it. |
| W6-6 pins labelled | yes | codeGraph.test.ts:276 `pin:`. The new base-passing tests are labelled: W6-3 "no edit is one build", the two W6-4 "folder that is there" tests, and mainIpcMemory "first world's index and Rebuild". |
| Types-only claim (renderer `types/index.ts`) | true | The file is not in 493a03fd..e731b99e. In 38cd2c00..e731b99e it has 9 `+` lines: three `/** */` comments, `caseVariantOf?: string`, `indexing?: true`, a moved `}`, `export interface CodeExploreWaiting {`, `waiting: 'indexing' \| 'not-indexed'`, and the widened `codeGraphExplore` return type. All are comments or type declarations; nothing emits JS. `--types-only` is valid for it. |

### Gates spot-checked

| Claim | Found |
|---|---|
| red 46550456695: 16 failures per OS, exactly the W6 tests | Confirmed at 138bce00 (493a03fd src + R6 tests). Windows, macOS and ubuntu each fail the same 16: 12 in codeGraphW5 and 4 in mainIpcMemory. These are all the new non-pin tests. Three of them (the activateAfter block) are red only by `TypeError: activateAfter is not a function`. Their behaviour is covered by the killed mutants W61-join-no-seq and W61-join-no-claim. The W6-5 denied-stat test was added after the red run (0659ece1). It would be red at base, and three mutants back it. |
| green2 46568955834 | success on ubuntu, windows and macOS at 0659ece1 (tree = e731b99e) |
| mutants 46566213784 / 46566217516 | summaries `{"total":18,"killed":18,"survived":0,"invalid":0}` on both OSes at c033d5a0 |
| mutants 46569091697 / 46569095477 | `{"total":3,"killed":3,"survived":0,"invalid":0}` on both OSes at bd7966ba |
| coverage 46568959938 | success (windows; codeGraph.ts 97.87% lines, 91.9% branch). The changedcov exit codes are not in the run log, so I did not verify them. |
| CI-1 46569231866 | `Tests` on wip/wp6-ci at e731b99e, pull_request: every job is success (unit ×3, static, e2e-full 1-7, e2e-windows 1-7, macOS smoke and lumopolis, export-page ×3, installer-update, package-verify and the others). |

### IMPORTANT
- **I1: a watcher's full re-sweep still moves `activeKey`, so the commit title's "only a build the user started moves the active project" does not hold.**
  - Where: `reindexRepoGraph` (734-738) builds with no `background` flag, so `fillAndSwap` activates its key at 826.
  - What triggers it: `reindexWatchedChange` calls it on every full fallback:
    - an empty change set (987);
    - any throw (994-995);
    - no graph and no fill (W5-1);
    - the W6-3 replay (814).
  - codeWatch sends an empty change set when more than 2048 files change (`MAX_PENDING_FILES`), when the watch overflows, and for the "nested repository learned" re-sweep (HOLD-B).
  - Failing input: David ingests repos C and P (both watched), then Rebuilds P, so P is active. An agent in another terminal runs `git checkout big-branch` in C (more than 2048 files change), or clones into C's `.cache/`. C's watcher re-sweeps, `activeKey = C`, and `code_search` / `code_callers` / Explore with no project named answer from C. This is the same symptom the lead ruled below the 2.0 bar in R5.
  - Predates WP6: 38cd2c00 also set `activeKey` at the top of every build. That is why it is IMPORTANT and not BLOCKING.
  - Fix: pass `background: true` in `reindexRepoGraph`. The watcher test that names its key (codeGraph.test.ts:276) does not depend on `activeKey`. Alternatively, the lead records it as a follow-up.

### NIT
- **N1: W6-3 still swallows an edit that is in flight when the build ends.**
  - What happens: `reindexWatchedChange` decides "a build is filling" at 987, then `reindexPathsImpl` reads and parses the files (`await readFile`, `await extractFileTS`). It looks up `filling.get(key)` only at 948-949. If the build ended in between (refused, or an empty or failed listing), the fill is gone, so `fill.edits` is never incremented, and `replayEdits` has already run with an unchanged count. The edit goes to no graph.
  - Failing input: a folder on a slow share. A refused build's `claimFrom` stats take seconds, and the watcher's edit, decided during them, reads the edited file from the same share and lands after the refusal.
  - Transient: the next edit recovers it.
  - Fix: in `reindexPathsImpl`, when there is neither `live` nor `fill` at apply time, start `reindexRepoGraph(root)` as 987 does.
- **N2: W6-2 compares roots as strings, so two spellings of one folder now build twice.**
  - Failing input: on Windows a load rebuild of `C:\repos\App` is running, and the world opens `c:\repos\app` (the drive-letter case often differs).
  - `openedInPane` finds them the same folder and sets nothing aside, but `running.root !== root`, so a second full, paused sweep is chained after the first. At 493a03fd it was joined.
  - Not wrong, only wasted work.
  - Fix: join when `sameFolder`, or compare `path.normalize` plus the platform's case fold.
- **N3: W6-4 reads an unmounted volume as gone.**
  - `fs.access('E:\\repo')` with the USB drive out, or `/Volumes/Ext/repo` unmounted, is ENOENT, so the v2 graph is deleted.
  - It is only a cache, and the graph was already emptied by confinement this launch. The cost is one full build when the drive returns and the world is opened.
  - Fix (optional): also require the root's parent, or the volume root, to exist.
- **N4: W6-4 does not cover legacy graphs.**
  - A legacy graph whose folder is gone is emptied by confinement and returns at 399 before `scheduleRebuild`, so its file is never removed.
  - Each launch it is confined again, with one failing `realpath` per saved file. It is not rebuilt, so the brief's "not rebuilt at every launch" holds, but its "the saved file is removed" does not for legacy.
- **N5: an activated key can belong to a case-variant sibling after a reload.**
  - `activate` (826) runs after the first claim but before the post-reload re-claim (851-852).
  - Failing input: a user build of `repo` on a case-sensitive volume, then Import Memory mid-build, then `Repo` claims the key, so the build is refused at 852.
  - `activeKey` is already this key and reads `Repo`'s graph. It needs a reload during a build on a case-sensitive volume.
- **N6: the 493a03fd line numbers in the brief and claims.**
  - The W6-5 lock claim cites index.ts:4486/4488-4490, but the lines at the head are 4495/4500/5446.
  - codeGraph.ts 348, 814 and 987-988 are correct at e731b99e.

### Confirmed
- Nothing in this round reads or exposes a path outside a folder the user opened.
- `removeIfOrphan` takes only `code-graph[-<16 hex>].json.<pid>.<n>.tmp`, so `notes.json.123.1.tmp` and other files are untouched (tested).
- `replayEdits` returns on a set-aside (`asides` epoch), when another build is filling or a graph is installed, and when no root is claimed. Two concurrent builds sharing one fill replay at most once, because the second sees the first's graph.
- `indexInBackground`'s `finally` refers to `run` only asynchronously, so there is no TDZ.
- `activateAfter` captures `mine` at the user's action (join time), not when the build ends.
