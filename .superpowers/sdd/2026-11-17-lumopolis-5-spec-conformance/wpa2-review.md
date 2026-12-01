# WPA2 review: I2, I3 (POSIX), I4, I5, M8

Reviewer: read-only task reviewer. Worktree `C:\Users\DavidEngelhart\repos\termpolis-t3`, branch t10/wpa2, diff 9dc50530..c09700a2.
Inputs: codex-review-wpa-wps.md (I2, I3, I4, I5, M8), progress.md line 448 routing, wpa2-report.md, wpa2-review-pkg.txt.
Bar: enterprise quality, no known bugs. R1 (memory used in answers), R2 (Cancel stops the AI).

## Verdict

**Approved.** Critical 0, Important 0, Minor 8 (plus 2 informational notes).

None of the Minors blocks the release. M1 and M2 are comment-only and cost minutes, so take them before the merge if the branch is touched again.

## Spec conformance

| Finding | Status | Evidence |
|---|---|---|
| I2: a digest read before a clear or invalidate must not be stored or handed out | ✅ | `primerCache.ts:116` `unchanged()` checks the flight's epoch and generation against the live ones. A flight stores nothing unless it is unchanged (`fly`, 120-138). `get` hands out a result only when `w.kind === 'done' && unchanged(flight)` (`primerCache.ts:209-213`), and otherwise builds again, at most `PRIMER_MAX_BUILDS` times (214). `invalidate` (232-236) and `clear` (238-242) bump the counter and abort the flights they cover. Tests in `primerCache.test.ts` cover a clear during a build, an invalidate during a build, the forced-warm resurrection case, and a lock during the build (via `lockAwareBuild`, `askPrimer.ts:62-69`). |
| I3, POSIX part: a cancel after the wrapper exited must still end the agent the wrapper left behind | ✅ | `secondOpinionDeliver.ts:153` spawns with `detached: !isWin`, so on POSIX the wrapper leads its own process group. `stop()` (127-139) still calls `killTree` after the wrapper exits on POSIX, because the guard is `!(isWin && exited)`, and the group kill by `-pid` reaches the orphan. `tests/electron/askCancel.process.test.ts:175-198` asserts that the grandchild dies (`waitDead`) and that the ask settles cancelled within 10 s. The Windows half is parked post-2.0 by ruling; see M1 for the comment that was asked for. |
| I4: an ask must not wait behind a background warm-up | ✅ | `primerCache.ts:201-205`: an ask that finds a background flight aborts it and starts its own interactive one. The warm-up's waiter gets 'stopped' and does not reject (`waitOn`, 148-164; `warm` 222-230 says it "never rejects"). The memory:search IPC handler passes `lane: 'interactive'` (index.ts, about line 2466), tested in `mainIpcMemory.test.ts`. |
| I5: the reason shown when there is no memory must match the cause | ✅ | `askPrimer.ts:37-55` checks in a fixed order: aborted gives null; non-blank text is returned; then `hostDown` ('unavailable' mode) gives 'down', `isLocked` gives 'locked', aborted after those checks gives null, and otherwise 'empty' is thrown. Timeouts are mapped by `bounded` (RAN_OUT gives 'timeout', `askRunner.ts:171-176`). `noMemoryOf` (`askRunner.ts:99-103`) passes 'empty' through. Search errors are now rethrown by the combined path (`contextPrimer.ts:427-435`), so a failed read is no longer reported as "no notes". |
| M8: the approved note, verbatim | ✅ | `WorldAnswer.tsx` `NO_MEMORY_NOTE.empty` = "No saved notes matched this question, so this answer comes from the code alone." It is byte-identical to the approved text. `AskNoMemory` gains 'empty' (`shared/world/types.ts:135`). It is covered by `WorldAsk.test.tsx` and by `e2e/world-responsive.spec.ts`, whose note step runs twice (first locked, then empty) through the switch file in `e2e/mocks/memory-host-lockable.mjs`. |

Constraints:
- No new `*Sync` calls in the main process. The only spawnSync in `processTree.ts` predates this change and runs only at quit.
- No MCP tool or description changes.
- The renderer change is one string and one union member, both ES2020-safe.
- No user-facing wording beyond the approved M8 note.
- The implementer reports 100% coverage of the touched Lumopolis files. I did not re-run coverage.

## Primer cache concurrency (focus item 2)

