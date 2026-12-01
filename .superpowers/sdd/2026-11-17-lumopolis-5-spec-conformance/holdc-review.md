# HOLD-C Opus review, Round 1 (c65a0a2b)

Reviewed `git diff 572f6c2c c65a0a2b` (6 commits, 16 files, +617/-334) against the HOLD-C ruling (signoff-decisions.md:145, 2026-11-28). Files were read at c65a0a2b. The changed suites were run in the termpolis-holdb worktree: switchExitEvidence, limitLook, accountsUnseen, accountsRecall and worldGitSource, 283/283 passing. Two behaviours were confirmed with a throwaway probe test, which has been deleted and left nothing in the worktree.

## Verdict: LAND AFTER FIXES

The core of HOLD-C is right.
- `promptSince` replaces the screen-timing reads (the quiet spell, the second look, `firstPromptRead`, `exitVisible`).
- `exitConfirmed`, `livenessNow` and `shellBack` now type only on the OS's word or on a prompt report after the mark.
- No typing path into a live agent was added.
- Nothing in src, tests, e2e, docs, scripts or termpolis-web still references a removed export (`exitVisible`, `settledQuiet`, `firstPromptRead`, `boxClosed`, `agentShaped`/`AGENT_SHAPED`, `FIRST_PROMPT_SETTLE_MS`, `QuietLook`, `shellSince`).
- The `_realPty.ts` change uses the real `integrationFile`/`integrationEnv`/`integrationArgs` from src, so it does not mask a difference from the real app. `bare` covers a terminal whose integration did not load.

Three things need fixing first:
- the new `resume-not-found` meaning leaks into a card that now states something false, and into an automatic `assumeExited` retry (F1);
- the record-keeping side of the ruling pins a dead start record forever in silent shells, which carries the wrong flags or resumes the wrong conversation (F2);
- a window-trim edge makes the same happen in a shell that does report its prompts (F3).

## Findings

### F1. MAJOR: `resume-not-found` now also means "Codex may still be running", but the card and the swarm still treat it as "the shell is at its prompt"
- **Where:**
  - src/main/accountSwitch.ts:919 (`if (!(await shellBack(...))) return { kind: 'resume-not-found' }`)
  - src/renderer/src/lib/accountSwitchRun.ts:172-173
  - src/renderer/src/lib/swarmRestart.ts:690
