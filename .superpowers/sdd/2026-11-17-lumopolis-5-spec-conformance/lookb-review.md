# WP-LOOK-B review

## Round 1 (Opus, 5fa7ec4f)

Scope: `git diff 69c2b456 5fa7ec4f` (9 commits), with the focus on 1786873c (LB-1), 5fa7ec4f (the Flat condition) and f0afa69b. This was a read-only review: no tests were run and no CI was dispatched. The worldAcceptance 13/13 and GROUPCAP churn-guard results are the agent's Actions evidence, and I did not re-check them.

### BLOCKING
None.

### IMPORTANT

**I-1. The plate half of the Flat condition is not pinned anywhere. Only its inputs are.**
- **Where:** `src/renderer/src/world/engine/themes.ts:727` (`vec3 base = mix(vColor, uFogTint, fog * 0.4);`) and `:733` (`col *= mix(1.0, uFade, fading);`), against `tests/renderer/world/threeRenderer.scene.test.ts:805-806` and `tests/renderer/world/holoShaders.test.ts:295`.
- **What the new unit test checks:** the plate's `aLook` codes, `uFar = 1`, and the `uFade` value (2/3). That is the data sent to the plate shader, not what the shader does with it.
- **What the shader tests check:** `holoShaders.test` pins the slab's `mix(1.0, uFade, fading)` (line 241). For PLATE_FRAG it pins only the hexagon, the wave, the grid, `step(0.5, uFar)`, `vOutline * far` and the halo. `declared()` proves that `uFade` and `uFogTint` are declared, not that they are used.
- **Failure scenario:** someone deletes line 733, or sets `fog * 0.4` to `fog * 0.0`. Every unit test stays green. The e2e check also stays green, because by the agent's own experiment the slab alone separates the three looks in that fixture (I-2).
- **Why it matters:** the "13 of 13 mutants killed" result therefore covers the renderer's wiring, not the plate's fog or fade response. That response is one of the two mechanisms the signoff ruling names.
- **Fix:** add PLATE_FRAG assertions to the plate test in holoShaders.test:
  - `fog = lookIs(vLook, 3.0) * far`;
  - `fading = lookIs(vLook, 4.0) * far`;
  - `mix(vColor, uFogTint, fog * 0.4)`;
  - `col *= mix(1.0, uFade, fading)`.

  Better still, add a numeric check of the same expressions as JS twins, as the file already does for `easePlate`. Then run the mutants on those lines.

**I-2. The e2e pixel check measures the right outcome but cannot see the failure the ruling is about.**
- **Where:** `e2e/world-visual.spec.ts:1332-1335`.
- **What the ruling fears:** a dimmed slab over a brighter plate, lost under MAX.
- **What the agent found:** removing the plate and outline signals keeps the soak green, because in `world.min.json` the slab stays the brightest layer. The check therefore never runs in the regime it was added for.
- **Why the metric is weak:** it compares the whole canvas against an absolute floor of 1% (MIN_LIT_FRACTION, a constant reused from "the overview must light at all"). Any change across the whole scene would satisfy it, as would a shift in the stage or the plate gain.
- **Failure scenario:** a later change, such as Task 13 or a slab fill retune, makes a fogged slab dimmer than its plate at Flat, and the plate loses its fog response (I-1). The district then reads as lit, and this test cannot tell.
- **Fix, in order of value:**
  1. Mask the comparison to the district's projected hexagon (the harness already has `screenPoint`; project the plate's centre and radius). Assert that the area outside the mask is stable, for example less than 0.1% changed.
  2. Add a case that puts the slab under its plate. One way is a fixture with a single short, sparse district, chosen and verified so that `plate > slab`. Another is a test-only hook that zeroes the slab gain. Then assert that fog and fade still change the masked area.
  3. Write the measured fractions to `test.info().annotations`, so the margin over the floor is visible on all three OSes. Set the floor from those numbers rather than borrowing MIN_LIT_FRACTION.

**I-3. The plan still tells Tasks 13 and 14 to edit `holoShaders.ts`, which no longer exists.**
- **Where:** `docs/superpowers/plans/2026-11-24-wp-look-holotable.md:578` (Task 13: `RIBBON_*`), `:620` (Task 14: `ORB_*`, `SELECT_*`) and `:754` (Task 18: "periodic animation in `holoShaders`").
- **Failure scenario:** whoever runs Task 13 does what the plan says and creates `holoShaders.ts` again. The holo* cluster comes back, and worldAcceptance :221/:231 fail again (LB-1 regresses).
- **Fix:** point all three at `themes.ts`, section 4 (Shaders). Add one line to the plan's file table saying that the look stays in `themes.ts` (LB-1) and that a new holo* module needs a worldAcceptance run first.