- **A cancel during a cold build, then a re-ask.** The cancel aborts the flight once the last waiter leaves (`waitOn` refcount). `joinable` (141-144) skips aborted or stale flights, so the re-ask starts a fresh build and never joins the dead one. Verified.
- **A clear or invalidate during a build.** The epoch or generation moves, and the flight is aborted. Its result is not stored, and its waiters loop and rebuild (bounded by `PRIMER_MAX_BUILDS`, error KEPT_CHANGING). A stale digest cannot reach a waiter or the cache. Verified.
- **The last waiter leaving.** `leave()` decrements the count and aborts the build when it reaches zero, unless the flight is `pinned` (the stale-while-revalidate refresh at 198). Listeners are removed in `leave()`, so the per-build AbortControllers and their abort listeners do not accumulate. Verified.
- **A warm-up replaced by an interactive build.** The warm-up's `waitOn` resolves 'stopped' and `warm` returns. Nothing rejects. Verified.
- **Unhandled rejections.** The settled promise in a flight resolves to an Outcome and never rejects. `get` throws only to its own caller. `createAskPrimerWarm` (`askPrimer.ts:72-83`) catches everything. Only a latent synchronous throw remains; see M3.

## Concern 5: the first ask after open reads memory twice

The open triggers a background warm-up. The first ask aborts it (I4) and runs its own interactive read, so memory is read twice.

This is not a release defect:
- The abort reaches the host. `memoryClient.ts:870-930` (`callRaw`) sends a host cancel, a queued read is dropped and a running read stops at its next await. The duplicated work is therefore at most one partial local search plus one list.
- Both reads are local and cost no tokens. The warm-up's cost was always accepted.
- Reusing the warm-up would mean the ask joins a background-lane read that waits behind every interactive call. That is the very wait I4 removed. Doing it safely needs a lane change for reads already sent, which `primerCache.ts:202-203` correctly notes cannot be done.

Optional, post-2.0: skip the open-time warm-up when an ask is already queued for that root. Not worth doing now.

## The 'empty' reason (focus item 4)

'empty' is thrown only when every one of these is true:
- the build returned null or blank text,
- the host is not 'unavailable',
- `isLocked()` is false,
- the ask was not cancelled.

Errors never reach it:
- A failed search rethrows (`contextPrimer.ts:431-435`) and is mapped by `noMemoryOf`.
- A timeout is RAN_OUT, which gives 'timeout'.
- A locked store refuses a non-null text through `lockAwareBuild`, and `askPrimer.ts` reports 'locked'.

`isLocked` is `memoryIsLocked`, which returns false if its own check fails (index.ts:3533). If the lock check itself throws on a store that is in fact locked, the result is 'empty' rather than 'locked'. That needs two simultaneous failures. The host-down check comes first, so a crashed host still shows 'down'.

One gap, recorded as M6: the "recent" lane swallows its own errors.

## Findings

### Critical

None.

### Important

None.

### Minor

**M1. No source comment records the parked Windows Job Object.**
- Location: `src/main/secondOpinionDeliver.ts:132-134`, and `src/main/processTree.ts:12`, which mentions only "libuv's job object doesn't cover it either".
- Trigger: a maintainer reads `stop()` and sees the Windows skip with no pointer to the parked decision.
- Consequence: the brief asked for a code comment. The decision is recorded only in the test comment (`askCancel.process.test.ts:168-174`) and in the report, so a later reader may "fix" the skip with a pid-based kill, which risks killing a reused pid.
- Fix: add one line to the existing comment: "The agent such a wrapper leaves behind needs a Job Object around the run (native helper), parked post-2.0 (WPA2 I3)."

**M2. A stale comment in askRunner.**
- Location: `src/main/world/askRunner.ts:159`, which says "...got none because the memory could not be used (not when it had no notes)."
- Trigger: `noMemory` is now also set to 'empty' when memory had no notes.
- Consequence: the comment contradicts the code it describes.
- Fix: reword it to "Set when the run asked for its primer and got none, with the reason (down, locked, timeout, or no matching notes)."

**M3. A latent rejection from a synchronous throw in `build`.**
- Location: `src/main/primerCache.ts:229` (`warm`), and the pinned refresh at 198, both reached through `fly` (120-138).
- Trigger: an injected `build` that throws synchronously instead of returning a rejected promise.
- Consequence: `warm()` rejects, and the refresh in `get` throws out of a cache hit. The production build is an async function and `createAskPrimerWarm` catches everything, so this cannot happen today. Before WPA2, `fly` sat inside a try.
- Fix: in `fly`, call the build as `Promise.resolve().then(() => build(...))`, or wrap it in try and turn a throw into a failed Outcome. Add a unit test that uses a synchronously throwing build.

