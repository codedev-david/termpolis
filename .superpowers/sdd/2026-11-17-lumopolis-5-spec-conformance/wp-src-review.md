# WP-SRC review: a166542f (t34/src) against origin/main 2dc91edb

Reviewed: the full diff, the requirement text (codex-review-firstrun-verified.md, deferral-audit.md) and the
report's claims. Every claim below was checked against code, and the F-R8 git messages against a real git.

## What was verified

- **Tests and coverage.** The ten changed test files pass: 570 tests. The whole `tests/renderer/world` suite
  passes: 55 files, 1371 tests.
  - Coverage is **100%** on every changed source file: CloneDialog, DesignStart, WorldHome, WorldSwitcher,
    WorldToolbar, WorldView, useOpenWorld, worldTargets, gitSource, ipc, sources and windowError.
  - One caveat: useOpenWorld.ts lines 163 and 187 are covered only by tests outside the ten changed files.
  - The report's 100% claim holds.
- **Real git messages, F-R8.** git 2.56.1.windows.1, `LANGUAGE=C`, `GIT_TERMINAL_PROMPT=0`, cloned from a local
  HTTP server:

  | Server answer | git stderr |
  |---|---|
  | 404 text/plain "Repository not found." | `remote: Repository not found.` then `fatal: repository '…' not found` |
  | 404 text/plain "404 page not found" (Go/Gitea default) | `remote: 404 page not found` then `fatal: repository '…' not found` |
  | 404 text/html | `fatal: repository '…' not found` only |
  | 404 empty body | `fatal: repository '…' not found` only |
  | 401 | `fatal: could not read Username for '…': terminal prompts disabled` |
  | 401, `credential.interactive=false` | `fatal: unable to get password from user` |

  - `SERVER_LINE_RE`, `NOT_FOUND_RE` and AUTH_RE match what real git prints.
  - The "remote: " prefix is not translated, and `LANGUAGE=C` keeps the fatal line in English. Locale is not a
    risk.
- **F-R12 is correct.**
  - Only the newest answer is applied (`listSeq`), so an older failure never marks a newer list.
  - A successful retry clears the error, and the worlds already shown stay under the message.
  - The message cannot flash: it is set only from the answer.
  - The message cannot stick: every refresh's answer rewrites it.
- **F-R11 (UI part) is correct.** The CloneDialog `SIGNING_IN_MESSAGE` matches the verified copy.
- **#65 main side is mostly correct.**
  - The annotate and settings handlers log the raw error and answer with fixed words.
  - `ANNOTATE_REFUSALS` lets only a host-marked code through.
  - The source handlers return fixed words.

## Findings

### Important

**I1. F-R13: Tab and Shift+Tab are broken in the token dialog.**
- Where: WorldHome.tsx:90-95 (`trapTab`), with `focusables()` in hooks/useFocusTrap.ts:24-27, which does not
  filter `inert`.
- How it fails:
  - The token dialog is a sibling rendered after the clone dialog, inside the same `onKeyDown` wrapper
    (WorldHome.tsx:228).
  - `focusables(e.currentTarget)` therefore returns the inert clone dialog's controls first, so `list[0]` is
    the clone dialog's URL input.
- Scenario, Shift+Tab escapes the pane:
  - On github.com, the token dialog opens with the focus in the Token field.
  - Shift+Tab moves to "Make a token on GitHub". A second Shift+Tab: `at !== list[0]`, so trapTab does nothing.
  - The browser skips the inert toolbar and home and moves focus out of the Lumopolis pane into the app around
    it, which is not inert.
- Scenario, Tab stops on the last control:
  - Tab on "Use this token" (`list[last]`) calls `preventDefault()` and `list[0].focus()`.
  - That element is inert, so the focus call does nothing. Tab appears dead.
- Not tested: no test presses Tab inside the token dialog. jsdom's `inert` is only a property there, so it
  would not catch this anyway.
- Fix:
  - Filter `!x.closest('[inert]')` in the list trapTab uses. Changing `focusables` itself would also help
    useFocusTrap.
  - Or do what useFocusTrap does: always `preventDefault` on Tab and move to the next or previous control
    yourself.
  - Add a WorldHome test that tabs round the token dialog and checks `document.activeElement`, with the inert
    control filtered.

