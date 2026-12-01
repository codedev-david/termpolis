# Caveat 5 report: Lumopolis proven on macOS and Linux

Status: DONE. Both Lumopolis jobs are blocking since f68a1077, after two greens in a row on d20b1103.

## What changed, by file

### b6903bc2: new platform e2e and the CI jobs
- `e2e/world-platform.spec.ts` (new, 472 lines). Opens Lumopolis on a project under a path with spaces (`termpolis platform …/My Project`) and:
  - records the renderer (WebGL with or without SwiftShader, or the 2D list) to `test-results/lumopolis-shots/renderer.json` and the step summary, and asserts the pane works in whichever mode ran;
  - saves screenshots 01-opened, 02-district-zoom, 03-building-card, 04-line-card, 05-floors, 06-tour, 07-design-world, 08-2d-map, plus a video;
  - checks every building id, member path and card text for backslashes (mac and Linux);
  - on a case-sensitive file system, checks that `Util.ts` and `util.ts` become two members (it skips, with a note, where the file system ignores case);
  - types `lumopolis` in bash and in zsh (mac and Linux) and checks the pane opens for that folder each time. In CI it fails if either shell is missing.
- `.github/workflows/test.yml`:
  - new job `e2e-lumopolis-macos` (macos-latest, `continue-on-error: true`): builds, then runs `npx playwright test e2e/world` and uploads `lumopolis-shots-macos` (shots, renderer.json, video and the world-visual images; 14 days);
  - Linux: the world specs already run in `e2e-full` (ubuntu-24.04, 4 shards, `xvfb-run`, the existing launch path, no no-sandbox set from JS). Each shard now uploads its shots, and a new job `e2e-lumopolis-linux-shots` merges them into `lumopolis-shots-linux` (14 days). It only merges artifacts, so it runs no Playwright;
  - `Install zsh` step added to e2e-full for the shell check.

### fb1abb4b: fixes from the first CI runs
- `src/renderer/src/components/World/WorldView.tsx` and `tests/renderer/world/WorldView.test.tsx`: the 2D map list got bottom padding so its last rows clear the ask bar (superseded by c3f70331).
- `e2e/world-platform.spec.ts`: first-open timing is logged in stages, a check that something shows at once, a zsh guard, and no video on Windows CI (e2e-windows has no Playwright ffmpeg).
- `.github/workflows/test.yml`: Linux zsh install now runs `compaudit` and fixes the folder permissions, so zsh's insecure-folders question no longer eats the typed command.
- `e2e/world-visual.spec.ts`: the flight check reads the shape of the easing, not fixed sample values that a slow runner misses.
- `e2e/world-view.spec.ts`: the typing test also reports echo with no compile running, as a baseline.

### c3f70331: first open, 2D list, typing breakdown
- `src/renderer/src/components/World/WorldView.tsx`: the 2D map list now ends above the ask bar (`bottom: below`) instead of padding under it, so neither the suggestion chips nor the box covers a row. Test: `tests/renderer/world/WorldView.test.tsx` "the 2D map list ends above the ask bar laid over the pane's foot" (bottom 0px with no bar, 144px with a 120px bar).
- `e2e/helpers/world.ts`: new `expectPaneOpens(page)`. It asserts that the pane or its "Opening Lumopolis…" frame is visible within the default 5 s, then allows 60 s for the pane itself. Used by the first open in `world-ask`, `world-export` and `world-view`.
- `e2e/world-view.spec.ts`: the typing summary reports the worst echo by quarter of each compile, and for the first compile apart from the recompiles. The 50 ms budget is unchanged.

### 6ff92420, e94d2ea4, 09d08d99, e6d9c45b, 32bde419: macOS typing diagnostics (test only)
All five commits change only `e2e/world-view.spec.ts` test 5. The 50 ms budget and its assertion are unchanged. Each commit adds printed evidence:
- **6ff92420:** main's 10 ms timer lateness, and Electron's per-process CPU from `app.getAppMetrics()` every 250 ms.
- **e94d2ea4:** each key's echo split into three legs: page to main, main to the shell and back, and main to the page's screen. The legs are stamped in main by a second `terminal:write` listener and a wrapped `webContents.send` for `terminal:data`.
- **09d08d99:** the page's own 10 ms timer lateness, and its long tasks.
- **e6d9c45b:** the window's and the page's focus state. It then brings the app to the front before typing.
- **32bde419:** the page's long animation frames during and outside compiles, with their rendering time and the scripts that ran in them.

