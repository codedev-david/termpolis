# HOLD-B adversarial review

Target: `origin/batch/holdb` at **f0ad15ac** (f0ad15ac576fb00b3fbb9fccd2b322309cd21781), 36 commits on main 68345c52.
Reviewed: 2026-11-26. Method: I read the full source and test diff against 68345c52. I ran a baseline of 11 targeted files
(399/399 green) and 13 mutants in the throwaway worktree `../termpolis-revhb`, which is now removed (junction first). I timed the
"load-only" files on their own. I used the implementer's report as a map only.

## Verdict: LAND AFTER FIXES

No blockers. All 13 mutants were killed. Every FIXED item I checked does what it says, and its test catches a regression.

There are two important findings:
- **I1:** the Commit Shield "outdated" state reads byte-identity as staleness, so it flaps on paths that are volatile by design.
- **I2:** "load-only, out of scope" is not a safe ruling for codeIngest under the zero-flake bar.

Fix I1, or narrow it before release. I2 needs a decision, not necessarily code in this batch. Everything else is minor.

---

## Important

### I1. "outdated" fires on any byte difference, so it flaps on AppImage, snap, macOS translocation and a changed node (important)

`src/main/gitHooks.ts:445`

```ts
else if (paths.nodePath !== '' && isChainable(text) && composeHook(name, paths, text) !== text) out[name] = 'outdated'
```

The `paths` come from `hookPathsFor` (`src/main/index.ts:2127-2138`):
- `nodePath` is the first node on **this launch's** PATH, then the version-manager directories (`resolveNodeCommand`).
- `scriptPath` is `process.resourcesPath/mcp-adapter/termpolis-githook.cjs`.

The state is therefore "this launch would write different bytes", not "this hook no longer works". Failure scenarios:

1. **Linux AppImage** (a shipped target in package.json). `resourcesPath` is `/tmp/.mount_TermpoXXXXXX/resources`, a new random
   mount each launch. After every restart every protected repo shows amber **outdated**, and Protect again only lasts until the
   next restart. The underlying problem predates HOLD-B: the scanner sits in a volatile mount, so the shield fails open silently
   once that launch exits. HOLD-B now shows it to the person on every launch as a treadmill they cannot get off.
2. **snap.** `resourcesPath` is `/snap/termpolis/<rev>/…` and changes on every auto-refresh, so every repo flips to outdated
   after a background refresh.
3. **macOS Gatekeeper translocation**, when the app runs from Downloads before it is moved to /Applications. The path is
   randomised per launch, with the same effect as case 1.
4. **A node that differs but still exists.** Termpolis launched from the Dock finds Homebrew's node; launched from a terminal
   with `nvm use 22` it finds nvm's. Installing a new nvm version can also change which directory comes first. Each case flips a
   hook that still works from **armed** (green) to **outdated** (amber).
5. **A dev build and a packaged build on one machine** (David's own setup). `scriptPath` differs (`src/mcp-adapter/…` against
   `resources/…`), so each build marks the other's hooks outdated.

The tooltip (`SecuritySettings.tsx:502`) says the hooks "name a node or scanner that has moved". That is untrue in cases 4 and 5,
and in cases 1 to 3 it is true but offers a fix that does not last.

`armed` is `!outdated && pre-commit === 'installed'` (`SecuritySettings.tsx:492`), so a working shield loses its green badge.
For a Security panel in a 2.0 first-run that is a trust problem.

**Fix direction (pick one):**
- (a) Report outdated only when the block's named node or scanner **does not exist**, or the block's template version differs.
  Ignore a different-but-existing node.
- (b) Also, as a separate item, copy the scanner to a stable userData path when installing, so AppImage and snap hooks keep
  working. That fixes the pre-existing silent fail-open.

At minimum, keep (a) out of 2.0's Linux AppImage path, or add a test of the AppImage case.

Tests: M4 (never outdated) is red in 5 tests and M5 (no node guard) is red in 1, so the current rule is pinned. No test covers
case 1, 2, 4 or 5.

### I2. The "load-only, out of scope" ruling leaves a real CI flake margin in codeIngest (important, decision needed)

