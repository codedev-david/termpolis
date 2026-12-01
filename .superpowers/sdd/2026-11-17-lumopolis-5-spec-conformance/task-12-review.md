# Task 12 review: semantic zoom, instancing and level of detail (da859035..1da5b235)

### Spec Compliance

- ❌ Issues found:
  - **Districts tier is not "one block per district footprint" (brief, Interfaces).** `partDrawn('block', 'districts')` and `partDrawn('block', 'buildings')` both return true (batching.ts `partDrawn`; threeRenderer.ts:754-767 builds one block per building). The districts and buildings tiers therefore draw the same geometry. They differ only in labels, because `buildingNamesShown` sets nameBudget to 0 (threeRenderer.ts:~1606). The report gives two reasons for this. The first, that district slabs "would break hover and click", is contradicted by this task's own design: picking already goes to hidden floor meshes, and three r160 `Raycaster` ignores `visible` (node_modules/three/src/core/Raycaster.js:88-92). The second, conduit endpoints, is a real visual concern but a solvable one. The spec line ("districts from far away") is arguably met, because district plates, district names only and seamless blocks read as districts. The brief's explicit interface is not met. **Decision needed:** either build district slabs (one InstancedMesh with ≤ maxDistricts instances, conduits ending on slab tops), or amend the brief to say "blocks per building + district names only". A slab has a UX cost: a click on a slab picks a hidden building inside it, which argues for amending.
  - **e2e test 4 claims "600-building" but the world has 60 buildings** (e2e/world-visual.spec.ts:728). The compiler caps worlds at `DEFAULT_MAX_BUILDINGS = 60` (src/main/world/group.ts:64, 443), and nothing in src passes `maxBuildings`. The test asserts only `ids.length > 1` (:739). The name is plan-mandated, so this is **Important, plan-mandated**. See concern 1 below.
- ⚠️ Accepted deviations and resolved contradictions:
  - The brief says zoomTier's `zoom` is "the same one nameBudget takes", but its verbatim test (`zoomTier(0.1)` gives 'districts') only works as *closeness*. nameBudget's ratio is 1 at the overview and falls as the camera nears. The implementer resolved this with `zoomTierAt(ratio) = zoomTier(1 - ratio)` (viewMath.ts), so floors start at ratio < 0.3, the same point as `ZOOM_ALL_NAMES`. This is a sound resolution. Constants `ZOOM_FAR = 0.25` and `ZOOM_NEAR = 0.7` are exact. ✅
  - Picking uses hidden source meshes instead of an `instanceId` table. This is acceptable and arguably more robust; see concern 3 below.
  - "One InstancedMesh per (theme, look)": the batch key is the fill look (colour, metalness, roughness, opacity, lineOpacity, depthWrite, fog), so focus dimming adds batches. This meets the requirement in spirit.
- ✅ Verified from the diff:
  - `WorldDrawn.tier` and `WorldDrawn.drawCalls`: `renderer.info.autoReset=false` with a reset before each frame, so every composer pass is counted (threeRenderer.ts render loop). The 2D path reports 'districts' and 0.
  - Explode: `batchable(exploded)` is false, so the building draws from its own meshes.
  - Wire and fading looks stay on their own meshes (`moving`, :1739).
  - Heat and change pulses are copied per instance as emissive × intensity.
  - Reduced-motion packets and pulses are untouched.
  - lineShot, screenPoint and linePoints keep the same `pickables`.
  - Labels: districts-tier building names are gated, and floor labels show for the hovered or selected building at the floors tier.
  - The `apply` probe is gated by `exposesWorldProbe`.
  - Coverage: batching.ts, the viewMath additions, createWorldViewer and WorldView are tested. threeRenderer stays the excluded wrapper.

### Strengths

- The pure rules are cleanly split into `batching.ts` and fully unit-tested, including the transparent-sort comparator and the pool diff.
- Keeping the source meshes as both pick target and look holder means focus, heat, pulses, rises, lineShot and hover need no new bookkeeping. Picking cannot drift from what is drawn.
- Moving heat and pulses into per-instance emissive (`instanceColor` routed to `totalEmissiveRadiance`, `color_fragment` removed) avoids one batch per heat level. In three r160 the fragment prefix defines `USE_COLOR` when instancing colour is on (WebGLProgram.js:794), so the `#ifdef USE_COLOR` patch is live. Instance colours are linear `THREE.Color` values in a Float32 attribute, so they match the uniform path and are not clamped.
- Draw calls really drop: 1445 to 103 at the overview of the same world (report), and the bound is checked in e2e.
- The report was honest about the 60-building cap and the brightness difference.

### Implementer concerns, judged

1. **Compiler cap (600 files → 60 buildings).**
   - The cap applies to every compiled world in the product, so the 600-file fixture *is* the realistic "large repository" case. With an unbatched baseline of 1445 calls, the bound of 150 is a real batching-regression detector for that case.
   - It does not prove that the renderer scales with building count. Conduit tubes are still one Mesh per conduit (threeRenderer.ts:806-808), and dashed conduits are one Line each. They are most of the 103 calls (60 conduits), so a true 600-building world with proportional conduits would exceed 150 by a wide margin.
   - Recommendation: either (a) amend the brief and test name to "a 600-file repository (60 buildings at the compiler cap)" and assert the building count, or (b) keep the name and load a synthetic 600-building, ~600-conduit doc through the world-engine harness (e2e/world-engine.spec.ts already loads world docs). Option (b) also requires instancing conduit tubes and lines.
   - Since the product cannot produce more than 60 buildings, (a) is the proportionate fix. As written, the test title states a property nobody tests.
