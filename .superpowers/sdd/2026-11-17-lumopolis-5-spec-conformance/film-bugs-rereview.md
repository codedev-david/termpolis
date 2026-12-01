# Film bugs re-review: fix wave 9d9d1d99..15719314

Scoped, read-only. Checked against the code at 15719314. Tests were read, not run.

**Verdict: fixes needed** (Critical 0, Important 1 new, Minor 3 new). I1, I2, I3 are fixed.

## Status of earlier findings

- I1 labelling runs: **yes**. One `LabelRun` per project (`worldHost.ts:535,572-598`); triggers during a run only set `again` and union `changed` (null = full pass). The rerun does not call `labelLater`, so no rerun loop; model waits end at `llmTimeoutMs`.
- I2 prompt cap: **yes**. `MAX_LISTED_VIA` bounds each edge (`labelPrompt.ts:94-96`); size is `promptCommandChars` (`:22-26`); the guard is back at `label.ts:507`.
  - `labelHalves` terminates: `cut = ceil(n/2)`, n >= 2 gives two non-empty smaller halves; n = 1 returns code labels.
  - Edge ownership is exactly once. `planBatches` owns an edge by its from building, else its to building, so a batch only holds edges with from in the batch or from outside the grouping. The filter at `label.ts:541` sends the first kind to the half holding from, and the second kind to the half holding to.
- I3 Re-layout camera: **yes**. `moved()` (`createWorldViewer.ts:349-354`) is checked in `load` (`:675-696`): it clears `exploded`, then frames the kept selection or refits the overview.
- M1: yes (`WorldCard.tsx:109`, `WorldView.tsx:125-127,374-377`). M2: yes (`answerProtocol.ts:64,146-162`). M3: yes (`worldHost.ts:552`). M4: yes (the coalesced rerun starts from the stored world and the label cache). M6: yes. M7: yes, tests added (below).
- M5: **partly**. Type-only imports and renderer polyfills are fixed, but the new regex has two problems (N2, N3).

## New findings

### N1 (Important). A throw in the rerun setup leaves the run marked busy forever

`worldHost.ts:589-595`: the `await serial(key, ...)` that loads the stored world and stages for the rerun is outside any try/catch. Only `labelOnce` has a `.catch`.
- `st.store.load` can reject: `worldStore.ts:65` rethrows any read error other than ENOENT (for example EBUSY or EACCES on a locked file on Windows).
- Then `loop()` rejects, `labelRuns.delete(key)` at `:597` never runs, and `void loop()` leaves only the host's unhandledRejection logger.
- Every later `labelLater` for that project takes the `running` branch at `:576-580` and returns. That project is never labelled again until the host restarts.

Before the fix wave, a failed run was caught per run and the next trigger started a fresh one.
Fix: wrap the whole loop body in try/finally so `labelRuns.delete(key)` always runs, and catch the setup step like `labelOnce`. Add a test with a store whose second `load` throws, then check that a later trigger asks the model.

### N2 (Minor). `TYPE_ONLY` can swallow a following value import or re-export

`techStack.ts:108`: `[^'"`;]*?` crosses newlines, and this repo writes no semicolons. `export type A = number\nexport { x } from 'electron'` becomes `\n` (checked with node), so the Electron chip is lost.

### N3 (Minor). `TYPE_ONLY` is quadratic on a long run of quote-free, semicolon-free `export type` lines

Every `export type ` start scans up to the next quote or `;`. A synthetic file of 20,000 `export type A = number` lines took 5 s in node. 2,000 lines took 45 ms. The input is capped at 512 KB (`MAX_DETECT_FILE_CHARS`), so the worst case is a few seconds of utility-thread time on an unusual generated file. A same-line pattern such as `[^'"`;\n]*?` removes both N2 and N3 at the cost of multi-line type-only imports. The other new regexes (`BRACED`, `LIST_MARKER_END_RE`) are linear.

### N4 (Minor). A shrunken district re-places its outlying buildings, which `moved()` reads as a Re-layout

`layout.ts:171-172` re-places a carried building that lies outside `districtRadius(n) + tolerance`, and the radius shrinks when buildings are removed. After a watcher update that removes buildings, `moved()` can be true, and the open building closes and the camera flies. I found this by reading the code, not by running it. It is arguably an acceptable reframe.

## Checked and sound

- A run that never ends: no. Model waits are bounded by `llmTimeoutMs`, and `labelOnce` errors are caught.
- Labelling switched off: `loop` breaks and `labelRuns` is cleared; `labelOnce` saves nothing.
- A world deleted meanwhile: the merge path returns when `load` gives null, and the rerun setup returns null.
- Quit: the utility process dies with its timers.
- `init` replaces the state while a run is in flight. The run finishes against the old state and later triggers join it. This is rare and harmless.
- Tests would fail with the fix reverted. Reasoning from the code, not by running:
  - one run per project and the M3 test (a second run would start, or a save would happen);
  - the 500-identifier edge, the halves test and the oversize-building test (the prompt would exceed the cap, or be sent);
  - the two Re-layout tests (no `overview` or `frame` call);
  - the M1 `fromClicks` test.
- Not covered by any test: the N1 error path.
