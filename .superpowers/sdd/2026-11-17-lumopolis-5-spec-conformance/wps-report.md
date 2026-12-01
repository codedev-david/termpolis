# WPS: git safety (report)

**Status:** DONE
**Commit:** 70761fa5, "git: every read Termpolis runs in a project folder goes through one builder (gitSafety.ts) ...", on main
**CI:** Tests run 45095418433, success (all 22 jobs green)

## 1. What changed

### One chokepoint
**`src/main/gitSafety.ts` (new, no Electron imports).** It is the single source for every flag the main process adds to git:

- **`safetyFlags(isWindows)`.** The four flags Lumopolis world runs have always carried: `protocol.file.allow=never`, `core.hooksPath=<null>`, `core.symlinks=false`, `core.fsmonitor=false`. It moved here from `world/gitLogin.ts`, which now re-exports it. That means `repoFileList.ts`, `fileSnapshot.ts`, `gitSource.ts` and `gitLogin.ts` take it from this one source with no edit to `repoFileList.ts`.
- **`readOnlyPrefix(sub, isWindows)`.** It sets:
  - `-c core.fsmonitor=false`
  - `-c core.hooksPath=NUL|/dev/null`, except on `rev-parse`, because `rev-parse --git-path hooks` must still name the real hooks folder for the Commit-Shield installer, and rev-parse runs no hook
  - `-c log.showSignature=false`
  - `-c format.pretty=medium`, which closes a vector the sweep missed (section 3)
- **`displayFlags(sub)`.**
  - `diff`: `--no-ext-diff --no-textconv --submodule=short --ignore-submodules=dirty`
  - `show` and `log`: `--no-ext-diff --no-textconv --submodule=short`
  - `status`: `--ignore-submodules=dirty`
- **`MUTATING_SUBCOMMANDS`.** add, am, apply, checkout, cherry-pick, clean, clone, commit, fetch, init, merge, mv, pull, push, rebase, reset, restore, revert, rm, stash, submodule, switch, tag, worktree. These pass through untouched.
- **`guardGitArgs(args, isWindows, filterOverrides)`.** It is keyed on the subcommand, found after git's global options:
  - A write is returned unchanged.
  - A read, including any subcommand nobody named, gets the prefix and the filter overrides just before the subcommand, so they come after any caller `-c` and override it. The display flags go just after the subcommand. A flag the caller already gave is not repeated.
- **`filterScanArgs` / `filterOverrides` / `UnsafeFilterError`.** The filter mechanism; see Ruling R1.

**`src/main/gitCommand.ts`.**
- `safeGitAsync` runs `execOffThread(bin, guardGitArgs(args, isWindows, overrides), …)`.
- For `status` and `diff`, it first runs the filter scan, cached per folder and command for 1.5 s, which is the git cache's own window.
- `cachedGit` (gitCache.ts) calls `safeGitAsync`, so it inherits all of this. That makes `safeGitAsync` the single chokepoint for both.

**`src/main/world/worldRuns.ts`.** Its `run` wraps the injected exec with `guardGitArgs`, which covers `remote -v`, `rev-parse` and `diff-tree`.

**`src/main/index.ts`.**
- The world head and MCP `get_git_status` drop their partial `-c core.fsmonitor=false`, because the chokepoint now adds the full prefix.
- The wrong comments at the old :2776 and :4541-4544 are rewritten. They now say what runs, what did not stop it before, and where the guard lives.

### Guard test (`tests/electron/gitSafetyGuard.test.ts`, 11 tests)
It parses `src/main` with the TypeScript parser, in the style of endpointActivityGuard. It fails when any of the following holds:

- A file that names the git binary starts a process (`execOffThread`, `execCaptureOffThread`, `execFile[Sync]`, `spawn[Sync]`, `exec[Sync]`, `fork`) with an argv that does not come from one of:
  - `guardGitArgs`
  - `filterScanArgs`
  - an array that opens with `...safetyFlags(`
  - `['--version']`
  - a traced identifier assigned from one of those

  Pass-through seams, where both bin and args are parameters of the enclosing function, guarding wrappers and PATH checks are recognised.
- `safeGitAsync` stops wrapping its argv in `guardGitArgs`, or `cachedGit` stops going through `safeGitAsync`.
- A `repoFileList` builder or a `gitSource` `args:` array stops carrying `safetyFlags`.
- Any of these strings appears in `src/main` outside gitSafety.ts: `--ext-diff`, `--textconv`, `--show-signature`, a `%G` format, `core.fsmonitor=` other than false, `core.hooksPath=`, `diff.external=`, `log.showSignature=` other than false.
- A literal git argv in `src/main` produces a different result under `guardGitArgs`. Each literal is checked on Windows and POSIX for prefix-before-subcommand and display flags on diff/show/log. The subcommands status, diff, log, show, rev-parse, diff-tree, commit and push must each be seen.

Self-checks run every detector against planted source.
- Mutation check: an unguarded `d.exec(gitBin, args)` in worldRuns.ts turned the guard red.

### Real-git attack harness (`tests/electron/gitSafetyHarness.test.ts`, 18 tests)
It runs in the normal unit job, so it runs on all three CI OSes.

**Set-up.**
- Each test plants a vector in its own temp repository, with an isolated global config (`GIT_CONFIG_GLOBAL`, `GIT_CONFIG_NOSYSTEM=1`).
- A planted "program" is a `#!/bin/sh` script that only creates `markers/<name>` inside the temp folder and passes its input through. It does nothing else and uses no network.
- `#!/bin/sh` runs on all three OSes, since Git for Windows starts these programs through its own sh. The Windows run adds a `.cmd` `diff.external` vector.

**Each vector test then:**
1. Re-dirties the file in the way that reaches the vector.
2. Drives every automatic and display path through the **real functions**:
   - `safeGitAsync` with each kind of read argv `src/main` writes
   - `cachedGit`
   - `scanStagedDiff` and `scanPushRange` (the pre-commit and pre-push scans)
   - `createLabelContext` (world labels)
   - `createWorldRuns().ciRuns`, with `gh` faked and real git
   - `gitListFiles` (the repoFileList builder)
   - the filter scan itself
3. Asserts that no marker appeared.
4. Runs a **positive control** with plain git and asserts that the marker does appear, so each read had something real to refuse.

The vector tests run concurrently: each has its own repository and its own marker names, and one test asserts that marker names are unique.

## 2. Site table: every reviewer site, new state

Line numbers are current HEAD-of-work. "Prefixed" means the argv goes through `guardGitArgs` (readOnlyPrefix, plus display flags, plus filter overrides for status and diff). "By design" means a user-initiated write that runs exactly as the person's git would.

