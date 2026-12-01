# PORT1631 review: 015b7247..29e5cc1e (refs/batch/port1631)

Reviewed 2026-11-24 against the package `port1631-review-package.diff`, the report `port1631-report.md`, the 1.63.1 originals (`v1.63.0..v1.63.1`) and the 1.63.2 commit f45dbb48. Nothing was committed, pushed or edited apart from this file.

## What was checked, and what it showed

- **The ports are faithful.** `git range-diff` against `v1.63.0..v1.63.1` shows only context and hunk-header drift. The two 1.63.1 commits that were skipped (75a44c46, 9fe80b7c) are already on main with the same patch-ids (1590638c, 6e460c01). The 1.63.2 code is on main (552c6ef2..131bbe75); its patch-ids differ only in test context. `git diff v1.63.1..29e5cc1e` over the product files holds nothing beyond PRIMERRACE and the new follow-ups. PRIMERRACE's `shellAtPrompt` / `agentGone` / osSaidAlone guard in useAutoPrimer and agentLaunch survived the conflict resolution unchanged. The Claude check in `primeOnLaunch` (useAutoPrimer.ts:566) sits after the gate loop and before the delay, as in 1.63.1.
- **Version and docs.** package.json is 1.63.2. The 1.63.2 sentence in docs/DOCUMENTATION.md matches the original word for word. The 1.63.1 hook sentence, the "out of usage" paragraph and the new per-account sentence all match what the code does.
- **`isAgentIntegrationGrantedAsync` gives the same answers** (agentIntegrationManager.ts:1147). With a readable ledger: `consent === 'granted'`. With a missing or unusable ledger it falls through to the sync `isAgentIntegrationGranted`, as before. Anything thrown → false. The new test in 29e5cc1e pins all four ledger states and the throw path.
- **The IPC handler** (`agents:integration-memory-hook`, index.ts ~3692; shared/agentIntegration.ts:88; preload/index.ts:334):
  - It takes no arguments, so there is nothing for preload to validate.
  - The read uses async `stat` + `readFile` and is capped at MAX_CONFIG_BYTES. The result goes through `ledgerFrom(parseJsonObjectText)`.
  - Nothing is cached.
  - A corrupt, oversized or missing file gives null. Any throw gives `{connected:false, primerHook:true}`, the same as `getAgentIntegrationStatus`.
  - The renderer treats every outcome except `connected === true && primerHook === true` as "type the pointer". It fails open toward typing, which is the safe direction.
- **The per-account lookup** (accountsView.ts:118, accountsIpc.ts:825):
  - A row whose folder is missing has `connection: null`, so `hook === true` is false and the pointer is typed. That is correct.
  - The default profile, non-Claude rows, terminals with no account, stale ids and byHand terminals return null, so the ledger decides. See Minor 1.
- **Wake and window-end clearing** (accountsState.ts:45-82, shared/accountLimits.ts):
  - One timer is armed per check, with 250 ms of slack, capped at 2^31-1 and walked in steps beyond that.
  - It is cleared on unsubscribe, and the listeners are removed. `watchAccounts` returns the combined unsubscribe, and App.tsx:929 uses it as the effect cleanup.
  - No leak and no refresh storm.
  - After a clock jump backwards, the next check re-arms from the new `now`. After a jump forwards, `liveLimit` reads `Date.now()` and drops the ended limit on the next render or check.
  - `limitEndsAt` / `cooldownFor` in main (agentAccounts.ts:709-730) and the renderer's `liveLimit` / `limitedOutsideNow` agree.
  - The renderer sites that still read `r.limit` raw (AccountsSettings.tsx:238, AIProfiles.tsx:328, launchAsk.ts:77, limitChooser.ts, swarmRestart.ts) have not changed since v1.63.1. AccountsSettings re-syncs from the store view (line 142), so the watcher's refresh reaches it.
- **The e2e changes don't weaken anything** (e2e/compaction-reprime.spec.ts):
  - The tour wait now asserts `tour.consent` is not null within 5 s, so a late tour answer can no longer turn the hook back on silently.
  - `setMemoryHook(false)` asserts `{connected:true, primerHook:false}` through the same IPC the guard reads.
  - The Claude hook-on test asserts zero pastes over at least 12 s, and asserts the hook status again afterwards.
  - The Codex control has the same hook state, the same running process and the same marker. Only the agent differs. It must see a paste containing `memory_primer` within 40 s.
  - Together with the first test (a Claude with the hook off gets a paste), this proves the hook is why the hook-on Claude gets nothing, and that the marker is seen.
  - `terminalRunningNode` makes the prompt wait and the "OS sees node" checks assertions; they were not assertions before.
  - The spec's own `TERMPOLIS_TEST_AGENT_HOME` keeps the hook switch away from the other specs. Every reader of agent folders honours that variable (agentIntegrationManager.ts:112, accountsIpc.ts:890, agentAccounts.ts:279, accountIdentity.ts:141).
- **Coverage.** I ran the 41 test files that import the touched modules, with v8 coverage on the 7 touched source files, and mapped `git diff -U0` lines onto the uncovered ones:

  | File | Stmts | Branch | Fn | Changed lines uncovered |
  |---|---|---|---|---|
  | main/agentIntegrationManager.ts | 99.33 | 98.84 | 100 | 1161 (stmt + branch) |
  | main/accountsIpc.ts | 99.82 | 99.69 | 100 | none |
  | renderer hooks/useAutoPrimer.ts | 88.81* | 92.38* | 88.24* | 728 (one branch) |
  | renderer lib/accountsState.ts | 100 | 100 | 100 | none |
  | renderer lib/accountsView.ts | 100 | 100 | 100 | none |
  | renderer lib/accountMenu.ts | 93.18* | 92.25* | 94.12* | none |
  | shared/accountLimits.ts | 100 | 100 | 100 | none |

  \* Subset run only. The lines left uncovered (useAutoPrimer 744-794, accountMenu 166-171) are not changed lines, and other suites cover them. The gate is global, set by the `thresholds` key in vitest.config.ts. My agentIntegrationManager figures match the report's exactly. Nothing touched here threatens 97 / 96 / 95 / 96. All 2043 tests passed (7 skipped).