The report rules codeIngest, gitSafetyHarness, endpointActivityGuard, mainThreadHotPaths, scopedWatchRealFs, worldScenarios and
gitHookE2E as reds that occur only under a 21-worker load. I measured them on their own, with 3 or 4 files side by side:

| File | Slowest test, alone | Budget | Margin |
|---|---|---|---|
| codeIngest "recurses into submodules" | **13.1 s** | 30 s (config default, no per-test value) | **2.3x** |
| codeIngest "finds a submodule from the repository top" | 10.2 s | 30 s | 2.9x |
| gitHookE2E (slowest) | 6.6 s | 30 s | 4.5x |
| endpointActivityGuard 4a | 3.1 s | 30 s | 9.7x |
| gitSafetyHarness (concurrent) | 89 s | 300 s | 3.4x |

The report's own CI notes (#107, ci-8089-diagnosis.md) record macOS runners at "about 2x slow" on a bad day. A 2.3x margin
covers that once, but not 2x slow plus a cold git cache. The first loaded macOS or Windows run that lands codeIngest's
submodule test on a slow runner goes red. Nothing in HOLD-B changed these files, so this is not a HOLD-B regression. Still,
"zero flaky tests on 3 OSes" is the bar, and "alone they are green" does not establish it.

**Ask:** either record a CI-duration sample for codeIngest's submodule tests (p95 across the last N runs on all 3 OSes) and
keep the ruling, or give those two tests an explicit budget with a PENDING SIGN-OFF mark. The gitSafetyHarness and
gitHookE2E rulings are fine on the numbers above.

