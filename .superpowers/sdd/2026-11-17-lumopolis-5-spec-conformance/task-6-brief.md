### Task 6: Labelling honesty and richer excerpts (#60, #62, #61 excerpts)

**Files:**
- Modify: `src/main/world/label.ts:209-301` (citations for every field; AI names marked) and `:79-112` (excerpts)
- Modify: `src/main/world/labelPrompt.ts` (asks for `evidence` on every field)
- Modify: `src/main/world/compile.ts` (sets `nameState` from the label)
- Modify: `src/main/world/worldClient.ts` and `worldHost.ts` (the `context` hook relayed from main)
- Modify: `src/main/index.ts` (`createWorldClient` `context` option)
- Test: `tests/electron/worldLabel.test.ts`, `tests/electron/worldCompile.test.ts`, `tests/electron/worldClient.test.ts`, `tests/electron/worldHost.test.ts`

**Interfaces:**
- Consumes: `Building.nameState` and `District.nameState` (Task 5).
- Produces:
  - `LabelDeps.context?: (members: string[]) => Promise<Evidence[]>`, which returns:
    - commit subjects (`kind: 'commit'`, `ref: <sha7>`, excerpt the subject; at most 5 per building, from `git log -n 5 --format=%h%x09%s -- <top 3 members>` via `safeGitAsync`);
    - docs lines (`kind: 'file'`, `.md` files whose text names a member's base name; at most 3);
    - memory decisions (`kind: 'memory'`, the top 3 from the brain's search for the building's code name with kind `decision`).
    - The total stays inside `BATCH_EXCERPT_BUDGET`.
  - Every label field (`name`, `subtitle`, `techLabel`, `rate`, `cargo`, `stack`, `glossary` lines) is now `{ value, evidence: string[] }`. A field with no valid citation keeps its code-derived value.
  - `BuildingLabel.nameInferred: boolean`, true when the AI's name replaced the code name.
  - `CreateWorldClientOptions.context?: (root: string, members: string[]) => Promise<Evidence[]>`.

- [ ] **Step 1: Write the failing tests**

```ts
test('an uncited name, subtitle, techLabel, rate, cargo, stack or glossary line is dropped for the code-derived value', ...)
test('a cited AI rename sets nameInferred, and compile sets nameState "inferred"', ...)
test('the batch prompt carries commit, docs and memory evidence from context, within BATCH_EXCERPT_BUDGET', ...)
test('a context hook that throws or times out labels from file excerpts alone', ...)
test('worldClient relays context requests from the host to the main-side hook', ...)
```

- [ ] **Step 2: Run them and see them fail.** Run `V` on the four files. Expected: FAIL.
- [ ] **Step 3: Implement it.** The label cache hash includes the context evidence refs, so a new commit relabels only the buildings it touches. Bump the label cache version constant in `label.ts`, so cached replies from before this task (which have no citations) are not reused.
- [ ] **Step 4: Run the tests and see them pass.** Run `COV` and `TSC`. Expected: PASS at 100%.
- [ ] **Step 5: Commit** with the message `lumopolis: labelling cites every field, marks AI names, and reads commits, docs and decisions`

---

