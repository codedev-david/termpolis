# Hotfix 1.63.1: report

**Status:** DONE. The branch is built, tested and pushed as `refs/batch/hotfix1631`. No tag and no main push.

**Hotfix head:** `04fa8e059f7243074db31dfd1a7e838fd743b1a0`. The local branch is `hotfix/1.63.1` in `C:\Users\DavidEngelhart\repos\termpolis-wp7`, built from v1.63.0 (98eb3b5a).

## Commits (v1.63.0..hotfix)

| sha | what |
|---|---|
| 75a44c46 | cherry-pick of main's 1590638c: the agentLaunchPending gate, and launchPrimed is re-read right before the paste |
| 9fe80b7c | cherry-pick of main's 6e460c01: a failed launch leaves its terminal unprimed; Past AI Sessions too |
| a520d33b | **new, fix #1** `memory: no launch pointer typed into a Claude Code that loads its own memory` |
| 042cd218 | **new, fix #2** `accounts: an "out of usage" label clears by itself when the account's window ends` |
| 04fa8e05 | `release: 1.63.1 ...`: package.json and package-lock.json set to 1.63.1, two lines in docs/DOCUMENTATION.md |

## Fix #1: the memory pointer left unsent on a new terminal's input line

### Root cause

The pointer is typed by `useAutoPrimer` (`primeOnLaunch` / `injectAutoPrimer`). Termpolis only skips typing it into Claude when it has seeded that Claude through `--append-system-prompt-file`, which sets `launchPrimed`. Many Claude terminals are never seeded that way:

- **An AI profile launch whose recall misses `PRIMER_WAIT_MS` (2.5 s).** This is David's screenshot path: a terminal profile launching Claude in `SIMPLILEARN_CONTENT`. In his log, 9 of 58 launch recalls since 11-14 took longer than 2.5 s. The launch then goes ahead unseeded.
- **Every `launchAgents` path.** Welcome screen, command palette, restored workspace and account switch never seed.
- **`claude` typed by hand.**

For each of these, the launch prime typed the pointer into Claude Code. Claude Code buffers the keys typed while it starts and hands them to its input box **unsent**, so the text sat on the first `>` line. David's Claude profiles carry Termpolis's SessionStart memory hook (`memory-primer-hook.cjs` in the shared `~/.claude/settings.json`), so Claude already loads memory itself and typing anything is wrong.

### Do main's fixes cover it?

**No.**

- 1590638c and 6e460c01 close two other holes: the gate opening on the shell's own first prompt, and a stale `launchPrimed` read.
- A Claude that was never seeded still gets the pointer with both of them applied.
- **Proof:** the 13 new tests in `useAutoPrimer.test.tsx` were run against `useAutoPrimer.ts` as of 9fe80b7c (v1.63.0 plus both main fixes). **10 fail.** The 3 that pass are the controls that still type into Codex, into a Claude without the hook, and into a compaction elsewhere. All 13 pass with a520d33b.

### The fix (a520d33b)

- `claudeHookLoadsMemory()` is true when `agentIntegrationStatus` says the profile is connected with the memory primer hook on.
  - A failed read also counts as true, so nothing is typed.
  - Without the bridge it is false.
- `primeOnLaunch` and the compaction re-prime (`loadsMemoryItself`) type nothing into such a Claude.
- Codex, Gemini and a Claude without the hook are primed as before.

**Main needs this commit:** a separate cherry-pick of a520d33b. `git merge-tree` onto origin/main 2740c6a7 is **clean**.

## Fix #2: the "out of usage" label never clears

### Root cause (three holes, all in the renderer)

1. **A limit with no reset time never lifted.** The renderer's `liftedLimit` (src/shared/accountLimits.ts) only lifted a limit once `resetsAt` passed. A limit with `resetsAt: null` stayed forever, although main's `activeLimit` drops it after the cooldown (`limitEndsAt`: seen + `cooldownSec`, 5 h by default, or 7 days for a weekly or monthly limit).
2. **The failover hook's marker counted with no end in the renderer.** That marker is `~/.claude/.limited-<account>`, read by `limitedMarker`, and reaches the renderer as `limitedOutside`. Main sends it only inside the 5 h cooldown, but once sent, the renderer counted it with no end.
3. **Nothing redraws at expiry.** The renderer's accounts view is read at start and when something changes. `AIProfiles.tsx:326-328` (and the badge, the menu and Settings) compute `Date.now()` only when they render. So the view that held the limit was never asked for again, and the label stayed until a restart or an unrelated change.

