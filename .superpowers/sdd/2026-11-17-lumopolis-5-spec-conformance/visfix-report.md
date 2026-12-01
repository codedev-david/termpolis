# visfix report: macOS world-visual "no steady aim" (2026-11-26)

Failure: e2e/world-visual.spec.ts:763, "3. this repository (Termpolis) keeps its labels apart and its clicks true". It failed on macOS only at main b5a483cf0ecb341a7b201158b1b5a32cba165c9c (Tests 45782140867, soak 45787341855), with "no steady aim ... at any zoom tried (up to 12 further)".

## Root cause (evidence)
I first committed diagnostics only, as db38560231c12d48a0f8abc9ca49ee1bde43ec41, and soaked them:
- macOS 45790933615: failed.
- Windows 45790938014: passed.
- Ubuntu 45790943119: passed.

All three OSes were at the edge.
- Windows found its only aim at the last zoom tried, 12 further, on b-src-mcp-adapter at 904.4,170.7.
- Linux also found its only aim at 12 further, on b-scripts at 1268.6,404.4.
- macOS (canvas 416x628, dpr 1) found none at 0, 4, 8 or 12 further:
  - The camera distance went 521.1, 424.5, 345.7, 281.6.
  - There were 59 candidates, and 28 to 36 of them were out of view at each zoom.
  - Every best candidate missed 1 of 5 jitter points, and every miss was a line's pick tube.
  - Most misses were the building's own line at 0,-3, just above the top-floor aim point, where its lines leave the roof. Examples: b-src-shared 0,-3 picked e-b-tests-electron--primerscenarios--b-src-shared, and b-src-main-headroomproxy-proxymain -2,0 picked e-b-tests-electron--lategoldencases--b-src-main-headroomproxy-proxymain.
  - Labels never caused a miss.

The world is capped at 60 buildings (DEFAULT_MAX_BUILDINGS), and this repository's world already has 59. The new HOLD-A test files therefore added lines (imports), not buildings, and the roofs got busier. This is not an app bug: a line across a building's face rightly takes the click, as the spec itself says. The test's aim (the probe's top-floor centre, at a fixed 0/4/8/12 notches) sat exactly where a building's lines leave its roof.

## Fix (test only, e2e/world-visual.spec.ts)
Commit 384f5e502478d275c21404ed77d2317ec075bec1, on origin batch/visfix.
- The aim point may drop up to 10 px down the building's face below the probe's top-floor point (AIM_DROP_PX). This moves it off the roof, where the lines leave.
- The camera goes nearer one wheel notch at a time, bounded by the end of the buildings tier rather than a fixed 12. Each notch waits for the camera to move and a new frame to be drawn.
- The proof is unchanged:
  - pickAt and elementFromPoint must name the building at all 5 points (aim and 4 jitter points).
  - The 4 real jitter clicks must each open that building's card.
  - There are no retries and no raised timeouts.
- On failure, the error names each zoom tried, the tier, the camera distance, the canvas and dpr, and the best 5 candidates with their misses.

No app code changed, so the unit suite and coverage were not needed. eslint is clean on the spec.

## Proof soaks at 384f5e50 (world-visual.spec.ts, copies [1, 2])
| OS | Run | Result |
|----|-----|--------|
| macOS | 45794213022 | success, 15 passed x2, 0 failed, 0 flaky |
| Windows | 45794218343 | success, 15 passed x2, 0 failed, 0 flaky |
| Ubuntu | 45794223401 | success, 15 passed x2, 0 failed, 0 flaky |

The termpolis steady aim was found on b-tests-electron--mainagentintegrationipc-test, 2 px below the probe's point, at 0 further, in every copy on every OS:
- macOS 1014.2,508.7
- Windows 1013.9,515.5
- Ubuntu 1014.2,506.5

The small and big worlds were also found at 0 further, with a drop of 1 to 2 px. The worktree is at C:\Users\DavidEngelhart\repos\termpolis-visfix (branch t42/visfix), left in place for review.
