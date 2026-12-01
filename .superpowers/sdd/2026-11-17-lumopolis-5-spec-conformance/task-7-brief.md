### Task 7: Asking: active proposal, token budget, tap-or-hold voice (#95, #94)

**Files:**
- Modify: `src/main/world/askContext.ts` (`MAX_PROMPT_CHARS` and `MAX_SUMMARY_CHARS` give way to token budgets; new PROPOSAL section)
- Modify: `src/shared/world/types.ts` (`AskRequest.proposalId?: string`)
- Modify: `src/main/world/askRunner.ts` (passes the proposal)
- Modify: `src/renderer/src/components/World/useWorldAsk.ts` (sends `proposalId`) and `WorldAsk.tsx` (mic pointer events)
- Test: `tests/electron/worldAskContext.test.ts`, `tests/electron/worldAskRunner.test.ts`, `tests/renderer/world/WorldAsk.test.tsx`, `tests/renderer/world/useWorldAsk.test.ts`

**Interfaces:**
- Consumes: `estimateTokens` (Task 3), and the selected proposal id from Task 10's `LayerState.proposal`. Until Task 10 lands, use the linked design's proposal: the one with `reconcile`.
- Produces:
  - `ASK_TOKEN_BUDGET = 3000` and `MAX_SUMMARY_TOKENS = 300`.
  - `AskInput.proposal?: Proposal`, rendered as a `PROPOSAL` section (title, summary claims, and the planned and missing part names) ahead of `OTHER`.
  - `fitNames` trims on `estimateTokens`.
  - `WorldAsk` mic button: `onPointerDown` → `tapOrHoldKeydownAction({ listening, pressActive, repeat: false })`, and `onPointerUp` → `tapOrHoldKeyupAction({ pressActive, heldMs })` from `src/renderer/src/lib/voice/voicePipeline.ts`, which drive `mic.start()` and `mic.stop()`. When `voiceSettings.pushToTalkMode` is `'toggle'` or `'tapSpace'`, a click toggles as it does today.

- [ ] **Step 1: Write the failing tests**

```ts
test('the prompt never exceeds ASK_TOKEN_BUDGET tokens on a 2,000-building world', () => expect(estimateTokens(buildAskPrompt(big).prompt)).toBeLessThanOrEqual(3000))
test('the summary is cut at MAX_SUMMARY_TOKENS', ...)
test('an active proposal is in the prompt as a PROPOSAL section, with its missing parts named', ...)
test('the runner looks up request.proposalId in the doc; an unknown id sends no proposal', ...)
test('holding the mic 600 ms records and stops on release; a 100 ms tap starts and the next tap stops', ...) // fake timers, mic stub start/stop calls
test('in toggle mode a click toggles', ...)
```

- [ ] **Step 2: Run them and see them fail.** Run `V` on the four files. Expected: FAIL.
- [ ] **Step 3: Implement it.** Keep the existing order in which sections are dropped when the budget runs short (OTHER first, then DETAIL). PROPOSAL is dropped after OTHER and before DETAIL.
- [ ] **Step 4: Run the tests and see them pass.** Run `COV` and `TSC`. Expected: PASS at 100%.
- [ ] **Step 5: Commit** with the message `lumopolis: questions carry the active proposal within a token budget; hold-to-talk voice`

---

