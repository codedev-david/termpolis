# Fix Report: Re-entrancy guard on overlapping model-picker relaunches

Fixes an "Important" finding from the final whole-branch code review of the
model hot-swap relaunch fix (commits e9c8367, 2155a9e, e4a3c09): the picker's
`onChange` handler fired `relaunchClaudeWithModel`'s ~700ms async PTY sequence
with no guard against a second invocation overlapping the first, letting a
second sequence's writes interleave into the same PTY as the first — the same
"Ctrl+D hits a non-Claude shell" hazard the authoritative/heuristic safety
gate exists to prevent, reintroduced via timing instead of misdetection.

## What Was Implemented

In `src/renderer/src/components/TerminalPane/TerminalPane.tsx`:

1. Added `const [relaunchInFlight, setRelaunchInFlight] = useState(false)` next
   to the existing `liveModel` state (with a comment explaining the hazard and
   why only the authoritative branch needs it).
2. In the picker's `onChange` handler, guarded the authoritative branch:
   ```tsx
   if (isAuthoritativeClaudeSession) {
     if (relaunchInFlight) return
     setRelaunchInFlight(true)
     void relaunchClaudeWithModel(alias, {
       write: (data) => window.termpolis.writeToTerminal(terminalId, data),
       sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
     }).finally(() => setRelaunchInFlight(false))
   } else {
     const cmd = modelSwitchCommand(alias)
     if (cmd) window.termpolis.writeToTerminal(terminalId, cmd + '\r')
   }
   ```
   The heuristic (`else`) branch is untouched — it's a single synchronous
   write with no overlap window, so it needs no guard, per the task spec.
3. Added `disabled={relaunchInFlight}` to the active (non-"needs Claude")
   `<select data-testid="model-picker">` only. The separate "Claude — needs
   Claude" disabled-select branch (rendered when `installedAgents?.claude ===
   false`) was not touched.

In `tests/components/TerminalPane.test.tsx`, added 3 tests inside the
existing `describe('live model picker (single-agent hot-swap)', ...)` block,
matching its existing `vi.useFakeTimers()` / `vi.runAllTimersAsync()` /
`vi.useRealTimers()` style:

1. `ignores a second pick while a relaunch is still in flight (re-entrancy guard)`
2. `disables the picker while a relaunch is in flight and re-enables it once the relaunch settles`
3. `does not block a new pick once a prior relaunch has fully completed`

## TDD Evidence

### RED — run against the current (unguarded) code, before implementing the fix

Command:
```
npx vitest run tests/components/TerminalPane.test.tsx -t "re-entrancy guard|disables the picker while a relaunch is in flight|does not block a new pick once a prior relaunch" --reporter=verbose
```

Result: **2 failed, 1 passed** (out of the 3 new tests; all other tests in the
file were filtered out by `-t` and reported as skipped):

```
 FAIL  tests/components/TerminalPane.test.tsx > TerminalPane > live model picker (single-agent hot-swap) > ignores a second pick while a relaunch is still in flight (re-entrancy guard)
AssertionError: expected "vi.fn()" to be called 4 times, but got 8 times
 ❯ tests/components/TerminalPane.test.tsx:1215:35
    1213|       await vi.runAllTimersAsync()
    1214|       // Exactly ONE full 4-call sequence total — the second pick cont…
    1215|       expect(mockWriteToTerminal).toHaveBeenCalledTimes(4)

 FAIL  tests/components/TerminalPane.test.tsx > TerminalPane > live model picker (single-agent hot-swap) > disables the picker while a relaunch is in flight and re-enables it once the relaunch settles
Error: expect(element).toBeDisabled()

Received element is not disabled:
  <select
  class="text-[10px] font-medium text-[#e0e0e0] bg-[#2d2d2d]/90 hover:bg-[#0e639c] border border-[#3c3c3c] hover:border-[#1177bb] rounded px-1.5 py-1 transition-colors outline-none"
  data-testid="model-picker"
  title="Switch this Claude agent's model (restarts this terminal's session on the new model and resumes your conversation, when Termpolis launched it; cheaper models save tokens)."
/>
 ❯ tests/components/TerminalPane.test.tsx:1230:22

 Test Files  1 failed (1)
      Tests  2 failed | 1 passed | 187 skipped (190)