| Old line | Now | Command | New state |
|---|---|---|---|
| index.ts:2257 | 2257 | `git:change-counts` `status --porcelain -b -z` (cachedGit) | **Prefixed**, plus filter overrides. Harness: fsmonitor, clean, process, hook, include, info/attributes, config.worktree and submodule filter all stay quiet. |
| index.ts:2239 | 2239 | `git:changes` (same argv) | **Prefixed**, plus filter overrides |
| index.ts:2243, 2244 | 2243, 2244 | `diff --numstat -z`, `diff --cached --numstat -z` | **Prefixed**, plus display flags and filter overrides |
| index.ts:3757 | 3759 | `git:status-parsed` `status --porcelain` | **Prefixed**, plus filter overrides |
| index.ts:3787 | 3789 | `terminal:git-info` `status --short` | **Prefixed**, plus filter overrides |
| index.ts:3788 | 3790 | `terminal:git-info` `log --oneline -5` | **Prefixed**: `log.showSignature=false`, `format.pretty=medium`, display flags |
| index.ts:4550 | 4551 (`run(['status','--short'])`) | MCP `get_git_status` status | **Prefixed**, plus filter overrides. The partial `-c` is gone and the comment is corrected. |
| index.ts:4551 | 4551 (`run(['log','--oneline','-5'])`) | MCP `get_git_status` log | **Prefixed** |
| index.ts:2779 | 2781 | world head `status --porcelain --untracked-files=no` | **Prefixed**, plus filter overrides. The partial `-c` is gone and the comment is corrected. |
| worldRuns.ts:134 | worldRuns `run` | `diff-tree --no-commit-id --name-only -r --root <head>` | **Prefixed** through worldRuns `run`. Harness drives `ciRuns` against a real repository. |
| index.ts:1839 | 1839 | `terminal:git-diff` `diff --stat` | **Prefixed**, plus display flags and filter overrides |
| index.ts:1848 | 1848 | `git:stage` `add` | **By design**: write, unchanged |
| index.ts:1857 | 1857 | `git:unstage` `reset HEAD` | **By design** |
| commitScan.ts:41 | via 1897 | `diff --cached --no-color --no-ext-diff` | **Prefixed**: `--no-textconv` added, `--no-ext-diff` not repeated, filter overrides added. Harness drives `scanStagedDiff`. |
| commitScan.ts:50 | via 1897 | `log -p --no-color --not --remotes` | **Prefixed**, plus display flags. Harness drives `scanPushRange`. |
| index.ts:2144 | 2144 | `git:file-diff` `diff -- file` | **Prefixed**, plus display flags (diff.external, textconv) and filter overrides |
| index.ts:2281 | 2281 | `git:change-diff` `diff [--cached] -- file` | **Prefixed**, as above |
| index.ts:2312 | 2312 | `git:commit-diff` `show --format= --patch` | **Prefixed**: display flags, plus `log.showSignature=false` |
| index.ts:2336 | 2336 | `git:diff-range` `diff --no-ext-diff <range>` | **Prefixed**, as above |
| index.ts:2350 | 2350 | `git:files-in-range` `diff --name-status <range>` | **Prefixed** |
| index.ts:2375 | 2375 | `git:apply-patch` `apply` | **By design** |
| index.ts:2390 | 2390 | `git:checkout-file` `checkout` | **By design** (smudge, post-checkout) |
| index.ts:2401 | 2401 | `git:reset-hard` `reset --hard` | **By design** |
| index.ts:2412 | 2412 | `git:commit-all` `add -A` | **By design**: blanking a clean filter here would commit raw content into an LFS repository |
| index.ts:1987, 2416 | same | `commit -m` | **By design** (hooks kept) |
| index.ts:2126, 2136 | same | `pull`, `push` | **By design** (hooks, `core.sshCommand`, the helper config kept) |
| index.ts:2153, 2191, 2906, 3603, 3646 | 2153, 2191, 2908, 3605, 3648 | `rev-parse --show-toplevel` | **Prefixed** (rev-parse form: no hooksPath). It was already not reachable. |
| index.ts:2062, 2324, 2778, 3756, 3801, 4552; worldRuns.ts:113, 159 | 2062, 2324, 2780, 3758, 3803, 4551; worldRuns `run` | `rev-parse` (`--git-path`, `HEAD`, `--abbrev-ref`) | **Prefixed** (rev-parse form). It was already not reachable. `--git-path hooks` still answers the real folder (unit-tested). |
| index.ts:2296 | 2296 | `git:unpushed` `log --format=… @{upstream}..HEAD` | **Prefixed**. It was already not reachable. |
| labelContext.ts:138 | via 2711 | `log -n --format=%h%x09%s -- members` | **Prefixed**. It was already not reachable. Harness drives `createLabelContext`. |
| worldRuns.ts:111 | worldRuns `run` | `remote -v` | **Prefixed**. It was already not reachable. |
| repoFileList.ts builders, fileSnapshot.ts, gitSource.ts, gitLogin.ts | unchanged | `ls-files`, `rev-parse`, clone, fetch | **safetyFlags**, now from gitSafety.ts. Harness drives `gitListFiles` with no marker. |

### Sites and vectors the sweep missed
1. **`format.pretty` with `%G?` plus `gpg.program`.**
   - A repository's `format.pretty = format:%h %G?` makes `log --oneline`-style reads without their own `--format` run gpg on a signed commit.
   - `log.showSignature=false` does not stop it.
   - `-c format.pretty=medium` in the prefix does. Measured; harness vector.
2. **A submodule's own config.**
   - `status` and `diff` ask each submodule for its dirty state with a child git. That child git reads the submodule's own `.git/config`, filters included, and nobody scanned those.
   - `--ignore-submodules=dirty` on status and diff stops the child git from being asked. Measured; harness vector.
3. **`diff.submodule=diff`** in the superproject.
   - `diff`, `show` and `log -p` run a child diff in each changed submodule, under the submodule's own `diff.external`.
   - `--no-ext-diff --no-textconv` on the superproject does **not** reach that child. Measured: the marker fires with both flags.
   - `--submodule=short` stops it. Measured; harness vector.
4. **include / includeIf, `.git/info/attributes`, `config.worktree` (`extensions.worktreeConfig`).** All are covered:
   - The prefix overrides any file.
   - The filter scan reports included files as local scope and worktree config as worktree.
   - `info/attributes` only names a driver, and the scan catches the driver's definition.

   Harness vectors for each.
5. **`diff.<driver>.command`** through `.gitattributes`. It is stopped by `--no-ext-diff`; harness vector.

No other git spawn site was found: the guard test enumerates every spawn in `src/main` files that name the git binary.

## 3. Rulings

### R1: filter drivers are switched off by name, after a config read that runs nothing
Measured with git 2.56.1.windows.1 in scratch repositories. Each planted clean filter wrote a marker, and the file was re-dirtied with the same content and a new mtime before each command.

