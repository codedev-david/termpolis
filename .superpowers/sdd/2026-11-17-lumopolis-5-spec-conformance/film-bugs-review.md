# Film bugs review: 3bda338d..9d9d1d99

Reviewed: the 13 commits on main that fix the 10 Lumopolis film bugs (28 files, +1603 / -275), against
`film-bugs-brief.md`, `film-bugs-report.md` and spec `docs/superpowers/specs/2026-11-15-world-view-design.md`.
Read-only review; every finding below was checked against the code at 9d9d1d99.

**Verdict: fixes needed.** Critical 0, Important 3, Minor 7.

The fixes address root causes rather than symptoms for all ten bugs:
- Batching every district's buildings (bug 2).
- Chips detected from code (bug 1).
- A real markdown parser rendered as React nodes (bug 3).
- Word-boundary cargo cut (bug 4).
- mousedown preventDefault on the 3D host only (bug 5).
- The same-project reload keeps state, and the card grace lets the second click reach the map (bug 6).
- Compact district labels (bug 7).
- Save first, label later (bug 8).
- The toast follows the reserves (bug 9).
- Registering a terminal-mapped project (bug 10).

The three Important findings are side effects of those fixes. None is a data-loss or security problem.

---

## Important

### I1. Background labelling runs are unbounded and never coalesced (token and process blow-up)

- `src/main/world/worldHost.ts:539-562` (`labelLater`), called from `:621` (watcher pass) and `:658` (compile handler).
- `src/main/world/worldClient.ts:152` (`answerLlm`, no concurrency gate).
- `src/main/world/label.ts:63,542` (`LABEL_CONCURRENCY = 4` per run).

Every pass that misses the label cache starts its own model compile **outside** the project queue:

```ts
const run = async () => {
  const out = await compile({...}, depsFor(st, key, from.snap, askMain(key)))   // not in serial()
  await serial(key, async () => { ... })
}
```

Nothing records that a run is already in flight for the project. Before this change, the labelled follow-up ran inside `serial()`, so only one ran at a time.

**Failure scenario:**
1. David maps Termpolis for the first time. The report's full pass is about 27 prompts, about 155k tokens and about 7 minutes at 4 concurrent `claude -p` processes.
2. Two minutes in, he commits. `refreshIfStale` runs a full compile, which misses every batch not yet answered and starts a second full `labelLater`.
3. He saves files. Each debounced watcher pass starts another run for its changed buildings.
4. He presses Re-layout. That is one more full run.

Each run asks the model again for every batch whose reply is not yet in the label cache. The result is 8, 12 or more concurrent headless agents and roughly double the tokens for the overlap. Main's `answerLlm` has no limit, so nothing caps the process count. On this laptop, every extra `claude` process also costs real cold-start time and memory.

**Suggested fix:** one labelling run per project.
- Keep `labelling: Map<key, { pending: boolean }>`.
- A `labelLater` that arrives while a run is in flight only sets `pending = true` (and unions `changed`, or drops it to mean a full pass).
- When the run finishes, it starts one more run from the latest `compiledFrom` if `pending` is set.
- Optionally add a host-wide semaphore around `askMain` (for example 4), so separate projects cannot multiply either.
- Add a worldHost test: two watcher passes and a compile while the first `llm` is still pending should give exactly one set of model calls per batch.

### I2. The prompt-cap guard was removed, but edge `via` lists are uncapped, so an oversize prompt is sent

- `src/main/world/label.ts:497-504`: the loop only drops excerpts.
- `src/main/world/labelPrompt.ts:85`: `e.via.map(meta).join(', ')` has no count cap.
- `src/main/world/group.ts:817-856`: `via` collects every distinct boundary on the edge.

The old `if (prompt.length > MAX_PROMPT_CHARS) continue // never send it` is gone. The new comment says "A batch's listed files, boundaries and lines are capped, so dropping excerpts from the end always brings it under the cap". That holds for members (12) and boundaries (12, new), but not for the identifiers of each edge. A batch can list 3 buildings x `EDGES_PER_BUILDING` (4) = 12 edges, each with every boundary key on that connection, at up to 200 chars each.

