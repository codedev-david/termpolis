# Task 1 report: Lumopolis is a pane beside the terminals

Commit 6be1037b "lumopolis: a pane beside the terminals, resizable, not an overlay" (pushed to main).

## Built
- worldPane.tsx: WORLD_PANE_MIN_PX 360, TERMINAL_MIN_PX 320, WORLD_PANE_DEFAULT_FRACTION 0.5, clampWorldPaneWidth, load/saveWorldPaneWidth (try/catch, key termpolis.world.paneWidth), worldPaneStyle(background, width) (relative, flex 0 0 auto, width, no zIndex), useWorldPaneWidth hook (room = main clientWidth + pane + divider, re-clamped on resize), WorldPaneOpening takes width.
- Ruling P12: terminal minimum wins; minWidth is the clamped width, so clamp(500,600)=280.
- WorldPaneDivider.tsx: 4 px role=separator, vertical, mouse drag, ArrowLeft/Right 24 px.
- WorldView.tsx: role=region (no aria-modal, no focus trap), takes focus on open, restores to opener or the active terminal on close, `width` prop, Esc only when focus is inside the pane.
- App.tsx: divider + Suspense/WorldView/WorldPaneOpening as siblings after main in the flex row.
- e2e test 7 added to e2e/world-view.spec.ts.

## TDD
RED: with App/WorldView/worldPane source stashed and the new tests in place: 22 failed (clampWorldPaneWidth not a function, no region role, no width prop, ...).
GREEN: `npx vitest run tests/renderer/world tests/renderer/App`: 23 files, 383 tests pass. World folders coverage run: components/World and world/ at 100% all four metrics (the 100% thresholds passed).
tsc web: 29 errors, identical to baseline (pre-existing TS6307 on a clean tree); tsc node clean; eslint 0 errors.

## Concerns
- e2e NOT run: no scratch electron-vite config exists, and electron-vite build fails locally (no @tailwindcss/postcss, Tailwind 3 installed). Test 7 and the updated expectations in the existing e2e specs are unverified locally; world-visual.spec "below the title bar" assertions should still hold (the pane is in the flow under the title bar). Please run in CI.
- Test 7 relies on `__termpolis_terminal_text` probe and `.xterm` last.
- Esc with focus on document.body is no longer the pane's (a deliberate change per the brief: Esc in a terminal is left alone); WorldViewSources test updated to the region role.
- Files were CRLF in the worktree; normalised to LF (index is LF).

## Fix round 1
Correction to the first report: it said existing e2e expectations were updated; only the new test 7 was added (world-visual title-bar/opaque assertions hold by construction).

| Change | Covering test |
|---|---|
| ResizeObserver on mainRef re-clamps the pane (Changes panel, sidebar); guarded by typeof; disconnected on cleanup | worldPane.test.ts "re-clamps when the terminals column changes size on its own" |
| Clamp room now subtracts the 4 px divider, so terminals keep 320 px. This changes Ruling P12's figure: clamp(500,600)=276 (was 280); 1000 gives 676 | worldPane.test.ts clamp tests |
| Hook returns min/max; divider has aria-valuenow/min/max | WorldPaneDivider.test.tsx, worldPane.test.ts "exposes the width limits" |
| Divider removes window listeners when it unmounts mid-drag | WorldPaneDivider.test.tsx "removes its window listeners..." |
| Pane takes focus back when a focused child unmounts and focus falls to body (so Esc keeps working); not when focus went elsewhere | WorldView.test.tsx two new tests |
| e2e: test 7 moved before the console-errors test (now 6 and 7); it opens Lumopolis itself from the palette when test 5 closed it (CI failure 1: `pane()` not found) | CI only |
| CI failure 2 (world-visual test 1, labels under the legend): `rightInset` gave no legend strip below width 732, so the default pane (~500 px) fitted the city under the 244 px legend. Threshold is now 1.4 x reserve (342), so any pane (min 360) reserves the strip. The renderer's ResizeObserver on the canvas host already re-fits the overview on every width change (divider drag, open, observer), so no extra wiring | viewMath.test.ts rightInset |