**I2. F-R13: the trap lets go once the focused control is disabled.**
- Where: WorldHome.tsx:228 (the trap is only an `onKeyDown` on the wrapper), CloneDialog.tsx:118/130/151/155/160
  (`disabled={cloning}` / `!canClone`), and the RepoAccessDialog "Use this token" button (disabled while busy).
- Scenario:
  1. The person presses Clone, or Enter in Address or Branch, or Sign in, or Use this token. Chromium focuses a
     button on a click.
  2. The control becomes disabled while the clone runs, and Chromium moves the focus to `<body>`.
  3. WorldView.tsx:859-864 moves it to the pane region (tabIndex -1), which is outside the trap's wrapper, so
     trapTab no longer sees keys.
  4. Shift+Tab from the pane region leaves the pane.
  5. When the clone fails (a bad branch, sign-in needed), the person is not in the dialog that shows the error.
- Fix:
  - When the focused control is disabled, move the focus to a control that stays enabled: Cancel, or the
    dialog itself with `tabIndex={-1}`. useFocusTrap's MutationObserver does exactly this.
  - Or keep buttons enabled and guard the action instead, using `aria-disabled` and an early return.

**I3. F-R4: an older Map this project still opens over a newer choice, and can drop the world chosen after
it.**
- Where: WorldHome.tsx:119-128 and 131-138 (mapProject and openFolder take `ticket()` at start), :100
  (`openDialog` takes a ticket but does not lapse older ones), and useOpenWorld.ts:130-133 (`ticket()` only
  reads `moves`).
- Scenario A:
  1. The person clicks Map this project on a large repo, which is slow.
  2. While it maps, the person opens Clone a repository and starts typing an address.
  3. The map finishes. Its ticket still holds because nothing bumped `moves`, so `onOpen` moves the pane.
  4. The clone dialog disappears in the middle of typing. The older action beat the newer choice.
- Scenario B:
  1. Map this project is running. The person clicks Open a folder… and the OS picker opens.
  2. The map finishes and opens its world, which bumps `moves`.
  3. The person picks a folder. Its ticket has lapsed, so the folder is listed but never opened.
  4. The world the person chose last does not open (the exact F-R4 / F-R5 failure, in another order).
- Fix:
  - Make starting an action claim the intent: `ticket()` bumps `moves`, or a separate intent counter, so every
    older pending action lapses.
  - Or disable the home choices while `run()` has an action pending, which also covers the double click.
  - Add tests for both orders: map then dialog, and map then folder.

**I4. F-R8: a private repository whose host answers a bare 404 is still a dead end, and the message is
false.**
- Where: gitSource.ts:567 (`&& fromServer`) and 98 (`SERVER_LINE_RE`).
- The requirement: a private repository that gets a 404 without a `remote:` line must still be handled. The
  report's ruling waives this ("no worse than today"), but the finding is not met.
- Scenario:
  1. A self-hosted host behind nginx/Apache/an SSO proxy answers an anonymous caller with an HTML or empty
     404. Verified above: git then prints only `fatal: repository '…' not found`.
  2. The person sees UNREACHABLE_MESSAGE ("couldn't reach that repository"), which is false, because the host
     answered.
  3. No Sign in or Use a token is offered, so a private repository on that host can never be cloned from
     the UI.
- The guard does not buy what it was meant to:
  - A typo'd **host** never produces `repository '…' not found`: it fails with "Could not resolve host" or
    "Failed to connect", which NOT_FOUND_RE does not match.
  - A typo'd **path** on github.com gets a 401 and the AUTH path, not this branch.
  - So `fromServer` only separates hosts by what their 404 body looks like.
- Fix:
  - Drop `fromServer`. Any `repository '…' not found` or `returned error: 404` with `run.mode === 'none'`
    means the host was reached and answered, so give NOT_FOUND_MESSAGE with sign-in as the secondary links.
    The copy already says "Check the address" first.
  - Keep the update path's "no sign-in on not-found" ruling as it is.
  - Update the NO_SERVER test (worldGitSourceExec.test.ts, `NOT_FOUND.slice(1)`) to match.

### Minor

**M1. F-R8: a wrong path on a Go/Gitea-style host offers sign-in.**
- Where: gitSource.ts:98 / 567.
- Scenario: `https://git.example.com/org/repo-typo.git` on a host whose 404 body is Go's text/plain
  `404 page not found`. Verified: git prints `remote: 404 page not found`, so the person is offered sign-in for
  a typo.
