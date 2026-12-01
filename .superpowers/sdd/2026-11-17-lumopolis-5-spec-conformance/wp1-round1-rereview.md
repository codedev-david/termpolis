# WP1 Round 1 re-review (9a721717..925e2677)

**Commits:** 7b70a01f (the fixes) and 925e2677 (the CI fix for the entry-limit test).

**Inputs:** wp1-review.md, progress.md, the "Round 1" section of wp1-report.md, wp1-round1.diff, and the code at 925e2677.

**Scope:** review only. I edited nothing in the repository and ran no e2e. The only things written outside this file were scratch benchmarks in the session scratchpad.

## Verdict: Changes needed

All 13 original findings are closed: 12 fully, and M4 within limits that are written down. The fix code adds two Important defects, both in the new nested-repository listing:

- worktree checkouts are mapped as nested repositories, which doubles the map;
- on the main path, the nested listings run without `core.fsmonitor=false`, and I confirmed with real git that `ls-files` runs a repository's fsmonitor command.

Each fix is small and stays inside `repoFileList.ts`. I also found 8 Minor defects.

## Tests run (this review)

Setup: Git Bash, `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER`, and `/c/Program Files/Git/cmd` prepended to PATH.

**Touched suites:** 17 files, 637 passed, 0 failed, 49.6 s.

```
repoFileList worldFolderWalk worldRootIgnore worldHost worldGroup worldCompile worldScenarios codeIngest
codeIngestListing codeGraphSnapshotNotes discoverRepoFilesFallback endpointActivityGuard worldHostImports
worldValidate exportSanitize worldNotes WorldView
```

**Scoped coverage:** 100 / 100 / 100 / 100 (statements 2136/2136, branches 1305/1305, functions 442/442, lines 1612/1612). The scope was:
- `world/{fileSnapshot,folderWalk,rootIgnore,compile,group}.ts`
- `repoFileList.ts`
- `codeIngest.ts`
- `worldNotes.ts`
- `shared/world/{validate,exportSanitize}.ts`

**Other checks:**
- `mainThreadScan.test.ts` reads the changed `main-thread-allowlist.json`. Run alone: 23/23.
- No `main*` suite was touched.
- **ES2020:** the renderer diff has no `.at(`, `findLast`, `Object.hasOwn`, `replaceAll` or `structuredClone`.
- **No new MCP tool.**
- **No process or network enumeration** was added.
- **endpointActivityGuard** passes.

**worldScenarios durations,** under load (a 50k-file benchmark was running at the same time):

| case | time |
|---|---|
| submodule | 10.5 s |
| quote-newline | 5.0 s |
| nested-repo | 3.6 s |
| every other case | under 2.5 s |

## 1. Close-out table

