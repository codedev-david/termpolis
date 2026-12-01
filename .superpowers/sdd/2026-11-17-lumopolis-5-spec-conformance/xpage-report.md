# export-page: "clicking a result flies to it and opens its card" (page.page.ts:232)

## Root cause

**Two test-side causes, neither a product bug nor a world or fixture change.** First, a test premise broken by a product change: stopped-clock steps no longer draw frames. Second, found on CI after fixing the first: a target building whose first reading depends on the layout.

0d586cc9 (software rendering: "no frame is drawn while the GPU is still drawing the last") made every frame of a city
drawn in software wait for the previous frame's `gl.fenceSync` to be signalled, or for `SOFTWARE_FENCE_MAX_MS`
(10 s of *page* time) to pass (`threeRenderer.ts` `lastDrawn`, called at the top of `animate`). The test stops the
page's clock (Playwright `clock`) and steps it: `runFor(16)` up to 10 times until the picked building's label is
drawn, then `fastForward(1500)` and ten `fastForward(50)`. Its premise was "each step of the stopped clock is one
frame". A SwiftShader frame takes ~170 ms of real time; the steps came within ~2-10 ms of real time of each other, so
the fence was never signalled when the next step's rAF ran, and 10 s of page time never went by: frames after the
first were all skipped.

Evidence:
- Local bisect of `src/renderer/src/world` only (same test, same fixture, Electron + SwiftShader): f5c626fd,
  a8dede81, 458dd5d5 pass (from 0.936-0.940, landed 0.042); 0d586cc9, 3e60d024, aa1723f6 fail with landed == from
  (0.38-0.5). No world-fixture or test change in 015b7247..f5c626fd.
- Instrumented frame loop (temporary, reverted): after the click one frame was drawn (dt 0.125 s), then every rAF
  during `fastForward(1500)` and the ten 50 ms steps returned at `!lastDrawn(now)` with the fence unsignalled.
- CI traces of run 45564004541 agree: Ubuntu, all 10 `runFor(16)` readings null within ~170 ms of real time (no frame
  drew the label: "is drawn once it is picked"); Windows/macOS, one frame, then nothing (camera never moved:
  "reaches the middle" / "starts far from the middle" depending on how big that first frame's dt was).
- The three different error messages per OS are the same cause at three different frame costs.

Secondary (f5c626fd, Windows only, [msedge], before 0d586cc9): from 0.3949 vs `> 0.4`. The click's first frame has a
dt equal to the page time since the last frame drawn; in software the looping-only frames are drawn up to
`SOFTWARE_LOOP_MAX_MS` (500 ms) apart, and the picture easing beside the opening card (`easeArea`, 12/s) moves as far
in that one frame. Measured locally: each 16 ms frame after the click moves the label ~0.04 nearer the middle (0.574,
0.532, 0.497, 0.469 ...), so a large first dt reads ~0.4. Pre-existing flake, fixed by the same change.

## Fix (test side, d322115e; every assertion kept)

`e2e/export-page/page.page.ts`:
- `watchFrames`: wraps the page canvas's own WebGL context (`getContext` returns the same object) to count frames
  (`clear`) and keep the newest live fence (`fenceSync`/`deleteSync`). The wrappers call through; page behaviour is
  unchanged.
- `gpuIdle`: `expect.poll` (real time) until that fence is signalled, or none / context lost.
- `clockStep`: `gpuIdle` then `runFor`/`fastForward`. All clock steps in the test use it.
- `drawOne`: after pausing, steps 16 ms at a time until a frame is drawn, so the click's frame is one 16 ms step
  after the last frame (first-frame dt is deterministic).
- Target selection was left unchanged (Lesson distiller) in this commit. CI then showed that its reading also
  depends on the layout (next section).

Local results (Windows, SwiftShader in Electron), identical in every repeat:

| project | from | landed |
|---|---|---|
| electron (5 + 3 repeats) | 0.574 | 0.042 |
| msedge (3) | 0.572 | 0.042 |
| firefox (3) | 0.584 | 0.043 |
| webkit (3) | 0.591 | 0.023 |

The fixed test also passes unchanged on the world code of 458dd5d5 (before 0d586cc9) and of 0d586cc9: 0.574 / 0.042.
typecheck:web, typecheck:test, typecheck:node, lint: clean (no warnings in the changed file).

`.github/workflows/e2e-soak.yml`: new `suite` input (`e2e` default | `export-page`). `export-page` runs a job that
mirrors Tests' export-page job (same install, model restore, `build:world-viewer`, the projects test.yml runs on that
OS, xvfb on Linux), once per `copies` entry, with `--retries=0`. The main `e2e` job is skipped for it.

