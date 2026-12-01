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

## Fix round 1

Worktree `repos/termpolis-t2`, branch `t5/wp4a` (from origin/main at 8d54d233). Commits: 075fac2c (the fixes) and 8c390108 (the 5K card step of the new e2e). Scope: I1–I5 and M1–M11 of wp4a-review.md.

### Before and after (huge rows, opt-in, 32 at once, Windows, Defender on)

| Row | | First map | Complete | Longest quiet | World process | Memory process | Tab | Browser |
|---|---|---|---|---|---|---|---|---|
| Plain folder, 20,000 files | before (two runs) | 1.6 / 1.8 s | 36.1 / 38.1 s | 0 / 2.1 s | 153 / **177 MB** | 457 / 524 MB | 183 / 184 MB | 280 / 292 MB |
| | **after** | **1.7 s** | **30.7 s** | 1.6 s | **167 MB** (budget 170) | **343 MB** (budget 673) | 173 MB | 223 MB |
| Git repository, 50,000 listed, 20,000 read | before (two runs) | 3.2 / 3.1 s | 27.8 / 26.4 s | 0 / 1.9 s | **269 / 263 MB** | 457 / 524 MB | 201 / 194 MB | 280 / 292 MB |
| | **after** | **1.8 s** | **21.1 s** | 1.1 s | **220 MB** (budget 246) | **343 MB** (budget 673) | 190 MB | 329 MB |

Both rows mapped every file (20,000 and 50,000), and the first doc each time was the first map (`firstWasProvisional`). The world process is now within its binding budget on both rows: 3 MB of headroom on the folder row, 26 MB on the repository row.

### Rulings and what was done

- **I1 (Export and Ask on a first map).**
  - `world:get` answers the pane's call with `{ provisional: true }`, and only that call can be given a first map.
  - Export: `exportIpc` treats a provisional doc as no saved world (`NO_SAVED_WORLD`). The pane's Export is not offered while the doc is provisional (`onExport` is undefined), and a pending export waits for the complete world.
  - Ask: `askRunner` waits for the complete world through `whenCompiled`, bounded by the compile (`DEFAULT_COMPILE_WAIT_MS` = 600 s), and then answers from it.
  - The first map is never asked about. The client's `get` without `provisional` returns no world, so Ask waits on the client's `whenCompiled`, bounded by the compile (`DEFAULT_COMPILE_WAIT_MS` = 600 s), then reads the saved world.
  - No new wording: while it waits, the question sits in its existing pending state. If the compile fails, Ask shows the existing load-failure message (`MAP_FAILED`).
  - Tests: worldIpc, worldExportIpc, worldAskRunner, WorldView, mainIpcMemory (the `world:get` registration now expects `{ provisional: true }`).
- **I2 (remount or failure strands the first map).**
  - A run that drew a first map and then ends without a world (compile failure or snapshot failure) drops the map and pushes `updated` with `error`. `WorldUpdatedEvent` gains `error?: string`.
  - The client also emits `updated` with the error when its compile call fails.
  - The pane, remounted or not, drops a provisional doc and shows the existing error state with Try again. A compile `!success` or rejection in WorldView does the same. The pane ignores an error event while it shows a complete world.
  - Tests: worldHost, worldClient, WorldView (remount during the first compile, then failure, then Retry).
- **I3 (contradictory notes).**
  - A provisional doc gets only the "Still reading" note (`worldNotes`).
  - The cap note comes only with the complete world, and it uses the true read count (M7).
  - No new wording.
  - Tests: worldNotes, WorldView.
- **I4 (notice over the legend or a card).**
  - `worldPane.noticeBox(width, legend, card, ask)` places the files note in the free area, in the stage's zoomed pixels:
    - with no card open, its top row runs from the left inset to the legend's edge (open legend, chip or none);
    - with a card open, the row starts beside the card;
    - where the card leaves less than `NOTICE_MIN_PX` (`CARD_MIN_FREE_PX`), the note moves to a band just above the Ask bar.
  - WorldView passes the legend and card state (`legendShown`, `noticeSpot`, `noticeAt`).
  - Unit tests: worldPane (every branch), WorldView.
  - e2e: `world-responsive.spec.ts`, "a folder past the map's cap: its files note keeps clear of the legend, open or shut, and of a card". It maps 20,250 files and asserts zero overlap between the note, the legend (open and shut) and an open card at a 416 px pane, 1280x800@2x, 768x1024 and 5K.