### NIT
- **N-1. Two Electron instances run at once.** `e2e/world-visual.spec.ts:1267`: the Flat describe launches the harness while the file-level `beforeAll` (`:105`) still holds the full app open. The two then compete for CPU and SwiftShader on the runner, and the Flat check depends on the app-level setup succeeding (onboarding, fixtures) even though it uses none of it. The brief placed the check in world-visual. If that placement may change, `e2e/world-engine.spec.ts`, which already owns the harness, is the natural home. Otherwise, quit `app` in the Flat describe's `beforeAll`, or move the file-level hooks into the describes that need them.
- **N-2. The frame wait can pass on a frame that failed.** `e2e/world-visual.spec.ts:1307,1311`: `frames` is `frameNo`, which is incremented at `threeRenderer.ts:3215`, before `renderer.render` (`:3370`, where `presented++` happens). A frame that throws still satisfies the poll, and `hp.waitForTimeout(300)` is a fixed sleep. Fix: poll `presented > before`, and assert that `drawn().shaderErrors` is 0 and `window.__errors` is empty. The harness already counts both, and a plate program that fails to link would otherwise pass here, carried by the slab.
- **N-3. The fog tint is a hard-coded copy.** `threeRenderer.scene.test.ts:776`: `FOG_TINT = 0xcbd5e1` duplicates the theme's value. Read it from `THEMES.holotable` (or the extras table) so the test follows the theme.
- **N-4. Test file names still follow the deleted modules.** `holoPalette.test.ts`, `holoMarks.test.ts`, `holoShaders.test.ts`, `holoSlab.test.ts` and `holoStage.test.ts` now test sections of `themes.ts`. Either rename them to `themes.<section>.test.ts` or add a header line that names the section, so a reader does not go looking for the modules.
- **N-5. The refill allocates per box.** `threeRenderer.ts:3086`: it builds a `SlabInstance` literal for every box on each refill. Reuse one scratch record. This is pre-existing in Task 12, low cost, and the same point as Codex's LOW.
- **N-6. The size in the brief is off.** The merged `themes.ts` is 1,216 lines, not about 2,300. It reads well: there are six banner sections in dependency order, a header that states the rule (sections 1-4 make no three.js object, which holds: the first `new THREE.*` is at `:778`, in section 5), and a note on why it is one module. A reviewer can work through it section by section. The real cost is that a module described as "plain colour data" now imports `three`, which is acceptable because every importer already loads `three` through `threeRenderer`.

### Checked and fine
- **LB-1 is a faithful move.** A line-level comparison of the six pre-merge files (at f0afa69b) with the merged `themes.ts` found:
  - every body line is present;
  - the only differences are the import lines, the module headers, and comment cross-references reworded ("holoStage" to "section 6", and so on);
  - the exported names are identical: 98 before, 98 after, none added or lost;
  - 1786873c and 5fa7ec4f leave `themes.ts` byte-identical (5fa7ec4f does not touch it);
  - the file has LF endings and is UTF-8.
- **Imports.** Every `src` and `tests` import has been updated. Nothing under `src`, `tests` or `e2e` still points at a holo* path, and there are no re-export shims or dead files.
- **No circular import.** `themes` imports `batching`, `sceneModel`, `tierBudget` and `viewMath`, and none of them imports `themes`. The old type-only cycle between holoPalette and themes is gone.
- **HOLO_SLAB.** It is exported at `themes.ts:270` and injected through HEAD (`:307`). The plan (`:494`, `:693`) and the spec (`:314`) name `themes.ts`, section 4.
- **The WebGL1 no-MAX fallback (f0afa69b).**
  - The check, `capabilities.isWebGL2 || extensions.has('EXT_blend_minmax')`, is right for three 0.160. Without the extension, three would hand GL an undefined MAX equation.
  - The `max` flag is carried through `setTier`.
  - `flatAdded` (0.12) applies only at Flat without MAX.
  - The unit tests cover both branches, including blend factors (holoSlab.test:41-93).
  - The software fallback (SwiftShader, WebGL 2) keeps MAX.
