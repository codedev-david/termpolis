# Caveat 2 report: which way a line runs, and why a building is big

Edge-matrix rows: L25 (Part A), G03 and G05 (Part B).

## Part A: direction on every line card (commit b75338c6)

What changed:
- **`markTwoWay(edges)`** (src/shared/world/cardFacts.ts) returns new lines. A line whose reverse (to→from) is in the same list gets `twoWay: true`. Every id is kept, and an explicit `true` is kept.
- **Where it runs:**
  - compile.ts runs it over a code world's lines (built-in plus outside).
  - planOverlay.ts runs it over a proposal's lines.
  - designPatch.ts runs it after every applied design patch.
- **Design patches:**
  - The design `addEdge` op takes an optional `"twoWay": true`, and the protocol line tells the agent when to send it. The parser keeps only a literal `true`.
  - Removing one line of a pair sets the other line's twoWay to false. An agent's explicit true cannot be told apart from a derived one, so a broken pair always reads one way until the agent says otherwise.
- **`direction(doc, e)`** (cardFacts.ts) is the one sentence both cards use. It returns `text` and the parts `before`, `link`, `after`, `reverseId`:
  - **Both ways:** the reverse line exists, or twoWay is true. "Both ways: Renderer reaches Main, and Main reaches Renderer." When the reverse line exists, its half of the sentence is a link that opens that line.
  - **One way, with replies:** "One way, with replies: Renderer asks and api.example.com answers."
  - **One way:** "One way: only Renderer starts it; Main never reaches back."
  - **Planned** (a proposal's line, or any line of a `design:` world): "Both ways (planned): …" or "One way (planned): A reaches B." A planned line never claims replies, because there is no code to show them.
- **HTML card** (cards.ts edgeCard): a "Direction" section right under the line's ends replaces the old " (both ways)" suffix. The reverse half is `<a class="lnk link-edge" data-edge="…">`, the same link the card already uses to open a line.
- **Agent text card** (cardText.ts): a `Direction:` section with the same sentence.
- **e2e:** world-visual.spec.ts no longer strips the old suffix from the route line.

### Ruling: which via kinds count as "with replies"

**Only `http-out`.** A line qualifies when all three hold:
- its target is an outside part (`doc.externals`),
- one of its code items starts with `http-out `,
- and that label was written by compile (a model cannot write an outside line's label).

The `http-out` detector records `fetch`, `axios`, `http.get`/`request` calls. Each of these returns the response to the caller, so the code shows a request answered by a reply.

Kinds that do not qualify:
- **ipc:** the detector collapses `invoke`, `send` and `handle`/`on` into the same provide/consume sides. A request with a reply cannot be told apart from a one-way push.
- **mcp:** the detector records the config entry, not the calls. MCP servers can also push.
- **spawn, fork, worker, port, env, watch:** none of these records a request/reply pair.
- **A future option:** if the ipc detector recorded the method (`invoke`/`handle` versus `send`/`on`), ipc invoke/handle could qualify later.

### Optional flow animation

Left as is. Each line already animates its own packets from→to on a shared midpoint arc. A reverse pair is two lines, so it already flows both ways visibly, and nothing in the renderer needed to change.

## Part B: a note on a big building (commit f5ee0792)

What changed:
- **`BuildingGrowth`** (shared/world/types.ts): `{ start: 'process'|'service'|'folder'|'family'|'file', seed, folder?, merged, folded, cap }`. It is an optional `growth` on Building, and optional on GroupBuilding, which `groupProject` always sets.
- **group.ts records:**
  - **start/seed:** what the building started as.
    - process: a process entry (seed = process key)
    - service: a channel service (seed = file)
    - folder: a whole small folder of 16 files or fewer
    - family: a name family (seed = stem, `folder` = its folder)
    - file: a lone file that was in no family
    - A density cluster is named for its union-find root's family, which is the larger side of every merge.
  - **merged:** the distinct families in the cluster, minus one (the clusters merged for density).
  - **folded:** the buildings the step-4 cap folded into it. It is counted from the final cap union over all pre-cap buildings, minus one.
  - **cap:** the `maxBuildings` in force (60 by default).
- **stageCache.ts:** STAGE_CACHE_VERSION is bumped 5→6, so a cached grouping without growth is re-grouped.
- **compile.ts** copies `growth` onto each Building.
- **validate.ts:** growth is optional, so a stored world without it loads. A malformed growth is dropped and the world still loads. The fields are checked: start in the set, seed a string, folder a string or absent, and the counts non-negative integers.
- **`sizeNote(doc, b)`** (cardFacts.ts) feeds a "Why it is this big" section in both cards. In the HTML card it sits after "What's inside"; the text card has the same section.

### Ruling: when the note shows

Shown when the building has `growth` and either:
- **(a)** it holds at least 20 files (`BIG_MIN_FILES`) and at least twice the median file count of the world's buildings (for an even count, the median is the mean of the middle two), or
- **(b)** the cap folded anything into it (`folded > 0`), whatever its size.

A building without growth gets no note: a planned part, or a world stored before this change.

### The text

The note contains only recorded facts:
- `N files.`
- `It started as <start>`, then `N dense cluster(s) merged into it` and/or `N smaller group(s) was/were folded in because Lumopolis shows at most <cap> buildings per project`, joined with commas and a final "and".
- `Its "other" floor holds K files.` when the floors are at the 12-floor cap (`FLOOR_CAP`, mirroring label.ts `MAX_FLOORS`) and the last floor is "other".
- `Double-click to see its floors.` when it has more than one floor.

Example (exact text, from the test):
> 212 files. It started as the src/main folder's name family "terminal", 5 dense clusters merged into it, and 14 smaller groups were folded in because Lumopolis shows at most 60 buildings per project. Its "other" floor holds 201 files. Double-click to see its floors.

## Tests (TDD: each new test seen failing first)

- **tests/shared/worldDirection.test.ts** (new):
  - markTwoWay: pairs, immutability, explicit true kept.
  - reverseOf: built, proposal, separate lists, loose line.
  - direction: both ways with link, twoWay without reverse, with replies, one way (including model-labelled, spawn and mcp lines), planned proposal and design wording.
- **worldCompile.test.ts:**
  - A reverse ipc pair gives twoWay true on both lines, and the other lines stay false.
  - Every built building carries growth.
- **worldDesignPatch.test.ts:** pair marked, explicit design true kept, parser takes only true, protocol text, a removal breaks the pair.
- **worldPlanOverlay.test.ts:** a proposal pair is marked.
- **cards.test.ts:**
  - Direction rows replace "(both ways)".
  - The reverse link HTML is escaped, and Direction comes before "What travels".
  - The size note is escaped, placed after "What's inside", and absent on a small building.
- **worldCardText.test.ts:**
  - The same direction sentences.
  - The size note in the text card.
  - G05: a 2000-file building gets 12 fallback floors, and both cards say "Its "other" floor holds 1989 files."
- **worldGroup.test.ts:**
  - growth for a plain building (family, folder, process, lone file),
  - a density-merged building (`merged: 2`),
  - a cap-folded building (`folded: 1` at cap 9; `folded: 9` at cap 2; deterministic on a second run),
  - a channel service.
- **tests/shared/worldSizeNote.test.ts** (new):
  - exact text, the shown/hidden rule, the median for an even count, a fold on a small building,
  - every start phrase,
  - no growth, no floor sentence, an old doc loads.
- **worldValidate.test.ts:** growth absent / kept / each malformed shape dropped.

Evidence:
- **Unit tests:** world suites (tests/electron/world*, tests/shared/world*, tests/renderer/world): 84 files, 1818 passed, 1 skipped.
- **Coverage:** 100% statements (2168/2168), branches (1372/1372), functions (476/476) and lines (1603/1603) on every touched Lumopolis source file. The files are cardFacts.ts, cards.ts, cardText.ts, compile.ts, designPatch.ts, planOverlay.ts, group.ts, stageCache.ts and validate.ts; types.ts has no runtime code.
- **Type checks and lint:** `tsc` node, web and test, and eslint on the touched files, are clean.
- **World e2e** (world-view, world-engine, world-visual, world-ask, run with the tw3/tw4 swap):
  - Part A build: 37 passed, 2 skipped.
  - Part B build: 37 passed, 2 skipped.

## Commits and CI

- Part A: b75338c6, "lumopolis: every line card says which way the line runs, and a line whose reverse the code makes is marked both ways". CI: Tests run 44463652268, success.
- Part B: f5ee0792, "lumopolis: a big building's card says why it is big, from what the grouping recorded". CI: Tests run 44465587359 failed on attempt 1. The only failure was the timing benchmark in tests/electron/headroomReminders.test.ts ("is no slower than the rebuilding splitter it replaces"), which is not Lumopolis code and failed even after its two retries. Attempt 2 (re-run of the failed job) succeeded, and run 44481228210 is also green.
- compile.ts `part` wiring: a71638c5, "lumopolis: an incremental re-label names a line's untouched end". CI: Tests run 44627419029, success.

## The incremental re-label wiring (coordinator item)

`labelAll` in src/main/world/compile.ts now calls `labelWorld(sub, { ...deps, part: (id) => g.buildings.find((b) => b.id === id) })`. The `LabelDeps.part` hook came from b8377775 (caveat 1). An incremental re-label sends only the touched buildings, so a line-only batch whose other end is untouched could not find that end in its own parts and named it by its id (`from "b-src-renderer-index"`). Now it looks the end up in the full grouping and sends its name and files (`from "renderer" files: "src/renderer/index.ts"`).

- Test first: worldCompile.test.ts, "an incremental re-label names a line's untouched end, with its files, in a line-only batch". It runs an incremental compile of src/renderer/view.ts. The building batch's reply leaves out the line RENDERER -> VIEW, so the second chance asks that line alone. The test checks that the line-only prompt names RENDERER by name with its files. Without the wiring it failed with the id; with the wiring it passes.
- World suites: 84 files, 1820 passed, 1 skipped. compile.ts at 100% statements (512/512), branches (267/267), functions (127/127) and lines (383/383). `npm run typecheck` (node, web, test) and eslint are clean.
- Only compile.ts and worldCompile.test.ts were staged; the test diff held only the new test.

## Notes

- Another agent committed b8377775 (label work) to the same working tree between my two commits. I staged by explicit path and built each commit's index so it holds only its own part. Neither commit holds the other's files.
- postcss.config.js, src/renderer/src/index.css and tailwind.config.js (the local tw3 swap) were never staged.

## Fix round 1 (commit 69685200)

"lumopolis: line and size notes say only what the code and the grouping recorded". The rule: card text must be true on a person's first use. Each fix had its test written or changed first and seen failing for the right reason.

| Finding | Fix | Covering tests |
|---|---|---|
| I1 | cardFacts `direction` now says "One way: X reaches Y; the code shows no line from Y back to X." Both cards take it from cardFacts. The planned wording is unchanged. | worldDirection.test.ts "one way: no line back…" (4 strings); cards.test.ts "edgeCard has its sections…"; worldCardText.test.ts "states a line like the HTML card…" |
| M1 | Folded groups are "N other groups were folded in because Lumopolis shows at most C buildings per project" (singular "1 other group was"). Nothing claims they were smaller. | worldSizeNote.test.ts "never calls the folded groups smaller…"; worldCardText.test.ts "states why a big building is this big…" |
| M2 | group.ts gives `start: 'file'` to a family of one file, a one-file small folder included. Density merges are split: `merged` counts name families of 2 or more files, the new required `mergedFiles` counts single files. The note says "2 name families and 1 single file were merged in because of dense imports.", with was/were by the total. | worldGroup.test.ts "a plain building records…" (src/solo/only.ts is now a file start), "a small folder of one file is that file, not a folder", "a density-merged building counts the name families and the single files…" (merged 1, mergedFiles 1); worldSizeNote.test.ts "names merges for what they were…"; cards.test.ts "a big building's card says why…" |
| M3 | Big = at least 20 files and at least twice the median of the other buildings (the building itself left out). A project of one building needs 20 files only. | worldSizeNote.test.ts "shows at 20 files and twice the median…" (20 shows, 19 does not; 24 against a median of 12 shows, 23 does not; an even-count median) and "works for a project of one or two buildings" (one building at 20 and 19; 500 files beside 3 shows) |
| M4 | `sizeNote(doc, b, floors)` with `FloorsView = 'open3d' \| 'listed' \| 'none'` (default 'none'). Only the 3D viewer's card passes 'open3d' ("Double-click it to see its floors."): createWorldViewer passes `r3 ? 'open3d' : 'none'`. The agent text card passes 'listed' ("Its floors are listed under What's inside."). The 2D map (WorldView partCard, and the viewer's own 2D list) says nothing. | worldSizeNote.test.ts "says how to see the floors only where that works…"; cards.test.ts "names the double-click only where the card says it can open floors"; createWorldViewer.test.ts "a big building's card names the double-click only in the 3D city…" (3D stand-in renderer vs the 2D list); worldCardText.test.ts G05 test |
| M5 | A design line an agent adds with `twoWay: true` also stores `twoWayStated: true` (optional on WorldEdge; validate keeps it only as exactly true and drops anything else). Removing the line back sets `twoWay = twoWayStated === true`, so a derived twoWay is cleared and a stated one stays. | worldDesignPatch.test.ts "removing one line of a pair keeps an agent's own twoWay true on the other line"; worldValidate.test.ts "a line's twoWayStated is optional…" |
| M7 | group.ts records on a process building `reached` (files that joined through the exclusive closure, imported only from inside it) and `inFolder` (the rest of the folder a folder process is named for), with `folder` set for a folder process. The note says "260 files imported only from inside it joined it." and "4 other files of the src/tool folder joined it because its process is named for that folder." main, renderer and preload skip the closure, so they record 0 and the note states only the start (and any cap folding). validate accepts both as optional counts. | worldGroup.test.ts "a process building records the files reached only from its entry, and the rest of its folder" (job: reached 3; tool: reached 1, inFolder 2, folder src/tool); worldSizeNote.test.ts "a process building gives its real reason…"; worldValidate.test.ts growth junk cases (mergedFiles missing or -2, reached 'many', inFolder 0.5); worldCompile.test.ts "every built building carries how the grouping made it" |

M6 (the world_propose tool description) is deferred, as ruled; no MCP tool description was touched.

STAGE_CACHE_VERSION goes from 6 to 7 because the grouping now records more, so existing worlds regroup. A world stored before has no `mergedFiles`, so its growth is dropped on load and its card shows no size note until the next compile (as for a world stored before growth existed).

### Commands and output

- Failing first: `npx vitest run tests/shared/worldValidate.test.ts tests/shared/worldDesignPatch.test.ts tests/shared/worldDirection.test.ts tests/renderer/world/cards.test.ts tests/electron/worldCardText.test.ts` gave "Tests 6 failed | 111 passed (117)", the 6 being the I1, M5 and validation tests. `npx vitest run tests/electron/worldGroup.test.ts -t "how a building grew"` gave "Tests 6 failed | 51 skipped (57)".
- World suites: `npx vitest run tests/electron/world tests/shared tests/renderer/world` gave "Test Files 88 passed (88), Tests 1893 passed | 1 skipped (1894)".
- Coverage, the same run with `--coverage --coverage.include=` cardFacts.ts, validate.ts, designPatch.ts, group.ts, stageCache.ts, cards.ts, createWorldViewer.ts and cardText.ts: Statements 100% (2070/2070), Branches 100% (1461/1461), Functions 100% (412/412), Lines 100% (1529/1529). types.ts holds types only.
- `npm run typecheck` (node, web, test): exit 0. `npx eslint` on the 9 source and 9 test files: exit 0.
- No e2e spec checks the changed wording (`grep "One way\|Why it is this big" e2e` finds nothing), so no local e2e was run and the tw3/tw4 swap was not needed.
- Unrelated: tests/electron/worldAnnotations.test.ts failed now and then locally with `EPERM: operation not permitted, rename …annotations\….json.tmp`, a Windows file-lock race in a file this round did not touch. It passed on re-run (2 of 3 runs, and in the full run above).
- CI: Tests run 44662334280, success.