- **I5 (world process memory).** The first map pass was made lighter:
  - `compile.firstMap` replaces the paths-only full compile. It groups the listing, names parts by the code (`label.codeLabels`, with no label cache, model or chips), and lays the map out. Nothing else is built, so the grouping is garbage as soon as the map returns.
  - The provisional doc and its run state are freed when the run ends (`dropFirst`, `sweepRuns`).
  - Export and Ask no longer touch the first map, which removes the extra copies they made of it.
  - `group.ts`:
    - A district merge now updates its top stem count from the counts that merge raised, instead of a full pass over the district's stems on every merge. On a big flat folder the full pass made the grouping's garbage quadratic.
    - Heap swaps go through a local instead of a destructuring, which allocated an array per step.
  - Measured above: repository 263–269 → 220 MB, folder 153–177 → 167 MB; memory process 457–575 → 343 MB.
- **M1.** A second snapshot for a project with a run already going keeps the run's percentage, and only one first map is drawn per run (none while one is drawn, shown or compiling).
- **M2.** A failed snapshot drops the first map and pushes `updated` with the error (shared with I2).
- **M3.** The `drawFirst` comment now says what happens: `firstMap` uses code names, with no model and no label cache.
- **M4.** A compile waits, bounded by `FIRST_MAP_WAIT_MS` (10 s), for a first map still being drawn, so it starts from that map's positions.
- **M5.** Run state from a snapshot whose compile never came (its progress and its first map) is swept after `PRESCAN_TTL_MS` (`sweepRuns`).
- **M6.** Prescans are taken only by a person's run (`takePrescan(root, run)`). A watcher compile never takes them.
- **M7.** `filesRead` counts files in the capped set whose text was read, not reads attempted.
- **M8.** Rule: an oversized file (over 512K chars) stays a part with no imports, as a file past the read cap does. The worldScenarios expectation changed to match.
- **M9.** `eachLimit` stops starting items once one rejects, so the other workers only finish the item they hold.
- **M10.** `readOrder` computes each path's key once (decorate, sort, undecorate).
- **M11.** `until()` in worldFirstMap.test.ts throws when it runs out of time, and its budget matches the 15 s first-map budget. A new `firstMap` unit test covers the listing-only map.

### Files touched

- Source: `src/main/world/{askRunner,compile,exportIpc,fileSnapshot,group,ipc,label,readCap,worldClient,worldHost}.ts`, `src/shared/world/types.ts`, `src/renderer/src/components/World/{worldNotes.ts,worldPane.tsx}`.
- **Opened for this round, kept minimal:**
  - `WorldView.tsx`:
    - drops a provisional doc on compile failure or rejection, and on an `updated` error;
    - places the notice through `noticeBox`;
    - holds a pending export while the doc is provisional;
    - offers no Export on a provisional doc.
  - `threeRenderer.ts` and `WorldToolbar.tsx` were not changed.
- Tests: worldAskRunner, worldClient, worldExportIpc, worldFirstMap, worldHost, worldIpc, worldReadCap, worldScenarios, mainIpcMemory, WorldView, worldNotes, worldPane; `e2e/world-responsive.spec.ts`.

### Tests