| finding | status | evidence (commit, test) |
|---|---|---|
| I1 untracked dependency and venv folders read and ingested | **Fixed** | 7b70a01f: `repoFileList.ts:205-207` keep filter (SKIP_DIRS, pyvenv.cfg marker, min/bundle suffix) before any read, used by both listers; `fileSnapshot.ts:171` skips `isIgnoredPath` before `deps.read`. Tests: `codeIngest.test.ts` (real git, root-only `/node_modules` rule plus `.venv`), `worldHost.test.ts` (only `src/a.ts` read), `worldScenarios` vendored-untracked, `repoFileList.test.ts`. |
| I2 nested non-submodule repo vanished | **Fixed,** with two new defects (N1, N2 below) | 7b70a01f: `repoFileList.ts:224-237`. Tests: `repoFileList.test.ts` (depth, cap, refusal, a `x/` entry that is not a repo), `codeIngest.test.ts` (real git), `worldScenarios` nested-repo. |
| M1 empty successful listing | **Fixed** | `fileSnapshot.ts:124-126`. `worldHost.test.ts` covers both branches. |
| M2 `.gitmodules` only at the listing root | **Fixed** | `repoFileList.ts:185-191` (rev-parse only when there is no `.git` here). `codeIngest.test.ts` (real git, subfolder). |
| M3 unreadable names dropped silently | **Fixed** | The count is carried end to end (listing, walk, codeGraph, snapshot, compile `filesNotes`, validate, export, note). Tests: `worldCompile.test.ts` (6 names, 2 counted), `worldNotes`, `WorldView`, `worldValidate`, `exportSanitize`. |
| M4 walk ignores `.gitignore`; skip names | **Fixed within documented limits** | `rootIgnore.ts` is a subset of gitignore, documented at `:4-8`. `.tox` and `obj` skipped; venv found by its marker. `worldRootIgnore.test.ts`. Negation over-hides (N4). |
| M5 one huge folder read whole | **Fixed** | `folderWalk.ts:58` uses `for await` over `opendir`. Node's `Dir` async iterator closes the handle in its `finally` on `break` and on a throw, and a rejected `opendir` holds no handle. `worldFolderWalk.test.ts` (endless folder: one entry past the limit). |
| M6 cap number counted listed files, not mapped | **Fixed** | `compile.ts:532-535`: `filesCapped` is the mapped count (the files left after `isIgnored`). `worldCompile.test.ts`. The wording is still odd for nested caps (N5). |
| M7 cap note lost after Re-layout or export | **Fixed** | `WorldView.tsx` effect and `worldNotes.ts` `nextFilesNotice`. The note is derived from the doc and refills a free slot. It persists through Re-layout and returns after the export toast. On a world switch, a null doc gives a null note, and `openWorld` clears the slot. `WorldView.test.tsx`. |
| M8 weak e2e vendored row | **Fixed** | `e2e/world-scenarios.spec.ts`: `app.bundle.js`; new vendored-untracked row; nested-repo goes through the real `world:open-folder`. Read, not run (the e2e lock is shared). |
| M9 huge never run | **Fixed** | Measured in the report: 98.8 s for the folder, 196.1 s for the repository. Stage breakdown in section 3. |
| M10 fixture git not hermetic | **Fixed** | `tests/e2e/fixtures/worldScenarios.ts` `hermeticConfig` (empty `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_NOSYSTEM=1`); the same in `codeIngest.test.ts`. |
| M11 submodule-listing failure untested | **Fixed** | `codeIngestListing.test.ts`. codeIngest.ts is at 100%. |

### The implementer's departures from the rulings

1. **A venv is recognised by `pyvenv.cfg`, not by the name `env`: accepted.**
   - Python's `venv`, virtualenv and uv all write the marker, so this catches every name (`.env`, `py311`) and never hides a real source folder called `env`.
   - A conda env or a hand-made `env/` still shows. That is the right way round: showing too much is recoverable, hiding source is not.
   - Gap: a marker at the walked root itself is ignored on purpose (`folderWalk.ts:69`, `rel !== ''`). That is correct, since the person opened the venv.
   - See N7 for the entry-limit edge.
2. **`build` and `vendor` stay hidden: accepted, with an open item for David.**
   - group.ts `IGNORED_DIRS` has hidden them in every world since before WP1. Un-skipping them in the walk alone would read files that no world shows, which is pure cost.
   - Open item: Go's committed `vendor/` and a real source package called `build/` never appear in any world, git or not. That is a grouping ruling for David, not a WP1 defect.
3. **Tracked files inside skip folders still reach main's code graph** (report concern 3). This predates WP1 and is out of scope, but it is worth a line in the next package's brief.

## 2. New findings

### Important

**N1. Worktree checkouts count as nested repositories, so the codebase is mapped twice.**

Where: `src/main/repoFileList.ts:229`. The check `if (!(await deps.exists(`${at}/.git`))) continue` accepts the `.git` FILE that a worktree has.

I reproduced it with real git. In a repository with `git worktree add .claude/worktrees/feat`, `ls-files -t --others --exclude-standard` lists `? .claude/worktrees/feat/`. That `.git` file reads `gitdir: <repo>/.git/worktrees/feat`, which is the same repository.

