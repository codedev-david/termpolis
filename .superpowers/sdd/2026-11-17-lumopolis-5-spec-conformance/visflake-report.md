# visflake report: world-visual 3 ("this repository (Termpolis) keeps its labels apart and its clicks true")

Branch `t23/visflake` in `C:\Users\DavidEngelhart\repos\termpolis-shell`. Not pushed to main. The soak ref is `refs/batch/visflake`.

## Status

- **Fixed on both OSes, on head 28d88a03.** Six copies each, all on the first try, no retries and no flaky tests:
  - **windows-latest** (p14w, 45469349258): 6 of 6 copies. Every copy passed all 15 world-visual tests. Test 3 took 1.6 to 2.8 min, against 2.8 to 5.7 min on 750bf9f8 and up to the 420 s timeout before.
  - **ubuntu-24.04** (p14l, 45469368896): 6 of 6 copies, 15 of 15 tests each. Test 3 took 1.8 to 2.5 min.
- **The :650 hover failure** (45435017174, copy 3) was a product bug: the hover pick waited on a page frame of its own, so the hover was drawn a frame late. Fixed in f7960b08. The other hypothesis, that the aim point was read while the camera still moved, was refuted.
- **One more product fault, found on this round** (28d88a03): every render of the pane woke the map for a full redraw, about 6 a second in software while a world compiled or a card's text changed. It is the likeliest driver of p12w copy1's 420 s timeout at the :615 card-close click.
- **Test 1's first-try failure** (p12w copy5) was a separate race: a world compiled from a code graph still being swept. Fixed in cf5f0b75.
- No timeout was raised, no retry added and no check shrunk. The only test change is 7d4b3763, which polls the ring for 5 s instead of reading it once.

## Commits (t23/visflake, oldest first)

The branch is rebased onto origin/main 2740c6a7. The askflake pair (bc0da627 and ab5b0df1 before) is already on main as bb661341 and 3df7006f, so the rebase dropped it. Nothing on this branch depends on another branch now.

| sha | what |
|---|---|
| 7c70a5e7 (was 72158799) | lumopolis: in software, loop-only frames are paced by a WebGL2 fence. The gap is `softwareLoopGap(cost) = min(500, max(100, cost / 0.25))`, so the idle loop takes at most about 25% of the GPU process. The frame step is capped at `SOFTWARE_FRAME_DT` = 0.75 s, so the ring keeps its speed. |
| 7d4b3763 (was 163963a8) | e2e: the ring test polls the ring angle (`expect.poll`, 5 s) instead of reading it once. |
| af9c0928 (was 750bf9f8) | lumopolis: OrbitControls damping takes the frame's time. `dampingFactor = easeShare(CONTROLS_DAMPING_RATE, dt)`, with `CONTROLS_DAMPING_RATE = at60(0.05)`, so a glide takes the same wall time (about 3 s) at any frame rate. At 60 fps nothing changes. |
| f7960b08 (was 80e65372) | lumopolis: a pointer move over the map is picked at once in `onPointerMove` (at most once a frame), so the renderer's next frame draws the hover. Before, the pick ran in a page frame of its own, after the renderer's, so the hover was always drawn one frame late, which in software is 0.3 to 3 s. |
| cf5f0b75 (was 6cd41464) | lumopolis: a world is never compiled from a code graph that is still being swept (`graphSweeping`). This was world-visual **1**'s first-try failure on a Windows runner (ids.length 1). |
| 28d88a03 | lumopolis: the same panels handed over again (`setPanels`) draw a frame only when one of their boxes moved. Before, every render of the pane and every DOM change in it outside the map woke the render loop, 10 to 19 times a second while a world compiles or a card's text changes, and in software each wake was a full draw of the city. |

Throwaway probe branches (never to land) are deleted: `vf-probe-ask`, `vf-probe-b3`, `vf-probe-fix`, `vf-probe-fix2`, `vf-probe-stall`, `vf-probe2`.

## Cause

There is no one cause. Four separate product faults each made the map draw far more full frames than it needed when it draws in software. On the Windows runners (SwiftShader) one frame of the Termpolis city costs 0.3 to 3 s of GPU-process time, so each fault fed the same starvation, or showed a step seconds late.