**M4. `clear()` aborts only the tracked flights.**
- Location: `src/main/primerCache.ts:238-242`, with the `force` path in `warm` (226-229).
- Trigger: a forced warm replaces a flight in the map while the older one is still reading, and then a clear arrives.
- Consequence: the older, untracked flight is not aborted. It keeps reading until it finishes, and its waiters then rebuild because the epoch moved. This is correct but slow: those waiters pay a full stale build first. There is no stale data.
- Fix: keep replaced flights in a set until they settle, and abort them in `clear` and `invalidate`. Alternatively, abort the replaced flight in the force path once it has no waiters.

**M5. Promotion plus a cancel can drop a post-ingest forced warm.**
- Location: `src/main/primerCache.ts:201-205`, together with `warm`'s force path.
- Trigger: an ingest forces a warm while an older interactive flight that started before the ingest is still running. An ask arrives, aborts the forced background warm (promotion) and joins nothing new; the ask is then cancelled.
- Consequence: the older interactive flight can still store a digest that lacks the newest notes, and it is served for up to `PRIMER_FRESH_MS`. If the ingest also called `invalidate` (the usual path), the generation check catches it. The gap is only for a forced warm without an invalidate, and this edge existed before WPA2.
- Fix: have a forced warm bump the generation, or mark the forced flight so that promotion does not abort it. Low priority.

**M6. The recent lane's failure can read as 'empty'.**
- Location: `src/main/contextPrimer.ts:255-263` (`catch { return [] }`), on the combined path at 427-445.
- Trigger: the search answers with no rows, and the recent-list call times out or errors.
- Consequence: the primer is null and the ask shows 'empty' ("No saved notes matched...") instead of 'timeout'. The message is still true for the search, but it hides a failing store. This is an edge case, since a store that fails one read usually fails both.
- Fix: when the search returned nothing and the recent lane failed, rethrow the lane's error. Keep swallowing it when the search produced rows, since the lane is an enhancement.

**M7. The I3 process test uses fixed sleeps.**
- Location: `tests/electron/askCancel.process.test.ts:181` (300 ms), `185` (500 ms) and `193` (1 s on Windows).
- Trigger: a slow or loaded CI runner.
- Consequence:
  - The 300 ms sleep exists so that the wrapper's exit reaches the deliver before the cancel. If it has not, the test runs the "not exited" branch.
  - On POSIX that branch kills the group anyway, so the assertions stay true.
  - On Windows it calls `taskkill /T` on an exited pid, so the test silently exercises a different branch than its name says.
  - The POSIX assertion is real: the grandchild must die. The Windows assertion pins the known limitation and does not test a fix.
  - Flake risk is low, but the branch coverage on Windows is not guaranteed.
- Fix: wait on an observable signal instead of 300 ms, for example by polling `isAlive(pids.wrapper) === false` (the wrapper pid is already in the pid file) and then a short settle. Optionally expose the deliver's `exited` flag through a test hook.

**M8. 'empty' is shown if the lock check itself fails on a locked store.**
- Location: `src/main/index.ts:3533` (`memoryIsLocked` returns false on failure), used by `askPrimer.ts:37-55`.
- Trigger: the store is locked, the primer returns null, and the lock query throws.
- Consequence: the note says no notes matched, when in fact memory could not be used. This needs two faults at the same time.
- Fix: treat an isLocked failure as unknown, and report 'down' rather than 'empty' in that case.

### Informational (no action for 2.0)

- **I-a.** The 'empty' wording says "matched this question" while the primer query is project-level rather than the literal question. The wording is approved verbatim, and it is accurate enough, so leave it.
- **I-b.** On POSIX an agent that calls `setsid` escapes the group kill (Ruling 7 territory). WPA2 does not address it and was not asked to.

## Test quality

- `primerCache.test.ts` hits the I2 races directly: a clear mid-build, an invalidate mid-build, the forced-warm resurrection, the lock. These are real interleavings with controlled promises, not mocks of the code under test.
- `askPrimer.test.ts` covers the order of reasons: empty, white space, a cancel during the lock check, and waiting through a lock.
- The e2e note step drives both 'locked' and 'empty' through the real app and the lockable mock host, and checks that the note sits inside the panel.
- `askCancel.process.test.ts` uses real processes. On POSIX it asserts something real (the orphan dies, and the ask settles within 10 s). On Windows it asserts the settle bound and pins the limitation. See M7 on the sleeps.
- Missing: a synchronously throwing build (M3) and a failing recent lane with an empty search (M6).
