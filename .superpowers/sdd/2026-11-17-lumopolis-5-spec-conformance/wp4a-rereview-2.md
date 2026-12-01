# WP4a re-review 2 (fix round 2, 8c390108..6ddb0c39)

**Verdict: NEEDS FIXES**

| Severity | Count |
|---|---|
| Critical | 0 |
| Important | 2 (N1, N2) |
| Minor | 5 (N3 to N7) |

Scope: the diff in `wp4a-fix2-pkg.txt` only, read in the worktree `termpolis-t2` (branch `t5/wp4a`, not edited). Round 1's findings R1 to R3 and m1 to m7 are taken from the worktree's `.superpowers/sdd/wp4a/wp4a-review.md`.

## Round 1 findings

| Id | Status | Note |
|---|---|---|
| R1 (tour on the first map) | Fixed, with one fallback | `whenComplete` applies the complete doc and waits for the `[doc]` effect, which runs after the load effect, before `reveal`. The hold-while-busy rule now applies only to a complete doc, and `answerGen` drops stale answers. Cancel and failure paths: (a) world change: `rootRef` guard, `runGenRef` and `answerGen`, with the small window in N5; (b) user leaves: `answerGen` bumps on dismiss, plus the unmount gap in N4; (c) compile fails: the Ask runner answers MAP_FAILED (m1), so no tour; (d) `worldGet` fails: the tour plays on the first map (N6, documented in the report). |
| R2 (64% stall, unbounded glob, silent sync steps) | Mostly fixed | The glob has a signal, `globFiles` stops on it, `readTestResults` breaks on it, a 16 s window races `late`, beats run every 2 s with caps at 63, 84 and 94, test linking is now linear (`add` pushes in place), `runsByFile` indexes once per compile, and `logSlow` writes one line per compile (the stage list has about 7 entries, so it is bounded). Two problems remain. The partial result is not honest or marked (N2). The status pass is reported and logged under the wrong stage (N3). |
| R3 (folder-row memory headroom) | Addressed by measurement | Three runs, all within budget: 147, 169 and 164 MB against 170. The look interval went from 250 ms to 2 s so the sampler does not inflate the peak. That is a fair change, but run 2 had 1 MB of headroom (N7). |
| m1 (Ask failure said NOT_MAPPED) | Fixed | `whenCompiled` returns true or false. `waited === true` with no doc throws, and the catch turns it into MAP_FAILED. |
| m2 (late failure lands on a new run) | Fixed | `runGenRef` is bumped on open and checked in the `updated` handler. |
| m3 (sweep drops a first map silently) | Fixed, but adds N1 | `sweepRuns` and the provisional `get` now go through `dropFirst` with "The map was not finished.". The `get` path's clock is wrong (N1). |
| m4 (M4 wait stalls the queue) | Fixed (documented) | A comment at the `FIRST_MAP_WAIT_MS` wait. |
| m5 (background refresh emits an error) | Fixed | `compileWith(..., background = true)` posts no `updated` with an error. |
| m6 (e2e can pass without measuring) | Fixed | `measured >= default-width layouts`; the "Still reading" note is checked for overlap and containment with the legend open and shut. |
| m7 (first-map test counts, not order) | Fixed | The test records the order of reads and throws, asserts at most 31 reads after the throw, and checks that nothing starts later. The 20 ms real wait is a negative check, so it can only pass wrongly, never fail wrongly. |

## New findings

### N1 (Important): "The map was not finished." fires while the files are still being read
`worldHost.ts` `get` (about line 1006):
`if (drawn && !running.has(key) && now() - drawn.at > PRESCAN_TTL_MS) dropFirst(key, new Error(UNFINISHED))`.
- `drawn.at` is set by `drawFirst` at *listing* time (line 852).
- `running` is set only once the compile handler runs (line 948).
- `snapAt` is set only at the *end* of the snapshot (line 1090).

So once a snapshot read lasts more than 120 s after the first map was drawn, any provisional `get` drops the map and posts the error while the reads are still going. That covers reopening the pane, a second pane, a pane switched back to the project, and `whenComplete`. It is exactly the huge-repo case WP4a exists for. Run 3b took 234 s to the complete world, with a 48 s stall inside the reads.