- The impact is mild: the copy leads with "Check the address", and the choices are links.
- Fix: none needed if I4 is taken. Both cases then get the same message, and the message is honest for both.

**M2. F-R8: a sign-in followed on a wrong address then blames the login.**
- Where: gitSource.ts, the `unseen` branch: after a machine or token run, a not-found gives AUTH_MESSAGE or
  TOKEN_REJECTED_MESSAGE.
- Scenario:
  1. The address is mistyped, and the person follows the offered Sign in or Use a token.
  2. They are told "That token didn't open the repository. Check that it hasn't expired…" or "needs you to sign
     in".
  3. They are sent to fix a token when the address is the problem.
- Fix: when the first answer was `notFound`, add "check the address" to the follow-up message too. For example,
  TOKEN_REJECTED could read "That token didn't open the repository. Check the address, and that the token can
  read it."

**M3. #65 wording: the fixed message is doubled or nested inside older prefixes.**
- Where: WorldView.tsx:794/796, 806/808, 853/855, 424/453 (WorldEmptyState), 473.
- Examples on screen:
  - "Couldn't confirm: Lumopolis couldn't save it just now. Try again." The negative appears twice, and "it"
    is vague.
  - "Re-layout failed: Lumopolis couldn't do that. Try again."
  - The empty state reads "Lumopolis could not map this project." followed by "Lumopolis couldn't do that. Try
    again.", next to a Try again button.
- Fix: let each call site own its whole sentence.
  - The confirm save could be "Lumopolis couldn't save your confirmation. Try again."
  - A re-layout failure could be "Lumopolis couldn't redo the layout. Try again."
  - The empty state can drop the second line when it is UI_FAILED.

**M4. #65: SETTINGS_FAILED is wrong for a read, and is never shown.**
- Where: ipc.ts:74 / 88. The same words answer `settings-get` failures.
- The problem: "couldn't change that setting" is wrong when nothing was changed. LumopolisSettings also
  reverts a failed toggle silently, so the new copy never reaches the person and the toggle just flips back.
- Fix:
  - Give a get failure its own words, for example "Lumopolis couldn't load its settings. Try again."
  - Show the set failure next to the toggle, or say in the report that it is logged only.

**M5. #65: SOURCES_READ_FAILED names the wrong thing.**
- Where: sources.ts:135 / 151, now marked shown-as-is.
- The problem: its words are WORLD_READ_FAILED, "Lumopolis couldn't read this world's saved map…". It is
  reachable through the export's `entries: () => worldSources.list()` (index.ts ~2942), where what failed was
  the list of worlds, not a map.
- Fix: give the SOURCES_READ_FAILED code its own message, for example "Lumopolis couldn't read your list of
  worlds. Try again in a moment."

**M6. #65 residue: host-client errors still reach the UI raw.**
- Where: worldClient.ts:381 (`Lumopolis host exited (code N)`) and 417 (`Lumopolis host call "${fn}" timed
  out`).
- The problem: these are shown as they are (`shownError`) and pass through `windowMessage`, so an internal
  function name or an exit code can reach the pane. This predates the branch, but #65 asks that no raw text
  reach the UI.
- Fix: map both to one fixed message, such as "Lumopolis stopped responding. Try again.", and log the details.

**M7. F-R13: the focus is lost when the token dialog closes during its own clone.**
- Where: CloneDialog.tsx:97-107. The cleanup focuses `useTokenRef`, but that button is `disabled={cloning}`
  (:155).
- Scenario: the person presses Use this token, then Esc or Cancel while it runs. The focus goes to `<body>` and
  then to the pane region, not back to the dialog.
- Fix: focus Use a token if it is enabled, otherwise Cancel (:159).

**M8. F-R5 part 1 (out of scope, noted): a token clone cancelled with the token dialog fails silently.**
- Where: CloneDialog.tsx:87 (`closeToken` only closes the dialog).
- The problem: a running token clone keeps going, and its failure is written to `tokenError`, which no one can
  see any more. The stale-clone part asked for here is done; this other part is not.
- Fix: `closeToken` also bumps the generation and cancels the clone, as `cancel()` does (:79). Or show the
  failure in the clone dialog.

**M9. Tests: the F-R13 tests check the mechanism, not the behaviour.**
- Where: WorldHome.test.tsx, "while a dialog is up the home behind it is inert…" and "the clone dialog under
  the token dialog is inert…".
