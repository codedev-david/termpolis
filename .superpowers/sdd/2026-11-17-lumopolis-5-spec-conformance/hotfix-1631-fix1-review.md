# Hotfix 1.63.1 fix round 1: scoped re-review (04fa8e05..fefba4c0)

Spec verdict: PASS. Quality verdict: PASS (no Critical, no Important; 2 Minor).

Run: AIProfilesLimitEnd + AccountChip + useAutoPrimer test files from a temporary worktree at fefba4c0: 3 files, 295 tests passed. Worktree and node_modules link removed.

## Checks

1. Minor 4: PASS.
   - `check` (accountsState.ts, in watchLimitEnds) is shared by the timer, `visibilitychange` (only when visible) and window `focus`.
   - After a sleep past a limit's end, `currentAccountsView` returns a changed view, `setAccountsView` clears the label at once, and one `list` read follows.
   - No poll: the only timer is the single armed timeout. A check that finds nothing ended calls `arm`, which clears the old timer first, so timers are never doubled (the test asserts getTimerCount 1).
   - When something ended, `setAccountsView` triggers the subscription's `arm`, which also clears first.
   - Stop removes both listeners (same function references, test-asserted) and clears the timer.
   - Guards: `typeof document/window !== 'undefined'` on both add and remove.
   - `currentAccountsView` returns the same object when nothing ended (accountLimits.ts:256-268), so "no list call when nothing ended" holds.
   - Repeated focus after the clear does not re-read: the held view no longer differs.
2. Behaviour change: safe.
   - Main never pushes the accounts view. The only push is `onTerminalAccount` (preload/index.ts:724), which updates terminals, not the view. The view is pulled: on start, by renderer actions (menus, sheets, switch run), and by limitWatch after noteLimit (limitWatch.ts:369).
   - The dropped refresh therefore only mattered when the timer woke early with nothing ended: a limit end more than 24.8 days away waited for in steps, or a clock skew of a few ms. Previously that read once per step; now none.
   - A limit that main clears or changes was never seen sooner by that read in any practical case. Ends within 24.8 days still fire the timer, drop locally and refresh, as before.
   - Cost of the change: at most one stale read per 24.8 days for far limits. Fine. Remark in Minor 1.
3. Minor 3: PASS.
   - AIProfilesLimitEnd.test.tsx renders the real `AIProfiles` through the real store and the real `watchAccounts`. It asserts the label text `spareout of usage`, still there at end minus 1 s, gone at end plus 1 s. It also asserts `launch-on-limited` is absent.
   - The test would fail without the timer. Nothing else calls list or changes the view, so the label would stay. The report's mutation check says it did.
   - Label clears by the local drop followed by a refresh; the mock `list` returns the cleared view in both paths, so the test does not separate those two. Immaterial.
4. Minor 6: PASS.
   - useAutoPrimer.test.tsx:2097 `'C:\Users\me\.claude'` is now the intended Windows path. The old literal evaluated to `C:Usersme.claude`.
   - The test is a negative one (nothing typed). The cwd only feeds the pointer text, not the gating, so its meaning is unchanged and it passes. It is now closer to what its comment describes.
5. Constraints: PASS.
   - No ES2021+ APIs in the diff. No user-facing wording changed. Only renderer and test files touched; no main-process change.

## Findings

### Minor
1. accountsState.ts (check, early-wake branch): a comment noting that the early-wake branch deliberately no longer reads main, because main pushes no view changes and the only early wakes are far-end steps, would stop a later reader from restoring the read. Optional.
2. tests/components/AccountChip.test.tsx (new "starts and stops without a document or a window" test): stubbing `window` undefined also affects `window.accounts` default-argument evaluation; it passes only because `api` is given. Fine as is; just fragile if the signature changes.