No user-facing wording changed. The installer-update and endpointActivityGuard gates were not touched.

### f945e409, cdecffe2, 9b3a66ce: more typing diagnostics (test only)
- **f945e409:** adds the page's frame rate (`requestAnimationFrame` gaps), the blocking time inside each long animation frame, and whole-machine CPU from `os.cpus()`.
- **cdecffe2:** listed the runner's busiest processes with `ps`, on CI only, on macOS and Linux only. It found Spotlight. It was removed in 79b26e50, as the coordinator asked: even guarded, it was process enumeration, which this project keeps out of its code.
- **9b3a66ce:** main stamps each key with `performance.timeOrigin + performance.now()`, the page's own monotonic clock, instead of `Date.now()`.

### 79b26e50, 3d9a9b71, dc7d863d, d20b1103: Spotlight on the macOS runner (CI only)
- **79b26e50:** turns Spotlight indexing off before the macOS Lumopolis specs (`sudo mdutil -a -i off`) and removes the `ps` listing.
- **3d9a9b71** and **dc7d863d:** diagnostics for one run each. 3d9a9b71 probed which folders Spotlight indexes. dc7d863d kept indexing on and sampled what it indexed while the specs ran.
- **d20b1103:** removes both diagnostics and keeps indexing off, with a comment that gives the evidence.

### f68a1077: both Lumopolis jobs blocking (CI only)
- Removes `continue-on-error: true` from `e2e-lumopolis-macos` and `e2e-lumopolis-linux-shots`, and rewords the macOS job's comment from "Not blocking until it has been green twice in a row" to "Blocking since it was green twice in a row (runs 44995369453 attempts 1 and 2)".
- The Linux world specs already ran blocking inside `e2e-full`; the Linux shots job only merges their screenshots.
- Left as it was: `e2e-smoke-macos` still runs `e2e/world-export.spec.ts` too. That duplicates one spec of the new job (a couple of minutes), but it is harmless, and changing an already-required job was outside this step.

## Runs

| Run | Commit | e2e-lumopolis-macos | e2e-full (4) (Linux world specs) | e2e-lumopolis-linux-shots | e2e-windows (4) |
|---|---|---|---|---|---|
| 44965506721 | b6903bc2 | failure | failure | success | failure |
| 44967025851 | 8d75ec7f | failure | failure | success | failure |
| 44969132998 | fb1abb4b | failure (typing p95; world-ask flaky) | success | success | success |
| 44972708348 | c3f70331 | failure (typing p95 only; 49 passed, world-ask first open now passes) | success | success | success |
| 44974570097 | 1736fba7 (with 6ff92420) | failure (typing p95 only) | success | success | success |
| 44977359375 | e94d2ea4 | failure (typing p95; one world-visual flaky) | success | success | success |
| 44979572608 | 09d08d99 | failure (typing p95 only; 49 passed) | success | success | success |
| 44981630615 | e6d9c45b | failure (typing p95 59.9 / 61.0; app already frontmost) | success | success | success |
| 44983975071 | 32bde419 | failure (typing p95 57.1 / 61.1) | success | success | success |
| 44985970548 | f945e409 | failure (typing p95 59.0 / 56.5; machine 287-292% of 300%; one world-visual flaky) | success | success | success |
| 44987776809 | cdecffe2 | failure (typing p95 56.0 / 55.5; `ps` names Spotlight) | success | success | success |
| 44989245783 | 79b26e50 | failure (Spotlight off, typing p95 53.6 / 55.1, a bad clock in the stage split) | success | success | success |
| 44989391005 | 3d9a9b71 | **success** (Spotlight off; 54 passed; typing p95 18.1) | success | success | success |
| 44993575771 | dc7d863d | failure (Spotlight deliberately ON for the sampler; typing p95 60.3 / 58.0) | success | success | success |
| 44995369453 attempt 1 | d20b1103 | **success** (54 passed; typing p95 40.8, max 64.4) | success | success | success |
| 44995369453 attempt 2 | d20b1103 | **success** (54 passed; typing p95 18.4, max 22.5) | success | success | success |
| 44999263065 | f68a1077 (blocking) | **success**, now blocking (54 passed; typing p95 18.5, max 38.4) | success | success, now blocking | success |

