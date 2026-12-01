### Task 5: Cards to the spec: claims, states, evidence, tech chips, person confirm (#47 claims, #139, #49, #65, #76, #138)

**Files:**
- Modify: `src/shared/world/types.ts` (`Building`, `WorldEdge`, `District`, `EvidenceKind`)
- Modify: `src/shared/world/validate.ts` (old docs get defaults)
- Create: `src/main/world/annotations.ts`
- Modify: `src/main/world/compile.ts` (observed and verified claims, merged annotations)
- Modify: `src/main/world/testStatus.ts` (exports `testClaims`)
- Modify: `src/main/world/worldClient.ts`, `worldHost.ts`, `ipc.ts` (`world:annotate`)
- Modify: `src/renderer/src/world/engine/cards.ts` (`STATUS`, `claims`, evidence links)
- Modify: `src/renderer/src/components/World/WorldCard.tsx` (`onClick` for `[data-tech]`, `[data-confirm]` and `[data-evidence]`)
- Modify: `src/renderer/src/components/World/WorldView.tsx` (`openTech`)
- Modify: `src/preload/index.ts` (`worldAnnotate`)
- Test: `tests/shared/worldValidate.test.ts`, `tests/electron/worldAnnotations.test.ts`, `tests/electron/worldCompile.test.ts`, `tests/electron/worldTestStatus.test.ts`, `tests/electron/worldIpc.test.ts`, `tests/renderer/world/cards.test.ts`, `tests/renderer/world/WorldParts.test.tsx`, `e2e/world-view.spec.ts`

**Interfaces:**
- Produces:
  - `Building.claims: Claim[]` and `WorldEdge.claims: Claim[]`: the item's facts beyond `how` and `why` (observed, verified and annotations).
  - `Building.nameState: 'observed' | 'inferred'` and `District.nameState: 'observed' | 'inferred'`. `validate` defaults a missing `claims` to `[]` and a missing `nameState` to `'observed'`.
  - `EvidenceKind` adds `'person'`.
  - `annotations.ts`:
    - `MAX_ANNOTATION_TEXT = 400`, `MAX_ANNOTATION_EVIDENCE = 8`, `MAX_ANNOTATIONS_PER_ITEM = 20`
    - `createAnnotationStore(dir: string): { list(key: string): Promise<Record<string, Claim[]>>; add(key: string, itemId: string, claim: Claim): Promise<void> }`, kept in `<userData>/world/annotations/<hash(key)>.json` and written with async fs
  - `testClaims(members: string[], runs: TestRun[], testsByMember: Record<string, string[]>): Claim[]`:
    - all linked runs passed: `{ text: 'Its N linked tests passed', state: 'verified', evidence: test refs }`;
    - some failed: `{ text: 'F of N linked tests failed', state: 'observed' }`;
    - no runs: `[]`.
  - Compile adds an observed claim to each edge, `{ text: 'Seen in code', state: 'observed', evidence: [{ kind: 'file', ref: '<file>:<line>' }] }` (up to 3), and merges the annotations by item id.
  - `WorldClient.annotate(key: string, itemId: string, claim: Claim): Promise<WorldDoc>`, which rejects an unknown id with `'No part with that id.'`.
  - IPC `world:annotate {key, itemId, text}` stores `{ text, state: 'verified', evidence: [{ kind: 'person', ref: 'confirmed in Lumopolis' }] }`.
  - `cards.ts`:
    - `STATUS.gap` becomes `'Built · no test results yet'`;
    - every claim renders `<li class="claim" data-state="<state>">text <span class="state">observed|inferred|verified|proposed</span> <button data-evidence="<i>">evidence</button></li>`;
    - an inferred claim gets `<button data-confirm="<itemId>|<claim index>">Confirm</button>`;
    - an AI-named item shows `(name suggested by AI)`.
  - `WorldCard` props add `onTech(techId: string): void`, `onConfirm(itemId: string, text: string): void` and `onEvidence(ev: Evidence): void`.
  - `WorldView.openTech(techId)` runs `viewer.apply({ type: 'openCard', id: 'tech:' + techId })` and `viewer.apply({ type: 'highlight', ids: usesTech(doc, techId) })`.

- [ ] **Step 1: Write the failing tests**

```ts
test('validate fills claims [] and nameState observed on a world saved before this plan', () => {
  const old = loadFixture('world.min.json'); for (const b of old.buildings) { delete (b as any).claims; delete (b as any).nameState }
  const v = validateWorld(old); expect(v.ok).toBe(true); expect(v.doc.buildings[0].claims).toEqual([])
})
test('testClaims: all passed => one verified claim citing the tests; none => []; one failed => observed "1 of 2 linked tests failed"', ...)
test('annotation store caps text at 400 and evidence at 8, keeps 20 per item, and survives a corrupt file', ...)
test('compile merges stored annotations into the item claims and adds Seen in code claims to edges', ...)
test('cards: the gap status reads "Built · no test results yet"', ...)
test('cards: each claim shows its state and an evidence button; inferred claims have Confirm', ...)
test('WorldCard: clicking a chip calls onTech("electron"); Confirm calls onConfirm; evidence calls onEvidence', ...)
test('WorldView: a chip opens the tech card and highlights every building that uses it', ...)
test('world:annotate on an unknown id answers "No part with that id."', ...)
```

Add e2e test `8. clicking a technology chip opens its glossary card and lights up every use` to `world-view.spec.ts`. It opens a building card, clicks its first `[data-tech]` chip, and expects the card title to match the glossary term and `drawn()` to report highlighted ids of 2 or more. (Add `highlighted: string[]` to `WorldDrawn` here.)

- [ ] **Step 2: Run them and see them fail.** Run `V` on the seven unit files. Expected: FAIL.
- [ ] **Step 3: Implement it.** Evidence opens in the existing evidence panel that `WorldAnswer` uses: one shared `EvidenceView`, moved out of `WorldAnswer.tsx` into `src/renderer/src/components/World/EvidenceView.tsx` (add it to the Files list). Confirm calls `worldAnnotate`, and the pane reloads the returned doc.
- [ ] **Step 4: Run the tests and see them pass.** Run `COV`, `TSC`, then `E2E e2e/world-view.spec.ts`. Expected: PASS at 100%.
- [ ] **Step 5: Commit** with the message `lumopolis: cards show claim states and evidence, chips open the glossary, a person can confirm`

---

