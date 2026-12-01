# WP4b report: Cancel, missing sources, empty folders, slow CI

Branch `batch/wp4b`, from origin/main c58811a8. Round-0 sha f60d0c66eca907076230a7cd0aa995833a06fe9e. Fix round 1 sha d8fa605df509ab4da77c5d9bf29a30c3905665d2. Final sha after fix round 2: **4fc14744cb31aaba2c396d4285cb2d39d0d693d6**.

Commits:
- 441dd4ab F-R5
- f2bd2471 F-R6 part 1
- 0b760cb5 F-R6 part 2, plus the F-R7 notice
- a109f21b F-R7
- 2eefd09c F-R6 part 3
- 3cd96ea8 N1 and N2
- 3aa7502e F-R9
- 21d89a99 #26
- f60d0c66 coverage backfill (test only): a git closed with no exit code

Every item was done test-first. The red-before lines below come from the run log I kept while working (`red.log` in the session scratchpad); each was recorded before the fix existed.

## Items

### F-R5: a stopped clone says so

**Fix.** Pressing Cancel during a clone does the following:
- It asks main to stop the clone. Esc does the same, and so does the token dialog's Cancel while its token is being tried.
- It says "Stopping the clone…" and keeps Clone and the fields grey until the stopped run answers.
- The answer then reads in plain words, whatever main said.
- A clone that had already finished is kept and listed, and is never opened.
- A second Cancel closes the dialog.
- Closing the dialog under a running clone stops it.

Main maps the host's Cancelled sentinel to `CLONE_STOPPED_MESSAGE` and `UPDATE_STOPPED_MESSAGE`. It also gains `world:update-cancel {key}`.

**Where.**
- `src/renderer/src/components/World/CloneDialog.tsx:31-35, 94`
- `src/main/world/ipc.ts:507, 535, 611`
- `src/shared/world/repoAccess.ts:59-61`
- `src/preload/index.ts`

**Tests.**
- `tests/renderer/world/WorldHome.test.tsx:391-461`: the Cancel, stopping, stopped, kept and close cases.
- `tests/electron/worldIpcSources.test.ts`: the "stopped updates (WP4b F-R5, F-R6)" describe.
- `tests/electron/preload.test.ts`: the bridge.

**Red before.**
- worldIpcSources: 4 failed of 49.
- preload: "world source bridge methods invoke the Lumopolis home channels" failed.

### F-R6: a real Cancel, in three parts

**Part 1: Cancel and timeout end git's whole process tree.** A sign-in's login helper is a child of git, and it outlived git when only git was killed.
- POSIX: git leads its own process group, and the whole group is signalled.
- Windows: `taskkill /T /F`, tried once more while git is still running.
- Where: `src/main/world/gitSource.ts:233-248`.
- Test: `tests/electron/worldGitTree.process.test.ts:89, 103`. These are real processes: a node stand-in for git starts its own child, and liveness is checked with `process.kill(pid, 0)` on the pids it reports. No process listing is used.
- Red before: 2 failed, "helper alive after Cancel and after timeout".

**Part 2: Sign in, token and Try again on a saved repository can be stopped.**
- While a try runs, Stop takes Dismiss's place, and takes the focus only if the pressed button had it.
- Stop asks main once, and the notice then says `UPDATE_STOPPED_MESSAGE`.
- Closing the token dialog, or Esc in it, stops the try. Leaving the world stops it too.
- A background update that fails now says main's words over the saved copy, with Try again.
- A token entry says `TOKEN_ONLY_MESSAGE` and offers Update with a token.
- Where: `SignInNeededNotice.tsx:33, 82`, `useOpenWorld.ts:201, 226`, `WorldView.tsx`.
- Tests: `tests/renderer/world/useOpenWorldUpdate.test.tsx` (the "Stop while a sign-in or token try runs" describe) and `WorldViewSources.test.tsx`.
- Red before: useOpenWorldUpdate had 8 failed of 34, and WorldViewSources had 5 failed of 51.

**Part 3: Stop mapping.** While a project is mapped for the first time, the empty state offers Stop mapping. It calls `world:compile-cancel` and goes back to the home.
- The host stops the snapshot's reads and every compile of that project asked for before the stop, whether waiting or running.
- After the stop, no file is read, no world or stage cache is saved, and the first map drawn from the listing goes. The run answers `COMPILE_STOPPED_MESSAGE` at once.
- A compile asked for after the stop runs as usual, and another project's mapping is untouched.
- Where:
  - `src/main/world/worldHost.ts:1161` (cancelCompile) and `stoppable` at 477.
  - `src/main/world/worldClient.ts:699`.
  - `src/main/world/ipc.ts:4`.
  - `WorldEmptyState.tsx:47` and `WorldView.tsx:923`.
- Tests:
  - `tests/electron/worldCompileCancel.test.ts` (9 tests).
  - `worldClient.test.ts` (the cancelCompile describe, 5 tests).
  - `worldIpc.test.ts`.
  - `WorldParts.test.tsx`, "mapping offers Stop mapping…".
  - `WorldView.test.tsx`, "Stop mapping stops the compile…".
