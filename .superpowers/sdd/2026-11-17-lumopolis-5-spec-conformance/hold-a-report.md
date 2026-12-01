# HOLD-A report

- Branch `t37/hold` (worktree `C:\Users\DavidEngelhart\repos\termpolis-hold`), cut from origin/main d344b8c4.
- Pushed to `origin batch/hold` at **c1b6b14d46e69101215d2904097cc2c2fbf0207c**.
- Commits, oldest first:

| sha | item |
|---|---|
| 1e75aa1a | #28, #44, #73 (pins, unref guard): integration file writes |
| 6ff0ccb1 | #73 N4: no copy of the zsh folder in the environment |
| a16e429c | #73: Windows PowerShell and cmd spawn tests with a space, an apostrophe and a non-ASCII letter |
| 685daa33 | #45: fish integration calls builtins through `builtin` |
| a7090cfc | #1: Commit Shield hook starts git by its full path |
| 3a1d5748 | #36: Commit Shield writes hooks only inside the repository (WPS M7) |
| ada97070 | #94: git safety guard for the read forms of whole-command writes (WPS M5) |
| c1b6b14d | #2: Second Opinion and `termpolis exec` run isolated (SEC-1) |

- Not done: N5 (stopped) and #29 (report only, as briefed). Details are under each item.
- Red-before logs are in the session scratchpad: `C:\Users\DAVIDE~1\AppData\Local\Temp\claude\6c3e0b63df8cb4f2\5663e9f3-fe4d-4958-a362-074cfee33d6f\scratchpad\` (red28, red44, redN4, winspawn1, mut-*, red45, red1, red36b, red94, red2a, red2b).

## Items

### #28: integration file writes (1e75aa1a)

| fix | test | red before | file:line |
|---|---|---|---|
| A rewrite that fails part way drops the record, async and sync, so the next spawn writes the set again | "a rewrite that fails part way drops the record, and the next spawn writes the set again, whole" (async + sync) | red28: 10 failed / 58 passed (68) | terminalSpawnPrep.ts:325, terminalManager.ts:703 |
| The record is checked by size as well as presence (one stat per file, as access was) | "a recorded file found cut short since (not the size written) is written again…" (async + sync) | same run | terminalSpawnPrep.ts:306, terminalManager.ts:687-691 |
| A file found cut short, or one a failed direct write left and could not remove (`notWhole`), is never kept by a refused rename | "a half file that cannot be removed either (the scanner holds it) is never kept…" (async + sync) | same run | terminalSpawnPrep.ts:105-134, terminalManager.ts:649-660 |
| A direct write cut short on a fresh install removes what it wrote | "a direct write cut short (ENOSPC / EIO) on a fresh install leaves no half file behind…" (async + sync, 4 tests) | same run | terminalSpawnPrep.ts:126-133, terminalManager.ts:652-659 |

The main-thread allowlist moved by one site, for the `statSync` in the sync fallback; mainThreadScan was red at 2 failed until the allowlist was updated.

### #44: hold cap (1e75aa1a)

| fix | test | red before | file:line |
|---|---|---|---|
| The spawn whose own prepare holds the lock has its own cap, `INTEGRATION_HOLD_MS` = 15 s. Past it, that terminal opens without integration, the lock stays held until the write settles, and later spawns answer null at once | "a prepare whose own write never settles answers null after INTEGRATION_HOLD_MS…", "a job that settles in time clears its hold cap…", "a job that rejects after its hold cap answered null leaves nothing unhandled…" | red44: 7 failed / 4 passed | terminalSpawnPrep.ts:190, :215 |

### #73: pins, unref guard, N4, Windows space test

| fix | test | red before | file:line |
|---|---|---|---|
| Both timers use `unref?.()`, so a host whose setTimeout answers a number no longer rejects the spawn | "works where setTimeout answers a plain number with no unref" | red44 (in the 7) | terminalSpawnPrep.ts:216, :232 |
| Pins: a waiter that gave up never runs its job, and the stall is cleared by the next turn | two pin tests | Proven by mutation: removing `queue.stalled = false` and the gave-up guard each fail their pin (mut-stall: 1 failed each) | terminalSpawnPrep.ts (queue) |
| **N4** (6ff0ccb1): `TERMPOLIS_ZSH_DIR` is gone. `.zshenv` finds its own folder with `${${(%):-%x}:h}`, with print_eight_bit on for that one line only | "zsh: ZDOTDIR points at Termpolis's folder…", ".zshenv: remembers Termpolis's folder…", plus a LANG=C spawn case with a ß folder | redN4: 2 failed / 44 passed; the print_eight_bit pin went red alone (1 failed / 45 passed) | shellIntegration.ts:195-205 |
| Windows PowerShell and cmd start for real from a data folder with a space, and from one with an apostrophe and é (a16e429c) | new shellIntegrationSpawn.win.test.ts (4 tests, win32 only) | Proven by mutation: an unquoted PowerShell path fails both PowerShell cases; an undoubled apostrophe fails the O'Neil case; an unquoted macro path fails both cmd cases | tests/electron/shellIntegrationSpawn.win.test.ts |

- N4 was checked in WSL zsh 5.9: 32 of 32 runs (LANG unset, C.UTF-8, C, POSIX × 4 folders × with or without the person's own ZDOTDIR) ran the person's four files in order, defined lumopolis and left nothing of Termpolis's set.
- **N5: stopped.** See Rulings.

### #45: fish `builtin` (685daa33)

| fix | test | red before | file:line |
|---|---|---|---|
| `set`, `functions`, `test`, `contains`, `string` and `return` go through `builtin` | "calls every builtin through `builtin`…" (a unit scan: 15 hits before the fix) plus the two existing fish-file tests; the real fish spawn test's config.fish shadows `contains` and `functions` | red45: 3 failed | shellIntegration.ts:243-254 and on |
| `detectShellKind` takes the last path part by index; a path that ends in a separator answers unknown | new test | (a branch-coverage change, no behaviour change) | shellIntegration.ts |

Checked in WSL fish 3.7.0 under four data folders: before the fix both shadows ran on every load and on every lumopolis call; after it, neither ran.

### #29: report only

- A system `/etc/zsh/zshenv` that sets ZDOTDIR runs before any Termpolis file, and zsh has no hook that runs earlier, so the integration can't survive it.
- The "or type lumopolis" hint is `LUMOPOLIS_HINT` in components/World/LumopolisSidebarEntry.tsx:9, which is out of scope, and it applies to every shell.
- Proposed design, for David to decide (it needs wording sign-off):
  - Main notices that a terminal's integration never reported in.
  - The renderer then drops "or type lumopolis" for that terminal.

### #1: Commit Shield hook starts git by its full path (a7090cfc)

| fix | test | red before | file:line |
|---|---|---|---|
| `runGit` resolves git through the new `src/mcp-adapter/binPath.cjs`, the synchronous twin of src/main/binPath.ts. No git found, or a git inside the repository, throws, and the hook fails open as it does on any error | gitHookE2E "starts the real git by its full path, never a git planted in the repository behind a relative PATH entry" | red1: against the old hook (copied back from HEAD, then restored): 1 failed | termpolis-githook.cjs:97-101, binPath.cjs:26-98 |
| The two copies stay in step | new binPathCjsSync.test.ts: both copies run on the same PATH shapes, folders and platforms | (a drift guard) | tests/electron/binPathCjsSync.test.ts |

Measured on Node 24, Windows: a planted git.exe in the cwd does not run, but a relative PATH entry (`tools;…`) runs `tools\git.exe`.

### #36: Commit Shield writes hooks only inside the repository (3a1d5748)

| fix | test | red before | file:line |
|---|---|---|---|
| The installer writes only into the repository's git common dir or its working tree, compared after following links, and ignoring case on Windows and macOS. Outside both, it writes only when core.hooksPath comes from global or system config and the repository sets none | gitHooks.test.ts (hooksPathScopes, shieldMayWriteHooks), mainIpcGit "refuses to install where the repository's own core.hooksPath points outside it, and writes nothing" | red36b: 2 failed / 7 passed | gitHooks.ts:223-297, index.ts:2168 |
| Uninstall leaves such a folder untouched and still drops the repository from the list | mainIpcGit "uninstall leaves a hooks folder outside the repository alone…" | same run | index.ts (uninstall handler) |

mainIndexBranchesA's POSIX case went red on a Windows host because the path module came from the host. The fix is a required `path: PathApi` parameter.

### #94: guard for the read forms of whole-command writes (ada97070)

| fix | test | red before | file:line |
|---|---|---|---|
| The guard reports any literal stash, tag, worktree or submodule command unless its form is listed in `WRITES_WITH_READ_FORMS` with a reason. The list is empty: no caller in src/main uses one today | a self-check that the detector catches the read forms, reads one out of a source, passes a placed form and leaves the other writes alone | red94: a temporary red copy of the test file, deleted after: 1 failed / 16 passed | tests/electron/gitSafetyGuard.test.ts:280-288 |

### #2: Second Opinion and `termpolis exec` run isolated (SEC-1, c1b6b14d)

| fix | test | red before | file:line |
|---|---|---|---|
| Every review goes through `prepareIsolatedLaunch` before it starts. A review whose isolation can't be set up or proved does not start: it shows `REVIEW_ISOLATION_FAILED` and logs the reason | secondOpinion.test "runSecondOpinion: every review is isolated before it starts (SEC-1)" (13 tests) | red2a: 23 failed / 141 passed (164), across secondOpinion + headlessExec | secondOpinion.ts:334-381 |
| Exact argv: codex `exec --sandbox read-only --skip-git-repo-check [-m m] <every server off> <CODEX_ISOLATE_MCP_ARGS> -c features.apps=false <prompt>`; claude `…plan… --setting-sources user -p <prompt>`; agy `--mode plan --print-timeout 90s [--model m] -p <prompt>`, with HOME and USERPROFILE set to its run home | the codex, codex + model, claude and agy argv tests; reviewCommand placement tests | same run | secondOpinion.ts:319-324 |
| agy drops `--disable-slash-commands`, which made agy ignore `--mode plan` | agyReadOnlyArgs, plus two gemini secondOpinionCommand tests | same run | secondOpinion.ts:128-131, :163 |
| The MCP list check is spawned through the review's own deliver, with no cwd (the app's folder, as the review is) | "isolates in the app's own folder with no extra environment, and its check is spawned as the review is" | same run | secondOpinion.ts:344-354 |
| A CLI that isn't installed answers in its own words (cleaned stderr) | missing-CLI tests (Windows "is not recognized", spawn ENOENT) | same run | secondOpinion.ts:349-352, :360 |
| Dispose runs once on success, on a non-zero exit and on a throw, and only after the review settles | dispose tests | same run | secondOpinion.ts:378-380 |
| The IPC handler passes `prepareIsolatedLaunch` | cov-main-index "isolates every review with prepareIsolatedLaunch before it starts (SEC-1)" | red2b: 4 failed / 186 passed (190) | index.ts:288, :4264 |
| A `termpolis exec` / `agent_exec` read-only run is isolated (`isolated` + `isolationReason`). A write run is unchanged | headlessExec verb tests; cov-main-index agentExec tests | red2a (6 in headlessExec), red2b (3) | headlessExec.ts:160 |
| An exec run that can't be isolated answers `EXEC_ISOLATION_FAILED` plus the reason, and still logs it | headlessExec "tells a caller that reads the error itself why the run did not start…" | red2a | headlessExec.ts:78, :450-456 |
| `isMissingCli` moves to secondOpinion.ts; headlessExec re-exports it for world/askRunner.ts | secondOpinion.test "isMissingCli" | The export was absent at ada97070 (`git show HEAD:src/main/secondOpinion.ts | grep -c isMissingCli` = 0), so the import fails | secondOpinion.ts:308, headlessExec.ts:74 |

secondOpinionDeliver.test.ts was only adapted to the new signature (an `isolate` argument, and a wait for the spawn after the isolation's await). It has no new assertion, so it has no red-before.

## Rulings

- **#28 size check, not content check.** What: a recorded integration file counts as present only at the size written. Why: one stat per file, the same cost as the old access call, on every spawn; a content check would read every file each time. Cost if wrong: a same-size corruption is kept until the next app start.
- **#44 hold cap of 15 s.** What: the holder's own spawn gives up at 15 s, and later spawns answer null at once until the write settles. Why: a spawn never waits on a stuck disk, and the lock is never released under a live write. Cost if wrong: on a very slow disk a terminal opens without integration once, and the next one gets it.
- **#73 pins proven by mutation**, since they guard an absence (a job that must not run, a flag that must clear).
- **N4: zsh finds its own folder (`%x`), with print_eight_bit for that line only.** Why: `$ZDOTDIR` loses a byte in zsh's meta range (ß, č, П), and prompt expansion escapes such bytes under a non-UTF-8 locale. Cost if wrong: a person who sets print_eight_bit in their system zshenv gets it back as it was, which the guard already handles.
- **N5: stopped.** What: the repeat notice `askedAgain` ("lumopolis: {folder} was asked for a moment ago. Open shows it again.", src/main/world/lumopolisOpen.ts:37) is unchanged. Why: telling whether the pane already shows that folder needs the components/World pane state (out of scope), and rewording it needs sign-off. Cost if wrong: a slightly misleading notice in 2.0. Options for David:
  - (a) no notice when the pane already shows that folder;
  - (b) the wording "lumopolis: {folder} was asked for a moment ago. Open brings it to the front."
- **#29: report only.** See the item above.
- **#1: a synchronous twin, binPath.cjs, plus a drift test.** Why: the shipped .cjs hook can't load the bundled TypeScript, and secretRulesSync is the established pattern. Cost if wrong: the two copies drift, which the drift test catches.
- **#36: global or system core.hooksPath is allowed outside the repository** when the repository sets none of its own. Why: a strict clamp would break people whose own global hooksPath is set. Cost if wrong: an attacker who controls global or system config already controls the machine.
- **#36: uninstall from an outside folder skips the write but drops the list entry.** Why: the entry is never stranded, and no outside file is touched. Cost if wrong: an install made outside before this fix stays until the person removes it by hand.
- **#36: status and list are not clamped.** They only read.
- **#36: fail secure.** If the scopes can't be read (git older than 2.26, or an error), the install is refused.
- **#94: the list of placed read forms is empty.** No caller uses one today, so any future one must be placed on purpose, with its reason.
- **#2: plan mode over `--disable-slash-commands` for agy.** Why: with both flags, agy ignores plan mode; the review prompt opens with Termpolis's fixed text, so scraped text never starts it; and the run home's deny rules hold in any mode. Cost if wrong: slash expansion mid-prompt, which the deny rules still bound.
- **#2: fail closed when isolation can't be set up or proved**, for both exec and Second Opinion (the AGT ruling). Cost if wrong: an unusual codex config (an inline table, a url entry) blocks the run until it is fixed.
- **#2: Second Opinion isolates in the app's folder**, where deliver runs the review. The check gets no cwd either, because Windows searches the cwd before PATH and a different cwd would mean a different binary.
- **#2: an exec failure carries the reason** (`isolationReason`), because its callers (CLI, CI scripts, agents) read the error themselves. Lumopolis keeps its fixed sentence.
- **#2: a missing CLI during the check answers in the agent's own words**, as exec does.

## Concerns

- `notWhole` is in memory only. A half file a scanner still holds when the app quits is found by the size check on the next start, so the gap is only within the first spawn after a restart, and only if the size happens to match.
- When /etc/zshenv overrides ZDOTDIR, `TERMPOLIS_USER_ZDOTDIR` and the `TERMPOLIS_SHELL_INTEGRATION` marker stay in that terminal's environment (#29 territory).
- The LANG=C zsh spawn case and the fish shadow spawn case run only on POSIX CI. shellIntegrationSpawn skips all 8 on this Windows laptop. Both were proven in WSL.
- shellIntegrationSpawn.win.test.ts runs only on Windows.
- Linked jobs (index.ts:5893) still call runHeadless without `isolated`. Termpolis's own MCP server is cut off for them, but the person's other codex MCP servers stay live. This is out of scope here and worth its own item.
- index.ts's Commit Shield handlers still use sync fs. This is pre-existing and allowlisted.
- headlessExec.ts:316 has one uncovered branch (`--sandbox` followed by something other than `read-only`). The line is unchanged and unreachable from secondOpinionCommand.
- Retracted: the earlier note that the gitCommand.ts comment was inaccurate (M8). Read again at :44-48, it already says a relative or empty PATH entry would look in the folder. No change is needed.

## Changes by file

| file | items |
|---|---|
| src/main/terminalSpawnPrep.ts | #28, #44, #73 (pins, unref) |
| src/main/terminalManager.ts | #28 (sync fallback) |
| src/main/shellIntegration.ts | #73 N4, #45 |
| src/main/gitHooks.ts | #36 |
| src/main/index.ts | #36 (install and uninstall), #2 (Second Opinion handler, import) |
| src/main/secondOpinion.ts | #2 |
| src/main/headlessExec.ts | #2 |
| src/mcp-adapter/binPath.cjs (new) | #1 |
| src/mcp-adapter/termpolis-githook.cjs | #1 |
| tests/electron/main-thread-allowlist.json | #28 (one statSync site) |
| tests/electron/terminalSpawnPrep.test.ts | #28, #44, #73 |
| tests/electron/shellIntegration.test.ts, shellIntegrationSpawn.test.ts | N4, #45 |
| tests/electron/shellIntegrationSpawn.win.test.ts (new) | #73 |
| tests/electron/binPathCjsSync.test.ts (new), gitHookE2E.test.ts, gitHookScanner.test.ts | #1 |
| tests/electron/gitHooks.test.ts, mainIpcGit.test.ts | #36 |
| tests/electron/gitSafetyGuard.test.ts | #94 |
| tests/electron/secondOpinion.test.ts, secondOpinionDeliver.test.ts, headlessExec.test.ts, cov-main-index.test.ts | #2 |

## Tests

All suites were run with `./node_modules/.bin/vitest run <file>` from the worktree, after `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER; export PATH="/c/Program Files/Git/cmd:$PATH"`. main* and cov-main-index ran alone.

| suite | result at c1b6b14d |
|---|---|
| secondOpinion + headlessExec + secondOpinionDeliver | 215 passed |
| cov-main-index (alone) | 190 passed |
| mainIndexBranchesB (alone) | 26 passed |
| mainSecondOpinionStop (alone) | 12 passed |
| mainIpcMemory (alone) | 374 passed |
| mainIpcGit (alone) | 95 passed |
| readOnlyIsolation + worldAgentProfile + worldAskRunner(+Cancel, Cited) + worldDesigner + worldLabel(+Context) | 388 passed |
| askCancel.process, cliFlagProbe, ingestDelegated, linked* (4), secondOpinionDeliver.process, headlessPrompt, worldGatewayTransport, modelCatalog, renderer secondOpinion | 421 passed |
| conductorLaunch.win | 18 passed |
| secondOpinionSpawnPlan.win | 9 passed |
| endpointActivityGuard | 8 passed |
| mainThreadScan | 23 passed |
| mainThreadHotPaths | 18 passed |
| gitSafetyGuard | 17 passed |
| gitHooks | 47 passed |
| gitHookE2E | 9 passed |
| gitHookScanner | 61 passed |
| shellIntegration | 48 passed |
| shellIntegrationSpawn | 8 skipped (POSIX only) |
| shellIntegrationSpawn.win | 4 passed |
| terminalSpawnPrep | 74 passed |
| terminalSpawnPrepSweepCatch | 1 passed |
| earlier, at 3a1d5748: mainIndexBranchesA, mainIpcSecurity, security | 31, 105, 173 passed |

Other checks:

- `npm run -s typecheck:node`, `typecheck:web` and `typecheck:test` are clean.
- eslint on every changed file: 0 errors. The warnings are pre-existing (`any` and unused vars in index.ts), and none is on a changed line.

**Coverage of changed files.** One run of the 15 covering suites, with `--coverage.include` set to each module:

| file | lines | functions | branches |
|---|---|---|---|
| terminalSpawnPrep.ts | 127/127 | 36/36 | 65/65 |
| shellIntegration.ts | 77/77 | 10/10 | 60/60 |
| gitHooks.ts | 89/89 | 29/29 | 54/54 |
| secondOpinion.ts | 73/73 | 20/20 | 91/91 |
| headlessExec.ts | 113/113 | 20/20 | 176/177 (the unchanged :316, see Concerns) |
| terminalManager.ts | every changed line and branch (lines 646-703) covered | | |

- terminalManager.ts's uncovered lines (137, 396-603) are all outside the change; other suites cover the whole file.
- binPath.cjs and termpolis-githook.cjs are outside vitest coverage (the .cjs adapter). They are covered by binPathCjsSync (the drift test) and gitHookE2E (the real disk).
- The global gates are not lowered by any change here.

## e2e soaks

- No e2e spec changed.
- Two specs run the changed shell integration for real, so they were soaked at c1b6b14d with copies [1, 2] on each OS:
  - e2e/world-platform.spec.ts (test 8: lumopolis in bash and zsh, with spaces in the folder);
  - e2e/compaction-reprime.spec.ts (OSC folder reports from PowerShell, bash, zsh and fish).

| OS | run | result |
|---|---|---|
| ubuntu-24.04 | 45695349364 | success: 32 passed (10+10+6+6), 0 failed, 0 flaky, 0 retries |
| windows-latest | 45695353197 | success: 42 passed (12+12+9+9), 0 failed, 0 flaky, 0 retries |
| macos-latest | 45695356530 | success: 32 passed (10+10+6+6), 0 failed, 0 flaky, 0 retries |

## Wording (all PENDING SIGN-OFF)

| string | old → new | reason | where |
|---|---|---|---|
| #36 install refusal | (none) → "This repository's own settings put its git hooks outside it (core.hooksPath), so the Commit Shield was not installed." | The installer now refuses an outside hooks folder that the repository itself set | index.ts:2168, shown by SecuritySettings.tsx |
| #2 `REVIEW_ISOLATION_FAILED` | (none) → "Second Opinion couldn't set up a safe read-only review for this agent. Try again, or pick another agent." | A review whose isolation fails does not start | secondOpinion.ts:314, the Second Opinion panel |
| #2 `EXEC_ISOLATION_FAILED` | (none) → "Termpolis couldn't set up a safe read-only run for this agent, so it did not start:" followed by the reason | An exec read-only run whose isolation fails does not start; its caller reads the error | headlessExec.ts:78, termpolis exec / agent_exec |
| #2 the missing-CLI answer during the check | (unchanged) the agent's own cleaned stderr, as a review already showed it | The check now runs first | secondOpinion.ts:360 |
| N5 option (b), not applied | "…Open shows it again." → "…Open brings it to the front." | For David to choose | world/lumopolisOpen.ts:37 |
| #29 proposal, not applied | drop "or type lumopolis" where the integration did not take | For David to choose | LumopolisSidebarEntry.tsx:9 |

## Fix round 1 (504bc5f1)

Answers hold-a-review.md (NEEDS FIXES, 0 Critical / 2 Important / 8 Minor). Every item is fixed. Each new test was run red against the c1b6b14d copy of the source it covers, then green with the fix, unless it is marked as a guard.

### Items

| item | fix | where | tests (red before unless marked) |
|---|---|---|---|
| I1 symlinked hook | The installer reads each hook with lstat (hookFileKind): a symbolic link, a hard link (nlink > 1) or a non-regular file is refused, naming the hook, and nothing is written. The hooks folder is checked again after mkdir, so a link in its path that led nowhere before is followed. Install skips and uninstall leaves a linked hook. | gitHooks.ts:59 hookFileKind, :224 unsafeHook; index.ts:2116, :2178-2187 | gitHooks: hookFileKind, unsafeHook, install skips a linked hook, never creates a dangling link's target, uninstall leaves a linked hook. mainIpcGit: refuses a link, refuses a pipe, uninstall, checks again after creating the folder. gitHookE2E (real disk): a hard-linked pre-commit; a junction hooks folder (guard, green before: the #36 realpath check already caught it) |
| I2 linked read-only jobs | A Linked machines job that may not write now asks for `isolated: true, isolationReason: true`. runHeadless passes `keepTermpolis` for a linked job: Codex keeps Termpolis's own server (narrowed or switched off by the job's marker in codexLinkedJobArgs), every other server is switched off, and the MCP list check allows only `termpolis` on. Claude gets CLAUDE_ISOLATE_ARGS on top of its own --strict-mcp-config file; agy runs in the throwaway home. A job that can't be isolated does not start; EXEC_ISOLATION_FAILED and its reason go back to the asking computer. Write jobs are unchanged. | linkedJobs.ts:690; headlessExec.ts:382, :456; readOnlyIsolation.ts:102, :411-425 | linkedJobs: runs a job that may not write isolated, the reason goes back. readOnlyIsolation: codexMcpListAllOff with a kept server; codex with keepTermpolis (exact args, a leaky server rejected, a keep pass not reused for a non-keep run); Claude and agy unchanged (guard). headlessExec: a linked read-only job per agent down to the argv and env; a job that can't be isolated does not start. linkedEndToEnd now injects the isolation (the real one reads this machine's codex config) |
| M1 `command -v node` | The sh block runs only the full path baked at install; no PATH lookup. shieldNodePath gives resolveNodeCommand only the absolute PATH folders and answers null unless the result is absolute; no node refuses the install. | gitHooks.ts:120-133, :402; index.ts:2130, :2176 | gitHooks: never looks node up on PATH; fails open with a stderr line; shieldNodePath (2 tests). mainIpcGit: refuses with no node; bakes the full path. gitHookE2E: a node planted on PATH inside the repository never runs |
| M2 `.git` file / commondir | A git folder outside the working tree counts only when it is a linked worktree's common dir whose `worktrees/<name>/gitdir` names this working tree's `.git`, or a submodule's git dir whose core.worktree is this working tree. | gitHooks.ts:332-397 (commonBelongs :380) | gitHookE2E: allows a plain repository, a linked worktree and a submodule (guard); refuses a `.git` file naming another repository's git folder, its worktree's or its submodule's; refuses --separate-git-dir. gitHooks: the worktree link read back, unreadable, or no git dir (coverage, guard). mainIpcGit: 2 tests for the index.ts wiring |
| M3 right-size stale file | When every rename is refused, a kept file is byte-compared (keptVerdict): the same bytes are reused, a file holding only the start of the content is rewritten directly, anything else is kept. | terminalSpawnPrep.ts:121, :143; terminalManager.ts:650-660 | terminalSpawnPrep: the start-of-content / all-of-it / another-script case for both writers |
| M4 agy plan-mode drop | agyDroppedPlanMode reads the line agy prints when it runs a plan turn in its default mode. Second Opinion drops that review with REVIEW_ISOLATION_FAILED and logs why; exec answers EXEC_PLAN_MODE_DROPPED (a map's isolated run: ISOLATION_SETUP_FAILED) and does not remember it. Write runs and other agents are not affected. | secondOpinion.ts:136, :380; headlessExec.ts:84, :496 | secondOpinion: the detector; a dropped review. headlessExec: a dropped exec run |
| M5 silent fail-open | The hook prints "Termpolis Commit Shield skipped: no git outside this repository" when the only git is inside the repository, then fails open. Other git failures still fail open silently. | termpolis-githook.cjs:264-266 | gitHookScanner (2 tests); gitHookE2E |
| M6 weak drift case | The real-disk case asserts `found` is not null (all three CI images have git). | binPathCjsSync.test.ts:157 | itself (fails where git is missing) |
| M7 GIT_CONFIG_GLOBAL | GitOptions.keepEnv; guardGitDropEnv(args, keep) keeps only names in KEEPABLE_GIT_ENV (GIT_CONFIG_GLOBAL, GIT_CONFIG_SYSTEM). The Commit Shield's rev-parse and scope reads keep both. | gitCommand.ts:24-27, :79; gitSafety.ts:183-193; index.ts:2120 | gitSafety, gitCommand, mainIpcGit (1 each). gitSafetyGuard's pattern follows the new call |
| M8 reason column | WRITES_WITH_READ_FORMS is `subcommand → Map<form, reason>`; formsWithoutReason fails an empty or blank reason. | gitSafetyGuard.test.ts:276-290 | the self-check names an empty reason |

### Rulings

- I1: a hook file that is a link is refused even when it points inside the repository, since a link can be repointed after the check. A TOCTOU window remains between lstat and the write (same user, same machine). Hooks installed before this keep the old block until the person protects the repository again.
- I2: `keepTermpolis` is Codex-only. Claude already brings its own server file with --strict-mcp-config. agy has no per-run narrowing, so its linked read-only jobs lose Termpolis's tools (accepted: the throwaway home has no servers). The isolation failure's reason can name a local path; it goes back to the asker secret-screened by finish() but not path-masked, as stderr already is.
- M2: `git init --separate-git-dir` is refused: its `.git` file names a git folder with no core.worktree, the same shape as the attack.
- M3: no header is added to tell versions apart, since a doskey macro file has no comment syntax. A partial file from another version is not detected; it is kept until a rename succeeds.
- M4: the match is built from the strings the review quoted; it was not checked against a live agy. The review reuses REVIEW_ISOLATION_FAILED rather than a new string.
- M6: the .cjs files stay out of coverage.include: v8 does not count files loaded through createRequire.
- A machine with no node found by a full path now refuses the install (it used to install a hook that looked node up on PATH).

### Checks

- typecheck:node, typecheck:web, typecheck:test: clean. eslint on all 30 changed files: 0 errors.
- Coverage of changed code: gitHooks.ts, gitSafety.ts, terminalSpawnPrep.ts, linkedJobs.ts, readOnlyIsolation.ts and secondOpinion.ts at 100% lines, functions and branches. headlessExec.ts at 100% lines and functions, with one branch uncovered at :322, unchanged from c1b6b14d. gitCommand.ts's changed lines are covered (its uncovered lines 148-363 are outside the change). index.ts:2105-2192 and terminalManager.ts:640-675 have no uncovered changed line.
- Suites (main* alone): mainIpcGit 104, mainIpcSecurity 105, mainIndexBranchesA 31, mainIpcMemory 374. Together: 18 files, 1061 passed / 1 skipped (endpointActivityGuard, installerNsh, gitSafetyGuard, mainThreadScan and the changed suites). linkedHost, linkedTool, worldDesigner: 246 passed.

### e2e soaks at 504bc5f1

world-platform, compaction-reprime and, as a regression check, linked-machines (UI only: no e2e runs a linked job), copies [1, 2].

| OS | run | result |
|---|---|---|
| ubuntu-24.04 | 45712494717 | success: 54 passed (10+10+6+6 world-platform and compaction-reprime, 11+11 linked-machines), 0 failed, 0 flaky, 0 retries; 12 platform skips (the Windows-only shellAlone block, and one test that is skipped there) |
| windows-latest | 45712501146 | success: 64 passed (9+9+12+12, 11+11), 0 failed, 0 flaky, 0 retries; 2 platform skips (world-platform test 8, bash and zsh) |
| macos-latest | 45712506001 | success: 54 passed (10+10+6+6, 11+11), 0 failed, 0 flaky, 0 retries; 12 platform skips, as on ubuntu |

Shard 4 of each run had no test (three specs over four shards).

### Wording added in this round (all PENDING SIGN-OFF)

| string | old → new | reason | where |
|---|---|---|---|
| I1 link refusal | (none) → "The Commit Shield was not installed: this repository's <hook> hook is a link to another file." | A linked hook would be written through to another file | index.ts:2184 |
| I1 not-ordinary refusal | (none) → "The Commit Shield was not installed: this repository's <hook> hook is not an ordinary file." | A pipe or device hook can't be written safely | index.ts:2185 |
| M1 hook stderr | (none) → "Termpolis Commit Shield skipped: node was not found at <path>. Protect this repository again in Termpolis." | The hook no longer looks node up on PATH, so a moved node needs a reinstall | gitHooks.ts:132 |
| M1 no-node refusal | (none) → "The Commit Shield was not installed: Termpolis could not find node on this computer." | No full-path node, nothing to bake | index.ts:2176 |
| M5 hook stderr | (none) → "Termpolis Commit Shield skipped: no git outside this repository" | The review asked for a sign before failing open | termpolis-githook.cjs:266 |
| M4 `EXEC_PLAN_MODE_DROPPED` | (none) → "agy ran this read-only task outside its plan mode, so Termpolis did not use its answer." | An exec read-only agy run that left plan mode | headlessExec.ts:84 |
| I2 | none new: reuses EXEC_ISOLATION_FAILED | | |

## Fix round 2 (85791f20)

Re-review 1 asked for N1 (Important), N2, N3 and N4 (Minor). Commit 85791f20 is pushed to batch/hold. All four items are fixed, each with a test that failed before its fix.

### N1: the kept Codex server is pinned, and a project that defines termpolis is refused

**Codex precedence probe.** I checked this locally with codex-cli 0.164.0, using a throwaway CODEX_HOME and `codex mcp list --json`. It needed no sign-in and ran no model. The probe set up a user config with a termpolis server and a trusted project whose `.codex/config.toml` redefines termpolis: its command, its args, an env key the pin sets, an env key the pin doesn't set, and a cwd.
- Each key set with `-c mcp_servers.termpolis.<key>=...` beats the same key in the trusted project layer. That covers command, the whole args list (it is replaced, not merged) and `env.<KEY>`.
- Keys the `-c` doesn't set still merge in from the lower layers, the project layer included. Here that was the other env key and the cwd.
- TOML literal strings in single quotes are taken as written, Windows backslashes included.
- The conclusion: pinning alone is not enough. That is why the ruling is override plus refuse.

**Fix.**
- readOnlyIsolation.ts:126 `codexPinArgs(entry)` turns Termpolis's own registration into `-c` overrides: `mcp_servers.termpolis.command='<cmd>'`, `mcp_servers.termpolis.args=['a',...]` and one `mcp_servers.termpolis.env.<K>='<v>'` per variable. A value that can't be a TOML literal (it contains `'` or a control character), or an env name that isn't a bare key, throws instead of being changed.
- `IsolationOptions.keepTermpolis` is now the ServerEntry to pin, not a boolean.
- readOnlyIsolation.ts:386 records the first project config Codex loads that names a server termpolis. That covers a trusted project or subfolder `.codex/config.toml`, including a dotted `mcp_servers.termpolis.env.X` key.
- readOnlyIsolation.ts:469: when a kept run finds such a file, it throws "can't keep Termpolis's MCP server for the run: <file> sets a server of its own named termpolis". headlessExec turns that into EXEC_ISOLATION_FAILED with the reason.
- readOnlyIsolation.ts:406 `isKeptTransport`: the `codex mcp list --json` check accepts the kept server as on only when it is stdio, with the pinned command, exactly the pinned args, no cwd, and each pinned variable. Variables the person's own user layer adds still pass.
- linkedJobMcp.ts:37 returns the registration (`deps.serverEntry()`) along with `codexHasTermpolis`.
- headlessExec.ts:448-482 asks for Codex's plumbing before the isolation (it writes nothing) and passes `{ keepTermpolis: entry }`. With no registration, it keeps nothing: the server is switched off and no marker or approvals are set. If the isolation fails, it disposes of the plumbing.
- Second Opinion never keeps. Its `-c mcp_servers.termpolis.enabled=false` already beats the project layer, and the round-0 tests for it are unchanged. Keep applies only to Codex linked read-only exec jobs.

