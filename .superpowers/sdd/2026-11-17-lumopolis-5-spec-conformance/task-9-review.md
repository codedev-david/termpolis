# Task 9 review: bookmarks and the 2D map

### Spec Compliance

- ✅ Spec compliant. Checked against the binding list:
  - `CameraState` and `cameraState()` (null in 2D, `createWorldViewer.ts` `r3 ? r3.getCamera() : null`); `setCamera(s, instant)` returns a Promise and passes `instant || reduced`.
  - bookmarks.ts: `MAX_BOOKMARKS = 20`; `valid()` plus try/catch drop malformed entries and never throw; `saveBookmark` puts the new entry first, replaces the same name and slices to 20; `removeBookmark` filters by name; key `termpolis.world.bookmarks.<projectKey>`.
  - `renderFallback(doc, title)`: `<section class="world-fallback"><h2>`, svg `role="img"` `aria-label="Map of title"`, `ul.world-fallback-list`. Hexagon polygons `data-kind="district"` at the layout x/z, building rects, edge lines, list items with `tabindex="0"`, names escaped. The heading comes from `projectName` (WorldView.tsx), not the key. SVG clicks go through the same `data-kind`/`data-id` handler (`onFallbackClick`).
  - Toolbar props are all present. `termpolis.world.map2d` is remembered (storage guarded by try/catch). `flat = !webgl || map2d` shows the fallback even with WebGL.
  - Choosing a bookmark calls `setCamera(camera, false)` and skips ids that are gone (`hasPart`).
  - e2e: test "8. a saved view comes back after moving away, and the 2D map switch draws an svg map" turns 2D off again at its end; the console check is "9." and stays last.
  - The probe exposes `cameraState`. lineShot and the tween framing are untouched; `rig.to` is purely additive.
- ⚠️ Not verifiable from the diff: the 100% coverage claim, and e2e 9/9. These rest on the report.

### Strengths
- `rig.to` reuses `fly`, so reduced motion and the instant path are shared. `fly` calls `stop()` first, so any earlier flight is resolved when a new one starts.
- Storage failure is handled at every read and write. The bookmark tests cover corrupt data and blocked storage.
- 2D mode is wired thoroughly: viewer paused, legend and ask slot hidden, tour and card routes switched, card cleared on toggle.

### Issues

#### Critical
- None.

#### Important
- None.

#### Minor
1. WorldView.tsx `onBookmark` (the `viewer.apply(openCard).then(() => viewer.setCamera(...))` line). The race is safe on hang and leak, but the sequencing is wrong when the card flight is cut short. Verified in `cameraRig.ts`:
   - `stop()` calls `flight.done()`, so every cancel path (hand drag via `takeOver`, `resetView`/Esc, another flight, `dispose` at threeRenderer.ts:1822) resolves the promise. No hang, no leaked promise.
   - `.then` cannot tell "landed" from "cut short", so `setCamera` runs anyway. If the user drags, presses Esc or picks another part during the 1 to 2 s card flight, the camera is pulled to the saved pose against their action.
   - Two quick bookmark clicks end on the second one. Checked by tracing the microtasks.
   - Fix: keep a per-restore token (or compare `viewer.getSelection()` after the await) and skip `setCamera` when something else has taken over. Add a test for it; none covers a cancelled card flight now.
2. `onBookmark` in 2D with WebGL present: the viewer is paused (`setPaused(covered || map2d)`), so `openCard` may not settle until 3D is switched back on. It resolves on dispose. Either disable "go to" while `map2d`, or restore only the selection in 2D.
3. `onBookmark` is bound to the `viewer` of the click. A world switch during the flight applies the pose to the new world. Rare.

### Assessment

**Task quality:** Approved

**Reasoning:** Everything in the brief is built, with no extras beyond the small `rig.to` hook. Waiting for the card flight and then flying to the saved pose is correct on the happy path and cannot hang or leak, because `stop()` always resolves the flight. The only gap is that a cancelled flight still triggers the saved pose (Minor 1), which is worth a small token guard.