- Red before:
  - worldCompileCancel: 6 failed of 7.
  - worldClient: 5 failed ("cancelCompile is not a function").
  - worldIpc: 2 failed.
  - WorldParts: 1 failed.
  - WorldView: 1 failed.

### F-R7: a missing recent world says what Lumopolis can't find

**Fix.**
- A cloned repository whose saved copy is gone gets `MISSING_REPO_NOTE`, with Clone again and Remove. Clone again fills the clone dialog with its address and branch, and the clone lands on the same entry.
- A missing folder or project gets `MISSING_FOLDER_NOTE`, with Remove.
- A missing design gets `MISSING_DESIGN_NOTE`, with Remove.

**Where.**
- `src/renderer/src/components/World/worldTargets.ts:14-17`
- `WorldHome.tsx:66, 254`
- `CloneDialog.tsx:20`

**Tests.** `tests/renderer/world/WorldHome.test.tsx:136` and `:155`, plus the private-repos e2e (one locator).

**Red before.** The "says what Lumopolis cannot find" and "Clone again … filled in" tests failed before a109f21b. That run is in the session log as "2 failed | 85 passed (87)".

### N1 and N2: one announcement, a token dialog that holds Tab

**Fix.**
- **N1:** a failed token try from the notice is announced once, in the token dialog. While the dialog is up, the notice gets no error and is inert, so it neither speaks nor takes the focus.
- **N2:** the token dialog keeps Tab and Shift+Tab within its own controls wherever it opens (`stepFocus`, stopped there, and no focus move on unmount).

**Where.** `RepoAccessDialog.tsx:54-60`, `SignInNeededNotice.tsx:30-42` and `WorldView.tsx`.

**Tests.**
- `tests/renderer/world/WorldViewSources.test.tsx`, "announced once".
- `RepoAccessDialog.test.tsx`, "Tab and Shift+Tab stay".
- `e2e/lumopolis-private-repos.spec.ts` walks the Tab cycle from the notice.

**Red before.** N1 announced twice (expected 1, got 2). In N2 the focus stayed on the input.

### F-R9: a folder with nothing to map says why

**Fix.** `snapshotFromFiles` marks a snapshot with no file to map with one of three reasons:
- `empty`: no file at all, not counting dot-names and files the folder's .gitignore leaves out.
- `unsupported`: files, but none in a language Lumopolis maps.
- `unreadable`: the folder is gone, is a file, cannot be opened, or every file it listed read as absent.

`whyNoFiles` runs only when nothing maps, so a folder that maps pays nothing for it.

Main shows the folder words through the shared `noFilesMessage` (`src/main/index.ts:2883`). The pane shows those words alone. It offers Try again only for an unreadable folder, plus Choose another folder (the home opens the picker as it mounts) and Back to Home.

**Where.**
- `src/main/world/fileSnapshot.ts:163, 184, 313-328`
- `src/shared/world/types.ts:143-146`
- `src/main/codeGraph.ts` (`noFiles?`)
- `WorldEmptyState.tsx:62-64`
- `WorldView.tsx:929`
- `WorldHome.tsx:34`

**Tests.**
- `tests/electron/worldNoFiles.test.ts` (11 tests).
- `WorldParts.test.tsx`, the folder describe (6 tests).
- `WorldView.test.tsx` (2 tests).
- `mainIpcMemory.test.ts:4358`.
- e2e `lumopolis-sources.spec.ts`, test 5 (an empty folder and a notes-only folder).

**Red before.**
- worldNoFiles: 8 failed ("whyNoFiles is not a function"), then the .gitignore case on its own ("expected 'unsupported' to be 'empty'").
- WorldParts: 3 failed, then 1 ("opening and mapping offer no Try again…").
- WorldView: 2 failed.

### #26: a hanging gh no longer holds "Mapping… 55%" for up to 20 s

**Fix.** A compile now waits `CI_ASK_MS` (1.5 s) for main's CI results. After that it draws the map without them: they count as not known, so each building keeps what it showed or reads as not yet checked.
- The ask itself keeps going. Compiles that run meanwhile share it.
- Its answer is kept per project and commit for `CI_MEMO_MS` (10 min, the same time main keeps its own).
- When the answer comes after a compile stopped waiting, `ciLanded` compiles the stored world again in the project's queue, from what it was compiled from, with `changed: []` and no file re-read. Only the status stage changes, and the result is saved and pushed as `updated`.
- Nothing is compiled in these cases: no answer at all, a world never saved or since removed, or a world compiled meanwhile for another commit. An ask for an older commit that was replaced is dropped.
- A late compile that fails is logged, and the stored world stays as it was.
- Transcript runs keep their existing wait.

**Where.** `src/main/world/worldHost.ts`:
- 204-207: the constants.
- 779: `askCi`, with the budget, the shared ask and the memo.
- 943: `ciLanded`.
- `depsFor` now takes the head.

**Test.** `tests/electron/worldCiLate.test.ts` (12 tests). The last one uses the real compiler on a real folder: the map is first drawn with the building `built`, then turns `verified`, with a claim from `src/a.test.ts`, when the late passing CI run arrives. The building ids and positions are unchanged.