| Option | Measured |
|---|---|
| `git status` / `diff --numstat` (baseline) | the clean filter **runs** |
| `-c core.fsmonitor=false -c core.hooksPath=NUL status` | the clean filter **runs** (confirms the reviewer) |
| `diff-index --quiet HEAD` / `diff-index HEAD` | the clean filter **runs**: diff-index refreshes stat info and hashes through the filter, so the reviewer's third option is out |
| `ls-files -m` | the filter **runs** (process driver measured) |
| `-c filter.evil.clean= status` | **fatal** `clean filter 'evil' failed` (exit 128) when `required=true` |
| `-c filter.evil.clean= -c filter.evil.required=false status` | runs nothing, exit 0, correct output |
| `GIT_CONFIG_PARAMETERS="'filter.evil.clean'='' 'filter.evil.required'='false'"` | runs nothing, so it behaves like `-c`. It still needs the driver names, and an environment variable is harder to keep per-call and guard by test, so it gives nothing over `-c`. |
| process driver: `-c filter.evil.process= -c filter.evil.clean= -c filter.evil.required=false status` | runs nothing, exit 0 |
| `git config --show-scope -z --get-regexp '^filter\.'` | runs nothing, including with fsmonitor, a clean filter and an include planted. The harness runs it under every vector and asserts no marker. |

**Ruling.** Before `status` and `diff`, read `git config --show-scope -z --get-regexp ^filter\.` under the read-only prefix. For every driver defined at `local` or `worktree` scope, or any scope git may add later, set `clean=`, `smudge=` and `process=` to the person's own value from system, global or command scope, or to empty, and set `required=` the same way, or to `false`.
- Exit 1 from the read means no driver.
- Any other failure fails the read: it never runs with a driver left on.
- A driver name containing `=` cannot be written as a `-c` key, so the read is refused with `UnsafeFilterError`.
- Only status and diff can hash through a clean filter (log, show and diff-tree compare blobs). The scan runs only for those two, and is shared for 1.5 s per folder.

### R2: writes keep everything
`add`, `reset`, `checkout`, `apply`, `commit`, `pull`, `push` and the rest of `MUTATING_SUBCOMMANDS` are passed through unchanged, so filters, hooks, fsmonitor, `core.sshCommand` and the helper config stay the person's own. This is unit-tested, and the harness checks that a mutating `add` runs both the global clean filter and a repo-local one.

### R3: rev-parse keeps the hooks folder
`rev-parse` never runs a hook, and `--git-path hooks` answers from `core.hooksPath`. Forcing NUL there would point the Commit-Shield installer at the null device.

### R4: the read-only prefix also pins `format.pretty=medium`
Every `src/main` log that wants a custom format passes its own `--format`, which overrides the config. So pinning the default only removes a repository's `%G` format; no output changes.

### R5: a no-trust-prompt design is enough for reads; one residual case for David
See section 7.

## 4. Harness results per vector, per OS

Each row: nothing fires on any automatic or display path, and the plain-git control does fire.

| Vector | Windows (local, git 2.56.1) | Windows CI | macOS CI | Ubuntu CI |
|---|---|---|---|---|
| core.fsmonitor in .git/config | pass | pass | pass | pass |
| filter clean via .gitattributes (required=true) | pass | pass | pass | pass |
| filter process via .gitattributes | pass | pass | pass | pass |
| post-index-change hook | pass | pass | pass | pass |
| diff.external | pass | pass | pass | pass |
| diff.external as a .cmd program | pass | pass | skipped (Windows only) | skipped (Windows only) |
| diff.<driver>.command via .gitattributes | pass | pass | pass | pass |
| textconv (diff, log -p, show) | pass | pass | pass | pass |
| log.showSignature + gpg.program, signed commit | pass | pass | pass | pass |
| format.pretty with %G? + gpg.program (missed) | pass | pass | pass | pass |
| include.path (fsmonitor + filter in the included file) | pass | pass | pass | pass |
| .git/info/attributes naming a repo filter | pass | pass | pass | pass |
| config.worktree (extensions.worktreeConfig) | pass | pass | pass | pass |
| a submodule's own config filter (missed) | pass | pass | pass | pass |
| diff.submodule=diff into a submodule's diff.external (missed) | pass | pass | pass | pass |
| LFS-style global filter: status/numstat match plain git, add runs the global clean | pass | pass | pass | pass |
| repo-local filter on a mutating add runs | pass | pass | pass | pass |

**Mutation check.** With `safeGitAsync` changed to pass the bare argv, all 15 vector tests go red locally, and the three non-vector tests stay green.

**Run time.** About 90 s locally on Windows (git process start is roughly 100-300 ms here). The vector tests run concurrently, with a 300 s per-test timeout.

## 5. LFS check
The harness installs an LFS-style **global** filter: `clean = tr a-z A-Z`, `smudge = tr A-Z a-z`, `required = true`, with `*.dat filter=lfsish` committed.
- The stored blob is uppercase, so the clean filter really ran at commit time.
- After a stat-only re-dirty, `safeGitAsync(['status','--porcelain'])` equals plain `git status --porcelain` and is empty. There is no false "modified", and the global clean filter did run. This is the opposite of what blanking would do: with the clean filter blanked, every file would read as modified.
- `diff --numstat` through `safeGitAsync` equals plain git.
- After a real change, the two outputs still match.
- A mutating `add` through `safeGitAsync` runs the global clean filter and stores the cleaned content (`THIRD`).

A repo-local filter (git-crypt style) on a mutating `add` runs and stores its output (`QUIET`).

## 6. Tests
- **New:**
  - `gitSafety.test.ts` (28): the builder, 100% lines, branches and functions
  - `gitSafetyGuard.test.ts` (11)
  - `gitSafetyHarness.test.ts` (18)
  - `_gitArgv.ts`: a helper that lets argv-routing tests see the command as written
- **Updated:**
  - `gitCommand.test.ts`: the filter-scan cases, including a stale scan failing after a newer one replaced it
  - `security.test.ts`, `worldRuns.test.ts`, `mainIpcGit.test.ts`, `mainProcess.test.ts`, `mainIpcMemory.test.ts`: argv expectations now go through `guardGitArgs`
- **Full local run with coverage:** 30,106 passed, 6 failed, 50 skipped.
  - The 6 failures were timeouts under load, in endpointActivityGuard, accountsChooserE2eMock and codeIngest. All three files pass alone (69/69).
  - Coverage: 99.24 / 98.47 / 98.84 / 99.62 against gates of 96 / 95 / 96 / 97.
  - `src/main/world/**` is at 100%: gitLogin.ts and worldRuns.ts are full.
  - gitSafety.ts is at 100%: it showed lower in that run only because I edited its header comment mid-run, and a targeted run confirms 100%.
  - gitCommand.ts has one uncovered branch, the pre-existing line 189.
