# Task 2 Report: Wire the relaunch into the terminal's model picker

## Status: DONE

## What I implemented

Wired Task 1's `relaunchClaudeWithModel()` into `TerminalPane.tsx`'s model-picker
`<select>`, gated on whether Termpolis authoritatively knows this terminal is
running Claude Code (it launched it itself), vs. a terminal merely
heuristically detected as Claude-like from its scrollback output.

Four edits in `src/renderer/src/components/TerminalPane/TerminalPane.tsx`, all
at the exact locations the brief cited (no drift — see "Line-number
verification" below):

1. **Import** (line 31→32 area): added
   `import { relaunchClaudeWithModel } from '../../lib/modelRelaunch'` right
   after the existing `modelBroker` import.

2. **Derived value** (right after `badgeAgent = agentFromCommand(agentCommand)
   ?? agent.detectedAgent`): added
   ```typescript
   const isAuthoritativeClaudeSession = agentFromCommand(agentCommand)?.name === 'Claude Code'
   ```
   with the explanatory comment from the brief, deliberately re-calling
   `agentFromCommand(agentCommand)` directly (not reusing `badgeAgent`) so this
   check ignores the heuristic `agent.detectedAgent` fallback entirely.

3. **Comment update** on the `liveModel` state declaration, describing the new
   relaunch-vs-hot-swap split.

4. **onChange handler + tooltip rewrite** on the picker's non-disabled
   `<select>` branch: branches on `isAuthoritativeClaudeSession` —
   - `true`: calls `relaunchClaudeWithModel(alias, { write, sleep })`, wiring
     `write` to `window.termpolis.writeToTerminal(terminalId, data)` and
     `sleep` to a `setTimeout`-backed promise.
   - `false`: unchanged old behavior — `modelSwitchCommand(alias)` typed
     directly into the terminal.
   Tooltip text updated to describe the restart-and-resume behavior.

`modelSwitchCommand` and `CLAUDE_MODEL_OPTIONS` remain imported and in active
use (fallback branch + option list + Second Opinion menu) — verified via grep,
no unused-import lint issue.

## Line-number verification

Checked every line number the brief cited against the actual file *before*
editing: import (line 31), `badgeAgent` derived value (line 278), `liveModel`
comment (line 299), and the picker's non-disabled `<select>` block (lines
1379–1399, with onChange/tooltip at 1384–1392 as the brief's file-header
noted). **All matched exactly, character-for-character, with zero drift** —
no re-location was needed.

## What I tested and test results

Followed the brief's TDD steps exactly.

### TDD Evidence — RED

Command: `npx vitest run tests/components/TerminalPane.test.tsx -t "live model picker"`

Result: **2 failed, 3 passed** (exit code 1).

```
✓/✗ shows the picker for an authoritatively-launched Claude terminal and relaunches with --model + --continue on change  [FAILED]
    AssertionError: expected 1st "vi.fn()" call to have been called with [ 'term-1', '' ]
    - Expected: "term-1", ""
    + Received: "term-1", "/model sonnet\n"
✗ switches models back and forth midstream, relaunching each time  [FAILED]
    AssertionError: expected 4th call ... but called only 1 times
```

Why expected: the old `onChange` unconditionally sent `/model <alias>\r` with
no interrupt sequence — exactly what the failure output shows (received
`/model sonnet\r` where `\x03` was expected as the 1st call).