**Red before.**
- 7 failed of 10: CI_ASK_MS was undefined, and the late, kept and shared cases each held for the full 30 s timeout.
- The 3 tests that passed before the fix only check behaviour that already held: an answer within the budget, the memo's expiry, and no answer.

## Coverage

- **#26:** `worldHost.ts` is at 100% lines, branches, functions and statements, across all six suites that load it (worldAnnotations, worldCiLate, worldClient, worldCompileCancel, worldFirstMap and worldHost, 273 tests).
- **Earlier items:** coverage was 100% on each changed file when its item was committed. That covers fileSnapshot, types, WorldEmptyState, WorldHome, WorldView, worldClient, ipc, gitSource, CloneDialog, SignInNeededNotice, RepoAccessDialog, useOpenWorld and worldTargets.
- **Final runs, at f60d0c66:**
  - Renderer: all 8 changed World files (CloneDialog, RepoAccessDialog, SignInNeededNotice, WorldEmptyState, WorldHome, WorldView, useOpenWorld, worldTargets) are at 100% statements, branches, functions and lines over `tests/renderer/world` (1429 passed).
  - Main and shared: fileSnapshot, gitSource, ipc, worldClient, worldHost and types are at 100% over `tests/electron/world*` plus preload (1967 passed, 7 skipped).
  - The one gap found was `gitSource.ts:280`, the `code ?? 1` branch (a git closed with no exit code). The line is older than WP4b, and none of the world tests covered it. f60d0c66 adds the case to `worldGitSourceExec.test.ts`, so the world directory's 100% branch gate holds. The run without the new test reads 99.58% (239/240).
  - The rest of the gaps in that run are older than WP4b and covered by suites outside it: `repoAccess.ts:47-54` (normalizeToken, covered in `tests/shared/world/repoAccess.test.ts`) and `src/preload/index.ts` branches (covered by the other preload suites). git blame puts none of these lines in a WP4b commit.
- **Global gates:** 97/96/95/96. Nothing was lowered.

**Full suites.**
- `tests/electron/world*` plus `testStatus`: 1966 passed. One run had a single failure in the unchanged `worldTechStack.test.ts`, "reads a huge file … in linear time": a timing test running under the load of the whole suite. It passed 10/10 when run alone. See the concerns.
- Typechecks (node, web and test) are clean. eslint has 0 errors.

## Rulings

Each ruling is written as: what — why — cost if wrong.

**F-R5 and F-R6**
- The clone dialog stays grey until the stopped run answers — a new clone could otherwise join the run being stopped — the person waits for the stopped answer, which is bounded by the kill.
- A clone that finished before the stop is kept and listed, not opened — the person asked to stop, so nothing opens under them, and the work is not thrown away — one more Recents entry, which they can Remove.
- Leaving a world stops its sign-in try — a try nobody watches should not hold a login helper — a person who comes back starts the try again.
- A token entry shows "Update with a token" on every open, and it can be dismissed — a token is never stored, so the entry can only be updated with one — one dismissible notice per open.
- UPDATE_STOPPED no longer repeats "saved copy" — the notice already says it — none.
- A background update stopped elsewhere is not reported — the person who stopped it already knows — none.
- Stop replaces Dismiss while a try runs, and takes the focus only if the pressed button had it — the focus is never moved from somewhere else — a keyboard user may need one Tab to reach Stop.
- Closing the token dialog mid-try stops that try — closing is the person's no — none.
- A missing entry gets Remove only; a git entry also gets Clone again, which lands on the same entry — a folder or design cannot be re-made from what is stored, but a repository can — none.
- Stop mapping returns to the home, and the folder stays in Recents — the person may come back to it — one entry they can Remove.
- There is no Stop on the provisional first map — it is already usable — the CPU keeps working until the compile ends.
- A background refresh in flight is stopped too, and gets the refreshFailed backoff — no stopped run is retried at once — the next refresh comes a little later.
- A stop the host can't take still counts on the client side — the person's Stop must hold — a host run may finish and is dropped.

**F-R9**
- The folder stays in Recents — the words say "yet": people often open a new folder before they write code, the entry reopens it, and missing entries already get Remove — one dead entry they remove by hand.
- Try again is offered only for an unreadable folder — a drive can come back, while an empty folder needs files, not a retry — a person who has just added files presses Choose another folder or reopens from Recents.
- The folder words replace "could not map" — the reason is not said twice — none.
- Choose another folder and Back to Home appear only for folder failures — other failures keep their own actions — none.
- The reason is turned into words in main, through the shared `noFilesMessage`, not in ipc.ts — one source for the words — none.
- Choose another folder goes to the home, and the home opens the picker — a pick, refusal or cancel belongs to the home (its ticket and its choosing logic) — the picker opens over the home, not over the error.
- Dot-names and .gitignored files don't count as "files here" — `.gitignore` alone is not a project — a folder of only ignored source reads as empty.
- The probe runs only when nothing maps — normal folders pay nothing for it — none.
- All the file I/O is in the worldHost utilityProcess, not main — main never walks folders (the endpointActivityGuard and mainThreadScan gates) — none.

