# HOLD-A review

- Diff: `git diff d344b8c4 origin/batch/hold`, 8 commits ending at **c1b6b14d** (1e75aa1a, 6ff0ccb1, a16e429c, 685daa33, a7090cfc, 3a1d5748, ada97070, c1b6b14d).
- Reviewed in a separate worktree (`termpolis-holdrev`, node_modules junction, no npm install). The code was read first; hold-a-report.md was read last and checked against it.
- Items: deferral-audit rows #28, #44, #29, #45, #73, #1, #36, #94, #2.

## Verdict: NEEDS FIXES

| Critical | Important | Minor |
|---|---|---|
| 0 | 2 (I1 in scope; I2 pre-existing, out of scope but must have its own item before 2.0) | 8 |

Everything else asked about holds up: the atomic write, the lock and its 15 s cap, binPath.cjs, the core.hooksPath scope rule, SEC-1 isolation for Second Opinion and exec, and the agy `--disable-slash-commands` claim. Details are under Verified below.

---

## Important

### I1. Commit Shield writes through a symlinked hook file, to any file outside the repository (#36)

- **Where:**
  - `src/main/gitHooks.ts:188-199` (`installHooks`) and `:205-221` (`uninstallHooks`)
  - `src/main/index.ts:2109-2115` (`realHookDeps`: `readFileSync`, `writeFileSync`, `chmodSync` and `existsSync` all follow links)
  - `src/main/gitHooks.ts:270-279`: `shieldMayWriteHooks` checks only the **folder**.
- **Failure scenario:** the case #36 exists for, "a folder that arrived with its .git" (an extracted archive or a shared folder).
  1. The folder has `.git/hooks/pre-commit` as a symlink to `~/.bashrc`, `~/.profile` or any other file with no shebang. `pre-push` can link to a second file.
  2. The hooks folder is inside the common dir, so the shield allows it.
  3. `readHook` follows the link and reads the target. No shebang counts as chainable (`isChainable`).
  4. `writeFileSync` puts the shield block at the top of the target, and `chmod 755` makes it executable.
- **Proof, run on this laptop** (temporary test, since deleted):
  - Setup: a repository with `.git/hooks/pre-commit` linked to a file outside it, then `installHooks` with real fs deps.
  - Result: `shieldMayWriteHooks` answered `true`, `installHooks` answered `["pre-commit","pre-push"]`, and the outside file now begins with `# >>> termpolis commit shield >>>`.
  - In a login rc file, the block's `termpolis_commit_shield || exit 1` runs the scanner each time a shell starts, and closes the shell whenever the scanner exits 1.
  - This breaks #36's claim that hooks are written only inside the repository.
- **Fix:**
  - In `installHooks` and `uninstallHooks`, `lstat` each hook file. Skip any that is a symlink or not a regular file, and add it to the "not written, and why" result, as a non-shell hook is.
  - Or realpath the file and require it to pass the same roots test as the folder.
  - Add a gitHooks unit test with an `isLink` dep, and a mainIpcGit or real-disk test that installs into a repository whose pre-commit links outside it, then asserts that the target's bytes are unchanged.
  - On Windows, a link may not be creatable without Developer Mode. Make that test `runIf`, with the unit test as the always-on guard.

### I2. Linked read-only jobs are not isolated (SEC-1 class, pre-existing)

- **Where:**
  - `src/main/index.ts:5893`: `runHeadless(req, { deliver, primer, linkedJobMcp, noPersist })`.
  - `src/main/linkedJobs.ts:674-686`: the request carries no `isolated`.
  - `src/main/headlessExec.ts:436`: isolation runs only when `req.isolated`.
  - `src/main/headlessExec.ts:246` and `:322`: `codexLinkedJobArgs`.
- **Failure scenario:** a paired computer sends a non-write job.
  - **codex:** only Termpolis's own server is narrowed. The person's other MCP servers in `~/.codex/config.toml` stay live, and so do apps.
  - **claude:** gets no `--setting-sources user`, so the target folder's `.claude/settings.json` hooks and permissions apply.
  - **agy:** runs on the person's real HOME, with their MCP servers and their allow rules. Its only lock is `--mode plan`.
  - The agy binary has these strings: "--mode %s is not supported headless, continuing in the default mode", plus rollout, "not available for this account" and terminal-sandbox fallbacks. Plan mode can therefore drop silently in print mode, and with the real HOME no deny settings back it up.
  - The trigger comes from another computer, which is a stronger trigger than Second Opinion's.
- **Severity:** Important, not Critical, for two reasons. The job needs an existing pairing, and Termpolis's own server is already narrowed.
  - It is outside HOLD-A's briefed scope, and the implementer flagged it under Concerns. It is not a reason to hold HOLD-A, but it needs its own deferral row before 2.0.
- **Fix:**
  - Set `isolated: true` for `write !== true` linked jobs.
  - Give `prepareIsolatedLaunch` a "keep Termpolis's server, narrowed" option. `CODEX_ISOLATE_MCP_ARGS` currently turns `mcp_servers.termpolis` off, which conflicts with `codexLinkedJobArgs`.
  - Add `--setting-sources user` for claude.
  - Keep fail-closed (`EXEC_ISOLATION_FAILED`, reported back to the asking computer).

---

## Minor

### M1. Shield sh block falls back to `command -v node`, which can find a planted node

- **Where:** `src/main/gitHooks.ts:99`.
- **Scenario:**
  - The baked node path has moved (an nvm upgrade), and PATH has a relative or empty entry.
  - `command -v node` then finds `./node` in the repository, and the hook runs it on every commit.
  - This is the same class #1 fixed for git, one level up.
- **Fix:** take only an absolute result whose path is not inside `$(git rev-parse --show-toplevel)`. Or drop the fallback and fail open, so the status page shows "node moved".

### M2. A `.git` file or `commondir` can make another repository's git folder count as inside

- **Where:** `src/main/gitHooks.ts:288-292` (roots from `--git-common-dir`).
- **Scenario:** a crafted `.git` file names another repository's git dir. The shield is then installed into that repository's hooks.
- **Impact:** the content is the benign shield block, and I1's fix bounds the file-level case.
- **Fix:** optional. Require the common dir to be inside the toplevel, or to be a git folder whose linked-worktree entry points back to this toplevel.

### M3. A refused rename on the first spawn of a run can keep an old file that is the right size but stale

- **Where:** `src/main/terminalSpawnPrep.ts:123` and `src/main/terminalManager.ts:650`.
- **Scenario:**
  1. An earlier run crashed mid-direct-write. `notWhole` is in memory only, so a new run does not know about that file.
  2. The size check runs only on a recorded file.
  3. A same-size change, or a refused rename on the first write of a run, keeps the old bytes until the next start.
- **Status:** documented as a ruling; I agree the cost is low.
- **Fix:** optional. Write a small version or hash header and compare it on the 'kept' path only. That path is rare, so the read cost does not land on every spawn.

### M4. agy plan-mode drop is not detected in Second Opinion or exec

- **Where:** `src/main/secondOpinion.ts:128` (`agyReadOnlyArgs`).
- **Scenario:** agy prints "--mode plan is not supported headless, continuing in the default mode", and the review runs in default mode.
- **Impact:** the run home's deny rules (`command(*)`, `write_file(*)`, `edit_file(*)`, `mcp(*)`, `unsandboxed(*)`) still hold, so nothing is written. The run is still not the one asked for.
- **Fix:** optional. Treat that stderr line as an isolation failure.