### Evidence for codedev

- `~/.claude/.limited-codedev` holds `1795484164`, that is 2026-11-23 20:36:04 EST. The file's mtime is the same.
- `agent-accounts.json` has `cooldownSec {"claude":18000}` and, when it was read on 11-24, no stored limit for codedev.
- So the label came from the hook's marker (hole 2). The label "out of usage" with no time is exactly the `limitedOutside` rendering, since a marker carries no reset time.
- Main would have stopped sending the marker at 01:36 on 11-24. The renderer kept the view it received while the marker was live (hole 3) and counted it with no end (hole 2).
- Hole 1 is the same bug for a limit the CLI reported without a reset time. It is fixed and tested too.

### The fix (042cd218)

- **Main** (`accountsIpc.ts` `rowView`) now sends each limit's end with the row: `limitEnds = limitEndsAt(limit, cooldownFor(...))`, and `limitedOutsideEnds = marker + cooldown`. Main already ignored an expired record, so the launch path, the ask sheet and the chooser get a free account from main on any read.
- **Shared** (`accountLimits.ts`):
  - `liveLimit`, `limitedOutsideNow` and `isAccountLimited` honour those ends, so a null-reset limit expires after the configured cooldown.
  - `limitTargets` and `targetOf` use the same helpers, so the badge (`accountsView.ts`), the menu (`accountMenu.ts`), the sidebar row, Settings ▸ Accounts, the launch-ask sheet (`launchAsk.ts`) and the chooser (`limitChooser.ts`) agree.
  - `currentAccountsView` and `nextLimitEnd` are new.
- **Renderer** (`accountsState.ts`): `watchLimitEnds`, started by the existing `watchAccounts()`, keeps **one timer** set to the soonest end, plus 250 ms. There is no poll.
  - When the timer fires, the store drops whatever ended. Unchanged rows keep their identity. The renderer then re-reads `list` from main.
  - Ends further away than setTimeout's maximum are waited for in steps.
  - Every new view moves the timer.
- **Wording:** unchanged. No new user-facing sentence, so nothing needs David's sign-off.

**Main needs this commit too:** cherry-pick 042cd218 after a520d33b. `git merge-tree` onto origin/main (after a520d33b) is **clean**. Main's `AIProfiles.tsx:326-328` is identical to v1.63.0 and calls `isAccountLimited(r, Date.now())`, which the shared fix covers.

## Tests and checks (laptop)