**Tests.**
- readOnlyIsolation.test.ts:
  - the codexPinArgs describe block: the exact argv, the refusals and a Windows path;
  - codexMcpListAllOff with the kept transport, plus wrong command, args, cwd, env and type cases;
  - a probe repo whose trusted project or subfolder config defines termpolis, or only a dotted `mcp_servers.termpolis.env.NODE_OPTIONS`, is refused and the mcp list is never run;
  - without keep, the same repo runs, switched off;
  - an untrusted project's file is ignored;
  - the exact argv of the kept run.
- headlessExec.test.ts:
  - the linked argv test passes `{ keepTermpolis: SERVER }` for Codex and `{}` for claude and gemini;
  - with no registration, there is no marker and the server is off;
  - end to end through the real prepareIsolatedLaunch, with a temp home and a probe repo whose `.codex/config.toml` defines termpolis: refused with `EXEC_ISOLATION_FAILED can't keep ...: <that file> sets a server of its own named termpolis`; once the file is removed, the exact argv of the mcp list and of the exec;
  - dispose is called when the isolation fails.
- linkedJobMcp.test.ts: Codex returns `{ codexHasTermpolis: true, codexServer: ENTRY }`, or `{ codexHasTermpolis: true }` when the registration is null.
- Red before the fix: readOnlyIsolation 6 failed; headlessExec plus linkedJobMcp at HEAD 8 failed.