Every job in both d20b1103 attempts and in the f68a1077 run (the first with both jobs blocking) was green, including the export-page jobs, installer-update and the Windows and Linux e2e shards.

## Renderer per OS

| OS | Mode | GL renderer |
|---|---|---|
| macOS (macos-latest) | WebGL on SwiftShader | ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0)), SwiftShader driver) |
| Linux (ubuntu-24.04, xvfb) | WebGL on SwiftShader | ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver) |
| Windows CI | WebGL on SwiftShader | SwiftShader (Subzero) |

The 2D fallback did not run as the automatic fallback on any OS. Shot 08 is the 2D map turned on by hand, so the list layout is still checked.

## Platform checks (run 44969132998)

| Check | macOS | Linux | Windows CI |
|---|---|---|---|
| Ids, members and card text with no backslash | 41 checked, pass | 47 checked, pass | 41 checked (backslash check not applied) |
| Two files differing only in case | skipped: APFS ignores case | pass: `Util.ts` and `util.ts` are two members | skipped: NTFS ignores case |
| Project under a path with spaces | pass | pass | pass |
| `lumopolis` in bash | pass | pass | not run |
| `lumopolis` in zsh | pass | pass (after the compaudit fix) | not run |

## macOS first open: what took more than 5 s

Timestamps from world-platform's first open (run 44969132998), ms after the click:

| Stage | macOS | Linux | Windows CI |
|---|---|---|---|
| Something on screen ("Opening Lumopolis…" frame) | 164 | 254 | 201 |
| Pane mounted | 6862 | 1809 | 754 |
| Project named in the header | 6899 | 1880 | 861 |
| Map drawn | 7266 | 2780 | 1918 |

- The time goes into loading the lazy WorldView chunk (three.js and the scene code, behind `Suspense`) on a cold macOS runner. The pane mounts about 6.9 s after the click, and the project is named 40 ms later. The world compile and the embedding model are not on this path: the header and map follow within 0.4 s of the mount.
- The app does not stall and the pane is not blank: the "Opening Lumopolis…" frame shows from 164 ms until the pane replaces it, in every run.
- So the 60 s limit only covers the cold chunk load. `expectPaneOpens` still asserts that visible progress (the frame or the pane) appears within the original 5 s.
- Product note: about 7 s on the frame is a slow first impression on a cold Mac, even though it is never blank. A warm second open is quick. Preloading the chunk when the app is idle would remove most of it. That is reported here, not done, because it changes start-up work.

## Typing while a world compiles

The budget is p95 keystroke-to-echo under 50 ms during a compile (unchanged).

| | macOS | Linux | Windows CI | Windows local |
|---|---|---|---|---|
| p95 during compile | 65.1 / 60.8 (two tries, fail) | 18.9 | 22.8 | 25.1 |
| p50 during compile | 27.8 / 36.2 | 9.9 | 17.5 | |
| p50 with no compile running | 18.3 / 16.2 | 6.9 | 15.8 | |

- macOS idle echo is already 16-18 ms at the median, against 7 ms on Linux. During a compile it rises by another 10-20 ms. Linux rises by about 3 ms.
- On Windows, keys go straight from the renderer to the pty host. On mac and Linux they go through the main process, which also builds the code graph and saves the world during a compile. Linux has the same route and stays well inside the budget. So the macOS excess is more likely the 3-vCPU macOS runner's CPU contention than main-process work, but this is not proven.
- Run 44972708348 (c3f70331) broke the macOS echo down. Two tries: p95 63.8 and 58.3 ms (p50 26.6 and 38.0), idle p50 16.3 and 13.7 ms.
  - By quarter of the compile, the worst echo is flat: 53-76 ms in every quarter on try 1 and 58-59 ms on try 2. So no one phase is to blame (not main reading the project at the start, not main saving the world at the end).
  - First compile (main also builds the code graph) against recompiles: 75.6 vs 64.9 ms, and 57.9 vs 59.2 ms. The first compile is no worse.
  - A flat lift across the whole compile fits CPU contention while the utility process compiles, not a stall at one point in main. Later runs measured each leg to find where the time goes.
