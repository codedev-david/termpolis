# PORT1631: v1.63.1 hotfix onto main (2.0 line)

Worktree `C:\Users\DavidEngelhart\repos\termpolis-env`, branch `t28/port1631`, pushed to `refs/batch/port1631`.
Base: first 461e9c15 (PRIMERRACE head); rebased with `git rebase --onto origin/main 461e9c15` onto main 015b7247, which carries PRIMERRACE as 552c6ef2..131bbe75 (same content), WSMAC and the zsh soak fix. The rebase applied cleanly; the hashes below are the rebased ones.

## Resume here

- DONE. Pushed head 29e5cc1e on refs/batch/port1631, on origin/main 015b7247. Not pushed to main.
- Soaks green with 0 failures, 0 retries, 0 flaky on 88cb6456 (29e5cc1e adds only a unit test file).

## Commits

| Port commit | Source | What | Conflicts |
|---|---|---|---|
| 7e7ad1fe | a520d33b | primer: nothing typed into a Claude with the SessionStart memory hook | useAutoPrimer.test.tsx |
| c3ee2a32 | 042cd218 | accounts: "out of usage" clears at the window's end | clean |
| 0a289af7 | fefba4c0 | accounts: re-check on visibilitychange/focus, shared limit helpers | clean |
| ca63740b | dc808638 | primer fix round 2: a failed or empty read types the pointer; e2e | compaction-reprime.spec.ts |
| 92a00f2c | 04fa8e05 | release: version 1.63.1 + two DOCUMENTATION.md notes (main was 1.63.0) | clean, message reworded |
| 9fbbc61c | (new) | Review Minor 1: hook check by the launching account's profile | n/a |
| 91594663 | (new) | Review Minor 2 + fix2 M3: ledger-only async IPC; explicit missing bridge | n/a |
| 92487830 | (new) | fix2 M1 + M2: Codex positive control; tour wait asserts | n/a |
| 88cb6456 | f45dbb48 | release: version 1.63.2 + its primer sentence, verbatim | DOCUMENTATION.md (same line as Minor 1's sentence) |
| 29e5cc1e | (new) | tests: isAgentIntegrationGrantedAsync parity + unusable paths (covers the moved catch) | n/a |

40261b51 skipped (it is main's c7b8639f).

## Conflict resolutions

- **a520d33b, tests/components/useAutoPrimer.test.tsx.** Both sides appended a describe block at the end of the file: main's PRIMERRACE "a shell the OS cannot read, at its prompt" and the hotfix's "a Claude Code with the SessionStart memory hook gets nothing typed". Kept both, main's first, and closed main's block. No product-code conflict: useAutoPrimer.ts merged cleanly.
- **dc808638, e2e/compaction-reprime.spec.ts.** Both sides added helpers at the same place: main's `waitForShellLine` and the hotfix's `hookStatus`/`setMemoryHook`. Kept both. The hotfix's hook-on test was also brought in line with main's first test in that spec: it now waits for the shell's prompt report (`waitForShellLine(termId, false, 30_000)`) before typing node, and for the node line to be taken in when the OS cannot say. Without that it raced PRIMERRACE's prompt-gated flow on main.
- **Behaviour check.** `git diff v1.63.1 HEAD` over every product file the hotfix touched shows only main's own newer changes (accountsIpc's endProcessTree, useAutoPrimer's PRIMERRACE shellAtPrompt/agentGone). Main = 1.63.1 behaviour + main's newer fixes.

## Deferred minors

### Minor 1: the launching account's row (9fbbc61c)

- `profileHookOf(t, view, byHand)` in `src/renderer/src/lib/accountsView.ts`: true/false from `row.connection.hook` for a registered Claude account other than the default profile (a missing folder, `connection: null`, is false); null otherwise (default profile, no account, stale id, another agent's row, changed by hand).
- `claudeHookLoadsMemory(terminalId?)`: the ledger must say connected + hook on (unchanged); then, with a terminal id, a `false` from `profileHookOf` types the pointer. The launch prime and the compaction re-prime pass the terminal's id.
- Why the default row is not consulted: the ledger is what Agent Integration applies to the default profile, and the row's `connection` is only as fresh as the last accounts refresh (the e2e flips the hook mid-session through `agentIntegrationSet`).
- Red evidence: 8 of the 11 new tests failed before the change (4 profileHookOf: not a function; "is false ... lacks the hook", "a launch ... without the hook types the pointer", "a compaction ... is re-primed", "primeOnLaunch asks ... for its own terminal"). The other 3 pin behaviour that must not change. After: 312/312 in the two files.
- DOCUMENTATION.md: one sentence added to the Pre-context primer paragraph.

### Minor 2 + fix2 M3: no sync config reads per launch (91594663)

- New `agentMemoryHookAsync(paths)` in `src/main/agentIntegrationManager.ts`: reads the ledger with fs/promises stat+readFile (shared `readLedgerAsync`, which `isAgentIntegrationGrantedAsync` now uses too) and returns `{connected: isConnected(ledger), primerHook}`. Only when no readable ledger exists does it take `loadLedger` (sync) once, which creates it; any throw answers `connected:false`. New IPC `agents:integration-memory-hook` (`AGENT_INTEGRATION_IPC.memoryHook`), main handler, preload `agentIntegrationMemoryHook`, renderer type.
- `claudeHookLoadsMemory` asks the new channel; it never calls `agentIntegrationStatus` (whose handler runs `statusOf` over every agent config, ~/.claude.json included, synchronously on main).
- Why no renderer cache: main writes the ledger from boot, Settings, the tour, uninstall and the review flow and pushes none of it to the renderer; the e2e itself flips the hook mid-session. A cached answer could type nothing into a Claude whose hook was just switched off (memory silently dropped). One small async file read per launch/compaction is cheap; the sync multi-file read was the cost.
- Red evidence: 12 main-side tests failed first (10 manager: not a function; 2 IPC: no handler). Renderer: with `claudeHookLoadsMemory` pointed back at `agentIntegrationStatus`, 12 useAutoPrimer tests fail; on the new channel all pass. The equivalence tests compare `agentMemoryHookAsync` with `getAgentIntegrationStatus` over 6 ledger states, first-run creation, a change between calls, and unreadable agent configs.
- M3: the missing-bridge test sets `agentIntegrationMemoryHook: undefined` explicitly and asserts it is undefined; a new test pins that the full status is never the fallback.

### fix2 M1 + M2: e2e (92487830)

- M1: new test after the hook-on one: same hook state (asserted on), same terminal-with-node flow, same marker, but a Codex banner. It must receive the re-prime pointer (`memory_primer` in the paste). Codex has no SessionStart hook, so this is the positive control showing the marker is seen and the re-prime fires with the hook on: the zero-paste Claude terminal is the guard's doing. The hook-on test also asserts the guard's input still says `{connected:true, primerHook:true}` after its wait.
- M2: the precondition's 5 s tour poll now ends in `expect(tour.consent).not.toBeNull()` instead of a console.log.
- Helpers `terminalRunningNode`, `compactionAfter`, `firstPaste` hold the shared flow; `hookStatus` reads the new channel (what the guard reads).

### 1.63.2 (88cb6456)

- Cherry-picked f45dbb48 with -x. package.json / package-lock.json 1.63.1 to 1.63.2. Main already carries 1.63.2's code (552c6ef2..131bbe75 match 680a8462..3c045104).
- DOCUMENTATION.md conflicted only because the Minor 1 sentence sits in the same paragraph line. Resolved by keeping ours and replacing the old sentence ("Where the OS can't say from the start (WSL, ...), the pointer is typed as before.") with f45dbb48's text, taken from `git show f45dbb48:docs/DOCUMENTATION.md` by program, not retyped. Word diff vs before: only that sentence changes.

## Verification

- Unit: tests/components + tests/renderer + tests/lib: 336 files, 9520 passed. Touched electron: agentIntegrationManager, mainAgentIntegrationIpc, agentIntegration, ipcChannelSync, preload, mainIpcMemory: all pass (221 + 623). Earlier hotfix set: 9 files, 555 passed. Doc-reading suites (10 files that read DOCUMENTATION.md) on the rebased tree: 1641 passed.
- tsc: web (`--composite false`) clean; test config clean; node: 3 errors, all TS6307, the same 3 as at base.
- eslint on every touched file: 0 errors; the warnings are pre-existing lines (index.ts unused imports/any, preload ShellType, an `any` at agentIntegrationManager.ts:296, a useless escape in mainAgentIntegrationIpc.test.ts:392), none on changed lines.
- Coverage (every test file importing the module, measured per file): agentIntegrationManager.ts 99.33 stmts / 98.84 branches / 100 fn / 99.82 lines, the one uncovered line (477, a readdirSync catch) pre-existing and untouched. useAutoPrimer.ts and accountsView.ts: every changed line is covered; their remaining uncovered lines in this per-file measure (useAutoPrimer 744-794 `agentSourceId`, accountsView 135-136 `workerBlocker`) are unchanged code exercised by suites that reach them through components, so the full-suite gate on Windows CI is the authority there.

## e2e soaks (88cb6456; specs compaction-reprime, session-restore, account-chooser, accounts-ui; copies [1, 2])

| OS | Run | Result |
|---|---|---|
| windows-latest | 45534324974 | success: 13/18/18 passed per job pair, 0 failed, 0 retry, 0 flaky |
| ubuntu-24.04 | 45534334479 | success: 18/13/12 passed + 6 skipped (Windows-only shellAlone describe), 0 failed, 0 retry, 0 flaky |
| macos-latest | 45534343138 | success: 12/13/18 passed + 6 skipped (same), 0 failed, 0 retry, 0 flaky |

The new Codex control and the hook-on test passed in both copies on every OS (Windows: 16.0 s and 7.0 s).

## Concerns

- 29e5cc1e (unit test only) was not soaked itself; it touches no e2e or product file.
- Minor 1 reads `row.connection.hook` from the accounts view, which is as fresh as main's last accounts refresh. A profile's settings.json edited outside Termpolis since then is seen at the next refresh. The default profile goes by the live ledger only.
- Minor 2 keeps one async ledger read per Claude launch and per compaction, with no cache, on purpose (see above).