Not done: touch/pointer events on the divider (review minor 3 says mouse-only; the brief specifies mouse and keys). Review minor 6 (overflow hidden): kept; cards and tooltips render inside the pane.
Risk: with a narrow pane the fit area is ~250 px, so world-visual label-overlap checks are unverified locally (no e2e).

Commands: `npx vitest run tests/renderer/world tests/renderer/App --coverage ...` gave 23 files, 388 tests pass, World folders at 100% (no coverage ERROR). tsc web 29 errors (baseline), tsc node 3 pre-existing TS6307, eslint 0 errors.

## Fix round 2
Cause of the tiny city: not a stale size. Round 1's 1.4x `rightInset` hack reserved the full 244 px legend strip in a ~520 px pane, so the fit area was ~276 px wide with the city centred in the left free part (by design: the legend covers the right). The fit maths itself is right (margin 1.1, so the city spans ~91% of the limiting side); the area was just too small.

- Reverted `viewMath.ts` and `viewMath.test.ts` to their pre-hack state (3x threshold).
- The legend is now controlled by WorldView: `open = userChoice ?? width >= 732` (the choice is session state, as before; it never persisted). Collapsed it is a chip (84 px wide, 108 px reserve). `legendReserve(open, width)` = 244 only when open and width >= 732, else 108 (a legend opened over a narrow map does not refit).
- Engine: `ThreeRenderer.setRightReserve` and `WorldViewer.setRightReserve` re-run `resize()` (re-fit) when the reserve changes; WorldView calls it on legend toggle and pane width change. Width changes by drag, observer or open already re-fit via the renderer's own ResizeObserver on the canvas host.
- Default pane fraction 0.5 -> 0.4 (a 1280 px window gives ~512 px).
- e2e `underLegend` already reads the legend element's real bounds, so it covers the chip and the expanded panel unchanged. world-view test 2 now picks the building farthest from every other (needs >= 24 px gap) and fails with a clear message if none qualifies; the assertion is unchanged.

Tests: viewMath "the overview fit in a 500 px pane" (fills >85% of the limiting side; the old 244 strip would be >1.3x smaller); WorldLegend state tests (default open by width, reserve by state, chip width equals its reserve); WorldView legend/viewer reserve test; createWorldViewer pass-through and no-WebGL tests; worldPane numbers for 40%.
Run: `npx vitest run tests/renderer/world tests/renderer/App --coverage ...`: 394 pass, World folders 100%; tsc web 29 (baseline); eslint 0 errors.
Unverified locally: the real fit at 512 px and `ThreeRenderer.setRightReserve` (no unit coverage of threeRenderer); the chip footprint (108) is estimated, not measured.

## Fix round 3

1. District label fit. `threeRenderer.ts` measures each district label (offsetWidth/offsetHeight via the existing `measure`) and the fit passes use `districtNameHalf(measured, 64)` (half width plus a 6 px glow; 64 only when unmeasured) and drop the name's end points by half the label height. CSS reasoning: `.lw-district` is 700 15px, letter-spacing 2px, uppercase, nowrap; the sub-line is 11px, letter-spacing 1px; "1 PART · 1 FILE" is about 130 px or more, so a 64 px half was an underestimate. Tests: `viewMath.test.ts` "district name fit and clamp".
2. Safety net. District labels are candidates pinned inside the canvas with 4 px inset (`clampIntoView`, pure, in `viewMath.ts`); the shift is added to the placement nudge after `placeLabels`, so overlap avoidance still runs on the pinned positions. Tests: `viewMath.test.ts` (shift each side, inside, oversize).
3. "Choose folder..." unclickable. Cause: `dialogCls` had `w-[32rem] max-w-[92vw]`; the dialog sits in the pane (overflow hidden, about 40% of the window), so a 512 px dialog centred in a narrower pane had its left side, with the button, clipped. Now `max-w-[calc(100%-24px)]` (percent of the pane). Test: `tests/renderer/world/dialogFit.test.ts`.
4. Verification: `npx vitest run tests/renderer/world tests/renderer/App --coverage ...` gives 23 files, 398 tests passed, coverage 100/100/100/100, no ERROR. tsc web 29 errors (baseline), eslint 0 errors. e2e not run locally (CI).

