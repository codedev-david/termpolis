# PRIMERRACE review (base 28d88a03, head 719a2155)

Reviewed: `primerrace-review-package.diff`, `primerrace-report.md`, and the code in context in the worktree
`C:\Users\DavidEngelhart\repos\termpolis-primerrace` (agentLaunch.ts, useAutoPrimer.ts, promptReport.ts,
shellIntegration.ts, terminalOutputBuffer.ts, main `terminal:read-buffer`, preload `readTerminalBuffer` and
terminalDataRouter `noteReplay`, every `launchAgents` caller).

Ran read-only, one-off: `tests/renderer/agentLaunch.test.ts` + `tests/components/useAutoPrimer.test.tsx` (308 passed),
`WorkspaceList`, `primerPointerShell`, `endpointActivityGuard`, `accountSwitchRun` (114 passed). Coverage on the two
changed test files: promptReport.ts and agentLaunch.ts are 100/100/100/100. useAutoPrimer.ts is uncovered only at 672-722,
which is the unchanged useCompactionReprimer.

## Spec Compliance

✅ The root cause is addressed on both sides:
- the launch waits for pwsh's first OSC 9;9 on macOS and Linux;
- the primer reads the prompt report where the OS answers null.

✅ `shellAtPrompt` keeps the OS answer first (`??` at useAutoPrimer.ts:212). It is null-safe on every failure path
(promptReport.ts:36-44).

✅ The launch wait is scoped as specified:
- It applies only when `shellType === 'powershell'` and `hostPlatform()` is neither `''` nor `win32` (agentLaunch.ts:89-92).
- Renderer `ShellType` has no separate `pwsh`, so that one check covers pwsh.
- All five `launchAgents` callers pass `shellType`: App.tsx:1074 and :1113, WorkspaceList (from the saved terminal), and accountSwitchFlow.ts:145 and :164 (used by LimitCard and accountSwitchRun).

✅ No double type and no stuck-pending:
- Each target goes down exactly one path (`filter(!waits)` / `filter(waits)`).
- `shellCameUp` never rejects.
- It is bounded by `PROMPT_WAIT_MS`, measured from `startedAt`.
- `type()` always settles with typed or failed.
- The primer gate's max wait is 180 s, so the 15.5 s worst case never times the gate out.

✅ The global constraints hold:
- No main-process change, so no new `*Sync` call.
- The new renderer code uses only `lastIndexOf`, `filter` and `Math.max`: no `.at`, `findLast` or `replaceAll`.
- No MCP or tool-description change.
- No user-facing strings changed; only comments did.

