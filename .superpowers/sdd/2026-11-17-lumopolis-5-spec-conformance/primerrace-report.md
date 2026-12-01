# primerrace report (session-restore test 13 on macOS, soak 45484856561 shard 3 copy 2)

## Verdict: does NOT block 1.63.1

- Pre-existing, not a 1.63.1 regression. Checked at the v1.63.0 tag: there is no
  agentLaunchPending/agentLaunchFailed anywhere in agentLaunch.ts or useAutoPrimer.ts, and the
  same blind launch timer (agentLaunch.ts:147) and the same "OS can't tell on the first ask, so
  paste" rule (useAutoPrimer.ts:194-196) are there. In 1.63.0 the primer gate opened on the
  recorded agentCommand, so the window was wider. 1.63.1 narrows it but does not close it.
- It needs a shell the OS cannot read (`shellAlone` answers null): PowerShell/pwsh or Nushell on
  macOS/Linux, WSL, or an unknown shell. Windows-native shells and bash/zsh/fish on Unix get a real
  OS answer, and a launch that did not start is caught there (three "alone" answers, no paste).
- In the failing run the agent's own launch line lost its Enter first. It was typed before pwsh's
  line editor was up, at the e2e's scaled 0.4 s + 0.5 s settle (production waits 4 s + 0.5 s).
  The pointer then joined that line, and its Enter ran both as one PowerShell command. Without the
  pointer the test would still have failed, because the launch line would sit unsent.
- Real users: only someone who restores a workspace (or launches from the Welcome screen, palette
  or account switch) into pwsh on a Mac or Linux box whose pwsh takes more than about 4 s to reach
  its prompt. That is rare, and it was the same or worse in 1.63.0.
- The hotfix version of the fix exists (below). Taking it into 1.63.1 is optional; the race is
  not a reason to hold the release.

## Root cause (file:line, main 28d88a03 and hotfix 40261b51: identical lines unless noted)

1. Restore path: WorkspaceList.tsx:75 calls `launchAgents(agents, ...)`.
2. agentLaunch.ts:100 marks every target `pending`. Lines 171-176 then type blind on a timer:
   `testDelay(SHELL_SETTLE_MS)` (4 s, 0.4 s in e2e), a flush `\r` to every target, then
   COMMAND_DELAY_MS (0.5 s), then `type(t)`.
   - Line 137 `settle` marks the launch `typed` as soon as the bytes are written. 'typed' means
     "written", not "the agent runs".
3. pwsh on macOS starts slowly. Bytes typed before PSReadLine is up are echoed by the tty and then
   re-read without their Enter, so the launch line sits unsent at `PS /…>`.
4. The gate opens on `typed` (useAutoPrimer.ts:565 main / :618 hotfix). The primer reaches
   `injectAutoPrimer`. `agentGone` (useAutoPrimer.ts:194-197 main / :198-201 hotfix) asks
   shellAlone, which answers null for pwsh on Unix. A null on the first ask returns "not gone"
   (`alone === null && answered === 1`).
5. The paste (:273 main / :316 hotfix) lands on the unsent line. The second `agentGone(…, 1)` (:292
   / :335) is also null, so the Enter (:292+ / :335+) submits launch line and pointer as one command.
   Result: PowerShell ParserError "Missing '(' after 'if'".

The same gap covers an agent that fails to start in a null-answer shell (command not found
followed by a fresh prompt): the pointer was pasted and run at the shell.

## The fix (no delay added, no timeout bumped)

