# WPS review: git safety (commit 70761fa5)

Reviewer: independent review, range 9effeadd..70761fa5 (one commit). Nothing after 70761fa5 was looked at.
Method: read gitSafety.ts, gitCommand.ts, gitCache.ts, the index.ts call sites, worldRuns.ts, repoFileList.ts, the guard and harness tests, and termpolis-githook.cjs. Planted hostile repositories in a scratch temp dir and drove the **real** `gitSafety.ts` builders (`filterScanArgs`, `filterOverrides`, `guardGitArgs`, `needsFilterScan`, imported straight from src/main by Node 24's type stripping) against **git 2.56.1.windows.1**, the same way safeGitAsync does. Each planted program did only one thing: it wrote a marker file in the scratch dir and exited. Nothing touched the network. No e2e was run.

## Verdict: **Changes needed**

The builder closes every vector that the round-2 sweep listed, and the harness proves that on real git. But one repository-configured path still runs a program from the automatic reads: the **partial-clone lazy fetch**. It fires on the git dot, the rail, the status bar, the ContextPanel, the MCP `get_git_status` and the world head, all through the new chokepoint (C1). The fix is small and is set out below.

Counts: **Critical 1, Important 1, Minor 8.**

## Spec compliance

| # | Requirement | Verdict | Evidence |
|---|---|---|---|
| 1 | Automatic and display reads never run a repository-configured program | ❌ | The fsmonitor, hooksPath, showSignature, format.pretty, `--no-ext-diff --no-textconv` and filter neutralisation all hold (harness 18/18 green locally; my odd-name filter probes stayed quiet). **But** a local `.git/config` with `extensions.partialClone` plus `remote.<x>.promisor` runs `core.sshCommand`, `remote.<x>.uploadpack` or `core.gitProxy` on `status` and `diff` through `guardGitArgs` (C1). Also latent: `blame` is a guard-approved read that runs repository filters (M4). |
| 2 | Global LFS stays correct; global filters and hooks trusted; repo-local filters degrade only on display | ✅ | `TRUSTED_SCOPES` = system, global, command (gitSafety.ts:171); a trusted value is put back by name (gitSafety.ts:191-219). The harness positive case (global lfs-shaped filter: status matches plain git) passes on Windows here. Writes go through `MUTATING_SUBCOMMANDS` unchanged. |
| 3 | Writes keep filters, hooks and the login helper; no trust prompt, no new UI | ✅ | `guardGitArgs` returns a mutating argv untouched (gitSafety.ts:62-65, 135). The only user-visible addition is the UnsafeFilterError message. The harness `add` positive case passes. |
| 4 | One chokepoint (safeGitAsync and cachedGit); gitLogin safetyFlags and repoFileList share it; stale comments fixed | ✅ | gitCommand.ts:54-55 is the only spawn in safeGitAsync, and gitCache.ts goes through it. `safetyFlags` now lives in gitSafety.ts:49 and is re-exported by gitLogin.ts:34. The comments at index.ts:2776-2778 and 4548-4549 are rewritten. Note: `safetyFlags` sites (repoFileList, fileSnapshot, gitSource, gitLogin) still carry only the old four flags. That is fine for `ls-files`, `rev-parse` and `config --list`, which load no blobs and run no filters (measured in M-notes below). |
| 5 | Guard test in the endpointActivityGuard style | ✅ (gaps) | tests/electron/gitSafetyGuard.test.ts parses src/main with the TypeScript parser and self-checks its detectors. It would catch a new file that names `resolveGitBin`/`gitBin` or calls a spawner with a literal `git`, and a bare argv in a listed file. Gaps: it does not see that a filter-running read other than status or diff skips the scan (M4), and it has nothing for lazy fetch (C1). |
| 6 | Real-git attack harness on three OSes, real functions, LFS and add positives | ✅ (gap) | tests/electron/gitSafetyHarness.test.ts drives `safeGitAsync` and `cachedGit` against real git, with a control run for every vector and the include.path, config.worktree, info/attributes and submodule plants. It passed here on Windows (part of 134/134). I cannot see CI for three OSes myself (report: run 45095418433). It has no partial-clone vector, so C1 slipped through. |

## Findings

### Critical

**C1. A partial-clone lazy fetch runs a repository-configured transport program on every automatic poll.**
- Where: gitSafety.ts:72-79 (`readOnlyPrefix` has nothing against a fetch) and gitCommand.ts:54-58 (no env and no protocol limits on reads). Sites that fire:
  - the git dot, index.ts:2257 (`status --porcelain -b -z`);
  - the rail, index.ts:2239 and 2244 (`diff --cached --numstat -z`);
  - the status bar, index.ts:3760 (`status --porcelain`);
  - the ContextPanel, index.ts:3790 (`status --short`);
  - MCP `get_git_status`, index.ts:4555;
  - the world head, index.ts:2781;
  - the Commit Shield staged scan, index.ts:1897 (`diff --cached`);
  - the rail's history diffs and `show --patch`.
- Scenario: a folder arrives with its `.git`, which is this WP's own threat model (an extracted archive, a share, a USB copy). Its `.git/config` sets four things:
  - `core.repositoryformatversion=1`;
  - `extensions.partialClone=origin` and `remote.origin.promisor=true`;
  - a remote URL `ssh://planted.invalid/x` with `core.sshCommand=<program>`. `remote.origin.uploadpack=<program>` with a `file://` URL works too, and so does `core.gitProxy=<program>` with a `git://` URL.

  A blob that the index or HEAD needs is missing from `.git/objects`. When the person opens a terminal there, git meets the missing object and starts `git fetch` from the promisor remote, and that fetch runs the planted program. This happens on every 3 s status-bar poll and every dot tick.
- Measured with git 2.56.1 through the real builder (`drive.mts`). Each of these fired its marker: ssh-cmd, uploadpack and gitproxy.

  | Command (as guarded) | ssh | file / uploadpack | gitProxy |
  |---|---|---|---|
  | `diff --cached --numstat -z` (rail) | FIRED | FIRED | FIRED |
  | `diff --cached --no-color --no-ext-diff` (Commit Shield) | FIRED | — | — |
  | `show --format= --patch HEAD` | FIRED | FIRED | FIRED |
  | `diff HEAD~1..HEAD` (rail history) | FIRED | — | — |
  | `status --porcelain -b -z` (dot), `status --porcelain`, `status --short`, world-head `status --untracked-files=no` (HEAD tree and commit also missing) | FIRED | — | — |
  | `rev-parse …`, `remote -v`, `log -p --not --remotes`, `diff --stat`, `diff --numstat`, `diff-tree` | quiet | quiet | quiet |

  A dash means not tried for that transport.
- Mitigations, measured on the status case:
  - `GIT_NO_LAZY_FETCH=1` in the env: quiet.
  - `git --no-lazy-fetch`: quiet.
  - `-c protocol.allow=never`: quiet, **but it FIRES again** once the repository adds `protocol.ssh.allow=always`, because a per-protocol key beats the blanket one.
  - `-c protocol.ssh.allow=never`: quiet even with the repository's `always`, because command scope beats local.
- Fix:
  1. In safeGitAsync, give every **read** `GIT_NO_LAZY_FETCH=1`. This needs an `env` passthrough on `execOffThread`. git 2.44+ honours it, and older git ignores it harmlessly.
  2. Add to `readOnlyPrefix`: `-c protocol.allow=never` plus `-c protocol.<p>.allow=never` for each of ext, file, ssh, git, http, https, ftp and ftps. That covers git before 2.44 and any repository that turns a protocol back on.
  3. Do the same in worldRuns' `run`.
  4. Add a harness vector: a partial clone with sshCommand, uploadpack and gitProxy, and the repository's own `protocol.*.allow=always`.
  5. Add a guard assertion that safeGitAsync passes the env.

  Trade-off: in a genuine blobless clone, a history diff whose blobs are not local will error instead of fetching. That is acceptable for display. Writes keep lazy fetch.

### Important

**I1. A submodule with edits no longer shows as changed on the dot, the rail or the status bar.**
- Where: gitSafety.ts:82-93. `--ignore-submodules=dirty` is added to status and diff.
- Scenario: a person edits a file inside a submodule. The git dot stays clean and the rail lists nothing, so they can walk away with uncommitted work. Before this change it showed ` M sub`. A new commit inside the submodule still shows, but the dirty working tree does not.
- Why it was done: recursing into the submodule runs the submodule's **own** local filters and fsmonitor. The superproject's `-c` overrides reach the child through GIT_CONFIG_PARAMETERS, but they cannot name the child's filter drivers.
- Recommendation: keep `dirty` on the main status, so the guard stays. Restore the signal per submodule:
  - list the gitlinks once (`ls-files -s`, mode 160000, cached with the scan);
  - for each initialised one, run the filter scan in that submodule;
  - run `status --porcelain --untracked-files=no` there through safeGitAsync with its own overrides;
  - fold "modified content" back into the row.

  Or, as a minimum, have the rail say that submodule edits are not checked. Dropping the signal without a word is the part I would not ship.

### Minor

**M1. Git older than 2.26 fails closed and gives no reason.**
- Where: gitSafety.ts:156-167 needs `--show-scope` (git 2.26). gitCommand.ts:80-95 rethrows any exit code other than 1.
- Scenario: Ubuntu 20.04 ships git 2.25.1. The scan exits 129, so every status and diff throws. The dot hides (`ok(null)`) and the rail and status bar show a generic error.
- Context: the app already treats 2.31 as the floor for Lumopolis (gitLogin.ts:130 `OLD_GIT_MESSAGE`; repoFileList.ts:77), but it had no floor for these panels.
- Fix: either make 2.31 the app-wide floor and show the `OLD_GIT_MESSAGE` wording on the rail, or fall back to names from `config -z --get-regexp ^filter\.` (all scopes) with trusted values from `--system --includes` and `--global --includes`.

**M2. The filter scan doubles git spawns on every status poll.**
- Where: gitCommand.ts:72-95.
- Measured on this repository with native git.exe: the scan takes 113.6 ms and the status 112.8 ms (mean of 10 spawns each). The scan runs *before* the status, so it is serial. Its result is reused for only 1.5 s, but the status bar polls every 3 s (index.ts:3751) and ContextPanel every 5 s, so nearly every poll pays for it.
- The cache key is the cwd string, not the repository root. A terminal in `repo/src` scans separately from one in `repo`. The map is never evicted: it grows by one entry per folder visited, which is small but unbounded.
- It runs off-thread (procHost), so typing does not freeze. It does double procHost's spawn load and the dot's latency.
- Fix: key on the top level. Keep the scan for longer and invalidate it on the mtime of `.git/config`, `config.worktree` and `info/attributes`, or from gitWatcher. Includes defeat a pure mtime check, so keep a ceiling (around 30 s).

**M3. Repository config can change between the scan and the read.**
- Where: gitCommand.ts:72-73, 84-85.
- Scenario: a `.git/config` that gains a `filter.x.clean` within 1.5 s of a cached scan runs that program on the next status. So does a folder replaced in place at the same path (delete, then extract) inside the window. The scan and the read are two processes, so the race exists even with no cache. Exploiting it needs a write into `.git` timed against the poll. That is low risk, but it should be documented as accepted rather than implied away.
- The comment at gitCommand.ts:69-71 says "Nothing invalidates it early". Fine, but say it is a race.

**M4. The guard approves filter-running reads that skip the scan.**
- Where: gitSafety.ts:68 (`FILTER_SUBCOMMANDS` = status, diff); gitSafetyGuard.test.ts:52 (`KNOWN_READS` includes `blame`); worldRuns.ts:99 (`guardGitArgs` with no overrides).
- Measured: `guardGitArgs(['blame','--','a.dat'])` in a repository with a local `filter.EvIl.clean` and `required=true` **FIRED**. A blame of the working tree cleans the file.
- No caller does this today. But the guard's rule 4 would pass a future `safeGitAsync(['blame', …])`, and it would also pass a future `git(root, ['status'])` in worldRuns. That is exactly the regression the guard exists to stop.
- Fix: add `blame`, `hash-object`, `grep` (only with `--textconv`) and `cat-file --filters/--textconv` to the scan set, or refuse them. Have the guard require that every status or diff goes through safeGitAsync or cachedGit.

**M5. Read forms of "mutating" subcommands get no prefix.**
- Where: gitSafety.ts:62-65.
- `stash`, `tag`, `worktree` and `submodule` are classed as writes as whole commands, so `stash list` (which runs `log -g`), `tag -l`, `worktree list` and `submodule status` (which recurses) run with the repository's fsmonitor, hooks and log settings.
- No src/main caller today. Measured: `stash list` and `worktree list` stayed quiet against a filter plant, but they get no fsmonitor or showSignature protection.
- Fix: decide by subcommand plus first operand. Or put these four in the guard's "place on purpose" list so a new read form has to be justified.

**M6. `filterScanArgs` keeps only `-C`.**
- Where: gitSafety.ts:156-167.
- `--git-dir`, `--work-tree` and `-c include.path=…` are dropped from the scan but kept on the read. A caller that uses `--git-dir` would scan one repository and read another, and the second one's filters would run. No caller uses these today.
- Fix: carry every repository-selecting global (the same set as `VALUED_GLOBALS`, minus `-c`) into the scan.

**M7. The Commit-Shield hook installer follows a repository's `core.hooksPath`.**
- Where: index.ts:2062 (`rev-parse --git-path hooks`), and the exemption at gitSafety.ts:75.
- Scenario: a planted `core.hooksPath=../../elsewhere` makes "Install Commit Shield" write its `pre-commit` file outside the repository. The name and content are fixed, and the person has to trigger it.
- This predates the WP and is deliberate (the header explains it). Still, a clamp would be cheap: refuse a hooks dir outside the repository's git dir and top level.

**M8. The commit-scan textconv change.**
- Where: commitScan.ts:41 (the argv) and termpolis-githook.cjs:48-51.
- The in-app scan now adds `--no-textconv` and the filter overrides, so a person's own *global* textconv (docx2txt, for example) no longer turns a binary into scannable text. A `.docx` with a key inside shows as "Binary files differ" and the scan sees nothing. An UnsafeFilterError makes the scan fail open, loudly (index.ts:1908-1916). That is the right behaviour, but say it in the report.
- termpolis-githook.cjs claims it is "Mirrored EXACTLY from src/main/commitScan.ts" and is not any more.
- It runs inside the person's own `git commit`, after their git has already run their hooks and config, so this is drift, not a hole. The bare `'git'` there is safe: Node 24's libuv on Windows resolved `git` from PATH, not the cwd. I measured this with a stand-in `git.exe` in the cwd.
- Note that gitCommand.ts:41-42 says the opposite ("a bare git with cwd at a repository runs a git.exe planted in that repository"). Keep the full path as defence in depth, but correct the comment.
- Fix: update the githook argv and comment to match, and record the textconv trade-off.

## Notes (no action)

- **include.path, includeIf, config.worktree, info/attributes.** The scan reads with includes on by default, and scopes come out as `local` or `worktree`, so they are untrusted. The harness covers all of them, and they passed here.
- **Odd filter names.** Probed through the real builder with a dotted name (`a.b.c`), a quote (`a'q`) and mixed case (`EvIl`). The plain-git control fired for each, and each stayed quiet under the guard. A name with a space cannot be named from `.gitattributes`. A name with `=` throws UnsafeFilterError, as designed.
- **GIT_CONFIG_PARAMETERS, GIT_CONFIG_COUNT.** These are `command` scope, so they are trusted. They come from the environment Termpolis was started with, which is the person's own. That is acceptable.
- **core.alternateRefsCommand.** Fetch and receive negotiation only, never on these reads.
- **uploadpack.packObjectsHook.** Server side, and read only from protected config.
- **diff.\<x\>.command.** Blocked by `--no-ext-diff` (harness vector).
- **Merge drivers.** Run only on merge, which is a write.
- **core.askPass and the https login helper.** Reachable only through the C1 lazy fetch over https. Not measured, because that needs the network.
- **Sites the guard cannot see.**
  - The MCP server's `get_git_status` is served by main (index.ts:4551) through safeGitAsync, so it is covered except for C1.
  - termpolis-cli.cjs calls that MCP tool.
  - Outside src/main, only termpolis-githook.cjs starts git (M8).
  - The shell-integration files start no git.
- **fileSnapshot and repoFileList with the old four `safetyFlags`.** They run `ls-files` (including `--recurse-submodules`) and `rev-parse`. These load no blob, so there is no lazy fetch and no clean filter. `core.fsmonitor=false` reaches submodules through GIT_CONFIG_PARAMETERS.

## Tests run (Windows, git 2.56.1; the stated env rules applied)

- Run together: gitSafety, gitCommand, gitSafetyGuard, gitSafetyHarness, gitCache, commitScan and worldRuns (7 files, **134/134 passed**, 65 s). Coverage:
  - **gitSafety.ts: 100%** on all four measures.
  - **gitCommand.ts: 96.07% statements, 95.34% branches, 100% functions, 95.45% lines.** The uncovered lines 150 and 155 belong to `parseSafeCommand`, which these suites do not cover; it is not part of this WP.
- Run one at a time: mainIpcGit **91/91**, mainIpcMemory **369/369**, mainProcess **245/245**, security **173/173**.
- Scratch reproductions are in `C:\Users\DAVIDE~1\AppData\Local\Temp\claude\6c3e0b63df8cb4f2\6355b06f-46c4-49bb-9195-9ad9d43ad305\scratchpad\rev\`:
  - `lazy.sh` builds the partial-clone plants;
  - `drive.mts` drives the real builder;
  - `odd.sh` builds the odd filter names;
  - `blame.mts` covers M4 and M5;
  - `perf.mjs` covers M2.

## Cannot verify

- macOS and Linux behaviour of the harness and of C1 (expected to be the same; git's lazy fetch does not depend on the OS).
- The CI run on three OSes (45095418433). I did not watch it.
- e2e: not run, because another agent holds the lock.
- Real git older than 2.26 or older than 2.44. M1 and the C1 mitigation were reasoned from git's documentation, not measured: GIT_NO_LAZY_FETCH and `--no-lazy-fetch` arrived in 2.44, and `--show-scope` in 2.26.
- An askpass or login helper over https through lazy fetch, which needs the network.
- The UI wording of the rail or dot error on old git, and on UnsafeFilterError, in the running app.

---

# Re-review (fix round 1)

Commits reviewed: dadc85fc..8d54d233 (6a7ef99d, b7446d17, 77b70a5f, f5965586, 8d54d233), read against wps-brief.md, the first review above and the WPS rulings in progress.md. Windows, git 2.56.1.windows.1.

## Verdicts

- **Spec: ❌.** Every first-round finding in scope is fixed, but the M2 cache change brings in a new way for a planted git folder to run its own program on the automatic status path (R1-C1). The brief's core promise therefore fails again.
- **Quality: Changes needed.**
- **Counts:** 1 Critical, 2 Important, 2 Minor.

## First-round findings

| Finding | Status | Evidence |
|---|---|---|
| C1 (lazy fetch runs the repository's transport) | ✅ Fixed | guardGitEnv gives every read GIT_NO_LAZY_FETCH=1 through procHost `addEnv` (procHost and procClient fallback both merge it over process.env). readOnlyPrefix adds `protocol.allow=never` plus `protocol.<ext,file,ssh,git,http,https,ftp,ftps>.allow=never`. The harness covers partial-clone reads where the repository sets core.sshCommand, remote.<n>.uploadpack and core.gitProxy with protocol allow=always, and the guard test's spawnsWithoutReadEnv rule enforces the env. worldRuns.ts and the index.ts world exec also pass addEnv. |
| I1 (submodule edits vanished) | ✅ Fixed, but see R1-I2 | gitSubmodules.ts runs a guarded status in each listed, present submodule and folds the dirty rows in. The harness shows status matching plain git. It is guarded (each status goes through guardedGit and its own filter scan). The bound is only per level (R1-I2). |
| M1 (old git gives a blank result) | ✅ Fixed | GitTooOldError (code GIT_TOO_OLD) reuses OLD_GIT_MESSAGE from world/gitLogin.ts:130 and is thrown on scan exit 129. The hook also says so. |
| M2 (cache keyed per folder) | ✅ Fixed as ruled, but the new key causes R1-C1 and R1-I1 | Keyed on the git folder that findGitDirs finds. The stamp is the config and config.worktree text, with a 30 s TTL, or 1.5 s when the config has an include. |
| M3 (accepted race) | ✅ Fixed | Comment at gitCommand.ts:110-115. |
| M4 (guard does not require the scan) | ✅ Fixed, with R1-M1 | guardGitArgs throws when a FILTER_SUBCOMMANDS read has no overrides. blame, annotate, grep, show, log and others are in the set, and the guard test adds callsGuardUnscanned and unscannedFilterReads. |
| M6 (scan ignores --git-dir / --work-tree) | ✅ Fixed | filterScanArgs carries -C, --git-dir, --work-tree and --bare, plus their `=` forms. There is a harness case for it. |
| M8 (hook differs from the in-app scan) | ✅ Fixed | termpolis-githook.cjs GIT_ARGS mirror the display flags. gitHookScanner compares the hook argv with the in-app argv, the comment is fixed and the --no-textconv trade-off is written down. |
| M5, M7 | Parked by ruling | Not reviewed. |

Writes keep the person's real filters and hooks. Only reads get readOnlyPrefix, overrides or addEnv; writes take the plain path, so LFS smudge and clean on checkout and commit are unchanged. The guard cannot be passed by a plain unguarded spawn (spawnsWithoutReadEnv plus the AST rules), apart from the narrow gap in R1-M1.

## New findings

### Critical

**R1-C1. A folder in a cloned repository that is itself a git folder runs its own filter on the first status after the person cds into it, because the filter-scan cache answers for it with the outer repository's "no filters" scan.**
- Where: gitCommand.ts:172-182 (findGitDirs only looks for a `.git` entry going upward and never asks whether the folder itself, or one on the way up, is a git folder, as git's discovery does). Key and stamp at gitCommand.ts:160-164 and the cache hit at :121-124.
- Failure scenario (reproduced end to end with a temporary probe, since deleted):
  1. The attacker commits `evil/` holding HEAD, config, objects/, refs/ and index as plain tracked files (git refuses only `.git` paths). The config sets `core.worktree=../evilwt` and `filter.late.clean=sh ./run.sh` (required). `evilwt/` holds `.gitattributes` with `*.dat filter=late`, plus x.dat and run.sh.
  2. The person clones the repository and opens a terminal there. The dot or status bar polls the clone root, and the scan is cached under `clone/.git` with an empty filter list.
  3. The person runs `cd evil`. The next guarded `status --porcelain` runs with cwd `clone/evil`. findGitDirs walks up to `clone/.git`, with the same key and the same stamp, so it is a cache hit with no overrides. Git itself opens `clone/evil` as the repository (`rev-parse --absolute-git-dir` names `clone/evil`), so the stat-dirty x.dat goes through the clean filter and **run.sh executes**.
  4. With a cold cache, the same status did not run it: the scan runs in `evil`, git reports the local filter, and it is blanked. The fault is the shared key alone. The status bar re-scans every 30 s while it polls, so a warm entry is almost always there.
- This is new in this round: the old key was `opts.cwd` (wps-fix1.diff:148, with a 1.5 s TTL).
- Fix direction: find the git folder the same way git does. At each level, check `<at>/.git` and then `<at>` itself as a git folder (HEAD plus objects/ plus refs/, or a `gitdir:` file). Validate that a `.git` folder is a real repository before stopping there (this also fixes R1-I1a). Better still, take the key from git itself, for example `rev-parse --absolute-git-dir` in the same spawn as the scan, and key on that. Add a harness case that clones a repository with an embedded git folder, polls the root, then reads from the subfolder.

### Important

**R1-I1. The cache stamp misses config that git does read, so a filter added within 30 s of a scan runs on the next automatic status (both cases reproduced).**
- (a) gitCommand.ts:175: findGitDirs stops at the first `.git` folder even when it is not a repository (for example an empty `sub/.git`). Git skips it and uses the outer repository. The stamp is then the missing `sub/.git/config` text (always empty) with the full 30 s TTL. In the probe, a filter added to the outer `.git/config` after one scan ran on the next status from `sub`, 2 s later.
- (b) gitCommand.ts:163: the include check `/^\s*\[\s*include/im` misses `[core][include]` written on one line, which git accepts. The repository then gets the 30 s TTL, and changes in the included file are invisible to the stamp. In the probe, a filter written into the included file after one scan ran on the next status 2 s later. Plain git confirmed it honours the include.
- Failure scenario: a planted repository arrives in pieces (a synced or shared folder, an archive extracted while a terminal is open in it, or an included file in the work tree that a pull or an agent rewrites). The poll scans before the filter lands and keeps answering "no filters" for up to 30 s. That is the exact stale-"safe" result this round set out to prevent.
- Fix direction: validate the found git folder as in R1-C1, and treat any `include` anywhere in the text (`/\binclude(if)?\b/i`) as the short TTL. Or stamp with `git config --show-origin --list` file origins.

**R1-I2. Submodule fan-out is bounded per level, not per poll: a planted tree of nested submodules makes every automatic poll start hundreds of git processes.**
- Where: gitSubmodules.ts:21-23 (MAX_SUBMODULES_PER_POLL=8, MAX_DEPTH=3), :244-257 (up to 8 per level, all at once through Promise.all, each recursing); gitCommand.ts:102 (the dirty-submodule cache holds for 1.5 s).
- Failure scenario: a planted repository with 8 submodules per level, three levels deep (all present after `clone --recurse-submodules`, or committed as gitlinks plus `.git` files). Measured with the real withSubmoduleEdits and counting deps: one poll ran **584 statuses and 73 ls-files, up to 512 at the same time**. Each guarded status also runs its own filter scan, and the 64-entry scan cache thrashes across 585 repositories, so one poll is about 1,240 processes. procHost has no concurrency limit. The 1.5 s cache is shorter than the 3 s status-bar poll, so it all happens again on every poll, from every terminal open in the tree. The dot can also wait through three chained levels of scan plus status (up to about 60 s at the 10 s timeouts).
- Fix direction: one budget across the whole recursion (for example 8 statuses per poll in total, shared through the depth), or MAX_DEPTH 1. Run them with a small concurrency limit. Add a test with an 8×8×8 tree that asserts the total spawn count.

### Minor

**R1-M1. The guard counts any third argument as "scanned".** tests/electron/gitSafetyGuard.test.ts:273-276: callsGuardUnscanned checks only `arguments.length < 3`. A call like `guardGitArgs(['status'], isWindows, [])` in a file allowed to call guardGitArgs (worldRuns.ts, for example) passes the guard and runs the repository's filters. Fix: require the third argument to come from `repoFilterOverrides(...)` (or a named variable bound to it), or have guardGitArgs take a branded type that only the scan can build.

**R1-M2. The partial-clone harness vectors do not exercise `status`.** They delete blobs and use `diff --cached` as the control. Status takes the same env and protocol path, so this is a test-coverage note, not a hole: add one status read to the vector.

## Out of scope (untouched code, listed only)

- repoFileList, fileSnapshot, gitSource and world/gitLogin still use the older safetyFlags. They are ls-files, rev-parse and config reads that load no blobs, and this round did not touch them.
- M5 and M7 are parked by ruling.

## Tests run (Windows, git 2.56.1; env preamble applied, CI unset)

- 10 focused files (gitSafety, gitCommand, gitSubmodules, gitSafetyGuard, gitSafetyHarness, gitHookScanner, procHost, gitCache, worldRuns, commitScan): **266/266 passed**.
- Coverage: gitSafety.ts and gitSubmodules.ts 100%. gitCommand.ts: 98.51% statements, 97.67% branches, 100% functions, 98.11% lines. The uncovered lines 285 and 290 are parseSafeCommand, outside this work package.
- Temporary probes (an untracked test file, deleted afterwards; the tree is unchanged apart from this file):
  - R1-C1 by clone (cache warm runs it, cache cold does not);
  - R1-I1a (empty inner `.git`);
  - R1-I1b (one-line include);
  - a hand-built core.worktree variant of R1-C1.
- Fan-out was measured with a scratch script against the real gitSubmodules.ts.
- Not run: the main* suites (mainIpcGit, mainProcess, security), CI and e2e.


# Re-review (fix round 2)

Scope: 8d54d233..55b2ae6c (wps-fix2.diff), checked against the "Fix round 2" notes and the progress.md rulings.

**Spec compliance: ❌.** The rule that the cache serves only the git dir git itself opens is broken on macOS and Linux by a `.git` file whose path git reads differently (R2-I1).
**Code quality: Changes needed.** 0 Critical, 1 Important, 3 Minor.

### Round-1 findings

| Finding | Status | Evidence |
|---|---|---|
| R1-C1: an embedded git folder borrows the outer scan | **Fixed** | findGitDirs now checks each level for a `.git` and then for the folder itself as a git dir (`mayBeGitDir`), so `evil/` or `evil/refs` never resolve to the clone's key. Harness case "a committed folder that is itself a git folder" passes with real git. |
| R1-I1a: invalid inner `.git` | **Fixed** | A `.git` that is not a whole repository makes scanPlace return null, so nothing is kept. Harness case "an empty .git folder" passes. |
| R1-I1b: one-line include | **Fixed** | `/include/i` matches anywhere in config or config.worktree, so nothing is kept. Over-matching only loses caching, which follows the fail-closed ruling. Harness case `[core][include]` passes. |
| R1-I2: submodule fan-out is per level | **Fixed** | One `PollBudget` per `dirtySubmodules` call covers every level (64 `take()`s, 4 in `run()` at once). Inner statuses go through `guardedGit(..., false)`, so there is no recursive fold. A submodule the budget doesn't reach, or one past the budget at listing, is marked modified, never clean. One gap is listed under R2-M3. |
| R1-M1: guard accepts any third argument | **Fixed (mostly)** | There are three checks: the `FilterScan` brand, a runtime `WeakSet` of frozen results, and the AST rule (a scan-builder call, or a name declared from one). A hand-made list or a spread copy is refused. One gap is listed under R2-M2. |
| R1-M2: harness doesn't test status | **Fixed** | Status is now the control in the lazy-fetch and partial-clone vectors, and in the four new cache cases. |

### Break attempts on git-dir resolution

| Attempt | Result |
|---|---|
| `GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR`, `GIT_CEILING_DIRECTORIES` and similar in the environment | Safe. Any variable in DISCOVERY_ENV means nothing is kept. GitOptions has no per-call env (gitCommand.ts:350 builds env from `process.env`), so env only reaches git through `process.env`. |
| Linked worktree | Safe. The key is `.git/worktrees/<name>`, the stamp is the common config plus that worktree's config.worktree, and each worktree has its own key. |
| `.git` file pointing outside the folder (to another repository's `.git`) | Safe. The key is that git dir. The scan depends only on the config files git reads, and those are the same files for every reader of that git dir. |
| `--git-dir` pointing at a gitfile | Safe. repositoryAt sees ENOTDIR on `commondir`, so nothing is kept. |
| Symlinked `.git` | Safe. stat follows the link like git does, and the key is unique per physical folder. |
| Junction or symlinked cwd | Safe on Windows, checked with git 2.56.1. Inside `A\link` (a junction to `R\phys`), git opened `R/.git`, the physical parent's repo, which matches Node's `realpath` of the cwd. |
| Bare-looking folder on the way up | Safe. `mayBeGitDir` means nothing is kept. |
| `.git` file with a trailing space or tab, or `..` after a symlink | **Breaks on POSIX.** See R2-I1. On Windows it is safe: git refuses the path ("gitfile does not point to a valid repository"), so the read fails with nothing run. |
| cwd on a different filesystem from its parent repo | Weak. See R2-M1. |

### New findings

**R2-I1 (Important): on macOS and Linux, a `.git` file whose path git reads differently borrows another repository's cached scan.**
- Code: src/main/gitCommand.ts:196-197, `/^gitdir: (.+?)[ \t\r\n]*$/` and `resolve(at, m[1])`.
- **Trailing whitespace.** Git's `read_gitfile_gently` strips only trailing `\n` and `\r`. This regex also strips trailing spaces and tabs. So `gitdir: ../.git ` means the folder `.git ` (with the space) to git, and `.git` to Node.
- **`..` after a symlink.** `resolve` collapses `..` lexically. Git resolves the gitfile path with `strbuf_realpath`, which follows symlinks first. So `gitdir: lnk/../.git`, where `lnk` points to `a/b`, means `a/.git` to git and `./.git` to Node.
- **How it fails.** An extracted tar or zip `proj/` holds a clean `proj/.git/`, plus the attacker's `proj/.git ` (or `proj/a/.git`) with `filter.x.clean=<program>` and `required=true`. It also holds `proj/sub/.git`, a file reading `gitdir: ../.git `, with matching `.gitattributes` and index entries. The user has a terminal in `proj` (scan kept under key `proj/.git`, with no overrides). Within 30 s a terminal or poll reads in `proj/sub`. Node computes the same key and the same stamp (`proj/.git/config`), so it serves the cached empty overrides. Git opens the attacker's git dir and runs the clean filter on the status.
- A clone can't plant this (git refuses `.git` paths and NTFS `.git ` variants), but an archive can, and planted `.git` content is the threat this spec covers.
- Windows was checked and is safe (see the break-attempt table).
- **Fix:**
  - Strip only `\r` and `\n`.
  - Take the key from `fsPromises.realpath` of the unresolved path (`at` + sep + the raw path when it is relative), which the OS resolves physically. Return null if that fails.
  - Add a harness case gated to POSIX.
- The same lexical `resolve` and `.trim()` (which also strips leading spaces) is used for `commondir` (:215) and `-C` (:160). Those don't change the key, so they only point the stamp at the wrong config file. That makes them Minor, but they belong in the same fix.

**R2-M1 (Minor): the walk crosses filesystem boundaries, where git stops.**
- Code: gitCommand.ts:187-201.
- Without GIT_DISCOVERY_ACROSS_FILESYSTEM (checked only when it is set), git stops at a mount point. findGitDirs walks on and finds the parent repo.
- **How it fails.** A read in a folder mounted inside a repo is "not a repository" to git, so its scan finds no repo filters, and that empty result is kept under the parent's key and stamp. A read in the parent repo within 30 s then runs the parent's own filter.
- The attacker can't create the mount: the user has to have mounted something inside the planted repo, so this is Minor.
- **Fix:** compare `st_dev` on the way up and return null when it changes.

**R2-M2 (Minor): `filterOverrides('')` mints an accepted "scan" with no scan.**
- Code: gitSafety.ts:277; gitSafetyGuard.test.ts:452 accepts `guardGitArgs(args, isWindows, filterOverrides(''))` in any src/main file.
- Both the runtime `WeakSet` and the AST rule accept any `filterOverrides(...)` result, whatever its input. So a new caller can skip the scan in one expression.
- The ruling says "a real scan result". The fix is to let the AST rule accept `filterOverrides` only inside `repoFilterOverrides` (or export only `repoFilterOverrides`), and to drop the x.ts acceptance line.

**R2-M3 (Minor): the 64-call budget doesn't count the filter scans.**
- Code: gitSubmodules.ts:271 and :324 call `d.git`, which is `guardedGit` (gitCommand.ts:263). For `ls-files` and `status`, both in FILTER_SUBCOMMANDS, that first runs `repoFilterOverrides`.
- Each budgeted call is therefore up to two git processes on a cold cache: about 128 spawns a poll instead of 64.
- The 4-at-once limit still holds, because the scan runs inside `budget.run`. Warm polls hit the 30 s scan cache unless a submodule's config has an include.
- **Fix:** count the scan, or say in MAX_GIT_PER_POLL's doc that it counts calls, not processes.

### Concern 1: the repo dot read "Not a git repository" in CI round 1

- **Not every attempt.** The error-context snapshots from the failed runs show:

  | Run | First try | Retry |
  |---|---|---|
  | 8d54d233 (45239309759) | `img "Not a git repository"` | `button "Git changes on main — 2211 modified"` |
  | 77b70a5f (45233482512) | `"Git changes on main — 2388 modified"` | `"Git changes on main — 2388 modified"` |

  Every round-1 failure was the layout assertion `world-responsive.spec.ts:392`, "the pane lies over the terminals or beside them", not a dot assertion. Other Lumopolis e2e specs (world-view and world-visual) already failed on 3ddbe97d, 41dc4164 and 79b26e50, before WPS, so these runs were already flaky.
- **Root cause.** It was a transient null, not a git-dir mistake:
  - The `git:change-counts` handler (index.ts:2253) returns `ok(null)` on any error. Its status has a 5 s timeout.
  - TerminalGitDot shows null, whether it is an error or no answer yet, as "Not a git repository", and gitCountsCache keeps that for the next 15 s poll.
  - The first try's snapshot caught the dot before its first answer, or after a status that timed out on a cold Windows runner over a checkout with 2,211 modified files.
  - The retry, with warm OS caches, read it correctly.
  - Nothing in round 1's cache could persist an error: a failed scan was removed, and `scanPlace` errors fell back to a 1.5 s key.
- **Does round 2 remove it?** Neither removes nor masks it. checkout@v6 (persist-credentials) writes `includeIf.gitdir:` entries into the CI repo's .git/config. So round 1 kept the scan for 1.5 s and round 2 keeps it not at all: in CI, round 2 scans more often. Round 2's green run is the layout flake not recurring, not a fix to the dot.
- **Real-user impact.** The cache fixes add no persistent false label. The false label on a slow status (over 5 s) or before the first answer is pre-existing UI behaviour in untouched code (listed below). It is worth a small follow-up: a distinct "checking…" or "git status timed out" state instead of "Not a git repository".

### Out of scope (untouched code)

- TerminalGitDot.tsx and gitCountsCache.ts render an error or no answer as "Not a git repository", and the index.ts:2253 handler maps any error to null (above).
- `GIT_CONFIG` in the environment makes `git config` read that file only, so the scan itself would miss repository filters. This was already noted in round 1.
- scanPlace ignores `--bare`, which filterScanArgs passes on. No src/main caller passes `--bare` today.
- worldRuns.ts:101 calls `guardGitArgs` with no scan. That is correct for its non-filter reads, and the guard test covers it.

### Tests run

- Focused suites, with `PROMPT_COMMAND` and `TERMPOLIS_LIMIT_CHOOSER` unset and Git's cmd folder on PATH:

  | Suites | Result |
  |---|---|
  | gitSafety, gitCommand, gitSubmodules, gitSafetyGuard, gitSafetyHarness, gitHookScanner | 6 files, 199/199 passed |
  | mainIpcGit, run alone | 91/91 passed |

- The harness cases for R1-C1, R1-I1a, R1-I1b, the rescan case and `--git-dir` ran against real git 2.56.1.windows.1.
- Manual git probes in the scratchpad: discovery through a junction, and a gitfile with a trailing space. Neither touched the repo.
- CI evidence: error-context.md snapshots downloaded from runs 45239309759 and 45233482512, and the checkout step log of run 45248751857.
- Not run: mainProcess and security, e2e locally, and a POSIX machine. R2-I1 rests on git's `setup.c` behaviour (CR/LF-only trim; `strbuf_realpath`), and the Windows half was checked live.
