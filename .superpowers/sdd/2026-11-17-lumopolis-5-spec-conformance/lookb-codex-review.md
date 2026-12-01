# WP-LOOK-B Codex review

## Round 1 (Codex, job d07a14d72cfc13ab-d71879ced212, 69c2b456..5fa7ec4f): LAND AFTER FIXES
- **MED** e2e/world-visual.spec.ts:1296,1332. The pixel test compares whole canvases at a 1% floor, so a camera, backdrop or scene-wide shift could satisfy it. It can also run on the additive fallback and pass. Fix: lock the camera, assert the active blend mode, compare inside a projected district mask, and check that the outside of the mask is stable.
- **MED** tests/renderer/world/threeRenderer.scene.test.ts:797,805. The unit test passes even if the plate shader ignores vLook/uFade. blendEquation==Max is asserted, but CustomBlending and the factors are not. Fix: assert CustomBlending and both factors, and verify the shader output through the masked pixel test (it must fail when the plate and outline are disabled).
- **MED** themes.ts:490,615. The WebGL1 additive fallback (cut gain) can still clip to white under dense overlap. Fix: add a dense-overlap fixture forced onto the fallback, or bound the compositing.
- **LOW** world-visual.spec.ts:1296-1312. `frames` increments before render, so a throwing frame satisfies the wait. Fix: wait for `presented` to advance and check that shader errors did not rise.
- **LOW** threeRenderer.ts:3095. The box refill allocates a SlabInstance per visible floor per frame. Fix: reuse a scratch record.
- **Checked and fine:**
  - the five-module move is faithful (bodies, names, no stale imports or re-exports, no cycles, no newly exported private symbols);
  - the bundle freshness check is kept;
  - the WebGL2/EXT_blend_minmax check is right;
  - the plate is disposed once on redraw;
  - Flat and reduced motion stop all motion;
  - no new GPU leak and no redundant uniform uploads.

## Codex fix-1 review (5fa7ec4f..4deb7740): LAND AFTER FIXES
- HIGH createWorldViewer.ts:215: WorldDrawn.districtBoxes is a mutable tuple but drawn() forwards the renderer's readonly Rect; TypeScript rejects it. Use Rect in both.
- MED e2e/world-engine.spec.ts:391: the outshine test never checks the dimmed capture really used the reduced gain; drop the harness slabgain option and full-gain captures still clear 6%. Assert the effective gain on the drawn slab material.
- MED :381: the locality fixture has one district; fog/fade applied to every district would pass. Add an unchanged second district with its own box and assert it stays stable.
- MED :447: the dense fallback check can pass if near views stop drawing floors (materials still report add, white falls to 0). Assert a stress view draws dense floors at the buildings tier and the capture has visible floor pixels.
- Fine: the JS twin executes the shader's colour statements (both F1 mutations fail), presented wait, error deltas, shared fog tint, renames, ?nomax harness-only, no scratch aliasing.

## Codex fix-1 delta review (4deb7740..487de0fa): LAND AFTER FIXES
- MED e2e/world-engine.spec.ts:532: the dense test accepts any positive box count; at the buildings tier those are simplified blocks, so floors-tier dropping all floors + close camera falling to buildings passes. Require a designated floors-tier view and check its floor instance count.
- MED :462: the locality test passes if district 2 is absent from every shot (box valid, geometry skipped, empty region = 0 changed). Assert visible d2 content in the lit capture first.
- LOW :538: the dense control never checks the reported gain; assert baseline additive gain and the 10x gain per control capture.
- Fine: readonly Rect fix; full/dimmed captures check live uniforms; box share cap + overlap; dense home tier + slabs; header; OUTLINE_SCALE. No production regression from the new drawn() diagnostics.

## Codex delta review 2 (487de0fa..05e51f4c): LAND AFTER FIXES
- MED e2e/world-engine.spec.ts:517: the d2 check counts any bright pixel in its box; 5.7% sabotage rules out today's false pass, but a brighter floor disc could reach 10% with both d2 meshes gone. Compare against a same-camera capture with only d2's plate and slab suppressed.
- LOW :404: the 1e-6 tolerance covers all six coords, but the pose is checked before the requested frame; check the pose for the frame the screenshot uses.
- Fine: floors-tier and floor-count assertions are on the same rows whose PNGs are checked; every capture checks its gain.

## Codex delta review 3 (05e51f4c..ba742b4b): LAND AFTER FIXES
Jobs on david-linux: gemini fetch d07a14d72cfc13ab-1f4fbd91225d, codex (read-only) d07a14d72cfc13ab-ff1d6226344b. No tests run there.
- MED e2e/world-engine.spec.ts:563: hiding d2's plate, slab fill and outline together proves only their combined contribution; the slab alone could clear the 12% gate, and the d1 fog/fade comparisons also let the slab make the change. Add a dimmed-slab capture that keeps the fill and suppresses only the plate and outline, and calibrate the in-box and outside thresholds against a sabotage that removes those layers.
- LOW e2e/world-engine.spec.ts:423: both pose reads sample live camera state and `after.presented` is collected but never checked. Record the camera transform and projection with the render counter, and verify the same frame was current across the screenshot.
- LOW src/renderer/src/world/engine/threeRenderer.ts:1623: splitting a look into drawn and hidden pools can reorder equal-distance ray hits (three same-look slabs, middle hidden: first, third, middle). Keep the original tie order and cover overlapping slabs; the grid fixture uses disjoint districts.
- Fine: default rendering keeps pool order and material settings; hidden geometry and materials follow the existing disposal paths; the height lookup is filled for every plate on rebuild, empty districts included, and empty worlds have none; the static guard covers the app sources and harness; all 49 mutant find strings and test filters checked statically.
