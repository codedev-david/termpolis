# Codex review of A2.1 a03b9e05 (job d07a14d72cfc13ab-90c4fcc7f8aa) — land after fixes
- MAJOR spec:1509,:1540-1548 — 500 ms wall ceiling too lax: 450 ms task w/ 35 ms CPU and no gpu/ipc wait passes; compositor/GPU stall can delay presentation; frame count & pointer gaps only logged.
- MAJOR spec:808-836 — resize scorer double-subtracts nested slices with identical bounds: 20 ms resize scored 10 ms; ":816 never undercharges" false.
- MAJOR spec:1526-1548 — fit exemption covers entire task incl. 500 ms ceiling; 600 ms busy loop after named fit exempt; also covers putFence()/wake() after fit measure ends (threeRenderer.ts:2574).
- minor spec:779-805,:825,:1543 — spread assertion vacuous; a missing PAGE measure (measure() throws) drops the slow resize silently; resizeWorstMs only checked >0. Should assert page measure count == resize count.
- minor batching.ts:230 / threeRenderer.ts:2977-2983 — programOf ignores scene/render-target program keys (light count); retire can evict another lighting variant -> recompile; context restore resets cache; "next batch finds its program built" overclaimed.
- minor threeRenderer.scene.test.ts:342 — double-dispose-on-close mutant survives (counts unique).
- minor threeRenderer.input.test.ts:19,:298 / threeRenderer.ts:1439 — array-copy and per-point-allocation mutants survive 127 tests; "nothing made" overclaimed.
Tests 696 pass / 13 files. No reachable use-after-dispose/double-dispose/leak.

# Round 2 (e30760ce, job d07a14d72cfc13ab-a9716fecd785) — hold
1-6 fixed; 7 partial (fitDistance/fitView per-point allocs survive 127 tests; narrowed claim accurate). 251 tests pass.
- MAJOR dragTrace.ts:28,:173 — traced fit wait has no absolute wall ceiling: 20 s fit, 190 ms CPU, 19,720 ms "waiting" (gpu or cc SynchronizeState) passes. Wall beyond slice CPU discounted even when not established blocked.
- MAJOR dragTrace.ts:172 — unmatched fit skips CPU check: matched 60 ms + 600 ms CPU fit with dropped RunTask passes ("most" = 1 of 2; 600 < 1000 residual).
- MAJOR dragTrace.ts:39 — partially overlapping waits [0,10],[5,25]: disjoint() drops second incl. uncovered tail; 25 ms zero-CPU resize scores 10.
- minor :95 — overcharge when enclosing call has CPU outside resize; equal-bounds wait w/o tdur wins over twin with CPU.
- minor :62,:125,:166 — pairing across renderer processes (pid-local ids); "10 of 10 traced" with 2 CPU matches; "most" = 5/10.
- minor :169 / spec:1440 — 6000 ms gap passes; last move→pointer-up gap omitted; named fit with zero scored fit tasks passes; fit count no upper cutoff.

# Round 3 (c0b8626a, job d07a14d72cfc13ab-83ca37634ec6) — hold
Majors A/B/C fixed; minors mostly fixed. Still: enclosing-call CPU outside resize charged (dragTrace.ts:140, overcharge only); 6000 ms gap passes on macOS (limit 7000); no count cap on fits in one task (:215,:236).
- MAJOR :241 / plan note (10):362 — 8000 ms post-release fit (7900 GPU wait, 50 CPU) passes; pointer gap ends at release.
- MAJOR :61,:242 — wait union prorates CPU of overlapping slice across overlap already proven CPU-free: [0,600] tdur0 + [400,1000] tdur150 credits 900 not 850 -> 1025 ms residual scores 975, passes. Also nested GPU slice with outer missing tdur.
- minor :134,:150,:233 — resize coverage 10/10 with zero CPU-matched resizes passes (wall fallback still catches slow).