What the user sees: the first map vanishes and is replaced by "The map was not finished." and Try again while progress keeps rising. The compile that follows also loses `layoutFrom` (`provisional.get(key)` is gone), so the complete world does not grow from where the parts were drawn. The huge e2e polls `worldGet` every 2 s but never checks for `world-error`, so it would not notice.

`sweepRuns` already uses the correct clock (`snapAt`).

Fix: in `get`, expire only from `snapAt` (`const t = snapAt.get(key); t !== undefined && now() - t > PRESCAN_TTL_MS`), or skip while a snapshot for the key is in flight.

Test needed: a first map drawn, reads held past `PRESCAN_TTL_MS`, then a provisional `get`. The map must still be there, with no failure posted and `layoutFrom` kept.

### N2 (Important): a search that runs out of time gives an unmarked, wrong test status
`compile.ts`:
- `runsFound = within(readTestResults(...))`: one promise covers the on-disk reports *and* main's transcript and CI runs.
- If anything in it is still pending at `SEARCH_TIME_MS` (16 s from compile start), `found === null`, so `runs = []`.
- Every rebuilt building then gets `statusFor(...) = 'gap'` (amber), and its test claims are dropped.
- `ranOut` only feeds a `console.warn`. Nothing in the doc says that test results were not read.

So a project whose tests pass is shown as untested, which is the "honest partial result" question in the brief: it is not honest, and nothing marks it.

Ways to hit it:
- Main's own wait for CI or transcript runs is `RUNS_WAIT_MS = 20_000`, longer than the 16 s window. A slow `gh` or `git` (the report's machine was reading 12 files a second) therefore discards reports that were already read.
- The whole-tree report glob over 50k files shares the window.
- Watcher or no-prescan compiles also do their file reads inside it.

Manifests behave the same way (runtime names silently missing), with less harm.

Fix:
- Give each source its own bound, or let the report read finish and race only main's asks.
- Make `RUNS_WAIT_MS` and the window agree.
- When results are missing, keep the previous doc's status and claims where there is one rather than turning them into a gap. Otherwise mark the doc. A visible marker is new wording and needs David's sign-off.

The saved `tests` hash of `[]` heals on the next complete run, so the damage does not persist.

### N3 (Minor): the status pass is reported and logged as "layout"
`statusOf(b)` runs inside the buildings loop, between `progress('layout', 85)` and `progress('layout', 86)`. `progress('status', 64)` is posted before labelling, but it marks only the end of the *wait for runs*.

The report's claim that the status work is "reported on both sides" therefore holds only in the sense of 85 to 86. `logSlow` charges a slow status pass to `layout`, which is the stage-naming R2 asked for. Fix: post `status` around the buildings loop (or move the loop), or rename the comment and the report.

### N4 (Minor): `whenComplete` sets state after the pane may have unmounted
After `await worldGet`, `setDoc(got)` and the waiter push run with no `mountedRef` check (`setDoc` on the link checks it, `whenComplete` does not). On unmount, the waiter is never resolved, so `useWorldAsk`'s `await ready()` never settles. That is harmless (garbage-collected), but add the same `mountedRef` guard and resolve the waiters on unmount.

### N5 (Minor): a narrow world-change race before `answerGen` moves
`rootRef` is assigned during render, but `useWorldAsk` bumps `answerGen` on a root change in a passive effect, which React 18 may flush a task later. If `worldGet` settles in that gap:
- `whenComplete` returns early (the root changed);
- `answerGen` still matches;
- the old answer's tour is revealed on the new pane state.

This is unlikely, but cheap to close: check the root as well in `useWorldAsk` after `ready()`, or have `whenComplete` return a "moved on" flag.

### N6 (Minor, accepted by design): when `worldGet` fails, the tour plays on the first map
This is R1's original symptom, on an IPC failure only. The report states it on purpose ("rather than not at all"). It is acceptable, but a comment at the early return in `whenComplete` saying so would stop a later reader treating it as a bug.