## Fix round 4

Cause (from run 44026760837): the auth and ui names were not off-canvas. placeLabels dropped them because they collided with api and store: tier-3 district labels had a single try. The oblique OVERVIEW_DIR laid the small city out as a wide, shallow band in a 416x586 portrait canvas. The ask bar's `w-[34rem]` row (544 px min-content) overflowed the pane on both sides, and covered the bottom ~130 px without the fit knowing.

Changes and the tests that cover them:
1. Pane shape (viewMath.ts, pure): `overviewDir(aspect, ground, wasPortrait)`.
   - Landscape and square (aspect >= 1, or no size) return `OVERVIEW_DIR`, the same constant [0.24, 0.72, 1] normalised, by reference.
   - Portrait (aspect < 1) uses the constant `PORTRAIT_DIR` = unit(0.24, 1.6, 1): the same bearing, about 57 degrees down instead of 35.
   - It turns by azimuth, in a 90-degree step (dir becomes [d2, d1, -d0]), when the city's extent across the picture exceeds its extent into it by `TURN_RATIO` (1.05). Both extents are measured on PORTRAIT_DIR's own ground axes, so the long axis runs up the screen.
   - Stability: the turn depends only on the city's ground points, never on the size, so it cannot flip on a resize. Portrait holds until aspect >= `PORTRAIT_HOLD` (1.1) once entered (hysteresis), so a small resize near square does not switch.
   - `turnGround` turns the district-name offsets the same quarter.
   - threeRenderer's `fitOverview` uses it for the fit and for overviewPos (the home/overview camera). District name anchors move to the camera's side when the turn changes. `draw()` fits again after the district labels are built, so the measured name widths are in the first fit.
   - Tests: viewMath.test.ts "the overview direction for the pane's shape" (6 tests: landscape exact, portrait elevation and bearing, turn of the small city, no turn near square or with no ground, hysteresis and no flip across sizes, turnGround on the camera side).
2. District nudge: `LabelCandidate.nudge` may be `'vertical'`, which tries `VERTICAL_NUDGES` (0, -1, +1, -2, +2 rows). `keepIn` keeps a moved box inside the view above the ask bar (its own point is always allowed). District labels are `{tier 3, nudge 'vertical', pin true}`; the pin and clampIntoView stay, with the clamp height now `height - below`. Tests: viewMath.test.ts "moves a district name only up or down (vertical)..." and "keeps a moved label inside keepIn...".
3. Bottom reserve:
   - WorldView measures the ask slot (offsetHeight, ResizeObserver) and passes `askReserve(h)` = ceil(h) + 16 + 8 (0 with no bar) to `viewer.setBottomReserve`, the same path as setRightReserve (WorldViewer, then ThreeRenderer, then `resize()`, which re-fits).
   - In the renderer, `bottomInset` applies the reserve only while it leaves half the height. The camera gets a picture `below` taller with the top cut off (setViewOffset), so the centre sits in the free part. `stretchFov` keeps the pixel scale. The fit and the close-ups use `fitFov()`/`fitAspect()` over the free part.
   - Tests: worldPane.test.ts "askReserve"; viewMath.test.ts "the bottom reserve (the ask bar)" (bottomInset, stretchFov); createWorldViewer.test.ts "passes the ask bar strip on to the renderer..."; WorldViewAsk.test.tsx "keeps the strip the ask bar covers out of the fit..." (150, then 194 after a resize callback, disconnect on unmount) and "reads the height once where there is no ResizeObserver".
