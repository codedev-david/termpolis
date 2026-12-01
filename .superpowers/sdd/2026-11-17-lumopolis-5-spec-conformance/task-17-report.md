# Task 17 report: threeRenderer.ts under the 100% gate

Status: DONE. Commit 86fc1fa3 on main, pushed (HEAD = origin/main), tree clean.

## Coverage

- `src/renderer/src/world/engine/threeRenderer.ts`: 100% lines, functions, branches, statements.
- All of `tests/renderer/world/**` together, coverage over `src/renderer/src/world/**` and `src/renderer/src/components/World/**`:
  Statements 100% (4502/4502), Branches 100% (2400/2400), Functions 100% (882/882), Lines 100% (3525/3525).
- `vitest.config.ts`: the `threeRenderer.ts` exclusion (and its comment) is removed. No Lumopolis file is excluded.
  The thresholds are unchanged (`src/renderer/src/world/engine/**` and `components/World/**` at 100/100/100/100).
- No c8, istanbul or v8 ignore comments anywhere.

## Test-time delta (renderer project, tests/renderer/world)

| | Files | Tests | vitest Duration | Wall |
|---|---|---|---|---|
| Baseline | 28 | 568 | 21.62 s | 34.4 s |
| After | 35 | 642 | 27.48 s | 33 s |

+5.9 s vitest time (budget ~30 s). The 7 new files add 74 tests.

## Files

- `tests/renderer/world/threeHarness.ts` (366 lines): the GPU fakes, a frame stepper, the host, model builders, scene probes.
- `tests/renderer/world/threeRenderer.scene.test.ts` (251): counts, positions, batching within `batchCapacity`,
  600-file model in few draw groups, child count back to baseline after rebuilds, DPR 0, the box batch shader hooks,
  batch growth (outgrown batch freed and replaced at `batchCapacity`).
- `threeRenderer.themesLod.test.ts` (217): each theme's EXTRAS reach the materials; each zoom tier shows/hides the right parts.
- `threeRenderer.labels.test.ts` (228): CSS2D elements created/removed with their objects and carrying their text;
  edge-label clicks; `allLabels` gives every line label `always: true` (all 12 stacked lines show); focus dims to 0.2;
  measured sizes; floor captions; sticky names; tiny and portrait hosts.
- `threeRenderer.pickFocus.test.ts` (451): real Raycaster picks of building, tube and slab, null on empty space;
  screen-box tolerance picks (recomputed after a frame); focus dimming x0.12 / labels 0.2 / packets x0.06 (focused x1.9) /
  tubes via focusOpacity; hover, passive, held; line framing (incl. the camera exactly overhead).
- `threeRenderer.motion.test.ts` (375): pulses, ring, explode, camera flights; reduced motion freezes ringAngle,
  fogDrift, wirePulse, selectionRingAngle; motionState matches what is drawn.
- `threeRenderer.input.test.ts` (289): WASD/QE (Q down, E up); wheel + OrbitControls limits (min 6, max 420 or
  overviewDist*1.6, maxPolarAngle PI*.495); the DPR < 1 wheel regression; resize updates renderer, composer, label layer, camera aspect.
- `threeRenderer.dispose.test.ts` (191): everything disposed; listener add/remove pairs balance; DOM nodes removed and the
  undo list unwound; second dispose harmless; WebGLRenderer constructor throw rethrown with partial setup undone;
  composer throw; a throwing undo step does not stop the rest; a failure at the very end (requestAnimationFrame throws)
  takes back the keys, blur and the ResizeObserver.

Every file is far under 1,500 lines. `createWorldViewer.test.ts` is unchanged and passes.

## The fakes, and why

Only the GPU boundary is faked; the five `vi.mock` calls are repeated per test file (vi.mock is hoisted per file).

- `three`: the real module with only `WebGLRenderer` swapped (`FakeWebGLRenderer`). jsdom has no WebGL context, so the real
  constructor throws. The fake records pixel ratios, sizes, renders, dispose and context loss, and can be told to throw
  (no WebGL; a failing dispose).
- `EffectComposer`, `RenderPass`, `UnrealBloomPass`, `OutputPass`: each allocates GPU render targets / shader programs on
  construction. The fakes record passes, sizes, renders, dispose, and the composer can be told to throw.
