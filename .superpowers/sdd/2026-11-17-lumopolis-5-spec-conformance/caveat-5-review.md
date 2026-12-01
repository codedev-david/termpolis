# Caveat 5 review: Lumopolis platform conformance (16 commits, judged at f68a1077)

Reviewer scope: only what the 16 commits in `caveat-5-review.diff` changed. The export-page chrome project and the smart-Ask budget ruling are out of scope. Nothing was edited, committed or pushed. No e2e was run (shared lock). The only command run was the vitest coverage run below.

## Verdicts

- **Spec compliance: MET.** Every brief requirement is in place, and each has an assertion that fails when the requirement breaks.
- **Quality: APPROVED.** The package's own changes have only Minor findings. The screenshots show product layout defects that a designer would flag, two of them Important. They come from existing code that the new screenshots exposed; none of the 16 commits caused them. They are listed in their own section as follow-ups and do not block this package.

## Spec compliance, requirement by requirement

| Requirement | Where | Can it fail? |
|---|---|---|
| Paths with spaces | `e2e/world-platform.spec.ts:72` puts the project under `mkdtemp(tmpdir/'termpolis platform ')/My Project`; test 1 (218-274) opens it; test 2 (276-295) checks that no id or member holds a backslash or the project path | Yes. A path split at the space never shows "My Project", and a leaked absolute path fails test 2 |
| `lumopolis` in bash and zsh | `world-platform.spec.ts:387-458`: a missing folder with a space, plain `lumopolis` from a subfolder, and `cd / && lumopolis '<path with spaces>'` in each shell; no 7377 or OSC leak; no compinit question | Yes. If a shell is missing on CI the test fails (line 419 `expect(process.env.CI).toBeFalsy()`), so it is never silently skipped on CI. Linux installs zsh with the compaudit fix (`test.yml`, "Install zsh") |
| Screenshots as artifacts | macOS `lumopolis-shots-macos` (`if: !cancelled()`, `warn`, 14 d); Linux per shard plus the merge job at `test.yml:563-573` | Yes for macOS (`if-no-files-found: warn` shows up in the log). Linux uses `ignore` per shard, which is fine because only one shard holds the spec |
| Blocking after f68a1077 | `e2e-lumopolis-macos` and `e2e-lumopolis-linux-shots` have no `continue-on-error`. `release.yml:21` calls `test.yml` | Yes. A red Lumopolis job now fails the run and blocks a release |
| The temporary `ps` listing (cdecffe2) is gone | grep of `test.yml` and every changed spec at f68a1077: no `ps`, `pgrep`, `lsof`, `mdfind`, sampler or probe left | n/a (verified gone) |
| Progress within 5 s on first open | `e2e/helpers/world.ts` `expectPaneOpens`: pane OR `world-view-opening` (the Suspense frame, `worldPane.tsx:149`) at the default 5 s, then the pane at 60 s. world-platform test 1 does the same | Yes. Five blank seconds with no frame fail |
| macOS typing p95 < 50 ms, budget not raised | `e2e/world-view.spec.ts` test 5: `P95_BUDGET_MS`, `MIN_SAMPLES` and both final `expect`s are unchanged in the NET diff | Yes |
| Spotlight off on the macOS runner | `test.yml:782-783` | Can't fail the job (`|| true` on both lines) |

## Assertion audit: every changed timeout, budget, retry, skip, soft assert and platform branch