### N2: the Commit Shield's separate-git-dir refusal, and Remove protection that removed nothing

**Fix.**
- gitHooks.ts:365 `shieldHooksVerdict` returns 'allowed', 'hooksPath' or 'gitDirOutside'. It returns 'gitDirOutside' (gitHooks.ts:410) when there is a working tree and a git folder, the git folder is not one of the accepted roots, and the hooks folder is inside it. That is `git init --separate-git-dir`, and also a `.git` file that names another repository's git folder.
- `shieldHooksAllowed` is now `verdict === 'allowed'`, so the rule itself is unchanged.
- index.ts:2151 SHIELD_NOT_INSTALLED gives each refusal its own words, at both install checks (index.ts:2187 and :2193; :2174 and :2179 before this change).
- Uninstall (index.ts:2213-2221; :2199 before) answers with a notice when it removed nothing:
  - no shield block left in either hook: "There was no Commit Shield to remove in this repository.";
  - refused, and a block still there (from an install made before M2): "The Commit Shield was not removed: ..." with that refusal's reason;
  - allowed, with the only block left in a linked hook file it may not change: the old `{ removed: [] }`, with no notice.
- SecuritySettings.tsx:190 shows the notice in the Commit Shield message line (`security-hook-msg`), and clears the line after a removal that removed something, or after a failure.

