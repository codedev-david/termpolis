# Independent review: Codex on david-linux, 2026-11-23, main at 9dc50530

This review is unverified. Each finding must be checked against the code before it is fixed.

Scope: WPA (55b2ae6c..8089f7ec) and the WPS git safety commits.

## Critical

**C1. An inherited `GIT_CONFIG` makes the filter scan read a different config from the one the display command uses.**
- `git config` honours `GIT_CONFIG` as a file override, but `status` still loads the repository config.
- So if Termpolis inherits a `GIT_CONFIG` pointing elsewhere, the scan can miss a repository-defined filter that the automatic `status` then runs, and the incomplete scan result is cached.
- Fix: strip `GIT_CONFIG`, and repository-selection variables such as `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_COMMON_DIR` and `GIT_CONFIG_*`, from the environment of automatic and display subprocesses. User-initiated writes keep the inherited environment.
- Where: `gitCommand.ts:125`, `gitCommand.ts:148`, `procHost.ts:107`.

## Important

**I2. A primer read before a clear or lock can still reach the AI.**
- The generation check only controls whether a build writes to the cache. Its promise still returns the old text to an Ask that is already waiting, and the lock check runs before the build starts.
- A forced warm can resurrect the cache: it replaces the tracked flight, finishes empty, and leaves no entry or flight for `clear()` to invalidate. The older flight then finishes and refills the cache.
- Fix: keep a cache-wide epoch for `clear()`, and check it before a digest is returned or stored.
- `primerCache.test.ts:254` currently asserts that the pre-clear text reaches the waiting Ask.
- Where: `primerCache.ts:87`, `:164`, `askPrimer.ts:59`.

**I3. On Windows, cancelling an Ask loses the process tree if its wrapper exits first.**
- If the wrapper exits while a descendant still holds stdout or stderr open, the Ask stays pending until `close`.
- Cancel then skips the tree kill because `exited` is true, and the descendant keeps running.
- The test cancels while its fixture is still alive, so it misses this case.
- Fix: kill by the remembered PID regardless, or use a Job Object, and test a cancel after the wrapper has exited.
- POSIX has a related case: a descendant that starts a new session escapes the group signal.
- Where: `secondOpinionDeliver.ts:127`, `:153`, `processTree.ts:82`, `askCancel.process.test.ts:123`.

**I4. An Ask can inherit another Ask's cancellation, or wait behind background work.**
- On a cache miss, an Ask joins any flight for the current generation.
- If that flight is a background warm, the Ask stays on the background lane.
- If it joins a flight that another Ask's cancel has just aborted, it gets `null` and proceeds without a primer.
- Fix: track who owns each flight and whether it was aborted. Skip aborted flights, and promote a warm flight to interactive when an interactive caller starts waiting.
- Where: `primerCache.ts:109`, `:144`, `askRunner.ts:114`.

**I5. The memory search in the UI still goes on the background lane.**
- The `memory:search` IPC handler omits `lane: 'interactive'`, which the MCP search does send.
- Where: `index.ts:2466`, `index.ts:4692`, `memoryHost.ts:392`.

**I6. Git Bash paths with 8.3 segments can get a different project key.**
- `expandShortPath()` probes the raw spelling before the shell-path normalization, so `/c/Users/DAVIDE~1/repo` is never expanded.
- Where: `projectKey.ts:141`, `:161`, `index.ts:4151`.

**I7. The git safety harness can pass when display commands are broken.**
- `driveDisplayPaths()` swallows every guarded command's rejection.
- Fix: assert success and representative output where the fixture supports the command, and assert the specific error where a refusal is expected.
- Where: `gitSafetyHarness.test.ts:98`, `:123`, `:495`.

## Minor

**M8. An empty primer gives an answer with no memory note.** A healthy host whose build returns null produces no `noMemory` reason. Any new wording needs David's sign-off.
- Where: `askPrimer.ts:47`, `WorldAnswer.tsx:200`.

**M9. Cancel drops the world read's response but leaves a posted read running on the world host.** It needs a host-side cancel keyed by call id.
- Where: `worldClient.ts:391`, `:425`.

## Positive

- No user-initiated write (add, commit, pull or push) has lost its filters or hooks.
- The harness checks the staged blob after both a global filter and a repository-local filter run on add.