- **Pow removal.** The guard test covers every exported shader.
- **Plates are freed once.** `dispose()` takes the mesh out of `world` before the traverse in `clearWorld`, so it is never freed twice. The final `dispose()` reaches it through `clearWorld`, and the shared `UNIT_HEX` is in `shared`.
- **Focus and wave uploads.**
  - The focus attribute is sent only when a value changes; its initial zeros match the `Float64Array`.
  - A wave that ends writes its final 0 and is sent.
  - Under reduced motion, waves are cleared and sent once.
- **Per-frame work.** The look's per-frame cost is uniform assignments, plus attribute uploads only when something changes. `SLAB_SENT` is hoisted, and the tier loops run only when the tier changes.
- **Reduced motion.**
  - `t` and `mdt` are 0.
  - The fade is held at FADE_MID, so the plate's `uFade` is 2/3, as the unit test pins.
  - The scan lines are held at Flat and under reduced motion.
  - The stage rests, and `holo.looping` is gated by `!reduced`.
  - Plates snap.
- **Flat e2e determinism.**
  - The harness forces SwiftShader on every OS, so GPU variance is out of the picture. DPR only scales both shots.
  - Labels are hidden through CSS, and fog sprites belong to the building groups, which are hidden at the districts tier.
  - The proposal's `removes` sets no outline (sceneModel:170), and showing a proposal does not move the camera.
  - The poll waits for a frame drawn after load at Flat, at the districts tier, with nothing changing. It reads `before` in the same synchronous evaluate, so there is no race with the first frame (apart from N-2).
- **Expected green on the old code.** Commit 5fa7ec4f changes no `src` code, so both Flat tests are characterisation guards. They pass on the code before the commit, as expected, so any report of them going "red then green" should be read in that light. The proof rests on the signal-removal runs and the mutants, within the limit in I-1.
- **Bundle check move.** Moving the freshness check to `e2e/helpers/world.ts` is behaviour-preserving, and world-engine.spec keeps its "standalone, no import" assertions.
- **User-visible copy.**
  - The only change is the export page's text colour, which now uses Holotable ink with the `#010409` fallback background.
  - `countShaderErrors` is enabled only under the e2e probe.
  - There are no new strings.

### Verdict: LAND AFTER FIXES
I-1 and I-3 are small fixes: a few shader assertions, and three lines in the plan. I-2 can land as a follow-up, with the masked comparison and measured margins, before Task 13 changes the slab fill. If the lead wants the Flat condition proven in its failing regime before landing, hold for I-2.

## Opus fix-1 review (4deb7740)

Scope: `git diff 5fa7ec4f 4deb7740` (dd2d36f4, 4deb7740). Read-only: no tests run. The CI figures are the author's.

### BLOCKING
None.

### IMPORTANT
**FX-1. The F4 white-out rows never assert that slabs were drawn.** `e2e/world-engine.spec.ts:447-454` records `s.tier` but does not check it, and `slabBlend` (`themes.ts` `blend()`) reports the live materials whatever the tier. *Failure:* the x0.35 views (or every view, after a framing change) land at the buildings tier, where no Flat slab draws, and 0.027% "passes" without measuring the fallback. That figure is now cited at `themes.ts:489`. *Fix:* assert `home` is `districts`, and require at least one `add` row at `districts` with `drawn().slabs > 0`. Add one sensitivity run (`?nomax=1&slabgain=10` must exceed the budget) so the guard is shown able to fail.

### NIT
- **FN-1.** `e2e/worldPixels.ts:159-160`: when the box covers the whole canvas, `outN === 0` gives `outside = 0`, so the stability check is vacuous. Assert that the box is less than about 60% of the shot at `world-engine.spec.ts:363`.
- **FN-2.** `tests/renderer/world/themes.marks.test.ts:1` still opens with "holoMarks:". The other four headers and describes were updated.
- **FN-3.** The `districtBoxes` unit test hard-codes `1.08` rather than `OUTLINE_SCALE`. It is acceptable, since the `boxes-no-outline-height` mutant kills it.

