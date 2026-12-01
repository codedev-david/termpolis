# WP4b review: Cancel, missing sources, empty folders, slow CI

Reviewed: `git diff c58811a8 origin/batch/wp4b` (9 commits, final f60d0c66), in a worktree at origin/batch/wp4b.
I read the code first and the implementer's report (wp4b-report.md) last.

**Verdict: NEEDS FIXES.** 0 Critical, 2 Important, 7 Minor.

## What I ran (worktree, shell prefix as briefed)

- Changed electron suites: 12 files (worldCiLate, worldCompileCancel, worldNoFiles, worldGitTree.process, worldClient, worldHost, worldIpc, worldIpcSources, preload, worldGitSource, worldGitSourceExec, mainIpcMemory). Result: 1075 passed.
- Changed renderer suites: 6 files. Result: 388 passed.
- `typecheck:node`, `typecheck:web`, `typecheck:test`: all clean. eslint on every changed .ts/.tsx: 0 errors (150 warnings, none of them errors).
- Coverage of changed lines. I mapped the diff's added lines onto a v8 coverage run of the changed suites plus `tests/renderer/world` and `tests/shared/world/repoAccess.test.ts`:
  - Every changed renderer and shared line is covered. `repoAccess.ts:47-54` is covered by `tests/shared/world/repoAccess.test.ts`, and the preload branches are covered by `preload.test.ts`. Both are as the report says.
  - `worldHost.ts:1256/1259` are covered by worldFirstMap, which is outside my run. The report's 100% figure for the host holds.
  - **`index.ts:2883-2885` is not covered** by any suite (M2).
- Mutation spot-checks. Each mutant was applied, its suite run, and the file restored with `git checkout`:
  - **Caught** (the test failed):
    - askCi memoising a null answer.
    - worldClient's first `going()` check removed.
    - CloneDialog's unmount stop removed.
    - fileSnapshot's `'unreadable'` turned into `'unsupported'`.
  - **Survived** (12/12 still passed):
    - the `from.head.head !== commit` guard in ciLanded (`worldHost.ts:947`).
    - the `ciAsking.get(projectKey) !== mine` guard (`worldHost.ts:790`).

  See M3.
- The `worldTechStack.test.ts` "linear time" flake:
  - 5 runs alone: green.
  - 2 full runs of `tests/electron/world*` plus testStatus (1967 passed, 7 skipped): green both times.
  - It is a ratio test (4N against N, and against plain code) in a file and code that WP4b does not touch. The new suites add a few real processes and timers, but nothing that loads the CPU for long.
  - Verdict: it is not caused or made noticeably likelier by WP4b. It is an older timing test worth watching on CI, as the report says.
- The CI soaks at f60d0c66 (45708381247, 45708385563, 45708391639) were already green.
- I did not run Playwright, which can't run on this laptop.

## Important

### I1. A folder whose source files are all empty is reported as one Lumopolis "can't read", and is offered Try again

`src/main/world/fileSnapshot.ts:283-293, 313-318`, `src/main/codeGraphExtract.ts:659`, `src/shared/world/types.ts:146`, `WorldEmptyState.tsx:34`.

**How it happens.**
1. A mapped-language file whose content is `''` is read. `extractFile` returns null for empty content (`if (!rules || !content) return null`), so `found[i]` stays null and the file is dropped.
2. With every candidate dropped, `files` is empty, `candidates.length > 0` holds, and the snapshot gets `noFiles: 'unreadable'`.
3. I checked this with a throwaway test: a temp folder holding only an empty `main.py`, through `snapshotFromFiles` with the real fs read, gave `{ files: [], noFiles: 'unreadable' }`.

**What the person sees.** Someone scaffolds a new project (`touch main.py`, an empty `index.ts`, or a generator that writes empty stubs) and opens it in Lumopolis. They are told "Lumopolis can't read this folder. Check that it still exists and that you can open it." and offered Try again, which can never help. The folder exists and is readable, so the words are false. This is a first-run path, and the right answer is the "yet" message.