- The problem: these assert `el.inert === true`, which jsdom does not implement. The Tab test covers only the
  clone dialog alone, and lets the in-between Tab through. Nothing shows that the background cannot be reached
  or that the token dialog wraps, which is how I1 got through.
- Fix:
  - Add the token-dialog Tab/Shift+Tab test from I1.
  - Add a test that disables the focused control and expects the focus to stay in the dialog (I2).
  - Ideally add one Playwright check in lumopolis-sources.spec.ts that presses Shift+Tab in the dialogs, so the
    real `inert` is exercised.

**M10. F-R12: the switcher's second line cannot be seen on macOS.**
- Where: WorldSwitcher.tsx, option `title={whereOf(e)}`.
- The problem: the native macOS `<select>` popup shows no option tooltips, so two worlds with the same name
  still look the same there. Windows shows the tooltip only on hover.
- Fix: put the place in the option text when two entries share a name, for example "api — C:/work".

## Requirement check

| Item | Verdict |
|---|---|
| F-R8 | **Partly met.** The reached-host-with-a-`remote:`-line case is fixed and the copy is right. A bare 404 on a private repo is still a dead end with false "couldn't reach" words (I4). |
| F-R4 | **Partly met.** A late open no longer beats a switcher pick, a terminal cd or a request. An older Map this project still beats a newer home choice and can drop a folder chosen after it (I3). |
| F-R5 (stale clone) | **Met.** The clone and design dialogs take a ticket, so a lapsed clone is listed but not opened. |
| F-R11 (UI) | **Met.** |
| F-R12 | **Met.** The optional "Find folder…" was deferred by ruling. See M10 for the macOS switcher. |
| F-R13 | **Partly met.** Autofocus, Enter in Branch, inert background, focus return and the clone-dialog Tab wrap all work. The token dialog's Tab and Shift+Tab are broken (I1). Disabled controls drop the trap (I2). |
| #25 | Same as F-R8. |
| #65 | **Mostly met.** Copy problems M3-M5; residue M6. |
| Coverage | **Met** (100% on all changed files, verified). |

**On not using useFocusTrap.** The reason given is fair: its unmount sends the focus to the terminal when the
trigger has gone. But the hand-written trap left out exactly the two things useFocusTrap gets right: it always
moves the focus itself, and it watches for the focus falling to body. Those two gaps are I1 and I2. Either
reuse useFocusTrap with a parameter that controls where the focus goes on unmount, or copy those two
behaviours into the hand-written trap.

## Verdict

**NEEDS FIXES**: 0 Critical, 4 Important (I1-I4), 10 Minor (M1-M10).

## Re-review: fix round 1 (3de15f7b on a166542f)

I read the whole diff (`git diff a166542f 3de15f7b`) and checked the report's "Fix round 1" section and its rulings
against the code. I re-ran real git 2.56.1 against the same local server.

**Tests and coverage:** 64 test files and 1,820 tests pass: the World renderer suite, LumopolisSettings, useFocusTrap, and the world gitSource, ipc, sources, client and store suites. Over the 15 changed source files, coverage is 99.55% statements, 99.82% branches, 98.56% functions and 99.51% lines. The few uncovered lines (worldClient 742-756, worldStore 87-90, repoAccess normalizeToken branches) fall outside this round's hunks; other suites outside this run test them. I did not run the e2e here: the token test is CI-only by ruling.

### The round-0 findings