### Checked and fine
- **F1.** `plateColour` is a real twin. It parses PLATE_FRAG from `float far` to `gl_FragColor`, including `lookIs`, and evaluates it, so it does more than restate constants. Deleting `col *= mix(1.0, uFade, fading)` or zeroing `fog * 0.4` changes the outputs it asserts. `CustomBlending`, `MaxEquation` and both factors are asserted (`threeRenderer.scene` and `themes.slabs`). All four are in `lookb-flat.json`.
- **F2.** The camera is locked and checked with `toEqual`. The MAX path is asserted. The masked comparison has a stability check outside the mask and an `again` determinism check. The dimmed (`SLAB_DIM`) case is the outshine regime, and the sabotage result of 1.85% sits under the 6% floor. The test runs on the harness alone, which closes N-1. The `presented` wait and the `__errors`/`shaderErrors` deltas close N-2.
- **F3.** The plan's Tasks 13, 14 and 18 point at `themes.ts` §4, and the LB-1 rule row was added. The remaining `holo*` mentions are history ("first …"). I-1, I-2 and I-3 are closed.
- **F4.** The screen blend from dd2d36f4 is fully reverted: `slabBlend` and `SLAB_GAIN` match 5fa7ec4f.
- **Production.** `?nomax` and `?slabgain` exist only in `tests/e2e/fixtures/world-harness.html`. No `src` caller passes `slabGainScale`, and its default of 1 is a no-op.
- **`bslab` (`threeRenderer.ts:2987,3106-3111`).** Every field is rewritten before each `writeSlab`, which copies synchronously, so there is no aliasing. It holds only the last line Color, which is harmless.
- **Renames.** All five are renames in dd2d36f4 (76-99% similarity), `--follow` reaches 38b7dcea, and only the describes, headers and new tests changed. `EXTRAS` now supplies the fog tint (N-3).

### Verdict: LAND AFTER FIXES (FX-1: two or three assertions)

## Opus delta review (487de0fa..ba742b4b)

Scope: `git diff 487de0fa ba742b4b` (05e51f4c, ba742b4b; origin/batch/look-b = ba742b4b). Read-only: no tests run. The soak figures are the author's.

**Verdict: LAND AFTER FIXES** (0 blocking, 1 important, 4 nit)

### BLOCKING
None.

### IMPORTANT
**DI-1. The hide differential proves that *something* of d2 is drawn in its box, not that its plate *and* its slab are.** See `e2e/world-engine.spec.ts:316-324` (the doc says "This is the gate for the second district's slab") and `:563`. `?hidedistrict=d2` removes four layers at once: the plate instance, the slab body, the slab's outline and seam lines, and the ring. The only sabotage measured removes all four and gives 0%. The healthy numbers (38.5% full, 36.3% dimmed) show that a 0.24x cut in the slab body's gain moves the in-box share by only 2.2 points, so most of the 12% floor is met by layers other than the slab body. Nothing calibrates a partial loss.
*Failure scenario:* a regression stops drawing the second instance of a slab pool (for example a count or instance-matrix bug in `buildSlabs`, `threeRenderer.ts:1630-1675`). The plate and the line geometry, which are built separately, still draw. `drawn().slabs` still reports 2, because it reads `im.count`. `otherHidden.inside` very likely stays above 12%, and the Flat suite stays green with d2's slab missing. The mirror case is a plate filter that drops d2's plate while the slab still draws.
*Fix (no new option needed):* add a lit `?slabgain=0` capture. `slabGainScale` touches only the slab material (`themes.ts` `createSlabLook`), so:
- lit full against lit `slabgain=0` inside d2's box proves the slab body is drawn there;
- lit `slabgain=0` against `?hidedistrict=d2` inside d2's box proves the plate and the outline are.

Give each its own measured floor and a measured sabotage (drop the slab instance, then the plate instance), and correct the doc at `:322`. Codex delta 3 raised the same gap from the other side ("the slab alone could clear the 12% gate"). Both directions are open.

