### Task 12: Semantic zoom, instancing and level of detail (#90, #91)

**Files:**
- Modify: `src/renderer/src/world/engine/viewMath.ts` (`zoomTier`)
- Modify: `src/renderer/src/world/engine/threeRenderer.ts:530-570` (one `InstancedMesh` per floor material; tier visibility)
- Modify: `src/renderer/src/world/engine/createWorldViewer.ts` (`WorldDrawn.tier`, `WorldDrawn.drawCalls`)
- Test: `tests/renderer/world/viewMath.test.ts`, `e2e/world-visual.spec.ts`

**Interfaces:**
- Produces:
  - `ZOOM_FAR = 0.25`, `ZOOM_NEAR = 0.7`.
  - `zoomTier(zoom: number): 'districts' | 'buildings' | 'floors'`. The `zoom` value is the same one `nameBudget` takes.
    - At `districts`, buildings draw as one block per district footprint, and only district names show.
    - At `buildings`, buildings draw as single boxes, with no floor seams.
    - At `floors`, floors, floor labels and seams show.
  - `WorldDrawn.tier` and `WorldDrawn.drawCalls: number` (from `renderer.info.render.calls`).
  - Floors share geometry through `THREE.InstancedMesh`, one per (theme, look) pair.

- [ ] **Step 1: Write the failing tests**

```ts
test('zoomTier', () => { expect(zoomTier(0.1)).toBe('districts'); expect(zoomTier(0.5)).toBe('buildings'); expect(zoomTier(0.9)).toBe('floors') })
```

Add e2e test `a 600-building world draws in under 150 draw calls and changes tier with distance` to `world-visual.spec.ts`. It generates the repository with the existing `bigFiles()` generator, extended to 600 files in 12 areas. It checks that `drawn().drawCalls` is below 150 at the overview, that the overview's tier is `'districts'`, and that the tier is `'floors'` after `viewer.apply({ type: 'focus', ids: [one] })`.

- [ ] **Step 2: Run them and see them fail.** Run `V tests/renderer/world/viewMath.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement it.** Picking keeps working through `instanceId`, mapped back to the building id. Explode (double-click) temporarily swaps the exploded building to its own meshes.
- [ ] **Step 4: Run the tests and see them pass.** Run `COV`, `TSC`, then `E2E e2e/world-visual.spec.ts`, including every earlier click test in it. Expected: PASS.
- [ ] **Step 5: Commit** with the message `lumopolis: semantic zoom tiers and instanced floors for large repositories`

---

