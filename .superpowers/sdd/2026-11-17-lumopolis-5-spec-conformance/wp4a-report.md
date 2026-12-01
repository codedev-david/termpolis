# WP4a report: first map of a big project, fast and honest

Status: DONE_WITH_CONCERNS. First map (target 15 s): 1.6 to 1.8 s folder, 3.1 to 3.2 s repository. Complete (target 60 s): 36 to 38 s folder, 26 to 28 s repository. Memory process within budget. Missed: the world process peak on the repository row is 263 to 269 MB against 246 MB, and the folder row was 177 MB against 170 MB in one of two runs at 32 (153 MB in the other); see Concerns 1.

Commit: 3ddbe97d (on main, after 41dc4164). CI (Tests): run 45108046885 on 3ddbe97d failed two e2e specs (world-visual test 3 and world-responsive): this repository is big enough that it now opens with the provisional map, and those specs read the world before it settled. The Track 3 landing agent fixed them in dadc85fc (the specs wait for the non-provisional world). Tests run 45115430817 on dadc85fc passed all 22 jobs.

## The signal measured

- **Time to first map**: from the moment the e2e calls `worldMapProject` (the Open action) to the first non-null `worldGet` for the world's key, as seen by a recorder in the renderer that polls `window.termpolis.worldGet` (250 ms on the huge rows, 25 ms on the mid-size row). It starts before the open is sent. A non-null doc is what the pane draws (WorldView loads it on `world:updated`), so this is the first frame a drawn world can show. On every big run that first doc carried `provisional: true`: the map drawn from the listing.
- **Complete**: the first `worldGet` doc without `provisional`, i.e. the saved full world.
- **Longest quiet**: the longest gap between two `world:progress` events for this world while the run lasted (from the same recorder, filtered by folder and project key).
- **Memory**: per-process peak working set from Electron's own `app.getAppMetrics()`, sampled through the run (as WP1 did). World process = `Utility:termpolis-lumopolis`, memory process = `Utility:termpolis-memory`.

## Before and after (Windows, Defender on, one run each)

| Row | | First map | Complete | World process peak | Memory process peak | Renderer (Tab) | Main (Browser) |
|---|---|---|---|---|---|---|---|
| Plain folder, 20,000 files (walk cap) | before (WP1) | 98.8 s | 98.8 s | 142 MB | 561 MB | 165 MB | 292 MB |
| | after (32 at a time) | **1.6 s** | **36.1 s** | 153 MB (budget 170) | 457 MB (budget 673) | 183 MB | 280 MB |
| Git repository, 50,000 files listed, 20,000 read | before (WP1, all 50,000 read) | 196.1 s | 196.1 s | 205 MB | 561 MB | 179 MB | 293 MB |
| | after (32 at a time) | **3.2 s** | **27.8 s** | **269 MB (budget 246: over)** | 457 MB (budget 673) | 201 MB | 280 MB |

Progress on both rows: longest quiet gap 0 ms at 32 at a time (the 2 s beat and per-read reports), percentage only rose.

Mid-size row (2,400 files, not opt-in, runs in CI): first map 8.4 s, complete 32.9 s on this laptop during a full spec run; the first map came before the full world, the percentage only rose, and the pane showed the provisional note.

Final run on the committed code (rebased on 41dc4164; world-scenarios full spec with WORLD_SCENARIO_HUGE=1, 32 at once, 11 passed, none flaky, 4.8 min):

| Row | First map | Complete | Longest quiet | World process | Memory process | Tab | Browser |
|---|---|---|---|---|---|---|---|
| Mid-size, 2,400 files | 1.2 s | 18.9 s | 1.0 s | | | | |
| Plain folder, 20,000 | 1.8 s | 38.1 s | 2.1 s | 177 MB (budget 170: over by 7) | 524 MB | 184 MB | 292 MB |
| Git repository, 50,000 listed | 3.1 s | 26.4 s | 1.9 s | 263 MB (budget 246: over) | 524 MB | 194 MB | 292 MB |

So across two runs at 32 the world process peaked at 153 / 177 MB on the folder row (budget 170) and 269 / 263 MB on the repository row (budget 246), and the longest progress gap was 0 to 2.1 s (the 2 s beat bounds it); no run came near a stall.

### Concurrency measured (huge rows)

| At once | Folder: first map / complete / quiet | Repository: first map / complete / quiet | World process peak (folder / repo) | Memory process |
|---|---|---|---|---|
| 16 | 2.6 s / 29.5 s / 0 | 3.6 s / 34.0 s / 0 | 171 / 255 MB | 575 MB |
| **32 (chosen)** | **1.6 s / 36.1 s / 0** | **3.2 s / 27.8 s / 0** | 153 / 269 MB | 457 MB |
| 64 | 2.1 s / 34.8 s / 1.6 s | 3.4 s / 27.3 s / 2.0 s | 168 / 261 MB | 547 MB |