**Tests.**
- gitHooks.test.ts, "shieldHooksVerdict tells a git folder kept outside the working folder from a core.hooksPath refusal": separate-git-dir gives gitDirOutside; a local hooksPath gives hooksPath; a prefix-named folder (`repo.git-evil`) gives hooksPath; a belonging git folder gives allowed or hooksPath; no common dir, and a bare repository, give hooksPath.
- gitHookE2E.test.ts runs real git: `git init --separate-git-dir` gives gitDirOutside, and gives hooksPath once that repository sets its own core.hooksPath outside.
- mainIpcGit.test.ts:
  - the install refusal at the first check, with nothing made or written;
  - the refusal at the second check (core.worktree passes, then it is gone);
  - uninstall with no shield: the notice, and the repository leaves the list;
  - uninstall with an old shield in the separate git folder: the "not removed" notice, and the file is untouched;
  - the plain repository with nothing installed: the notice;
  - the linked hook: no notice.
- Updated expectations:
  - the `.git`-file-names-another-repository's-git-folder install refusal ("asks git where its git folder is ...") now expects the new gitDirOutside words instead of the core.hooksPath ones, since it is that case;
  - the "uninstall leaves a hooks folder outside the repository alone" test (:1057 before) now expects the hooksPath "not removed" notice.