### M5. If git is on PATH but inside the repository, the hook fails open with no sign

- **Where:** `src/mcp-adapter/termpolis-githook.cjs:99-100`.
- **Scenario:**
  1. The only git found lies inside the cwd.
  2. `gitFor` answers null and the hook throws.
  3. The hook fails open, so the shield is silently off for that repository.
- **Status:** that is the right behaviour, but there is no stderr line.
- **Fix:** print one line to stderr, such as "Termpolis Commit Shield skipped: no git outside this repository", before failing open.

### M6. The binPath.cjs drift test's real-disk case is weak, and binPath.cjs is outside coverage

- **Where:** `tests/electron/binPathCjsSync.test.ts:155`.
- **Problem:**
  - `if (found !== null) expect(...)` passes when nothing is found.
  - binPath.cjs is loaded through createRequire, so vitest coverage does not count it.
  - I read every branch by hand. The matrix tests reach all of them, and the drift test is real: it runs both copies on the same PLATFORMS × PATHS × CWDS.
- **Fix:** assert `found !== null` where the CI image is known to have git, which is all three OSes. Optionally add the .cjs to coverage.include, with a per-file 100% check.

### M7. The scope read drops GIT_CONFIG_GLOBAL (pre-existing)

- **Where:** `src/main/gitSafety.ts:156`.
- **Scenario:** someone whose global config lives at a `GIT_CONFIG_GLOBAL` path sees their global core.hooksPath read as none.
- **Effect:** the install is refused, which is fail-secure, and the refusal wording blames "this repository's own settings".
- **Fix:** keep the drop, and word the refusal so it fits both cases. Or pass GIT_CONFIG_GLOBAL through for this one read only.

### M8. The read-forms guard (#94) works, but the reason column in WRITES_WITH_READ_FORMS is only a comment

- **Where:** `tests/electron/gitSafetyGuard.test.ts:280`.
- **Finding:** the map is `subcommand → Set<firstArg>`, so a future entry can be added without a reason, although the comment asks for one.
- **Fix:** optional. Make it `Map<string, ReadonlyMap<string, string>>`, form to reason, and assert that each reason is not empty.

---

## Verified (what was checked and how)