```

**Why this is the expected failure:** With no guard, firing a second `change`
event 150ms into the first sequence (after only Ctrl+C and the first Ctrl+D
had gone out) started a second, fully independent
`relaunchClaudeWithModel('opus', ...)` call. Because both sequences' internal
`setTimeout`s land on the same fake-timer ticks, their writes literally
interleave: `CTRL_C(A), CTRL_D(A), CTRL_C(B) [interleaved], CTRL_D(A), CTRL_D(B),
CTRL_D(B), 'claude --model sonnet --continue\r'(A), 'claude --model opus
--continue\r'(B)` — 8 calls total, confirming the exact bug described in the
finding. The disabled-state test failed because no `disabled` attribute
existed yet. The third test (**"does not block a new pick once a prior
relaunch has fully completed"**) already **passed** against the unguarded
code — expected and reported as instructed, since this scenario has no
overlap (each sequence fully completes before the next starts) and was
already implicitly covered by the pre-existing "switches models back and
forth midstream" test; it exists as a regression guard against the fix
over-blocking, not as a reproduction of the bug.

### GREEN — same 3 tests, after implementing the guard

Command:
```
npx vitest run tests/components/TerminalPane.test.tsx -t "re-entrancy guard|disables the picker while a relaunch is in flight|does not block a new pick once a prior relaunch" --reporter=verbose
```

Result:
```
 Test Files  1 passed (1)
      Tests  3 passed | 187 skipped (190)
```

All 3 new tests pass.

## Full File Test Result

Command:
```
npx vitest run tests/components/TerminalPane.test.tsx --reporter=verbose
```

Result (run immediately after the commit, for a clean final check):
```
 Test Files  1 passed (1)
      Tests  190 passed (190)
 Start at   18:31:27
 Duration   4.72s
```

190 = the pre-existing 187 tests (baseline, verified by running the full file
against the unmodified code before any edits) + the 3 new tests. No test was
renamed, removed, or altered — the diff to the test file is purely additive.

Note: the run emits pre-existing `Warning: An update to TerminalPaneInner
inside a test was not wrapped in act(...)` stderr noise from an unrelated
`Ctrl+C interrupt vs Cmd+C copy` describe block. I confirmed via `git stash`
that this warning fires **98 times on the original, unmodified code** too
(full baseline run: 187 passed, same warning count) — it's pre-existing test
noise, not something this change introduced, and it doesn't fail any test.

### Adjacent files checked (not required by the task, done for extra safety)

- `npm run typecheck` (both `typecheck:node` and `typecheck:web`) — clean, no
  errors.
- `npx eslint` on both changed files — 0 errors, 4 pre-existing warnings, all
  at unrelated lines (75, 1086, 1187, 1197 — none touch the picker or the new
  state) and confirmed unrelated to this change.
- `tests/renderer/modelRelaunch.test.ts` (unit tests for the function this
  fix calls, unmodified by this change) — 5/5 passed.
- `tests/components/TerminalPaneCoverage.test.tsx` (a second test file for
  the same component) — 73/73 passed.
- `e2e/model-switch-proof.spec.ts` — read (not run; it requires launching the
  full Electron app). Its own file comment confirms it deliberately drives
  only the **heuristic** (non-authoritative) path via output-detection, never
  setting an `agentCommand`, so `isAuthoritativeClaudeSession` is always
  `false` for it and it never touches `relaunchInFlight` or the new `disabled`
  attribute — zero behavioral surface overlap with this fix.

## Files Changed

- `src/renderer/src/components/TerminalPane/TerminalPane.tsx` — added
  `relaunchInFlight` state, the re-entrancy guard in the picker's `onChange`,
  and `disabled={relaunchInFlight}` on the active model-picker `<select>`.
  (+15/-1 lines)
- `tests/components/TerminalPane.test.tsx` — added 3 tests to the `live model
  picker (single-agent hot-swap)` describe block. (+56 lines, purely
  additive)

## Self-Review

**Does the guard actually prevent overlapping sequences (not just reduce
their likelihood)?** Yes. `relaunchInFlight` is set to `true` synchronously,
before any `await`, in the same synchronous tick as the check that reads it
(`if (relaunchInFlight) return`). JavaScript's single-threaded, run-to-completion
event handling means there is no window between the check and the set where a
second `onChange` could interleave — this is a true mutex, not a best-effort
throttle. This was empirically validated, not just reasoned about: the RED
run showed 8 interleaved writes (a real race), and the GREEN run showed
exactly 4 (race eliminated), for the identical timing scenario.

**Is the disabled state correctly scoped?** Yes, on both axes:
- *Which element:* `disabled={relaunchInFlight}` was added only to the active
  picker `<select>` (the one with the real onChange logic, at the line
  immediately following the handler). The separate "Claude — needs Claude"
  placeholder `<select>` (same `data-testid`, different branch of the
  `installedAgents?.claude === false` ternary) was left untouched, matching
  the instruction.
- *Every settle path:* I traced `relaunchClaudeWithModel` in
  `src/renderer/src/lib/modelRelaunch.ts` for every path that could leave
  `.finally()` un-fired:
  - Early return for an invalid/placeholder alias (`if (!modelArg) return`) —
    resolves immediately, `.finally()` fires.
  - Normal completion after the final `io.write(...)` — resolves, `.finally()`
    fires.
  - A synchronous throw inside `io.write` (e.g. if `writeToTerminal` ever
    threw) — rejects the returned promise; `.finally()` still runs (it runs on
    both fulfillment and rejection) and resets the flag, so a failure can't
    permanently disable the picker.
  - `io.sleep` is `(ms) => new Promise((resolve) => setTimeout(resolve, ms))`
    — always eventually resolves under both real timers and fake timers
    advanced via `runAllTimersAsync`/`advanceTimersByTimeAsync`, so there is no
    reachable "never resolves" branch in the current implementation.
  I could not find a code path where `.finally()` would not eventually run.

**Do the 3 new tests actually exercise the guard's real behavior (not just
mock state)?** Yes — all three assert on externally observable effects, not
internal state:
- Test 1 fires a real `change` event mid-sequence and asserts on the actual
  sequence of calls into the mocked `writeToTerminal` (call count and
  arguments), which is the real side channel the bug would corrupt.
