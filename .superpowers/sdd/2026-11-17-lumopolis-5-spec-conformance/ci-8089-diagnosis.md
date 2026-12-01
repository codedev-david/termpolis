# CI diagnosis: Tests run 45259249414 on 8089f7ec

The previous run, 45248751857 on 55b2ae6c, was green. Between them, 9 WPA commits landed (55b2ae6c..8089f7ec). Three jobs failed. None of the failures traces to a WPA mechanism. Diagnosis only: no tracked file was changed and no rerun was triggered. A fresh run, 45269199376 on b44d7718, contains all the WPA commits and was in progress when this was written. It is the natural recheck.

## Verdicts

| Job | Cause | Confidence |
|---|---|---|
| e2e-windows (4) | Flake that was already there: world-responsive :850 also failed on 3 runs before WPA | medium-high |
| export-page (windows-latest) | Flake: one stalled file read before parsing | high |
| e2e-smoke-macos | Flake: the runner was slow, about 2x on every step, including Build | medium-high |

---

## 1. e2e-windows (4)

**Failing test.** `e2e/world-responsive.spec.ts:850` (the responsive layouts sweep at the largest viewport) failed on both tries.

- **First try.** It ran 14.2 min. The shard then hit the 38-minute step timeout after test 173 of 182, so Playwright never printed its end-of-run summary. The error below comes from the retry's `trace.zip` (`test.trace`).
- **Retry.** It ran 1.7 min and failed with: `expect.poll ... Expected: 0, Received: 165; Timeout 30000ms exceeded`. That is in `settled()` (spec :308-315, the poll at :312, which waits for `__termpolis_world.drawn().changing` to reach 0), called from :860. Line :860 is the `settled(180_000)` that runs after the provisional world is replaced by the complete one, but the inner poll's own 30 s timeout is the one that fired.
- **State at failure.** 165 tiles were still changing. The snapshot shows the "h.io" card open and "Git changes on main — 2403 modified". The world was big, and it was rendering in software (SwiftShader) at the biggest viewport.

**History.** The same test failed in the same way on earlier commits, before any WPA code existed:

| Run | Commit | Result |
|---|---|---|
| 45239309759 | 8d54d233 | :850 failed, 1.5 min and 1.3 min (attempt 2 also red) |
| 45233482512 | 77b70a5f | shard 4 failed on world-responsive |
| 45229527759 | b7446d17 | shard 4 failed |
| 45108046885 | 3ddbe97d | :850 15.5 min, step timeout |
| 45105789910 | 41dc4164 | shard 4 failed |
| 45224439525, 45115430817, 45248751857 | 6a7ef99d, dadc85fc, 55b2ae6c | green |

Shard 4 takes 27.7 to 34.2 min even on green runs, against the 38-minute cap. So a single slow try of :850 (10 to 15 min) is enough to push it over. The world-responsive spec took 1018 s this run, against 610 s and 790 s on green runs.

**Does WPA play a part?** WPA adds background work when a world opens:

- `registerWorldIpc({warm: root => askPrimerWarm(root)})`
- the notes-ingest `warmNotesProjects()`
- `askPrimerWarm(..., {force:true})` after code ingest
- the label search, now sent on `lane:'background'`

These run in the memory host, a separate process at BELOW_NORMAL priority. That process goes up to NORMAL only while an interactive call is running, plus a 2 s linger (`hostLane.ts`, `memoryHost.ts` `setLanePriority`). The lane only adds awaits at the boundary of each call. It never blocks the renderer, and the tile settle work runs in the renderer. Some extra CPU contention is possible, but this test already timed out at the same `settled()` poll on 8d54d233 and 3ddbe97d, without WPA. Verdict: **flake that was already there** (a slow test in a shard close to its cap), not a WPA regression.

**Fix (for the flake, not for WPA; optional).** Move world-responsive.spec.ts, or just :850, out of shard 4, or give it a shard of its own: the shard has about 4 min of headroom. The other option is to make `settled()` take the caller's timeout for its inner poll instead of a fixed 30 s.

