# Hotfix 1.63.1: task review (spec + quality)

Base `98eb3b5a` (v1.63.0), head `04fa8e05`. Package: `hotfix-1631-review-package.diff` (2541 lines), read in passes with `sed -n` ranges because the Read tool came back compressed. No tests were run. No worktree was created and nothing was changed.

### Spec Compliance

- ✅ **Spec compliant.** Each requirement in the brief and its ADDENDUM has a hunk:
  - **Fix #1, no pointer typed into a Claude that loads its own memory.**
    - `src/renderer/src/hooks/useAutoPrimer.ts:257` adds `claudeHookLoadsMemory`.
    - The launch prime checks it at `:530` and the compaction re-prime at `:412`, wired at `:692`.
    - Codex, Gemini and a Claude without the hook still get the pointer: `isClaudeAgent` is at `:234`, and the tests 'Codex does not ask status' and 'hookOff types' cover it.
  - **Main's 1590638c and 6e460c01 are cherry-picked.** These are the `agentLaunchPending` and `agentLaunchFailed` flags in agentLaunch.ts, aiProfiles.ts, PastAISessions.tsx and types/index.ts.
  - **Fix #2: one timer to the soonest end, no poll.**
    - `src/renderer/src/lib/accountsState.ts:45-72`.
    - Fake-timer suite: 'one timer and no poll', the null-reset cooldown, the marker end, a far end waited for in steps, and a newer view moving the timer.
  - **A limit with no known reset expires after the configured default.**
    - Main computes the end in `src/main/accountsIpc.ts:838` with `limitEndsAt(limit, cooldownFor(...))`.
    - The renderer honours it through `liveLimit` and `isAccountLimited` in `src/shared/accountLimits.ts`.
    - Weekly and monthly limits fall back to 7 days. This is pre-existing, and the accountsIpc test checks it.
  - **The marker counts only inside its cooldown.** It ends at marker + cooldown (`accountsIpc.ts:843-846`), and the renderer stops counting it then (`limitedOutsideNow`).
  - **Main's record is ignored once expired.** `activeLimit` already did this. Every surface now uses the same helpers:
    - the badge (accountsView.ts);
    - the menu (accountMenu.ts);
    - the sidebar (AIProfiles.tsx, through `isAccountLimited`);
    - Settings (AccountsSettings.tsx:142, which follows the store view);
    - the launch-ask sheet (launchAsk.test.ts, new 1.63.1 case);
    - the chooser (`limitTargets` test 'offers an account again').
  - **Wording:** no user-facing string changed. The docs/DOCUMENTATION.md change is only the two release-note lines the brief asked for.
  - **Constraints:**
    - main has no new `*Sync`;
    - the renderer has no `.at`, findLast, replaceAll or Intl.Segmenter in the changed code;
    - no MCP tool or tool description was touched;
    - the coverage thresholds are unchanged;
    - package.json and package-lock.json are both at 1.63.1.
- ⚠️ **Cannot verify from the diff.** The controller should check these:
  - **Release mechanics** (report §Release mechanics). These are all implementer claims:
    - release.yml has no main-ancestry check;
    - the `test` job is the full Tests suite on the tag;
    - the gate is draft-first, with validate-draft checking `latest*.yml` against the tag;
    - 1.63.0 installs pick up 1.63.1.
  - **The full suite.** Coverage and e2e on Windows, mac and Linux run only in the tag's Release run. Confirm that `test` passes there before publish.
  - **The hook check reads intent, not the profile.** `claudeHookLoadsMemory` trusts the integration ledger's intent (`connected && primerHook`). It does not check that the profile the Claude runs in actually holds the hook entry; that lives in unchanged code (agentIntegrationManager `profileConnection`). On David's machine every profile shares one settings.json, so this holds. See Minor 1.
  - **Main.** The report says a520d33b and 042cd218 cherry-pick onto origin/main cleanly. That is not checked here.

### Strengths

- **Root cause.** The fix #1 root cause is backed by evidence. The report shows that 10 of the 13 new useAutoPrimer tests fail on 9fe80b7c, which proves main's two fixes alone did not cover David's path.
- **Hook check runs before the delay and before `onAttempt`** (`useAutoPrimer.ts:530` then `:543`). A suppressed terminal is never counted as attempted, and the cleanup hands the `primerPointed` claim back correctly.
- **`agentRef` keeps the compaction path current.** The check at `:692` reads `agentRef.current`, so it sees the agent detected now, not the one at mount.
- **Fix #2 is layered.** Main sends the end, so there is one source of truth for the cooldown. The shared helpers make every surface agree. The renderer timer is only a wake-up that then re-reads main.
- **The timer handles the clock edges** (`accountsState.ts:47-63`, `accountLimits.ts:276`):
  - a NaN end fails `end > now` and is skipped;
  - a past end is skipped, and `liveLimit` hides it at render;
  - Infinity or a very far end is capped at `MAX_TIMER_MS` and re-armed while `current === held`;
  - stop clears both the timer and the store subscription (`:67-71`);
  - `watchAccounts` returns the combined unsubscribe, used in the App.tsx:875 effect cleanup.