- Unit and integration (vitest), before the commit: Lumopolis coverage at 100% on every line, branch, function and statement of src/main/world/**, src/shared/world/**, src/renderer/src/components/World/** and src/renderer/src/world/engine/**. Repo totals 99.28 / 98.58 / 98.94 / 99.64 (gates 97/96/95/96). The main* suites ran alone and are green; the full run's other failures (accountsChooserE2eMock, mainDisconnectAgentsExit, worldGitHttps) pass alone. tsc is clean on the node, web and test projects, and eslint shows 0 errors.
- e2e, under the shared lock, prebuilt with the Tailwind 3 stand-in:
  - Huge rows (`WORLD_SCENARIO_HUGE=1`): 2 passed, with the numbers in the table above.
  - New notice test ("past the map's cap"): passed alone (13.2 min), after two spec-only fixes (8c390108 and the district step):
    - from the overview a city this big shows only district slabs, so the test steps into a district before it opens a card;
    - at 5K a software frame can outlast the camera's flight to a building, so the card is opened at the laptop size and the window taken back to 5K with the card still open. It is still measured at 5K, and the 5K card picture is skipped because a 5K capture there timed out at 120 s.
  - All eight world specs together (69 tests, 1.1 h on a loaded machine): 47 passed, 3 skipped (opt-in huge rows and the case pair), 2 flaky (the clone dialog's "Use a token", unicode-names root discovery), 4 failed. Each of the 4 passed when re-run alone:
    - world-view (8 passed; the p95 keystroke-echo test passed on its retry);
    - the mid-size scenario (first map 1.9 s, complete 20.8 s, progress rises only);
    - world-visual "this repository" (it timed out on app.close in the full run);
    - the notice test (before the 5K fallback).
    In the full run, world-view stalled at "57% · status", which is the test-results read. This round did not change that code.

### Wording

No new or changed user-facing strings in this round. The two strings from the first round still wait for David's sign-off.

### Concerns (fix round 1)

1. **M8 contract change:** an oversized file is now a part with no imports where it used to be left out. The scenario expectation was updated to match.
2. **Error events from refreshes:** a background refresh that fails also emits `updated` with an error. The pane ignores it while it shows a complete world, so the user doesn't see it.
3. **Thin margin on the folder row:** the world process now peaks at 167 MB against 170 MB, 3 MB of headroom from one run. On the repository row it is 220 MB against 246 MB.
4. **Ask on a first map waits** up to the compile (600 s cap) instead of answering from it.

## Fix round 2

Worktree `repos/termpolis-t2`, branch `t5/wp4a`, on top of 8c390108. Scope: R1–R3 and m1–m7 of the re-review in wp4a-review.md, plus the coordinator's extra check on filterWorld across scripts.

### Correction to the round-1 report

Round 1 said: "If the compile fails, Ask shows the existing load-failure message (`MAP_FAILED`)." That was false. `whenCompiled` resolved even when the compile failed, the re-read found no world, and Ask answered `NOT_MAPPED` ("map it first"). It is true from this round on, through m1 below.

### R1. Ask on a first map plays on the world it was answered from

- **The pane shows the complete world even while Ask is busy.** When the shown doc is a first map, `WorldView` applies a complete doc at once, even while an Ask waits or runs. The "hold while busy" now applies only when the shown doc is already complete, so it cannot hide a newer one. "Still reading the files" and the disabled Export clear the moment the complete world is shown.
- **The tour waits for that world.** `WorldAsk` hands `useWorldAsk` a `whenComplete` from the pane (`askLink.whenComplete`). `useWorldAsk` awaits it before it reveals and plays an answer, so the answer and its tour always play on the complete world the answer was computed from. `whenComplete`:
  - fetches `worldGet`;
  - applies the complete doc if a first map is still shown;
  - waits one flush, so the city on screen has been swapped.
  
  If a newer question was asked meanwhile, the older answer is dropped (`answerGen`). A complete world already on screen resolves at once.
- **m2 (in the same code).** A failure event from an earlier run is ignored once a new run has started (`runGenRef`).
- **Tests.** WorldViewAsk.test.tsx has a new describe block, "an Ask made on a first map (fix round 2, R1)":
  - a remounted pane (the reported case: remount during the compile, ask, then `updated` arrives while thinking);
  - the answer arriving before the push;
  - a second pane on the same project;
  - a project mapped from the home screen;
  - the fallbacks:
    - if `worldGet` fails or returns no complete world, the tour plays on what is shown rather than not at all. Ask answers only from a saved complete world, so this takes a failing `worldGet`;
    - if the pane moved to another world, or a newer question came, the older tour never plays.
  
  Each case asserts that the complete doc is on screen before the answer plays, and that the note and the disabled Export are cleared. WorldView.test.tsx has the m2 case.

### R2. Progress never sits still

- **The searches are bounded.** `compileWorldStaged` gives the run's two file searches, test reports (`readTestResults`) and manifests, a shared `AbortController` that aborts after `SEARCH_TIME_MS` (16 s):
  - `CompileDeps.glob` now takes `{ signal }`;
  - `globFiles` stops entering folders and stops yielding as soon as it is aborted;
  - `readTestResults` stops before each report read.
  
  The compile waits for each search through `within()`, a race against the abort, so a walk that ignores the signal cannot hold the compile either. On timeout the compile goes on: without test status if the report search ran out, and without manifest names if the manifest search did. It never fails.
- **Every stage reports.** Heartbeats (`beating`, every 2 s) run through:
  - the status wait, 55 → 63;
  - labelling, 65 → 84;
  - the manifest wait, 86 → 94.
  
  The synchronous steps post on each side, so no step runs between two posts more than one stage long:
  - status: 63 → 64 after `expandCi`, `linkTests` and the status pass;
  - layout: 85 → 86 → 95 → 98 → 100.
- **The slow cost is removed.** `linkTests` built its per-building run lists by array spreading, which is O(buildings × runs). It now pushes, so it is linear.
- **Slow stages are named.** A compile with a stage over `SLOW_STAGE_MS` (5 s) logs one line: `[world compile] <project>: <stage> <ms> ms, …`. When the searches ran out of time it adds "; the searches ran out of time after 16000 ms". That names the stage next time a bar stalls.
- **Tests.**
  - worldReadCap.test.ts, five tests:
    - progress only rises, and a slow wait for test results keeps it moving;
    - every stage reports, and a slow label cache or manifest search keeps the bar moving;
    - the test-results search is bounded: at `SEARCH_TIME_MS` the walks are told to stop, and the compile goes on without what it lacks;
    - a slow stage is logged with the timeout, and a quick compile logs nothing;
    - a compile that throws still ends its search window.
  - worldTestStatus.test.ts: an aborted signal stops `readTestResults` before its next report.
  - worldHost.test.ts: `globFiles` stops on the signal.
- **The e2e's "57% · status".** The cause is not proven: it did not reproduce, and that test passed alone. 57% is the status stage after two beats, about 4 s. Three things fit:
  - a slow or unbounded report search;
  - long synchronous work after the search (`expandCi`, `linkTests`, the status pass);
  - a blocked or stalled host.
  
  This round covers the first two: the search is bounded at 16 s, and the synchronous work is linear and reported on both sides. The third, a host that stops answering, would show the same symptom, and these changes don't cover it. If it comes back, the slow-stage log says which stage held it.

### R3. Folder-row memory (I5 evidence)

- The first map's provisional doc is released as soon as the complete world replaces it. `provisional.delete(key)` already ran right after `saveCompiled` in round 1, so no change was needed. m3 below closes the one path that kept it without a pane being told.
- The e2e recorder polled `worldGet({ provisional: true })` every 250 ms, and each poll makes the host clone the first map. It now polls every 2 s (`startRecorder(key, 2000)`, e2e/world-scenarios.spec.ts). The budgets were not changed.
- Three runs of each huge row, in the table below.

The budgets: the world process at most 170 MB on the folder row and 246 MB on the repository row, the memory process at most 673 MB. Round 1 measured 167, 220 and 343. Each run launches the app once for both rows, folder first, and a peak is the process's highest since launch, so the repository row's peaks include the folder row's.

| Run | Row | First map | Complete world | Longest quiet bar (where) | World process peak | Memory process peak |
|---|---|---|---|---|---|---|
| 1 | folder | 14.3 s | 172.8 s | 27.0 s (stage not recorded yet) | 147 MB | 370 MB |
| 1 | repository | 9.7 s | 117.7 s | 7.8 s (not recorded) | 226 MB | 370 MB |
| 2 | folder | 3.6 s | 62.9 s | 4.6 s (not recorded) | 169 MB | 349 MB |
| 2 | repository | 2.7 s | 48.1 s | 4.3 s (not recorded) | 214 MB | 349 MB |
| 3 | folder | 3.4 s | 40.9 s | 2.9 s (reading, 26 → 27%) | 164 MB | 340 MB |
| 3 | repository | failed before mapping | | | | |
| 3b | repository | 7.6 s | 234.4 s | 47.9 s (reading, 12 → 13%) | 187 MB | 343 MB |

- Every peak is within its budget. The folder row's 169 MB in run 2 is 1 MB under it.
- Run 3's repository row failed in its setup, before any compile. The test's `worldKey` helper asks the app for the repository top (`gitFindRoot`, which gives up after 3 s and answers null) for up to 20 s, and every answer was null. That helper and the look-up are not changed by this branch. The row was run again alone as 3b, under the lock, and passed.
- From run 3 on, the report names the two progress posts either side of the longest quiet stretch (`quietBetween`, e2e/world-scenarios.spec.ts). The runs 1 and 2 numbers came before that was added.
- The times vary by a factor of five between runs of the same row. Other agents were running suites on the machine, so read the times as load-dependent. The memory peaks held steady.

### Minors

- **m1.** `worldClient.whenCompiled` returns `true` when it waited for a compile and `false` when none was running. When Ask waited and the re-read still finds no world, it throws "the compile saved no world". The existing catch then answers `MAP_FAILED` ("Lumopolis couldn't load this project's map. Try again."). With no compile running, it is still `NOT_MAPPED`. Tests: worldClient, worldAskRunner.
- **m2.** See R1.
- **m3.** `sweepRuns`, and a provisional `get` that finds an expired first map, now drop it through `dropFirst` with the error "The map was not finished." Before, they deleted it silently. A pane on that first map leaves "Still reading the files" for the error state with Try again; before, it stayed on the note forever. Tests: worldFirstMap (the lost-run case, the sweep, and a quiet case with no first map drawn).
- **m4.** Documented at the wait in `serial` (worldHost.ts): the 10 s `FIRST_MAP_WAIT_MS` wait holds only that project's queue, on purpose, so its calls keep their order.
- **m5.** A failed background refresh no longer emits `updated` (`compileWith(..., background = true)`). A pane's own compile that fails still does. Test: worldClient.
- **m6.** The capped-folder notice test now:
  - checks the first map's "Still reading the files" note too: inside the pane, and clear of the legend open and shut;
  - counts the layouts it measured, and fails if fewer than the full-window layouts ran.
- **m7.** The M9 first-map test records the order of reads and the throw. It asserts:
  - one throw;
  - at most 31 reads after it (the other workers' items in hand);
  - none after 20 ms more.
  
  Checked against the fault: with `eachLimit`'s `stopped = true` removed, it fails with "expected 67 to be less than or equal to 31". readCap.ts was restored afterwards and is unchanged in the diff.

### Search across scripts (coordinator's extra item)

`filterWorld` (worldHost.ts) is the in-app search: `world_read` and the match read in Ask both use it. It matches by substring after lower-casing, not by tokens, and checking the three cases gave:

- a part named `שלום`, typed `שלום`: matched before, still matches;
- a CJK name (`数据库`) by its whole name: matched before, still matches. Emoji names (`🚀`) match whole too;
- `café` stored decomposed (NFD), typed composed (NFC): **did not match**. Fixed: the query and the item's searched text are both `.normalize('NFC')`ed before lower-casing, so it matches both ways.

English matching is unchanged: same substring rule, same order, and every existing filterWorld test passes. Test: worldHost.test.ts, "matches names in other scripts, emoji names whole, and a decomposed name typed composed (and back)". It failed before the fix and passes after.

Not changed: `tokenize` in src/shared/world/askIndex.ts (the export page's BM25) still splits on `[^a-z0-9]+`. That is the code the export page's EXP E6 fix covers.

### Files touched

- Source:
  - `src/main/world/{askRunner,compile,testStatus,worldClient,worldHost}.ts`;
  - `src/renderer/src/components/World/{WorldAsk.tsx,WorldView.tsx,useWorldAsk.ts}`.
- askRunner.ts and worldClient.ts are kept minimal (m1, m5). index.ts is not touched: its `whenCompiled` call ignores the new boolean.
- Tests:
  - `tests/electron/{worldAskRunner,worldClient,worldFirstMap,worldHost,worldReadCap,worldTestStatus}.test.ts`;
  - `tests/renderer/world/{WorldView,WorldViewAsk}.test.tsx`;
  - `e2e/world-responsive.spec.ts` and `e2e/world-scenarios.spec.ts`.

### Tests

- **Lumopolis unit tests with coverage** (`tests/electron/world*` and `tests/renderer/world`, `--maxWorkers=4`): 101 files, 2,542 passed, 4 skipped. Coverage of the eight changed source files is 100% for statements (3,005), branches (1,896), functions (648) and lines (2,352).
- **Full unit suite** (`--maxWorkers=4`, run once, before the coordinator's rule against full runs): 1,093 files passed and 6 failed; 30,365 tests passed, 18 failed and 51 skipped (4,709 s). The six files, run alone:
  - `worldScenarios` (14), `codeIngest` (26), `gitHookE2E` (7) and `gitSafetyHarness` (25) passed;
  - `worldGitHttps` failed 1 of 5 ("a pushed commit makes the next update report changed", 60 s timeout, real-git clones);
  - `accountsChooserE2eMock` failed 1 of 35 ("… (path c)").

  None of the six is touched by this branch.
- **Typecheck** (`npm run typecheck`: node, web, test): clean. **ESLint** on the changed files: clean.
- **e2e** (`TERMPOLIS_E2E_PREBUILT=1`, under the shared lock, no retries):
  - the huge rows (`WORLD_SCENARIO_HUGE=1`), three runs of both rows: five rows passed, run 3's repository row failed in setup (see R3), and its rerun 3b passed;
  - the capped-folder notice test (world-responsive, "past the map's cap"): passed (13.6 min).

### Wording for David (old → new)

- When a first map's run is lost or expires (m3): before, the pane stayed on "Still reading the files: …" with no error. Now it shows the error "The map was not finished." with Try again. **New string, needs sign-off.**
- Ask after a compile that failed (m1): before, "map it first" (`NOT_MAPPED`, wrong). Now "Lumopolis couldn't load this project's map. Try again." (`MAP_FAILED`, an existing string).

### Concerns (fix round 2)

- **A quiet bar while files are read, on a loaded machine.** Run 3b's bar held for 48 s inside the read stage (12 → 13%). Run 1's 27 s quiet stretch has no stage recorded, but it fits the same pattern. The read stage posts once per whole percent, about 570 files with 20,000 to read. Reading slowed to about 12 files a second, with 32 reads in flight: the 50,000 files were freshly written, other agents' suites were running, and they may have been scanned on first open. The reads are asynchronous I/O, so this is not synchronous compile work. The times are taken when the renderer handles each post, so a renderer stall would look the same. Making that stretch move would need finer progress than a whole percent: for example, a count of files read in the note. That is new wording, so I did not add it. Say if you want it.
- **The "57% · status" stall is still unproven.** It did not come back in seven huge rows or in the notice test. The search is now bounded, the synchronous status work is linear and reported on both sides, and a slow stage is logged by name. A host that stops answering would still look the same.
- **New wording needs David's sign-off:** "The map was not finished." (m3).
- **R1 fallback.** If `worldGet` fails while the answer is waiting, the tour plays on the first map still shown rather than not at all.
- **Failures in the full suite, under load.** `worldGitHttps` ("a pushed commit makes the next update report changed", 60 s timeout) and `accountsChooserE2eMock` ("Codex: … (path c)") failed both in the full run and when run alone. The other four files that failed in the full run passed alone. This branch touches none of the six. Since the coordinator's new rule, no further full suite has been run.
- **e2e helper.** `worldKey`'s 20 s wait for the app's repository-top look-up was too short once under load (run 3). The helper is older than this branch and was left as is.
- **Not changed:** `tokenize` in askIndex.ts (the export page's search) still splits on ASCII only; it is the export's code.