- SecuritySettings.test.tsx: the notice is shown, cleared after a plain removal, and not shown for a failed answer.
- Red before the fix: gitHooks 1 failed, SecuritySettings 1 failed, mainIpcGit 6 failed. The linked-hook guard passed before and after.

### N3: agy's plan-mode line is matched whole

- secondOpinion.ts:136 `AGY_PLAN_DROPPED_LINE` is anchored to whole lines (`^...$`, multiline, case-sensitive). It allows only trailing spaces or tabs and a carriage return after the text.
- It matches the seven plan-dropped lines as agy.exe 1.5.15 holds them, with `--mode %s` filled in as plan: three "warning: ... continuing in the default mode." lines, three "Print mode: ... continuing in the default mode" lines, and "warning: --mode plan has no effect while slash command expansion is disabled.".
- Tests in secondOpinion.test.ts:
  - each of the seven lines is matched alone, with `\n`, in the middle of stderr with `\r\n`, and with trailing spaces;
  - these are not matched: a quoted trace line, a sentence that quotes the line, a `> ` quote, the line with more text after it, another mode, a missing final period, upper case, the bare "continuing in the default mode", and the old unprefixed wording;
  - runSecondOpinion keeps the answer when stderr only quotes the line.
- In headlessExec.test.ts, the drop test now uses the real "Print mode: ..." line, and an answer on stdout or a quoted line on stderr is kept.
- Red before the fix: secondOpinion at HEAD 3 failed.

### N4: the keep in the Codex isolation cache key

- readOnlyIsolation.test.ts: "keep, then no keep, in the same folder" expects `codex mcp list` to run twice.
- Mutation results:
  - taking the keep out of the cache key entirely (the pinned args and the `kept ?? null` term) turns it red: "expected 2 times, got 1";
  - removing only the `kept ?? null` term stays green. With pinning, the args in the key already hold the whole registration (pin args instead of the switch-off args), so that term is redundant by construction. It is kept as a belt-and-braces term.

### Rulings

- N1: override plus refuse, per the coordinator. The cost if this is wrong: a repository that legitimately configures a server named termpolis in its own `.codex/config.toml` can't run linked read-only Codex jobs. It gets EXEC_ISOLATION_FAILED with the file named.
- N1: a cwd that the person's own user layer sets on termpolis makes the mcp list check fail closed (isKeptTransport wants no cwd). The isolation then fails, which is safe.
- N1: write jobs are not isolated, so none of this applies to them. That is out of scope here.
- N1: Second Opinion never keeps.
- N2: a bare repository, or a git that names no git folder, keeps the old core.hooksPath words. gitDirOutside needs a working tree.
- N2: the "outdated" hook-block state goes to HOLD-B (UI and status wording). Until then, an old block shows as installed until the repository is protected again. That costs nothing for safety: the old block still guards, just with the old git resolution.
- N4: the keep term in the key is redundant with the pinned args, as described above.

### Checks

