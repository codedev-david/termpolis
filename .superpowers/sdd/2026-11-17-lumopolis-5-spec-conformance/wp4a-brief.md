# WP4a: First map of a big project, fast and honest (P12)

This is part of the Lumopolis 2.0 edge-matrix work. The spec is docs/superpowers/specs/2026-11-15-world-view-design.md. WP4a runs on main, after WP1.

The controller has ruled it a **release blocker**. The first impression is everything, and today a big project makes the person wait minutes looking at a progress bar.

WP4b, which comes after this, covers the rest of the matrix's WP4: plain errors, Cancel, joining a compile on remount, and timeouts that cancel. Do not do WP4b work here, except where a speed change cannot be separated from it. If that happens, say so in the report.

## Read first
- `.superpowers/sdd/2026-11-17-lumopolis-5-spec-conformance/edge-matrix.md`: row P12, and "Work packages" item 4.
- `wp1-report.md`: the "M9: huge, measured locally" section.
- `wp1-round1-rereview.md`: the "Top performance costs" section, if present. Otherwise the summary below.

## What is measured today
On this laptop (Windows 11, Defender on), with the `huge` fixture (`WORLD_SCENARIO_HUGE=1`, 50k one-line files across 200 folders):

| Project | Files mapped | Time to first map | World process | Memory process |
|---|---|---|---|---|
| Plain folder | 20,000 (walk cap) | 98.8 s | 142 MB | 561 MB |
| Git repo | 50,000 (uncapped) | 196.1 s | 205 MB | 561 MB |

The reviewer's breakdown. None of these are WP1 regressions; all predate it.
1. **The snapshot reads one file at a time** (`fileSnapshot.ts:169-180`).
   - This is 75–95% of the world host's first map: 357 s cold for the 20k folder, 119 s warm for the 50k repo.
   - Parsing is nearly free; the cost is each open.
   - 32 reads at a time measured about 4.4× faster.
2. **The compile reads every file again** on a first map (`compile.ts:556-568`): 12–30 s.
3. **For a git repo, main reads and parses everything a third time** (`index.ts:2797` → `buildGraphFor`, `index.ts:2629-2632`), at the same moment, while memory ingest competes for the disk.
   - Folder worlds pay cost 1 again on every snapshot, because main never indexes outside git.
4. Grouping is not a bottleneck (0.4–0.9 s).

## Goals (binding)
Measure with the same `huge` fixture rows in `e2e/world-scenarios.spec.ts` on this laptop, before and after. Put the numbers in the report.

1. **A first readable map quickly.**
   - Target: a world drawn within **15 s** of Open, for both huge rows.
   - The whole compile is complete within **60 s**, with progress the whole way.
   - Mapping the parts from the file LISTING before every file is read is an accepted approach: grouping needs paths and sizes, and lines and details can fill in afterwards.
   - If a target can't be met, report the best you reached, where the remaining time goes, and what would close the gap. Do not quietly settle.
2. **Every file is read once per compile.**
   - Remove the compile's second read (cost 2): reuse the snapshot's contents or its hashes.
   - Bound read concurrency. Measure 16, 32 and 64, and pick one.
   - Keep the >512 MiB rule: never `readFileSync(…,'utf8')` on something unbounded, and use the existing byte readers.
3. **Main's code graph does not compete with the first map** (cost 3).
   - Either sequence it behind the world's first map, or share one read.
   - Pick one, record a Ruling, and prove with a test that the first map no longer waits on it.
   - Do not break code search: `code_*` tools must still be complete once indexing finishes.
4. **A file cap for git listings (P12).**
   - Every path may still be listed and grouped.
   - Content reads (for imports and lines) are capped. Start from the walk's 20,000, and give source files priority over others.
   - A pane note uses the existing notice mechanism. Any new or changed wording goes to David, listed old → new.
   - The cap must keep the map readable, and the count shown must be the true one.