| Change | Justified? |
|---|---|
| `expectPaneOpens`: pane wait raised to 60 s, progress still required at the default 5 s | Yes, it matches the ruling. Side effect: see Minor 2 |
| world-platform test 1: pane 60 s, project name 30 s, canvas or fallback 120 s | Yes. These are cold-start waits behind a 5 s progress check |
| world-platform tests 3-7 `test.skip` in 2D mode | Yes for the 3D-only checks. In practice they never skip: both CI OSes ran WebGL on SwiftShader. The flip side is Minor 6 |
| world-platform test 8 skipped on win32; missing shell skipped off CI but fails on CI | Yes. Windows has no bash or zsh `lumopolis` in this brief, and the CI branch closes the silent-skip hole |
| `CASE_SENSITIVE = process.platform === 'linux'` (line 42), case-pair check only on Linux | Yes. macOS APFS and Windows are case-insensitive by default |
| `expectNoBackslash` applies off Windows only (210-213) | Yes, card text on Windows legitimately shows Windows paths. Ids and members are still checked on every OS (test 2). The report says the backslash check is "not applied" on Windows, which is imprecise: only the card-text check is skipped |
| `RECORD = !(win32 && CI)` (line 37) | Yes. It only turns off video recording |
| `world-visual.spec.ts` flight easing (~1120): unconditional `rate(0) < rate(m)` replaced by a shape check (eased < t on 0.05-0.45, eased > t on 0.55-0.95), with `rate(0) < rate(m)` kept when `pts[0].t < 0.25` | Yes, and arguably stronger: linear, ease-in-only and ease-out-only curves all fail now. `pts.length >= 4` and the monotonic checks remain |
| world-view test 5: focus step `app.focus({steal:true})` on darwin, then `show()` and `focus()` | Not a loosening, but not justified any more: see Minor 1 |
| Step `timeout-minutes: 50` under job 60 (macOS); merge job 10 | Yes |
| Retries | None added. The global `retries: 1` (playwright.config.ts) still lets the p95 assertion pass on a second attempt with no `--fail-on-flaky-tests`. That is existing context, not introduced here |
| Soft asserts | None added |

No assertion was loosened.

## WorldView.tsx product change

`src/renderer/src/components/World/WorldView.tsx:813` replaces `inset: 0` on the 2D fallback list with `top/left/right: 0, bottom: below`, where `below = askReserve(askHeight)` (line 404, `worldPane.tsx:56`). It is the same value that feeds `viewer.setBottomReserve`, so the 2D list and the 3D camera now share one reserve. The macOS and Linux `08-2d-map.png` show the list ending above the suggestion chips, as intended. The new unit test ("the 2D map list ends above the ask bar laid over the pane's foot") expects 0px, then 144px for ask.h=120 (120+16+8). It fails against the old `inset: 0`.

Coverage (with `PROMPT_COMMAND` and `TERMPOLIS_LIMIT_CHOOSER` unset and Git on PATH):
- `WorldView.test.tsx` alone: 105 pass. WorldView.tsx is at 92.48% statements, 90.61% branches, 90.97% functions, 93.73% lines, so the 100% folder threshold fails when this file runs alone. That was already true before this package. The uncovered lines belong to other features covered by other files (e.g. 235-243, askLink setBusy, from 29ab7bb2, covered by AppWorld.test.tsx).
- All of `tests/renderer/world` (49 files, 977 tests): exit 0, **100%** on all four metrics (625/625, 405/405, 144/144, 447/447). The changed line is hit (lcov DA:819, 22 hits).

The change is correct and keeps 100% coverage at the level where the threshold is enforced.

## Workflow soundness

- Step timeouts sit under job timeouts (macOS 50 under 60; e2e-full 52 under 60). Run 44999263065 took about 2.5 min of setup, 13 min 12 s of specs and 4 s of uploads, so there is wide margin.
- Uploads run on failure: shots on `!cancelled()`, traces on `failure()`.
- The Spotlight step can't fail: `sudo mdutil -a -i off || true` and `mdutil -a -s || true`.
- Nothing runs on a developer machine except the test 5 focus step (Minor 1). Every other new branch is gated on `CI` or `runner.os`, or only affects recording.
- EDR: nothing enumerates processes or the network. `app.getAppMetrics()` lists only Electron's own children, and `os.cpus()` reads aggregate ticks. There is no `child_process`, no shell and no socket in the diagnostics.

## Typing-spec diagnostics (world-view test 5)

- **Cheap.** On the page side: a 10 ms interval, a rAF loop and two PerformanceObservers (longtask, long-animation-frame). On the main side: a second `terminal:write` listener, a `webContents.send` wrapper that stamps `terminal:data`, a 10 ms lag timer, and a 250 ms `getAppMetrics()` plus `os.cpus()`. macOS passed at p95 18 ms with all of it running, so the observer cost sits well inside the 50 ms budget.
- **Can't flake.** The parsing guards empty arrays, nothing in the diagnostics asserts, and the main and page clocks match (`performance.timeOrigin + now()`, 9b3a66ce). `stop()` runs only on the success path. On failure the wrappers stay, but serial mode skips the rest and a retry gets a fresh worker and app.
- **EDR-safe.** See above.

## Findings in this package

### Critical
None.

### Important
None.

### Minor