**One discrepancy from the brief's Step 2 prediction, noted per the task
instructions:** the brief said the fallback test ("falls back to the plain
/model hot-swap...") would *also* fail at this stage ("gets the interrupt
sequence too, no safety gate exists yet"). In reality it passed already at
RED, because before Step 3 there is no relaunch logic wired in at all yet —
the pre-existing code unconditionally does `/model <alias>`, which happens to
already match this test's expected fallback assertion. This is a narrative
inaccuracy in the brief's expected-output description, not a functional
problem: the overall command still failed (exit 1) as the step required, and
the two tests that *should* fail did fail for the right reason (received
`/model` text instead of the interrupt+relaunch sequence). It didn't change
the implementation plan in Step 3.

### TDD Evidence — GREEN

Command: `npx vitest run tests/components/TerminalPane.test.tsx -t "live model picker"`

Result: **5 passed** (all tests in the describe block, including the two
pre-existing untouched tests).

Command: `npx vitest run tests/components/TerminalPane.test.tsx` (full file, per Step 4)

Result: **187 passed / 187 total**, 0 failed. (The `Not implemented:
HTMLCanvasElement's getContext()` lines in the console output are pre-existing
jsdom noise from the file's unrelated `hasHardwareWebgl()` WebGL probe — they
appear on every `render()` call throughout the whole file, confirmed by their
appearing dozens of times across unrelated describe blocks, not just the ones
I touched.)

### Full-project verification (before commit, per top-level instructions)

- `npm run typecheck:web` → clean, 0 errors.
- `npx eslint src/renderer/src/components/TerminalPane/TerminalPane.tsx tests/components/TerminalPane.test.tsx` → 0 errors, 4 pre-existing warnings, all at lines outside every range I edited (75, 1078, 1179, 1189 vs. my edits at ~32, 279–285, 306–309, 1394–1408).
- `npx vitest run` (whole project, first pass, sandboxed PATH) → 11 failures, all confined to `tests/electron/gitHookE2E.test.ts`, `tests/electron/mainTailCoverage.test.ts`, `tests/electron/codeIngest.test.ts` — none touch `TerminalPane` or model-picker code. This matches a documented, pre-existing environment gotcha (Claude Code's sandboxed PowerShell has no `git` on PATH, breaking tests that shell real git commands).
- Re-ran those same 3 files with `C:\Program Files\Git\cmd` prepended to `PATH` → **112/112 passed**, confirming the failures were purely the PATH artifact, not a regression from this change.
- Re-ran the entire suite with git correctly on PATH → **360 files passed / 1 skipped (pre-existing), 7262 tests passed / 4 skipped (pre-existing)**, 0 failures.

## Files changed

- `src/renderer/src/components/TerminalPane/TerminalPane.tsx` — import, derived value, comment, onChange/tooltip (25 lines changed: +21/-4 net effectively, see commit stat below)
- `tests/components/TerminalPane.test.tsx` — replaced 2 tests with 3 tests in the `describe('live model picker (single-agent hot-swap)', ...)` block; the two tests after it (`does NOT show the picker for a plain (non-agent) terminal`, `sends nothing for the placeholder option (no injection)`) are byte-for-byte unchanged (confirmed via diff — they appear only as unmodified context).

Commit stat: `2 files changed, 45 insertions(+), 8 deletions(-)`

## Self-review findings

- **Completeness:** all four TerminalPane.tsx edits present (import, derived value, comment, onChange+tooltip); all 3 test-block changes present; the two untouched tests confirmed unchanged via diff.
- **Quality:** `isAuthoritativeClaudeSession` name is self-explanatory; comments match the file's existing prose style (multi-line explanatory comments above hook calls/derived values, consistent with e.g. the `badgeAgent` comment immediately above it).
- **Discipline:** no restructuring beyond the cited insertion points; `modelSwitchCommand`/`CLAUDE_MODEL_OPTIONS` imports deliberately kept (still consumed by the fallback branch, option list, and Second Opinion menu — verified with grep, zero unused-import risk).
- **Testing:** TDD followed (RED confirmed with a real failing run and diagnosed cause, then GREEN); the two pre-existing tests in the describe block that the brief said to leave alone were verified to still pass, unchanged; full project suite verified green before committing; no stray console noise introduced by this change (the only console noise present — the WebGL/canvas jsdom warning — is pre-existing and orthogonal, confirmed by its appearing throughout the whole file's test run regardless of which tests execute).

No issues found that required fixing during self-review.

## Concerns

None blocking. One documentation-quality observation (not a code issue): the
brief's Step 2 "Expected" text for the RED run slightly mispredicted the
third (fallback) test's behavior at that intermediate stage, as detailed
above — worth a note for whoever writes the next brief in this style, but it
did not affect correctness of the implementation or of the tests actually
written (which match the brief's Step 1 code verbatim).

Per the task's own instructions, also noting (not fixing, out of scope):
`TerminalPane.tsx` and its test file are both very large, established files —
pre-existing condition, not something to restructure as part of this task.

## Commit

```
2155a9e7d1dbd682a94a66bcccdea69adba9e59c Wire model-relaunch into the terminal picker, gated on authoritative launch
```

Full `git show --stat HEAD` output:
```
commit 2155a9e7d1dbd682a94a66bcccdea69adba9e59c
Author: David Engelhart <david.engelhart@msimga.com>
Date:   Sat Jul 18 22:10:00 2026 -0400

    Wire model-relaunch into the terminal picker, gated on authoritative launch

    Only relaunches (interrupt + --model --continue) when Termpolis itself
    launched this terminal's Claude session. A heuristically output-detected
    session keeps the old /model hot-swap, since blindly sending Ctrl+D into
    an unconfirmed non-Claude shell would exit it on the first press.

    Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>

 .../src/components/TerminalPane/TerminalPane.tsx   | 25 +++++++++++++++----
 tests/components/TerminalPane.test.tsx             | 28 ++++++++++++++++++----
 2 files changed, 45 insertions(+), 8 deletions(-)
```
