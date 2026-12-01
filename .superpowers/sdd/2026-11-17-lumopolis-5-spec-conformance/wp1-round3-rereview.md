# WP1 round 3 re-review (737817aa..9effeadd)

Review only. Nothing edited, committed or pushed. No subagents, no e2e.

## 1. Verification run here

| Check | Result |
|---|---|
| repoFileList, worldFolderWalk, worldRootIgnore, codeWatchGuard, codeWatch, codeWatchNewDir, worldHost, codeIngest suites, with coverage on rootIgnore.ts, folderWalk.ts, repoFileList.ts, codeWatch.ts (`PROMPT_COMMAND` and `TERMPOLIS_LIMIT_CHOOSER` unset, Git `cmd` on PATH) | 8 files, 258 tests, all pass. Statements 100%, branches 100% (286/286), functions 100%, lines 100% |
| rootIgnore against real git (`ls-files --others --exclude-standard`, global and system config off), 25 patterns on a 20-file tree, scratch repos in the scratchpad | 22 agree. 3 differ, all from case folding (F1). Every `**` form agrees: leading `**/`, inner `/**/`, trailing `/**`, bare `**`, `**/`, `a/**/`, `**/**`, `a/**/**/b`, `**.log`, `src/**/*.log`, the allowlist `*` / `!*/` / `!a/**`, and `!` after a `**` rule |

## 2. Close-out table

| # | Finding | Status | Evidence |
|---|---|---|---|
| M1 | rootIgnore `dir/**`, allowlists and mid-pattern `**` unlike git | **Fixed** | `rootIgnore.ts:26-51`: one regex per line, built from the `/` parts. A trailing `/**` becomes `/.+` (strictly inside, the folder itself unmatched). An inner `/**/` becomes `(?:/.+)?`. A leading `**/` becomes `(?:.*/)?`. A bare `**` becomes `.*`. Consecutive `**` parts collapse. The parent-excluded rule comes from the walk never entering an ignored folder: `gen/**` plus `!gen/sub/keep.ts` agrees with git, and so does `gen/**` plus `!gen/keep.ts`. The M1 table cases (`*` / `!*/` / `!src/**`, `*.ts` / `!src/**/*.ts`) are in the 11-case git comparison suite, and my own 25-pattern comparison agrees on every non-case pattern. `a/xb` is not matched by `a/**/b`. |
| M2 | Submodule edits dropped by the watcher | **Fixed** | `repoFileList.ts` `collect`: submodules (tracked gitlinks with files under them in the recursed listing) open `found`, so `nested` carries them, also prefixed inside a nested repository. Only gitlinks can match, because a tracked file cannot also be another entry's directory prefix. `codeWatch` keeps `nested`. Tests: repoFileList, codeIngest (real `git submodule add`), worldHost. |
| M3 | Keep list one listing behind | **Fixed** (cost note in F2) | `codeWatch.ts`: `refreshKept()` also runs when a run's promise settles (resolve and reject), so what the re-sweep mapped is kept from the next event. A learned nested repository the list lacks asks for one full re-sweep. Test: the edit right after the run lands is reindexed with no outside edit first. |
| M4 | Worktree check fails open | **Fixed** | `repoFileList.ts` `pointsIntoChain`: reads the entry's `.git` file with no spawn. `gitdir:` is resolved against the entry (win32 or posix rules by platform) and its parent must be `<chain repo>/.git/worktrees`. Both sides go through `pathKey` (slash-normalised, trailing slash trimmed, lower-cased on win32 and darwin). Relative gitdirs and CRLF work. `commonDir` now accepts only one absolute path (`ONE_ABSOLUTE_PATH`), so a git older than 2.31 echoing `--path-format=absolute` gives no answer instead of a key that never matches. Tests: refused rev-parse, old-git two-line output, Windows backslash and case, no gitdir line, unreadable file, a real-git run with every `.git` read failing. |
| M5 | False "nested repositories were cut" note | **Fixed** | `repoFileList.ts` (`collect`, the `ctx.left === 0` branch): the remaining entries get the spawn-free `pointsIntoChain` test first. An own worktree is passed over; only a real repository sets `nestedCapped` and breaks. Test: budget spent exactly, then two worktrees and a plain folder gives `nestedCapped` false and 2 git calls. A remaining empty or fully ignored repository still gives the note; that is deviation 3 in the report, accepted. |
| nit | e2e key check agreed with the app's own `gitFindRoot`; `toContain` passed a double listing | **Fixed** | `e2e/world-scenarios.spec.ts`: `worldKey` asserts `realKey(app top)` equals `realKey(git rev-parse --show-toplevel run in the test)`, and the home check is `toEqual([kind])`. The project path now maps the checked top, as the home does. Not run here (no e2e, per the rules); the report records red-then-green. |