**Fix.**
- Track the two ways a candidate can drop out separately:
  - a read that came back null or rejected: really unreadable;
  - a file read fine but with nothing to extract: empty content, or `extractFile` null.
- Give `'unreadable'` only when at least one read failed and none succeeded. A folder whose reads all succeeded but gave nothing should read as `'empty'` (its words say "yet").
- Add a worldNoFiles case: a folder of empty source files is `'empty'`, not `'unreadable'`.

### I2. Late CI results are memoised under the commit the host compiled, but main judges whatever HEAD is checked out when it answers

`src/main/world/worldHost.ts:779-805` (askCi, `ciMemo.set(projectKey, { at, commit, runs })` at :793), `src/main/world/worldClient.ts:298-310` (answerRuns calls `opts.ciRuns(root)` with no commit), `src/main/world/worldRuns.ts:157-176` (ciRuns runs its own `git rev-parse HEAD` at :170).

**How it happens.**
1. The host takes `head` from main before the snapshot (worldClient headOf, then snapshotOf).
2. It asks main for CI only in the status stage, after every file has been read. For a large repository that is many seconds later.
3. Main then reads HEAD itself and answers for that commit. Nothing in the answer says which commit it judged.
4. The host stores the answer as the CI of the commit it compiled, for CI_MEMO_MS (10 min).

**What the person sees.**
1. They open branch `feature` (commit A). While it maps, they run `git checkout main` (commit B) in a terminal.
2. Main's answer is B's CI conclusion, mapped onto the files of B's diff-tree. It is memoised as A's, for 10 minutes.
3. The watcher compiles B correctly.
4. Within 10 minutes they check out `feature` again. A's compile is a memo hit, so A's buildings show B's pass or fail (verified or failing).

The same happens through ciLanded: a late answer recompiles A's stored world with B's results while `compiledFrom` is still A.

Before WP4b, a mismatch like this lasted only until the next compile. The memo now keeps the wrong results and serves them again. The brief asked exactly this: can a newer commit or a project switch make stale CI show on the wrong commit? It can, and the CI badge is evidence people trust.

**Fix.**
- Have main answer the commit it judged, for example `runs-result { runs, files, head }`, with ciRuns returning `{ head, runs }`.
- In askCi, treat an answer whose head is not `commit` as no answer (null): not memoised, no ciLanded.
- Or send the commit in the ask and have main return `[]` (better, null) when HEAD no longer matches.
- Add a worldCiLate case: an answer for another head is neither used nor kept.

## Minor

### M1. Most gh failures are kept as "no CI" (up to ~20 minutes); only no answer at all, or a stop, is never kept

`src/main/world/worldRuns.ts:132, 176`, `worldClient.ts:301-314`, `worldHost.ts:788-794`.

**How it happens.**
- Main turns a failed or timed-out `gh run list` (offline, `GH_TIMEOUT_MS`) into `[]`, and stores it in its own `ci` cache for CI_CACHE_MS. That part is older than WP4b.
- The host now memoises that `[]` for another 10 min, from the time it arrives.
- An answer served from main's cache near its expiry can therefore stand in the host for up to about 20 min. The report's ruling says "up to 10 min old".

**What the person sees.** gh is offline for a moment when they open the project. They get no CI badges for that commit for 10 to 20 minutes after the network is back.

**Fix.**
- Have main tell a failure (null) apart from "no matching run" (`[]`), and cache only the latter.
- Have the host memo store only a non-null answer, which it already does.
- Correct the ruling's "10 min".

### M2. The new linked Build-it line in main's snapshot is untested

`src/main/index.ts:2883-2885`, `tests/electron/mainIpcMemory.test.ts:4358`.

- `delete built.noFiles` and the linked-design branch of the condition have no coverage in any suite.
- The test's title still promises "a Build it folder linked to a design may start empty", but its body tests only the error cases.
- The brief asks for changed code at 100%.

**Fix.** Add the linked case: a source with `linkedDesign`, an empty snapshot carrying `noFiles`, resolved with no `noFiles` on it. Or drop the line if nothing reads `noFiles` after the host. Today nothing in the host or compile reads it.

