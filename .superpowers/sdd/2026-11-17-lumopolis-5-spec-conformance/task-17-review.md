# Task 17 review: threeRenderer.ts under the 100% gate (7a94563f..86fc1fa3)

## Spec Compliance

✅ **Compliant.**

- ✅ threeRenderer.ts is at 100% on all four measures. I confirmed this with a focused run: `npx vitest run --project renderer tests/renderer/world --coverage` with coverage limited to the file. The result was 35 files and 642 tests passing, with statements 1797/1797, branches 747/747, functions 200/200 and lines 1461/1461.
- ✅ The vitest.config.ts exclusion for threeRenderer.ts and its comment are gone. The only Lumopolis entry left in `exclude` is `src/shared/world/types.ts`, which was already there and holds types only with no emitted JS. The gate `src/renderer/src/world/engine/**` is set to 100/100/100/100 (vitest.config.ts:164).
- ✅ No c8, istanbul or v8 ignore comments are in `src/renderer/src/world` (the grep came back empty).
- ✅ Only the GPU boundary is faked. The partial three mock replaces WebGLRenderer, and the postprocessing mock replaces EffectComposer, RenderPass, UnrealBloomPass and OutputPass. Everything else is real three 0.160: the scene graph, materials, geometries, the InstancedMesh batches, Raycaster, OrbitControls and CSS2DRenderer.
- ✅ Production changes are limited to removing dead code (12 items) and fixing three real bugs. I checked each one below.
- ✅ The §10 amendment is accurate. It describes the GPU-only fakes, the absence of exclusions and ignore comments, and the e2e that covers the drawn picture.
- ⚠️ I did not re-run e2e world-visual or world-engine. That is out of scope for the read-only rules, so I rely on the report for both.

## Strengths

- **All 12 "unreachable" removals hold.** Each one is either truly unreachable from the inputs the code accepts, or changes no behaviour:
  - processShell's orb parameter: orb is always false at that call.
  - The `n.mats.length>=2` wrapper: every building has at least a floor material and a seam material.
  - `hue.get(...) as number`: every slab comes from `model.districts`, so the hue map always holds the key (batching.ts:79).
  - `m.userData.f = o / base`: the base is never 0, because of MIN_TUBE_OPACITY (0.07) and the dashed line's 0.85.
  - `packetMats[0]` with no white fallback: buildConduit always pushes 2 or 3 packet materials (threeRenderer.ts:950-953).
  - The animate `disposed||paused` return: dispose and setPaused both cancel the rAF, and the frame stepper skips a cancelled callback, as a browser does.
  - Ghost and fade `?? 1`: trackBase always sets `f` (threeRenderer.ts:296-300).
  - The rayHit `rec` guards: every pickable carries a nodeId or edgeId that the maps hold.
  - normalize() with no lengthSq check: three's normalize already divides by `length() || 1`.
  - `bestShot`/`bestScore`: the same selection, with one variable fewer.
  - The `passive` hoist and the `textContent as string` cast: no behaviour change.

  None of them drops a guard on an input that can actually occur.
- **The DPR<1 wheel fix is correct at every ratio** (threeRenderer.ts:~437-455).
  - It engages only when `(devicePixelRatio|0) === 0`, the case where OrbitControls 0.160 divides by zero and `pow(0.95, Infinity)` throws the camera to a distance limit.
  - At DPR≥1 it returns at once, so OrbitControls keeps its own handling, including the integer-DPR scaling at DPR>1.
  - It uses the same `pow(0.95, zoomSpeed·|Δ|/100)` that OrbitControls uses at DPR 1, so trackpad deltas stay proportional.
  - It follows OrbitControls on direction (deltaY<0 zooms in), clamps to minDistance and maxDistance, keeps the start and end events, and stands down during a drag (`handHeld`).
  - The regression test (input.test.ts:135) would fail without the fix, and the companion test at DPR 1 (input.test.ts:121) pins the reference behaviour.
