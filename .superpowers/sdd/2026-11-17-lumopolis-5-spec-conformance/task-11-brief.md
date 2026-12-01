### Task 11: Legend shapes, dashed guesses, data-driven width and heat, reduced motion (#30, #35, #10, #130, #45)

**Files:**
- Modify: `src/renderer/src/world/engine/sceneModel.ts:41-79,151` (`conduitStyle`, dash rule, heat)
- Modify: `src/renderer/src/components/World/WorldLegend.tsx:66-87` (inline SVG shape per cargo, copy for dashed lines)
- Modify: `src/renderer/src/world/engine/threeRenderer.ts:1352-1372` (gate motion on reduced motion; `motionState`)
- Modify: `src/renderer/src/world/engine/createWorldViewer.ts` (`WorldDrawn.visual`)
- Test: `tests/renderer/world/sceneModel.test.ts`, `tests/renderer/world/WorldLegend.test.tsx`, `e2e/world-engine.spec.ts`

**Interfaces:**
- Produces:
  - `conduitStyle(doc, edge, live?: Record<string, { rate?: number; latencyMs?: number }>): { width: number; color: string; dashed: boolean }`:
    - width is `clamp(0.04 + 0.02 * log2(1 + rate), 0.04, 0.2)`, where `rate` is the live rate, or else the number parsed from `edge.rate`, or else 1;
    - `dashed` is true when the edge touches a proposed part, or when `isMostlyInferred(edge)` holds, or when the edge has no observed claim.
  - `SceneBuilding.heat: number` (0..1, from `live[id].latencyMs / 1000`, clamped; 0 with no live data). `doc.layers.live` is read as that record when it is shaped right, and ignored otherwise.
  - `WorldDrawnVisual = { ringAngle: number; fogDrift: number; wirePulse: number; selectionRingAngle: number }`, and `WorldDrawn.visual: WorldDrawnVisual`. Task 16 extends it.
  - Legend: each cargo row shows an inline `<svg data-shape="cube|sphere|octa|tetra">` in its colour. Line row copy, exactly: `Dashed: planned, or a guess the code does not show`.

- [ ] **Step 1: Write the failing tests**

```ts
test('an inferred edge with no observed claim is dashed; an observed edge is solid', ...)
test('width grows with the parsed rate and with live rate, within 0.04..0.2', ...)
test('heat comes from layers.live latency; a malformed live layer gives 0', ...)
test('the legend draws each cargo shape in its colour', () => expect(container.querySelector('[data-shape="octa"]')).not.toBeNull())
```

Add e2e test `reduced motion freezes the ring, fog drift, wireframe pulse and selection ring` to `world-engine.spec.ts`. Load the harness with `reducedMotion: true` and select a verified building. Read `drawn().visual` twice, 800 ms apart, and expect all four values to be equal. Without reduced motion, `ringAngle` and `fogDrift` change.

- [ ] **Step 2: Run them and see them fail.** Run `V` on the two unit files. Expected: FAIL.
- [ ] **Step 3: Implement it.** Use the existing `reducedMotion` renderer option. Each of the four animations reads a time value that stays fixed when that option is set.
- [ ] **Step 4: Run the tests and see them pass.** Run `COV`, `TSC`, then `E2E e2e/world-engine.spec.ts`. Expected: PASS at 100%.
- [ ] **Step 5: Commit** with the message `lumopolis: the legend shows shapes, guesses are dashed, width and heat follow data, reduced motion stops all motion`

---

