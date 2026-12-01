### Task 16: Tests of the drawn result, the coverage ruling and the spec amendments (gap 29, #12, #21, #129, #132, #133, #47 rest, #136)

**Files:**
- Modify: `src/renderer/src/world/engine/threeRenderer.ts` (fills `WorldDrawnVisual`) and `createWorldViewer.ts`
- Modify: `vitest.config.ts:123-126` (removes the `createWorldViewer.ts` exclusion)
- Modify: `src/main/world/worldClient.ts:440-467` (removes the c8-ignore and tests the branch)
- Modify: `tests/renderer/world/createWorldViewer.test.ts` (brings it to 100%, with `vi.mock('../../../src/renderer/src/world/engine/threeRenderer')`)
- Create: `tests/shared/worldFacts.test.ts`
- Modify: `e2e/world-visual.spec.ts`
- Modify: `docs/superpowers/specs/2026-11-15-world-view-design.md` (§3, §5.2, §5.6, §10)

**Interfaces:**
- Consumes: `WorldDrawnVisual` (Task 11), `WorldDrawn.tier` (Task 12), `cameraState` (Task 9).
- Produces: `WorldDrawnVisual` extended with:
  - `bloom: boolean`
  - `stars: number`, `dust: number`
  - `platformSides: Record<string, number>`, `platformLights: number`
  - `floorOrder: Record<string, string[]>` (floor names, bottom to top)
  - `orbs: string[]` (externals drawn as spheres)
  - `exploded: string | null` and `explodeGap: number`
  - `flight: { active: boolean; t: number; eased: number }`
  - `lineLabels: number`

**Rulings recorded in this task:**
- **#133:** change the code. `createWorldViewer.ts` holds plain logic around a mocked renderer, so it comes under the 100% engine gate. `threeRenderer.ts` stays the one excluded drawing file, as spec §10 says.
- **#47 `twoWay`:** amend the spec. `twoWay: boolean` is the edge's direction (one or two way); renaming it changes nothing a person sees.
- **#47 `layers.built`:** amend the spec. Built items are the top-level `buildings`, `edges` and `districts`, which are the built layer.
- **#47 `built` versus `observed`:** amend the spec. `BuildStatus` keeps `built` for a solid part with failing or partial tests. Claims use the `observed` state (Task 5).
- **#136:** amend the spec. A design world stores its planned parts as top-level `proposed` buildings. Its plan shows on a project through `layers.plan` with `reconcile`. The result on screen is the same, and Plan 4's designer and Build it depend on this shape.
- **#12:** every mark maps to data. Pinned by a test that each `Look` and conduit property in `buildSceneModel` output derives from a doc field: the scene model is the same for two docs that differ only in `generatedAt`.
- **#21:** pinned by a test that `package.json` pins `three` at `0.160.0` and the lockfile resolves `node_modules/three` to `0.160.0`.
- **#129:** pinned by a test that `validateWorld` keeps a `layers.live` object unchanged.
- **#132:** pinned by a test that no file under `src/renderer/src/world/` or `src/renderer/src/components/World/` contains `fetch(`, `XMLHttpRequest`, `WebSocket` or `EventSource`.
- **Answers revealed at reading pace (Task 8) and Gemini running without the proxy (Task 4):** add these notes to spec §5.6 and §3.

- [ ] **Step 1: Write the failing tests**

```ts
// worldFacts.test.ts
test('three is pinned at 0.160.0 in package.json and the lockfile', ...)
test('validateWorld keeps layers.live as given', ...)
test('the Lumopolis renderer makes no network calls', ...)
test('the scene model depends only on world data, not on generatedAt', ...)
```

Add these to `e2e/world-visual.spec.ts`, one `test` each, on the small fixture with the neon theme at high quality:
- `double-click explodes a building floor by floor`: `exploded` is that id and `explodeGap` is above 0.
- `orbit drags and wheel zooms the camera`: the `cameraState()` position changes after a mouse drag, and its distance shrinks after `wheel(-400)`.
- `W and Q fly the camera`: the target moves along -z after holding W for 500 ms, and up after Q.
- `verified buildings carry a rotating ring`: `ringAngle` grows over 500 ms (uses a fixture with a passing vitest report).
- `bloom, starfield and dust are on`: `bloom` is true, `stars` is 1000 or more, and `dust` is above 0.
- `district platforms are hexagons with pooled light`: every `platformSides` value is 6, and `platformLights` is at least the district count.
- `floors stack in pipeline order`: `floorOrder[id]` equals the building's `floors` names in doc order.
- `externals float as orbs`: `orbs` equals `doc.externals` ids.
- `camera flights ease`: during a focus flight, sampled `eased` values rise monotonically, and the first step is smaller than the middle step.
- `label every line shows one label per edge`: `lineLabels` equals the edge count once `world-layer-allLineLabels` is on.

- [ ] **Step 2: Run them and see them fail.** Run `V tests/shared/worldFacts.test.ts`, then `COV tests/renderer/world/createWorldViewer.test.ts` with `--coverage.include=src/renderer/src/world/engine/createWorldViewer.ts`. Expected: worldFacts PASS, since it pins facts already true (a failure is a real gap: fix it in Step 3); the visual e2e tests FAIL because `drawn().visual` lacks the new fields; createWorldViewer coverage is below 100%.
- [ ] **Step 3: Implement it.**
  - Fill `WorldDrawnVisual` from the renderer's existing objects (no new drawing).
  - Add the createWorldViewer tests until it reaches 100%.
  - Remove the exclusion and the c8-ignore.
  - Write the spec amendments listed above, one sentence each, in the sections named.
- [ ] **Step 4: Run the tests and see them pass.** Run `COV` on the world folders, `TSC`, `E2E e2e/world-visual.spec.ts e2e/world-engine.spec.ts e2e/world-view.spec.ts e2e/world-ask.spec.ts e2e/lumopolis-sources.spec.ts`, then the full `npm run test:coverage`. Expected: all PASS, the World folders at 100%, and the repo gate at or above 97 / 96 / 95 / 96.
- [ ] **Step 5: Commit** with the message `lumopolis: e2e of the drawn result, createWorldViewer under the 100% gate, spec matches the code`

---

## Gap coverage map

| Audit gap | Task |
|---|---|
| 1 (#2) | 1 |
| 2 (#76, #138) | 5 |
| 3 (#89) | 9 |
| 4 (#101) | 2 |
| 5 (#14) | 3 |
| 6 (#99, #100, #5) | 8 |
| 7 (#96, #22, #61) | 4 (#122 is excluded: final-review I6) |
| 8 (#71, #4) | 10 |
| 9 (#82) | 10 |
| 10 (#30, #35, #10) | 11 |
| 11 (#45) | 11 |
| 12 (#90, #91) | 12 |
| 13 (#92) | 9 |
| 14 (#94) | 7 |
| 15 (#139, #49) | 5 |
| 16 (#65) | 5 |
| 17 (#95) | 7 |
| 18 (#117) | excluded by instruction |
| 19 (#105, #103) | 13 |
| 20 (#13, #17) | 14 |
| 21 (#50, #67) | 14 |
| 22 (#64) | 15 |
| 23 (#60, #62, #61) | 6 |
| 24 (#53, #54) | 15 |
| 25 (#68) | 15 |
| 26 (#128, #130) | 15 (#128), 11 (#130) |
| 27 (#47, #136) | 5 (`claims[]`, observed), 16 (rulings) |
| 28 (#133) | 16 |
| 29 (I-U items) | 16 (the motion half of #33 is also in 11) |