| Finding | Status | Evidence |
|---|---|---|
| I1 token-dialog Tab | **Fixed** | `focusables()` now skips disabled controls and inert subtrees, by the property and the attribute (useFocusTrap.ts:25-35). WorldHome's trap always calls `preventDefault` and steps with `stepFocus` (WorldHome.tsx:91-95), so Shift+Tab can no longer fall through to the browser. Tab on the last control lands on the token dialog's first control, not on the inert URL field. |
| I2 focus lost when a control goes grey | **Fixed** | `holdFocus()` runs in a layout effect when `cloning` or `busy` turns true (CloneDialog.tsx:120-123, RepoAccessDialog.tsx:27-30). It moves the focus to the dialog container (`tabIndex -1`) whether Chromium still reports the disabled button or has already moved the focus to `<body>`. Layout effects run before WorldView's `useEffect`, so the pane region never takes the focus first. Tab and Esc work from the container (`stepFocus` starts from "not in list"). With the token dialog up, its own layout effect runs first and the clone dialog's call does nothing, which is right. |
| I3 older action wins | **Fixed** (one gap, R3) | `ticket()` now bumps `moves` (useOpenWorld.ts:133-137), so every action started later, the dialogs included, lapses an older one. Every move and every ticket bumps the same counter, so a stale world can no longer open over a newer pick. Both orders are tested. |
| I4 bare 404 a dead end | **Fixed** | `fromServer` is gone (gitSource.ts:563-575). Verified again on git 2.56.1: an HTML or empty 404 gives `fatal: repository '...' not found` and matches `NOT_FOUND_RE`. These do not match, so they still get UNREACHABLE with no sign-in: a refused connection (`Failed to connect ... Could not connect to server`), a host that doesn't resolve (`Could not resolve host`), and a 500 (`returned error: 500`). The test fixtures are the lines the real server produced. |
| M1 Go 404 typo | **Resolved by I4** | Both cases now get the same honest message. |
| M2 sign-in blamed after a wrong address | **Over-corrected**, see R1 | |
| M3 doubled wording | **Fixed** | CONFIRM_FAILED, NAMES_FAILED and RELAYOUT_FAILED are each a whole sentence. The empty state and the recompile banner hide a UI_FAILED second line. A saved-by-newer refusal still shows its own notice: it is matched by string against worldNotes' copy, which equals WORLD_SAVED_BY_NEWER. |
| M4 settings | **Fixed** | A failed read shows SETTINGS_LOAD_FAILED as an alert with Try again, which reads again. A failed change is reported beside its own row. |
| M5 sources-read words | **Fixed** | `SOURCES_READ_FAILED_MESSAGE` ("...couldn't read your recent worlds...") (worldStore.ts:60-74). |
| M6 raw host errors | **Fixed** | `hostStopped()` logs the detail and shows HOST_STOPPED_MESSAGE for exit, init timeout and call timeout (worldClient.ts:27-35). |
| M7 focus after closing the token dialog mid-clone | **Fixed** | `closeToken` stops the clone first. React applies the button's DOM update (no longer disabled) before the layout cleanup runs, so focus returns to Use a token. If the button were still grey, the cleanup would focus the clone dialog instead (CloneDialog.tsx:113-116). |
| M8 silent token-clone failure | **Fixed** | `closeToken` calls `stop()`, which bumps gen and cancels in main (CloneDialog.tsx:92-96). |
| M9 tests prove mechanism only | **Mostly fixed**, see R2 | The new unit tests check `document.activeElement`. The new e2e catches the Shift+Tab escape. |
| M10 macOS switcher | **Fixed** (narrowing accepted) | See the rulings below. |

Callers of `focusables()`: its only other user is `useFocusTrap` in the Accounts sheet (`Sheet.tsx:24`). The sheet
has no inert content, so skipping inert subtrees changes nothing there. That loop is now `stepFocus` and behaves
the same.

### New findings

**R1 (Important): a token or account that can't see a GitHub repository is now told to check the address.**
- Where: gitSource.ts:571-574 and ipc.ts needsLoginOf. gitSource gives `STILL_NOT_FOUND_MESSAGE` for every
  not-found with `run.mode !== 'none'`.
- Scenario: the person makes a token through the dialog's own "Make a token on GitHub" link, which opens the
  fine-grained token page.
  1. They leave Repository access at its default, so the token reaches only public repositories.
  2. GitHub answers an authenticated token that lacks access with a 404, `remote: Repository not found.`
  3. The person reads "Lumopolis still couldn't find that repository after signing in. Check the address."
  4. The address is right, and nothing points at the token's repository access.
- TOKEN_REJECTED_MESSAGE used to say "can read this repository". That hint is now gone for the most common
  token mistake on the main host.
- A machine sign-in hits the same wall when its account has no access, for example a personal login where a
  work one was needed. The words also say "after signing in" when a token was used.
- Round-0 M2 asked for both causes to be named, not for one to replace the other.
- Fix: name both causes, by mode. Then update the tests that pin STILL_NOT_FOUND_MESSAGE. For example:
  - token: "That token didn't open the repository. Check the address, and that the token can read this
    repository."
  - machine: "Lumopolis still couldn't find that repository after signing in. Check the address, and that this
    login can open it."

