# WP1 round 2: scoped re-review

- **Range:** 925e2677..737817aa (one commit, 737817aa)
- **Reviewer:** read-only. Nothing was edited, committed or pushed, and e2e was not run.
- **Verdict: Approved for WP1.** The fix code has no new Critical or Important finding. Round 2 has 5 Minor findings. One Important finding is pre-existing and outside WP1: git spawns without the safety flags (section 4). It needs its own work package before the release.

## 1. Verification run here

| What | Result |
|---|---|
| The 14 touched suites (repoFileList, codeIngest, codeIngestListing, codeGraphSnapshotNotes, codeWatchGuard, codeWatch, worldRootIgnore, worldFolderWalk, worldHost, worldCompile, worldValidate, exportSanitize, worldNotes, endpointActivityGuard) | 510 / 510 pass |
| `mainIpcMemory` (run alone) | 369 / 369 pass |
| `mainThreadScan` (run alone) | 23 / 23 pass |
| `mainThreadHotPaths` and `noMainThreadInstruments` | 22 / 22 pass |
| Coverage: repoFileList.ts, codeIngest.ts, world/folderWalk.ts, world/rootIgnore.ts, world/fileSnapshot.ts, world/compile.ts, worldNotes.ts, shared/world/validate.ts, shared/world/exportSanitize.ts | 100 / 100 / 100 / 100 each |
| Coverage: codeWatch.ts, from its six non-main suites (codeWatch, codeWatchGuard, codeWatchNewDir, watchGuardRealFs, watcherFlood, scopedFlood) | 100 / 100 / 100 / 100 |
| ES2020 in the renderer (the worldNotes.ts diff) | Clean: no `.at`, `replaceAll` or `Object.hasOwn` |
| New MCP tools | None |
| endpointActivityGuard | Passes. No process or network enumeration was added. |

Environment for the runs: Git Bash, with `PROMPT_COMMAND` and `TERMPOLIS_LIMIT_CHOOSER` unset and Git's cmd folder first on PATH. Git behaviour was checked against git 2.56.1.windows.1 in throw-away scratch repositories (hermetic: `GIT_CONFIG_NOSYSTEM=1` and an empty global config). The results are in section 4.

## 2. Close-out of N1–N10