5. **Progress that is honest.**
   - The "Mapping… N%" status must keep moving and must never sit at one value while work continues. A gh-backed project was seen stuck at "Mapping… 55%"; find out why, and fix it if it is in these stages.
   - A run longer than the 10-minute call timeout (`worldClient.ts:296-314`) must not error in the pane while the host keeps working. If the 60 s target holds, this becomes a guard; still test it.
6. **Memory stays bounded.**
   - The world process and the memory process must not grow past today's numbers by more than 20% on the huge rows.
   - Report the peak of both.

## Tests
- **Unit:**
  - read concurrency is bounded (never more than N in flight);
  - each file is read once per compile;
  - the git-listing cap's priority and count;
  - progress only ever increases, and the first-map event comes before the full compile.
- **Integration:** a first-map timing assertion with a generous CI budget on a mid-size fixture (CI machines vary). The tight 15 s / 60 s targets are checked locally on the huge rows and reported. Do not make CI flaky.
- **e2e:** the huge rows stay opt-in. Add one non-huge row that checks the first map arrives before the compile finishes, if the design makes that observable.

## Constraints (binding)
- **New user-facing wording:** none ships without David's sign-off. List every new or changed string in the report as old → new, with the reason.
- **Code:**
  - The renderer and the exported page are ES2020: no `.at`, no `findLast`.
  - Lumopolis files and codeIngest.ts keep 100% unit coverage. Repo gates are 97/96/95/96 and are never lowered.
  - tsc is clean, and eslint shows 0 errors.
  - No new MCP tools. Keep the endpointActivityGuard, installer-update and mainThreadScan gates green.
  - Main-process work stays fully async. execFile and spawn are only half async, and nothing synchronous may run on main's thread for large inputs.
  - Every git call goes through the shared argument builders, which carry the safety flags, including `core.fsmonitor=false`.
- **Monitored corporate laptop:**
  - Never run process or network enumeration (tasklist, Get-Process, wmic, Get-CimInstance Win32_Process, netstat, Get-NetTCPConnection).
  - Measure process memory from inside the app or the e2e through Electron's own `app.getAppMetrics()`, as WP1 did.
  - Never put credential-like words in shell commands or grep patterns.
  - Never set CI=true. Never npm install.
- **Vitest:** `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER`, and prepend `/c/Program Files/Git/cmd` to PATH. Run the main* suites alone.
- **e2e:**
  - Builds use the Tailwind 3 stand-in. Run `bash C:/Users/DAVIDE~1/AppData/Local/Temp/claude/6c3e0b63df8cb4f2/6355b06f-46c4-49bb-9195-9ad9d43ad305/scratchpad/tw3.sh` before building, and `tw4.sh` after.
  - NEVER commit postcss.config.js, src/renderer/src/index.css, tailwind.config.js, film-bugs-report.md or .superpowers/.
  - One e2e run at a time on this machine. Chain the lock wait and the run in ONE foreground command: `until mkdir /c/Users/DavidEngelhart/repos/termpolis-e2e.lock 2>/dev/null; do sleep 60; done; <run>; rmdir /c/Users/DavidEngelhart/repos/termpolis-e2e.lock`. Release it even on failure.
- **Commits:**
  - Commit and push directly to main. No branches, no PRs, never force-push.
  - Stage by explicit path. Never `git add -f`.
  - Use `git commit -F <file>`. The message is "lumopolis: <one sentence>" and ends with "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>". LF line endings.
  - After pushing, watch Tests until it is green.
- **Scope:**
  - Do not dispatch subagents.
  - Do not touch WorldView.tsx, threeRenderer.ts, WorldToolbar.tsx or the exported-page controls: a parallel branch is rewriting them.
  - If the first-map-early design truly needs a WorldView edit, keep it minimal and name it in the report.

## Report
Write `.superpowers/sdd/2026-11-17-lumopolis-5-spec-conformance/wp4a-report.md` with:
- the before/after table (time to first map, time to complete, peak memory of both processes, for both huge rows);
- the changes, by file;
- the Rulings;
- the tests;
- the CI run id;
- the wording list;
- your concerns.

Return only: status, commits, a one-line test summary, and concerns.
