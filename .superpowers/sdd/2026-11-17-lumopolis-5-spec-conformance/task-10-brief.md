### Task 10: Plan versus built: changed outline, removed fade, proposal selector (#71, #4, #82)

**Files:**
- Modify: `src/shared/world/types.ts` (`Proposal.removes?: string[]`)
- Modify: `src/shared/world/reconcile.ts` (`PlanReconcile.changed`)
- Modify: `src/shared/world/designPatch.ts` (op `removePart`, which writes `removes`)
- Modify: `src/renderer/src/world/engine/sceneModel.ts` (`SceneBuilding.outline`, look `'fading'`, `LayerState.proposal`)
- Modify: `src/renderer/src/world/engine/threeRenderer.ts` (outline wireframe around the solid; fading opacity loop) and `createWorldViewer.ts` (`setLayers({ proposal })`)
- Modify: `src/renderer/src/components/World/WorldToolbar.tsx` (proposal select, testid `world-proposal`)
- Test: `tests/shared/worldReconcile.test.ts`, `tests/shared/worldDesignPatch.test.ts`, `tests/renderer/world/sceneModel.test.ts`, `tests/renderer/world/WorldView.test.tsx`, `e2e/lumopolis-sources.spec.ts`

**Interfaces:**
- Produces:
  - `PlanReconcile.changed: string[]`: built ids matched by a plan part whose members, floors or tech differ.
  - `Proposal.removes?: string[]`: built ids the proposal takes away.
  - `LayerState.proposal: string | null`. `null` means none. The default is the linked design's proposal id, when one exists.
  - `SceneBuilding.outline: boolean` (a wireframe shell 8% larger around a solid building) and `Look` adds `'fading'`.
  - `WorldDrawn` adds `outlined: string[]` and `fading: string[]`.
  - The toolbar's `<select data-testid="world-proposal">` offers "No proposal", then each `doc.layers.plan` proposal by title.

- [ ] **Step 1: Write the failing tests**

```ts
test('reconcile marks a matched part with different members as changed', ...)
test('designPatch removePart adds the built id to removes; an unknown id is skipped and counted', ...)
test('sceneModel: changed => solid with outline; removes => fading; new => wireframe; done => solid without outline', ...)
test('choosing "No proposal" hides the wireframes, outlines and fades; choosing a proposal shows them', ...)
test('the selector lists every plan proposal and defaults to the linked design', ...)
```

Extend e2e test `4.` in `lumopolis-sources.spec.ts`. After the first file arrives, change a matched part's files, and expect `drawn().outlined` to contain it. A design refine "remove <part>" then puts that part in `drawn().fading`.

- [ ] **Step 2: Run them and see them fail.** Run `V` on the four unit files. Expected: FAIL.
- [ ] **Step 3: Implement it.** The fade is an opacity pulse between 0.15 and 0.45 at 0.5 Hz, held at 0.3 with reduced motion. The outline uses the theme's proposed colour.
- [ ] **Step 4: Run the tests and see them pass.** Run `COV`, `TSC`, then `E2E e2e/lumopolis-sources.spec.ts`. Expected: PASS at 100%.
- [ ] **Step 5: Commit** with the message `lumopolis: changed parts get an outline, removed parts fade, and a proposal selector`

---