# Round 4 (f70a6aad, job d07a14d72cfc13ab-3395ea7b7531) — hold
Probes /tmp/reva4/tests/probe/round4.test.ts on david-linux (48 pass / 4 fail). R3 repros fixed (8 s stall, 850 credit, 0/10 coverage).
- MAJOR dragTrace.ts:63 — 'least' over-credits: outer GPU [0,600] no tdur, nested [50,150] tdur 100, extending [500,800] tdur 70 -> disjoint CPU 170, credit should be 630; merge takes max -> 700; 1680 ms fit passes (residual should be 1050). Repro :92.
- MAJOR :158 — GPU credit ignores known CPU of nested non-gpu slices: 1000 ms GPU slice (no tdur) containing FunctionCall tdur 150 credits 1000, should 850; 1950 fit passes. Repro :96.
- minor :168 — 50 µs slack can undercharge: 17 ms resize, 15.98 wait, 40 µs CPU at start -> 15.98 passes (should 16.02). Note (10) "only overcharges" too broad. Repro :113.
- minor :158 — sync B/E WaitableEvent::Wait pair invisible (20 ms resize, 18 ms B/E wait scores 2). Unverified whether capture emits B/E. Repro :103.
- minor spec:1443, :264 — 40 separate 39 ms fits in 40 ms tasks escape scoring (short tasks omitted). Repro :130.

## Round 5 (Codex on david-linux, job d07a14d72cfc13ab-ef85579c6ed4, at 8947038) — HOLD
All five Round 4 probes pass (630, 850, 16.02, 20, 1567; darwin 8000). 44/44 vitest.
- MAJOR dragTrace.ts:296 FIT_SLACK misplacement: six times [40 ms RunTask, 39 ms CPU] + adjacent [0.2 ms RunTask, 0.1 ms CPU]; fit in the last 0.2 ms of the big task, measure shifted +150 us (overlaps big by 50 us, small by 150 us) -> small charged; with a 7 ms baseline fit the scorer reports 7.6 ms, 7/7 traced, passes. True total 241 ms > 200.
- MAJOR dragTrace.ts:278/:285 fit wall check credits GPU wait outside the page task: page fit task [1400,2550] ms, matched RunTask [1000,2550] 25 ms CPU, GPU wait [1000,1400] -> 375 ms credited, passes; page task wall 1150 > 1000.
- MINOR :123 direct `least` without enclosing slice over-credits: waits [0,600] and [400,1000] us, 100 us CPU each in non-overlapping part -> 900 credit for 800 waited (with enclosing 200 us slice: 800).
- MINOR :167 B/E: B Wait +1, E Nested +3, E Wait +19 in a 20 ms resize with 2 ms CPU -> first E closes Wait early, scores 4, passes (20 with nested B present). Lone named E Wait scores 2.

## Round 6 (Codex, job d07a14d72cfc13ab-7ea91986a8db, 156c25f5) — HOLD
54/54 pass. R5 repros fixed: (a) 7.6 -> 241.6 fails; (b) 375 credited -> 0; (c) 900 -> 800; (d) 4/2 -> 20/20.
- MAJOR dragTrace.ts:362/:377: incomplete task records suppress the fallback. Six 40 ms outer tasks (39 ms CPU), outer records + fit measures dropped, only a nested 1 ms RunTask around each fit -> 13 ms charged vs 241 true, all fits "traced" (R5 charged 307). Also partial long task at trace edge: 250 ms inner record 25 ms CPU + 150 ms CPU in untraced tail -> per-task scorer 175 but aggregate 25; drag passes at 62 vs 212. Property generator (test:890) always emits the outer RunTask.
- MAJOR dragTrace.ts:260/:283: a second renderer with the same resize cadence 333 ms earlier wins the clock vote (10 vs 9 when one target measure dropped) -> 13 vs 241, both revisions pass.
- MINOR :352: slack boundary overcharge synthetic: six 0.5 ms fits measured in last 0.25 ms of 1 ms tasks each followed by a 35 ms task -> 220 vs 10 (aggregate fails only).
- MINOR :184/:298: an unnamed E closing a 1 ms scope at +18 ms makes a synthetic wait reach to trace start -> 20 ms own for a 2 ms resize. (Note: Chrome JSON E events pair with the latest B on the thread; name optional.)
Probe /tmp/a21r6/probe.ts on david-linux.

