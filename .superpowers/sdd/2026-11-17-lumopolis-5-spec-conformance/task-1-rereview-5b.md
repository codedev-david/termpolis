# Task 1, fix round 5b: scoped re-review (5ae94aeb..34a73af5)

## Finding verdicts
1. Reset view and Esc land on the identical overview pose - ADDRESSED. cameraRig.ts overview() (152-155) sets mode overview and drops the framing. A reserve change re-aims the flight via refit() -> glide() (131-132, 162-165). poseAlong returns the goal at k>=1 (85), so the last frame is exactly home(). home() uses areaFor(false) (threeRenderer 295), which ignores the card, so the pose does not depend on the card. halt() (fly, 121) spends the drag's damping.
2. Closing a card never flies the camera back in - ADDRESSED. cardClosed() (171-173) drops the framing; threeRenderer 1582 calls it before reframe(), so refit() finds goal() null.
3. Overview poses reached by different paths are identical - ADDRESSED. Tests at cameraRig.test.ts 92 and 173. Only the harness (not CI) shows this in the real GPU path, and the report admits it could not reproduce the CI failure locally.
4. Unit tests for the ordering cases - ADDRESSED. Card closes then reset (118), reset during a reserve glide (149), plus 92, 173 and 188.
5. No e2e assertion changes - ADDRESSED (the diff touches 3 files, none in e2e/).

## Checks
- Extraction: focus and close-up fits still use shotFor and areaFor(withCard); the portrait overview and fitOverview are untouched. Tours: a redirected flight keeps its promise (glide retargets flight.to and keeps its done; fly() calls stop() so the old promise settles). Drag and wheel: OrbitControls start/change/end -> press/move/release. WASD -> keys(). All kept.
- Click mid-flight on a building: the pick leads to frame() -> rig.frame() -> fly() -> stop() and a new flight, so it still selects and flies there. A click on empty canvas leaves the flight alone. This is by design.
- Test count 435 -> 415: no test was deleted or weakened. The diff adds one test file (23 tests) and changes no other test file. Round 5's 435 ran `tests/renderer/world tests/renderer/App`; round 5b's 415 ran `tests/renderer/world` only (report line 169), so the App tests dropped out of the count.
- Coverage: vitest.config.ts is not in the diff. cameraRig.ts is not excluded and falls under the engine/** 100% gate; only threeRenderer.ts and createWorldViewer.ts stay excluded, as before.

## New breakage
- Minor: if a card closes while a flight to a framing is still in progress, the flight is not re-aimed and it finishes in the close-up. The camera does not fly back in after landing, but the in-progress flight completes.
- Minor (carried from round 5): glide() retargets flight.to without rebasing flight.from, so a small camera step can occur at the retarget.
- Risk, not a defect: the CI mechanism was never reproduced locally. Only CI can confirm world-visual.spec.ts:660.

## Out-of-scope
None.

## Verdict
Fix round: all findings addressed, no new Critical/Important breakage.