## Second cause, found on CI after d322115e: a layout-dependent target

The first soak of d322115e (Windows run 45572464127) failed in [electron] on both copies: "starts far from the
middle", from = 0.39257 / 0.39256 against `> 0.4`. macOS (45572468941) and Ubuntu (45572473386) passed on both copies.
That run had no retries and gave the same reading twice, so this is not a flake. The test depends on where Lesson
distiller sits relative to the page's panels.

Evidence:
- Trace: the CI page was 1008x681. Electron's window is a real one and is limited by the runner's 1024x768 screen,
  against 1280x800 locally. At that size the page lays out for a narrow window: no strip is kept for the Ask box,
  and `cityClip` (the wide layout's free area) is not the area the city is framed in. After the click the label
  read null for 3 drawn frames, then 0.3926 on the 4th.
- Reproduced locally by setting electronHost.cjs's window to 1008x681 (temporary): null, null, null, 0.3958.
- Temporary instrumentation in threeRenderer's label pass showed the cause. Lesson distiller, at a corner of the
  city (-48, 0, 41), projects under the card that opens on the left. The selected part's name is not drawn where it
  would sit over a panel further than it may step aside. So it shows on the pick's first frame only if that frame is
  drawn before the page measures the open card's box, and the panels are measured outside the frames. Otherwise it
  shows only once the picture's move beside the card brings it to the card's edge, by then about 0.39. With the
  clock stopped while asking (the new flow), it is "not drawn" at 1280x800 locally too. d322115e's local 0.574 came
  from the card box not yet being measured on that frame.
- A second, smaller distortion at 1008x681: `labelOffset` read the label box after nudgeLabel's margins had moved it
  aside to fit. A framed Terminal panes had stepped 103 px aside, which read its name at 0.45 and its point at 0.19.

## Fix 2 (test side, b72bb644; every assertion kept)

- Target by property, not by name. The parts are tried farthest from the city's middle first. Each is asked for by
  its own name and picked with the clock stopped, its first frame is drawn (`drawOne`, GPU-idle steps), and the
  first part whose name is drawn there at more than 0.4 of the half-diagonal is flown to. If none is found, the test
  fails with the list it tried. Without WebGL the farthest part is picked. Each part is picked just after a frame is
  drawn, so its reading is still one of a near-still camera.
- `labelOffset` reads a label where the viewer placed it over its point, taking away nudgeLabel's margins.
- `OpenOptions.configViewport`: the Electron page gets the config's 1280x800 viewport through CDP
  `Emulation.setDeviceMetricsOverride`, accepted to within one pixel for the window's display scaling, so its layout
  is the one `cityClip` measures on every runner. Only this test opts in.
- All assertions are unchanged: card visible, h3 is the picked name, landed drawn, `landed < 0.2`,
  `start > 0.4`, `landed < start / 2`.

Local results (Windows, SwiftShader; retries 0), identical in every repeat. Tried each time: "Lesson distiller not
drawn; Terminal panes".

| project | from | landed |
|---|---|---|
| electron 1280x800 window (3 + 2) | 0.700 | 0.125 |
| electron 1008x681 window, as on a Windows runner (3) | 0.700 | 0.125 |
| msedge (3) | 0.701 | 0.126 |
| firefox (3) | 0.706 | 0.126 |
| webkit (3) | 0.687 | 0.135 |

Control: with the flight steps removed the test fails "reaches the middle" (landed 0.701 == from), so it still
catches a camera that never moves. The whole export-page suite ran locally with retries 0: 65 passed, 50 skipped by
design (per-project). The one failure was a webkit teardown timeout in "the request log is live", hit while
typecheck and lint were running alongside; it passed 5 of 5 when re-run alone, and the file was not changed.
typecheck:web, typecheck:test, typecheck:node and lint are clean, with no warnings in the changed files.

## Third issue, found by the soak of b72bb644: responsive.page.ts on macOS (fixed in b4c0a9f2)

In round 2 on macOS (45583072515, copy 2), `responsive.page.ts` [electron] at 1366x768 failed waiting for the page
to report its emulated size. The page itself was right; the wait was too short. The trace showed the first city frame
holding the page's main thread for 7-15 s after load on that runner, and `page.evaluate` waits for the main thread, so
the 10 s poll ran out before the page could answer. Fix: `EMULATE_MS = 60_000` for that poll. The size it checks is
unchanged. Main's Tests history (about 12 runs) shows no earlier failure of this kind.

## Fourth issue, found by the soak of b4c0a9f2: smart Ask "ready within 6 s" on Windows (fixed in 9aaef48e)

Round B on Windows (45588148986, copy 1) failed `smart.page.ts` [msedge]: ready at 6578 ms against `< 6000`. That file
was not changed on this branch. The test prints where the time goes: `parsed 3960`, against 145-773 ms on Edge in every
other soak copy. The page's own start (ready less parsed) was 2618 ms, as usual (1.4-2.6 s). The trace shows the
37 MB smart.html taking `receive: 3905 ms` over file:// before any page code ran.

This was already a flake on main, on Windows only:

| run (main) | project | ready (ms) | parsed (ms) |
|---|---|---|---|
| 45339016482 | electron | 8276 (failed) | 6508 |
| 45313269236 | msedge | 6309 (failed) | 4070 |
| 45577583461 (3917dee5, main's head) | msedge | 5841 (passed by 159 ms) | 2870 |

The fixture refused foreign requests with `context.route('**/*', ...)`. Playwright's Chromium backend answers any
route with `Fetch.enable({ patterns: [{ urlPattern: '*' }] })` (crNetworkManager.js), so every request is paused in the
browser, the page's own document included. A temporary diagnostic on the Windows runner (soak 45592749570, 3 copies,
fresh launch per load, Ask-ready waited for, 18 loads per variant per project) put the stall on the route:

| project | no route | route |
|---|---|---|
| electron | 147-227 ms (36 loads) | median about 460 ms, 6791 and 6256 ms (36 loads) |
| msedge | median 328-357 ms, max 1175 | median 354-378 ms, max 1190 |
| webkit | median 141-142 ms | median 143-148 ms |

Tracing made no difference. The diagnostic commit (d365489e) was taken off the branch again afterwards.

Fix (9aaef48e, `e2e/export-page/helpers.ts`): the context goes offline (`context.setOffline(true)`) instead of being
routed. The browser fails every network request before any lookup, so nothing leaves the machine, and the page's
file://, data: and blob: loads are never paused. WebKit alone keeps the route: offline, it fails the file:// navigation
itself, and in the diagnostic its route held the file no longer than no route did. WebKit is also not held to the 6 s
budget. The request log, `foreign()` and every assertion are unchanged. The canary test ("the request log is live")
still sees and reports its one foreign request in all four projects. Edge's smaller delivery spread (up to 1.2 s with
or without a route) remains well inside the budget: Edge was ready by 4.3 s in every diagnostic load.