| # | Finding | Status | Fix (737817aa) | Test | Evidence and remaining gap |
|---|---|---|---|---|---|
| N1 | A worktree of the same repository is mapped twice | **Fixed** | `repoFileList.ts:20-26` makes `SKIP_DIRS` hold the folders the watcher skips. `skipsDir` (`:46`) adds `.claude/worktrees`. When a nested `.git` is a file, `isOwnWorktree` (`:269-275`) compares the `--git-common-dir` of the entry with the common dir of every repository up the chain (`commonDir`, `:256-263`). | repoFileList.test.ts, against real git: a same-repo worktree is skipped and an unrelated repo's worktree is mapped | See M4 (fails open on git older than 2.31) and M5 (a false cap note). Cost: one `rev-parse` per nested `.git` file plus one per chain member, cached per listing only. Normal folders hold few or none, so the cost is acceptable. |
| N2 | Nested listings run without `core.fsmonitor=false` | **Fixed** | All four builders (`:62-79`) start with `safetyFlags`, and the host no longer adds the flags a second time. | A builder-enumeration test asserts the flag prefix on each one | Scratch check: `ls-files` with the flags ran none of fsmonitor, the clean filter or the post-index-change hook. Without the flags, fsmonitor ran. |
| N3 | A nested repository that git refuses is dropped silently | **Fixed** | `collect` (`:324-332`) walks it with `deps.walk(at, ctx.left)`, against the shared cap. | repoFileList and codeIngest tests | Matches the ruling ("walked as a plain folder"). |
| N4 | `!` negation is skipped | **Fixed, with one documented divergence** | Last match wins (`rootIgnore.ts:66-73`). Re-including a file inside an excluded folder fails, as in git, because the walk never enters an excluded folder. | worldRootIgnore.test.ts | See M1: `dir/**` is modelled as "the folder", so two common allowlist idioms over-hide. Unsupported lines (mid-pattern `**`, `[...]`, `\`) are still skipped. |
| N5 | The cap note is wrong when only nested repositories were cut | **Fixed** | New `nestedCapped`, from `listRepo` through notes, `codeGraph.ts:732`, `fileSnapshot.ts:218`, compile, validate and exportSanitize, to `nestedCappedNotice`. | worldNotes, worldValidate, exportSanitize, worldCompile and codeGraphSnapshotNotes tests | The new wording is user-facing copy and needs David's sign-off. |
| N6 | git keeps running after the budget is spent | **Fixed** | `repoFileList.ts:319-322` stops before the common-dir check, `ls-files` or recursion. | The git call count is pinned | See M5 for the side effect on the note. |
| N7 | A venv cut by the entry limit gets mapped | **Fixed** | `folderWalk.ts:62` runs `isVenv(at)` (one `stat` of `pyvenv.cfg`) before `opendir`. | worldFolderWalk.test.ts: spies show `env` is never opened | Cost: one `stat` per folder walked, which is acceptable. The root folder itself is never tested, which is correct. |
| N8 | Edits inside a nested repository never refresh the map | **Partial, acceptable for release** | `codeWatch.ts:162-176,187` passes `nestedKept` to `filter.setKeep`. It is wired at `index.ts:2814-2828` to `repoListingNotes(repoRoot)?.nested`. | codeWatchGuard.test.ts | The gaps below are M2 and M3, plus folder worlds, which have no watcher (a known scope limit). None of them loses data or shows wrong content. They only delay a refresh that a root edit or Re-layout brings, so they are acceptable for release. |
| N9 | The e2e lookup lost its wrong-key check | **Fixed** | `world-scenarios.spec.ts:119-125`: `worldKey` has no fallback, and `members(key)` asks only that key. `listedKinds` matches by real path. | e2e, which was not run here because of the shared lock. CI 45059504698 is green per progress.md. | Nit: for project rows the expected key comes from the app's own `gitFindRoot`, so a bug in that IPC would agree with itself. `toContain(kind)` would also pass a home that lists the folder twice, as both folder and project. Neither is worth a round. |
| N10 | The notes cache key is lowercased everywhere | **Fixed** | `notesKey` folds case only on `CASE_FOLDING_PLATFORMS`, and `pathKey` folds the same way. | codeIngestListing.test.ts loops over the platforms | None |

## 3. New findings in the fix code

No Critical or Important findings.

**M1 (Minor). rootIgnore: `!dir/**` re-includes only the folder, and `dir/**` hides the whole folder.**
- **Where:** `rootIgnore.ts:41-45` turns `p/**` into dirOnly + anchored `p`, so the rule matches the folder `p` and nothing inside it.
- **Checked against git 2.56.1** (`ls-files --others --exclude-standard` in a scratch repo):

| .gitignore | git lists | the walk would list |
|---|---|---|
| `*` / `!*/` / `!src/**` | src/a.ts, src/keep.ts, src/deep/b.ts | nothing (`*` still matches each file, and `!src/**` only matches the folder) |
| `*` / `!src/` / `!src/**` | the same three | nothing |
| `gen/**` / `!gen/keep.ts` | gen/keep.ts (git does not exclude the folder `gen` itself) | nothing (the whole folder is skipped) |
| `*.ts` / `!src/**/*.ts` | the src .ts files | nothing (a mid-pattern `**` line is dropped) |
| `*` / `!src/**` | nothing | nothing (agrees) |
| `src/` / `!src/keep.ts` | nothing under src | nothing (agrees) |

- **Scenario:** a downloaded project folder (no `.git`) whose `.gitignore` uses the allowlist idiom opens as an empty or near-empty world.
- **Why Minor:** it only affects the folder walk (folders outside git and nested repositories git refuses), and it errs toward hiding.
- **Fix:** model `p/**` as "anything strictly under `p`": an anchored prefix match on the path, not dirOnly. Keep the folder itself unmatched. Optionally support a mid-pattern `**` by translating it to `(?:.*/)?`.

**M2 (Minor). Submodule edits are still dropped by the code and world watcher.**
- **Where:** `gitWatcher.ts:184-187` keeps the submodule paths (`setKeep(readSubmodules)`). `codeWatch.ts:173` keeps only the listing's `nested`, and submodules are not in it, because they come from `ls-files --recurse-submodules`, not from the nested loop.
- **Scenario:** a repository with a `libs/core` submodule. Editing `libs/core/x.ts` updates the git dot but never refreshes the code graph or the world, until a root edit or Re-layout.
- **Fix:** add the submodule paths (`readGitmodulePaths`) to `nestedKept`, or have `listRepo` report them in `nested`.

**M3 (Minor). The keep list can lag one listing behind.**
- **Where:** `codeWatch.ts:187`. `refreshKept()` runs at the start of a gate run, before `listThenReindex` refreshes the notes. Events the filter drops never arm the gate.
- **Scenario:**
  1. The user clones a repository into the open project.
  2. The gate run that lists it updates the notes after `refreshKept` has already read them.
  3. Edits inside the clone are dropped until another root-level change triggers a run, or the 10-minute re-probe TTL fires `onLearn`.
- **Fix:** call `refreshKept()` again after `listThenReindex` resolves.

**M4 (Minor). The worktree check fails open.**
- **Where:** `repoFileList.ts:256-275`.
- **Scenario:** git 2.30 or older does not know `--path-format=absolute`. In that case the output never matches, or rev-parse fails, or the main repository of a worktree is gone. Any of these makes `isOwnWorktree` return false, so the worktree is mapped twice: the N1 symptom.
- **Why Minor:** the failure is duplication, not exposure, and git 2.31 shipped in 2021.
- **Fix:** if the git version is below 2.31, fall back to `--git-common-dir` resolved against `at`. Or read the `gitdir:` line of the `.git` file and its `commondir` file directly, which also saves the spawns.

**M5 (Minor). A false "nested repositories were cut" note.**
- **Where:** `repoFileList.ts:319-322`. The `ctx.left === 0` break happens before `isOwnWorktree`, and before checking that the entry would contribute any file.
- **Scenario:** the budget lands exactly on 0, and the remaining nested entries are only same-repo worktrees or empty repositories. The note then says files are hidden when none are.
- **Why Minor:** it needs the exact boundary.
- **Fix:** none needed, or move the break after the worktree check (it is cached and cheap).

The other areas I was asked to check hold up:
- **Venv-before-open (N7):** correct.
- **Cost of the common dir:** bounded and cached per listing.
- **The `nestedCapped` path:** typed, validated and sanitised end to end. It never sets `filesCapped`.
- **The e2e key check:** sound, apart from the N9 nit.

## 4. Security sweep: git spawns without the safety flags (report concern 1)

**Shared builders.** `gitLogin.ts:32` `safetyFlags` gives:
- `-c protocol.file.allow=never`
- `-c core.hooksPath=NUL` (`/dev/null` off Windows)
- `-c core.symlinks=false`
- `-c core.fsmonitor=false`

Only `repoFileList.ts` (all builders), `world/fileSnapshot.ts` (through those builders), `world/gitSource.ts` and `world/gitLogin.ts` use these flags, and the last two work in userData clones. Every other spawn goes through `safeGitAsync` (`gitCommand.ts:45`) or `cachedGit` (`gitCache.ts:73-84`). Neither adds a flag. `safeGitAsync` does refuse a `git.exe` planted inside the folder.

**What a planted `.git/config` can run, measured with git 2.56.1 in scratch repositories:**

| Vector | Commands that ran the planted program |
|---|---|
| `core.fsmonitor` | `status` (every form), `diff` (`--stat`, `--numstat`, `--cached --numstat`, `-- file`, `--no-ext-diff <range>`, `--name-status <range>`), **`diff-tree --name-only -r --root HEAD`**, `ls-files` without the flags. `-c core.fsmonitor=false` stops all of them. |
| `filter.<x>.clean` (+ a `.gitattributes` line, which can be committed) | `status` (every form), **including `-c core.fsmonitor=false -c core.hooksPath=NUL status`**, which means the full safety flags do not stop it. Also `diff` (`--numstat`, `--stat`, `-- file`, ranges, `--name-status`). It does not run on `ls-files` with the flags. Only `-c filter.<x>.clean=` blanks it. |
| `post-index-change` hook | `status` (every form, **including the world head's `-c core.fsmonitor=false status --untracked-files=no`**), `diff --numstat` and `diff --stat`. `core.hooksPath=NUL` stops it. |
| `diff.external` | `diff -- file`. Not `--no-ext-diff`, and not `show` or `log -p` without `--ext-diff`. |
| `diff.<x>.textconv` | `diff -- file`, `diff --no-ext-diff <range>`, `show --patch`, `log -p`. Not `--numstat`, and not with `--no-textconv`. |
| `log.showSignature` + `gpg.program` | **`log --oneline -5`** and `show --format= --patch`. Not with a custom `--format=%h…`, `--no-show-signature` or `-c log.showSignature=false`. |
| Not reached | `core.pager` (output is not a TTY), `core.editor`, `rev-parse`, `remote -v`, `log` with a custom `--format` |
| By design, on user-initiated commands | commit hooks (`commit`); hooks, `core.sshCommand` and the "helper" config (`pull`, `push`); smudge filter (`checkout`, `reset --hard`) and `post-checkout` (`checkout`). Not measured here: from git's documentation. |

**Table.** 45 spawn sites in `src/main` run git in a user's project folder without the full flags. Two of them (index.ts:2779 and :4550) carry `core.fsmonitor=false` only. 25 of the 45 can run a planted program through a read-only or mutating command. 4 more run hooks or the helper config by design.

| File:line | Command | Trigger | Planted config that runs a program |
|---|---|---|---|
| index.ts:2257 | `git:change-counts` `status --porcelain -b -z` (cachedGit) | **Automatic**: the git dot, one per terminal per tick | fsmonitor, clean, post-index-change |
| index.ts:2239 | `git:changes` (same argv, cached together) | **Automatic**: rail poll | fsmonitor, clean, post-index-change |
| index.ts:2243, 2244 | `diff --numstat -z`, `diff --cached --numstat -z` | **Automatic**: rail poll | fsmonitor, clean, post-index-change |
| index.ts:3757 | `git:status-parsed` `status --porcelain` | **Automatic**: status bar, 3 s | fsmonitor, clean, post-index-change |
| index.ts:3787 | `terminal:git-info` `status --short` | **Automatic**: ContextPanel, 5 s | fsmonitor, clean, post-index-change |
| index.ts:3788 | `terminal:git-info` `log --oneline -5` | **Automatic**: ContextPanel, 5 s | log.showSignature + gpg.program |
| index.ts:4550 | MCP `get_git_status` `-c core.fsmonitor=false status --short` | **Automatic**: agents, any folder, no prompt | clean, post-index-change. The comment at :4541-4544 ("keeps a planted config from running anything") is wrong. |
| index.ts:4551 | MCP `get_git_status` `log --oneline -5` | **Automatic**: agents | log.showSignature + gpg.program |
| index.ts:2779 | Lumopolis world head `-c core.fsmonitor=false status --porcelain --untracked-files=no` (added in d8d88b12, 2026-11-18, before round 2) | **Automatic**: every live-change recompile of an open world | clean, post-index-change |
| world/worldRuns.ts:134 | `diff-tree --no-commit-id --name-only -r --root <head>` | **Automatic**: world CI lookup (on by default, when `gh` is on PATH) | fsmonitor |
| index.ts:1839 | `terminal:git-diff` `diff --stat` | User | fsmonitor, clean, post-index-change |
| index.ts:1848 | `git:stage` `add` | User | fsmonitor, clean, post-index-change |
| index.ts:1857 | `git:unstage` `reset HEAD` | User | fsmonitor, post-index-change |
| index.ts:1897 → commitScan.ts:41 | `diff --cached --no-color --no-ext-diff` | User (pre-commit scan) | textconv, fsmonitor, clean |
| index.ts:1897 → commitScan.ts:50 | `log -p --no-color --not --remotes` | User (pre-commit scan) | textconv, log.showSignature + gpg.program |
| index.ts:2144 | `git:file-diff` `diff -- file` | User click | diff.external, textconv, fsmonitor, clean |
| index.ts:2281 | `git:change-diff` `diff [--cached] -- file` | User click | diff.external, textconv, fsmonitor, clean |
| index.ts:2312 | `git:commit-diff` `show --format= --patch` | User click | textconv, log.showSignature + gpg.program |
| index.ts:2336 | `git:diff-range` `diff --no-ext-diff <range>` | User | textconv, fsmonitor, clean |
| index.ts:2350 | `git:files-in-range` `diff --name-status <range>` | User | fsmonitor, clean |
| index.ts:2375 | `git:apply-patch` `apply` | User | post-index-change (with `--index` or `--cached`) |
| index.ts:2390 | `git:checkout-file` `checkout <sha> -- files` | User | smudge, post-checkout |
| index.ts:2401 | `git:reset-hard` `reset --hard` | User | smudge, post-index-change (not verified in scratch) |
| index.ts:2412 | `git:commit-all` `add -A` | User | clean, fsmonitor, post-index-change |
| index.ts:1987, 2416 | `commit -m` | User | hooks: by design, keep them |
| index.ts:2126, 2136 | `pull`, `push` | User | hooks, `core.sshCommand`, the helper config: by design, keep them |
| index.ts:2153, 2191, 2906, 3603, 3646 | `rev-parse --show-toplevel` | Mixed | none |
| index.ts:2062, 2324, 2778, 3756, 3801, 4552; worldRuns.ts:113, 159 | `rev-parse` (`--git-path`, `HEAD`, `--abbrev-ref`) | Mixed | none |
| index.ts:2296 | `git:unpushed` `log --format=… @{upstream}..HEAD` | Automatic | none (the custom format suppresses signatures) |
| index.ts:2711 → labelContext.ts:138 | `log -n --format=%h%x09%s -- members` | Automatic (labels) | none (custom format) |
| worldRuns.ts:111 | `remote -v` | Automatic | none |

**Worst site.** index.ts:2257 / :2239, the git dot and rail `status --porcelain -b -z`.
- It needs no user action: opening a terminal in, or `cd`-ing into, a folder whose `.git/config` sets `core.fsmonitor`, a clean filter, or a `post-index-change` hook runs that program on every poll.
- index.ts:3788 and 4551 are almost as bad, because `log.showSignature` plus `gpg.program` reaches them through `log --oneline -5`.

**Overall risk: Important, and pre-existing.**
- **Threat model.** `git clone` never carries `.git/config` or hooks. Exploitation needs a repository that arrives with its `.git` folder: an extracted archive, a shared or network folder, or a USB copy. On Windows, `safe.directory` does not help, because an extracted folder is owned by the user. This is the same class as git's own CVE-2022-24765 family and the reason for VS Code's "restricted mode".
- **History.** It predates Lumopolis: the git dot, the rail, the status bar and the ContextPanel have always run unflagged `status` and `log` in project folders. Lumopolis added three automatic sites: the world head (index.ts:2779), the CI `diff-tree` (worldRuns.ts:134) and the label `log` (safe). It made none of them worse in round 2.
- **Partial guards.** The two partial guards, at :2779 and :4550, show the fix was attempted. They miss the clean filter and the hook, and their comments claim more than they deliver.

**Recommended separate work package.** Do not block WP1 on it.
1. In `safeGitAsync` / `cachedGit`, prefix every read-only command (status, diff, diff-tree, show, log, rev-parse, ls-files, remote) with `-c core.fsmonitor=false -c core.hooksPath=NUL|/dev/null -c log.showSignature=false`.
2. Add `--no-ext-diff --no-textconv` to every diff, show and `log -p` that only displays output.
3. For automatic `status` runs, neutralise filters, because `-c filter.<x>.clean=` needs the driver names. Options:
   - read the configured `filter.*` names first and blank each one;
   - use `GIT_CONFIG_PARAMETERS`;
   - or replace `status` with `diff-index --quiet HEAD` plus `ls-files` where only "dirty or not" is needed. `diff-index` still refreshes stat info, so re-check it.

   Then measure the result with the scratch harness used here.
4. Leave `commit`, `pull` and `push` hooks and the helper config alone: users expect them.
5. Correct the comments at index.ts:4541-4544 and :2776.
6. Add an endpointActivityGuard-style test that asserts every git argv built in `src/main` starts with the read-only prefix.

## 5. Counts

- **N1–N10:** 9 Fixed (N4 with one documented divergence, M1) and 1 Partial accepted (N8).
- **New findings:** Critical 0, Important 0 (in the fix code), Minor 5 (M1–M5), plus the N9 nit.
- **Pre-existing, outside WP1:** Important 1. 45 unguarded git spawn sites (2 partly guarded). 25 of them can run a planted program from read-only or mutating commands. The worst is the automatic git-dot / rail `status --porcelain -b -z` at index.ts:2257 / :2239.
