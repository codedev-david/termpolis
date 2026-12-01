# Film bugs report (Lumopolis launch video)

Status: DONE. All 10 bugs are fixed on main, in priority order 2, 3, 8, 6, 9, 1, 10, 4, 5, 7. Each fix has a test that failed first. Lumopolis files are at 100%.

## Commits

| Bug | Commit | Message |
|---|---|---|
| 2 | d21ec3ad | labelling describes every building, three per model call, four calls at a time |
| 8 | f2806124 | a file change is saved and drawn at once, and its labels follow when the model answers |
| (8) | cc2fc815 | worldHost and its tests are back to LF line endings (f2806124 had written them with CRLF by accident; no line changed) |
| 3 | 08781bf3 | answers show lists, bold, italic and code instead of literal markdown |
| 6 | ab119d97 | a newer world keeps the open building and the view, and the first double-click opens a building |
| 9 | 762abc73 | the change toast sits above the Ask bar and clear of the legend |
| 1 | d1244e10 | buildings show technology chips read from their code |
| 10 | 6f4f9a0c | a project mapped from the terminal joins the recent worlds at once |
| 4 | 755c4ddc | a long cargo name ends at a whole word with an ellipsis |
| 5 | 8cdcea4a | a double-click on the 3D view no longer selects page text |
| 7 | 748d347a | neighbouring district names never draw over each other's subtitles |
| e2e | c19ce776 | the world e2e checks the first double-click, the live-change toast and explode across a reload |
| e2e | 9d9d1d99 | the live-change e2e indexes its folder first, so the watcher is on before the change |

## Per bug

### Bug 2: labelling leaves most of the world undescribed

- **Root cause:** `label.ts` sent one model call per district.
  - The two biggest districts never fit under the prompt cap, so they were skipped.
  - A model asked about seven parts answered for about two.
- **Fix** (`src/main/world/label.ts`, `labelPrompt.ts`):
  - Each call carries `BUILDINGS_PER_BATCH` = 3 buildings, with an equal share of the excerpt budget and at most `EDGES_PER_BUILDING` = 4 lines each.
  - Up to `LABEL_CONCURRENCY` = 4 calls run at once, and replies merge in batch order, so a run is deterministic.
  - The prompt asks for every part it lists.
  - The per-call timeout is 120 s, because the CLI takes 30 to 60 s per reply.
- **Tests** (`tests/electron/worldLabel.test.ts`):
  - "a district too big for one prompt is asked in batches of BUILDINGS_PER_BATCH: every building is asked, every prompt fits"
  - "every building of a batch gets its own excerpts"
  - "each batch lists at most EDGES_PER_BUILDING lines per building"
  - "asks up to LABEL_CONCURRENCY batches at once and applies replies in batch order"
  - "the prompt asks for every building and every line listed"
- **Real run** (`claude -p --model haiku`, a copy of the Termpolis repo at C:\demo\termpolis, 60 buildings, 600 edges):

| | buildings with how | with why | with stack | edges with how | with why | prompts | tokens |
|---|---|---|---|---|---|---|---|
| Before (one call per district, 60 s limit) | 10 / 60 | 10 / 60 | 2 | 6 | 6 | n/a | 36,141 |
| After | 60 / 60 | 60 / 60 | 7 | 83 | 81 | 27 | 155,727 |

  After the fix, replies averaged 61.2 s each, with a maximum of 107.4 s. A full labelling pass took about 7 minutes.

### Bug 3: answers show literal markdown

- **Root cause:** `WorldAnswer.tsx` rendered the model's text as plain text, so `- **TerminalPane** ...` showed its stars and dashes.
- **Fix:**
  - A small parser, `src/shared/world/answerMarkdown.ts`, turns a subset of markdown into plain strings that the panel renders as React elements. Nothing is parsed as HTML.
  - The subset is paragraphs, bullet and numbered lists, bold, italic, inline code, and headings (shown as a bold line).
  - The sentence-by-sentence reveal and the evidence chips still work, inside lists too.
- **Tests:**
  - `tests/shared/worldAnswerMarkdown.test.ts` (9 cases, including "HTML is only ever text" and the snake_case edge cases).
  - `tests/renderer/world/WorldAsk.test.tsx`: "a markdown list with bold names shows as a list, never as literal stars (film bug 3)", and "a numbered list keeps its evidence chips".

### Bug 8: a live change waits for labelling

- **Root cause:** the watcher recompile in `worldHost.ts` asked the model before it saved. With labelling on, an edit appeared only after the model replied: in the film, no toast came within 90 s.
- **Fix:**
  - The recompile now labels from the label cache, saves, and pushes `updated` at once.
  - The model is asked outside the project's job queue, both for watcher runs and for the first map's follow-up, so the next change never waits on it.
  - When a late reply lands after a newer world was saved, that newer world is compiled again from the label cache for the same files. The labels merge in and do not undo the newer change.
  - The host waits up to 150 s for one labelling answer, which is past the 120 s call limit.
- **Spec:** one line of `docs/superpowers/specs/2026-11-15-world-view-design.md` (§5.7) now says that the structural update saves and draws at once and the labels follow asynchronously.
- **Tests** (`tests/electron/worldHost.test.ts`):
  - "a watcher recompile saves and posts updated before the model answers; the labels follow (film bug 8)"
  - "a change while the model answers still saves at once; the late labels merge into the newer world"
  - "late labels for a world deleted meanwhile are dropped"
  - "labelling turned off while the cache-only pass runs asks no model afterwards"

### Bug 6: explode undone by a reload, and the first double-click misses

- **Root cause 1:** on every reload, `load()` in `createWorldViewer.ts` cleared the exploded building, the selection and the card, and reset the camera. A labelling update therefore closed an explode seconds after it opened.
- **Root cause 2:** `WorldView` re-opened the card itself, which flew the camera back.
- **Root cause 3 (the double-click miss):**
  - The first click selects a building, and the camera flies off at once.
  - The second click and the `dblclick` then picked bare ground, and the second click even deselected the building.
  - A card opened under the pointer could also take the second click.
