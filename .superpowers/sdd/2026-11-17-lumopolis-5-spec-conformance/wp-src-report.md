# WP-SRC report: first-run sources (#25 F-R8, #42 F-R4/F-R12/F-R13, #65 + F-R11 UI)

Branch `refs/heads/batch/src` at **a166542f**, one commit on origin/main 2dc91edb. Worktree
`C:\Users\DavidEngelhart\repos\termpolis-src` (branch t34/src), left in place. Not merged to main.

## Verdicts against origin/main

| Item | On main before | Verdict | What changed |
|---|---|---|---|
| #25 F-R8 https 404 on a private repo | Open: `run.mode==='none'` + 404 gave "Couldn't reach that repository: remote: Repository not found." with no sign-in (gitSource.ts:527-528, CloneDialog.tsx:123) | **Fixed** | gitSource.ts: a not-found answered **by the host itself** (a `remote: ` line, `SERVER_LINE_RE`), with no token tried and no sign-in run, returns `needsLogin: { host, helper, notFound: true }` and NOT_FOUND_MESSAGE. CloneDialog draws Sign in / Use a token as links (`linkCls`), not buttons. ipc `world:update-source` never offers sign-in for a not-found. |
| #65 WP3 raw write errors | Partly: host writes already coded (WP3 round 2). Annotate, settings and rejected renderer calls still showed raw text; SOURCES_READ_FAILED not marked shown-as-is | **Fixed** | ipc.ts: ANNOTATE_FAILED / SETTINGS_FAILED fixed words, `ANNOTATE_REFUSALS` keeps WORLD_SAVED_BY_NEWER's own coded message, raw logged. windowError.ts `isShownAsIs`; sources.ts marks SOURCES_READ_FAILED. WorldView `messageOf` logs and shows UI_FAILED. |
| F-R11 (UI mapping routed here) | Main-side strings already on main (HOST_KEY_MESSAGE, UNREACHABLE_MESSAGE, WORLD_READ_FAILED). CloneDialog still said "Finish signing in in the window that opened…" before any window | **Fixed (UI part)**; main part **already fixed** | CloneDialog `SIGNING_IN_MESSAGE` = the verified-doc copy. |
| F-R4 an older open overrides a newer choice | Open: WorldHome mapProject/openFolder/clone/design call `onOpen` with no generation | **Fixed** | useOpenWorld `ticket()`: a counter bumped by open, goHome, a request, and a cd while following. mapProject, openFolder and the dialogs capture a ticket when started; a lapsed one still refreshes the list but opens nothing. Covers the stale-onCloned part of F-R5 too. |
| F-R12 recents stale or ambiguous | Open: a failed list stayed `[]` and read "No worlds yet"; refreshes unordered; basenames only | **Fixed** (optional "Find folder…" not done, see rulings) | useOpenWorld `listError` + `listSeq` (newest answer only; an older failure never marks a newer list). WorldHome: LIST_FAILED + Try again, keeps the worlds already shown; second line per world (`whereOf`: parent folder, or address · branch). WorldSwitcher option `title` = the same. |
| F-R13 clone/token dialog keyboard | Open: no autofocus, no Enter in Branch, scrim only aria-hidden, no focus return | **Fixed** | URL field + design textarea autofocus; Enter in Branch clones; home content `inert` and WorldToolbar `inert` (new prop, from WorldHome `onDialog`) while a home dialog is up; Tab/Shift+Tab wrap in the dialog; focus back to the choice that opened it (if still there). Clone dialog `inert` under the token dialog, focus back to Use a token. |

## Rulings

- Ruling: "host check passed" = the not-found came with a `remote: ` line from the server, no token was tried and no sign-in ran — a reached host answered, so a typo'd host never asks — cost if wrong: a host that answers a bare 404 with no `remote:` line keeps the old "couldn't reach" message (no worse than today).
- Ruling: a background update of a saved repository never offers sign-in on not-found — an update that meets not-found is more likely a deleted repo than a login, and the notice is unprompted — cost if wrong: a person whose private repo login lapsed on such a host sees no sign-in notice until they clone again.
- Ruling: the F-R11 "Details" disclosure for git's own line is out of scope — the verified doc lists it under the main-side mapping, which shipped without it — cost if wrong: git's raw line stays invisible on an unreachable repo.
- Ruling: F-R12's optional "Find folder…" is not done — it needs a WP3 registry re-point (new main IPC) — cost if wrong: a moved folder still offers only Remove.
- Ruling: F-R12's main-side race (`list()` decorates outside the serial chain, sources.ts:153-156) is handled in the renderer by drawing only the newest answer — the renderer is the only reader — cost if wrong: a second reader of `list()` could still see out-of-order answers.
- Ruling: F-R13 uses `focusables()` from useFocusTrap but not useFocusTrap itself — on unmount it focuses the active terminal when the trigger is gone, which would pull focus out of the pane after a clone — cost if wrong: two trap implementations to keep in step.
- Ruling: F-R4 drops only the stale *open*; the list still reloads — the new world is real and belongs in Recents — cost if wrong: none known.