### M3. Two #26 guards survive their removal

`worldHost.ts:790` and `:947`, `tests/electron/worldCiLate.test.ts:194`.

- The "newer commit" test is covered twice: each guard alone keeps it green, so neither guard is proven.
- Without the `ciAsking.get(projectKey) !== mine` guard, a replaced old-commit ask does two things when it lands:
  - It deletes the newer ask from `ciAsking`, so the next compile of the newer commit asks main again instead of sharing.
  - It overwrites `ciMemo` with the old commit, which drops the newer commit's memo. `ciMemo` holds one entry per project.
- The report lists "An ask for an older commit that was replaced is dropped" as done.

**Fix.** Assert both effects: after the old answer lands, a compile of `h2` shares the open ask or uses its memo, so the number of CI asks does not grow, and `h2`'s memo stands. Keep a separate case for the `compiledFrom` head check.

### M4. The copy table leaves out the new "failed" notice wording

`SignInNeededNotice.tsx:61`.

- The new `reason: 'failed'` shows `${message} You're seeing the saved copy.` over main's words. That is new user-facing wording, and it is not listed as PENDING SIGN-OFF.
- Some of the combinations read badly:
  - `UPDATE_FAILED` gives "Lumopolis couldn't update that repository. Try again. You're seeing the saved copy." There is a "Try again." sentence and then a Try again button.
  - `SOURCES_FAILED` gives "Lumopolis couldn't update its list of worlds. Try again. You're seeing the saved copy." This one is shown about a repository.

**Fix.** List the composition and each `message` it can carry in the copy table. Consider dropping the trailing "Try again." from the notice's copy, since the button says it.

### M5. The notice's Stop has no progress words, and pressing it can leave the focus on `<body>`

`SignInNeededNotice.tsx:48-60, 82`.

- F-R6's fix text asked for "progress text plus a Stop button". While a sign-in or token try runs, the notice shows only greyed choices and Stop. A machine sign-in can take minutes and may open a window, so a line like CloneDialog's `SIGNING_IN_MESSAGE` belongs here too.
- Pressing Stop turns it into the disabled "Stopping…". Chromium then drops the focus to `<body>` until the try ends, which is up to the kill grace. The `[busy]` effect does not run on `stopping`, so Tab and Esc reach nothing in the notice meanwhile. The focus comes back when the try ends, so this is a pause, not a loss.

**Fix.**
- Show an "Updating…" or sign-in line while `busy`.
- On `stopping`, hold the focus on the notice box, made `tabIndex={-1}` as `holdFocus` does elsewhere, or keep Stop enabled but idempotent.

### M6. A late CI reload interrupts whatever plays on the map

`worldHost.ts:943-957`, `WorldView.tsx` (the `updated` handler), `createWorldViewer.ts:893-897`.

- ciLanded's `updated` makes the pane reload the doc. `viewer.load` runs `cancelActions()` on every load: the action queue, the tour, pulses and the camera flight.
- With a cold gh slower than the 1.5 s budget, which is common on the first open in ten minutes, the reload lands one to five seconds after the map is drawn.
- A tour, bookmark flight or focus the person just started is cut, and buildings pulse with an "N changed" toast. Camera, selection and positions are kept (I checked `load` and the real-compiler test). Answer tours are protected, because the pane waits while an answer runs.

**Fix.** Mark a status-only push, for example `updated { statusOnly: true }`. For it, apply the statuses without `cancelActions()` and without the toast, or defer it while a tour or flight plays.

### M7. No Stop on the provisional first map, which is where mapping takes longest

`WorldView.tsx:1091`.

- Stop mapping is passed only while the empty state is in `'mapping'`. For a repository of PROVISIONAL_MIN_FILES or more files, the provisional map replaces the empty state early.
- The long read phase then has no Stop. Home works, but the compile keeps reading in the host.
- The report rules this as deliberate ("it is already usable"). I accept the ruling for 2.0, but it is the case F-R6 had in mind.