- Main's side (6ff92420, run 44974537436 on macOS): main's 10 ms timer is late by p50 0-1, p95 3-7 ms during compiles, so main does not stall. Electron's total CPU during compiles is about 50% of one core (the compile's utility process about 25%, main about 17%) on a 3-core runner, so Electron does not saturate the machine.
- Per-key legs (e94d2ea4 run 44977359375 and 09d08d99 run 44979572608), stamped in main as each letter arrives and as its echo leaves:

  | Leg, ms (p50 / p95) | macOS during compiles | macOS idle | Linux during compiles | Linux idle |
  |---|---|---|---|---|
  | page to main | 1 / 3-10 | 1 / 1-2 | 0-1 / 1-4 | 0-1 / 1-2 |
  | main to the shell and back (pty host and bash) | 0-1 / 2-4 | 0-1 / 0-2 | 0-1 / 2-3 | 0-1 / 0-2 |
  | main to the page's screen | 21-32 / 59-64 | 16-18 / 27-50 | 10 / 16-21 | 7-11 / 11-13 |

  The whole excess is in the last leg: from main sending the echo to the page showing it. The echo takes the write scheduler's fast path straight into xterm (writeScheduler.ts, the small-write echo path), so no frame wait is designed in.
- The page's side (09d08d99): the page's own 10 ms timer is late by p95 50-54 ms (max 62-164) during compiles on macOS, and by p95 13-41 ms (max up to 147) with none running. In those same windows the page had no long tasks at all. On Linux it is late by p95 9 ms. So the page is not busy with its own script. Its thread is simply not run promptly, while Electron uses only about half of one of the 3 cores.
- `backgroundThrottling` is already false on the main window (src/main/index.ts:845), so this is not Chromium's own throttling.
- Frontmost test (e6d9c45b, run 44981630615): the test now brings the app to the front first (`app.focus({ steal: true })`, show, focus) and prints focus state before and after. Both tries show the window focused, visible and not hidden, and the page visible with focus, even *before* that step. So the app was already frontmost, and the idea that macOS deprioritises a background app is disproven. The result was unchanged: p95 59.9 / 61.0 ms (p50 35.8 / 41.0). Main to the page's screen was p95 58 / 59 ms. The page timer was late by p95 55 / 54 ms during compiles, again with no long tasks. Main's timer p95 was 3-4 ms, and Electron used 54-56% of one core.
- Long animation frames (32bde419, run 44983975071): p95 57.1 / 61.1 ms again. Both tries had 17-18 long frames during the compiles. They added up to 1616 and 2366 ms of the 4378-4477 ms of compiles, and the longest were 365 and 546 ms. Yet those frames held only 18-20 ms of rendering, no script of 5 ms or more, and no long task. Outside the compiles there was one long frame (54 ms) or none. About one long frame per compile. So during each compile the page goes hundreds of ms without producing a frame, while its own thread does almost nothing.
  - That rules out the page's own script and layout. What is left is frame production itself: the compositor or GPU process, where the world's continuous requestAnimationFrame loop draws the 3D scene on SwiftShader (LLVM backend on the macOS runner).
  - The same scene on Linux SwiftShader (Subzero) keeps the echo p95 at 16-21 ms.