## 2. export-page (windows-latest)

**Failing test.** `e2e/export-page/smart.page.ts:40`. The check `expect(ready.at).toBeLessThan(READY_BUDGET_MS)` (6000 ms, `retries: 0`) failed because ready was at 21203 ms.

**Evidence.** The `phaseReport` breakdown shows **parsed at 19271 ms**. On the 6 earlier Windows runs, parsing finished at about 400 to 576 ms and ready came at 2.0 to 2.6 s. Everything after parsing (dcl, load, fcp, wasm, ready) took the usual ~2 s, and the decode byte sizes were unchanged. So the whole 19 s went to reading the freshly written ~27 MB `test-results/export-fixture/smart.html` (written by globalSetup), before any page code ran. A stall like that is an I/O or Defender scan on the first open of a new large file. The WPA commits change nothing in the export page or its fixture generator.

**History.** Green on every earlier run checked (cancelled on 3ddbe97d and 41dc4164).

Verdict: **flake**, high confidence. No fix needed. If it comes back: warm-read the fixture once in globalSetup, or measure `ready - parsed` instead of the absolute `ready`.

## 3. e2e-smoke-macos

**Failing tests.** `e2e/launch-intro.spec.ts`. The task named :332, :376 and :389. The asserts that failed in this log:

- :232 "the intro left without ever reaching the screen" (`m.startTime` null)
- :408 the intro count was 0 when typing started
- :442 and :453 the intro was not visible within 15 s; both passed on retry

The first test logged "first computed frame to on screen 498.9 ms" and a late removal of 4643 ms, against the 4050 ms ceiling. The spec ran 4.7 min with 5 passed, against the usual 1.2 to 1.5 min with 10 passed.

**Evidence that the runner was slow.** Step durations in seconds:

| Run | Install deps | Build | Smoke-click | First-run | Launch intro |
|---|---|---|---|---|---|
| **45259249414 (8089f7ec)** | **100** | **96** | **81** | **36** | **289** |
| 45248751857 (55b2ae6c) | 75 | 44 | 37 | - | 87 |
| 45239309759 | 33 | 20 | 24 | - | 71 |
| 45233482512 | 55 | 36 | 34 | 17 | 86 |
| 45224439525 | 68 | 49 | 36 | 18 | 91 |
| 45115430817 | 56 | 31 | 31 | 18 | 84 |

Every step ran about 2x slower than usual, including **Build** and **npm install**, which do not launch the app or touch the memory host. The specs that ran before launch-intro also all took about 2x (chrome-smoke 1.2 min against 23 to 34 s, first-run 28.6 s against 9 to 16 s) and still passed. They have no tight timing asserts. On the 7 earlier green runs, launch-intro showed "first computed frame to on screen" of 149 to 316 ms and visible about 3985 to 4001 ms. This run was over 498 ms with a 4643 ms removal: the same 1.5 to 2x slowdown.

**Does WPA play a part?** I read the WPA diffs of `src/main/index.ts`, `hostPriority.ts`, `memoryHost.ts` and `hostLane.ts`. Nothing new runs before the window is created or the intro paints:

- the primer cache builds lazily, on Ask or on world open;
- the warm-ups are hooked to world open and to the end of ingest;
- `lowerHostPriority` at host start-up was already there;
- the lane only changes the host's own priority, and only during interactive calls.

The intro is a renderer animation. On macOS, `setLanePriority` acts only on the forked host process. Verdict: **flake** (the runner was slow), medium-high confidence.

**Fix.** None for WPA. The intro's timing asserts (the 4050 ms removal ceiling and the 15 s visibility check) have little margin on a slowed macOS runner. If they keep failing, scale the ceilings by a measured runner-speed factor.

## Proposed WPA fix

None. No failure traces to a WPA mechanism. Confirm by checking that run 45269199376 (b44d7718, which contains all of WPA) passes these jobs. If it fails, look again at e2e-windows (4) first.