**Fix.** Put Stop mapping on the first-map progress chip while `doc.provisional === true`.

## Checked and fine

- **F-R5.**
  - Cancel, Esc and closing the token dialog all stop the run. The dialog stays grey until the stopped run answers, so no clone can join the run being stopped. Unmount stops a clone that is still running. A clone that finished before the stop is kept, with words that say so, and is never opened.
  - Not done: the finding's attempt id. A cancel still aborts a background update of the same url+ref, which the ruling covers. It is rare and harmless after the WPS keep-root fix.
- **F-R6.**
  - The process-tree end: POSIX `detached`, then group kill. Windows: `taskkill /T` through the existing processTree. The real-process test proves the helper dies on Cancel and on timeout.
  - Stop lines: a stop checked at queue start and before save, reads and every source cut by `cutBy`, the first map dropped, and a compile asked after the stop unaffected.
  - `retrying` is keyed by run, and clearRepo stops a running retry.
- **F-R7.** The missing-repo, folder and design notes, with Clone again (prefilled) and Remove. A failed background update is now said in the notice.
- **N1 and N2.**
  - While the token dialog is up, the notice gets no error and is inert, so the failure is announced once.
  - RepoAccessDialog's `trapTab` wraps Tab both ways with `stepFocus`, and its `stopPropagation` keeps the home's trap from stepping a second time.
  - Esc goes through `escRef`, the dialog on top. The WP-SRC c58811a8 behaviour (holdFocus on grey controls, focus back to Use a token or the dialog) is intact.
- **F-R9.**
  - The reasons are matched by equality, through the shared `noFilesMessage` and `noFilesReasonOf`, with no raw "no source files found".
  - Try again is hidden for empty and unsupported. Choose another folder opens the picker from the home.
  - `whyNoFiles` runs only when nothing maps. `walkFolder` prunes skipped directories and has an entry limit, so a folder holding only `node_modules` is cheap.
  - Keeping the folder in Recents is a ruling I accept.