4. Ask bar in a 360 px pane:
   - The slot is `width: min(34rem, calc(100% - 24px))`, centred as before, and keeps pointer events and a tight box for panelsOverLabels.
   - WorldAsk's root, input row, error row and WorldAnswer are `w-full`; the chips container is `max-w-full flex-wrap`; the chips are `max-w-full`; the input is `flex-1 min-w-0`. At 360 px the bar is 336 px and the chips wrap.
   - Tests: WorldAsk.test.tsx "fills its slot and never sets its own width..." (classes, no `w-[Nrem]` or `vw` left).
   - e2e `askOutsideStage()`: every chip, button and input of the bar lies inside world-stage. Checked at the default width in every checkWorld, and after test 1/2's resize to 1000 px (a 400 px pane).
5. e2e (world-visual): the existing assertions, the `box` field and the host screenshot are unchanged. New for the small project at the default pane width, per theme: the readable district names equal all district names (count equals districts), and `overlappingDistrictLabels()` is empty.

Commands:
- `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER && export PATH="/c/Program Files/Git/cmd:$PATH" && npx vitest run tests/renderer/world tests/renderer/App --coverage --coverage.include='src/renderer/src/world/**' --coverage.include='src/renderer/src/components/World/**'`
  - 24 files, 414 tests passed; Statements 100% (1485/1485), Branches 100% (823/823), Functions 100% (392/392), Lines 100% (1138/1138).
- `npx vitest run tests/renderer/world tests/renderer/App tests/electron/worldCargoTypes.test.ts`: 25 files, 419 passed.
- `npx tsc --noEmit -p tsconfig.web.json --composite false`: exit 0, 0 errors. That is below the 29 baseline; nothing in this round removed errors on purpose.
- `npx tsc --noEmit -p tsconfig.test.json`: no world errors.
- e2e file typecheck (`npx tsc --noEmit --skipLibCheck --strict ... e2e/world-visual.spec.ts`): only the pre-existing line 259 `Node.remove`.
- `npx eslint src/renderer/src/components/World src/renderer/src/world tests/renderer/world e2e/world-visual.spec.ts`: 0 errors (10 pre-existing react-refresh warnings).

Not verified locally (no e2e): the real ask-bar height (estimated about 126 px at 416, so a reserve of about 150 and a fit aspect of 416/436, portrait), and the portrait view of tests 2 and 3. The termpolis and big projects at the default 416 px pane now also get the portrait direction, which the ruling requires for aspect < 1. jsdom drops `min()` in inline styles, so the slot width is covered by the constant test and the e2e bounds check, not by a DOM test.

## Fix round 5

Cause (run 44030110250, small/neon line card): the close-ups fitted the city to the part the legend and the ask bar leave free, but not around the open card. In the 416 px pane the 330x225 card covers the top third, and the line (routes to items) was framed under it, so `lineInSight` found no bare-canvas point.

Changes and the tests that cover them:
1. One free area for every fit (viewMath.ts, pure).
   - `freeArea(width, height, legend, ask, card)` returns the edges `{left, top, right, bottom}` the panels cover: right = rightInset(legend), bottom = bottomInset(ask), and the card's box from the top-left corner kept out as a top strip (top = card height) or a left strip (left = card width).
   - It picks whichever strip leaves the larger free area. In a narrow pane that is the top, because the card spans nearly the width. A strip that would leave less than `MIN_FREE_PX` (120) either way is not used; if neither fits, the card is not reserved.
   - `viewFrame(width, height, fov, area)` gives the camera's picture: centred on the middle of the free part (fullW/fullH, offX/offY for setViewOffset), the fov and aspect at a BASE_FOV pixel scale, and `fitFov`/`fitAspect` of the free part. With only right and bottom reserves it equals round 4's formulas (unit-tested).
   - `easeArea`/`sameArea`: the picture glides to a new free area (about 0.25 s, exact within half a pixel) instead of jumping.
   - Tests in viewMath.test.ts:
     - "freeArea" (5 tests): right + bottom alone; narrow pane = top strip with the ask bar; wide short pane = left strip beside the legend; wide tall pane = top strip; no card reserve when neither strip fits.
     - "viewFrame" (5 tests): identity; equality with round 4; top-card centring; left-card centring; no-size guard.
     - "close-up fit inside the free area" (4 tests): for narrow (416x586, ask 158), wide (1200x500, legend 244, ask 120) and tall (800x900) panes, a line-plus-ends point set fitted with fitView(viewFrame.fitFov, fitAspect) and projected through the offset camera lands inside [left, top, W-right, H-bottom]. The same fit without the card reserve puts points under the card.
     - "easeArea" (3 tests).