**Failure scenario:**
1. The renderer to main connection in Termpolis carries hundreds of IPC channels, and `ipc <channel>` averages about 25 chars. Two such edges in one batch put about 20k chars of `via` text in the prompt before members, boundaries and instructions.
2. The loop drops every excerpt and the prompt is still over 28,000.
3. It is sent anyway, with no evidence:
   - Every `how`/`why` the model writes cites nothing, so all of it is rejected.
   - The tokens are spent for nothing.
   - A reply with no accepted field is not cached (label.ts:524), so the same oversize prompt is sent again on every pass and every late run.
4. For codex and gemini the prompt goes on a command line (`labelPrompt.ts` docs: "a command line for agents that take one"), which runs into the Windows ~32k command-line limit.

The only test of the cap (`tests/electron/worldLabel.test.ts:950`) uses small `via` lists, so it would not catch this.

**Suggested fix:**
- In `mk()` (label.ts:494), cap the identifiers listed for each edge, for example the first 8 plus `(+N more)`. The prompt only needs enough to name the cargo; the code-written edge label keeps the full list.
- Restore the never-send guard after the loop: skip the call, or label from code, when the prompt still exceeds `MAX_PROMPT_CHARS`.
- Add a test with an edge of 500 `via` entries asserting that every prompt is at most `MAX_PROMPT_CHARS` (or that no call is made).

### I3. Re-layout keeps the old camera while every position moves (regression from the bug 6 fix)

- `src/renderer/src/world/engine/createWorldViewer.ts:657,673`: `const same = doc !== null && doc.projectKey === d.projectKey` ... `if (!same) void r3.overview(true)`.
- `src/renderer/src/components/World/WorldView.tsx:556-560`: `worldRelayout(at)` then `setDoc(res.data)`.

To keep the view across live changes, `load()` now refits the overview only when the project changes. A Re-layout returns a doc for the **same** project with all positions re-seeded, so it goes down the "newer world of the same project" path:
- The camera stays where it was.
- The kept selection and the exploded building stay selected at their **new** positions, but nothing reframes them.

**Failure scenario:** David is zoomed in on the Memory district with its building exploded and presses Re-layout. Every building moves to its new seeded slot. The camera still points at the old coordinates, so he sees empty ground or a different district, while the card says the building is still selected and exploded somewhere off-screen. Before the change, `load()` always refit the overview, so a re-layout showed the whole new map.

**Suggested fix:**
- Let `load` take an option, for example `viewer.load(doc, { refit: true })`, which WorldView passes from the relayout path.
- Or refit when the layout seed changed between the old and new doc.
- Either way, drop the exploded state and reframe the selection after a re-layout.
- Add a viewer test: a same-project load with moved positions and `refit` calls `overview(true)`.

---

## Minor

### M1. The 500 ms card click-through applies to every card open, not only double-clicks

`src/renderer/src/components/World/WorldCard.tsx:101-107`: `opening` starts true on mount and sets `pointerEvents: 'none'` for `CARD_CLICK_GRACE_MS`, whatever opened the card (tree, Ask chip, keyboard, bookmark).

Scenario: David opens a card from the Ask answer's evidence chip and clicks a link in it within half a second. The click goes through to the 3D map behind it and selects or deselects whatever is under the pointer.

Fix: start the grace only when the card was opened by a canvas click, for example a `fromClick` prop set by the viewer's onClick path.

### M2. Answer reveal: a numbered list marker shows alone, and indented continuation lines lose their indent while streaming

`src/shared/world/answerProtocol.ts:62` (`SENTENCE_RE`): "1." matches as a whole sentence.

During the progressive reveal:
- The answer briefly shows a paragraph that reads just "1." before the item text arrives.
- The sentence trim drops leading spaces, so an indented continuation line only joins its item once the full text is parsed.

It settles when the reveal finishes. Fix: make `SENTENCE_RE` treat `^\s*\d+[.)]` as part of the next sentence, and keep leading whitespace after a `\n` separator.

### M3. Labelling switched off mid-flight still saves and pushes a redundant `updated`