- Test 2 asserts on the real DOM `disabled` property of the rendered
  `<select>` via `toBeDisabled()`/`not.toBeDisabled()`.
- Test 3 clears the mock and asserts a full, correctly-ordered 4-call
  sequence fires again for a second, non-overlapping pick — proving the guard
  actually resets rather than permanently locking the control.
None of the three tests reach into component internals or a test-only hook;
they all drive the component the way a user/browser would and observe the
PTY-facing and DOM-facing effects.

**Did the other ~190 pre-existing tests in this file still pass unchanged?**
Yes. Baseline (before any edit): 187/187 passed. After adding tests +
implementing the fix: 190/190 passed, same 187 original test names intact,
0 modified, 0 removed — confirmed by diffing test run output before/after via
`git stash`.

**Minor observation (not a defect, not in scope):** `setLiveModel(alias)`
runs unconditionally before the guard check, exactly as in the original code
and as specified in the task's fix snippet (which only changes the internals
of the `if (isAuthoritativeClaudeSession) {...} else {...}` block). This means
a second pick that gets ignored by the guard still updates the picker's
*displayed* value to the new alias, even though no relaunch was actually
sent for it — a small, pre-existing-style UI/state inconsistency, not a
correctness or safety issue (no extra PTY writes occur), and outside what
this finding asked to fix. Flagging for awareness only.

## Issues or Concerns

None. The fix was implemented exactly as specified, TDD was followed with
genuine RED evidence (not asserted, actually observed and traced by hand
against the timer math beforehand, then confirmed empirically), and the full
existing test file plus two adjacent test files pass with no regressions.
Typecheck and lint are clean on both changed files.

## Commit

```
commit dcc74a19a89792a49515c402453486689cc9782b
Author: David Engelhart <david.engelhart@msimga.com>
Date:   Sun Jul 19 18:31:15 2026 -0400

    Guard the model-picker relaunch against overlapping invocations

    relaunchClaudeWithModel sends a ~700ms async, multi-step PTY sequence
    (Ctrl+C, two Ctrl+D presses, then the retype). Picking a second model
    before the first sequence settled let a second sequence's writes
    interleave into the same PTY — e.g. sequence B's Ctrl+D landing after
    sequence A had already exited Claude back to an empty shell prompt,
    where Ctrl+D exits the shell itself. That's the same "Ctrl+D hits a
    non-Claude shell" hazard the authoritative/heuristic safety gate exists
    to prevent, reintroduced via timing instead of misdetection.

    Add a relaunchInFlight guard scoped to the authoritative branch only
    (the heuristic /model hot-swap branch is a single synchronous write
    with no overlap window, so it needs none): a second pick while one is
    in flight is a no-op, and the picker now visibly disables for the
    duration, matching the existing disabled-select convention already
    used for the "Claude not installed" case in this same file.

    TDD: added 3 tests first and confirmed them RED against the unguarded
    code (the re-entrancy test observed 8 interleaved writes instead of 4,
    including the second alias's command; the disabled-state test found
    no disabled attribute) before implementing the guard.

 .../src/components/TerminalPane/TerminalPane.tsx   | 15 +++++-
 tests/components/TerminalPane.test.tsx             | 56 ++++++++++++++++++++++
 2 files changed, 70 insertions(+), 1 deletion(-)
```

Branch: `main`. Not yet pushed to `origin/main` (this repo's convention per
prior commits in this series is direct-to-main commits; push was not
requested as part of this task, so the branch is left ahead of origin by 4
commits total — the 3 pre-existing plus this one — for the user/orchestrator
to push when ready).