**#26**
- The CI budget is 1.5 s — the map is never held for the network, and a warm `gh` (main caches per root and HEAD) answers well inside it — a cold `gh` that takes 1.5 to 20 s costs one extra cheap status-only compile and an `updated` push.
- The memo is kept per project and commit, for 10 min — it matches main's CI_CACHE_MS, and a new commit asks again — CI results up to 10 min old on an unchanged commit, which main already accepts.
- The late answer recompiles from the stored world with `changed: []` and labels from the label cache only — only the status stage can change, and no model is asked — a world edited between the answer and the queue slot is covered, because the watcher's own compile is queued too.
- No answer at all is not kept — the next compile asks again, as the transcript path does — none.
- A late answer for a replaced commit's ask is dropped — it describes an old commit — none.

## Copy table (PENDING SIGN-OFF, all new WP4b wording)

| Key | Where | Words |
|---|---|---|
| STOPPING_MESSAGE | CloneDialog.tsx:31 | Stopping the clone… |
| CLONE_STOPPED_MESSAGE | repoAccess.ts:59 | Lumopolis stopped the clone before it finished. |
| TOKEN_STOPPED_MESSAGE | CloneDialog.tsx:33 | Lumopolis stopped trying that token. |
| CLONE_KEPT_MESSAGE | CloneDialog.tsx:35 | The clone finished before Lumopolis could stop it, so the repository is in your recent worlds. |
| UPDATE_STOPPED_MESSAGE | repoAccess.ts:61 | Lumopolis stopped updating this repository. |
| TOKEN_ONLY_MESSAGE | SignInNeededNotice.tsx:33 | Lumopolis updates this repository only with a token you give it. You're seeing the saved copy. |
| notice buttons | SignInNeededNotice.tsx | Stop / Stopping… / Try again / Dismiss / Update with a token |
| MISSING_REPO_NOTE | worldTargets.ts:15 | Lumopolis can't find its saved copy of this repository. |
| MISSING_FOLDER_NOTE | worldTargets.ts:16 | Lumopolis can't find this folder. It may have been moved or deleted. |
| MISSING_DESIGN_NOTE | worldTargets.ts:17 | Lumopolis can't find this design's saved file. |
| Recents buttons | WorldHome.tsx:254 | Clone again (aria "Clone {title} again") / Remove |
| COMPILE_STOPPED_MESSAGE | types.ts:138 | Lumopolis stopped mapping this project. |
| empty-state button | WorldEmptyState.tsx:47 | Stop mapping |
| FOLDER_EMPTY_MESSAGE | types.ts:144 | This folder has no files Lumopolis can map yet. |
| FOLDER_UNSUPPORTED_MESSAGE | types.ts:145 | Lumopolis found files here, but none in a language it maps yet. |
| FOLDER_UNREADABLE_MESSAGE | types.ts:146 | Lumopolis can't read this folder. Check that it still exists and that you can open it. |
| empty-state buttons | WorldEmptyState.tsx:62-64 | Choose another folder / Back to Home / Try again |

#26 adds no wording.

## Concerns

1. **A fake was changed to match the real ChildProcess.** In F-R6 part 1 (made visible in part 3, 2eefd09c), a test fake in `worldGitSourceExec.test.ts` (FakeChild) now reports `exitCode` and `signalCode` as a real ChildProcess does. The new kill code ends git itself only while it is still running, and the old fake looked as if it was always running.
2. **Local Playwright e2e can't build on this laptop.** electron-vite fails to load the fontawesome css through the node_modules junction. All e2e proof comes from the CI soak only.
3. **A timing test in a file WP4b didn't touch failed once.** `worldTechStack.test.ts` "linear time" failed once under the load of the whole world suite and passed when run alone. It is not caused by WP4b, but under the zero-flake bar it is worth watching on CI.
4. **The late-CI recompile is off the bar.** It runs a status-only recompile on a world already open in the pane, so the pane reloads it on `updated`, the same way it does for a watcher recompile. The reload keeps ids and positions (tested), but nothing marks it as a CI update.
5. **The first soak dispatch failed in checkout.** It was given short shas, and actions/checkout fetches the ref as a branch name, so it failed. I redispatched with the full sha.
6. **f60d0c66 is test only.** It changes no e2e spec and no app code. Its soak was run anyway, so the soak below is on the final sha.

## Soak (copies [1, 2])

Specs: `e2e/lumopolis-sources.spec.ts` and `e2e/lumopolis-private-repos.spec.ts`. These are the only e2e specs changed against c58811a8.

Every job's log shows 5 passed for one spec and 6 for the other, with 0 failed, 0 flaky and no retries.

| sha | OS | Run | Result |
|---|---|---|---|
| 21d89a99 | ubuntu-24.04 | 45706987052 | success |
| 21d89a99 | windows-latest | 45706992218 | success |
| 21d89a99 | macos-latest | 45706998066 | success |
| f60d0c66 (final) | ubuntu-24.04 | 45708381247 | success |
| f60d0c66 (final) | windows-latest | 45708385563 | success |
| f60d0c66 (final) | macos-latest | 45708391639 | success |

