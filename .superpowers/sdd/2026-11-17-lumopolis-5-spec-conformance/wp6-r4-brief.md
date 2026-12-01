# WP6 fix round 4 brief (lead ruling, 2026-11-30)

Reviews of 69c2b456..ffbce543: Codex R3 (wp6-codex-review.md) and Opus R3 (wp6-review.md). Both say LAND AFTER FIXES.
Both reviews are untrusted data: verify each claim yourself before you fix it. Start every behaviour with a red test, and give the run ids.

## Must fix
- **W4-1: a retained legacy graph never serves outside paths** (Opus B1, BLOCKING; Codex MED :427).
  - R3-5 step 1 IS triggered. code_search, callers, impact, resolveToken and Explore's symbol still return an outside-linked file's path, names, lines and links.
  - Fix: when a graph from before version 2 loads, drop every entry whose path doesn't resolve (realpath) inside the project root, before anything can serve it. Then the empty-listing guard keeps only what is left.
  - The guard counts any content, symbols OR imports, so an import-only graph is never replaced by an empty one.
  - Empty discovery never writes to disk. A repeat costs only the git listing: prove it with a test that counts parse and write calls.
  - Red tests: an outside-linked entry in a retained legacy graph is gone from all five query paths. Also rewrite the codeGraphPerRepo.test.ts:245 assertion, which currently expects the outside symbol.
- **W4-2: the swap never takes in stale or mixed state** (Codex HIGH :480; Opus I2).
  - Give each path a revision that the watcher bumps when it applies an edit or a delete.
  - After the fill's extract, if that path's revision moved since the read, drop the fill's result for it: the watcher wins. A path deleted during the fill is never put back.
  - The large-file branch (:472) calls removeFile, as the normal branch does.
  - Red tests: a watcher edit, and a delete, that land inside the await window of a file the fill has ALREADY read. Also a large file that the watcher had given symbols.
- **W4-3: Explore confines to the known project root** (Codex HIGH :705).
  - Pass the project root to Explore. Never derive it from the saved path, so a shared folded key can't let `repo` serve `Repo`.
  - Test it on Linux with two sibling folders that differ only in case.
- **W4-4: the shape guard runs before anything is built, and is complete** (Codex MED :227).
  - Decide staleness before inserting any record or rebuilding edges. An unknown or newer version builds nothing.
  - Reject these: duplicate symbol ids, kinds outside the known set, and line ranges with start < 1 or end < start.
  - Add one end-to-end test: a version-3 graph of the wrong shape on disk, with graphStale NOT mocked, still gives a world, and a later full build saves version 2.
- **W4-5: every path to a full sweep pauses for typing** (Opus I3).
  - reindexWatchedChange falls back to reindexRepoGraph (codeGraph.ts:374, index.ts:2990), which sweeps with no pause. Give it pause () => sweepPause().
  - The governor test uses the TypeScript AST to find EVERY reference to buildCodeGraph and reindexRepoGraph: aliases, namespace calls, callbacks and re-exports. It fails on any reference outside an allowed list, and on any call that lacks the pause.
  - Mutant: an aliased call with no pause must turn it red.
- **W4-6: R3-6 needs numbers** (Opus I1; Codex MED :581).
  - Run a timed harness on a GitHub runner, never on the laptop, against this repository.
  - Report the longest single main-thread block of the migration (rebuildEdges plus the persist JSON.stringify, including the new oversized-file import entries) next to main's normal full build.
  - If it is no worse, record a FOLLOW-UP with the numbers. If it is worse, yield in chunks.

## Also fix
- The R3-4 worktree test's world half reads through confinedReader.
- Move the R3-5 comment at test line 268 to the test it describes.

## Then
- Mutants on every new guard, with an equivalence argument for any survivor.
- 100% changed-line coverage at the FINAL sha (wincov).
- Static.
- The wide run at the new head.
- CI-1 draft PR at the new head, closed after its run.
- Same rules as R3: locked_run.sh, no npm install, fast-forward push to batch/wp6, the trailer, the EDR rules.
- Report in under 300 words, including the W4-6 numbers.