- **#26.**
  - A hanging or absent gh never holds the map past `CI_ASK_MS`. A stop cuts the ask.
  - A host-side "no answer" (null, after `runsTimeoutMs`) is not kept.
  - The late recompile:
    - runs in the project's serial queue, so an edit's compile and the late one never overlap;
    - re-reads nothing (`changed: []`);
    - takes labels from the label cache only;
    - skips a removed or never-saved world.
  - Ids and positions are unchanged after the late recompile, as the real-compiler test shows.
  - The exceptions are I2 (another commit's answer) and M1 (gh failures are kept).
- **Copy table.** Every new constant and button is listed as PENDING SIGN-OFF, except the composed failed-notice text (M4).


---

## Re-review 1 (fix round 1, f60d0c66..d8fa605d)

Reviewed in my own worktree at d8fa605d, reading the code before the report's "Fix round 1" section. The worktree has since been removed.

**Verdict: APPROVE.** 0 Critical, 0 Important, 4 Minor (N1-N4), plus 2 notes. No finding blocks the merge. N1 and N2 are worth doing in the next round.

### Each earlier finding, checked against the code

| Item | Fixed? | How it is fixed now | Mutation result |
|---|---|---|---|
| I1 | Yes | `readAny` in snapshotFromFiles gives 'empty' when at least one candidate could be read, and 'unreadable' only when none could. | readAny mutant CAUGHT (2 red) |
| I2 | Yes | main's `ciRuns` returns `{head, runs, age}`. worldClient passes on `head` and `age`. The host's `ciOf` refuses an answer for another commit, or one with a missing or non-string head; head null means "no CI here", with nothing kept. The memo is `at: now() - age`, with age clamped to [0, CI_MEMO_MS]. | head check CAUGHT (3); memo age CAUGHT (1); main age CAUGHT (1). Survivors: the negative-age clamp (N4), the upper clamp (equivalent: the memo expires either way), and the lowercase in ciLanded (equivalent: main already lowercases HEAD at worldRuns.ts:190). |
| M1 | Yes | `lookUp` returns null, and caches nothing, when remotes, branch or diff-tree fails, when gh reports an error, or when gh's output is not an array. Only a list with no matching run gives `[]`, which is cached. | gh error CAUGHT; not-array CAUGHT |
| M2 | Yes | index.ts 2881-2887 is now covered, including `delete built.noFiles` (count 2). | coverage |
| M3 | Yes | The ciAsking and ciLanded guards. | both CAUGHT |
| M4 | Yes | `lessTryAgain` strips only a trailing " Try again." from the failed-notice words, and from the alert when reason === 'failed'. world:update-source's registry failure says UPDATE_FAILED. | lessTryAgain CAUGHT; alert CAUGHT |
| M5 | Yes | The notice holds focus while Stop is pending (tabIndex -1, layout effect on `stopping`). Focus comes back when busy ends, if it was on body or the box. A progress line shows SIGNING_IN_MESSAGE for 'machine' and UPDATING_MESSAGE for 'again'. | stopping hold CAUGHT; focus back CAUGHT (2); progress CAUGHT |
| M6 | Yes | ciLanded saves with `statusOnly`. The client passes the flag on only when it is exactly true. The pane loads a status-only doc at once unless a held doc is waiting. The viewer restyles in place only when `sameParts(doc, d)`. | viewer sameParts CAUGHT; sameParts members CAUGHT; sameParts positions CAUGHT; pane bypass CAUGHT; pane held-wins CAUGHT; host flag CAUGHT |
| M7 | Ruling line present | | |

22 mutants in all: 19 caught, 3 survived (2 of the 3 are equivalent). Every mutant was applied, its suite run, and the original restored; `git status` was clean afterwards.

### No new holes: what I checked

**I2: the age, clock skew and negative ages.**
- `age` is main's `d.now() - hit.at`, so both ends use main's clock. The host only subtracts it from its own `now()`. Skew between the two processes cannot matter.
- If main's clock steps backwards, age goes negative. That is clamped to 0, so the host keeps the answer for at most a full CI_MEMO_MS of its own clock, never longer. main's own cache has the same pre-existing non-monotonic `Date.now` exposure, so this adds nothing.
- If main's clock jumps forward, age is large and clamps to CI_MEMO_MS. The answer is still used for this compile and simply not kept.
- A fresh answer (age 0) is never refused. Only a wrong head or a wrong shape is refused.
- The clamp is correct but untested (N4).

**M6: is the "only status changed" check strict?**
- `sameParts` compares projectKey, layout, districts [id, members], buildings [id, districtId, members, floors], edges [id, from, to] and external ids. Any change to those gets a full load.
- In the status-only path, `redraw()` rebuilds the whole scene from the new doc (buildSceneModel, sceneText). So a non-status field that sameParts skips, such as a name or a label, is still drawn correctly; only the pulse and toast are skipped. Strict enough.
- Loading at once during an answer is safe when the parts really are the same. It is not safe when they differ: see N1.

**WP-LOOK (batch/look-a1 fab4c37d) against createWorldViewer.**
- `git merge-tree --write-tree d8fa605d origin/batch/look-a1` shows WP4b adds exactly ONE conflict hunk: createWorldViewer.ts `load()`, right after `if (disposed) return`. WP4b inserts the statusOnly early return there; look inserts `if (r3 && !watchArmed) { watchArmed = true; watch = setTimeout(watchTick, WATCH_TICK_MS) }`.
- Resolution: keep both, the watchdog arm first. There is no semantic conflict: the status-only path needs an earlier load, so the watchdog is already armed by then.
- WorldLoadOptions and the import line merge cleanly.
- The other conflicts (e2e-soak.yml, LumopolisSettings.tsx and its test, WorldView.tsx with 3 hunks, WorldView.test.tsx with 1) show the same counts for c58811a8 against look, so they come from main, not WP4b.
- **Verdict: a trivial merge.**

**M5: focus, screen reader and Escape.**
- Focus is held on the notice while stopping and comes back afterwards.
- The notice is `role="status"`, so the progress line is announced politely.
- Note 1: the focused notice has no accessible name. An `aria-label` (for example the notice's heading) would tell a screen-reader user where focus went.
- Note 2: with focus now inside the pane, Esc runs the pane's own cascade (resetView, or a second Esc closes the pane, whose clearRepo stops the retry). Before, with focus on body, Esc did nothing. This is acceptable: Esc never stops or dismisses the notice by itself, and closing the pane is what Esc means everywhere else.

**M4: the words table and UPDATE_FAILED's other callers.**
- world:update-source is called only from useOpenWorld: updateInBackground (:204) and the retry (:232). The UPDATE_FAILED change breaks no other caller.
- The table is consistent except for N3.

### Rulings

All are accepted:
- **No Stop on the provisional first map.** Accepted: there is nothing to keep yet, and the first map is short.
- **The corrected memo (only main's remaining 10 minutes).** Accepted: the code and the tests match it.
- **SOURCES_FAILED → UPDATE_FAILED.** Accepted: the only callers are the two update paths.
- **No progress line for the token try.** Accepted: the token dialog shows its own busy state.
- **"Try again in a moment." and "then try again." kept.** Accepted: lessTryAgain strips only a bare trailing " Try again.".
- **TOO_BIG says "cloning".** Accepted.
- **The statusOnly branch is in a file WP-LOOK also edits.** Accepted: one trivial hunk, see above.
- **"The viewer checks sameParts itself and does not trust the flag."** Accepted for the viewer. But the pane's hold bypass does trust the flag alone, which is N1.
- **M7** ruling line present.

### Checks

- typecheck:node, typecheck:web and typecheck:test: all exit 0.
- eslint on the changed files: 0 errors. 1 warning, prefer-const at worldClient.test.ts:1669, which was already there.
- The 12 changed suites: 695 passed, 1 skipped.
- Coverage run (tests/electron/world, gitSafetyHarness, mainIpcMemory, tests/shared, tests/renderer/world): 150 files, 4531 passed, 8 skipped. Every changed src line is covered; types.ts is type-only.

### New findings (all Minor)

- **N1. The pane skips the hold on the host's flag alone.** WorldView.tsx:528.
  - Scenario: an answer is running and a status-only push arrives. Before the pane's worldGet returns, a watcher recompile saves a doc whose parts have changed. The pane loads that doc at once because of the flag. The viewer's sameParts fails, so it does a full load (cancelActions), which cuts the answer's tour. This is the very race the report's ruling names.
  - Fix: skip the hold only when `docRef.current && sameParts(docRef.current, got)`; otherwise hold as before.
  - Test: an answer in progress, a statusOnly push, and a fetched doc with changed parts. It must be held.
  - The existing test uses identical parts (minimal()), so it cannot see this.
- **N2. gh failures are never cached now, so a failing gh is retried on every compile.** worldRuns.ts:152-154 and :197.
  - CI is on by default. While gh is signed out, offline or rate-limited, every compile of a GitHub repository (watcher recompiles too) starts git remote, rev-parse twice, and `gh run list`, which can wait up to GH_TIMEOUT_MS. Before the fix this happened once per 10 minutes.
  - Not caching a failure as "no CI" is right, which is M1. But it needs a short failure hold.
  - Fix: in main, hold the failure for about 60-120 s per root and head, still answering null so the host keeps nothing. Test that a second compile within the hold starts no gh.
- **N3. The words table names the wrong text.** wp4b-report.md:343 and :403 list SIGNING_IN_MESSAGE as "Signing in…". The text actually shown is "Signing in with this computer's login… If a sign-in window opens, finish there." Correct both lines so sign-off approves the real words.
- **N4. The negative-age clamp is untested.** worldHost.ts:243; test at worldCiLate.test.ts:367.
  - The test's -5 ms cannot tell the clamp from no clamp; the mutant survived.
  - Use a large negative age, such as -60 min, and assert the answer is gone after CI_MEMO_MS of host time.
