# WP4a review: big project's first map and honest progress (commit 3ddbe97d)

Reviewer: code review only (no tracked file edited, no e2e run). Reviewed against `wp4a-brief.md`, `wp4a-report.md`, `wp4a.diff`, edge-matrix row P12 and the world-view spec (compile, progress, pane).

## Verdict: Changes needed

| Severity | Count |
|---|---|
| Critical | 0 |
| Important | 5 |
| Minor | 11 |

The core mechanism is sound:
- The listing first map, the read cap, the beat-driven progress, the timeout rearm and R3 (main's index waits on `whenCompiled`) all work as designed.
- A stored world always wins over a provisional one in host `get` (`worldHost.ts:935-941`).
- A provisional world is never persisted: only the full compile calls `saveCompiled`.
- `whenCompiled` uses `allSettled`, so a failed compile never starves the code graph and there is no deadlock.
- The new reads keep the byte reader (`readCapped`, `MAX_SOURCE_READ_BYTES`), so the >512 MiB rule holds.
- No new git invocation was added; the listing still goes through the gitSafety builders.
- The renderer additions use no `.at` or `findLast`. The new `Object.hasOwn` calls are in main and in tests only.

The changes needed are in five places:
- A provisional world can leave the pane through Export and Ask looking complete.
- A pane remounted mid-compile can stick on the provisional map.
- The provisional note contradicts itself on capped repositories.
- The notice lies over the legend in narrow panes.
- The world process is over its memory budget.

## Tests run (unit only)

- All world, codeIngest, codeGraphSnapshot, renderer world and shared suites: 133 files, 3145 passed, 4 skipped.
- Coverage on `src/main/world/**`, `src/shared/world/**`, `codeIngest.ts` and `worldNotes.ts`: every file touched by WP4a is at 100%.
  - The only file below 100% in that glob is `lumopolisOpen.ts`. Its test lives outside the paths I ran, and WP4a did not touch it.
- `endpointActivityGuard`, `gitSafety*`, `mainThreadScan` and `lumopolisOpen`: 6 files, 105 passed.
- `mainIpcMemory`, run alone: 369 passed.
- I did not rerun the async-main and installer-update gates under those names. The report says they are green in CI (see Cannot verify).

## Important

### I1. A provisional world is exported, and used by Ask, as if it were complete
- **Where:**
  - `src/main/index.ts:2870`: `getWorld: (root) => worldClient.get(root, { refresh: false })`
  - `src/main/world/exportIpc.ts:168`: `const doc = await deps.getWorld(root); if (!doc) return NO_SAVED_WORLD`
  - `src/main/world/askRunner.ts:107`: Ask uses `deps.client.get(root, …)`
  - Host `get` (`worldHost.ts:941`) returns `provisional.get(key)?.doc` when no world is stored.
- **What happens:**
  - Export never checks `provisional`, and `exportSanitize` copies `filesRead`/`filesListed` but drops `provisional`.
  - The exported page therefore shows a map with no lines, no boundaries, no test state and fallback names, and no note that it is unfinished.
  - The pane's Export copy reinforces this. `WorldView.tsx:799` says "an export uses the map as it was last saved", but nothing has been saved yet.
  - Ask answers from the same doc: no edges, no evidence and fallback labels, so its answers are confidently thin.
- **Failure scenario:**
  1. Open a 50,000-file repository. The first map appears in about 3 s.
  2. Within the next ~30 s, click Export. The page is written.
  3. A reader of the shared page sees a city of disconnected buildings and nothing says it was a draft.
  4. The same applies to an Ask in that window ("what talks to the API?" gets "nothing").
- **Fix:** keep the provisional doc a pane-only thing.
  - Either: host `get` returns it only when asked (`get(key, { provisional: true })`, used by the renderer's `world:get` path only). Export and Ask then see `null` and get "still mapping" or "no saved world" as today.
  - Or: `exportIpc` refuses `doc.provisional === true` with a "Still mapping: export when the map is done" result, and `askRunner` waits on `whenCompiled(root)` (bounded) before reading.
  - Also add a test that export of a provisional doc is refused.

### I2. A pane remounted during the first compile can stay on the provisional map for good
- **Where:**
  - `WorldView.tsx:341-347`: when `worldGet` returns data, the mount effect calls `setDoc(res.data)` and returns. It never compiles or joins.
  - The host compile failure path (`worldHost.ts:926-930`) clears `provisional` but posts nothing.
- **What happens:**
  - After a remount (tab switch, pane close and reopen, project switch and back), `worldGet` returns the provisional doc.
  - The pane shows it with "Still reading the files…" and no progress, since progress shows only when there is no doc.
  - If the original compile succeeds, `saveCompiled` posts `updated` and the pane recovers.
  - If it fails (call timeout on a silent host, a read error, host crash, `noRepo` mid-run), nothing is posted. The pane keeps the stale provisional doc and its "Still reading" note indefinitely, with no error and no Retry.
  - The host has already dropped the provisional map, so even a later `get` would return null, but nothing triggers one.
- **Failure scenario:**
  1. Open a big repository and switch to another terminal while the first map is up.
  2. The compile fails (for example, the host is killed by the memory monitor; see I5).
  3. Come back: the remounted pane shows the half-map, saying "Still reading the files", forever.
- **Fix:**
  - The host posts a terminal event for the key whenever a compile ends without saving while a provisional map existed (`post({ kind: 'updated', projectKey })` in the `finally` when `provisional` had the key). The pane's `onWorldUpdated` then re-gets null and shows its empty/error state.
  - Alternatively or additionally, the renderer treats `doc.provisional === true` from `worldGet` as "a run is going": it sets `mapping` and joins the compile, which is the joining WP4b plans.
  - Add a renderer test for remount, then compile failure.

### I3. The provisional note contradicts itself on a capped repository, and "fill in" is untrue for unread files
- **Where:**
  - `drawFirst` (`worldHost.ts:823-833`) runs the full `compile` over the listing.
  - `compile.ts:582` runs `cappedReads(files)` regardless, and `compile.ts:755` adds `filesRead`/`filesListed` whenever `traced !== null`.
  - `worldNotes.ts:53-57` then joins the provisional note with `readCappedNotice`.
- **What happens:** for a repository over 20,000 files, the first map's note reads:
  > Still reading the files: lines and details fill in when they are done. All 50,000 files are shown, but only 20,000 were read for the lines between them.
  - The second sentence says 20,000 files *were* read while nothing has been read yet.
  - The first sentence promises lines and details for all of them, while 30,000 will never be read.
  - Each sentence is accurate on its own in some state. Together, at the moment they show, both are wrong.
- **Fix:**
  - Strip `filesRead`/`filesListed` from the provisional doc in `drawFirst`, or skip `readCappedNotice` when `provisional`.
  - If the cap should be announced early, word it in the future tense: "Reading 20,000 of 50,000 files for the lines; the rest are shown without them."
  - Make the provisional sentence true for capped repositories too, for example "Still reading files: lines appear when that is done." (it no longer promises per-file details for every file).
  - Add a `worldNotes` test for provisional plus capped.

### I4. The provisional notice lies over the legend in a narrow pane (confirmed)
- **Where:**
  - The notice slot at `WorldView.tsx:905`: `position:absolute; top:12; left:50%; transform:translateX(-50%); maxWidth:calc(100% - 24px); zIndex:4`.
  - The legend at `WorldView.tsx:878` and `WorldLegend.tsx:70-75`: `top:12; right:12; width:220; zIndex:2`.
- **What happens:**
  - The slot is centred on the whole stage and never accounts for the legend reserve that the camera fit honours (`legendReserveScaled`).
  - In a 416 px pane the open legend spans x ≈ 184–404, which crosses the centre line at 208. Any notice there overlaps it.
  - The legend chip (x ≈ 320–404) is overlapped by any notice wider than ~224 px.
  - The provisional sentence is ~70 characters at 12 px, about 390 px, so it fills nearly the full width.
  - On a capped repository the joined note (I3) runs ~160 characters and 3–4 lines.
  - The notice's zIndex 4 is above the legend's 2, so it covers the legend's head and toggle.
  - The gap existed before WP4a (any long files note could do it). WP4a turns it into a first-impression problem: every big project now shows a long notice for ~30 s, at the top, over the legend.
  - The reported observation (416 px pane, 1280x800@2x, ~30 s) matches the geometry exactly.
- **Failure scenario:** in a narrow pane, the user cannot read or reach the legend toggle during the whole first-map phase, and the notice text sits on the legend's panel background.
- **Fix:**
  - Lay the notice slot out in the space left of the legend: `left: 12, right: legendReserveScaled(open, w, scale)`, centred inside that box (flex `justifyContent:center`, no `translateX`).
  - Or, when the pane is under `LEGEND_ASIDE_PX`, drop the notice below the legend's chip row.
  - Shorten the provisional string (see I3).
  - Add a responsive check: the notice and legend boxes are disjoint at 416, 600 and 732 px.

### I5. Memory: the world process exceeds its binding budget
- **Where:** the report's measurements.
  - Repository row: 263–269 MB against the 246 MB budget (+20% over the baseline).
  - Folder row: 177 MB against 170 MB in one of two runs.
- **What happens:**
  - The brief says memory "must not grow past" the budget, and both rows exceed it.
  - The cause, per the report and the code: `drawFirst` runs the *full* compile pipeline (group, layout, labels, annotations, doc build) over 50k paths. The process reaches its high-water mark twice, and the first map's doc stays referenced in `provisional` while the full compile builds its own.
  - Host `get` also returns the provisional doc, which is structured-cloned on every `get` across the port.
- **Failure scenario:**
  - On a smaller machine, or a repository just past 50k files, the extra ~20–25 MB is what tips the utility process into its memory monitor or limit.
  - That kills the full compile and, combined with I2, strands the pane on the provisional map.
- **Judgment:** Important and blocking unless the controller explicitly waives the budget for this row. I would not waive it: the first map is meant to be the *cheap* view, and here it costs a second full pipeline.
- **Fix:**
  - Make the first map a lighter pass: layout and grouping only, with no annotations, no doc-wide label pass and no test or run stages.
  - Drop `out.cache` and the stage material immediately; keep only the doc.
  - Release `provisional` as soon as the full compile has its `layoutFrom` (copy the layout, then delete), rather than in `finally`.
  - Re-measure both rows.

## Minor

- **M1. Two compiles for one key break "progress only rises"** (`worldHost.ts:995`, `worldHost.ts:899`).
  - A second `snapshotFromFiles` for the same root calls `runPct.set(early, 0)` while the first run is going, so the shown percentage drops to 0.
  - The second compile, finding no prescan (the first took it), starts from 0 and reads everything again. `drawFirst` may run twice, which adds to I5.
  - Joining is WP4b's work, but the commit claims monotonic progress.
  - Fix: `runPct.set(early, Math.max(runPct.get(early) ?? 0, 0))` (do not reset a running key), and skip `drawFirst` when `provisional` already has the key or a run is going.
- **M2. A failed snapshot leaves the provisional map** (`worldHost.ts:1022-1024`).
  - The catch deletes `runPct` but not `provisional`. If `drawFirst` finished before the failure, the map is served by `get` for up to `PRESCAN_TTL_MS` (120 s) with "Still reading the files".
  - Fix: `provisional.delete(early)` in the catch, plus post `updated`.
- **M3. `drawFirst`'s comment is inaccurate about labels** (`worldHost.ts:826-827`).
  - It says "labels come from the cache alone (no model)". With `llm` null, `labelWorld` returns fallback labels without consulting the label cache, so district names change when the full world lands.
  - Fix: use the cache (`cacheOnly`), or correct the comment.
- **M4. `drawFirst` is not serialized with the compile.**
  - If the snapshot (reads) finishes before the listing compile in `drawFirst`, the full compile starts with no `provisional` entry and so no `layoutFrom`. The provisional map then lands under a running compile and positions jump when the full world replaces it.
  - The window is narrow on big repositories, wider on 2,000–5,000-file ones.
  - Fix: the compile awaits an in-flight `drawFirst` promise for the key (bounded) before reading `provisional`.
- **M5. A stale `runPct` entry can be left behind.**
  - If the client's compile call never reaches the host after the snapshot (main-side failure between `snapshotOf` and `call('compile')`), `runPct` keeps the key, and `drawFirst`'s `runPct.has(key)` guard passes.
  - Fix: expire `runPct` entries made by a snapshot alongside the prescan TTL.
- **M6. A watcher compile can take a prescan meant for the explicit compile** (`takePrescan` in `serial`).
  - For a file edited between the snapshot's read and the compile, the scans are stale for that file.
  - The window is narrow. Fix: prescans keyed by a token returned to the client, not by root alone.
- **M7. `filesRead` counts reads attempted, not reads that succeeded** (`compile.ts:755`: `traced.size`).
  - An unreadable or oversized file in the capped set is still counted as read.
  - Fix: count successful reads, or word the note "chosen for reading".
- **M8. Oversized files are treated inconsistently in the snapshot** (`fileSnapshot.ts`).
  - A read file whose text is over 512K chars is dropped from `files`, while an unread file past the cap stays in `files` whatever its size.
  - Fix: decide one rule (keep both, with no imports).
- **M9. `eachLimit` keeps its workers going after one rejects** (`readCap.ts`).
  - The run rejects, but the other workers drain the queue, so reads continue after the compile has failed.
  - Fix: a shared `stopped` flag checked before each `next`.
- **M10. `readOrder` recomputes `readTier` (regexes) inside the sort comparator** (`readCap.ts`).
  - That is O(n log n) regex runs on 50k paths.
  - Fix: compute the key once per path (decorate, sort, undecorate).
- **M11. Possible flake in `tests/electron/worldFirstMap.test.ts`.**
  - `until()` gives up silently after 400 × 5 ms = 2 s. On a slow runner, `until(() => firstAt > 0)` can return before the first map exists, and the next assertion on `first.provisional` fails with a misleading message.
  - The integration budgets themselves (first map < 15 s, done < 60 s, 120 s test timeout) are generous and fine.
  - Fix: make `until` throw on expiry and give it a budget in line with the 15 s first-map budget.

## Judgment on the memory overage

Not acceptable as shipped (I5). Both measured rows are over a budget the brief calls binding:
- the repository row by ~7–9%;
- the folder row in one of two runs.

The overage is structural, not noise: the first map runs the whole pipeline a second time and its doc is retained alongside the full compile's. Fix it with a lighter first-map pass and earlier release of the provisional doc, or get an explicit, recorded controller waiver with a new budget. I recommend the fix.

## Judgment on the notice/legend overlap

Confirmed by the code (I4). The notice slot is centred over the whole stage at zIndex 4, while the legend sits top right at zIndex 2. In a 416 px pane the open legend crosses the centre line, so overlap is geometric certainty, not a rendering accident.
- WP4a did not create the slot, but it now puts a long notice in it on every big project for ~30 s. Combined with I3 it becomes 3–4 lines.
- It is a first-impression defect on exactly the projects WP4a targets. Fix the slot's layout (keep it out of the legend reserve) and shorten the string.

## Cannot verify

- The e2e results, screenshots and video in the report (e2e lock held by other agents; not run).
- The memory figures (263–269 MB, 177 MB) and the timing figures (3.2 s / 1.6 s first map, ~30 s settle). Both are from the report only.
- That the new tests fail without the change: I did not revert and run.
- CI runs 45108046885 and 45115430817, and the async-main and installer-update gates as run in CI.
- Whether, after main's background index completes, later git compiles take imports for all files from main's graph snapshot. If so, `readCappedNotice` ("only 20,000 were read") overstates the gap on those later worlds.
- The root cause of the reported "stuck at 55%" on a real `gh` project; the report's explanation (call timeout without the rearm) is plausible from the code but not reproduced.
- macOS and Linux behaviour of the 32-way read concurrency (EMFILE headroom under low `ulimit -n`). On Windows the handles are closed in `finally` and errors become null reads, so no leak is visible in the code.