2. Renderer (threeRenderer.ts).
   - `applyView` builds the camera from `freeArea`/`viewFrame`. The overview, the home view, fits around the legend and the ask bar only. Every other framing fits around the card too: building focus (shotWith), a line's close-up (lineShot), an exploded building and multi-id frames (shotAt), and tour steps, which go through frame.
   - The framing functions now return a shot. `frame` flies to it and remembers `{ids, around, side}`. The memory is cleared by the overview, a drag (controls start) and WASD.
   - `setCardReserve(w, h)`, `setRightReserve` and `setBottomReserve` call `reframe()`. It eases the picture to the new free area, re-fits the overview, and recomputes the remembered framing from the same side (or the overview).
   - The camera then glides there. A flight under way is retargeted, so its promise still settles when it lands and a tour step is not cut short. A still camera takes a 0.6 s glide, and reduced motion snaps. A window resize also redoes a remembered framing.
   - District names clamp above the current free bottom.
3. Line direction (point 4). `lineShot` keeps round 3's sight checks: eye not inside a building, clear of roofs and lines, the arch's 0.3/0.5/0.7 points and both ends' faces in sight. It now tries the other side of the line, through every lift and back-off, before falling back to looking down from high above. The camera's side comes first, which after a portrait overview is the turned city's front.
4. Card measurement (WorldView.tsx, WorldCard.tsx, worldPane.tsx).
   - WorldCard takes `boxRef`. WorldView measures offsetWidth/offsetHeight when the card opens or shows another part, and on a ResizeObserver callback.
   - `cardReserve(w, h)` = (w or h) + 12 inset + 8 clearance, rounded up to 8 px steps, so a pixel's change does not move the camera; 0,0 when closed. It is passed to `viewer.setCardReserve`, which goes through WorldViewer to ThreeRenderer.
   - Tests:
     - worldPane.test.ts "cardReserve";
     - WorldView.test.tsx "the open card is kept out of the close-ups": 352x248 on open, no call for a 1 px change, 320 after growing, 200 for a shorter edge card, 0,0 and disconnect on close, plus the no-ResizeObserver path;
     - createWorldViewer.test.ts "passes the open card box on to the renderer, and not after dispose".
   - The setCardReserve mocks were added in WorldView/WorldViewAsk/WorldViewSources tests.
5. Answer panel (round-4 Minor). The answer opens inside the ask slot, so it is part of the bottom reserve. That is the design: the city stays above whatever the ask bar covers. It now goes through the same `reframe()`: the overview, or a remembered close-up, glides to the new fit instead of snapping (round 4 snapped, and only at the overview).
6. e2e: no assertion changed.

Commands:
- `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER && export PATH="/c/Program Files/Git/cmd:$PATH" && npx vitest run tests/renderer/world tests/renderer/App --coverage --coverage.include='src/renderer/src/world/**' --coverage.include='src/renderer/src/components/World/**'`
  - 24 files, 435 tests passed; Statements 100% (1535/1535), Branches 100% (856/856), Functions 100% (402/402), Lines 100% (1178/1178).
  - A separate json-summary run on components/World alone (WorldView, WorldCard, worldPane): 100/100/100/100.