2. **Districts draw one block per building.** This is a brief deviation (see Spec Compliance). It matters to a user only in that "districts" and "buildings" look identical apart from building names. The stated hover/click reason does not hold under this design. This needs a decision from the controller or David, not a silent pass.
3. **Picking via hidden per-floor meshes.**
   - Correctness: three r160 raycasts regardless of `visible` (Raycaster.js:88-92). The renderer already relied on this for the `visible:false` pick tubes (:820).
   - Raycast cost: unchanged, with the same `pickables` count as before the task.
   - Memory: the per-floor BoxGeometry, EdgesGeometry and two materials existed before. The task adds one block and one outline per building, which share UNIT_BOX and UNIT_EDGES. Hidden meshes never upload GPU buffers until drawn.
   - It does not defeat the purpose, because the spec's purpose (draw calls, smoothness) is met.
   - Small side effect: at the far tiers a solid block is drawn, but the 0.15·fh gaps between the floors inside it are not pickable. This is negligible given the tolerance boxes.
4. **About 10% brighter batched floors.** This is a real deviation from "look the same". The report's explanation ("faint dimmed boxes in front now always draw over it instead of sometimes under it") is weak. three.js already sorts each separate floor back to front, so dimmed boxes in front drew after the tower before this change too. Likely causes, most likely first:
   - (a) **The outline is drawn on the box faces** (`smoothstep(0.35, 1.0, edgePx)`, :1695). The band is up to about 1 px on *each* face meeting an edge, so interior edges render about 2 px wide, against the old 1 px GL line. Edges are the brightest pixels, and UnrealBloom amplifies the extra width. At low quality (pixel ratio × 0.5) the band is relatively wider still. Back edges are no longer drawn, which darkens slightly, but bloom on the doubled front edges likely dominates.
   - (b) **The sort changed.** Batches all tie at the world origin (:1718) and draw by rank: focused first, dimmed after. Dimmed boxes *behind* the tower are now depth-rejected instead of showing through its 12% transparency.
   - Ruled out: colour space (instance colour and uniforms are both linear), missing `instanceColor` (it is created at batch creation), and material differences (colour, metalness, roughness, opacity, depthWrite and fog are copied from the source).
   - Fix: narrow the band to about 0.5 px per face (for example `smoothstep(0.0, 0.5, edgePx)`), then repeat the A/B with the band off, then on, to attribute the difference. Screenshot-diff the overview as well as the focused tower.

### Issues

#### Critical (Must Fix)
None.

#### Important (Should Fix)
- **threeRenderer.ts:1718 with transparentOrder (:1657): pinning every batch's bounding sphere at the origin also reorders batches against non-batched transparent objects.**
  - The affected objects are conduit tubes (MeshBasicMaterial with transparent and depthWrite true, :806), exploded floors, wire and fading buildings, fog sprites and seal rings. All boxes now sort at the depth of the world origin.
  - Conduit tubes on the far side of the origin now draw *before* every box. Boxes behind such a tube are then depth-rejected where the tube covers them, so far conduits cut dark slots through the buildings behind them. Before this change, those boxes drew first and the tube blended over them.
  - This is a "look the same" risk that the implementer's A/B (focused tower only) did not cover.
  - Fix: either give the tubes and other world transparents a renderOrder band relative to the batches, or split the batches into near and far halves around the camera. At minimum, add a whole-scene before/after screenshot diff for the small and big fixtures in two themes.
- **The ~10% brighter batched boxes are a "look the same" violation** with a misattributed cause; see concern 4 (:1695).
- **District tier is not per district footprint** (brief deviation); see Spec Compliance and concern 2.
- **e2e/world-visual.spec.ts:728/739: the test title claims 600 buildings while the world has 60, and only `ids.length > 1` is asserted.** Plan-mandated name. See concern 1.

#### Minor (Nice to Have)
- **threeRenderer.ts:1737-1795: `batchFrame` rebuilds every batch every frame, even when nothing moved.** Each frame it:
  - runs a second `world.updateMatrixWorld()` (the render traverses again)
  - builds a new Set of ghost and fade materials
  - builds a template-string `fillKey` per part
  - sorts each batch
  - runs `setMatrixAt` for every part
  This is fine at the 60-building cap, but it is GC churn on the hot path. Cache keys per material, or add a dirty flag.
- **batching.ts `fillKey` keys on `color.getHex()`.** That is an sRGB-rounded hex of a linear colour, so colours that are nearly equal can merge into one batch. This is visually negligible.
- **Wireframe (planned) buildings now draw as one ghost block at the far tiers instead of floor-wise wireframes.** This is consistent with the brief's tiers, but it is a visible change that "wireframes look the same" did not call out.

### Assessment

**Task quality:** Needs fixes

**Reasoning:** The batching architecture is well factored and the draw-call cut is real. However, the districts tier collapses into the buildings tier against the brief, test 4 claims a building count it does not have, and two unverified visual changes violate the binding "look the same" requirement: the face-drawn outline brightening, and the origin-pinned sort reordering batches against conduit tubes.
