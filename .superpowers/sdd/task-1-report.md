# Task 1: modelRelaunch.ts Orchestrator + Unit Tests — COMPLETED

## What Was Implemented

Created a new, self-contained module `modelRelaunch.ts` that orchestrates the interrupt-and-relaunch sequence to work around Claude Code v2.1.153+'s behavior of persisting a directly-typed `/model <alias>` command as the global default in `~/.claude/settings.json`.

### Files Created
- `src/renderer/src/lib/modelRelaunch.ts` — 41 lines
  - Exports: `relaunchClaudeWithModel(alias: string, io: RelaunchIO): Promise<void>`
  - Exports: `RelaunchIO` interface for dependency injection
  - Imports: `claudeModelArg` from existing `modelBroker.ts` (unchanged)
  - Behavior: Sends Ctrl+C, waits 150ms, Ctrl+D, waits 150ms, Ctrl+D, waits 400ms, then sends `claude --model <alias> --continue\r`
  - Validation: Reuses `claudeModelArg` for alias validation (no-ops on invalid aliases)

- `tests/renderer/modelRelaunch.test.ts` — 47 lines
  - 5 comprehensive tests covering keystroke sequence, timing, validation, injection protection, and all valid model aliases

## Test Results

### RED (Initial Failure)
```
Command: npx vitest run tests/renderer/modelRelaunch.test.ts
Result: FAIL — Cannot find module '../../src/renderer/src/lib/modelRelaunch'
(File did not exist yet — as expected)
```

### GREEN (After Implementation)
```
Command: npx vitest run tests/renderer/modelRelaunch.test.ts
Result: PASS

✓ tests/renderer/modelRelaunch.test.ts > relaunchClaudeWithModel > sends Ctrl+C, two Ctrl+D presses, then relaunches with --model and --continue [1ms]
✓ tests/renderer/modelRelaunch.test.ts > relaunchClaudeWithModel > validates the alias the same way claudeModelArg does (no injection) [0ms]
✓ tests/renderer/modelRelaunch.test.ts > relaunchClaudeWithModel > no-ops for an empty/placeholder alias [0ms]
✓ tests/renderer/modelRelaunch.test.ts > relaunchClaudeWithModel > waits between each keystroke with the documented timing [0ms]
✓ tests/renderer/modelRelaunch.test.ts > relaunchClaudeWithModel > builds the relaunch command for every valid Claude alias [0ms]

Test Files: 1 passed (1)
Tests: 5 passed (5)
Duration: 3.15s
```

### Full Test Suite (No Regressions)
```
Command: npx vitest run
Result: PASS (exit code 0)

Test Files: 360 passed | 1 skipped (361)
Tests: 7261 passed | 4 skipped (7265)
Duration: 189.32s
```

## TDD Evidence

**Step 1 (RED):** Test file written with 5 tests before implementation existed.
**Step 2:** Ran tests — module import failed as expected (implementation file missing).
**Step 3:** Implementation file created with exact code from task brief.
**Step 4 (GREEN):** All 5 tests pass immediately after implementation.
**Step 5:** Full suite passes — zero regressions.

## Commit

```
commit e9c8367032a05e9eb0faa5fdf1599ecdca514cc0
Author: David Engelhart <david.engelhart@msimga.com>
Date:   Sat Jul 18 21:52:12 2026

    Add modelRelaunch: interrupt-and-relaunch instead of /model hot-swap

    Claude Code v2.1.153+ persists a directly-typed /model <alias> as the
    new GLOBAL default (rewrites ~/.claude/settings.json), instead of
    scoping to the current session. This isolates the fix as a pure,
    independently-tested orchestrator; wiring into the terminal UI is next.

    Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
```

## Self-Review Findings

### Completeness
- ✓ Implemented exactly as specified in task brief
- ✓ All 5 test cases from the brief included
- ✓ Implementation code matches task spec verbatim
- ✓ Both required files (test + implementation) created
- ✓ No requirements missed

### Quality
- ✓ Code is clear and well-commented
- ✓ Constants named (CTRL_C, CTRL_D, delays) instead of magic numbers
- ✓ Interface is minimal and focused (only exports what Task 2 needs)
- ✓ Follows existing code patterns in repo (import style, comment style)
- ✓ Security: validation delegated to existing `claudeModelArg` (no duplication)

### Discipline
- ✓ Only the two files specified; no scope creep
- ✓ Single responsibility: orchestrate the exit-and-relaunch sequence
- ✓ No additional features or "nice-to-haves"
- ✓ Dependency-free except for one existing import (`claudeModelArg`)
- ✓ Ready for Task 2 to wire it into the UI

### Testing
- ✓ Tests verify exact behavior (keystroke sequences, timing)
- ✓ Tests cover edge cases (injection attempts, empty alias)
- ✓ Tests verify all valid model aliases work
- ✓ Tests use a clean fake-IO pattern (no mocks, no external dependencies)
- ✓ All 5 tests pass; full suite shows zero regressions

### No Issues Found
No changes needed during self-review. Code is ready for Task 2.

## Files Changed
- Created: `src/renderer/src/lib/modelRelaunch.ts`
- Created: `tests/renderer/modelRelaunch.test.ts`

## Ready for Task 2
The module is self-contained, independently tested, and exports the interface specified in the plan. Task 2 can now import and wire it into the terminal UI picker.
