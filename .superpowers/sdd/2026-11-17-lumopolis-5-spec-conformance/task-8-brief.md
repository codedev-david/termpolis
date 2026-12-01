### Task 8: Answers play as they are read, and every claim links to parts (#99, #100, #5)

**Files:**
- Modify: `src/shared/world/answerProtocol.ts` (`[A<n>]` markers, `WorldAnswer.steps`)
- Create: `src/shared/world/evidenceLinks.ts`
- Modify: `src/renderer/src/components/World/useWorldAsk.ts:121` (reveal and play, replacing play-after)
- Modify: `src/renderer/src/components/World/WorldAnswer.tsx` (progressive text, chips that name parts)
- Test: `tests/shared/worldAnswerProtocol.test.ts`, `tests/shared/worldEvidenceLinks.test.ts`, `tests/renderer/world/useWorldAsk.test.ts`, `tests/renderer/world/WorldAsk.test.tsx`, `e2e/world-ask.spec.ts`, `e2e/mocks/mock-claude.cjs`

**Interfaces:**
- Consumes: `WorldAnswer.unsupported` (Task 2), `Building.claims` (Task 5).
- Produces:
  - `ANSWER_PROTOCOL` adds: `Put [A<n>] in your text where step n (1-based) should play.`
  - `WorldAnswer.sentences: { text: string; actions: number[] }[]`. The text is split on sentence ends. Each `[A<n>]` attaches action n-1 to the sentence it sits in, and the marker is removed from the text. Unmarked actions attach to the last sentence.
  - `REVEAL_MS_PER_WORD = 70`, `MIN_SENTENCE_MS = 600`.
  - `itemsForEvidence(doc: WorldDoc, ev: Evidence): string[]`: building ids whose members include the file part of `ev.ref`, or whose `how`, `why` or `claims` cite that ref, plus edge ids whose claims cite it.
  - `AskResult.cited` values gain `items: string[]`, filled in `askRunner`.
- Ruling: `runHeadless` returns the whole answer at once. So "as the text appears" works like this: the pane reveals the answer one sentence at a time at reading pace, and plays each sentence's actions as that sentence appears. Spec §5.6 is satisfied with no streaming CLI output, and Task 16 notes this in the spec.

- [ ] **Step 1: Write the failing tests**

```ts
test('[A1] and [A2] markers attach steps to their sentences and are removed from the text', () => {
  const a = parseAnswer('Typing goes to the PTY host. [A1] It then reaches the agent. [A2]\n```world-actions\n[{"type":"focus","ids":["b1"]},{"type":"flow","edgeIds":["e1"]}]\n```', doc, labels)
  expect(a.sentences).toEqual([{ text: 'Typing goes to the PTY host.', actions: [0] }, { text: 'It then reaches the agent.', actions: [1] }])
})
test('an out-of-range [A9] is dropped and counted', ...)
test('itemsForEvidence: a file ref maps to the building holding that file; a claim ref maps to its edge', ...)
test('useWorldAsk reveals sentence 1, plays focus b1, then after the reveal time sentence 2 and flow e1', ...) // fake timers: viewer.apply call order interleaved with revealed count
test('a new question during the reveal stops it and plays nothing more from the old answer', ...)
test('an evidence chip reads "E1 · <part name>" and clicking it opens that part and highlights its items', ...)
```

Add e2e test `6. the camera moves while the answer is still being revealed` to `world-ask.spec.ts`. The mock answer has two sentences with `[A1]` and `[A2]`. The test expects `drawn().highlighted` to hold the first id while the second sentence is not yet in the DOM.

- [ ] **Step 2: Run them and see them fail.** Run `V` on the four unit files. Expected: FAIL.
- [ ] **Step 3: Implement it.** Reveal time per sentence is `max(MIN_SENTENCE_MS, words * REVEAL_MS_PER_WORD)`, or 0 with reduced motion. "Replay" replays the same schedule.
- [ ] **Step 4: Run the tests and see them pass.** Run `COV`, `TSC`, then `E2E e2e/world-ask.spec.ts`. Expected: PASS at 100%.
- [ ] **Step 5: Commit** with the message `lumopolis: answers play as they are read and every cited claim opens its parts`

---