The macOS world-view:249 ruling (one slow runner, green in both copies at b63750f4 with the same product code) and the
divider-drag ruling (main's own flake, the drag path untouched) are well supported by the evidence cited. I agree with both.

---

## Minor

- **M1. ranAtFirstPrompt's box rule has no "repaint" exclusion** (`src/main/accountSwitch.ts:347`). The function counts any
  input box drawn after the first prompt as "ran". `sinceStarted` refuses a box with the command shown under it, as a
  repaint, but this rule has no such check. In practice the rule only applies when nothing came before the last prompt report,
  so no earlier agent box can be repainted. The remaining risk is a user prompt that itself looks like a box: a full `─` rule
  line, then a row starting `❯ `. If the launch line is lost, such a prompt would read as a live agent until the next prompt
  report. That risk is narrow, but its failure is open-ended: the switch would type `/exit` into a shell.
  - Also: `reports[reports.length - 1].index` (line 343) throws on input with no prompt report. It is safe only because both
    callers short-circuit first, and the function is exported. Add a guard (`if (reports.length === 0) return false`).
- **M2. The report says `promptBeforeLine` replaces `quietUpToPrompt`, but the final code differs** (`src/main/limitLook.ts:80`).
  It keeps `quietUpToPrompt` and adds `!ranAtFirstPrompt(...)`. The code is fine and the report is stale. Correct the report so
  that a later reader does not hunt for `promptBeforeLine`.
- **M3. The #29 typable answer is cached per terminal for its lifetime**
  (`src/renderer/src/components/World/LumopolisSidebarEntry.tsx:42-45`, `src/main/world/lumopolisOpen.ts:168-181`). A zsh
  whose .zshrc takes more than 10 s (a plugin manager's first run, which READY_WAIT_MS's own comment names) is answered no
  and keeps the short hint permanently, though `lumopolis` works there. The report lists this as LEFT. The impact is only a
  hint missing three words. Re-asking once on the next prompt would close it.
- **M4. The #37 `.moved` record is not carried by adoption** (`src/main/world/annotations.ts:306`, adoptAnnotationAliases).
  A Linux world that adopts a lowered key's notes copies the claims but not the record, so claims hidden under a renamed-away
  id reappear under the adopted key. The case is rare: a Linux case-key adoption after an id rename.
- **M5. The `.moved` add path writes the record before the file** (`annotations.ts:518-526`). If the record write succeeds and
  the annotations write fails, the old claim under that id shows again with its old position. The comment says this order is
  intended ("when it cannot be written, nothing is" covers the record only). Acceptable, but say so in a test or the comment.
- **M6. The Commit Shield tooltip contradicts the panel's promise** (`SecuritySettings.tsx:502`). "Protect again replaces them"
  sits under "An existing hook (husky, lint-staged) is chained, never overwritten". Protect rewrites only Termpolis's block.
  Suggest "Protect again rewrites Termpolis's part of them." The PENDING SIGN-OFF comment names "outdated" and the button but
  not the tooltip text; name it.
- **M7. worldGitHttps shares one clone across tests** (`tests/electron/worldGitHttps.test.ts:112-118`). If the first
  `signedInClone` fails, the three tests that share it fail with it: one cause, three reds. The "pushed commit" test also no
  longer checks `changed: false` before the push, but the earlier test covers that. Acceptable.
- **M8. The ready latch** (`src/main/terminalOutputBuffer.ts:104`) is never cleared. After `exec bash` in a zsh terminal, the
  terminal still answers typable from the earlier zsh mark. This is an edge case and harmless to the hint.
- **M9. world-platform video is now off by default for local runs** (`e2e/world-platform.spec.ts:47`). CI on macOS and Linux
  is unchanged. The Lumopolis proof rule ("a Playwright video of the real app") now needs `TERMPOLIS_E2E_RECORD_VIDEO=1` set
  for a local proof run. Add that to the proof checklist.
- **M10. The fixture helper is sourced as `"!f() { . 'path'; }; f"`** (tests/fixtures/gitHttps). A temp path containing a
  single quote breaks it. This is test-only.

---

## Test weakening: every loosened bound, removed assertion or skip

| # | Where | Change | Reason stated? | PENDING SIGN-OFF? | My read |
|---|---|---|---|---|---|
| W1 | `tests/electron/worldGitHttps.test.ts:153-160` | The 10 s wall-clock bound `expect(Date.now()-started).toBeLessThan(10_000)` was removed and replaced by `toMatchObject({ ok: false, error: AUTH_MESSAGE })` | Yes, in a comment | **No** | Equivalent in what it catches. A prompt-held run can only end as TIMEOUT_MESSAGE (gitSource.ts:578-582) or at the test's 60 s, never as AUTH_MESSAGE. Neither the old check nor the new one catches a TTY-less prompt that fails fast, so nothing is lost there. It does lose a "slow but not held" regression, such as a 40 s retry loop. **Needs the mark.** |
| W2 | `tests/electron/accountsChooserE2eMock.test.ts:131-150` | The test budget went from 30 s to `3*CHECK_TIMEOUT_MS + 10 s` (55 s). The six serial checks became two parallel rounds. | Yes, in a comment | **No** | Justified, and all six assertions are kept. The budget is still under what the product allows. **Needs the mark.** |
| W3 | `tests/electron/mainDisconnectAgentsExit.test.ts:192-206` | A new `beforeAll` with a 180 s hook budget that pays the cold transform | Yes | No | The test bodies keep their budgets, and the extra launch is a control. I do not count this as weakening. |
| W4 | `tests/electron/worldAnnotations.test.ts` (3 hunks) | `store.list` expectations became file reads | Yes (#37 changes what list shows) | n/a | Not a weakening: new `list` assertions were added beside each one. |
| W5 | `tests/electron/mainIpcGit.test.ts` | One `'installed'` expect changed | Yes (#outdated) | n/a | It follows the new state, and M4 shows the file still catches a regression. |
| W6 | `tests/electron/lumopolisOpen.test.ts` | The askedAgain string expect changed | Yes, a copy change | Yes, on the copy | Fine. |
| W7 | `e2e/world-platform.spec.ts:47` | Local video recording is now opt-in | Yes | No | Not an assertion, but it reduces proof. See M9. |

Nothing was skipped, no retry was added, and no threshold was loosened in world-responsive, world-view or git-dot.
- **git-dot:** the change is stronger. It now waits for the title `— 1 to push$` and then for data-dirty.
- **world-view tests 7 and 8:** both are stronger. Test 7 closes its card and test 8 asserts that none is left open.
- **The settled() change in world-responsive:** it adds diagnostics only, and its timeout is unchanged.

## User-facing copy

| String | Where | Marked | Accurate | Lumopolis/world |
|---|---|---|---|---|
| "Lumopolis: see any project as a 3D city. Open it here, or click the globe on a terminal." (LUMOPOLIS_HINT_UNTYPED) | LumopolisSidebarEntry.tsx | Yes | Yes | Correct |
| "lumopolis: <folder> was asked for a moment ago. Open brings it to the front." | lumopolisOpen.ts askedAgain | Yes | Yes | Correct |
| "outdated" badge, "Protect again" | SecuritySettings.tsx:496-505 | Yes (JSX comment) | Badge: see I1 | n/a |
| Tooltip "…written by an older Termpolis, or name a node or scanner that has moved. Protect again replaces them." | SecuritySettings.tsx:502 | Not named in the mark | **No**: see I1 and M6 | n/a |

Code identifiers stay `world*` (`worldTerminalTypable`, `world:terminal-typable`) and the copy says Lumopolis throughout.

## Safety (EDR)

None found.
- No new process or network enumeration, credential-store reads or credential-file reads.
- The new product subprocesses: none. `lumopolisTypable` reads state already held in memory.
- The new test subprocesses are fixture-only: `git`, `git http-backend` and `git fast-import` with stdin input, all with fixed arguments.
- `app.process().kill()` in e2e/helpers/world.ts kills the Electron child the test launched, by handle. It does not search for it.
- In the zsh prompt hook, `$PWD` is still a printf argument, not a format string, as before. The OSC 7377 payload is a constant.
- `PROMPT_REPORT` (`/\x1b\](?:9;9;|7;)/`) does not match the new `\x1b]7377;ready`, because `7;` needs the semicolon at once.

## Mutant table

All 13 mutants were run against targeted files in the throwaway worktree at f0ad15ac, and each source file was restored
afterwards (the worktree was clean at removal).

| # | Fix | Mutant | Files run | Result |
|---|---|---|---|---|
| M1 | #106 ranAtFirstPrompt | Drop the input-box rule | limitLook, accountSwitch, accountSwitchShared, accountsLongSession | **Red** (1: agy-by-name live) |
| M2 | #106 ranAtFirstPrompt | Drop the "report is the first thing printed" check | same | **Red** (1: repaint after the prompt read as live) |
| M3 | #106 shellSince | Caller ignores ranAtFirstPrompt | same | **Red** (2) |
| M4 | outdated hook | Never 'outdated' | gitHooks, SecuritySettings, mainIpcGit | **Red** (5) |
| M5 | outdated hook | Drop the `nodePath !== ''` guard | same | **Red** (1) |
| M6 | #37 .moved | `list` shows moved claims | worldAnnotations, worldAdoption, worldKeyStability | **Red** (7) |
| M7 | #37 .moved | copyRenamed writes no record | same | **Red** (6) |
| M8 | #37 .moved | A re-added claim is not un-hidden | worldAnnotations | **Red** (1) |
| M9 | #17 adoption | Ignore pendingAdoptionKeys (crude mutant) | worldAdoption, worldKeyStability | **Red** (1) |
| M10 | #29 ready latch | Latch never set | terminalOutputBufferScreen, lumopolisOpen, terminalManager | **Red** (2) |
| M11 | #87 tally | A failed re-sweep also counts as idle | codeWatchGuard | **Red** (1) |
| M12 | #87 cap | No idle re-sweep cap | codeWatchGuard | **Red** (1) |
| M13 | #106 disconnect | beforeEach does not await the previous launch | mainDisconnectAgentsExit | **Red** (1) |

Baseline before any mutant: 11 files, 399/399 green, 20.6 s.

## Round 2 (re-review of 989f66af)

**Verdict: LAND AFTER FIXES** (one important finding).

**Round 1.** Everything is fixed or soundly argued. The 15 test files pass, 805/805. I reverted each fix in a scratch copy, and its tests went red:
- I1: 8+1. Tooltip: 2. `.moved`/copyClaims (Codex MAJOR, M4): 2.
- codeWatch: 1. Ready latch: 3. Sidebar re-ask: 2.
- M1: 2. M10: 1.
- The Codex limitLook:462 mutant is now killed.

Accepted without a code change:
- I2: CI p95 2.27 s against 30 s.
- Node pinning is not feasible (Electron-as-node moves with the install).
- M2, M5, M7, M9 as documented.

**Open**
- **R2-2 (important), accountSwitch.ts:353-354, limitLook.ts:113.** A half-drawn frame reads as the shell back: a box without its closing rule, or Codex's composer before its footer. `liveness` then returns 'gone'. On Windows nothing overrides that, so the switch skips the exit and types the relaunch line into the live agent. `start.ended` also latches for good. Before M1 this frame read as running. It needs a lost launch echo. Codex round 2 found the same (MAJOR). Fix: don't conclude 'gone' from the first-prompt path on one look.
- **R2-1 (minor), same lines.** A box-like shell prompt still reads as an agent when its typed line wraps, or when a command's output sits under it, so the switch types /exit into a shell. Fix: count only an agent's closing structure under the box (a RULE or `╰` row, or Codex's footer).
- **R2-3 (nit), main-thread-allowlist.json.** The keys `index.ts :: read/write/rename` are generic names. Exact counts guard them.

**Allowlist.** All four sites are user-action or start-up only:
- canRun runs through hookStatus/install/uninstall, which the Security panel's mount triggers.
- read/write/rename run on Protect, and in one start-up refresh of four small files.

**Ruling (a): approve keeping the 10 s bound removed.**
- `TIMEOUT_MESSAGE` is checked before auth, and `timeoutMs` equals the 60 s test timeout, so a held prompt fails closed.
- What is lost is only coverage of a slow auth failure that ends before the deadline. That is not a hang.

**Ruling (b): approve 55 s.**
- The product's worst case is 30 s + 15 s = 45 s, plus 10 s slack.
- A timeout fails in the product's words, naming the check.
- 54 CI unit jobs took 260-1077 ms, about 50x margin.

## Round 3 (re-review of 3d4550ec)

**Verdict: LAND.** This round adds no regression. One important gap that already exists on main stays open; fix it before 2.0, but it does not need to hold this merge.

**Round 2 items.** All fixed. The 9 targeted files pass, 525/525. I reverted each fix to 989f66af and its tests went red:
- R2-1/R2-2: 5. Alias: 1. Sidebar: 1. Store (f38f3107): 1. Allowlist names: 2.
- The worldGitHttps and chooser sign-offs are approved.
- The four soaks ran 3d4550ec and passed.

Mutants: a 0 ms settle is killed, and so is dropping the sleep. Ignoring "nothing printed since" **survives**.

**Open**
- **R3-1 (important; already on main), accountSwitch.ts:381 `firstPromptRead`.** The launch echo is lost, and a static agent screen with no closed box is up: Claude's rate-limit menu (the real `rateLimitMenu` capture), its edit question, its bypass warning, Codex's limit menu, or its "Resuming session…" screen. After 1 s that reads as the shell back. The switch then types the relaunch line and Enter into the menu ("Stop and wait"), and `agentGone` latches gone.
  - 989f66af read these as gone on one look; main reads all of them as gone.
  - Fix: a screen `detectAgentStatus` reads as blocked, waiting_for_input or busy is 'ran'.
- **R3-2 (minor test gap), accountSwitch.ts:344.** `settledQuiet`'s `end` check is untested: `if (start.quiet) return …` passes all 383 tests.
- **R3-3 (nit).** A box-like prompt that keeps printing (a clock) never settles. It reads as a live box, and /exit goes into the shell. This needs a lost echo plus a redrawing ruled prompt.

**Second-look costs**
- A drawn agent quiet for any length of time stays live, because a closed box or Codex's footer reads 'ran'. All 13 `agentScreensLimit` captures read live.
- A half-drawn frame stuck for over 1 s is R3-1.
- The 1 s sleep happens only when a first-prompt look is ambiguous and the OS hasn't said the agent is gone. Normal switches and the exit check pay nothing, and the limit look never sleeps.

**New code (f38f3107/3d4550ec): sound.** `heldAt` carries over only while both runs are checking or running. A second switch can't start meanwhile (accountSwitchRun.ts:243). The hint expires by time, and done or failed drops it.

**Alias and sidebar: sound.** An older key's rename hides a claim only when no merged file shows it. Only the latest numbered ask counts, and a failed ask stays pending for the next ready mark.
