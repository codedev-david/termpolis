# Re-review fix 5e (49023538..5e5d51b0)

## Finding verdict
- Click 2-3 px off a small building misses (jitterAim): ADDRESSED. pick = toleratedPick(rayPick, screenBoxes) at threeRenderer.ts:1186; click, hover, pickAt and screenPoint all use pick. Unit tests cover all four required cases (viewMath.test.ts nearestBox/toleratedPick). Report names tests, coverage 100%, local e2e 1-3 pass.

## Checks
- Cache invalidation: OK. Key = frameNo + view-projection matrix + canvas rect. Camera flights/orbit/resize/card-reserve refit/fov (matrix), canvas move or resize (rect), and floor explode/rise/animated positions (all mutated inside animate after frameNo++, so the next pick recomputes) are covered. Re-layout, theme change and world switch go through draw -> clearWorld, which sets boxFrame=-1. DPR irrelevant (client px). Paused scenes: nothing mutates but the camera, which the matrix compare catches. rayPick runs first and calls scene/camera.updateMatrixWorld, so matrixWorld and matrixWorldInverse are fresh when boxes are built.
- Hidden/filtered: focus filtering only dims opacity, never sets visible=false, and the ray hits dimmed meshes too, so boxes match ray behaviour. Behind-camera / near-plane: any corner with NDC z outside [-1,1] skips the whole building (no bogus boxes). Skipped buildings only lose tolerance (the direct ray still works).
- Exploded floors merge into one box per building (floors are consecutive); orbs get their own box. OK.
- Line theft: a direct line hit beats tolerance as ruled. The line must still be touched by the ray (LINE_REACH), so a distant line cannot steal. Same pre-existing semantics.

## Findings
- Minor (box over-approximates the footprint): the box is the screen AABB of the 8 corners, not the silhouette. For a close-up or tilted tall building, the corners of the AABB are empty ground, and a bare-ground click up to ~half a building width from the silhouette can pick it. The effective radius then exceeds 6 px (overview buildings are a few px wide, so negligible there). An exploded building's box also spans the gaps between its floors (harmless: the ray hits the building behind, which wins). Not blocking; tighten later by testing the hull, or per-floor boxes, if deselect-on-ground feels eager when zoomed in.
- Minor: a fat conduit tube that the ray touches in the 2-3 px beside a tiny building returns the edge, not the building (direct hit beats tolerance per ruling). The LINE_END_SNAP only covers points near the line's ends.

## Verdict
Fix round: all findings addressed, no new Critical/Important breakage. Two Minor notes above.
