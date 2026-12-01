# WP4a minor-sweep check (7aba1160..b0ba1a40)

Read the code in termpolis-t2 at b0ba1a40 (compile.ts 93-111, 246-298, 781-825, 994-1000; worldHost.ts 1062-1106; the e2e hunk) and the diff of worldHost.ts and the e2e spec. The test numbers are the implementer's; they were not re-run. The sweep diff file's middle was elided in my view, so the test hunks were not read line by line; the source hunks were.

## Verdicts

- **R4-1: ADDRESSED.**
  - The manifests have their own AbortController and budget timer, `MANIFEST_TIME_MS` = 32 s, from the call (compile.ts:255-260).
  - They are cut at the budget or when the compile ends (`ended`, compile.ts:786-793), not by the 16 s window.
  - The beat step is now spread over the 32 s (compile.ts:111).
- **M5: ADDRESSED.**
  - The listing has its own stop (`listing`, 16 s or the budget, compile.ts:262-266).
  - `globFiles` hands back its partial list on abort. The paths are still read inside the budget (compile.ts:272-285).
  - `complete` is false when the listing was cut short, so the log still says it ran out.
  - The report's correction of the round-4 claim matches the code.
- **R4-2: ADDRESSED.**
  - `readProgress` is now created inside the `try` (worldHost.ts:1075), and the `finally` calls `reads?.stop()` (1106).
  - `sweepRuns()` and the first `postProgress` can still throw before the `try`, but they no longer hold a timer.
- **R4-3: ADDRESSED, with one Minor.**
  - The cap is 2/3 of `test.info().timeout`, and a timeout of 0 means no deadline.
  - The named error is kept.

## Questions

1. **Does the 32 s manifest wait delay the first map?** No.
   - `readManifests` is called only from `compileWithin` (compile.ts:825).
   - The first map is drawn by `firstMap`, from the snapshot path in worldHost, and is stored in `provisional`. That path never awaits the compile or the manifests.
   - Only the complete map waits, at layout stage 86. For a compile that finds manifests, the wait on a manifest listing or read that never answers rises from 16 s (the window) to 32 s.
   - The first map's 15 s from Open is unaffected.
   - Side effect: a stuck manifest delays the complete map by up to 16 s more than in 7aba1160, but only when a read or the glob really never returns. A glob that honours its abort ends at 16 s, as before.
2. **The folder row's 54.0 s complete: is anything in this diff on that path?** No cause found in the diff.
   - The huge fixture has no manifests. The listing is told to stop at 16 s, as in 7aba1160 and as before round 4. With no manifests there are no reads, and the wait cannot exceed the 16 s listing stop.
   - The new work on that path is two timers, one extra AbortController and one extra abort listener per compile. This is negligible.
   - The beat step only changes how fast the layout percentage rises.
   - No change touches the read stage, the grouping or the 32-wide file reads, which hold 93-95% of the time. The spread (27.5-54.0 s) fits machine load.
   - To prove it, compare the layout stage's time in the `[world compile]` log line. That line prints only if a stage took 5 s or more or a search ran out. It was not measured here.
3. **Is every new timer cleared on every path?** Yes, with one note.
   - `readManifests`: the budget timer and the listing timer are set before the `try`, and nothing between can throw. Both are cleared in the `finally` (compile.ts:291-297), along with the `stop` listener, and `end()` aborts any walk or read still out.
   - The `finally` runs when `Promise.race` settles. `stopped` settles on any abort, so if `compileWithin` throws, `ended.abort()` in `compileWorldStaged`'s `finally` settles it. The `searches` timer is cleared there too.
   - `readProgress` in the compile is stopped in its `finally` (checked in the round-4 review). The one in the snapshot is now stopped by the `finally` too.
   - `beating`'s interval is cleared in its `finally`.
   - The e2e wait has no timer.

## New breakage in the sweep diff

- **Minor** (e2e/world-scenarios.spec.ts, the deadline line): the deadline is measured from the call, not the test's start. The test timeouts are 90 s, 180 s and 900 s, and `worldKey` is called near each test's start (lines 277, 288, 316, 348). So 2/3 plus one ask and one 5 s pause stays inside the test in practice. A test that spent over 25 s before the call would fail at its own timeout, not with the named error. Cosmetic.
- **Minor**: a 0 timeout gives `Infinity`, an unbounded wait. This is documented and is the pre-round-4 behaviour. No caller uses it.
- Constraints: no *Sync call and no new user-facing text. The log line gained "manifests 32000 ms", which is a console diagnostic and was already there for the windows. Coverage is claimed 100% on compile.ts and worldHost.ts (1336/1336 statements, 825/825 branches); not re-run here.

## Out-of-scope observations

- No CI asserts the folder row's complete time (the same note as the round-4 review). The 54.0 s outlier cannot be explained from the code.
- `readManifests`'s `stopped` promise keeps an abort listener on the private signal. It is collected with the signal, so there is no leak.

## Verdict

**Sweep fix: all four findings addressed, no new Critical or Important breakage.**

Counts: Critical 0, Important 0, Minor 2 (the e2e deadline measured from the call, and the Infinity deadline for a 0 timeout).
