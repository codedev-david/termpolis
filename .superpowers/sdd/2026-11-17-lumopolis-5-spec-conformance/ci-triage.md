# CI triage: main red after the WP5 landing (2026-11-24)

Runs (workflow "Tests"):

| Run | Head | Result |
|---|---|---|
| 45320513595 | ff6f2ed7 (WP5 + WP5 fix round 1) | failure: e2e-lumopolis-macos, unit (ubuntu), unit (macos), e2e-full (6), e2e-windows (2) |
| 45323857321 | 93bff27d | failure: e2e-lumopolis-macos, unit (ubuntu), unit (macos), e2e-full (6), e2e-full (5); export-page (ubuntu) cancelled |
| 45324921246 | cfb86bc1 (main head) | unit (ubuntu), unit (macos), e2e-full (6) failed; e2e-full (5) passed; see "cfb86bc1" below |

Before WP5 (85d95ec2, cead8d2b, 52ce40e2) only unit (macos) failed, on the gitSafetyHarness trailing-space case, plus a one-off
e2e-windows (4) and an export-page msedge timing miss at 52ce40e2. 93bff27d fixed the trailing-space case: it passes on macOS
at 93bff27d and cfb86bc1 (351 ms).

## Failing tests

| # | Job(s) | Test | First error | Class | Root cause | Owner | Fix |
|---|---|---|---|---|---|---|---|
| 1 | unit (ubuntu-latest) at ff6f2ed7, 93bff27d, cfb86bc1 | tests/electron/primerCache.test.ts > primerCache > builds with the spelling the ask came with, not the lowercased key | `expected false to be true` on `cache.has('/srv/work/termpolis', 10)` | Test bug (WP5 follow-up) | The test assumed the old lowercased key on every platform. Since WP5 (9113c123) a Linux key keeps its case, so the lowercased spelling is another folder there. Product is right. | ci | 0e73b19e: checks the asked spelling always and the lowercased one against `foldsCase()`. |
| 2 | unit (ubuntu-latest) at ff6f2ed7, 93bff27d, cfb86bc1 | tests/electron/swarmMemoryScope.test.ts > WP5: keys that keep the case on Linux ... > Linux: two folders that differ only in case keep their notes apart | strict search for `/srv/x/Repo` returned both notes | Test bug (WP5 follow-up) | WP5 fix round 1 (I1) counts the lowercased key as the folder's own pre-WP5 key while no folder exists at that spelling. The test used two made-up paths under /srv, so `/srv/x/repo` did not exist and its note rightly matched `Repo`. Product is right; the test never made the second folder. | ci | 9c4c00e2: makes both folders on disk and checks each strict search returns only its own note. |
| 3 | unit (macos-latest) at ff6f2ed7, 93bff27d, cfb86bc1 | tests/electron/contextPrimer.test.ts > buildContextPrimer > two projects with the same folder name > a note keyed by an older spelling of this folder is shown in a search nothing scoped | `expected undefined to be defined` on `projectKeyAliases(MINE)[1]` | Test bug (WP5 follow-up) | WP5 fix round 1 folds case on macOS again, and macOS has no drive spellings, so `C:\work\termpolis` has exactly one key there and no alias at index 1. | ci | 5f15764b: takes the older key from a doubled-separator spelling, which has a pre-WPA key of its own on win32, darwin and linux (checked on all three). |
| 4 | e2e-windows (2) at ff6f2ed7 | e2e/git-dot.spec.ts > a second terminal inherits that repo, so its dot appears without choosing a folder | `toHaveCount(1)` received 2; retry received 0 | Test flake | The test sampled the count of live dots before making its terminal. On Windows the first terminal's cwd changes spelling when the shell's first OSC 9;9 report replaces the runner's short temp path (RUNNER~1, from os.tmpdir()) with the long one; the dot is keyed by cwd, so it shows "unknown" (dim, b44d7718) for one poll. The sample caught 0 live dots, so the target was 1 and the real 2 failed. The retry ran this test alone in a fresh app, with no repo terminal from test 1, and saw 0. | ci | 28f3112c: counts terminals (every dot) instead of live dots for the baseline, and makes the file serial so a retry starts from test 1. Not run locally (see "Local checks"). |
| 5 | e2e-full (6) (Linux) and e2e-lumopolis-macos at ff6f2ed7, 93bff27d, cfb86bc1; both attempts each time | e2e/world-visual.spec.ts:805 > Lumopolis can be seen > 3. this repository (Termpolis) keeps its labels apart and its clicks true | `termpolis/neon: server, an end of "calls 1 web address", is not in view` | Real product bug, RELEASE-BLOCKING (CI red on 2 of 3 OSes) | In the line card's close-up of `server -> api-foo.com`, no probe point of `server` (its floors, its roof corners) picks `server`: the building and its label are on screen in the shot, so the line's pick tube or a neighbour wins every ray. Deterministic since the WP5 push (ids reshaped in 3b974058 move the Termpolis layout); passed on every run through 85d95ec2. The test reads ids from the app's own `worldGet`, so it does not assume the old id or key shape. Passes on Windows (different framing of the same line). | WP2 renderer (line-card framing / pick priority near a line's end; WP5's id change is only the trigger) | WP2: frame a line so each end has a point a click picks (or let a node just behind its own line's tube win), then re-run world-visual on Linux. Shots: lumopolis-shots-linux-shard6 `termpolis-neon-line-card.png`. |
| 6 | e2e-full (5) (Linux, xvfb) at 93bff27d only | e2e/world-responsive.spec.ts:857 > a loaded world, its card, More menu, 2D map, answer and dialogs fit at every size and width | `the stars and the city are drawn on the map at 3840x2160 pane 640 / pane 480` (attempt 1), `pane default (1440px)` (retry); litShare 0 | Environmental (proven: the same test passed first time at cfb86bc1 in 8.8 min, and 93bff27d..cfb86bc1 changes no renderer file, only src/main/world compile/label code). Not release-blocking. A real product gap sits behind it (see below) | The shot of the map is uniformly WHITE (background tone 255, nothing brighter); labels, legend and ask box draw normally, so the viewer is running and it is not the "can't draw" or 2D fallback state. Which size went white changed between attempts, and the renderer code is identical to ff6f2ed7, where the same job passed (93bff27d only adds f0dbc2ef, main-process clone code, and test files). The screenshot just before the failure took 25.9 s, so SwiftShader was saturated. | WP2 renderer (gap); ci (diagnostic) | ci: 80a90fd7 makes the next unlit map report background tone, canvas and drawing-buffer size, `isContextLost()`, MAX_RENDERBUFFER_SIZE and MAX_VIEWPORT_DIMS. WP2: see the checks below. |