- Frame rate and whole-machine CPU (f945e409, run 44985970548): p95 59.0 / 56.5 ms.
  - The page paints 53 frames a second with no compile running, and 26-31 a second during the compiles. Frame gaps: p95 85-100 ms, max 1284 ms. Its long frames show 0 ms of blocking work.
  - **The whole runner is saturated: 287-292% of 300% busy during the compiles, and 257-300% with none running.** This app's Electron uses only 52-55% of one core of that (7-15% between compiles).
  - So more than two of the runner's three cores are held by processes outside this app the whole time. Playwright runs one worker (`workers: 1`), so no second app is competing.
  - The page's thread and its compositor then simply wait for CPU. That explains the late timer with no long task, the long frames with no work in them, and the slow last leg of the echo.
  - Locally on Windows the same measurement works (16 of 22 cores busy, from the laptop's own load).
- Runner processes (cdecffe2, run 44987776809). On CI, on macOS and Linux only, the test listed the runner's busiest processes (`ps`) as the compiles ended. It never ran on a developer's machine. p95 was 56.0 / 55.5 ms, with the machine at 280-294% of 300%. The top entry both times was **Spotlight**:
  - `mds_stores` at 31.7% and 48.0% of a core, indexing since the VM booted (elapsed 19:50);
  - `mds` at 6-10%, and two or three `mdworker_shared` at about 6% each.
  - The app's own processes (the Electron main and its helpers) totalled about 50%. WindowServer was at 7%, and the Playwright test runner (node) at 10-12%.
  - So a fresh runner indexes its disk, and every project and world the specs write, through the whole job. That takes CPU the app is not using.
- Fix (79b26e50): the macOS Lumopolis job turns off Spotlight indexing before the specs (`sudo mdutil -a -i off`, then prints `mdutil -a -s`). This changes only the runner. The app and the 50 ms budget are unchanged.
  - The same commit removes the `ps` listing from the test, as the coordinator asked. Even guarded to CI and non-Windows, it was process enumeration, which this project keeps out of its code.
  - The probes that use only Electron and os APIs stay: `getAppMetrics`, `os.cpus()` busy share, timer lateness, frame rate and long animation frames.
- Result with Spotlight off:
  - Run 44989245783 (79b26e50): the page recovered. Frames went from 26-47 to 55-56 a second (gap p95 19 ms), the page timer's p95 from 48-55 to 11-16 ms, and long frames from 17-26 to 1-4. The typing p50 fell to 15-18 ms. p95 was still 53.6 / 55.1, and the stage legs read nonsense: page to main 65 ms, main to screen negative. Main stamped Date.now() while the page used its monotonic clock, and Date.now() drifted 60-80 ms against it during that run.
  - Run 44989391005 (3d9a9b71, the probe commit, Spotlight still off for the specs): **passed, 54 tests, typing p95 18.1 ms** (p50 11.5, max 21.2). Main to the page's screen p95 was 18 ms, the page drew 60 frames a second during the compiles (max gap 19 ms), and the machine was 241% busy during the compiles, 76% between them.
- Which files was Spotlight indexing? The coordinator asked this before the runner fix can be accepted.
  - Probe (3d9a9b71). Before the specs, with indexing still on, a world-like JSON file was rewritten 20 times (temp file, then rename) in five places: the test's temp userData under TMPDIR; `~/Library/Application Support/TermpolisProbe`, where a real Mac keeps the worlds (`app.getPath('userData')/world/`); a `.noindex` twin of it; `~/Library/Caches`; and the workspace.
  - After 90 s none of the five was in the index, the workspace control included. The indexer was still behind, so this part is inconclusive.
  - The same probe listed what the indexer *had* indexed in the previous 30 min:
    - 28,658 items under the checkout `/Users/runner/work/termpolis/termpolis` (node_modules from `npm install`, and the build);
    - 1,530 under the runner's own `actions-runner/cached/externals`;
    - about 100 more in runner folders.
    - TMPDIR, where the specs put userData and projects, holds 873 indexed items, so it is indexed too.
  - So the backlog at the start of the specs is the runner's own checkout and install. Whether the app's world writes add to it during the specs is not shown yet.
  - Sampler run 44993575771 (dc7d863d). Spotlight stayed ON through the specs, and every 20 s a sampler listed the indexed items changed in the last 25 s, by folder.
    - Typing failed again (p95 60.3 / 58.0 ms). The page was starved again: 27-32 frames a second during the compiles, frame gaps up to 1.2 s, page timer p95 51-52 ms, and the machine 275-292% busy. The stage split, now on one clock, puts it all in the last leg: page to main p95 2 ms, main to shell and back 1-2 ms, main to the page's screen 57-59 ms.
    - Over the ~17 minutes of specs the indexer finished only 8 new items: 6 in the checkout, 1 runner log, 1 Weather database. **No `termpolis-world-*` folder (the specs' userData and projects) appeared in any sample.**
    - The probe files written before the specs, checked after them:
      - the TMPDIR one (where the specs write): not indexed;
      - the workspace control: not indexed, so the indexer was still behind on the checkout;
      - `~/Library/Application Support/TermpolisProbe`: **indexed, by name**;
      - its `.noindex` twin: not indexed;
      - `~/Library/Caches/...`: not indexed.
- **The coordinator's two questions, answered from the dc7d863d sampler (run 44993575771):**
  1. *Which folders mdfind showed being indexed while the specs ran:* only `/Users/runner/work/termpolis/termpolis` (the checkout, 6 items summed over the samples), `/Users/runner/actions-runner/cached/_diag` (1, the runner's log) and `/Users/runner/Library/Weather/weather-data.db.changes` (1). Nothing else, over about 17 minutes of specs.
  2. *Whether the app's writes were among them:* **no.** In the e2e the app's userData (session, world settings, `world/` with the world JSON, stage caches and label cache) and the fixture projects all live in folders `launchWorldApp` and `makeRepo` create under `os.tmpdir()`: `/var/folders/…/T/termpolis-world-ud-*` and `termpolis-world-<label>-*`. No sample showed any `termpolis-world-*` path.
  - Caveat on that evidence: the sampler sees only items the indexer has *finished*, and it finished just 8 in the whole window. Its silence alone is therefore weak. The stronger evidence is the probe file rewritten under TMPDIR before the specs, which was still unindexed after them, while the one in `~/Library/Application Support` was indexed in the same time. Together with the 28,658 checkout items indexed in the 30 minutes before the specs, this shows the indexer was working through the checkout backlog, not the app's writes.
  - These test locations are not where a real Mac keeps the data: there userData is `~/Library/Application Support/Termpolis`, which the probe shows *is* indexed (see the product finding below).
- **`ps` listing:** added in cdecffe2 and removed in 79b26e50. At d20b1103, `e2e/world-view.spec.ts` has no `child_process`, `execFileSync` or `ps` (0 matches), and the workflow has no process listing or Spotlight diagnostics (0 matches for the sampler and probe names).
- **Verdict on the CI case: the runner's own files.** mds_stores and the mdworkers held 30-60% of a core all job (running since the VM booted) working through about 29,000 items from the checkout and `npm install`, queued before the specs began. They never reached the specs' own writes under TMPDIR: no sample showed them, and the TMPDIR probe was still unindexed after 17 minutes. With indexing off, the same app making the same writes passed at p95 18.1 ms. So turning indexing off (d20b1103, which also drops the diagnostics) is a runner fix only.
- **Product finding (not fixed, for a decision):** on macOS the app keeps worlds, stage caches and the label cache in `app.getPath('userData')/world/`, which is `~/Library/Application Support/Termpolis/world/`. The probe shows Spotlight does index that folder (by name). The `.noindex` twin was not indexed.
  - Each compile or recompile saves the world JSON and the stage cache through a temp file and a rename, so each save is one or two file events for the indexer.
  - With labelling on, the label cache adds one small `.txt` file per model reply (`world/label-cache/<sha256>.txt`).
  - On a real Mac that is a small, steady indexing cost while a watched project recompiles. It is far smaller than the runner's 29,000-item backlog, but it is not zero.
  - The fix the coordinator named would work: move the store to `world.noindex/`, or keep the label cache in fewer, larger files. Either needs a one-time move of existing stores and touches worldStore.ts and worldClient.ts (100% coverage). I have not made that change under this caveat: it alters where users' data lives, so I am raising it for a decision rather than slipping it into a CI task.
- **Final runs, Spotlight off (d20b1103, run 44995369453):**
  - Attempt 1: p50 15.9, **p95 40.8**, max 64.4 ms. The first compile (2.2 s, 27 keys) was the slow part: by quarter of the compile the maxima were 58.1 / 19.2 / 47.0 / 64.4 ms. Main to the page's screen p95 27 ms during compiles, 37 ms with none running; 53 frames a second during compiles, one 376 ms gap.
  - Attempt 2: p50 11.5, **p95 18.4**, max 22.5 ms. Main to screen p95 18 ms; 60 frames a second, max gap 19 ms.
  - Comparison: the budget is 50 ms (not raised). On the same commit Linux and Windows passed in e2e-full and e2e-windows, as on every run in the table. macOS with indexing on stayed at 55-61 ms.
  - Attempt 1 passed with less headroom than attempt 2 (9 ms under the budget). Its slow keys fell in the first cold compile, and its frame gaps point to the runner rather than the app, but this is the margin to watch if the job flakes.
- **Open product question (deferred, coordinator's ruling):** whether a user's indexed `~/Library/Application Support/Termpolis/world/` slows typing on a real Mac. That goes to the edge matrix as a measured check. Not built here.
- Product note: on a real Mac, Spotlight also indexes the files a compile writes, but a real machine has more cores and an idle indexer. The app's own threads were idle in every macOS measurement above.

## Visual check of ci-shots (run 44969132998)

Downloaded with `gh run download` to `ci-shots/macos/` and `ci-shots/linux/` (lumopolis-shots 01-08, renderer.json, video; about 55 world-visual images per OS). I viewed each lumopolis-shots image and a sample of world-visual.

| Shot | macOS | Linux |
|---|---|---|
| 01 opened | WebGL city, district labels readable, header and controls laid out; title sits at x=80, clear of the traffic lights | same; window controls on the right |
| 02 district zoom | district fills the view, building labels readable | same |
| 03 building card | card shows name, path with forward slashes, members; cramped at 1280x800 (about 3 lines before it scrolls) | same; the terminal shows a wrapped prompt echo (cosmetic, from the long runner prompt) |
| 04 line card | card readable; the "noteshost" label is faint behind geometry (minor) | readable |
| 05 floors | the preload building's card (IPC, "Built · no test results yet", "Runs in: renderer") over its floors; MAIN, PRELOAD and RENDERER districts labelled | same |
| 06 tour | the tour card shows its caption ("renderer"); the compiled tour's captions are the district names (compile.ts, by design) | caption "main"; the `util` and `Util` buildings are both drawn and labelled, so the case pair shows on the map |
| 07 design world | "A small pet shop", SHOP district, Build it button and the "Change the design…" box | same |
| 08 2D map | rows readable, but the ask chips covered the last rows (fixed in fb1abb4b and c3f70331) | same |

world-visual sample (termpolis-neon-overview on macOS, huge-neon-overview on Linux): neon districts lit, labels clear and apart, no black canvas, fonts render (system UI on macOS, a DejaVu-like sans on Linux), and the ask chips and box sit at the foot.

No black canvas, missing font or missing label on either OS.

## Visual check of the final ci-shots (run 44995369453, d20b1103)

Downloaded to `ci-shots-final/macos/` and `ci-shots-final/linux/`. I viewed macOS 01 and 08 and Linux 03, and both renderer.json files.

- Renderer: WebGL 2 on SwiftShader on both (macOS: SwiftShader on LLVM 10; Linux: SwiftShader Subzero).
- macOS 01 opened: the city with MAIN, PRELOAD and RENDERER labelled, the header clear of the traffic lights, and the suggestion chips and Ask box at the foot. The terminal path shows a folder with spaces (`/var/folders/…/T/termpolis platform MvnuVc/My Project`).
- macOS 08 2D map: the list now ends above the suggestion chips (the fb1abb4b/c3f70331 fix holds). The building card sits over the top of the map.
- Linux 03 building card: the card is readable, but it covers most of the Legend button (only "egend+" shows). At 1280x800 the pane's header and toolbar take 4 rows on macOS (the title row, then three rows of controls, with the close × on the Export row) and 5 on Linux (the title row, three rows of controls, and the close × alone on a fifth row). Both are layout issues at this pane width, which the responsive track (Track 3) is working on. I did not change them here.

## Bugs found

1. The 2D map list ran under the ask bar, so the suggestion chips covered its last rows (all OSes; seen in shot 08). Fixed: the list ends above the bar. Test: WorldView.test.tsx "the 2D map list ends above the ask bar laid over the pane's foot".
2. Linux CI: zsh's compinit insecure-folders question took the typed `lumopolis` as its answer. This was a CI setup issue, not a product bug. Fixed in the workflow (compaudit plus chmod).
3. Test robustness: first opens on cold macOS (expectPaneOpens), and the flight easing check (shape, not sample values).

## Concerns

- macOS typing now passes with Spotlight off on the runner (p95 40.8 and 18.4 ms on the two final runs), not by any app change. The 40.8 run had 9 ms of headroom.
- Product question for the edge matrix (not built): is typing slower on a real Mac when Spotlight indexes the worlds in `~/Library/Application Support/Termpolis/world/`? A `.noindex` store, or fewer and larger label-cache files, is the fix if it is.
- The cold first open on macOS takes about 7 s, with "Opening Lumopolis…" visible from 164 ms; the test asserts progress within 5 s.
- Building and line cards are cramped at 1280x800. The card covers the Legend button, and the header and toolbar take 4 rows on macOS and 5 on Linux, with the close × alone on the fifth (for Track 3).
- The macOS "noteshost" line label is faint behind geometry (minor).
- `e2e-smoke-macos` still duplicates the world-export spec.

## Minor fixes (review Minors 1 to 7)

Commit b0ecc269. Tests run 45003775391: green on attempt 2. On attempt 1, e2e-windows (2) failed in `e2e/git-dot.spec.ts` ("a clean tree with an unpushed commit…": the dot said "1 modified" where it expected "1 to push", and on the retry it never showed). Nothing in this commit touches git-dot or the app, and a re-run of the failed job passed.

1. **Focus steal (world-view.spec.ts).** The window is now only brought to the front when `process.env.CI` is set, so it never runs on a developer machine. The comment now says what is true: focus is printed, and the app is fronted on CI only so runs stay comparable. The focus hypothesis was disproven (e6d9c45b showed the app already frontmost), and the real cause was Spotlight.
2. **world-export test 0.** The stale 90 s comment is gone. Test 0 sets its own timeout of 180 s (300 s for proof runs), above the 150 s its waits add up to (60 s for the pane, then 30 + 30 + 30), so each step's own message is the one that fires.
3. **Quoted folder (world-platform test 8).** beforeAll creates a second project, `Other Project`, also on a path with spaces, with its own git repo. The quoted case runs `cd / && lumopolis '<other>'` and expects the pane to name `Other Project`, so an ignored argument (the pane staying on My Project) fails. It ran and passed on e2e-full (4) and on e2e-lumopolis-macos.
4. **Linux shots re-runnable.** `upload-artifact/merge@v4` has no `overwrite` input, so I removed the `e2e-lumopolis-linux-shots` merge job (nothing depended on it). Each e2e-full shard now uploads its own `lumopolis-shots-linux-shard<N>` with `overwrite: true`. The macOS shots and traces uploads also got `overwrite: true`.
5. **Row counts.** Corrected above: the header and toolbar take 4 rows on macOS and 5 on Linux.
6. **Forced 2D in CI.** The app has no switch that forces the 2D list (its "2D map" toggle is a different path, and it already runs in test 7), so this uses GPU flags. `launchWorldApp({ noWebGL: true })` replaces the SwiftShader switches with `--disable-gpu --disable-software-rasterizer`. Locally, neither `--disable-3d-apis` nor `--disable-webgl --disable-webgl2` removed WebGL while SwiftShader was on. With `TERMPOLIS_E2E_WORLD_2D=1`, world-platform asserts the pane really shows the 2D list ("GL: none"). Tests 1, 2, 9 and 10 run, and 3 to 8 skip (they need the canvas, or test the shell command, which the WebGL run covers). Shots go to `test-results/lumopolis-shots-2d/`. A new e2e-full step, "Lumopolis without WebGL (the 2D list)", runs this on shard 1 only, with `--output=test-results/world-2d`. In CI it took 8.3 s: 4 passed, 6 skipped. The first local run surfaced a test bug, not a product bug: test 1 counted each building once across the whole fallback, but the 2D view draws every building once on its flat map and lists it once below. The test now checks the svg rect and the list item separately and clicks the list item.
7. **Spotlight.** The step runs `sudo -n mdutil -a -i off || true`.

Local: world-platform passed in both modes (WebGL: 9 passed, 1 skipped; 2D: 4 passed, 6 skipped), and the edited specs pass `tsc`. Screenshot follow-ups F1 to F9 were left for Track 3.
