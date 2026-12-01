# WP4a re-review 3 (fix round 3, 6ddb0c39..9d8eca9b)

### Finding Verdicts

- **N1: "The map was not finished." is timed from snapAt, with an e2e assertion.** ADDRESSED.
  - `get` now calls `sweepRuns(key)` (`worldHost.ts:1012`). That uses the snapAt clock and filters to the key (`worldHost.ts:885-889`).
  - snapAt is set only when the snapshot ends with no compile running (`worldHost.ts:1096`), and it is cleared when the compile starts (`worldHost.ts:955-956`). A read that lasts more than 120 s can no longer drop the first map, and `layoutFrom` stays.
  - `provisional` no longer stores `at`.
  - The huge e2e rows sample `error` and assert that no sample after the first map has `n === null` or an error (`e2e/world-scenarios.spec.ts`, the recorder and the huge-row assertions).
  - The report shows the unit test failing on 6ddb0c39.
- **N2: each test-result source has its own budget; a missing result keeps its previous status or a neutral one, never amber, with no new wording.** ADDRESSED.
  - `readTestSources` (`testStatus.ts`) returns `{runs, complete}`.
  - On-disk reports race only an abort `stopped` promise, so reports already read are kept.
  - Main's asks go through `askWithin`, which gives null on a timeout and `[]` on a failure. They run on `RUNS_WAIT_MS`, which now lives in testStatus.ts and is re-exported by worldHost. That aligns the two clocks.
  - `runsFound` is no longer raced through `within` (`compile.ts:725`).
  - An incomplete set:
    - sets `ranOut` (`compile.ts:783`);
    - empties the `tests` hash (`compile.ts:786`), so the next complete run recomputes;
    - disables `statusScoped` (`compile.ts:790`).
  - `statusOf` with no claims keeps the previous status (`statusKept`), or otherwise returns `'built'` (`compile.ts:~799`).
  - `'built'` is existing wording: "Built · not yet checked" (`src/shared/world/cardFacts.ts:9`). It is drawn as solid, not amber (`sceneModel.ts:98-102`), and only `'gap'` is amber.
  - In `worldHost.ts:665-690`, `askRunsMain`, `askCi` and `askTranscripts` resolve null on a timeout, and a null is not cached.
- **3. The bar never sits still during reads.** ADDRESSED.
  - `readPct = 5 + floor(700·done/total)/20` (compile.ts, also used by `worldHost.ts:1085`) moves in twentieths of a point, which removes round 2's 48 s hold at one whole percent.
  - `postProgress` keeps the value monotonic (`worldHost.ts:566-570`).
  - `WorldEmptyState.tsx:47` takes the bar width from the exact pct. The text and `aria-valuenow` stay rounded.
  - The only consumer of the fractional value is WorldView's `pct < 100` check (`WorldView.tsx:873`), which is unaffected.
  - Residual: see M1.
- **4. Linking tests by name goes to the nearest folder, or through the imports.** ADDRESSED for correctness.
  - `linkTests` (`compile.ts:241-280`) keys `near` by `${stem}\0${dir}` over every folder of each member (`foldersOf`, `compile.ts:226`).
  - A test links to the unique nearest member and stops at the first folder level that has the stem. A tie gives no link.
  - Its memory cost is part of I1.
- **5. The worldKey e2e helper flake.** ADDRESSED.
  - The helper retries while `gitTopOf(dir) !== null`, with a backoff of `min(2000, 250·tries)` (`e2e/world-scenarios.spec.ts:141-142, 152-162`), instead of failing after 20 s.
  - Residual: see M2.
- **N3: the status pass is reported as "layout".** ADDRESSED. `statusById` is now computed before `progress('status', 64)`, so a slow status pass is charged to `status` in `logSlow`.
- **N4: `whenComplete` sets state after unmount.** ADDRESSED.
  - `stillHere = mountedRef.current && rootRef.current === at` is checked after `worldGet` (`WorldView.tsx:291-293`) and again after `shown`.
  - `releaseWaiters` runs on unmount through `useEffect(() => releaseWaiters, [])`.
- **N5: the world-change race before `answerGen` moves.** ADDRESSED.
  - `whenComplete` returns `Promise<boolean>`, and false on a moved root.
  - `useWorldAsk.ts` returns when `go === false || answerGen.current !== gen`.
- **N6: comment at the early return.** ADDRESSED. The comment is at the `worldGet`-failure `return true` in `whenComplete`.
- **N7: folder row needs at least 10% memory headroom (≤ 153 MB), without raising the 170 MB budget.** NOT ADDRESSED.
  - Round 3 measured 166, 164 and 165 MB, against a 153 MB target. That is 4 to 6 MB under the budget.
  - The implementer states that the target is not met. This stays open as M3.