### N7 (Minor): the folder-row memory headroom is 1 MB
Run 2 peaked at 169 MB against a 170 MB budget, and the measurement cadence changed in the same round. This is not a defect, but the budget is effectively at the line. Record it in the plan as a known risk, or trim the first map's payload per look (each `get` sends the whole provisional doc).

## The new sentence "The map was not finished."
- **When it shows:**
  - a provisional `get` finds a first map older than 120 s with no compile running;
  - `sweepRuns`, on any later snapshot, finds a run whose snapshot ended more than 120 s ago and whose compile never started.

  The pane shows it only while it is on a first map or on none (it checks `shown.provisional`).
- **When it is right:** the sweep path, where the snapshot ended and no compile came.
- **When it is wrong:**
  - N1: the files are still being read;
  - a compile queued behind an earlier job for the same key that has not yet reached `running.add`. That is rare, because a first map exists only while no world is stored.

  When a compile later succeeds, the `updated` push clears the error and loads the world, so the error is not permanent.
- The wording still needs David's sign-off, as the report says.

## café matching
- `wordsOf` and the query both use `.normalize('NFC').toLowerCase()`, so a composed or decomposed query matches either form in the doc.
- Applying the same steps on both sides keeps `toLowerCase` cases like `İ` consistent.
- It is ES2020 only: no `Intl.Segmenter`, no `.at`.
- Cost: one `normalize` per item per query on a string that is already joined and lowercased. That is linear, and V8's quick check makes it cheap on ASCII text, so large worlds do not slow down.
- One behaviour change: a bare `e` no longer matches inside a decomposed `é`. That is more correct.
- No issues.

## Rules
- **Main stays async:** no new sync I/O in main. Status and labelling beats are timers, and `beating` clears its interval in `finally`.
- **Coverage:** 100% statements, branches, functions and lines on all 8 changed source files. Coverage was scoped per file and combined over the 16 covering main-side files plus `tests/renderer/world/`.
- **No flaky timing assertions:** the beat-spacing checks run under `vi.useFakeTimers()`. The real 20 ms wait (m7) and the 5 ms `until` poll are bounded and can only pass wrongly, never fail wrongly.

## The implementer's concerns
1. **The bar held 48 s at 12 to 13%:** a real, cosmetic shortfall (Minor). It is not a defect in this diff. The snapshot's `onRead` posts whole percents only, so with 20,000 reads at about 12 a second one point takes about 48 s. It needs no new wording: post a fractional `pct` (the bar can render tenths), or beat the stage every `STATUS_BEAT_MS` while reads are pending without raising the number past the next whole point. Goal 5 ("progress never sits still") is not met on a loaded machine until then.
2. **The `worldKey` helper's 20 s timeout:** a test-only flake, out of scope (see below). The app's 3 s `gitFindRoot` look-up returning null under load is not a product defect in this diff. The helper should retry for longer or fall back to the folder.

## Out of scope (untouched code)
- `linkTests` links by stem: every `index.test.ts` links to every `index.ts` (and likewise for `utils` and `main`) across the tree. These are wrong links, and with many same-named files the cost is O(members x same-stem tests). The status and claims of those buildings can be wrong.
- The e2e `worldKey` helper waits 20 s on a 3 s look-up that answers null under load (implementer concern 2).
- The huge e2e rows never assert that `world-error` stays absent while the first map is up, so N1-class regressions pass unseen. The mid-size row does check it.

## Tests run (worktree, after `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER`, Git cmd on PATH)
- The 8 listed files: 443 passed.
- The 16 files that import the changed modules (`worldAcceptance`, `worldAnnotations`, `worldAskRunner`, `worldAskRunnerCited`, `worldClient`, `worldCompile`, `worldFirstMap`, `worldHost`, `worldHostTransport`, `worldReadCap`, `worldTestStatus`, `AppWorld`, `WorldAsk`, `WorldViewAsk`, `useWorldAsk`, `WorldView`): 687 passed. The main-side files are at 100%.
- `tests/renderer/world/`: 1005 passed. `WorldView.tsx`, `WorldAsk.tsx` and `useWorldAsk.ts` are at 100%.
- The full suite and the e2e specs were not run, per the brief.