Local, retries 0: the whole export-page suite passed, 66 passed, 50 skipped by design, 0 unexpected, 0 flaky.
typecheck:web, typecheck:test, typecheck:node clean; lint 0 errors, and the changed files have no warnings.

## Fifth issue, found by the soak of 9aaef48e: the same 6 s test, a file stall with no interception (fixed in 722904d5)

Round D on Windows (45597338133, copy 2) failed `smart.page.ts` [msedge] again: ready at 6082 ms, `parsed 3328`,
with the context offline and nothing routed. The page's own start (ready less parsed) was 2.75 s, its CPU probe
after ready was 85 (as usual), and the copy's Electron load in the same job parsed at 270 ms. So Edge on that runner
can still take 3-4 s to hand over the 37 MB file without any interception. The route made it far likelier (fix 4),
but it was not the only way it happened.

Two more Windows diagnostics, both taken off the branch again afterwards (5b532f54, 254620e2):

- 45600746979: fresh Edge and Electron loads of smart.html, 24 each, after idle gaps of 0, 45 and 90 s, the file
  read cold or warm first. Edge's responseEnd was at most 487 ms, Electron's at most 218 ms. No stall.
- 45604918890 and 45604937142: the full suite, 6 copies, with a CPU sampler running during the smart test. Every copy
  passed, Edge parsed by 266-425 ms. The stall did not recur, so the sampler caught nothing.

