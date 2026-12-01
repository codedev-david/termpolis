### Task 3: Token cost is visible (#14)

**Files:**
- Create: `src/shared/world/tokens.ts`
- Modify: `src/shared/world/types.ts` (`AskResult`, `DesignDraftResult`, `DesignRefineResult`, `WorldDoc`)
- Modify: `src/main/world/askRunner.ts`, `src/main/world/designer.ts`, `src/main/world/label.ts` (`labelWorld`, `Labels`), `src/main/world/compile.ts` (copies `labels.tokens`)
- Modify: `src/renderer/src/components/World/useWorldAsk.ts`, `WorldAsk.tsx`, `WorldToolbar.tsx`, `src/renderer/src/components/SettingsPane/LumopolisSettings.tsx`
- Test: `tests/shared/worldTokens.test.ts`, `tests/electron/worldAskRunner.test.ts`, `tests/electron/worldDesigner.test.ts`, `tests/electron/worldLabel.test.ts`, `tests/electron/worldCompile.test.ts`, `tests/renderer/world/WorldAsk.test.tsx`, `tests/renderer/world/WorldView.test.tsx`, `tests/components/LumopolisSettings.test.tsx`

**Interfaces:**
- Produces:
  - `estimateTokens(text: string): number`, which is `Math.ceil(text.length / 4)`.
  - `formatTokens(n: number): string`:
    - `0` gives `'no tokens'`;
    - `840` gives `'about 840 tokens'`;
    - `3150` gives `'about 3.2k tokens'`;
    - `1_250_000` gives `'about 1.3M tokens'`.
  - The `ok` arm of `AskResult` adds `tokens: number`.
  - `DesignDraftResult` and `DesignRefineResult` add `tokens: number`.
  - `Labels.tokens: number` counts only model calls that missed the cache, prompt plus reply.
  - `WorldDoc.labelTokens?: number` (optional, so saved worlds stay valid).
- Ruling: the CLIs do not report usage in the text mode that `runHeadless` uses. Every figure is therefore an estimate, and the copy always says "about".

- [ ] **Step 1: Write the failing tests**

```ts
test('formatTokens', () => { expect(formatTokens(0)).toBe('no tokens'); expect(formatTokens(3150)).toBe('about 3.2k tokens') })
test('askRunner reports tokens = estimate(prompt) + estimate(output)', ...)  // exec stub returns output 'x'.repeat(400) => tokens >= 100
test('labelWorld counts only uncached calls', ...)  // second run with a warm cache => tokens === 0
test('compile copies labels.tokens to doc.labelTokens', ...)
test('the Ask bar shows "This answer: about 1.0k tokens · this session: about 2.0k tokens" after two answers', ...) // testid world-ask-cost
test('the toolbar shows "Describing parts: about 42k tokens on the last update", or "cached, no tokens" at 0, and nothing while labelling is off', ...) // testid world-label-cost
test('Settings › Lumopolis explains the cost', () => expect(screen.getByText(/Lumopolis shows an estimate after each one/)).toBeInTheDocument())
```

Settings copy, exactly: `Describing parts and asking questions use tokens on your own agent account. Lumopolis shows an estimate after each one.`

- [ ] **Step 2: Run them and see them fail.** Run `V` on the eight files. Expected: FAIL.
- [ ] **Step 3: Implement it.** `useWorldAsk` keeps `sessionTokens`, which resets when the world key changes. The design's Ask bar shows the same line, using the design results' `tokens`.
- [ ] **Step 4: Run the tests and see them pass.** Run `COV` and `TSC`. Expected: PASS at 100%.
- [ ] **Step 5: Commit** with the message `lumopolis: show the estimated token cost of labelling, questions and designs`

---