Scenario:
- A user (or Claude Code's EnterWorktree, which writes `.claude/worktrees/`, or a Termpolis swarm, which writes `.worktrees/`) has a worktree inside a project whose `.gitignore` doesn't cover it.
- The world then maps a second copy of the codebase, up to the 20,000-file budget per pass, as duplicate districts.
- The world host reads every one of those files, and so does main's code graph (`discoverRepoFiles`). code_search and code_callers answer from the copy, and first-map time roughly doubles.
- With three worktrees it maps the code three more times: the budget is shared, so the cap note fires as well.

The rest of the codebase already treats these as "not this tree":
- `watchGuard.ts:12-16` and `:52`: `.worktrees`, and `.claude/worktrees` "counts as one name";
- `gitWatcher.ts:29-32`.

termpolis's own `.gitignore` covers both, which is why its own world doesn't show this.

Report concern 4 names this risk but leaves it in.

Fix, in `collect`:
- skip a nested entry whose `.git` is a file pointing into a `worktrees/` folder of a git dir (same common dir as the root);
- or reuse watchGuard's names (`.worktrees`, `.claude/worktrees`) in SKIP_DIRS.

Add a `repoFileList.test.ts` case and a worldScenarios row with a real `git worktree add`.

**N2. On the main path, nested repositories are listed without `core.fsmonitor=false`, so a nested repository's own config can run a program.**

Where:
- `src/main/codeIngest.ts:176-179`: `safeGitAsync(args, …)` with the args as given;
- `src/main/repoFileList.ts:43-55`: `lsFilesArgs`, `lsSubmoduleArgs` and `toplevelArgs` carry no safety flags.

The world host passes `safetyFlags` (`fileSnapshot.ts:78`); main does not.

Verified in the scratchpad: a nested repository with `core.fsmonitor = "echo ran > marker"` in its `.git/config` wrote the marker on a plain `git -C nested ls-files -z -t --cached --others --exclude-standard`. With `-c core.fsmonitor=false` it did not.

Scenario:
- A project holds an extracted archive or a downloaded sample that ships its own `.git` folder (a clone never carries `.git/config`, but a ZIP or tarball does).
- When the project is mapped, or re-indexed on a watcher event, main's `discoverRepoFiles` now runs `ls-files` inside it with no user action, and its fsmonitor command runs.
- `index.ts:4537-4540` already treats exactly this as a threat for `getGitStatus` ("a planted config").
- The root listing on main has always lacked the flag, so that part predates WP1. The nested walk extends it automatically to any folder under the project.

Fix: put `-c core.fsmonitor=false` (and, for symmetry with the clone flags, `core.hooksPath` off) in the pure arg builders in `repoFileList.ts`, so both paths always carry it. Assert it in `repoFileList.test.ts`.

### Minor

**N3. A nested repository that git refuses is dropped silently** (`repoFileList.ts:231-233`).
- Scenario: a nested clone owned by another user (`safe.directory`) vanishes from the map with no note. The I2 complaint was exactly a silent vanish.
- Fix: count the folder in the pane note ("1 folder git would not list was left out"), or walk it.

**N4. `!` negation lines are skipped, so the walk hides more than git would** (`rootIgnore.ts:26`, header `:7`).
- Scenario: an allowlist-style `.gitignore` in a downloaded ZIP:
  ```
  /*
  !/src
  !package.json
  ```
  or `*` with `!*/` and `!*.ts`. The `/*` rule prunes every top-level entry, the world comes up "no source files found", and nothing says why.
- The same happens in the M1 fallback, where an empty git listing is walked with the root `.gitignore`.
- Fix: when the file has any `!` line, drop the rules before it that the negation could override, or ignore the `.gitignore` entirely (showing too much is the safe direction).

**N5. The cap note is misleading when the nested-repository budget is what ran out.**
- Where: `compile.ts:534` together with `worldNotes.ts:12`.
- The root listing is uncapped, so a repository with 45,000 own files and a large nested clone reads "Showing the first 45,820 files in this folder.": the root is complete, and "first" describes nothing.
- Fix: a nested-cap wording ("Some repositories inside this folder were cut at 20,000 files.") for David's sign-off.

**N6. git keeps running once the nested budget is spent** (`repoFileList.ts:226-236`).
- After `budget.left` reaches 0, each remaining nested repository still costs an `exists`, a full `ls-files`, and its own recursion (up to depth 3), only for `slice(0, 0)`.
- Scenario: a "workspace" folder of 150 cloned repositories spends roughly 150 or more git spawns, about 180 ms each on this laptop (about 27 s), in the world host and again on main, for nothing.
- Fix: stop the nested loop once `budget.left === 0` (set `capped`), and bound the number of nested repositories.

**N7. If the entry limit cuts a folder before its `pyvenv.cfg` is listed, that venv is mapped** (`folderWalk.ts:58-69`).
- `entries` holds only what was read before `cut`, so the marker check at :69 misses, and the partial venv's `.py` files are kept before the walk returns capped.
- It needs a venv folder that straddles entry 200,000, so it is rare. Fix: when `cut` is set, skip the cut folder's files, or check for the marker with an `access`.

**N8. Edits inside a nested repository never refresh its part of the map.**
- The watchers drop nested repositories by design (`watchGuard.ts:12-16`), and the world's change check is the root's head and status (`index.ts:2779`).
- A file edited in `tools/sdk/` (a nested clone) leaves its buildings stale until something else triggers a recompile.
- Either document it as a Ruling ("nested repositories are mapped as of the last full index") or add the nested heads to the change check.

**N9. The e2e `members()` lookup no longer catches a project world stored under the wrong key** (`e2e/world-scenarios.spec.ts:106-115`).
- It now asks `worldGet(folder as given)` first and falls back to the git top.
- For the map-project rows (kind project, which must be keyed by the repository top, per spec P-key), a regression that stored the world under the subfolder would now pass.
- Fix: use the folder as given only for the `world:open-folder` row, and keep the top-only lookup for map-project rows.

**N10. The main-path notes cache is keyed by a lowercased root** (`codeIngest.ts:195-196`).
- On a case-sensitive file system, `/src/App` and `/src/app` (two repositories) share one entry, so one world can show the other's cap or unreadable note.
- Lowercase only on win32 and darwin.

### Checked and fine

- **925e2677:**
  - the scripted unsorted `opendir` (`d,b,c,a`, limit 2) asserts exactly `['b.ts','d.ts']`, the first entries listed, sorted, so a regression to sorted pre-reading fails it on every OS;
  - the real-disk half asserts `osOrder.slice(0,2).sort()`, which can fail as well;
  - on NTFS the real-disk half can't tell the two orders apart, but the scripted half covers that.
- **Handle close:** a `break` past the limit and a throw mid-iteration both run the iterator's `finally` (close). Partial entries are kept after an error.
- **rootIgnore:**
  - a leading `/` anchors;
  - an inner `/` anchors with an equal segment count;
  - a trailing `/` matches folders only;
  - `foo/**` is anchored and matches folders only;
  - `**/x` floats;
  - `.env` and other dotfile patterns escape the `.`;
  - `*` matches dotfiles (as git does);
  - CRLF is split;
  - walk paths are always `/`-joined, so Windows separators never reach the matcher;
  - unsupported lines (`[]`, `\`, a `**` in the middle) are skipped, which errs on showing more. `!` is the exception (N4).
- **The two notes:** counts are integers that validate keeps; they persist through Re-layout and export, clear on a world switch, and join with a space. A capped world with 0 mapped files shows no cap note (report concern 7, fine).
- **The 60 s worldScenarios timeout is justified.** The per-test time is fixture git spawns: submodule took 10.5 s here under load, and the report saw it pass 30 s once in a full suite. It is not product slowness, so it hides nothing about the map.

## 3. Performance (for the next work package's brief)

To separate the stages, I ran `listSourceFiles` or `listRepo`, then `snapshotFromFiles`, then `compileWorldStaged`. That is the world host's own code, bundled with esbuild, on 50,000 one-line `.ts` files in 200 folders, on this laptop with Defender on. There was no LLM and no main-process code graph.

| stage | folder (walk, capped to 20,000) | git repository (50,000 files) |
|---|---|---|
| listing | 2.6 s | 0.24 s |
| **snapshot: read and extract, one file at a time** | **357.5 s** (cold: files written moments before, so each first open is scanned, and a test run overlapped) | **119.3 s** (warm: `git add` had read every file) |
| compile, boundaries stage: reads every file again in chunks of 32 | 11.6 s | 29.5 s |
| grouping (`groupProject`) | 0.4 s | 0.9 s |
| status, labelling (no model), layout | ~0.1 s | ~0.2 s |

Micro-checks on the same files:
- `extractFile` on 20,000 one-liners in memory took 0.03 s, so parsing is not the cost.
- 5,000 warm reads one at a time took 16.9 s; the same 5,000 in `Promise.all` chunks of 32 took 3.9 s, about 4.4 times faster.

### Top costs

1. **The snapshot reads one file at a time** (`src/main/world/fileSnapshot.ts:169-180`: `await deps.read(abs)` inside `for … of`).
   - It is the dominant cost: about 75–95% of the world host's first map.
   - The cost is per-file open latency (Defender scans each open), not bytes or parsing.
   - Fix: bounded-parallel reads (16–32 at a time, as `compile.ts` already does), which should cut it about 4×.
2. **Every file is read a second time on the first map** (`src/main/world/compile.ts:556-568`: the boundaries stage reads `snap.files` again because there is no stage cache yet).
   - Measured at 12–30 s.
   - Fix: hand the snapshot's texts, or their scans, to the compile on the first map (one read per file), or have the snapshot produce the `StageFile` scan itself.
3. **For a git repository, main reads and parses the same 50,000 files a third time while this runs** (`src/main/index.ts:2797`, `indexInBackground`, which calls `buildGraphFor` at `:2629-2632`: `discoverRepoFiles` plus a tree-sitter parse of every file on main, yielding between files).
   - Memory ingest and embedding contend for disk, Defender and CPU at the same time. The memory process peaked at 561 MB in M9.
   - This is why M9's repository row (196 s) is well above this standalone host measurement.
   - Fix: defer the background index until the first world is shown, or lower its priority.
4. **A folder world never stops paying cost 1.**
   - Main's graph stays empty outside git (`discoverRepoFiles` lists nothing), so every snapshot of a folder world goes back to `snapshotFromFiles` (`index.ts:2793-2797`): a full walk and a sequential read each time.
   - Fix: cache the snapshot per folder in the host.
5. **Not a cost here:** grouping was 0.4–0.9 s. The heap merge at `group.ts` ~730-777 is not a bottleneck at 200 or 1,000 folders.

### Is any of it a WP1 regression?

**No.**
- The one-at-a-time read loop is the same as before WP1 (`git show 9a721717^:src/main/world/fileSnapshot.ts`, lines 92-97).
- So are the second read in the compile and the third read through main's background index.
- A 50,000-file repository listed the same tracked files before WP1. Folder worlds are new in WP1, so their time is a new number, not a slower one.
- WP1's own additions are cheap: a `rev-parse` only from a subfolder, a second listing only when `.gitmodules` exists, one `ls-files` per nested repository, and the streamed walk (2.6 s for 20,000 files from 50,000 entries).
- The exceptions are:
  - **N1:** a worktree doubles all three reads;
  - **N6:** wasted spawns past the nested budget.