## Round 7 (Codex, job d07a14d72cfc13ab-59ea2aba401d, c665b301) — LAND AFTER FIXES
- MAJOR e2e/world-responsive.spec.ts:1460: the +/-1 ms containment tolerance attributes a fit to the task before it. Renderer task 3000-3400 ms (4 ms CPU, 395 ms GPU wait); a separate timer's fit measure at 3400.4-3400.7 ms. Fit limits are applied to the earlier task: charged 4 CPU / 9 after GPU credit, so the drag passes. True: 399 ms own / 400 ms wall, which fails both non-fit limits. The fit starts beyond FIT_SLACK; spread 0; no loss flagged. Probe /tmp/a21r7/probe.ts.
- No false pass from the ph 'n' probes: zero-length fit charged its enclosing task's 11 ms CPU; a standalone n with its own id / a synthetic dur is ignored; a mismatched :to id, a foreign :from and duplicate nonce pairs fail the marker check; a foreign fit instant has no effect.
- Vitest 62/62.

## Round 8 (Codex, job d07a14d72cfc13ab-c716cf90a4bb, e473c651) — LAND AFTER FIXES
- MAJOR e2e/helpers/dragTrace.ts:386: the dropped-measure fallback uses the voted clock offset even when the resize offsets show drift; with 0.25 ms spread a fit 0.4 ms after a 400 ms stall maps to 0.15 ms after -> stall tagged a fit's, drag passes (trace measure restored: fails 400/399 own, 400 wall). Probe /tmp/a21r8/clock-probe.ts. (Opus R8 m8-1 is the same finding.)
- Round-7 probe now fails both limits; back-to-back tasks tag only the second; a zero-length edge measure (incl. ph 'n') tags both, within the accepted tolerance.
- Both mutants equivalent (reconstructed). 64/64.

## Round 9 (Codex, job d07a14d72cfc13ab-03e637b21c58, aa1272a0) — HOLD
R8 repro fixed (fails on the stall; withheld 2). Empty offsets / NaN resize start fail overall; dropped fit beside a real measure at 0.25 spread fails on the stall. Vitest tests/scripts/dragTrace.test.ts 65/65.
- MAJOR dragTrace.ts:373: at exactly 0.125 ms spread, a 0.010 ms fit 0.350 ms after a stall projects to 0.225-0.235 ms after it; 0.25 ms containment slack tags the stall as the fit's, drag passes (0.126 or the real measure fails). Probe /tmp/a21r9/guard-probe.ts.
- MAJOR dragTrace.ts:306: a single resize pair gives spread 0 = "settled"; a fit 0.400 ms after the stall projects to 0.150 ms after it and passes. Same probe.
- MAJOR dragTrace.ts:299: the pairing window drops a resize offset 0.625 ms from the vote; the other 9/10 pairs meet coverage with spread 0; a fit 0.400 ms after the stall projects inside it and passes. The real fit measure also passes, as it falls outside the same 0.5 ms matching window. Same probe.

## Round 10 (Codex, job d07a14d72cfc13ab-8127b6e5f18f, 25f66436) — HOLD
The three R9 probes now reject the stall. One pair or a 0.625 ms outlier leaves `settled` false. 113 tests pass. Probes: /tmp/a21r10/tests/probe/round10.test.ts and settle.test.ts.
- MAJOR dragTrace.ts:399 — a fit starting 0.15 ms into the next task and lasting 0.05 ms tags both tasks, so the 400 ms stall before it passes under the fit limits.
- MAJOR dragTrace.ts:373 — a real 400 ms GPU-bound fit (4 ms thread) whose measure is 0.625 ms outside the predicted start is withheld as unmatched and fails. A dropped measure fails the same way. Codex: this follows the fail-closed ruling, but it shows the gate depends on trace quality.
- MAJOR dragTrace.ts:425 — projection still feeds the aggregate CPU accounting. With an unsettled clock, a measured short fit pulls in an adjacent 198 ms task: 206 ms against the 200 ms fit budget.
- MINOR dragTrace.ts:284 — an equal-length resize before the drag marker pairs with page resizes at a false offset. The real second resize drifts 0.625 ms, yet `settled` is true.
- MINOR threeRenderer.ts:2642 — the host hides after the fit, and the check's timer runs before ResizeObserver reports it, so the check searches the old size. Otherwise the owed check holds across resize, ratio, tier, hide/show and dispose, and both stages wake rendering.
- MINOR dragTrace.ts:469 — Windows headroom is 33 ms own and 74 ms wall, so about 20% more own time trips the gate. Codex: keep the check under the ordinary task limits and measure it separately for diagnosis. Don't exempt it.