### NIT
- **DN-1.** `e2e/world-engine.spec.ts:423,430,435`. The comment says "no other frame drawn between", but `after.presented` is collected and never compared. Assert `after.presented` equals the `presented` read when `shown` was taken. Without that, the camera checks are two live-state samples that bracket the shot. That is adequate today: the reads are exact, the locked pose is static, and `noD2.boxes` `toEqual` lit's boxes (`:529`), which pins the projection across loads too. It is still not the stated property. Codex delta 3 raised this as LOW.
- **DN-2.** `threeRenderer.ts:2911`. The `as number` cast replaces a fallback, and `slabHeight` is never cleared in `clearWorld` (`:1117-1130`, assigned only at `:1616`). In a normal draw every plate has a height: `slabsFor` maps every district, including empty ones and duplicate ids (checked at `batching.ts:89`), and the draw is synchronous. But suppose `draw()` throws between `buildDistrict` (`:1553`) and `buildSlabs` (`:1563`), for example in `fitOverview` or `buildBuilding`. Then `plateSpecs` holds the new world while `slabHeight` holds the old one. `drawnCounts()` still runs in production (`createWorldViewer.ts:870` watchTick, and `WorldView.tsx:743,749`), and it now yields a `[NaN,NaN,NaN,NaN]` box for a new id, or a stale height for a reused one. Nothing throws and nothing user-visible changes; only the probe is wrong. Reset `slabHeight` in `clearWorld` so the invariant holds by construction.
- **DN-3.** `tests/renderer/world/batching.test.ts:64`. "gives every district a slab, in order…" tests `slabsFor`, which this delta does not change, so it passes at base. Label it a pin. All the other new tests fail at base: `worldTestOnlyOptions` (nothing names the option), the `createWorldViewer` hideDistricts test (no forwarding), and the scene hide test (b keeps its plate and slab).
- **DN-4.** The new `lit` against `no-d2` comparison is the first Flat differential **across page loads**. The starfield is placed with `Math.random()` per load (`threeRenderer.ts:871-873`), and stars are always drawn. A zero outside the box (`:564`) holds only because the locked view shows no sky, measured on ubuntu only. A later framing change that lets sky into the view would turn this red on star scatter alone. It would fail red, not falsely green. Note it at the constant, or seed the stars under the harness.

### Confirmed
- **Production cannot set `hideDistricts`.** The app's only construction sites pass object literals without it. `WorldView.tsx:717` is `rightReserve`, `probeOptions` (typed `Pick<…'firstFrameSlowdown'|'startTier'|'countShaderErrors'>`) and callbacks. `world-export/boot.ts:48` is a fixed literal. `?hidedistrict` is parsed only in `tests/e2e/fixtures/world-harness.html:57`, which is not packaged (`package.json` `build.files` = `out/**`, `assets/**`). No IPC path builds viewer options. `worldTestOnlyOptions.test.ts` is a real static guard for the literal name. It cannot see a future caller that spreads an untyped object into the options, but no such caller exists.
- **Hiding changes only the hidden district's plate, slab, lines and ring.**
  - `createPlates` addresses every instance by id (`index` map, `setSignals`/`setTargets` iterate specs), so the filtered plates keep d1's attributes. Plates are not picked.
  - Each `material(false)` call makes a new ShaderMaterial (`themes.ts` `createSlabLook`), so `visible=false` on the hidden pool cannot reach d1's pool. No code path toggles `material.visible` back.
  - `hologram.blend()`/`gain()` include the hidden material with identical values.
  - Three.js skips invisible materials at projection, so they add no draw call.
  - `slabHeight`, `slabLooks`, the stage (`holo.build` from `model.districts`), `fitOverview`, labels, line ends and picking are untouched. The 142-line scene unit test pins each of these, and the e2e checks `otherHidden.outside` and `firstHidden` on pixels.
  - The default pool order is unchanged (the key is the look string; insertion order is kept).
- **Thresholds.** `FLAT_MIN_OTHER_HIDDEN` 12% sits 3x under the healthy minimum against a 0% total-removal sabotage, and `FLAT_MIN_OTHER` is correctly demoted to a floor. The box-in-shot, overlap and same-boxes checks close the empty-box false pass from Codex delta 1. Each limit is justified for what it measures (see DI-1 for what it does not).
- **05e51f4c.**
  - The floors-tier view (`FLOORS_VIEW`) is asserted at `floors` with boxes greater than 0 in both MAX and add.
  - Every dense capture checks its gain (flat, flatAdded, 10x flatAdded), with `SLAB_GAIN_ADDED` regex-read and checked greater than 0.
  - The locked framing derives from the home pose, so both districts lie in the shot.
- **Mutants.** `lookb-flat.json` gains 19 hide/slab mutants (filters dropped or inverted, option ignored, viewer and harness pass-through, material or lines shown, pools merged, count ignoring material, `slabsFor` skipping empty or one-file districts), covering every new branch.
