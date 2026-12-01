# Task 8 review (9a5b7d5e..39bfdd1e)

### Spec Compliance
- ✅ Spec compliant, with one literal deviation judged acceptable (concern 1).
- Verified against the diff:
  - ANSWER_PROTOCOL carries the exact `[A<n>]` line (answerProtocol.ts:658).
  - REVEAL_MS_PER_WORD=70, MIN_SENTENCE_MS=600; `revealMs` = max(600, words*70), 0 when reduced (answerProtocol.ts:662-667).
  - `WorldAnswer.sentences` has the specified shape; markers are stripped from text and sentences.
  - Unmarked steps attach to the last sentence.
  - P8 holds: `slots` maps raw index to valid index or -1. A dropped step's marker and an out-of-range `[A9]` attach nothing and bump `dropped`. Both are tested (worldAnswerProtocol.test: "[A9]", "indexes the raw steps").
  - `AskResult.cited` values gain `items`, filled in askRunner.ts via `itemsForEvidence`.
  - The pane reveals sentence by sentence and plays each sentence's actions as it appears (useWorldAsk.ts `reveal`).
  - A new question, replay, dismiss, root change and unmount all call `clearTimers`.
  - Replay re-runs `reveal`, so it replays the same schedule.
  - The chip reads "E1 · name". Clicking it opens the part, then highlights its items.
  - e2e numbering follows the ruling: test 6 is the reveal test, 7 is the console check and is last, and the chip describe sits before it (skipped on win32).
  - Earlier behaviour is kept: the fog reset, unsupported/uncited notes, and the Task 7 proposal id and token budget.
- ⚠️ Not verifiable from the diff: the 100% coverage claim and the e2e pass. Both rest on the report.

### Strengths
- The raw-index slot design is clean, and the dropped-marker accounting is explicit and tested.
- `clearTimers` is the single teardown path. It bumps `playGen`, so a stale play cannot clear `playing`.
- The fake-timer tests check exact boundaries (599/600 ms, the 600 ms floor) and the old-answer-never-plays case.
- The e2e test is deterministic: a long question holds sentence 2 back about 4 s. It resets `reducedMotion` at the end.
- The console check is now last and covers the chip run too (`splice(before)` keeps the earlier errors).

### Issues
#### Critical
None.
#### Important
None.
#### Minor
1. WorldAnswer.tsx:283. The revealed text is `sentences.map(text).join(' ')`, so the paragraph breaks and newlines in `answer.text` are lost in a `whitespace-pre-wrap` pane. The old pane kept them. The protocol asks for under 150 words, so the impact is small. Fix: keep each sentence's trailing whitespace, or join with the original separator.
2. answerProtocol.ts:752-755. Unmarked steps are appended after the marked ones in the last sentence, so the order can differ from the model's. For example, a lone `[A2]` with an unmarked step 1 plays 2 then 1. This is an edge case. Sort the last sentence's actions by index.
3. evidenceLinks.ts:11-13. `fileOf` strips from the first `:` or `#`. A Windows drive path would reduce to `C`. Refs are repo-relative, so this is theoretical.
4. e2e/world-ask.spec.ts, header. The comment still says "A fifth test, skipped on Windows", but the numbering is now 5/6/7 with the chip unnumbered. Reword it. If test 6 fails before the final `emulateMedia({ reducedMotion: null })`, the setting leaks, but test 7 does not depend on it.
5. worldAskContext.test.ts. The assertion should state its real limit instead of the bare 12000. See concern 2.

### Concerns
1. `itemsForEvidence` matching edge how and why: accept.
   - Edge `how` and `why` are `Claim[]` like building ones, and the spec says every card sentence is a Claim.
   - Matching building how and why but not edge how and why would be inconsistent.
   - The fixture's e1 cites client.ts only in `how`, and the new test relies on that.
   - It is a superset of the brief and the literal text is violated. The controller should note it in the plan.
2. The prompt at exactly 12000 chars: not a regression.
   - askContext.ts:125 tests `estimateTokens(prompt) <= ASK_TOKEN_BUDGET`, and 12000 chars is 3000 tokens, so it fits.
   - The old `<` was stricter than the real rule, so `<=` is the right check.
   - The new protocol line was included in the budgeted prompt, and the demotion assertions (b1 and b3 kept, b60 dropped) still pass.
   - Better: assert `estimateTokens(prompt) <= ASK_TOKEN_BUDGET`.
3. e2e test 6 forcing `reducedMotion: 'no-preference'`: appropriate.
   - The paced reveal can only be observed with motion on.
   - The reduced-motion path is covered by a unit test ("reduced motion reveals every sentence with no wait").
   - The test restores the setting.

### Assessment
**Task quality:** Approved (spec ✅; no Critical or Important findings; Minor items optional).