❌ "Windows is unchanged" (implementer's claim) does not hold for one sequence. See Important I-1.

⚠️ Cannot verify:
- The PSReadLine timing. The design assumes that once the prompt function has written OSC 9;9, the flush `\r` plus 500 ms is enough for PSReadLine to own the tty. The macOS soaks (45511742564 and 45511737956 green) support this; I could not test it locally.
- Whether PSReadLine ever writes a literal `\n` while it redraws a single logical line that wraps (a long account launch line in a narrow pane). If it does, `atShellPrompt` reads "submitted" for an unsent line, and the paste happens as it did before the fix.
- Whether David's own sighting was on this path. His platform is not stated. On Windows the OS answers, so the soak's macOS race is not the obvious explanation for a Windows report.

## Strengths

- The diagnosis is precise and backed by evidence: soak IDs, trace timings, and baseline runs at 40261b51 that rule out a regression (the 31 macOS whole-suite failures are identical before and after).
- The guard only adds information where the OS is silent. A report that has gone from the 32 KB window, or a terminal with the integration off, falls back to exactly the old behavior. Eviction drops output from the front only, so a surviving report always keeps the bytes after it, and a report is never separated from the newline that follows it.
- The stale-report analysis holds:
  - Agent TUIs with no markers: the launch line's own Enter puts a `\n` after the last shell report.
  - Alternate screen: `?1049h` comes after that `\n`.
  - A failed launch: the new report has no `\n` after it, so it reads "at prompt" and nothing is pasted.
  - Typed but unsent text after a report: it reads "at prompt", the safe direction, so nothing is pasted.
  - The only false "submitted" readings are prompts drawn over two lines (the report is written before the rendered prompt, shellIntegration.ts:96-106) and PSReadLine `>>` continuation lines. Both fall back to the pre-fix behavior; neither is a new hazard on Unix.
- The flush-then-500-ms ordering after the first report also absorbs the last tiny window between the prompt function running and PSReadLine taking raw mode.
- The `noteReplay` side effect of polling is harmless here. On macOS and Linux the direct line is not in use (`directSeen` stays false), so `fromMain` still delivers every chunk. On Windows the wait never runs.
- The tests are thorough: the read fails, rejects, answers nothing, or the bridge has no read; a profile banner comes before the report; the wait hits its cap and polling stops; zsh and PowerShell are mixed in one launch; win32, `''` and Linux; the OS answer outranks the screen in both directions.
- The e2e fixes are strict:
  - session-restore still reads the value once and compares it exactly after `not.toHaveCount(0)`.
  - compaction-reprime keeps `expect(running).not.toBe(true)` and adds a new assertion (`'expected the shell to take the node line in'`). Nothing was loosened.

## Issues

### Critical

None.

### Important

**I-1. After the OS has said "only the shell", a later null answer can now come out as "not gone", so the pointer is pasted at a shell (a Windows regression).**
- **Where:** `src/renderer/src/hooks/useAutoPrimer.ts:212-214`.
- **Before:** ask 1 OS `true`, ask 2 OS `null`, so the loop returned "gone" and nothing was pasted. The doc comment above `agentGone` states this rule: "An answer that cannot tell after one that said 'only the shell' … counts the same".
- **Now:** ask 2's `null` falls through to `shellAtPrompt`. When that returns `false`, line 213 returns "not gone" and the pointer is pasted.
- **Failure scenario (Windows):**
  1. A Codex or Gemini agent dies on boot.
  2. The OS says alone on ask 1.
  3. On ask 2 the helper times out under load (the case this rule was written for) and answers null.
  4. The user's prompt is two-line (oh-my-posh or Starship on PowerShell, common), so the last OSC 9;9 has a `\n` after it.
  5. `shellAtPrompt` returns false, so the pointer is pasted onto the shell prompt.
  6. The Enter check (`agentGone(id, 1)`) then gets OS `true` and holds the Enter back.
- **Result:** the pointer sits unsent on the shell's input line. That is David's reported symptom, on a platform where the fix claims nothing changed.
- **Likelihood:** rare (three conditions at once), but it breaks an invariant that is written down. No test covers "OS true, then null, then screen false".
- **Fix:** let the screen only add "at prompt". It must never cancel an earlier OS "alone". For example, track `let osSaidAlone = false`, set it when `shellAloneNow` returns `true`, and when the OS is null and `osSaidAlone` is set, treat a `shellAtPrompt` of `false` as `null`, so it counts as gone. This keeps every new test green: "starts once the line goes in while it looks again" never had an OS `true`.
- **Test:** add "OS true, then null, screen shows a submitted line, so nothing is pasted" (mock `terminalShellAlone` true then null, buffer `PS_LINE + '\r\n'`).

### Minor

**M-1. A closed terminal is not cancelled.**
- **Where:** `src/renderer/src/lib/agentLaunch.ts:96-101` and `src/renderer/src/lib/promptReport.ts:40`.
- **What happens:** `readOutputFrom` answers a closed id with `{ output: '' }` and success (terminalOutputBuffer.ts:217). `terminalOutput` returns `''`, not null, so the poll keeps going at 250 ms until the 15 s cap. Then it writes `\r` and the agent command to the dead id.
- **Impact:** it is bounded, and the old blind timer also wrote to a closed id at 4.5 s, so nothing leaks past 15 s. But the poll is not cancelled on close, and if a terminal is restarted under the same id within the window, the old launch types into the new shell.
- **Fix:** in `shellCameUp`, return early (and mark the launch 'failed') when `useTerminalStore.getState().terminals` no longer holds the id.

**M-2. With the integration off, the wait outlasts the overlay (implementer's concern 3).**
- **Where:** `agentLaunch.ts:34-37`.
- **What happens:** a pwsh with no integration waits the full 15 s. Meanwhile the "Launching …" overlay closes at 8 s and the user sees an idle prompt. If they start typing, the flush `\r` then submits their partial line. The old exposure was 4.5 s.
- **Verdict:** defer. The integration-off case is uncommon. A follow-up could fall back to output quiet, the way aiProfiles' `waitForShellReady` does.

**M-3. The docs line is stale (implementer's concern 1).**
- **Where:** `docs/DOCUMENTATION.md:940`.
- **What is wrong:** it still says the pointer is typed as before wherever the OS cannot tell. That is now true only when the prompt report doesn't show the shell at its prompt.
- **Verdict:** defer, correctly. Wording needs David's sign-off. Raise it with him before the release notes, so the docs and the behavior don't drift.

**M-4. Two-line prompts still get the paste (implementer's concern 2).**
- **Where:** `shellIntegration.ts:96-106`. The report is written before the rendered prompt.
- **Verdict:** defer. This is exactly the pre-fix behavior on Unix, so it is not a regression there; I-1 is the one place it does harm.
- **Follow-up:** emit the report at the end of the rendered prompt, which needs a check of how PSReadLine counts prompt width. Or have `atShellPrompt` ignore line breaks that are part of the prompt text.

**M-5. aiProfiles.ts and PastAISessions.tsx still type on a timer (implementer's concern 4).**
- **Verdict:** defer.
  - aiProfiles already waits for the output to go quiet, not on a blind timer.
  - PastAISessions launches Claude only, whose primer is seeded and never typed. Its only exposure is a launch line that may stay unsent on a slow pwsh on macOS; no pointer gets pasted.
- **Follow-up:** reuse `shellCameUp` in both.

**M-6. The e2e wait for the prompt fails silently.**
- **Where:** `e2e/compaction-reprime.spec.ts:180`.
- **What happens:** `await waitForShellLine(termId, false, 30_000)` ignores its result. A shell that never reports burns 30 s and then carries on without saying so.
- **Fix:** expect it to be true, or at least add an annotation. This does not weaken anything: the assertions that follow are unchanged.
- **Related, cosmetic:** the annotation at :186 ("the guard was not exercised here") is now only half true. The screen guard is exercised when the OS answers null.

## Assessment

**Changes needed.** Fix I-1 (a few lines, plus one unit test). It restores the "once the OS said alone, a silent answer counts as gone" invariant on Windows. Everything else is sound and can ship as is. M-1 is a cheap hardening worth folding in with I-1. M-2 through M-6 can be deferred.