### Item 6: the coordinator's checks

- (a) Context lost / fallback / can't-draw state: the run kept no renderer console (the Electron trace holds only test steps), so a
  `webglcontextlost` cannot be confirmed or excluded from this run. The page itself is not in the fallback or can't-draw state
  (DOM labels, legend and ask box are drawn over a white canvas). The renderer has **no** `webglcontextlost` / `webglcontextrestored`
  handling anywhere in `src/renderer/src/world` (`hasWebGL()` is checked once at mount in WorldView.tsx). If the GPU process drops
  the context, nothing redraws after a restore and nothing falls back to the 2D map, so the canvas stays blank. That gap would hit
  real users on weak GPUs and VMs whatever caused this run's white map. WP2 should add a lost/restored handler that re-renders on
  restore and switches to the 2D map if no restore comes.
- (b) Size cap: there is none. threeRenderer.ts sets `setPixelRatio(min(dpr, 2) * (high ? 1 : 0.5))` and `setSize(width, height)`
  with no clamp to MAX_RENDERBUFFER_SIZE or MAX_VIEWPORT_DIMS. Here it is not the cause: at 3840x2160 with DPR 1 the pane's canvas is
  at most 1440 x ~2050, well under SwiftShader's 8192, and the 480 px pane went white too. It is a latent issue at DPR 2 on 5K+
  displays with small GPU limits. WP2 should clamp the drawing buffer.
- (c) Runtime: the 7.9 min and 13.2 min are the test, not the app spinning. The same test passed in 8.9, 9.0 and 10.0 min at
  ff6f2ed7, 85d95ec2 and cead8d2b. The retry's extra time is its waits: a 60 s `world-card` wait timed out and several 4K
  screenshots took 24 to 26 s each.
- Settled: e2e-full (5) at cfb86bc1 passed (4 passed, 12.9 min; this test 8.8 min, first attempt). The renderer and the spec are the
  same as at 93bff27d (that diff is src/main/world/compile.ts, label.ts, labelPrompt.ts, stageCache.ts and tests), so the white map
  was the runner: SwiftShader under xvfb, saturated (25 s screenshots). With 80a90fd7 landed, a recurrence says whether the context
  was lost. The context-loss and buffer-cap gaps above stay with WP2 as hardening, not as the cause of this failure.

## cfb86bc1

- unit (ubuntu-latest): items 1 and 2 again (2 failed of 30,821). unit (macos-latest): item 3 again. All three are fixed on t17/ci.
- e2e-full (6): item 5 again (both attempts).
- e2e-full (5): passed (settles item 6). unit (windows-latest), export-page (macos, windows): passed.
- Still running when this was written: e2e-lumopolis-macos (expected to hit item 5 again), export-page (ubuntu).

## Commits on t17/ci (not pushed)

| Commit | Fixes | Local check |
|---|---|---|
| 0e73b19e | item 1 | `vitest run tests/electron/primerCache.test.ts`: 35 passed |
| 9c4c00e2 | item 2 | `vitest run tests/electron/swarmMemoryScope.test.ts`: 11 passed, 2 skipped (the Linux-only cases skip on Windows; checked by reading the I1 rule) |
| 5f15764b | item 3 | `vitest run tests/electron/contextPrimer.test.ts`: 200 passed; the alias spelling checked under win32, darwin and linux with a scratch test (removed) |
| 28f3112c | item 4 | tsc on the spec only; the local e2e build fails because this worktree's node_modules (a junction to main's) has no `@tailwindcss/postcss`, and npm install is off-limits. CI is the check. |
| 80a90fd7 | item 6 diagnostic | tsc on the spec only, same reason |

## To other owners

- WP2 renderer: item 5 (world-visual line close-up, an end not clickable, release-blocking on Linux and macOS); item 6 gaps (no
  WebGL context-loss handling, no drawing-buffer cap).
- WP3 store, WP4a compile speed, WP7 languages, WPS git, UI, PRC, AGT, EXP, voice: nothing from these runs.