- **What changed:** at 572f6c2c, `resume-not-found` came only from line 928 (Claude's "No conversation found", after which the CLI is gone). HOLD-C adds a second source: Codex said "No saved session found" and nothing proves the shell is back. Codex may still be up.
- **Consumers not updated:**
  - **The card (accountSwitchRun.ts:173)** still says "The shell is at its prompt, and the conversation is still on {from}". It offers "Start a new session on {to}", which is `again({ answers: { assumeExited: true, fresh: true } })`. The user is told something nobody established, then asked to confirm an exit on the strength of it. This is user-facing text that is now false, and no sign-off covers that.
  - **The swarm (swarmRestart.ts:690)** retries every `resume-not-found` at once with `{ assumeExited: true, fresh: true }`, with no user involved. So the exact case `shellBack` was written to protect (Codex that stays up, "is sent nothing") gets a machine-made "the user says it exited" a moment later.
- **What the retry does:** it reaches `boxStillDrawn = liveness(...) !== 'gone'` (accountSwitch.ts:844) and so `typeAtPrompt(..., sacrifice=false)`.
  - If Codex's box is still drawn, the 16-character probe lands in it, and `CLEAR_BOX_KEYS` (20 × Ctrl-U, src/shared/accountSwitch.ts:36) is typed into the live agent.
  - If Codex shows something without a box, the probe goes in as keystrokes to a live TUI and is then Backspaced out.
  - Either way, keys reach a live agent with no evidence, which the ruling forbids.
- **Test gap:** switchExitEvidence.test.ts ("stays up, with the OS saying so, is sent nothing more") stops at `runAccountSwitch`. It does not cover the swarm's follow-up call.
- **Fix:**
  - Give the unproven case its own outcome, or a flag. Examples: `{ kind: 'resume-not-found', shellUnproven: true }`, or `not-exited` with a why: "Codex said {to} can't see the conversation, and Termpolis can't tell whether it exited".
  - The card should then say only what is known, and offer "It has exited" (`exited`) next to the new-session action.
  - swarmRestart should retry automatically only on the proven `resume-not-found`, and report the unproven one as not restarted.
  - Add a swarmRestart test where Codex stays up after "No saved session found" and assert that no key at all is written.

### F2. MAJOR: in a shell with no prompt report and no foreground read, the start record never ends, so a later launch is never recorded
- **Where:**
  - src/main/limitLook.ts:74-77 (`agentGone`)
  - limitLook.ts:92-93 (`live = !start.ended`)
  - limitLook.ts:139-145 (`noteEnteredLine`, and the comment at 140-142)
  - src/main/accountsIpc.ts:473-481 (`noteUnseenLaunch`)
  - encoded by tests/electron/accountsUnseen.test.ts:139
- **Mechanism:** `agentGone` is now `start.ended || promptSince(...) || atShell` after the grace period. On Windows `atShell` is undefined, and nothing in limitLook or accountsIpc asks `shellAlone`. So when the prompt does not report, the record can never end. That covers:
  - Git Bash whose rc assigns its own `PROMPT_COMMAND`, which overwrites the env-delivered report (shellIntegration.ts:375; `_realPty.ts` itself notes that David's rc has one);
  - WSL;
  - unknown shells;
  - integration turned off.
- **Effect:** every later launch fails `gone` and starts no record. The comment says the record "stays the agent's until the OS or the shell says otherwise", but the OS is never asked on this path.
- **Failure scenario** (Git Bash on Windows, rc with its own PROMPT_COMMAND):
  1. The user runs `claude --model opus`, exits, then runs `codex`.
  2. The record still says claude, `live` stays true and the chip reads Claude. The chooser reads Codex's limit screens under Claude's label (`detectAgentStatus(..., ACCOUNT_AGENT_LABEL[start.agent])`).
  3. Turns marked in Codex's box are put on the dead Claude record.
  4. A switch still goes ahead, because `livenessNow` asks the OS and Git Bash answers. But:
     - `carryForSwitch` reads the old `commands[0]`, so the relaunch carries `--model opus` and drops or adds `--dangerously-skip-permissions` from the wrong launch.
     - With no hint on screen, the claude fallback `ctx.sessionId && hasTranscript` resumes the old conversation instead of the fresh one the user started. That is SAFETY-R3-1 again, in silent shells. Example: Termpolis restored with `--resume A`, the user exits and runs a plain `claude`, and a switch brings back A.
- **Not covered by the ruling:** it accepted that the switch "types nothing" where nothing proves an exit. It did not rule that bookkeeping should keep a dead record forever, and noting a new launch types nothing.
- **Fix** (any one of these):
  - (a) A launch line entered while the record is not proven ended replaces it with an `unsure` start of the launched agent (a bare relaunch that says so, as `noteUnseenLaunch` already does), and clears `noteTerminalSession`. A launch typed into a live agent's box is a prompt, not a line at the shell: keep the `l.box >= 0` turn branch ahead of it.
  - (b) Have `agentGone` consult a cached `shellAlone` result (main already primes it) the way `livenessNow` does.
  - (c) Get an explicit sign-off that this cost is accepted, and fix the comment at limitLook.ts:140-142 so it does not claim an OS check that does not happen.

  Option (a) or (b) is preferred. Whichever is chosen, accountsUnseen.test.ts:139 must change, because it asserts the stale record.

### F3. MINOR: a start recorded before the shell's first prompt loses its exit once the launch scrolls out of the 32 KB window
- **Where:** src/main/accountSwitch.ts:337-344 (`promptSince`), together with src/main/accountsIpc.ts:226-229 (`setStart` sets `prompted` once, at the start).
- **Mechanism:** when the shell had reported nothing at launch (the slow Git Bash of #106, or a line typed before the first prompt), `prompted` is unset, and `promptSince` drops the first report since `at` as "its first prompt".
  - After about a minute of agent output, `at` falls before the window. `indexOf` clamps it to 0, and the shell's real first prompt is already gone from `raw`.
  - The first report left in the window is the exit prompt, and it is the one dropped.
  - Probe result: `promptSince(unprompted)` = false, `promptSince(prompted)` = true. `agentGone` = false and `liveness` = unknown for an exited agent whose prompt did report.
- **Effect:** until the shell prints a second prompt, F2's effects happen in a reporting shell. The `codex` typed at that first prompt is not recorded, and the record stays live. The switch on Windows and Unix is still saved by the OS. On WSL with integration it reports unknown-exit for an agent that has exited.
- **Fix:** latch `prompted` when the first report after the start is seen, not only at `setStart`. For example, in the look that sees it (`noteLife`/`lookForLimit`), or whenever `reportedFamilies` flips for the terminal. Alternatively, in `promptSince`, treat a clamped `from` (`at` before the window) with `prompted` unset as needing the first report to be in the window before it is dropped. Add a limitLook test with `end - at > raw.length`.

### F4. NIT: the "within a second" bound in the new worldGitSource test cannot fail
- **Where:** tests/electron/worldGitSource.test.ts:372 (`expect(t - elapsed).toBeLessThanOrEqual(1000)`).
- **Problem:** `t` is set only by the fake `execFile`, to `elapsed`, and nothing advances it afterwards, so `t - elapsed` is always 0. The test checks the AUTH and TIMEOUT classification at 11 s and 60 s, which is worth keeping. But the latency bound that worldGitHttps.test.ts now points to (the comment at worldGitHttps.test.ts:158-160) is never tested.
- **Fix:** have the deps' wait or sleep advance `t` (or use fake timers that drive `now`), so that a delay added in `cloneRepo` after git answers fails the bound. Or drop the bound and the claim in both comments.

## Checked, no finding
- **`promptSince` precedence:** `(prompted || reported-before) ? prompts : prompts.slice(1)` is correct. The "nothing printed before the report" guard correctly rejects the shell's extra prompt before the echo.
- **`exitConfirmed`:** the mark is taken before `/exit` is typed, so the echo counts as printed. With `alone === null` and seen = `'hint'`, it waits the remaining time for `shell()` and otherwise returns null, so nothing is typed.
- **`livenessNow`:** no second look. `alone === false` with unknown plus a hint at the foot goes to `processGone` (`waitForExit` with a ceiling), which is OS evidence.
- **`shellBack`:** positive evidence only: `promptSince(mark, [line], true)`, or the OS.
- **agy:** `assumeExited` now reads `hintAtFoot` directly, the same as before for that path. The resume step always probes (`sacrifice=false`), and an unconfirmed exit returns `not-exited`, as the ruling says.
- **MCP-server path:** `readScreen` and `sinceStarted` are unchanged. Exporting `promptsIn` changes no behaviour.
- **`setStart` prompted from `reportedFamilies`:** a nested shell of another family cannot cause a false exit. A prompted start in a silent nested shell simply never sees a report, which falls under F2.
- **`noteEnteredLine` `/resume`:** moves `at` and sets `prompted`, which is correct because the shell's first prompt is long past.
- **`_realPty.ts`:** writes and removes its temp integration file, and uses production argv and env.
- **accountsChooserE2eMock:** the new `bare` case asserts `unknown-exit` with zero writes.
- **switchExitEvidence.test.ts:** the probes assert observable keys (no line clear and no Enter at the prompt, no 1000 ms second-look sleep) and outcomes, not internals. "A real shell with integration still switches with no wait" pins `writeAt[0] === 0` and a single relaunch line.
- **User-facing copy:** none changed in this diff. F1 is copy that the diff made false without editing it.

## Round 2 (Opus, 549b5aa4)

### Verdict: LAND AFTER FIXES
The R1 fixes are correct. F1, F2, F3 and F4 are each closed as ruled, and nothing in the round types into a live agent.
- **Must fix:** R2-1 (copy the residual made false) and R2-2 (a cached OS answer can end a live agent's record).
- **Should fix before landing:** R2-3 and R2-4.
- **Needs a ruling, may be deferred:** R2-5.

**How I checked:** I read all 18 changed files (diff bc4c3e2c..549b5aa4) and their callers. I ran vitest on the ten changed suites together: 705/706 passed. The one failure was `worldGitSource.test.ts:1181` (`process.kill(pid, 0)` on a real child). That test is outside this diff, and it passed alone (90/90), so it is the known flake under concurrent load. `terminalManager.test.ts` alone passed 69/69.
- **Confirmed by a test:** R2-1 (the branch's own test pins the false text).
- **From reading only:** every other finding.

### R2-1. MEDIUM: the residual's card says the agent "may still be running here, on {from}", but it was relaunched on {to}
- **Where:**
  - src/renderer/src/lib/accountSwitchRun.ts:156 (`exit-unconfirmed` `now`).
  - src/main/accountSwitch.ts:952 (step 9 records `target`).
  - The two returns at src/main/accountSwitch.ts:968 and :979.
  - Pinned by tests/lib/accountSwitchRun.test.ts:243.
- **Scenario:**
  1. Codex on personal; switch to codedev.
  2. The exit is confirmed, and the account line plus `codex resume <id>` is entered.
  3. Codex prints "no session found", and the shell is not proven back.
  4. Result: `exit-unconfirmed`.
- **Why the card is wrong:** the program that may still be running is the relaunched one, started under codedev's environment. The shell itself is also on codedev, because the account line exports it into the shell session for posix, cmd and PowerShell. The terminal chip shows codedev, since step 9 recorded it. Yet the card says "Codex may still be running here, on personal." The test at :243 pins exactly that text, with `to` = codedev. The same applies to Claude Code's generic not-found at :979.
- **The account should not be rolled back:**
  - The recorded target matches the shell's environment.
  - `unsettled` already lets "Try again" to codedev through the "already runs on" refusal (accountsIpc.ts ~1540).
  - A rollback would make a later switch to personal wrongly refuse, or skip the account line, while the shell is on codedev.
- **Fix:**
  - Mark the outcome (`{ kind: 'exit-unconfirmed', relaunched: true }`) at the two post-step-9 returns only. :912 and :916 come before step 9, so "on {from}" stays true there.
  - In `cardFor`, fill the same template with `to`: "{name} may still be running here, on {to}." The sentence is unchanged and only the value changes, so no new copy is needed.
  - Update :243 to expect codedev, and add the pre-step-9 case expecting personal.

### R2-2. MEDIUM: a cached "only the shell" answer asked before the agent reached the console ends a live agent's record for good
- **Where:**
  - src/main/limitLook.ts:91 (`io.aloneSince?.(id, ready) === true`, where `ready = start.time + 3000`).
  - src/main/terminalManager.ts:597-618 (`lastAlone` is kept until the next ask, and is never invalidated by later output).
  - The latch sites limitLook.ts:116 and :168.
- **Scenario:**
  1. A new Git Bash terminal is opened, and `claude` is typed before the first prompt (the slow rc of #106).
  2. Or: a Termpolis launch whose agent takes more than 3 s to attach on a busy laptop.
  3. At 3–6 s, something asks `shellAlone`: the auto-primer's up-to-3 asks 2 s apart (useAutoPrimer.ts:202-219, whose own comment says an agent still starting "reads exactly like the one for an agent that has gone"), an MCP submit, or the model switch.
  4. The OS truthfully answers `true` (the agent is not on the console yet), and it is cached with `askedAt >= ready`.
- **Effect:**
  - The next look reads `agentGone` = true and latches `ended` on an agent that then runs for hours.
  - `lookForLimit` reports `live: false`, so the limit chooser and the swarm offer never open for it.
  - A prompt typed later in its box that reads like a launch ("claude --model opus explain this") passes `gone` at :167 and becomes a new start record. It is not marked unsure, so the switch then carries flags parsed from a prompt.
  - This affects every Windows terminal, not only silent ones, because `agentGone` checks `aloneSince` whether or not the shell reports prompts.
- **Fix:** accept an `aloneSince` answer only if it was asked after the agent was seen up. Keep `seenUpAt` on the start record (the first look with the agent's box or work drawn since `at`, or `turnedAt`), and pass `max(ready, seenUpAt)`. With no `seenUpAt`, no answer counts (fail closed). Add tests:
  - A `true` asked between `ready` and the first box does not end the record.
  - One asked after the box does end it.

### R2-3. MINOR: after the residual, a swarm restart tells the conductor to look for a limit the switch already removed
- **Where:** src/renderer/src/lib/swarmRestart.ts:225-234 (`exitedWhy` returns undefined for `exit-unconfirmed`), then `reportWorkerStop` → swarmStopReports.ts:137-170.
- **Scenario:**
  1. A worker on personal hits its limit, and the restart switches it to codedev.
  2. The relaunch prints "not found" and the shell is not proven back, so the outcome is `exit-unconfirmed`.
  3. The conductor is sent "is blocked: {limit}. Check its screen with read_output first: if the limit is there, close its terminal...".
  4. The limit is no longer on screen. What is there is the target's "no session" and possibly a running Codex, so the conductor's check finds no limit.
- **Effect:** the worker's task can be left stranded.
- **Fix:** use the R2-1 flag, and give the conductor a why for `exit-unconfirmed` with `relaunched` (conductor-facing text, not user copy). For example: "the other account's agent said the session was not found and may still be running there". `afterExit`'s "is no longer running there" is unproven here, so do not reuse it. Add a swarmRestart test for the conductor message.

### R2-4. MINOR: a launch recalled from history (Up, Enter) in a terminal that can't show an exit still leaves the old record live
- **Where:** src/main/accountsIpc.ts:476-484 (`noteUnseenLaunch` still requires `agentGone`), reached from noteLine :491-495.
- **Scenario:**
  1. Claude Code is started with `--model opus --dangerously-skip-permissions` in Git Bash whose rc sets its own PROMPT_COMMAND, on Windows (no report, no foreground).
  2. The user quits it, presses Up to recall a plain `claude`, and presses Enter.
  3. The empty typed line goes to `noteUnseenLaunch`. `agentGone` is false, so nothing is recorded.
  4. Switch, then "It has exited": the switch carries the old flags and resumes the old session id.
- **Why it matters:** R1 F2 closed this for typed lines (`overUnended`), but not for recalled ones. Typing nothing without the user's word still holds.
- **Fix:** in `noteUnseenLaunch`, where `showsExit` is false and the record was not seen gone, record `{ commands: [prev.agent], unsure: true, overUnended: true }`, as noteEnteredLine :186 does, and drop the session (`noteTerminalSession(null)`). Add an accountsUnseen test for the silent terminal.

### R2-5. LOW (ruling): `inBox` false negatives turn a live agent's record into an over-unended one
- **Where:** src/main/limitLook.ts:182 and :193-196.
- **Scenarios:**
  - A multi-line paste that starts "claude …" into Claude Code's box. gatherLines joins it to "claude …; …", but the box draws "[Pasted text #1 +N lines]".
  - A launch-shaped line entered while a picker or dialog replaces the box.
  - Either way, in a terminal with no prompt report on Windows, `inBox` is false, so `over` is true.
- **Effect:** fail closed, since nothing is typed. But noteLife drops the session (`noteTerminalSession(null)`), the switch then needs the user's word and resumes nothing, and the limit chooser re-keys on the new `startAt`.
- **Checked:**
  - A narrow box (wrapped rows are joined, and `bareText` drops the breaks) is fine.
  - Non-ASCII (`\p{L}\p{N}`) is fine.
  - A surrogate split at 40 characters is harmless.
  - A false positive needs a stale box holding the same text.
- **Fix options:**
  - Pass a "pasted" flag from gatherLines and leave the record as is for a pasted line. This trades back the F2 hole for pasted launches.
  - Or accept the loss as fail-closed and say so in signoff-decisions.md.

### Checked, no finding (round 2)
- **F1:** closed.
  - Both not-found returns after step 9 prove `shellBack` (prompt report since the Enter, or the OS gone) before `resume-not-found`. Otherwise they give `exit-unconfirmed` with nothing typed after it.
  - The swarm's assumeExited+fresh retry (swarmRestart.ts:691) fires only on `resume-not-found`.
  - The pre-step-9 `exit-unconfirmed` (:912, :916) still says "on {from}", which is correct there.
- **F2:** closed for typed lines.
  - An over start returns `unknown-exit` with zero writes unless the user said it exited.
  - With assumeExited, `noSession` is forced and the carry is the bare agent name: no flags, no session, no worktree.
  - agy names no conversation for an over start (agySwitch.ts:71-73).
  - noteLife clears the session.
- **F3:** closed.
  - `notePrompted` latches `prompted` plus `shellFrom` at the first look that sees the first report's row entered. A report before `at` gives `prompted` alone. A start already out of the window stays unprompted, which fails closed.
  - With a multi-line PS1 (Git Bash default), `shellFrom` can land inside the first prompt. That is still after its report and before the agent, so it is correct.
  - The switch's `liveness` latches as well (`shellBackSince`). `/resume` clears `shellFrom`.
- **F4:** closed. The clock is now the fake timers', `sleep` advances it, and `runAllTimersAsync` drives it, so a delay added after git's answer would fail the bound.
- **Regressions:**
  - No path types into a live agent.
  - limitWatch keys stops on `startAt` (limitWatch.ts:73), so a new over record correctly re-keys and stays quiet until a turn.
  - terminalOutputBuffer is untouched.
  - `aloneSince` never asks the OS (EDR rule kept). The switch's own post-`/exit` answer is older than the relaunch's `ready`, so it cannot end the relaunched record.

## Round 3 (Opus, 56462f2a)

### Verdict: LAND AFTER FIXES
C1, C2, C3, R2-1, R2-2, R2-3 and Codex MINOR 5 are implemented as ruled. R2-4 is implemented too broadly: it now also catches arrow-key answers in a live agent's dialog (R3-1, must fix). Nothing found types /exit or Enter into a live agent or a plain shell. One leftover Esc can go to a shell (R3-2).

**How I checked:**
- Read `git diff 549b5aa4 56462f2a`, all 16 files, and their callers.
- Ran the 5 new or changed suites at 96a6ba61: 25 red, and each red test maps to C1, C2, C3, R2-1 to R2-4 or MINOR 5.
- Ran 8 suites at 56462f2a: 1131/1131 green.
- Ran scratch probes in a throwaway worktree, since removed. R3-1 and R3-2 are confirmed by probes.

**Common case is fine:** a Claude frame left above a bash or zsh prompt switches with a prompt report or `shellAlone` true. With neither, it gives unknown-exit and types nothing. Tests: switchExitEvidence C2 `it.each`.

**Copy:** no user-facing string changed. `cardFor` only puts `to` into the existing template. The "input held text..." refusal is gone from the switch, which is MINOR 5 as ruled. The new conductor text in swarmRestart.ts:235 and swarmStopReports.ts:165 is agent-facing.

### R3-1. MEDIUM: arrow keys plus Enter in a live agent's dialog replace its record with an overUnended one (R2-4 too broad)
- **Where:** src/main/accountsIpc.ts:486. noteLine :500-505 sends every empty line marked "edited" here, and Down or Up marks a line edited.
- **Scenario (probe):**
  1. David's silent Git Bash on Windows; `claude --model opus --resume <id>` is running.
  2. A permission prompt replaces the box ("Do you want to proceed? ❯ 1. Yes").
  3. The user presses Down, then Enter.
  4. The live record (seenUpAt, turned) becomes `{commands:['claude'], unsure, overUnended}`, and the session is dropped.
- **Effect:** after this, every switch gives unknown-exit, and "It has exited" relaunches a bare `claude` with no conversation. Nothing is typed into the agent. This happens after the most common dialog interaction, not only the rare R2-5 paste.
- **Fix:** keep the record when the foot shows the agent's own dialog, menu or busy line (`detectAgentStatus` waiting_for_input or blocked, or `isBusyOnScreen`) with no shell row under it. The cleaner alternative: record only where the foot's last row is a shell row (not indented, not the agent's).
- **Test:** Down+Enter on Claude's permission menu and on its /resume picker in a silent terminal leaves the record unchanged.

### R3-2. LOW: a frame left above the prompt that shows the limit menu with no box still gets Esc
- **Where:** src/main/accountSwitch.ts:420, then :931-933.
- **Scenario (probe):**
  1. Claude Code's /rate-limit-options menu has replaced the box. This is the real 2.1.302 capture: the rule above ❯ is overwritten. In _switchTerminal.ts:243 the box row is gone.
  2. The user quits from the menu, and the frame stays above `user@host:~$`.
  3. There is no prompt report and no OS answer (for example WSL).
  4. `liveness` returns live (box < 0 skips the `boxAtFoot` test), and Esc is written to the shell. The switch then ends unknown-exit.
- **Why it matters:** C2's "never type and then refuse". In PowerShell, Esc clears the user's line.
- **Fix:** apply the foot test to box-less live states. A menu, dialog or busy line with a shell row under it is unknown.

### R3-3. LOW (needs a real capture): `boxAtFoot` assumes every row under the box is indented
- **Where:** src/shared/agentStatusDetector.ts:335.
- **Scenario:** a custom statusLine, or a notification row, that Claude Code draws at column 0 under a live box. The probe gives `boxAtFoot` false, so a live Claude is unknown-exit and nothing is typed.
- **Effect:** fails safe, but it would block every switch for that user.
- **Fix:** add a real capture with a custom statusLine (David's own) as a fixture before landing.

### R3-4. LOW (accepted by C2, noted): Claude exited and its frame is at the foot, but a slow git prompt is not drawn yet
- **Scenario:** no OS answer and no report, so the box at the foot reads live. `/exit` is typed into the shell with no Enter, then Ctrl+U clears it, and the result is exit-unconfirmed.
- **Why it is accepted:** the C2 rule ("live box at the cursor rows") is met, and nothing runs. It cannot be decided without the OS.

## Round 4 (Opus, cbb3e149)

### Verdict: LAND AFTER FIXES (F1, F2; F3 may be a note)

The ruling "screen content may only veto, never authorize" holds at every pty write site. I traced them all in src/main/accountSwitch.ts:
- typeIntoBox, :521-545.
- typeAtPrompt, both the probe branch and the sacrificial branch.
- The landed-based rest of the line.
- The Esc writes at :955-962.
- agySwitch.ts:69-90.

What gates each write:
- Esc and `/exit` are written only on OS false.
- The Enter after `/exit` re-checks the authorizer (H3-2), and 'withheld' maps to exit-unconfirmed.
- The sacrificial clear runs only after one of: OS true, shellSays, atShell, or processGone.
- The probe path runs only on the user's word, after exitVetoed.
- shellBack asks the OS first (:845).

Status of the other items:
- H3-3: in (exitVetoed, :548-551). H3-5: noteUnseenLaunch's agentAtFoot check is in (accountsIpc.ts:476-495).
- H3-4: in (one shared PROMPT_REPORT matcher).
- R3-1, R3-2 and R3-4: resolved, with tests in switchAuthorizer.test.ts.
- R3-3: now only loses a veto, never authorizes. The fixture is still wanted.

I read the tests; I did not run vitest in this round.

### F1. LOW-MEDIUM: an OSC 133/633 B mark counts as a new prompt, so a multi-line prompt is never "latest"
- **Where:** src/shared/accountSwitch.ts:469 (PROMPT_REPORT includes B), plus mcpServer.ts:870 promptsIn and :968 promptLatest.
- **Scenario:**
  1. The shell prints `133;A`, then `user@host ~/repo\n`, then `❯ `, then `133;B`. This comes from p10k or a two-line starship theme with iTerm2 integration on mac, oh-my-posh multi-line in pwsh, or fish 4 native marks.
  2. The `\n` makes B start a new prompt, and nothing follows B.
  3. promptLatest is false, so the shell-report authorizer (H3-1 ii) is dead for these users.
  4. It fails closed, but where the OS gives no answer, every switch ends unknown-exit.
- **Fix:** treat B (and 633;B) as the end of the prompt that A started, not as a new start. Test it with a two-line prompt that ends in B.

### F2. LOW: exitVetoed still applies the screen veto after processGone() has proved the agent gone
- **Where:** accountSwitch.ts:550-551.
- **Scenario:**
  1. Claude's hooks are still tearing down when the user clicks "It has exited", so the OS says false.
  2. processGone() then turns true.
  3. `alone` is still false, so `alone !== true` lets the screen veto run.
  4. Git Bash is still drawing its slow git prompt (5-15 s), so the dead box is at the foot.
  5. The result is a veto, which reports exit-unconfirmed even though the OS confirmed the exit.
- **Fix:** treat processGone() true as alone true. That makes the code match the ruling, where the OS outranks the screen.

### F3. LOW: a fancy prompt's last row that starts with ╰ or └ is never a shellRow
- **Where:** src/shared/agentStatusDetector.ts:354.
- **Scenario:**
  1. A box-less frame (the rate-limit menu) is left above an oh-my-posh, p10k or starship `╰─❯` prompt.
  2. There is no OS answer (WSL, nu, or a failed helper).
  3. The detector falls through to detectAgentStatus, which reports blocked, so every "It has exited" is vetoed for good.
- **Fix:** accept `^[╰└]─.*[$%#>❯]\s*$` as a shell row, or note it as a known limit.

### F4. INFO: livenessNow returns gone on `alone === true` without the "asked after seenUpAt" check
- **Where:** accountSwitch.ts:478.
- **Scenario:** a switch fired between a typed `claude` and the agent spawning. The sacrificial clear and Enter go to the shell, then the probe lands in the box, which gives agent-alive. Nothing is lost, but the ruling's wording is not met.

### F5. INFO: cases that fail closed
- A two-row Git Bash path that wraps past PROMPT_ROWS=3 in a narrow pane.
- An agent passing a raw OSC 7 or 133 through: H3-1 ii accepts this as the residual risk, and the OS outranks it.
- Codex's OSC 9 notifications do not match `9;9;`.

### F6. INFO: the platform report the ruling asked for is missing from the diff
From the code, the OS answer is unavailable in these cases:
- **Windows:** WSL under System32, unknown shells, or a console helper failure (src/main/shellAlone.ts:49-67).
- **mac/Linux:** a host pty, or no job control (terminalManager.ts:421).

In those cases a live agent always gives unknown-exit, so the user must quit by hand first. The card copy should say so.


## Round 5 (Opus, a05df3fd)

Reviewed `git diff 8cc236de a05df3fd` (8cc236de is the tree R4 reviewed as cbb3e149), read through `git show a05df3fd:<path>`. Tests were not run by me; red-first evidence was not checked against history.

**Verdict: HOLD.** The one gate (switchGate.ts) is sound and the R4 findings F1-F4 are fixed with named tests. But H4-3's verified prompt mark never reaches bash (finding 1), the shell Termpolis ships as David's default on Windows and the default on most Linux and macOS installs. On bash the shell key falls back to the OS word alone, and the tests cannot see it because they build every filter with the nonce by hand. The one-owner ruling is also only half met (finding 2). Both are small fixes. After them and a re-check, LAND.

### Findings

1. **HIGH: bash is never given a prompt nonce, so every bash mark is voided and H4-3 does nothing in bash.**
   - Where: `src/main/terminalManager.ts:307`: `const promptNonce = integrate && scriptPath !== null && nonceShell(shellKind) ? randomBytes(16).toString('hex') : null`. bash integrates through the environment only (`integrationEnv` sets PROMPT_COMMAND), and `integrationFile('bash')` returns null (`shellIntegration.ts:373`), so `scriptPath` is null for bash. `nonceShell` (`shellIntegration.ts:66`) lists bash, but the `scriptPath !== null` term excludes it first.
   - Scenario: Git Bash on Windows, or bash on Linux or macOS. TERMPOLIS_PROMPT_NONCE is never set, so the PROMPT_COMMAND prints `\e]7378;\a` (an empty nonce). `createPromptMarkFilter(null)` rewrites every 7378 to 7379. `markLatest` never finds a mark, and `markedNow()` is always false. Every shell key (the agent launch Enter, Resume, the relaunch line) is then authorized only by `freshOs()===true && (marked || seen())`, which is the OS-only path that H4-3 was meant to back up. Everything H4-3 was meant to add for bash (a forgery-proof "the prompt is drawn" word) is missing. Agents and Resume still work, but on the weaker authorizer.
   - Why the tests miss it: `switchGate.test.ts` builds filters with `createPromptMarkFilter(NONCE)` directly. The new spawn test in `terminalManager.test.ts` ("a shell is started with its own prompt nonce") only spawns pwsh.exe. `_switchTerminal.ts` prints `PROMPT_MARK` for posix shells regardless of how the shell was spawned. Nothing covers the spawn env for bash.
   - Fix: `const promptNonce = integrate && nonceShell(shellKind) && (scriptPath !== null || shellKind === 'bash') ? ... : null` (or base the condition on "integrates", not "has a file"). Add a `spawnTerminal('...', '/bin/bash', ...)` and a Git Bash `bash.exe` case asserting `env.TERMPOLIS_PROMPT_NONCE` matches `/^[0-9a-f]{32}$/` and that a genuine mark passes as PROMPT_MARK. Preferably also add one real-bash e2e (or a child_process run of `bash -c "$PROMPT_COMMAND"` with the env) proving the printed mark carries the nonce.

2. **MEDIUM: the one-owner-per-terminal ruling is half met. Nothing stops a switch from starting while an MCP submit is mid-write.**
   - What is covered: the switch holds the terminal through the relaunch lock. `write_to_terminal`, `run_command` and each of submit's writes (`heldOff`) check it (mcpServer.ts around 1228, 1455, 1491), as does `handleTerminalWrite` (index.ts:1306-1313: renderer typing, paste, Resume button, primer, relay). The phone uses `write_to_terminal`, and direct typing goes through via-main during the hold. So nothing writes into a terminal while a switch owns it, except the workflow adapters (see 8c).
   - What is missing: the other direction. `runAccountSwitch` (accountSwitch.ts:885) and `runAgyStep` (agySwitch.ts:58) check only `relaunchLockReason`. They never consult `submitQueues` (mcpServer.ts:1199) or any in-flight flag.
   - Scenario: an orchestrator's `submit_prompt` has typed its body and is in its SUBMIT_ECHO_MS (10 s) echo wait before Enter. The user presses switch. The switch takes the lock, clears the box (CLEAR_BOX_KEYS) and types `/exit`. Submit's Enter is then refused by `heldOff` and the call throws, so the orchestrator's prompt is lost. The same happens with the phone's `writeThenSubmit` 150 ms gap (remoteBridge/dispatcher.ts): the body lands, the switch clears it, and the Enter is refused.
   - Nothing is typed into the wrong program, so this is not a safety hole. But the ruling asks for one owner, and here two writers interleave and one silently loses its work.
   - Fix: export `submitInFlight(id)` from mcpServer (true while `submitQueues.has(id)`), and have the switch refuse with "Termpolis is sending a prompt to this agent; try again in a few seconds" at accountSwitch.ts:885 and agySwitch.ts:58 (or wait out the queue with a deadline). Make the phone's body+Enter one queued unit under the same queue. Test both directions: a switch started mid-submit is refused or waits, and a submit started mid-switch is refused.

3. **LOW-MEDIUM: the nonce outlives "read once" in all three file-less or late-read paths, so a program the person starts can still inherit it.**
   - bash: PROMPT_COMMAND reads and unsets TERMPOLIS_PROMPT_NONCE only at the first prompt. Until then it is exported: anything `.bashrc` or `.bash_profile` starts inherits it, for example a tmux or screen server, ssh-agent, a direnv hook, or an auto-started agent. If the person's `.bashrc` assigns PROMPT_COMMAND outright (common with starship, bash-preexec and liquidprompt setups), Termpolis's PROMPT_COMMAND never runs, the variable is never unset, and every program launched from that shell inherits it. That includes the AI agent and every tool call the agent makes, which can then print a genuine `7378;<nonce>` mark. (Once finding 1 is fixed this becomes a live forgery path. Today bash has no nonce at all.)
   - pwsh: `-NoExit -Command` runs the read after `$PROFILE`, so profile-started programs inherit it.
   - fish: `--init-command` runs after `config.fish`, with the same exposure.
   - zsh is clean (`.zshenv` header unsets it first).
   - Fix: for bash, unset it at the earliest point Termpolis controls. If bash stays env-only, use `BASH_ENV` or a `--rcfile` wrapper that reads it, unsets it and then sources the person's rc. At minimum, when Termpolis's PROMPT_COMMAND has not run by the first OSC 7 or 7377, stop trusting marks for that terminal (the filter already has the nonce; main can void it). For pwsh and fish, read it before the profile, or document the exposure in the ruling as accepted. Add a test that a child started from the rc does not see the variable.

4. **LOW: the gate's launch record never says the launch Enter was mark-authorized, so after a long session a relaunched terminal's marks stop authorizing.**
   - Where: accountSwitch.ts:1042 records `{ accountId, start: { at, commands: [built.line] }, sessionId }`. The gate's `vouched()` uses `markFloor(at)`, which is null once the output buffer has rolled past `at` (MAX_TERMINAL_BUFFER_CHARS).
   - Scenario: the agent is relaunched by a switch and then runs for hours, so the buffer rolls past `at`. At the next switch, `markedNow()` is true but `vouched()` is false. The shell key falls back to the OS-only path, or is refused where the OS has no word. This fails closed, not unsafe, but it turns a verified prompt into a refusal on long sessions, which are the common case for a limit-hit switch.
   - Fix: record `prompted: true` (or the mark's stream offset) when the launch Enter was authorized by a verified mark, and let `vouched()` accept it once `at` has rolled out. Add a test with a rolled buffer.

5. **LOW (pre-existing, now visible): an Esc the gate wrote can still produce the "typed nothing" card.**
   - Where: accountSwitch.ts:999: `if (!idle) return { kind: 'unknown-exit', ...osSees() }` runs after `gate.write('agent', ESC)` at :995. The unknown-exit card (accountSwitchRun.ts:150) says "${name} is as you left it". `stopped()` already distinguishes the two cases (`gate.wrote === 0` gives unknown-exit, otherwise exit-unconfirmed), but this path does not use it.
   - Scenario: a dialog that ignores Esc, or one that Esc changed into another state. The card tells the user nothing was typed when an Esc was.
   - The inline comment says "its menu closed or not (step 2's card)", so this may be deliberate. If so, H4-7 should say that the unknown-exit card covers "an Esc may have been sent".
   - Fix: return `stopped()`-style (exit-unconfirmed when `gate.wrote > 0`), or make the card text true for both cases.

6. **LOW: some tests could pass for the wrong reason.**
   - (a) The seeded property tests (400 gate worlds, 300 whole switches) assert that no shell key reaches the pty without truth on its side. They never assert that shell and agent keys are written in some worlds. A regression that refuses every key would pass them vacuously. Add counters and `expect(wroteShellKeys).toBeGreaterThan(0)` (and agent likewise), plus an assertion that each written key had a fresh authorizer of its own kind (a fresh OS call or a mark after `lastAt`), not just a truthful world.
   - (b) The static "writes only through the gate" test matches `io.write(` textually. An alias (`const w = io.write; w(id, k)`) or a destructure (`const { write } = io`) would escape it. Extend the regex to forbid any `io.write` that is not a call, and `write` destructured from `io`, in the listed modules.
   - (c) Nothing exercises the real spawn-to-filter plumbing for bash, zsh or fish (finding 1 is the proof).
   - I did not verify red-first history for the R4 F1-F4 tests.

7. **INFO: signInSession.ts's pass-through gate (`ownPtyGate`) is a sound exception, but one comment is wrong.**
   - Why it is sound: the PTY is Termpolis's own hidden sign-in PTY. It is spawned by resolved CLI path with no shell, is never in `terminalOutputBuffers`, and is invisible to MCP, swarm, the phone and `handleTerminalWrite`. No user program shares it, so there is no prompt to misread and nothing to type into by mistake. The static test pins its single `io.write` inside `ownPtyGate`.
   - The comment: it says no user types in it, but the "Let me type here" live mode forwards `input.data` into the same PTY. That is fine (it is the person typing into their own sign-in), but the comment should say so, so a later reader does not route other writers through `ownPtyGate` on that premise.

8. **INFO.**
   - (a) H4-7: the unknown-exit card (accountSwitchRun.ts:150) matches the ruling's text: "is as you left it, on <from>. Quit <name> yourself, then press switch again", plus SAY_ONLY_AT_PROMPT when the OS saw it. One mismatch: the copy says "press switch again" but the buttons read "Try again" and "It has exited, switch now". Consider "then press 'It has exited, switch now'".
   - (b) Windows `freshOs()` returns null whenever the agent redraws during the 0.1-1 s console read (FRESH_TRIES=3). This fails closed (agent keys refused), but a busy spinner can starve a switch into `busy` or unknown-exit. Worth a note in the ruling or a test of the starvation outcome.
   - (c) The workflow adapters (workflow/adapters.ts:53, :145) write to their own step terminals with no relaunch-lock check. Those terminals run an agent spawned directly, not through a shell, and a switch is not offered on them today. If that ever changes, they need the lock check.

### Checked and clean

- **H4-1:** one gate. Every switch key in accountSwitch.ts and agySwitch.ts goes through `gate.write(kind, ...)`. switchGate.ts has a single `io.write`, after authorization. The static test lists the modules and enforces this (with the aliasing caveat in 6b). `record()` is only in the gate (H4-6).
- **H4-2:** the agent key's OS word is fresh. `terminalShellAlone(id, true)` gives `readConsole(pid)` on Windows, bypassing the CONSOLE_LIST_SHARE_MS cache, and a fresh ps/pgrep on Unix. Any output during the ask voids it, with FRESH_TRIES retries. The terminalManager test asserts the `fresh` flag reaches `shellAlone`.
- **H4-3 (where the nonce is delivered, i.e. pwsh, zsh, fish):**
  - `createPromptMarkFilter` passes only `7378;<nonce>` as PROMPT_MARK and rewrites any other 7378 to 7379. It holds a split tail across chunks and does not let a forged mark glued to a genuine prefix through.
  - Replayed old output (`cat` of a log holding PROMPT_MARK) cannot authorize, because the buffer holds the rewritten 'v'x32 form. A replay is re-filtered on the way in, and a program cannot print the 'v' form either, since that is not the nonce: it becomes 7379. The seeded forgery test covers this.
  - The direct-typing path (ptyHost.ts) only carries keystrokes. Output always flows through main's onData, then the filter, then appendOutput, so the renderer's direct line cannot bypass the filter.
- **H4-4:** `promptsIn` treats OSC 133/633 B as the end of the prompt (F1). `afterMark` vetoes when anything but the prompt follows the mark. `promptDrawnLast` respects typed rows.
- **H4-5 / F2:** once the agent was seen running, `processGone` or an OS word of `alone` outweighs a screen that still shows the agent (`exitVetoed` with `seenRunning`).
- **F3:** markFloor and markLatest bounds are tested at the buffer's edge.
- **F4:** the `livenessNow` seenRunning check is tested by name.
- **Codex R3 probes :76, :83, :89 (x3 plus the forged mark), :96, :101, :110, :116:** each is rebuilt by name in switchGate.test.ts, and each asserts refusal or the right authorizer.
- **The relaunch lock:** covers MCP write/run/submit (per write), renderer typing, paste, the Resume button, the primer, the relay, direct typing (via-main while held) and the phone (`write_to_terminal`). `RELAUNCH_HELD.account` copy is clear.
- **agySwitch:** its exit and Resume go through the gate. An unauthorized key gives unknown-exit or not-resumed, never a blind write.
- **limitLook:** `footShows` plus `agentAtFoot` keep the start record while a menu owns input (Codex :116).
- **No builtin mocks** in switchGate.test.ts. It uses node fs only for the static source scan.

## Round 6 (Opus, fe7169c3) — LAND AFTER FIXES

Scope: `git diff a05df3fd fe7169c3` (R5 d499263c + R6 fe7169c3), read via `git show fe7169c3:<path>`. Nothing was checked out and no tests were run here. The branch is not on main, a worktree would need a node_modules junction, and the real-PTY specs also hit the laptop's 128-console limit, so a local red there would prove nothing. One Medium; the rest are Low or Info. R5 findings 1, 2 and 5 are fixed: bash gets its nonce, the switch takes its lease through leaseForSwitch and waits out a submit hold, and the `!idle` path returns stopped().

### High

None.

### Medium

**M1. Git Bash under ConPTY has no continuation (PS2) veto, so a shell key can be typed into an unfinished command.**
- Where:
  - `src/main/switchGate.ts:197-205`: in the `io.conpty === true` branch, a mark with no path passes on `m.hooked && !accepted` with no screen check.
  - `src/main/shellIntegration.ts:591-597`: bash marks PS1 and PS0 only; PS2 carries nothing.
  - `conpty` is `process.platform === 'win32'` (index.ts), so it covers every Windows shell, Git Bash included, not only PowerShell.
- Why PowerShell is safe and bash is not: H6-1's "an accepted mark is enough" holds for PowerShell because PSReadLine keeps a multi-line entry inside one ReadLine call. bash does not.
- Scenario:
  - The person types `for f in *; do`, a heredoc opener (`cat <<END`) or `echo "`, presses Enter, and bash shows PS2.
  - No new prompt mark and no PS0 appear, because bash prints PS0 only once the whole command has been read.
  - The latest verified mark is a `;H` with no `;C` after it and shellAlone is true, so the rule passes.
  - LINE_CLEAR, the sacrificial `\r`, the probe and the launch line with its Enter land in the loop body, the heredoc or the string.
  - A heredoc swallows them. In a `for` body, the launch command runs once per item when the person later types `done`, under whatever account the loop's environment has.
- Why this path only: on macOS and Linux the screen rule catches it, since PS2 starts on a new row that is not a wrap, which gives screen-mismatch. Git Bash is the only path where neither the screen nor a mark can veto.
- Reach is narrow. Under the lease, renderer typing is dropped, so the shell must already be at PS2 when the switch begins, or get there through type-ahead left in the tty after the agent exits.
- Still worth fixing: it is the wrong-program class this package exists to close, and no ruling covers it (H6 names only "PowerShell" for the ConPTY accepted-mark rule).
- Test gap: `tests/electron/shellIntegrationSpawn.test.ts:304` skips bash on win32 (`skipReason` returns "macOS and Linux only"). No real-PTY test sends Git Bash marks through the ConPTY branch at all.
- Fix (cheap):
  - Print a nonce-verified continuation mark at the end of PS2, e.g. `ESC]7378;<nonce>;2 BEL` (or reuse `;C`). Do the same for zsh's PROMPT2 and fish's continuation, for symmetry.
  - The filter counts it as "entered", and `promptRule` and `lineEntered` refuse while one follows the latest prompt mark.
  - Alternative: run the Unix screen rule as an extra veto for a hooked, path-less ConPTY bash. This is weaker, because ConPTY repaints.
  - Add a win32 Git Bash round trip: `for x in 1; do` + Enter gives a refusal; `done` + Enter gives a prompt where the rule holds again.

### Low

**L1. The Unix draft check is `endsWith`, so text before what the gate typed is accepted.**
- Where: `switchGate.ts:209`, `line.text.endsWith(draft)`.
- With draft `''` (right after LINE_CLEAR, or before the first key), any one-line text passes, and the gate's later keys extend it.
- Scenario: type-ahead such as `sudo `, `rm -rf ./` or a partial `cd` sits on the prompt line. LINE_CLEAR is not honoured (a vi-mode readline, or a zsh widget the person rebound). The launch line is entered as `sudo <launch>`.
- Mitigation: the lease drops the person's live typing, and H6-3 does say "ending with the draft".
- Fix: once the gate has sent its first LINE_CLEAR, require `line.text === draft` (trailing blanks stripped), as cmd already does with `===`.

**L2. `lineEntered` returns true when the latest mark has left the window, whatever the filter knows.**
- Where: `switchGate.ts:227`, `if (!out || !m) return true`.
- For a hooked shell or ConPTY, `st.entered` is the authority.
- Scenario: a long agent screen scrolls the mark out of `output()`. The line then counts as "entered" even with no `;C` since the mark. This fails open toward the agent key, though conditions (a) and (c) still apply.
- Fix: `if (!out || !m) return (st.hooked || io.conpty) ? st.entered : true`.

**L3. The `wraps()` fallback "row above filled to the last column" can join a real line feed.**
- Where: `src/shared/terminalScreen.ts:249-252`.
- Scenario (Unix shell key, bash 3.2, so no PS0):
  - `read x` is entered from a prompt line that exactly fills the width.
  - `read`'s cursor row then counts as a wrap of it, so promptLine stays oneLine.
  - The rule passes while `read` waits, and the shell key reaches `read`.
- This is contrived: the prompt plus the typed line must land exactly on a column boundary. On cmd the same fallback only fails closed (screen-mismatch under a full-width row).
- Fix: trust the fallback only when the row above's last cell was written by a wrap-pending advance. Either record `wrapPending` at LF time, or accept it only where the next row starts with the cell the line feed followed.

**L4. The "honest message" of H6-1/H6-2 is only a log line.**
- Where: `lastRefusal` is set (`switchGate.ts:261-274`) and logged, but `typeAtPrompt` maps every refusal to `unauthorized` and then `stopped()` (`accountSwitch.ts:769, 1160, 1181`).
- Effect: the card never says "PowerShell without PSReadLine" or "cmd with a PROMPT of its own". A person on either setup sees a generic stop on every switch and has no way to fix it.
- Fix: carry `lastRefusal` through `Typed`, and map `no-hook` (and cmd's custom PROMPT, the path-less mark) to card copy of their own in `shared/accountSwitch.ts`.

**L5. zsh puts the nonce literally into PS1.**
- zsh's mark is `$'%{\e]7378;'"${__termpolis_pn-}"$';H\a%}'`, so PS1 holds the nonce itself. bash's names the variable `${__termpolis_pn}` instead.
- Scenario: a `.zshrc` runs `export PS1` (common in theme snippets). Every child inherits the nonce and can forge verified marks.
- This is the same documented class as cmd's PROMPT, but avoidable here.
- Fix: use `%{\e]7378;${__termpolis_pn};H\a%}` with `setopt prompt_subst` scoped by the integration, or refresh the segment in precmd from the unexported variable.

**L6 (Info). Fail-closed or contrived residuals, recorded for the limits doc.**
- cmd refuses when a partial line sits before the first LINE_CLEAR (equality against draft `''`). That is safe, but inconsistent with Unix.
- `set /p x=C:\path>` in cmd draws a line identical to the prompt. This is the documented in-process residual.
- Wide (CJK) characters in a cmd path may break the cell-for-character equality, which fails closed. Not verified.
- The pwsh debugger and nested prompts (`[DBG]`, `$host.EnterNestedPrompt()`) call `prompt` and print a `;H` mark, so a shell key can reach a debugger prompt.

### Tests and CI risk
- `_promptMarkRoundTrip.ts` polls with deadlines (`until`, 30 s). Its only fixed wait, `pause(400)`, runs after the rule already holds, so the test can run slow but cannot pass early.
- The forged-mark count check (`filter.state().marks` against the raw count with `;C` excluded) is exact. It is safe under ConPTY, which passes an OSC through once.
- The H6-5 red tests asked for are present:
  - H6-1: the win32 PowerShell test covers the typed-ahead Read-Host (`accepted-after-prompt`, `lineEntered` true).
  - H6-2: the cmd tests cover the default PROMPT (path read off the settled screen) and a custom PROMPT (`no-hook`).
  - H6-3: the narrow-pane bash test covers the screen rule, with the accepted marks stripped to stand in for bash 3.2.
- Missing: a Git Bash round trip under ConPTY (see M1).
- Real-PTY specs on this laptop may fail on the 128-console limit alone. That is environmental, not a finding.

### Checked, no finding
- **Synchronous put:** `put()` runs right after the final check in both shellKey and agentKey, with no await between (H5-3).
- **Agent key:**
  - It asks a bracketed pair (a … b) and requires `namesAgent` and `sameProgram` across both.
  - On Unix it runs one `ps -t <tty>`, and the foreground leader must be a direct child of the shell (H5-1U).
- **Refusals:**
  - Every refusal path returns false before `put` and types nothing.
  - Each is logged as `[switch gate] <id>: <kind> key refused: <why>`, and the e2e prints them on failure (H6-5).
- **PowerShell:** the wrapper emits `;C` with the nonce after the inner ReadLine returns. `;H` is printed only when the wrapper is installed. With PSReadLine missing there is no `;H`, which gives `no-hook` (shell key) or `not-entered` (agent key).
- **cmd:**
  - Only the default `$P$G` gets `;P;$p`. A custom PROMPT gets a path-less mark, which gives `no-hook`.
  - The 200 ms quiet spell and the 2 s cap come before the screen equality.
- **Nonce and filter:**
  - pwsh, bash and fish read the nonce once and remove it from the environment.
  - The filter voids every 7378 without it (rewritten to 7379) and rewrites verified marks to heads of the same length.
  - `MARK_HOLD_MAX` bounds a split mark.
- **SwitchIO:** it has no write member, and `armSwitchIO` hides the writer under a symbol. No path from the switch reaches the pty without the gate.
- **Leases:**
  - A switch waits out a submit hold.
  - MCP `submit`, `write_to_terminal` and `run_command`, the relay, the phone and renderer typing are all held off.
  - `byDeadline(LOCK_MS)` releases on every exit path.
- **Cleanup:** promptFilters are removed on both exit and kill, so no state leaks across terminal ids.
