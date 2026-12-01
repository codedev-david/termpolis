# Task 12 re-review, fix round 2 (a304a7a0..f4279b09)

### Finding Verdicts

- **1. Important: lit conduits cut by dimmed, depth-writing buildings during focus or hover (and the earlier dark-slot PARTIAL): ADDRESSED.**
  - The code:
    - `writesDepth(base, focus, fading)` is at batching.ts:162-164. `trackBase` records `userData.depth` (threeRenderer.ts:281).
    - `applyFocus` sets `depthWrite` on every node material (threeRenderer.ts:1220) and on every tube (:1234), then sets `regroup = true`.
    - The batches pick up the change because `fillKey` includes `depthWrite` (regroupBatches, :2019).
    - Every `n.mats` entry is created through `trackBase`. Fog sprites and process shells are not in `n.mats`. So no material that started without depth writes gains them when the focus clears.
  - The pixel evidence:
    - Nine scenes: hover, focus and focus-hover in neon, blueprint and glass, each against da859035, a304a7a0, unbatched and fix.
    - I recomputed the lit-line cut from the PNGs, using t12cut.py's definition. It reproduces exactly: a304a7a0 cuts 2.12% / 1.31% (neon focus / focus-hover) and 9.02% / 6.26% (glass); fix cuts 0.00% in every scene.
    - At a looser 24-level threshold, fix is still 0.00% everywhere. a304a7a0 is 6.68% (neon focus) and 12.99% (glass focus).
    - Blueprint is excluded from the report's table. Under the same metric I measured a304a7a0 at 0.27% / 0.19% and fix at 0.00%.
    - Pixels 48 or more levels darker, fix against da859035, are 0.06-0.21% in the focus scenes. a304a7a0 was 0.16-0.50%.
  - Images:
    - `pre-focus/big-glass-focus.png` shows dark packet squares inside the selection ring and broken line segments. `fix-focus/big-glass-focus.png` has neither.
    - `diff-base-focus-vs-fix-focus/big-blueprint-focus-hover.png` shows only thin box-edge lines, the far edges that now show. There are no blocks shaped like slots.
- **2. Ruling: slabs carry their members' signals: ADDRESSED.**
  - slabSignals.ts:20-35:
    - heat is the maximum member heat, and `hot` is heat > 0;
    - the outline is set when any member has `outline` or look `'wire'` (planned; sceneModel.ts:7, :166);
    - fading and fog are set only when every member has that look (`ms.length > 0 && every`);
    - `slabLook` puts fading before fog.
  - The renderer:
    - Heat reaches the instance colour through `heatMix` exactly as buildBuilding does (threeRenderer.ts:1124-1125).
    - A fog slab gets 0.6 opacity and a rim washed toward the fog tint (:1127).
    - A fading slab writes no depth and pulses through fadeMats (:1150).
    - The outline is an `OUTLINE_SCALE` shell in ghostMats (:1155-1168).
  - Tests:
    - slabSignals.test.ts covers each rule and an empty district.
    - The e2e test "from far away a hot building makes its district slab hot" asserts `slabLooks` cold, then hot with heat > 0, at the districts tier. The console-error test stays last in the file.
- **3a. Minor: Esc keeps the tier hold while the pointer is over a building: ADDRESSED.**
  - `focusHolds` is at batching.ts:151-154. The hover passes `held: focusHolds(baseFocus)` (createWorldViewer.ts:292), and `setFocus` assigns `focusHeld = focusHolds(f)` unconditionally (threeRenderer.ts:2261).
  - This is the only hover caller. A viewer test covers hover, then select, then Esc.
- **3b. Minor: hidden buildings block lines at the districts tier: ADDRESSED.**
  - `obstacles()` returns `farPickables` at the districts tier, and `solid()` accepts a nodeId or slabIds (threeRenderer.ts:1662-1667). linePoints (:1683) and screenPoint (:1710) use both.
  - These are the only raycasts besides `rayHit`, which already took `farPickables` at that tier.

