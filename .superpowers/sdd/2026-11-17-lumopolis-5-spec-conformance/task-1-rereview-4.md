# Task 1, fix round 4: scoped re-review (a124e138..740fa2b8)

## Ruling points
1. Portrait overview - ADDRESSED.
   - viewMath.ts: `overviewDir(aspect, ground, wasPortrait)`. Aspect >= 1 (or NaN/0/Infinity) returns `OVERVIEW_DIR` by reference; with below = 0, `stretchFov` returns the fov unchanged, so the landscape fit differs from the old path at most by a 1-ulp `Math.hypot` vs `normalize` difference.
   - Stable: the turn depends only on the model's ground points (a quarter turn when across > deep * 1.05), never on the camera. Portrait has hysteresis (1.0 in, 1.1 out). Tests: landscape exact, no flip across 0.4..0.99, hold at 1.05, no turn for a square or empty city.
   - threeRenderer.ts fitOverview uses the direction for the fit and for `overviewPos` (the only place the home/overview position is set). `side`, `nameAt` and the label anchors (`turnGround`, set in buildDistrict and on a turn change) are turned consistently. draw() fits again after the district names are built. The tour/`frame`/line close-ups take their direction from the current camera, so they are unaffected by the turn, and they use `fitFov`.
2. District nudges - ADDRESSED. `nudge: 'vertical'` tries VERTICAL_NUDGES (0, +-1, +-2 rows), keeps `pin: true`, and `keepIn` (view above the ask bar) bounds any move. Tests cover up, down, two rows, dropped when no row is clear, keepIn, and a kept place outside keepIn.
3. Bottom reserve - ADDRESSED. The height comes from the ask slot's measured `offsetHeight` (ResizeObserver, re-read on change), `askReserve` = ceil(h) + 16 + 8. `setBottomReserve` -> `resize()` -> `fitOverview`; `setViewOffset` and `fitFov`/`fitAspect` are consistent (the picture centre lands in the free top part; the pixel scale is kept). Labels are clamped to `height - below`. Tests: askReserve, bottomInset, stretchFov, WorldViewAsk (150 then 194), viewer passthrough.
4. Ask bar fits 360 px - ADDRESSED in the code. The slot is `min(34rem, calc(100% - 24px))`; the root, row and answer are `w-full`; the chips wrap with `max-w-full`; the input is `min-w-0`. Unit test: the classes and no rem/vw widths left. e2e `askOutsideStage` checks every control's box against the stage. This is the real check, and only CI can run it.
5. Tests - ADDRESSED. The old assertions are unchanged. New: every district name readable (equal to all labels, count = districts) and no overlap, for the small project at the default width. The `box` field and the screenshot stay. The assertions are strict (`toBe(districts)`), not weakened.

## New breakage
- Minor: tests 2 and 3 (big project, termpolis repo) also run in a roughly 416 px portrait pane at the default width, so they now take the portrait direction too. The report says this is unverified locally. The risk is in CI (underLegend, label overlap, clicks), not in the code read.
- Minor: an answer panel opening grows the ask slot, so the fit shrinks the city and the overview camera re-snaps (only while atOverview). This is a design consequence, not a defect.
- Minor: the landscape direction is now computed with `unit()` (hypot), not THREE `normalize()`. This differs at most in the last ulp, so "byte-identical" is not literally guaranteed.

## Open from round 3
Unchanged Minors (4 px clamp inset vs 6 px glow; the class-string-only dialog test).

## Verdict
Fix round: all findings addressed, no new Critical/Important breakage. The remaining risk is the CI e2e run.