## Copy for David (old → new, reason) — needs sign-off (all rows PENDING SIGN-OFF, David)

| Where | Old | New | Why |
|---|---|---|---|
| Clone, https not-found from the host (F-R8) | "Couldn't reach that repository: remote: Repository not found." | "Lumopolis couldn't find that repository. Check the address, or sign in if it's private." + Sign in / Use a token as links | Verified-doc copy; a private repo was a dead end |
| Confirmation save failed (#65) | "Couldn't save that confirmation." | "Lumopolis couldn't save it just now. Try again." | Says who and what to do |
| Setting change failed (#65) | the raw error | "Lumopolis couldn't change that setting. Try again." | No internals on screen |
| A pane call main rejected (#65) | the exception's text | "Lumopolis couldn't do that. Try again." (existing UI_FAILED) | No internals on screen |
| Clone, Sign in running (F-R11) | "Finish signing in in the window that opened…" | "Signing in with this computer's login… If a sign-in window opens, finish there." | Verified-doc copy; often no window opens |
| Recent worlds, list unreadable (F-R12) | "No worlds yet. Pick one of the choices above to make your first." (false) | "Lumopolis couldn't load your recent worlds." + "Try again" | Verified-doc copy; it was a false empty |
| Recent worlds, each entry (F-R12) | name only | name + second line: parent folder (e.g. `C:/work`), or `address · branch` for a repository; same as the switcher option's tooltip | Two `api` folders looked identical |
| Clone, https not-found after a sign-in (M1/M2) | the first not-found words again | "Lumopolis still couldn't find that repository after signing in. Check the address." (sign-in links stay, for another account) | Says the sign-in ran and did not help |
| Clone, ssh not-found (I4 ruling) | "Couldn't reach that repository" | "Lumopolis couldn't find that repository. Check the address, and that your ssh key can open it." (no sign-in offered) | ssh uses the key agent, not a login |
| Confirmation save failed (M3, replaces the #65 row) | "Lumopolis couldn't save it just now. Try again." | "Lumopolis couldn't save your confirmation. Try again." | Each call site says what failed |
| Service names save failed (M3) | the shared #65 sentence | "Lumopolis couldn't save the service names. Try again." | Same |
| Re-layout could not be asked (M3) | "Lumopolis couldn't do that. Try again." | "Lumopolis couldn't redo the layout. Try again." (main's own answer shows alone) | Same |
| Map failed, empty state / recompile banner (M3) | "Lumopolis could not map this project." + "Lumopolis couldn't do that. Try again." | "Lumopolis could not map this project." alone (the generic second line is dropped; a specific one still shows) | The second line said nothing new |
| Settings read failed (M4) | "Lumopolis couldn't change that setting. Try again." | "Lumopolis couldn't load its settings. Try again." + Try again button | A read is not a change |
| Setting change failed (M4) | silently put back | "Lumopolis couldn't change that setting. Try again." beside that setting | It was invisible |
| Recent-worlds file unreadable (M5) | "Lumopolis couldn't read this world's saved map. Try again in a moment." (WORLD_READ_FAILED) | "Lumopolis couldn't read your recent worlds. Try again in a moment." | It is the list, not a world |
| Host exited / did not start / timed out (M6) | "Lumopolis host exited (code N)", "Lumopolis host call "fn" timed out", "Lumopolis host did not start in time" | "Lumopolis stopped responding. Try again." (the detail goes to the app log) | No internals on screen |
| Switcher, two open worlds share a name (M10) | name only (location in the hover title, which macOS never shows) | "api — C:/work", "api — https://x.dev/api.git · dev" | Two `api` entries looked identical on macOS |
| Clone or update, https not-found after a token was tried (R1, replaces the M1/M2 row for a token) | "Lumopolis still couldn't find that repository after signing in. Check the address." | "Lumopolis still couldn't find that repository with this token. Check the address, and that the token can read this repository. A fine-grained token sees only public repositories unless you add this one." | Names the access that was tried, and the commonest reason a fine-grained token gets a 404 |
| Clone or update, https not-found after a sign-in (R1, replaces the M1/M2 row for a sign-in) | "Lumopolis still couldn't find that repository after signing in. Check the address." | "Lumopolis still couldn't find that repository after signing in. Check the address, and that this account can see it." | Names the address and the access, as the token case does |
| Saved repository on this computer's login, not found on update (R4) | "Sign in needed" notice: "…needs you to sign in…" with Sign in / Use a token as buttons | "Lumopolis couldn't find this repository any more. It may have moved or been deleted, or this account lost access. You're seeing the saved copy." with Sign in / Use a token as links; a Sign in that still finds nothing keeps these words and shows the R1 sign-in words under them | A sign-in already ran, so "Sign in needed" was not true; lost access is still possible, so sign-in stays as a secondary link |

## Commits

- a166542f lumopolis: the first-run sources say what happened in plain words, and the home keeps a person where they are (WP-SRC: F-R8, F-R4, F-R11, F-R12, F-R13, #65)
- 3de15f7b lumopolis: WP-SRC fix round 1 (I1-I4, M1-M10; see "Fix round 1" below)
- 1e9d4bb2 lumopolis: WP-SRC fix round 2 (R1-R4; see "Fix round 2" below)

## Tests

Test-first throughout (each new test seen red before the change; the F-R4 WorldView test re-checked red with the ticket unplugged).

- `tests/renderer/world` (55 files): 1371 passed. New: useOpenWorldList.test.tsx (listError, newest answer, unmount, ticket lapses); WorldHome.test.tsx (F-R8 links, F-R11, CloneDialog keyboard, whereOf, second line, list error, F-R4 stale opens, F-R13 inert/focus/Tab wrap, token dialog); WorldParts (toolbar inert); WorldView (home list error + toolbar inert; F-R4 switcher pick beats a late Map this project); WorldViewSources (failed list no longer "No worlds yet").
- `tests/electron/world*` (59 files): 1901 passed, 7 skipped; worldIpc.test.ts alone: 73 passed.
- Coverage 100/100/100/100 on every changed source file: renderer (CloneDialog, DesignStart, WorldHome, WorldSwitcher, WorldToolbar, WorldView, useOpenWorld, worldTargets: 1390 stmts, 928 branches) and main (gitSource, ipc, sources, windowError: 844 stmts, 615 branches).
- typecheck:web, typecheck:test, typecheck:node clean; eslint 0 errors and no new warnings (compared to HEAD).
- Tests (test.yml) runs only on main/PRs, so the soaks' Build step is this branch's build proof.

## Soak (ref a166542f, copies [1, 2], 0 failures and 0 retries required)

Specs: e2e/lumopolis-private-repos.spec.ts e2e/lumopolis-sources.spec.ts e2e/world-platform.spec.ts e2e/world-responsive.spec.ts e2e/world-scenarios.spec.ts

| OS | Run | Result |
|---|---|---|
| ubuntu-24.04 | 45654214750 | success: both copies 18 + 5 + 14 passed (2 skipped), 0 failed, 0 flaky |
| windows-latest | 45654232628 | success: both copies 17 + 5 + 14 passed (3 skipped), 0 failed, 0 flaky |
| macos-latest | 45654250304 | success: both copies 18 + 5 + 14 passed (2 skipped), 0 failed, 0 flaky. Attempt 1 showed "failure" only because job e2e (4, 2) was cancelled after 19 min with no steps run (no runner); attempt 2 re-ran that job alone, green. |

Shard 4 holds no tests for these five specs (the 39 tests fill shards 1-3); its job exits clean. The skips are the
spec's own (token runs outside its CI guard, platform-only tests), the same set on every copy.


## Fix round 1 (review wp-src-review.md: 0 Critical, 4 Important, 10 Minor — all addressed)

Commit 3de15f7b (on a166542f, origin/main 2dc91edb an ancestor), pushed to refs/heads/batch/src. Test-first: each new or changed test was run red before the source change.

- I1: `focusables()` skips disabled controls and any control inert or inside an inert subtree (the property React sets as well as the attribute). Tests: useFocusTrap.test.tsx "a dialog over another one".
- I2: `holdFocus()`: a focused control in the dialog that goes grey (or focus fallen to body) hands the focus to the dialog container (now tabIndex -1), so Tab and Esc still work; CloneDialog (while cloning) and RepoAccessDialog (while busy) call it. WorldHome's Tab handler now steps with `stepFocus()` on the top dialog, so an inert dialog under it is never stepped into. e2e grey-focus check in lumopolis-private-repos.
- I3: a per-pane open counter in useOpenWorld; an open that finishes after a newer one only joins Recents. Tested both orders (old finishes first / new finishes first) in useOpenWorldList.test.tsx and WorldHome.test.tsx.
- I4: with no login, any https not-found offers sign-in, with or without a `remote:` line (the `remote:` requirement is gone: an empty or HTML 404 body sends none). Only a host that answered can say "not found", so a host that does not resolve or refuses the connection still gets UNREACHABLE_MESSAGE. worldGitSourceExec.test.ts uses real git output captured from the reviewer's server (html, empty, plain, go 404 bodies, and older git's "returned error: 404").
- M1/M2: a not-found after a sign-in says STILL_NOT_FOUND_MESSAGE (`stillNotFound: true` on the access state), sign-in links kept.
- M3: confirm, service names and relayout each own their sentence; a saved-by-newer refusal still shows its own notice; the empty state and recompile banner drop the generic UI_FAILED second line.
- M4: SETTINGS_LOAD_FAILED for world:settings-get; the renderer shows a load-failed alert with Try again (re-reads), and a failed change beside its own row until a change goes through.
- M5: WorldReadError('SOURCES_READ_FAILED') says SOURCES_READ_FAILED_MESSAGE.
- M6: HOST_STOPPED_MESSAGE for exit, init timeout and call timeout; `[world] <detail>` is logged (tests assert both, and that the token-safety test's two crash/timeout errors now carry it while the log names which).
- M7/M8: the token dialog keeps the focus on itself while its token is tried (holdFocus on busy), and closing it then (Cancel or Esc) stops that clone: its answer no longer counts. Esc gives the focus back to Use a token, or to the clone dialog while that button is grey.
- M9: e2e/lumopolis-private-repos.spec.ts: a new test drives the token dialog by keyboard (Tab and Shift+Tab stay in it, never reaching the clone dialog under it, the toolbar or a terminal; Esc gives the focus back to Use a token). The CI-only token test adds: Use this token pressed with Enter greys and the focus stays in the token dialog.
- M10: WorldSwitcher appends ` — <where>` to an option's text when two offered (not missing) worlds share a name and the entry has a place (designs and bare names stay plain).

Rulings:
- Ruling: the background update path offers sign-in only on stillNotFound, never on a first not-found — the round-0 ruling (unprompted notice, likelier a deleted repo) still holds — cost if wrong: a lapsed login on a saved repo shows no sign-in until a clone.
- Ruling: an ssh not-found gets its own words and no sign-in — ssh authenticates by key, so a Termpolis sign-in cannot help — cost if wrong: an ssh user who meant a different key gets no in-app remedy (none exists today either).
- Ruling: the M9 keyboard e2e runs everywhere; its grey-focus MutationObserver check sits in the existing CI-only token test — git hands the askpass its prompt on a command line, which this project keeps off developer machines — cost if wrong: on a developer machine the grey-focus path is proven only by unit tests.
- Ruling: M3 relayout shows main's own answer alone when main answered, RELAYOUT_FAILED only when the call itself threw — main's answers are already whole sentences — cost if wrong: a main relayout answer that is generic reads less specific.
- Ruling: M4 set failures show beside the row that failed, not in a shared line — the person sees which toggle was put back — cost if wrong: none known.
- Ruling: M5 changes only SOURCES_READ_FAILED; ANNOTATIONS_READ_FAILED keeps WORLD_READ_FAILED — annotations belong to a world's saved map — cost if wrong: an annotations read failure reads as the map's.
- Ruling: M6 also maps "did not start in time" — the same plain fact for the person — cost if wrong: none; the detail is in the log.
- Ruling: the reviewer's Python server on 127.0.0.1:47811 is left running — srv.py offers no shutdown path and finding its process would mean enumerating processes (EDR rule) — cost if wrong: one idle local port until the reviewer or a reboot stops it.

Checks:
- Coverage 100/100/100/100 on every changed source file (gitSource, ipc, worldClient, worldStore, LumopolisSettings, CloneDialog, RepoAccessDialog, WorldEmptyState, WorldHome, WorldSwitcher, WorldView, useOpenWorld, worldTargets, useFocusTrap, repoAccess): 61 files, 1824 tests passed. Two tests added only to close pre-existing gaps in changed files (a settings read rejected after unmount; a trapped dialog with no controls).
- World unit suites (tests/electron/world*, tests/renderer/world, tests/shared/world, Lumopolis settings, focus trap): 140 files, 3949 passed, 7 skipped; 4 real-git tests timed out at 60 s under that parallel load (worldScenarios, worldGitHttps) and passed alone (14/14, 6 + 3 skipped). mainIpcMemory mocks worldClient, so no main* suite is touched.
- typecheck:web, typecheck:test, typecheck:node clean; eslint 0 errors, the 5 warnings are all present at HEAD.

Soak (ref 3de15f7b, copies [1, 2], same five specs; the M9 e2e lives in lumopolis-private-repos, already in the set):

| OS | Run | Result |
|---|---|---|
| ubuntu-24.04 | 45670872972 | success: both copies 19 + 5 + 14 passed (2 skipped), 0 failed, 0 flaky, 0 retries |
| windows-latest | 45670908409 | success: both copies 18 + 5 + 14 passed (3 skipped), 0 failed, 0 flaky, 0 retries |
| macos-latest | 45670943604 | success: both copies 19 + 5 + 14 passed (2 skipped), 0 failed, 0 flaky, 0 retries. Attempt 1 read "failure" only because job e2e (2, 1) was cancelled after 18 min with no steps run (no runner, as in round 0); attempt 2 re-ran that job alone, green. |

The +1 test over round 0 on each OS is the new M9 keyboard test.

## Fix round 2 (re-review in wp-src-review.md: 0 Critical, 1 Important, 3 Minor — all addressed)

Commit 1e9d4bb275ff2ee048ae862e5097a6b4c7beb0d6 (on 3de15f7b), pushed to refs/heads/batch/src. Test-first: each new or changed unit test was run red before the source change (7 red for R1/R3/R4 first pass, 4 red for the R3 wait).

- R1 (gitSource.ts still-not-found): split into STILL_NOT_FOUND_TOKEN_MESSAGE (a token was tried) and STILL_NOT_FOUND_MESSAGE (a sign-in ran); both name the address and the access. ipc `needsLoginOf` picks by the access mode the renderer sent. Tests: worldGitSourceExec.test.ts (every run mode, and the update with a token), worldIpcSources.test.ts (clone machine vs token, update machine vs token), each with a text assertion on the words.
- R2 (e2e/lumopolis-private-repos.spec.ts):
  - The Tab test records the token dialog's Tab order in the page (enabled, shown controls with tabIndex >= 0, document order), asserts there is more than one, then presses Tab `count` times expecting index (i % count) — the last step proves last → first — and Shift+Tab `count` times expecting (count - i) — the first step proves first → last. Every step also checks the focus is in the token dialog.
  - The grey check: a MutationObserver sees Use this token go disabled, then looks every frame (up to 3 s) until `document.activeElement` is no longer that button, and records where it went: 'token dialog' only if it is the dialog container or an enabled control inside it; 'grey control in the token dialog', the outside element's testid/tag, or 'still on the grey button' otherwise. The test polls for 'token dialog'.
  - Proof it fails without holdFocus, by local unit-test mutation plus a reasoned trace (a local e2e build is not possible on this laptop). Mutation: `holdFocus(...)` replaced with `void holdFocus` in RepoAccessDialog.tsx and CloneDialog.tsx; `-t grey` in WorldHome.test.tsx then fails 2 tests ("Use this token turning grey … keeps the focus in the token dialog…" and "Clone, or Enter in the address, turning grey keeps the focus in the clone dialog"); both files restored, `git diff` empty. Trace for the e2e: without holdFocus the focus stays on the grey button until Chromium's focus fixup at its next rendering update moves it to <body>, so the check records 'BODY' (or 'still on the grey button' if it never moves) and the poll for 'token dialog' fails after 30 s.
- R3 (WorldHome.tsx): the per-pane ticket is taken only on a commit — CloneDialog `onStart` (Clone pressed, after its canClone guard; every clone, sign-in or token try), DesignStart `onStart` (Design it pressed, after its guard), and a folder returned by the picker. Opening a dialog or the picker no longer takes one. A map that finishes while a dialog or the picker is up waits (`openWhenFree`) instead of pulling the person out of their choice (the round-0 F-R4 WorldView tests): a commit lapses it; Cancel, a cancelled pick, a failed pick or a picker that throws opens it then, if the pane has not moved. Tests (WorldHome.test.tsx): slow map + clone and design opened and cancelled → map opens; slow map + picker cancelled → map opens; slow map + folder chosen / Clone pressed / Design it pressed → only that opens; map waiting on the clone dialog, Cancel → map opens, the typed address kept until then; map waiting on the design dialog, Design it → only the design; map waiting, pane moved meanwhile → nothing; map waiting on the picker, cancel or failure → map opens; picker throws → map opens and UI_FAILED shows.
- R4 (ipc.ts world:update-source): a background update (no access sent) that comes back stillNotFound returns `needsLogin { notFound: true, message: REPO_GONE_MESSAGE }`. useOpenWorld carries `notFound`; SignInNeededNotice shows the message (+ "You're seeing the saved copy.") with Sign in and Use a token as links. A Sign in from that notice that still finds nothing keeps the notice's own words and link styles, and shows the R1 sign-in words in its alert line. Tests: worldIpcSources.test.ts, WorldViewSources.test.tsx (two new), useOpenWorldUpdate.test.tsx (shape gains notFound: false).

Rulings:
- Ruling: a folder returned by the picker is the commit, so it opens unconditionally — the person just chose it, nothing is newer — cost if wrong: a terminal-follow move made during the picker is overridden by the folder (the person's own latest act).
- Ruling: "a design created" is taken as Design it pressed, matching Clone pressed — the person commits when they press it, not when the draft returns — cost if wrong: a map that finishes during drafting stays lapsed, so only the design opens.
- Ruling: a map that finishes while a dialog or the picker is up waits for the choice rather than opening over it — the round-0 F-R4 tests require that a dialog in use is never taken away, and R3 requires the map to open after a cancel — cost if wrong: the map opens a moment later (on Cancel) instead of at once.
- Ruling: each clone, sign-in or token try counts as a commit — each is the person pressing to go — cost if wrong: none known; the earlier pending open was already superseded by the first try.
- Ruling: on a retry the not-found notice keeps its first words and link styles, and the new words go in its alert line — the notice says what is true of the saved copy, the alert what the retry found — cost if wrong: two sentences show at once after a failed retry.
- Ruling: Use a token is a link on the not-found notice too, like Sign in — both are possible but secondary remedies — cost if wrong: a token user sees a quieter control.

Checks:
- Coverage 100/100/100/100 (1944/1944 statements, 1346/1346 branches) on every changed source file: gitSource, ipc, CloneDialog, DesignStart, SignInNeededNotice, WorldHome, WorldView, useOpenWorld.
- World unit suites (tests/electron/world*, tests/renderer/world, useFocusTrap, LumopolisSettings): 109 files, 3196 passed, 7 skipped, no timeouts this run.
- typecheck:web, typecheck:test, typecheck:node clean; eslint 0 errors, the 2 react-refresh warnings in WorldHome.tsx are present at HEAD. Standalone tsc of the e2e spec clean.

Soak (ref 1e9d4bb2, copies [1, 2], specs lumopolis-private-repos + lumopolis-sources):

| OS | Run | Result |
|---|---|---|
| ubuntu-24.04 | 45680184605 | success, attempt 1: both copies 4 (private-repos) + 5 (sources) passed, 0 skipped, 0 failed, 0 flaky, 0 retries |
| windows-latest | 45680189554 | success, attempt 1: both copies 4 + 5 passed, 0 skipped, 0 failed, 0 flaky, 0 retries |
| macos-latest | 45680194265 | success, attempt 1: both copies 4 + 5 passed, 0 skipped, 0 failed, 0 flaky, 0 retries |

Shards 3 and 4 of each copy ran no tests: the two specs hold 9 tests, which Playwright's 4-way shard puts in shards 1 and 2. The CI-only token test (with the R2 grey check) and the R2 Tab-wrap test ran and passed in every copy on all three OSes.