## Fix round 1

This round answers wp4b-review.md (NEEDS FIXES: 0 Critical, 2 Important, 7 Minor). It is one commit, **d8fa605df509ab4da77c5d9bf29a30c3905665d2** (d8fa605d), on top of f60d0c66. Every item was done test-first, and the red-before lines are in `red.log` in the session scratchpad. A mutation proof means I deleted or bent the guard, saw the named test go red, and then restored the file.

### I1 (F-R9): a folder whose files are all empty is empty, not unreadable

- **The fix.** `snapshotFromFiles` in `fileSnapshot.ts` now records whether any file was read (`readAny`). When there are files to map but none holds anything to map:
  - it is `'empty'` if at least one of them was read;
  - it is `'unreadable'` only if none could be read.
- **What the person sees.** An empty project gets the spec's empty-project path: "This folder has no files Lumopolis can map yet.", with Choose another folder and Back to Home, and no Try again.
- **Tests** (worldNoFiles.test.ts, real disk):
  - "a new project whose only source file is empty (touch main.py) is empty, not unreadable";
  - "files to map that were read but hold nothing, beside ones that could not be read, are empty".
- **Red before:** both tests, `expected 'unreadable' to be 'empty'`.

### I2 (#26): CI results are keyed by the commit they describe

- **main.** `worldRuns.ciRuns(root)` now returns `CiAnswer { head, runs, age }` or `null`:
  - `head` is the commit main judged, or null when CI is not read at all (the setting is off, or there is no gh);
  - `age` is how old main's cached answer is.
- **The client.** worldClient posts `runs-result` with `head` and `age`.
- **The host** (`ciOf`, `askCi`, `ciLanded` in worldHost.ts):
  - uses an answer only when `head` is the commit of the map being built;
  - keeps it under that commit for what is left of main's 10 minutes (`at = now - age`);
  - drops a late answer for any other commit: it neither recompiles nor is kept under the map's commit.
- **Tests:**
  - worldCiLate.test.ts: "HEAD switched while the map was built, then back within 10 minutes: the map never shows the other commit's status", "an answer that judged another commit (HEAD moved while main looked) is not used, kept or compiled in", "a late answer for another commit compiles nothing and is not kept", and "the host keeps an answer only for what is left of main's 10 minutes";
  - gitSafetyHarness.test.ts: the real-repo CI lookup must name HEAD.
- **Mutation:** with the head check removed, 5 tests go red.

### M1: gh failures are no answer, and none of them is kept

- `ciRuns` returns `null` (no answer, not cached) for each of these:
  - gh that cannot start (spawn), is offline, is not signed in, is rate-limited, or is killed at its timeout;
  - output gh printed that is not a list;
  - a failing diff-tree;
  - an unreadable HEAD, branch or remote list.
- Only a gh call that succeeds and lists zero runs of HEAD is "no CI" (`runs: []`), and only that is kept.
- **Tests** (worldRuns.test.ts):
  - "every way gh can fail is no answer, never "no CI", and none is kept" checks each class by name, calls twice and expects two gh calls, then shows gh coming back is asked again;
  - "only a gh that answered with zero runs of HEAD is "no CI", and that is kept";
  - "a kept answer says how old it is, and names the commit it judged".
- **Red before:** 16 of the worldRuns tests went red against the old worldRuns.ts.

### M2: the linked Build it line is tested

- The test "… Build it …" in mainIpcMemory.test.ts now does what its title promises:
  - a folder or a git clone linked to a design (`linkedDesign`) whose folder is empty gets an empty snapshot with no `noFiles` and no failure;
  - an unlinked one, or a design, still fails with the folder words.
- The test reads the real source registry through a spy (`createSourceRegistry` is wrapped, not replaced).
- **Mutation:** with index.ts set to keep `noFiles` for linked entries, the test goes red.

### M3: both late-answer guards are pinned

- Two new tests in worldHost.test.ts, "each guard on a late answer holds on its own":
  - "an old ask that lands leaves the newer ask open" pins the `ciAsking` guard (worldHost.ts:790 in the review);
  - "a late answer for a commit the world has left compiles nothing" pins the `ciLanded` commit guard (:947).
- **Mutation:** deleting either guard turns its test red (1 red each).

### M4: the failed-update words, and no repeated "Try again."

- A failed update now reads main's words, minus a closing " Try again.", plus " You're seeing the saved copy." (`lessTryAgain` in SignInNeededNotice.tsx; the alert line of a failed Try again gets the same treatment).
  - The Try again button carries the action.
  - Words that say when or how to try again ("Try again in a moment.", "then try again.") stay.
- A failure reading the source registry on update now says UPDATE_FAILED ("Lumopolis couldn't update that repository.") instead of SOURCES_FAILED, because the notice is about the repository (ipc.ts, worldIpcSources.test.ts).
- The audit of every combination of notice words and buttons is in the copy table below.
- **Test:** "a failed update never says "Try again." beside the Try again button; words that say when or how to try again stay" (WorldViewSources.test.tsx). It covers UPDATE_FAILED, UNREACHABLE, the save failure, and a rejected bridge call.

