# WP4a re-review 4 (fix round 4, 9d8eca9b..7aba1160)

Reviewed in one pass over wp4a-fix4-pkg.txt, plus reads of the code at 7aba1160 in termpolis-t2 (branch t5/wp4a, clean tree). The memory and timing numbers come from the implementer's local runs. They were not re-measured here, as the instructions say.

### Finding Verdicts

- **I1: the repository row's world process is over its 246 MB budget.** ADDRESSED.
  - Cause 1 is fixed. `linkTests` returns early when the snapshot has no test files (`compile.ts:304`). It files a member only under a stem some test uses (`compile.ts:319`).
  - The per-edge copy of the 50k-entry file set is gone. `seenInCode` takes one set, built lazily (`compile.ts:923`).
  - Cause 2, the grouping's allocation, is cut in c2062a4f (see N7).
  - The measurement did not change: the only e2e hunk in this round is `worldKey`, and the recorder is untouched.
  - Six e2e runs peaked at 218, 219, 219, 219, 221 and 224 MB. All six are under 246 MB. Round 3 measured 220, 264 and 274 MB.
  - The probe moved from +321–330 MB to +204–206 MB over the baseline.
- **M1: the read stage has no heartbeat.** ADDRESSED.
  - `readProgress` and `readBeat` (`compile.ts:131-154`) post a hundredth every `STATUS_BEAT_MS` in which no read moved the bar. The beat never reaches the next twentieth, and nothing beats below 5.
  - It is used in the compile's read loop, and stopped in a `finally` (`compile.ts:803-817`).
  - It is used in the host snapshot's `onRead` for a person's run, and stopped in a `finally` (`worldHost.ts:1066`, `1085`, `1104`).
  - I checked `readBeat`'s arithmetic, including the 1e-6 guard at 5.05 and 6.85 and the 40 → 40.01 tail.
  - The tests pin the beat sequence, that no beat comes before the first read, and that the beat stops.
  - Residual, by design: four beats (8 s), then it holds. With 32 reads in flight, only a stall of every slot reaches that point. Round 3's measured hold was 5.9 s.
- **M2: worldKey retries without a bound and without a message.** ADDRESSED.
  - The deadline is `min(30 s, timeout/3)`, after which the helper throws `gitFindRoot never answered for <dir>` (`e2e/world-scenarios.spec.ts:121`, `146`, `151`).
  - Every caller sets a timeout of 90 s or more, so the deadline is never 0.
  - The message is test-only, not user-facing.
- **M3 (N7): the folder row needs at most 153 MB.** NOT ADDRESSED. It improved, but the target is not met.
  - The folder row measured 149, 152, 154, 157, 157 and 160 MB, a median of about 155. Only 2 of 6 runs are at or below 153 MB. All are under the 170 MB budget, and round 3 measured 164 to 166.
  - The implementer states this and gives a design for the rest: group once, then a CSR grouping.
  - I checked the grouping refactor (c2062a4f) hunk by hunk and found it equivalent:
    - `Links.fold` against the old per-index maps, including the insertion order;
    - the `lastIn` family count against `familiesIn`;
    - `fin[g] === b` against `own.has(g)` in `frontDoor`, and the rank keys;
    - `bStems` taken over when the target has none, and `bTop = max(...)`;
    - `byKey`, which is read only inside `for (const b of forks)`;
    - the shared `NO_IMPORTS` and `NO_SPECS` arrays, which nothing pushes into, sorts in place or returns;
    - `nameStem` by character codes against the old regex (two capitals then lower case, all capitals, digits, the empty name);
    - the `isIgnoredPath` segment walk, including leading and double slashes.
- **M4: one repository-row complete took 72.5 s.** ADDRESSED, on measurement.
  - Twelve runs completed in 27.5 to 49.1 s, all under 60 s.
  - The stage timing puts 93 to 95% of the time in the read stage, and the longest quiet stretch was 0.5 to 1.9 s.
  - No code change targeted M4. Some of the gain over round 3 may come from lower machine load.
