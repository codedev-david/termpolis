### Task 17: The drawing layer under the 100% gate (David, 2026-11-18: "100% tested")

The ruling is in progress.md ("'100% tested'"). Spec §10 excused `threeRenderer.ts` from coverage because WebGL
cannot run under jsdom. David overrode that: every Lumopolis file is held at 100% lines, functions, branches and
statements. After this task, no Lumopolis file is excluded and none carries an ignore comment.

**Files:**
- Test (create): `tests/renderer/world/threeRenderer*.test.ts`. Split it by concern (scene build, themes and LOD,
  labels, picking and focus, motion and frames, input, dispose) so that no file passes ~1,500 lines.
- Test helper (create, if useful): `tests/renderer/world/threeHarness.ts`, which holds the GPU fakes and a frame
  stepper.
- Modify: `vitest.config.ts`. Remove the `threeRenderer.ts` exclusion and its comment, at about lines 124-125. The
  existing `src/renderer/src/world/engine/**` 100% gate then covers it.
- Modify: `src/renderer/src/world/engine/threeRenderer.ts`.
  - Rewrite the header comment (line 5, "Excluded from the coverage gate…") to say it is unit-tested with the GPU
    boundary faked, and that the e2e tests check the pixels.
  - Make production changes only where a branch is genuinely unreachable. Remove dead code instead of ignoring it,
    and list every such removal in the report with the reason.
  - Behaviour must not change.
- Modify: the spec `docs/superpowers/specs/2026-11-15-world-view-design.md` §10. The drawing layer is unit-tested
  with the GPU faked, the pixels are checked by e2e, and no file is excluded.

**Approach (fake only the GPU boundary; everything else is real):**
- `vi.mock('three', async (orig) => ({ ...(await orig()), WebGLRenderer: FakeWebGLRenderer }))`.
  - `FakeWebGLRenderer` records `render`, `setSize`, `setPixelRatio`, `setClearColor`, `dispose` and
    `toneMapping` and its other properties, and exposes `domElement` as a real canvas element and a
    `capabilities`/`info` shape the code reads.
- Mock `EffectComposer`, `RenderPass`, `UnrealBloomPass` and `OutputPass`. They allocate GPU render targets, so
  replace them with recorders that keep their constructor arguments, `strength`/`radius`/`threshold`, `enabled`,
  `setSize` and `render` calls.
- Keep REAL: the Three.js scene graph, geometries, materials, `InstancedMesh`/`BatchedMesh` (if used),
  `Raycaster`, `Color`, `CSS2DObject`/`CSS2DRenderer` (DOM-based; jsdom can host them) and `OrbitControls`. If one
  of these truly cannot run in jsdom, fake it narrowly and say why in the report.
- Frames: stub `requestAnimationFrame`/`cancelAnimationFrame` with a manual stepper and drive time with
  `vi.useFakeTimers()` or a fake clock, so the motion tests (pulses, ring rotation, explode, camera flight, reduced
  motion) assert exact values at chosen times.
- Use the real `sceneModel.ts` builders, or small hand-built SceneModels, as input. Use the existing helpers in
  `tests/renderer/world/helpers.ts` where they fit.

**What the tests must assert (behaviour, not just lines):**
1. **Scene build.**
   - Buildings, districts, lines, the slab and the backdrop appear with the right counts and positions.
   - Batching stays within `batchCapacity`, and a 600-file model uses the same small number of draw groups the
     e2e draw-call test relies on.
   - Rebuilding with a changed model adds, removes and updates objects without leaking: the scene child count
     returns to its baseline.
2. **Themes and level of detail.**
   - Each theme's materials carry its listed palette values: fill, fillOpacity, glow, platformOpacity, ghost,
     seal, amber and grid.
   - Every zoom tier shows and hides what the spec says.
3. **Labels.**
   - CSS2D label elements are created and removed with their objects, and carry their text.
   - The "label every line" placement and the dimming of labels for focused items are correct.
4. **Picking and focus.**
   - A real `Raycaster` at the projected screen point of a building, an edge's fat tube or a district returns the
     right `RenderPick`; empty space returns nothing.
   - Focus dims everything else to the spec's values, and hover, passive and held each behave as specified.
5. **Motion.**
   - Flow pulses advance along lines, verified buildings carry a rotating ring, and double-click explode and
     camera flights reach their targets.
   - Reduced motion freezes the four motion values, and `MotionState` reports what is drawn.
6. **Input.**
   - WASD/QE move the camera; Q flies down and E flies up (spec §5.5 and prototype line 687).
   - The wheel and OrbitControls limits behave correctly. Include DPR < 1, the known wheel bug: if a test exposes
     it, fix it here; the fix was already a must-fix for the final review.
   - Resize updates the renderer, the composer and the camera aspect.
7. **Dispose.**
   - Every geometry, material and texture is disposed.
   - Every listener added to the host or window is removed (record add and remove pairs), the DOM nodes are
     gone, and the `undo` list fully unwinds.
   - A second dispose is harmless.
8. **Failure path.** `createThreeRenderer` fails cleanly, partial setup undone, when the renderer constructor
   throws (no WebGL), and the caller sees the error the viewer already handles.

**Rules:**
- Coverage:
  - The file reaches 100% lines, functions, branches and statements in the renderer project.
  - Run all of `tests/renderer/world/**` together for the gate; every other World file stays at 100%.
  - No `c8`, `istanbul` or `v8` ignore comments anywhere in the world code.
- The e2e world specs (world-view, world-visual, world-engine and the other world specs) still pass. Run
  world-visual and world-engine at least; behaviour must not change.
- The full renderer project run must not slow down by more than about 30 seconds.
- TSC (node and web) is clean, eslint reports 0 errors, and the renderer stays ES2020 (no `.at()`).

**Commit:** `lumopolis: the drawing layer is unit-tested with the GPU faked, and no Lumopolis file is excluded
from the 100% gate`. Use more commits if the work splits naturally.