1. **OrbitControls damping counted frames** (af9c0928). Each `update()` spends a fixed 5% of what is left of a glide. That covers:
   - the glide after a drag;
   - the glide after each wheel notch (the spec's `toBuildingsTier` turns the wheel up to 40 times);
   - the remainder of the opening auto-turn once `endTurn()` stops it.

   Every glide took about 135 to 190 frames, whatever the frame rate. At about 5 fps that is 30 to 40 s of full-cost frames per glide. The GPU process sat at 80 to 85% of the 4-core runner, and Playwright's clicks, element screenshots and `boundingBox` reads timed out at 30 s, at different lines on different runs:
   - :563 (world-more click in `toOverview`);
   - :621 (theme);
   - :381 (canvas `boundingBox`);
   - :667 (screenshot).

   When nothing timed out, the second theme ran past the 420 s test timeout.
2. **The idle loop was not paced to the GPU** (7c70a5e7). At askflake's fixed 100 ms gap the rings, packets, fog and dust still held three of four cores while the map was open.
3. **The hover was drawn one frame late** (f7960b08). This is the :650 failure in run 45435017174, `soak-windows-latest-shard1-copy3`. The two hypotheses from the last round were tested against that copy's trace and error-context:
   - *The aim point was read while the camera still moved after the last wheel notch:* **refuted.** Probe run p10 (45441263375) logged the camera at the moment of aiming: it was settled (no flight, no glide) in every copy, the failing one included. The aim point and pick named the right building.
   - *The hover pick waited on a frame the software pace holds back:* **confirmed, in the product.**
     - `onPointerMove` only stored the pointer and asked for a page frame of its own to pick in.
     - The renderer's frame was already queued ahead of it, so the pick landed after the frame that should have drawn the hover.
     - The hover was drawn one renderer frame later, and that frame was held back by the frame's cost: 0.3 to 3 s on the runner, which is up to the 500 ms pace on a slow idle VM.
     - Five such steps in a row ran out the 5 s poll.

   The move is now picked at once, at most once per frame. A later move in the same frame is picked by that frame. A user on a VM no longer sees the hover lag.
4. **Every pane render woke the map** (28d88a03). `WorldView` hands its panels to the viewer after every React render, and again on every DOM mutation in the dialog outside the map (a MutationObserver), so labels keep off a panel that moved without changing size. `setPanels` woke the loop each time, even when nothing had moved.
   - While a world compiles (the progress text) or a card's text changes, that is 10 to 19 wakes a second.
   - Each wake was a `changed` frame, which the software pace never skips, and so a full draw of the city.
   - Probe p13 (45465557404) counted 374 frames in 20 s woken by `setPanels` alone during test 3's compile, with nothing moving.
   - This is the likeliest driver of p12w copy1's stuck phase: about 330 s of frames at 5.7 a second with `changing = 0`, the GPU at about 80%, and a card open while the run sat clicking `world-card-close` at :615.

   The boxes are now measured at the hand-over, and the loop wakes only when a box differs from the last ones measured, or when the set of panels changed.

**The fifth flake, in test 1** (cf5f0b75). Lumopolis compiled a world from a code graph that was still being swept:
- a sweep (`buildCodeGraph`) clears the graph and refills it file by file;
- the world's snapshot took any graph with files in it;
- so it mapped "api 1 part · 1 file" for the eight-file app, and test 1 failed on `ids.length` 1 (p12w copy5).

The world now lists the folder itself while a full build of that key is under way.

**Why the retry was faster.** On average it is not: the ranges overlap (first tries 2.3 to 7.0 min, retries 3.5 to 5.9 min). A retry passes when it lands on a faster runner slot, or when fewer of these frame storms overlap. Nothing carries over from the failed try.

**Slow product step or needless test work?** Product faults, all four. Each one is a slow-GPU user's problem too: a glide in slow motion for 30 s, a hover seconds late, a map redrawn on every keystroke of a card. The test's work, the jitter search with its wheel notches and flights, is legitimate.

**Leftovers from earlier tests: none.** Test 3 starts from the same state on passing and failing copies. The test 1 sweep race is a separate fault, not a leftover.

## Idle-pace measurement (exp, runs 45463197787 Windows and 45463202431 Linux)

On an idle Termpolis world the loop-only frames run at **1.9 fps** (the 500 ms gap):
- `drawFrame` costs 13 to 29 ms on the CPU;
- the fence median is 150 to 180 ms;
- the GPU process sits at about 20 to 30%;
- under reduced motion, 0 fps and 0% GPU;
- hiding the labels or putting the pointer on the canvas changes nothing.

So the idle pace holds, and the heavy phases come from frames that are not loop-only.

## Why each frame was drawn (probe p13, 45465557404, Windows, 3 copies, all passed first try)

A counter on every `moving = true` source, every wake that set `changed`, and every skipped loop frame, summed per 20 s:

- **During test 3's world compile** (provisional to complete, 30 to 50 s): `setPanels` wakes dominate, up to 374 changed frames in 20 s with nothing moving. Fixed by 28d88a03.
- **During the jitter search and clicks**, the moving frames are:
  - mostly `rig.flying()`: the spec's `toOverview` and `toBuildingsTier` flights, 1.8 s of wall time each, which is legitimate;
  - then the label layout settling after them;
  - and a few controls glides, which af9c0928 now ends in about 3 s.
- Loop frames are mostly skipped by the pace (`skip` 200 to 590 per 20 s).

## Linux

The Linux runners draw in software too (llvmpipe), but there a frame is cheap enough that test 3 passed in 1.5 to 2.2 min before any fix. In an earlier run, 45323857321, "Linux" failures were e2e-windows jobs in the same run.

## Soak runs (all with specs = e2e/world-visual.spec.ts, ref main, 4 shards per copy)

"First try" counts copies whose whole spec passed with no retry.

| label | run id | sha | OS | what | first try | needed a retry |
|---|---|---|---|---|---|---|
| p1 | 45399194603 | b8a594ea | windows-latest | batch 3 plus probe | 2 of 6 | 4 (all passed on the retry) |
| p2 | 45399236151 | f4db301e | windows-latest | batch 3 plus askflake | 3 of 6 | 3 |
| p3 to p5 | 45404360471, 45405233409, 45408246276 | probes | windows-latest | phase and GPU probes, 3 copies | measurement only | n/a |
| p6 | 45407882348 | 163963a8 | windows-latest | fence pace plus ring poll | 5 of 6 | 1 |
| p7 | 45420489984 | cd7db841 | windows-latest | p6 plus step marks | 0 of 6 | 6 |
| p8 | 45428101499 | caadd229 | windows-latest | frame kinds and wake sources | 2 of 6 | 4 |
| p9w | 45435017174 | 750bf9f8 | windows-latest | the damping fix | 5 of 6 | 1 (the :650 hover poll) |
| p9l | 45435355066 | 750bf9f8 | ubuntu-24.04 | the damping fix | 6 of 6 | 0 |
| p10 | 45441263375 | probe | windows-latest | the aim-time camera probe (refuted hypothesis A) | measurement only | n/a |
| p11w | 45448260530 | 80e65372 | windows-latest | the hover pick at once | 4 of 6 | 2 |
| p11l | 45448268170 | 80e65372 | ubuntu-24.04 | the hover pick at once | 6 of 6 | 0 |
| p12w | 45453953292 | probe on 6cd41464 | windows-latest | the sweep guard, plus a stall probe | 4 of 6 | 2: copy5 test 1 (the sweep race, before the guard was in that build), copy1 test 3 (timed out at 420 s on the :615 card-close click; the retry passed in 4.0 min) |
| exp | 45463197787, 45463202431 | probe | windows-latest, ubuntu-24.04 | idle-pace measurement | measurement only | n/a |
| p13 | 45465557404 | probe on cf5f0b75 | windows-latest | why each frame is drawn, 3 copies | 3 of 3 | 0 |
| **p14w** | **45469349258** | **28d88a03** | windows-latest | **the head: all six fixes** | **6 of 6** (15 of 15 tests each; test 3 1.6 to 2.8 min) | **0** |
| **p14l** | **45469368896** | **28d88a03** | ubuntu-24.04 | **the head: all six fixes** | **6 of 6** (15 of 15 tests each; test 3 1.8 to 2.5 min) | **0** |

## Unit and coverage results (28d88a03)

- `tests/renderer/world` (vitest 4.1.11, `PROMPT_COMMAND` and `TERMPOLIS_LIMIT_CHOOSER` unset, Git on PATH): **54 files, 1327 tests passed**.
- Coverage over `src/renderer/src/world/**`: **100%** of statements (4053), branches (2156), functions (661) and lines (3193).
- `tsc -p tsconfig.web.json --noEmit`: no errors (apart from the usual TS6307 noise).
- New tests on this round:
  - **demand:** "the same panels handed over again draw a frame only when one of them moved". It covers:
    - 50 hand-overs of an unmoved panel draw no frame;
    - a panel moved at the same size draws the next frame;
    - hiding and showing it again each draw a frame;
    - a hand-over before the new set was measured draws a frame.

    With the fix reverted, this test fails (`expected 1 to be 0`: a frame was asked for).
  - **sameRects:** equality, length, value and order.
  - **The hover** (f7960b08): a pointer move is picked in the same call, and the renderer's next frame draws it; a second move in the same frame is picked by that frame.
  - **The sweep guard** (cf5f0b75):
    - `tests/electron/codeGraphSnapshot.test.ts` covers `graphSweeping` during a held build, an overlapping build whose listing fails, the partial and then the full snapshot, and a reset in the middle of a build;
    - `tests/electron/mainIpcMemory.test.ts` checks that a world is listed from the folder while a sweep runs.

## What is left

- Nothing blocks landing for this test. Six clean copies per OS is evidence, not proof. If the coordinator wants more confidence, the next step is a second 6-copy soak per OS on 28d88a03, or a soak of the full e2e suite.
- **Watch:** on the Windows runners, test 3 still costs about as much as on Linux plus 0 to 20%. What remains is the cost of each software frame during the spec's own flights (`rig.flying()`, 1.8 s each), which is legitimate.
- Not changed, noted only: the CSS `pulse-git` animation (two git-status dots, checkout dirty) runs in every copy. It costs a little compositor time and does not separate good copies from bad.
- The branch is not pushed to main. `refs/batch/visflake` holds 28d88a03.