#### Implementer concerns, judged
- **(a) Repository-row memory: 264 and 274 MB against the binding 246 MB.** This is a regression. It is open as **I1**, and I5 has regressed.
  - The report's "as in rounds 1 and 2" is inaccurate:
    - round 1 after: 220 MB;
    - round 2: 226 and 214 MB (3b ran alone and is not comparable);
    - round 3: 220, 264 and 274 MB.
  - Only the numbers from before round 1 (263 to 269 MB) were over the budget.
  - The measurement did not change, apart from one cheap `querySelector` for `error` in the recorder.
  - One new round-3 allocation sits in the status stage, which is where the trace puts the high-water: the `near` map in `linkTests` (`compile.ts:251-262`).
    - It is built for every member at every folder depth, even when the project has no tests. The huge fixture has none.
    - A scratch replay on the huge fixture's paths measured a 24.4 MB transient heap and 8.9 MB retained for 50,000 members (50,500 entries), and 7.6 MB and 3.5 MB for 20,000.
    - That is a plausible part of the +40 to 50 MB. It is not proven to be all of it, and a heap profile of the status stage is the check.
  - A cheap fix: build `near` only for the stems that test files actually use, which is nothing when there are no tests.
  - The binding goal is "no more than 20% over 205 MB". Two of three runs break it, so the goal is not met.
- **(b) One repository-row complete took 72.5 s against 60 s.** This is open as M4. The other runs were 36.9 s and up. It ran under load, and the brief requires the best result reached and where the time goes, which the report gives. It is not a defect in the diff, but the target is not met reliably.
- **(c) Manifests are still raced against the 16 s window** (`compile.ts:723`). This is M5. The bound holds, and a late manifest costs only the runtime names for that compile. It is the same pattern N2 fixed for test results, so give it the same treatment or document it.
- **(d) A building with no results shows the 'built' wording.** This is acceptable. It is existing wording, "Built · not yet checked" (`cardFacts.ts:9`), and it is true: the building is not checked yet. It needs no sign-off.
- **(e) The CRLF to LF rewrite of worldFirstMap.test.ts inside a feature commit.** Confirmed, and it is M6.
  - Commit 160ef48f turned the file from 554 CR to 0 (6ddb0c39 had 520).
  - The diff is 1,087 lines. With `-w` it is 53 (50 added, 3 removed), and that is the real change.
  - LF matches the repository's convention (`core.autocrlf=false`, and the other world tests are LF), so the result is right.
  - The cost is blame noise. The rewrite should also have been a separate commit, so the reviewed content could be read without `-w`.

### New Breakage in the Fix Diff

- **I1 (Important): the repository row's world process is over its memory budget.**
  - Two of three runs: 264 and 274 MB, against 246 MB.
  - The likely contributor is the `near` map, which `linkTests` builds unconditionally (`compile.ts:251-262`, about 24 MB transient at 50k members).
  - Details are under concern (a).
- **M1 (Minor): the read stage has no heartbeat.**
  - Twentieths remove the long hold, but a stall inside the reads still shows no movement. Run 1 had 5.9 s at 6.85 to 6.9.
  - The status and labelling stages beat every `STATUS_BEAT_MS` = 2 s. The read stage does not.
  - With goal 5 ("never sits still") in mind, a timer beat below the next twentieth would close it.
- **M2 (Minor): the worldKey helper retries without a bound and with no message** (`e2e/world-scenarios.spec.ts:141`).
  - If the app never answers, the test runs until Playwright's own timeout. The failure then reads as a generic timeout rather than "gitFindRoot never answered for <dir>".
  - Cap the tries below the test timeout and throw a clear error.
- **M3 (Minor): N7 is still open.** The folder row's headroom is 4 to 6 MB against the 17 MB target (166, 164 and 165 MB against 170).
- **M4 (Minor): the complete time was 72.5 s on one repository-row run,** against the 60 s target.
- **M5 (Minor): manifests are still raced through `within`** (`compile.ts:723`).
- **M6 (Minor, process): the whole-file line-ending rewrite inside feature commit 160ef48f** (`tests/electron/worldFirstMap.test.ts`).
- **M7 (Minor): `near` is built even when the snapshot has no test files** (`compile.ts:251`). This is wasted work and memory for every project without tests. I list it apart from I1 because it holds even if the profile puts the regression elsewhere.

### Out-of-Scope Observations

- `whenComplete`'s immediate `return true`, when the stored doc is already complete, does not check `stillHere()`. This is a narrow race that predates the round: the root changes between the call and the return. `answerGen` in `useWorldAsk` covers most of it.
- The coverage claims (main 1,411 and renderer 1,140 passed, 100% on the changed files) were not re-run here. The report names the covering files and shows the output, and the diff's new branches each have a test that the report shows failing without its fix.

### Verdict

**Fix round:** Findings remain open.
- I1: the repository row's world-process memory is over the binding 246 MB budget in 2 of 3 runs. This is a regression from round 2 (I5 regressed).
- M3: N7, the folder-row headroom.
- M1, M2, M4, M5, M6 and M7, all Minor.

Counts: Critical 0, Important 1, Minor 7.