- **Gates:** endpointActivityGuard, mainThreadScan, mainThreadHotPaths, mainThreadTimers, noMainThreadInstruments and installerScript are green.
- **Static checks:** typecheck (node, web, test) is clean. eslint on the changed files is clean apart from two pre-existing `no-useless-escape` warnings.
- **e2e:** green in CI run 45095418433, covering the whole e2e directory: e2e-full 1-4, e2e-windows 1-4, both macOS e2e jobs and export-page on all three OSes. git-dot.spec and git-dot-tilde.spec ran in e2e-full (2) and e2e-windows (2); the change rail and ContextPanel are driven by git-dot and ui-screens-show-results. **Not run locally:** the shared e2e lock (`repos/termpolis-e2e.lock`) has been held since 19:51 by a Playwright run in `termpolis-t3`. I waited about 45 minutes, then pushed and relied on CI. I never took the lock and left it untouched; nobody has released it yet.
- **CI:** Tests run 45095418433, success. The harness: Windows 18/18; Ubuntu and macOS 17 passed plus the Windows-only .cmd vector skipped; 0 failed.

## 7. The trust-prompt question (for David, no UI shipped)
- **Reads are fully closed** without a prompt: everything automatic, and every user-clicked diff, show or log.
- **What remains:** a user-initiated **write** in a folder that arrived with a hostile `.git`. Clicking Stage, Commit all, Unstage, Checkout file, Reset hard, Apply patch, Commit, Pull or Push runs that repository's clean filter, fsmonitor, hooks and helper config, exactly as `git add` in a terminal would.
- **Why it stays:** that is git's own behaviour, and requirement 3 says to keep it. Blanking filters on `add` corrupts LFS repositories.

A prompt would only make sense for repository-defined programs on writes, and only for folders the person has not trusted before. If David wants one, the proposed wording is:

> **This folder's git settings run programs**
> The repository at <path> asks git to run its own programs when files are staged or committed (<driver or hook names>). Run them only if you trust where this folder came from.
> [Run them] [Stage without them] [Cancel]

"Stage without them" would need care: for a real LFS or git-crypt repository it commits raw content. My recommendation: no prompt for now. The surface is user-initiated, the same as a terminal, and the automatic surface is closed.

## 8. Wording list
No new UI copy. One new error message can reach a pane that shows a git error:
- (none) → `git: the repository defines a filter driver that cannot be switched off ("<name>"); not run` (gitSafety.ts `UnsafeFilterError`). It appears only for a repository whose filter driver name contains `=`.

Git's own error text also becomes visible on git older than 2.26, where `--show-scope` is unknown (see the concerns).

## 9. Concerns
1. **git < 2.26 fails closed.** `config --show-scope` is unknown there, so `status` and `diff` fail: the git dot, rail, status bar and diff panes show nothing, rather than run with a filter on. Git 2.26 shipped in March 2020.
2. **Dirty submodules are no longer counted.** `--ignore-submodules=dirty` on status and diff means a submodule with uncommitted edits inside it does not show as changed. A moved submodule commit still shows. This is the price of not starting a child git under an unscanned config.
3. **Repo-local filters degrade on display.**
   - git-crypt and a locally configured LFS show as binary or encrypted in diffs, and a stat-dirty file can show as modified until the next real refresh.
   - Writes are unaffected.
   - A global `git lfs install` setup is unaffected (section 5).
4. **The filter scan is cached for 1.5 s.** A filter driver written into `.git/config` less than 1.5 s after the last scan is not yet switched off, so it can run on reads within that window. Doing that takes a live write to `.git/config` while Termpolis is polling, by something that can already run code on the machine.
5. **fileSnapshot / repoFileList rely on `safetyFlags` only.** That means fsmonitor and hooks off, and no `log.showSignature` or display flags. Their commands (`ls-files` without `-m`, `rev-parse`) were measured quiet, and the harness drives `gitListFiles`. Adding `ls-files -m` or a diff there would need the full builder; the guard would not catch it, because the `...safetyFlags(` opening satisfies it.
6. **Harness runtime.** About 90 s on a local Windows box. It is concurrent and fits the unit job, but it is the slowest test file there.
7. **The pre-commit secret scan now reads with `--no-textconv`.** A file with a textconv driver (docx, for example) is scanned as raw bytes, not as converted text, which can miss a secret that is only visible after conversion.

## Fix round 1

Worktree `repos/termpolis-t2`, branch `t5/wp4a` (from origin/main at 8d54d233). Scope: I1–I5 and M1–M11 of wp4a-review.md.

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

@@TESTS@@

### Wording

No new or changed user-facing strings in this round. The two strings from the first round still wait for David's sign-off.

### Concerns (fix round 1)

1. **M8 contract change:** an oversized file is now a part with no imports where it used to be left out. The scenario expectation was updated to match.
2. **Error events from refreshes:** a background refresh that fails also emits `updated` with an error. The pane ignores it while it shows a complete world, so the user doesn't see it.
3. **Thin margin on the folder row:** the world process now peaks at 167 MB against 170 MB, 3 MB of headroom from one run. On the repository row it is 220 MB against 246 MB.
4. **Ask on a first map waits** up to the compile (600 s cap) instead of answering from it.

---

## Fix round 2