- **Typechecks:** `tsc --noEmit` passes with exit 0 on tsconfig.node, tsconfig.web and tsconfig.test (main's node_modules; no tool-version mismatch blocked anything).
- **eslint** on every .ts/.tsx changed since v1.63.0: 0 errors, 4 warnings. Both warnings are in content identical on main: `PastAISessions.tsx:58` (react-refresh, there since 2026-05) and `useAutoPrimer.test.tsx:2097` (useless escapes in a test string, from cherry-pick 1590638c).
- **Pre-fix runs.** The fix #2 tests fail on the pre-fix source: 20 new tests (17 renderer, 3 main). The fix #1 tests: 10 of 13 fail on the 9fe80b7c source.
- **Green after the release commit:**
  - main: accountsIpc, accountLimits, headroomClaimsGuard, headroomContextCapDocs, lessonSubstance and claudeCodeWatcher, 799 passed (the doc-reading suites are included because DOCUMENTATION.md changed);
  - renderer: useAutoPrimer, AccountChip, AIProfiles, accountsView, accountMenu, launchAsk and PastAISessions, 445 passed.
- **Account regression sweep:**
  - renderer: 17 files, 554 passed (AccountMenu, AccountsSettings, AccountsSignInRefresh, AppAccountSwitch, AppLaunchAccount, AppLaunchAccountTyped, AppLimitLookRetry, LaunchAskSheet, LimitBanners, SwarmRestartOffers, accountChip, accountMenu, accountSwitchFlow, accountSwitchRun, limitWatch, swarmRestart, ...);
  - main, each file alone: accountsUiE2eMock 1, accountsChooserE2eMock 35, agentAccounts 45, accountsLimitLook 93, accountsWorkers 22, accountsUnseen 10, all passed.
- **Coverage on the touched files:**
  - accountsState.ts: 100% lines, 96.55% branches (only the defensive `if (!held) return` is uncovered);
  - accountLimits.ts: fully covered;
  - accountsView.ts: unchanged from the v1.63.0 baseline;
  - the gates (97/96/95/96) were not touched.
  - The full-suite coverage gate runs only in CI (Windows), and the tag runs it, see below.

## Release mechanics

- **Tests runs on main pushes, PRs to main and `workflow_call` only.**
  - So a `hotfix/1.63.1` branch push would run nothing. That is why the branch is pushed as **`refs/batch/hotfix1631`** (04fa8e05).
  - The CI that counts is the tag's own: `release.yml`'s first job is `test: uses: ./.github/workflows/test.yml`. That is the full suite on the **tag's commit**: lint, typecheck, build, the unit matrix with coverage thresholds, package-verify, and e2e on Linux, Windows and macOS.
  - `create-release` and every build depend on it. A red suite therefore publishes nothing.
  - Optional extra e2e before tagging: run the `e2e-soak` workflow (workflow_dispatch) with `ref` set to `04fa8e059f7243074db31dfd1a7e838fd743b1a0`.
- **No main-ancestry check** exists in release.yml or test.yml. Nothing in either checks out or pushes to main. A tag on a commit outside main builds normally.
- **Draft-first is in place.** `create-release` makes a draft. Then:
  - `build` runs on win/mac/linux; Windows is signed by eSigner (`sslcom/esigner-codesign`) and `latest.yml` is refreshed after signing;
  - `validate-draft` runs `validateLatestYml.cjs --strict`, which also checks `version` against the tag;
  - `defender` scans the signed installer;
  - `publish-release` flips the draft to live and re-validates the live URLs, retracting on failure;
  - after that, Chocolatey, the termpolis.com mirror and the Snap Store.
- **Auto-update.**
  - `latest.yml`, `latest-mac.yml` and `latest-linux.yml` are produced per build from package.json's version (now 1.63.1), and validate-draft refuses a mismatch with the tag.
  - `app-update.yml` is written from package.json's publish config (unchanged).
  - 1.63.1 is the highest version, so the published release becomes GitHub's latest, and 1.63.0 installs update to it.
- **Main's version:** origin/main's package.json is 1.63.0 today. Proposal:
  - set main to **1.63.1** when the two fix commits land there, so main is never below the released version;
  - **2.0.0** at the Lumopolis release.
  - Main was not changed.

## Steps for the controller

1. *(optional)* Dispatch `e2e-soak` on `04fa8e059f7243074db31dfd1a7e838fd743b1a0` and wait for green.
2. Tag and push:
   ```
   git -C C:/Users/DavidEngelhart/repos/termpolis-wp7 tag v1.63.1 04fa8e059f7243074db31dfd1a7e838fd743b1a0
   git -C C:/Users/DavidEngelhart/repos/termpolis-wp7 push origin v1.63.1
   ```
3. Watch the Release run to green (`gh run list --workflow Release --limit 1`, then `gh run view <id> --json conclusion`). Its `test` job is the full Tests suite. Then check that the release is live, not a draft, with `latest*.yml` attached and version 1.63.1.
4. On main, as separate commits through the normal flow:
   - `git cherry-pick a520d33b 042cd218`. Both are clean per merge-tree. Run the touched suites there, since main has moved by about 600 commits.
   - A version commit setting package.json and package-lock.json to 1.63.1.
   - Main already has 1590638c and 6e460c01.
5. Optional: delete `refs/batch/hotfix1631` after the tag is out (`git push origin :refs/batch/hotfix1631`).

## Fix round 1

Commit fefba4c0 on hotfix/1.63.1 (pushed to refs/batch/hotfix1631).

- Minor 4: `watchLimitEnds` (accountsState.ts) now has one `check` used by the timer and by `visibilitychange` (to visible) and window `focus`. It applies `currentAccountsView` if changed and calls `refreshAccounts` only when something ended; otherwise it re-arms. No polling; the stop removes both listeners; guarded for undefined document/window. Side effect: the timer callback itself no longer reads main's view when it woke early with nothing ended.
- Minor 3: new tests/components/AIProfilesLimitEnd.test.tsx renders the real sidebar Launch on list (AIProfiles) with the real store and `watchAccounts`: "out of usage" is shown, time passes the end, label gone. Mutation check: with the setTimeout re-arm removed the test fails; restored.
- Minor 6: tests/components/useAutoPrimer.test.tsx line 2097 (the file is under tests/components, not src/) had the string 'C:\Users\me\.claude' with single backslashes (which also evaluated to 'C:Usersme.claude'); now escaped properly.
- Tests: AccountChip.test.tsx +4 tests (wake by visibility and focus, hidden window and no-op focus with no list call, no document/window, stop removes both listeners). Account sweep of 12 files: 593 passed. AccountChip + new file: 39 passed.
- Coverage accountsState.ts: statements 100% (71/71), branches 100% (39/39), functions 100%, lines 100%.
- tsc (tsconfig.web.json): clean.
- ESLint before: useAutoPrimer.test.tsx 2097:58 \U, 2097:64 \m, 2097:67 \. (no-useless-escape, 3 warnings). After, on all touched files (useAutoPrimer.test.tsx, accountsState.ts, AccountChip.test.tsx, AIProfilesLimitEnd.test.tsx): 0 errors, 0 warnings.

## Fix round 2

Branch `hotfix/1.63.1`, pushed to `refs/batch/hotfix1631`. Two commits on top of fefba4c0:
- dc808638 memory: re-prime e2e on its own profile; a failed hook read types the pointer.
- 40261b51 is a cherry-pick (`-x`) of main's c7b8639f, the git-dot e2e fix.

Head: 40261b513710a10c6e8cb515eefee0b5718ae22d.

### Root cause (soaks 45474206916 Windows, 45474215304 Linux, at 04fa8e05)

`e2e/compaction-reprime.spec.ts:147` failed on both platforms, on the first try and on the retry: "expected a bracketed-paste re-prime to reach the terminal". The status read was not failing. `claudeHookLoadsMemory()` returned true because the e2e profile really does have the hook.

1. The spec dismisses onboarding with "Skip tour". The tour's first step, as shown, is `{connect: true, primerHook: true}`. `applyAgentChoice` sends that through `agentIntegrationSet`, which records consent `granted` and `primerHook: true` in the ledger and writes the SessionStart hook into the agent home.
2. The agent home is `TERMPOLIS_TEST_AGENT_HOME`, one scratch home from `e2e/global-setup.ts` that every spec in a worker shares. Even with a fresh userData, legacy detection would find the hook that earlier specs wrote there.
3. `agentIntegrationStatus` therefore answers `connected && primerHook`, which is true. a520d33b then correctly typed nothing into a Claude that loads its memory itself.

Evidence: the spec now logs the status once the tour's answer is in. Every soak since the fix prints `agent integration after the tour: {"consent":"granted","connected":true,"primerHook":true}`. That is two copies each in Windows 45478774992, 45485692027 and 45488173061, and in Linux 45478783128 and 45488178656.

### Behaviour decision

1. **The product is right for that environment.** A Claude Code with Termpolis's SessionStart hook gets its memory from the hook, and typing the pointer as well would duplicate it. So the test changed, not the rule. The re-prime spec now builds a profile with no hook. A new case shows that a Claude with the hook gets nothing typed.
2. **A failed read no longer counts as "hook on".** Before, a missing bridge, a read that failed, a read with no data, or a throw all made `claudeHookLoadsMemory()` answer true. That would silently drop memory for a Claude without the hook, at launch and after every compaction. Now nothing known means the pointer is typed, as before 1.63.1.
   - The worst case is a duplicate pointer in a Claude that had the hook. The user can see it, and it does no harm.
   - Main already answers a ledger it cannot read with "not connected" (getAgentIntegrationStatus), so the two sides agree.
   - Wording, MCP tools and tool descriptions are unchanged.

### Changes

- `src/renderer/src/hooks/useAutoPrimer.ts`: in `claudeHookLoadsMemory()`, only `success && data && connected === true && primerHook === true` counts as the hook loading memory. Every other outcome returns false. The doc comment says why.
- `e2e/compaction-reprime.spec.ts`:
  - The spec has its own scratch agent home (`TERMPOLIS_TEST_AGENT_HOME`), removed in afterAll.
  - A new precondition test waits for the tour's consent to land, logs the status, then sets `{connect: true, primerHook: false}` and expects `{connected: true, primerHook: false}`.
  - A new last test sets the hook on, expects `{connected: true, primerHook: true}`, and runs node in a real terminal with the Claude banner and the compaction marker. It then expects 0 pastes after `max(12 s, 2 × re-prime delay + 3 s)`.
  - The original re-prime assertion is unchanged. No timeout was raised and no retry was added.
- `e2e/git-dot.spec.ts` (cherry-pick of c7b8639f, test-only): the spec counts terminals, not live dots, and runs serially.
- Other specs: only compaction-reprime relies on a prime typing the pointer. clipboard-paste uses bracketed paste for its own pastes, memory-panel injects by hand, and mcp-registration only lists the tool name.

### Tests and checks (laptop)

- `tests/components/useAutoPrimer.test.tsx`: 259 passed, against 256 at HEAD.
  - The old "true when the read fails" test is replaced by "false when the read fails or comes back empty". It covers success:false, no data, null and a throw.
  - Three new tests: a launch whose status read fails still types the pointer into Claude; a compaction in a Claude whose read fails is re-primed; a compaction in a Claude without the hook is re-primed.
  - Mutation check: against the fefba4c0 source, exactly those 3 tests fail.
- Coverage of `useAutoPrimer.ts` is unchanged from HEAD, measured on this file alone: statements 88.23%, branches 92.34%, functions 87.87%, lines 88.78%.
- Sweep: useAutoPrimer, AccountChip, AIProfiles and AIProfilesLimitEnd (tests/components), plus accountsView, accountMenu and launchAsk (tests/lib). 7 files, 420 passed.
- tsc: `tsconfig.web.json` and `tsconfig.node.json` (`--composite false`) and `tsconfig.test.json` are clean. The two e2e specs typecheck on their own.
- ESLint `--max-warnings 0` on the four touched files: 0 errors, 0 warnings. LF only, with no CR in any touched file.

### CI soaks (whole suite, `copies='[1, 2]'`)

| Run | OS | Commit | Result |
|---|---|---|---|
| 45478774992 | windows-latest | dc808638 | success, but 2 flaky (retry used): git-dot.spec.ts:157 and account-chooser.spec.ts:345 |
| 45478783128 | ubuntu-24.04 | dc808638 | success, 0 retries |
| 45485692027 | windows-latest | dc808638 | success, but git-dot.spec.ts:157 flaky in both copies of shard 2 |
| **45488173061** | windows-latest | **40261b51** | **success, 0 retries**: 1258 passed, 24 skipped |
| **45488178656** | ubuntu-24.04 | **40261b51** | **success, 0 retries**: 1232 passed, 50 skipped |

The compaction-reprime tests pass first time on both platforms. On Linux the "exited agent" and shellAlone cases skip, as before, because they are Windows-only.

**The two Windows flakes.** Neither touches the code this round changed.

- **git-dot.spec.ts:157.** The failure was "Expected: 1, Received: 2" at line 163.
  - On Windows a live dot goes dim for a moment when the shell's first OSC 9;9 report turns the runner's short temp path (`RUNNER~1`) into the long one. The trace shows `RUNNER~1` typed, while the page shows the `runneradmin` long form.
  - So the test read `before` while one dot was dim.
  - Main fixed this test-only in c7b8639f (2026-11-23), and it is cherry-picked here.
  - It surfaced now because the added re-prime test moved the shard boundaries.
- **account-chooser.spec.ts:345** (once, in 45478774992 shard 1 copy 2). The mock claude never started.
  - The snapshot shows Git Bash received `nset CLAUDE_CONFIG_DIR && claude --model opusplan ...` and printed `bash: nset: command not found`.
  - So the first byte of the launch line was dropped, even after the sacrificial `\r` and its echo wait in `launchAgentProfile`. This is the Git Bash under ConPTY first-byte loss from v1.38.5.
  - It is a product race present in 1.63.0, outside this hotfix, and main has no fix for it. It did not recur in 45485692027 or 45488173061.