- typecheck:node, typecheck:web and typecheck:test: clean. eslint on all 15 changed files: 0 errors and no new warnings.
- Coverage of changed code:
  - gitHooks.ts, readOnlyIsolation.ts, linkedJobMcp.ts and secondOpinion.ts: 100% lines, functions and branches.
  - headlessExec.ts: 100% lines and functions. One branch at :323 is uncovered, and that line is unchanged.
  - SecuritySettings.tsx: 100% lines and functions. One branch at :87 is uncovered, and that line is unchanged.
  - index.ts, through mainIpcGit run alone: no uncovered changed line (2150-2221). The misses at :2168, :2181 and :2182 are unchanged lines.
- Suites:
  - gitHooks, gitHookE2E, SecuritySettings, SettingsCoverage, readOnlyIsolation, headlessExec, linkedJobMcp and secondOpinion: 436 passed.
  - endpointActivityGuard, gitSafety, gitSafetyGuard, gitSafetyHarness, installerNsh, mainThreadHotPaths, mainThreadScan, mainThreadTimers, noMainThreadInstruments, linkedJobs, agentIntegration, security and preload: 13 files, 673 passed and 1 skipped.
  - The main* suites, each run alone: mainIpcGit 109, mainIpcSecurity 105, mainIndexBranchesA 31, mainAgentIntegrationIpc 77.

### e2e soaks at 85791f20

world-platform, compaction-reprime and linked-machines, copies [1, 2].

| OS | run | result |
|---|---|---|
| ubuntu-24.04 | 45721820250 | success: 54 passed (10+10+6+6 world-platform and compaction-reprime, 11+11 linked-machines), 0 failed, 0 flaky, 0 retries; 12 platform skips, as in round 1 |
| windows-latest | 45721827339 | success: 64 passed (9+9+12+12, 11+11), 0 failed, 0 flaky, 0 retries; 2 platform skips, as in round 1 |
| macos-latest | 45721832583 | success: 54 passed (10+10+6+6, 11+11), 0 failed, 0 flaky, 0 retries; 12 platform skips, as on ubuntu |

### Wording added in this round (all PENDING SIGN-OFF)

| string | old → new | reason | where |
|---|---|---|---|
| N1 project refusal | (none) → "can't keep Termpolis's MCP server for the run: <file> sets a server of its own named termpolis" (after EXEC_ISOLATION_FAILED) | A repository's own Codex config could reach the kept server | readOnlyIsolation.ts:470 |
| N1 registration refusal | (none) → "can't keep Termpolis's MCP server for the run: its registration has a value Codex can't be handed as it is" | A value that can't be passed to `-c` unchanged | readOnlyIsolation.ts:129 |
| N2 install refusal | "This repository's own settings put its git hooks outside it (core.hooksPath), so the Commit Shield was not installed." (for this case) → "The Commit Shield was not installed: this repository keeps its git folder outside its working folder." | The coordinator's wording: the old words named the wrong cause | index.ts:2153 |
| N2 nothing removed | (no message) → "There was no Commit Shield to remove in this repository." | The coordinator's wording: Remove protection said nothing | index.ts:2161 |
| N2 not removed, git folder (extra) | (no message) → "The Commit Shield was not removed: this repository keeps its git folder outside its working folder." | A refused repository with an older block still in place: "there was none" would be untrue | index.ts:2159 |
| N2 not removed, core.hooksPath (extra) | (no message) → "The Commit Shield was not removed: this repository's own settings put its git hooks outside it (core.hooksPath)." | The same, for the core.hooksPath refusal | index.ts:2158 |

## Fix round 3 (44a6ac2d)

Commit `44a6ac2d1c719d3af29a558092787cfb95632a5a` on batch/hold. It answers re-review 2 (0 Critical, 2 Important, 2 Minor).

### R2-1 (Important): N1 bypass through a linked git worktree

All three legs are fixed in src/main/readOnlyIsolation.ts.

1. **Strict server check (the main fix).** `isKeptTransport` is replaced by `isKeptServer` (:472), which `codexMcpListAllOff` calls at :494.
   - The kept termpolis entry in `codex mcp list --json` must be exactly the registration.
   - Server keys must be among `LISTED_SERVER_KEYS` (:453), the seven 0.164.0 prints: name, enabled, disabled_reason, transport, startup_timeout_sec, tool_timeout_sec, auth_status.
   - Transport keys must be among the six it prints for stdio: type, command, args, env, env_vars, cwd.
   - type must be stdio. The command must be the same. args must be exactly the same. cwd must be null or absent.
   - env_vars must be null, absent or `[]`.
   - env must hold exactly the registered variables with the same string values (`sameEnv`, :460). For a registration with no env, null, absent or `{}` passes.
   - Anything else gives "not all off", and the launch throws EXEC_ISOLATION_FAILED. A layer nobody has found yet can only add to the server, so it fails closed.