- **Unchanged rows keep their identity** (test 'currentAccountsView ... keeps the same view'). Setting an unchanged view never triggers a re-render or a re-arm loop.
- **Backward compatibility.** An older main that sends no end keeps the old behaviour (tests 'from an older main, stays until main drops it').
- **The launch-failure tests are strong.** They cover a throw while typing, a rejected account line (with a scoped handler for `unhandledRejection`) and a throw after addTerminal. They prove a plain shell is never primed.

### Issues

#### Critical (Must Fix)

None.

#### Important (Should Fix)

None.

#### Minor (Nice to Have)

1. **The hook check uses ledger intent, not the terminal's actual profile.**
   - Where: `src/renderer/src/hooks/useAutoPrimer.ts:257-266`.
   - What happens: `connected && primerHook` is the integration ledger's intent. Consider a Claude started on an account profile (a different `CLAUDE_CONFIG_DIR`) that never had `connectAccountProfile` applied, or one whose hook runner file is missing. It now gets no pointer and no hook, so no memory at all.
   - A failed status read also returns true (fail-safe suppress), so a Claude without the hook gets nothing when IPC fails.
   - Impact is low: such a profile usually lacks the MCP server too, so the pointer's `memory_primer` call would have failed anyway, and boot re-applies the integration.
   - Fix: later, check the launching account's `row.connection.hook` when the terminal has an account.
2. **A synchronous main handler now sits on a per-launch path.**
   - Where: `src/main/index.ts:3286` (unchanged code).
   - What happens: `agentIntegrationStatus` does synchronous reads of several JSON files, including `~/.claude.json`, which can be MBs. It is now called once per Claude launch and once per compaction.
   - No new `*Sync` was added, but this widens a main-thread stall risk; see the typing-lag history.
   - Fix: cache the status in the renderer for the session, or add a cheap IPC that returns only the ledger's two booleans.
3. **No test shows a rendered label clearing through the timer.**
   - What the tests cover: the fake-timer tests prove the store drops the limit (AccountChip `watchLimitEnds` suite). The label tests prove the pure functions at a given `now`. AIProfiles has only a static past-end case.
   - What is missing: no test renders the sidebar row (or AccountChip) inside `watchAccounts` and advances fake time to show "out of usage" disappear, which is the exact symptom in David's screenshot.
   - Fix: one render test would close that gap.
4. **Nothing re-arms the timer after sleep or resume.**
   - Where: `src/renderer/src/lib/accountsState.ts:54-63`.
   - What happens: the timer counts on Chromium's monotonic clock. If the laptop sleeps across an end (an overnight 5 h window), the platform may delay the wake-up, and nothing re-checks on resume or window focus. Any other `setAccountsView` would correct it.
   - Fix: re-run `arm`, or `refreshAccounts`, on `visibilitychange` or focus. Low cost, no poll.
5. **The marker window follows the configured cooldown, not a fixed 5 h.**
   - Where: `src/main/accountsIpc.ts:843`.
   - What happens: the brief says the hook writes the marker for a 5 h window. `cooldownFor(doc, 'claude')` defaults to 18000 s (5 h), so the default case is right. But a user who changes the cooldown also moves the marker's window away from the hook's own 5 h. This is pre-existing.
   - Fix: nothing for this patch; note it in the docs.
6. **The report's eslint evidence does not add up.**
   - Where: report §Tests, "0 errors, 4 warnings. Both warnings are ...".
   - What happens: it names two warnings out of four. The template treats warnings as findings.
   - Detail: `useAutoPrimer.test.tsx:2097` (useless escapes, from cherry-pick 1590638c) is in code this hotfix ships.
   - Fix: list all four, and fix the test-string escapes on main when the cherry-picks land.

### Assessment

**Task quality:** Approved

**Reasoning:**
- Both fixes address the evidenced root causes with minimal, well-scoped changes. The constraints hold: async main, ES2020, no wording or MCP changes, gates unchanged.
- The tests reproduce each failing path, prove the controls still prime, and cover the timer's clock edges.
- The remaining items are a per-profile precision gap, a latency risk in unchanged code and coverage polish. None blocks the 1.63.1 tag, which still has to pass the full Release `test` job.