One commit on main: 55b2ae6c. It covers R1-C1, R1-I1, R1-I2 and both Minors. Tests came first. Each new harness case fires its marker under plain git, and passes only with the new code (checked against HEAD's gitCommand.ts and gitSafety.ts). The 8×3 submodule test failed at 656 git calls before the fix.

## G1. Each finding: fix, test

**R1-C1: a committed git folder inside a repository borrowed the outer repository's kept scan.**
- Fix: a kept scan is keyed on the git dir that git itself would open from the cwd. `scanPlace` walks up from the real path (`realpath`, and again after each `-C`), level by level, the way git's discovery does:
  - a `.git` folder counts only if git would take it: `objects/` and `refs/` folders it can enter (in the commondir), and a `HEAD` file that reads `ref: refs/…` or a 40- or 64-digit hex id;
  - a `.git` file must say exactly `gitdir: <path>`, and the folder it names must pass the same check;
  - a folder with no `.git` that holds a `HEAD`, `objects` or `refs` of its own may be a git dir itself (as `evil/` is when the cwd is inside it), so nothing is kept.
- Whatever `.git` lies between the cwd and an outer repository is therefore a different repository. If it is a valid one, it gets its own key and its own scan. If it is anything uncertain, nothing is kept.
- `--git-dir` given on the command line is checked the same way.
- Tests:
  - gitCommand.test.ts: an embedded git folder (evil, and each of HEAD/objects/refs alone) is scanned on every read while the outer scan is still reused; a hex HEAD; an invalid `--git-dir` is not kept.
  - Harness, "a committed folder that is itself a git folder is its own repository": the reviewer's clone holding a committed `evil/` (HEAD, objects, refs, a config naming a required filter and a work tree), with a warm scan of the clone. Status from `evil`, from `evil/refs` (with `-b -z`) and a diff stay quiet. Plain `git status` in `evil` fires `nested-clean`.

**R1-I1: the change check missed config reads, so it now fails closed.**
- Nothing is kept (every read is scanned) when:
  - the `.git` is empty, half made, has a bad HEAD, a HEAD that is a folder, `objects` as a file, `config` or `commondir` as a folder, or a `.git` file that is anything but one `gitdir:` line, or points nowhere;
  - a stat, lstat, readFile or realpath fails with anything but "not there";
  - `config` or `config.worktree` contains `include` anywhere, case-insensitive, in any layout (`[include]`, `[includeIf "…"]`, `[  INCLUDE ]`, `[core][include]path = …` on one line);
  - GIT_DIR, GIT_WORK_TREE, GIT_COMMON_DIR, GIT_OBJECT_DIRECTORY, GIT_CEILING_DIRECTORIES or GIT_DISCOVERY_ACROSS_FILESYSTEM is set;
  - no repository is found at all.
- The old 1.5 s window is gone. A kept scan lives 30 s and is stamped with the text of `config` and `config.worktree`; any change means a rescan.
- Included files are not tracked. A config with an include is scanned on every read instead.
- Tests:
  - gitCommand.test.ts: every bad `.git` above, each include spelling, unreadable files (mocked fs failures and EACCES), each environment variable.
  - Harness, the reviewer's two reproductions: "an empty .git folder git skips does not stand in for the repository it skips to" (fires `skip-clean` under plain git), and "a config that includes another file on one line ([core][include]) is read again every time" (fires `inc-clean`).

**R1-I2: submodule fan-out was per level.**
- Fix: `dirtySubmodules` walks every level itself, nearest first, within one budget per poll:
  - at most 64 git calls in total (each `ls-files` listing and each submodule status counts);
  - at most 4 running at once;
  - depth still capped at 3.
- The status run inside a submodule no longer folds its own submodules. That fold is what multiplied: 8 per level, so 584 statuses for an 8×3 tree.
- A change in a nested submodule makes its top-level submodule `modified`, as git reports it.
- Beyond the budget, the rest are marked not checked, using the existing dirty signal: a submodule the budget did not reach, or one with nested submodules it did not reach, shows as modified, never clean. No new wording.
- Tests:
  - gitSubmodules.test.ts, the planted 8×3 tree: at most 64 git calls, at most 4 at once, all 8 top submodules shown as modified because each has nested ones the budget did not reach; a 2×3 tree fits in 21 calls and is clean.
  - Also tested: a dirty submodule 3 levels down marks the top one; nothing 4 levels down is asked; one repository with 70 submodules (64 calls, the 7 not reached show as modified).
  - gitCommand.test.ts: the 8×3 tree planted on disk and run through `safeGitAsync` with the real fold: one superproject status, at most 63 submodule calls after its own listing, and at most 4 at once. Before the fix: 656.

**Minor: the guard test now requires a real scan result.**
- `FilterScan` is a branded type. `filterOverrides` freezes its result and registers it in a WeakSet. `guardGitArgs` refuses a read in FILTER_SUBCOMMANDS unless it is handed an array from that set. `[]`, a copy or a hand-made list all throw (gitSafety.test.ts).
- gitSafetyGuard.test.ts: a call to `guardGitArgs` passes the source check only if its third argument is a call to `filterOverrides` or `repoFilterOverrides`, or a name declared from one. Its self-check covers both forms.
- Test callers that passed `[]` now pass `filterOverrides('')`.

**Minor: the partial-clone harness vectors really exercise `status`.**
- Each vector's control is now a plain `git status --porcelain`. The fixture stages a rename with edits (b.txt to c.txt) whose source blob is missing, so status's rename detection has to fetch it.
- The control fires `lazy-ssh`, `lazy-uploadpack` and `lazy-gitproxy` respectively. The guarded status, diff and the other read forms stay quiet.

## G2. Tests and gates

- gitSafety.ts and gitSubmodules.ts: 100% on all four measures.
- tsc clean (node, test); eslint 0 errors on every changed file.
- git suites with endpointActivityGuard and mainThreadScan: 403 passed. The full harness is 28 tests.
- Every main* suite passes run alone: 19 suites, 1542 tests.
- CI: Tests run 45248751857 (55b2ae6c) is green on every job, unit (all three OSes), installer-update, every e2e shard and both macOS e2e jobs included.

## G3. Concerns

1. **A submodule the budget does not reach shows as modified.** In a tree with more than about 60 submodules in all, or deep nesting, some top-level submodules read as modified when they are clean, until a smaller tree fits the budget. This is the ruling's choice of wrong-but-safe over silent.
2. **A config with an include is scanned on every read.** That costs one extra git start per read, for repositories whose config uses `include` or `includeIf`.
3. **Discovery details git has that this check does not mirror**, such as `safe.directory` and ownership checks, or `core.bare` in an odd layout. They mean git may refuse or move where this check says "this git dir". That only matters if git opens a different repository than the key says. Each case found so far makes git refuse, not move, and a refused read runs nothing.
4. **e2e-windows (4) world-ask flake.** `world-ask.spec.ts` test 2 failed on b7446d17 (45229527759) and also on 45108046885 (3ddbe97d), before any git work. It uses a mock agent and no git read.
5. **Round 1 was red on CI, and the cause is not pinned down.** On 77b70a5f and 8d54d233, e2e-windows (4) failed `world-responsive.spec.ts:841` on every attempt, the rerun included, while the pane layout settled. The failure snapshot shows the Repo terminal's dot as "Not a git repository", with the branch still read. So the status the dot polls (`status --porcelain -b -z`, 5 s timeout) failed in the CI checkout. Before the git work (3ddbe97d), the same snapshot showed "Git changes on main — 2004 modified".
   - Locally, the round-1 code reads this repository, and a clone shaped like an actions/checkout@v6 config (an `includeIf` naming a file outside the repository), without error. I could not reproduce it.
   - With round 2 (55b2ae6c), the whole run is green, that spec included. Round 2 scans every read on such a config and never throws out of the place check. That is the likely difference, but it is not proven.

## Fix round 3

**R2-I1: the place check reads paths as git reads them.**
- A `.git` file and a commondir lose only their line ending (`\r`, `\n`), never a space or tab, as git's read_gitfile does. `gitdir:` must be followed by exactly one space and a path.
- Every path the check follows (the `.git` folder, a gitdir, a commondir, each `-C`, a `--git-dir`) goes through `gitPath`: `fs.promises.realpath` of the path joined as written, so a `..` after a link climbs out of the link's target as git's chdir does. If realpath fails, or any part ends in a space, tab or dot (Windows drops those and opens another folder), the place is null and nothing is cached. An empty `-C` is skipped, as git skips it.
- Tests: gitCommand.test.ts covers CRLF, trailing space, tab, dot, a doubled leading space, a space mid-path and commondir `. ` (each 3 scans, never kept), plus empty, missing and trailing-space `-C` and dotted or missing `--git-dir`. A POSIX-only case covers `gitdir: lnk/../../.git` and `-C sub/lnk2/../..`.
- Harness (gitSafetyHarness.test.ts): `ws` (the real git dir is `proj/.git ` and sub's gitfile says `gitdir: ../.git `) and `ln` (`gitdir: lnk/../../.git` through a link). In each, the warm scan in the project and then quiet status and diff in sub fire nothing, while plain git in sub fires the planted filter. Both return early on Windows, which cannot make those folders.

**R2-M1: filesystem boundary.** The upward look records the start folder's `stat.dev` and returns null (no cache) at the first folder above on another device. Test: a stat spy that moves `src/deep` to another device gives 3 scans, and 1 after restore.

**R2-M2: only the scan makes a scan.**
- `runFilterScan(args, isWindows, run)` in gitSafety.ts is the only function that registers and brands a FilterScan. It hands the runner `filterScanArgs(args, isWindows)` and parses the answer. `filterOverrides` is now a plain parser returning a frozen list that guardGitArgs refuses.
- `repoFilterOverrides` calls `runFilterScan` with an `execOffThread` runner.
- gitSafetyGuard.test.ts: `filterOverrides(...)` no longer counts as a scan, and `repoFilterOverrides` is the only scan builder. `runFilterScan` named anywhere outside gitSafety.ts, or outside gitCommand.ts's repoFilterOverrides, is a finding, as is a `repoFilterOverrides` declared elsewhere. The real source must have repoFilterOverrides calling runFilterScan. The runner's own parameter counts as built args, and it still needs guardGitEnv.

**R2-M3: scans count against the poll budget.**
- `SubmoduleDeps.git` takes a third `start` callback. The walk passes `budget.extra` (one `take()`), and guardedGit hands it to repoFilterOverrides. On a cache miss it is asked before the scan starts, and past the budget nothing starts and `PollBudgetSpent` is thrown.
- A listing stopped that way is unknown (the parent shows modified), and a status stopped that way marks its top submodule modified.
- Tests: the planted 8×3 tree on disk now counts scans too (at most 66 starts in all, at most 62 inside submodules). The mocked tree with scans: an 8×3 tree is all modified within 64 starts, and a 2×3 tree is clean in exactly 42.

**The false "Not a git repository" dot.**
- `git:change-counts` (index.ts) returns null only when the error message or stderr says "not a git repository". A timeout or any other failure comes back as `{ success: false }`.
- gitCountsCache passes on answers only. A failed or rejected poll notifies no one and keeps the last answer, and a late joiner gets the last answer, or nothing before one.
- TerminalGitDot starts at `undefined` (also after a cwd change), which renders the same dim glyph with `data-repo="unknown"`, `aria-hidden` and no label or title. Only a null answer shows "Not a git repository". No new wording.
- Tests: mainIpcGit (capital-N message is null; a timeout and an unreadable index are failures), gitCountsCache (a real non-repo, a failure before and after an answer, a rejection), TerminalGitDot (pending, null, failure, rejection, live then failed tick, no bridge).

### Tests and gates (round 3)
- Tests first: before the source changes, 6 files and 9 tests failed for the expected reasons (runFilterScan missing, 128 submodule starts against ≤ 64, the cache and dot cases).
- After: tsc clean (node, web, test); eslint 0 errors on every changed file. Git suites, harness, cache and dot: 425 tests, all passing. mainIpcGit (92), mainProcess (245) and cov-main-index (188) each pass run alone. endpointActivityGuard, mainThreadScan and installerNsh pass. Full run with coverage: 98.87 / 98.00 / 98.48 / 99.26 (stmts / branches / funcs / lines), above 96 / 95 / 96 / 97. Under that full parallel load, 10 tests in 5 unrelated files (PTY account switch, codeIngest, disconnect-agents, worldGitHttps, writeScheduler) failed; all 5 files pass run alone.
- CI, first push (b44d7718, run 45269199376): unit (ubuntu) failed one of the new POSIX-only tests, the `-C` through a link. The cause was the test, not the code: `path.join(sub, 'lnk2', '..', '..')` folds the `..` by the name before git sees it, so the `-C` named the repository already kept, and the result was 0 new scans. The planted 8×3 test passed on that run. Fix (75a8387c): the test hands the path as written, `${sub}/lnk2/../..`, and the assertion is unchanged. On 75a8387c (run 45276358203), unit (ubuntu), every e2e-windows shard and installer-update are green. unit (macos) and e2e-lumopolis-macos were cancelled when 9dc50530 was pushed.
- The harness cases `ws` and `ln` and the link case run on ubuntu and macOS only.

### Concerns (round 3)
1. **A localized git says "not a git repository" in another language.** With a non-English LANG, a real non-repository shows the unknown dot rather than "Not a git repository". That is less informative, but never a false claim.
2. **The new link, trailing-space and symlink cases are POSIX-only.** Windows cannot make those folders, so those tests pass trivially there. Verified on CI (ubuntu).
3. **A path with a part ending in a dot, space or tab is never kept**, on every OS, even where git would open it. Such repositories are scanned on every read: one extra git start per read, never a wrong key.
4. **Mount detection uses `stat.dev`.** git stops at a filesystem change too, but a bind mount on the same device is not seen as one. That case keeps the round 2 behaviour.

## Fix round 3, part 2: C1, I7 (codex-review-wpa-wps.md) and S5 (codex-review-security.md)

### C1: an inherited GIT_CONFIG hides the repository's filter from the scan (real)
- Verified with git 2.56.1.windows.1. With GIT_CONFIG=<other file> in the environment, `git config --get-regexp ^filter\.` (the filter scan) reads only that file, while `git status` still reads the repository's own config and runs its filter. The scan finds nothing and the read runs the planted program.
- GIT_CONFIG_GLOBAL and GIT_CONFIG_COUNT/KEY/VALUE do not desync: `git config` and `status` honour them alike. C1 itself needed only GIT_CONFIG, the command-line config and the repository-moving variables. S5 below adds the rest.
- Fix: `ProcOptions.dropEnv` (procHost.ts) leaves named variables out before addEnv; `guardGitDropEnv(args)` (gitSafety.ts) gives the read list for a read and [] for a write. guardedGit, the scan runner and worldRuns' CI git pass it. gitSafetyGuard.test.ts requires `dropEnv: guardGitDropEnv(` beside `addEnv: guardGitEnv(`.
- Test: harness describe "an inherited git environment" plants GIT_CONFIG (and GIT_DIR) and shows the guarded status runs nothing, while plain git in the same environment fires the marker.

### I7: display-path assertions only checked "did not throw" (real)
- `settle()` and an Outcome type. expectDisplayPaths now asserts success and representative output where the fixture supports the command (status `## main`, a log line with a sha, git-path ending in hooks, the CI lookup's entries, the code map listing a.txt), and the specific error where a refusal is expected: `--textconv` and `describe --dirty` refused by UnsafeReadError, a no-upstream log, partial clones ("lazy fetching disabled … unable to read <sha>" and the per-command variants), the submodule gitlink ("unsupported file type", "Unable to hash").
- The CI lookup case needed a GitHub remote on the fixture (worldRuns reads only GitHub) and, under load, a 30 s git timeout in the harness's exec wrapper; its git errors are now collected and asserted empty.

### S5: Lumopolis clone/update inherit GIT_SSH_COMMAND, GIT_CONFIG_GLOBAL, GIT_TEMPLATE_DIR, GIT_TRACE* (real)
- Verified in code: gitLogin.ts `inheritedEnv` dropped only the repository-moving and askpass names; traces were dropped only for a token run (`withoutTrace`); `hasLoginHelper` (`git config --list -z`) used the same environment, so GIT_CONFIG also desynced it.
- Fix: one shared list and helper in gitSafety.ts: `INHERITED_GIT_DROP` (GIT_CONFIG, GIT_CONFIG_PARAMETERS, GIT_CONFIG_COUNT, GIT_CONFIG_KEY_*, GIT_CONFIG_VALUE_*, GIT_CONFIG_GLOBAL, GIT_CONFIG_SYSTEM, GIT_DIR, GIT_WORK_TREE, GIT_COMMON_DIR, GIT_INDEX_FILE, GIT_OBJECT_DIRECTORY, GIT_ALTERNATE_OBJECT_DIRECTORIES, GIT_NAMESPACE, GIT_SSH_COMMAND, GIT_SSH, GIT_PROXY_COMMAND, GIT_TEMPLATE_DIR, GIT_TRACE*, GIT_CURL_VERBOSE) and `withoutEnv(env, drop)` (upper-case names, `*` prefix, unset values dropped, new object). guardGitDropEnv returns it for reads; procHost uses withoutEnv; gitLogin `DROPPED_ENV = [...INHERITED_GIT_DROP, askpass names]` and `inheritedEnv = withoutEnv(src, DROPPED_ENV)`. `withoutTrace` is gone (every run now starts trace-free). GIT_CONFIG_NOSYSTEM stays.
- Writes (MUTATING_SUBCOMMANDS) still get [] and keep the inherited environment, as in C1.
- Machine login: the run's own login settings (configEnv(loginConfig(run)), loginEnv) are still added after the strip, and git still finds the person's helper in ~/.gitconfig or the system config, where it looks without GIT_CONFIG_GLOBAL. worldGitHttps "machine interactive opens it through the helper" and "a background machine update never prompts" pass with the fake helper in a temporary home's ~/.gitconfig.
- Tests (each new real-git case red with the S5 names taken out of the list, green with them): gitSafety.test (shared list, withoutEnv), worldGitLogin (inheritedEnv drops the S5 set; DROPPED_ENV ⊇ INHERITED_GIT_DROP; the helper check's env), worldGitSourceExec (no step of a clone or update, version check included, in none/machine/token mode, inherits the S5 set; HOME and GIT_CONFIG_NOSYSTEM kept), harness (a planted GIT_CONFIG_GLOBAL filter and a GIT_TRACE file reach no guarded read; plain git fires both), worldGitHttps (a real machine-login clone with planted GIT_TEMPLATE_DIR, GIT_TRACE, GIT_CONFIG and GIT_SSH_COMMAND succeeds, copies no template and writes no trace; plain `git init` with the same env does both).
- Test isolation moved from GIT_CONFIG_GLOBAL to a temporary home: the harness, worldGitHttps and worldGitSource set HOME and XDG_CONFIG_HOME with the config at <home>/.gitconfig. The two e2e specs (lumopolis-private-repos, world-responsive) put it at $XDG_CONFIG_HOME/git/config and set HOME only on Windows, so the macOS app keeps its real HOME (keychain); GIT_CONFIG_NOSYSTEM=1 stays everywhere, so GCM never runs.

### Concerns (part 2)
1. A person whose login helper, lfs filter or safe.directory lives only in a file named by GIT_CONFIG_GLOBAL loses it on display reads and Lumopolis clones; hasLoginHelper agrees, so the UI offers a token instead of a sign-in.
2. GIT_SSH and GIT_PROXY_COMMAND are dropped beyond the brief's list (same class as GIT_SSH_COMMAND). GIT_EXEC_PATH is not dropped.
3. The review suggested an allowlist; this is a denylist of git's documented variables. A future git variable is inherited until it is added to the list.
4. On macOS/Linux the e2e specs no longer hide the runner's own ~/.gitconfig from the app's Lumopolis git (they hid it through GIT_CONFIG_GLOBAL before). GitHub's runners have no helper there; the system config is still off.

## CI: macOS gitSafetyHarness

- **What failed.**
  - Run 45292893048: the link case (`lnk/../../.git`).
  - Run 45313269236 (52ce40e2) and run 45314991789 (cead8d2b): the trailing-space case (`../.git `).
  - In every run, the first error was `ENOENT ... <dest>/objects` with syscall cp, thrown by `fs.cpSync(src/.git, dest, {recursive:true})` in `attackerGitDir`. That is the first folder inside a freshly made destination.
- **The cause is the test, not the product.** The first try's error came from Node's native recursive copy. It hit a different case in different runs on the same Node, 22.23.5, and APFS holds names that end in a space. So neither the link nor the trailing space is the cause.
- **Why the retries failed too.** The second and third tries failed for a separate reason. Each retry's `newRepo('ws-proj')` found the first try's leftover `.git ` folder and ran `git add -A` on it. git refuses any path that folds to `.git` (core.protectNTFS, on by default on every platform since 2.24, and protectHFS on macOS), so the retry died with "invalid path '.git /config'". That hid the first error.
- **Fix (tests/electron/gitSafetyHarness.test.ts only):**
  - `copyTree`, a plain recursive copy (mkdirSync, readdirSync and copyFileSync, parents made), replaces both `cpSync` uses: `attackerGitDir` and the committed-git-folder case. The fixture never goes through git's index, as before.
  - `newRepo` removes its folder before making it, so a retried case starts clean and shows its own first error.
  - The trailing-space case now probes the file system instead of naming a platform. `holdsTrailingSpace` makes `probe ` with a file in it and checks that the name comes back exactly. If it doesn't, the case calls `ctx.skip('this file system cannot hold a folder name ending in a space')` rather than returning early and counting as a pass.
- **Two capability probes in the trailing-space case, no platform name.**
  - `holdsTrailingSpace` makes `probe ` with a file in it and checks the name comes back exactly.
  - After the fixture is built, `git rev-parse --absolute-git-dir` in `sub` must name `/.git `. rev-parse runs no filter, so the probe fires nothing, and that is asserted.
  - When either probe fails, the case calls `ctx.skip(<reason>)` instead of returning early and counting as a pass.
- **Which platforms the case covers.**
  - It runs on Linux and macOS. Both file systems hold the name and git opens it, as the ubuntu runs and macOS run 45292893048 showed: ws-clean fired there.
  - On Windows it is skipped, now by the git probe. NTFS does hold `.git ` (Node writes through `\\?\` paths), but git drops the trailing space and opens `.git`. My local Windows run showed exactly that: the first version of the fix had only the file-system probe, and the case failed because the plain git fired nothing.
  - Before this change Windows returned early and was reported as a pass. Now it is reported as a skip.
- **What I checked, given I can't run macOS here.**
  - The macOS logs of all three runs: same Node, same syscall, different case each time.
  - That both uses of `cpSync` in the file are gone.
  - That the copy needs no folder that git or the test makes later.
  - That the file holds no duplicate `newRepo` names, so the up-front `rmSync` removes only that case's own folder.
  - That the probe cleans up after itself, including Windows's `probe`.
  - The file ran on Windows (local, under load from other agents):
  - The full file had 30 passed and 3 failed. One failure was the trailing-space case, from before the git probe was added. The other two were the submodule cases, which took 150 to 185 s with empty git output.
  - Run alone, the two submodule cases pass (3/3 with "submodule"). The "own setup keeps working" group gives 8 passed and 1 skipped: the trailing-space case, skipped by the git probe.
  - Committed as 93bff27d.

## F-R1: a cancelled update no longer deletes the saved checkout (src/main/world/gitSource.ts)

- **(a)** The cancel branch removes `work` only on a first clone, where it is the temp folder. An update (`work === root`) returns CANCELLED_MESSAGE and keeps the checkout and its `lumopolis-complete` marker. The timeout branch keeps its `!updating || failedStep > 0` rule, and the size cap still removes an update that grew too big.
- **(b)** The update's `reset --hard FETCH_HEAD` runs on its own `capCtl` signal. Only the size poll aborts it, and its `timeout: left` still enforces the one deadline. A cancel during the reset lets git finish writing the tree, then the run answers Cancelled. The loop also checks `ctl.signal.aborted` before each step, so a cancel between the fetch and the reset never starts the reset, and nothing more starts after a cancel at any point. The rev-parse and fetch still stop at once on a cancel; neither touches the work tree.
- **(c)** Before an update reads HEAD and fetches, it removes `.git/shallow.lock` and `.git/index.lock`. This is async: `deps.removeLock`, by default `fsp.rm(p, {force:true})`, with failures ignored so git reports a lock it couldn't clear in its own words. It is safe because runClone runs one job per hash at a time. A first clone never touches them.
- **(d)**
  - After the first clone's rename, a late cancel removes `root` and answers Cancelled instead of ok, so `world:clone` can't add it to Recents.
  - After the update's final HEAD read, a late cancel answers Cancelled and keeps the checkout.
- **(e) Tests (tests/electron/worldGitSource.test.ts),** new describe "cancelling an update of a saved clone keeps the clone":
  - cancel during the HEAD read before the fetch (no fetch runs);
  - during the fetch (no reset);
  - between the fetch and the reset;
  - during the reset (its signal is not aborted, it runs once);
  - after the last step;
  - the cap still stops a reset and the deadline still bounds it;
  - the stale-lock clear (order: both locks, then fetch, then reset; a lock that can't be removed is ignored; a first clone clears none);
  - a first clone cancelled after its rename.

  Each update case asserts that `rm` was never called, so root and its marker are kept.

  In "cloneRepo with the real fs defaults", a real-disk case covers the full sequence:
  1. cancel an update whose fetch left both locks;
  2. the marker and a work-tree file survive;
  3. the next update finds both locks gone before its fetch and answers `changed: false`.

  Also changed: "a cancel that arrives before git starts" now asserts that no clone command starts at all (before, git was started with an aborted signal).
- **Out of scope, untouched:** the worldHost.ts cancel ack and attempt ids (WP4a, WP-SRC), and CloneDialog.

## F-R11 (gitSource part): host key branch and git's line out of the headline

- `host key verification failed` moved out of AUTH_RE into its own HOST_KEY_RE. Such a failure answers HOST_KEY_MESSAGE with no `needsLogin`, over ssh or https, instead of SSH_AUTH_MESSAGE ("check that your ssh key is added"), which was the wrong remedy.
- Every other failure answers UNREACHABLE_MESSAGE. git's first meaningful line, redacted as before, moves to a new optional `detail` field on the failure result (`CloneResult`), no longer in the headline.
- A token run hides the token in `detail` as well as in `error`, covered by the existing "a token failure hides the token even when git repeats it".
- **Copy, PENDING SIGN-OFF** (both exported from gitSource.ts):
  - HOST_KEY_MESSAGE: "This computer doesn't trust that server's ssh host key yet. Connect to it once with ssh in a terminal, then try again."
  - UNREACHABLE_MESSAGE: "Lumopolis couldn't reach that repository. Check the address and your connection, then try again."
- **Tests:**
  - worldGitSourceExec.test.ts has a new case, "an unknown or changed ssh host key gets its own remedy…". It uses ssh's real BatchMode text for both ssh URL forms, checks that no helper lookup runs, and pins both strings.
  - The six existing "Couldn't reach that repository: …" expectations now assert `{error: UNREACHABLE_MESSAGE, detail: <the same git line>}`.
- **Open (UI, ipc.ts):** `world:clone` and `world:update` forward only `res.error` (`err(res.error)`), so `detail` doesn't reach the renderer yet. Until the UI work adds the Details disclosure, a person sees the fixed headline without git's line. ipc.ts and CloneDialog are UI and WP-SRC files.

## F-R8: deferred, not done in gitSource alone

Returning `needsLogin` on an anonymous https 404 is not cheap to do safely in gitSource by itself, for three reasons:
1. `needsLoginOf` in ipc.ts replaces the message with AUTH_MESSAGE ("needs you to sign in"), so the not-found wording would be lost and every typo would read as a sign-in request. That is exactly what the comment at the `unseen` rule guards against.
2. Background updates run in mode 'none' too (ipc.ts `world:update` → `updateSource`), so a public repository that was deleted or renamed would start showing a sign-in notice on every open.
3. CloneDialog would need the sign-in buttons as secondary.

All three are ipc.ts or CloneDialog work (UI, WP-SRC). Once they can keep the message and tell a soft hint from a sign-in, the gitSource side is a few lines: on `notFound && run.mode === 'none' && host !== null && !auth`, return the not-found copy ("Lumopolis couldn't find that repository. Check the address, or sign in if it's private.", PENDING SIGN-OFF) plus `needsLogin: {host, helper}`. Today an anonymous 404 answers UNREACHABLE_MESSAGE with git's "Repository not found" line in `detail`.