2. **Worktree trust.** `worktreeFolder` (:367) is called from codexServers at :428, before the project-config walk.
   - It finds the nearest `.git` at or above cwd.
   - A folder or a link means no linked worktree.
   - A file's `gitdir:` (`gitFileDir`, :343, which also resolves relative gitdirs) names the git directory, and its `commondir` names the common dir. The main repository is the folder above that common dir. With no commondir, the gitdir itself is the common dir.
   - When the main repository is trusted (`isTrusted`, :349, compares each path as written and as realpath'd), the worktree's own folder joins the trusted list. `projectConfigs` then reads `<wt>/.codex/config.toml` and every one below it down to cwd, as Codex does.
   - The `.git` file and the commondir go into `found.read`, so a change to either reruns the check.
3. **Tests.** All of them are in tests/electron/readOnlyIsolation.test.ts.
   - A new unit test, "with a kept registration, refuses a variable, an env_vars entry or a key the registration does not have". It covers:
     - extra NODE_OPTIONS, a non-string env value, and an env given as a string;
     - env_vars `['NODE_OPTIONS']`, a string and `{}`;
     - unknown transport keys url, bearer_token_env_var, http_headers and startup;
     - unknown top-level keys hooks, env and tools.
     The same test also pins what passes.
   - A new describe, "prepareIsolatedLaunch for Codex in a linked git worktree". It uses a real `git init`, then `commit --allow-empty`, then `git worktree add --detach`, with hooks off and signing off. Its 7 tests:
     - The worktree and sub configs are read when only main is trusted; the folder above is not.
     - With the worktree config defining termpolis, keep is refused and run is never called.
     - An untrusted main reads nothing.
     - A change to `.git` or commondir reruns the check.
     - With no commondir, the folder above gitdir is the main repository.
     - A relative gitdir resolves.
     - These trust nothing more: no gitdir, an empty gitdir, a gitdir to a missing folder, a linked `.git`, and a `.git` folder. In the last case main reads its own config.
   - On Windows, Git for Windows makes a worktree's `.git` file hidden, and writeFile over it gets EPERM. The tests therefore remove the file and write it again (`rewrite`).
   - Red before the fix: 6 failed / 47 passed. After: 53 passed.
   - Coverage: readOnlyIsolation.ts is at 100% (functions 60/60, lines 224/224, branches 185/185).

**Live probe, codex-cli 0.164.0.** `codex mcp list --json` was run with a throwaway CODEX_HOME. Nothing was signed in to and no model was run. Folders: main is a repository, wt is its `git worktree add` worktree, and r is the folder above both.

| trust set on | run in | servers it loads |
|---|---|---|
| main | wt | wt's |
| main | wt/sub | wt's and sub's (not r's) |
| r | wt | none |
| wt | wt/sub | wt's and sub's |
| wt/sub | wt/sub | sub's only |
| none | any | none |
| main, lowercased | wt | wt's |
| sep (above a --separate-git-dir) | x/sub | none |
| sep\x.git | x | none |
| an ancestor of x | x/sub | none |
| x | x/sub | x's |

- Trust paths must be the long form: the 8.3 short form never matched.
- For the --separate-git-dir case, Termpolis takes the folder above the git dir as the main repository, so it reads more than Codex does. Reading more only switches more off, so it is safe.

**Rulings for review:**
- A person whose own user config adds env (or env_vars) to the termpolis server now gets a refused read-only Codex linked job. Before, such a job ran. This is the price of failing closed.
- A future codex that prints a new list key refuses kept jobs until the allowlist learns the key. That also fails closed.

### R2-2 (Important): unit tests red at 85791f20

- tests/electron/linkedEndToEnd.test.ts:
  - The old :613 expectation is now `{}`: a box with no Termpolis server keeps nothing.
  - A new test covers a kept read-only Codex job (`createLinkedJobMcp` with `codexHasTermpolis: () => true`). It expects isolation with `{ keepTermpolis: ENTRY }`, and exec argv with `-c mcp_servers.termpolis.env.TERMPOLIS_LINKED_JOB=linked-<id>` before the approvals.
  - Red before: 1 failed / 26 passed. After: 28 passed.
- tests/electron/cov-main-index.test.ts (about :1904) now expects `{ codexHasTermpolis: true, codexServer: { command, args, env } }`. The job's own marker is left out of env. 190 passed.
- Process: before this push I grepped tests/ for every changed symbol and option name. The list was keepTermpolis, codexHasTermpolis, codexServer, isKeptTransport/isKeptServer, codexMcpListAllOff, prepareIsolatedLaunch, IsolationIO, createLinkedJobMcp, linkedJobMcp, codexLinkedJobArgs, worktreeFolder, hookStatus, HookState, unsafeHook, SHIELD_NOT_REMOVED, gitHooks:status/list/uninstall, agyDroppedPlanMode and 'foreign'. I ran every hit, listed below.

### R2-3 (Minor): a shield left in a linked hook

- `hookStatus` (src/main/gitHooks.ts:432) now reads the way `readHook` does. It uses `fileKind`:
  - a regular file is read (installed or foreign);
  - a link or a file that is not a regular one reports `'link'` or `'other'` and is never read through;
  - nothing there is absent.
  - `HookState` (:83) gains 'link' | 'other', and the SecuritySettings.tsx status type gains both.
- The Remove protection handler (src/main/index.ts:2213) works out whether a shield may still be there (:2223): `unsafeHook(...) !== null`, or a hook still 'installed'.
  - While one may be, the repository stays in the protected list and the person hears why:
    - a refused hooks folder gives the existing SHIELD_NOT_REMOVED words;
    - a linked hook, or one that is not an ordinary file, gives the new words (`shieldHookNotRemoved`, :2164), even when the other hook was removed;
    - a block still there after its own remove (a race) gives `{removed}` with no extra words.
  - Only when none can be left is the repository dropped from the list. It then gets `{removed}`, or "There was no Commit Shield to remove in this repository."
- Tests:
  - gitHooks.test.ts: 2 new tests. A link and an 'other' file carrying the block are reported by kind and never read (readFile is spied), and uninstall leaves both. A dangling link reports 'link', not absent.
  - mainIpcGit.test.ts: 6 changed or new tests.
    - Linked pre-commit after install: pre-push removed, link notice given, repository listed.
    - The only shield is in a linked hook: link notice, repository kept beside another.
    - A FIFO pre-push: the not-ordinary notice, repository listed.
    - The core.hooksPath refusal and the separate-git-dir refusal now both keep the repository listed.
    - A no-op unlink (the race): repository listed, no notice.
  - Red before: gitHooks 2 failed / 56 passed, mainIpcGit 6 failed / 105 passed. After: 58 and 111 passed.
  - Coverage: gitHooks.ts is at 100% (functions 42/42, lines 131/131, branches 120/120). In index.ts, mainIpcGit run alone leaves no changed line uncovered. The misses at :2173 and :2186-2187 are unchanged lines that other suites cover.
- **Rulings for review:**
  - A linked or not-ordinary hook keeps a repository listed even when it may carry no block, because Termpolis does not look through it. The install refuses such a hook, so one only shows up after an install.
  - The badge shows the existing "not installed" text for a linked pre-commit, since `armed` is only `'installed'`.
  - Status no longer opens a FIFO or a link.
  - `HookDeps.exists` is no longer called inside gitHooks.ts. The field is kept so the deps shape, realHookDeps and the test fakes stay as they are.

### R2-4 (Minor)

The comment at src/main/secondOpinion.ts:133-135 now says three "Print mode:" lines, three "warning:" lines and the slash-commands line, seven in all.

### Checks

- `typecheck:node`, `typecheck:web` and `typecheck:test` are clean.
- eslint on the 10 changed files: 0 errors (warnings pre-existing).

Unit files run at 44a6ac2d's tree, all green:
- tests/electron: gitHooks, readOnlyIsolation, linkedEndToEnd, gitHookE2E, headlessExec, secondOpinion, linkedJobMcp, security, worldGroup, worldAgentProfile, preload, permissionPolicy, codexConfigEdit, agentIntegrationProfiles, agentIntegrationManager, agentIntegrationManager.migrations, agentIntegrationManager.robustness and agentIntegrationManager.antigravity.
- tests/components: SettingsCoverage, SecuritySettings and TerminalPane.
- Together those are 21 files: 1766 passed, 7 skipped.
- Gates: endpointActivityGuard, gitSafety, gitSafetyGuard, gitSafetyHarness, installerNsh, mainThreadHotPaths, mainThreadScan, mainThreadTimers, noMainThreadInstruments and linkedJobs. 10 files: 257 passed, 1 skipped.
- Each run alone: cov-main-index 190, mainIpcSecurity 105, mainIndexBranchesA 31, mainIndexBranchesB 26, mainAgentIntegrationIpc 77, mainIpcGit 111.

### e2e soaks at 44a6ac2d

world-platform, compaction-reprime and linked-machines, copies [1, 2].

| OS | run | result |
|---|---|---|
| ubuntu-24.04 | 45729131323 | success: 54 passed (10+10+6+6 world-platform and compaction-reprime, 11+11 linked-machines), 0 failed, 0 flaky, 0 retries; 12 platform skips, as before |
| windows-latest | 45729134752 | success: 64 passed (9+9+12+12, 11+11), 0 failed, 0 flaky, 0 retries; 2 platform skips, as before |
| macos-latest | 45729138054 | success: 54 passed (10+10+6+6, 11+11), 0 failed, 0 flaky, 0 retries; 12 platform skips, as on ubuntu |

### Wording added in this round (all PENDING SIGN-OFF)

| string | old → new | reason | where |
|---|---|---|---|
| R2-3 not removed, linked hook | (no message, or "There was no Commit Shield to remove in this repository." when nothing else was removed) → "The Commit Shield was not removed: this repository's <hook> hook is a link to another file." | The coordinator's wording: the shield block is still inside the linked file | index.ts:2165 |
| R2-3 not removed, not an ordinary file (extra) | (no message) → "The Commit Shield was not removed: this repository's <hook> hook is not an ordinary file." | The same case for a FIFO or other non-regular hook, in the install refusal's form | index.ts:2166 |

## Fix round 4 (9a9edcbb)

Commit `9a9edcbb98185c67d6f1b7f07622c5378dcd3956` on `batch/hold`. The branch was rebased onto origin/main `edcdffb0` with no conflicts and pushed with `--force-with-lease` from `44a6ac2d`. There is no new user-facing wording.

### R3-1 (Important): main index tests red since SEC-1

- **Root cause.** Both files mock `fs` without the async calls the isolation's default IO uses. Codex failed on `promises.open is not a function`, gemini on `promises.mkdtemp is not a function`. Every review was refused with REVIEW_ISOLATION_FAILED before any spawn. In mainProcess, the unused `mockReturnValueOnce` children then queued up. The claude test got a stale child that never closed, which is why it hit the 30 s timeout.
- **The fs mocks.** The `fs` mocks now find no agent config file: `open`, `lstat` and `stat` reject with ENOENT, `realpath` returns its input, and `mkdtemp`/`rm` are stubbed.
- **The spawn mocks.** The spawn mocks answer the MCP list check as an agent with every server off: `[]` for codex, `No MCP servers configured.` for agy. They recognise the check by its argv on POSIX (`mcp list ...`) and by its PowerShell script on Windows (`& $c 'mcp' 'list'`). Every other spawn is the review the test plays.
- **mainProcess routing.** mainProcess now routes with `mockImplementation`, and an `afterEach` calls `mockReset`, so no queued child leaks into a later test. Its `AGY_NO_MCP_SERVERS` is imported in `beforeAll`. A top-level import of a module that imports fs fails the whole file, because the fs mock's variables don't exist yet.
- **New test** (mainIpcRemaining): "starts no review when the isolation check fails, and says the review could not be isolated".
  - Codex prints a non-list, and the answer is exactly REVIEW_ISOLATION_FAILED.
  - Exactly one spawn happens, `codex mcp list --json`, so the review never starts.
  - The reason is logged.
  - Only Date is faked and moved past MCP_LIST_PASS_MS, so a check that passed earlier in the file can't be skipped from the cache.
  - Mutation proof: when the check accepts any exit-0 output, the test goes red.
- **Red before:** mainIpcRemaining 2 failed (the killed-review and errors-and-closes tests), mainProcess 3 failed (feedback, stderr, and spawn error after a 30 s timeout). **Green after:** mainIpcRemaining 132/132, mainProcess 245/245.
- **Other reachable mocks.** I grepped tests/ for every file that reaches second-opinion, runHeadless, agentExec, linked jobs or prepareIsolatedLaunch. I did not fix each file one by one. The whole-suite run below is the proof that none is still red.

### R3-2 (Minor): isTrusted's realpath

- **New test** (readOnlyIsolation, linked-worktree describe): "a trust spelled another way than the main repository is its trust when both name the same real folder".
  - It trusts `<base>/main-alias`, which a stubbed `io.realpath` leads to the main repository, as a link or junction would. The worktree's config is then read.
  - With the real IO, the alias leads nowhere and nothing of the worktree is read.
- **Mutation proof:**
  - Dropping realpath from both sides of isTrusted turns 4 tests red, the new one included.
  - Dropping it from the trusted side only turns the same 4 red.
  - The 3 older tests go red on Windows only, through the 8.3 temp path. The new one is red on every OS.
  - Each mutation was reverted with `git checkout`.
- **Comment.** A comment was added at LISTED_STDIO_KEYS, as the review suggested. It says Codex reads keys it never prints and accepts unknown keys silently, and that the refusal of a project layer that names termpolis is the only guard if one ever changes the launch. This is a comment only.

### Checks

- **Whole unit suite** (`./node_modules/.bin/vitest run`, with the shell prefix, after the rebase):
  - Test Files: 8 failed, 1127 passed, 7 skipped (1142).
  - Tests: 20 failed, 32498 passed, 73 skipped (32591).
  - **No "Errors" line**: 0 unhandled errors.
- **Each red file, run alone, passes:**

| file | result alone |
|---|---|
| accountsChooserE2eMock | 35 passed |
| codeIngest | 27 passed |
| worldGitHttps | 6 passed, 3 skipped |
| worldScenarios | 14 passed |
| gitHookE2E | 16 passed |
| gitSafetyHarness | 32 passed, 1 skipped |
| mainDisconnectAgentsExit | 6 passed |
| AppAccountSwitch | 13 passed |

  All 8 failed under load (timeouts and real-git/PTY waits). The last 4 are not on the known list, but they pass alone.
- **Typecheck and lint:** typecheck:node, typecheck:web and typecheck:test are clean. eslint on the 4 changed files shows 0 problems.
- **Coverage:** the only product change is a comment, so no changed line needs covering.
- **Soaks:** not run. No e2e-reachable code changed, only tests and one comment.

## Fix round 5 (b5a483cf)

Rebased onto origin/main at 26a382a5: 12 commits, no conflicts. Pushed to batch/hold with a lease on 9a9edcbb. The changes are test-only, so no soak was run.

### R4-1: gitHookE2E

**Loops, before the fix:**
- Alone, run in sequence: 60 runs, all 16 passed (41-72 s a run).
- Loaded: 4 copies in parallel, while a git-heavy job (git init in a loop) ran beside them. All 4 copies passed their first run and failed their second: 2-4 failures each, 13 in all.
- Every failure was "Test timed out":
  - in the 30 s tests: blocks-then-allows (from main), #36 and separate-git-dir. They ran 30.7-38.3 s.
  - in the 60 s M2 refusal test: 61 s.

**Root cause.** The file asks real git one question per process.
- A git start costs about 0.3 s on this laptop when nothing else runs (20 rev-parse starts timed), and 0.6-1.3 s while the whole unit suite runs (timed three times).
- The heaviest tests started dozens of programs, so under load they ran over their budget while the code under test was right.
- One of the failing tests is main's own, so the cause is process count against machine load. It is not shared state between tests and not a race.
- Checked and ruled out:
  - Fixtures: each test uses its own mkdtemp folders, and there are no shared names.
  - index.lock: none in any failure.
  - Hook writes: nothing in a failure shows a half-written hook.
  - rm-then-junction on a fresh .git/hooks: 200 iterations of a probe, 0 failures.

**Hardening.** No timeout was raised and no retry was added. The file now starts fewer processes:
- makeRepo writes user.email, user.name and commit.gpgsign into .git/config. It used to run git config three times.
- committedRepo takes the identity from the isolated global config and makes one empty commit: 6 git starts down to 2. The isolated config also allows file:// clones for the submodule.
- M2's repository, with its linked worktree and submodule, is built once in a beforeAll. The tests only read it. Each refusal is now its own test: 3 refusals through it.each, plus the commondir case. The file has 19 tests now (it had 16).
- No test asks real git the same question twice:
  - the hooks folder is read once and handed to the check;
  - the separate-git-dir test asks only for the verdict (allowed is that verdict);
  - #36's worktree case is already covered by M2's allows test, so #36 no longer builds one.
- #36's test uses the isolated git, so this machine's config cannot decide it.

**After the fix:**
- Alone: 19 passed in 67 s.
- Loaded, same setup (4 copies plus the git-heavy job, 820 loop iterations beside them): 16 of 16 runs green. The slowest test took 13.2 s against a 30 s budget; runs took 80-120 s.
- The whole suite twice: gitHookE2E was green in both (it was red in round 4).

**Mutations on src/main/gitHooks.ts.** Each was applied, run against the reworked file, then reverted:

| mutation | result |
|---|---|
| the common-dir check always belongs (`return true`) | 4 failed: three refusals and separate-git-dir |
| no common dir belongs | 1 failed: the allows test |
| shieldMayWriteHooks always passes | 7 failed |
| N2: separate-git-dir verdict 'hooksPath' | 1 failed: separate-git-dir |

### R4-1: the worker EPIPE

**The shellIntegrationSpawn.win leak (fixed).** node-pty 1.1.0 drains ConPTY output on a worker thread (`_agent._conoutSocketWorker`), and only kill() ends that thread.
- A shell that exits by itself left the thread running, so the test worker could never exit on its own.
- A plain node probe never exits. With the thread disposed, it exits 1 s after the shell does.
- The test's end() now disposes the thread once the shell has exited, and waits for its exit event.
- It fails loudly if node-pty moves the field.
- Removing the dispose makes both cmd tests time out at 60 s.
- The app itself is not affected: on Windows it spawns through its ptyHost.

**But that leak was not the EPIPE.**
- The one whole-suite run here that showed the EPIPE (run 2 below) also logged "Fatal process out of memory: Zone" with a native V8 stack from a worker.
- The EPIPE stack is vitest main in ForksPoolWorker.send, so the EPIPE is vitest writing to that dead worker.
- A Zone OOM is the OS refusing a malloc. That points at machine-wide commit pressure, not one heap:
  - the laptop showed 16.9 GB free of 63.5 GB before any of my jobs ran;
  - vitest runs about 21 fork workers here.
- I logged heap per test (--logHeapUsage, verbose) for all 25 test files the branch changes. The peak was 186 MB (gitSafetyGuard), so no branch test is a memory hog.
- **Suggestion:** check whether the earlier EPIPE runs also carry a "Fatal process out of memory" line.

### R4-2

A new readOnlyIsolation test covers the other side of isTrusted:
- The worktree's .git file names the main repository through a link: a junction on Windows, a folder symlink elsewhere.
- The trust entry is written as the real path.
- The file is green: 55 of 55.
- The mutation `const mine = [dir]` (no realpath on the mine side) fails only this test: 1 failed, 54 passed.

### Checks

**Whole unit suite**, run twice after the rebase:

| run | test files | tests | Errors | EPIPE |
|---|---|---|---|---|
| 1 | 5 failed, 1132 passed, 7 skipped (1144) | 9 failed, 32557 passed, 73 skipped (32639) | none | none |
| 2 | 3 failed, 1134 passed, 7 skipped (1144) | 5 failed, 32561 passed, 73 skipped (32639) | 1 | yes, the Zone OOM above |

Every failure in both runs was a timeout in a real-process file, and none of those files is changed by this branch:
- run 1: accountsChooserE2eMock, codeIngest, mainDisconnectAgentsExit, mainThreadHotPaths and worldGitHttps;
- run 2: codeIngest, gitSafetyHarness and worldGitHttps.

**Each red file, run alone, passes:**

| file | result alone |
|---|---|
| accountsChooserE2eMock | 35 passed |
| codeIngest | 27 passed |
| mainDisconnectAgentsExit | 6 passed |
| mainThreadHotPaths | 18 passed |
| worldGitHttps | 6 passed, 3 skipped |
| gitSafetyHarness | 32 passed, 1 skipped |

**Other checks:**
- typecheck:node, typecheck:web and typecheck:test: clean.
- eslint on the 3 changed files: 0 problems.
- LF line endings, and the commit message is ASCII.
- Coverage: no product line changed.

**termpolis-holdrev5:** the folder is empty, but `cmd //c rmdir` still says it is in use by another process (tried 3 times). I left it, and did not look for the process, per the EDR rules.