- **M5: manifests are still raced through `within`.** PARTIAL.
  - `within` is gone. `readManifests` (`compile.ts:233-262`) reads four at a time and keeps what was read when the window closes. A read that never returns now costs only its own names. Before, a hung manifest read stalled the compile at layout 86 with no bound, so this fix is worth having.
  - The case named in the commit and the report is not fixed: "instead of the whole manifest search being dropped when its listing ran late".
    - Reads start only after `deps.glob` resolves in full (`compile.ts:242-250`), not "as they are found".
    - When the listing is late, the race has already resolved `false` (`compile.ts:259`). `globFiles` then returns its partial list on abort, but every read sees `signal.aborted` and skips (`compile.ts:252`).
    - So a late listing still drops every manifest, as before.
  - The commit message and the report section therefore overstate the fix. See R4-1.
- **M6: the line-ending rewrite inside feature commit 160ef48f.** NOT ADDRESSED in history, but not repeated.
  - Counted from the blobs with `tr -cd '\r'`: worldReadCap.test.ts went from 489 of 489 lines CRLF to 564 of 564. worldFirstMap.test.ts stays LF (0). The other six changed files are 0 → 0.
  - `git diff --stat -w` gives 478+/157−, against 496+/175− without `-w`. That fits real changes and no churn.
  - Round 3's commit is unchanged. Fixing it would mean rewriting the branch history. It is non-blocking and left as a ledger note.
- **M7: `near` is built when the project has no test files.** ADDRESSED. See the early return at `compile.ts:304`.

### New Breakage in the Fix Diff

- **R4-1 (Minor): manifests have less time than before on a big project, and the round's account of M5 is inaccurate.**
  - Before, only the glob was raced against the 16 s window. The reads ran afterwards, one by one, after the file reads had ended, and nothing cut them short.
  - Now the glob and the reads must both finish within 16 s of compile start (`compile.ts:785`), while the 32-wide file reads compete for the libuv pool.
  - On a big repository whose tree walk takes most of the window, manifests that used to be read can now be dropped, and with them their runtime names.
  - The only signal is the log line: `ranOut` feeds only `logSlow`, at `compile.ts:761-762` and `956`.
  - The huge fixture has no manifests, so the huge rows cannot show this.
  - The commit message of 6760bc4c and the report's M5 section describe streamed reads and a fixed late-listing case. Neither exists.
- **R4-2 (Minor): the snapshot's beat timer is started before its `try`** (`worldHost.ts:1066`; the try opens a few lines later).
  - If `sweepRuns()` or `postProgress` throws in between, the interval is never stopped. Neither is likely to throw.
- **R4-3 (Minor): the worldKey cap may bring back the round-2 flake under heavy load.**
  - The cap is 30 s, against round 2's flake at 20 s. All 12 huge runs passed, so this is a watch item.

No new user-facing wording: the only new string is the e2e error. No *Sync call was added to main-process code. The `??=` sits in main-only modules on target ES2022, and nothing in the renderer imports group.ts or compile.ts. No MCP tools were added.

Check run: `node node_modules/vitest/vitest.mjs run tests/electron/worldGroup.test.ts tests/electron/worldReadCap.test.ts tests/electron/worldFirstMap.test.ts`. Result: 3 files passed, 96 of 96 tests. The coverage claim (100% on group.ts, compile.ts, worldHost.ts and repoFileList.ts) was not re-run.

### Out-of-Scope Observations

- No CI asserts the 246 MB, 170 MB or 60 s budgets. The implementer flagged this, and it is true: the huge rows only print their numbers, and no workflow sets `WORLD_SCENARIO_HUGE`.
- The first map is late on the folder row (3.2 to 3.9 s, and 11.4 s once) because `store.load` queues behind the reads in the libuv pool. That is well inside the 15 s target, but it is the same contention as R4-1.
- The `whenComplete` race from round 3 is unchanged.

### Verdict

**Fix round:** Findings remain open. No new Critical or Important breakage, and I1 is closed.
- M3 (N7): the folder row is at 149 to 160 MB, at or below 153 MB in only 2 of 6 runs.
- M5: partial. A late manifest listing still drops every manifest, and the commit and report say otherwise.
- M6: left in history, not repeated.
- New: R4-1, R4-2 and R4-3, all Minor.

Counts: Critical 0, Important 0, Minor 6 (M3, M5, M6, R4-1, R4-2, R4-3).