A. Primer (`src/renderer/src/hooks/useAutoPrimer.ts`, new `src/renderer/src/lib/promptReport.ts`).
   - New `shellAtPrompt(id)` reads main's buffer of the terminal for the shell integration's
     prompt reports (OSC 9;9 PowerShell/cmd, OSC 7 bash/zsh/fish).
     - It answers true when the last report has no line break after it: a shell at its prompt,
       nothing submitted since.
     - It answers false when a line went in after the report, and null when there is no report
       or no read.
   - `agentGone` now uses `(await shellAloneNow(id)) ?? (await shellAtPrompt(id))`. The OS answer
     stays first and authoritative, so Windows is unchanged. Where the OS is silent, a shell at its
     prompt is treated like "only the shell": asked ALONE_ASKS times, no paste and no Enter.
     - This covers every launcher: launch, restore, relaunch and account switch.
B. Source (`src/renderer/src/lib/agentLaunch.ts`).
   - `launchAgents` sends a target whose shellType is `powershell`, on a host that is not win32
     (and not unknown), neither the flush nor the command until its shell's first prompt report
     is in the buffer.
   - It looks every PROMPT_POLL_MS (250 ms), starting at the normal settle time. A target that
     already has its prompt goes on the normal timer.
   - If no report is seen by PROMPT_WAIT_MS (15 s, not scaled) after the launch began, it types
     anyway. This cap is for a shell whose integration is off, not a delay.
   - A failed or missing read types on the timer as before.
   - The terminal stays launch-pending until it types, so the primer gate stays shut too.
   - Every other target keeps the old synchronous timers.
- Tests written first and seen failing: 4 in tests/renderer/agentLaunch.test.ts and 16 in
  tests/components/useAutoPrimer.test.tsx. They now pass.
  - One existing primer test, "holds the Enter back when a prompt comes up after the paste",
    counted screen reads. It now has the OS answer "agent running", so it still tests only the
    screen look.
- Run one file at a time, all green on both worktrees: agentLaunch, useAutoPrimer, WorkspaceList,
  accountSwitchRun, AppLaunchAccount, AppLaunchAccountTyped, PastAISessionsAccounts, primerPointerShell,
  aiProfilesLaunchTiming and endpointActivityGuard.
  - On main also: TerminalPaneCoverage, TerminalPaneHidden, aiProfiles.lib and aiProfilesAccounts.
  - tsc for web passes, and eslint is clean on the changed files.
  - promptReport.ts and agentLaunch.ts are at 100% coverage. The lines added to useAutoPrimer.ts
    are covered; its uncovered 670-720 are pre-existing and covered by other suites.

## Commits

- main fix: de4910df1d5b749a0555a7d9fa9f62379f1bd914 on t26/primerrace, pushed to refs/batch/primerrace.
- hotfix: 680a84628e8acacbf3ddc30071ce4b8bdcad0677 on t26/primerrace-hotfix (40261b51 + cherry-pick), pushed to
  refs/batch/primerrace-hotfix (not refs/batch/hotfix1631).
  - The only conflict was in useAutoPrimer.test.tsx, where both sides appended a describe at the
    end. I kept both.

## Soaks