- **The dispose instPool leak is fixed.** dispose now calls `dropBatch` on every pooled batch and clears the pool. The dispose test walks everything reachable from the scene, including the batch layer, and checks that each resource fires its dispose event.
- **The undo order is fixed.** The canvas is removed before the renderer is freed (threeRenderer.ts:333). The failure-path tests cover a renderer throw, a composer throw, a rAF throw and a throwing undo step, and check that the other undo steps still run and that the error is rethrown.
- **The fakes are strict where it matters.**
  - FakeWebGLRenderer records constructor args, sizes, pixel ratios, clear colours, renders and the dispose and context-loss calls.
  - The tests assert exact `setSize` and pixel-ratio arguments and exact pass constructor arguments, so a wrong size or a dropped pass would fail.
  - The composer fake's render calls `renderer.render` through the RenderPass, so render counts are real.
- **Q down and E up are asserted** with a signed change in height (input.test.ts:42-75). Shift, keyup and blur stopping the camera are covered too.
- **Wide coverage across the categories:** scene build, themes and LOD (a palette table for each theme), labels, pick and focus, motion, input, resize and dispose. They are built on shared harness helpers rather than copy-pasted setup.

## Issues

### Critical

None.

### Important

None.

### Minor

1. **tests/renderer/world/threeRenderer.motion.test.ts:98.** The name "…a line with no packets (none drawn) runs white" is out of date. The white fallback was removed as unreachable, and the test asserts the line colour `60a5fa`. Removing the packet meshes from the scene leaves `e.packetMats` untouched, so the test exercises the same path as the pulse test before it. Rename it to say what it proves (a pulse takes the line's own colour even when its packets have left the scene), or delete it.
2. **tests/renderer/world/threeRenderer.input.test.ts:121-175.** No wheel test runs at DPR>1, for example 2 with a non-integer trackpad delta, to show that the fix stands down there. The test named "a wheel during a drag does nothing… at any ratio" (line 162) runs at a single ratio.
3. **tests/renderer/world/threeRenderer.pickFocus.test.ts:141.** The name promises "a corner inside the near plane", but the body only tests a building behind the camera. Line coverage is still 100%, so the branch is reached elsewhere, but this test does not prove the near-plane case it names.
4. **tests/renderer/world/threeRenderer.motion.test.ts:347-350.** The `setCardReserve` calls, including the repeat and the negative input, are followed by no assertion. They add coverage, but no assertion checks what they do (the framing, or the clamping of -1).
5. **tests/renderer/world/threeRenderer.dispose.test.ts:102.** The keydown sent after dispose asserts nothing. A camera-position check would make it prove that the listener is gone.
6. **tests/renderer/world/threeHarness.ts:339-348.** `trackListeners` records `type:capture` but not which listener was passed. A remove with the wrong function reference, which is a real leak, would still look paired.
7. **src/renderer/src/world/engine/threeRenderer.ts:2443-2445.** `dispose()` still runs `renderer.dispose()`, then `forceContextLoss()`, then `domElement.remove()`. That is the opposite of the order the undo fix established at line 333. If `renderer.dispose()` throws, the canvas stays on the page. Use the same order in both places.
8. **tests/renderer/world/threeRenderer.scene.test.ts:189-190.** The draw-call bound `40 ≤ calls < 150` is wide, so a doubling of draw calls inside that range would pass. The `drawables` count in the fake also only approximates GL draw calls. This is acceptable as a regression tripwire, but a tighter expected value would catch more.

## Assessment

**Task quality: Approved.**

Every binding requirement is met, and I checked coverage directly with a 100/100/100/100 run on threeRenderer.ts. No Lumopolis code is excluded, no ignore comments were added, and the fakes stop at the GPU boundary. All 12 dead-code removals are sound, and the three bug fixes are correct and regression-tested. The DPR fix in particular is limited to the broken `devicePixelRatio|0 === 0` case and matches OrbitControls' own maths. The remaining findings are test-naming and assertion-strength polish, plus a dispose-order inconsistency that does not affect the normal path. None of them blocks the task.