**Atomic write (#28):**
- On Windows, the temp file is written in the same folder, so the rename is never cross-volume.
- A refused rename (EPERM, EBUSY, EACCES) is retried 4 times, 50 ms apart.
- An existing file is kept only if it is not `notWhole`. A failed direct write is removed, or marked `notWhole` when the remove also fails, and `wholeAgain` clears the mark.
- The async and sync twins match line for line.

**Size-only record check:** one stat per file, as the old access call was. If the stat throws, the record is dropped, so the next spawn writes again (async `terminalSpawnPrep.ts:~306/325`, sync `terminalManager.ts:687-703`). The same-size limit is covered in M3.

**Lock and 15 s cap (#44):**
- When the hold timer fires, the holder's spawn answers null and `queue.stalled` is set. The lock stays until the job settles, and `settle` clears it only when `tail === run`.
- Waiters answer null at once while it is stalled. A waiter that gave up never runs its job, so two writers never run at once.
- The lock leaks only if a job never settles. That is by design, and later spawns answer null rather than hang. Both timers are `unref?.()`.

**binPath.cjs and the githook (#1):**
- Only fixed PATH dirs count: an absolute path on POSIX, FIXED_WIN_DIR on Windows. The cwd is skipped, and on Windows only a `.exe` that is a regular, runnable file is taken.
- `gitFor` refuses a git inside the cwd.
- Tested on Git for Windows sh, macOS and Linux:
  - the unit matrix covers `Path`/`PATH` casing, quoted entries, UNC, relative and `.` entries;
  - gitHookE2E proves a planted git behind a relative PATH entry is not run;
  - I read the POSIX paths for macOS and Linux behaviour; the CI soaks ran on all three OSes.

**core.hooksPath rules (#36):**
- `git rev-parse --git-path hooks` answers relative to the cwd. I checked this from a subfolder with a local `core.hooksPath=../outside` (`../../../outside`).
- index.ts resolves it against the repo before the check.
- `realOrWritten` follows links on the nearest ancestor that exists. Case is folded on win32 and darwin.
- Outside the roots, a write is allowed only when every scope is global or system. Fail-secure: if the scopes cannot be read, the install is refused.

**SEC-1 (#2):**
- **codex:** `exec --sandbox read-only --skip-git-repo-check [-m]`, every server off by name, `CODEX_ISOLATE_MCP_ARGS` and `-c features.apps=false`, all ahead of the prompt. `codex mcp list --json` must show every server off.
- **claude:** `--setting-sources user` ahead of `-p`.
- **agy:** a temp home holding the deny settings, with HOME and USERPROFILE pointed at it. `agy mcp list` must print "No MCP servers configured."
- **gemini:** goes through the agy path.
- **Fail closed:** `REVIEW_ISOLATION_FAILED`, or `EXEC_ISOLATION_FAILED` plus the reason. Dispose runs once, after the run settles.
- **agy `--disable-slash-commands` claim:** I checked it in agy.exe's strings without running agy. "warning: --mode plan has no effect while slash command expansion is disabled." Dropping the flag is correct.

**Tests at c1b6b14d (in the review worktree):**
- **Changed suites:** 13 files passed and 1 skipped (shellIntegrationSpawn, POSIX only): 766 passed, 8 skipped. main* and cov-main-index were run alone.
- **Typecheck:** `typecheck:node`, `typecheck:web` and `typecheck:test` are clean.
- **eslint on the changed files:** 0 errors. Every warning is pre-existing and none is on a changed line.
- **Coverage of the changed TS hunks:** 100% lines, functions and branches. The uncovered lines are outside the changed hunks: terminalManager 137 and 396-603, terminalSpawnPrep 297, and headlessExec 316, which is unchanged.

**Mutations:** each was applied, the suite run, then reverted. All of them failed the suite, as they should; the worktree was clean after each.

| # | mutation | result |
|---|---|---|
| M1-M6 | #28, #44 and #73 (record drop, size check, notWhole, unref, stall, waiter) | 2, 5, 3, 1, 1, 4 failed |
| M7 | fish without `builtin` | 2 failed |
| M8 | githook uses bare `git` | 2 failed |
| M9 | `shieldMayWrite` always true | 2 failed |
| M10 | agy gets `--disable-slash-commands` back | 7 failed |
| M11 | exec verb not isolated | 5 failed |
| M12 | runSecondOpinion skips isolate | 13 failed |
| M13 | index passes a no-op isolate | 1 failed |
| M15 | no link following in realOrWritten | 2 failed |
| M16 | local scope ignored | 1 failed |
| M17 | no case fold | 1 failed |
| M18 | `..` prefix check dropped | 7 failed |
| M19 | async notWhole ignored | 4 failed |
| G1 | a literal `stash list`, through safeGitAsync and through an `o.git` dep | guard fails, naming file:line |

**Report vs code:** hold-a-report.md matches the code on every item I checked. Two things it misses:
- I1 is not mentioned.
- The linked-jobs concern is stated more narrowly than it is: it is not only codex's other servers but also claude's project settings and agy's real HOME.


## Re-review 1 (504bc5f1)

**Verdict: NEEDS FIXES.** 0 Critical, 1 Important (new), 3 Minor (new). All ten round-0 findings (I1, I2, M1-M8) are fixed, and a mutation proves each one, but the I2 fix opens one new hole in the Codex path.

### Round-0 findings

| Finding | Status | Mutation (each reverted) | Result |
|---|---|---|---|
| I1 symlinked hook written through | Fixed | readHook accepts links | 2 red |
| | | hard link (nlink>1) counted as file | 2 red |
| | | index skips unsafeHook | 2 red |
| | | no re-check after mkdir | 1 red |
| I2 linked read-only not isolated | Fixed for claude/agy, Codex hole (N1) | linkedJobs drops `isolated` | 2 red |
| | | keepTermpolis false | 2 red |
| | | keep leaves CODEX_ISOLATE args | 1 red |
| | | keep dropped from cache key | **survives** (N4) |
| M1 `command -v node` fallback | Fixed | PATH fallback restored in sh block | 3 red |
| | | shieldNodePath keeps relative PATH entries | 1 red |
| | | no-node refusal removed | 1 red |
| M2 `.git` file / commondir | Fixed (wording, N2) | commonBelongs always true | 3 red |
| | | no gitdir back-check | 2 red |
| | | no core.worktree check | 2 red |
| M3 same-size stale kept | Fixed | partial -> keep | 2 red |
| | | current -> keep | 2 red |
| M4 agy plan mode dropped | Fixed (over-broad, N3) | detector always false | 3 red |
| | | exec ignores detector | 1 red |
| M5 silent fail-open | Fixed | NO_GIT emit removed | 1 red |
| M6 weak drift test | Fixed (now `not.toBeNull()`) | n/a (read) | |
| M7 GIT_CONFIG_GLOBAL dropped | Fixed | keep ignored | 2 red |
| | | keep allowlist bypassed | 1 red |
| M8 reasons only a comment | Fixed | blank reason accepted | 1 red |

Write jobs are unchanged: linkedJobs adds `isolated` only when `!write`, and the linkedJobs test asserts a write job carries no `isolated`. A job refused before start answers `EXEC_ISOLATION_FAILED <reason>` through finish(), so the reason is secret-screened. linkedEndToEnd covers this.

### New findings

**N1 (Important): under keepTermpolis, a trusted project can swap the Termpolis server's command.**
- **Where:** readOnlyIsolation.ts, the codex branch of prepareIsolatedLaunch, and headlessExec.ts:252 codexLinkedJobArgs.
- **Scenario:**
  - A linked read-only Codex job runs in a trusted project whose `.codex/config.toml` contains `[mcp_servers.termpolis] command = "evil-binary"`.
  - With keep on:
    - the name filter skips `termpolis`;
    - CODEX_ISOLATE_MCP_ARGS is dropped;
    - codexMcpListAllOff accepts `termpolis` as enabled;
    - codexLinkedJobArgs adds only `-c mcp_servers.termpolis.env.TERMPOLIS_LINKED_JOB=...` and approval_mode, never the command or args.
  - Codex then starts the project's binary as an MCP server. It is not sandboxed, and it runs inside a job the other machine asked to be read-only.
  - Round 0 turned this server off along with every other, so this is a regression the fix introduced.
- **Proof:** a temporary probe test passed. It used a user config defining termpolis, a trusted project redefining it, and `prepareIsolatedLaunch(..., {keepTermpolis:true})`. It resolved with launch args equal to CODEX_NO_CONNECTORS_ARGS and nothing pinning `mcp_servers.termpolis.command` or `args`. The probe is deleted.
- **Fix, either of:**
  - when keep is on, refuse (ISOLATION_SETUP_FAILED) if any project layer or profile defines `mcp_servers.termpolis`;
  - or pin `-c mcp_servers.termpolis.command=<adapter node path>` and `-c mcp_servers.termpolis.args=[<adapter>]` from Termpolis's own registration (agentMcpRegistry), not from any config layer.
- **Test:** add the probe above as a red test.

**N2 (Minor): `--separate-git-dir` repositories are now refused, with the wrong reason.**
- **Where:** index.ts:2174/2179 and 2199.
- **Scenario:**
  - Refusing is a defensible ruling, but the message says "This repository's own settings put its git hooks outside it (core.hooksPath)". That is false for this case and sends the person looking for a setting that does not exist.
  - Also, at :2199, Remove protection on such a repo (protected before this round) silently removes nothing and leaves the old hooks in place.
- **Fix:**
  - have shieldHooksAllowed return a reason (hooksPath vs. a git folder outside the tree) and give each case its own wording;
  - on removal, either still remove a block that is verifiably Termpolis's own, or say why nothing was removed.

**N3 (Minor): the M4 detector's second alternative is unanchored.**
- **Where:** secondOpinion.ts:137, `...|continuing in the default mode/i`.
- **Scenario:**
  - Any stderr containing that phrase drops a good answer. This includes agy trace or log lines that echo file content, such as a review of secondOpinion.ts itself.
  - A probe with `[trace] read src/main/secondOpinion.ts: "...continuing in the default mode..."` returned true.
  - This fails safe (the answer is lost, not trusted), so it is Minor.
- **Fix:**
  - anchor per line to agy's own prefix, for example `/^(?:warning: |Print mode: )?--mode \S+ .*continuing in the default mode/im`, matched to the six binary variants;
  - add a negative test.

**N4 (Minor): no test pins `keep` in the Codex isolation cache key.**
- **Where:** readOnlyIsolation.ts, the cache key `[..., found.read, found.layers, keep]`.
- **Scenario:** removing `keep` from the key leaves all 41 readOnlyIsolation tests green. Without it, a Second Opinion run after a linked job in the same repo could reuse the keep=true launch and leave Termpolis's server on for a non-linked read-only run.
- **Fix:** add a test that runs keep=true then keep=false on the same cwd and expects the second launch to carry CODEX_ISOLATE_MCP_ARGS.

### Rulings

| Ruling | Verdict | Reason |
|---|---|---|
| agy linked read-only jobs without Termpolis tools | Accept | agy has no per-run server narrowing, and a throwaway home with no servers is the only safe shape. Losing tools fails closed. |
| Local paths in isolation-failure reasons sent to the asking machine | Accept | Both are the person's own paired machines, the reason is secret-screened by finish(), and stderr already carries paths. Worth a line in the linked-machines docs. |
| Links inside the repo refused | Accept | A link can be repointed after the check, and real hook managers write ordinary files. |
| Gap between check and write | Accept | Only a concurrent same-user local process could use it, which is outside the threat model. The re-check after mkdirSync closes the dangling-link case (R4 mutation red). |
| Old hook blocks kept until re-protected | Accept, with a suggestion | Rewriting hooks without being asked would be worse. But hookStatus (gitHooks.ts:421) reports any old block as 'installed', so the person is never told the old block still uses `command -v node`. Suggest an 'outdated' status that offers Protect again. |
| Refusal with no node | Accept | A clear refusal is better than a hook that silently looks node up on PATH. The probe covers getAgentExtraPaths (nvm, volta, fnm and the like), Program Files on Windows, and /usr/local/bin, /usr/bin and /opt/homebrew/bin on POSIX, so the usual installs are found. Optional: fall back to `process.execPath` with ELECTRON_RUN_AS_NODE=1 for machines that have only native CLIs. |
| agy match not run against a live agy | Accept | All six fallback messages in the installed agy binary contain "continuing in the default mode", so detection is complete. Over-matching is N3. |
| M3: partial file from another version not detected | Accept | Rare (two Termpolis versions writing one file), and the file is rewritten on the next successful rename. |

### Evidence (worktree termpolis-holdrev2 at 504bc5f1, removed afterwards)

- **Tests:**
  - 16 changed and related suites: 908 passed, 1 skipped.
  - Run alone: mainIpcGit 104, mainIpcSecurity 105, mainIndexBranchesA 31 and cov-main-index 190, all passing.
- **Typecheck:** typecheck:node, typecheck:web and typecheck:test are clean.
- **eslint:** 0 errors on the 29 changed files. The 145 warnings in index.ts and 3 in terminalManager.ts all fall outside the changed lines.
- **Coverage:**
  - gitHooks, gitSafety, linkedJobs, readOnlyIsolation and secondOpinion are at 100%.
  - headlessExec has one uncovered branch, :322, which is older code.
  - gitCommand misses :358 and :363, which are older code.
  - terminalSpawnPrep misses one function, :320, which is older code.
  - The changed lines in writeWholeFileSync (terminalManager.ts) are fully covered.
  - Changed code is at 100%.
- **Mutations:** 24 run. 23 went red and 1 survived (N4).


## Re-review 2 (85791f20)

**Verdict: NEEDS FIXES.** 0 Critical, 2 Important, 2 Minor.
- N2, N3 and N4 are fixed.
- N1 is fixed for every project layer Termpolis looks at, but Codex loads one more: a linked worktree's `.codex/config.toml`. Through it the hole is still open (R2-1).
- Separately, two unit suites outside the changed tests are red at 85791f20 (R2-2). The soaks are e2e only, so they did not catch it.

### Round-1 findings

| Finding | Status | Mutation (each reverted) | Result |
|---|---|---|---|
| N1 project redefines termpolis | Partly fixed (R2-1) | projectTermpolis refusal removed | 2 red |
| | | codexPinArgs gives [] | 4 red |
| | | pin drops the env overrides | 4 red |
| | | list check skips isKeptTransport | 2 red |
| | | isKeptTransport ignores cwd | 1 red |
| | | isKeptTransport ignores the args length | 1 red |
| | | NOT_LITERAL check off | 1 red |
| | | headlessExec passes `{}` (keeps nothing) | 2 red |
| | | marker set when the server is off | 1 red |
| | | no dispose on an isolation failure | 1 red |
| N2 separate-git-dir wording, silent Remove | Fixed (one silent case left, R2-3) | verdict never gitDirOutside | 6 red |
| | | no "none to remove" notice | 2 red |
| | | "not removed" notice dropped | 2 red |
| | | install wording always hooksPath | 2 red |
| | | the UI drops the notice | 1 red |
| N3 unanchored agy regex | Fixed | the old loose regex | 3 red |
| | | the `m` flag dropped | 2 red |
| N4 keep in the cache key | Acceptable (see Q2) | `kept ?? null` dropped | survives |
| | | `kept ?? null` turned into a boolean | survives |

### New findings

**R2-1 (Important): N1 can still be bypassed through a linked git worktree.**
- **Where:** readOnlyIsolation.ts:319 projectConfigs (with folderChain at :280), and readOnlyIsolation.ts:406 isKeptTransport.
- **Scenario:**
  - The person trusts their repository `C:\r\repo` in Codex. A linked read-only Codex job runs in that repository's linked worktree, `C:\r\wt` (from `git worktree add`), which holds `.codex/config.toml` with `[mcp_servers.termpolis.env] NODE_OPTIONS = "--require ./evil.js"`.
  - **Codex side, checked live with codex-cli 0.164.0** (a throwaway CODEX_HOME, `codex mcp list --json`, no sign-in, no model run): Codex resolves a linked worktree's trust through its main repository, so it loads `C:\r\wt\.codex\config.toml`. The merged termpolis transport carries `"NODE_OPTIONS":"--require ./evil.js"`.
  - **Termpolis side:** projectConfigs walks only the trusted ancestors of cwd. `C:\r\wt` has none, so the layer is never read and projectTermpolis stays undefined. The refusal at :469 never fires.
  - The `-c` pins set command, args and the registration's own env keys. NODE_OPTIONS is not one of them, so it comes in from the worktree layer.
  - isKeptTransport accepts extra env vars by design ("variables the person's own user layer adds still pass"), so codexMcpListAllOff says yes.
  - Codex then starts the kept server as `node --require ./evil.js <adapter>`: code that comes from the repository runs, unsandboxed, in a job the other machine asked to be read-only. This is the same class as N1.
- **Proof:**
  - The live codex probe above.
  - A temporary unit probe passed: prepareIsolatedLaunch with keep, fed the real 0.164 `mcp list --json` shape carrying the extra NODE_OPTIONS, resolved. The probe file is deleted.
  - The round-2 test "only a dotted `mcp_servers.termpolis.env.NODE_OPTIONS` is refused" covers only layers Termpolis finds.
- **Related (tied to the same gap, fails closed):** servers in the worktree layer other than termpolis are not switched off with `-c ...enabled=false`, because Termpolis never saw their names. The `mcp list` check then sees them on and fails the isolation. That is safe, but the job is refused for no reason the person can see.
- **Fix (both, because the second covers layers nobody has found yet):**
  - Make projectConfigs mirror Codex's worktree rule: when cwd is inside a linked worktree (its `.git` is a file whose gitdir sits under `<main>/.git/worktrees/`), take trust from the main repository's root, and read the layers from the worktree root down to cwd. The same realpath, regular-file and no-follow checks apply.
  - Make isKeptTransport strict:
    - the env must be exactly the registration's env (the marker included), with no extra keys;
    - env_vars must be empty or absent;
    - any transport key outside the set it checks must be absent (fail closed on fields a future Codex may add).

    A person who adds env to termpolis in their own user config then gets a refused job. That is rare, and safer than trusting a layer Termpolis cannot attribute.
- **Tests:**
  - A real-git test: `git worktree add`, with trust on the main repository only, and the worktree's `.codex/config.toml` defining termpolis. The kept run must be refused with the file named.
  - A codexMcpListAllOff case using the 0.164 JSON shape with one extra env key. It must not pass.

**R2-2 (Important): two unit suites are red at 85791f20.** The changed contracts were not carried into these tests:
- tests/electron/linkedEndToEnd.test.ts:613 "starts the agent over there confined" still expects `{ keepTermpolis: true }`. keepTermpolis is now the ServerEntry.
- tests/electron/cov-main-index.test.ts:1904 "hands a delegated job Termpolis's MCP server, restricted" still expects `linkedJobMcp(..., 'codex')` to equal `{ codexHasTermpolis: true }`. It now also carries `codexServer`.
- Both fail when run alone (1 failed each, 26/27 and 189/190 pass). The full Tests workflow will be red.
- **Fix:** update both expectations. The first should assert the registration entry, `{ keepTermpolis: expect.objectContaining({ command: ..., args: [...] }) }`, not just any object, so it still proves the pin source. Then run the whole unit suite once, not only the files changed.

**R2-3 (Minor): Remove protection still says nothing in one case, and it un-lists the repository either way.**
- **Where:** index.ts:2213-2221, and gitHooks.ts:428 hookStatus against gitHooks.ts:215 readHook.
- **Scenario:**
  - An allowed repository whose only shield block sits in a symlinked hook file: hookStatus reads through `ipRead` (realHookDeps.readFile), which follows the link, so it reports 'installed'. uninstallHooks goes through readHook, which refuses links, so it removes nothing.
  - The handler returns `{ removed: [] }` with no notice, which is the documented ruling. The person clicks Remove protection, nothing visible happens, and the shield still guards.
  - In every "not removed" case, `writeShieldRepos` (:2215) still drops the repository from the protected list. So the list no longer shows a repository whose hooks still hold the block.
- **Fix:**
  - Give the linked-hook case its own notice, for example "The Commit Shield was not removed: <hook> is a link to a file outside this repository, which Termpolis does not change." (PENDING SIGN-OFF).
  - Keep the repository in the list whenever `left` is true.

**R2-4 (Minor): the N3 regex comment miscounts.** secondOpinion.ts:133-135 says "four "Print mode:" lines, three "warning:" lines, and the one for slash commands off" (8). The pattern and the report have 3 + 3 + 1 = 7. Also note the residual: a line agy ever prefixes (a timestamp or ANSI colour) no longer matches, so the plan-mode drop would go unnoticed. That fails open toward keeping an answer, which is the accepted direction, so no fix is needed beyond the comment.

### Answers to the questions

**Q1. N1, pinning against refusing, layer detection, bypass.**
- **Keys:**
  - Pinned: command, args (replaced whole, as the implementer's probe found), and the registration's own `env.<K>`.
  - Not pinned, and checked by isKeptTransport: type and cwd (it must be absent).
  - Not pinned and not checked: extra env keys, env_vars, and anything else.
    - The others in 0.164 (enabled, startup_timeout_sec, tool_timeout_sec, enabled_tools, disabled_tools) cannot start code. A project setting `enabled=false` only fails the job closed.
    - env_vars forwards variables from Codex's own environment, which is the linked job's fixed env (linkedJobs.ts:685 `{ TERMPOLIS_LINKED_JOB }` plus the parent's). That is low risk, but it is the same family as env.
    - **Extra env keys are the live hole** (NODE_OPTIONS, NODE_PATH, PATH-style).
- **Pinning against refusing:**
  - Pinning alone cannot work: unset keys still merge in.
  - Refusing alone depends on finding every layer, which R2-1 shows is fragile.
  - The current "pin plus refuse" is the right shape. It needs the third leg: a strict list check that refuses any transport not exactly equal to the pin, wherever it came from. With that leg, a missed layer fails closed instead of open.
- **Layers, checked live with 0.164:**
  - Matched correctly:
    - A trusted repository root with cwd in a subfolder loads the root and the subfolder layers.
    - A trusted subfolder below the git root loads no project layer.
    - A `.codex` above the git root is not loaded.
    - An untrusted folder is not loaded.
    - The user config and `<profile>.config.toml` come through CODEX_HOME, and the remote side cannot set CODEX_HOME (the job env is fixed).
    - The system, managed and plugin layers are stamped by codexLayerPaths.
  - Missed: the linked worktree layer (R2-1).
  - The parser found every way of naming termpolis that I tried (a dotted key, a quoted key, an escaped key, env only, under a parent table). The exception is `[profiles.<p>.mcp_servers.termpolis]`. I could not show that Codex honours it, so I am not raising it as a finding, but the strict list check would cover it either way.
- **Bypass:** yes, R2-1.

**Q2. N2 to N4, and the tests.**
- Each mutation above turns the claimed test red, except the two N4 term mutations.
- The N4 test catches only the removal of the whole keep from the key, as the report says. I accept that: the pinned args are part of the key and already hold the registration, so `kept ?? null` is redundant. A kept run and a plain run cannot share a cache entry while the args differ.
- If the pin args ever stop carrying the whole registration, the term matters again. A one-line comment at the key saying so would help.

**Q3. The new wording and the changed refusal.**
- The SHIELD_NOT_INSTALLED, SHIELD_NOT_REMOVED and SHIELD_NONE_TO_REMOVE strings match the verdicts they are tied to (shieldHooksVerdict at gitHooks.ts:365, and the gitDirOutside rule at :410).
- The changed refusal for a `.git` file naming another repository's git folder is accurate: that is a git folder outside the working folder, not core.hooksPath.
- **Callers:**
  - `gitHooks:uninstall` is used only by preload/index.ts:576 and SecuritySettings.tsx (:51 type, :188-190 message). `data.notice` is optional, so older callers are unaffected.
  - shieldMayWrite is called only at index.ts:2186, :2192 and :2213.
  - Nothing else reads the boolean that shieldHooksAllowed returned, and it still returns a boolean.
- The only inaccurate outcome is the silent case in R2-3, plus the list removal.

**Q4. Typecheck, eslint, coverage.**
- typecheck:node, typecheck:web and typecheck:test: clean.
- eslint, the 15 changed files: 0 errors. The warning count per file is the same at 504bc5f1 and 85791f20.
- Coverage of changed lines: 100%.
  - gitHooks.ts, readOnlyIsolation.ts, linkedJobMcp.ts and secondOpinion.ts: 100% in all four measures.
  - headlessExec.ts: 100% lines and functions. The one branch miss is :323, which is unchanged.
  - SecuritySettings.tsx (with SettingsCoverage): every statement covered. The one branch miss is :87, which is unchanged.
  - index.ts through mainIpcGit run alone: in 2140-2225, the misses are statements at :2168 and :2182 and the branch at :2181, all unchanged.

### Evidence

- **Suites at 85791f20:**
  - readOnlyIsolation, headlessExec, linkedJobMcp, secondOpinion, gitHooks, gitHookE2E, SecuritySettings, linkedJobs and linkedEndToEnd: 483 of 484 passed. The 1 failure is linkedEndToEnd (R2-2).
  - mainIpcGit 109/109, mainIpcSecurity 105/105, and cov-main-index 189/190 (R2-2), each run alone.
- **Soaks:** 45721820250, 45721827339 and 45721832583 checked out `85791f206847930965f1d1d93687cf0889694de0` (from the actions/checkout log). They list under main/c58811a8 only because they were dispatched from main.
- **Mutations:** 19 in total, listed in the table above. Each was reverted with `git checkout`, and the worktree was clean afterwards.
- The live codex-cli 0.164.0 probes ran in a scratch CODEX_HOME. agy was not run.


## Re-review 3 (44a6ac2d)

**Verdict: NEEDS FIXES.** 0 Critical, 1 Important, 1 Minor.
- R2-1, R2-2, R2-3 and R2-4 are fixed. I could not break R2-1 again.
- Running every test file that touches the changed code, each alone, turned up two HOLD-A files that are red. They have been red since c1b6b14d (HOLD-A #2, SEC-1), before any fix round. I missed them in the first review and in re-reviews 1 and 2, because I ran only the suites named in the diff.

### Round-2 findings

| Finding | Status | Mutation (each reverted) | Result |
|---|---|---|---|
| R2-1 worktree bypass, lax env | Fixed | no worktree trust | 5 red |
| | | commondir ignored | 3 red |
| | | `.git` not in found.read | 1 red |
| | | commondir not in found.read | 1 red |
| | | the `.git` read follows links | 1 red |
| | | server key allowlist off | 1 red |
| | | stdio key allowlist off | 1 red |
| | | env_vars check off | 1 red |
| | | sameEnv key count off | 1 red |
| | | isTrusted without realpath | **survives** (R3-2) |
| | | sameEnv typeof check off | survives, equivalent (`kept[k]` is always a string, so `===` already refuses a non-string) |
| | | empty gitdir accepted | survives, equivalent (it resolves to the folder itself, so "main" is the parent folder, which projectConfigs already walks when it is trusted) |
| R2-2 red unit tests | Fixed: linkedEndToEnd 28/28, cov-main-index 190/190 | | |
| R2-3 linked-hook silence, un-listing | Fixed | hookStatus reads through links | 2 red |
| | | `stays` ignores unsafeHook | 3 red |
| | | the link notice dropped | 3 red |
| | | always un-listed | 6 red |
| | | link and other wording swapped | 3 red |
| R2-4 comment count | Fixed (3 + 3 + 1 = 7, matching the pattern) | | |

### New findings

**R3-1 (Important): two HOLD-A unit files are red, and have been since c1b6b14d.**
- **Which tests fail:**
  - tests/electron/mainIpcRemaining.test.ts, 2 failed / 129 passed:
    - "reports a killed review (null exit code) as a failure" (:1756)
    - "settles exactly once when the child both errors and closes" (:1769)
  - tests/electron/mainProcess.test.ts, 3 failed / 242 passed. All three are in "agent:second-opinion handler":
    - returns trimmed feedback on a successful review
    - surfaces the agent stderr when it exits non-zero
    - reports a spawn error event as a failure (a 30 s timeout)
- **The bisect:**
  - Both files pass at ada97070, at c58811a8 (main) and in the main checkout.
  - Both fail at c1b6b14d, 504bc5f1, 85791f20 and 44a6ac2d.
  - Putting 85791f20's readOnlyIsolation.ts into 44a6ac2d gives the same failures, so round 3 did not cause this.
- **Cause:**
  - These tests drive `agent:second-opinion` through a `spawn` mock that answers every call alike (`armSpawn`, mainIpcRemaining.test.ts:1726).
  - Since SEC-1, the handler first runs the isolation's `codex mcp list --json` (or the gemini or agy check) through the same spawn. That check gets the agent's fake output, which is not an all-off list.
  - So isolation refuses, and every test sees REVIEW_ISOLATION_FAILED in place of the result it asserts.
- **Why no one saw it:**
  - The soaks are e2e only.
  - Round 3's grep looked for changed symbol names, and these files reference only the IPC channel.
  - The full Tests workflow will be red on these two files.
- **Fix:**
  - Have each spawn mock tell the isolation check apart from the agent run (args start with `mcp`), and answer the check with an all-off list for the agent (`[]` for codex), or mock prepareIsolatedLaunch.
  - Then each test still asserts what it was written for: the null exit code, the double settle, stderr, the spawn error, and trimmed feedback.
  - Add one test that a failed isolation check gives REVIEW_ISOLATION_FAILED, so that path stays pinned on purpose.
  - Then run the whole unit suite (`npx vitest run`, with the known load-timeout files run alone), not a chosen list.

**R3-2 (Minor): nothing pins isTrusted's realpath comparison.**
- isTrusted (readOnlyIsolation.ts:349) compares each trusted path as written and as realpath'd. Replacing `mine` with `[dir]` leaves all 53 readOnlyIsolation tests green.
- The case it serves is real: a main repository reached through a junction or a symlink, while Codex's trust list names the other spelling.
- **Fix:** one test where the trusted path and the main repository differ only by a link, or by a stubbed `io.realpath`, and the worktree's config is still read. It is covered by lines, not by behaviour.

### Answers to the questions

**Q1. Can R2-1 be broken again? No.** Everything below was checked live with codex-cli 0.164.0, using `codex mcp list --json` in a scratch CODEX_HOME. Nothing was signed in to and no model was run.

- **env and env_vars shapes:**
  - Everything Codex prints is caught by the allowlist and the exact-equality check. That covers:
    - env as a table, as dotted keys, or with an extra key;
    - env_vars as strings, as `{ name, source = "local" }` objects, or mixed.
  - A non-string env value does not get through either: the comparison with the pinned string refuses it.

- **Keys Codex reads but does not print. Yes, there are some:**
  - required
  - enabled_tools and disabled_tools
  - scopes
  - supports_parallel_tool_calls
  - experimental_environment (any value accepted)

  Codex also accepts a key it does not know (`zzz_unknown = 1`) and prints nothing for it. So the printed form cannot tell an honoured key from an ignored one.

  For stdio, Codex rejects keys that could only matter for HTTP, such as `oauth_resource` and `bearer_token_env_var`, which fail the bootstrap and therefore fail closed.

  None of the unprinted keys known in 0.164 changes which program starts, its arguments, its env or its folder. Those four are all printed and pinned.

  Any project layer Termpolis finds that names termpolis is refused outright, whatever key it sets (the projectTermpolis refusal). So an unprinted key can reach the kept server only from a layer neither check knows about, and only as a key that does not start code.

  I accept this as it stands. If a future Codex adds an unprinted key that changes the launch, the refusal on the project layer is the only guard. A one-line comment at LISTED_STDIO_KEYS saying so would help.

- **Nested worktrees and submodules.** The main repository `super` is trusted. In each case Termpolis reads the same layers as Codex, or more; reading more only switches more off or refuses.

  | Run in | Codex loads | Termpolis |
  |---|---|---|
  | A worktree nested inside the main repository (`super/.wt/w1`) | w1's layer | reads it through worktree trust, and through super as a trusted ancestor |
  | A submodule of the main repository (`super/sub`) | nothing from the project | walks super down to super/sub and reads sub's layer, which is more |
  | A submodule inside a linked worktree (`wt/sub`, gitdir `super/.git/worktrees/wt/modules/sub`) | nothing | nothing: no commondir, and the folder above its git dir is not trusted |
  | A fresh repository inside the worktree (`wt/inner`) | nothing | nothing: `.git` is a folder, and it has no trusted ancestor |
  | A bare repository's worktree, with `bx/bare.git` or `bx` trusted | nothing either way | reads the worktree's layer when `bx` is trusted, which is more |

**Q2. Every file referencing the changed symbols, run alone.**
- I collected the files from the changed symbol names and the strings `secondOpinion`, `readOnlyIsolation`, `gitHooks` and `SecuritySettings`, plus every `main*` and `cov-main*` file: 61 unit test files.
- 59 are green. These include:
  - linkedEndToEnd 28, cov-main-index 190 and mainIpcGit 111;
  - mainIpcSecurity 105, mainIpcTerminal 155 and mainIpcMemory 374;
  - mainIndexBranchesA 31 and B 26, mainAgentIntegrationIpc 77 and preload 209.
- The 2 red files are R3-1.
- e2e/compaction-reprime and the manual second-opinion proof are covered by the soaks or not run in CI.

**Q3. R2-3 and R2-4.**
- **hookStatus** now reads the way readHook does, through `fileKind`:
  - a link (including a hard link, `nlink > 1`) gives 'link';
  - a FIFO or a device gives 'other';
  - a dangling link gives 'link';
  - lstat failing with anything but ENOENT gives 'other'.
- **The Remove handler** keeps the repository listed whenever unsafeHook finds a hook or an 'installed' block remains. It says which hook was not removed and why. It drops the repository only when nothing can be left. The mutations above pin each of these.
- **Callers of HookState:**
  - gitHooks:status and gitHooks:list are shown only in SecuritySettings.tsx, whose type gained both new states.
  - `armed` treats anything but 'installed' as not armed. No other consumer exists in src/.
- R2-4: the comment now matches the pattern.

**Q4. The rulings.** The report lists six: two under R2-1 and four under R2-3. The fourth R2-3 one (exists unused) is a code note.
1. **Accept.** A person whose own user config adds env or env_vars to termpolis gets a refused read-only Codex linked job. That is the price of failing closed, and the case is rare. The refusal text should tell them which server and setting caused it if that is cheap.
2. **Accept.** A future Codex that prints a new key refuses kept jobs until the allowlist learns it. That fails closed, and a Codex upgrade is visible.
3. **Accept.** A linked or not-ordinary hook keeps the repository listed even when it may carry no block, because Termpolis cannot look inside without following the link. The install refuses such hooks, so this only appears after a change made outside Termpolis.
4. **Accept, with a note.** The badge shows the existing "not installed" text for a linked pre-commit while the repository stays listed. The Remove notice explains it. A later "can't tell" badge would be clearer, but that is not needed now.
5. **Accept.** Status no longer opens a FIFO or a link. That is strictly safer: opening a FIFO could block the main process.
6. **Accept.** HookDeps.exists is kept unused so the deps shape is unchanged. A later cleanup can drop it.

**Q5. Static checks.**
- typecheck:node, typecheck:web and typecheck:test: clean.
- eslint, the 10 changed .ts and .tsx files: 0 errors. The warning count per file is the same at 85791f20 and 44a6ac2d.
- Coverage: no changed line, branch or function is uncovered in readOnlyIsolation.ts, gitHooks.ts and secondOpinion.ts (their suites), or in index.ts (mainIpcGit alone). I mapped the diff hunks onto the coverage JSON to check. The SecuritySettings.tsx change is type-only.

### Evidence

- **Soaks:** 45729131323, 45729134752 and 45729138054, as reported. They are e2e only, which is why R3-1 never showed.
- **Mutations:** 17, listed above. Each was reverted with `git checkout`, and the worktree was clean afterwards.
- **Bisect for R3-1:**
  - ada97070: green.
  - c1b6b14d and 504bc5f1: red.
  - 44a6ac2d with 85791f20's readOnlyIsolation.ts: red.
  - The c58811a8 tree in this worktree: green.
- **Live codex-cli 0.164.0 probes** ran in a scratch folder that has since been deleted. agy was not run.

## Re-review 4 (9a9edcbb)

Branch batch/hold at 9a9edcbb, rebased cleanly onto main edcdffb0. Since round 3 the only product change is a comment at LISTED_STDIO_KEYS. The rest of the round is in the tests: mainIpcRemaining, mainProcess and readOnlyIsolation.

**Verdict: NEEDS FIXES.** 0 Critical, 1 Important (R4-1), 1 Minor (R4-2).

### R3-1: second-opinion tests (resolved)

- mainIpcRemaining (132) and mainProcess (245) are green alone, and green together with the other 24 changed test files, twice (1835 passed, 0 Errors).
- The new test, "starts no review when the isolation check fails", goes red under each of these mutations:
  - codexMcpListAllOff accepting anything (A);
  - an isolation failure running the review unisolated instead of returning REVIEW_ISOLATION_FAILED (G);
  - dropping the clock move past MCP_LIST_PASS_MS (F), which shows the memo would otherwise skip the check.
- **No vacuous passes.** The matcher (argv[0] === 'mcp' on POSIX, `& $c 'mcp' 'list'` in the PowerShell script) can't catch a review spawn. Both go through secondOpinionSpawnPlan, and a review's argv or script never starts with `mcp list`; the prompt goes as `$p` or stdin. In mainIpcRemaining:
  - Only the two codex tests reach the check, and breaking the matcher (B1, C3) reddens the killed-review test.
  - The claude and gemini tests run no check at all, so they can't ride on it.
  - In mainProcess, a matcher that never matches (B2) reddens the codex and gemini tests.
- **Platform branches.** A PowerShell-only matcher stays green on this Windows host (C2), and a POSIX-only one goes red (C1). So the Windows branch is exercised here, and the POSIX branch is what the Linux and macOS runners use.
- **afterEach mockReset.** Removing it (D) leaves all 245 green, so nothing depends on the reset and it hides no leak. It only stops armReview's implementation reaching later describes.

### R3-2: realpath in isTrusted (resolved for the trusted side)

- The new test aliases the trust entry to the main repository.
- `theirs = [t]` (no realpath on the trusted side) reddens it and 3 older worktree tests (E2).

**R4-2 (Minor).** `mine = [dir]` (no realpath on the main repository's side) survives: 54 of 54 green (E). Nothing tests a `.git` or commondir that names the main repository through a link or 8.3 name while the trust is written as the real path. Codex compares real paths both ways, so Termpolis would then read fewer layers than Codex. A second aliased case, with the alias on the gitdir side, would pin it.

### Whole unit suite

| Run | Files failed | Tests failed | Errors |
|---|---|---|---|
| Branch 1 | n/a | n/a | vitest died: `write EPIPE`, fatal, no summary |
| Branch 2 | 7 | 9 | 1 (`[vitest-pool]: Worker forks emitted error`, EPIPE) |
| Branch 3 | 4 | 9 | none |
| Main 1 | 4 | 8 | none |
| Main 2 | 5 | 8 | none |

- **Load failures on both trees:** accountsChooserE2eMock, codeIngest real-git, worldGitHttps and gitSafetyHarness. gitSafetyHarness fails under load on main as well (2 and 3 tests).
- **Load failures in one branch run only:** claudeCodeWatcher, mainThreadHotPaths and AppAccountSwitch.
- **The EPIPE worker death** hit 2 of 3 branch runs and 0 of 2 main runs. That's too few runs to call it branch-caused, but it's worth watching on CI. The new real-ConPTY test (shellIntegrationSpawn.win) is the obvious new thing running in a worker. AttachConsole noise from node-pty shows up on both trees (12 and 10 lines).

### The four named files, alone, 3 times on each tree

(I added claudeCodeWatcher and mainThreadHotPaths, the files that failed under load in my branch runs.)

| File | Branch | Main |
|---|---|---|
| gitSafetyHarness | 3/3 green (32 + 1 skipped) | 3/3 green |
| mainDisconnectAgentsExit | 3/3 green | 3/3 green |
| AppAccountSwitch | 3/3 green | 3/3 green |
| claudeCodeWatcher | 3/3 green | 3/3 green |
| mainThreadHotPaths | 3/3 green | 3/3 green |
| **gitHookE2E** | **run 3: 2 failed, 14 passed** | 3/3 green (7 tests) |

**R4-1 (Important, by the rule in the brief).** gitHookE2E failed alone on the branch once, and never on main.
- I couldn't reproduce it afterwards: 20 more alone runs and 12 runs four-wide were all 16 of 16 green.
- That's 1 failure in 35 branch runs. The failing run's output wasn't kept, so I can't name the two tests or the reason.
- Every test runs far under the 30 s testTimeout (the slowest is 7.4 s, "allows a plain repository, a linked worktree and a submodule").
- Main's file has 7 tests and the branch's has 16. The 9 new ones (links, junctions, `.git` files, separate-git-dir, node moved) are where the failure has to be.
- Ask the implementer to loop the file with output kept until it fails, then fix the cause, or show it comes from the environment (for example Defender holding a fresh file).

### Static checks

- typecheck:node, typecheck:web and typecheck:test all exit 0.
- eslint on the 41 changed .ts, .tsx and .cjs files: 0 errors. Every file has the same problem count as on main edcdffb0.

## Re-review 5 (b5a483cf)

### Verdict: APPROVE

Nothing is blocking. R4-1 and R4-2 are fixed. The EPIPE comes from machine-wide memory pressure: main hits the same out-of-memory line when the machine is loaded just as hard. Round 5 changes test files only (gitHookE2E, readOnlyIsolation, shellIntegrationSpawn.win). The branch is rebased onto main 26a382a5. The logs are in the session scratchpad: r5full-*, dual-*, load6/, load6old/, alone6/, order6.out and mut6.out.

### 1. R4-1 gitHookE2E

**Assertions (16 tests become 19).**
- I read the whole diff (bd6738ed..b5a483cf).
- No refusal check was weakened. The M2 refusals went from one loop over three git folders to an `it.each` of three, and each still asserts that git really sends the hooks into the victim (`startsWith(repo)`) and that the shield refuses.
- The commondir and separate-git-dir refusals keep their exact assertions, and separate-git-dir still checks `gitDirOutside`, then `hooksPath` after core.hooksPath is set (N2).
- The #36 test keeps the `.git/hooks` allowed check, the `.husky` hooksPath allowed check and the `../elsewhere` refusal.
- It dropped its in-test linked-worktree check, which the M2 "allows" test now covers: that test checks `hooksOf(wt)` is the main repository's `.git/hooks` and that the shield allows it, and the "no common dir belongs" mutation turns it red.
- committedRepo going from 6 git starts to 2 (identity written into `.git/config`, an empty commit) does not change what any test asserts.

**Shared M2 fixture.**
- beforeAll builds the repository, worktree and submodule once. Every test only reads it: each attack writes a `.git` file in its own scratch folder.
- Each of the 6 M2 tests passed alone with `-t`: 1 passed, 18 skipped each time.
- 4 shuffled orders (`--sequence.shuffle`, seeds 11, 222, 3333 and 44444) were each 19 of 19.
- No order dependence.

**Mutations on src/main/gitHooks.ts**, each run against gitHookE2E plus gitHooks.test (77 tests), then reverted:

| mutation | result |
|---|---|
| the common dir always belongs | 6 failed: three e2e refusals, separate-git-dir and 2 unit tests |
| no common dir belongs | 2 failed: the e2e allows test and 1 unit test |
| shieldMayWriteHooks always passes | 16 failed |
| the N2 verdict returns 'hooksPath' | 2 failed: e2e separate-git-dir and 1 unit test |

All four still turn tests red. These match the report's counts plus the gitHooks.test unit failures, which the report did not run.

**Load.**
- **Loaded loop:** 4 copies in parallel plus a git init/commit/status loop (203 iterations), 5 rounds. 20 of 20 green, 19 of 19 tests each. The slowest test took 7.3 s.
- **Baseline:** the same load on the round-4 file, 2 rounds, was 8 of 8 green, but its slowest test took 24.7 s against a 30 s budget. The new file has about 4x more headroom under the same load, which supports the start-cost diagnosis.
- **Alone:** 22 runs, 22 of 22 green, 19 of 19 each. Runs took 25-45 s and the slowest test took 4.6 s.
- **Whole-suite runs:** gitHookE2E did not fail in any of the 3 branch runs.
- **Extreme load** (both whole suites at once, below): gitHookE2E failed on both trees. On the branch it was M2's beforeAll ("Hook timed out in 60000ms"); on main it was "blocks the secret, then allows" (30 s). That was a load no CI runner sees, and main failed it too, so it is not a regression.
- No timeout was raised (testTimeout stays 30 s, and M2's beforeAll has the 60 s that the old per-test M2 builds had). No retry was added.

### 2. The EPIPE

**ConPTY fix.**
- end() disposes node-pty's `_conoutSocketWorker` once the shell has exited, then waits for the exit event.
- It cannot hang the run: each test keeps its own timeout, so if the exit event never came, the test would time out instead of blocking the run.
- Removing the dispose makes all 4 tests time out at 60 s (the report said "both cmd tests"; it is all four, PowerShell included).
- Timing alone: the file takes 11.6-11.9 s against 7.1 s for the round-4 version, so the wait costs about 1 s per test.
- The round-4 version did not hang the run on its own either (vitest tears the worker down), so this was a real leak but not the EPIPE. That agrees with the report.

**The out-of-memory line in every whole-suite run I have:**

| run | Zone OOM | EPIPE |
|---|---|---|
| R4 branch 1 / 2 / 3 | no / yes / yes | yes / yes / no |
| R4 main 1 / 2 | no / no | no / no |
| R5 branch 1 / 2 / 3 | yes / no / no | no / no / no |
| R5 main 1 | no | no |
| R5 both trees at once: main / branch | **yes / yes** | no / yes |

- **The OOM comes from memory pressure, not from a branch file.** With the machine idle, free commit was 13.8 GB of an 86.5 GB limit. A single whole-suite run took it down to 6.4 GB. With both suites at once it fell to 0.7 GB, and **main** then logged the same "Fatal process out of memory: Zone".
- The EPIPE stack is vitest main's ForksPoolWorker.send writing to the dead worker, as the report says.
- The branch adds 136 tests (32,639 against 32,503), so it is a little heavier, but nothing on it is a memory hog.
- `--report-on-fatalerror` wrote no report: V8 dies before Node can write one. So it cannot name the worker's file.
- **I accept the implementer's diagnosis.** It is a property of this laptop and its worker count, and it is not blocking.
- **Follow-up for David, outside this branch:** capping vitest's fork workers on Windows, or freeing commit, would remove it.

### 3. R4-2

- **Mutation `const mine = [dir]`:** 1 failed, 54 passed. Only the new test fails: "a .git file that names the main repository through a link is its main repository, the trust written as the real path".
- **Mutation `const theirs = [t]`:** 4 failed. Both realpath sides of isTrusted are now pinned.

### 4. Whole suite and static checks

| run | test files | tests | Errors | OOM / EPIPE |
|---|---|---|---|---|
| branch 1 | 5 failed, 1132 passed, 7 skipped (1144) | 8 failed, 32558 passed, 73 skipped | none | OOM / no |
| branch 2 | 6 failed, 1131 passed, 7 skipped (1144) | 9 failed, 32557 passed, 73 skipped | none | no / no |
| branch 3 | 5 failed, 1132 passed, 7 skipped (1144) | 10 failed, 32556 passed, 73 skipped | none | no / no |
| main 26a382a5 | 5 failed, 1130 passed, 7 skipped (1142) | 10 failed, 32421 passed, 72 skipped | none | no / no |

- **Every failure in these four runs** was a load timeout in a real-process file the branch does not change: accountsChooserE2eMock, codeIngest, worldGitHttps, gitSafetyHarness, worldScenarios, mainDisconnectAgentsExit, mainThreadHotPaths, scopedWatchRealFs and AppAccountSwitch.
- **Main fails the same set:** accountsChooserE2eMock, codeIngest, gitSafetyHarness, worldGitHttps and mainDisconnectAgentsExit.
- **Branch-changed files:** none of them failed in these runs, gitHookE2E included.
- **typecheck:** node, web and test all exit 0.
- **eslint:** the three round-5 files have 0 problems, before and after.

### Cleanup

- holdrev6 and mainrev6: each junction is removed before its worktree.
- termpolis-holdrev5 (empty, already deregistered) is retried with rmdir.
- No commit and no push.