Round 1 (fix commits only):
- main de4910df, targeted (session-restore and compaction-reprime, copies [1, 2, 3]): Windows
  45497633188 success, Ubuntu 24.04 45497640075 success. macOS 45497624252: compaction-reprime.spec.ts:147
  failed in shard 1 copies 2 and 3, both tries ("expected a bracketed-paste re-prime to reach the
  terminal"); the other shards passed.
- hotfix 680a8462, targeted: Windows 45498357679 success, Ubuntu 24.04 45498374076 success. macOS
  45498340661 was cancelled (it would hit the same test).
- hotfix 680a8462, whole suite (copies [1]): Windows 45498414442 success, Ubuntu 24.04 45498433011
  success. macOS 45498387120 was cancelled.

Why macOS failed: the test's own fault, the same race. The test typed `node -e ...` 1.5 s after
creating its PowerShell terminal. The OS answered null within 6 ms (pwsh on macOS). The new guard
holds back only when the last prompt report has no line break after it, so node's line had not been
submitted: pwsh lost the typed-ahead Enter, and the guard rightly typed nothing onto that unsent
line. Before the fix the pointer was pasted onto it, which is why the test used to pass. Fix
(test-only): wait for the shell's prompt report before typing, and where the OS cannot tell, wait
for the line to be taken in.
- main e2e fix: b52cb2f61a2e75b8e521d92a7668562c7d28b9dc (refs/batch/primerrace).
- hotfix e2e fix: c2d1f373081075042987d7732e1e19ae2e8f410a (refs/batch/primerrace-hotfix). The
  conflict was only the new helper sitting next to the hotfix's hook helpers; I kept both.

Round 2:
- main b52cb2f6 macOS targeted: 45502594766 success.
- hotfix c2d1f373 targeted: macOS 45502612052 failure (session-restore test 10, see Round 3),
  Windows 45502642845 success, Ubuntu 24.04 45502659084 success.
- hotfix c2d1f373 macOS whole suite (copies [1]): 45502628376 failure, see Round 3.

## Round 3

### session-restore test 10 on macOS (45502612052, shard 2 copy 1, both tries)

`e2e/session-restore.spec.ts:375`: expected "powershell", received "". Tests 11-13 did not run.

Cause: a race in the test, not in the product, and not in the primerrace change.
- The test reads `select.first().inputValue()` a fixed 500 ms after it clicks Settings
  (session-restore.spec.ts:368-374).
- The select's options come from `getAvailableShells()`, an async IPC call
  (`shell:available`, src/main/index.ts:1406, detectAvailableShells in shellDetector.ts:64). The
  call is made in SettingsPane's mount effect (SettingsPane.tsx:205-207). Until it answers, `shells`
  is empty and `<select value={defaultShell}>` (SettingsPane.tsx:351-357) has no option to match,
  so a DOM select reads "".
- Evidence: the trace has the read at t=317937-317968, 507 ms after the click, and it read "". The
  failure snapshot (error-context.md, attached at t=318513, about 550 ms after the read) shows the
  Default Shell select with options Zsh, Bash, PowerShell and PowerShell [selected]. So the saved
  shell did come back, and only the option list was late. A lost setting would read as the default
  shell (zsh), never as "".
- Not the primerrace change: the hotfix diff from 40261b51 touches only agentLaunch.ts (the
  PowerShell launch wait in `launchAgents`, which runs only for terminals with an `agentCommand`,
  agentLaunch.ts:106/115), useAutoPrimer.ts (`agentGone`, called only inside the primer for
  agent terminals, :325 and :351), promptReport.ts, unit tests and compaction-reprime.spec.ts.
  Test 10 creates a plain terminal and restores no workspace after its restart, so none of that
  code runs in the failing window.
- Not hotfix-only: session-restore.spec.ts is identical on main and the hotfix (`git diff
  40261b51 b52cb2f6 -- e2e/session-restore.spec.ts` is empty), and the same race is in both. Main's
  45502594766 passed only because its runners answered in time. Copies 2 and 3 of the hotfix run
  passed the same shard.
- Pre-existing on 40261b51: the baseline soak at the released commit is 45511004622 (macOS,
  session-restore.spec.ts, copies [1, 2, 3]): success. That does not disprove the race, which hit
  1 copy in 3; the code path above is the evidence that it is in the test on every branch.

Fix (test only, both branches): before each read, `await expect(select.locator('option')).not.toHaveCount(0)`.
The value is still read once and compared exactly, so a lost setting still fails.
- main: 719a215551380dc20e56e52b73f90e434c4464e3 (refs/batch/primerrace)
- hotfix: 76985aec1110fab0b42ff848c3862fb45236008a (refs/batch/primerrace-hotfix)

### macOS whole suite at c2d1f373 (45502628376): failure

Shards (1,1), (2,1), (3,1) and (4,1) failed. Every failed test is a Ctrl-key shortcut test, for
example Ctrl+K command palette, Ctrl+Shift+S swarm dashboard, Ctrl+Shift+M memory panel,
Ctrl+Shift+A/D/Y observability panels, Ctrl+/ keybindings, or a test that builds on one of them
(swarm-e2e 3-13, swarm-launch-command, swarm-mcp-unavailable). One is a right-click test
(terminal-features 12) and one is a clipboard paste (clipboard-paste).
- None of them touches the agent launch or the primer.
- The regular CI never runs the whole suite on macOS. test.yml's e2e-smoke-macos runs only
  chrome-smoke, first-run-zero-agents, report-problem, workflow-orchestrator and linked-machines.
- The cancelled round-1 run 45498387120 kept no logs. The baseline is the macOS whole suite at
  40261b51: 45511251623, failure. It fails exactly the same 31 tests as 45502628376 (first tries
  compared with `comm`: none only in either run). So the macOS whole-suite failures exist in the
  released v1.63.1 and are not caused by the primerrace change.

### Round 3 soaks

- 40261b51 (released v1.63.1) macOS session-restore, copies [1, 2, 3]: 45511004622 success.
  (45510981982 was dispatched with a mistyped sha and cancelled.)
- 40261b51 macOS whole suite, copies [1]: 45511251623 failure (the same 31 tests as 45502628376).
- hotfix 76985aec macOS targeted (session-restore + compaction-reprime, copies [1, 2, 3]): 45511737956 success.
- main 719a2155 macOS targeted (same): 45511742564 success.

## Fix round 1 (review primerrace-review.md: I-1, M-1, M-6; M-2 to M-5 parked)

### I-1: a later null from the OS could undo its earlier "only the shell" (useAutoPrimer.ts agentGone)

Root cause: `alone = (await shellAloneNow(id)) ?? (await shellAtPrompt(id))` asked the screen on
EVERY null, the null that follows an OS "true" included. Before the change that null meant gone
(the documented rule). With the screen asked in its place, a screen reading of false (a two-line
prompt puts a line break after its report) returned "not gone", and the pointer was pasted at the
shell prompt. That is Windows too, where the OS answers and the helper can time out under load.

Fix: agentGone remembers that the OS said "only the shell" (`osSaidAlone`). A null after that
returns gone at once, without asking the screen. The screen is asked only on a null that has no
OS "true" before it, so it can only add "at its prompt", never take an OS answer back.

Test (tests/components/useAutoPrimer.test.tsx, "types nothing once the OS said only the shell and
then could not tell, on %s"): the OS answers true then null, and the screen shows a two-line prompt,
or a submitted line. Expected: nothing written, and the OS asked twice. Both cases fail on the
previous useAutoPrimer.ts (checked by putting HEAD's file back and running the test file): 2
failed, 264 passed. With the fix: 266 passed on main, 282 passed on the hotfix.

### M-1: a launch waiting for its first prompt was not cancelled when the terminal closed (agentLaunch.ts)

Root cause: `shellCameUp` polled `readTerminalBuffer`, and main answers a closed id with an empty
success (terminalOutputBuffer.ts:217). So it went on to the 15 s cap and then wrote the flush and
the command to the dead id, or to a new shell that was back under the same id.

Fix: `watchTerminal(id)` subscribes to the terminal store from the start of the launch, one watch
for each terminal that waits. `gone()` turns true once the terminal has been in the store and then
left it, and it stays true when a terminal with that id comes back, since that is a new shell.
- `shellCameUp` checks `gone()` before and after each read and returns false when it is set.
- Then neither the flush nor the command is typed.
- The command is checked once more after COMMAND_DELAY_MS, so a terminal closed between the flush and the command gets no command.
- The watch is stopped on every path.
- A terminal added to the store after the launch began is waited for as before (it was never seen, so it is not gone).
- The launch is not marked 'failed' for a gone terminal: the id is not in the store, or belongs to a new terminal whose fields this launch must not touch.

Tests (tests/renderer/agentLaunch.test.ts, "a terminal closed or replaced while its launch waits",
8 cases): closed before its prompt, which also checks it stops looking; back under the same id;
closed during the shell settle; closed during a read; closed between the flush and the command;
added after the launch, then launched; added after the launch, then closed; the watch stops once
the launch is done. Six of them fail on the previous agentLaunch.ts (6 failed, 46 passed). With
the fix: 52 passed on both branches.

Coverage (the two test files): agentLaunch.ts and promptReport.ts 100/100/100/100.
useAutoPrimer.ts is uncovered only in code this change did not touch: the reprime default sleep at
:395, and useCompactionReprimer at :678-728, which is the earlier 672-722 moved down 6 lines.

Also run, on both branches: AppLaunchAccount (8), AppLaunchAccountTyped (2), PastAISessionsAccounts (21),
WorkspaceList (35), accountSwitchRun (56) and aiProfiles.lib (35), all passing. The renderer
typecheck (tsconfig.web.json) has no type errors.

### M-6: the e2e wait for the prompt ignored its result (compaction-reprime.spec.ts)

Root cause: `await waitForShellLine(termId, false, 30_000)` dropped its boolean, so a shell that
never reported a prompt cost 30 s and the test carried on as if it had.

Fix: `expect(await waitForShellLine(termId, false, 30_000), 'expected the shell to report its
prompt (OSC 9;9 or OSC 7) within 30 s').toBe(true)`. The note for a shell the OS cannot read now
says that the prompt-report half of the guard ran. No other assertion changed.

### Commits

- main (refs/batch/primerrace): 36c505df88d31ea103f249896daf5753bb123bd5 (I-1, M-1, unit tests),
  5408d483fb2ad5b35b7fd47c8c2e9a0893252828 (M-6, the head).
- hotfix (refs/batch/primerrace-hotfix): 16279675537ead5ab8fa0885b8751ecff89832a4 (cherry-pick of
  36c505df, no conflicts), 3c045104ff3b8ccf95d02819aab751a3b84abfb7 (M-6, the head).

### Soaks (session-restore + compaction-reprime, copies [1, 2, 3])

- main 5408d483 macOS: 45527926488 PENDING.
- hotfix 3c045104 macOS: 45527896606 PENDING.
- main 5408d483 windows-latest: 45527929452 PENDING.
- Cancelled: 45527891760 (macOS) and 45527901450 (Windows). Both were dispatched at 36c505df,
  which does not have the M-6 test change.

## Concerns

- docs/DOCUMENTATION.md:940 says "Where the OS can't say from the start (WSL, a shell it doesn't
  read, a failed query), the pointer is typed as before." That is now only true when the shell's
  prompt report doesn't say it is at its prompt. I left it alone because the brief said no wording
  changes.
- A prompt drawn over two lines (oh-my-posh and similar) has a line break after its report. It reads
  as "a line was submitted", so the primer behaves as before for those shells (it pastes). The
  launch wait is unaffected.
- A pwsh with Termpolis's integration turned off reports no prompt. On macOS/Linux its launch now
  waits up to 15 s before it types. The "Launching …" overlay (8 s) can close before the command
  goes in.
- The launch wait polls `readTerminalBuffer`, whose preload wrapper calls `terminalData.noteReplay`.
  `promptShowing` and the conductor already do the same.
- Other launch paths still type on a blind timer and were not changed, because the primer guard (A)
  already covers the pointer for them:
  - aiProfiles.ts (new agent terminal: flush, then waitForShellReady on quiet);
  - PastAISessions.tsx (resume, 800 ms timer, Claude only).
  A slow pwsh on macOS could still leave their launch line unsent. They could reuse
  `shellCameUp` later.
- An agent that writes OSC 7 or OSC 9;9 itself, with no newline after it, would read as "at the
  prompt" where the OS is silent. The pointer would then be held back (no recall), never mistyped.
