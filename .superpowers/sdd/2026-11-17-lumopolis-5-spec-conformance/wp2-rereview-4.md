Verdict: APPROVE (C 0 / I 0 / M 2, plus 2 nits)

# WP2 re-review, fix round 4 (cdc22651..28379e7e, branch t7/wp2, HEAD 28379e7e)

Scope: the fix diff only (`wp2-fix4-pkg.txt`), against the round 2/3 findings in `wp2-rereview-23.md`. I2 (the release blocker has to be proven by world-visual test 3 on Linux shard 6 and on macOS) is not part of this round. It can only be closed by CI at this HEAD, so it stays open.

## Findings from round 2/3

| Finding | Verdict | Evidence |
|---|---|---|
| I1: a stale `why.blocked` cuts a look short | ADDRESSED | The `why` out-param and the break-on-blocked are gone. `endsHidden` (`threeRenderer.ts:1744`) returns its own count on each call, and `lineShot` (`:1814`) carries no state from one try to the next. The new test "a look that leaves an end out of a narrow free strip does not count as blocked" fails on cdc22651 (`expected null not to be null`) and passes from d60b297d on. |
| M1: lift-outer/turn-inner gives no guarantee within the budget | ADDRESSED | `LINE_RAY_BUDGET` is removed. The near and wide searches are now exhaustive over lifts × turns × `backOffs(..., LINE_BACK_MOST = 8)` (`:223`, `viewMath.ts:447`). Each look is made cheap by world-space pick balls (`takePickBalls :1675`, `chunksOf :1637`, `PICK_CHUNK = 12 :231`), a segment pre-filter (`pickablesToward :1719`), an analytic `inSight` (`:1778`), ball-first `clearOf` (`:1610`) and three low probes (`LINE_LOW_PROBES :229`, `lineProbes :2134`). Both M1 tests (12 and 40 floors, the only clear view at lift 2 / turn 45, a strip view more than 2x further back) fail on d60b297d and pass at HEAD. The backOffs `most` test fails on d60b297d. |
| M2: a loss during a tour or an answer keeps playing in the hidden viewer | ADDRESSED | On 'lost', WorldView calls `v.cancelActions()` (queue, tour, pulses, flight) before anything else (`WorldView.tsx:525-531`). `useWorldAsk.ts:229-234` stops a reveal whose viewer went and shows the rest of the text. `:194-195` shows an answer whole, playing nothing, when it lands after its viewer went. The tests fail when the fix is removed: no cancelActions fails 2 WorldView tests; dropping the effect fails "mid-reveal"; dropping the viewerRef check fails "after its viewer went" (`expected 1 to be 3`). |
| M3: a resize briefly allocates a buffer over the cap | ADDRESSED | `fitBuffer` (`:2185-2193`) first lowers the ratio to the minimum of the new ratio and the old size's cap, then sets the size, then raises the ratio. `setRatio` (`:2173`) skips a ratio that has not changed. I worked the shrink/grow × ratio up/down/same cases by hand, and no intermediate setSize goes past `bufferCap`. The test fails on 9feb55bb with `[[10240, 2880], ...]` recorded over the cap. |
| M4: the cap's comment and commit over-claim a white map | ADDRESSED | The doc at `:424-430` now describes the clamp and the over-run (cropped or wrongly scaled). The fix commit 3ff24a61 states the correction. |
| M5: the cap is not read again after a restore | ADDRESSED | `onContextRestored` runs `bufferCap = readCap(); fitBuffer()` before the redraw (`:470`). It runs after three's own restore listener, so the GL state is live. The test fails on b26be4c2, and fails when only the `readCap()` call is removed (`expected 2 to be 1.0666...`). |
| N1: MAX_TEXTURE_SIZE is not in the cap | ADDRESSED | `readCap` (`:431-439`) takes the minimum of the renderbuffer limit, the texture limit and the viewport dims per axis, ignoring values that are 0, negative or NaN. The test fails on 3ff24a61. |
| N2: the 2D switch reads off during a loss | ADDRESSED | The toolbar gets `map2d={shows2d}` and `map2dDisabled={glPaused}` (`WorldView.tsx:904-905`, `WorldToolbar.tsx:90,275`). The saved 2D setting is not written by loss or restore, only by `onMap2d`. Setting `map2dDisabled={false}` fails the test. |
| DPR-only resize | ADDRESSED | `watchRatio` and `onRatio` (`:2223-2239`) re-arm a `(resolution: Xdppx)` query on each change and refit. The query is guarded with try/catch and an addEventListener check, and dropped on undo and dispose before `forceContextLoss`. It cannot loop: `onRatio` only fires on a real media change, and `fitBuffer` triggers no ResizeObserver, because the CSS size is unchanged. The test fails on 598e7674. |