- **ES2020.** The added renderer and shared lines contain no `.at(`, logical assignment, `replaceAll`, `Object.hasOwn`, `structuredClone`, `findLast`/`toSorted` or private fields.

## Findings

### Critical
None.

### Important
None.

### Minor

**M1. `profileHookOf` falls back to the ledger when it cannot tell which profile the terminal is on.** accountsView.ts:123-125, used at useAutoPrimer.ts:302.
- *What breaks:* nothing types a pointer into a Claude whose own profile has no hook, whenever any of these hold:
  - the terminal is byHand (its profile variable was changed by a typed line, or the `/switch-account` wrapper restarted it on another profile);
  - `accountsView` is still null (accounts:list has not answered yet, or failed the first time);
  - `agentAccountId` no longer matches a row.

  In each case the function returns null, so the ledger's "hook on", which describes the default profile, decides for a profile that may not have the hook. The result is that the agent misses its memory pointer after a compaction or launch. Elsewhere this batch keeps to the round-2 rule that only a read that says so counts.
- *Severity:* the doc comment states this choice, and on David's machine every profile's settings.json is a symlink to the same file, so the case is rare there. That is why this is Minor and not Important.
- *Fix:* in `profileHookOf`, return `false` when `byHand?.[t.id]` is set, or when `t.agentAccountId` is set but `view` is null or no row matches. Keep `null` only for a terminal with no account, a default-profile row and a non-Claude row. Add three cases to tests/lib/accountsView.test.ts, and update the doc comment and the DOCUMENTATION sentence ("…or a profile Termpolis cannot tell, gets the pointer").

**M2. `agentMemoryHookAsync` is not off the main thread when there is no usable ledger.** agentIntegrationManager.ts:1175-1182.
- *What breaks:* when the ledger file is missing, corrupt, oversized or of another version, `readLedgerAsync` gives null and the function falls back to the synchronous `loadLedger`. That runs `detectLegacy`, which reads every agent's config synchronously, and then writes the ledger, all on main. The comment at useAutoPrimer.ts:280-281 claims the read is "off main's thread", which is untrue in this case.
- *Severity:* it happens once, before the first ledger exists, or again on each call while the file stays corrupt. The answers are the same as the status path's.
- *Fix:* either make the comment say "off main's thread once the ledger exists", or keep the fallback asynchronous: answer `{connected:false, primerHook:true}` for null and leave ledger creation to the status path. If you take the second option, check first that a legacy-connected install without a ledger is acceptable to treat as "type the pointer". That is the safe direction.

**M3. Window-end clearing on wake relies only on `visibilitychange` and `focus`.** accountsState.ts:68-78.
- *What breaks:* a window that stays visible and focused across sleep and resume may get neither event. On macOS, setTimeout does not count time asleep, so a timer armed for an end that passed during sleep fires late by the length of the sleep. Until it fires, the "out of usage" label stays up after the window has ended. Clock jumps are handled; see above.
- *Fix:* forward Electron's `powerMonitor` `'resume'` (and `'unlock-screen'`) to the renderer and call `check()`. Or, more simply, cap each timer step at about 60 s (`Math.min(end - now + SLACK, 60_000)`) so a missed wake costs at most a minute.

**M4. A stale `row.connection.hook` after the profile's settings.json is edited outside Termpolis.** accountsView.ts:126.
- *What breaks:* `connection` is main's last read of the profile, refreshed only when accounts:list runs. After the hook is removed by hand from another account's settings.json, `hook === true` lingers and no pointer is typed until the next refresh.
- *Severity:* the report already acknowledges this.
- *Fix (optional):* have `claudeHookLoadsMemory` ask main for that one profile's hook afresh, as the ledger read is asked afresh. Or document the refresh point.

**M5. Two changed branches have no unit test.**
- agentIntegrationManager.ts:1161: `if (file === null) return null` in `readLedgerAsync`, reached through `ledgerPath` with a relative `userData`. The new tests pass `userData: undefined`, which throws inside `isAbsolute` and takes the catch instead.
- useAutoPrimer.ts:728: the non-Claude short-circuit of `loadsMemoryItself`. Only the e2e Codex control exercises it.
- *Severity:* neither puts a gate at risk.
- *Fix:* add one case with `userData: 'relative/dir'` to tests/electron/agentIntegrationManager.test.ts, which should answer like no ledger. Add one useCompactionReprimer case with a Codex agent and the hook on, which should paste, to tests/components/useAutoPrimer.test.tsx.

## Verdict

**Approve: ready to merge as is.** Critical 0, Important 0, Minor 5.
- The ports are faithful, and PRIMERRACE survived the merge.
- The new IPC reads only the ledger and reaches the renderer correctly.
- The `isAgentIntegrationGrantedAsync` refactor gives the same answers.
- The e2e changes make the tests prove more, not less.
- Coverage on the touched files is at or above the gates.

M1 is the one worth fixing before 1.63.2 ships, because it brings the per-account check in line with the rule that only a read that says so counts. The others can wait for a follow-up.