- **Fix:**
  - A newer world of the same project keeps the camera, the exploded building, and the selection and its card (drawn again from the newer world), while those parts still exist. Another project still starts from the overview.
  - The second click and the double-click act on what the first click picked, when they land on the same spot.
  - A card that the first click opened lets clicks through for 500 ms.
- **Tests:**
  - `createWorldViewer.test.ts`:
    - "the first double-click on a building not yet selected opens it, though the camera flies off under the pointer (film bug 6)"
    - "a newer world of the same project keeps the open building, the selection, its card and the camera (film bug 6)"
    - the cases for a dropped part and for another project
  - `WorldView.test.tsx`: "a newer world of the same project loads over the one shown and opens nothing itself".
  - `WorldParts.test.tsx`: "lets clicks through for a double-click time after it opens".
  - E2E: see below.

### Bug 9: the change toast is hidden behind the Ask bar

- **Root cause:**
  - `.lw-toast` was fixed 16 px off the bottom edge, under the Ask bar.
  - Its z-index of 2 let building names draw over it, because names are numbered up from zero in the same stacking layer.
- **Fix** (`changeToast.ts`, `createWorldViewer.ts`):
  - The toast follows the Ask bar's strip and the legend's strip. It sits just above the Ask bar and is centred in the width the legend leaves free, in 3D and in 2D.
  - Its z-index is now above the label layer.
- **Tests:**
  - `changeToast.test.ts`: "sits above the ask bar and centred in what the legend leaves free, before and after it first shows (film bug 9)".
  - `createWorldViewer.test.ts`: "the change toast follows the ask bar and the legend strips, in 3D and in 2D (film bug 9)".
  - E2E with `elementFromPoint` at 1920x1080 and at 900x600: see below.

### Bug 1: no technology chips

- **Root cause:**
  - A building kept a stack entry only when the model's word was an exact glossary key.
  - The builtin glossary held only boundary words.
  - Result: a mapped repo never got a chip (0 of 60 buildings on Termpolis), with labelling off or on.
- **Fix:**
  - New file `src/main/world/techStack.ts`. The compiler reads each building's languages from its file extensions, and its technologies from the packages its files import.
  - It adds the model's stack, matched to glossary keys whatever their case or spelling, and defines every technology a chip can show.
  - `STAGE_CACHE_VERSION` moves to 3, because each file's scan now records its packages.
- **Tests:**
  - `tests/electron/worldTechStack.test.ts` (5 cases).
  - `worldCompile.test.ts`: "a mapped repo gets technology chips from its code, labelling or not, and the model's stack in any case (film bug 1)".
- **Real repo:** 56 of 60 Termpolis buildings now show chips:

| Chip | Buildings |
|---|---|
| TypeScript | 55 |
| Node.js | 27 |
| React | 17 |
| Electron | 11 |
| Zustand | 5 |
| Vitest | 4 |
| Monaco | 2 |
| xterm.js | 2 |
| Three.js | 1 |
| WebSocket | 1 |
| JavaScript | 1 |

### Bug 10: Home says "No worlds yet" right after mapping

- **Root cause:** the pane maps the active terminal's project by itself, but only Home's "Map this project" registered a world on the recent list. Home therefore showed no worlds right after a world had been mapped.
- **Fix** (`WorldView.tsx`):
  - Once the terminal's project is mapped, the pane registers it with main (`worldMapProject`) and reloads the list.
  - A folder that main refuses stays off the list, with no error shown.
  - A world opened from the list is already registered and is left alone.
- **Tests** (`WorldView.test.tsx`):
  - "a project mapped from the terminal joins the recent worlds at once (film bug 10)"
  - a negative-cases test

### Bug 4: legend cargo labels cut mid-word

- **Root cause:** `MAX_CARGO` = 40 was applied as a plain slice in `label.ts`.
- **Fix:**
  - `capWords` cuts at the last word boundary that leaves room for an ellipsis, and drops trailing punctuation.
  - A single word longer than the limit is cut at the limit.
  - The labelling cache keeps the model's raw reply, so worlds labelled before the fix heal on their next compile.
  - Other capped labels (names, subtitles) were not changed.
- **Test** (`worldLabel.test.ts`): "a long cargo is cut at a word boundary with an ellipsis, never mid-word (film bug 4)". The caps test was updated too.

### Bug 5: a double-click on the canvas selects page text