**R2 (Minor): the new e2e would miss two of the regressions it is meant to guard.**
- Where: e2e/lumopolis-private-repos.spec.ts, the token-dialog keys test and the grey-focus observer.
- The Tab loop only asserts that the focus is somewhere inside the token dialog.
  - Suppose the wrap stalls on an inert control again (the second half of I1). Seven Tabs would still pass,
    because `visited.size > 1` already holds after input, Cancel, Use this token.
  - Fix: record the order of the Tab stops and assert that it comes back round to the first control.
- The grey-focus sample counts the disabled button itself as "token dialog".
  - Its first sample is taken in a MutationObserver microtask, before Chromium's focus fix-up can run, so it
    passes even with `holdFocus` removed.
  - The rAF sample can also come before the fix-up.
  - Fix: also assert `!document.activeElement.matches(':disabled')`, and take the last sample after a task
    (`setTimeout(..., 50)`) as well as after a frame.
- By ruling, that observer test runs only on CI, so on a developer machine only the unit tests cover the grey
  path.

**R3 (Minor): starting a newer choice and then cancelling it silently drops the older one.**
- Where: WorldHome.tsx:99 (`openDialog` takes a ticket when the dialog opens) and WorldHome.tsx:131
  (`openFolder` takes one before the OS picker).
- Scenario:
  1. The person clicks Map this project, which is slow.
  2. They click Open a folder... and cancel the picker. Or they open Clone a repository and cancel it.
  3. The map finishes, but its ticket has lapsed. The world joins Recents and does not open.
  4. The map was the person's only remaining choice, and the home shows no sign that it is running.
- Fix, any one of these:
  - In `openFolder`, take the ticket after the picker returns a folder. For the dialogs, let Cancel give back
    the ticket it took. For example, `ticket()` could return a `release()` that restores the earlier
    generation when nothing newer was taken.
  - Show a busy state on Map this project, so the person expects its result.

**R4 (Minor): a background update of a saved repository that is gone asks for a sign-in.**
- Where: ipc.ts:585 and useOpenWorld `updateInBackground`. The ipc.ts check is `needsLogin && !needsLogin.notFound`,
  so `stillNotFound` passes it.
- Scenario:
  1. A repository was cloned with this computer's login, so its entry says `login: 'machine'`. Later it was
     deleted or renamed upstream.
  2. Opening it runs a quiet update with the machine login. GitHub answers 404, which comes back as
     `stillNotFound`.
  3. The pane shows the Sign in needed notice. Sign in then says "...after signing in. Check the address", and
     the person cannot change the address there.
- The round-0 ruling covers this case as well: the notice is unprompted, and a deleted repository is the more
  likely cause. Round 0 did the same through AUTH_MESSAGE, so this is not a regression.
- But the ruling says sign-in is offered "only after a failed sign-in", and a quiet update with the saved login
  is not a sign-in the person made.
- Fix, either:
  - For an update with no `access` given, treat `stillNotFound` like `notFound`: return the error and show no
    notice.
  - Give SignInNeededNotice the not-found words, for example "This repository may have moved or been deleted".

### The implementer's rulings

- **Background updates offer sign-in only after a failed sign-in:** acceptable for `login: 'none'` entries. For
  `machine` entries it over-reaches (R4).
- **An ssh not-found gets its own words and no sign-in:** agreed.
  - A Termpolis sign-in cannot change which ssh key git uses, and "...and that your ssh key can open it" names
    the real remedy.
  - GitLab's ssh wording, "could not be found or you don't have permission", does not match `NOT_FOUND_RE`, so
    it still reads "couldn't reach". That predates this round; a small regex addition would cover it.
- **M10 shows the place only when two worlds share a name:** acceptable.
  - F-R12 asked that two worlds with one name be told apart, and those are exactly the options that get the
    place appended (" — place").
  - A unique name is not ambiguous on any OS, and the home list still shows the place for every entry.
  - One gap remains: two designs with the same name both stay plain, because designs have no place. That is
    rare, and a design could fall back to its date.
- **The M9 grey-focus check runs only on CI:** acceptable given the askpass rule, but see R2 on what it proves.
- **M3, M4, M5 and M6:** agreed.
- **The local server on 127.0.0.1:47811:** I did not stop it.
  - It has no shutdown path, and finding its PID would mean enumerating processes or ports, which the EDR rule
    forbids.
  - It is idle, listens on localhost only, and ends at reboot.

