# FLAKES R9 review (Opus, 2026-11-30)

Scope: `git diff 3f21bd05 eb08a2fc` (origin/batch/flakes). Files: `src/renderer/src/components/World/WorldView.tsx`,
`tests/renderer/world/WorldView.test.tsx`, `WorldViewSources.test.tsx`, `tests/electron/worldProgressPace.test.ts`.
Read against flakes-r9-brief.md, flakes-review.md (Opus R8), flakes-codex-review.md and flakes-report.md §18.
Read-only: no npm, no vitest, no CI. Line numbers are WorldView.tsx at eb08a2fc unless a test file is named.

## Verdict: LAND AFTER FIXES

No BLOCKING finding. F9-1 to F9-4, the neverBlank invariant, the 740 recheck comment and the openingLate rename are
done and mostly correct. One new regression (I-1): a banner-only application advances the fetch sequence and discards
the world it fetched, so a pane can stay on an out-of-date world. It is a narrow ordering, but its test (bannerKept)
already builds it and misses it. Fix I-1 and I-2; rule on the NITs.

## Findings

### IMPORTANT

**I-1. WorldView.tsx:779-784. The banner over a full world claims the sequence but drops the world it fetched.**

```ts
if (shown !== null && shown.provisional !== true) {
  if (followed?.startsWith('r') === true && mapRunRef.current === null) {
    appliedSeqRef.current = asked
    setError(failed)
  }
  return
}
```

`got` is never looked at on this path. Setting `appliedSeqRef.current = asked` makes every earlier fetch stale (line 768),
including one whose answer is the only carrier of a newer world.

Failing ordering:
1. The pane shows full world W40 (generatedAt 40) and follows run r7 (attached; `mapRunRef` null).
2. A watcher's recompile saves W41 and pushes world:updated P1 (no error). onWorldUpdated sends fetch N1.
3. Run 7 fails; main pushes P2 with the error. onWorldUpdated sends fetch N2 (N2 > N1).
4. N2 answers first with W41 (what main shows now). The shown doc is full, so the banner branch runs:
   `appliedSeqRef = N2`, `setError(failed)`, return. W41 is not put.
5. N1 answers W41. `N1 < appliedSeqRef` (768): dropped.

Result: the pane shows W40 with run 7's banner until some later push. At 3f21bd05 there was no sequence check, so N1
loaded W41. This is a regression, and the brief's rule is "an answer older than the last state the pane applied" is
dropped; here the newest state the pane applied is not the newest state it fetched.

bannerKept (WorldView.test.tsx:4448) builds exactly this interleave (watcher fetch before the failure, answered after) but
asserts only that the banner is kept, not which world shows.

Fix (either):
- In that branch, when `got` is a full world, apply it before the banner: `if (got !== null && got.provisional !== true
  && !askBusy/held) put(got)` (respect the same ask-hold rule the normal path uses at ~823-830), then `setError(failed)`.
  Advancing `appliedSeqRef` is then correct.
- Or do not advance `appliedSeqRef` for a banner-only application (the banner is not a world state), so N1 still lands.
  Then check that N1's success path does not clear the banner (it would via `setError(null)` if the normal path clears
  errors; if it does, the first fix is the right one).

Test: extend bannerKept to give N2 and N1 a newer generatedAt (41) than the shown world (40), and assert the world-view
shows 41 with the banner. It must fail at eb08a2fc.

**I-2. WorldView.tsx:384. `docRef.current = doc` during render can undo `put`'s synchronous write.**

R9's design (F9-2) moved decisions onto `docRef` written synchronously by `put` (442-457). The render-time assignment at
384 still runs on every render. Under React 18 concurrent rendering, a SyncLane render (a discrete event, e.g. a click
on Try again or a key in the search box) can render before a pending DefaultLane `setDoc` from `put` commits, with
`doc` still the old value. Line 384 then sets `docRef.current` back to the old doc, and a world:updated or opening
answer handled before the default render commits decides on the old doc (the exact docRef race Codex raised at :594).

Ordering: `put(W)` from an answer (docRef = W, setDoc queued at DefaultLane) -> user click, SyncLane render with
`doc` = first map M (docRef = M) -> a failure push's answer reads `docRef.current?.provisional === true` and puts
null over W.

Every `setDoc` in the file now goes through `put` (verified: no other `setDoc(` callers), so line 384 has no job left.
Fix: delete line 384. If a reader needs the committed value, use a `useEffect` to sync, never a render-time write.
Severity: IMPORTANT because it reopens the race F9-2 closed; it needs a concurrent interleave no test reaches, so it
could be argued down to NIT, but the one-line fix is free.

### NIT

**N-3. WorldView.tsx:620-627. A stale opening failure is still applied over a newer first map.**
`opened < appliedSeqRef` with a first map shown and `res.success === false` falls through to `setError(res.error)` at
630. openingFailOverMap (test:4425) pins this as intended ("said over that map, which stays"). It contradicts the F9-1
wording ("one older than the last state the pane applied, is dropped"). Harmless (the map stays and Try again is
offered), but the lead should rule explicitly and write the exception into the header comment beside F9-1.