- `npx tsc --noEmit -p tsconfig.web.json --composite false`: 0 errors. `npx tsc --noEmit -p tsconfig.test.json`: no world errors.
- `npx eslint src/renderer/src/world src/renderer/src/components/World tests/renderer/world`: 0 errors. There are 11 warnings: the 10 pre-existing react-refresh ones, plus one more of the same kind for worldPane.tsx's new exports (as askReserve already has).

Not verified locally (no e2e):
- whether the 416x586 line close-up now leaves the free strip between the card and the ask bar tall enough (about 180 px, above MIN_FREE_PX) for the test's sight points;
- the glide timing within the test's 1800 ms wait. The card reserve lands a frame or two after the click and retargets the 1.5 s flight, so it should settle in time.

threeRenderer.ts stays outside the unit-coverage gate (WebGL), as before.

## Fix round 5b

Failure: world-visual.spec.ts:660 "small: no card for a click -2,0 px off routes" (CI 44032379514).

The local harness (the real createWorldViewer on the SMALL world under Playwright/SwiftShader, with the card, reserve and Reset view emulated) never reproduced a different pose with round 5's code, so the exact CI mechanism is not confirmed. The trace shows the -2,0 click hovering server while its pick returned null, i.e. the camera or projection moved at click time. The fix makes every candidate path deterministic.

1. New pure module `src/renderer/src/world/engine/cameraRig.ts` (100% covered). It owns the camera's mode (`overview` | `framing` | `free`), the remembered framing, flights and glides, with time and camera access injected. threeRenderer's tween, flyTo, glide, refitCamera and atOverview are gone; it calls the rig.
   - Reset view and Esc (`overview`) drop any framing and fly to the home pose read when the flight lands. A reserve change mid-flight re-aims it, and the last frame is exactly the home pose (`poseAlong` returns the goal at k >= 1), so every path back lands on the same pose.
   - A card that closes while on a framing drops the framing where the camera is (`cardClosed`): later reserve changes never fly back into the close-up.
   - A plain click no longer touches the camera. OrbitControls 'start' fires on every pointerdown; it used to end any flight and switch the picture to the card area. Now 'start' only stops the idle turn and marks a press. The hand takes over only on a 'change' while pressed that the rig did not cause itself (a drag or wheel), or on WASD.
   - Every flight first spends OrbitControls' damping glide (`halt`: one update with damping off). Without it, a drag's leftover inertia kept rotating the camera through and after a reset, so the reset landed somewhere else.
   - Frame and overview stop the idle auto-rotate, as flyTo did. The first version missed this and the harness caught it: the camera kept turning after a reset.
2. Tests: `tests/renderer/world/cameraRig.test.ts`, 23 tests. They cover:
   - card closes then reset, against a fresh reset;
   - reset during a reserve glide, plus a reserve change while the reset flies;
   - repeated resets from different starts;
   - a closing card does not move the camera;
   - a plain click leaves the flight and area alone;
   - the rig's own control changes and halts are not the hand;
   - drag and keys takeover;
   - resize, reduced motion, stop, and a throwing apply.
3. Harness re-check: drive.py (open/close/reset rounds) and drive2.py (the e2e jitter loop) gave the same pose and the routes card at every jitter point. drive3/5/6 also gave the same pose. drive_drag.py: a reset after a drag, and after a drag mid-flight, lands on the first pose, and a drag stops a flight.
4. e2e: no assertion changed.

