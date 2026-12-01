### Task 2: Honesty rule (#101)

**Files:**
- Modify: `src/shared/world/types.ts` (`WorldAction`)
- Modify: `src/shared/world/answerProtocol.ts` (`ANSWER_PROTOCOL`, `cleanAction`, `WorldAnswer`, `parseAnswer`)
- Modify: `src/main/world/askContext.ts` (`ROLE`)
- Modify: `src/renderer/src/world/engine/sceneModel.ts` (`buildSceneModel` opts)
- Modify: `src/renderer/src/world/engine/createWorldViewer.ts` (`apply`, `WorldDrawn`)
- Modify: `src/renderer/src/components/World/WorldAnswer.tsx`
- Test: `tests/shared/worldAnswerProtocol.test.ts`, `tests/electron/worldAskContext.test.ts`, `tests/renderer/world/sceneModel.test.ts`, `tests/renderer/world/createWorldViewer.test.ts`, `tests/renderer/world/WorldAsk.test.tsx`, `e2e/world-ask.spec.ts`, `e2e/mocks/mock-claude.cjs`

**Interfaces:**
- Produces:
  - `WorldAction` adds `| { type: 'fog'; ids: string[] }`.
  - `WorldAnswer` becomes `{ text; actions; evidence; dropped; unsupported: string[]; uncited: boolean }`. `unsupported` holds the ids from fog steps. `uncited` is true when the text is not empty and carries no `[E<n>]` marker.
  - `HONESTY_RULE: string`, exported from `answerProtocol.ts`.
  - `buildSceneModel(doc, layers, opts?: { revealProposal?: string; fogged?: ReadonlySet<string> })`: an id in `fogged` gets `look: 'fog'` whatever its claims say.
  - `WorldDrawn.fogged: string[]`.

- [ ] **Step 1: Write the failing tests**

```ts
test('ANSWER_PROTOCOL carries the honesty rule and the fog step', () => {
  expect(ANSWER_PROTOCOL).toContain(HONESTY_RULE)
  expect(ANSWER_PROTOCOL).toContain('{"type":"fog","ids":[...]}')
})
test('a fog step keeps known ids, drops unknown ones and fills unsupported', () => {
  const a = parseAnswer('Nothing records why. [E1]\n```world-actions\n[{"type":"fog","ids":["b1","nope"]}]\n```', doc, labels)
  expect(a.actions).toEqual([{ type: 'fog', ids: ['b1'] }]); expect(a.unsupported).toEqual(['b1']); expect(a.dropped).toBe(1)
})
test('an answer with no [E<n>] marker is uncited', () => expect(parseAnswer('It is fast.', doc, labels).uncited).toBe(true))
test('ROLE tells the agent to say so when the evidence does not support an answer', () => expect(ROLE).toMatch(/say so/))
test('buildSceneModel: a fogged id is fog even when its claims are verified', ...)
test('viewer.apply(fog) fogs the ids until the next reset; a highlight of a fogged id keeps the fog look', () => {
  // drawn().fogged equals ['b1'] after apply fog, and after apply highlight b1; after resetView it is []
})
test('WorldAnswer shows "The evidence doesn\'t say" when unsupported is non-empty, and "This answer cites no evidence" when uncited', ...)
```

`HONESTY_RULE` text, exactly: `If the WORLD DATA and evidence do not support an answer (for example nothing records why something was built this way), say so plainly in your first sentence, do not guess, and add {"type":"fog","ids":[...]} for the parts you could not support.`

Add e2e test `5. an unsupported answer says so and leaves its building fogged` to `world-ask.spec.ts`. When the question contains `why`, `mock-claude.cjs` replies with a fog step for the first building id in the prompt. The test expects the answer text to contain "evidence doesn't say", and `__termpolis_world.drawn().fogged` to contain that id.

- [ ] **Step 2: Run them and see them fail.** Run `V` on the five unit files. Expected: FAIL.
- [ ] **Step 3: Implement it.** The viewer keeps `fogged: Set<string>`. It is cleared by `reset`, by `resetView()` and by the next `load()`. `useWorldAsk` calls `viewer.apply({ type: 'reset' })` before it plays a new answer, so an old answer's fog does not carry over to the next one.
- [ ] **Step 4: Run the tests and see them pass.** Run `COV`, `TSC`, then `E2E e2e/world-ask.spec.ts`. Expected: PASS at 100%.
- [ ] **Step 5: Commit** with the message `lumopolis: honesty rule; unsupported answers say so and stay fogged`

---