## Round 11 (Codex, job d07a14d72cfc13ab-6a456146e70c, 60b0a843) — HOLD
R10-3, R10-4, R10-6 fixed; zero-size settle skips search, retries 150 ms hidden, recovers on show; resize between fit and check postpones. Probes /tmp/a21r11/tests/probe/round11.test.ts, settle-updated.test.ts.
- High R10-1 dragTrace.ts:390 — fit's RunTask missing: a measure 0.15 ms into it attaches to the preceding 400 ms GPU stall, which inherits the fit exemption -> pass. A measure spanning both tasks by > 0.25 ms falls to untasked.
- High R10-2 dragTrace.ts:389,417,520 — dropped/unmatched fits only give diagnostics + a 50 ms charge: a dropped measure in a 196 ms-CPU task lets 203 ms aggregate fit CPU pass as 57 ms.
- Medium dragTrace.ts:293-303 — ten evenly spaced equal resizes with one missing endpoint measure tie the right offset with a one-period alias -> all ten pairings rejected -> attribution lost (synthetic soak flake).
- Low dragTrace.ts:332-344 — a coarsened measure starting 0.2 ms late lets 16.1 ms real resize CPU score 15.9 and pass.
- Medium R10-5 threeRenderer.ts:2635-2649 — the fit timer can reset the buffer at a stale size before the observer reports a hide/resize (blank canvas until redraw); the look guard searches a visibility:hidden host with unchanged size (WorldView.tsx:1311 uses that state).

## Round 13 (Codex, job d07a14d72cfc13ab-ebfd504519bd, f1e81a00) — HOLD
Probes /tmp/a21r13/tests/probe/taskCost.test.ts, a21r13.test.ts. LR-3 clamp mutants killed on both paths; no-reaim and near-every-ray equivalence confirmed with picks interleaved; relayout and world swap stop old generations. 1678 world, 145 focused, 83 drag-trace tests pass. No Electron (sandbox EPERM).
- High threeRenderer.ts:2197/2376 — the deadline is checked between generator steps, but matrix traversal and pick-bound construction are indivisible: 1002-building all-miss fixture measures 51.7-55.4 ms thread CPU at 6 floors per building, 123.8-126.1 ms at 30. The shipped test uses simulated costs. Probe taskCost.test.ts:23.
- Medium :2885/:2294 — a drag starting before the initial look is cached cancels the search and starts a new shot from every resize callback (3 x 17 ms injected). Probe a21r13.test.ts:99.
- Medium :3581/:2338 — floors easing below EASED do not invalidate the pose; a held-look check reuses the previous tier's clearance spheres after the line geometry swaps. Probes :120, :168.
- Medium :739/:769, cameraRig.ts:201 — a -0.001 wheel delta moves the camera at DPR 1 and 0.75 with no controls change event; the pending search then overrides the zoom. Closing the card during a provisional glide cancels the search but the glide still lands. Probes :206, :85.
- Medium :1525/:2248 — a redraw during an unfinished framing drops the search without replacing it; the line moved 300 units and the framing stayed on the old place after 500 frames. Probe :73.
- Medium :2205/:2219/:2841/:3955 — a pending resize settle plus a new search seeing the host hidden arms a second settle and overwrites the handle; the orphan re-arms after dispose. Ordinary dispose leaves one queued slice callback. Probes :224, :63.
- Note: newLayout still lacks the explicit version bump LR-1 requires.