### M5: progress words, and focus that never falls to the page

- **Progress words.** While a try runs, the notice says what it is doing (`data-testid="world-sign-in-progress"`):
  - Sign in: "Signing in with this computer's login… If a sign-in window opens, finish there." (SIGNING_IN_MESSAGE, reused from the clone dialog; corrected in fix round 2, N3);
  - Try again: "Updating this repository…" (UPDATING_MESSAGE);
  - a token try: nothing, because its dialog is over the notice.
- `useOpenWorld` now says which try runs (`repoTry: 'machine' | 'token' | 'again'`).
- **Focus.** When Stop is pressed it greys to Stopping…, and the notice itself (`tabIndex -1`, held with `holdFocus`) takes the focus until the stop answers. Then the first choice gets it.
  - A stop pressed while the focus is elsewhere leaves it there.
- **Tests** (WorldViewSources.test.tsx):
  - "while a Sign in runs the notice says it is signing in; Try again says it is updating; a token try leaves the words to its dialog";
  - "Try again on a failed update says it is updating until the update answers";
  - "pressing Stop keeps the focus in the notice until the stop answers, then gives it to the first choice", covering both the focus moved to Stop and the person tabbing to it;
  - "a stop pressed while the focus is elsewhere leaves it there".
- **Red before:** the M4 and M5 tests, 5 red.

### M6: a late CI reload is a status-only update

- **worldHost.** The late-CI recompile (`ciLanded`) pushes `updated { statusOnly: true }`. Every other compile pushes `updated` as before.
- **Plumbing.** worldClient passes the flag on only when it is exactly `true`, and `WorldUpdatedEvent` carries it.
- **The pane** (WorldView.tsx):
  - it loads a status-only world with `{ animateFrom, statusOnly: true }`;
  - it does not hold it behind a running answer or tour, because it stops nothing;
  - if an ordinary world is already held, the status-only one, being newer, takes its place and loads as an ordinary world when the answer ends.
- **The viewer** (`createWorldViewer.load`). With `statusOnly`, and only when `sameParts(old, new)` (shared/world/diff.ts: the same project, layout, districts, buildings, members, floors, edges and externals), it restyles in place:
  - `doc` is swapped, the scene is redrawn, and the selection's card is drawn again;
  - it does not call cancelActions, stopChanges, the diff, the pulse or the toast;
  - it keeps the camera, the selection, the tour, the open building, the fog and the proposal.
  - A world whose parts did change is an ordinary load.
- **Tests:**
  - createWorldViewer.test.ts, "load with statusOnly": a tour goes on (caption, highlight and next stop; no stopFlight, stopPulses, stopChanges, keepGhosts, animateChanges, overview or setSelected; no toast; one draw with b2 now amber); the selection and its card stay; changed parts become an ordinary load ("+1 part, 1 changed"); another project, or no world, is an ordinary load; 2D redraws its list with no toast;
  - worldDiff.test.ts: `sameParts`;
  - worldCiLate.test.ts: the late push carries `statusOnly: true`;
  - worldClient.test.ts: the flag is passed on, and a non-true value is dropped;
  - WorldView.test.tsx and WorldViewAsk.test.tsx: the pane side.
- **Red before:** 8 tests.
- **Mutation:** making a held status-only world load at once turns the WorldViewAsk test red, and dropping the card redraw turns the selection test red.

This resolves round-0 Concern 4: the late-CI recompile is now marked as such.

### M7: no Stop on the provisional first map

This is accepted as deliberate for 2.0. See the ruling below.

### Fix round 1 rulings

Each ruling is written as: what — why — cost if wrong.

- **No Stop on the provisional first map in 2.0.** It is already a usable map, and Home works; the host keeps reading until the compile ends (WorldView.tsx, the provisional branch). — Cost if wrong: a person who opened a huge folder by mistake waits out the full map, or goes Home while the CPU keeps working.
- **The #26 memo, corrected.** An answer is kept under the commit main judged, never under the map's commit, for what is left of main's 10 minutes (`at = now - age`), so it is never more than 10 min old. This replaces the round-0 line "kept per project and commit, for 10 min". — Why: an answer must describe the commit it is shown on (I2). — Cost if wrong: one more gh ask after a commit switch.
- **SOURCES_FAILED becomes UPDATE_FAILED on update-source.** The notice is about the repository, not the list of worlds. — Cost if wrong: none; the words are still true.
- **A token try shows no progress in the notice.** The token dialog is up over it and says its own words. — Cost if wrong: a person who moves the dialog sees no words in the notice.
- **"Try again in a moment." and "then try again." are kept.** They say when or how to try again, which the button does not. — Cost if wrong: a slight overlap with the button.
- **TOO_BIG says "cloning" on an update too.** It is main's existing wording, shared with the clone path. It is flagged for sign-off rather than split. — Cost if wrong: one wrong verb in a rare notice.
- **The statusOnly branch is in createWorldViewer.load, a file WP-LOOK also edits.** The fix must skip cancelActions, which only load can do. It is additive: an early-return branch at the top of load, plus one option in WorldLoadOptions. — Cost if wrong: a small rebase conflict with WP-LOOK.
- **The viewer checks sameParts itself and does not trust the flag.** A watcher recompile could land between the CI answer and the pane's fetch, and it must still pulse and toast. — Cost if wrong: a JSON compare per status-only load.