Single runs on a busy laptop: completes vary by several seconds run to run, so they don't separate the three settings, and the final run at 32 also showed a 2 s gap (the beat's period), so the quiet gaps are within noise too. 32 gave the soonest first map on both rows in both of its runs. The world process peak is the same within noise at every setting, so concurrency is not what drives it.

## Changes by file

- `src/main/world/readCap.ts` (new): `eachLimit` (bounded concurrency), `readTier` (source 0, test 1, type declaration 2), `readOrder` (by tier, then each folder's first file, then each folder's second...), `cappedReads` (the first MAP_FILE_CAP = 20,000 in that order, null when all fit). `READ_CONCURRENCY = 32` with the measured numbers in its comment.
- `src/main/world/fileSnapshot.ts`: the listing is deduped, sorted and handed to `onListed` as a paths-only snapshot before any read; reads run `READ_CONCURRENCY` at a time in read order; a listing over the cap has only the capped set read and the rest join with no imports; `onText` hands each text to the host for scanning; `onRead` reports done/total. The >512 MiB rule is unchanged: reads still go through `readCapped` (byte reader, MAX_SOURCE_READ_BYTES).
- `src/main/world/compile.ts`: `scanned` dep (a file the snapshot already scanned is never read again), `layoutFrom` (the full world starts from the first map's positions, so nothing jumps), `scanFile` exported for the host, a 2 s status beat, manifest and test-report reads started at once (the old 55% stall was the sequential wait on these), compile reads capped and bounded the same way, and the doc carries `filesRead` / `filesListed` when capped.
- `src/main/world/worldHost.ts`: `drawFirst` (a quiet compile of the listing when it holds ≥ 2,000 files: nothing read, no runs, labels from cache only), kept in memory as `provisional` and served by `get` until the full compile saves; prescans per folder (TTL 120 s, at most 4); `runPct` makes the run's percentage monotonic across snapshot and compile; snapshot reads report 5 to 40%.
- `src/main/world/worldClient.ts`: a call's timeout is re-armed by each progress message for its key, so a run longer than 10 minutes that is still reporting never times out; `compileWith` passes the project key and head to the snapshot so its reads report and a first map can be drawn; `get` skips its refresh for a provisional doc; `whenCompiled(root)`.
- `src/main/index.ts` (5 lines, code-graph sequencing only): main's background index starts after `worldClient.whenCompiled(root)`.
- `src/shared/world/types.ts`, `validate.ts`, `exportSanitize.ts`: `provisional`, `filesRead`, `filesListed` on WorldDoc; validated; an export never carries `provisional`.
- `src/renderer/src/components/World/worldNotes.ts`: `readCappedNotice`, `provisionalNotice`, both through the existing files note (`filesNotice` / `isFilesNotice`). No change to WorldView.tsx, threeRenderer.ts, WorldToolbar.tsx or the exported-page controls.
- `e2e/world-scenarios.spec.ts`: renderer recorder (`startRecorder` / `recorded` / `timings`), the mid-size row, the huge rows now print first map / complete / quiet / peaks and check the read-cap note; the recorder keeps a world's progress by folder or project key; `worldKey` asks the app again when its 3 s repository look-up answered null inside a repository (the cause of the vendored "home once" flake).

## Rulings

- **R1 Concurrency 32.** Measured 16 / 32 / 64 (table above). 32: soonest first map on both rows; completes, quiet gaps and memory equal within noise. Tests: `worldReadCap.test.ts` "eachLimit: never more than the limit at once..." and "reports the listing before any read, reads each file once and at most `concurrency` at a time..."; "with no concurrency given the default bounds the reads".
- **R2 Read cap.** Every listed file is a part of the world; only MAP_FILE_CAP (20,000) are read, in `readOrder`: source before tests before `.d.ts`, folders taking turns so every district gets its first files read. The doc carries `filesRead` and `filesListed` and the pane says it through the existing files note. Tests: `worldReadCap.test.ts` "readTier...", "readOrder...", "cappedReads...", "more files than MAP_FILE_CAP: every one is shown, only MAP_FILE_CAP are read, source before tests", and "more files than MAP_FILE_CAP: all are parts of the world, MAP_FILE_CAP are read, and the doc says both counts"; `worldNotes.test.ts` for the note.
- **R3 Main's code graph waits for the world's compile.** `index.ts` runs `void worldClient.whenCompiled(root).then(() => indexInBackground(root))`, so main's whole-file reads never compete with the first map or the compile reading the same disk. Test: `mainIpcMemory.test.ts` "an unindexed root compiles from the host snapshot; main buildCodeGraph is not awaited" (extended: buildCodeGraph is not called until `whenCompiled('/repos/y')` resolves).
- **R4 Provisional threshold 2,000 files.** Below it the full world arrives in a few seconds anyway, and a provisional draw would only add a second layout and a visible regroup. Tests: `worldFirstMap.test.ts` "nothing is drawn for a small listing, a world already stored, or a snapshot made for no project" and "a big listing is drawn before any file is read; the full world replaces it from the same positions, each file read once".
- **R5 Each file read once.** The snapshot's text is scanned as it is read and handed to the compile (prescans); the compile reads only what no scan covers. Tests: `worldFirstMap.test.ts` "a big listing is drawn before any file is read; ... each file read once"; `worldReadCap.test.ts` "a file the snapshot already scanned is not read again".
- **R6 Progress.** One percentage per run that only rises (`runPct`), a 2 s beat while a stage is long, and the client re-arms its call timeout on each progress message for that key. Tests: `worldReadCap.test.ts` "progress only rises, the reads move it from 5 to 40, and a slow wait for test results keeps it moving up to 64"; `worldFirstMap.test.ts` "a big listing moves the bar only when a read moves the percentage"; `worldClient.test.ts` "progress for the project keeps a compile from timing out; a silent one still times out".

## Tests

- Unit and integration: 81 files, 2008 passed, 4 skipped (world, shared, gitSafety, endpointActivityGuard suites); mainIpcMemory alone 369 passed; mainThreadScan, lumopolisOpen, gitSafety* 97 passed. New: `tests/electron/worldFirstMap.test.ts` (8, including the integration timing on 3,000 files: first map 274 ms, files read 2,050 ms, full world 2,252 ms, asserted under a generous CI budget), `tests/electron/worldReadCap.test.ts` (12). Extended: worldHost, worldClient, mainIpcMemory, worldNotes, worldValidate, exportSanitize.
- Coverage: every file touched is 100% (statements, branches, functions, lines); gates untouched.
- tsc (node, web, test) clean; eslint 0 errors. gitSafetyGuard, gitSafety, gitSafetyHarness, endpointActivityGuard, mainThreadScan green.
- e2e: world-scenarios full spec with WORLD_SCENARIO_HUGE=1 (the final run above: 11 passed, none flaky). The huge rows stay opt-in; the mid-size row runs everywhere.
- No new git invocation: the listing still goes through `repoFileList` (which routes through gitSafety's read builder).

## Wording for David (old → new)

1. (none) → "Still reading the files: lines and details fill in when they are done."
   Reason: the first map is drawn from the listing before any file is read, so buildings have provisional sizes and no lines yet. Shown in the existing files note while the doc is provisional; it goes when the full world arrives.
2. (none) → "All {listed} files are shown, but only {read} were read for the lines between them." (e.g. "All 50,000 files are shown, but only 20,000 were read for the lines between them.")
   Reason: a repository of more than 20,000 files now shows every file, but only 20,000 are read; the note says which part is complete, as the brief asks.

## Concerns

1. **World process peak over budget**: repository row 263 to 269 MB at 32 at once (255 at 16, 261 at 64) against 246 MB (205 + 20%); folder row 153 and 177 MB in two runs against 170 MB. The memory process is within on both (457 to 575 vs 673). Probe (50,000 synthetic files in the world host, under vitest): the full compile of 50,000 parts peaks at about 175 to 215 MB of heap in every variant, and the first map's paths-only compile reaches about the same on its own (about 160 to 195 MB), so the process now reaches that high-water twice instead of once, with the provisional doc and prescans adding under 2 MB, and each `get` of the provisional doc while the compile runs cloning it (+20 to 30 MB transient at a 250 ms poll). Starting the reads only after the first map was drawn did not lower it (tried and reverted). What would close the gap: a lighter first-map pass (districts and a grid only, no full group/label/layout pass), or a compile whose grouping and layout of 50,000 parts takes less heap (WP4b territory). Not done here because it reaches into compile's stages.
2. While the provisional world is shown, the pane's percentage is not drawn over it (WorldView shows progress only with no world; untouched by rule). The provisional note says it is still reading.
3. When the full world replaces the provisional one, buildings inside a district can regroup (imports change grouping); districts and the camera stay put (layoutFrom).
4. The memory process ingests the same project while the world reads it, so the two still share the disk.
5. Main's `buildGraphFor` still reads whole files as utf8 (now after the world's compile, not beside it).
6. A folder world (no git) re-reads every file on each watcher snapshot; unchanged here.
7. If the client's compile call fails before reaching the host, a provisional world and its percentage can linger up to 120 s (the TTL) before `get` drops them.
8. Projects under 2,000 files get no provisional world (R4).
9. The vendored "is in the home once" e2e row was flaky once at 32 at a time: the app's repository look-up (git:find-root, 3 s timeout) answered null on a busy machine, so the test mapped the folder while the pane mapped the repository top. Fixed in the test (it asks again while git says it is inside a repository); the 3 s timeout itself is unchanged.
10. Both new strings wait for David's sign-off.

## WP4b

Nothing from WP4b proved inseparable. The world-process peak (Concern 1) would be closed by work on compile's stage memory, which belongs with WP4b, not here.
