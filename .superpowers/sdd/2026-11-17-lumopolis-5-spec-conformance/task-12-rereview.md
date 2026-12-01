# Task 12 re-review, fix round 1 (1da5b235..a304a7a0)

### Finding Verdicts

- **Pinning the batches at the origin reorders them against conduit tubes, so far tubes cut dark slots (Important): PARTIAL.**
  - The specific defect is gone for unfocused views.
    - Every drawn conduit now has `renderOrder = LINE_ORDER` (threeRenderer.ts:876-878; batching.ts:204), so it draws after every box batch. Slabs sit between at `LINE_ORDER / 2` (threeRenderer.ts:1107-1108).
    - The pixel evidence holds up. In `t12-diff/numbers.json`, unbatched (da859035) against fix changes at most 2.42% of pixels, and at most 0.318% of pixels are 48 or more Y darker.
    - I looked at `fix/small-neon-overview.png`, `fix/big-glass-mid.png` and `diff-unbatched-vs-fix/big-glass-mid.png`. The differences are thin edge fringes on the boxes. There are no slots behind the conduits.
  - Not covered: no diffed scene has a focus or hover applied (every view in zz-t12-diff.spec is overview, closer or aimed). The LINE_ORDER fix creates an occlusion problem in exactly those states; see New Breakage 1.
  - Evidence gap: all three `small-*-near` views are identical across base, fix and unbatched, with mean Y 8.6 to 15.4. The framing is nearly empty, so those rows prove nothing.
- **The batched boxes are about 10% brighter (Important): ADDRESSED.**
  - `EDGE_BAND` is now [0, 1] in place of `smoothstep(0.35, 1.0)`, about 0.5 px per face.
  - I recomputed mean Y from the PNGs. The fix tracks da859035 within -4% to +4%:

    | Theme | View | base (1da5b235) | unbatched (da859035) | fix |
    |---|---|---|---|---|
    | neon | mid | 59.3 | 52.9 | 52.3 |
    | neon | near | 59.1 | 58.8 | 60.9 |
    | blueprint | mid | 63.2 | 56.9 | 54.6 |
    | blueprint | near | 53.8 | 53.7 | 52.6 |
    | glass | mid | 41.6 | 36.9 | 36.0 |
    | glass | near | 42.5 | 42.4 | 42.4 |

  - The `band-*` series attributes the cause to the band: band-off reads 35.1 against 52.3 for the fix (neon mid), and 0.15-0.85 matches the fix.
  - The +12% at mid (59.3 against 52.9) is gone.
- **The districts tier is not one block per district footprint (Important, spec): ADDRESSED.**
  - `slabsFor` and `buildSlabs` draw one hexagonal InstancedMesh with one instance per district, plus a rim and floor-seam LineSegments.
  - `partDrawn` hides every building part at `districts`. `applyTier` swaps the conduits to the `low` curves, which end at the slab tops (`endHeight`).
  - `tierPick`, together with the `rayHit` path for `slabMesh` instanceId (mapped through `slabIds`), resolves hover and pick to the district.
  - Covered by tests:
    - batching.test.ts and createWorldViewer.test.ts: district hover lights the union of its buildings' neighbours, and a district click focuses the district.
    - The e2e slab click: a district pick at the overview, the target moves more than 0.5, and no card opens.
  - `fix/big-glass-mid.png` shows the buildings tier at the mid view. `fix/small-neon-overview.png` shows slabs with seams.
- **Test 4 claims a "600-building" world that has 60 buildings and asserts only `ids.length > 1` (Important, plan-mandated): ADDRESSED.**
  - The test is renamed "4. a 600-file world draws in under 150 draw calls and changes tier with distance".
  - It asserts `far.buildings === compilerBuildingCap()` (read from group.ts), `far.slabs === far.districts`, `drawCalls < 150`, `near.slabs === 0`, and the floors tier after a focus.
- **batchFrame rebuilds every frame (Minor; controller ruling 5): ADDRESSED.**
  - `regroup` is set by clearWorld, applyTier, applyFocus, setExploded and keepGhosts. `refill` is set by a camera move, active changes and the frame they end, floor settling, animateChanges and stopChanges.
  - Heat is static per draw, and a redraw goes through clearWorld. Only `movePackets` runs every frame, and it is frozen under reduced motion. I found no input that is missing a flag.

