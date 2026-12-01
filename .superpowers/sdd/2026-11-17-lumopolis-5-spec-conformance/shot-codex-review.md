# SHOT Codex Round 1 (david-linux job d07a14d72cfc13ab-61e5535ed25a, 5cd6be9e) — LAND AFTER FIXES
- MEDIUM threeRenderer.ts:2081: the panel check uses pick bounds captured during the search. Explode a 10-floor, height-34 tower at [-5.6,0,95.3], frame the line before the floors move, let them settle, then grow the card from 380x100 to 380x420: p is hidden and no search runs. Refreshing world matrices and pick bounds before the check makes the probe pass. Probe /tmp/shot1/tests/renderer/world/threeRenderer.shotProbe.test.ts:768.
- LOW threeRenderer.ts:2556: the unchecked divider path leaves an end hidden after the drag ends. Tower fixture + short card, host resized 800x600 -> 440x600, camera settled: p is hidden and no search runs. Probe :756.
- Six alternations of the short and tall cards trigger no further searches after the first correction. Draw, explode and explicit framing invalidate the cache. No near-plane or tower-edge failure.
- Vitest 41 pass. With the fix reverted: 40 pass / 1 fail (the tower regression; correct). The no-search test passes on the revert; removing only the fallback guard fails its walled-end assertion.

## Round 2 (Codex, job d07a14d72cfc13ab-49cf6b5dac29, 71305428) — LAND AFTER FIXES
- MEDIUM threeRenderer.ts:1777: reframe() enables the full check even while a resize settle is pending; resize 800x600->440x600 and grow the card 380x100->380x420 in the same frame -> synchronous search before the 150 ms settle (card height comes from a ResizeObserver, so a pane drag can drive it). Probe /tmp/shot2/tests/renderer/world/threeRenderer.shotRound2.test.ts:983.
- LOW threeRenderer.ts:2621: a device-pixel-ratio callback during a drag cancels the shared settle timer; after settle no search ran and p stays hidden. Probe :914.
- Original exploded-tower probe at [-5.6,0,95.3] now passes; no stale bounds after layout replace / card close / tour step; 30-frame drag: 0 rebuilds during, 1 check at settle. 72/72 on the three files.

## Round 3 (Codex, job d07a14d72cfc13ab-f0e74f94a1f9, 9dcde7e4) — LAND AFTER FIXES
- LOW threeRenderer.ts:2567: resize 440x600 then DPR change fits at once; a later observer report of the same size re-arms a buffer fit at settle -> 2 setSize where 1 suffices; endpoints visible. Probe /tmp/shot3b/tests/renderer/world/threeRenderer.shotRound3b.test.ts:122.
- Info: round-2 probe :990 now sees 0 early searches (intended deferral). R2 findings all fixed (same-frame DPR/resize both orders, hide/show same size, card grow with no resize checks at once).