`src/main/world/worldHost.ts:541` checks `st.labelling` only at start. When labelling is turned off during the run, `askMain` replies null for every batch (`worldClient.ts` checks `labelling()` per ask). The run then compiles a code-only world identical in labels to the cache-only one and saves it, with a redraw.

Fix: re-check `st.labelling` before `saveCompiled` and skip the save when it is off.

### M4. The merge path never schedules its own follow-up

`worldHost.ts:550-556`: the `again` compile labels from the cache only. Batches that the newer world needs and the late run never asked (for example buildings touched only by the newer pass) stay unlabelled. Today the newer pass's own `labelLater` usually covers them, but only because runs are not coalesced (see I1). Once I1 is fixed, have the coalesced rerun cover them.

### M5. Technology chips from type-only imports and browser polyfills

`src/main/world/techStack.ts:98,119-123`:
- `PACKAGE_SPEC` matches `from 'x'` in `import type { WebContents } from 'electron'`. A renderer or shared building that only imports Electron **types** gets an "Electron" chip.
- A browser script importing the `events`, `buffer`, `url` or `util` polyfills gets "Node.js".
- The regex also matches `require('react')` inside string literals and test fixtures.

These chips claim technology the building does not run. Fix: skip `import type` and `export type ... from` matches, and consider skipping Node built-ins for buildings whose process is the renderer.

Performance is fine: imports are read once per file at stage time and cached (`STAGE_CACHE_VERSION` 3), and `detectStack` is linear in members.

### M6. The spec §5.7 edit describes only the watcher path

The new sentence in spec §5.7 matches the watcher path exactly. However, the first compile and Re-layout follow the same pattern (`worldHost.ts:658`): saved with cache or code labels, then labelled later. The spec does not say so, and it does not say that concurrent late runs are uncoordinated (I1).

Fix: extend the sentence to "every compile", and once I1 is fixed, state "one labelling run per project at a time".

### M7. Test gaps (the new tests would not catch I1 to I3)

- `tests/electron/worldHost.test.ts`: the four new tests each run one `labelLater` at a time. No test overlaps two runs, so I1 is invisible.
- `tests/electron/worldLabel.test.ts:950`: "every prompt fits" uses small `via` lists, so I2 is invisible.
- `tests/renderer/world/createWorldViewer.test.ts`: the same-project tests assert that the camera is kept. None covers a same-project doc whose positions moved (re-layout), so I3 is invisible.

The other new tests are sound and would fail with their fixes reverted:
- Answer markdown, including "HTML is only ever text".
- The mousedown preventDefault on the 3D host only.
- Card grace, toast reserves, compact labels and batching.

---

## Checked and found sound

- **Late merge correctness** (worldHost.ts:546-557):
  - The generation counter plus `compiledFrom` gives no lost or stale overwrite, whichever order the late reply and a newer save come in, because the replies are in the label cache before the in-queue recompile.
  - A world deleted meanwhile is dropped.
  - The askMain timers are cleared on reply and die with the utility process; no timer outlives close or quit.
- **label.ts batching:**
  - `pool()` keeps result order and replies merge in batch order, so labels are deterministic.
  - A rejected or timed-out batch falls back to code labels for that batch only.
- **answerMarkdown** (`src/shared/world/answerMarkdown.ts`):
  - The span and list regexes use character classes that exclude their own delimiters, so matching is linear and there is no ReDoS.
  - WorldAnswer renders only React text nodes and elements, never `dangerouslySetInnerHTML`, so there is no HTML injection.
- **Bug 5:** preventDefault is on the canvas host only, which is a sibling of the card and answer panels, so their text stays selectable. The 2D list keeps default behaviour.
- **Bug 10:** `refresh` from `useOpenWorld` is a stable callback, so registering a terminal-mapped project does not loop.
- **placeLabels compact/grow** (viewMath.ts:173-218):
  - The grow pass is O(n^2) per tier. Placement was already O(n^2), so per-frame complexity does not change.
  - Hysteresis is correct: a label shown whole last frame grows back with `keepGap`, and a compact one needs the full `gap`, so subtitles do not flicker at the threshold.
  - District names stay left of the legend (`beside`).
- **Change toast:** it follows the bottom and right reserves in 3D and 2D, ellipsizes, and sits on z-index 1000000 above the panels.
