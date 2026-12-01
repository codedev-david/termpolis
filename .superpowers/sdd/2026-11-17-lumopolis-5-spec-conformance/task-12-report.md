# Task 12 report: semantic zoom, instancing and level of detail (#90, #91)

## Result

| Scene (600-file fixture, neon) | Draw calls before | Draw calls after |
|---|---|---|
| Overview (tier `districts`) | 1445 | 103 |
| Focused on one building (tier `floors`) | 238 | 40 |

These are `renderer.info.render.calls` over the whole frame, every composer pass included (the bloom passes are about 14 of the calls). The "before" numbers come from the same build with batching switched off by a temporary debug flag, measured in the same run. The flag has been removed.

**Building count.** The 600-file fixture is 50 files in each of 12 folders, and it compiles to **60 buildings** (with 60 conduits). The compiler caps a world at `DEFAULT_MAX_BUILDINGS = 60` groups. As the brief asked, I kept the fixture and the bound unchanged.

## Zoom tiers and the zoom inversion

- **viewMath.ts** adds `ZOOM_FAR = 0.25`, `ZOOM_NEAR = 0.7`, `zoomTier(zoom)` (the brief's verbatim test) and `zoomTierAt(ratio)`.
- **Inversion.** The renderer's natural zoom measure is the one nameBudget already uses: camera distance / overview distance. It is 1 at the overview and falls as you move in. The brief's `zoom` grows as you move in, so `zoomTierAt(ratio) = zoomTier(1 - ratio)`:
  - the overview and anything farther out is `districts`
  - half the overview distance is `buildings`
  - closer than 0.3 of it is `floors`
- `WorldDrawn` gains `tier` and `drawCalls`. The 2D fallback reports `districts` and 0. `renderer.info.autoReset` is off, and the counters are reset just before each frame's render, so `drawCalls` is one whole frame.
- **What each tier draws** (pure rules in the new `engine/batching.ts`):
  - **districts:** every building is one block, and only district names show. The ranked building names are dropped: nameBudget's count is set to 0. Hovered, selected and lit names still show. I kept one block per *building*, not one per district footprint. One block per district would leave conduits ending at buildings that are not drawn, and would break hover and click at the overview. The draw-call bound is met anyway.
  - **buildings:** single boxes, with no floor seams and no floor labels.
  - **floors:** floors with their seams, and floor labels for the hovered or selected building.
  - **exploded:** an exploded building always shows its floors.

## Instancing design

Each building now holds a block (a unit box, plus a unit-box outline for the one outline) next to its floors. Each part (a floor, or the block) **keeps its own three.js meshes**. They do two jobs:

1. **Pick target.** Raycasting ignores `visible`, so pick, hover, double-click, lineShot, screenPoint, linePoints, screenBoxes and endsHidden all hit exactly what they hit before.
2. **Holder of the part's look.** Focus dimming, heat, change pulses and rises keep writing to these materials and transforms, untouched.

Each frame, `batchFrame()` (before the render) does this:

- Shows each part or hides it by tier (`partDrawn`).
- Leaves on their own meshes the parts that cannot be batched (`batchable`):
  - exploded buildings: the brief's "explode swaps the building to its own meshes"
  - wire looks and fading looks, whose materials pulse every frame
- Hides the rest and groups them by look (`fillKey`: colour, metalness, roughness, fill and outline opacity, depthWrite, fog). Each group goes into **one InstancedMesh**, drawn far first, so see-through boxes still paint back to front.
  - **Per-instance matrix:** the part's `matrixWorld` × its box size.
  - **Per-instance colour:** the glow (`emissive × emissiveIntensity`).
  - **Per-instance `lineColor` attribute:** the outline colour.
  - The material's shader draws the outline on the box's own faces, about one pixel wide (from `fwidth`).
- Batches the conduits' moving packets the same way: one InstancedMesh per shape and opacity, with the colour per instance.

Instead of a separate `instanceId → building id` table, the hidden source meshes stay as the pick targets. The batch's index map (`groupBatches`) is rebuilt every frame and is the only instance-to-part mapping. Picking never touches it, so picking cannot drift from what is drawn.

**Why the outline is drawn on the box's faces.** My first version drew the outlines as one merged `LineSegments` per look. That drew every box of a look before any of its edges, which changes how see-through floors read against each other. Drawing each box and its edges together keeps the per-part order the separate objects had.

**Pinned bounding sphere (a bug found and fixed).** three.js sorts see-through objects by their bounding-sphere centre. An InstancedMesh computes that centre once, from wherever its instances first stood. When focused, the dimmed batch (570 floors across the city) could then sort ahead of the focused batch. It wrote depth first and blacked out the focused tower behind it.

- **Fix:** every batch's sphere is pinned at the origin, and `renderer.setTransparentSort(transparentOrder)` breaks the tie by `batchRank`: packets first, then boxes from the most opaque to the faintest. Without batches, `transparentOrder` behaves exactly like three.js's own sort.
- **Check:** after the fix, an A/B screenshot of the focused tower, old drawing next to batched, matches. The batched tower averages about 10% brighter, because faint dimmed boxes in front now always draw over it instead of sometimes under it.

**Why heat uses per-instance colour.**

- Task 11 heat changes two things per building: the glow colour (district hue lerped toward the heat colour) and the glow strength (`emissiveIntensity × heatMix.glow`). Change pulses then animate `emissiveIntensity` on top.
- Both reduce to one number per building, the emissive radiance `emissive × emissiveIntensity`.
  - If heat were part of the batch key instead, every heat level, and every frame of a pulse, would need its own batch and its own draw call.
  - Carried per instance (three.js `instanceColor`), they all share one draw call.
- The batch material sets emissive to white × 1, and a shader patch applies the instance colour to `totalEmissiveRadiance` instead of the diffuse colour (`#include <color_fragment>` is removed). Heat, pulses and focus therefore read from the source materials each frame and need no extra bookkeeping.

## How each listed feature is preserved

| Feature | How |
|---|---|
| Picking, click, hover, double-click explode | The source meshes stay the raycast targets (`pickables`). Batches are never raycast. |
| Explode | `batchable(exploded)` is false, so the building draws from its own meshes, floors apart, as before. |
| `WorldDrawn` highlighted / fogged / outlined / fading / hot | These counters read the scene model and materials, which did not change. Wire (outlined) and fading looks stay on their own pulsing meshes (`moving`). |
| Fading under reduced motion (0.3), frozen motion | The pulse code is unchanged and runs on the source materials. Batches copy whatever those materials hold. |
| Task 11 heat (`heatMix` emissive) | Copied per instance each frame (see above). |
| Bookmarks, setCamera, 2D map | Camera code untouched. The tier is derived from the camera every frame. The 2D map never builds WebGL (tier `districts`, drawCalls 0). |
| lineShot | Unchanged. Its raycasts hit the floor meshes, which stay in `pickables` even while hidden. |
| Tours, focus | Focus still writes material opacity. The batch key includes opacity, so focused and dimmed parts land in separate batches, ordered by `batchRank`. |
| Labels, nameBudget | Floor labels: `floorLabelsShown(tier, exploded, target)`. Building names: `buildingNamesShown(tier)` gates nameBudget's count. District names unchanged. |
| keepGhosts / clearWorld | Parts leaving the scene are `unbatch`ed, which restores their default visibility, and are dropped from `parts`. Pools are pruned every frame (`poolChanges`). |

## Tests

- **Unit:** 27 world test files, 533 tests passing.
  - Coverage of `src/renderer/src/world/**` and `components/World/**` is 100% for statements, branches, functions and lines.
  - New: `batching.test.ts`; `zoomTier` (the brief's verbatim test) and `zoomTierAt` in `viewMath.test.ts`; the `WorldDrawn` fields; the WorldView probe's `apply`.
- **TSC:** web and node configs clean. **ESLint:** 0 errors (12 warnings in WorldView, not from this task).
- **E2E:** `world-visual` "4. a 600-building world draws in under 150 draw calls and changes tier with distance" passes:
  - 103 draw calls and tier `districts` at the overview
  - tier `floors` after `apply({type:'focus', ids:[one]})`
  - tier `districts` again back at the overview
  - Full runs, against one build: `world-visual` 4/4 passed (tests 1-3 unchanged and still green); `world-view` plus `world-engine` 16/16 passed (typing p95 passed on its first run).

## Fix round 1 (a304a7a0)

**Districts tier (ruling 1).**
- Far away, each district is ONE hexagonal slab on its platform: `slabsFor` in batching.ts, SLAB_INSET 0.85 of the platform radius, as tall as its buildings on average, at least SLAB_MIN_HEIGHT (one floor).
- Buildings are hidden at that tier (`partDrawn` is false for every building part).
- One InstancedMesh draws all the slabs, plus one LineSegments for their rims and a seam at every floor (`slabSeams`). The seams were added because the plain slab read dimmer than the building blocks it replaced: on this repo's overview the e2e "too dark" check failed at mean 8.2 and passes at 10.7.
- Conduit ends sit on the slab tops (`endHeight`).
- Pick goes through `tierPick`, so the slab and every part of its district resolve to `{kind:'district'}`:
  - Hovering a slab lights the connections of all its buildings.
  - Clicking a slab selects the district, through the same `select(id, …, 'district')` path as the tree: focus plus frame, and no card (districts have none).
- `screenPoint` returns null for buildings at that tier.
- Unit tests cover `districtAt`, `districtsOf`, `slabsFor`, `slabSeams`, `endHeight` and `tierPick`, plus the hover and click mapping in createWorldViewer.
- **New: the buildings tier is held** (`heldTier`) while a building or line is selected, or while a non-hover focus is on parts (search, the tree, a tour step, a slab click).
  - A small world frames those parts from about as far out as its overview (`CLOSE_UP_MIN` is larger than 0.7 of a small world's overview distance), and the slabs would otherwise hide the very parts asked for.
  - `setSelected` now also takes edge ids.
  - The hold follows the last non-hover focus, so hovering a building does not drop the tier under the click that follows. The tier is also recomputed at once when focus or selection changes (`retier`), not only on the next frame, so a click straight after a focus picks what that focus draws.

**Test 4 (ruling 2).**
- Renamed "4. a 600-file world draws in under 150 draw calls and changes tier with distance".
- It asserts `buildings === DEFAULT_MAX_BUILDINGS` (read by regex from src/main/world/group.ts, 60), one slab per district at the overview, and that conduits stay unbatched.

**Brightness (ruling 3).**
- Coverage of the box-face outline band per face is about a+(b−a)/2.
- The A/B shots are in t12-diff/:
  - band-off
  - band-0.15-0.85
  - band-0-0.5: too dim, about 10% darker on big near
  - band-0-0.5-again
  - fix: band [0, 1]
- Chose `EDGE_BAND = [0, 1]`: big near mean Y is within about ±3.6% of da859035.

**Sorting (ruling 4).**
- Whole-scene shots at overview, mid, near and close: small and big fixtures, in neon, blueprint and glass.
- Builds compared:
  - base = da859035, with resources/grammars copied in. Without them base compiled 27 buildings, not 60.
  - fix
  - unbatched = this build with `batchable` false, which isolates the batch sort.
- Images, diff images and numbers.json are in t12-diff/. Reproduce with t12diff.py and zz-t12-diff.spec.ts.txt.
- The overview is excluded: it is the districts tier.
- Each cell lists neon / blueprint / glass.

| pair | fixture | view | px changed >16 (%) | darker by ≥48 Y (%) | mean Y a→b |
|---|---|---|---|---|---|
| base vs fix | small | mid | 2.24 / 0.91 / 0.72 | 0.041 / 0.153 / 0.143 | 29.1→27.3 / 32.5→31.2 / 25.4→24.0 |
| base vs fix | small | near | 0.00 / 0.00 / 0.00 | 0 / 0 / 0 | equal |
| base vs fix | small | close | 1.58 / 1.64 / 0.48 | 0.059 / 0.170 / 0.074 | 46.7→47.5 / 40.6→39.9 / 41.7→41.7 |
| base vs fix | big | mid | 21.22 / 26.26 / 5.91 | 0.169 / 1.069 / 1.103 | 59.3→52.3 / 63.2→54.6 / 41.6→36.0 |
| base vs fix | big | near | 0.83 / 2.12 / 1.71 | 0.012 / 0.160 / 0.203 | 59.1→60.9 / 53.8→52.6 / 42.5→42.4 |
| base vs fix | big | close | 3.72 / 4.29 / 3.96 | 0.846 / 0.958 / 0.937 | 28.7→28.8 / 31.6→30.5 / 26.9→26.4 |
| unbatched vs fix | small | mid | 0.40 / 0.29 / 0.20 | 0.005 / 0.024 / 0.023 | ≈ |
| unbatched vs fix | big | mid | 1.53 / 2.42 / 1.76 | 0.072 / 0.240 / 0.318 | 52.9→52.3 / 56.9→54.6 / 36.9→36.0 |
| unbatched vs fix | big | near | 0.85 / 2.06 / 1.64 | 0.012 / 0.159 / 0.202 | 58.8→60.9 / 53.7→52.6 / 42.4→42.4 |
| unbatched vs fix | big | close | 0.43 / 1.06 / 0.65 | 0.010 / 0.086 / 0.083 | 28.7→28.8 / 31.5→30.5 / 26.8→26.4 |
| base vs unbatched | big | near | 0.00 / 0.02 / 0.07 | 0 / 0 / 0 | ≈ |
| base vs unbatched | big | close | 3.34 / 3.37 / 3.41 | 0.84–0.88 | equal (label placement only) |

- **No dark slots.** Unbatched vs fix is ≤2.4% changed and ≤0.32% darker by ≥48 Y in every view. The diff images show only paired red and blue sub-pixel edge shifts.
- Big mid differs from base by design: the buildings tier draws one block per building instead of floors.
- Big close differs from base by label placement: base vs unbatched shows the same 3.4%, with equal mean Y.
- Fix vs fix-again was 0.00, so the capture is deterministic.

**batchFrame (ruling 5).**
- Dirty flags:
  - `regroup` (which parts are in which batch) is set on a redraw, a tier change, an explode or an opacity change.
  - `refill` (instance matrices, colours and sort order) is set when the camera moves, an animation or a change pulse runs, a floor is still settling, or focus or colour changes.
- Nothing is rebuilt on a still frame.

**E2E helper.**
- The overview now shows slabs, so `world-visual` (`toBuildingsTier()`, before hovering and before the jitter clicks) and `world-view`'s `clickABuilding` wheel in until the tier leaves `districts`.
- `world-engine` needed no change: its `project()` focuses the building, and the focus hold keeps it drawn.
- New check: from the overview a slab pick gives the district, and a click frames it with no card.

**Verification.**
- Unit: world plus components/World, 544 passed, 100% statements, branches, functions and lines on every file.
- TSC web and node clean; eslint 0 errors (12 warnings, unchanged).
- E2E, one build: world-visual 4/4 passed (7.0 min); world-view plus world-engine 16/16 passed (typing p95 passed on its first run).

**Concerns.**
- **OrbitControls r160 bug (not fixed here).** getZoomScale divides by `100 * (window.devicePixelRatio | 0)`. At a DPR below 1 (this laptop reports 0.99999998) that is division by zero, so one wheel notch slams the camera to minDistance. Real users on such displays get this. The e2e works round it by setting DPR to 1 when `|0` gives 0.
- Base worktree builds need the gitignored resources/grammars, or the world compiles to fewer buildings.
- The hold means a selection or focus keeps the buildings drawn at overview distance until it is cleared (Esc or a click on empty ground).

## Fix round 2

**Status: DONE (f4279b09).** All findings in task-12-rereview.md are addressed. The focused and hovered scenes are now in the diff.

**1. Lit lines through dimmed buildings (Important): FIXED, and the PARTIAL finding is closed.**
- New `writesDepth(base, focus, fading)` in batching.ts. A building's material stops writing depth while a focus dims it (k < 1) or while it fades out. applyFocus sets this on every node material, and the batches re-key through fillKey, which includes depthWrite. Dimmed conduit tubes also stop writing depth. Fading floors and fading slabs never write depth.
- The focused diff found three more defects. All three are fixed:
  - **Platforms drawn over dimmed buildings.** A district platform sorted by its centre could draw after a building on it. Now that a dimmed building writes no depth, the platform's dark top covered it. New `PLATFORM_ORDER = -1` draws platforms before everything else that is see-through. This has a unit test.
  - **Packets cut dark squares.** Packet batches drew first (batchRank 0) and wrote depth, so a packet cut the faces of the building behind it out in its own shape. This showed in a304a7a0 and also unbatched, because packets are always batched. They now draw with the lines (LINE_ORDER) and write no depth.
  - **Backdrop hidden under the platforms.** With the platforms first, the stars, dust and ground grid drew after them and failed the depth test wherever a platform lay in front, so the Termpolis overview lost its starfield behind every district. The canvas mean fell to 10.5 against a floor of 10.6, and world-visual test 3 failed. New `BACKDROP_ORDER = PLATFORM_ORDER - 1` draws them first, as they showed before. This has a unit test, and the mean is back to 10.7.
  - **Batched see-through boxes lost their far edges.** A dimmed box in a batch drew front faces only. Unbatched, its GL outline shows all 12 edges once the fill writes no depth. A batch material that writes no depth is now DoubleSide, and its back faces draw only their edge band (alpha 0 off the edge).
- **Focus and hover diff.** Fixture: big. Building: b-src-data--m10, the busiest, with neighbour b-src-data--m6. Themes: neon, blueprint, glass. Scenes:
  - hover: mid view, the pointer on the building;
  - focus: a click, so the card opens and the camera frames the building;
  - focus-hover: the focus, plus a hover on the neighbour.
- Builds compared:
  - base: da859035;
  - pre: a304a7a0;
  - unbatched: this build with `batchable` returning false;
  - fix: this build.
- Each build ran with the temporary probe `setCamera` patch, which is reverted. The spec is t12-diff/zz-t12-focus.spec.ts.txt. Images are in t12-diff/{base,pre,unbatched,fix}-focus/ and the diff images in t12-diff/diff-*-focus/. Numbers are in numbers-focus.json, numbers-cut.json and numbers-lit.json, and in the *-table.md files.
- **Lit-line pixels cut, compared with da859035.** A pixel counts when it is lit in base (B >= 150 and B > R + 40) and at least 48 levels less blue in the variant, even at its bluest within 1 px. This covers neon and glass only, because blueprint's paper is itself blue.

| theme | view | base lit px | a304a7a0 | unbatched | fix |
|---|---|---|---|---|---|
| neon | hover | 174 | 0.00% | 0.00% | 0.00% |
| neon | focus | 5477 | 2.12% | 0.00% | 0.00% |
| neon | focus-hover | 4946 | 1.31% | 0.00% | 0.00% |
| glass | hover | 94 | 1.06% | 1.06% | 1.06% |
| glass | focus | 2040 | 9.02% | 0.00% | 0.00% |
| glass | focus-hover | 2012 | 6.26% | 0.00% | 0.00% |

  (The glass hover entry is 1 pixel and is the same in every build.)
- **Pixels changed by more than 16, across the 9 scenes:**

| comparison | range |
|---|---|
| fix vs unbatched | 1.46-2.35% |
| fix vs a304a7a0 | 0.97-2.19% |
| fix vs da859035 | 2.61-3.23% |
| unbatched vs da859035 | 0.48-2.44% |

- Mean luminance of fix is within -1.9 to +1.3 levels of da859035 in every scene.
- What remains between fix and unbatched is the batch's 1 px shader outline compared with GL lines. Between unbatched and da859035 it is the intended change: dimmed buildings writing no depth, which shows their far edges and the lines behind them.

**2. Slabs carry their members' signals: DONE.**
- New pure module src/renderer/src/world/engine/slabSignals.ts. `slabSignals` gives each slab:
  - heat: the maximum member heat;
  - outline: true when any member is outlined or is proposed-new (wire);
  - fading: only when every member fades;
  - fog: only when every member is fogged.
- `slabLook` resolves the look in the order fading, then fog, then solid.
- buildSlabs draws one InstancedMesh per look. Heat reaches the instance colour through heatMix. A fog slab's rim washes toward the fog tint. Fading slabs pulse with fadeMats and write no depth. Outlined slabs get a proposed-colour shell, OUTLINE_SCALE wide, that pulses with ghostMats.
- `WorldDrawn.slabLooks` reports the per-slab flags at the districts tier.
- Unit tests: tests/renderer/world/slabSignals.test.ts.
- e2e: in world-engine.spec, "from far away a hot building makes its district slab hot". It checks that the slab is cold at first, and that after live latency of 600 ms on b2 the slab is hot with heat above 0. The console-error test stays last in the file.

**3. Minor: DONE.**
- **Esc releases the hold under the pointer.** The hover path passes `held: focusHolds(baseFocus)`. `focusHolds` says a hover holds only when it carries `held`, and Esc clears the base focus. New viewer test: "a hover over a selection keeps its tier hold, and Esc with the pointer still on a building lets it go".
- **Hidden buildings never block lines at the districts tier.** `obstacles()` returns the far pickables (slabs) at that tier. linePoints and screenPoint test only those, and only solid ones (a nodeId or slabIds). Hidden floors are invisible, so they are neither raycast nor drawn. Dimmed and fading parts write no depth.

**Verification**
- Units: 28 files, 556 tests passed. Coverage is 100% on every renderer world and components/World file (36 files).
- TSC: web and node are clean.
- eslint: 0 errors (12 warnings, none new).
- e2e on the final build:
  - world-visual: 4/4 passed. The termpolis neon mean is 10.7, big neon 18.0 and small neon 11.9.
  - world-view with world-engine: 17/17 passed, typing p95 31.6 ms.
- The fix-focus capture was retaken on the final build.