**N-4. WorldView.tsx:653-659 and 665-671. The pane's own compile answers do not advance `appliedSeqRef`.**
`put(c.data)` / `put(null)` here apply a state without claiming a sequence, so an earlier in-flight onWorldUpdated fetch
answering afterwards can overwrite the compile's answer. It is safe today only because main pushes a world:updated with
the run's error on a compile failure (worldClient.ts:590), which records the run in `endedRef` and drops the stale first
map; on success, a stale answer is an older-or-equal world. Write that dependency down at 653, or bump the sequence:
`appliedSeqRef.current = ++fetchSeqRef.current` before each `put` here.

**N-5. neverBlank coverage has gaps, and `running` is supplied by the test.**
- The helper (test:99) trusts the caller's `running` flag instead of deriving liveness from the mock's attach/progress,
  so a test that passes `true` wrongly would hide a stale `mapping`.
- Missing calls after an event: openingDeadMap (test:4522) after the first push; failureNewest (test:4548) after mount;
  openingWorldClears (test:4574) after the first push.
- In failureNewest, a call after mount would fail: the mock's attach answers null while a first map is shown with no live
  run. Either make that mock attach a run (realistic: main shows a first map only while a run draws it) or say in the
  test why the state is unreachable in the product.
The brief asked for the assertion "after every event" in each F9 test; these three do not meet it.

**N-6. Two pins lack the "regression pin" label.**
openingFailOverMap (test:4425) and worldProgressPace "every run of a project any page opened on says it is over"
(worldProgressPace.test.ts:290, F9-4) pass at 3f21bd05. Both are legitimate pins (the second answers the brief's "pin
that main sends done only for attached runs"); rename them per the round's convention.

**N-7. endedPerWorld (test:4708) fails at base only through the new banner path.**
It is a mutant witness for r9-ended-reset rather than a red test for an old bug. That is acceptable and matches §18; noted
so nobody counts it as an F9 red.

**N-8. F9-4 departs from the brief's design.**
The brief asked for a done record keyed by attach request and held until the reply is handled. R9 uses an uncapped
per-world `Set` of ended runs (`endedRef`, 442), reset per world open/attempt/refresh, under a lead ruling, with the limit
written in the header (36-38). It cannot evict a run anyone waits on, which was the point. Growth is one string per run
heard in one world session. Acceptable; leave as ruled.

## Verified correct

- **F9-1.** Every onWorldUpdated fetch takes `asked = ++fetchSeqRef` (763) and is dropped when older than applied (768)
  or when it is a first map of an ended run (769, `endedRef` filled at 715-722 on done and at 750 on a failure push).
  The provisional-errors variant is covered (deadMap x3, deadMapHeard).
- **F9-2.** The opening takes `opened = ++fetchSeqRef` (610); the stale guard (620-627) keeps a full world and a newer
  first map; `appliedSeqRef` is set to `opened` only when the opening applies a world, `Math.max` otherwise (629).
  The own failure over a full world is now the banner: `ownFailShown` (1379) is any error while a doc is shown.
  openingQueued (no act() flush between answers), openingOverWorld x2, openingNullQueued, ownFailOverWorld and
  openingNullNewest cover the brief's three orderings.
- **F9-3.** `put` clears `mapRunRef` for every non-provisional doc (442-457), and mapRunRef is set only for a provisional
  (830). openingWorldOwner kills the clear mutant and asserts the banner for run 3.
- **F9-4.** attachEvicted (20 dones between run 7's end and its attach reply) leaves no wait; the attach check reads
  `endedRef` (r9-attach-ended killed).
- **740 recheck.** Now `waitsRef.current.includes(mapAskRef.current)` (791-808), only the pane's own first compile
  `a<n>` counts, with a comment that names the waits and why the own error keeps the rest safe. Closes Opus R8 N2.
- **openingLate.** The third case is renamed "(regression pin, passing at a07a73f2 too)". Closes Opus R8 N4.
- **Races.** `put` closes over refs and `setDoc` only, so no stale closure. Every async continuation checks `live` /
  `rootRef.current !== at || runGenRef.current !== gen` before acting, and the generation is bumped on world change,
  attempt and refresh. `endedRef` and `mapAskRef` reset in the same places. No double handling found: a failure is said
  by exactly one of the push path and the compile answer path (`mapRunRef`/`adopt` split). setState after unmount is
  pre-existing and harmless (React 18 drops it silently).

## Tests at base (3f21bd05)

Red at base, as required: deadMap x3, deadMapHeard, olderWorld, openingQueued, openingNullQueued, openingOverWorld x2,
ownFailOverWorld, openingWorldClears, openingDeadMap, failureNewest, openingNullNewest, mapAskOnly, attachEvicted,
bannerKept (banner path), openingWorldOwner, the 8 "neverBlank refuses" self-tests (the helper is new).
Pass at base, labelled pins: deadMap regression pin, openingLate case 3.
Pass at base, NOT labelled: openingFailOverMap, worldProgressPace F9-4 (N-6).
Mutant witness rather than red: endedPerWorld (N-7).
The 11 F9 failures in red run 46372880437 match this list.