- **Root cause:** the second press of a double-click selected the nearest page text (the legend's heading).
- **Fix** (`createWorldViewer.ts`):
  - In the 3D view only, a `mousedown` with `detail > 1` has its default prevented, on the canvas and on the labels drawn over it.
  - A first press, cards, answers and the 2D list keep selecting text as before.
- **Test** (`createWorldViewer.test.ts`): "a double-click on the 3D view, or on a name drawn over it, never selects page text; a first press and the 2D list keep the default (film bug 5)".
- **E2E:** `getSelection()` is empty after the double-click (see below).

### Bug 7: district subtitles overlap

- **Root cause:**
  - `placeLabels` treated a district name and its subtitle as one box.
  - A long model-written subtitle (for example "Electron app tests that drive the usage-limit chooser and t…") made that box wide: either it crowded out a neighbour's name, or, where kept, the neighbour drew over it.
  - The district pin clamp kept names above the Ask bar but not left of the legend, so long names were cut under it.
- **Fix:**
  - `viewMath.ts`:
    - A `LabelCandidate` may carry a `compact` form (the name alone).
    - `placeLabels` places such labels in compact form first, so every name of a tier gets its room before any subtitle.
    - Before the next tier is placed, each label grows to its whole form, in order, only where the whole box is clear of every kept label. The keeping gap applies if the label showed whole last frame, so labels do not flicker. Otherwise the label stays compact (`compact.now`).
  - `threeRenderer.ts`:
    - `measure()` also records a district's size with its subtitle hidden.
    - The animate loop hides the subtitle of a compact district.
    - The pin clamp and `keepIn` stop at the legend's strip (`beside = area.right`).
- **Spec:** not changed. The spec only names a district's name and subtitle; it says nothing about label layout.
- **Tests:**
  - `viewMath.test.ts`: "a label with a compact form (a district name without its subtitle) gets its room as a name first, then grows whole only where that is clear (film bug 7)". It covers hysteresis both ways, two districts, keepIn, a dropped name, and growing before a later tier.
  - `threeRenderer.labels.test.ts`:
    - "neighbouring district names always both show; a subtitle shows only where it overlaps no name or subtitle, the earlier first (film bug 7)"
    - "a district name with no subtitle has no compact form, and a hidden subtitle is measured whole again"
    - "district names stay left of the legend"
  - Both renderer tests failed with the fix stashed.

## E2E assertions added (e2e/world-visual.spec.ts)

- "the first double-click on a building explodes it floor by floor, and selects no page text":
  - The card workaround is removed: the first double-click goes to a building with nothing selected or open.
  - The test asserts that the building explodes and that `getSelection().toString() === ''`.
- "an exploded building stays exploded through a live change, and the change toast is in plain view at 1920x1080 and in a small window":
  - At 1920x1080 and at 900x600, the test edits a fixture file. The watcher recompiles, and the pane loads the newer world over the old one.
  - The moment the toast shows, it is hit-tested with `elementFromPoint` at its centre and near its four edges, while it briefly takes pointer events. Each point must hit the toast.
  - The toast must lie inside the canvas host and must not intersect the Ask bar or the legend.
  - The exploded building must still be exploded after the reload.
  - Screenshots: `test-results/world-visual/live-change-toast-*.png`.

### E2E results

All runs were local, on Windows, on one prebuilt `out/` with `TERMPOLIS_E2E_PREBUILT=1`, `--workers=1` and `--retries=0`.

The build used a temporary Tailwind 3 stand-in, which was reverted afterwards. `@tailwindcss/postcss` is missing from the local node_modules, and the repo's rule is never to npm install. So this build is not the styled evidence; CI is.

**world-engine:** 8/8 passed.

**world-view:** 9/9 passed on the second run.
- The first run failed test 5 ("typing stays quick while a project compiles": the compiles were still running after 60 s of typing). The same failure on this loaded laptop is recorded in fix-t3-report.md.
- The run also failed whatever came after it, because the tests run in one session.

**world-visual:**
- The new live-change test first failed: no toast within 90 s.
  - Cause: main watches a folder only after it has indexed its code. The terminal's index of the motion folder was queued behind the Termpolis repository's, which test 3 maps, so no watcher saw the change.
  - Fix (9d9d1d99): the test now asks for the index and waits for it.
  - With that fix, the test passed in the full run and in a targeted run.
- Full run after 9d9d1d99: 12 passed, 1 failed and 1 did not run (14.6 min).
  - The failure was test 3 ("this repository (Termpolis) keeps its labels apart and its clicks true"), which timed out at 420 s on the whole Termpolis repository.
  - Run alone, test 3 passed in 2.9 min. None of my commits change its code path.
- Screenshots `live-change-toast-1920x1080.png` and `live-change-toast-900x600.png` show the "+1 part" toast:
  - above the suggestion chips and the Ask bar
  - clear of the card and the legend
  - with names drawn under it, not over it

## Checks

- **TypeScript:** `tsc --noEmit` reports 0 errors on tsconfig.node.json (`--composite false`), tsconfig.web.json and tsconfig.test.json.
- **ESLint:** the repo's script (`eslint . --ext ts,tsx --report-unused-disable-directives --quiet`) reports 0 errors.
- **Full vitest with coverage:** 1036 files and 28,571 tests passed, with 4 failures in 2 files.

| Repo-wide coverage | Result | Gate |
|---|---|---|
| Statements | 99.25 | 96 |
| Branches | 98.50 | 95 |
| Functions | 98.95 | 96 |
| Lines | 99.64 | 97 |

- **The 4 failures:**
  - `mainDisconnectAgentsExit` is a known flake and passes alone (6/6).
  - `accountsChooserE2eMock` (gitbash PTY account switch) passes alone (35/35). The failures came from load during the full run, and none of my 13 commits touch the accounts code or its tests.
- **Lumopolis coverage:** all 84 files under `world/` and `World/`, plus `answerMarkdown.ts` and `techStack.ts`, are at 100%, from lcov.info:
  - lines 7957/7957
  - branches 5859/5859
  - functions 2009/2009
  - There are no exclusions and no ignore comments.

## Concerns

- **Labelling cost (bug 2):** describing every building takes about 4x the tokens (36k to 156k on Termpolis) and about 7 minutes with haiku, in 27 prompts.
  - Bug 8 makes this wait invisible to live changes, but the labels themselves arrive late.
  - BUILDINGS_PER_BATCH and LABEL_CONCURRENCY can be tuned.
- **load() on the same project (bug 6):** it still cancels a playing tour and clears fog when a newer world arrives. Explode, the selection, the card and the camera are kept.
- **Card click-through (bug 6):** for 500 ms after the first click opens a card, clicks pass through that card. A fast deliberate click on a card that has just opened lands on the scene behind it.
- **Narrow panes (bugs 7 and 9):** when the view is narrower than 3x the legend's reserve, the right inset is 0. There, the toast and district names can sit under an open legend. This is existing behaviour.
- **Stage cache (bug 1):** STAGE_CACHE_VERSION 3 forces one full re-read of every mapped project after the update.
- **SQLite chip (bug 1):** Termpolis shows no SQLite chip because no code in the repo imports it. Chips come from imports and from the model's stack only.
- **Local e2e build:** it ran on the Tailwind 3 stand-in, so CI is the styled evidence.
  - world-visual test 3 and world-view test 5 are slow on this laptop and failed once each on timing in full runs. Both passed alone or on a re-run.
- **No e2e for long subtitles (bug 7):** there is no e2e for the subtitle overlap with long model-written subtitles, because labelling is off in e2e. Unit tests in viewMath and threeRenderer.labels cover it.

## Fix wave (2026-11-18)

This section answers film-bugs-review.md. Every fix started from a failing test.

### Commits

| Commit | Fix |
|---|---|
| 1c116223 | I1 + M3 + M4: one labelling run per project at a time; triggers during a run coalesce into one more; labelling turned off mid-run saves nothing |
| 4ae3ae98 | I2: label prompts are capped again, an edge's identifier list is bounded, oversize batches split down to one building |
| 6234c18a | I3: a Re-layout closes the exploded building and flies to the kept selection's new spot, or to the overview |
| d3e331da | M5: type-only imports and a renderer's Node polyfills give no technology chips |
| 133e2cd9 | M2: a numbered list marker opens its item while the answer reveals, and an indented continuation line keeps its indent |
| a375c9e9 | M1: only a card a map click opened lets clicks through for 500 ms |
| 15719314 | M6: the spec covers every compile and states one labelling run per project at a time |

### Important findings

- **I1, labelling runs (worldHost.ts).**
  - Each project keeps one `LabelRun`. A trigger while a run is going does not start a second run. It marks the run `again` and unions the changed files, where null means a full pass.
  - When the run ends, it reruns once from the stored document, `compiledFrom` and stages. That rerun asks the model only for what the label cache still lacks.
  - The model compile runs outside the host's serial queue. The save step runs inside it:
    - Labelling now off: nothing is saved (M3).
    - Same generation: the result is saved.
    - A newer world meanwhile: the late labels merge by recompiling that world from the cache only.
  - Gaps that the merge leaves are covered by the coalesced rerun (M4).
  - Tests:
    - two overlapping triggers give one model run plus one rerun, never two in parallel;
    - labelling switched off mid-run gives no save and no `updated`;
    - a change during an answer gives a merge, then a rerun limited to the changed file.
- **I2, prompt cap (labelPrompt.ts, label.ts).**
  - An edge lists at most 8 identifiers (`MAX_LISTED_VIA`), followed by "(+N more)".
  - Prompt size is measured as `promptCommandChars`: the length plus one for every `"` and `\`. Both double when quoted on a Windows command line, which matters for codex and gemini.
  - A prompt still over `MAX_PROMPT_CHARS` after excerpts are dropped is split in halves, recursively, down to one building. Each edge goes with its from building, or with its to building when the from building is outside the batch.
  - A single building over the cap is never sent. It keeps its code labels, the model is not called, and the next pass sends nothing for it either. This differs from the review's wording: it keeps code labels instead of recording a "too large" miss. The effect is the same, in that the same oversize prompt is never re-sent.
  - Tests:
    - an edge with 500 identifiers stays bounded;
    - a batch splits in halves, including an edge from a building outside the batch;
    - a single heavy building is never sent, now or on the next pass.
- **I3, the camera after a Re-layout (createWorldViewer.ts).**
  - `moved(prev, next)` is true when any position both documents share has changed.
  - A newer world of the same project whose parts moved clears the exploded building, then frames the kept selection at its new spot (or the overview when nothing is selected).
  - A label or watcher update that moves nothing keeps the camera, as the bug 6 fix intends.
  - Two tests: a Re-layout with and without a selection.

### Minor findings

- **M1:** fixed.
  - The viewer's `renderCard(html, fromClick)` is true only from a click or double-click on the map.
  - WorldView passes it to WorldCard as `clickThrough`, and a closed card forgets it.
  - Cards opened from the tree, an answer step, the legend or a bookmark take clicks at once.
- **M2:** fixed. A line-start `1.` carries into the next sentence. The indent is kept after a single line break.
- **M3:** fixed with I1.
- **M4:** fixed with I1.
- **M5:** fixed for `import type`, `export type … from`, braced imports that are all `type`, and Node built-ins in renderer buildings (`detectStack(…, { browser })`). `STAGE_CACHE_VERSION` is now 4.
  - Declined: `require('react')` inside string literals and test fixtures. A regex cannot tell code from strings without a parser, and fixtures are rarely building members.
- **M6:** fixed. The spec's compiler-stage item 7 now covers the first map, Re-layout and watcher updates. It states one labelling run per project at a time, the coalesced rerun, and that turning labelling off stops a run from saving.
- **M7:** covered by the new tests listed under I1 to I3.

### Tests

- **Targeted runs:** each fix ran at 100% coverage of the files it touched. tsc (node, web and test, with `--composite false`) and eslint are clean.
- **Full coverage run:** 28,196 passed and 7 failed in 4 files. 8 test files failed to start their worker.
  - All of these are load failures on this laptop. They pass when run alone:
    - accountsChooserE2eMock: 35/35
    - agentIntegrationManager.robustness: 71/71
    - consoleListHelper: 14/14
    - mainDisconnectAgentsExit: 6/6
    - the 8 files whose workers did not start: 383/383
  - None of these files is touched by the fix wave.
  - Repo-wide coverage: statements 98.92, branches 98.13, functions 98.42, lines 99.35. The gates are 96, 95, 96 and 97.
  - The run printed World `**` threshold errors. They came only from the files whose workers did not start: WorldHome.test.tsx, which covers CloneDialog, DesignStart, BuildItDialog and WorldSwitcher, and WorldViewAsk.test.tsx.
- **Lumopolis coverage:** a world-scoped coverage run of 84 test files gave 2,108 passed. All 90 Lumopolis files are at 100%:
  - lines 8210/8210
  - branches 6012/6012
  - functions 2076/2076
  - There are no exclusions.
- **e2e:** not run locally, as asked, because the video agent was filming. CI runs it.

### Concerns

- **Labelling across projects:** there is no host-wide limit on runs across different projects. Each project runs at most one at a time, but two mapped projects can label at once. This was not added, because the review asked only for one run per project.
- **Oversize buildings:** a building too large for one prompt keeps its code labels and is never described by the model. No "too large" note is shown to the user.
- **M5 string-literal imports:** declined (see above).
- **Stage cache:** STAGE_CACHE_VERSION 4 forces one more full re-read of every mapped project after the update.

## Round 2 (2026-11-18)

This section answers film-bugs-rereview.md. Every fix started from a failing test.

### Commits

| Commit | Fix |
|---|---|
| 6e668de4 | N1: a labelling rerun that fails to start is logged and frees the project |
| dd55bfa7 | N2 + N3: a type alias never hides the import after it, and huge files are read in linear time |
| c65100bc | N4: a Re-layout is told by the layout's round, not by moved positions |
| 2cf428a7 | The N3 timing test takes the best of three runs |
| e0d23b25 | An unclosed import brace scans only to the next brace |

### Findings

- **N1 (worldHost.ts).** The rerun loop now runs as `loop().catch(log).finally(() => labelRuns.delete(key))`.
  - A throw anywhere in the loop is logged as `[world host] labelling rerun failed:`. Examples: `store.load` or `stagesOf` rejecting during the rerun setup.
  - The project's run entry is always cleared, so the next trigger starts afresh.
  - Test: `store.load` rejects when the rerun starts. The error is logged, no model is asked, and a later change asks the model again and saves.
- **N2 and N3 (techStack.ts).**
  - `TYPE_ONLY` now spells out what may stand between `type` and `from`: a braced list, a name, or `* as name`.
    - So `export type A = number` can no longer reach into the next statement.
    - A multi-line `import type { … } from 'x'` is still types only.
  - Every scan is bounded: braced lists up to 2,000 characters, specifiers up to 300 characters on one line. `BRACED` got the same bounds, because `import {` lines with no closing brace were quadratic too.
  - Tests:
    - an alias followed by `export { x } from 'electron'` keeps Electron, and a multi-line type import still gives no chip;
    - 20,000 lines each of `export type A = number`, `export type {`, `import {` and `import type A` each finish under 200 ms. They take about 50 ms here, against 4.2 s before the fix.
  - STAGE_CACHE_VERSION is now 5, because package lists cached under version 4 could still be missing a chip.
- **N4 (layout.ts, worldHost.ts, createWorldViewer.ts, types.ts, validate.ts).** The review's reading was right.
  - A label-only recompile keeps every building, so no district radius changes and positions are stable.
  - A watched change that removes buildings shrinks the district radius, and `layoutWorld` re-places that district's outer buildings. `moved()` then read this as a Re-layout.
  - Fix: `WorldDoc.layout.round` (optional) counts the Re-layouts the person asked for.
    - worldHost's Re-layout hands compile `round + 1`.
    - `layoutWorld` carries the round on every other compile.
    - The viewer treats a changed round, not moved positions, as a Re-layout.
    - The validator accepts only a whole number of zero or more.
  - Why the round lives in the world itself: a flag kept in WorldView would race the host's `updated` push, which can reach the pane before the Re-layout reply.
  - Tests:
    - a watched change that shifts every part keeps the open building and the camera;
    - a repeated round keeps the camera, and a new round flies;
    - the host hands compile round 1, then round 2, and a plain compile in between carries round 1;
    - `layoutWorld` carries the round;
    - the validator accepts and rejects round values correctly.
- **Follow-up (e0d23b25).** CI under coverage still measured 230 to 290 ms for 20,000 unclosed `import {` lines, because each one scanned 2,000 characters ahead. No import list holds a brace, so the scan now stops at the next brace (75 ms to 6 ms here).
- **Follow-up (2cf428a7).** The N3 timing test failed once in the parallel world-scoped coverage run, on a machine under load. It passes alone. It now times the best of three runs against the same 200 ms bound. A single stall can't fail it, and the quadratic version, at seconds per run, still would.

### Tests
- Every new test was written first and failed for the right reason before its fix.
- Targeted runs with coverage on each touched file: 100% lines, branches and functions.
- World-scoped coverage run (84 test files):
  - all 90 Lumopolis source files are at 100% on all four metrics (lines 8210/8210, branches 6022/6022, functions 2077/2077);
  - 2112 passed, 2 failed under load, and both pass alone. The failures were the N3 timing test (fixed above) and `mainIpcMemory` "world settings loaded at startup", which predates this round and depends on startup ordering.
- tsc (node and web) and eslint are clean.
- No local Playwright or e2e (the video agent is filming).

### CI
- 6e668de4 and dd55bfa7: red on the N3 timing test, fixed by 2cf428a7 and e0d23b25.
- c65100bc: red on a timing test outside Lumopolis (headroomReminders "is no slower than the rebuilding splitter").
- 2cf428a7 and e0d23b25: green.

### Concerns
- The N3 test is still a wall-clock test. The best of three runs makes it robust, but a very slow runner could in theory still trip it.
- STAGE_CACHE_VERSION 5 means one more full re-read of every mapped project.
- A design world's designPatch rebuilds its layout without `round`. This is harmless today because only code worlds get Re-layouts, but a future Re-layout for design worlds must carry it.
- Still open from the fix wave: there is no host-wide labelling limit across projects, an oversize building keeps its code labels with no note shown, and the M5 string-literal point was declined.

## Round 3 (2026-11-18)

This section answers the re-shoot filmed on 9d9d1d99 (Lumopolis footage v2, Reshoot report). Every fix started from a failing unit test.

### Commits

| Commit | Fix |
|---|---|
| 77463e33 | A. A planned part on no district stays drawn from far away, so a build folder's wireframes show before their code exists |
| 97db3f44 | A follow-up: the districts-tier loop uses `continue`, because V8 gave the one-line `for … if` a negative branch count and CI's engine gate read 99.94% |
| 7caed5c6 | B. A grouped citation like `[E20, E21]` or `[E3–E5]` splits into one chip per label |
| 8d4efcd6 | C. An answer gives a sequence as a short numbered list with part names in bold, and the voice reads it without the marks |
| d8d88b12 | D. A saved file reaches the live world in about 1.5 s, down from 4 |
| 13f58c46 | E1. A labelling batch whose call failed is asked once more in the same pass |
| c0b23bcd | E2. A line no model described says what the code shows, never a bare "Not described yet" |

### Findings

- **A (planned parts in a linked build world).** A planned building on no district was hidden from far away (the districts tier), which is where a whole-project view opens, so a linked build folder showed no wireframes before its code existed. Such a part now stays drawn from far away.
  - When the code lands, the built part rises at the position `layoutWorld` gives it, not at its wireframe's spot.
- **B (grouped citations).** `splitGroups` (answerProtocol.ts) turns a bracket of several markers into one `[E<n>]` per label before parsing.
  - It handles comma lists, ranges with `-`, `–` or `—`, and the same for step markers (`[A1, A2]`).
  - A mixed (`[E1, A2]`), reversed or over-long range (12 labels or more) is left as written.
- **C (formatted answers).** The protocol now asks for a short numbered list when the answer is a sequence, with each part's name in bold the first time it is named, and still no headings, tables or code blocks.
  - The panel renders the list and the bold. A numbered marker at a line start no longer ends a sentence, so the reveal keeps each item whole.
  - `spokenText` drops the marks, so the voice reads plain sentences.
  - Rationale: the re-shoot's answers were walls of text for "what happens when…" questions. A list is the one structure that reads well both on screen and aloud.
  - The 150-word budget test is now inclusive (`<=`).
- **D (live-change toast latency).** Measured locally, in ms after the save:

  | Stage | Before | After |
  |---|---|---|
  | Watcher window | about 2,000 | about 500 |
  | Re-index | about 40 | about 40 |
  | git head and status | 380 to 900, one after the other | 380 to 900, at once |
  | Host debounce | about 1,000 | about 110 |
  | Compile, post, get and toast | about 330 | about 330 |
  | **Toast** | **about 4.1 s locally, 4.8 s in the re-shoot** | **1.4 to 1.9 s** |

  - The watcher re-indexes 500 ms after a quiet change (`CODE_WATCH_MS`), but starts stay at least 2 s apart (`CODE_WATCH_GAP_MS`, the run gate's new `minGapMs`). A busy stream is paced exactly as before.
  - The world host waits 100 ms (`WATCH_RECOMPILE_MS`), and worldClient asks for the snapshot, head and plan at once.
- **E1 (labelling coverage: buildings).** The re-shoot's pass described 54 of 60 buildings. The six missing ones were in two batches of three:
  - receiptStore, mnemeReflex and compile, in src/main;
  - cliFlagProbe.test, headlessExec.test and mainAgentIntegrationIpc.test.

  That pattern fits two batches whose call failed, and before this fix a failed batch was never asked again in the same pass. There is no log to prove it.
  - The fix: a batch is retried once, straight away, when its call timed out, threw, returned nothing or returned no JSON.
  - A split batch retries only its failed half, because the half that worked is in the cache.
  - An answer that parsed but described nothing is the model's answer, so it is not asked again.
  - Both calls' tokens count.
- **E2 (labelling coverage: lines).** Describing only 90 of 600 lines is by design: a pass describes `EDGES_PER_BUILDING` (4) lines per building.
  - An undescribed line's card already listed its identifiers under "What it carries". But "How it travels" and "Why" both said a bare "Not described yet."
  - Now "How it travels" states what the code shows, for example "From the code: Renderer reaches Main this way: it uses 2 message channels and reads 1 setting." A line of imports alone says so, and a line with a model's name but no description names its technology.
  - "Why" says "Nothing in the code records why yet."
  - The HTML card and the agent's text card share the sentence (`cardFacts.edgeFromCode`).

### Tests

- Every new test was written first and failed for the right reason.
- Targeted coverage on every touched file is 100% for lines, branches and functions.
  - The local check now also flags V8's negative branch counts, the cause of the 77463e33 CI failure.
- World and shared suites (tests/electron/world*, tests/renderer/world, tests/shared): 1804 passed, 1 skipped.
- tsc (node and web) and eslint are clean.
- Changed call counts in existing tests: two worldCompile tests used `null` replies to mean "nothing described". They now use `{}`, because a `null` reply is retried.
- D was measured in a local e2e run of lumopolis-sources.spec.ts with temporary timing logs, which were removed afterwards.

### CI

- 77463e33, 7caed5c6 and 8d4efcd6: red on the engine branch gate (threeRenderer, 99.94%), fixed by 97db3f44.
- Later runs: see the final report.

### Concerns

- E1's cause is inferred from the pattern (two batches of three), not proven by a log.
- D: on Windows, git status takes 380 to 900 ms, so the toast sometimes lands at about 1.9 s.
- A: a part that gets built rises at its layout position, not at its wireframe's spot.
- B: ranges cover at most 12 labels.
- C: the budget test is now inclusive.
- Still open from earlier rounds: there is no host-wide labelling limit across projects, an oversize building keeps its code labels with no note shown, and a design world's layout carries no `round`.

## Round 4 (2026-11-18)

This section answers the spec check on §5.12 item 3: planned buildings "rise and turn solid when matched (plan versus built, 5.4)". Before this round a built part matched to a planned one appeared at its own layout spot while its wireframe had stood elsewhere. The fix started from a failing unit test.

### Commits

| Commit | Fix |
|---|---|
| fe2d802a | A part built from the linked design rises where its wireframe stood, and keeps that spot |

### Findings

- `overlayPlan` (src/main/world/planOverlay.ts) now runs `holdPlannedSpots` on the new positions before the plan is laid over them.
  - It reads the previous world's linked plan: which planned part each wireframe stood for (`reconcile.missing`), where it stood, and what was matched before (`reconcile.matched`).
  - A building that is new in this compile and matches a planned part takes that wireframe's position, so the wireframe is replaced in place and no stray one is left.
  - On later compiles a matched building keeps its spot while it stays in the same district, also when its id changes with its files (an added test file moves `src-payments` to `src-payments-2`, say).
  - A building that already stood when it matched (a renamed planned part that matches an existing building) keeps its own spot.
  - A matched building that moves to another district takes the new district's layout spot.
  - Re-layout passes empty previous positions, so matched parts are laid out like any other. That is by design: Re-layout asks for a fresh layout.
  - Unmatched new parts keep the normal layout.
- The e2e probe gains `position(id)`. lumopolis-sources.spec.ts (the build test) records the Payments wireframe's spot before the code is written, then checks that the built, outlined Payments stands within one footprint (3 units) of it, before and after its id changes.

### Tests

- New unit tests in tests/electron/worldPlanOverlay.test.ts: the wireframe's place is taken (also a ring wireframe outside every district); kept on recompile; kept through an id change; a by-id match while the old building still stands keeps its own spot; a district move takes the new spot; Re-layout lays out normally; a match to an existing building keeps that building's spot; an unlinked previous world carries no spots.
- WorldView probe tests for `position()`, including before the world arrives.
- Targeted coverage on planOverlay.ts and WorldView.tsx is 100% on all four metrics, with no negative V8 counts.
- Local e2e lumopolis-sources.spec.ts: 5 of 5 passed.
- tsc (node and web) and eslint are clean.

### CI

- fe2d802a: green: every workflow passed (Tests run 44433204400, all jobs success, including the Windows unit coverage gate).

### Concerns

- Re-layout re-places matched parts like any other part. That follows from "Re-layout" meaning a fresh layout, but it is a choice.
- A matched part keeps its wireframe's spot only while it stays in the same district.

## Round 5 (2026-11-18)

This section answers the independent review of 6e668de4..c0b23bcd (rounds2-3-review.md). Every fix started from a failing unit test.

### Commits

| Commit | Fix |
|---|---|
| acd722be | I1. A labelling batch that timed out is not asked again, and a call that reached no model costs no tokens |
| 90df2fa1 | M1, M2. A long type-only import list and a bare `export type * from` stay types only |
| d2ab4d07 | M3. A design change keeps the layout round, and a world with no round keeps the view |
| 2e45f3ca | M4. A grouped citation is split in the answer's prose only, and the prompt asks for one marker per bracket |
| e8eb1252 | M5. A planned part on no district shows its name from far away |
| 817b13bd | M7. A spoken answer pauses after a title line and skips an empty list item |
| cbfd3ba2 | M8. An undescribed line no longer claims what the code records, and a planned one claims no code |

### Findings

- **I1 (label retry).** `labelBatch` (src/main/world/label.ts) now times each call with an injectable clock (`LabelDeps.now`, passed in by worldHost).
  - It uses an elapsed-time check rather than a marker from `askMain`, because main's headless limit (`LABEL_CALL_TIMEOUT_MS`, 120 s) returns null before `askMain`'s own 150 s timer. A marker from `askMain` would miss the usual case.
  - A call that brought nothing back after `LABEL_SLOW_FAIL_MS` (30 s) or more counts as timed out. It is not retried, and its prompt tokens count, because a model ran.
  - A call that brought nothing back sooner (no agent, consent off, a quota, a throw) reached no model. It is retried once and costs 0 tokens.
  - A reply that came back but was not the JSON asked for is retried however long it took, because the model did answer.
  - In a split batch, a half that timed out stops the retry for the whole batch.
  - Each retry logs one line, `[world label] batch retried: <district>`, so the next run shows whether retries happen.
- **M1.** The brace cap in a type-only import is now 20,000 characters (`TYPE_ONLY` and `BRACED` in techStack.ts). The test uses a 300-name import of more than 3,000 characters.
- **M2.** `export type * from 'x'` and `export type * as X from 'x'` are recognised as type-only (`\*(?:\s+as\s+[\w$]+)?`).
- **M3.** `applyDesignPatch` rebuilt the layout without its round, so the viewer read round 0 against the stored round and treated a design change as a Re-layout: it closed the open building and moved the camera.
  - The layout now keeps its round (`{ ...work.layout, positions: keep }`).
  - In the viewer, a world with no round is "not known to be a Re-layout", so the view stays (`relaidSince`).
  - The other places that rebuild a layout already carry the round: `layoutWorld`, overlayPlan, and the host's Re-layout, which adds 1.
- **M4.** `splitGroups` runs on the prose after the world-actions block is cut out, so a tour caption like "see [E3-E5]" inside the block's JSON is left alone.
  - The protocol's citation line now ends "…using the labels in the WORLD DATA, one marker per bracket."
- **M5.** `buildingNamesShown` follows each part's own tier (`ownTier`). From far away, a wireframe on no district, which is drawn there, now gets its name label, while parts inside districts still show only their district's name.
  - The parts whose names may show are ranked among themselves for the name budget, so two ring wireframes are not pushed past the budget by the hidden in-district parts.
  - Nearer in, every part may show its name, so the ranking is the same as before.
- **M6 (no code change).** Live recompiles can now run about every 2 s while files change, against about 3.5 s before round 3 D. Each recompile whose changed building misses the label cache asks the model about that building (`labelLater`).
  - During active editing, per-file labelling cost rises in proportion, up to about 1.75 times as many labelling calls per minute of continuous saving.
  - It is bounded: one labelling run per project at a time, and runs are coalesced. The trade is the faster live toast.
- **M7.** A heading, or a line of bold alone ("**Steps**"), ends in a pause in `spokenText`. A list item with no words (only an evidence marker) is not read. Its number is skipped, so the read numbers match the list on screen.
- **M8.** An undescribed line's "Why" now reads "Not described yet; the code alone does not say why."
  - "From the code: …" under "How it travels" is limited to built lines (`doc.edges`). A planned line from a proposal says "Not described yet." there.
  - The HTML card and the agent's text card share both sentences (`cardFacts`).

### Tests

- New and changed tests:
  - worldLabel: a quick null or throw is retried at 0 tokens, with one warn line per retry; a timed-out call is not retried and its prompt counts; slow prose is still retried; a split batch with a timed-out half gets no retry. The old "retry is once" test now uses a prose reply. The token test for a failed call now uses the clock.
  - worldTechStack: the 3,000-character type import and both `export type *` forms.
  - worldDesignPatch: the round is kept, and a doc with no round gets none.
  - createWorldViewer: a world with no round after a round 2 world keeps the camera.
  - worldAnswerProtocol: the prompt words; a grouped citation inside the block's caption is left alone.
  - threeRenderer.labels: two ring wireframes show their names at the districts tier, and the in-district part does not.
  - batching: the new `buildingNamesShown` signature.
  - worldAnswerMarkdown: title pauses and empty items. The heading case in the round 3 test now expects the pause.
  - worldCardText: the new wording, and a planned line with no description.
- Targeted coverage on every touched file is 100% on lines, branches, functions and statements, with no negative V8 counts.
- World and shared suites (tests/electron/world*, tests/shared/world*, tests/renderer/world): 1754 passed, 1 skipped.
- tsc (node and web) and eslint are clean.

### CI

- cbfd3ba2 (all seven commits pushed together after Round 4 CI was green): Tests run 44436903559.
  - Attempt 1 failed on one test outside Lumopolis: tests/electron/headroomReminders.test.ts, a wall-clock speed comparison. The visitor/rebuild ratio was 1.005 to 1.04 against a limit of 1.0, and the test failed all three retries.
  - This push touches no headroom file. Every world file was at 100% in that run's coverage table.
  - Attempt 2 (only the failed job re-run): green, all 17 jobs passed.
- Local e2e on the built app: lumopolis-sources 5 of 5; world-ask, world-engine and world-view 23 passed, 1 skipped.

### Concerns

- I1: the 30 s threshold is a heuristic. A reply that fails fast but only after 30 s would not be retried. Labelling calls take 30 to 60 s when they work, and the quick failures (no agent, consent, quota) come back in milliseconds, so the line falls between the two.
- M5: from far away the name budget counts only the ring wireframes. A build world with very many planned parts on the ring shows the usual square-root number of them by importance.
- M7: an empty numbered item's number is skipped when read aloud ("1. … 3. …"), so it matches the screen.
- headroomReminders' speed test is flaky on the Windows runner (outside Lumopolis), and needed a re-run.
- Still open: there is no host-wide labelling limit across projects, an oversize building keeps its code labels with no note, and `edgeFromCode` still ignores `twoWay` (the review mentions it; it was not asked for).

## Round 6 (2026-11-18): fixes from the rounds 4-5 re-review

Commits on main: c0185fe2 (M5), 2d6f632b (M1, M2, M4), d8cfc3d5 (I1, I2, M3).

- **I1 (wireframe spot off the slab).** `holdPlannedSpots` takes a wireframe's or held spot only when it is within
  `districtRadius(n) + MOVED_TOLERANCE` of the building's district centre, the same keep test `layoutWorld` uses.
  Otherwise the layout's spot stands. A ring wireframe, or one in another district, no longer pulls a building off
  its slab, and a stale held spot off the slab is dropped. Tests: ring wireframe (Cron), wireframe in another
  district, stale held spot, building whose district has no place.
- **I2 (stacking).** The spot is also checked against every sibling's current position with the layout's `clear`
  rule (MIN_SIBLING_GAP 6, now exported from layout.ts). On a clash the layout's spot stands. Planned parts placed
  afterwards already avoid taken spots. Tests: a new sibling on the wireframe's spot, and a new sibling on the held
  spot one compile later; both assert no two buildings of a district within 6.
- **M3 (re-linked design).** Only the previous proposal whose id equals the current `plan.projectKey` lends spots.
  Test: a previous proposal from another design holds nothing.
- **M1 (wall clock).** The label call clock defaults to `performance.now()`. worldHost no longer passes its
  `Date.now`. Test: `Date.now` jumping 30 s per read does not turn a quick failure into a timeout.
- **M2 (slow failure costs 0).** One constant, `LABEL_NO_MODEL_MS = 10`. Nothing back within it reached no model
  (0 tokens). Anything slower counts its prompt. A failure under 30 s is still retried once, and 30 s or more is
  still a timeout with no retry. The quick-failure test now advances the clock by exactly the threshold. The
  optional "main returns a reason, so a quota error is not retried" was not done: the retry is one cheap call.
- **M4 (second half after timeout).** `labelHalves` returns `failed: 'timeout'` right after the first half times
  out, without calling the second. Test: one call only.
- **M5 (design world's own edges).** `edgeFromCode` returns "Not described yet." for a world keyed `design:`.
  Test: a `design:` world's own edge with no description.

**e2e (lumopolis-sources test 4).** In this scenario the build folder has no code district before Payments is
written, so the Payments wireframe stands on the ring (here at [-14.14, 0, -14.14], 20 from the origin). The built
Payments lands in district `d-src-payments` at the origin, and a one-building slab reaches 17. So the spot logic
does **not** apply: the built Payments stands at its layout spot ([-1.51, 0, 3.2]), about 22 from where the
wireframe stood. The e2e now checks that the built part is on its district's slab, that the wireframe was off it,
and that the recompile (new id) keeps the part within one footprint of where it rose. Local results:
lumopolis-sources 5/5; world-view, world-engine and world-ask 23 passed, 1 skipped.

**Film impact.** Compared with cbfd3ba2, the "rises from wireframe" shot changes when it is filmed in a folder with
no district yet (the e2e setup). The Payments wireframe on the outer ring disappears, and the built Payments rises
on the new district's slab near the centre, not in the wireframe's place. A wireframe that already stands inside
the code district it is built in (a design part whose district name matches a code district) still rises in place.

### Round 6 follow-up (round6-rereview N1-N3, rise in place): e935c1a3

- **Rise in place on a new slab.** A ring wireframe belongs to a part whose folder had no district before the write.
  At d8cfc3d5, the built part's new district was laid on a free hex slot (70 apart from the others), so the part
  appeared there and not where its wireframe stood. That was true of the film's shop-build Catalog and of the e2e
  Payments. Now, when the part's district is new this compile and the part is its only building, the district moves
  by the offset that puts the part on the wireframe's spot, with its slab under it. The move needs the slab to clear
  every other district centre by max(SLOT_CLEARANCE, both radii + MIN_SIBLING_GAP). layoutWorld keeps a district's
  place, so later compiles leave it there. A district that stood before, or one with two or more buildings, never
  moves. Tests: the move and its hold on the next compile; refusals for a second building, a district nearby, and a
  district that stood before.
- **N2.** The `positions[b.id]` guard in `fits` is dropped (the layout positions every building of a placed district).
- **N1.** `LABEL_NO_MODEL_MS` is 1000 ms. The worldLabel tests use a fixed clock (`now: () => 0`) by default, and the
  M1 test stubs `performance.now`, so no test depends on real elapsed time. A new test checks that a refusal slowed
  to 500 ms costs 0 tokens.
- **N3.** No change (note only).
- **e2e.** lumopolis-sources again checks that the built Payments is within one footprint of its wireframe, and also
  that it stands within its district's slab reach: 5/5. world-view, world-engine and world-ask: 23 passed, 1 skipped.
- **Film.** With e935c1a3, the s10 shot again shows the Catalog rising from its wireframe in place, as at cbfd3ba2.
  The difference is that its new district's slab now sits under it. The exception is a wireframe spot within the
  clearance of another district: the part then stands on a slab on a free slot elsewhere.

