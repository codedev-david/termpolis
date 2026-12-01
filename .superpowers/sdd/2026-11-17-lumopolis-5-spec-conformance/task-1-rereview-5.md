# Task 1, fix round 5: scoped re-review (740fa2b8..5ae94aeb)

## Finding verdicts
1. One free area for every fit (right, bottom, card) - ADDRESSED. viewMath.ts freeArea/viewFrame (239-315); threeRenderer.ts areaFor(withCard) feeds fitFov/fitAspect for shotWith, lineShot, shotAt and tours (frame -> shotFor). Overview uses areaFor(false) (home view, as before). Narrow pane: top strip of the measured height; wide pane: whichever of top/left leaves more area; neither fits (<120 px): not reserved.
2. Measured card, refit on open/close/resize, no jitter - ADDRESSED. WorldView.tsx 291-306 reads offsetWidth/offsetHeight (ResizeObserver, re-read on card change); cardReserve rounds to 8 px steps (worldPane.tsx 71); setCardReserve ignores equal boxes; reframe eases the area (easeArea, ~0.25 s). No feedback loop: the card is a fixed DOM overlay whose size does not depend on the camera or the fit.
3. Close-up direction avoids a hidden line - ADDRESSED. lineShot (1136) tries the camera side, then the other side, through every lift and back-off before the high-above fallback.
4. Unit tests for reserve composition and close-up fit - ADDRESSED (claims match the diff: freeArea, viewFrame, close-up fit, easeArea, cardReserve, WorldView, viewer passthrough). Not re-run.
5. No e2e assertion changed - ADDRESSED (e2e/ is not in the diff).

## Checks
- 416x586, ask 158: free height 586-158-248 = 180 (>= 120), so a top strip; free area 416x180 at y 248..428. The code lands the fit there. Whether a line point is then on bare canvas (not under a label or the legend chip) depends on the towers, and only CI can show it. Plausible, not proven.
- Redirected flight with tours: glide() retargets tween.p1/t1 and keeps the same promise, so a tour step still settles; flyTo ends the old tween first. Settle time: a card reserve arriving a frame after the click retargets the 1.5 s flight (done at about 1.5 s < 1.8 s wait); the area eases in 0.25 s. A reserve arriving after a flight has ended uses a 0.6 s glide.
- Wide panes: closed card = round 4 behaviour exactly (cardBox null). Open card now moves close-ups to the free side; intended.

## New breakage
- Minor: glide() changes p1/t1 mid-tween without rebasing p0, so the camera can step by up to ez*delta at the retarget. It happens within the first frames of a flight, so it is barely visible.
- Minor: closing the card with a remembered framing (not via resetView) refits the close-up back out. This is a design consequence.
- Minor: the e2e lineInSight uses elementFromPoint === canvas, so a DOM line label over the only clear stretch of line in the 180 px strip would still fail it. This is a risk, not a defect.

## Out-of-scope
None.

## Verdict
Fix round: all findings addressed, no new Critical/Important breakage. The remaining risk is CI (the 416 px small/neon line close-up and its timing).