### Re-review verdict

**NEEDS FIXES**: 0 Critical, 1 Important (R1), 3 Minor (R2-R4).
- All four round-0 Important findings (I1-I4) are fixed and verified.
- R1 is a small change in gitSource and ipc: the message wording and a branch on the sign-in mode.

## Re-review 2: fix round 2 (1e9d4bb2 on 3de15f7b)

I read the whole diff (`git diff 3de15f7b 1e9d4bb2`, 14 files) and the "Fix round 2" section and rulings in
wp-src-report.md, and checked the worktree out at 1e9d4bb2.

**Tests and coverage:** 61 test files and 1,689 tests pass: the World renderer suite, useFocusTrap, and the world gitSource, gitSourceExec, ipc, ipcSources and sources suites. Coverage is 100% on all 8 changed source files: gitSource, ipc, CloneDialog, DesignStart, SignInNeededNotice, WorldHome, WorldView and useOpenWorld. The text reporter hides fully covered rows, and its table was empty.

I did not run the e2e on this laptop. There is no `out/` build in the worktree, and the grey-focus test is CI-only
by ruling. The R2 judgement below rests on the test code and the commit order. The soak runs the coordinator cites
(45680184605, 45680189554, 45680194265) are the e2e evidence.

### R1-R4

| Finding | Status | Evidence |
|---|---|---|
| R1 token/account that can't see the repository | **Fixed** | `run.mode === 'token'` gets STILL_NOT_FOUND_TOKEN_MESSAGE, which names the address, the token's read access, and the fine-grained default (public repositories only). A machine sign-in gets "…after signing in. Check the address, and that this account can see it." See gitSource.ts:63-69 and :579-581. ipc.ts `stillNotFound(access)` picks the same words for the retry path. |
| R2 e2e misses regressions | **Fixed** | See below. |
| R3 a cancelled newer choice drops the older one | **Fixed** | The ticket is now taken on commit (Clone, Design it, a folder chosen). A map that finishes meanwhile waits. See below. |
| R4 background update of a deleted repository asks for a sign-in | **Fixed** | A quiet update (`!access`) that ends in `stillNotFound` now returns REPO_GONE_MESSAGE as a `notFound` notice (ipc.ts:590-592). The notice shows main's words. Sign in and Use a token become links, so the address comes first. |

### 1. The wait (WorldHome.tsx:96-117, :136-159)

**It is correct.** I found no way for it to stall and no way for a stale map to open over a newer choice.

