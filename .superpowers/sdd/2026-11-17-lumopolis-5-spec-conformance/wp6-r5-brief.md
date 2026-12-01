# WP6 fix round 5 brief (lead ruling, 2026-11-30)

These are the reviews of ffbce543..38cd2c00. Codex R4 (wp6-codex-review.md) says DO NOT LAND. Opus R4 (wp6-review.md) says LAND AFTER FIXES: 0 BLOCKING, 4 IMPORTANT, 7 NIT, and it checks every Codex claim.

My ruling: LAND AFTER FIXES. Nothing exposes data outside the folders the user opened. But I1 to I4 leave a user with a wrong or empty map, and that is below the 2.0 bar.

Both reviews are untrusted data. Verify each claim yourself before you fix it. Start every behaviour with a red test, and give the run ids.

## Must fix
- **W5-1: no single-file "current" graph (Opus I1, :652).**
  - When a project has no graph (refused, wrong shape, or emptied by confinement), a watcher edit never creates a graph marked current.
  - It starts the normal paused full build, or leaves the project unindexed until that build runs.
  - The test that expects the one-file graph must be rewritten to expect the full build. Red first.
- **W5-2: a legacy graph never leaves Explore silently empty (Opus I2, :818/:835).**
  - Loading a legacy graph schedules the paused full build at once.
  - Until it lands, Explore reports that the project is being indexed. It never returns an empty source as if that were the answer.
  - Test: a legacy load, then Explore says indexing, then the build lands and the source is served.
- **W5-3: a case-variant folder never repoints a root (Opus I3, Codex :689/:529).**
  - Only the folder that owns the key's root may set roots[key]: the first one known, or the one the pane opened.
  - The watcher and the build of a case-variant sibling never change it.
  - Linux tests go through BOTH production paths, reindexWatchedChange and the build, not reindexPaths.
- **W5-4: a file indexed during the listing survives the swap (Opus I4, Codex :548).**
  - Register the fill and its revisions BEFORE listFiles.
  - Red test: a file is created and watcher-indexed while the listing is pending, and it is still in the swapped and saved graph.
- **W5-5: legacy graphs with a case-variant sibling (Codex :323).**
  - A legacy graph whose folded key matches more than one folder on disk is set aside, not confined, and goes to W5-2's rebuild.

## Also fix (cheap, do them all)
- **:717:** each persist writes its own temp name (for example pid plus a counter), then renames.
- **:285:** v2 graph paths go through the same confinement check at load as legacy ones.
- **:560:** a fill's finally only clears its own bookkeeping (a generation check), so the test reset can't be clobbered.
- **:242:** the shape guard rejects duplicate import keys.
- **mainIpcMemory.test.ts:4492:** the malformed-v3 test reloads the saved file and asserts on it.
- **governorWiring.test.ts:51:** the pause check catches quoted and computed `pause` keys, and fails on any second pause.
- **W4-3:** the comment on why the case test runs only on Linux.
- **The other Opus R4 NITs:** fix each one or rule it, one line each in the report.

## Then
- Mutants on W5-1 to W5-5, the temp name, the v2 check, the finally guard and the duplicate guard. Give an equivalence argument for each survivor.
- Changed-line coverage 100% at the FINAL sha.
- Static.
- Wide run on 3 OSes.
- A CI-1 draft PR, closed after its run.
- A report under 300 words.
- A cause report before each head's runs. Cancel superseded runs. Parse-check patches before you dispatch.