## 3. New findings

No Critical or Important findings.

### Minor

**F1 (Minor, predates this round). rootIgnore patterns are case-sensitive; git on Windows and macOS is not.**
- Where: `src/main/world/rootIgnore.ts:50` (`new RegExp(...)` with no `i` flag); the header at `:4-11` does not mention it.
- Scenario: on this Windows box (`core.ignorecase=true`), a `.gitignore` containing `*.TS` makes git hide `a.ts`, `src/x.ts` and the rest, while the walk lists them. The same goes for `build/` against a `Build` folder. A downloaded folder whose `.gitignore` was written on another OS, such as `Build/` plus `bin/`, would map its build output.
- Why Minor: it errs toward showing, it is outside this round's findings, and the old matcher behaved the same. The round's claim "matches git" holds on case-sensitive systems.
- Fix: add the `i` flag when the platform folds case, or say so in the header.

**F2 (Minor). M3's re-sweep is spent on nested repositories the listing leaves out on purpose.**
- Where: `src/main/codeWatch.ts`, `onLearn` and the `resweepAsked` set.
- Scenario: a project whose `.gitignore` lists `.cache/`, holding 40 clones. git never lists an ignored folder, so none of the 40 can reach `nested`. The first edit inside each clone, one by one over a long session, asks for one full re-sweep per clone: 40 full re-sweeps of a big repository (the report measured 63 to 158 s on the huge fixtures) that map nothing new, and those edits stay dropped. A second case: the watch starts before the first listing has stored its notes, so each nested repository learned early asks once.
- It cannot loop or repeat for one folder. The key goes into `resweepAsked` before the request; `setKeep` never calls `onLearn`; a `rename` that makes the filter forget and relearn the folder is stopped by the set; `keptKeys` stays in step with the last `refreshKept()`; the gate coalesces concurrent requests and honours `minGap` and backoff. The bound is one per distinct folder per watch lifetime.
- Fix, optional: cap how many re-sweeps one watch asks for (3 to 5), or skip folders the listing's ignore rules cover.

**F3 (Minor, nit). The `**` expansions use `.`, which does not match a line terminator.**
- Where: `src/main/world/rootIgnore.ts:47` (`.*`, `(?:.*/)?`, `/.+`). Without the `s` flag, `.` stops at `\n`, `\r`, U+2028 and U+2029. A file whose name holds one of them (legal on Linux and macOS) is not matched by `src/**` or `**/x`, so it is listed although git ignores it.
- Fix: use the `s` flag. Very unlikely in real trees.

### Checked, no defect
- **rootIgnore `**` semantics:** the brief's forms behave as git documents them. A leading `**/` also matches at the root. A trailing `/**` leaves the folder itself unmatched. An inner `/**/` matches zero folders. A bare `**` matches everything. A part that merely contains `**` (`a**b`, `**.log`) acts as a plain `*`. A `!` rule below an ignored folder is out of reach, which agrees with git's parent-excluded rule.
- **M4 path spelling:** a slash and backslash mix, a trailing separator, mixed case on win32 and darwin, and a relative gitdir all compare equal. An 8.3 or linked spelling falls back to git, so it fails safe.
- **M4 residual:** when the root is itself a linked worktree its `.git` is a file, so `<root>/.git/worktrees` does not exist and a sibling worktree is told only by git (`commonDir`). That path is covered, and fails open only if git fails too. Not graded.

## 4. Verdict

**Approved.** M1 to M5 and the e2e nit are closed. No Critical or Important findings.

Counts: **Critical 0, Important 0, Minor 3** (F1 case folding, predating the round; F2 re-sweep count; F3 line terminators in `.`).
