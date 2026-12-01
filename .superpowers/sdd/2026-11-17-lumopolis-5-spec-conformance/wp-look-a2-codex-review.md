
## Round 12 (Codex, job d07a14d72cfc13ab-5b942d08b7f3, 998e74a8) — LAND AFTER FIXES
- High threeRenderer.ts:2202/3409/3819 — edit-rise animations change pick geometry between slices without bumping floorsMoved; bounds/probe points from an earlier pose than raycast matrices -> a sliced run can accept/reject a different look. Probe: animateChanges on an endpoint, grow card, lookSliceMs 0, advance frames between bounds and rays.
- Medium :2213/:3751 — stopFlight() leaves the search alive; landing starts another glide (tower fixture). Resize/dispose generation OK; no overlapping runs.
- Medium :2214/:2254/:2262 — held-look mutants NOT equivalent: 800x600 pane, 73-unit line, card 380x100 -> 680x595 -> back; held look requests 430.31, clamps 420; re-save changes distance 65.63 -> 64.06. Probe fails with re-save on both landing paths.
- Medium :2320/:2366 — one-shot path caps 264 looks / up to 4224 rays + backoffs, no wall cap: synthetic 1002 buildings 241 ms. Single rays/world scans make 8 ms a soft slice.
- 84 focused tests pass.

## Round 14 (Codex on david-linux, job d07a14d72cfc13ab-866ee2e274d9, aca0bb5e) — LAND AFTER FIXES
- High threeRenderer.ts:2595 — resize resumes a search whose current candidate and projected probe coordinates can belong to the old viewport. Probe: lookSliceMs 0, pause between endpoint rays, resize 800x600 -> 400x600, settle; compare with a fresh search at 400x600 from the same start pose. The paused generator can accept the old candidate and cache it against the new fit.
- Medium :2330 — a yield before sorting hits lets a pointer pick overwrite the shared ray; on resume the scout camera is restored but pickOf can call touches before the ray is re-aimed. Probe: unit cap so the last ray batch leaves the sort for the next step (>=49 units left after sorting), conduit hit ahead of an endpoint hit, pick() off the conduit during the yield.
- Medium :2330 — a step can still exceed 16000 units: full() admits an oversized first operation and accumulated hits are sorted in one call. Probe: batched intersections returning >16000 total hits; inspect lookStep. The 1002-building all-miss test exercises neither sort nor completion.
- Medium :2631 — a queued held check counts as a search until its first step. Probe: lookSliceMs 0, start a held check by changing the card, resize before the next slice, settle: it resumes with its pre-resize shot. The existing test advances slices before resizing.
- R12 edit-rise, stopFlight and held-look drift fixes hold on inspection. Mutant equivalence (drain-no-restore, measure-key-no-tier, held-always-drop) holds for normal non-reentrant calls.

## Round 15 (Codex on david-linux, job d07a14d72cfc13ab-65c0da6755c0, 0fad98ce) — LAND AFTER FIXES
- MED threeRenderer.ts:2941 — the merge sort keeps the 16000-unit cap, but hit selection still scans the whole hit list without charging units or yielding; probe: 60000 userData reads across 20000 untagged hits in one step that had already spent 16000 units. The cap assertion misses it.
- MED threeRenderer.ts:3305 — a pending search cannot land during a continuous divider drag (each resize cancels the slice and re-arms the 150 ms settle). Predates the restart change; once the size holds, the restart keeps the world measure.
  Lead ruling: ACCEPTED AS DESIGNED (landing on the settled size is the right outcome; a look fitted to a size mid-drag would be wrong a frame later). Document it at the settle timer and pin it with a test: drag for N frames, no landing; hold 150 ms, it lands fitted to the final size.
- LOW threeRenderer.r14.test.ts:285 — the tie test compares final poses, so it passes even if tied hits reorder; probe the hit order directly: batches [2a,3] and [1,2b] with a forced yield mid-merge, expect [1,2a,2b,3].
- Confirmed: empty / one hit / stable ties / pointer-ray overwrite during merge pause / resize mid-merge all pass; queued held check takes the fresh-shot path; R13-3, R13-4 done; old code reproduces stale ray and a 20000-unit step.