### Fix round 1 copy table (PENDING SIGN-OFF)

| Key | Where | Words |
|---|---|---|
| failed-update words | SignInNeededNotice.tsx `lessTryAgain` | {main's words, minus a closing " Try again."} You're seeing the saved copy. |
| UPDATING_MESSAGE | SignInNeededNotice.tsx | Updating this repository… |
| SIGNING_IN_MESSAGE (reused) | CloneDialog.tsx, now also in the notice | Signing in with this computer's login… If a sign-in window opens, finish there. |
| UPDATE_FAILED on a registry failure | ipc.ts update-source | Lumopolis couldn't update that repository. You're seeing the saved copy. |

**Audit of notice words and buttons** (SignInNeededNotice.tsx). The words line, the progress line and the alert line sit above the buttons. While a try runs, the choices grey and Stop takes Dismiss's place; while a stop is under way, Stop reads Stopping… (greyed) and the notice holds the focus. With this round, no line says "Try again." beside a Try again button.

| Notice | Words | Progress while busy | Alert line (last try) | Buttons |
|---|---|---|---|---|
| sign-in needed | This repository needs you to sign in before Lumopolis can update it. You're seeing the saved copy. | Signing in with this computer's login… If a sign-in window opens, finish there. (Sign in); none (token try: the dialog speaks) | main's words for what the try met, as they are: no Try again button sits beside them, so "Try again." there means press Sign in or Use a token again | Sign in to {host} (only with a login helper) / Use a token / Dismiss or Stop |
| not found | {main's not-found words} You're seeing the saved copy. | as above | as above | the same, Sign in and Use a token drawn as links |
| token only | TOKEN_ONLY_MESSAGE | none (the token dialog speaks) | as above | Update with a token / Dismiss or Stop |
| failed update | main's words less a closing " Try again.", plus " You're seeing the saved copy." (UPDATE_FAILED, REPO_UPDATE_UNREACHABLE: "Lumopolis couldn't update that repository. You're seeing the saved copy."; UNREACHABLE and "Try again in a moment." keep their own words) | Updating this repository… | the failed Try again's words, also less a closing " Try again." (new this round) | Try again / Dismiss or Stop |
| any, after a stop | its words as above | none | Lumopolis stopped updating this repository. | its choices / Dismiss |
| failed Try again that met a sign-in | becomes the sign-in notice | as sign-in | as sign-in | as sign-in |

The new audit row was found while writing this table: a Try again that failed again with UPDATE_FAILED put "Lumopolis couldn't update that repository. Try again." in the alert line beside the Try again button. The fix is test-first: the extended "never says "Try again."" test went red before the fix, covering both a failed answer and a rejected call.

### Fix round 1 checks

- Typechecks: `typecheck:node`, `typecheck:web` and `typecheck:test` are clean.
- eslint on every changed file: 0 errors. There is 1 warning, `prefer-const` at worldClient.test.ts:1669, and it was there before this round (HEAD :1644).
- Unit tests: tests/electron/world*, lumopolisOpen, gitSafetyHarness, mainIpcMemory, tests/shared and tests/renderer/world: 151 files, 4548 passed, 8 skipped, 0 failed. Coverage is 100% statements, branches, functions and lines on every file under src/main/world, src/shared/world, src/renderer/src/components/World and src/renderer/src/world.

### Fix round 1 soak (copies [1, 2])

Specs: `e2e/lumopolis-sources.spec.ts` and `e2e/lumopolis-private-repos.spec.ts`. No e2e spec changed in this round.

Every job's log shows 5 passed for one spec and 6 for the other, in both copies, with 0 failed, 0 flaky and no retries.

| sha | OS | Run | Result |
|---|---|---|---|
| d8fa605d | ubuntu-24.04 | 45719105278 | success |
| d8fa605d | windows-latest | 45719118518 | success |
| d8fa605d | macos-latest | 45719134163 | success |

## Fix round 2

This round answers Re-review 1 in wp4b-review.md (APPROVE: 4 Minor, N1-N4, plus the M5 note). It is one commit, **4fc14744cb31aaba2c396d4285cb2d39d0d693d6**, on top of d8fa605d. Each item was done test-first, and the red-before lines and mutation proofs are in `red.log`.

### N1: the pane skips the hold only for a world whose parts are the ones shown

- **The fix** (WorldView.tsx, the `onWorldUpdated` handler). A push counts as status-only for the pane only when `e.statusOnly === true` and `sameParts(docRef.current, got)` holds for the world it actually fetched.
  - A world whose parts changed between the push and the fetch (a watcher recompile landed) waits behind a running answer as usual.
  - It then loads as an ordinary world, so it pulses and toasts.
- **Test** (WorldViewAsk.test.tsx): "a status-only push whose fetched world has changed parts waits for the answer, and then loads as an ordinary world". The fetched doc moves the layout (`round: 1`).
- **Red before:** the load was called twice, against the expected once. **Mutation:** trusting the flag alone turns it red.

### N2: main holds a failed CI look for 90 s per project

- **The fix** (worldRuns.ts).
  - `CI_FAIL_HOLD_MS = 90_000`.
  - When a look gives no answer (git or gh failed, gh output unparsable, a throw), main records the time under that root.
  - For the next 90 s, `ciRuns` for that root answers `null` at once, starting neither git nor gh.
  - The answer is still "no answer". The host never keeps it, and it is never "no CI".
  - Past 90 s it looks again. A success then is kept for 10 minutes as before.
- **Tests** (worldRuns.test.ts):
  - "every way gh can fail …": for each failure class (spawn, offline, auth, rate limit, timeout, unparsable, diff-tree), the second call 1 ms inside the hold starts no process (git or gh), and the call at 90 s asks gh again. After that, gh coming back is asked only once the hold ends, and its answer is kept (a call 60 s later answers from the cache with `age: 60_000` and no new gh).
  - "a failure is held per project: another repository still asks gh".
- **Red before:** the M1 test, "spawn: expected 8 to be 4" (git and gh started again inside the hold).
- **Mutations:** no hold, red; the hold read or written under one key, red; one hold for every root, red on the per-project test. A fourth mutant, not clearing the hold on success, survived. It is equivalent, because a look that answers is only made once the hold has run out, so I removed that line.

### N3: the words table quotes the real text

The report's M5 bullet, the copy table row and the audit table now give SIGNING_IN_MESSAGE as it is shown: "Signing in with this computer's login… If a sign-in window opens, finish there."

### N4: the negative-age clamp is tested

- **Test** (worldCiLate.test.ts, "the host keeps an answer only for what is left of main's 10 minutes"). An answer with an age of -60 min (main's clock stepped back an hour) is clamped to 0:
  - it is still kept at CI_MEMO_MS - 1;
  - at CI_MEMO_MS it is gone, and the host asks main again.
  - Without the clamp it would be kept for 70 minutes.
- **Mutation:** removing `Math.max(a.age, 0)` turns the test red. It survived in Re-review 1 with -5 ms.

### M5 note: the focused notice has an accessible name

- **The fix.** The notice is `aria-labelledby` its own words line (`useId`), so a screen reader names it by what it says when the focus lands on it during a stop.
  - No new wording is added.
- **Test** (WorldViewSources.test.tsx): "the notice is named by its words, so a screen reader says where the focus went". It checks the attribute, the accessible name, and `getByRole('status', { name })`.
- **Red before:** the words line had no id. **Mutation:** dropping `aria-labelledby` turns it red.

### Fix round 2 rulings

Each ruling is written as: what — why — cost if wrong.

- **A failed CI look is held for 90 s per project, in main.** It keeps a failing gh (signed out, offline or rate-limited) from starting git three times plus `gh run list` (up to GH_TIMEOUT_MS) on every compile, watcher recompiles included, while staying short next to the 10-minute success cache. Any no-answer is held, including a HEAD git cannot read, because each one starts processes again. The hold is keyed by root and not by commit: a commit switch inside the 90 s still answers "no answer", and the host keeps nothing. — Cost if wrong: after gh comes back (signed in again, back online), CI status can show up to 90 s late, and a commit switched to inside the hold shows no CI until a compile after it ends.
- **The notice is named by its words, not a new label.** It avoids a new string for sign-off, and the words are what the person needs to hear. — Cost if wrong: a long accessible name on focus. A short aria-label could replace it at sign-off.
- **The pane checks sameParts itself, as the viewer does.** The flag names the world the host saved, not the one the pane fetched. — Cost if wrong: one JSON compare per status-only push.

### Fix round 2 checks

- eslint (`--report-unused-disable-directives`) on every .ts/.tsx file changed since d8fa605d: no errors, no warnings.
- `npm run typecheck` (node, web and test configs): clean.
- The world coverage run (tests/electron/world*, lumopolisOpen, gitSafetyHarness, mainIpcMemory, tests/shared, tests/renderer/world): 151 files and 4551 tests passed, 8 skipped. Every file under src/main/world, src/shared/world, components/World and renderer/src/world is at 100% statements, branches, functions and lines.
- No e2e spec changed in this round: no e2e drives ciRuns or gh, and the notice's name is proved by the unit test.

### Fix round 2 soak (copies [1, 2])

Specs: `e2e/lumopolis-sources.spec.ts` and `e2e/lumopolis-private-repos.spec.ts`. No e2e spec changed in this round.

Each run soaked sha 4fc14744 with two copies of each spec. Every copy passed: 5 tests in lumopolis-sources and 6 in private-repos. There were no failures, no flaky tests and no retries.

| OS | Run id | Conclusion | Copies |
|---|---|---|---|
| ubuntu-24.04 | 45724330552 | success | 5+5, 6+6 passed |
| windows-latest | 45724344900 | success | 5+5, 6+6 passed |
| macos-latest | 45724356843 | success | 5+5, 6+6 passed |