1. **The focus steal stays after its hypothesis was disproven, and it runs on developer machines.** `e2e/world-view.spec.ts:392-395`.
   - The report says the "app behind other windows" theory was ruled out, yet `app.focus({ steal: true })`, `w.show()` and `w.focus()` remain, with no `CI` guard. The comment at 381-385 still states the disproven reason as fact.
   - Scenario: a developer runs `npx playwright test e2e/world-view.spec.ts` locally while typing in an editor. At test 5, Termpolis jumps to the front mid-sentence, the developer's keystrokes go to the app (the `.xterm-helper-textarea` was just focused) and land in the measured terminal, and the echo count or p95 is off.
   - Fix: delete it, or gate it on `process.env.CI` and fix the comment.

2. **world-export test 0's budget comment is now stale.** `e2e/world-export.spec.ts:136-138`.
   - The comment says the waits add up to 90 s (30+30+30). With `expectPaneOpens` now allowing 60 s for the pane, they add up to about 150 s, which is more than the 120 s `test.setTimeout`.
   - Scenario: on a slow cold start the pane takes 55 s, which `expectPaneOpens` allows. A later 30 s wait then runs out the test's 120 s and Playwright reports "Test timeout of 120000ms exceeded" instead of the step's own message, which is exactly what the comment promises won't happen.
   - Fix: raise it to about 180 s, or update the comment.

3. **The quoted-folder case can't tell "argument used" from "same project reopened".** `e2e/world-platform.spec.ts:449-451`.
   - Both positive cases expect `PROJECT_NAME` ("My Project"), and the pane was just showing that project. `cd /` rules out the cwd fallback, but not a `lumopolis` that ignores its argument and reopens the last world.
   - Scenario: the shell function drops `"$1"` (or the main side ignores the path and reuses the last world for the terminal). `lumopolis '/tmp/termpolis platform X/My Project'` still shows "My Project", and the test passes.
   - Fix: give the quoted case a second project with a different name (also under a path with spaces), or check the pane's root path.

4. **The Linux merge job with `delete-merged: true` is fragile on re-runs.** `.github/workflows/test.yml:563-573`.
   - Scenario A: shard 2 of e2e-full fails on an unrelated flake, and "Re-run failed jobs" re-runs shard 2 and the merge job. The first merge already deleted shards 1, 3 and 4's `lumopolis-shots-linux-shard*`, so the new merge holds only shard 2's files, or collides with the existing `lumopolis-shots-linux` name. A collision would turn a now-green test run red and block `release.yml`.
   - Scenario B: every shard dies before the specs (e.g. a build failure), so no shard artifact exists, and `upload-artifact/merge` errors on an empty match. That is harmless only because the run is already red.
   - The job runs no tests, so being blocking proves nothing about Lumopolis on Linux. The proof comes from e2e-full.
   - Fix: add `overwrite: true` and drop `delete-merged` (or keep the shard artifacts), or skip the merge and upload the one shard that runs `world-platform`.

5. **The report says "toolbar on four rows"; that is right on macOS but not on Linux.** Evidence: `ci-shots-final/linux/lumopolis-shots/*.png` show the title row, three rows of controls and the close × alone on a fifth row (about 185 px of chrome at 1280x800). macOS shows four rows with × on the Export row. The report should say so. The defect itself is product follow-up F3.