- `requestAnimationFrame` / `cancelAnimationFrame`: a manual stepper (`installFrames`) so frames run deterministically.
- Measured sizes: `offsetWidth`/`offsetHeight` are spied in the label tests (jsdom does no layout), and the canvas'
  `getBoundingClientRect` is boxed (`boxCanvas`) for screen-space maths.
- `ResizeObserver` is stubbed where a test fires it (jsdom has none).

Real: the scene graph, geometries, materials (incl. `onBeforeCompile` run against three's own ShaderLib chunks),
`InstancedMesh`, `Raycaster`, `OrbitControls`, `CSS2DRenderer`, `Clock`.

## Production changes

Behaviour unchanged except the two fixes and the leak, called out first.

Fixes found while testing:
1. DPR < 1 wheel: OrbitControls divides a wheel step by `100 * (devicePixelRatio | 0)`, which is 0 on a zoomed-out page, so one
   notch slammed the camera to its min/max distance. A capture-phase host `wheel` listener now does the step as the controls do at
   a ratio of 1 (only when `(devicePixelRatio | 0) === 0` and no drag is in progress), within the distance limits. Removed in undo and dispose.
2. `instPool` leak: dispose() now drops every batch (material plus own geometry) and clears the pool; before, batches outlived the renderer.
3. Renderer undo order: the canvas leaves the page first, then dispose and forceContextLoss (a throwing dispose no longer leaves the canvas behind).

Unreachable code removed (12), each with its reason:
1. `processShell`'s `orb` parameter and its orb branches: only buildings carry a process shell (the one caller passed `false`).
2. `if (n.mats.length >= 2)` around the building block: every building has at least one floor (sceneModel), so always true.
3. `hue.get(sl.id) ?? null`: a slab is a district's (slabsFor) and every district has a hue; now `as number`.
4. `f?.passive?.has` hoisted to `const passive = f?.passive` (one optional chain, no dead branch per line).
5. `m.userData.f = base > 0 ? o / base : 1`: a line's base opacity is never 0 (MIN_TUBE_OPACITY, a dashed line's 0.85).
6. `packetMats[0] ... ?? new THREE.Color(0xffffff)`: every line carries packets (buildConduit).
7. animate's `if (disposed || paused) return`: dispose() and setPaused(true) cancel the queued frame, so it can never be true.
8. ghost/fade `m.userData.f ?? 1`: every one of those materials went through trackBase, which sets `f`.
9. rayHit edge filter `!rec ||` and the `if (rec)` in the line-end snap: a pick tube and its line are rebuilt together, so the record always exists.
10. `if (toward.lengthSq() > 1e-9) toward.normalize()`: three's normalize already leaves a zero vector zero (divides by `length || 1`).
11. `best: {shot, score} | null` replaced by `bestShot` / `bestScore = Infinity`: the `!best` arm duplicated the score comparison.
12. `(o.element.textContent ?? '')`: an element's textContent is never null; now `as string`.

The header comment now says the file is unit-tested with only the GPU faked, under the 100% gate, with e2e checking pixels.

## Spec

`docs/superpowers/specs/2026-11-15-world-view-design.md` §10 "Testing the 3D code" now says the drawing layer is unit-tested
with the GPU faked (the real scene graph, materials, Raycaster, OrbitControls, CSS2DRenderer), its pixels are checked by e2e
(world-visual screenshots, world-engine interaction), and no Lumopolis file is excluded.

## Checks

- tsc node + web: clean.
- eslint (whole repo): 0 errors (425 pre-existing warnings). `useHarness` renamed `withHarness` (react-hooks rule read it as a hook).
- No `.at()` in renderer code.
- e2e (Tailwind 3 swap, prebuilt; the three files reverted after): world-visual + world-engine 21 passed, 1 skipped (the ring test, which skips locally on Node 20), 8.2 min.
- Final rerun after the `withHarness` rename: 35 files, 642 tests passed, 22.26 s.

## Commit

`86fc1fa3` "lumopolis: the drawing layer is unit-tested with the GPU faked, and no Lumopolis file is excluded from the 100% gate",
committed with -F, pulled with --rebase --autostash (nothing new), pushed to main. Working tree clean.

## Concerns

- None blocking. The Windows CI coverage gate is the authority. Locally, every World file is at 100% when tests/renderer/world runs on its own.
- One process: while waiting on e2e I briefly armed a watcher with a `pgrep -f` clause. I stopped it at once, and it never ran:
  its `grep -q` gate before `&&` had not matched yet. No process enumeration took place.
