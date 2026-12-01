# Task 7 review (f5853e2b..3f1d29ff)

### Spec Compliance
- ✅ Spec compliant. Every binding requirement is met.
  - `ASK_TOKEN_BUDGET` is 3000 and `MAX_SUMMARY_TOKENS` is 300 (askContext.ts:11-16). `fits` uses `estimateTokens`, which is `ceil(len/4)`. `trimFront` cuts at 300*4 characters, so the summary is exactly 300 tokens.
  - The PROPOSAL section holds the title, summary claims (with evidence labels), planned parts and, when `reconcile` exists, missing parts. It sits after DETAIL and ahead of OTHER (`render`).
  - The drop order is OTHER, then PROPOSAL, then DETAIL (the `tries` list, with the `fitNames` binary search for OTHER). ROLE, the protocol, the question and the summary core are never touched. The test checks `endsWith(ANSWER_PROTOCOL)`, so Task 2's honesty rule and fog step survive.
  - The runner resolves `req.proposalId` against `doc.layers.plan`. An unknown id or none sends no proposal (askRunner.ts, and a test for all three cases).
  - Ruling P4 is met: `proposalField` in ipc.ts whitelists a non-empty string of at most 128 characters. The test covers '', 129 characters, 7, null and the 128-character boundary.
  - The pane sends `doc.layers.plan.find(p => p.reconcile)?.id` as the Task 10 stand-in. The hook reads it through a ref, so `ask` is not recreated.
  - Mic:
    - pointerdown and pointerup go through `tapOrHoldKeydownAction` and `tapOrHoldKeyupAction` and drive `start` and `stop`.
    - `toggle` and `tapSpace` modes, and a voice with no `start`/`stop`, toggle on click.
    - Pointer capture is used, a non-primary button is ignored, and pointercancel is handled.
    - A click with `detail === 0` (keyboard) toggles.
    - The tests cover each of these cases.
- ⚠️ Not verifiable from the diff: whether the plan layer is always present (`doc.layers.plan`, used without a guard in WorldAsk.tsx and the runner). Only the types guarantee it.

### Strengths
- The fit logic is small and reuses `fitNames`.
- Evidence labels are shared across DETAIL and PROPOSAL, so the EVIDENCE block cites proposal claims.
- The tests exercise real behavior, including a 2,000-building world, the drop order and the ipc boundaries.
- The mic handler is a thin wrapper over the pure helpers, and the stop-tap path does not leave a stale press.

### Implementer concerns, judged
- **Two changed assertions: justified.** The old code demoted detail while keeping every name, which contradicts the required "OTHER first, then PROPOSAL, then DETAIL". "A selected building keeps its detail while names are cut" is the required behavior. Detail demotion and priority are still asserted in the 60-building test, so nothing real was weakened.
- **`MAX_PROMPT_CHARS` and `MAX_SUMMARY_CHARS` kept as derived exports: acceptable.** `designer.ts:15,121,135` imports them, and the values equal the old 12000 and 1200. See Minor 1.
- **`shared/world` coverage not re-run: low risk.** The only change there is a type-only optional field in types.ts. Tokens and the other runtime code are untouched.

### Issues
#### Critical
None.
#### Important
None.
#### Minor
1. `designer.ts` still measures its prompt and summary in characters through the derived constants. This is fine for now, but the designer is not on the token budget and the constants are a leftover bridge. Move it to `estimateTokens` when Task 8 or 9 touches it.
2. WorldAsk.tsx:332-347: `pressAt` stays non-null if the button becomes `disabled` mid-press and no pointerup arrives. After that every press returns 'none' until the component remounts. Rare, but clearing `pressAt` in an effect when `disabled` flips on (or on pointer lostcapture) would close it.
3. WorldAsk.tsx:342 (`onPointerCancel`): a short cancel (under the tap threshold, for example a touch scroll taking the gesture) leaves the mic live and hands-free. The ruling says cancel stops a hold, so this is compliant. Stopping on any cancel would be safer for a live mic.
4. Test titles in worldAskContext.test.ts still say "12000 chars" and assert `length < 12000` (lines 500 and 521 of the diff). The check is equivalent but stale in wording.

### Assessment
**Task quality:** Approved

**Reasoning:** Requirements are met and tested, the drop order is correct and the P4 whitelist is in place. The remaining points are small edge cases around the mic and a leftover character-based constant.