Draw-order claims, checked:
- Backdrop: `BACKDROP_ORDER = -2` for the stars, the dust and the grid.
- Platforms: `PLATFORM_ORDER = -1`. A platform's top is at y = 0, under everything that stands on it. A ray from the camera to any point at y ≥ 0 cannot cross a platform first, so drawing the platforms early hides nothing.
- Packets: the packet batch now uses `depthWrite: false` and `LINE_ORDER` (:2045-2047).
- Dimmed tubes stop writing depth (:1234). The `(f && !on) ? 0 : 1` precedence is correct.
- Dimmed batches use DoubleSide with back faces drawn as edge band only (:1932, :1951).
  - In three 0.160, a transparent DoubleSide material renders in two passes, back then front, so ordering inside a box is correct.
  - It adds one draw call per dimmed batch, during a focus only. The draw-call test is unfocused.
- Unit tests pin the ordering (batching.test.ts, "draws the platforms before every batch", "draws the backdrop before the platforms").

### New Breakage in the Fix Diff

No Critical or Important issues.

1. **Minor: the slab outline shell's bottom ring lies flat on the platform top (threeRenderer.ts:1159).**
   - `UNIT_HEX` is base-anchored (`.translate(0, 0.5, 0)`, :515), so scaling by `OUTLINE_SCALE` grows the shell upward from `sl.y`, which is the platform top.
   - `1.08 × SLAB_INSET × radius` stays inside the platform, so that ring is coplanar with the platform's depth-writing top face, which draws first. It may shimmer.
   - A building's shell is centred, so it dips 4% below the platform instead.
   - The slab rim's own bottom ring has had the same property since round 1.
   - Fix: lower the shell by `0.04 × height`, or scale it about the slab's mid-height.
2. **Minor: dust in front of buildings now draws under them (threeRenderer.ts:487).**
   - Before, the dust Points sorted at the world origin, so motes in front of farther buildings blended over them. With `BACKDROP_ORDER`, every mote draws first, and a 0.88-opacity box in front of a mote hides it.
   - This affects high quality only. The motes are faint (0.5 opacity, 0.6 size).
   - The report's "as they showed before" holds for the stars and the grid, but not exactly for the dust.

Checked and clean:
- Picking and hover: `rayHit` resolves `userData.slabIds`, one InstancedMesh per look. All the slab meshes are in `farPickables`. The shell and rim lines are not pickable.
- Disposal: clearWorld disposes `slabMeshes`, and `world.traverse` frees the line geometries and materials. `UNIT_HEX` and its edges are in `shared`.
- Reduced motion: `t = 0` freezes `gp` at 0.55 for the slab shell (ghostMats), and fading slabs hold at `FADE_MID` (fadeMats).
- Dirty flags: applyFocus sets `regroup` after changing depthWrite. The slabs are rebuilt only in draw, which goes through clearWorld. Slab visibility follows applyTier.
- Unchanged by this diff: explode, bookmarks, tours and the 2D map. The 2D `drawn()` fallback now includes `slabLooks: []`, and its tests are updated.
- `lineShot` was not touched (it frames through `rayHit` and fitView).
- Coverage: slabSignals.ts falls under the 100% engine gate (vitest.config, `src/renderer/src/world/engine/**`), and its tests cover every branch. threeRenderer and createWorldViewer remain the excluded wrappers.

### Out-of-Scope Observations

- `keepGhosts` buildings (removed parts fading out after a redraw) keep `depthWrite` true while their opacity falls. They can briefly cut lines drawn after them (LINE_ORDER) for the length of the fade. `writesDepth`'s `fading` covers only the proposal look `'fading'`.
- The renderer path for the outline, fading and fog slab looks has no e2e assertion. Only the pure module is unit-tested, and the e2e test covers heat. This meets the ruling's "an e2e assertion"; noted for the final review.

### Verdict

**Fix round: All findings addressed, no new Critical/Important breakage.** Two new Minor findings: the shell's bottom ring is coplanar with the platform, and dust is now ordered under the buildings.