Together with the stress run 45597380234 (smart.page.ts repeated 15 times in each of 3 copies, 45 timed Edge loads,
all under budget), the stall shows up about once in 10 full-suite Windows copies and never on its own. It sits in the runner's
file read, before any page code runs, so the test cannot shorten it.

The budget is the page's, and the stall is the runner's. Fix (722904d5, `e2e/export-page/smart.page.ts`): the 6 s
now runs from the navigation's `responseEnd`, when the browser has handed the page its whole file, instead of from
the navigation's start. The test also asserts that responseEnd is positive and no later than ready. The macOS
Electron wasm allowance, the "smart" state, the three questions, CSP, requests and errors are unchanged. The file's
size is still held by "the pages fit their size budgets". The assertion message now gives both numbers.

Control: with the budget set to 500 ms locally, the test failed on Electron and Edge ("ready 1511 ms, the file
handed over at 272 ms", received 1239), so it still catches a slow page start. Local run, retries 0: the whole
export-page suite passed, 66 passed, 50 skipped by design. typecheck:web, typecheck:test and typecheck:node are clean;
lint has 0 errors.

The fix showed up in the first soak of 722904d5: Windows 45609827276 copy 1 had Edge parsed at 4826 ms and ready at
7378 ms, a stall the old test would have failed. It passed, because the page's own start took 2.55 s.

## Sixth issue, found by the soak of 722904d5: responsive.page.ts read a page as settled while it held a frame back (fixed in 3a3ab140)

Round E on macOS (45609857183, copy 2) failed `responsive.page.ts` [electron] at 1366x768, in the "card" state. Two
district names, "Screen" and "Core", were overlapping the card's headings and sat under the card panel.

From the trace:
- The card opened at 198.4 s.
- The first settle sample waited 2.8 s for its two animation frames (one long software frame).
- The next three samples came in 0.9 s, all equal, so `steady` reported the page as settled, and the audit ran at
  202.2 s.
- The screencast shows no new frame from 201.2 s to 204.5 s. The next frame shows the camera moved and both names
  gone from under the card.

Drawn in software, the city draws no frame until the GPU has finished the last one (its fence, up to
SOFTWARE_FENCE_MAX_MS = 10 s; cause 1). Animation frames keep coming meanwhile, so `layoutSignature`'s two-frame wait
does not tell a frame drawn from a frame held back.

What the audit saw was the page's first frame after the card opened. It is drawn before the page has measured the
card's box (the panels are measured outside the frames, as in the fly test). On a GPU that frame lasts 16 ms. In
software it lasts until the GPU finishes, which was over 3 s here. The page is otherwise correct, so the product code
is unchanged.

Fix (3a3ab140):
- `steady` (`e2e/helpers/layoutAudit.ts`) takes an optional wait that runs before each sample.
- In `responsive.page.ts`, `settle` watches the city's frames once, as soon as it has a WebGL canvas. Before each
  sample it waits (`drawable`) until the city has drawn a frame since the last sample, or the GPU has finished the last
  frame it drew. The wait is bounded by SOFTWARE_FENCE_MAX_MS plus 2 s, because the page draws by then itself. So
  each sample follows a frame the page could draw.
- A first version waited for an idle GPU alone (`gpuIdle`). Locally that failed 3 of the 4 tests at 768x1024 (DPR 2).
  A moving city puts a new fence with nearly every frame, so samples waited 14-45 s and one look found no idle GPU in
  60 s. A frame drawn is the evidence that matters: it shows the page is drawing.
- `watchFrames` and `gpuIdle` moved from page.page.ts to helpers.ts so both files can use them.
- The audit and every check are unchanged.
- `e2e/world-responsive.spec.ts` (the app's pane, also drawn by threeRenderer) uses `steady` without the wait. It is
  outside this task and unchanged.

Local, retries 0:
- At 1366x768 the wait was in place for every keyword and smart state ("watched ... true") and absent for the
  document page.
- `responsive.page.ts` [electron]: 14 passed (4.5 min).
- The whole export-page suite: 66 passed, 0 failed (10.2 min). Typechecks (web, test, node) and lint: 0 errors.

## Proof on CI

Every soak ran the export-page suite with `--retries=0`, two copies per run (copies `[1, 2]`). Ubuntu runs on
ubuntu-24.04, the runner Tests e2e-full uses.

Earlier rounds, each of which found the next issue:

| sha | Windows | macOS | Ubuntu |
|---|---|---|---|
| b72bb644 | 45583066284 success | 45583072515 failure (issue 3) | 45583078303 success |
| b4c0a9f2 | 45588125083 success; 45588148986 failure (issue 4) | 45588130269, 45588154336 success | 45588135502, 45588161209 success |
| 9aaef48e, round C | 45597297345 success | 45597310154 success | 45597322460 success |
| 9aaef48e, round D | 45597338133 failure (issue 5) | 45597352191 success | 45597363733 success |
| 722904d5, round E | 45609827276 success | 45609857183 failure (issue 6) | 45609884204 success |
| 722904d5, round F | 45609911804 success | 45609936535 success | 45609958465 success |

Also: 45597380234 (45 timed Edge loads on Windows), plus the diagnostic runs 45592749570, 45600746979, 45604918890
and 45604937142.

**Final sha 3a3ab140: two rounds on three OSes, 0 failures and 0 retries**

| Round | Windows | macOS | Ubuntu 24.04 |
|---|---|---|---|
| G | 45619843944 success (66 + 66 passed) | 45619849170 success (66 + 66) | 45620537961 success (53 + 53) |
| H | 45619926774 success (66 + 66) | 45619931812 success (66 + 66) | 45620550003 success (53 + 53, attempt 2) |

Each job logged no "Retry #" line, and no test failed or was flaky.

Two dispatches on that sha failed before any test ran and do not count:
- 45619856356 and 45619937567 went to `ubuntu-latest`, which is now Ubuntu 26.04. There, setup stops at "Playwright
  does not support firefox on ubuntu26.04-x64". They were dispatched again on ubuntu-24.04 (45620537961, 45620550003).
- 45620550003's first attempt was cancelled in its first job ("model") while the laptop's network was down. It ran no
  export-page job, and its re-run (attempt 2) passed.

## Final sha

`3a3ab140237c0985699316e3e2fa89da2e176f7b` on `refs/heads/batch/xpage` (worktree `C:/Users/DavidEngelhart/repos/termpolis-xpage`, branch
`t32/xpage`). Not pushed to main.