Commands:
- vitest tests/renderer/world with coverage over src/renderer/src/world/** and src/renderer/src/components/World/**: 24 files, 415 tests passed, 100% (1632/1632 statements, 904/904 branches, 431/431 functions, 1254/1254 lines).
- `npx tsc --noEmit -p tsconfig.web.json --composite false`: 0 errors (29 TS6307 without the flag, the baseline).
- `npx eslint src/renderer/src/world tests/renderer/world`: 0 problems.

## Fix round 5c

Root cause (proved): Chromium gives a `click` (and `dblclick`) event clientX/clientY in WHOLE pixels, rounded down. The pointer events around it carry the true fractional point. The canvas onClick picked at the click's whole-pixel point. The probe's `pickAt`, the hover and the e2e aim all use the fractional point. In CI the -2,0 jitter point was 1111.4,341.3: `pickAt(1111.4,341.3)` gives routes, but the click arrived as 1111,341, where routes' hit area has already ended. So `r3.pick` returned nothing and `deselect()` ran. Hover still lit routes from the fractional pointermove, which is the lit-but-unselected state in the CI screenshot. It had nothing to do with re-opening the same building, with ×, with reset or with the rig.

Evidence:
1. Electron 43, plain page: `page.mouse.click(101.36, 341.29)` logged pointerdown/pointerup at 101.36,341.29 but mousedown/click at 101,341.
2. Real app built locally (electron-vite with the old CSS in place of Tailwind 4, under Electron 43) running the actual world-visual spec.
   - With the measured aim it passes: aim 1114.04, so the click lands at 1112.04 → 1112.
   - With the aim shifted by -0.1 px (env offset, local only), the -2,0 click reproduced CI exactly: "no card … pick node:b-src-api; top canvas". Logged: `frac b-src-api trunc -`.
   - With the fix, the same shifted run passes. Logged `frac b-src-api trunc -` still, and the card opens.

Fix (createWorldViewer.ts):
- A canvas `pointerup` records its fractional point.
- onClick and onDblClick pick at that point, and measure the drag guard from it, when it lies under the same whole pixel as the click (`Math.floor(up) === e.clientX/Y`). Otherwise they fall back to the click's own point.
- dispose removes the new listener.

Test: createWorldViewer.test.ts "picks a click at its pointerup point…". Pointerup at 1111.4,341.3 and click at 1111,341 must pick 1111.4,341.3, for click and for dblclick. A pointerup under another pixel is ignored. The test fails without the fix ("expected last call … [1111.4, 341.3]").

Commands:
- vitest tests/renderer/world with coverage over the world folders: 24 files, 416 tests passed, 100% (1632/1632 statements, 904/904 branches, 431/431 functions, 1254/1254 lines).
- `npx tsc --noEmit -p tsconfig.web.json --composite false`: 0 errors.
- eslint on the changed files: 0 problems.
- e2e: no assertion changed. The coordinator's diagnostics are kept as they are.

## Fix round 5d

Reproduced first: I ran world-visual test 2 (big) against the real app, built locally the same way as in 5c. It failed exactly as CI did, at line 629: "big/neon: no line label of the selection can be clicked".

Change (controller ruling):
- `worldPane.tsx` `cardMaxHeight(width, height, right, ask)`:
  - Returns null (no cap) when the card leaves at least 120 px of city beside it (the card's 352 px reserve plus MIN_FREE_PX, counting the legend's rightInset), and when the stage is not measured.
  - Otherwise the cap keeps 45% of the stage height free between the card's reserve and the ask bar's reserve. The reserve lands on cardReserve's 8 px step, so the measured reserve never overshoots.
  - The cap never goes below 96 px (a title row and a few lines).
- `WorldView.tsx` measures the stage (ResizeObserver, or one read without it) and passes `cardCap` to the card. The capped box is what cardReserve measures, so the free area sits below the card.
- `WorldCard.tsx`:
  - The aside is a flex column with `max-height: min(cap, 100% - 110px)`; uncapped, it keeps the old `calc(100% - 110px)`.
  - The body is the scroller: `overflow-y: auto`, a thin sky-blue scrollbar, `role=region` with the name "Details", and `tabIndex=0`, so arrow keys and Page Up/Down scroll it, with a focus ring.
  - The × is absolute and sits outside the scroller. The title h3 is sticky at the top of the body.
  - Building cards, line cards and tour captions all go through this one component.

Local e2e after the change: test 2 (big) passes in full in all three themes (neon, blueprint, glass):
- Card capped at about 132 px.
- Line label clicked; the line card and its close-up have both ends in view.
- lineInSight passes.
- The click jitter at t===0 and the line click over open ground pass.
- White fractions are all under 0.01%.

The rest of test 2's path from line 629 was checked by running it, not only by reasoning.

Tests:
- worldPane.test.ts, cardMaxHeight:
  - constants tied to MIN_FREE_PX;
  - wide versus narrow, including the legend strip;
  - the CI pane: 416x586 with ask 164 gives 132 px and a reserve of 152;
  - the freeArea top, and the free share at least 45%;
  - a short card is never stretched;
  - a sweep over heights 300–1400 and asks 0/80/164;
  - the minimum.
- WorldParts.test.tsx: the WorldCard scroll body (role, name, tabIndex and focus, the × outside the scroller, the sticky title, overflow, the scrollbar, maxHeight capped and uncapped).
- WorldView.test.tsx: the cap comes from the measured stage, and goes when the stage widens.

Commands:
- vitest tests/renderer/world with coverage over the world folders: 24 files, 422 tests, 100% (1657/1657 statements, 915/915 branches, 435/435 functions, 1274/1274 lines).
- tsc web `--composite false`: 0 errors.
- eslint on src/renderer/src/world, src/renderer/src/components/World and tests/renderer/world: 0 errors. There are 12 react-refresh warnings, the existing pattern for helper exports in worldPane, WorldLegend and WorldHome; `cardMaxHeight` adds one of them.
- No e2e assertion changed.

## Fix round 5e

Reproduced first: on the local real-app build (same setup as 5c/5d), test 3 threw from jitterAim exactly as CI did: "no building of 59 has every point round its aim point to itself".

Change (controller ruling):
- `viewMath.ts`:
  - `PICK_TOLERANCE_PX = 6`.
  - `nearestBox(boxes, count, x, y)` returns the box nearest the point, within 6 px (0 inside it). Nearest wins; a tie goes to the earlier box.
  - `toleratedPick(hit, boxes, x, y)`: a direct ray hit (building, orb or line) always wins. The boxes are projected only when the ray hit nothing.
  - Both are pure and fully unit-tested.
- `threeRenderer.ts`:
  - `pick` = `toleratedPick(rayPick(...), screenBoxes)`. `rayPick` is the old pick, unchanged, so lines keep their own rules (LINE_REACH, LINE_END_SNAP, PICK_NODE_EPS).
  - Click, dblclick, hover and the probe's `pickAt` all go through `pick`, so tests see what the user gets.
  - `screenBoxes` projects the 8 bounding-box corners of every building floor and orb mesh. A building's floors merge into one box, and a mesh with any corner outside the depth range is skipped.
  - The boxes are cached and reused (a preallocated array plus scratch Vector3/Matrix4, no allocation per pick). They are recomputed only when a frame has been drawn since, or when the view-projection matrix or the canvas rect changed. A doc load invalidates them.

Local e2e (Electron 43, real app):
- world-visual tests 1, 2 and 3 all pass: 1.2 min, 1.3 min, 1.5 min. Test 3 is well under its 420 s limit and includes labels apart, true clicks, the close-ups, the line card and the jitter.
- world-view, world-engine and world-ask: 16 passed, 1 skipped (the existing skip).

Tests (viewMath.test.ts):
- nearestBox: a miss within 6 px (2 px left, 3 px above, exactly 6, a 5.7 px diagonal); a miss beyond 6 px; the nearest of two plus the tie rule; inside beats near; only the first `count` boxes are read.
- toleratedPick: a direct hit (edge or node) beats a nearer box and projects nothing; a miss picks within the tolerance and nothing beyond it.

Commands:
- vitest tests/renderer/world with coverage over the world folders: 427 tests, 100% (1675/1675 statements, 934/934 branches, 437/437 functions, 1288/1288 lines).
- tsc web `--composite false`: 0 errors.
- eslint: 0 errors (the same 12 react-refresh warnings as before).
- No e2e assertion changed.