- **The flag can't be left set.** `choosing` is set only by `openDialog` and `openFolder`.
  - Every dialog exit calls `closeDialog`, which frees it: Cancel, Esc (the dialog's own cancel via `escRef`),
    `onCloned` and `onDrafted`. `setDialog` has no other caller.
  - Every picker outcome frees it too: a folder, a cancel, a failed answer, and a rejection (the `.catch` frees
    before rethrowing).
- **A dialog that goes away without a close** can only do so by WorldHome unmounting. That happens when the pane
  moves (the map's `still()` is then false, so dropping `waiting` is right) or the pane closes (`live` is false).
  A later home is a new instance with fresh refs, and the old closure's `openWhenFree` checks `still()` first.
- **The picker can't stay up forever.** It is modal to the window (index.ts:2923 passes `win`), so nothing else
  in the home can be pressed while it is up. `showOpenDialog` always resolves when the picker closes.
- **Two maps:** each map takes its ticket when it starts, so a second map lapses the first. The single `waiting`
  slot is therefore enough, and a first map finishing late returns at `if (!still())`.
- **No stale open:**
  - `free()` checks `still()` again before it opens, and a commit (`committed()` → `ticket()`) bumps the same
    `moves` counter.
  - While a dialog is up, the home and the toolbar are inert, so only a terminal request can move the pane, and
    that bumps `moves`.
  - The new tests cover cancel, commit, design, a cancelled, failed and thrown pick, and a move while waiting.
- **Rulings accepted:**
  - A folder chosen opens even if a terminal moved the pane during the picker: it is the person's latest act.
  - A clone or design that was committed and then fails and is cancelled leaves the earlier map in Recents only:
    the commit superseded it.

### 2. Do the R2 e2e checks fail on a regression?

**Yes, both.**

**The Tab wrap.** The test reads the dialog's Tab order from the page: enabled, shown controls with tabIndex ≥ 0,
in document order, which is the same set and order `focusables()` builds. It then asserts the exact index after
every Tab and Shift+Tab, once round in each direction, so each direction crosses the wrap exactly once whatever
the start. Each of these regressions would fail it:

| Regression | Fails because |
|---|---|
| A stall on the last control | the index fails to advance |
| A stop on an inert or grey control | the index is -1 |
| An escape | `where()` is no longer 'token dialog' |
| A swallowed key | the index is unchanged |

This test runs everywhere.

**The grey focus.**
- With `holdFocus`, React moves the focus to the dialog in the layout phase of the commit that sets `disabled`.
  The MutationObserver callback is a later microtask, so its first look already sees the container and records
  'token dialog'.
- Without `holdFocus`, the first look still sees the grey button, so `look()` keeps polling every frame. Once
  Chromium's focus fix-up moves the focus, `where()` returns 'BODY' or, if WorldView's refocus effect wins, the
  pane region. If the focus never moves, it records 'still on the grey button'. If the clone finishes first, the
  dialog has unmounted and the focus is outside it.
- Every one of those fails the poll for 'token dialog'. A grey control inside the dialog is now told apart from
  the dialog itself, which was the round-1 hole. I agree with the implementer's trace.

### 3. The R4 retry and a screen reader

- **Sign in from the notice reads sensibly.** The notice is `role="status"`, and it announces REPO_GONE_MESSAGE +
  "You're seeing the saved copy." once, when it appears.
  - On a failed retry, `useOpenWorld` keeps `shown.message`, so the status text does not change and is not read
    again. Only the new `role="alert"` line is announced, once, for example "…still couldn't find that repository
    after signing in. Check the address, and that this account can see it."
  - The two sentences don't contradict each other. "Check the address" is not something the person can do from
    that notice (wording nit, PENDING SIGN-OFF anyway).
- **Use a token from the notice is announced twice: see N1.**

### 4. Regressions

None found. The R1 and R4 changes touch only the not-found branches. An auth failure still gives
TOKEN_REJECTED/AUTH. A first anonymous not-found during an update still returns an error with no notice
(ipc.ts:593). `needsOf` now copies the four fields explicitly, and the repoUpdate tests (useOpenWorldUpdate)
were updated to the new shape. The CloneDialog and DesignStart `onStart` calls are optional props, so other
callers are unchanged.

### New findings

**N1 (Minor, older than this round but now on the R4 path): a failed token try from the Sign in needed notice is
announced twice.**
- Where: WorldView.tsx:1104-1112 and :1146-1147, RepoAccessDialog.tsx:79, and SignInNeededNotice.tsx (its
  `role="alert"` line).
- Scenario:
  1. The notice says the repository can't be found any more.
  2. The person picks Use a token and pastes a token that can't read the repository.
  3. `repoError` is set. It renders as a `role="alert"` in the token dialog, and again in the notice behind it.
     The notice is neither inert nor hidden, and the dialog has no `aria-modal`.
  4. NVDA, JAWS and VoiceOver normally speak both alerts, so the same three-sentence message is read twice.
- Fix: pass `error={tokenOpen ? null : repoError}` to SignInNeededNotice, or make the notice region inert while
  the token dialog is up (which also fixes N2).

**N2 (Minor, older than this round): the notice's token dialog does not hold Tab.**
- Where: WorldView.tsx:1146-1147. RepoAccessDialog has no Tab handling of its own, and only WorldHome's
  `trapTab` gives it a trap, on the clone path.
- Scenario: in the world view, after Use a token on the notice, Tab from the dialog's last control goes on to
  the notice's Sign in, Dismiss or the toolbar. It stays inside the pane, but it is no longer in the dialog.
- This is not what F-R13 asks of a dialog. It is the same dialog that I1 fixed on the home.
- Fix: give RepoAccessDialog its own `onKeyDown` that uses `stepFocus`, or make the rest of the pane inert while
  `tokenOpen`.

### Re-review 2 verdict

**APPROVE**: 0 Critical, 0 Important, 2 Minor (N1, N2), both older than this round and neither a regression.
R1-R4 are fixed and verified. N1 and N2 are small and can ride along with the next touch of WorldView's notice,
or go in a follow-up.