## Focus areas

**(a) M1 sweep.** The pre-filter is sound:
- Every probe lies inside its own end's pick mesh, so only hits before the probe matter.
- A ball that misses the eye-to-probe segment by more than its radius cannot hold a triangle that hits it. Chunk balls bound their triangles, and the per-object ball bounds the chunks, so the two-stage reach (object, then chunk) cannot drop a blocker.
- Every pickable is indexed non-instanced geometry (box floors, orb sphere, tube pick meshes), so `chunksOf` covers all of them.
- The analytic upright-cylinder `inSight` is stricter than the old sampled test.

Cost is the remaining concern (M-a below).

**(b) Loss and restore.**
- Every listener is removed in dispose (`dropContextListeners`, `dropRatioQuery`) before `forceContextLoss()`, so dispose's own synthetic loss emits nothing.
- A restore after unmount cannot reach React, because the viewer effect's cleanup disposes first.
- The card rules hold. With no 2D map on show, a loss clears the 3D card and the armed state, and a restore clears a fallback card opened meanwhile. With the 2D switch on, both keep the 2D card (the guard-removal mutations fail "with the 2D switch on ...").
- `glPaused` is cleared on 'restored' and on 'gone', and a new viewer comes only through `[webgl]`. So the switch cannot stay disabled.

**(c) Buffer cap.** The order is right in every case (M3). The texture, renderbuffer and viewport limits are combined per axis. A DPR change cannot loop.

**(d) Ask hook.**
- An answer playing when its viewer goes: `clearTimers` clears the timers, bumps `playGen` (so the stale `Promise.all` cannot clear `playing` later) and sets `playing` false. The text shows whole once, with no double text.
- An answer arriving after its viewer went: it is revealed whole and nothing is played. No timers are created.
- Unmount: `clearTimers` cleanup.

No stuck state or leaked timers.

## New findings

- **M-a (Minor). The exhaustive line search runs synchronously, and on every refit, not only on the click.**
  - `rig.resized()` (`cameraRig.ts:185`, called from `resize` in `threeRenderer.ts`) and `rig.refit()` re-run `goal()` → `shotFor` → `lineShot` with no cache. So while a line is framed, every ResizeObserver callback during a window drag, and every panel open, close or wrap, pays the full search again: about 320 ms in the 400×40 worst case per the report. A click that opens the card may pay it twice (the click, then the card's refit).
  - This is better than before (the budgeted search took up to about 980 ms), so it is not a regression.
  - Recommend: cache the shot per (edge, free area, card box), or spread the wide search over frames with the near result shown first.
  - 320 ms on a first click is acceptable for this round. Repeated jank during a drag is not ideal.
- **M-b (Minor). After a restore, the 3D selection's highlight can remain with no card.** A loss clears the card but not the viewer's selection. This is cosmetic, and the next click resets it.
- Nit (pre-existing): `onMap2d` (`WorldView.tsx:624-630`) does not call `cancelActions`. A tour started in 3D keeps running in the hidden viewer when the user switches to 2D. The ask reveal stops correctly through `askSlot(null)`.
- Nit: `playingOn` stays set after a reveal finishes naturally. This is harmless, because the effect only acts when the viewer changes, and then calling `clearTimers` and showing all sentences is a no-op on an answer already shown whole.

## Checks

**Tests:**
- threeRenderer*, viewMath and createWorldViewer*: 11 files, 351 tests passed.
- useWorldAsk, WorldParts, WorldView, WorldViewSources, WorldViewAsk, WorldAsk and AppWorld: 7 files, 331 tests passed.

**Coverage (scoped, v8):**
- threeRenderer.ts + viewMath.ts: 100% statements, branches, functions and lines (2531 / 1186 / 315 / 2049).
- WorldView.tsx + WorldToolbar.tsx + useWorldAsk.ts: 100% statements, branches, functions and lines (1046 / 624 / 236 / 775).

**Mutation runs:**
- Method: I replaced each source file with its pre-fix revision, or applied a targeted perl edit, on the working file, ran the test, then restored it from a backup copy. `git diff --quiet` was clean after every run, and no git stash was used.
- Every new test failed without its fix: I1, M1 ×2, backOffs `most`, M3, M5 (whole file and `readCap` only), N1, DPR, M2/N2 WorldView (whole file, N2 only, cancelActions removed, disabled prop removed, the restore clear removed), the 2D-on guards (lost and restored), and the ask hook (effect removed, viewerRef check removed).

**ES2020:** I grepped the added lines for `.at(`, `findLast`, `replaceAll`, `Intl.Segmenter`, logical assignment, `Object.hasOwn`, `structuredClone` and `toSorted`. There were no hits.

The worktree is clean at 28379e7e.