6. **The 2D-mode branches of world-platform never ran in CI.** `e2e/world-platform.spec.ts:218-274` (2D listing and card) and the skips in tests 3-7.
   - Both runners used WebGL on SwiftShader (renderer.json), so the "every building is listed, one opens its card" assertions never ran.
   - Scenario: a regression in `renderFallback` or `onFallbackClick` breaks the fallback for users without WebGL, and every CI job stays green.
   - Fix: add one forced-2D run (e.g. `--disable-gpu --disable-software-rasterizer` or the app's own 2D switch) on Linux.

7. **The Spotlight step would hang instead of failing if sudo ever needed a password.** `.github/workflows/test.yml:782`.
   - `sudo mdutil` without `-n` relies on passwordless sudo, which GitHub's images have today.
   - Scenario: a self-hosted or changed image asks for a password. The step waits until the step or job timeout instead of failing at once; `|| true` does not help a hang.
   - Fix: use `sudo -n`.

## Screenshot review (product follow-ups, not caused by this package)

All at 1280x800 with the pane about 416 px wide. These come from existing layout code; the package only made them visible. They are graded by user impact so they can be picked up, and they do not change the verdict above.

### Important (follow-up)

- **F1. The open card covers the Legend button (report's claim CONFIRMED on both OSes).**
  - Where: `WorldCard.tsx` places the card top left at `CARD_WIDTH_PX`, and `WorldLegend.tsx:39` places Legend top right. `worldPane.tsx:95-101` `cardMaxHeight` caps the height but never the width or the overlap with the legend chip.
  - Evidence: macOS 03, 04, 05 and 06 and Linux 03, 04 and 05 show only "egend +" past the card's right edge.
  - Scenario: a user opens a building, wants the colour key, and finds Legend half-hidden; clicks on "L" or "e" hit the card instead.

- **F2. District labels collide with their own buildings and with each other, so they read garbled.**
  - Where: `src/renderer/src/world/engine/threeRenderer.ts:1059` (`districtLabel`) places labels with no occlusion or collision check against building geometry, part chips or other labels.
  - Evidence:
    - Linux 01: MAIN, LIB and PRELOAD have building glyphs drawn across the letters.
    - macOS 01: the building's glow sits over the "A" of MAIN and the "O" of PRELOAD.
    - macOS 02: the "App" chip sits on RENDERER.
    - macOS 03: the "preload" chip sits on PRELOAD.
    - macOS 05: "1 FILE" is cut by the building edge.
    - Linux 05: PRELOAD is struck through by the floor wireframe.
    - Linux 06: PRELOAD and LIB are stacked on each other.
  - Scenario: on first open, which is the "first impression" the 2.0 release depends on, a user can't read which district is which.

### Minor (follow-up)

- **F3. The toolbar takes 4 rows on macOS and 5 on Linux at 1280x800**, leaving about 185 px of chrome over a 600 px stage. On Linux the close × wraps alone onto its own row. Scenario: with the card open (about 130 px), the city gets well under half the pane.
- **F4. The card is cramped at 800 px tall.** Evidence:
  - Linux 03: about 3 lines show and "Runs in: renderer" is cut.
  - Linux 08: the "WHAT IT DOES" heading is sliced in half at the card's foot.
  - macOS and Linux 04: the line card's body stops mid-sentence ("the code…") with a scrollbar.
  - Scenario: the one sentence that explains a line is hidden behind a scroll inside a scroll. `CARD_MIN_HEIGHT_PX`, `CARD_FREE_SHARE` and `cardMaxHeight` (`worldPane.tsx:80-101`) favour the free city area over legibility here.
- **F5. Labels and buildings are clipped at the canvas edges and under the ask chips.**
  - Linux 02: the "main" chip is clipped under the toolbar.
  - macOS and Linux 04: the preload building and its "preload" chip are cut at the pane's left edge.
  - macOS 05: a "use…" line label is cut at the right edge.
  - macOS 04: a building glows from under the suggestion chips and the ask box.
  - Scenario: zoom-to-selection frames the target without the label or chip boxes, so the thing just clicked is partly off-screen.
- **F6. The tour card shows only its title.** macOS and Linux 06 show a card with "preload" or "main" and no caption, though the screenshot is meant to show a tour stop. Scenario: a user starts "Take a tour…" and sees one word per stop with no explanation. Either the caption had not rendered when the shot was taken (a test-timing issue) or the stop has no body (a product issue). Worth one check.
- **F7. The 2D map list has a light native scrollbar in a dark pane.** `WorldView.tsx:811` sets no `color-scheme: dark` or scrollbar colours. A white strip runs down the right edge of macOS and Linux 08. Its last visible row ("notesHost TS (gap)") is also sliced through its glyphs at the new bottom edge; that is expected for a scrolled list, but a fade or row-aligned edge would read cleaner.
- **F8. Faint, unreadable labels sit behind the scene.** "uses 2 message channels" is barely visible behind MAIN in macOS 03, and "notesHost" behind the main building in macOS 04. Text drawn at about 15% contrast reads as smudge, not information.
- **F9. A "Code graph: 6 symbols indexed" toast sits over the terminal in Linux 01** (macOS 01 shows "4 symbols indexed" in the banner). Harmless in a test, but it appears on every first open of a project and competes with the pane's own first impression.

## Counts

- This package: Critical 0, Important 0, Minor 7.
- Product follow-ups from the screenshots: Important 2 (F1, F2), Minor 7 (F3-F9).