### New Breakage in the Fix Diff

1. **Important: lit conduits disappear behind dimmed buildings during a focus or hover (threeRenderer.ts:878 with :1158-1163 and the floor material at :725).**
   - `applyFocus` dims unfocused floors to `base × 0.12` opacity, but leaves `depthWrite` true (`depthWrite: !ghost`). The batches copy that.
   - With `LINE_ORDER`, every conduit, including the highlighted flow lines, now draws after those nearly invisible boxes. Wherever a lit line passes behind a dimmed building on screen, it is depth-rejected and shows a gap in the shape of the building.
   - Before (da859035), each object was z-sorted, so a tube behind a faint box drew first and showed through it.
   - Focus and hover are the core interaction: answers, tours, flows and hover all depend on them. No diffed scene covers this state.
   - Fix: set `depthWrite = false` on materials while they are dimmed (k < 1 in applyFocus, re-keying the batch). Then add one focused scene to the before/after diff.
2. **Minor: the tier hold stays on after Esc while the pointer is over a building.**
   - `focusHeld` is updated only by a non-hover `setFocus`. The hover path calls `r3.setFocus({ …, hover: true })` (createWorldViewer.ts:276-284), which does not update it.
   - The hold clears once the hover ends. The districts tier is never unreachable.
3. **Minor: hidden buildings still count as obstacles at the districts tier.**
   - `linePoints` and `lineShot` raycast `pickables`, which include the hidden buildings. At the districts tier, a line can therefore be reported as blocked by buildings that are under a slab and not drawn.
   - `screenBoxes` also lists the hidden buildings, but `tierPick` maps them to the district, so that path is harmless.
4. **Minor: lines never show through a solid box now.**
   - Because LINE_ORDER draws every line last, a line behind an opaque (0.88) building is fully hidden instead of faintly blended through it.
   - This is consistent and acceptable, but it differs slightly from da859035.

Checked and clean:
- Explode cannot start at the districts tier (a double-click resolves to a district), and exploded buildings hide there.
- Dashed lines get `computeLineDistances` per geometry.
- Dispose frees the tall and low geometries. `UNIT_HEX` is shared.
- Reduced motion freezes the packets.
- `setSelected` now takes edge ids.
- The 2D map reports 'districts' and 0.
- The `drawn()` fallback adds buildings, districts and slabs.
- Coverage: batching and createWorldViewer are unit-tested. threeRenderer is the excluded wrapper, as before.

### Tier hold (unrequested `heldTier`), judged

Acceptable. `asked = focusHeld || selected node or edge` keeps the buildings tier while something the user asked for is shown, so a focused part does not dissolve into a slab as the user zooms out.

It is released by a deselect or by `setFocus(null)` (Esc, reset, load), so the districts tier stays reachable. The only stickiness is the hover-and-Esc case in item 2 above.

There is one consequence the controller should know about. After any slab click (which focuses the district), the overview shows buildings rather than slabs until the user presses Esc. That is consistent with the hold, but a user may not expect it.

### Out-of-Scope Observations

- Controller decision (a consequence of ruling 1, not a defect of the fix): the home overview is now the districts tier, where buildings are hidden.
  - At the default view, these are invisible unless a focus or selection holds the tier: heat, planned wireframes, fading proposals, changed-part outlines and fog looks on buildings. `WorldDrawn` still counts them.
  - Consider extending `heldTier` while a proposal is revealed or a fog is applied, or showing the heat and fog of a district's buildings on its slab.
- OrbitControls `devicePixelRatio | 0` divides by zero at fractional DPR below 1. The report names it, and e2e shims it. It is pre-existing and not fixed.

### Verdict

**Fix round: Findings remain open.** The dark-slot finding is PARTIAL: the defect is fixed for unfocused views, but LINE_ORDER cuts lit conduits behind dimmed, depth-writing buildings during a focus or hover (Important, New Breakage 1). Every other finding is addressed.
